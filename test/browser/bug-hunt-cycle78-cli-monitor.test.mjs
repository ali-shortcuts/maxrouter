// Cycle 78 lane A regression (H77-2, H77-3, H77-4).
// H77-2: cli-errors read stamps/tallies only, so structural
// dispatch proof (busy/answer/completion stage or phase,
// landed step outcome, stall shape, post-send diagnosis,
// counted chat requests/answers, sawBusy/composerCleared,
// observed/page controls, completed tool loop, send-click
// inner stage) beside a stale notDispatched claim printed
// try-again guidance. Both layers now share one
// dispatch-evidence reader.
// H77-3: the bug-monitor walk never entered
// bugContext/bug/toolLoop/counts/internalPhase bags or read
// repair tallies in tool-loop context, so that evidence beside
// a stale dispatched:false filed not-dispatched plus retry
// guidance.
// H77-4: unstamped post-dispatch-possible CLI codes asserted
// nothing was sent; unstamped they now name the unknown
// dispatch state and do-not-resend, while a proven
// not-dispatched stamp keeps the mapped wording exactly.
// Fixture evidence only; no live site/browser/Windows claim.
import { describe, expect, test } from "bun:test"
import {
  dispatchRiskOf, formatCliError, nextStepForCode,
  provenNotDispatched
} from "../../src/browser/cli-errors.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"

const stamped = (code, stamps = {}) =>
  Object.assign(new Error(`${code}: failed`), { code, ...stamps })
const generic = "the turn failed; try again"

describe("H77-2 CLI reads structural dispatch evidence", () => {
  const structuralShapes = [
    { stage: "busy-seen" }, { stage: "answer-landed" },
    { stage: "completion" }, { stage: "stall-timeout" },
    { step: "dispatch-evidence" },
    { phase: "generating" }, { phase: "completion" },
    { phase: "tool-loop" }, { phase: "guard-repair" },
    { stepOutcome: "landed" }, { stepOutcome: "busy" },
    { stallShape: "busy-no-answer" },
    { diagnosis: "stream-no-token" },
    { sawBusy: true }, { composerCleared: true },
    { observed: { assistant: true } },
    { page: { counts: { assistant: 1 } } },
    { counts: { chatFailed: 1 } },
    { counts: { answersObserved: 1 } },
    { counts: { messageCount: 2 } },
    { detail: { phase: "generating" } },
    { bugContext: { stepOutcome: "dispatched" } },
    { detail: { toolLoop: { outcome: "complete" } } },
    { innerStage: "generation-stall" }
  ]
  test("structural proof defeats a stale notDispatched claim", () => {
    for (const shape of structuralShapes) {
      const error = stamped("BROWSER_UI_TIMEOUT",
        { notDispatched: true, ...shape })
      expect(provenNotDispatched(error), JSON.stringify(shape))
        .toBe(false)
      expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT"),
        JSON.stringify(shape)).toBe("dispatched")
      const next = nextStepForCode("BROWSER_UI_TIMEOUT", error)
      expect(next).toContain("do not resend this turn")
      expect(next).not.toContain("nothing was resent")
      const text = formatCliError(error, {
        fallbackCode: "BROWSER_UI_TIMEOUT", generic })
      expect(text).toContain("do not resend this turn")
      expect(text).not.toContain(generic)
    }
  })

  test("send-click inner stage is uncertain, never retry", () => {
    const error = stamped("BROWSER_UI_TIMEOUT",
      { notDispatched: true, innerStage: "send-click" })
    expect(provenNotDispatched(error)).toBe(false)
    expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT"))
      .toBe("unknown")
    expect(nextStepForCode("BROWSER_UI_TIMEOUT", error))
      .toContain("do not resend this turn")
  })

  test("structural proof names its exact inner stage", () => {
    const busy = stamped("BROWSER_UI_TIMEOUT",
      { notDispatched: true, sawBusy: true })
    expect(formatCliError(busy, {
      fallbackCode: "BROWSER_UI_TIMEOUT", generic }))
      .toContain("Inner stage: busy-state")
    const answer = stamped("BROWSER_UI_TIMEOUT",
      { notDispatched: true, counts: { answersObserved: 1 } })
    expect(nextStepForCode("BROWSER_UI_TIMEOUT", answer))
      .toContain("inner stage answer-count")
  })

  test("zero/expected counts keep proven not-dispatched", () => {
    const error = stamped("BROWSER_UI_TIMEOUT", {
      notDispatched: true,
      counts: { chatRequests: 0, answersObserved: 0,
        expectedAnswers: 1, attempts: 1, messageCount: 1 } })
    expect(provenNotDispatched(error)).toBe(true)
    expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT")).toBeNull()
    expect(nextStepForCode("BROWSER_UI_TIMEOUT", error))
      .toContain("nothing was resent")
  })
})

