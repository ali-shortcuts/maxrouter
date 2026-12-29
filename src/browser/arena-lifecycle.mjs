// Arena turn lifecycle: pure decision logic over structural
// observations (counts/flags only), evidence-bound to the signed-in
// cloud session of 2026-12-20 recorded in sites.mjs
// ARENA_SIGNED_IN_EVIDENCE: first-send Terms dialog, "Generating..."
// with a Stop control, completed reply with Like/Dislike/Copy and an
// "Ask followup" composer, and an exact follow-up reply. That
// evidence supplies labels/states, no DOM selectors: Arena stays
// chatMapped:false and dispatch fail-closed, and nothing here clicks,
// accepts terms, votes, or sends. It only classifies what a future
// reviewed reader observed, so the counting/stop/resume rules are
// proven on fixtures before any selector is pinned.
//
// Rules enforced here:
// - The Terms dialog is a coded stop state requiring a human choice
//   (ARENA_TERMS_HUMAN_CHOICE_REQUIRED). The driver never accepts it,
//   and a caller assertion that the human accepted proves nothing:
//   acceptance is observed as the dialog being gone. A Terms dialog
//   over a generating/error/completed shape is uncertain, never
//   laundered into resendable not-dispatched (cycle 80 H79-2).
// - Generating requires BOTH the Generating... text and a visible,
//   enabled, non-opacity-parked Stop control. Either alone is
//   generating-unproven (wait), never done and never idle.
// - Done requires exactly one new assistant element
//   (assistantCount === assistantBefore + 1), no busy shape, the full
//   Like/Dislike/Copy action row, and the Ask-followup composer. The
//   same exactly-one rule counts follow-up turns (before=1, count=2).
//   Stale actions with no increment are the prior turn, not done; an
//   increment without the full shape is landed-but-unstable; surplus
//   or vanished elements are ambiguous and fail closed.
// - Error/challenge/login are coded stops with a checkpoint phase;
//   a challenge/login gate beside a landed increment (or any shape
//   where dispatch may already have happened) is uncertain and
//   reconcile-only, never not-dispatched inviting a resend; only a
//   proven pre-dispatch gate stays not-dispatched. An uncertain
//   dispatched turn is reconciled from evidence and is never resent,
//   on resume or otherwise. The only dispatch-shaped
//   resume is the first dispatch after a human cleared the Terms
//   gate with the draft provably retained and no increment — and
//   even that stays fail-closed until a reviewed Arena map exists.
// - Every verdict names its bug-monitor phase so the canonical
//   maxrouter-bugs.jsonl records the lifecycle stage, counts only.

export const ARENA_LIFECYCLE_STATES = Object.freeze([
  "empty", "terms-gate", "generating", "generating-unproven",
  "answer-landed-unstable", "done", "error", "challenge", "login",
  "ambiguous"
])
export const ARENA_LIFECYCLE_CODES = Object.freeze({
  "empty": null,
  "terms-gate": "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
  "generating": null,
  "generating-unproven": "ARENA_GENERATING_UNPROVEN",
  "answer-landed-unstable": "ARENA_COMPLETION_UNPROVEN",
  "done": null,
  "error": "BROWSER_SITE_ERROR",
  "challenge": "BROWSER_CAPTCHA_REQUIRED",
  "login": "BROWSER_LOGIN_REQUIRED",
  "ambiguous": "BROWSER_AMBIGUOUS_RESPONSE"
})
// Bug-monitor phases (TURN_EVENT_STEPS in bug-monitor.mjs). Busy/done/
// error/challenge reuse the canonical turn steps; the Arena-specific
// stages get their own so a Terms stop is never filed as a challenge.
export const ARENA_LIFECYCLE_PHASES = Object.freeze([
  "terms-gate-seen", "busy-seen", "completion", "follow-up-ready",
  "turn-error", "challenge-seen", "checkpoint-resume"
])
const BUG_PHASE = {
  "empty": "turn-prepare", "terms-gate": "terms-gate-seen",
  "generating": "busy-seen", "generating-unproven": "busy-seen",
  "answer-landed-unstable": "answer-landed", "done": "completion",
  "error": "turn-error", "challenge": "challenge-seen",
  "login": "turn-error", "ambiguous": "turn-error"
}
const CHECKPOINT_PHASE = {
  "empty": "ready", "terms-gate": "paused-terms",
  "generating": "dispatched-uncertain",
  "generating-unproven": "dispatched-uncertain",
  "answer-landed-unstable": "dispatched-uncertain",
  "done": "completed", "error": "failed-resumable",
  "challenge": "paused-challenge", "login": "paused-login",
  "ambiguous": "dispatched-uncertain"
}
const OBSERVATION_KEYS = new Set([
  "assistantBefore", "assistantCount", "dispatchState", "termsDialog",
  "generatingText", "stopControl", "answerActions", "followUpComposer",
  "errorCount", "challenge", "login", "draftRetained",
  // Accepted in the shape only so a caller assertion is explicitly
  // ignored rather than smuggled: it never changes a verdict.
  "termsAcceptedByHuman"
])
const DISPATCH_STATES = new Set(["not-dispatched", "dispatched", "uncertain"])
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value)
const count = (value) => Number.isInteger(value) && value >= 0 && value <= 100_000
  ? value : null

