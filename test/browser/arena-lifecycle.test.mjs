import { test, expect } from "bun:test"
import {
  ARENA_LIFECYCLE_CODES, ARENA_LIFECYCLE_PHASES,
  evaluateArenaLifecycle, evaluateArenaResume
} from "../../src/browser/arena-lifecycle.mjs"
import {
  sanitizeTurnEvent, classifyBugError, classifyBugCode, TURN_EVENT_STEPS
} from "../../src/browser/bug-monitor.mjs"
import {
  CHECKPOINT_PHASES, CHECKPOINT_TRANSITIONS, requiresReconciliation,
  buildCheckpoint, validateCheckpoint, checkpointIntegrity
} from "../../src/browser/checkpoint.mjs"
import { createArenaSimulator, runArenaScenario } from "../fixtures/arena-simulator.mjs"

// Fixtures are structural only (counts/flags/labels observed signed-in
// 2026-12-20): no selectors, no answer text, dispatch stays fail-closed.
const base = {
  assistantBefore: 0, assistantCount: 0, dispatchState: "not-dispatched",
  termsDialog: false, generatingText: false,
  stopControl: { visible: false, enabled: false, opacityHidden: false },
  answerActions: { like: false, dislike: false, copy: false },
  followUpComposer: false, errorCount: 0, challenge: false, login: false,
  draftRetained: true
}
const obs = (patch = {}) => ({ ...base, ...patch,
  stopControl: { ...base.stopControl, ...(patch.stopControl || {}) },
  answerActions: { ...base.answerActions, ...(patch.answerActions || {}) } })
const busy = obs({ dispatchState: "dispatched", generatingText: true,
  stopControl: { visible: true, enabled: true } })
const done = (before = 0) => obs({ assistantBefore: before,
  assistantCount: before + 1, dispatchState: "dispatched",
  answerActions: { like: true, dislike: true, copy: true },
  followUpComposer: true })

test("terms dialog is a coded human-choice stop state, never auto-accepted", () => {
  const verdict = evaluateArenaLifecycle(obs({ termsDialog: true }))
  expect(verdict).toMatchObject({
    state: "terms-gate", code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
    humanChoiceRequired: true, driverAction: "none",
    dispatch: "fail-closed", dispatchAllowed: false,
    resendAllowed: false, automaticRetry: false,
    checkpointPhase: "paused-terms", bugPhase: "terms-gate-seen" })
  expect(ARENA_LIFECYCLE_CODES["terms-gate"])
    .toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
  // Terms after a send click with the draft still in the composer and
  // no assistant increment proves nothing dispatched yet.
  expect(verdict.dispatchState).toBe("not-dispatched")
  // Draft gone / unknown: outcome uncertain, reconcile, never resend.
  const uncertain = evaluateArenaLifecycle(obs({
    termsDialog: true, dispatchState: "uncertain", draftRetained: false }))
  expect(uncertain.dispatchState).toBe("uncertain")
  expect(uncertain.resumeAction).toBe("reconcile-only")
  expect(uncertain.resendAllowed).toBe(false)
  // Even a caller claiming the human already accepted cannot make the
  // driver accept: acceptance is observed (dialog gone), not asserted.
  expect(evaluateArenaLifecycle(obs({ termsDialog: true,
    termsAcceptedByHuman: true })).state).toBe("terms-gate")
})

test("generating requires Generating... plus a visible enabled Stop", () => {
  expect(evaluateArenaLifecycle(busy)).toMatchObject({
    state: "generating", code: null, driverAction: "wait",
    bugPhase: "busy-seen", assistantDelta: 0 })
  // Opacity-parked / hidden / disabled Stop is not generation proof
  // (Duck lesson), and Generating... alone is unproven, not done.
  for (const stopControl of [
    { visible: true, enabled: true, opacityHidden: true },
    { visible: false, enabled: true }, { visible: true, enabled: false }]) {
    const verdict = evaluateArenaLifecycle(obs({
      dispatchState: "dispatched", generatingText: true, stopControl }))
    expect(verdict.state).toBe("generating-unproven")
    expect(verdict.code).toBe("ARENA_GENERATING_UNPROVEN")
    expect(verdict.driverAction).toBe("wait")
  }
  // Stop alone without Generating... is equally unproven.
  expect(evaluateArenaLifecycle(obs({ dispatchState: "dispatched",
    stopControl: { visible: true, enabled: true } })).state)
    .toBe("generating-unproven")
})

