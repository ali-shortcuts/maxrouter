// Bug-hunt cycle 21, fixer A: findings H20-1/H20-2 from the cycle
// 20 hunter slice (accounts/cookies/profiles + config migration).
//
// H20-1: harness accounts() operations were not serialized
// (run() only bounds pending calls), so a slow list finishing
// after a concurrent remove/disable assigned its older registry
// snapshot over the newer one and the removed/disabled account
// resurrected in the host. Operations now serialize and only the
// newest executed operation's snapshot may be assigned.
// H20-2: config migration deleted the old accounts.json whenever
// a target existed, and merged browser.json/connections.json by
// spreading unvalidated shapes (corrupting sites), then deleted
// the source and reported success. Shapes are now validated
// before any merge, a differing account registry refuses, and
// every refusal preserves both files with an exact
// code/innerStage/why/next step.
import { test, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, readFile, chmod, rm }
  from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import {
  createAccountRegistry, mergeLegacyConnections, addAccount,
  setAccountEnabled, removeAccount, serializeAccountRegistry
} from "../../src/browser/accounts.mjs"
import { ensureProfileRootMigrated }
  from "../../src/browser/profiles.mjs"

const NOW = 1_700_000_000_000
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fixtureRegistry() {
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { gemma: randomUUID() }, { now: NOW })
  registry = addAccount(registry, "gemma",
    { label: "Work", profileId: randomUUID(), now: NOW }).registry
  const work = registry.sites.gemma.accounts
    .find((account) => account.label === "Work")
  return { registry, work }
}
// Durable-store double: initializeFromLegacy captures the registry
// at entry (a slow read returns that captured snapshot, exactly
// the stale-list race), mutations update the durable registry.
function fakeStore(initial, { firstReadDelayMs = 0 } = {}) {
  let durable = initial
  let reads = 0
  return {
    async load() { return durable },
    async initializeFromLegacy() {
      const captured = durable
      reads++
      if (reads === 1 && firstReadDelayMs) await delay(firstReadDelayMs)
      return { registry: captured }
    },
    async setEnabled(siteId, accountId, enabled) {
      durable = setAccountEnabled(durable, siteId, accountId, enabled,
        { now: NOW + 1 }).registry
      return { registry: durable }
    },
    async remove(siteId, accountId, options) {
      const result = removeAccount(durable, siteId, accountId, options)
      durable = result.registry
      return { registry: durable, profileDeleted: false,
        profileDeletionFailed: false }
    }
  }
}
async function withPinnedBrowserDir(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle21a-"))
  const saved = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = join(root, "browser")
  try { return await fn(root) } finally {
    if (saved === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = saved
    await rm(root, { recursive: true, force: true })
  }
}
const workIn = (harness, work) => harness.accountRegistry
  .sites.gemma.accounts.find((account) => account.id === work.id)

test("H20-1: a slow list cannot resurrect a disabled account", async () => {
  await withPinnedBrowserDir(async () => {
    const { registry, work } = fixtureRegistry()
    const harness = new BrowserHarness({
      connections: {}, accountRegistry: registry,
      accountStore: fakeStore(registry, { firstReadDelayMs: 60 })
    })
    const listing = harness.accounts({ action: "list", site: "gemma" })
    const disabling = harness.accounts(
      { action: "disable", site: "gemma", account: work.id })
    await Promise.all([listing, disabling])
    expect(workIn(harness, work)?.enabled).toBe(false)
  })
})

test("H20-1: a slow list cannot resurrect a removed account", async () => {
  await withPinnedBrowserDir(async () => {
    const { registry, work } = fixtureRegistry()
    const harness = new BrowserHarness({
      connections: {}, accountRegistry: registry,
      accountStore: fakeStore(registry, { firstReadDelayMs: 60 })
    })
    const listing = harness.accounts({ action: "list", site: "gemma" })
    const removing = harness.accounts({ action: "remove", site: "gemma",
      account: work.id, confirm: true, profileDisposition: "retain" })
    await Promise.all([listing, removing])
    expect(workIn(harness, work)).toBeUndefined()
  })
})

test("H20-1: a list after a mutation reads the newer snapshot", async () => {
  await withPinnedBrowserDir(async () => {
    const { registry, work } = fixtureRegistry()
    const harness = new BrowserHarness({
      connections: {}, accountRegistry: registry,
      accountStore: fakeStore(registry, { firstReadDelayMs: 60 })
    })
    const disabling = harness.accounts(
      { action: "disable", site: "gemma", account: work.id })
    const listing = harness.accounts({ action: "list", site: "gemma" })
    const [, listed] = await Promise.all([disabling, listing])
    expect(workIn(harness, work)?.enabled).toBe(false)
    const view = listed.sites[0].accounts
      .find((account) => account.accountId === work.id)
    expect(view.enabled).toBe(false)
    expect(view.state).toBe("disabled")
  })
})

const posix = process.platform !== "win32"
const ENV_KEYS = ["HOME", "USERPROFILE", "MAXROUTER_CONFIG_DIR",
  "MAXROUTER_BROWSER_DIR"]
async function withHome(fn) {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-cycle21a-"))
  const saved = {}
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  try { return await fn(home) } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}
const previousDir = (home) => join(home, ".config", "maxrouter")
const currentDir = (home) =>
  join(home, ".local", "share", "maxrouter", "config")
async function writeRaw(dir, name, text) {
  await mkdir(dir, { recursive: true })
  const file = join(dir, name)
  await writeFile(file, text)
  if (posix) { await chmod(dir, 0o700); await chmod(file, 0o600) }
  return file
}
const writeJson = (dir, name, value) =>
  writeRaw(dir, name, `${JSON.stringify(value, null, 2)}\n`)

test("H20-2: differing accounts.json refuses, both registries kept", async () => {
  await withHome(async (home) => {
    const { registry } = fixtureRegistry()
    const oldText = serializeAccountRegistry(registry)
    const currentText = `${JSON.stringify(
      { version: 1, sites: {} }, null, 2)}\n`
    const oldFile = await writeRaw(previousDir(home), "accounts.json",
      oldText)
    const currentFile = await writeRaw(currentDir(home), "accounts.json",
      currentText)
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBe("BROWSER_PROFILE_MIGRATION_CONFLICT")
    expect(result.innerStage).toBe("config-migration-accounts-conflict")
    expect(result.migrationDetail.file).toBe("accounts.json")
    expect(result.migrationDetail.why).toContain("differ")
    expect(result.nextStep).toContain("accounts.json")
    expect(await readFile(oldFile, "utf8")).toBe(oldText)
    expect(await readFile(currentFile, "utf8")).toBe(currentText)
  })
})

test("H20-2: identical accounts.json is redundant and migrates", async () => {
  await withHome(async (home) => {
    const { registry } = fixtureRegistry()
    const text = serializeAccountRegistry(registry)
    const oldFile = await writeRaw(previousDir(home), "accounts.json",
      text)
    const currentFile = await writeRaw(currentDir(home), "accounts.json",
      text)
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBeNull()
    expect(existsSync(oldFile)).toBe(false)
    expect(await readFile(currentFile, "utf8")).toBe(text)
  })
})

test("H20-2: wrong-shape browser.json refuses before merging", async () => {
  await withHome(async (home) => {
    const oldFile = await writeJson(previousDir(home), "browser.json",
      { sites: "gemma" })
    const currentFile = await writeJson(currentDir(home), "browser.json",
      { sites: { gemma: { timeoutMs: 1234 } } })
    const oldText = await readFile(oldFile, "utf8")
    const currentText = await readFile(currentFile, "utf8")
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBe("BROWSER_PROFILE_MIGRATION_CONFLICT")
    expect(result.innerStage).toBe("config-migration-shape")
    expect(result.migrationDetail.why).toContain("'sites' is not an object")
    expect(result.nextStep).toContain("browser.json")
    expect(await readFile(oldFile, "utf8")).toBe(oldText)
    expect(await readFile(currentFile, "utf8")).toBe(currentText)
  })
})

test("H20-2: wrong-shape connections.json refuses, source kept", async () => {
  await withHome(async (home) => {
    const oldFile = await writeJson(previousDir(home),
      "connections.json", { connections: { gemma: "not-a-profile" } })
    const currentFile = await writeJson(currentDir(home),
      "connections.json", { connections: {} })
    const oldText = await readFile(oldFile, "utf8")
    const currentText = await readFile(currentFile, "utf8")
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBe("BROWSER_PROFILE_MIGRATION_CONFLICT")
    expect(result.innerStage).toBe("config-migration-shape")
    expect(result.migrationDetail.why).toContain("not a profile id")
    expect(await readFile(oldFile, "utf8")).toBe(oldText)
    expect(await readFile(currentFile, "utf8")).toBe(currentText)
  })
})

test("H20-2: invalid JSON refuses at parse stage, both files kept", async () => {
  await withHome(async (home) => {
    const oldFile = await writeRaw(previousDir(home), "browser.json",
      "{not json\n")
    const currentFile = await writeJson(currentDir(home), "browser.json",
      { sites: { gemma: { timeoutMs: 1234 } } })
    const currentText = await readFile(currentFile, "utf8")
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBe("BROWSER_PROFILE_MIGRATION_CONFLICT")
    expect(result.innerStage).toBe("config-migration-parse")
    expect(await readFile(oldFile, "utf8")).toBe("{not json\n")
    expect(await readFile(currentFile, "utf8")).toBe(currentText)
  })
})

test("H20-2: valid shapes still merge per option, target wins", async () => {
  await withHome(async (home) => {
    await writeJson(previousDir(home), "browser.json",
      { sites: { gemma: { existingBrowser: false, channel: "chrome" } } })
    await writeJson(currentDir(home), "browser.json",
      { sites: { gemma: { channel: "msedge", timeoutMs: 99 } } })
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBeNull()
    const merged = JSON.parse(await readFile(
      join(currentDir(home), "browser.json"), "utf8"))
    expect(merged.sites.gemma).toEqual(
      { existingBrowser: false, channel: "msedge", timeoutMs: 99 })
    expect(existsSync(join(previousDir(home), "browser.json"))).toBe(false)
  })
})
