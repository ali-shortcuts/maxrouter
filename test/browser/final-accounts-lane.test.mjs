// Final accounts/native-host/package-docs lane regressions:
// - slot 1 disabled/removed must not leave the legacy provider live
//   once an account registry exists (legacy-only installs unchanged)
// - a second native host (another browser/profile) must not steal
//   the first host's live IPC socket; a stale socket is reclaimable
// - buildInfo must not publicly export the internal three-part version
// - CONTRIBUTING/READINESS/package files carry the current release
//   rules and the README changelog link target actually ships
import { test, expect } from "bun:test"
import { spawn } from "node:child_process"
import { createConnection } from "node:net"
import { mkdtemp, rm, mkdir, writeFile, readFile, chmod } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID, randomBytes } from "node:crypto"
import {
  AccountRegistryStore, createAccountRegistry, mergeLegacyConnections,
  addAccount, setAccountEnabled, setActiveAccount, removeAccount,
  serializeAccountRegistry
} from "../../src/browser/accounts.mjs"
import { GemmaPlugin, DuckAIPlugin } from "../../index.mjs"
import { setup } from "../../opencode2.mjs"
import { buildInfo } from "../../src/core/version.mjs"
import { existingBrowserSocketPath }
  from "../../src/browser/existing-browser.mjs"

const NOW = 1_700_000_000_000
const root = new URL("../../", import.meta.url)
const read = (rel) => readFile(new URL(rel, root), "utf8")

function gemmaRegistry() {
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { gemma: randomUUID() }, { now: NOW })
  registry = addAccount(registry, "gemma",
    { label: "Work", profileId: randomUUID(), now: NOW }).registry
  const [first, work] = registry.sites.gemma.accounts
  return { registry, first, work }
}

test("legacy provider fails closed when slot 1 is disabled or removed and a registry exists", async () => {
  const { registry, first, work } = gemmaRegistry()
  // Slot 1 enabled: legacy entry registers as before.
  const enabled = await GemmaPlugin({}, { accountRegistry: registry, existingBrowser: false })
  try { expect(enabled.auth.provider).toBe("gemma") }
  finally { await enabled.dispose() }
  // Slot 1 disabled (slot 2 promoted active): no legacy entry, so the
  // disabled account's profile cannot be reached through it.
  const disabled = setAccountEnabled(registry, "gemma", first.id, false,
    { now: NOW }).registry
  expect(await GemmaPlugin({}, { accountRegistry: disabled, existingBrowser: false })).toEqual({})
  // Slot 1 removed while slot 2 remains: still no legacy entry.
  const active2 = setActiveAccount(registry, "gemma", work.id,
    { now: NOW }).registry
  const removed = removeAccount(active2, "gemma", first.id,
    { profileDisposition: "retain" }).registry
  expect(await GemmaPlugin({}, { accountRegistry: removed, existingBrowser: false })).toEqual({})
  // Registry exists but this site has no slot 1 at all: fail closed
  // for that site; the site that owns slot 1 keeps its entry.
  const duckOnly = mergeLegacyConnections(createAccountRegistry(),
    { duckai: randomUUID() }, { now: NOW }).registry
  expect(await GemmaPlugin({}, { accountRegistry: duckOnly, existingBrowser: false })).toEqual({})
  const duck = await DuckAIPlugin({}, { accountRegistry: duckOnly, existingBrowser: false })
  try { expect(duck.auth.provider).toBe("duckai") }
  finally { await duck.dispose() }
  // Legacy-only install (no registry): unchanged.
  const legacyOnly = await GemmaPlugin({}, { accountRegistry: null, existingBrowser: false })
  try { expect(legacyOnly.auth.provider).toBe("gemma") }
  finally { await legacyOnly.dispose() }
  // Corrupt registry keeps the documented legacy-preserving behavior
  // (per-account entries fail closed; the legacy eight are not broken).
  const corrupt = await GemmaPlugin({}, { accountRegistry: { bogus: true }, existingBrowser: false })
  try { expect(corrupt.auth.provider).toBe("gemma") }
  finally { await corrupt.dispose() }
  // Existing-browser mode uses the already-open browser's own session,
  // not the disabled slot-1 profile, so it is not account-gated.
  const existing = await GemmaPlugin({}, {
    accountRegistry: disabled, existingBrowser: true,
    existingBrowserSender: async () => { throw new Error("unused") }
  })
  try { expect(existing.auth.provider).toBe("gemma") }
  finally { await existing.dispose() }
})