test("done requires exactly-one assistant increment plus actions and follow-up", () => {
  expect(evaluateArenaLifecycle(done())).toMatchObject({
    state: "done", assistantDelta: 1, exactlyOneIncrement: true,
    driverAction: "read-answer", bugPhase: "completion",
    checkpointPhase: "completed" })
  // Follow-up turn: before=1, count=2 is the same exactly-one rule.
  expect(evaluateArenaLifecycle(done(1))).toMatchObject({
    state: "done", assistantDelta: 1, bugPhase: "follow-up-ready" })
  // Stale actions/follow-up from the prior turn with no increment: not done.
  expect(evaluateArenaLifecycle(obs({ assistantBefore: 1, assistantCount: 1,
    dispatchState: "dispatched",
    answerActions: { like: true, dislike: true, copy: true },
    followUpComposer: true })).state).not.toBe("done")
  // Increment without the full completion shape: landed, unstable.
  for (const patch of [
    { answerActions: { like: true, dislike: true, copy: false } },
    { followUpComposer: false }]) {
    const verdict = evaluateArenaLifecycle({ ...done(), ...patch,
      answerActions: { ...done().answerActions, ...(patch.answerActions || {}) } })
    expect(verdict.state).toBe("answer-landed-unstable")
    expect(verdict.driverAction).toBe("wait")
  }
  // Still generating wins over a landed increment: not done yet.
  expect(evaluateArenaLifecycle({ ...done(), generatingText: true,
    stopControl: { visible: true, enabled: true, opacityHidden: false } }).state)
    .toBe("generating")
})

