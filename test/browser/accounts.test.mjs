import { test, expect } from "bun:test"
import * as fs from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import {
  MAX_ACCOUNTS_PER_SITE, MAX_ACCOUNT_LABEL_LENGTH, MAX_ACCOUNT_REGISTRY_BYTES,
  MAX_ACCOUNT_LEASES_PER_ACCOUNT, ACCOUNT_REGISTRY_VERSION,
  AccountError, createAccountRegistry, parseAccountRegistry,
  serializeAccountRegistry, addAccount, renameAccount, setAccountEnabled,
  setActiveAccount, removeAccount, listAccounts, getAccount, resolveAccount,
  activeAccount, enabledAccounts, profileIdForAccount,
  migrateLegacyConnections, mergeLegacyConnections,
  accountProfileDir, ensureAccountProfilePath, AccountLeases,
  AccountRegistryStore, accountRegistryFile
} from "../../src/browser/accounts.mjs"
import { SITES } from "../../src/browser/sites.mjs"

const uuid = (n) => `${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`
let seq = 100
const nextId = () => uuid(seq++)
const NOW = 1_700_000_000_000

function add(registry, site, options = {}) {
  return addAccount(registry, site, {
    accountId: nextId(), profileId: nextId(), now: NOW, ...options
  })
}
function registryWith(site = "arena", count = 1, labels = []) {
  let registry = createAccountRegistry()
  const accounts = []
  for (let i = 0; i < count; i++) {
    const result = add(registry, site, labels[i] ? { label: labels[i] } : {})
    registry = result.registry
    accounts.push(result.account)
  }
  return { registry, accounts }
}
const codeOf = (fn) => {
  try { fn() } catch (error) { return error.code || error.message.split(":")[0] }
  return null
}
async function withDir(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "maxrouter-accounts-"))
  try { await run(root) } finally { await fs.rm(root, { recursive: true, force: true }) }
}

test("constants bound accounts to five per site across exactly eight sites", () => {
  expect(MAX_ACCOUNTS_PER_SITE).toBe(5)
  expect(ACCOUNT_REGISTRY_VERSION).toBe(1)
  expect(SITES).toHaveLength(8)
  const registry = createAccountRegistry()
  expect(Object.keys(registry.sites).sort()).toEqual(SITES.map((s) => s.id).sort())
  for (const site of SITES) {
    expect(registry.sites[site.id]).toEqual({ activeAccountId: null, accounts: [] })
    expect(listAccounts(registry, site.id)).toEqual([])
    expect(activeAccount(registry, site.id)).toBeNull()
  }
})

test("first enabled account becomes active; later accounts do not steal active", () => {
  const { registry, accounts } = registryWith("arena", 3)
  expect(accounts.map((a) => a.slot)).toEqual([1, 2, 3])
  expect(accounts.map((a) => a.label)).toEqual(["Account 1", "Account 2", "Account 3"])
  expect(accounts.map((a) => a.isActive)).toEqual([true, false, false])
  expect(activeAccount(registry, "arena").id).toBe(accounts[0].id)
  expect(enabledAccounts(registry, "arena")).toHaveLength(3)
})

test("public account views never expose the profile id", () => {
  const { registry, accounts } = registryWith("gemma", 1)
  for (const view of [accounts[0], getAccount(registry, "gemma", accounts[0].id),
    listAccounts(registry, "gemma")[0], activeAccount(registry, "gemma")]) {
    expect(view).not.toHaveProperty("profileId")
    expect(JSON.stringify(view)).not.toContain(profileIdForAccount(registry, "gemma", accounts[0].id))
  }
  expect(getAccount(registry, "gemma", accounts[0].id, { includeProfileId: true }).profileId)
    .toBe(profileIdForAccount(registry, "gemma", accounts[0].id))
})

test("five accounts per site maximum, independently for every site", () => {
  let registry = createAccountRegistry()
  for (const site of SITES)
    for (let i = 0; i < 5; i++) registry = add(registry, site.id).registry
  for (const site of SITES) {
    expect(listAccounts(registry, site.id)).toHaveLength(5)
    expect(codeOf(() => add(registry, site.id))).toBe("ACCOUNT_LIMIT_REACHED")
  }
  // 40 total, all profile ids and account ids unique
  const all = SITES.flatMap((s) => registry.sites[s.id].accounts)
  expect(all).toHaveLength(40)
  expect(new Set(all.map((a) => a.id)).size).toBe(40)
  expect(new Set(all.map((a) => a.profileId)).size).toBe(40)
})

test("a profile id can never be shared between accounts or sites (no cookie sharing)", () => {
  const { registry, accounts } = registryWith("arena", 1)
  const profileId = profileIdForAccount(registry, "arena", accounts[0].id)
  expect(codeOf(() => add(registry, "arena", { profileId }))).toBe("ACCOUNT_PROFILE_IN_USE")
  expect(codeOf(() => add(registry, "duckai", { profileId }))).toBe("ACCOUNT_PROFILE_IN_USE")
  expect(codeOf(() => add(registry, "duckai", { accountId: accounts[0].id })))
    .toBe("ACCOUNT_ID_IN_USE")
})

