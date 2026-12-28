// Bug hunt cycle 76 regression (stall): H75-1 exact-draft
// reconciliation cleared uncertainty with no positive thread/
// prompt binding (an identical draft in a foreign thread enabled
// a duplicate dispatch); H75-2 expectedAnswers below the
// checkpoint's recorded answerCount served an already-recorded
// old answer as landed; H75-5 a same-site switch at per-site
// capacity evicted its own clean-ready parent, then removed the
// child, losing both checkpoints. Synthetic stores only; no
// website traffic, live Windows proof NOT_RUN.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { reconcileAfterStall, applyOwnerChoice }
  from "../../src/browser/stall.mjs"
import { digest } from "../../src/browser/conversations.mjs"

async function fixture({ maxPerSite, answerHashes = [], answerCount = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c76-stall-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now, maxPerSite })
  const checkpoint = await store.create({
    siteId: "duckai", profileId: "prof1", conversationKey: "k",
    modelId: "model-a", phase: "dispatch-pending",
    messageKeys: [digest("u1")], answerHashes, answerCount
  })
  const uncertain = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatched-uncertain", {})
  return { store, checkpoint: uncertain, clock: () => now,
    sleep: async (ms) => { now += ms } }
}
const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const phaseOf = async ({ store, checkpoint }) =>
  (await store.load("duckai", checkpoint.checkpointId)).phase
const draftState = (extra = {}) => ({
  answers: 0, lastAnswer: "", busy: false, errors: 0,
  challenge: false, composerValue: "hi", ...extra })

describe("H75-1 exact draft requires positive binding", () => {
  test("unbound exact draft does not clear uncertainty", async () => {
    const f = await fixture()
    const error = await rejects(reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      draftHash: digest("hi"), requireBinding: true,
      clock: f.clock, sleep: f.sleep,
      inspect: async () => draftState({ binding: null }) }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.message).toContain("not positively bound")
    expect(error.innerStage).toBe("reconcile-unbound-draft")
    expect(error.nextStep).toContain("do-not-resend")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.dispatchAttempted).toBeUndefined()
    expect(error.reconcileEvidence.binding).toBe("unbound")
    expect(await phaseOf(f)).toBe("dispatched-uncertain")
  })

  test("bound exact draft proves not-dispatched; vanishing binding refuses", async () => {
    const bound = await fixture()
    const reconciled = await reconcileAfterStall({
      store: bound.store, checkpoint: bound.checkpoint, expectedAnswers: 0,
      draftHash: digest("hi"), requireBinding: true,
      clock: bound.clock, sleep: bound.sleep,
      inspect: async () => draftState({
        binding: { kind: "thread-history", bound: true } }) })
    expect(reconciled.outcome).toBe("not-dispatched")
    expect(reconciled.binding).toBe("thread-history")
    expect(reconciled.checkpoint.phase).toBe("ready")

    const vanishing = await fixture()
    let reads = 0
    const error = await rejects(reconcileAfterStall({
      store: vanishing.store, checkpoint: vanishing.checkpoint,
      expectedAnswers: 0, draftHash: digest("hi"), requireBinding: true,
      clock: vanishing.clock, sleep: vanishing.sleep,
      inspect: async () => (++reads === 1
        ? draftState({ binding: { kind: "thread-history", bound: true } })
        : draftState()) }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(await phaseOf(vanishing)).toBe("dispatched-uncertain")
  })
})

