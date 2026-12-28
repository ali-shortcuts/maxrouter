// Cycle 71 lane B regression (H70-4): cli-errors gave no
// do-not-resend step for unstamped uncertain-family codes
// (BROWSER_TURN_UNCERTAIN / BROWSER_RESPONSE_TIMEOUT /
// BROWSER_AMBIGUOUS_RESPONSE and the monitor's *_UNCERTAIN
// turn/switch + *_UNPROVEN family), so the caller's generic
// try-again line stood for a turn that may already have landed;
// and the dispatch merge never read bugContext.toolLoop, so a
// counted proven send riding there still printed try-again /
// nothing-was-resent guidance. Proven not-dispatched guidance
// must stay exactly as it was.
import { describe, expect, test } from "bun:test"
import {
  dispatchRiskOf, formatCliError, nextStepForCode,
  provenNotDispatched
} from "../../src/browser/cli-errors.mjs"

const stamped = (code, stamps = {}, innerStage = "response-wait") =>
  Object.assign(new Error(`${code}: failed`),
    { code, innerStage, ...stamps })

describe("H70-4 unstamped uncertain-family codes", () => {
  test("each code names exact cause, inner stage, do-not-resend", () => {
    const causes = {
      BROWSER_TURN_UNCERTAIN: "turn state is uncertain",
      BROWSER_RESPONSE_TIMEOUT:
        "completion was not confirmed before the deadline",
      BROWSER_AMBIGUOUS_RESPONSE:
        "visible response state is ambiguous",
      ARENA_COMPLETION_UNPROVEN: "unproven dispatch/completion state",
      BROWSER_ARENA_SWITCH_UNCERTAIN_TURN:
        "unproven dispatch/completion state",
      ARENA_GENERATING_UNPROVEN: "unproven dispatch/completion state"
    }
    for (const [code, cause] of Object.entries(causes)) {
      const error = stamped(code)
      const next = nextStepForCode(code, error, "response-wait")
      expect(next).toContain("do not resend this turn")
      expect(next).toContain(cause)
      expect(next).toContain("inner stage response-wait")
      expect(next).toContain("check the site tab")
      expect(next).not.toContain("then try again")
      const text = formatCliError(error, {
        fallbackCode: code,
        generic: "The operation failed, then try again" })
      expect(text).toContain("do not resend this turn")
      expect(text).toContain("Inner stage: response-wait")
      expect(text).not.toContain("then try again")
      expect(text).not.toContain("nothing was resent")
    }
  })

  test("code-only lookup (MCP face) still gets do-not-resend", () => {
    for (const code of ["BROWSER_TURN_UNCERTAIN",
      "BROWSER_RESPONSE_TIMEOUT", "BROWSER_AMBIGUOUS_RESPONSE"])
      expect(nextStepForCode(code)).toContain("do not resend this turn")
  })

  test("proven not-dispatched guidance is preserved", () => {
    for (const stamps of [{ dispatched: false },
      { dispatchAttempted: false }, { notDispatched: true }]) {
      const error = stamped("BROWSER_AMBIGUOUS_RESPONSE", stamps)
      expect(provenNotDispatched(error)).toBe(true)
      const next = nextStepForCode(error.code, error, "response-wait")
      expect(next).toContain("nothing was dispatched by this request")
      expect(next).toContain("send a new deliberate message")
      expect(next).not.toContain("do not resend")
      const text = formatCliError(error, {
        fallbackCode: error.code, generic: "The turn failed" })
      expect(text).not.toContain("do not resend")
    }
    const uncertain = stamped("BROWSER_TURN_UNCERTAIN",
      { dispatched: false })
    expect(nextStepForCode(uncertain.code, uncertain))
      .toContain("dispatch is proven not attempted")
    const timeout = stamped("BROWSER_RESPONSE_TIMEOUT",
      { notDispatched: true })
    expect(nextStepForCode(timeout.code, timeout))
      .toContain("nothing was dispatched by this request")
  })

  test("hard stamp on an uncertain code keeps dispatched wording", () => {
    const error = stamped("BROWSER_TURN_UNCERTAIN",
      { dispatched: true }, "send-click")
    expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
    const next = nextStepForCode(error.code, error, "send-click")
    expect(next).toContain("dispatch was attempted")
    expect(next).toContain("inner stage send-click")
    expect(next).toContain("do not resend this turn")
  })
})

describe("H70-4 bugContext.toolLoop dispatch evidence", () => {
  test("counted sends in bugContext.toolLoop prove dispatch", () => {
    const error = stamped("BROWSER_UI_TIMEOUT", {
      bugContext: { step: "send-click",
        toolLoop: { stage: "host", outcome: "failed", sends: 1 } }
    }, null)
    delete error.innerStage
    expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
    expect(provenNotDispatched(error)).toBe(false)
    const text = formatCliError(error, {
      fallbackCode: error.code, generic: "The turn timed out" })
    expect(text).toContain("do not resend this turn")
    expect(text).toContain("dispatch was attempted")
    expect(text).toContain("Inner stage: send-click")
    expect(text).toContain("check the site tab")
    expect(text).not.toContain("then try again")
    expect(text).not.toContain("nothing was resent")
  })

  test("toolLoop tally/outcome read wherever the bag rides", () => {
    for (const stamps of [
      { toolLoop: { sends: 2 } },
      { detail: { toolLoop: { sends: 1 } } },
      { bug: { toolLoop: { sends: 1 } } },
      { bugContext: { toolLoop: { counts: { chatPosts: 1 } } } }
    ]) {
      const error = stamped("BROWSER_UI_TIMEOUT", stamps)
      expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
      expect(nextStepForCode(error.code, error, "response-wait"))
        .toContain("do not resend this turn")
    }
    for (const stamps of [
      { bugContext: { toolLoop: { outcome: "uncertain", sends: null } } },
      { toolLoop: { outcome: "uncertain" } },
      { detail: { stepOutcome: "uncertain" } }
    ]) {
      const error = stamped("BROWSER_UI_TIMEOUT", stamps)
      expect(dispatchRiskOf(error, error.code)).toBe("unknown")
      expect(provenNotDispatched(error)).toBe(false)
      expect(nextStepForCode(error.code, error, "response-wait"))
        .toContain("do not resend this turn")
    }
  })

  test("counted send defeats a contradictory not-dispatched claim", () => {
    const error = stamped("BROWSER_UI_TIMEOUT", {
      dispatched: false,
      bugContext: { toolLoop: { sends: 1, outcome: "failed" } }
    })
    expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
    expect(provenNotDispatched(error)).toBe(false)
    expect(formatCliError(error, {
      fallbackCode: error.code, generic: "The turn timed out" }))
      .not.toContain("nothing was resent")
  })

  test("zero/null tally keeps proven not-dispatched guidance", () => {
    for (const sends of [0, null]) {
      const error = stamped("BROWSER_UI_TIMEOUT", {
        dispatched: false,
        bugContext: { step: "composer-wait",
          toolLoop: { stage: "host", outcome: "failed", sends } }
      })
      expect(dispatchRiskOf(error, error.code)).toBeNull()
      expect(provenNotDispatched(error)).toBe(true)
      const next = nextStepForCode(error.code, error, "response-wait")
      expect(next).toContain("then try again")
      expect(next).toContain("nothing was resent")
      expect(next).not.toContain("do not resend")
    }
  })

  test("self-referential bugContext stays bounded and cycle-safe", () => {
    const error = stamped("BROWSER_UI_TIMEOUT")
    error.bugContext = { toolLoop: { sends: 1 } }
    error.bugContext.self = error.bugContext
    error.cause = error
    expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
  })
})
