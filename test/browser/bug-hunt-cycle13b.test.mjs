// Bug hunt cycle 13 lane B (monitor precision):
// 1. checkpoint-cas inner-stage enum drift: cycle 10 allowlisted
//    the stage in bug-monitor only, so the precision guard's
//    identical-enum-in-every-layer check failed ever since. The
//    stage is now in every layer and a checkpoint conflict names
//    cause/next step/inner stage exactly, with bare (stageless)
//    evidence honestly incomplete.
// 2. N2: the site verdict named the latest failure overall while
//    state/nextStep derived from the blocking unresolved failure,
//    pointing the owner at an already-resolved sub-failure.
// 3. N6: account-routing codes without a BROWSER_/ACCOUNT_ prefix
//    (IDENTITY_COLLISION etc.) collapsed into
//    BROWSER_OPERATION_FAILED / diagnostics-failed /
//    send-the-file. Every account-routing code now carries its
//    exact class/cause/next step in both classifiers.
import { describe, expect, test } from "bun:test"
import {
  BUG_CAUSES, BUG_INNER_STAGES, BUG_NEXT_ACTIONS, classifyBugCode,
  classifyBugError, sanitizeBugEvent, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { projectPopupExport }
  from "../../src/browser/extension-popup.mjs"

const failure = (code, extra = {}) => sanitizeBugEvent({
  site: "arena", operation: "chat", stage: "chat-turn",
  outcome: "failed",
  error: Object.assign(new Error(`${code}: detail`), extra),
  retry: { dispatched: false } })

describe("cycle13b checkpoint-cas precision", () => {
  test("checkpoint-cas survives sanitize and popup export exactly", () => {
    expect(BUG_INNER_STAGES).toContain("checkpoint-cas")
    const event = failure("BROWSER_CHECKPOINT_CONFLICT",
      { innerStage: "checkpoint-cas" })
    expect(event.error.code).toBe("BROWSER_CHECKPOINT_CONFLICT")
    expect(event.detail.cause).toBe("checkpoint-mismatch")
    expect(event.detail.nextAction).toBe("start-new-conversation")
    expect(event.detail.innerStage).toBe("checkpoint-cas")
    expect(event.detail.causeChain.innerStage).toBe("checkpoint-cas")
    expect(event.detail.evidence.complete).toBe(true)
    const exported = projectPopupExport({
      summary: { totals: {}, latestFailures: [event] },
      events: [event], hostVersion: "0.8", clientVersion: "0.8",
      extensionVersion: "0.8" })
    expect(exported.events[0].errorStage).toBe("checkpoint-cas")
    expect(exported.events[0].cause).toBe("checkpoint-mismatch")
    expect(exported.events[0].evidence.complete).toBe(true)
  })

  test("bare checkpoint conflict evidence is incomplete, not pinpointed", () => {
    const event = failure("BROWSER_CHECKPOINT_CONFLICT")
    expect(event.detail.cause).toBe("checkpoint-mismatch")
    expect(event.detail.nextAction).toBe("start-new-conversation")
    expect(event.detail.innerStage).toBeUndefined()
    expect(event.detail.evidence.complete).toBe(false)
    expect(event.detail.evidence.missing).toContain("inner-stage")
  })
})

describe("cycle13b verdict names the blocking unresolved failure", () => {
  const particle = (input) => sanitizeBugEvent({
    site: "duckai", retry: { dispatched: false }, ...input })
  const events = [
    particle({ operation: "chat", stage: "chat-turn",
      outcome: "failed", timestamp: "2026-12-24T00:00:00.000Z",
      error: Object.assign(new Error("BROWSER_LAYOUT_CHANGED"),
        { innerStage: "picker-open" }) }),
    particle({ operation: "chat", stage: "chat-turn",
      outcome: "failed", timestamp: "2026-12-24T01:00:00.000Z",
      error: Object.assign(new Error("BROWSER_LAYOUT_CHANGED"),
        { innerStage: "picker-open" }) }),
    // Later discovery failure, then discovery succeeds again: that
    // failure is resolved and must not become the verdict's named
    // failure while chat stays blocked by the layout failure.
    particle({ operation: "discovery", stage: "model-discovery",
      outcome: "blocked", timestamp: "2026-12-24T02:00:00.000Z",
      error: Object.assign(
        new Error("BROWSER_CATALOGUE_UNAVAILABLE"),
        { innerStage: "catalogue-lookup" }) }),
    particle({ operation: "discovery", stage: "model-discovery",
      outcome: "succeeded", timestamp: "2026-12-24T03:00:00.000Z" })
  ]

  test("lastFailure, signature and nextStep all name the blocker", () => {
    const verdict = siteVerdictOf(events, "duckai")
    expect(verdict.state).toBe("blocked-layout")
    expect(verdict.nextStep).toBe("update-site-mapping")
    expect(verdict.failureStreak).toBe(2)
    expect(verdict.lastFailure.errorCode)
      .toBe("BROWSER_LAYOUT_CHANGED")
    expect(verdict.lastFailure.cause).toBe("layout-changed")
    expect(verdict.lastFailure.innerStage).toBe("picker-open")
    expect(verdict.lastFailure.nextAction)
      .toBe("update-site-mapping")
    expect(verdict.lastFailureAt).toBe("2026-12-24T01:00:00.000Z")
    expect(verdict.latestFailureCount).toBe(2)
    expect(verdict.latestFailureIsRepeat).toBe(true)
    expect(verdict.latestFailureFirstSeenAt)
      .toBe("2026-12-24T00:00:00.000Z")
  })

  test("with nothing unresolved, latest failure stays historical", () => {
    const verdict = siteVerdictOf([...events,
      // A genuinely dispatched chat success resolves (cycle 31
      // M30-4: the helper's dispatched:false default would be a
      // proven-undispatched success, which resolves nothing).
      particle({ operation: "chat", stage: "chat-turn",
        outcome: "succeeded", retry: { dispatched: true },
        timestamp: "2026-12-24T04:00:00.000Z" })], "duckai")
    expect(verdict.state).toBe("working")
    expect(verdict.nextStep).toBe("none")
    expect(verdict.failureStreak).toBe(0)
    expect(verdict.lastFailure.errorCode)
      .toBe("BROWSER_CATALOGUE_UNAVAILABLE")
    expect(verdict.lastFailureAt).toBe("2026-12-24T02:00:00.000Z")
  })
})

describe("cycle13b account-routing codes keep exact diagnosis", () => {
  // code -> [errorClass, cause, nextAction]
  const cases = {
    INVALID_ACCOUNT_SLOT: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    INVALID_CATALOGUE_SCOPE: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    INVALID_CATALOGUE_ROWS: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    INVALID_CATALOGUE: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    INVALID_BLOCK_KIND: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    INVALID_AGENT_SCOPE: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    INVALID_DISPATCH: ["invalid-request", "invalid-request",
      "fix-request-and-retry"],
    HANDOFF_CONTENT_FORBIDDEN: ["invalid-request",
      "invalid-request", "fix-request-and-retry"],
    IDENTITY_COLLISION: ["identity", "catalogue-ambiguous",
      "check-sign-in-and-refresh-models"],
    ACCOUNT_LIMIT: ["one-browser", "one-browser-blocked",
      "finish-or-close-tab-manually"],
    ACCOUNT_AGENT_LIMIT: ["one-browser", "one-browser-blocked",
      "finish-or-close-tab-manually"],
    ACCOUNT_QUEUE_FULL: ["one-browser", "one-browser-blocked",
      "finish-or-close-tab-manually"],
    ACCOUNT_SELECTION_REQUIRED: ["one-browser",
      "owner-choice-required", "enable-account-or-choose-another"],
    ACCOUNT_CONFIRM_REQUIRED: ["one-browser",
      "owner-choice-required", "enable-account-or-choose-another"],
    EXPLICIT_SWITCH_NOT_CONFIRMED: ["one-browser",
      "owner-choice-required", "enable-account-or-choose-another"],
    SAME_ACCOUNT_SWITCH: ["one-browser", "owner-choice-required",
      "enable-account-or-choose-another"],
    MODEL_SELECTION_REQUIRED: ["model-unavailable",
      "model-unavailable", "choose-another-model"],
    ACCOUNT_MODEL_MISMATCH: ["model-unavailable",
      "model-unavailable", "choose-another-model"],
    MODEL_NOT_IN_ACCOUNT_CATALOGUE: ["model-unavailable",
      "model-unavailable", "choose-another-model"],
    ACCOUNT_IDENTITY_REQUIRED: ["identity",
      "account-model-identity-required",
      "select-account-scoped-model"],
    CHECKPOINT_HANDOFF_REQUIRED: ["conversation-state",
      "checkpoint-mismatch", "start-new-conversation"],
    ACCOUNT_PACING_UNRESOLVED: ["operation-failed",
      "diagnostics-failed", "send-bug-monitor-file"]
  }

  test("every code preserves code, class, cause, next step, stage", () => {
    for (const [code, [errorClass, cause, nextAction]]
      of Object.entries(cases)) {
      const event = failure(code, { innerStage: "catalogue-identity" })
      expect(event.error.code, code).toBe(code)
      expect(event.error.code, code)
        .not.toBe("BROWSER_OPERATION_FAILED")
      expect(event.error.class, code).toBe(errorClass)
      expect(event.detail.cause, code).toBe(cause)
      expect(event.detail.nextAction, code).toBe(nextAction)
      expect(event.detail.innerStage, code)
        .toBe("catalogue-identity")
      expect(BUG_CAUSES, code).toContain(cause)
      expect(BUG_NEXT_ACTIONS, code).toContain(nextAction)
      // Both classifiers agree: a code-only particle and an error
      // particle name the same class.
      expect(classifyBugCode(code).errorClass, code).toBe(errorClass)
      expect(classifyBugError(new Error(code)).code, code).toBe(code)
      expect(classifyBugError({ code }).class, code).toBe(errorClass)
    }
  })

  test("exact allowlist only: look-alike codes still collapse", () => {
    for (const code of ["IDENTITY_COLLISION_X",
      "SAME_ACCOUNT_SWITCHED", "HANDOFF_CONTENT_FORBIDDEN_X"]) {
      const event = failure(code)
      expect(event.error.code, code).toBe("BROWSER_OPERATION_FAILED")
    }
  })
})