test("generated id collisions are retried a bounded number of times", () => {
  const { registry, accounts } = registryWith("arena", 1)
  const takenProfile = profileIdForAccount(registry, "arena", accounts[0].id)
  let calls = 0
  const result = addAccount(registry, "arena", {
    now: NOW,
    accountIdFactory: () => (++calls === 1 ? accounts[0].id : uuid(9001)),
    profileIdFactory: () => (calls <= 2 ? takenProfile : uuid(9002))
  })
  expect(result.account.id).toBe(uuid(9001))
  expect(codeOf(() => addAccount(registry, "arena", {
    now: NOW, accountIdFactory: () => accounts[0].id, profileIdFactory: () => uuid(9003)
  }))).toBe("ACCOUNT_ID_IN_USE")
})

test("labels are label-only: normalized, bounded, email-shaped labels refused", () => {
  let registry = createAccountRegistry()
  const ok = add(registry, "arena", { label: "  \u062d\u0633\u0627\u0628   \u06a9\u0627\u0631\u06cc  " })
  expect(ok.account.label).toBe("\u062d\u0633\u0627\u0628 \u06a9\u0627\u0631\u06cc")
  registry = ok.registry
  for (const bad of ["", "   ", "user@example.com", "a".repeat(MAX_ACCOUNT_LABEL_LENGTH + 1),
    "line\nbreak", "session=abc123", "https://example.com", "a/b", "a\\b", 42, null])
    expect(codeOf(() => add(registry, "arena", { label: bad }))).toBe("ACCOUNT_LABEL_INVALID")
  expect(codeOf(() => add(registry, "arena", { label: "\u062d\u0633\u0627\u0628 \u06a9\u0627\u0631\u06cc" })))
    .toBe("ACCOUNT_LABEL_IN_USE")
  expect(codeOf(() => add(registry, "arena", { label: "\u062d\u0633\u0627\u0628  \u06a9\u0627\u0631\u06cc" })))
    .toBe("ACCOUNT_LABEL_IN_USE")
  // Same label on another site is fine.
  expect(add(registry, "duckai", { label: "\u062d\u0633\u0627\u0628 \u06a9\u0627\u0631\u06cc" }).account.label).toBe("\u062d\u0633\u0627\u0628 \u06a9\u0627\u0631\u06cc")
})

test("default label avoids colliding with a renamed account", () => {
  const { registry } = registryWith("arena", 1, ["Account 2"])
  const result = add(registry, "arena")
  expect(result.account.slot).toBe(2)
  expect(result.account.label).not.toBe("Account 2")
})

test("rename changes only the label and updatedAt, never profile or slot", () => {
  const { registry, accounts } = registryWith("t3-chat", 2)
  const before = profileIdForAccount(registry, "t3-chat", accounts[1].id)
  const result = renameAccount(registry, "t3-chat", accounts[1].id, "Work", { now: NOW + 5 })
  expect(result.account).toMatchObject({ label: "Work", slot: 2, updatedAt: NOW + 5 })
  expect(profileIdForAccount(result.registry, "t3-chat", accounts[1].id)).toBe(before)
  expect(codeOf(() => renameAccount(result.registry, "t3-chat", accounts[0].id, "work")))
    .toBe("ACCOUNT_LABEL_IN_USE")
  expect(codeOf(() => renameAccount(registry, "t3-chat", uuid(4242), "X")))
    .toBe("ACCOUNT_NOT_FOUND")
  expect(codeOf(() => renameAccount(registry, "t3-chat", accounts[0].id, "a@b.co")))
    .toBe("ACCOUNT_LABEL_INVALID")
})

test("pure mutations never mutate their input and return frozen registries", () => {
  const { registry, accounts } = registryWith("arena", 1)
  const snapshot = serializeAccountRegistry(registry)
  add(registry, "arena")
  renameAccount(registry, "arena", accounts[0].id, "Renamed")
  setAccountEnabled(registry, "arena", accounts[0].id, false)
  expect(serializeAccountRegistry(registry)).toBe(snapshot)
  expect(Object.isFrozen(registry)).toBe(true)
  expect(Object.isFrozen(registry.sites.arena.accounts)).toBe(true)
  expect(Object.isFrozen(registry.sites.arena.accounts[0])).toBe(true)
})