function verdict(state, fields = {}) {
  return Object.freeze({
    state, code: ARENA_LIFECYCLE_CODES[state],
    humanChoiceRequired: state === "terms-gate" || state === "challenge"
      || state === "login",
    driverAction: "none",
    // Arena has no reviewed map: classification never enables dispatch.
    dispatch: "fail-closed", dispatchAllowed: false,
    resendAllowed: false, automaticRetry: false,
    checkpointPhase: CHECKPOINT_PHASE[state],
    bugPhase: BUG_PHASE[state],
    resumeAction: "reconcile-only",
    ...fields
  })
}

export function evaluateArenaLifecycle(observation) {
  if (!plain(observation)
    || Object.keys(observation).some((key) => !OBSERVATION_KEYS.has(key)))
    return verdict("ambiguous", { assistantDelta: null,
      exactlyOneIncrement: false, dispatchState: "uncertain",
      reasons: Object.freeze(["observation must be counts/flags only; unknown fields are never interpreted"]) })
  const before = count(observation.assistantBefore)
  const observed = count(observation.assistantCount)
  const errors = count(observation.errorCount ?? 0)
  // An unknown dispatch state is not proof nothing was sent.
  const claimed = DISPATCH_STATES.has(observation.dispatchState)
    ? observation.dispatchState : "uncertain"
  if (before === null || observed === null || errors === null)
    return verdict("ambiguous", { assistantDelta: null,
      exactlyOneIncrement: false, dispatchState: "uncertain",
      reasons: Object.freeze(["assistant/error counts must be bounded non-negative integers"]) })
  // R10/H22-5: a malformed stop flag ("yes", 1, "true") was read
  // as absent by the strict === true checks below, so a challenge/
  // Terms/login/busy shape in a non-boolean spelling was masked
  // and the turn could classify done. Every flag that can stop or
  // complete a turn must be a real boolean when present; anything
  // else is ambiguous/uncertain, never done and never idle.
  const flagFields = ["termsDialog", "generatingText", "challenge",
    "login", "draftRetained", "followUpComposer"]
  const nestedFlags = [
    ["stopControl", ["visible", "enabled", "opacityHidden"]],
    ["answerActions", ["like", "dislike", "copy"]]]
  const malformedFlag = flagFields.some((field) =>
    observation[field] !== undefined
    && typeof observation[field] !== "boolean")
    || nestedFlags.some(([field, keys]) =>
      observation[field] !== undefined
      && (!plain(observation[field])
        || keys.some((key) => observation[field][key] !== undefined
          && typeof observation[field][key] !== "boolean")))
  if (malformedFlag)
    return verdict("ambiguous", {
      assistantBefore: before, assistantCount: observed,
      assistantDelta: observed - before,
      exactlyOneIncrement: observed - before === 1,
      dispatchState: "uncertain", innerStage: "lifecycle-observation",
      nextStep: "do-not-resend-check-site-tab",
      reasons: Object.freeze(["stop/completion flags must be booleans; a malformed flag is never read as an absent gate"]) })
  const delta = observed - before
  const exactlyOne = delta === 1
  const stop = plain(observation.stopControl) ? observation.stopControl : {}
  const stopUsable = stop.visible === true && stop.enabled === true
    && stop.opacityHidden !== true
  const generatingText = observation.generatingText === true
  const actions = plain(observation.answerActions) ? observation.answerActions : {}
  const fullActions = actions.like === true && actions.dislike === true
    && actions.copy === true
  const followUp = observation.followUpComposer === true
  const counts = { assistantBefore: before, assistantCount: observed,
    assistantDelta: delta, exactlyOneIncrement: exactlyOne }
  // Challenge/login gate verdict (H68-6): the gate never launders a
  // turn that may already have been dispatched into not-dispatched.
  // Only a proven pre-dispatch shape (no increment, draft retained,
  // no busy/error surface) beside a not-dispatched claim stays
  // not-dispatched; a landed increment, a gone draft, a busy/error
  // shape, or a claimed dispatched/uncertain turn keeps the turn
  // uncertain/dispatched, reconcile-only, do-not-resend.
  const gateVerdict = (state, innerStage, humanNextStep) => {
    const provenPreDispatch = delta === 0
      && observation.draftRetained === true
      && !generatingText && !stopUsable && errors === 0
    const dispatchState = claimed !== "not-dispatched" ? claimed
      : provenPreDispatch ? "not-dispatched" : "uncertain"
    const preDispatch = dispatchState === "not-dispatched"
    return verdict(state, { ...counts, dispatchState, innerStage,
      resumeAction: preDispatch
        ? "wait-for-human-choice" : "reconcile-only",
      nextStep: preDispatch
        ? humanNextStep : "do-not-resend-check-site-tab",
      reasons: Object.freeze([preDispatch
        ? `${state} gate proven pre-dispatch: no assistant increment, draft retained, no busy/error shape`
        : exactlyOne
          ? `${state} gate beside a landed assistant increment; dispatch outcome is uncertain and the turn must not be resent`
          : `${state} gate shape does not prove pre-dispatch; dispatch outcome is uncertain and the turn must not be resent`]) })
  }
  if (delta < 0 || delta > 1)
    return verdict("ambiguous", { ...counts, dispatchState: "uncertain",
      reasons: Object.freeze([delta < 0
        ? "assistant elements vanished; history identity is unproven"
        : "more than one new assistant element in one turn is ambiguous"]) })
  // Stop states outrank progress shapes: a challenge/terms/login gate
  // showing over a generating or landed turn is still a human stop.
  if (observation.challenge === true)
    return gateVerdict("challenge", "gate-challenge",
      "solve-verification-in-site-tab")
  if (observation.termsDialog === true) {
    // Cycle 80 H79-2: draft retained + no increment alone laundered
    // a generating/error/completed shape into resendable
    // not-dispatched (Terms dialog over a live generation, Stop
    // usable, error surface: the paused-terms checkpoint then
    // resumed as dispatch-once). Proven pre-dispatch is the same
    // strict shape as the challenge/login gate, plus no completion
    // shape: no increment, draft retained, no Generating... text,
    // no usable Stop, no error surface, no full answer-action row
    // and no follow-up composer. Any other observed shape is
    // uncertain. The verdict is the most severe of claimed and
    // observed: observed evidence never downgrades a claimed
    // dispatched/uncertain turn into a resendable one.
    const provenPreDispatch = delta === 0
      && observation.draftRetained === true
      && !generatingText && !stopUsable && errors === 0
      && !fullActions && !followUp
    const observedState = provenPreDispatch
      ? "not-dispatched" : "uncertain"
    const severity = { "not-dispatched": 0, dispatched: 1, uncertain: 2 }
    const dispatchState = severity[claimed] >= severity[observedState]
      ? claimed : observedState
    const preDispatch = dispatchState === "not-dispatched"
    return verdict("terms-gate", { ...counts, dispatchState,
      innerStage: "gate-terms",
      nextStep: preDispatch
        ? "accept-terms-manually-or-stop"
        : "do-not-resend-check-site-tab",
      resumeAction: preDispatch
        ? "wait-for-human-choice" : "reconcile-only",
      reasons: Object.freeze([preDispatch
        ? "terms gate proven pre-dispatch: no assistant increment, draft retained, no busy/error/completion shape"
        : exactlyOne
          ? "terms gate beside a landed assistant increment; dispatch outcome is uncertain and the turn must not be resent"
          : "terms gate shape does not prove pre-dispatch (busy, error, completion, increment or draft proof missing); dispatch outcome is uncertain and the turn must not be resent"]) })
  }
  if (observation.login === true)
    return gateVerdict("login", "gate-login",
      "sign-in-manually-in-site-tab")
  if (errors > 0 && !exactlyOne)
    return verdict("error", { ...counts, dispatchState: claimed })
  if (generatingText && stopUsable)
    return verdict("generating", { ...counts, dispatchState: "dispatched",
      driverAction: "wait" })
  if (generatingText || stopUsable)
    return verdict("generating-unproven", { ...counts,
      dispatchState: claimed === "not-dispatched" ? "uncertain" : claimed,
      driverAction: "wait" })
  if (errors > 0)
    // An error surface beside a landed increment cannot be told apart
    // from a partial/refused turn: ambiguous, never served as done.
    return verdict("ambiguous", { ...counts, dispatchState: "uncertain",
      reasons: Object.freeze(["error surface beside a landed increment is ambiguous"]) })
  if (exactlyOne) {
    if (fullActions && followUp)
      return verdict("done", { ...counts, dispatchState: "dispatched",
        driverAction: "read-answer", resumeAction: "read-landed-answer",
        // A follow-up turn completes into the follow-up-ready phase;
        // the first turn completes as plain completion.
        bugPhase: before > 0 ? "follow-up-ready" : "completion" })
    return verdict("answer-landed-unstable", { ...counts,
      dispatchState: "dispatched", driverAction: "wait" })
  }
  return verdict("empty", { ...counts, dispatchState: claimed,
    resumeAction: claimed === "not-dispatched" ? "none" : "reconcile-only" })
}

