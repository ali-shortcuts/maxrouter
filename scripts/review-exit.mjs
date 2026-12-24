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
// startup failure, or any per-site row carries an error or a status /
// stage that is not a recognised success. Unknown statuses fail closed:
// a new stop state must be classified here deliberately, never silently
// green.

const SUCCESS_STATUSES = new Set([
  "expected-text-observed-not-full-acceptance",
  "public-surface-controls-collected-not-chat-verified",
  "public-dom-collected-not-chat-verified",
  "arena-surface-review-finished-read-only",
])

const FAILURE_STAGE = /(?:-stop|-failed|no-confirmed|not-verified|uncertain|denied)/

function rowFailed(row) {
  if (!row || typeof row !== "object") return true
  if (row.error) return true
  if (typeof row.status === "string" && !SUCCESS_STATUSES.has(row.status))
    return true
  if (typeof row.stage === "string" && FAILURE_STAGE.test(row.stage))
    return true
  if (Array.isArray(row.arenaSurfaces)
    && row.arenaSurfaces.some(rowFailed)) return true
  return false
}

export function reviewFailed(report) {
  if (!report || typeof report !== "object") return true
  if (report.error || report.startupStatus) return true
  if (typeof report.stage === "string" && FAILURE_STAGE.test(report.stage))
    return true
  if (report.secondModelGuestFlowPassed === false
    && report.stage === "cache-not-verified") return true
  if (Array.isArray(report.sites))
    return report.sites.length === 0 || report.sites.some(rowFailed)
  return false
}

// Sets process.exitCode = 1 when the review failed. Returns the verdict
// so callers/tests can assert it. Never throws and never masks an
// already-set non-zero exit code.
export function markReviewFailure(report) {
  const failed = reviewFailed(report)
  if (failed && !process.exitCode) process.exitCode = 1
  return failed
}
