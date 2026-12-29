// Bug-hunt cycle 52 fixer lane C (hosts): H51-4 + H51-6.
// H51-4: the DSH bridge laundered dispatch truth — a dispatched or
// dispatch-unknown chat failure still carried the code's plain
// "nothing was sent / send a new message" guidance, and whole stamp
// spellings (dispatchedState, null dispatched/dispatchAttempted,
// notDispatched:false, nested stamps) were invisible, inviting a
// duplicate resend of a turn the website may already have.
// H51-6: cancelled/disposed account mutations (every action but
// remove) still executed and reported success when the abort or
// dispose landed while queued or mid-operation.
// Fixture evidence only; no live site/browser/Windows claim. The
// bridge module is imported directly (it needs no @deepseek-ai
// packages; only the DSH entry index.ts does).
import { describe, expect, test, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { dispatchStateOf, failureDescriptor }
  from "../../integrations/deepseek-harness/bridge.ts"
import {
  AccountLeases, AccountRegistryStore, listAccounts
} from "../../src/browser/accounts.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"

const coded = (code, stamps = {}) =>
  Object.assign(new Error(code), { code, ...stamps })

describe("H51-4 DSH dispatch truth is never laundered", () => {
  test("every stamp spelling resolves, most severe wins", () => {
    const cases = [
      [{ dispatched: true }, "dispatched"],
      [{ dispatchAttempted: true }, "dispatched"],
      [{ notDispatched: false }, "dispatched"],
      [{ dispatchState: "dispatched" }, "dispatched"],
      [{ dispatchedState: "dispatched" }, "dispatched"],
      [{ dispatchCount: 2 }, "dispatched"],
      [{ counts: { dispatchCount: 1 } }, "dispatched"],
      [{ error: { dispatched: true } }, "dispatched"],
      [{ dispatched: null }, "uncertain"],
      [{ dispatchAttempted: null }, "uncertain"],
      [{ dispatchState: "uncertain" }, "uncertain"],
      [{ dispatchedState: "unknown" }, "uncertain"],
      [{ dispatchState: "dispatched-uncertain" }, "uncertain"],
      [{ dispatchedState: "dispatch-pending" }, "uncertain"],
      [{ error: { dispatchAttempted: null } }, "uncertain"],
      // Contradictions: hard uncertainty/dispatch beats a stale
      // not-dispatched stamp on the same error.
      [{ notDispatched: true, dispatchAttempted: null }, "uncertain"],
      [{ dispatchAttempted: false, dispatchedState: "unknown" },
        "uncertain"],
      [{ notDispatched: true, dispatchCount: 1 }, "dispatched"],
      [{ notDispatched: true }, "not-dispatched"],
      [{ dispatchAttempted: false }, "not-dispatched"],
      [{ dispatchedState: "not-dispatched" }, "not-dispatched"],
      [{}, null],
      [{ dispatchCount: 0 }, null]
    ]
    for (const [stamps, expected] of cases)
      expect(dispatchStateOf(stamps), JSON.stringify(stamps))
        .toBe(expected)
  })

  test("dispatched/uncertain stamps replace resend guidance for any code", () => {
    const cases = [
      coded("BROWSER_NETWORK_DNS_FAILED",
        { dispatched: true, innerStage: "send" }),
      coded("BROWSER_LOGIN_REQUIRED",
        { dispatchAttempted: null, innerStage: "send" }),
      coded("BROWSER_RUNTIME_CLOSED", { dispatchCount: 1 }),
      coded("BROWSER_CATALOGUE_EMPTY", { dispatchedState: "unknown" }),
      coded("BROWSER_OPERATION_FAILED", { notDispatched: false })
    ]
    for (const error of cases) {
      const { message } = failureDescriptor(error)
      expect(message).toContain("do not resend this turn")
      expect(message).toContain("Next step:")
      expect(message).toContain("Inner stage:")
      expect(message).not.toContain("nothing was sent")
      expect(message).not.toContain("nothing was dispatched")
      expect(message).not.toContain("then send a new message")
    }
    // The producer's exact inner stage is preserved, not replaced.
    expect(failureDescriptor(cases[0]).message)
      .toContain("Inner stage: send.")
    // No producer stage: the descriptor names its evidence stage.
    expect(failureDescriptor(cases[2]).message)
      .toContain("Inner stage: chat-dispatch-proven.")
    expect(failureDescriptor(cases[3]).message)
      .toContain("Inner stage: chat-dispatch-unknown.")
  })

  test("unstamped post-dispatch-possible codes read uncertain, never never-sent", () => {
    for (const code of ["BROWSER_NETWORK_DNS_FAILED",
      "BROWSER_OPERATION_FAILED", "BROWSER_CANCELLED",
      "EXISTING_BROWSER_TIMEOUT", "BROWSER_UI_TIMEOUT",
      "ARENA_COMPLETION_UNPROVEN"]) {
      const { message } = failureDescriptor(coded(code))
      expect(message, code).toContain("dispatchAttempted: null")
      expect(message, code).toContain("do not resend this turn")
      expect(message, code).not.toContain("nothing was sent")
    }
  })

  test("proven not-dispatched and unstamped setup codes keep exact guidance", () => {
    const unsent = failureDescriptor(coded("BROWSER_NETWORK_DNS_FAILED",
      { notDispatched: true })).message
    expect(unsent).toContain("DNS lookup for the website failed")
    expect(unsent).toContain("nothing was sent to the website")
    const setup = failureDescriptor(
      coded("EXISTING_BROWSER_NOT_SET_UP")).message
    expect(setup).toContain("not set up yet")
    expect(setup).not.toContain("do not resend")
    const closed = failureDescriptor(coded("BROWSER_RUNTIME_CLOSED"))
      .message
    expect(closed).toContain("nothing was sent or substituted")
  })

  test("stall-paused resumable keeps resume guidance even when dispatched", () => {
    const { message } = failureDescriptor(
      coded("BROWSER_STALL_PAUSED_RESUMABLE", { dispatched: true }))
    expect(message).toContain("durable checkpoint")
    expect(message).toContain("Nothing was resent")
  })
})

let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-c52-hosts-"))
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

// Two gemma accounts (slot 2 disabled) in a temp durable store,
// plus a harness over it. `gateMerge` holds the next legacy-merge
// wait open so an abort/dispose can land mid-operation.
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c52-store-"))
  const leases = new AccountLeases()
  const store = new AccountRegistryStore({
    file: join(dir, "accounts.json"), leases,
    removeProfile: async () => {}
  })
  await store.add("gemma", { label: "One" })
  const added = await store.add("gemma", { label: "Work", enabled: false })
  const [one, work] = listAccounts(added.registry, "gemma")
  const harness = new BrowserHarness({
    connections: {}, accountRegistry: added.registry,
    accountLeases: leases, accountStore: store,
    runtimeFactory: () => ({})
  })
  const snapshot = async () => listAccounts(await store.load(), "gemma")
    .map((a) => [a.id, a.label, a.enabled, a.isActive])
  const gateMerge = () => {
    const original = store.initializeFromLegacy.bind(store)
    let release, startedResolve
    const started = new Promise((resolve) => { startedResolve = resolve })
    store.initializeFromLegacy = async (...args) => {
      store.initializeFromLegacy = original
      startedResolve()
      await new Promise((resolve) => { release = resolve })
      return original(...args)
    }
    return { started, release: () => release() }
  }
  return { dir, store, harness, one, work, snapshot, gateMerge }
}
const codeOf = (error) => error?.code
  ?? String(error?.message || "").split(":", 1)[0]