test("disable/enable semantics keep exactly one active enabled account or none", () => {
  let { registry, accounts } = registryWith("infinall", 3)
  // Disabling the active account promotes the lowest-slot enabled other.
  let result = setAccountEnabled(registry, "infinall", accounts[0].id, false, { now: NOW + 1 })
  registry = result.registry
  expect(result.account.enabled).toBe(false)
  expect(activeAccount(registry, "infinall").id).toBe(accounts[1].id)
  // Disabling a non-active account leaves active alone.
  registry = setAccountEnabled(registry, "infinall", accounts[2].id, false).registry
  expect(activeAccount(registry, "infinall").id).toBe(accounts[1].id)
  // Disabling the last enabled account leaves no active account.
  registry = setAccountEnabled(registry, "infinall", accounts[1].id, false).registry
  expect(activeAccount(registry, "infinall")).toBeNull()
  expect(enabledAccounts(registry, "infinall")).toEqual([])
  // Enabling when none is active makes it active; enabling another does not steal.
  registry = setAccountEnabled(registry, "infinall", accounts[2].id, true).registry
  expect(activeAccount(registry, "infinall").id).toBe(accounts[2].id)
  registry = setAccountEnabled(registry, "infinall", accounts[0].id, true).registry
  expect(activeAccount(registry, "infinall").id).toBe(accounts[2].id)
  expect(codeOf(() => setAccountEnabled(registry, "infinall", accounts[0].id, "yes")))
    .toBe("ACCOUNT_INVALID")
})

test("a disabled first account does not become active", () => {
  const result = add(createAccountRegistry(), "g4f", { enabled: false })
  expect(result.account.isActive).toBe(false)
  expect(activeAccount(result.registry, "g4f")).toBeNull()
  const second = add(result.registry, "g4f")
  expect(activeAccount(second.registry, "g4f").id).toBe(second.account.id)
})

test("setActiveAccount requires an existing enabled account on that site", () => {
  let { registry, accounts } = registryWith("askai", 2)
  registry = setAccountEnabled(registry, "askai", accounts[1].id, false).registry
  expect(codeOf(() => setActiveAccount(registry, "askai", accounts[1].id)))
    .toBe("ACCOUNT_DISABLED")
  expect(codeOf(() => setActiveAccount(registry, "askai", uuid(777)))).toBe("ACCOUNT_NOT_FOUND")
  registry = setAccountEnabled(registry, "askai", accounts[1].id, true).registry
  const result = setActiveAccount(registry, "askai", accounts[1].id)
  expect(result.account.isActive).toBe(true)
  expect(activeAccount(result.registry, "askai").id).toBe(accounts[1].id)
})

test("resolveAccount accepts id or slot and refuses disabled by default", () => {
  let { registry, accounts } = registryWith("duckai", 2)
  expect(resolveAccount(registry, "duckai", accounts[1].id).slot).toBe(2)
  expect(resolveAccount(registry, "duckai", 2).id).toBe(accounts[1].id)
  expect(resolveAccount(registry, "duckai", { slot: 1 }).id).toBe(accounts[0].id)
  registry = setAccountEnabled(registry, "duckai", accounts[1].id, false).registry
  expect(codeOf(() => resolveAccount(registry, "duckai", 2))).toBe("ACCOUNT_DISABLED")
  expect(resolveAccount(registry, "duckai", 2, { requireEnabled: false }).id).toBe(accounts[1].id)
  for (const bad of [0, 6, 1.5, "2", null, {}, { slot: "2" }])
    expect(codeOf(() => resolveAccount(registry, "duckai", bad))).toBe("ACCOUNT_NOT_FOUND")
})

test("unknown sites are refused everywhere", () => {
  const registry = createAccountRegistry()
  for (const fn of [
    () => add(registry, "example"), () => listAccounts(registry, "../etc"),
    () => activeAccount(registry, ""), () => migrateLegacyConnections({ example: uuid(1) })
  ]) expect(codeOf(fn)).toBe("UNKNOWN_SITE")
})

test("removal refuses the active account and any in-use account", () => {
  const { registry, accounts } = registryWith("arena", 3)
  expect(codeOf(() => removeAccount(registry, "arena", accounts[0].id,
    { profileDisposition: "retain" }))).toBe("ACCOUNT_ACTIVE")
  for (const inUse of [true, new Set([accounts[1].id]), [accounts[1].id],
    (account) => account.id === accounts[1].id, { isInUse: () => true }])
    expect(codeOf(() => removeAccount(registry, "arena", accounts[1].id,
      { profileDisposition: "retain", inUse }))).toBe("ACCOUNT_IN_USE")
  expect(codeOf(() => removeAccount(registry, "arena", uuid(31337),
    { profileDisposition: "retain" }))).toBe("ACCOUNT_NOT_FOUND")
})

test("removal requires an explicit profile disposition; retain never deletes", () => {
  const { registry, accounts } = registryWith("arena", 2)
  expect(codeOf(() => removeAccount(registry, "arena", accounts[1].id)))
    .toBe("ACCOUNT_PROFILE_DISPOSITION_REQUIRED")
  expect(codeOf(() => removeAccount(registry, "arena", accounts[1].id,
    { profileDisposition: "shred" }))).toBe("ACCOUNT_PROFILE_DISPOSITION_REQUIRED")
  const profileId = profileIdForAccount(registry, "arena", accounts[1].id)
  const result = removeAccount(registry, "arena", accounts[1].id,
    { profileDisposition: "retain" })
  expect(listAccounts(result.registry, "arena")).toHaveLength(1)
  expect(result.profileDisposition).toBe("retain")
  expect(result.deletionIntent).toBeNull()
  expect(result.retainedProfile).toEqual({ siteId: "arena", profileId })
  expect(result.removed).not.toHaveProperty("profileId")
})