test("surplus, vanished or malformed counts fail closed as ambiguous", () => {
  for (const patch of [
    { assistantBefore: 0, assistantCount: 2 },
    { assistantBefore: 2, assistantCount: 1 },
    { assistantBefore: -1, assistantCount: 0 },
    { assistantBefore: 0, assistantCount: 1.5 },
    { assistantBefore: "0", assistantCount: 1 }]) {
    const verdict = evaluateArenaLifecycle(obs({
      dispatchState: "dispatched", ...patch }))
    expect(verdict.state).toBe("ambiguous")
    expect(verdict.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
    expect(verdict.resendAllowed).toBe(false)
    expect(verdict.driverAction).toBe("none")
  }
  // Unknown fields / prose smuggling are rejected, never interpreted.
  expect(evaluateArenaLifecycle({ ...done(), answerText: "secret" }).state)
    .toBe("ambiguous")
  expect(evaluateArenaLifecycle(null).state).toBe("ambiguous")
})

test("error and challenge stop coded, checkpointed, never resent", () => {
  const error = evaluateArenaLifecycle(obs({
    dispatchState: "dispatched", errorCount: 1 }))
  expect(error).toMatchObject({ state: "error", code: "BROWSER_SITE_ERROR",
    checkpointPhase: "failed-resumable", bugPhase: "turn-error",
    resendAllowed: false, automaticRetry: false })
  const challenge = evaluateArenaLifecycle(obs({
    dispatchState: "dispatched", challenge: true, generatingText: true,
    stopControl: { visible: true, enabled: true } }))
  expect(challenge).toMatchObject({ state: "challenge",
    code: "BROWSER_CAPTCHA_REQUIRED", humanChoiceRequired: true,
    checkpointPhase: "paused-challenge", bugPhase: "challenge-seen",
    resendAllowed: false })
  // Challenge outranks terms/error/generating; terms outranks generating.
  expect(evaluateArenaLifecycle(obs({ challenge: true, termsDialog: true,
    errorCount: 1 })).state).toBe("challenge")
  expect(evaluateArenaLifecycle({ ...busy, termsDialog: true }).state)
    .toBe("terms-gate")
  expect(evaluateArenaLifecycle(obs({ login: true })).state).toBe("login")
})

test("checkpoint resume reconciles from evidence and never resends", () => {
  // Uncertain dispatch + landed exactly-one answer: read it, no resend.
  expect(evaluateArenaResume({ checkpointPhase: "dispatched-uncertain",
    dispatchState: "uncertain", observation: done() })).toMatchObject({
    resumeAction: "read-landed-answer", resendAllowed: false,
    dispatchAllowed: false, bugPhase: "checkpoint-resume" })
  // Uncertain + nothing landed: reconcile only.
  expect(evaluateArenaResume({ checkpointPhase: "dispatched-uncertain",
    dispatchState: "uncertain", observation: busy }).resumeAction)
    .toBe("reconcile-only")
  // Terms pause, human cleared it (dialog gone), draft retained, no
  // increment: the one permitted first dispatch, still not a resend
  // and still fail-closed until a reviewed Arena map exists.
  expect(evaluateArenaResume({ checkpointPhase: "paused-terms",
    dispatchState: "not-dispatched",
    observation: obs({ termsDialog: false }) })).toMatchObject({
    resumeAction: "dispatch-once-after-human-choice",
    resendAllowed: false, dispatch: "fail-closed", dispatchAllowed: false })
  // Terms still showing, or draft proof missing: wait / reconcile.
  expect(evaluateArenaResume({ checkpointPhase: "paused-terms",
    dispatchState: "not-dispatched",
    observation: obs({ termsDialog: true }) }).resumeAction)
    .toBe("wait-for-human-choice")
  expect(evaluateArenaResume({ checkpointPhase: "paused-terms",
    dispatchState: "uncertain",
    observation: obs({ draftRetained: false }) }).resumeAction)
    .toBe("reconcile-only")
  // Challenge/error checkpoints never become dispatchable on resume.
  for (const checkpointPhase of ["paused-challenge", "failed-resumable",
    "completed", "switched", "bogus"])
    expect(evaluateArenaResume({ checkpointPhase,
      dispatchState: "dispatched", observation: obs() }).dispatchAllowed)
      .toBe(false)
})

test("paused-terms is a real checkpoint phase with no dispatch shortcut", () => {
  expect(CHECKPOINT_PHASES).toContain("paused-terms")
  expect(CHECKPOINT_TRANSITIONS["paused-terms"]).not.toContain("dispatch-pending")
  expect(CHECKPOINT_TRANSITIONS["dispatch-pending"]).toContain("paused-terms")
  expect(CHECKPOINT_TRANSITIONS["paused-terms"]).toContain("ready")
  expect(CHECKPOINT_TRANSITIONS["paused-terms"]).toContain("dispatched-uncertain")
  // A paused-terms checkpoint without its stall record lost dispatch
  // proof: reconciliation required, never dispatchable.
  expect(requiresReconciliation({ phase: "paused-terms", stall: null })).toBe(true)
  expect(requiresReconciliation({ phase: "paused-terms",
    stall: { dispatchState: "not-dispatched" } })).toBe(false)
  // The phase + terms-gate stall kind survive strict schema validation
  // (hash-only, no prose field for the dialog text to land in).
  const checkpoint = buildCheckpoint({ siteId: "arena",
    profileId: "profile-fixture", conversationKey: "conv-fixture",
    modelId: "ui-fixture", phase: "paused-terms", now: 1_700_000_000_000 })
  checkpoint.stall = { kind: "terms-gate", atPhase: "before-send",
    dispatchState: "not-dispatched", since: 1_700_000_000_000, deadline: null }
  checkpoint.lastErrorCode = "ARENA_TERMS_HUMAN_CHOICE_REQUIRED"
  checkpoint.integrity = checkpointIntegrity(checkpoint)
  expect(validateCheckpoint(checkpoint).phase).toBe("paused-terms")
  expect(JSON.stringify(checkpoint)).not.toContain("conv-fixture")
})

test("bug monitor records every lifecycle phase, counts only", () => {
  for (const phase of ARENA_LIFECYCLE_PHASES)
    expect(TURN_EVENT_STEPS).toContain(phase)
  const event = sanitizeTurnEvent({ site: "arena", step: "terms-gate-seen",
    outcome: "human-choice-required",
    counts: { answersBefore: 0, answersObserved: 0, expectedAnswers: 0 },
    errorClass: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED" })
  expect(event).toMatchObject({ site: "arena", stage: "terms-gate-seen",
    outcome: "blocked", retry: { automaticRetry: false },
    counts: { answersBefore: 0, answersObserved: 0, expectedAnswers: 0 } })
  expect(event.error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
  // A Terms human-choice stop is a Terms stop, never a CAPTCHA:
  // class, cause and next action all name the Terms step.
  expect(classifyBugError(new Error("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")))
    .toMatchObject({ class: "terms-required", retrySafety: "manual" })
  expect(event.detail.cause).toBe("terms-required")
  expect(event.detail.nextAction).toBe("accept-terms-manually-or-stop")
  expect(classifyBugCode("ARENA_TERMS_HUMAN_CHOICE_REQUIRED").errorClass)
    .toBe("terms-human-choice")
  expect(sanitizeTurnEvent({ site: "arena", step: "checkpoint-resume",
    outcome: "uncertain" })).toMatchObject({ stage: "checkpoint-resume",
    outcome: "uncertain" })
  expect(sanitizeTurnEvent({ site: "arena", step: "follow-up-ready",
    outcome: "complete" })).toMatchObject({ stage: "follow-up-ready",
    outcome: "succeeded" })
})

// Shared simulator lane: one deterministic surface scripts the whole
// turn lifecycle the hand-built observations above classify piecemeal.
// Synthetic fixture only; dispatch stays fail-closed throughout.
test("simulator scripts Terms -> generating -> done -> follow-up end to end", () => {
  const sim = createArenaSimulator()
  sim.beginTurn({ termsGate: true })
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()))
    .toMatchObject({ state: "terms-gate", dispatchState: "not-dispatched",
      checkpointPhase: "paused-terms" })
  // Resume while the gate is up waits for the human; after the
  // simulated human choice (dialog observed gone, draft retained)
  // the only dispatch-shaped resume is named, still fail-closed.
  expect(evaluateArenaResume({ checkpointPhase: "paused-terms",
    dispatchState: "not-dispatched",
    observation: sim.lifecycleObservation() }).resumeAction)
    .toBe("wait-for-human-choice")
  sim.simulateHumanTermsChoice()
  expect(evaluateArenaResume({ checkpointPhase: "paused-terms",
    dispatchState: "not-dispatched",
    observation: sim.lifecycleObservation() }))
    .toMatchObject({ resumeAction: "dispatch-once-after-human-choice",
      dispatchAllowed: false, resendAllowed: false })
  expect(sim.counters.termsAcceptancesByDriver).toBe(0)
  const { grade, snapshot } = runArenaScenario(sim, [
    ["beginTurn"], ["completeTurn"], ["beginTurn"], ["completeTurn"]
  ])
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()))
    .toMatchObject({ state: "done", bugPhase: "follow-up-ready",
      assistantBefore: 1, assistantCount: 2 })
  expect(grade).toMatchObject({ grade: "ready-fixture",
    lifecycleState: "done", liveEvidence: false })
  expect(snapshot.counters.sendsByDriver).toBe(0)
})

