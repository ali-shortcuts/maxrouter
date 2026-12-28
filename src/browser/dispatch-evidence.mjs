// Shared dispatch-evidence reader (cycle 78 H77-2/H77-3).
//
// One merge for the bug monitor and the CLI/MCP error face: every
// dispatch stamp spelling, counted send tally, repair tally and
// structural proof (busy/answer/completion/stall stage or phase,
// dispatched/landed step outcome, stall shape, post-send
// diagnosis, counted chat requests/failures/answers, sawBusy /
// composerCleared, observed or page assistant/done controls, a
// completed or repairing tool loop, a send-click inner stage) is
// read wherever it rides -- top level, retry/detail/error/counts
// bags, the runtime bugContext/bug bags, a nested toolLoop or
// internalPhase bag, or the error.cause chain. The two layers
// used to read different subsets (the monitor never entered
// bugContext/toolLoop or read repair tallies; the CLI never read
// structural proof), so a stale notDispatched/dispatched:false
// claim beside that evidence filed or printed resend guidance
// for a turn that may already have landed: a duplicate-send
// invitation. Most severe evidence wins; proven not-dispatched
// survives only with no harder or contradictory evidence.
// Bounded and cycle-safe: bags expand four nested levels, the
// cause chain four, and the seen map is keyed by role so one bag
// shared as both retry and detail is still read in the detail
// role, where its dispatched:null is an explicit uncertain stamp.

const UNCERTAIN_STATES = new Set(["unknown", "uncertain",
  "dispatched-uncertain", "dispatch-pending"])
const STRUCTURAL_STAGES = new Set(["dispatch", "dispatch-evidence",
  "busy-seen", "busy-detached", "answer-landed", "wait-heartbeat",
  "completion", "stall-timeout", "follow-up-ready"])
const STRUCTURAL_PHASES = new Set(["dispatch", "generating",
  "completion", "tool-loop", "done", "followup-ready",
  "between-tool-turns", "awaiting-tool-result", "completed",
  "marker-repair", "guard-repair", "ack-repair"])
const STRUCTURAL_STEP_OUTCOMES = new Set(["dispatched", "landed",
  "complete", "completed", "repair-dispatched", "busy"])
const STRUCTURAL_DIAGNOSES = new Set(["stream-no-token",
  "fake-completion", "answer-partial", "heading-only",
  "site-http-refusal", "chat-request-failed", "marker-drift"])
const STRUCTURAL_COUNT_KEYS = ["chatRequests", "chatFailed",
  "chatRefusals", "answersObserved", "answerCount", "ans",
  "ansTextLen", "busyCount", "heading", "stopCount",
  "generatingMarkers", "answerActions"]
const STRUCTURAL_PAGE_COUNT_KEYS = ["assistant", "turn", "busy", "done"]
const STRUCTURAL_INNER_STAGES = new Set([
  "deepseek-dispatch-evidence", "generation-stall", "answer-count"])
// A send-click/send inner stage proves the click was attempted,
// not that it landed: uncertain dispatch (do-not-resend), never
// proven dispatched and never laundered into retry guidance.
// The one bounded exception is explicit clickNotDelivered proof
// beside a not-dispatched stamp (abort/obstruction during the
// actionability wait, before the real click): that pair proves
// the click never fired, so the stage alone must not launder a
// proven pre-click stop into uncertain dispatch. A bare
// notDispatched claim at send-click, with no clickNotDelivered
// proof, stays uncertain exactly as before.
const UNCERTAIN_INNER_STAGES = new Set(["send-click",
  "deepseek-send-click", "deepseek-send"])
const REPAIR_STAGES = new Set(["guard-repair", "marker-repair",
  "ack-repair"])
const REPAIR_TALLY_KEYS = ["guardRepairs", "markerRepairs",
  "ackRepairs", "repairCount"]
const TOOL_LOOP_DONE_OUTCOMES = new Set(["complete", "completed",
  "landed", "dispatched"])
