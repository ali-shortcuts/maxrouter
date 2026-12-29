// Truthful exit codes for the opt-in live-review scripts.
//
// The review scripts record failures in their JSON report (report.error,
// per-site error/status/stage) instead of throwing, so the evidence file
// and ::notice:: annotation are always written. Before this helper they
// then exited 0, so CI went green on a failed review. Every review
// script now ends by calling markReviewFailure(report): the report is
// still written first, but a failed review exits non-zero.
//
// A review counts as failed when the report carries an error or a
// startup failure, an uncertain dispatch, or any per-site row carries
// an error or a status / stage that is not a recognised success.
// Unknown statuses AND unknown stages fail closed: a new stop state
// must be classified here deliberately, never silently green. An
// uncertain dispatch (the send click may or may not have landed) is
// never a pass, whatever terminal stage the script recorded after it:
// the turn must not be retried and the review must not go green.

const SUCCESS_STATUSES = new Set([
  "expected-text-observed-not-full-acceptance",
  "public-surface-controls-collected-not-chat-verified",
  "public-dom-collected-not-chat-verified",
  "arena-surface-review-finished-read-only",
])

// Every terminal stage a review script may legitimately finish on.
// Anything else -- initial/in-progress stages (launch, catalogue,
// first-turn, ...), failure stages (*-stop, no-confirmed-*,
// cache-not-verified, ...) and any stage this list does not know --
// fails closed until it is classified here deliberately.
const SUCCESS_STAGES = new Set([
  // review-access-gates.mjs
  "askai-hero-form-observed-not-submitted",
  "arena-composer-filled-not-submitted",
  "arena-single-reviewed-send-no-retry",
  "infinall-public-login-only-no-account",
  // review-duckai-diagnostic.mjs
  "selected-model-preparation-no-dispatch",
  "expected-text-observed-not-runtime-acceptance",
  // review-duckai-ui.mjs
  "catalogue-current-choice-new-chat-no-dispatch",
  // review-gemma-bridge.mjs
  "preparation-complete-no-dispatch",
  "two-turn-runtime-flow-completed",
  // review-gemma-second-model.mjs
  "second-model-guest-flow-passed",
  // review-live-flow.mjs
  "duck-expected-text-observed-not-runtime-acceptance",
  "runtime-preparation-complete-no-dispatch",
  "runtime-two-turn-flow-completed",
])

// Report values are untrusted text; only bounded identifier-shaped
// values are echoed into the failure line.
const label = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][\w.-]{0,79}$/.test(value)
    ? value : "unrecognized-value"

function rowReasons(row, where) {
  if (!row || typeof row !== "object")
    return [`where=${where} why=missing-row next=inspect the report artifact; the review recorded no outcome for this row`]
  const reasons = []
  if (row.error)
    reasons.push(`where=${where} why=recorded-error error=${label(row.error)} next=inspect the report artifact and fix the recorded failure before rerunning the review`)
  // Uncertain dispatch is checked before status/stage: a success-shaped
  // terminal stage recorded after a possibly-landed send (Arena
  // uncertainDispatch, Gemma turnUncertain) must never pass green.
  for (const flag of ["uncertainDispatch", "turnUncertain"])
    if (row[flag])
      reasons.push(`where=${where} why=uncertain-dispatch flag=${flag} stage=${label(row.stage)} next=do not retry or resend the turn; reconcile from the report artifact and rerun only as a fresh opted-in review`)
  if (typeof row.status === "string" && !SUCCESS_STATUSES.has(row.status))
    reasons.push(`where=${where} why=unrecognized-or-failure-status status=${label(row.status)} next=classify this status in scripts/review-exit.mjs deliberately or fix the review failure`)
  if (typeof row.stage === "string" && !SUCCESS_STAGES.has(row.stage))
    reasons.push(`where=${where} why=unrecognized-or-nonterminal-stage stage=${label(row.stage)} next=the review did not reach a recognised terminal stage; inspect the report artifact, and classify a genuinely new terminal stage in scripts/review-exit.mjs deliberately`)
  // A row with no status, stage, error or nested surfaces recorded no
  // outcome at all; incomplete evidence fails closed, never green.
  if (typeof row.status !== "string" && typeof row.stage !== "string"
    && !Array.isArray(row.arenaSurfaces))
    reasons.push(`where=${where} why=no-outcome-recorded next=inspect the report artifact; the review recorded neither status nor stage for this row`)
  if (Array.isArray(row.arenaSurfaces))
    row.arenaSurfaces.forEach((surface, index) =>
      reasons.push(...rowReasons(surface,
        `${where}/arenaSurface:${label(surface?.id ?? index)}`)))
  return reasons
}

// Exact failure reasons (why / where / next step), empty when the
// review genuinely passed.
export function reviewFailureReasons(report) {
  if (!report || typeof report !== "object")
    return ["where=report why=missing-report next=inspect the review job log; no report object was produced"]
  const reasons = []
  if (report.error)
    reasons.push(`where=report why=recorded-error error=${label(report.error)} next=inspect the report artifact and fix the recorded failure before rerunning the review`)
  if (report.startupStatus)
    reasons.push(`where=report why=startup-failure startupStatus=${label(report.startupStatus)} next=fix the browser startup problem named in the report, then rerun the opted-in review`)
  for (const flag of ["uncertainDispatch", "turnUncertain"])
    if (report[flag])
      reasons.push(`where=report why=uncertain-dispatch flag=${flag} stage=${label(report.stage)} next=do not retry or resend the turn; reconcile from the report artifact and rerun only as a fresh opted-in review`)
  if (typeof report.stage === "string" && !SUCCESS_STAGES.has(report.stage))
    reasons.push(`where=report why=unrecognized-or-nonterminal-stage stage=${label(report.stage)} next=the review did not reach a recognised terminal stage; inspect the report artifact, and classify a genuinely new terminal stage in scripts/review-exit.mjs deliberately`)
  if (typeof report.status === "string" && !SUCCESS_STATUSES.has(report.status))
    reasons.push(`where=report why=unrecognized-or-failure-status status=${label(report.status)} next=classify this status in scripts/review-exit.mjs deliberately or fix the review failure`)
  if (report.secondModelGuestFlowPassed === false
    && report.stage === "second-model-guest-flow-passed")
    reasons.push("where=report why=contradictory-outcome stage=second-model-guest-flow-passed secondModelGuestFlowPassed=false next=inspect the report artifact; the recorded stage and pass flag disagree")
  if (Array.isArray(report.sites)) {
    if (report.sites.length === 0)
      reasons.push("where=report why=no-sites-recorded next=inspect the report artifact; the review covered no site")
    report.sites.forEach((row, index) =>
      reasons.push(...rowReasons(row, `site:${label(row?.id ?? index)}`)))
    return reasons
  }
  // No sites, status or stage: the report recorded no outcome.
  if (typeof report.status !== "string"
    && typeof report.stage !== "string")
    reasons.push("where=report why=no-outcome-recorded next=inspect the report artifact; the review recorded neither status nor stage")
  return reasons
}

export function reviewFailed(report) {
  return reviewFailureReasons(report).length > 0
}

// Sets process.exitCode = 1 when the review failed and prints the
// exact why/where/next step for every reason. Returns the verdict so
// callers/tests can assert it. Never throws and never masks an
// already-set non-zero exit code.
export function markReviewFailure(report) {
  const reasons = reviewFailureReasons(report)
  if (reasons.length > 0) {
    for (const reason of reasons)
      console.error(`::error title=Live review failed::${reason}`)
    if (!process.exitCode) process.exitCode = 1
  }
  return reasons.length > 0
}
