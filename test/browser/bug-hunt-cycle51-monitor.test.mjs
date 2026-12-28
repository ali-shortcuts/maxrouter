// Bug-hunt cycle 51 fixer lane A (H50-1): the bug monitor's own
// guidance table still gave resend-adjacent next actions
// (solve/sign-in/check-network/choose-model/reopen/clear-draft/...)
// for chat failures whose turn was proven dispatched, even though
// retry safety already read unsafe. A dispatched (or explicitly
// dispatch-uncertain) turn may already be in the conversation, so
// the one exact next step is do-not-resend/check-the-site-tab,
// with the precise cause and inner stage preserved beside it.
// Proven not-dispatched keeps its exact guidance; setup codes
// keep theirs only without a proven/uncertain stamp, and
// non-chat operations that dispatched nothing keep theirs.
// Fixture evidence only; no live site/browser claim.
import { describe, expect, test } from "bun:test"
import { sanitizeBugEvent, siteVerdictOf }
  from "../../src/browser/bug-monitor.mjs"

const event = (code, stamps = {}, extra = {}) => sanitizeBugEvent({
  site: "duckai", operation: "chat", stage: "chat-turn",
  outcome: "failed",
  error: Object.assign(new Error(code), { code, ...stamps }),
  detail: { innerStage: "send" },
  ...extra
})

