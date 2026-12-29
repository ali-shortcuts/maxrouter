// Bug hunt cycle 79 regressions (H78-1, H78-2, H78-3):
// parallel-probe draft reconcile must not clear uncertainty
// without a positive binding (and never under a binding
// conflict), clearUncertain must clear only the reconciled
// entry's guard, and a completed checkpoint must not be
// superseded into a fresh dispatchable checkpoint for an exact
// retry. Fixtures only; no website traffic, nothing dispatched
// to a real site.
import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { ConversationPool, messageKeys, digest }
  from "../../src/browser/conversations.mjs"

const page = (name = "p") => ({ name, closed: false,
  isClosed() { return this.closed },
  async close() { this.closed = true } })

async function probeFixture(state, { answers = 0 } = {}) {
  const runtime = new BrowserRuntime("duckai", {})
  const profile = randomUUID()
  const pool = runtime.pool(profile)
  const messages = [{ role: "user", content: "hi" }]
  const keys = messageKeys(messages)
  const entry = await pool.create(page("origin"),
    { key: null, agent: "", model: "m1", keys }, { ownPage: true })
  entry.answers = answers
  if (answers) entry.answerHashes = [digest("prior answer")]
  entry.submitted = true
  pool.markUncertain(keys, { agent: "", entry, model: "m1" })
  entry.submitted = false
  runtime.inspectOnPage = async () => state
  const identity = { key: null, agent: "", model: "m1", keys }
  return { runtime, profile, pool, entry, keys, identity,
    reconcile: () => runtime.reconcileUncertainOnce(
      profile, identity, "hi", null, null, null) }
}

const draftState = (extra = {}) => ({ answers: 0, lastAnswer: "",
  busy: false, challenge: false, errors: 0, done: true,
  composerValue: "hi", promptEcho: { exact: 0, body: 0 },
  lastUserHash: digest("foreign prompt"), ...extra })

