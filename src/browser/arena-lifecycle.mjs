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
//   acceptance is observed as the dialog being gone.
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
//   an uncertain dispatched turn is reconciled from evidence and is
//   never resent, on resume or otherwise. The only dispatch-shaped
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
  if (delta < 0 || delta > 1)
    return verdict("ambiguous", { ...counts, dispatchState: "uncertain",
      reasons: Object.freeze([delta < 0
        ? "assistant elements vanished; history identity is unproven"
        : "more than one new assistant element in one turn is ambiguous"]) })
  // Stop states outrank progress shapes: a challenge/terms/login gate
  // showing over a generating or landed turn is still a human stop.
  if (observation.challenge === true)
    return verdict("challenge", { ...counts, dispatchState: claimed,
      resumeAction: "wait-for-human-choice" })
  if (observation.termsDialog === true) {
    // Draft retained + no increment is observed not-dispatched
    // evidence; any other observed shape is uncertain. The verdict
    // is the most severe of claimed and observed: observed evidence
    // never downgrades a claimed dispatched/uncertain turn into a
    // resendable not-dispatched one.
    const observedState = delta === 0
      && observation.draftRetained === true
      ? "not-dispatched" : "uncertain"
    const severity = { "not-dispatched": 0, dispatched: 1, uncertain: 2 }
    const dispatchState = severity[claimed] >= severity[observedState]
      ? claimed : observedState
    return verdict("terms-gate", { ...counts, dispatchState,
      resumeAction: dispatchState === "not-dispatched"
        ? "wait-for-human-choice" : "reconcile-only" })
  }
  if (observation.login === true)
    return verdict("login", { ...counts, dispatchState: claimed,
      resumeAction: "wait-for-human-choice" })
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
  const base = { checkpointPhase: checkpointPhase ?? null,
    state: verdictNow.state, code: verdictNow.code,
    dispatch: "fail-closed", dispatchAllowed: false,
    resendAllowed: false, automaticRetry: false,
    bugPhase: "checkpoint-resume" }
  const done = (resumeAction) => Object.freeze({ ...base, resumeAction })
  if (verdictNow.state === "done")
    return done("read-landed-answer")
  if (["terms-gate", "challenge", "login"].includes(verdictNow.state))
    return done(verdictNow.dispatchState === "not-dispatched"
      || verdictNow.state !== "terms-gate"
      ? "wait-for-human-choice" : "reconcile-only")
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
    return done("dispatch-once-after-human-choice")
  return done("reconcile-only")
}
