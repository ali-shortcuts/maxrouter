import { test, expect } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createHostTurnDeadline, completionStableMs, busyStuckStableMs,
  reconcileStableMs, DEFAULT_QUEUE_WAIT_MS
} from "../../src/browser/turn-deadline.mjs"
import { detectProseActionClaim, observeAnswer, createAgentGuardState }
  from "../../src/browser/agent-guards.mjs"
import { normalizeToolRequest } from "../../src/browser/tool-calls.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { reconcileAfterStall } from "../../src/browser/stall.mjs"
import { ConversationPool, digest, messageKeys }
  from "../../src/browser/conversations.mjs"
import { BrowserRuntime, validateOptions } from "../../src/browser/runtime.mjs"
import { responseFor } from "../../src/browser/provider.mjs"

const tools = [{ type: "function", function: {
  name: "edit_file",
  parameters: { type: "object", properties: { path: { type: "string" } },
    required: ["path"], additionalProperties: false }
} }]
const policy = () => normalizeToolRequest({ tools })

// Persian fake-completion fixtures (escaped per project language policy):
// "now everything works", "everything works", "now everything works
// correctly", "now it works", "everything became correct".
const FA_FAKE = [
  "\u062d\u0627\u0644\u0627 \u0647\u0645\u0647\u200c\u0686\u06cc\u0632 \u06a9\u0627\u0631 \u0645\u06cc\u200c\u06a9\u0646\u062f.",
  "\u0647\u0645\u0647 \u0686\u06cc\u0632 \u06a9\u0627\u0631 \u0645\u06cc\u200c\u06a9\u0646\u062f.",
  "\u0627\u0644\u0627\u0646 \u0647\u0645\u0647\u200c\u0686\u06cc\u0632 \u062f\u0631\u0633\u062a \u06a9\u0627\u0631 \u0645\u06cc\u200c\u06a9\u0646\u062f.",
  "\u062d\u0627\u0644\u0627 \u06a9\u0627\u0631 \u0645\u06cc\u200c\u06a9\u0646\u062f.",
  "\u0647\u0645\u0647\u200c\u0686\u06cc\u0632 \u062f\u0631\u0633\u062a \u0634\u062f."
]
// Conditional / negated / explanatory Persian stays a legit final answer.
const FA_LEGIT = [
  "\u0627\u06af\u0631 \u0647\u0645\u0647\u200c\u0686\u06cc\u0632 \u06a9\u0627\u0631 \u0645\u06cc\u200c\u06a9\u0646\u062f\u060c \u0627\u062f\u0627\u0645\u0647 \u0628\u062f\u0647.",
  "\u062d\u0627\u0644\u0627 \u0647\u0645\u0647\u200c\u0686\u06cc\u0632 \u06a9\u0627\u0631 \u0646\u0645\u06cc\u200c\u06a9\u0646\u062f.",
  "\u0627\u06cc\u0646 \u0645\u062b\u0627\u0644 \u0646\u0634\u0627\u0646 \u0645\u06cc\u200c\u062f\u0647\u062f \u06a9\u0647 \u0647\u0645\u0647\u200c\u0686\u06cc\u0632 \u06a9\u0627\u0631 \u0645\u06cc\u200c\u06a9\u0646\u062f."
]

test("host-turn deadline: one active budget, one shared challenge credit", () => {
  let now = 1_000_000
  const deadline = createHostTurnDeadline({
    timeoutMs: 120_000, captchaWaitMs: 300_000, now: () => now })
  // Queue + prep burn the same active budget as generation/repair/chunk.
  now += 30_000
  expect(deadline.remainingMs()).toBe(90_000)
  // A challenge pause earns wall-clock credit, capped in total across
  // every flap: clearing and reappearing never mints a fresh window.
  let end = deadline.beginChallenge()
  now += 200_000
  end()
  expect(deadline.remainingMs()).toBe(90_000)
  expect(deadline.challengeRemainingMs()).toBe(100_000)
  end = deadline.beginChallenge()
  now += 150_000
  end()
  // Credit exhausted at 300s total; the extra 50s ate active budget.
  expect(deadline.challengeRemainingMs()).toBe(0)
  expect(deadline.remainingMs()).toBe(40_000)
  now += 40_000
  expect(deadline.expired()).toBe(true)
  const error = deadline.timeoutError("repair", { dispatched: true })
  expect(error.message).toContain("BROWSER_HOST_TURN_TIMEOUT")
  expect(error.hostTurnTimeout).toBe(true)
  expect(error.browserStage).toBe("repair")
  expect(error.dispatchAttempted).toBe(true)
  expect(error.automaticRetry).toBe(false)
  const preDispatch = deadline.timeoutError("queued", { dispatched: false })
  expect(preDispatch.notDispatched).toBe(true)
  expect(() => deadline.assert("chunk", { dispatched: false }))
    .toThrow(/BROWSER_HOST_TURN_TIMEOUT/)
})

