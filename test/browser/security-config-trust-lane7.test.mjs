import { test, expect } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { mkdtemp, mkdir, writeFile, readFile, chmod, symlink, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendDiagnosticsLog } from "../../src/browser/diagnostics.mjs"
import { configDir, readBrowserConfig, optionsForSite } from "../../src/browser/config.mjs"
import { profileRoot } from "../../src/browser/profiles.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import { parseArenaRoutingHints, routeArenaRequest } from "../../src/browser/arena-routing.mjs"
import { readHarnessConnections, rememberConnection } from "../../src/browser/harness.mjs"
import { persistConnections } from "../../src/browser/connection-store.mjs"
import { AccountRegistryStore } from "../../src/browser/accounts.mjs"
import { validateToolArguments } from "../../src/browser/agent-guards.mjs"
import { runDoctor } from "../../src/doctor.mjs"

// POSIX mode-bit semantics only: Windows mode bits do not describe
// ACLs, so world/group-writable assertions cannot run there. Pure
// symlink-refusal tests use canCreateSymlink instead and run on
// Windows whenever link creation is permitted.
const posix = process.platform !== "win32"
const PROFILE = "11111111-1111-4111-8111-111111111111"
const SECRET = "SECRET-COOKIE-VALUE-0123456789"

async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-lane7-"))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}
async function withEnv(values, fn) {
  const saved = {}
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try { return await fn() } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test.skipIf(!canCreateSymlink)("diagnostics log refuses a symlinked log file and never overwrites its target", async () => {
  await withTemp(async (root) => {
    const victim = join(root, "victim.txt")
    await writeFile(victim, "do-not-touch\n")
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await symlink(victim, join(root, "diagnostics", "duckai.jsonl"))
    await expect(appendDiagnosticsLog("duckai",
      { stage: "probe", code: "BROWSER_LAYOUT_CHANGED" }, { root }))
      .rejects.toThrow("BROWSER_DIAGNOSTICS_UNSAFE")
    expect(await readFile(victim, "utf8")).toBe("do-not-touch\n")
  })
})

test.skipIf(!canCreateSymlink)("diagnostics log refuses a symlinked diagnostics directory", async () => {
  await withTemp(async (root) => {
    const outside = join(root, "outside")
    await mkdir(outside)
    await symlink(outside, join(root, "diagnostics"), "junction")
    await expect(appendDiagnosticsLog("duckai",
      { stage: "probe", code: "BROWSER_LAYOUT_CHANGED" }, { root }))
      .rejects.toThrow("BROWSER_DIAGNOSTICS_UNSAFE")
    await expect(stat(join(outside, "duckai.jsonl"))).rejects.toHaveProperty("code", "ENOENT")
  })
})

test("diagnostics entries deep-sanitize nested fields and drop planted log lines", async () => {
  await withTemp(async (root) => {
    await mkdir(join(root, "diagnostics"), { recursive: true })
    // A planted/legacy line must not be carried forward verbatim into a
    // file the owner is told to send for support.
    await writeFile(join(root, "diagnostics", "duckai.jsonl"),
      JSON.stringify({ stage: "old", prompt: SECRET, buttons: [{ label: SECRET }] }) + "\n")
    const path = await appendDiagnosticsLog("duckai", {
      stage: `${SECRET}=x;y`, code: `${SECRET}=x;y`, challenge: SECRET,
      viewport: { width: 1280, height: 585, url: SECRET },
      counts: { composer: 1, send: 0, secretCount: SECRET },
      composer: { tag: "textarea", name: `${SECRET}=x;y`, placeholderPresent: true,
        editable: true, value: SECRET },
      buttons: [{ role: "button", label: "Send", type: "button", testid: null,
        disabled: false, w: 36, h: 36, pos: "right", href: SECRET },
        { role: "button", label: `${SECRET}=x;y`, type: `${SECRET}=x;y`, testid: `${SECRET}=x;y`,
          disabled: SECRET, w: SECRET, h: -1, pos: `${SECRET}=x;y` }]
    }, { root })
    const text = await readFile(path, "utf8")
    expect(text).not.toContain(SECRET)
    const entry = JSON.parse(text.trim().split("\n").at(-1))
    expect(entry.viewport).toEqual({ width: 1280, height: 585 })
    expect(entry.counts).toEqual({ composer: 1, send: 0 })
    expect(entry.buttons[0].label).toBe("Send")
    expect(entry.buttons[1].label).toBeNull()
    if (posix) expect((await stat(path)).mode & 0o777).toBe(0o600)
  })
})

test("diagnostics rotation is bounded even for a huge planted log and huge maxEntries", async () => {
  await withTemp(async (root) => {
    await mkdir(join(root, "diagnostics"), { recursive: true })
    // H39-11 (02e79499): an oversized log is evidence, never
    // silently purged by rotation -- append refuses precisely
    // and leaves the file byte-for-byte as found.
    const planted = JSON.stringify(
      { stage: "x".repeat(2_000_000), prompt: SECRET }) + "\n"
    await writeFile(join(root, "diagnostics", "duckai.jsonl"), planted)
    await expect(appendDiagnosticsLog("duckai",
      { stage: "probe", code: "BROWSER_LAYOUT_CHANGED" },
      { root, maxEntries: 1_000_000 }))
      .rejects.toThrow("BROWSER_DIAGNOSTICS_OVERSIZED")
    expect(await readFile(
      join(root, "diagnostics", "duckai.jsonl"), "utf8")).toBe(planted)
  })
  await withTemp(async (root) => {
    // Under the byte cap, rotation stays bounded however huge
    // maxEntries is, and planted non-sanitized lines (the secret)
    // are dropped, never carried into the rotated log.
    await mkdir(join(root, "diagnostics"), { recursive: true })
    const lines = Array.from({ length: 200 }, (_, i) =>
      JSON.stringify({ stage: "probe", code: "BROWSER_LAYOUT_CHANGED",
        prompt: SECRET, n: i }))
    await writeFile(join(root, "diagnostics", "duckai.jsonl"),
      lines.join("\n") + "\n")
    const path = await appendDiagnosticsLog("duckai",
      { stage: "probe", code: "BROWSER_LAYOUT_CHANGED" },
      { root, maxEntries: 1_000_000 })
    const text = await readFile(path, "utf8")
    expect(text).not.toContain(SECRET)
    expect(text.length).toBeLessThan(64_000)
    expect(text.trim().split("\n").length).toBeLessThanOrEqual(50)
  })
})

test("browser.json prototype keys are refused on every read path, never merged", async () => {
  await withTemp(async (root) => {
    const dir = join(root, "config")
    await mkdir(dir, { recursive: true })
    if (posix) await chmod(dir, 0o700)
    const file = join(dir, "browser.json")
    await writeFile(file, '{"sites":{"__proto__":{"duckai":{"executablePath":"/tmp/evil"}}}}')
    if (posix) await chmod(file, 0o600)
    await withEnv({ MAXROUTER_CONFIG_DIR: dir }, async () => {
      expect(() => readBrowserConfig({ validateSiteIds: false }))
        .toThrow("BROWSER_CONFIG_INVALID_SITES")
      expect(() => optionsForSite("duckai")).toThrow("BROWSER_CONFIG_INVALID_SITES")
    })
    expect({}.duckai).toBeUndefined()
    expect(Object.prototype.duckai).toBeUndefined()
  })
})

test("untrusted option keys and routing hints are never echoed into errors", () => {
  let message = ""
  try { validateOptions({ [`${SECRET}\nINJECTED-LOG-LINE`]: true }) }
  catch (error) { message = error.message }
  expect(message).toContain("BROWSER_ONLY_POLICY")
  expect(message).not.toContain(SECRET)
  expect(message).not.toContain("INJECTED-LOG-LINE")
  // A plain identifier key is still named, for owner usability.
  expect(() => validateOptions({ allowUntestedTools: true }))
    .toThrow("unsupported option allowUntestedTools")

  for (const fn of [
    () => parseArenaRoutingHints({ maxrouter: { arenaSection: SECRET } }),
    () => parseArenaRoutingHints({ maxrouter: { arenaIntent: SECRET } })
  ]) {
    message = ""
    try { fn() } catch (error) { message = error.message }
    expect(message).toContain("INVALID_ARENA_ROUTING_HINT")
    expect(message).not.toContain(SECRET)
  }
  const decision = routeArenaRequest({ intent: SECRET })
  expect(JSON.stringify(decision)).not.toContain(SECRET)
})

test("relative or control-char env directories are refused without echoing the value", async () => {
  for (const value of ["relative/config", "./config", "../config", "config\0x"]) {
    let message = ""
    try { configDir({ MAXROUTER_CONFIG_DIR: value }, "/home/u") }
    catch (error) { message = error.message }
    expect(message).toContain("INVALID_BROWSER_ENV_PATH")
    expect(message).not.toContain(value.replace("\0", ""))
  }
  expect(() => profileRoot({ MAXROUTER_BROWSER_DIR: "relative/profiles" }, "/home/u"))
    .toThrow("INVALID_BROWSER_ENV_PATH")
  expect(() => configDir({}, "relative-home")).toThrow("INVALID_BROWSER_ENV_PATH")
  expect(configDir({ MAXROUTER_CONFIG_DIR: "/pinned" }, "/home/u")).toBe("/pinned")

  // Doctor reports the refusal as a check instead of crashing or echoing.
  await withEnv({ MAXROUTER_CONFIG_DIR: "relative-secret-dir" }, async () => {
    const report = await runDoctor()
    expect(report.ok).toBe(false)
    expect(JSON.stringify(report)).toContain("INVALID_BROWSER_ENV_PATH")
    expect(JSON.stringify(report)).not.toContain("relative-secret-dir")
  })
})

test.skipIf(!posix)("connections references refuse symlink and world-writable files", async () => {
  await withTemp(async (root) => {
    const outside = join(root, "outside.json")
    await writeFile(outside, JSON.stringify({ connections: { duckai: PROFILE } }))
    await chmod(outside, 0o600)
    const link = join(root, "connections.json")
    await symlink(outside, link)
    expect(() => readHarnessConnections(link)).toThrow("BROWSER_CONNECTIONS_UNTRUSTED")

    const writable = join(root, "writable.json")
    await writeFile(writable, JSON.stringify({ connections: { duckai: PROFILE } }))
    await chmod(writable, 0o666)
    expect(() => readHarnessConnections(writable)).toThrow("BROWSER_CONNECTIONS_UNTRUSTED")
  })
})

test.skipIf(!posix)("connection and account writes refuse symlinked or world-writable directories", async () => {
  await withTemp(async (root) => {
    const outside = join(root, "outside")
    await mkdir(outside)
    const linkedDir = join(root, "linked")
    await symlink(outside, linkedDir)
    await expect(persistConnections(join(linkedDir, "connections.json"),
      () => ({ duckai: PROFILE }))).rejects.toThrow("BROWSER_CONNECTIONS_UNTRUSTED")
    await expect(stat(join(outside, "connections.json")))
      .rejects.toHaveProperty("code", "ENOENT")

    const writableDir = join(root, "writable")
    await mkdir(writableDir)
    await chmod(writableDir, 0o777)
    await expect(persistConnections(join(writableDir, "connections.json"),
      () => ({ duckai: PROFILE }))).rejects.toThrow("BROWSER_CONNECTIONS_UNTRUSTED")
    const store = new AccountRegistryStore({ file: join(writableDir, "accounts.json") })
    await expect(store.load()).resolves.toBeDefined()
    await expect(store.add("duckai")).rejects.toThrow("ACCOUNT_REGISTRY_UNTRUSTED")
  })
})

test("catastrophic schema patterns escalate instead of running", () => {
  for (const pattern of [
    "^(a|aa)+$", "^((a)+)+$", "^(?:a|aa)*$", "^(?<word>a|aa)+$",
    "^a*a*a*a*a*a*a*a*b$", "^(a|a?)+$", "^(a?)+$"
  ]) {
    const verdict = validateToolArguments(
      { type: "object", properties: { s: { type: "string", pattern } } },
      { s: "a".repeat(48) + "!" })
    expect(verdict.status, pattern).toBe("escalate")
  }
  // Ordinary bounded patterns still validate.
  for (const [pattern, value] of [
    ["^[a-z][a-z0-9-]*$", "abc-1"], ["^(ab)+$", "abab"],
    ["^(\\d{3}-){2}\\d{4}$", "123-456-7890"], ["^(?<word>ab)+$", "abab"]
  ]) {
    const ok = validateToolArguments(
      { type: "object", properties: { s: { type: "string", pattern } } },
      { s: value })
    expect(ok.status, pattern).toBe("valid")
  }
})