test("H78-1 exact draft under a binding conflict keeps the "
  + "uncertain guard", async () => {
  const f = await probeFixture(draftState({ binding: { kind: "conflict" } }))
  try {
    const error = await f.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-conflict-draft")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.nextStep).toContain("do-not-resend")
    expect(f.pool.uncertain.size).toBe(1)
    expect(f.pool.entries.has(f.entry.id)).toBe(true)
    expect(f.runtime.draftResumePages.get(f.entry.page) ?? null).toBeNull()
  } finally { await f.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H78-1 exact draft with no positive binding keeps the "
  + "uncertain guard", async () => {
  const f = await probeFixture(draftState())
  try {
    const error = await f.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-draft")
    expect(f.pool.uncertain.size).toBe(1)
    expect(f.pool.entries.has(f.entry.id)).toBe(true)
    expect(f.runtime.draftResumePages.get(f.entry.page) ?? null).toBeNull()
  } finally { await f.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H78-1 positively bound exact draft still clears and "
  + "resumes", async () => {
  const f = await probeFixture(draftState({
    promptEcho: { exact: 1, body: 1 } }))
  try {
    expect(await f.reconcile()).toBeNull()
    expect(f.pool.uncertain.size).toBe(0)
    expect(f.pool.entries.has(f.entry.id)).toBe(false)
    expect(f.runtime.draftResumePages.get(f.entry.page)).toBe("hi")
  } finally { await f.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H78-1 thread-history binds a continuation draft; drift "
  + "is conflict and keeps the guard", async () => {
  const bound = await probeFixture(
    draftState({ answers: 1 }), { answers: 1 })
  try {
    bound.runtime.historyOnPage = async () => {}
    expect(await bound.reconcile()).toBeNull()
    expect(bound.pool.uncertain.size).toBe(0)
  } finally { await bound.runtime.dispose().catch(() => {}) }

  const drift = await probeFixture(
    draftState({ answers: 1 }), { answers: 1 })
  try {
    drift.runtime.historyOnPage = async () => {
      throw new Error("BROWSER_CONVERSATION_CONFLICT")
    }
    const error = await drift.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-conflict-draft")
    expect(drift.pool.uncertain.size).toBe(1)
    expect(drift.pool.entries.has(drift.entry.id)).toBe(true)
  } finally { await drift.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H78-1 error banner beside an exact draft is not binding "
  + "and keeps the guard", async () => {
  const f = await probeFixture(draftState({ errors: 1, done: null }))
  try {
    const error = await f.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(f.pool.uncertain.size).toBe(1)
    expect(f.pool.entries.has(f.entry.id)).toBe(true)
  } finally { await f.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H78-2 entry-scoped clearUncertain clears only that "
  + "entry's guard", async () => {
  const pool = new ConversationPool({})
  const keys = messageKeys([{ role: "user", content: "same" }])
  const a = await pool.create(page("a"),
    { key: "k-a", agent: "", model: "m", keys }, { ownPage: true })
  const b = await pool.create(page("b"),
    { key: "k-b", agent: "", model: "m", keys }, { ownPage: true })
  pool.markUncertain(keys, { agent: "", entry: a, model: "m" })
  pool.markUncertain(keys, { agent: "", entry: b, model: "m" })
  // The reconciled turn is b; the scope-only form used to clear
  // a (earliest) instead and leave b guarded.
  expect(pool.clearUncertain(keys, "", "m", b)).toBe(1)
  expect(pool.isUncertainEntry(a)).toBe(true)
  expect(pool.isUncertainEntry(b)).toBe(false)
  expect(pool.uncertain.size).toBe(1)
  expect(pool.lastUncertainClearDiagnostic.innerStage)
    .toBe("reconcile-uncertain")
  expect(pool.lastUncertainClearDiagnostic.nextStep)
    .toContain("do-not-resend")
})

test("H78-2 clear for an entry owning no guard clears nothing "
  + "and names why", async () => {
  const pool = new ConversationPool({})
  const keys = messageKeys([{ role: "user", content: "same" }])
  const a = await pool.create(page("a"),
    { key: "k-a", agent: "", model: "m", keys }, { ownPage: true })
  const c = await pool.create(page("c"),
    { key: "k-c", agent: "", model: "m", keys }, { ownPage: true })
  pool.markUncertain(keys, { agent: "", entry: a, model: "m" })
  expect(pool.clearUncertain(keys, "", "m", c)).toBe(0)
  expect(pool.isUncertainEntry(a)).toBe(true)
  expect(pool.uncertain.size).toBe(1)
  expect(pool.lastUncertainClearDiagnostic.where).toBe("clearUncertain")
  expect(pool.lastUncertainClearDiagnostic.why)
    .toContain("owns no uncertain guard")
  expect(pool.lastUncertainClearDiagnostic.nextStep)
    .toContain("do-not-resend")
})

async function checkpointFixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c79-"))
  const runtime = new BrowserRuntime("duckai", {})
  runtime.checkpointStore = new CheckpointStore({ root })
  return { root, runtime, profile: randomUUID(),
    cleanup: async () => {
      await runtime.dispose().catch(() => {})
      await rm(root, { recursive: true, force: true })
    } }
}

const entryStub = (extra = {}) => ({ answers: 0, answerHashes: [],
  awaitingToolCallId: null, awaitingToolCallName: null, ...extra })

test("H78-3 completed checkpoint exact retry is refused, "
  + "never superseded into a fresh dispatch", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "do it" }]
    const keys = messageKeys(messages)
    const assistantKey = messageKeys(
      [{ role: "assistant", content: "done" }])[0]
    // Stored history includes the assistant key (proof shape).
    const completed = await f.runtime.checkpointStore.create({
      siteId: "duckai", profileId: f.profile,
      conversationKey: "conv-key", agent: "", modelId: "m",
      phase: "completed", messageKeys: [...keys, assistantKey],
      answerHashes: [digest("done")], answerCount: 1 })
    const identity = { key: "conv-key", agent: "", model: "m",
      keys, messages }
    const error = await f.runtime.ensureCheckpoint(
      f.profile, identity, entryStub(), keys, messages)
      .catch((e) => e)
    expect(error.message).toContain("BROWSER_CHECKPOINT_TERMINAL")
    expect(error.innerStage).toBe("checkpoint-completed-exact-retry")
    expect(error.dispatchState).toBe("dispatched")
    expect(error.automaticRetry).toBe(false)
    expect(error.nextStep).toContain("do-not-resend")
    expect(error.checkpointId).toBe(completed.checkpointId)
    // No fresh dispatchable checkpoint was minted.
    const listed = await f.runtime.checkpointStore.list("duckai")
    expect(listed.length).toBe(1)
    expect(listed[0].checkpointId).toBe(completed.checkpointId)
  } finally { await f.cleanup() }
})

test("H78-3 stall-shaped completed checkpoint (expected = "
  + "dispatched request) exact retry is refused", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "first" },
      { role: "assistant", content: "ans" },
      { role: "user", content: "second" }]
    const keys = messageKeys(messages)
    await f.runtime.checkpointStore.create({
      siteId: "duckai", profileId: f.profile,
      conversationKey: "conv-key", agent: "", modelId: "m",
      phase: "completed", messageKeys: keys.slice(0, -1),
      expectedMessageKeys: keys,
      answerHashes: [digest("ans"), digest("done")], answerCount: 2 })
    const identity = { key: "conv-key", agent: "", model: "m",
      keys, messages }
    const error = await f.runtime.ensureCheckpoint(
      f.profile, identity, entryStub({ answers: 2 }), keys, messages)
      .catch((e) => e)
    expect(error.message).toContain("BROWSER_CHECKPOINT_TERMINAL")
    expect(error.innerStage).toBe("checkpoint-completed-exact-retry")
    expect((await f.runtime.checkpointStore.list("duckai")).length)
      .toBe(1)
  } finally { await f.cleanup() }
})

test("H78-3 new deliberate message after completion still "
  + "supersedes parent-linked", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "do it" }]
    const keys = messageKeys(messages)
    const assistantKey = messageKeys(
      [{ role: "assistant", content: "done" }])[0]
    const completed = await f.runtime.checkpointStore.create({
      siteId: "duckai", profileId: f.profile,
      conversationKey: "conv-key", agent: "", modelId: "m",
      phase: "completed", messageKeys: keys.slice(0, -1),
      expectedMessageKeys: keys,
      answerHashes: [digest("done")], answerCount: 1 })
    const nextMessages = [...messages,
      { role: "assistant", content: "done" },
      { role: "user", content: "next please" }]
    const nextKeys = messageKeys(nextMessages)
    expect(nextKeys[1]).toBe(assistantKey)
    const identity = { key: "conv-key", agent: "", model: "m",
      keys: nextKeys, messages: nextMessages }
    const ensured = await f.runtime.ensureCheckpoint(f.profile,
      identity, entryStub({ answers: 1,
        answerHashes: [digest("done")] }), nextKeys, nextMessages)
    expect(ensured.phase).toBe("preflight")
    expect(ensured.parentCheckpointId).toBe(completed.checkpointId)
  } finally { await f.cleanup() }
})