test("explicit delete disposition yields a deletion intent, not an implicit delete", () => {
  const { registry, accounts } = registryWith("arena", 2)
  const profileId = profileIdForAccount(registry, "arena", accounts[1].id)
  const result = removeAccount(registry, "arena", accounts[1].id,
    { profileDisposition: "delete" })
  expect(result.deletionIntent).toEqual({ siteId: "arena", profileId })
  expect(result.retainedProfile).toBeNull()
})

test("the only account can be removed after disabling it; its slot is reusable", () => {
  let { registry, accounts } = registryWith("gemma", 1)
  expect(codeOf(() => removeAccount(registry, "gemma", accounts[0].id,
    { profileDisposition: "delete" }))).toBe("ACCOUNT_ACTIVE")
  registry = setAccountEnabled(registry, "gemma", accounts[0].id, false).registry
  registry = removeAccount(registry, "gemma", accounts[0].id,
    { profileDisposition: "retain" }).registry
  expect(listAccounts(registry, "gemma")).toEqual([])
  const again = add(registry, "gemma")
  expect(again.account.slot).toBe(1)
  expect(again.account.isActive).toBe(true)
})

test("freed middle slots are reused lowest-first without disturbing others", () => {
  let { registry, accounts } = registryWith("arena", 3)
  registry = removeAccount(registry, "arena", accounts[1].id,
    { profileDisposition: "retain" }).registry
  const result = add(registry, "arena")
  expect(result.account.slot).toBe(2)
  expect(listAccounts(result.registry, "arena").map((a) => a.id))
    .toEqual([accounts[0].id, result.account.id, accounts[2].id])
})

test("migration turns each existing single profile into account 1 in place", () => {
  const legacy = { arena: uuid(5001), duckai: uuid(5002), gemma: uuid(5003) }
  const { registry, migrated } = migrateLegacyConnections(legacy,
    { now: NOW, accountIdFactory: () => nextId() })
  expect([...migrated].sort()).toEqual(["arena", "duckai", "gemma"])
  for (const [site, profileId] of Object.entries(legacy)) {
    const account = activeAccount(registry, site)
    expect(account).toMatchObject({ slot: 1, label: "Account 1", enabled: true, isActive: true })
    expect(profileIdForAccount(registry, site, account.id)).toBe(profileId)
    expect(registry.sites[site].accounts[0].origin).toBe("migrated")
    // Same directory the single-profile code already used: nothing copied/moved.
    expect(accountProfileDir("/profiles", site, registry.sites[site].accounts[0]))
      .toBe(join(resolve("/profiles"), site, profileId))
  }
  expect(listAccounts(registry, "g4f")).toEqual([])
})

test("migration is idempotent and merges beside existing accounts without stealing active", () => {
  const first = migrateLegacyConnections({ arena: uuid(6001) },
    { now: NOW, accountIdFactory: () => nextId() })
  const again = mergeLegacyConnections(first.registry, { arena: uuid(6001) },
    { now: NOW, accountIdFactory: () => nextId() })
  expect(again.migrated).toEqual([])
  expect(serializeAccountRegistry(again.registry)).toBe(serializeAccountRegistry(first.registry))

  const { registry, accounts } = registryWith("arena", 2)
  const merged = mergeLegacyConnections(registry, { arena: uuid(6002), duckai: uuid(6003) },
    { now: NOW, accountIdFactory: () => nextId() })
  expect([...merged.migrated].sort()).toEqual(["arena", "duckai"])
  expect(activeAccount(merged.registry, "arena").id).toBe(accounts[0].id)
  expect(listAccounts(merged.registry, "arena").map((a) => a.slot)).toEqual([1, 2, 3])
  expect(activeAccount(merged.registry, "duckai").slot).toBe(1)
})

test("migration refuses shared profiles, bad profile ids and a full site atomically", () => {
  expect(codeOf(() => migrateLegacyConnections({ arena: uuid(7001), duckai: uuid(7001) })))
    .toBe("ACCOUNT_PROFILE_IN_USE")
  expect(codeOf(() => migrateLegacyConnections({ arena: "not-a-uuid" })))
    .toBe("ACCOUNT_INVALID_REGISTRY")
  expect(codeOf(() => migrateLegacyConnections(null))).toBe("ACCOUNT_INVALID_REGISTRY")
  expect(codeOf(() => migrateLegacyConnections({ arena: uuid(7002), extra: uuid(7003) })))
    .toBe("UNKNOWN_SITE")
  const { registry } = registryWith("arena", 5)
  const before = serializeAccountRegistry(registry)
  expect(codeOf(() => mergeLegacyConnections(registry,
    { arena: uuid(7004), duckai: uuid(7005) }, { accountIdFactory: () => nextId() })))
    .toBe("ACCOUNT_LIMIT_REACHED")
  expect(serializeAccountRegistry(registry)).toBe(before)
  // A legacy profile already registered under another site is sharing, refused.
  const other = migrateLegacyConnections({ duckai: uuid(7006) },
    { accountIdFactory: () => nextId() }).registry
  expect(codeOf(() => mergeLegacyConnections(other, { arena: uuid(7006) },
    { accountIdFactory: () => nextId() }))).toBe("ACCOUNT_PROFILE_IN_USE")
})

