// Bug-hunt cycle 19, fixer lane A regressions:
// - Z1 HIGH: a notDispatched stamp on a later internal send (after
//   an earlier send in the same host turn already landed) laundered
//   dispatch truth to "never sent"; a host resending on that stamp
//   would duplicate-dispatch a landed turn. Prior-send proof must
//   force dispatchAttempted:true / automaticRetry:false / a
//   do-not-resend next step, preserving the exact innerStage, while
//   truly-never-sent turns keep notDispatched.
// - Z3 MED: a manual claim waiter that lost the claim race after
//   queueing was rejected BROWSER_CONVERSATION_BUSY at once instead
//   of re-waiting within its queue bound.
// Stub sends/entries only; no website traffic.
import { test, expect } from "bun:test"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { ConversationPool, messageKeys }
  from "../../src/browser/conversations.mjs"
import { sanitizedDispatchState, sanitizedRefusalState }
  from "../../src/browser/provider.mjs"
import { normalizeToolRequest, TOOL_CALL_OPEN, TOOL_CALL_CLOSE }
  from "../../src/browser/tool-calls.mjs"

const policy = () => normalizeToolRequest({
  tools: [{ type: "function", function: { name: "read_file", parameters: {
    type: "object", properties: { path: { type: "string" } },
    required: ["path"] } } }]
})
const malformed = `${TOOL_CALL_OPEN}\n{"name":"read_file","arguments":{path}}\n${TOOL_CALL_CLOSE}`
const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

async function fixture(sendImpl) {
  const runtime = new BrowserRuntime("gemma")
  const profile = "11111111-4111-4111-8111-111111111111"
  const pool = runtime.pool(profile)
  const page = { isClosed: () => false }
  const entry = await pool.create(page,
    { key: "cycle19a-fixture", agent: "", model: "ui-x", keys: ["k1"] })
  entry.busy = true
  const sends = []
  runtime.sendTurn = async (_page, options) => {
    sends.push(options)
    entry.submitted = true
    return sendImpl(sends.length, options)
  }
  return { runtime, pool, page, entry, sends }
}
const stamped = (message, props) => {
  const error = new Error(message)
  Object.defineProperties(error, Object.fromEntries(
    Object.entries(props).map(([name, value]) =>
      [name, { value, configurable: true }])))
  return error
}

test("Z1: repair send failing pre-dispatch after a landed host send is not laundered to notDispatched", async () => {
  const { runtime, pool, page, entry, sends } = await fixture((n) => {
    if (n === 1) return malformed
    throw stamped("BROWSER_LAYOUT_CHANGED: composer gone", {
      notDispatched: true, innerStage: "composer-fill" })
  })
  try {
    const error = await runtime.completeToolTurn({
      page, pool, entry, keys: ["k1"], prompt: "read a.txt",
      toolPolicy: policy(), sendOptions: { timeoutMs: 10_000 }
    }).then(() => null, (caught) => caught)
    expect(sends).toHaveLength(2)
    expect(error).not.toBeNull()
    expect(error.notDispatched).toBe(false)
    expect(error.dispatchAttempted).toBe(true)
    expect(error.automaticRetry).toBe(false)
    expect(error.innerStage).toBe("composer-fill")
    expect(error.nextStep).toContain("do not resend this turn")
    expect(sanitizedDispatchState(error))
      .toEqual({ dispatchAttempted: true, automaticRetry: false })
  } finally { await runtime.dispose() }
})

test("Z1: first send proven not dispatched keeps notDispatched exactly", async () => {
  const { runtime, pool, page, entry } = await fixture(() => {
    throw stamped("BROWSER_LAYOUT_CHANGED: composer gone", {
      notDispatched: true, innerStage: "composer-fill" })
  })
  try {
    const error = await runtime.completeToolTurn({
      page, pool, entry, keys: ["k1"], prompt: "read a.txt",
      toolPolicy: policy(), sendOptions: { timeoutMs: 10_000 }
    }).then(() => null, (caught) => caught)
    expect(error.notDispatched).toBe(true)
    expect(error.dispatchAttempted).toBeUndefined()
    expect(error.innerStage).toBe("composer-fill")
    expect(sanitizedDispatchState(error))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
  } finally { await runtime.dispose() }
})

test("Z1: turn-deadline expiry before a repair send asserts dispatched, never notDispatched", async () => {
  const asserts = []
  const deadline = {
    remainingMs: () => 60_000,
    challengeRemainingMs: () => 0,
    assert(stage, { dispatched } = {}) {
      asserts.push({ stage, dispatched })
      if (asserts.length === 2)
        throw stamped("BROWSER_HOST_TURN_TIMEOUT: budget spent", {
          hostTurnTimeout: true, notDispatched: true,
          dispatchAttempted: false, innerStage: "turn-deadline" })
    }
  }
  const { runtime, pool, page, entry } = await fixture(() => malformed)
  try {
    const error = await runtime.completeToolTurn({
      page, pool, entry, keys: ["k1"], prompt: "read a.txt",
      toolPolicy: policy(),
      sendOptions: { timeoutMs: 10_000, deadline }
    }).then(() => null, (caught) => caught)
    expect(asserts[0].dispatched).toBe(false)
    expect(asserts[1].dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.dispatchAttempted).toBe(true)
    expect(error.automaticRetry).toBe(false)
    expect(error.innerStage).toBe("turn-deadline")
    expect(error.nextStep).toContain("do not resend this turn")
  } finally { await runtime.dispose() }
})

