// Bug hunt cycle 69 lane C regressions (H68-6, H68-8).
// H68-6: a challenge/login gate beside a landed answer (or any shape
// where dispatch may already have happened) kept a claimed
// not-dispatched dispatch state, inviting a resend of a turn that may
// already have been sent. Only a proven pre-dispatch gate (no
// increment, draft retained, no busy/error shape) stays
// not-dispatched; everything else is uncertain, reconcile-only.
// H68-8: a bare top-level "section" (generic host metadata, not read
// as an Arena choice) and section hints generally were merged into a
// label-only explicit owner choice, laundering a hint into an
// explicit owner section choice (e.g. Auto). Only a section named
// inside arenaOwnerChoice itself is an owner-chosen section.
// Fixture evidence only; no website traffic.
import { test, expect } from "bun:test"
import {
  evaluateArenaLifecycle, evaluateArenaResume
} from "../../src/browser/arena-lifecycle.mjs"
import {
  arenaExplicitSectionChoice, planArenaSectionSwitch
} from "../../src/browser/arena-switch-wiring.mjs"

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
const landed = {
  assistantBefore: 0, assistantCount: 1,
  answerActions: { like: true, dislike: true, copy: true },
  followUpComposer: true
}
const GATES = [
  ["challenge", "BROWSER_CAPTCHA_REQUIRED", "paused-challenge",
    "gate-challenge", "solve-verification-in-site-tab"],
  ["login", "BROWSER_LOGIN_REQUIRED", "paused-login",
    "gate-login", "sign-in-manually-in-site-tab"]
]

test("H68-6 challenge/login beside a landed answer is uncertain, never not-dispatched", () => {
  for (const [gate, code, checkpointPhase, innerStage] of GATES) {
    for (const draftRetained of [true, false]) {
      const verdict = evaluateArenaLifecycle(obs({
        ...landed, [gate]: true, draftRetained }))
      expect(verdict).toMatchObject({
        state: gate, code, checkpointPhase, innerStage,
        dispatchState: "uncertain", resumeAction: "reconcile-only",
        nextStep: "do-not-resend-check-site-tab",
        resendAllowed: false, automaticRetry: false,
        dispatchAllowed: false, exactlyOneIncrement: true })
      expect(verdict.reasons.join(" ")).toContain("landed")
      const resume = evaluateArenaResume({ checkpointPhase,
        dispatchState: "not-dispatched",
        observation: obs({ ...landed, [gate]: true, draftRetained }) })
      expect(resume).toMatchObject({
        state: gate, code, dispatchState: "uncertain",
        resumeAction: "reconcile-only", resendAllowed: false,
        dispatchAllowed: false, innerStage,
        nextStep: "do-not-resend-check-site-tab" })
    }
  }
})

test("H68-6 dispatch-may-have-happened shapes never keep not-dispatched", () => {
  for (const [gate] of GATES) {
    // Draft gone, busy shape, or an error surface each contradict a
    // claimed not-dispatched turn: uncertain, reconcile-only.
    for (const patch of [
      { draftRetained: false },
      { generatingText: true,
        stopControl: { visible: true, enabled: true } },
      { generatingText: true },
      { errorCount: 1 }
    ]) {
      const verdict = evaluateArenaLifecycle(obs({ [gate]: true, ...patch }))
      expect(verdict.state).toBe(gate)
      expect(verdict.dispatchState).toBe("uncertain")
      expect(verdict.resumeAction).toBe("reconcile-only")
      expect(verdict.nextStep).toBe("do-not-resend-check-site-tab")
      expect(verdict.resendAllowed).toBe(false)
    }
    // A claimed dispatched/uncertain turn is never downgraded by a
    // clean-looking gate shape either.
    for (const claimed of ["dispatched", "uncertain", "bogus-state"]) {
      const verdict = evaluateArenaLifecycle(obs({
        [gate]: true, dispatchState: claimed }))
      expect(verdict.dispatchState)
        .toBe(claimed === "bogus-state" ? "uncertain" : claimed)
      expect(verdict.resumeAction).toBe("reconcile-only")
    }
  }
})

test("H68-6 proven pre-dispatch challenge/login stays not-dispatched", () => {
  for (const [gate, code, checkpointPhase, innerStage, nextStep] of GATES) {
    const verdict = evaluateArenaLifecycle(obs({ [gate]: true }))
    expect(verdict).toMatchObject({
      state: gate, code, checkpointPhase, innerStage, nextStep,
      dispatchState: "not-dispatched",
      resumeAction: "wait-for-human-choice",
      humanChoiceRequired: true, resendAllowed: false })
    expect(evaluateArenaResume({ checkpointPhase,
      dispatchState: "not-dispatched",
      observation: obs({ [gate]: true }) })).toMatchObject({
      dispatchState: "not-dispatched",
      resumeAction: "wait-for-human-choice", innerStage, nextStep })
    // Checkpoint proof contradicting the fresh claim is uncertain:
    // the human gate does not erase dispatch doubt.
    expect(evaluateArenaResume({ checkpointPhase,
      dispatchState: "uncertain",
      observation: obs({ [gate]: true }) })).toMatchObject({
      dispatchState: "uncertain", resumeAction: "reconcile-only",
      nextStep: "do-not-resend-check-site-tab" })
  }
})

