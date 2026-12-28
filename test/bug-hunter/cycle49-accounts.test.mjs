// Cycle 49 accounts: H48-1 (cancelled removal still deleted and
// reported success) and H47-2 (work/lease could start on an account
// being removed, from a stale snapshot, while its profile deleted).
import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AccountLeases, AccountRegistryStore, listAccounts
} from "../../src/browser/accounts.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"

let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-c49-accounts-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({
    sites: { gemma: { existingBrowser: false } }
  }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})

// Two gemma accounts in a temp durable store; slot 2 is removable.
async function fixture({ removeProfile } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c49-store-"))
  const leases = new AccountLeases()
  const store = new AccountRegistryStore({
    file: join(dir, "accounts.json"), leases,
    removeProfile: removeProfile ?? (async () => {})
  })
  await store.add("gemma", { label: "One" })
  const added = await store.add("gemma", { label: "Work" })
  const [first, work] = listAccounts(added.registry, "gemma")
  return { dir, leases, store, registry: added.registry, first, work }
}
const codeOf = (error) => error?.code
  ?? String(error?.message || "").split(":", 1)[0]

test("H48-1: removal aborted while queued on accountsTail never deletes and reports aborted, not success", async () => {
  const { dir, leases, store, registry, work } = await fixture()
  try {
    const harness = new BrowserHarness({
      connections: {}, accountRegistry: registry,
      accountLeases: leases, accountStore: store,
      runtimeFactory: () => ({})
    })
    // Occupy the accounts queue so the removal waits behind it.
    let releaseQueue
    harness.accountsTail = new Promise((resolve) => { releaseQueue = resolve })
    const controller = new AbortController()
    const removal = harness.accounts({
      action: "remove", site: "gemma", account: work.id,
      confirm: true, profileDisposition: "delete"
    }, controller.signal)
    controller.abort()
    releaseQueue()
    let error = null
    try { await removal } catch (caught) { error = caught }
    expect(error).not.toBeNull()
    expect(codeOf(error)).toBe("ACCOUNT_OPERATION_ABORTED")
    expect(error.innerStage).toBe("accounts-queue")
    expect(typeof error.nextStep).toBe("string")
    expect(error.nextStep.length).toBeGreaterThan(0)
    // Nothing was deleted: the account is still in the durable registry.
    const after = await store.load()
    expect(listAccounts(after, "gemma").map((a) => a.id)).toContain(work.id)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("H48-1: store removal with an already-aborted signal refuses before the destructive commit", async () => {
  const { dir, store, work } = await fixture()
  try {
    const controller = new AbortController()
    controller.abort()
    let error = null
    try {
      await store.remove("gemma", work.id, {
        profileDisposition: "delete", signal: controller.signal
      })
    } catch (caught) { error = caught }
    expect(error).not.toBeNull()
    expect(codeOf(error)).toBe("ACCOUNT_OPERATION_ABORTED")
    const after = await store.load()
    expect(listAccounts(after, "gemma").map((a) => a.id)).toContain(work.id)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("H47-2: no lease/work can start on an account while its removal is in flight or after it", async () => {
  let releaseProfileDelete, profileDeleteStarted
  const started = new Promise((resolve) => { profileDeleteStarted = resolve })
  const { dir, leases, store, registry, work } = await fixture({
    removeProfile: async () => {
      profileDeleteStarted()
      await new Promise((resolve) => { releaseProfileDelete = resolve })
    }
  })
  try {
    const harness = new BrowserHarness({
      connections: {}, accountRegistry: registry,
      accountLeases: leases, accountStore: store,
      runtimeFactory: () => ({
        acquireProfileWork: () => ({ release() {} })
      })
    })
    const removal = store.remove("gemma", work.id,
      { profileDisposition: "delete" })
    await started // registry committed, profile deletion in flight
    // The harness snapshot still names the account; work must refuse.
    let leaseError = null
    try { leases.acquire("gemma", work.id) } catch (caught) { leaseError = caught }
    expect(codeOf(leaseError)).toBe("ACCOUNT_REMOVED")
    let connectionError = null
    try { harness.connection("gemma", work.id) } catch (caught) {
      connectionError = caught
    }
    expect(codeOf(connectionError)).toBe("ACCOUNT_REMOVED")
    releaseProfileDelete()
    const result = await removal
    expect(result.profileDeleted).toBe(true)
    // Still refused after removal completes: no resurrection.
    let afterError = null
    try { leases.acquire("gemma", work.id) } catch (caught) { afterError = caught }
    expect(codeOf(afterError)).toBe("ACCOUNT_REMOVED")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("H47-2: removal refuses while work holds a lease, and a refused removal leaves the account usable", async () => {
  const { dir, leases, store, first, work } = await fixture()
  try {
    const held = leases.acquire("gemma", work.id)
    let error = null
    try {
      await store.remove("gemma", work.id, { profileDisposition: "retain" })
    } catch (caught) { error = caught }
    expect(codeOf(error)).toBe("ACCOUNT_IN_USE")
    held.release()
    // Refused removal must not tombstone: work can start again.
    const again = leases.acquire("gemma", work.id)
    again.release()
    // A removal refused for another reason (active account) also
    // leaves that account fully usable.
    let activeError = null
    try {
      await store.remove("gemma", first.id, { profileDisposition: "retain" })
    } catch (caught) { activeError = caught }
    expect(codeOf(activeError)).toBe("ACCOUNT_ACTIVE")
    const activeLease = leases.acquire("gemma", first.id)
    activeLease.release()
    const after = await store.load()
    expect(listAccounts(after, "gemma")).toHaveLength(2)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
