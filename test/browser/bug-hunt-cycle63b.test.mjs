// Bug hunt cycle 63b regression (stall):
// H62-3 site-refused reconciliation had no dispatch binding: a
// stable error banner in ANY thread (tab switched to a foreign
// conversation after an uncertain dispatch) resolved the turn as
// site-refused, the runtime cleared the uncertain guard, and the
// possibly-landed turn could be resent (duplicate send). The
// landed path already required binding (H56-4); site-refused now
// requires the same dispatch-bound evidence on the production
// path (requireBinding): verified thread history, prompt echo, or
// user-turn hash, stable across the confirm reads. Unbound or
// conflicting evidence keeps BROWSER_TURN_UNCERTAIN with exact
// innerStage/nextStep, checkpoint untouched, dispatch unknown
// never false. Same class: an exact-draft not-dispatched proof
// beside positive history-conflict (foreign thread) evidence no
// longer clears the guard either. Synthetic stub surfaces only;
// no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { reconcileAfterStall } from "../../src/browser/stall.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c63b-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const checkpoint = await store.create({
    siteId: "duckai", profileId: PROFILE, conversationKey: "session-1",
    agent: "coding-agent", modelId: "ui-abc123",
    phase: "awaiting-tool-result",
    messageKeys: messageKeys([{ role: "user", content: "fix it" }]),
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" },
    planItems: [],
    workspace: { headHash: "b".repeat(40), branch: "main",
      dirtyCount: 0, guidance: "git-checkpoint-taken" }
  })
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatched-uncertain", {
      stall: { kind: "unknown", atPhase: "after-dispatch-uncertain",
        dispatchState: "uncertain", since: now, deadline: null } })
  return { store, checkpoint: uncertain, clock: () => now,
    sleep: async (ms) => { now += ms } }
}
const refusedState = (extra = {}) => ({
  answers: 0, lastAnswer: null, busy: false, challenge: false,
  errors: 1, composerValue: "someone elses draft", ...extra })
const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const phaseOf = async ({ store, checkpoint }) =>
  (await store.load("duckai", checkpoint.checkpointId)).phase

