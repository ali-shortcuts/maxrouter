// Bug-hunt cycle 21, fixer lane B regressions (H20-3/4/5):
// - H20-3: a removed-but-retained account resurrected because the
//   preserved mapping-profile marker naming its profile was never
//   cleared on remove, so the next unbound Connect reused it.
//   Removal now clears a marker naming exactly the removed
//   profile (never another account's) and reports a clear failure
//   exactly with the manual forget step.
// - H20-4: the slot-1 route parsed to accountId null, the same
//   shape as an omitted selector, so it resolved to the active
//   account instead of slot 1. Slot-1 routes now carry slot 1 and
//   resolveProviderRoute resolves slot 1 exactly or fails with
//   why/where/next step, never the active account.
// - H20-5: cookie dedupe keyed on the hostOnly split, importing a
//   host-only row and a domain row for one name/domain/path as two
//   live identities. They are one identity now: bulk keeps one
//   row, non-bulk refuses duplicate-cookie exactly.
// Fixture evidence only: temp roots and synthetic cookie values;
// no website, sign-in or live claim.
import { test, expect } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  AccountRegistryStore, addAccount, createAccountRegistry,
  mergeLegacyConnections, removeAccount, setAccountEnabled,
  setActiveAccount
} from "../../src/browser/accounts.mjs"
import { AccountManagement } from "../../src/browser/account-management.mjs"
import {
  parseProviderRoute, resolveProviderRoute
} from "../../src/browser/host-accounts.mjs"
import {
  clearPreservedMappingProfileIf, readPreservedMappingProfile,
  rememberPreservedMappingProfile
} from "../../src/browser/profiles.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const NOW = 1_700_000_000_000
async function tmpRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle21b-"))
  try { return await fn(root) } finally {
    await rm(root, { recursive: true, force: true })
  }
}
// Two gemma accounts on a temp profile root: slot 1 + slot 2 "Work",
// slot 2 active so slot 1 is removable.
async function managementFixture(root) {
  const browser = join(root, "browser")
  const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
  const management = new AccountManagement({
    store, connections: () => ({}), profileRoot: browser
  })
  await management.add("gemma", { label: "One" })
  await management.add("gemma", { label: "Work" })
  await management.setActive("gemma", 2)
  const accounts = (await store.load()).sites.gemma.accounts
  for (const account of accounts)
    await mkdir(join(browser, "gemma", account.profileId),
      { recursive: true })
  return { browser, store, management, accounts }
}

test("H20-3: removing a retained account clears its mapping marker, profile kept", async () => {
  await tmpRoot(async (root) => {
    const { browser, management, accounts } = await managementFixture(root)
    const [first] = accounts
    await rememberPreservedMappingProfile("gemma", first.profileId,
      { root: browser })
    expect(await readPreservedMappingProfile("gemma", { root: browser }))
      .toBe(first.profileId)
    const removed = await management.remove("gemma", 1,
      { confirm: true, profileDisposition: "retain" })
    expect(removed.mappingMarkerCleared).toBe(true)
    expect(removed.mappingMarkerClearFailed).toBe(false)
    expect(removed.profileRetained).toBe(true)
    // The retained profile stays on disk but no marker can
    // resurrect it on the next unbound Connect.
    expect(existsSync(join(browser, "gemma", first.profileId))).toBe(true)
    expect(await readPreservedMappingProfile("gemma", { root: browser }))
      .toBeNull()
    expect(existsSync(join(browser, "gemma", "mapping-profile.json")))
      .toBe(false)
  })
})

test("H20-3: removal never clears another account's mapping marker", async () => {
  await tmpRoot(async (root) => {
    const { browser, management, accounts } = await managementFixture(root)
    const [, work] = accounts
    await rememberPreservedMappingProfile("gemma", work.profileId,
      { root: browser })
    const removed = await management.remove("gemma", 1,
      { confirm: true, profileDisposition: "delete" })
    expect(removed.mappingMarkerCleared).toBe(false)
    expect(removed.mappingMarkerClearFailed).toBe(false)
    expect(await readPreservedMappingProfile("gemma", { root: browser }))
      .toBe(work.profileId)
  })
})

