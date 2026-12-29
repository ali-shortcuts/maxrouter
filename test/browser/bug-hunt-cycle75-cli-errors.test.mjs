// Cycle 75 lane B regression (H74-2, H74-3): cli-errors mapped
// dispatch-proven / dispatch-unknown response, site and client
// codes to no next step, so the caller's generic try-again line
// stood for a turn that may already have landed; and its dispatch
// merge never read repair/chat tallies, a top-level uncertain
// outcome, three-deep toolLoop bags, or a bag shared as both
// retry and detail, so a stale not-dispatched stamp beside that
// send evidence still printed try-again guidance. Proven
// not-dispatched guidance must stay exactly as it was.
import { describe, expect, test } from "bun:test"
import {
  dispatchRiskOf, formatCliError, nextStepForCode,
  provenNotDispatched
} from "../../src/browser/cli-errors.mjs"

const stamped = (code, stamps = {}) =>
  Object.assign(new Error(`${code}: failed`), { code, ...stamps })
const generic = "the turn failed; try again"

describe("H74-2 dispatch-proven/unknown response codes", () => {
  test("RESPONSE_TOO_LARGE is dispatched from the code alone", () => {
    // A completed answer exists, so the turn landed: unstamped,
    // code-only, and even beside a stale not-dispatched stamp.
    for (const error of [stamped("BROWSER_RESPONSE_TOO_LARGE"),
      stamped("BROWSER_RESPONSE_TOO_LARGE", { notDispatched: true }),
      stamped("BROWSER_RESPONSE_TOO_LARGE", { dispatched: false })]) {
      expect(dispatchRiskOf(error, "BROWSER_RESPONSE_TOO_LARGE"))
        .toBe("dispatched")
      const next = nextStepForCode("BROWSER_RESPONSE_TOO_LARGE", error)
      expect(next).toContain("do not resend this turn")
      expect(next).not.toContain("then try again")
      const text = formatCliError(error, {
        fallbackCode: "BROWSER_RESPONSE_TOO_LARGE", generic })
      expect(text).toContain("do not resend this turn")
      expect(text).toContain("Inner stage: answer-size")
      expect(text).not.toContain("try again")
    }
    expect(dispatchRiskOf(null, "BROWSER_RESPONSE_TOO_LARGE"))
      .toBe("dispatched")
    expect(nextStepForCode("BROWSER_RESPONSE_TOO_LARGE"))
      .toContain("do not resend this turn")
  })

  test("unstamped response/site/client codes read unknown", () => {
    const cases = {
      BROWSER_RESPONSE_INVALID: ["reply-shape", "reload the MaxRouter extension"],
      BROWSER_SITE_ERROR: ["site-error", "quota, capacity or sign-in banner"],
      EXISTING_BROWSER_CLIENT_GONE: ["runtime-disposed", "went away mid-command"]
    }
    for (const [code, [stage, fix]] of Object.entries(cases)) {
      const error = stamped(code)
      const next = nextStepForCode(code, error)
      expect(next).toContain("dispatch state is unknown")
      expect(next).toContain(`inner stage ${stage}`)
      expect(next).toContain("do not resend blindly")
      expect(next).toContain("check the site tab")
      expect(next).toContain(fix)
      expect(next).not.toContain("nothing was sent")
      const text = formatCliError(error, { fallbackCode: code, generic })
      expect(text).toContain("do not resend blindly")
      expect(text).toContain(`Inner stage: ${stage}`)
      // The caller's generic try-again line never stands; the
      // only try-again left is hedged on tab proof.
      expect(text).not.toContain(generic)
      // Code-only lookup (MCP face) gets the same step.
      expect(nextStepForCode(code)).toContain("do not resend blindly")
    }
  })

  test("proven not-dispatched guidance is preserved exactly", () => {
    for (const code of ["BROWSER_RESPONSE_INVALID",
      "BROWSER_SITE_ERROR", "EXISTING_BROWSER_CLIENT_GONE"]) {
      for (const stamps of [{ dispatched: false },
        { dispatchAttempted: false }, { notDispatched: true }]) {
        const error = stamped(code, stamps)
        expect(provenNotDispatched(error)).toBe(true)
        const next = nextStepForCode(code, error)
        expect(next).not.toContain("do not resend")
        expect(next).not.toContain("dispatch state is unknown")
      }
    }
    expect(nextStepForCode("BROWSER_SITE_ERROR",
      stamped("BROWSER_SITE_ERROR", { notDispatched: true })))
      .toContain("nothing was sent by this request")
    expect(nextStepForCode("EXISTING_BROWSER_CLIENT_GONE",
      stamped("EXISTING_BROWSER_CLIENT_GONE", { dispatched: false })))
      .toContain("then try again")
  })

  test("hard/uncertain stamps still outrank the unknown step", () => {
    const hard = stamped("BROWSER_SITE_ERROR", { dispatched: true })
    expect(nextStepForCode("BROWSER_SITE_ERROR", hard))
      .toContain("do not resend this turn: dispatch was attempted")
    const unknown = stamped("BROWSER_RESPONSE_INVALID",
      { dispatched: null })
    expect(nextStepForCode("BROWSER_RESPONSE_INVALID", unknown))
      .toContain("do not resend this turn: the dispatch state is unknown")
  })
})