test("host-turn deadline: plugin pacing wait earns bounded credit", () => {
  let now = 0
  const deadline = createHostTurnDeadline({
    timeoutMs: 12_000, captchaWaitMs: 300_000, now: () => now })
  // Dispatch stagger / lane queue: wall clock passes, active budget does not.
  const end = deadline.beginPacing()
  now += 8_000
  end()
  expect(deadline.remainingMs()).toBe(12_000)
  expect(deadline.challengeRemainingMs()).toBe(300_000)
  // Pacing pool is capped: excess queueing burns active budget again.
  const end2 = deadline.beginPacing()
  now += 70_000
  end2()
  expect(deadline.remainingMs()).toBe(0)
  expect(deadline.expired()).toBe(true)
})

test("turnTimeoutMs is a validated total-budget override", () => {
  expect(() => validateOptions({ turnTimeoutMs: 60_000 })).not.toThrow()
  expect(() => validateOptions({ turnTimeoutMs: 10 })).toThrow()
  expect(() => validateOptions({ turnTimeoutMs: 1.5 })).toThrow()
  let now = 0
  const deadline = createHostTurnDeadline({
    timeoutMs: 120_000, turnTimeoutMs: 45_000, captchaWaitMs: 10_000,
    now: () => now })
  expect(deadline.remainingMs()).toBe(45_000)
})

test("false-final silence thresholds: no explicit done means a long pause proof", () => {
  // Explicit terminal marker: short stability is corroborated.
  expect(completionStableMs({ explicitDone: true, sawBusy: true })).toBeLessThanOrEqual(1000)
  // Busy-detach only (Duck/Gemma shape): a 1.1s burst pause must not final.
  expect(completionStableMs({ explicitDone: false, sawBusy: true })).toBeGreaterThanOrEqual(5000)
  // Never saw busy and no done: weakest evidence, longest silence.
  expect(completionStableMs({ explicitDone: false, sawBusy: false })).toBeGreaterThanOrEqual(8000)
  // Stop stuck visible: text stability alone needs a long silence.
  expect(busyStuckStableMs({ textChanged: true })).toBeGreaterThanOrEqual(30_000)
  expect(busyStuckStableMs({ textChanged: false })).toBeGreaterThanOrEqual(30_000)
  // Reconcile: never landed on 2 reads / 400ms.
  expect(reconcileStableMs({ explicitDone: false })).toBeGreaterThanOrEqual(3000)
  expect(reconcileStableMs({ explicitDone: true })).toBeGreaterThanOrEqual(1500)
  expect(DEFAULT_QUEUE_WAIT_MS).toBeGreaterThan(0)
  expect(DEFAULT_QUEUE_WAIT_MS).toBeLessThanOrEqual(600_000)
})

test("fake-completion auto phrases EN/FA with zero tools are repaired, never done", () => {
  for (const text of [
    "Everything works now.",
    "Everything is working now.",
    "Now everything works.",
    "It all works now.",
    "All working now.",
    "Everything works.",
    "The fix works now.",
    "Done — everything works now.",
    ...FA_FAKE
  ]) {
    const found = detectProseActionClaim(text,
      { policy: policy(), toolCallsCompleted: 0 })
    expect(found.kind).toBe("repair")
    expect(found.acceptedAsDone).toBe(false)
    const observed = observeAnswer(createAgentGuardState(), text,
      { policy: policy(), toolCallsCompleted: 0 })
    expect(observed.decision.action).toBe("repair")
    expect(observed.decision.acceptedAsDone).toBe(false)
  }
})

test("legit final answers are preserved around fake-completion phrases", () => {
  for (const text of [
    "If everything works now, continue to the next step.",
    "Everything should work now once you restart the app.",
    "Does everything work now?",
    "The log line \"everything works now\" is printed by the health check.",
    "In this example, everything works now because the cache is warm.",
    "Everything does not work now; the error is in the config.",
    "Here is why the parser rejects empty input.",
    ...FA_LEGIT
  ]) {
    expect(detectProseActionClaim(text,
      { policy: policy(), toolCallsCompleted: 0 }).kind).toBe("text")
  }
  // After a successful tool result the same summary is substantiated.
  expect(detectProseActionClaim("Everything works now.",
    { policy: policy(), toolCallsCompleted: 1 }).kind).toBe("text")
  // No tools enabled: ordinary chat is not policed.
  expect(detectProseActionClaim("Everything works now.", {}).kind).toBe("text")
})