// Resume decision for a checkpointed Arena turn. Pure: it reads the
// checkpoint phase/dispatch proof plus a fresh structural observation
// and names the only permitted next action. No branch resends a
// dispatched or uncertain turn, and no branch enables dispatch while
// Arena is unmapped.
export function evaluateArenaResume({ checkpointPhase, dispatchState,
  observation } = {}) {
  const verdictNow = evaluateArenaLifecycle(observation)
  // Checkpoint proof and the fresh verdict merge by severity: a
  // human gate (Terms/challenge/login) never erases dispatch doubt
  // recorded in the checkpoint, and a fresh landed/busy shape never
  // downgrades to the checkpoint's not-dispatched claim (H68-6).
  // Unknown checkpoint proof is uncertain, never not-dispatched.
  const severity = { "not-dispatched": 0, dispatched: 1, uncertain: 2 }
  const checkpointClaim = DISPATCH_STATES.has(dispatchState)
    ? dispatchState : "uncertain"
  const mergedDispatchState =
    severity[checkpointClaim] >= severity[verdictNow.dispatchState]
      ? checkpointClaim : verdictNow.dispatchState
  const base = { checkpointPhase: checkpointPhase ?? null,
    state: verdictNow.state, code: verdictNow.code,
    dispatchState: mergedDispatchState,
    innerStage: verdictNow.innerStage ?? null,
    dispatch: "fail-closed", dispatchAllowed: false,
    resendAllowed: false, automaticRetry: false,
    bugPhase: "checkpoint-resume" }
  const done = (resumeAction, extra = {}) =>
    Object.freeze({ ...base, resumeAction, ...extra })
  if (verdictNow.state === "done")
    return done("read-landed-answer",
      { nextStep: "do-not-resend-check-site-tab" })
  if (["terms-gate", "challenge", "login"].includes(verdictNow.state)) {
    const preDispatch = mergedDispatchState === "not-dispatched"
    return done(preDispatch
      ? "wait-for-human-choice" : "reconcile-only",
    { nextStep: preDispatch ? verdictNow.nextStep
      : "do-not-resend-check-site-tab" })
  }
  // The one dispatch-shaped resume: Terms pause, dialog now gone
  // (observed, not asserted), draft provably retained, no increment,
  // and dispatch proof still not-dispatched. This is a first dispatch
  // after a human choice, not a resend — and it remains fail-closed
  // until a reviewed Arena map exists.
  if (checkpointPhase === "paused-terms"
    && dispatchState === "not-dispatched"
    && verdictNow.state === "empty"
    && verdictNow.dispatchState === "not-dispatched"
    && observation?.draftRetained === true)
    return done("dispatch-once-after-human-choice", { nextStep: "none" })
  return done("reconcile-only",
    { nextStep: "do-not-resend-check-site-tab" })
}
