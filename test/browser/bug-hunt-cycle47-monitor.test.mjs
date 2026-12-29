// Bug hunt cycle 47 regression (bug-monitor dispatch laundering):
// H46-3 a detail.code-only particle lost its code on read-back, so
// an uncertain turn laundered into unknown/manual and a succeeded
// shape carrying an error code faked a working verdict.
// H46-4 turn/stage adapters dropped an explicit dispatched:null,
// letting a zero count (or pre-dispatch code substring) file the
// turn as not-dispatched with retry guidance.
// H46-5 hard dispatchCount evidence lost to pre-dispatch substring
// retry guidance (queue/busy/capacity/sign-in): a counted dispatch
// must win and the guidance must be do-not-resend.
// Fixture evidence only, no website traffic.
import { describe, test, expect } from "bun:test"
import {
  sanitizeBugEvent, sanitizeTurnEvent, sanitizedBugRecord,
  siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"

const readBack = (event) => sanitizeBugEvent(JSON.parse(
  JSON.stringify(event)))

describe("H46-3 detail.code-only particles keep their code", () => {
  test("uncertain detail code survives read-back, never manual", () => {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn", outcome: "failed",
      detail: { code: "BROWSER_TURN_UNCERTAIN" } })
    expect(event.error?.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(event.error?.class).toBe("uncertain")
    expect(event.outcome).toBe("uncertain")
    expect(event.retry.safety).toBe("unsafe")
    expect(event.detail.cause).toBe("uncertain-dispatch")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    const again = readBack(event)
    expect(again.error?.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(again.outcome).toBe("uncertain")
    expect(again.retry.safety).toBe("unsafe")
    expect(again.detail.cause).toBe("uncertain-dispatch")
    expect(again.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })

  test("succeeded shape carrying an error code never fakes working", () => {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn", outcome: "succeeded",
      detail: { code: "BROWSER_TURN_UNCERTAIN" } })
    expect(event.outcome).toBe("uncertain")
    expect(siteVerdictOf([event], "duckai").state)
      .not.toBe("working")
    const limited = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn",
      detail: { code: "BROWSER_RATE_LIMITED" } })
    expect(limited.error?.code).toBe("BROWSER_RATE_LIMITED")
    expect(limited.outcome).not.toBe("succeeded")
    expect(readBack(limited).error?.code)
      .toBe("BROWSER_RATE_LIMITED")
    expect(siteVerdictOf([limited], "duckai").state)
      .not.toBe("working")
  })

  test("success-marker detail code stays a success marker", () => {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "connect", stage: "cookie-validate",
      outcome: "succeeded", detail: { code: "COOKIE_VALIDATE_OK" } })
    expect(event.outcome).toBe("succeeded")
    expect(event.error?.class).toBe("none")
    expect(readBack(event).outcome).toBe("succeeded")
  })

  test("a real error still outranks a claimed detail code", () => {
    const event = sanitizeBugEvent({ site: "arena",
      operation: "chat", stage: "chat-turn", outcome: "failed",
      error: new Error("BROWSER_RATE_LIMITED"),
      detail: { code: "BROWSER_ACCESS_DENIED" } })
    expect(event.error?.code).toBe("BROWSER_RATE_LIMITED")
    expect(event.detail.httpStatus).toBe(429)
  })
})