const TOOL_LOOP_DONE_STAGES = new Set(["tool-result",
  "final-confirmation", "chunk-final", "chunk-completion"])

// Where the structural proof sits, as an exact inner stage, when
// the particle/error carries none of its own.
export const STRUCTURAL_INNER_STAGE_OF = Object.freeze({
  "busy-stage": "busy-state", "busy-phase": "busy-state",
  "busy-count": "busy-state", "saw-busy": "busy-state",
  "answer-stage": "answer-count", "answer-count": "answer-count",
  "completion-phase": "answer-count", "stall": "generation-stall",
  "dispatch-stage": "send-click", "dispatch-phase": "send-click",
  "step-outcome": "send-click", "composer-cleared": "send-click",
  "tool-loop": "answer-count", "repair": "answer-count",
  "chat-count": "answer-count", "page-count": "answer-count",
  "observed-answer": "answer-count", "diagnosis": "answer-count",
  "phase": "busy-state", "inner-stage": "answer-count"
})

const plain = (value) => value !== null && typeof value === "object"
  && !Array.isArray(value)

// repairTalliesHard: the CLI face reads a bare counted repair
// tally as a counted send (cycle 75 H74-3: a repair is a
// follow-up turn dispatched after an answer landed). The bug
// monitor's stored counts keep the cycle-75 distinction that a
// bare repair tally in a counts bag may belong to an earlier
// turn, so there a repair tally is hard evidence only in its
// toolLoop/internalPhase/bugContext context, where it belongs to
// this turn's loop.
export function readDispatchEvidence(bags,
  { repairTalliesHard = false } = {}) {
  const evidence = { hard: false, uncertain: false, boundedNot: false,
    provenNot: false, attemptFalse: false, attempted: false,
    count: null, structural: null, detailUncertain: false,
    contradictoryDispatch: false, clickNotDelivered: false,
    uncertainInnerStage: false }
  const structural = (kind) => {
    evidence.hard = true
    if (!evidence.structural) evidence.structural = kind
  }
  let detailStateUncertain = false
  const seen = new Map()
  const visit = (bag, depth, role = null, causeDepth = 0) => {
    if (!plain(bag) && !(bag instanceof Error)) return
    const roles = seen.get(bag)
    // A bag already read is re-read only in the detail role
    // (the shared retry/detail shape, where dispatched:null is
    // an explicit uncertain stamp); re-reading a stored retry
    // bag as a bare top-level bag would turn its canonical
    // dispatched:null placeholder into an uncertain stamp.
    if (roles && !(role === "detail" && !roles.has("detail")))
      return
    if (roles) roles.add(role)
    else seen.set(bag, new Set([role]))
    if (bag.dispatched === true || bag.notDispatched === false)
      evidence.hard = true
    // A retry bag's dispatched:null is the canonical unknown
    // placeholder every stored particle carries, not an explicit
    // uncertain stamp; explicit unknown rides the other
    // spellings or a null outside the retry bag.
    if ((bag.dispatched === null && role !== "retry")
      || bag.dispatchAttempted === null
      || bag.dispatchUncertain === true
      || bag.uncertainDispatch === true
      || bag.safety === "unsafe" || bag.retrySafety === "unsafe")
      evidence.uncertain = true
    if (bag.notDispatched === true) evidence.boundedNot = true
    if (bag.clickNotDelivered === true)
      evidence.clickNotDelivered = true
    if (bag.dispatched === false) evidence.provenNot = true
    if (bag.dispatchAttempted === true) evidence.attempted = true
    if (bag.dispatchAttempted === false) evidence.attemptFalse = true
    for (const state of [bag.dispatchState, bag.dispatchedState]) {
      if (state === "dispatched") evidence.hard = true
      else if (UNCERTAIN_STATES.has(state)) {
        // detail state "unknown" is also the derived canonical
        // value every unstamped stored particle carries: alone
        // it is not an explicit stamp, but beside a proven
        // not-dispatched claim it is a contradictory explicit
        // stamp and wins (below).
        if (role === "detail") detailStateUncertain = true
        else evidence.uncertain = true
      } else if (state === "not-dispatched") evidence.provenNot = true
    }
    // Counted dispatch evidence: dispatchCount and the sends /
    // chatPosts tallies, top level or in any counts bag. A turn
    // counted as sent, or a chat POST counted on the wire,
    // reached the site whatever a stale claim says.
    for (const key of ["dispatchCount", "sends", "chatPosts"]) {
      for (const value of [bag[key],
          plain(bag.counts) ? bag.counts[key] : null]) {
        if (Number.isInteger(value) && value > 0) {
          evidence.hard = true
          if (evidence.count === null || value > evidence.count)
            evidence.count = value
        }
      }
    }
    // Repair tallies (H77-3): a guard/marker/ack repair is a
    // follow-up turn dispatched after an answer landed, so a
    // counted repair in this turn's toolLoop/internalPhase/
    // bugContext (or anywhere, on the CLI face) is hard send
    // evidence even when its send tally rides as null. A repair
    // stage/kind is itself that evidence: the loop only enters
    // repair after a dispatched turn landed an answer.
    const repairContext = repairTalliesHard
      || role === "toolLoop" || role === "internalPhase"
      || role === "bugContext"
    if (repairContext) {
      for (const key of REPAIR_TALLY_KEYS) {
        if ((Number.isInteger(bag[key]) && bag[key] > 0)
          || (plain(bag.counts) && Number.isInteger(bag.counts[key])
            && bag.counts[key] > 0))
          structural("repair")
      }
    }
    if ((role === "toolLoop" && REPAIR_STAGES.has(bag.stage))
      || (role === "internalPhase" && REPAIR_STAGES.has(bag.kind)))
      structural("repair")
    // Structural proof, read in every bag: stage/step, phase,
    // step outcome, stall shape, diagnosis, busy/composer
    // flags, observed controls, tool-loop shape, send-click
    // inner stage, structural counts (top level or counts bag)
    // and page control counts. Each proves the turn reached
    // the site, so each is hard evidence over a stale claim.
    // Attempts, actions and expected-answer counts are not
    // send evidence and stay excluded; a no-chat-request
    // diagnosis is not proof either way and is ignored.
    const stage = bag.stage ?? bag.step
    if (STRUCTURAL_STAGES.has(stage))
      structural(stage === "stall-timeout" ? "stall"
        : stage.startsWith("busy") ? "busy-stage"
        : stage.startsWith("answer") || stage === "completion"
          || stage === "follow-up-ready" ? "answer-stage"
        : "dispatch-stage")
    if (STRUCTURAL_PHASES.has(bag.phase))
      structural(bag.phase === "generating" ? "busy-phase"
        : bag.phase === "completion" || bag.phase === "done"
          || bag.phase === "completed" ? "completion-phase"
        : bag.phase === "dispatch" ? "dispatch-phase" : "phase")
    else if (bag.phase === "dispatched-uncertain")
      evidence.uncertain = true
    if (STRUCTURAL_STEP_OUTCOMES.has(bag.stepOutcome))
      structural("step-outcome")
    else if (bag.stepOutcome === "uncertain")
      evidence.uncertain = true
    if (bag.outcome === "uncertain") evidence.uncertain = true
    if (typeof bag.stallShape === "string" && bag.stallShape)
      structural("stall")
    if (STRUCTURAL_DIAGNOSES.has(bag.diagnosis))
      structural("diagnosis")
    if (bag.sawBusy === true || bag.busy === true)
      structural("saw-busy")
    if (bag.composerCleared === true)
      structural("composer-cleared")
    if (plain(bag.observed)
      && (bag.observed.assistant === true
        || bag.observed.done === true))
      structural("observed-answer")
    // A nested toolLoop bag is read in its own role below; the
    // inline shape check also covers a toolLoop riding in a
    // bag the walk reaches at its depth bound.
    if (plain(bag.toolLoop)
      && (TOOL_LOOP_DONE_OUTCOMES.has(bag.toolLoop.outcome)
        || TOOL_LOOP_DONE_STAGES.has(bag.toolLoop.stage)
        || REPAIR_STAGES.has(bag.toolLoop.stage)))
      structural("tool-loop")
    if (role === "toolLoop"
      && (TOOL_LOOP_DONE_OUTCOMES.has(bag.outcome)
        || TOOL_LOOP_DONE_STAGES.has(bag.stage)))
      structural("tool-loop")
    for (const inner of [bag.innerStage, bag.errorStage]) {
      if (STRUCTURAL_INNER_STAGES.has(inner))
        structural("inner-stage")
      if (UNCERTAIN_INNER_STAGES.has(inner))
        evidence.uncertainInnerStage = true
    }
    for (const countsBag of [bag,
        plain(bag.counts) ? bag.counts : null]) {
      if (!countsBag) continue
      for (const key of STRUCTURAL_COUNT_KEYS)
        if (Number.isInteger(countsBag[key]) && countsBag[key] > 0)
          structural(key === "busyCount" || key === "stopCount"
              || key === "generatingMarkers" ? "busy-count"
            : key.startsWith("chat") ? "chat-count" : "answer-count")
      if (Number.isInteger(countsBag.messageCount)
        && countsBag.messageCount >= 2)
        structural("answer-count")
      // Page control counts ride a counts bag (or the counts
      // role itself), never a bare top-level assistant/turn key.
      if (countsBag !== bag || role === "counts")
        for (const key of STRUCTURAL_PAGE_COUNT_KEYS)
          if (Number.isInteger(countsBag[key]) && countsBag[key] > 0)
            structural("page-count")
    }
    if (plain(bag.page) && plain(bag.page.counts))
      for (const key of STRUCTURAL_PAGE_COUNT_KEYS)
        if (Number.isInteger(bag.page.counts[key])
          && bag.page.counts[key] > 0)
          structural("page-count")
    if (depth > 0) {
      visit(bag.retry, depth - 1, "retry", causeDepth)
      visit(bag.detail, depth - 1, "detail", causeDepth)
      visit(bag.error, depth - 1, null, causeDepth)
      visit(bag.bugContext, depth - 1, "bugContext", causeDepth)
      visit(bag.bug, depth - 1, "bug", causeDepth)
      visit(bag.toolLoop, depth - 1, "toolLoop", causeDepth)
      visit(bag.counts, depth - 1, "counts", causeDepth)
      visit(bag.internalPhase, depth - 1, "internalPhase", causeDepth)
    }
    // The wrapped cause is the same turn: its hard or uncertain
    // stamp merges most-severe-wins exactly like the outer
    // error's, never laundered by the wrapper's stale claim.
    if (causeDepth < 4)
      visit(bag.cause, depth, "cause", causeDepth + 1)
  }
  for (const bag of bags) visit(bag, 4)
  evidence.detailUncertain = detailStateUncertain
  if (detailStateUncertain && (evidence.provenNot
    || evidence.boundedNot || evidence.attemptFalse))
    evidence.uncertain = true
  // notDispatched:true beside dispatchAttempted:true is a
  // contradictory stamp pair, not bounded proof: no stamp here
  // proves which is stale, so the pair merges to uncertain
  // (unknown dispatch, do-not-resend), never proven
  // not-dispatched. Hard evidence still outranks it.
  evidence.contradictoryDispatch = evidence.boundedNot
    && evidence.attempted
  if (evidence.contradictoryDispatch && !evidence.hard)
    evidence.uncertain = true
  // Send-click stage uncertainty, resolved last so the bounded
  // clickNotDelivered + not-dispatched proof (above) can stand:
  // only that exact pair, with no attempted/hard stamp beside
  // it, keeps proven not-dispatched. Every other send-click
  // stamp is uncertain dispatch.
  if (evidence.uncertainInnerStage
      && !(evidence.clickNotDelivered
        && (evidence.boundedNot || evidence.provenNot)
        && !evidence.attempted && !evidence.hard))
    evidence.uncertain = true
  return evidence
}