test("profile directories are distinct per account and per site", () => {
  let registry = createAccountRegistry()
  const dirs = new Set()
  for (const site of SITES)
    for (let i = 0; i < 5; i++) {
      registry = add(registry, site.id).registry
      const account = registry.sites[site.id].accounts.at(-1)
      dirs.add(accountProfileDir("/root", site.id, account))
    }
  expect(dirs.size).toBe(40)
  expect(codeOf(() => accountProfileDir("/root", "arena", { profileId: "../escape" })))
    .toBe("ACCOUNT_INVALID_REGISTRY")
  expect(codeOf(() => accountProfileDir("/root", "../arena", { profileId: uuid(1) })))
    .toBe("UNKNOWN_SITE")
})

test("ensureAccountProfilePath creates a private dir and preserves existing contents", async () => {
  await withDir(async (root) => {
    const profileId = uuid(8001)
    const { registry } = migrateLegacyConnections({ arena: profileId },
      { accountIdFactory: () => nextId() })
    const account = registry.sites.arena.accounts[0]
    // Pre-existing signed-in profile contents (marker stands in for cookies).
    const dir = join(root, "arena", profileId)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(join(dir, "marker"), "keep-me")
    const path = await ensureAccountProfilePath("arena", account, { root })
    expect(path).toBe(dir)
    expect(await fs.readFile(join(dir, "marker"), "utf8")).toBe("keep-me")
    if (process.platform !== "win32")
      expect((await fs.stat(path)).mode & 0o777).toBe(0o700)
    const second = add(registry, "arena")
    const secondPath = await ensureAccountProfilePath("arena",
      second.registry.sites.arena.accounts[1], { root })
    expect(secondPath).not.toBe(path)
    expect(await fs.readdir(secondPath)).toEqual([])
  })
})

test("serialization is deterministic, bounded and round-trips strictly", () => {
  let registry = createAccountRegistry()
  for (const site of SITES)
    for (let i = 0; i < 5; i++) registry = add(registry, site.id, { label: `L${i}` }).registry
  const text = serializeAccountRegistry(registry)
  expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_ACCOUNT_REGISTRY_BYTES)
  expect(serializeAccountRegistry(parseAccountRegistry(text))).toBe(text)
  expect(serializeAccountRegistry(parseAccountRegistry(JSON.parse(text)))).toBe(text)
  expect(text).not.toContain("@")
  expect(codeOf(() => parseAccountRegistry("{nope"))).toBe("ACCOUNT_INVALID_REGISTRY")
  expect(codeOf(() => parseAccountRegistry("x".repeat(MAX_ACCOUNT_REGISTRY_BYTES + 1))))
    .toBe("ACCOUNT_INVALID_REGISTRY")
  expect(codeOf(() => parseAccountRegistry(null))).toBe("ACCOUNT_INVALID_REGISTRY")
  expect(codeOf(() => parseAccountRegistry([]))).toBe("ACCOUNT_INVALID_REGISTRY")
})