async function stallFixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-timing-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const checkpoint = await store.create({
    siteId: "duckai", profileId: "11111111-2222-4333-8444-555555555555",
    conversationKey: "session-1", agent: "coding-agent",
    modelId: "ui-abc123", phase: "awaiting-tool-result",
    messageKeys: messageKeys([
      { role: "user", content: "refactor" },
      { role: "assistant", content: "tool call" }]),
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" },
    // Answer 1 ("tool call") is recorded history, as at a real
    // checkpoint boundary; reconcile expectedAnswers=1 must agree
    // with the recorded answerCount (H75-2).
    answerHashes: [digest("tool call")]
  })
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  await store.transition("duckai", checkpoint.checkpointId, "dispatched-uncertain")
  const current = await store.load("duckai", checkpoint.checkpointId)
  return { store, checkpoint: current, clock: () => now,
    sleep: async (ms) => { now += ms }, advance: (ms) => { now += ms } }
}

test("reconcile: a partial that resumes after 400ms is never landed", async () => {
  const { store, checkpoint, clock, sleep } = await stallFixture()
  let reads = 0
  const inspect = async () => {
    reads++
    // Partial holds for the first reads, then generation resumes.
    return reads <= 2
      ? { answers: 2, lastAnswer: "partial ans", busy: false,
          challenge: false, errors: 0, composerValue: "", done: null }
      : { answers: 2, lastAnswer: "partial answer completed later",
          busy: true, challenge: false, errors: 0, composerValue: "",
          done: null }
  }
  await expect(reconcileAfterStall({
    store, checkpoint, inspect, expectedAnswers: 1, clock, sleep
  })).rejects.toThrow(/BROWSER_TURN_UNCERTAIN/)
  expect(reads).toBeGreaterThanOrEqual(3)
  expect((await store.load("duckai", checkpoint.checkpointId)).phase)
    .toBe("dispatched-uncertain")
})

test("reconcile: landed needs >=3 reads spanning the silence window", async () => {
  const { store, checkpoint, clock, sleep } = await stallFixture()
  const started = clock()
  let reads = 0
  const reconciled = await reconcileAfterStall({
    store, checkpoint, expectedAnswers: 1, clock, sleep,
    inspect: async () => { reads++; return {
      answers: 2, lastAnswer: "final answer", busy: false,
      challenge: false, errors: 0, composerValue: "", done: null } }
  })
  expect(reconciled.outcome).toBe("landed")
  expect(reads).toBeGreaterThanOrEqual(3)
  expect(clock() - started).toBeGreaterThanOrEqual(3000)
})

test("reconcile: exact draft is not proof on a quick read (duplicate guard)", async () => {
  const { store, checkpoint, clock, sleep } = await stallFixture()
  const draft = "tool result: tests pass"
  let reads = 0
  // Draft sits in the composer briefly, then the delayed submit lands:
  // busy + a new answer. Declaring not-dispatched on read 1 would resend.
  const inspect = async () => {
    reads++
    return reads <= 2
      ? { answers: 1, lastAnswer: "tool call", busy: false,
          challenge: false, errors: 0, composerValue: draft, done: null }
      : { answers: 2, lastAnswer: "working", busy: true,
          challenge: false, errors: 0, composerValue: "", done: null }
  }
  await expect(reconcileAfterStall({
    store, checkpoint, inspect, expectedAnswers: 1,
    draftHash: digest(draft), clock, sleep
  })).rejects.toThrow(/BROWSER_TURN_UNCERTAIN/)
  expect((await store.load("duckai", checkpoint.checkpointId)).phase)
    .toBe("dispatched-uncertain")
})

test("reconcile: stable exact draft over the window proves not-dispatched", async () => {
  const { store, checkpoint, clock, sleep } = await stallFixture()
  const draft = "tool result: tests pass"
  const started = clock()
  let reads = 0
  const ready = await reconcileAfterStall({
    store, checkpoint, expectedAnswers: 1, draftHash: digest(draft),
    clock, sleep,
    inspect: async () => { reads++; return {
      answers: 1, lastAnswer: "tool call", busy: false,
      challenge: false, errors: 0, composerValue: draft, done: null } }
  })
  expect(ready.outcome).toBe("not-dispatched")
  expect(reads).toBeGreaterThanOrEqual(3)
  expect(clock() - started).toBeGreaterThanOrEqual(3000)
})

