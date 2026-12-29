// Bug hunt cycle 78 regressions (cookies/accounts):
// H77-5 a malformed/truncated Netscape cookies.txt line was
// silently skipped: the surviving rows imported, the profile's
// existing session was cleared first, and success was reported
// for a paste whose session row may be the truncated line. A
// malformed data line now fails closed before any browser
// mutation with the exact code/rule/row/innerStage/nextStep.
// H77-10 the DevTools Application > Cookies Partition Key column
// was ignored, so a partitioned (CHIPS) cookie imported as an
// unpartitioned own-site cookie with widened scope. A non-empty
// Partition Key now refuses/drops exactly as partitioned-cookie.
// H77-6 an abort landing after the last guard check still
// committed at the registry rename, and a cancelled removal
// went on to delete the profile. The abort signal is composed
// into the mutate guard, re-checked immediately before the
// rename commit boundary and again before profile deletion; a
// cancelled operation mutates nothing, and a cancellation after
// the slot commit retains the profile exactly.
// Fixture evidence only; no live claim.
import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createSiteCookieImporter, cookieMonitorCounts, parseSiteCookies
} from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { AccountLeases, AccountRegistryStore, listAccounts }
  from "../../src/browser/accounts.mjs"

const arena = siteById("arena")
const errorOf = (fn) => {
  try { fn() } catch (error) { return error }
  return null
}
const netscapeRow = (name, value) =>
  `.arena.ai\tTRUE\t/\tTRUE\t1893456000\t${name}\t${value}`

test("H77-5: truncated Netscape line fails closed exactly, never silently skipped", () => {
  const error = errorOf(() => parseSiteCookies(
    `${netscapeRow("session", "fixture-only")}\n`
    + ".arena.ai\tTRUE\t/\tTRUE\t1893456000\tarena-auth-prod0", arena))
  expect(error?.message).toBe("COOKIE_IMPORT_INVALID")
  expect(error?.rule).toBe("malformed-netscape")
  expect(error?.rowIndex).toBe(1)
  expect(error?.innerStage).toBe("cookie-import-malformed-netscape")
  expect(error?.nextStep).toContain("nothing was applied")
  expect(error?.nextStep).toContain("left untouched")
})

test("H77-5: junk line inside a Netscape paste fails closed; comments still pass", () => {
  const junk = errorOf(() => parseSiteCookies(
    `# Netscape HTTP Cookie File\n${netscapeRow("session", "fixture-only")}\n`
    + "not-a-cookie-line", arena))
  expect(junk?.message).toBe("COOKIE_IMPORT_INVALID")
  expect(junk?.rule).toBe("malformed-netscape")
  const rows = parseSiteCookies(
    `# Netscape HTTP Cookie File\n# a comment\n`
    + `${netscapeRow("session", "fixture-only")}\n`
    + `#HttpOnly_.arena.ai\tTRUE\t/\tTRUE\t1893456000\ttheme\tdark\n`,
    arena)
  expect(rows.map((row) => row.name)).toEqual(["session", "theme"])
})

test("H77-5: importer never clears the existing session for a malformed Netscape paste", async () => {
  let cleared = 0
  let added = 0
  const importer = createSiteCookieImporter({
    clearCookies: async () => { cleared++ },
    addCookies: async () => { added++ }
  }, { goto: async () => ({ status: () => 200 }) }, arena)
  await expect(importer(
    `${netscapeRow("session", "fixture-only")}\n.arena.ai\tTRUE\t/`))
    .rejects.toThrow("COOKIE_IMPORT_INVALID")
  expect(cleared).toBe(0)
  expect(added).toBe(0)
})

const devToolsRow = (name, partitionKey) => [
  name, "fixture-only", ".arena.ai", "/", "2030-01-01T00:00:00.000Z",
  "20", "✓", "✓", "Lax", partitionKey, "Medium"
].join("\t")

test("H77-10: single DevTools row with a Partition Key refuses exactly, never widened", () => {
  const error = errorOf(() => parseSiteCookies(
    devToolsRow("session", "https://tracker.example"), arena))
  expect(error?.message).toBe("COOKIE_IMPORT_INVALID")
  expect(error?.rule).toBe("partitioned-cookie")
  expect(error?.innerStage).toBe("cookie-import-partitioned-cookie")
  expect(error?.nextStep).toContain("nothing was applied")
})

test("H77-10: bulk partitioned row drops and counts; partitioned session row refuses whole paste", () => {
  const rows = parseSiteCookies([
    devToolsRow("session", ""),
    devToolsRow("tracker", "https://tracker.example")
  ].join("\n"), arena)
  expect(rows.map((row) => row.name)).toEqual(["session"])
  expect(rows.droppedCount).toBe(1)
  expect(cookieMonitorCounts(rows).droppedPartitioned).toBe(1)
  const error = errorOf(() => parseSiteCookies([
    devToolsRow("arena-auth-prod0", "https://tracker.example"),
    devToolsRow("arena_device_id", "")
  ].join("\n"), arena))
  expect(error?.message).toBe("COOKIE_IMPORT_INVALID")
  expect(error?.rule).toBe("session-row-partitioned-cookie")
})