test("Z1: provider faces resolve contradictory stamps to dispatched, proven-unsent stays false", () => {
  expect(sanitizedDispatchState(
    { notDispatched: true, dispatchAttempted: true, dispatchCount: 2 }))
    .toEqual({ dispatchAttempted: true, automaticRetry: false })
  expect(sanitizedDispatchState({ notDispatched: true, dispatchCount: 2 }))
    .toEqual({ dispatchAttempted: true, automaticRetry: false })
  expect(sanitizedDispatchState({ notDispatched: true }))
    .toEqual({ dispatchAttempted: false, automaticRetry: false })
  // A precise refusal laundered with notDispatched still forwards.
  const refusal = stamped("BROWSER_SITE_ERROR: refused", {
    notDispatched: true, dispatchAttempted: true, dispatchCount: 2,
    httpStatus: 418, diagnosis: "site-http-refusal" })
  expect(sanitizedRefusalState(refusal)?.dispatchAttempted).toBe(true)
  expect(sanitizedRefusalState(refusal)?.httpStatus).toBe(418)
  // A truly pre-submit refusal still forwards nothing.
  const preSubmit = stamped("BROWSER_SITE_ERROR: quota", {
    notDispatched: true, quotaGate: "limit" })
  expect(sanitizedRefusalState(preSubmit)).toBeNull()
})

async function manualFixture() {
  const pool = new ConversationPool({ maximum: 2, sharedPage: true })
  const page = { closed: false, isClosed() { return this.closed },
    async close() { this.closed = true } }
  const first = [{ role: "user", content: "hello" }]
  const entry = await pool.create(page,
    { key: "host-session", agent: "", model: "model",
      keys: messageKeys(first), messages: first })
  pool.complete(entry, messageKeys(first), "answer")
  const runtime = new BrowserRuntime("duckai", {})
  const follow = [...first, { role: "assistant", content: "answer" },
    { role: "user", content: "next" }]
  return { pool, entry, runtime, keys: messageKeys(follow) }
}

test("Z3: manual claim waiter losing the race re-waits and claims, never instant BUSY", async () => {
  const { pool, entry, runtime, keys } = await manualFixture()
  try {
    // A waiter ahead in the FIFO queue: the manual claim queues
    // behind it instead of taking the idle entry.
    const ahead = pool._enqueueWaiter(entry.claimWaiters, "entry-wait", {})
    let settled = false
    const claim = runtime.claimManualEntry(pool, entry, keys, null)
      .then((handle) => { settled = true; return handle },
        (error) => { settled = true; throw error })
    await tick()
    expect(settled).toBe(false)
    // The ahead waiter wins the race and takes the entry; waking
    // the manual waiter into a busy entry must re-wait, not BUSY.
    entry.busy = true
    pool._removeWaiter(entry.claimWaiters, ahead)
    pool._wakeEntryWaiter(entry)
    await tick()
    expect(settled).toBe(false)
    // Holder releases: the re-waiting manual claim takes the entry.
    entry.busy = false
    pool._wakeEntryWaiter(entry)
    const handle = await claim
    expect(settled).toBe(true)
    expect(entry.busy).toBe(true)
    await handle.release()
    expect(entry.busy).toBe(false)
  } finally { await runtime.dispose() }
})

test("Z3: manual claim on a busy entry without queueing refuses precise BUSY", async () => {
  const { pool, entry, runtime, keys } = await manualFixture()
  try {
    entry.busy = true
    const error = await runtime.claimManualEntry(pool, entry, keys, null)
      .then(() => null, (caught) => caught)
    expect(String(error.message)).toContain("BROWSER_CONVERSATION_BUSY")
    expect(error.innerStage).toBe("conversation-busy")
    expect(error.notDispatched).toBe(true)
    expect(error.dispatchAttempted).toBe(false)
    expect(error.nextStep).toContain("wait for the in-flight turn")
  } finally { await runtime.dispose() }
})

test("Z3: queued manual claim exhausting its bound gives up with queue-deadline stage and next step", async () => {
  const { pool, entry, runtime, keys } = await manualFixture()
  try {
    const ahead = pool._enqueueWaiter(entry.claimWaiters, "entry-wait", {})
    const error = await runtime.claimManualEntry(
      pool, entry, keys, null, { remainingMs: () => 30 })
      .then(() => null, (caught) => caught)
    expect(String(error.message)).toContain("BROWSER_QUEUE_TIMEOUT")
    expect(error.innerStage).toBe("queue-deadline")
    expect(error.notDispatched).toBe(true)
    expect(error.dispatchAttempted).toBe(false)
    expect(error.nextStep).toContain("claim queue bound")
    pool._removeWaiter(entry.claimWaiters, ahead)
  } finally { await runtime.dispose() }
})