test("pool claim queue has a time cap and the waiter never claims later", async () => {
  const pool = new ConversationPool({ maximum: 1 })
  const first = await pool.claim(
    { key: "k1", agent: "", model: "m", keys: ["a"], messages: [{ role: "user", content: "a" }] }, {})
  let claimed = false
  const waiting = pool.claim(
    { key: "k2", agent: "", model: "m", keys: ["b"], messages: [{ role: "user", content: "b" }] },
    { queueTimeoutMs: 30 }).then(() => { claimed = true })
  await expect(waiting).rejects.toThrow(/BROWSER_QUEUE_TIMEOUT/)
  first.release()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(claimed).toBe(false)
})

test("runtime serial queue has a time cap; expired work never starts", async () => {
  const runtime = new BrowserRuntime("duckai", {})
  const profile = "11111111-2222-4333-8444-555555555555"
  let releaseFirst
  const first = runtime.serial(profile,
    () => new Promise((resolve) => { releaseFirst = resolve }))
  let secondRan = false
  const second = runtime.serial(profile,
    async () => { secondRan = true }, null, { queueTimeoutMs: 30 })
  await expect(second).rejects.toThrow(/BROWSER_QUEUE_TIMEOUT/)
  releaseFirst()
  await first
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(secondRan).toBe(false)
})

test("probe lane queue has a time cap; expired probe never dispatches", async () => {
  const runtime = new BrowserRuntime("duckai", {})
  const profile = "11111111-2222-4333-8444-555555555555"
  const releases = []
  const running = []
  for (let i = 0; i < 4; i++)
    running.push(runtime.parallelProbe(profile,
      () => new Promise((resolve) => releases.push(resolve))))
  let fifthRan = false
  const fifth = runtime.parallelProbe(profile,
    async () => { fifthRan = true }, null, null, { queueTimeoutMs: 30 })
  await expect(fifth).rejects.toThrow(/BROWSER_QUEUE_TIMEOUT/)
  for (const release of releases) release()
  await Promise.all(running)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(fifthRan).toBe(false)
})

test("streaming is honestly labelled buffered, never native token streaming", async () => {
  const streamed = responseFor("hello", "m", true, "conv-1")
  expect(streamed.headers.get("x-maxrouter-streaming")).toBe("buffered")
  expect(streamed.headers.get("x-maxrouter-native-streaming")).toBe("false")
  const plain = responseFor("hello", "m", false, "conv-1")
  expect(plain.headers.get("x-maxrouter-streaming")).toBe("buffered")
})

test("repair sends share the host-turn deadline, never a fresh per-send budget", { timeout: 15_000 }, async () => {
  const { normalizeToolRequest, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } =
    await import("../../src/browser/tool-calls.mjs")
  const policy = normalizeToolRequest({
    tools: [{ type: "function", function: { name: "read_file", parameters: {
      type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
  })
  const malformed = `${TOOL_CALL_OPEN}\n{"name":"read_file","arguments":{path}}\n${TOOL_CALL_CLOSE}`
  const runtime = new BrowserRuntime("gemma")
  try {
    const pool = runtime.pool("33333333-4333-4333-8333-333333333333")
    const page = { isClosed: () => false }
    const entry = await pool.create(page, { key: "deadline-repair", agent: "", model: "ui-x", keys: ["k1"] })
    entry.busy = true
    const sends = []
    runtime.sendTurn = async (_page, options) => {
      sends.push(options)
      entry.submitted = true
      await new Promise((resolve) => setTimeout(resolve, 700))
      return malformed
    }
    const started = Date.now()
    const error = await runtime.completeToolTurn({
      page, pool, entry, keys: ["k1"], prompt: "read a.txt", toolPolicy: policy,
      sendOptions: { timeoutMs: 10_000, turnTimeoutMs: 1200, expectedModel: null }
    }).then(() => null, (e) => e)
    // Original + one repair fit the 1.2s total; the second repair is
    // refused by the deadline instead of minting a fresh 10s budget.
    expect(error.message).toContain("BROWSER_HOST_TURN_TIMEOUT")
    // Two sends already landed, so the deadline refusal must never claim
    // not-dispatched (that would invite a duplicate resend).
    expect(error.notDispatched).toBe(false)
    expect(error.dispatchAttempted).toBe(true)
    expect(sends).toHaveLength(2)
    expect(sends[1].timeoutMs).toBeLessThan(1000)
    expect(Date.now() - started).toBeLessThan(3000)
  } finally { await runtime.dispose() }
})