test("strict parsing rejects unknown fields, email storage and broken invariants", () => {
  const { registry, accounts } = registryWith("arena", 2)
  const mutate = (fn) => {
    const data = JSON.parse(serializeAccountRegistry(registry))
    fn(data)
    return () => parseAccountRegistry(data)
  }
  const cases = [
    (d) => { d.version = 2 },
    (d) => { d.extra = true },
    (d) => { d.sites.example = { activeAccountId: null, accounts: [] } },
    (d) => { d.sites.arena.extra = 1 },
    (d) => { d.sites.arena.accounts[0].email = "user@example.com" },
    (d) => { d.sites.arena.accounts[0].cookies = "session=secret" },
    (d) => { d.sites.arena.accounts[0].label = "user@example.com" },
    (d) => { d.sites.arena.accounts[1].slot = 1 },
    (d) => { d.sites.arena.accounts[1].slot = 6 },
    (d) => { d.sites.arena.accounts[1].id = d.sites.arena.accounts[0].id },
    (d) => { d.sites.arena.accounts[1].profileId = d.sites.arena.accounts[0].profileId },
    (d) => { d.sites.arena.accounts[1].label = d.sites.arena.accounts[0].label },
    (d) => { d.sites.arena.activeAccountId = uuid(9999) },
    (d) => { d.sites.arena.activeAccountId = null },
    (d) => { d.sites.arena.accounts[0].enabled = false },
    (d) => { d.sites.arena.accounts[0].enabled = "yes" },
    (d) => { d.sites.arena.accounts[0].origin = "imported" },
    (d) => { d.sites.arena.accounts[0].createdAt = -1 },
    (d) => { d.sites.arena.accounts[0].updatedAt = d.sites.arena.accounts[0].createdAt - 1 },
    (d) => { d.sites.arena.accounts[0].id = "not-a-uuid" },
    (d) => {
      d.sites.duckai.accounts = [{ ...d.sites.arena.accounts[0], id: uuid(9101), slot: 1 }]
      d.sites.duckai.activeAccountId = uuid(9101)
    },
    (d) => {
      for (let i = 0; i < 4; i++)
        d.sites.arena.accounts.push({ ...d.sites.arena.accounts[0],
          id: uuid(9200 + i), profileId: uuid(9300 + i), slot: 3 + i, label: `X${i}` })
    }
  ]
  for (const fn of cases) expect(codeOf(mutate(fn))).toBe("ACCOUNT_INVALID_REGISTRY")
  expect(accounts).toHaveLength(2)
  // Missing sites are filled; a __proto__ site key is an unknown site, not pollution.
  const sparse = parseAccountRegistry({ version: 1, sites: {} })
  expect(Object.keys(sparse.sites)).toHaveLength(8)
  expect(codeOf(() => parseAccountRegistry(
    '{"version":1,"sites":{"__proto__":{"activeAccountId":null,"accounts":[]}}}')))
    .toBe("ACCOUNT_INVALID_REGISTRY")
  expect({}.polluted).toBeUndefined()
})

test("errors are AccountError with stable codes and no profile ids in messages", () => {
  const { registry, accounts } = registryWith("arena", 1)
  const profileId = profileIdForAccount(registry, "arena", accounts[0].id)
  let caught
  try {
    removeAccount(registry, "arena", accounts[0].id, { profileDisposition: "delete" })
  } catch (error) { caught = error }
  expect(caught).toBeInstanceOf(AccountError)
  expect(caught.code).toBe("ACCOUNT_ACTIVE")
  expect(caught.message).not.toContain(profileId)
  expect(caught.message).not.toContain(accounts[0].id)
})

test("leases bound in-use work per account and release idempotently", () => {
  const leases = new AccountLeases()
  const id = uuid(10001)
  expect(leases.isInUse("arena", id)).toBe(false)
  const held = []
  for (let i = 0; i < MAX_ACCOUNT_LEASES_PER_ACCOUNT; i++) held.push(leases.acquire("arena", id))
  expect(leases.count("arena", id)).toBe(MAX_ACCOUNT_LEASES_PER_ACCOUNT)
  expect(codeOf(() => leases.acquire("arena", id))).toBe("ACCOUNT_LEASE_LIMIT")
  held[0].release()
  held[0].release()
  expect(leases.count("arena", id)).toBe(MAX_ACCOUNT_LEASES_PER_ACCOUNT - 1)
  const extra = leases.acquire("arena", id)
  for (const lease of held.slice(1)) lease.release()
  extra.release()
  expect(leases.isInUse("arena", id)).toBe(false)
  expect(leases.snapshot()).toEqual([])
  expect(codeOf(() => leases.acquire("example", id))).toBe("UNKNOWN_SITE")
  expect(codeOf(() => leases.acquire("arena", "nope"))).toBe("ACCOUNT_INVALID")
})

test("a held lease blocks removal through the leases object", () => {
  const { registry, accounts } = registryWith("arena", 2)
  const leases = new AccountLeases()
  const lease = leases.acquire("arena", accounts[1].id)
  expect(codeOf(() => removeAccount(registry, "arena", accounts[1].id,
    { profileDisposition: "retain", inUse: leases }))).toBe("ACCOUNT_IN_USE")
  lease.release()
  expect(removeAccount(registry, "arena", accounts[1].id,
    { profileDisposition: "retain", inUse: leases }).registry).toBeTruthy()
})

test("store: missing file loads empty without creating it; mutations persist privately", async () => {
  await withDir(async (root) => {
    const file = join(root, "config", "accounts.json")
    const store = new AccountRegistryStore({ file, now: () => NOW })
    expect(listAccounts(await store.load(), "arena")).toEqual([])
    await expect(fs.stat(file)).rejects.toHaveProperty("code", "ENOENT")
    const added = await store.add("arena", { label: "Work" })
    expect(added.account).toMatchObject({ label: "Work", slot: 1, isActive: true })
    expect(added.account).not.toHaveProperty("profileId")
    if (process.platform !== "win32")
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    const reopened = new AccountRegistryStore({ file })
    expect(listAccounts(await reopened.load(), "arena")).toHaveLength(1)
    expect(await fs.readdir(join(root, "config"))).toEqual(["accounts.json"])
  })
})