test("H20-3: delete disposition also clears the marker naming the removed profile", async () => {
  await tmpRoot(async (root) => {
    const { browser, management, accounts } = await managementFixture(root)
    const [first] = accounts
    await rememberPreservedMappingProfile("gemma", first.profileId,
      { root: browser })
    const removed = await management.remove("gemma", 1,
      { confirm: true, profileDisposition: "delete" })
    expect(removed.mappingMarkerCleared).toBe(true)
    expect(existsSync(join(browser, "gemma", first.profileId))).toBe(false)
    expect(existsSync(join(browser, "gemma", "mapping-profile.json")))
      .toBe(false)
  })
})

test("H20-3: marker clear failure is reported exactly with the forget step", async () => {
  await tmpRoot(async (root) => {
    const browser = join(root, "browser")
    const store = new AccountRegistryStore(
      { file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: browser
    })
    await management.add("gemma", { label: "One" })
    await management.add("gemma", { label: "Work" })
    await management.setActive("gemma", 2)
    // A symlinked site directory makes the marker unverifiable:
    // removal must say so exactly instead of claiming no
    // resurrection path remains.
    const elsewhere = join(root, "elsewhere")
    await mkdir(elsewhere, { recursive: true })
    await mkdir(browser, { recursive: true })
    await symlink(elsewhere, join(browser, "gemma"))
    const removed = await management.remove("gemma", 1,
      { confirm: true, profileDisposition: "retain" })
    expect(removed.mappingMarkerCleared).toBe(false)
    expect(removed.mappingMarkerClearFailed).toBe(true)
    expect(removed.mappingMarkerClearCode)
      .toBe("MAPPING_PROFILE_MARKER_CLEAR_FAILED")
    expect(removed.nextStep).toContain(
      "maxrouter forget gemma --mapping-profile --confirm")
    expect(removed.nextStep).toContain("before the next Connect")
  })
})

test("H20-3: clearPreservedMappingProfileIf matches exactly one profile", async () => {
  await tmpRoot(async (root) => {
    const browser = join(root, "browser")
    const marked = randomUUID(), other = randomUUID()
    await mkdir(join(browser, "gemma", marked), { recursive: true })
    expect(await clearPreservedMappingProfileIf("gemma", marked,
      { root: browser })).toBe(false)
    await rememberPreservedMappingProfile("gemma", marked, { root: browser })
    expect(await clearPreservedMappingProfileIf("gemma", other,
      { root: browser })).toBe(false)
    expect(await readPreservedMappingProfile("gemma", { root: browser }))
      .toBe(marked)
    expect(await clearPreservedMappingProfileIf("gemma", marked,
      { root: browser })).toBe(true)
    expect(await readPreservedMappingProfile("gemma", { root: browser }))
      .toBeNull()
  })
})

function routeFixture() {
  const profile1 = randomUUID(), profile2 = randomUUID()
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { gemma: profile1 }, { now: NOW })
  registry = addAccount(registry, "gemma",
    { label: "Work", profileId: profile2, now: NOW }).registry
  const [first, work] = registry.sites.gemma.accounts
  return { registry, first, work }
}

test("H20-4: slot-1 route resolves slot 1, never the active account", () => {
  const { registry, first, work } = routeFixture()
  const switched = setActiveAccount(registry, "gemma", work.id,
    { now: NOW }).registry
  expect(parseProviderRoute("maxrouter-gemma"))
    .toEqual({ siteId: "gemma", accountId: null, slot: 1, legacy: false })
  expect(parseProviderRoute("multiverse-gemma"))
    .toEqual({ siteId: "gemma", accountId: null, slot: 1, legacy: true })
  for (const route of ["maxrouter-gemma", "multiverse-gemma"]) {
    const resolved = resolveProviderRoute(switched, route)
    expect(resolved.id).toBe(first.id)
    expect(resolved.slot).toBe(1)
    expect(resolved.selection).toBe("slot-1")
    expect(resolved.profileId).toBeUndefined()
  }
  // Per-account route resolves its account; only the bare site ID
  // is unscoped and follows the active account, saying so.
  expect(resolveProviderRoute(switched, `maxrouter-gemma--${work.id}`).id)
    .toBe(work.id)
  const bare = resolveProviderRoute(switched, "gemma")
  expect(bare.id).toBe(work.id)
  expect(bare.selection).toBe("active")
})