test("H68-8 bare top-level section is never an explicit owner section", () => {
  // Bare top-level section alone: generic host metadata, not read.
  expect(arenaExplicitSectionChoice({ section: "auto" })).toBeNull()
  // Beside a label-only owner choice it must not fill the owner's
  // missing section; the genuine label choice is preserved as-is.
  expect(arenaExplicitSectionChoice({
    section: "auto",
    arenaOwnerChoice: { explicit: true, modelLabel: "MaxRouter" }
  })).toMatchObject({ source: "owner-choice", ownerExplicit: true,
    section: null, modelLabel: "MaxRouter" })
  // Beside a named Arena hint the bare key is still not read: no
  // conflict is manufactured from generic metadata.
  expect(arenaExplicitSectionChoice({
    section: "auto", arenaSection: "code"
  })).toMatchObject({ source: "section-hint", ownerExplicit: false,
    section: "code" })
})

test("H68-8 a section hint never merges into an owner choice", () => {
  // Namespaced bare section and arenaSection hints alike: a hint
  // supplying the section a label-only owner choice omitted does not
  // become owner-chosen, in either namespace.
  for (const metadata of [
    { maxrouter: { section: "auto",
      arenaOwnerChoice: { explicit: true, modelLabel: "MaxRouter" } } },
    { arena: { arenaSection: "auto",
      arenaOwnerChoice: { explicit: true, modelLabel: "MaxRouter" } } },
    { arenaSection: "auto",
      arenaOwnerChoice: { explicit: true, modelLabel: "MaxRouter" } }
  ]) {
    expect(arenaExplicitSectionChoice(metadata)).toMatchObject({
      source: "owner-choice", ownerExplicit: true, section: null,
      modelLabel: "MaxRouter" })
  }
  // A hint contradicting the owner's own section stays invalid, and
  // a section named inside the owner choice itself stays explicit.
  expect(arenaExplicitSectionChoice({ maxrouter: {
    section: "auto",
    arenaOwnerChoice: { explicit: true, section: "code" } } }).invalid)
    .toBe(true)
  expect(arenaExplicitSectionChoice({
    section: "text",
    arenaOwnerChoice: { explicit: true, section: "auto" }
  })).toMatchObject({ ownerExplicit: true, section: "auto" })
  // Hint alone is still a hint, never owner-explicit.
  expect(arenaExplicitSectionChoice({ maxrouter: { section: "code" } }))
    .toMatchObject({ source: "section-hint", ownerExplicit: false,
      section: "code" })
})

test("H68-8 laundered Auto refuses at the wiring plan; genuine owner Auto does not", () => {
  const autoDecision = { dispatchAllowed: true, action: "switch",
    targetSection: "auto", substitution: "none",
    modelLabel: null, modelKind: null }
  const laundered = arenaExplicitSectionChoice({
    section: "auto",
    arenaOwnerChoice: { explicit: true, modelLabel: "MaxRouter" } })
  const refused = planArenaSectionSwitch({ decision: autoDecision,
    explicitChoice: laundered, currentSection: "text" })
  expect(refused.code).toBe("ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  expect(refused.explicit).toBe(true)
  expect(refused.reason).toContain("explicit owner choice")
  // A bare hint section is not labelled explicit in the plan either.
  const hintPlan = planArenaSectionSwitch({
    decision: { dispatchAllowed: true, action: "stay",
      targetSection: "code", substitution: "none",
      modelLabel: null, modelKind: null },
    explicitChoice: { source: "section-hint", ownerExplicit: false,
      section: "code", modelLabel: null },
    currentSection: "code" })
  expect(hintPlan).toMatchObject({ required: true, code: null,
    explicit: false })
  expect(hintPlan.reason).toContain("section hint")
  // Genuine owner-chosen Auto passes the owner-choice gate (and then
  // still refuses as a non-candidate dispatch section).
  const genuine = planArenaSectionSwitch({ decision: autoDecision,
    explicitChoice: arenaExplicitSectionChoice({
      arenaOwnerChoice: { explicit: true, section: "auto" } }),
    currentSection: "text" })
  expect(genuine.code).toBe("ARENA_SECTION_NOT_AGENT_CANDIDATE")
  expect(genuine.explicit).toBe(true)
})