test("store: initializeFromLegacy migrates in place once and persists", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const store = new AccountRegistryStore({ file, now: () => NOW })
    const legacy = { arena: uuid(11001), gemma: uuid(11002) }
    const first = await store.initializeFromLegacy(legacy)
    expect([...first.migrated].sort()).toEqual(["arena", "gemma"])
    expect(first.persisted).toBe(true)
    const account = activeAccount(first.registry, "arena")
    expect(profileIdForAccount(first.registry, "arena", account.id)).toBe(uuid(11001))
    const second = await store.initializeFromLegacy(legacy)
    expect(second.migrated).toEqual([])
    expect(second.persisted).toBe(false)
    expect(listAccounts(await store.load(), "arena")).toHaveLength(1)
  })
})

test("store: corrupt or oversized registry is refused and never overwritten", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    await fs.writeFile(file, "{broken", { mode: 0o600 })
    const store = new AccountRegistryStore({ file })
    await expect(store.load()).rejects.toMatchObject({ code: "ACCOUNT_INVALID_REGISTRY" })
    await expect(store.add("arena")).rejects.toMatchObject({ code: "ACCOUNT_INVALID_REGISTRY" })
    expect(await fs.readFile(file, "utf8")).toBe("{broken")
    await fs.writeFile(file, "x".repeat(MAX_ACCOUNT_REGISTRY_BYTES + 1), { mode: 0o600 })
    await expect(store.load()).rejects.toMatchObject({ code: "ACCOUNT_INVALID_REGISTRY" })
  })
})

test("store: symlinked registry file is refused and its target untouched", async () => {
  await withDir(async (root) => {
    const target = join(root, "target.json")
    const file = join(root, "accounts.json")
    await fs.writeFile(target, serializeAccountRegistry(createAccountRegistry()), { mode: 0o600 })
    await fs.symlink(target, file)
    const store = new AccountRegistryStore({ file })
    await expect(store.load()).rejects.toMatchObject({ code: "ACCOUNT_REGISTRY_UNTRUSTED" })
    await expect(store.add("arena")).rejects.toMatchObject({ code: "ACCOUNT_REGISTRY_UNTRUSTED" })
    expect(parseAccountRegistry(await fs.readFile(target, "utf8")).sites.arena.accounts)
      .toEqual([])
  })
})

test("store: concurrent mutations never lose an update silently", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const a = new AccountRegistryStore({ file, now: () => NOW })
    const b = new AccountRegistryStore({ file, now: () => NOW })
    const outcomes = await Promise.allSettled([a.add("arena"), b.add("duckai")])
    const registry = await a.load()
    const present = ["arena", "duckai"].filter((s) => listAccounts(registry, s).length === 1)
    outcomes.forEach((outcome, i) => {
      if (outcome.status === "fulfilled") expect(present).toContain(i === 0 ? "arena" : "duckai")
      else expect(outcome.reason.code).toBe("ACCOUNT_REGISTRY_BUSY")
    })
    expect(present.length).toBeGreaterThanOrEqual(1)
  })
})

test("store: remove retain never calls the profile deleter; delete runs after commit", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const deletions = []
    const store = new AccountRegistryStore({
      file, now: () => NOW,
      removeProfile: async (siteId, profileId) => {
        // Registry must already be committed without the account.
        const onDisk = parseAccountRegistry(await fs.readFile(file, "utf8"))
        deletions.push({ siteId, profileId,
          stillRegistered: onDisk.sites[siteId].accounts.some((a) => a.profileId === profileId) })
      }
    })
    await store.add("arena")
    const second = await store.add("arena")
    const third = await store.add("arena")
    const retained = await store.remove("arena", second.account.id,
      { profileDisposition: "retain" })
    expect(deletions).toEqual([])
    expect(retained.profileDeleted).toBe(false)
    expect(retained.retainedProfile.siteId).toBe("arena")
    const deleted = await store.remove("arena", third.account.id,
      { profileDisposition: "delete" })
    expect(deleted.profileDeleted).toBe(true)
    expect(deletions).toHaveLength(1)
    expect(deletions[0].stillRegistered).toBe(false)
    expect(listAccounts(await store.load(), "arena")).toHaveLength(1)
  })
})

test("store: failed explicit profile deletion is reported, slot stays removed", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const store = new AccountRegistryStore({
      file, now: () => NOW,
      removeProfile: async () => { throw new Error("disk detail must not leak") }
    })
    await store.add("arena")
    const second = await store.add("arena")
    const result = await store.remove("arena", second.account.id,
      { profileDisposition: "delete" })
    expect(result.profileDeleted).toBe(false)
    expect(result.profileDeletionFailed).toBe(true)
    expect(result.retainedProfile.siteId).toBe("arena")
    expect(JSON.stringify(result)).not.toContain("disk detail")
    expect(listAccounts(await store.load(), "arena")).toHaveLength(1)
  })
})