describe("H46-4 explicit dispatched:null stays unknown end to end", () => {
  test("turn adapter: null beats a zero count and retry guidance", () => {
    const event = sanitizeTurnEvent({ site: "duckai",
      step: "turn-error", outcome: "error", dispatched: null,
      dispatchCount: 0, errorClass: "BROWSER_QUEUE_TIMEOUT" })
    expect(event.retry.dispatched).toBeNull()
    expect(event.detail.dispatchedState).toBe("unknown")
    expect(event.detail.dispatchUncertain).toBe(true)
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(event.retry.safety).not.toBe("manual")
    expect(event.retry.safety).not.toBe("safe")
    const again = readBack(event)
    expect(again.retry.dispatched).toBeNull()
    expect(again.detail.dispatchedState).toBe("unknown")
    expect(again.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(again.retry.safety).not.toBe("manual")
  })

  test("stage adapter: null beats a zero count and retry guidance", () => {
    const event = sanitizedBugRecord("duckai",
      { step: "chat-dispatch", outcome: "failed",
        code: "BROWSER_QUEUE_TIMEOUT", dispatched: null,
        dispatchCount: 0 })
    expect(event.retry.dispatched).toBeNull()
    expect(event.detail.dispatchedState).toBe("unknown")
    expect(event.detail.dispatchUncertain).toBe(true)
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(event.retry.safety).not.toBe("manual")
    const again = readBack(event)
    expect(again.retry.dispatched).toBeNull()
    expect(again.detail.dispatchedState).toBe("unknown")
    expect(again.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })

  test("adapters without a code still keep explicit unknown", () => {
    const turn = sanitizeTurnEvent({ site: "duckai",
      step: "turn-error", outcome: "error", dispatched: null,
      dispatchCount: 0 })
    expect(turn.retry.dispatched).toBeNull()
    expect(turn.detail.dispatchedState).toBe("unknown")
    expect(turn.detail.dispatchUncertain).toBe(true)
    const stage = sanitizedBugRecord("duckai",
      { step: "chat-dispatch", outcome: "failed",
        dispatched: null, dispatchCount: 0 })
    expect(stage.retry.dispatched).toBeNull()
    expect(stage.detail.dispatchedState).toBe("unknown")
    expect(stage.detail.dispatchUncertain).toBe(true)
  })

  test("counted dispatch still outranks an explicit null", () => {
    const turn = sanitizeTurnEvent({ site: "duckai",
      step: "turn-error", outcome: "error", dispatched: null,
      dispatchCount: 1, errorClass: "BROWSER_QUEUE_TIMEOUT" })
    expect(turn.retry.dispatched).toBe(true)
    expect(turn.detail.dispatchedState).toBe("dispatched")
    expect(turn.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    const stage = sanitizedBugRecord("duckai",
      { step: "chat-dispatch", outcome: "failed",
        code: "BROWSER_QUEUE_TIMEOUT", dispatched: null,
        dispatchCount: 1 })
    expect(stage.retry.dispatched).toBe(true)
    expect(stage.detail.dispatchedState).toBe("dispatched")
  })

  test("proven not-dispatched adapters keep exact retry guidance", () => {
    const turn = sanitizeTurnEvent({ site: "duckai",
      step: "turn-error", outcome: "error", dispatched: false,
      dispatchCount: 0, errorClass: "BROWSER_QUEUE_TIMEOUT" })
    expect(turn.retry.dispatched).toBe(false)
    expect(turn.detail.dispatchedState).toBe("not-dispatched")
    expect(turn.detail.nextAction).toBe("wait-then-retry-manually")
    const stage = sanitizedBugRecord("duckai",
      { step: "chat-dispatch", outcome: "failed",
        code: "BROWSER_QUEUE_TIMEOUT", dispatched: false,
        dispatchCount: 0 })
    expect(stage.retry.dispatched).toBe(false)
    expect(stage.detail.nextAction).toBe("wait-then-retry-manually")
  })
})

describe("H46-5 counted dispatch beats pre-dispatch substrings", () => {
  const codes = ["BROWSER_QUEUE_TIMEOUT", "BROWSER_CONVERSATION_BUSY",
    "BROWSER_SESSION_CAPACITY", "BROWSER_SIGN_IN_TIMEOUT",
    "BROWSER_WINDOW_QUEUE_TIMEOUT"]
  for (const code of codes) {
    test(`${code} with dispatchCount 1 is do-not-resend`, () => {
      const event = sanitizeBugEvent({ site: "duckai",
        operation: "chat", stage: "chat-turn", outcome: "failed",
        error: Object.assign(new Error(code), { dispatchCount: 1 }),
        counts: { dispatchCount: 1 } })
      expect(event.retry.dispatched).toBe(true)
      expect(event.detail.dispatchedState).toBe("dispatched")
      expect(event.retry.safety).toBe("unsafe")
      expect(event.detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
      const again = readBack(event)
      expect(again.retry.dispatched).toBe(true)
      expect(again.detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    })
  }

  test("unstamped pre-dispatch families keep wait guidance", () => {
    for (const code of ["BROWSER_QUEUE_TIMEOUT",
      "BROWSER_SIGN_IN_TIMEOUT"]) {
      const event = sanitizeBugEvent({ site: "duckai",
        operation: "chat", stage: "chat-turn", outcome: "failed",
        error: new Error(code), retry: { dispatched: null } })
      expect(event.detail.nextAction)
        .toBe("wait-then-retry-manually")
    }
  })

  test("explicit uncertain stamp beats the substring too", () => {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn", outcome: "failed",
      error: Object.assign(new Error("BROWSER_SESSION_CAPACITY"),
        { dispatched: null }) })
    expect(event.retry.dispatched).toBeNull()
    expect(event.detail.dispatchedState).toBe("unknown")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(event.retry.safety).not.toBe("manual")
    const again = readBack(event)
    expect(again.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(again.retry.safety).not.toBe("manual")
  })
})
