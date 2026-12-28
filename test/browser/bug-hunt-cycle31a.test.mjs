import { describe, test, expect } from "bun:test"
import { formatCliError, nextStepForCode, dispatchRiskOf }
  from "../../src/browser/cli-errors.mjs"
import { assessPreflight, pageObservation, preflightError }
  from "../../src/browser/preflight.mjs"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"

// Cycle 31 fixer A (cycle 30 hunter M30-1/M30-2):
// M30-1 cli-errors ignored dispatch state: retry guidance said
// try-again/restart even for a dispatched or dispatch-unknown
// turn, inviting a duplicate send.
// M30-2 Gemma quota limit/unknown collapsed into guest proof in
// preflight (only the guest banner was read), so preflight could
// return ok:true on a quota-blocked or quota-unreadable session.

const generic = "command did not finish."
const stamped = (code, stamps, message = code) => {
  const error = new Error(message)
  Object.assign(error, stamps)
  return error
}

describe("M30-1 cli-errors dispatch state", () => {
  test("dispatched true: do-not-resend replaces try-again, code and inner stage preserved", () => {
    const text = formatCliError(
      stamped("EXISTING_BROWSER_TIMEOUT",
        { dispatched: true, innerStage: "op-deadline" }),
      { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
    expect(text).toStartWith("EXISTING_BROWSER_TIMEOUT:")
    expect(text).toContain("Inner stage: op-deadline.")
    expect(text).toContain("Next: do not resend this turn")
    expect(text).toContain("check the site tab")
    expect(text).toContain("dispatch was attempted")
    expect(text).not.toContain("then try again")
    expect(text).not.toContain("nothing was resent")
  })

  test("dispatchAttempted true and notDispatched false are dispatched risk", () => {
    for (const stamps of [{ dispatchAttempted: true }, { notDispatched: false },
      { dispatchState: "dispatched" }]) {
      const text = formatCliError(
        stamped("BROWSER_UI_TIMEOUT", { ...stamps, innerStage: "composer-visible" }),
        { fallbackCode: "BROWSER_OPERATION_FAILED", generic })
      expect(text).toContain("do not resend this turn")
      expect(text).toContain("Inner stage: composer-visible.")
      expect(text).not.toContain("then try again")
      expect(text).not.toContain("nothing was resent")
    }
  })

  test("dispatch unknown/null: do-not-resend, never plain try-again or restart", () => {
    for (const stamps of [{ dispatchAttempted: null }, { dispatched: null },
      { dispatchState: "uncertain" }, { dispatchState: "unknown" },
      { dispatchState: "dispatch-pending" },
      { dispatchedState: "dispatched-uncertain" }]) {
      const text = formatCliError(
        stamped("EXISTING_BROWSER_RESPONSE_INVALID",
          { ...stamps, innerStage: "bridge-response" }),
        { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
      expect(text).toContain("do not resend this turn")
      expect(text).toContain("dispatch state is unknown")
      expect(text).toContain("check the site tab")
      expect(text).toContain("Inner stage: bridge-response.")
      expect(text).not.toContain("restart Chrome/Edge with the MaxRouter extension enabled, then try again")
    }
  })

  test("proven not dispatched keeps the exact retry guidance", () => {
    // M34-2: bare/unstamped ({}) no longer earns this wording;
    // only a proven not-dispatched stamp does (cycle35 covers it).
    for (const stamps of [{ dispatched: false }, { dispatchAttempted: false },
      { notDispatched: true }, { dispatchState: "not-dispatched" }]) {
      const text = formatCliError(
        stamped("EXISTING_BROWSER_TIMEOUT", stamps),
        { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
      expect(text).toContain("then try again; nothing was resent")
      expect(text).not.toContain("do not resend")
    }
  })

  test("contradictory stamps fail closed: dispatched wins over dispatchAttempted false", () => {
    const error = stamped("BROWSER_HOST_TURN_TIMEOUT",
      { dispatched: true, dispatchAttempted: false, innerStage: "turn-deadline" })
    expect(dispatchRiskOf(error, "BROWSER_HOST_TURN_TIMEOUT")).toBe("dispatched")
    const text = formatCliError(error,
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic })
    expect(text).toContain("do not resend this turn")
    expect(text).not.toContain("send again when the running work finishes")
  })

  test("precise detail retry wording is stripped when dispatch is at risk", () => {
    const text = formatCliError(
      stamped("EXISTING_BROWSER_NOT_CONNECTED", { dispatched: true },
        "EXISTING_BROWSER_NOT_CONNECTED: open the same Chrome/Edge that holds the MaxRouter extension, keep it open, then try again"),
      { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
    expect(text).toStartWith("EXISTING_BROWSER_NOT_CONNECTED:")
    expect(text).toContain("do not resend this turn")
    expect(text).not.toContain("then try again")
  })

  test("network reconnect guidance yields to do-not-resend; nextStepForCode honours stamps", () => {
    const error = stamped("BROWSER_NETWORK_DNS_FAILED", { dispatchAttempted: null })
    expect(nextStepForCode("BROWSER_NETWORK_DNS_FAILED", error))
      .toContain("do not resend this turn")
    expect(nextStepForCode("BROWSER_NETWORK_DNS_FAILED"))
      .toContain("reconnect explicitly")
    const text = formatCliError(error,
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic })
    expect(text).toContain("do not resend this turn")
    expect(text).not.toContain("reconnect explicitly")
  })

  test("pre-dispatch setup/config codes keep precise guidance despite a stray stamp", () => {
    // Cycle 63 H62-7: a proven dispatched stamp is ground truth
    // whatever the code family, so do-not-resend leads; the exact
    // setup guidance still follows it, try-again clauses stripped.
    const text = formatCliError(
      stamped("BROWSER_CONFIG_INVALID_JSON", { dispatched: true }),
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic })
    expect(text).toContain("fix the JSON syntax in browser.json")
    expect(text).toContain("do not resend")
    expect(text).not.toContain("then try again")
  })
})

const healthy = (overrides = {}) => ({
  tabOpen: true, onSite: true, mappingReady: true, challenge: false,
  loginState: "guest", busy: false, navigationFailure: null,
  composer: { count: 1, editable: true, empty: true },
  catalogueHasModel: true, selectedModelId: "ui-abc123",
  quotaGate: "clear",
  ...overrides
})
const gemmaExpectation = (overrides = {}) => ({
  siteId: "gemma", modelId: "ui-abc123", auth: "guest-ok",
  requireEmptyComposer: true, requireSelectedModel: true, ...overrides
})

describe("M30-2 Gemma quota preflight", () => {
  test("quota limit fails rate-limited with exact inner stage and next step", () => {
    const verdict = assessPreflight(
      healthy({ quotaGate: "limit", loginState: "unknown" }), gemmaExpectation())
    expect(verdict.ok).toBe(false)
    expect(verdict.code).toBe("BROWSER_RATE_LIMITED")
    expect(verdict.innerStage).toBe("guest-quota-gate")
    expect(verdict.quotaGate).toBe("limit")
    expect(verdict.guidance).toContain("quota/usage limit reached")
    expect(verdict.guidance).toContain("guest-quota-gate")
    expect(verdict.nextStep).toContain("Wait for the limit to reset")
    expect(verdict.action).toBe("stop")
    expect(verdict.dispatched).toBe(false)
    expect(verdict.checks.find((check) => check.name === "quota"))
      .toEqual({ name: "quota", status: "fail", code: "BROWSER_RATE_LIMITED" })
    // Unknown login beside the proven limit is not double-counted.
    expect(verdict.unknownFields).toEqual([])
  })

  test("quota unknown and absent quota fail closed, never guest proof", () => {
    for (const overrides of [{ quotaGate: "unknown" }, { quotaGate: null },
      { quotaGate: undefined }, { quotaGate: "bogus" },
      { quotaGate: undefined, quotaGateUnknown: true }]) {
      const verdict = assessPreflight(
        healthy({ ...overrides, loginState: "unknown" }), gemmaExpectation())
      expect(verdict.ok).toBe(false)
      expect(verdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
      expect(verdict.innerStage).toBe("guest-quota-gate")
      expect(verdict.unknownFields).toEqual(["quota"])
      expect(verdict.guidance).toContain("quota state could not be verified")
      expect(verdict.guidance).toContain("Check the Gemma tab for a quota banner")
    }
  })

  test("guest quota is a login gate; only proven quota-clear passes", () => {
    const guest = assessPreflight(
      healthy({ quotaGate: "guest", loginState: "login-required" }),
      gemmaExpectation())
    expect(guest.ok).toBe(false)
    expect(guest.code).toBe("BROWSER_LOGIN_REQUIRED")
    expect(guest.innerStage).toBe("guest-quota-gate")
    expect(guest.guidance).toContain("guest quota exceeded")
    expect(guest.action).toBe("manual-relogin")
    const clear = assessPreflight(healthy(), gemmaExpectation())
    expect(clear.ok).toBe(true)
    expect(clear.code).toBeNull()
    expect(clear.quotaGate).toBe("clear")
    expect(clear.checks.find((check) => check.name === "quota").status).toBe("pass")
  })

  test("non-Gemma sites are unaffected by quota state; unknown login still fails (U2)", () => {
    const duck = { siteId: "duckai", modelId: "ui-abc123", auth: "guest-ok",
      requireEmptyComposer: true, requireSelectedModel: true }
    expect(assessPreflight(healthy({ quotaGate: undefined }), duck).ok).toBe(true)
    expect(assessPreflight(healthy({ quotaGate: "limit" }), duck).ok).toBe(true)
    const unknownLogin = assessPreflight(
      healthy({ loginState: "unknown" }), gemmaExpectation())
    expect(unknownLogin.ok).toBe(false)
    expect(unknownLogin.unknownFields).toEqual(["login"])
  })

  test("preflightError stamps quota state, inner stage and proven not-dispatched", () => {
    const limit = preflightError(assessPreflight(
      healthy({ quotaGate: "limit", loginState: "unknown" }), gemmaExpectation()))
    expect(limit.message).toStartWith("BROWSER_RATE_LIMITED: Gemma AI quota")
    expect(limit.innerStage).toBe("guest-quota-gate")
    expect(limit.quotaGate).toBe("limit")
    expect(limit.guestQuotaGate).toBe(false)
    expect(limit.dispatchAttempted).toBe(false)
    expect(limit.notDispatched).toBe(true)
    const unknown = preflightError(assessPreflight(
      healthy({ quotaGate: "unknown", loginState: "unknown" }), gemmaExpectation()))
    expect(unknown.message).toContain("quota state could not be verified")
    expect(unknown.quotaGateUnknown).toBe(true)
    expect(unknown.innerStage).toBe("guest-quota-gate")
    // The CLI face keeps the quota naming and, dispatch being proven
    // not attempted, the exact preflight-again next step.
    const text = formatCliError(limit,
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic })
    expect(text).toContain("BROWSER_RATE_LIMITED:")
    expect(text).toContain("Inner stage: guest-quota-gate.")
    expect(text).toContain("quota")
    expect(text).not.toContain("do not resend")
  })
})

describe("M30-2 pageObservation Gemma quota read", () => {
  const selectors = selectorMap(siteById("gemma"))
  const makePage = (quotaValue) => ({
    isClosed: () => false,
    url: () => "https://gemmaai.online/chat",
    evaluate: async (_fn, arg) => {
      if (arg && typeof arg === "object" && arg.gemmaQuotaGate === true) {
        if (quotaValue instanceof Error) throw quotaValue
        return quotaValue
      }
      if (typeof arg === "string" && arg.includes("recaptcha")) return false
      if (arg && typeof arg === "object" && arg.token)
        return [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      return false
    },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        first: () => locator,
        isEditable: async () => true,
        evaluate: async (fn) => fn(
          { isContentEditable: false, value: "", innerText: "" }),
        evaluateAll: async (fn) => fn([])
      }
      return locator
    }
  })
  const expectation = { siteId: "gemma", modelId: null, auth: "guest-ok",
    requireEmptyComposer: true, requireSelectedModel: false }

  test("limit and unknown reads never become guest proof", async () => {
    const limit = await pageObservation(
      makePage("limit"), siteById("gemma"), selectors, {})
    expect(limit.quotaGate).toBe("limit")
    expect(limit.loginState).toBe("unknown")
    expect(assessPreflight(limit, expectation).code).toBe("BROWSER_RATE_LIMITED")
    expect(assessPreflight(limit, expectation).ok).toBe(false)

    const unknown = await pageObservation(
      makePage("unknown"), siteById("gemma"), selectors, {})
    expect(unknown.quotaGate).toBe("unknown")
    expect(unknown.loginState).toBe("unknown")
    const unknownVerdict = assessPreflight(unknown, expectation)
    expect(unknownVerdict.ok).toBe(false)
    expect(unknownVerdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
    expect(unknownVerdict.unknownFields).toEqual(["quota"])

    const unreadable = await pageObservation(
      makePage(new Error("detached")), siteById("gemma"), selectors, {})
    expect(unreadable.quotaGate).toBe("unknown")
    expect(assessPreflight(unreadable, expectation).ok).toBe(false)
  })

  test("guest banner is login-required and proven clear passes as guest", async () => {
    const guest = await pageObservation(
      makePage(true), siteById("gemma"), selectors, {})
    expect(guest.quotaGate).toBe("guest")
    expect(guest.loginState).toBe("login-required")
    expect(assessPreflight(guest, expectation).code)
      .toBe("BROWSER_LOGIN_REQUIRED")

    const clear = await pageObservation(
      makePage(false), siteById("gemma"), selectors, {})
    expect(clear.quotaGate).toBe("clear")
    expect(clear.loginState).toBe("guest")
    expect(assessPreflight(clear, expectation).ok).toBe(true)
  })
})