test("store: active and leased accounts cannot be removed; file unchanged", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const leases = new AccountLeases()
    const store = new AccountRegistryStore({ file, now: () => NOW, leases })
    const first = await store.add("arena")
    const second = await store.add("arena")
    const before = await fs.readFile(file, "utf8")
    await expect(store.remove("arena", first.account.id, { profileDisposition: "delete" }))
      .rejects.toMatchObject({ code: "ACCOUNT_ACTIVE" })
    const lease = leases.acquire("arena", second.account.id)
    await expect(store.remove("arena", second.account.id, { profileDisposition: "delete" }))
      .rejects.toMatchObject({ code: "ACCOUNT_IN_USE" })
    lease.release()
    expect(await fs.readFile(file, "utf8")).toBe(before)
  })
})

test("store: rename/enable/active round-trip through disk", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const store = new AccountRegistryStore({ file, now: () => NOW })
    const first = await store.add("gemma", { label: "One" })
    const second = await store.add("gemma", { label: "Two" })
    await store.rename("gemma", second.account.id, "\u062f\u0648")
    await store.setActive("gemma", second.account.id)
    await store.setEnabled("gemma", second.account.id, false)
    const registry = await store.load()
    expect(activeAccount(registry, "gemma").id).toBe(first.account.id)
    expect(getAccount(registry, "gemma", second.account.id))
      .toMatchObject({ label: "\u062f\u0648", enabled: false })
  })
})

test("accountRegistryFile lives in the MaxRouter config directory", () => {
  expect(accountRegistryFile({ MAXROUTER_CONFIG_DIR: "/cfg" })).toBe(join("/cfg", "accounts.json"))
  expect(accountRegistryFile({ MAXROUTER_CONFIG_DIR: "/legacy" }))
    .toBe(join("/legacy", "accounts.json"))
})

test("store: explicit delete removes only that profile dir; retain keeps it", async () => {
  await withDir(async (root) => {
    const profiles = join(root, "profiles")
    const store = new AccountRegistryStore({
      file: join(root, "accounts.json"), now: () => NOW, profileRoot: profiles
    })
    const first = await store.add("arena")
    const second = await store.add("arena")
    const third = await store.add("arena")
    const registry = await store.load()
    const dirs = {}
    for (const account of [first, second, third]) {
      const internal = registry.sites.arena.accounts.find((a) => a.id === account.account.id)
      dirs[account.account.id] = await ensureAccountProfilePath("arena", internal, { root: profiles })
      await fs.writeFile(join(dirs[account.account.id], "marker"), account.account.id)
    }
    await store.remove("arena", second.account.id, { profileDisposition: "retain" })
    expect(await fs.readFile(join(dirs[second.account.id], "marker"), "utf8"))
      .toBe(second.account.id)
    const deleted = await store.remove("arena", third.account.id,
      { profileDisposition: "delete" })
    expect(deleted.profileDeleted).toBe(true)
    await expect(fs.stat(dirs[third.account.id])).rejects.toHaveProperty("code", "ENOENT")
    expect(await fs.readFile(join(dirs[first.account.id], "marker"), "utf8"))
      .toBe(first.account.id)
  })
})

test("leases are also bounded in total across accounts", () => {
  const leases = new AccountLeases()
  const held = []
  for (let account = 0; account < 4; account++)
    for (let i = 0; i < MAX_ACCOUNT_LEASES_PER_ACCOUNT; i++)
      held.push(leases.acquire("arena", uuid(12000 + account)))
  expect(held).toHaveLength(64)
  expect(codeOf(() => leases.acquire("duckai", uuid(12099)))).toBe("ACCOUNT_LEASE_LIMIT")
  expect(leases.snapshot()).toHaveLength(4)
  for (const lease of held) lease.release()
  expect(leases.snapshot()).toEqual([])
})

test("store: PID reuse cannot deadlock the registry; ancient live-PID lock is reclaimed", async () => {
  await withDir(async (root) => {
    const file = join(root, "accounts.json")
    const ancient = new Date(Date.now() - 61 * 60_000)
    await fs.writeFile(`${file}.lock`,
      JSON.stringify({ pid: process.pid, at: ancient.getTime() }))
    await fs.utimes(`${file}.lock`, ancient, ancient)
    const store = new AccountRegistryStore({ file, now: () => NOW })
    const added = await store.add("arena", { label: "Work" })
    expect(added.account).toMatchObject({ label: "Work", slot: 1 })
    // A merely-old lock naming a live PID still fails closed.
    const old = new Date(Date.now() - 11 * 60_000)
    await fs.writeFile(`${file}.lock`,
      JSON.stringify({ pid: process.pid, at: old.getTime() }))
    await fs.utimes(`${file}.lock`, old, old)
    await expect(store.add("duckai"))
      .rejects.toMatchObject({ code: "ACCOUNT_REGISTRY_BUSY" })
  })
})
