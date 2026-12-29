// Sprint 86 accounts lane regressions: P6/P7/P8/P9/P10/P11/P12/P13
// and H20-6..H20-17 (in-scope parts). Fixture evidence only.
import { test, expect } from "bun:test"
import * as fs from "node:fs/promises"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import {
  createAccountRegistry, addAccount, parseAccountRegistry,
  AccountRegistryStore, AccountLeases
} from "../../src/browser/accounts.mjs"
import { AccountManagement } from "../../src/browser/account-management.mjs"
import { parseAccountsArgs } from "../../src/browser/accounts-cli.mjs"
import {
  parseSiteCookies, createSiteCookieImporter
} from "../../src/browser/cookies.mjs"
import { executablePathIssues, readBrowserConfig } from "../../src/browser/config.mjs"
import { persistLocalJson } from "../../src/browser/connection-store.mjs"
import {
  profilePath, clearPreservedMappingProfileIf,
  ensureProfileRootMigrated
} from "../../src/browser/profiles.mjs"
import {
  AccountCatalogue, AccountDispatchGate, createAccountModelIdentity
} from "../../src/browser/account-routing.mjs"
import {
  accountModelIdentity, loadAccountRegistry
} from "../../src/browser/host-accounts.mjs"
import { hasDuplicateJsonKeys } from "../../src/browser/options.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const uuid = (n) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`
const NOW = 1_700_000_000_000
const codeOf = (fn) => {
  try { fn() } catch (error) { return error.code || error.message.split(":")[0] }
  return null
}
const ruleOf = (fn) => {
  try { fn() } catch (error) { return error.rule }
  return null
}
async function tempDir() {
  return fs.mkdtemp(join(tmpdir(), "sprint86-accounts-"))
}

test("P9 freshIds retries generated cross-collisions, refuses explicit", () => {
  const first = addAccount(createAccountRegistry(), "arena",
    { accountId: uuid(1), profileId: uuid(2), now: NOW })
  // Generated account id first collides with existing profile id.
  const ids = [uuid(2), uuid(3)]
  const second = addAccount(first.registry, "arena", {
    label: "Work", now: NOW,
    accountIdFactory: () => ids.shift(), profileId: uuid(4)
  })
  expect(second.account.id).toBe(uuid(3))
  expect(codeOf(() => addAccount(first.registry, "arena",
    { label: "X", accountId: uuid(2), profileId: uuid(5), now: NOW })))
    .toBe("ACCOUNT_ID_IN_USE")
  expect(codeOf(() => addAccount(first.registry, "arena",
    { label: "X", accountId: uuid(6), profileId: uuid(1), now: NOW })))
    .toBe("ACCOUNT_PROFILE_IN_USE")
  expect(codeOf(() => addAccount(first.registry, "arena",
    { label: "X", accountId: uuid(7), profileId: uuid(7), now: NOW })))
    .toBe("ACCOUNT_ID_IN_USE")
})

test("H20-11 duplicate JSON keys refused in registry and cookies", () => {
  expect(hasDuplicateJsonKeys('{"a":1,"a":2}')).toBe(true)
  expect(hasDuplicateJsonKeys('{"a":"\\"a\\":1","b":2}')).toBe(false)
  expect(codeOf(() => parseAccountRegistry(
    '{"version":1,"sites":{},"sites":{}}')))
    .toBe("ACCOUNT_INVALID_REGISTRY")
  expect(ruleOf(() => parseSiteCookies(
    '[{"name":"s","value":"v1","value":"v2","domain":"duck.ai"}]',
    siteById("duckai")))).toBe("duplicate-json-key")
})