test("H77-10: empty Partition Key with Priority still imports unpartitioned", () => {
  const rows = parseSiteCookies(devToolsRow("session", ""), arena)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ name: "session", domain: ".arena.ai" })
  expect(rows[0].partitionKey).toBeUndefined()
})

async function fixture({ removeProfile } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c78-store-"))
  const store = new AccountRegistryStore({
    file: join(dir, "accounts.json"),
    removeProfile: removeProfile ?? (async () => {})
  })
  await store.add("gemma", { label: "One" })
  const added = await store.add("gemma", { label: "Work" })
  const [first, work] = listAccounts(added.registry, "gemma")
  return { dir, store, first, work }
}

test("H77-6: abort after the last pre-write guard refuses at the rename boundary; removal mutates nothing", async () => {
  let profileDeleted = 0
  const { dir, store, work } = await fixture({
    removeProfile: async () => { profileDeleted++ }
  })
  try {
    const before = await readFile(join(dir, "accounts.json"), "utf8")
    const controller = new AbortController()
    // Guard calls: entry, inside-lock pre-update, pre-write,
    // pre-rename. Aborting inside the pre-write call simulates
    // a cancellation landing while the temporary file is
    // written/fsynced, after the old last check.
    let guardCalls = 0
    const guard = () => { if (++guardCalls === 3) controller.abort() }
    let error = null
    try {
      await store.remove("gemma", work.id, {
        profileDisposition: "delete",
        signal: controller.signal, guard
      })
    } catch (caught) { error = caught }
    expect(error?.code).toBe("ACCOUNT_OPERATION_ABORTED")
    expect(error?.innerStage).toBe("account-remove-precommit")
    expect(error?.nextStep).toContain("was not applied")
    expect(profileDeleted).toBe(0)
    expect(await readFile(join(dir, "accounts.json"), "utf8")).toBe(before)
    const after = await store.load()
    expect(listAccounts(after, "gemma").map((a) => a.id)).toContain(work.id)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("H77-6: abort after the last pre-write guard refuses an add at the rename boundary", async () => {
  const { dir, store } = await fixture()
  try {
    const before = await readFile(join(dir, "accounts.json"), "utf8")
    const controller = new AbortController()
    let guardCalls = 0
    const guard = () => { if (++guardCalls === 3) controller.abort() }
    let error = null
    try {
      await store.add("gemma", {
        label: "Late", signal: controller.signal, guard
      })
    } catch (caught) { error = caught }
    expect(error?.code).toBe("ACCOUNT_OPERATION_ABORTED")
    expect(error?.innerStage).toBe("account-add-precommit")
    expect(await readFile(join(dir, "accounts.json"), "utf8")).toBe(before)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("H77-6: cancellation after the slot commit retains the profile, never deletes it", async () => {
  let profileDeleted = 0
  const { dir, store, work } = await fixture({
    removeProfile: async () => { profileDeleted++ }
  })
  try {
    const controller = new AbortController()
    // The tombstone commit runs after the registry rename and
    // before profile deletion: aborting there is a cancellation
    // landing between the two destructive boundaries.
    const leases = new AccountLeases()
    const beginRemoval = leases.beginRemoval.bind(leases)
    leases.beginRemoval = (siteId, accountId) => {
      const removal = beginRemoval(siteId, accountId)
      return {
        rollback: () => removal.rollback(),
        commit: () => { removal.commit(); controller.abort() }
      }
    }
    const inUse = leases
    const result = await store.remove("gemma", work.id, {
      profileDisposition: "delete",
      signal: controller.signal, inUse
    })
    expect(profileDeleted).toBe(0)
    expect(result.profileDeleted).toBe(false)
    expect(result.profileDeletionAborted).toBe(true)
    expect(result.profileDeletionFailed).toBe(true)
    expect(result.retainedProfile).not.toBeNull()
    expect(result.innerStage).toBe("account-remove-profile-precommit")
    expect(result.nextStep).toContain("retained untouched")
    const after = await store.load()
    expect(listAccounts(after, "gemma").map((a) => a.id))
      .not.toContain(work.id)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("H77-6: uncancelled removal still deletes the profile", async () => {
  let profileDeleted = 0
  const { dir, store, work } = await fixture({
    removeProfile: async () => { profileDeleted++ }
  })
  try {
    const result = await store.remove("gemma", work.id, {
      profileDisposition: "delete",
      signal: new AbortController().signal
    })
    expect(profileDeleted).toBe(1)
    expect(result.profileDeleted).toBe(true)
    expect(result.profileDeletionFailed).toBe(false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