test("H78-3 live internal state machine and fresh transcript "
  + "reuse still supersede a completed checkpoint", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "do it" }]
    const keys = messageKeys(messages)
    const completed = await f.runtime.checkpointStore.create({
      siteId: "duckai", profileId: f.profile,
      conversationKey: "conv-key", agent: "", modelId: "m",
      phase: "completed", messageKeys: keys.slice(0, -1),
      expectedMessageKeys: keys,
      answerHashes: [digest("done")], answerCount: 1 })
    const identity = { key: "conv-key", agent: "", model: "m",
      keys, messages }
    const resumed = await f.runtime.ensureCheckpoint(f.profile,
      identity, entryStub({ answers: 1,
        answerHashes: [digest("done")],
        toolTurnState: { keys: [...keys],
          pending: { kind: "marker-repair" }, landedText: "done" } }),
      keys, messages)
    expect(resumed.phase).toBe("preflight")
    expect(resumed.parentCheckpointId).toBe(completed.checkpointId)
  } finally { await f.cleanup() }

  const g = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "do it" }]
    const keys = messageKeys(messages)
    const completed = await g.runtime.checkpointStore.create({
      siteId: "duckai", profileId: g.profile,
      conversationKey: "conv-key", agent: "", modelId: "m",
      phase: "completed", messageKeys: keys.slice(0, -1),
      expectedMessageKeys: keys,
      answerHashes: [digest("done")], answerCount: 1 })
    const freshMessages = [{ role: "user", content: "unrelated" }]
    const freshKeys = messageKeys(freshMessages)
    const identity = { key: "conv-key", agent: "", model: "m",
      keys: freshKeys, messages: freshMessages, freshStart: true }
    const ensured = await g.runtime.ensureCheckpoint(g.profile,
      identity, entryStub(), freshKeys, freshMessages)
    expect(ensured.phase).toBe("preflight")
    expect(ensured.parentCheckpointId).toBe(completed.checkpointId)
  } finally { await g.cleanup() }
})
