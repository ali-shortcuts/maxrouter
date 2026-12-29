import { test, expect } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { dispatchRiskOf, formatCliError }
  from "../../src/browser/cli-errors.mjs"
import {
  appendBugRecord, bugMonitorPaths, bugMonitorSummary,
  classifyBugError, sanitizeBugEvent, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"

// Cycle 44 fixer (cycle 43 hunter H43-1..H43-3):
// H43-1 cli dispatchRiskOf ignored dispatchCount > 0 and a
// contradictory second dispatched-state field, so a possibly-sent
// turn was told "nothing was resent".
// H43-2 a quota flag laundered an ambiguous dispatched turn into
// rate-limit / blocked-quota with manual retry guidance.
// H43-3 genuine dedupe repeats whose merged particle is the final
// retained event read as missingGlobalSeq integrity corruption.

const stamped = (code, stamps) => Object.assign(new Error(code), stamps)

test("H43-1: dispatchCount > 0 is dispatched risk over stale not-dispatched stamps", () => {
  for (const stamps of [
    { dispatchCount: 1 },
    { dispatchCount: 2, dispatched: false },
    { dispatchCount: 1, dispatchState: "not-dispatched" },
    { dispatchCount: 1, notDispatched: true },
    { counts: { dispatchCount: 3 }, dispatchedState: "not-dispatched" }
  ]) {
    const error = stamped("EXISTING_BROWSER_TIMEOUT",
      { ...stamps, innerStage: "op-deadline" })
    expect(dispatchRiskOf(error, "EXISTING_BROWSER_TIMEOUT")).toBe("dispatched")
    const text = formatCliError(error,
      { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN",
        generic: "command did not finish." })
    expect(text).toContain("Next: do not resend this turn")
    expect(text).toContain("Inner stage: op-deadline.")
    expect(text).not.toContain("nothing was resent")
    expect(text).not.toContain("then try again")
  }
})

test("H43-1: contradictory dispatched-state fields fail closed, most severe wins", () => {
  const cases = [
    [{ dispatchState: "not-dispatched", dispatchedState: "dispatched" },
      "dispatched"],
    [{ dispatchState: "dispatched", dispatchedState: "not-dispatched" },
      "dispatched"],
    [{ dispatchState: "not-dispatched", dispatchedState: "unknown" },
      "unknown"],
    [{ dispatchState: "not-dispatched",
      dispatchedState: "dispatch-pending" }, "unknown"],
    [{ dispatchState: "unknown", dispatchedState: "not-dispatched" },
      "unknown"]
  ]
  for (const [stamps, risk] of cases) {
    const error = stamped("BROWSER_UI_TIMEOUT",
      { ...stamps, innerStage: "composer-visible" })
    expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT")).toBe(risk)
    const text = formatCliError(error,
      { fallbackCode: "BROWSER_OPERATION_FAILED",
        generic: "command did not finish." })
    expect(text).toContain("do not resend this turn")
    expect(text).not.toContain("nothing was resent")
  }
})

test("H43-1: proven not-dispatched with dispatchCount 0 keeps retry guidance", () => {
  const error = stamped("EXISTING_BROWSER_TIMEOUT",
    { dispatchCount: 0, dispatchState: "not-dispatched",
      dispatchedState: "not-dispatched" })
  expect(dispatchRiskOf(error, "EXISTING_BROWSER_TIMEOUT")).toBeNull()
  const text = formatCliError(error,
    { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN",
      generic: "command did not finish." })
  expect(text).toContain("then try again; nothing was resent")
  expect(text).not.toContain("do not resend")
})

test("H43-2: quota flag never launders an ambiguous turn into rate-limit", () => {
  for (const error of [
    stamped("BROWSER_TURN_UNCERTAIN", { quotaGate: "limit" }),
    stamped("BROWSER_AMBIGUOUS_RESPONSE",
      { guestQuotaGate: true, quotaGate: "guest" }),
    stamped("BROWSER_SITE_ERROR",
      { quotaGate: "limit", dispatchState: "dispatch-pending" }),
    stamped("BROWSER_LOGIN_REQUIRED",
      { authState: "guest-quota", quotaGate: "guest", dispatched: null }),
    stamped("BROWSER_SITE_ERROR",
      { authState: "quota-limit", dispatchedState: "unknown" })
  ])
    expect(classifyBugError(error)).toMatchObject(
      { class: "uncertain", retrySafety: "unsafe" })
})

test("H43-2: ambiguous quota turn files uncertain-dispatch, quota detail kept", () => {
  const event = sanitizeBugEvent({ site: "gemma", operation: "chat",
    stage: "chat-turn", outcome: "blocked",
    error: stamped("BROWSER_SITE_ERROR",
      { quotaGate: "limit", authState: "quota-limit",
        dispatchState: "dispatch-pending",
        innerStage: "guest-quota-gate" }),
    detail: { quotaGate: "limit", authState: "quota-limit",
      innerStage: "guest-quota-gate" } })
  expect(event.outcome).toBe("uncertain")
  expect(event.error.class).toBe("uncertain")
  expect(event.retry).toMatchObject(
    { dispatched: null, safety: "unsafe", automaticRetry: false })
  expect(event.detail.cause).toBe("uncertain-dispatch")
  expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
  expect(event.detail.dispatchedState).toBe("unknown")
  // Precision is kept, not erased: the quota gate and exact inner
  // stage still name why/where beside the uncertain-dispatch cause.
  expect(event.detail.quotaGate).toBe("limit")
  expect(event.detail.innerStage).toBe("guest-quota-gate")
  expect(siteVerdictOf([event], "gemma").state).toBe("blocked-uncertain")
})

test("H43-2: proven quota stops keep their exact quota diagnosis", () => {
  // Pre-dispatch quota limit: rate-limit, manual, blocked-quota.
  const pre = sanitizeBugEvent({ site: "gemma", operation: "chat",
    stage: "chat-turn", outcome: "blocked",
    error: stamped("BROWSER_SITE_ERROR",
      { quotaGate: "limit", notDispatched: true,
        innerStage: "guest-quota-gate" }),
    detail: { quotaGate: "limit", innerStage: "guest-quota-gate" } })
  expect(pre.error.class).toBe("rate-limit")
  expect(pre.retry).toMatchObject({ dispatched: false, safety: "manual" })
  expect(pre.detail.cause).toBe("quota")
  expect(pre.detail.nextAction).toBe("wait-then-retry-manually")
  expect(siteVerdictOf([pre], "gemma").state).toBe("blocked-quota")
  // Proven post-submit quota refusal: still the quota class, but
  // never resendable.
  const post = sanitizeBugEvent({ site: "gemma", operation: "chat",
    stage: "chat-turn", outcome: "blocked",
    error: stamped("BROWSER_SITE_ERROR",
      { quotaGate: "limit", dispatched: true, dispatchAttempted: true }),
    detail: { quotaGate: "limit" }, retry: { dispatched: true } })
  expect(post.error.class).toBe("rate-limit")
  expect(post.retry).toMatchObject({ dispatched: true, safety: "unsafe" })
  expect(post.detail.nextAction).toBe("do-not-resend-check-site-tab")
})

test("H43-3: genuine dedupe repeat as final particle is not missing seq", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle44-"))
  try {
    const record = (step) => appendBugRecord("arena",
      { step, outcome: "failed", code: "BROWSER_SITE_ERROR",
        dispatchCount: 0 }, { root })
    await record("section-switch")
    await record("chat-routing")
    await record("model-discovery")
    // Exact repeat of the seq-2 particle: merged to the end with
    // the latest seq and repeatCount 2, so seq 2 is a hole inside
    // the retained span explained by the repeat, not corruption.
    const merged = await record("chat-routing")
    expect(merged.event.detail.repeatCount).toBe(2)
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.missingGlobalSeq).toBe(0)
    expect(summary.integrity.duplicateGlobalSeq).toBe(0)
    expect(summary.integrity.outOfOrderGlobalSeq).toBe(0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("H43-3: a real hole beyond explained repeats is still named missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle44-hole-"))
  try {
    const line = (seq, repeatCount) => JSON.stringify(sanitizeBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed", error: new Error("BROWSER_SITE_ERROR"),
      detail: { globalSeq: seq, flowKey: "0123456789abcdef",
        // 3164cce2 (sprint86 H23-10): only a genuine writer-merged
        // particle (dedupe flag + valid fingerprint) explains seq
        // holes; a bare forged repeatCount explains nothing.
        ...(repeatCount ? { repeatCount, dedupe: true,
          fingerprint: "a".repeat(64) } : {}) } }))
    const paths = bugMonitorPaths({ root })
    await mkdir(dirname(paths.events), { recursive: true, mode: 0o700 })
    // Span 1..7, retained {1,3,4,7}: holes 2,5,6. The final
    // particle's one repeat explains one hole; two stay missing.
    await writeFile(paths.events,
      `${[line(1), line(3), line(4), line(7, 2)].join("\n")}\n`,
      { mode: 0o600 })
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.missingGlobalSeq).toBe(2)
  } finally { await rm(root, { recursive: true, force: true }) }
})