describe("H74-3 repair tallies are send evidence", () => {
  test("repair tally beside stale not-dispatched defeats it", () => {
    const repair = stamped("BROWSER_UI_TIMEOUT", {
      notDispatched: true,
      bugContext: { toolLoop: { stage: "guard-repair",
        outcome: "failed", sends: null, guardRepairs: 2,
        markerRepairs: 1, ackRepairs: 0 } }
    })
    expect(provenNotDispatched(repair)).toBe(false)
    expect(dispatchRiskOf(repair, "BROWSER_UI_TIMEOUT"))
      .toBe("dispatched")
    const next = nextStepForCode("BROWSER_UI_TIMEOUT", repair)
    expect(next).toContain("do not resend this turn")
    expect(next).not.toContain("nothing was resent")
    const text = formatCliError(repair, {
      fallbackCode: "BROWSER_UI_TIMEOUT", generic })
    expect(text).toContain("do not resend this turn")
    expect(text).not.toContain("try again")
  })

  test("each repair/chat tally key counts wherever it rides", () => {
    for (const key of ["guardRepairs", "markerRepairs", "ackRepairs",
      "repairCount", "chatRequests"]) {
      for (const bag of [{ counts: { [key]: 1 } },
        { bugContext: { toolLoop: { [key]: 1 } } },
        { detail: { counts: { [key]: 1 } } },
        { [key]: 1 }]) {
        const error = stamped("BROWSER_UI_TIMEOUT",
          { notDispatched: true, ...bag })
        expect(provenNotDispatched(error), `${key} ${JSON.stringify(bag)}`)
          .toBe(false)
        expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT"))
          .toBe("dispatched")
      }
    }
    const counts = stamped("BROWSER_UI_TIMEOUT", {
      notDispatched: true,
      bugContext: { counts: { chatRequests: 1, repairCount: 1 } }
    })
    expect(provenNotDispatched(counts)).toBe(false)
  })

  test("repair stage/kind alone is send evidence", () => {
    for (const bag of [
      { bugContext: { toolLoop: { stage: "marker-repair",
        outcome: "failed", sends: null } } },
      { internalPhase: { kind: "ack-repair", sends: null } }]) {
      const error = stamped("BROWSER_UI_TIMEOUT",
        { notDispatched: true, ...bag })
      expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT"))
        .toBe("dispatched")
      expect(provenNotDispatched(error)).toBe(false)
    }
  })

  test("zero tallies and host stage prove nothing either way", () => {
    const error = stamped("BROWSER_UI_TIMEOUT", {
      notDispatched: true,
      bugContext: { toolLoop: { stage: "host", outcome: "failed",
        sends: 0, guardRepairs: 0, markerRepairs: 0, ackRepairs: 0 } },
      counts: { chatRequests: 0, repairCount: 0 }
    })
    expect(provenNotDispatched(error)).toBe(true)
    expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT")).toBeNull()
    expect(nextStepForCode("BROWSER_UI_TIMEOUT", error))
      .toContain("nothing was resent")
  })

  test("three-deep toolLoop and shared retry/detail bags read", () => {
    const deep = stamped("BROWSER_UI_TIMEOUT", {
      notDispatched: true,
      detail: { retry: { toolLoop: { sends: 1 } } }
    })
    expect(provenNotDispatched(deep)).toBe(false)
    expect(dispatchRiskOf(deep, "BROWSER_UI_TIMEOUT"))
      .toBe("dispatched")
    const shared = { dispatched: null }
    const sh = stamped("BROWSER_UI_TIMEOUT",
      { dispatched: false, retry: shared, detail: shared })
    expect(provenNotDispatched(sh)).toBe(false)
    expect(dispatchRiskOf(sh, "BROWSER_UI_TIMEOUT")).toBe("unknown")
    // The retry placeholder alone stays ignored (H53-1).
    const placeholder = stamped("BROWSER_UI_TIMEOUT",
      { dispatched: false, retry: { dispatched: null } })
    expect(provenNotDispatched(placeholder)).toBe(true)
  })

  test("uncertain outcome in any bag defeats not-dispatched", () => {
    for (const bag of [{ outcome: "uncertain" },
      { detail: { outcome: "uncertain" } },
      { bugContext: { outcome: "uncertain" } },
      { bugContext: { toolLoop: { outcome: "uncertain" } } }]) {
      const error = stamped("BROWSER_UI_TIMEOUT",
        { notDispatched: true, ...bag })
      expect(provenNotDispatched(error)).toBe(false)
      expect(dispatchRiskOf(error, "BROWSER_UI_TIMEOUT"))
        .toBe("unknown")
    }
  })

  test("cyclic bags terminate", () => {
    const error = stamped("BROWSER_UI_TIMEOUT", { notDispatched: true })
    error.detail = { retry: error }
    error.retry = error.detail
    expect(provenNotDispatched(error)).toBe(true)
  })
})