describe("H50-1 proven-dispatched chat failures never advise resend-adjacent steps", () => {
  test("every code family: do-not-resend, cause and inner stage preserved, safety unsafe", () => {
    const cases = [
      ["BROWSER_CAPTCHA_REQUIRED", "human-verification"],
      ["BROWSER_LOGIN_REQUIRED", "login-required"],
      ["BROWSER_TERMS_REQUIRED", "terms-required"],
      ["BROWSER_NETWORK_DNS_FAILED", "network"],
      ["BROWSER_MODEL_UNAVAILABLE", "model-unavailable"],
      ["BROWSER_LAYOUT_CHANGED", "layout-changed"],
      ["BROWSER_TAB_UNAVAILABLE", "not-connected"],
      ["BROWSER_COMPOSER_MISMATCH", "composer-draft-present"],
      ["BROWSER_CONTROL_OBSTRUCTED", "control-obstructed"],
      ["ACCOUNT_DISABLED", "account-disabled"],
      ["BROWSER_CATALOGUE_EMPTY", "catalogue-empty"],
      ["BROWSER_SEND_DISABLED", "send-disabled"],
      ["BROWSER_OPERATION_FAILED", "diagnostics-failed"],
      ["EXISTING_BROWSER_NOT_CONNECTED", "extension-not-connected"],
      ["COOKIE_IMPORT_INVALID", "cookie-rejected"],
      ["BROWSER_ACCESS_DENIED", "access-denied"]
    ]
    for (const [code, cause] of cases) {
      const e = event(code, { dispatched: true })
      expect(e.detail.nextAction, code)
        .toBe("do-not-resend-check-site-tab")
      expect(e.detail.cause, code).toBe(cause)
      expect(e.detail.rootCause, code).toBe(cause)
      expect(e.detail.innerStage, code).toBe("send")
      expect(e.detail.dispatchedState, code).toBe("dispatched")
      expect(e.retry).toMatchObject(
        { dispatched: true, safety: "unsafe", automaticRetry: false })
    }
  })

  test("dispatchAttempted, notDispatched:false and a counted dispatch are proven dispatch too", () => {
    for (const stamps of [{ dispatchAttempted: true },
      { notDispatched: false }, { dispatchState: "dispatched" }]) {
      const e = event("BROWSER_NETWORK_DNS_FAILED", stamps)
      expect(e.detail.nextAction).toBe("do-not-resend-check-site-tab")
      expect(e.detail.cause).toBe("network")
    }
    const counted = event("BROWSER_LOGIN_REQUIRED", {},
      { counts: { dispatchCount: 1 } })
    expect(counted.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(counted.detail.cause).toBe("login-required")
    expect(counted.retry.dispatched).toBe(true)
  })

  test("explicit dispatch-uncertain stamp: do-not-resend for any chat class", () => {
    for (const stamps of [{ dispatched: null },
      { dispatchAttempted: null }, { dispatchState: "unknown" }]) {
      const e = event("BROWSER_MODEL_UNAVAILABLE", stamps)
      expect(e.detail.nextAction).toBe("do-not-resend-check-site-tab")
      expect(e.detail.cause).toBe("model-unavailable")
      expect(e.retry.safety).not.toBe("manual")
    }
  })

  test("dispatch unknown in post-dispatch-possible classes: do-not-resend, never the plain step", () => {
    const cases = [
      ["BROWSER_NETWORK_DNS_FAILED", "network"],
      ["BROWSER_OPERATION_FAILED", "diagnostics-failed"],
      ["BROWSER_COMPOSER_MISMATCH", "composer-draft-present"],
      ["BROWSER_ACCESS_DENIED", "access-denied"],
      ["EXISTING_BROWSER_FAILED", "uncertain-dispatch"]
    ]
    for (const [code, cause] of cases) {
      const e = event(code)
      expect(e.detail.nextAction, code)
        .toBe("do-not-resend-check-site-tab")
      expect(e.detail.cause, code).toBe(cause)
    }
  })

  test("site verdict next step inherits do-not-resend for a dispatched failure", () => {
    const e = event("BROWSER_NETWORK_DNS_FAILED", { dispatched: true })
    const verdict = siteVerdictOf([e], "duckai")
    expect(verdict.nextStep).toBe("do-not-resend-check-site-tab")
    expect(verdict.lastFailure.cause).toBe("network")
    expect(verdict.lastFailure.innerStage).toBe("send")
    expect(verdict.lastFailure.dispatchedState).toBe("dispatched")
  })
})

describe("H50-1 proven not-dispatched and setup/non-chat guidance stands", () => {
  test("proven not-dispatched keeps the exact manual guidance", () => {
    const cases = [
      ["BROWSER_CAPTCHA_REQUIRED", "solve-verification-in-site-tab"],
      ["BROWSER_LOGIN_REQUIRED", "sign-in-manually-in-site-tab"],
      ["BROWSER_NETWORK_DNS_FAILED", "check-network-or-proxy"],
      ["BROWSER_MODEL_UNAVAILABLE", "choose-another-model"],
      ["BROWSER_RATE_LIMITED", "wait-then-retry-manually"],
      ["BROWSER_TAB_UNAVAILABLE", "reopen-site-tab"]
    ]
    for (const [code, nextAction] of cases) {
      const e = event(code, { dispatched: false })
      expect(e.detail.nextAction, code).toBe(nextAction)
      expect(e.retry.dispatched, code).toBe(false)
    }
  })

  test("setup/monitor/update codes: exact step unstamped, do-not-resend under a proven stamp", () => {
    const cases = [
      ["EXISTING_BROWSER_NOT_SET_UP", "run-existing-browser-setup"],
      ["EXISTING_BROWSER_SETUP_BUSY", "wait-for-current-operation"],
      ["SELF_UPDATE_CHECK_FAILED", "check-network-or-proxy"],
      ["BROWSER_BUG_MONITOR_UNSAFE", "fix-local-file-permissions"]
    ]
    for (const [code, nextAction] of cases) {
      expect(event(code).detail.nextAction, code).toBe(nextAction)
      // Proven dispatch outranks every code family (H50-1): the
      // cause still names the setup refusal, the step never
      // reads as retry/resend advice over a dispatched turn.
      const stamped = event(code, { dispatched: true })
      expect(stamped.detail.nextAction, code)
        .toBe("do-not-resend-check-site-tab")
      expect(stamped.detail.cause, code).not.toBe("none")
      expect(stamped.retry.safety, code).toBe("unsafe")
    }
  })

  test("non-chat operations dispatched nothing: exact guidance stands", () => {
    const login = sanitizeBugEvent({
      site: "duckai", operation: "connect", stage: "connect",
      outcome: "blocked",
      error: Object.assign(new Error("BROWSER_LOGIN_REQUIRED"),
        { code: "BROWSER_LOGIN_REQUIRED" }) })
    expect(login.detail.nextAction).toBe("sign-in-manually-in-site-tab")
    const network = sanitizeBugEvent({
      site: "duckai", operation: "discovery", stage: "discovery",
      outcome: "failed",
      error: Object.assign(new Error("BROWSER_NETWORK_DNS_FAILED"),
        { code: "BROWSER_NETWORK_DNS_FAILED" }) })
    expect(network.detail.nextAction).toBe("check-network-or-proxy")
  })

  test("proven dispatched stamp outranks the operation label too", () => {
    // Retry safety already reads unsafe for a dispatched stamp on
    // any operation; guidance must not contradict it with a
    // resend-adjacent step on a connect/discovery-labelled event.
    for (const [operation, code, cause] of [
      ["discovery", "BROWSER_NETWORK_DNS_FAILED", "network"],
      ["connect", "BROWSER_LOGIN_REQUIRED", "login-required"]]) {
      const e = sanitizeBugEvent({
        site: "duckai", operation, stage: operation,
        outcome: "failed",
        error: Object.assign(new Error(code),
          { code, dispatched: true }),
        detail: { innerStage: "send" } })
      expect(e.detail.nextAction, code)
        .toBe("do-not-resend-check-site-tab")
      expect(e.detail.cause, code).toBe(cause)
      expect(e.retry.safety, code).toBe("unsafe")
    }
  })

  test("pre-dispatch set: exact step only when proven not-dispatched", () => {
    const cases = [
      // d7d4abfa: a wrong extension copy's exact step is rerun
      // setup and restart the browser, never checking the site tab.
      ["EXISTING_BROWSER_EXTENSION_ID_MISMATCH",
        "rerun-setup-and-restart-browser"],
      ["INVALID_SELECTORS", "fix-request-and-retry"],
      ["INVALID_DIAGNOSTICS_SITE", "fix-request-and-retry"],
      ["BROWSER_TOOL_OPT_IN_INVALID", "fix-request-and-retry"],
      ["BROWSER_DIAGNOSTICS_UNSAFE", "fix-local-file-permissions"],
      ["ARENA_STOP_CAPTURE_FAILED", "fix-local-file-permissions"],
      ["UNSAFE_BROWSER_PROFILE_DIRECTORY",
        "install-or-configure-browser"],
      ["BROWSER_ACCOUNT_INVALID", "fix-request-and-retry"],
      ["INVALID_ACCOUNT_SLOT", "fix-request-and-retry"]
    ]
    for (const [code, nextAction] of cases) {
      expect(event(code, { dispatched: false }).detail.nextAction,
        code).toBe(nextAction)
      // Proven dispatch: never the literal retry/setup step.
      expect(event(code, { dispatched: true }).detail.nextAction,
        code).toBe("do-not-resend-check-site-tab")
      // Unknown dispatch plus a literal retry spelling was
      // already do-not-resend before this cycle; keep it so.
      if (nextAction === "fix-request-and-retry")
        expect(event(code).detail.nextAction, code)
          .toBe("do-not-resend-check-site-tab")
    }
  })

  test("unstamped human gate on chat keeps the manual gate step; success stays none", () => {
    // A gate observation with no dispatch stamp is the manual step
    // first (resume is not a resend); only a proven/uncertain
    // dispatch stamp overrides it above.
    expect(event("BROWSER_CAPTCHA_REQUIRED").detail.nextAction)
      .toBe("solve-verification-in-site-tab")
    const ok = sanitizeBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "succeeded", retry: { dispatched: true } })
    expect(ok.detail.nextAction).toBe("none")
    expect(ok.detail.cause).toBe("none")
  })
})