test("H20-4: missing or disabled slot 1 fails exactly, no active fallback", () => {
  const { registry, first, work } = routeFixture()
  const switched = setActiveAccount(registry, "gemma", work.id,
    { now: NOW }).registry
  const removed = removeAccount(switched, "gemma", first.id,
    { profileDisposition: "retain", now: NOW }).registry
  expect(() => resolveProviderRoute(removed, "maxrouter-gemma"))
    .toThrow("BROWSER_ACCOUNT_NOT_FOUND")
  expect(() => resolveProviderRoute(removed, "maxrouter-gemma"))
    .toThrow(/never falls back to the active account/)
  expect(() => resolveProviderRoute(removed, "maxrouter-gemma"))
    .toThrow(/innerStage route-slot-1/)
  const disabled = setAccountEnabled(registry, "gemma", first.id, false,
    { now: NOW }).registry
  expect(() => resolveProviderRoute(disabled, "multiverse-gemma"))
    .toThrow("BROWSER_ACCOUNT_DISABLED")
  expect(resolveProviderRoute(disabled, "maxrouter-gemma",
    { requireEnabled: false }).id).toBe(first.id)
  expect(() => resolveProviderRoute(registry, "maxrouter-gemma--Work"))
    .toThrow(/BROWSER_ACCOUNT_INVALID.*innerStage route-parse/)
  expect(() => resolveProviderRoute(registry, "openrouter"))
    .toThrow("BROWSER_ACCOUNT_INVALID")
})

test("H20-5: hostOnly split imports one identity, later bulk row wins", () => {
  const arena = siteById("arena")
  const parse = (rows) => parseSiteCookies(JSON.stringify(rows), arena)
  // Host-only first, domain second: one row, the domain scope.
  expect(parse([
    { name: "s", value: "x", domain: "arena.ai", hostOnly: true },
    { name: "s", value: "y", domain: ".arena.ai", hostOnly: false }
  ])).toEqual([expect.objectContaining({ value: "y", domain: ".arena.ai" })])
  // Domain first, host-only second: one row, the host-only scope.
  const reversed = parse([
    { name: "s", value: "x", domain: ".arena.ai", hostOnly: false },
    { name: "s", value: "y", domain: "arena.ai", hostOnly: true }
  ])
  expect(reversed).toHaveLength(1)
  expect(reversed[0].value).toBe("y")
  expect(reversed[0].url).toBe("https://arena.ai/")
  expect(reversed[0].domain).toBeUndefined()
  // Same value under both scopes is still one identity.
  expect(parse([
    { name: "s", value: "x", domain: "arena.ai", hostOnly: true },
    { name: "s", value: "x", domain: ".arena.ai", hostOnly: false }
  ])).toEqual([expect.objectContaining({ value: "x", domain: ".arena.ai" })])
  // Identical duplicates still collapse to the first row, and a
  // different path remains a distinct cookie.
  expect(parse([
    { name: "s", value: "x", domain: "arena.ai", hostOnly: true },
    { name: "s", value: "x", domain: "arena.ai", hostOnly: true },
    { name: "s", value: "z", domain: "arena.ai", hostOnly: true, path: "/chat" }
  ])).toHaveLength(2)
})

test("H20-5: non-bulk hostOnly-split duplicate refuses duplicate-cookie", () => {
  const arena = siteById("arena")
  let caught = null
  try {
    parseSiteCookies(
      "Set-Cookie: s=x; Path=/; Secure\n"
      + "Set-Cookie: s=y; Domain=.arena.ai; Path=/; Secure", arena)
  } catch (error) { caught = error }
  expect(caught?.message).toContain("COOKIE_IMPORT_INVALID")
  expect(caught?.rule).toBe("duplicate-cookie")
})