test("legacy provider reads the durable registry file; a missing file is legacy-only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-final-acct-"))
  try {
    const file = join(dir, "accounts.json")
    const store = new AccountRegistryStore({ file })
    const legacyOnly = await GemmaPlugin({}, { accountRegistryStore: store, existingBrowser: false })
    try { expect(legacyOnly.auth.provider).toBe("gemma") }
    finally { await legacyOnly.dispose() }
    const { registry, first } = gemmaRegistry()
    const disabled = setAccountEnabled(registry, "gemma", first.id, false,
      { now: NOW }).registry
    await writeFile(file, serializeAccountRegistry(disabled), { mode: 0o600 })
    expect(await GemmaPlugin({}, { accountRegistryStore: store, existingBrowser: false })).toEqual({})
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("OpenCode 2.x setup registers the slot-2 entry but not the disabled slot-1 legacy entry", async () => {
  const { registry, first, work } = gemmaRegistry()
  const disabled = setAccountEnabled(registry, "gemma", first.id, false,
    { now: NOW }).registry
  const providers = []
  const ctx = {
    // Isolated-profile account gating is the subject; the
    // existing-browser default entry is not account-gated.
    options: { existingBrowser: false },
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => { const d = { id, name: id }; cb(d) },
        method: { update: () => {}, list: () => [], remove() {} },
        list: () => [], get: () => undefined, remove() {}
      }),
      connection: { active: async () => undefined }, reload: async () => {}
    },
    provider: {
      transform: async (fn) => fn({
        add: (p) => providers.push(p), list: () => [], get: () => undefined,
        update() {}, remove() {},
        models: { set() {}, update() {}, remove() {} }
      }),
      reload: async () => {}
    },
    model: { reload: async () => {} },
    session: { hook: async () => ({ dispose: async () => {} }) },
    aisdk: { hook: async () => {} },
    event: { subscribe: async function* () {} }
  }
  const cleanup = await setup(ctx, undefined, { accountRegistry: disabled })
  try {
    const ids = providers.map((p) => p.info?.id ?? p.id)
    expect(ids).toContain(`maxrouter-gemma--${work.id}`)
    expect(ids).not.toContain("gemma")
  } finally { await cleanup() }
})