describe("H75-2 expectedAnswers vs recorded answerCount", () => {
  test("old recorded answer is not served as landed", async () => {
    const f = await fixture({
      answerHashes: [digest("old1"), digest("old answer")], answerCount: 2 })
    const error = await rejects(reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 1,
      requireBinding: true, clock: f.clock, sleep: f.sleep,
      inspect: async () => ({
        answers: 2, lastAnswer: "old answer", busy: false, errors: 0,
        challenge: false, done: true, promptEcho: { exact: 1, body: 0 } }) }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.message).toContain("expectedAnswers (1)")
    expect(error.message).toContain("answerCount (2)")
    expect(error.innerStage).toBe("reconcile-uncertain")
    expect(error.nextStep).toContain("do-not-resend")
    expect(error.dispatchAttempted).toBeUndefined()
    expect(error.reconcileEvidence.expectedAnswers).toBe(1)
    expect(error.reconcileEvidence.checkpointAnswerCount).toBe(2)
    expect(await phaseOf(f)).toBe("dispatched-uncertain")
  })

  test("draft at a stale count refuses; lagging landed refuses exact, equal lands", async () => {
    const stale = await fixture({
      answerHashes: [digest("old1")], answerCount: 1 })
    const error = await rejects(reconcileAfterStall({
      store: stale.store, checkpoint: stale.checkpoint, expectedAnswers: 0,
      draftHash: digest("hi"), requireBinding: true,
      clock: stale.clock, sleep: stale.sleep,
      inspect: async () => draftState({
        binding: { kind: "thread-history", bound: true } }) }))
    expect(error.innerStage).toBe("reconcile-uncertain")
    expect(await phaseOf(stale)).toBe("dispatched-uncertain")

    // expectedAnswers above the recorded count: the landing
    // cannot be recorded as an exact answer-hash tail, so it
    // refuses precise instead of throwing a schema-invalid write.
    const lagging = await fixture()
    const lagError = await rejects(reconcileAfterStall({
      store: lagging.store, checkpoint: lagging.checkpoint,
      expectedAnswers: 1, requireBinding: true,
      clock: lagging.clock, sleep: lagging.sleep,
      inspect: async () => ({
        answers: 2, lastAnswer: "new answer", busy: false, errors: 0,
        challenge: false, done: true, promptEcho: { exact: 1, body: 0 } }) }))
    expect(lagError.innerStage).toBe("reconcile-uncertain")
    expect(lagError.reconcileEvidence.expectedAnswers).toBe(1)
    expect(lagError.reconcileEvidence.checkpointAnswerCount).toBe(0)
    expect(await phaseOf(lagging)).toBe("dispatched-uncertain")

    const equal = await fixture({
      answerHashes: [digest("old1")], answerCount: 1 })
    const reconciled = await reconcileAfterStall({
      store: equal.store, checkpoint: equal.checkpoint,
      expectedAnswers: 1, requireBinding: true,
      clock: equal.clock, sleep: equal.sleep,
      inspect: async () => ({
        answers: 2, lastAnswer: "new answer", busy: false, errors: 0,
        challenge: false, done: true, promptEcho: { exact: 1, body: 0 } }) })
    expect(reconciled.outcome).toBe("landed")
    expect(reconciled.text).toBe("new answer")
    expect(reconciled.checkpoint.history.answerCount).toBe(2)
  })
})

describe("H75-5 switch never evicts its own parent", () => {
  const target = { siteId: "duckai", modelId: "model-b",
    profileId: "prof2", connected: true, preflight: { ok: true } }
  async function readyParent(maxPerSite) {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c76-switch-"))
    const store = new CheckpointStore({ root, maxPerSite })
    const parent = await store.create({
      siteId: "duckai", profileId: "prof1", conversationKey: "k",
      modelId: "model-a", phase: "ready", messageKeys: [digest("u1")] })
    return { store, parent }
  }

  test("same-site switch at capacity refuses exact, parent preserved", async () => {
    const { store, parent } = await readyParent(1)
    const error = await rejects(applyOwnerChoice({
      store, checkpoint: parent,
      decision: { action: "switch", explicit: true },
      target, handoffSummary: "handoff" }))
    expect(error.message).toContain("BROWSER_CHECKPOINT_CAPACITY")
    expect(error.message).toContain("would evict the parent checkpoint")
    expect(error.message).toContain("no child was created")
    expect(error.nextStep).toContain("parent checkpoint is preserved")
    expect(error.dispatchAttempted).toBe(false)
    const entries = await store.list("duckai")
    expect(entries).toHaveLength(1)
    expect(entries[0].checkpointId).toBe(parent.checkpointId)
    expect((await store.load("duckai", parent.checkpointId)).phase)
      .toBe("ready")
  })

  test("same-site switch with room still switches", async () => {
    const { store, parent } = await readyParent(2)
    const result = await applyOwnerChoice({
      store, checkpoint: parent,
      decision: { action: "switch", explicit: true },
      target, handoffSummary: "handoff" })
    expect(result.action).toBe("switch")
    expect(result.parentCheckpoint.phase).toBe("switched")
    expect(result.checkpoint.parentCheckpointId).toBe(parent.checkpointId)
    expect(await store.list("duckai")).toHaveLength(2)
  })
})