async function rejection(promise) {
  try { await promise } catch (error) { return error }
  return null
}

describe("H51-6 cancelled/disposed account mutations refuse before commit", () => {
  const mutations = [
    ["add", (f) => ({ action: "add", site: "gemma", label: "Third" })],
    ["rename", (f) => ({ action: "rename", site: "gemma",
      account: f.one.id, label: "Renamed" })],
    ["enable", (f) => ({ action: "enable", site: "gemma",
      account: f.work.id })],
    ["disable", (f) => ({ action: "disable", site: "gemma",
      account: f.one.id })],
    ["set-active", (f) => ({ action: "set-active", site: "gemma",
      account: f.work.id })]
  ]
  for (const [name, inputOf] of mutations) {
    test(`cancelled mid-operation ${name} never executes or reports success`, async () => {
      const f = await fixture()
      try {
        const before = await f.snapshot()
        const gate = f.gateMerge()
        const controller = new AbortController()
        const pending = f.harness.accounts(inputOf(f), controller.signal)
        await gate.started
        controller.abort()
        gate.release()
        const error = await rejection(pending)
        expect(error, name).not.toBeNull()
        expect(codeOf(error)).toBe("ACCOUNT_OPERATION_ABORTED")
        expect(error.innerStage).toContain("precommit")
        expect(typeof error.nextStep).toBe("string")
        expect(error.nextStep).toContain("not applied")
        expect(await f.snapshot()).toEqual(before)
      } finally { await rm(f.dir, { recursive: true, force: true }) }
    })

    test(`disposed mid-operation ${name} never executes or reports success`, async () => {
      const f = await fixture()
      try {
        const before = await f.snapshot()
        const gate = f.gateMerge()
        const pending = f.harness.accounts(inputOf(f))
        await gate.started
        await f.harness.dispose()
        gate.release()
        const error = await rejection(pending)
        expect(error, name).not.toBeNull()
        expect(codeOf(error)).toBe("BROWSER_RUNTIME_CLOSED")
        expect(error.innerStage).toContain("-disposed")
        expect(typeof error.nextStep).toBe("string")
        expect(error.nextStep).toContain("not applied")
        expect(await f.snapshot()).toEqual(before)
      } finally { await rm(f.dir, { recursive: true, force: true }) }
    })
  }

  test("cancelled while queued on accountsTail refuses at accounts-queue", async () => {
    const f = await fixture()
    try {
      const before = await f.snapshot()
      let releaseQueue
      f.harness.accountsTail =
        new Promise((resolve) => { releaseQueue = resolve })
      const controller = new AbortController()
      const pending = f.harness.accounts(
        { action: "rename", site: "gemma", account: f.one.id,
          label: "Renamed" }, controller.signal)
      controller.abort()
      releaseQueue()
      const error = await rejection(pending)
      expect(codeOf(error)).toBe("ACCOUNT_OPERATION_ABORTED")
      expect(error.innerStage).toBe("accounts-queue")
      expect(await f.snapshot()).toEqual(before)
    } finally { await rm(f.dir, { recursive: true, force: true }) }
  })

  test("disposed while queued on accountsTail refuses, never success", async () => {
    const f = await fixture()
    try {
      const before = await f.snapshot()
      let releaseQueue
      f.harness.accountsTail =
        new Promise((resolve) => { releaseQueue = resolve })
      const pending = f.harness.accounts(
        { action: "disable", site: "gemma", account: f.one.id })
      await f.harness.dispose()
      releaseQueue()
      const error = await rejection(pending)
      expect(codeOf(error)).toBe("BROWSER_RUNTIME_CLOSED")
      expect(error.innerStage).toBe("accounts-queue-disposed")
      expect(error.nextStep).toContain("list the accounts")
      expect(await f.snapshot()).toEqual(before)
    } finally { await rm(f.dir, { recursive: true, force: true }) }
  })

  test("store-level aborted add/rename refuse before commit; live rename still works", async () => {
    const f = await fixture()
    try {
      const before = await f.snapshot()
      const controller = new AbortController()
      controller.abort()
      const addError = await rejection(f.store.add("gemma",
        { label: "Third", signal: controller.signal }))
      expect(codeOf(addError)).toBe("ACCOUNT_OPERATION_ABORTED")
      expect(addError.innerStage).toBe("account-add-precommit")
      const renameError = await rejection(f.store.rename(
        "gemma", f.one.id, "Renamed", { signal: controller.signal }))
      expect(codeOf(renameError)).toBe("ACCOUNT_OPERATION_ABORTED")
      expect(renameError.innerStage).toBe("account-rename-precommit")
      expect(await f.snapshot()).toEqual(before)
      const renamed = await f.harness.accounts(
        { action: "rename", site: "gemma", account: f.one.id,
          label: "Renamed" })
      expect(renamed.account.label).toBe("Renamed")
      expect((await f.snapshot())[0][1]).toBe("Renamed")
    } finally { await rm(f.dir, { recursive: true, force: true }) }
  })
})