const unixOnly = test.skipIf(process.platform === "win32")
unixOnly("second native host cannot steal the live IPC socket; stale socket is reclaimed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-native-host-"))
  const configDir = join(dir, "config")
  const dataDir = join(dir, "browser")
  await mkdir(configDir, { recursive: true, mode: 0o700 })
  const token = randomBytes(32).toString("hex")
  await writeFile(join(configDir, "existing-browser.token"), token + "\n",
    { mode: 0o600 })
  await chmod(join(configDir, "existing-browser.token"), 0o600)
  const hostScript = fileURLToPath(new URL("bin/maxrouter-native-host.mjs", root))
  const env = {
    ...process.env,
    MAXROUTER_CONFIG_DIR: configDir,
    MAXROUTER_BROWSER_DIR: dataDir,
    // Pin TMPDIR explicitly: the shortened socket path derives
    // from it, and the child must compute the identical path
    // even if the test runner strips it from process.env.
    TMPDIR: tmpdir()
  }
  // The native host is a Node program (the setup wrapper invokes
  // node); under bun test process.execPath is bun, not node.
  const start = () => spawn("node", [hostScript],
    { env, stdio: ["pipe", "pipe", "pipe"] })
  // The host shortens over-long socket paths (sun_path cap) to a
  // hashed temp path; derive it exactly as the host does.
  const socketPath = existingBrowserSocketPath(dataDir, env)
  const proof = () => new Promise((resolve, reject) => {
    const socket = createConnection(socketPath)
    const timer = setTimeout(() => {
      socket.destroy(); reject(new Error("proof timeout"))
    }, 2_000)
    let text = ""
    socket.setEncoding("utf8")
    socket.on("connect", () => socket.write(JSON.stringify({
      hello: "maxrouter-existing-browser",
      nonce: randomBytes(32).toString("hex")
    }) + "\n"))
    socket.on("data", (chunk) => {
      text += chunk
      if (!text.includes("\n")) return
      clearTimeout(timer); socket.destroy()
      try { resolve(JSON.parse(text.split("\n")[0])) } catch (e) { reject(e) }
    })
    socket.on("error", (e) => { clearTimeout(timer); reject(e) })
  })
  const waitProof = async () => {
    let last
    for (let i = 0; i < 50; i++) {
      try { return await proof() } catch (e) {
        last = e
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    throw last
  }
  const exited = (child) => new Promise((resolve) => {
    // A signal-killed child keeps exitCode null and sets signalCode.
    if (child.exitCode !== null || child.signalCode)
      return resolve(child.exitCode ?? child.signalCode)
    child.once("exit", (code, signal) => resolve(code ?? signal))
  })
  const first = start()
  try {
    expect((await waitProof()).proof).toMatch(/^[0-9a-f]{64}$/)
    // A second browser/profile starting its own native host must exit
    // without unlinking or replacing the first host's socket.
    const second = start()
    const secondExit = await Promise.race([
      exited(second),
      new Promise((r) => setTimeout(() => r("still-running"), 5_000))
    ])
    if (secondExit === "still-running") second.kill("SIGKILL")
    expect(secondExit).not.toBe("still-running")
    expect(secondExit).not.toBe(0)
    expect(existsSync(socketPath)).toBe(true)
    expect((await proof()).proof).toMatch(/^[0-9a-f]{64}$/)
    // First host dies leaving a stale socket file: a fresh host
    // reclaims it and serves.
    first.kill("SIGKILL")
    await exited(first)
    const third = start()
    try {
      expect((await waitProof()).proof).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      third.kill("SIGKILL"); await exited(third)
      }
  } finally {
    if (first.exitCode === null && !first.signalCode) { first.kill("SIGKILL"); await exited(first) }
    await rm(dir, { recursive: true, force: true })
    }
}, 30_000)

test("buildInfo does not publicly export the internal three-part version", async () => {
  const pkg = JSON.parse(await read("package.json"))
  const info = buildInfo()
  expect(Object.hasOwn(info, "internalVersion")).toBe(false)
  expect(JSON.stringify(info)).not.toContain(pkg.version)
  expect(info.version).toMatch(/^\d+\.\d+$/)
})

test("package ships the README changelog link target and CONTRIBUTING", async () => {
  const pkg = JSON.parse(await read("package.json"))
  const readme = await read("README.md")
  expect(readme).toContain("[Changelog](CHANGELOG.md)")
  expect(pkg.files).toContain("CHANGELOG.md")
  expect(pkg.files).toContain("CONTRIBUTING.md")
})

test("CONTRIBUTING carries the owner release rules", async () => {
  const text = await read("CONTRIBUTING.md")
  expect(text).toMatch(/empty body/i)
  expect(text).toContain("two-number")
  expect(text).toContain("NPM_PUBLISH_MODE")
  expect(text).toMatch(/npm publish.*off|off by default/i)
  // No stale script references.
  const pkg = JSON.parse(await read("package.json"))
  for (const match of text.matchAll(/npm run ([a-z:-]+)/g))
    expect(Object.hasOwn(pkg.scripts, match[1])).toBe(true)
})

test("READINESS is current eight-site status, not a stale seven-site snapshot", async () => {
  const text = await read("docs/READINESS.md")
  expect(text).not.toContain("seven-site readiness report")
  expect(text).not.toContain("Latest release is 0.2")
  expect(text).toContain("eight")
  expect(text).toMatch(/Current status \(2026-12-27/)
  // Historical sections are labelled as such, not presented current.
  expect(text).not.toContain("## Current website evidence")
})