test("simulator challenge/error mid-turn stop coded and never resend", () => {
  const challenged = createArenaSimulator()
  challenged.beginTurn()
  challenged.setChallenge(true)
  expect(evaluateArenaLifecycle(challenged.lifecycleObservation()))
    .toMatchObject({ state: "challenge", code: "BROWSER_CAPTCHA_REQUIRED",
      checkpointPhase: "paused-challenge", resendAllowed: false })
  expect(challenged.grade()).toMatchObject({ grade: "blocked",
    stopKind: "challenge" })
  const failed = createArenaSimulator()
  failed.beginTurn()
  failed.failTurn()
  expect(evaluateArenaLifecycle(failed.lifecycleObservation()))
    .toMatchObject({ state: "error", code: "BROWSER_SITE_ERROR",
      resendAllowed: false, automaticRetry: false })
  expect(failed.grade().grade).toBe("blocked")
})

test("terms gate never downgrades claimed dispatch state (hunter High 11)", () => {
  // Draft retained + no increment is observed not-dispatched evidence,
  // but a claimed dispatched/uncertain turn stays at least that severe:
  // downgrading it would make an uncertain turn resendable.
  for (const [claimed, expected] of [
    ["not-dispatched", "not-dispatched"],
    ["dispatched", "dispatched"],
    ["uncertain", "uncertain"],
    ["bogus-state", "uncertain"]]) {
    const verdict = evaluateArenaLifecycle(obs({
      termsDialog: true, dispatchState: claimed, draftRetained: true }))
    expect(verdict.state).toBe("terms-gate")
    expect(verdict.dispatchState).toBe(expected)
    expect(verdict.resumeAction).toBe(expected === "not-dispatched"
      ? "wait-for-human-choice" : "reconcile-only")
    expect(verdict.resendAllowed).toBe(false)
  }
  // A landed increment under the Terms dialog is uncertain even when
  // the caller claims nothing was dispatched.
  const landed = evaluateArenaLifecycle(obs({
    termsDialog: true, dispatchState: "not-dispatched",
    assistantBefore: 0, assistantCount: 1, draftRetained: true }))
  expect(landed.dispatchState).toBe("uncertain")
  expect(landed.resumeAction).toBe("reconcile-only")
})