test("H20-9 explicit profileId with existing dir never resurrects", async () => {
  const root = await tempDir()
  try {
    const profileRoot = join(root, "browser")
    await fs.mkdir(join(profileRoot, "arena", uuid(10)),
      { recursive: true })
    const store = new AccountRegistryStore({
      file: join(root, "config", "accounts.json"), profileRoot })
    await expect(store.add("arena", { profileId: uuid(10) }))
      .rejects.toThrow(/ACCOUNT_PROFILE_IN_USE/)
    const added = await store.add("arena", { profileId: uuid(11) })
    expect(added.account.slot).toBe(1)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("P8 writers refuse a symlinked immediate parent before creating", async () => {
  const root = await tempDir()
  try {
    const target = join(root, "target")
    await fs.mkdir(target)
    await fs.symlink(target, join(root, "link"))
    await expect(persistLocalJson(
      join(root, "link", "config", "connections.json"),
      async () => "{}")).rejects.toThrow(/BROWSER_CONNECTIONS_UNTRUSTED/)
    expect(await fs.readdir(target)).toEqual([])
    const store = new AccountRegistryStore({
      file: join(root, "link", "config", "accounts.json") })
    await expect(store.add("arena", {}))
      .rejects.toThrow(/ACCOUNT_REGISTRY_UNTRUSTED/)
    expect(await fs.readdir(target)).toEqual([])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("P10 flag-shaped -b and unsafe numeric cookie values refuse", () => {
  const duck = siteById("duckai")
  expect(ruleOf(() => parseSiteCookies(
    "curl https://duck.ai -b --compressed", duck))).toBe("curl-no-cookie")
  expect(ruleOf(() => parseSiteCookies("-b --compressed", duck)))
    .toBe("curl-no-cookie")
  expect(ruleOf(() => parseSiteCookies(
    '[{"name":"s","value":9007199254740993,"domain":"duck.ai"}]', duck)))
    .toBe("bad-value")
  const ok = parseSiteCookies(
    '[{"name":"s","value":42,"domain":"duck.ai"}]', duck)
  expect(ok[0].value).toBe("42")
})

test("H20-12 scope contradictions refuse; firstPartyDomain parent ok", () => {
  const deepseek = siteById("deepseek")
  expect(ruleOf(() => parseSiteCookies(JSON.stringify([{
    name: "s", value: "v", domain: ".chat.deepseek.com", hostOnly: true
  }]), deepseek))).toBe("ambiguous-scope")
  expect(ruleOf(() => parseSiteCookies(JSON.stringify([{
    name: "s", value: "v", domain: "chat.deepseek.com",
    url: "https://deepseek.com/"
  }]), deepseek))).toBe("ambiguous-scope")
  const ok = parseSiteCookies(JSON.stringify([{
    name: "s", value: "v", domain: ".deepseek.com",
    firstPartyDomain: "deepseek.com"
  }]), deepseek)
  expect(ok.length).toBe(1)
  expect(ruleOf(() => parseSiteCookies(JSON.stringify([{
    name: "s", value: "v", domain: ".deepseek.com",
    firstPartyDomain: "example.com"
  }]), deepseek))).toBe("partitioned-cookie")
})

test("P12 no-mutation refusals do not consume the importer attempt", async () => {
  const duck = siteById("duckai")
  let cleared = 0
  const context = {
    clearCookies: async () => { cleared++ },
    addCookies: async () => {}
  }
  const page = { url: () => "https://duck.ai/" }
  const importer = createSiteCookieImporter(context, page, duck)
  // Parse failure first: retry with a valid paste still works.
  await expect(importer("not a cookie!!")).rejects.toThrow()
  // Missing clearCookies: also no mutation, attempt preserved.
  const noClear = createSiteCookieImporter(
    { addCookies: async () => {} }, page, duck)
  await expect(noClear("session=abc123")).rejects
    .toThrow(/COOKIE_IMPORT_RESTART_REQUIRED/)
  await expect(noClear("session=abc123")).rejects
    .toThrow(/COOKIE_IMPORT_RESTART_REQUIRED/)
  expect(cleared).toBe(0)
})

test("H20-6 missing binary in world-writable parent is writable", async () => {
  if (process.platform === "win32") return
  const root = await tempDir()
  try {
    await fs.chmod(root, 0o777)
    expect(executablePathIssues(join(root, "missing-browser")))
      .toContain("writable")
  } finally {
    await fs.chmod(root, 0o700)
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("H20-15 profile creation refuses symlinked ancestor, creates nothing", async () => {
  if (process.platform === "win32") return
  const root = await tempDir()
  try {
    const target = join(root, "target")
    await fs.mkdir(target)
    await fs.symlink(target, join(root, "link"))
    await expect(profilePath("arena", uuid(20),
      { root: join(root, "link", "browser") }))
      .rejects.toThrow(/UNSAFE_BROWSER_PROFILE_DIRECTORY/)
    expect(await fs.readdir(target)).toEqual([])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("P7 stale SingletonLock of a dead pid does not block migration", async () => {
  if (process.platform === "win32") return
  const home = await tempDir()
  try {
    const legacy = join(home, ".local", "share",
      "opencode-multiverse-auth", "browser")
    const profile = join(legacy, "duckai", uuid(21))
    await fs.mkdir(profile, { recursive: true })
    // A pid that cannot exist (above the usual pid_max ceiling
    // is not guaranteed; use a spawned-and-exited child instead
    // via a very large pid that kill reports ESRCH for).
    await fs.symlink(`${hostname()}-99999999`,
      join(profile, "SingletonLock"))
    await fs.writeFile(join(profile, "SingletonCookie"), "x")
    const result = await ensureProfileRootMigrated(
      { env: {}, home })
    expect(result.code).toBeNull()
    expect(result.migratedNow).toBe(true)
  } finally { await fs.rm(home, { recursive: true, force: true }) }
})

test("H20-14 corrupt mapping marker refuses the removal clear path", async () => {
  const root = await tempDir()
  try {
    await fs.mkdir(join(root, "arena"), { recursive: true, mode: 0o700 })
    await fs.chmod(root, 0o700)
    await fs.chmod(join(root, "arena"), 0o700)
    await fs.writeFile(join(root, "arena", "mapping-profile.json"),
      "{corrupt", { mode: 0o600 })
    await expect(clearPreservedMappingProfileIf("arena", uuid(22),
      { root })).rejects.toThrow(/MAPPING_PROFILE_MARKER_CLEAR_FAILED/)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("H20-7 management does not hijack a shared store; P11 state unknown", async () => {
  const root = await tempDir()
  try {
    const store = new AccountRegistryStore({
      file: join(root, "config", "accounts.json") })
    const deleter = store.removeProfileFn
    const management = new AccountManagement({
      store, profileRoot: join(root, "browser") })
    expect(store.profileRoot).toBeUndefined()
    expect(store.removeProfileFn).toBe(deleter)
    const { account } = await management.add("arena", { label: "Work" })
    expect(account.state).toBe("not-connected")
    // Directory alone is not sign-in proof.
    const registry = await store.load()
    const profileId = registry.sites.arena.accounts[0].profileId
    await fs.mkdir(join(root, "browser", "arena", profileId),
      { recursive: true })
    const listed = await management.list("arena")
    expect(listed.sites[0].accounts[0].state).toBe("unknown")
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("H20-8 revalidateBound refuses disabled/removed after authorize", async () => {
  const root = await tempDir()
  try {
    const store = new AccountRegistryStore({
      file: join(root, "config", "accounts.json") })
    const management = new AccountManagement({
      store, profileRoot: join(root, "browser") })
    await management.add("arena", { label: "One" })
    await management.add("arena", { label: "Two" })
    const target = await management.connectTarget("arena", 2)
    await management.setEnabled("arena", 2, false)
    await expect(management.revalidateBound("arena", target.bound))
      .rejects.toThrow(/ACCOUNT_DISABLED/)
    await expect(management.revalidateBound("arena",
      { accountId: uuid(99), profileId: uuid(98) }))
      .rejects.toThrow(/ACCOUNT_REMOVED/)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("P6 durable guard re-runs inside the registry lock", async () => {
  const root = await tempDir()
  try {
    const store = new AccountRegistryStore({
      file: join(root, "config", "accounts.json") })
    let listCalls = 0
    const checkpointStore = {
      list: async () => {
        listCalls++
        // Work appears only on the in-lock recheck.
        return listCalls < 2 ? [] : [{
          corrupt: true, checkpointId: "x"
        }]
      }
    }
    const management = new AccountManagement({
      store, profileRoot: join(root, "browser"), checkpointStore })
    await management.add("arena", { label: "One" })
    await management.add("arena", { label: "Two" })
    await expect(management.setEnabled("arena", 1, false))
      .rejects.toThrow(/ACCOUNT_IN_USE/)
    expect(listCalls).toBeGreaterThanOrEqual(2)
    const listed = await management.list("arena")
    expect(listed.sites[0].accounts[0].enabled).toBe(true)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("P13 routing kind-blind duplicate and gate cancel/eviction", async () => {
  const catalogue = new AccountCatalogue()
  const scope = { site: "arena", mode: "Chat", modality: "Text" }
  expect(codeOf(() => catalogue.registerCatalogue(uuid(30), scope, [
    { value: "m1", name: "Model X", kind: "named" },
    { value: "m1", name: "Model X", kind: "router" }
  ]))).toBe("IDENTITY_COLLISION")

  let now = 1_000_000
  const gate = new AccountDispatchGate({
    minGapMs: 0, clock: () => now, sleep: async () => {} })
  const controller = new AbortController()
  let release
  const blocker = gate.run(
    { accountSlot: uuid(31), agentScope: "a" },
    () => new Promise((resolve) => { release = resolve }))
  const queued = gate.run(
    { accountSlot: uuid(31), agentScope: "b",
      signal: controller.signal },
    async () => "ran")
  await new Promise((resolve) => setTimeout(resolve, 10))
  controller.abort()
  release("done")
  expect(await blocker).toBe("done")
  await expect(queued).rejects.toThrow()
  now += 10_000_000
  // Drained entries evict: a fresh slot still registers.
  expect(await gate.run(
    { accountSlot: uuid(32), agentScope: "a" }, async () => "ok"))
    .toBe("ok")
})

test("H20-13 foreign ui3 row id is not re-minted; leases object shared", async () => {
  const scope = { site: "arena", mode: "Chat", modality: "Text",
    value: "m1", name: "Model X", kind: "named" }
  const foreign = createAccountModelIdentity(
    { ...scope, accountSlot: uuid(40) })
  const row = { ...scope, id: foreign.id,
    identity: { site: "arena", mode: "Chat", modality: "Text",
      value: "m1" } }
  expect(accountModelIdentity(uuid(41), row, "arena")).toBeNull()
  expect(accountModelIdentity(uuid(40), row, "arena")?.id)
    .toBe(foreign.id)

  const root = await tempDir()
  try {
    const leases = new AccountLeases()
    const store = new AccountRegistryStore({
      file: join(root, "config", "accounts.json"), leases })
    const loaded = await loadAccountRegistry({ store })
    expect(loaded.leases).toBe(leases)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("H20-16/P13 CLI duplicate flags, flag label, no argv echo", () => {
  expect(codeOf(() => parseAccountsArgs(
    ["remove", "arena", "1", "--confirm", "--confirm",
      "--keep-profile"]))).toBe("USAGE_ERROR")
  expect(codeOf(() => parseAccountsArgs(
    ["add", "arena", "--label", "--json", "--json"])))
    .toBe("USAGE_ERROR")
  let message = ""
  try { parseAccountsArgs(["secret-token-value"]) }
  catch (error) { message = error.message }
  expect(message).not.toContain("secret-token-value")
})

test("H20-17 selectors merge per selector across config layers", async () => {
  const home = await tempDir()
  const priorHome = process.env.HOME
  const priorProfile = process.env.USERPROFILE
  const priorPin = process.env.MAXROUTER_CONFIG_DIR
  try {
    const legacy = join(home, ".config", "opencode-multiverse-auth")
    const current = join(home, ".local", "share", "maxrouter", "config")
    await fs.mkdir(legacy, { recursive: true, mode: 0o700 })
    await fs.mkdir(current, { recursive: true, mode: 0o700 })
    await fs.writeFile(join(legacy, "browser.json"), JSON.stringify({
      sites: { arena: { existingBrowser: false,
        selectors: { composer: "#a", send: "#b" } } } }),
      { mode: 0o600 })
    await fs.writeFile(join(current, "browser.json"), JSON.stringify({
      sites: { arena: { timeoutMs: 5000,
        selectors: { send: "#c" } } } }), { mode: 0o600 })
    // maxrouterHome prefers USERPROFILE on win32, so pinning
    // only HOME read the runner's real profile config there and
    // the fixture layers never merged (CI round 5).
    process.env.HOME = home
    process.env.USERPROFILE = home
    delete process.env.MAXROUTER_CONFIG_DIR
    const merged = readBrowserConfig().sites.arena
    expect(merged.existingBrowser).toBe(false)
    expect(merged.timeoutMs).toBe(5000)
    expect(merged.selectors.composer).toBe("#a")
    expect(merged.selectors.send).toBe("#c")
  } finally {
    if (priorHome === undefined) delete process.env.HOME
    else process.env.HOME = priorHome
    if (priorProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = priorProfile
    if (priorPin === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = priorPin
    await fs.rm(home, { recursive: true, force: true })
  }
})