describe("H77-3 monitor walk enters nested bags", () => {
  const failedChat = (extra = {}) => sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "chat-turn",
    outcome: "failed", error: { code: "BROWSER_RATE_LIMITED" },
    retry: { dispatched: false }, ...extra
  })
  const expectDoNotResend = (event) => {
    expect(event.retry.dispatched).toBe(true)
    expect(event.retry.safety).toBe("unsafe")
    expect(event.detail.dispatchedState).toBe("dispatched")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  }

  test("bugContext/toolLoop/repair evidence defeats stale false", () => {
    for (const extra of [
      { bugContext: { toolLoop: { sends: 1 } } },
      { bugContext: { toolLoop: { stage: "guard-repair",
        sends: null, guardRepairs: 2 } } },
      { bugContext: { counts: { chatRequests: 1 } } },
      { detail: { toolLoop: { outcome: "complete" } } },
      { detail: { toolLoop: { markerRepairs: 1 } } },
      { detail: { bugContext: { phase: "generating" } } },
      { error: { code: "BROWSER_RATE_LIMITED",
        bugContext: { toolLoop: { ackRepairs: 1 } } } },
      { internalPhase: { kind: "marker-repair",
        markerRepairs: 1 } },
      { detail: { retry: { toolLoop: { sends: 1 } } } },
      { bug: { toolLoop: { stage: "tool-result" } } }
    ]) expectDoNotResend(failedChat(extra))
  })

  test("bare counts repair tally keeps cycle-75 distinction", () => {
    const event = failedChat({ counts: { repairCount: 1 } })
    expect(event.retry.dispatched).toBe(false)
    expect(event.detail.nextAction)
      .toBe("wait-then-retry-manually")
  })

  test("read-back of a nested-evidence particle stays dispatched", () => {
    const stored = failedChat(
      { bugContext: { toolLoop: { guardRepairs: 2 } } })
    expectDoNotResend(stored)
    expectDoNotResend(
      sanitizeBugEvent(JSON.parse(JSON.stringify(stored))))
  })
})

describe("H77-4 unstamped post-dispatch-possible codes", () => {
  const cases = {
    BROWSER_UI_TIMEOUT: "browser UI wait timed out",
    BROWSER_LOGIN_REQUIRED: "gate-login",
    BROWSER_SESSION_CAPACITY: "queue-capacity",
    BROWSER_RATE_LIMITED: "guest-quota-gate",
    EXISTING_BROWSER_IPC_UNTRUSTED: "bridge-auth"
  }
  test("unstamped names unknown dispatch, never nothing-sent", () => {
    for (const [code, marker] of Object.entries(cases)) {
      const error = stamped(code)
      const next = nextStepForCode(code, error)
      expect(next, code).toContain("dispatch state is unknown")
      expect(next, code).toContain(marker)
      expect(next, code).toContain("do not resend")
      expect(next, code).not.toContain("nothing was sent")
      expect(next, code).not.toContain("nothing was resent")
      expect(next, code).not.toContain("nothing was dispatched")
      const text = formatCliError(error,
        { fallbackCode: code, generic })
      expect(text, code).toContain("dispatch state is unknown")
      expect(text, code).not.toContain(generic)
      // Code-only lookup (MCP face) gets the same step.
      expect(nextStepForCode(code), code)
        .toContain("dispatch state is unknown")
    }
  })

  test("proven not-dispatched keeps the mapped wording", () => {
    for (const code of Object.keys(cases)) {
      for (const stamps of [{ dispatched: false },
        { dispatchAttempted: false }, { notDispatched: true }]) {
        const next = nextStepForCode(code, stamped(code, stamps))
        expect(next, code)
          .not.toContain("dispatch state is unknown")
        expect(next, code).not.toContain("do not resend")
      }
    }
    expect(nextStepForCode("BROWSER_UI_TIMEOUT",
      stamped("BROWSER_UI_TIMEOUT", { notDispatched: true })))
      .toContain("nothing was resent")
    expect(nextStepForCode("BROWSER_LOGIN_REQUIRED",
      stamped("BROWSER_LOGIN_REQUIRED", { dispatched: false })))
      .toContain("nothing was sent")
  })

  test("pre-dispatch-by-construction codes keep mapped wording", () => {
    expect(nextStepForCode("BROWSER_QUEUE_TIMEOUT",
      stamped("BROWSER_QUEUE_TIMEOUT")))
      .toContain("removed before dispatch")
    expect(nextStepForCode("BROWSER_CONVERSATION_BUSY",
      stamped("BROWSER_CONVERSATION_BUSY")))
      .toContain("nothing was dispatched by this request")
    expect(nextStepForCode("BROWSER_PREFLIGHT_UNKNOWN",
      stamped("BROWSER_PREFLIGHT_UNKNOWN")))
      .toContain("nothing was dispatched")
  })

  test("hard stamp still outranks the unknown step", () => {
    const error = stamped("BROWSER_RATE_LIMITED",
      { dispatched: true })
    expect(nextStepForCode("BROWSER_RATE_LIMITED", error))
      .toContain("do not resend this turn: dispatch was attempted")
  })
})