describe("H62-3 site-refused reconcile requires dispatch binding", () => {
  test("foreign error banner with no binding does not clear the guard", async () => {
    const f = await fixture()
    const error = await rejects(reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      requireBinding: true, draftHash: "f".repeat(64),
      promptHash: "f".repeat(64), clock: f.clock, sleep: f.sleep,
      inspect: async () => refusedState() }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.message).toContain("not bound to the dispatched")
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(error.nextStep).toContain("do-not-resend")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.dispatchAttempted).toBeUndefined()
    expect(error.automaticRetry).toBe(false)
    expect(error.reconcileEvidence.binding).toBe("unbound")
    expect(error.reconcileEvidence.errors).toBe(1)
    expect(await phaseOf(f)).toBe("dispatched-uncertain")
  })

  test("zero prompt echo does not bind a refusal; exact echo does", async () => {
    const zero = await fixture()
    const error = await rejects(reconcileAfterStall({
      store: zero.store, checkpoint: zero.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      clock: zero.clock, sleep: zero.sleep,
      inspect: async () => refusedState(
        { promptEcho: { exact: 0, body: 0 } }) }))
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(await phaseOf(zero)).toBe("dispatched-uncertain")

    const bound = await fixture()
    const reconciled = await reconcileAfterStall({
      store: bound.store, checkpoint: bound.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      clock: bound.clock, sleep: bound.sleep,
      inspect: async () => refusedState(
        { composerValue: "", promptEcho: { exact: 1, body: 1 } }) })
    expect(reconciled.outcome).toBe("site-refused")
    expect(reconciled.binding).toBe("prompt-echo")
    expect(reconciled.checkpoint.phase).toBe("failed-resumable")
    expect(reconciled.checkpoint.stall.dispatchState).toBe("dispatched")
  })

  test("history conflict is never outvoted by an echo on a refusal", async () => {
    const f = await fixture()
    const error = await rejects(reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      requireBinding: true, clock: f.clock, sleep: f.sleep,
      inspect: async () => refusedState({
        binding: { kind: "conflict" },
        promptEcho: { exact: 1, body: 1 } }) }))
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(error.reconcileEvidence.binding).toBe("conflict")
    expect(await phaseOf(f)).toBe("dispatched-uncertain")
  })

  test("thread-history and user-turn hash bindings prove a refusal", async () => {
    const history = await fixture()
    const byHistory = await reconcileAfterStall({
      store: history.store, checkpoint: history.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      clock: history.clock, sleep: history.sleep,
      inspect: async () => refusedState({
        composerValue: "",
        binding: { kind: "thread-history", bound: true } }) })
    expect(byHistory.outcome).toBe("site-refused")
    expect(byHistory.binding).toBe("thread-history")

    const turn = await fixture()
    const byTurn = await reconcileAfterStall({
      store: turn.store, checkpoint: turn.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      promptHash: digest("fix it"),
      clock: turn.clock, sleep: turn.sleep,
      inspect: async () => refusedState({
        composerValue: "", lastUserHash: digest("fix it") }) })
    expect(byTurn.outcome).toBe("site-refused")
    expect(byTurn.binding).toBe("user-turn")
  })

  test("binding that vanishes across confirm reads keeps uncertainty", async () => {
    const f = await fixture()
    let reads = 0
    const error = await rejects(reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      requireBinding: true, clock: f.clock, sleep: f.sleep,
      inspect: async () => (++reads === 1
        ? refusedState({ composerValue: "",
            promptEcho: { exact: 1, body: 1 } })
        : refusedState()) }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.dispatchAttempted).toBeUndefined()
    expect(await phaseOf(f)).toBe("dispatched-uncertain")
  })

  test("without requireBinding the legacy direct-caller shape is kept", async () => {
    const f = await fixture()
    const reconciled = await reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      clock: f.clock, sleep: f.sleep,
      inspect: async () => refusedState() })
    expect(reconciled.outcome).toBe("site-refused")
    expect(reconciled.checkpoint.phase).toBe("failed-resumable")
  })
})

describe("H62-3 same class: exact draft beside foreign-thread conflict", () => {
  test("history conflict vetoes the not-dispatched draft proof", async () => {
    const f = await fixture()
    const draft = "fix it"
    const error = await rejects(reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      requireBinding: true, draftHash: digest(draft),
      promptHash: digest(draft), clock: f.clock, sleep: f.sleep,
      inspect: async () => ({
        answers: 0, lastAnswer: null, busy: false, challenge: false,
        errors: 0, composerValue: draft,
        binding: { kind: "conflict" } }) }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-draft")
    expect(error.nextStep).toContain("do-not-resend")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.dispatchAttempted).toBeUndefined()
    expect(error.reconcileEvidence.binding).toBe("conflict")
    expect(await phaseOf(f)).toBe("dispatched-uncertain")
  })

  test("exact draft with positive binding proves not-dispatched", async () => {
    // H75-1 supersedes the former no-conflict rule: absence of
    // conflict is not proof; the draft needs positive binding.
    const f = await fixture()
    const draft = "fix it"
    const reconciled = await reconcileAfterStall({
      store: f.store, checkpoint: f.checkpoint, expectedAnswers: 0,
      requireBinding: true, draftHash: digest(draft),
      promptHash: digest(draft), clock: f.clock, sleep: f.sleep,
      inspect: async () => ({
        answers: 0, lastAnswer: null, busy: false, challenge: false,
        errors: 0, composerValue: draft,
        binding: { kind: "thread-history", bound: true } }) })
    expect(reconciled.outcome).toBe("not-dispatched")
    expect(reconciled.binding).toBe("thread-history")
    expect(reconciled.checkpoint.phase).toBe("ready")
  })
})
