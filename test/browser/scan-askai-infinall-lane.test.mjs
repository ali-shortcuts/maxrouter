import { test, expect } from "bun:test"
import {
  classifyBugCode, classifyBugError, sanitizeBugEvent, sanitizedBugRecord
} from "../../src/browser/bug-monitor.mjs"
import { siteById, CANDIDATE_MAPS, evaluateCandidateDriverState }
  from "../../src/browser/sites.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import {
  ExistingBrowserRuntime, validateExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"

// Lane D scan (AskAI.free + Infinall gate-only, cookie scope,
// existing-browser, cross-site monitor taxonomy). Offline only:
// zero dispatch, no signup/trial/Terms acceptance, no challenge
// bypass. Every expectation is monitor-vs-ground-truth: the recorded
// outcome/class/cause/nextAction must name what actually happened.

const SITES = ["duckai", "g4f", "askai", "t3-chat", "gemma",
  "infinall", "arena", "deepseek"]

test("cookie validate/import success is recorded as success on every site, never cookie-rejected", () => {
  for (const site of SITES) {
    for (const [step, code] of [["cookie-validate", "COOKIE_VALIDATE_OK"],
      ["cookie-import", "COOKIE_IMPORT_OK"]]) {
      const event = sanitizedBugRecord(site,
        { step, outcome: "succeeded", code, dispatchCount: 0 })
      expect(event.outcome).toBe("succeeded")
      expect(event.error?.code).toBe(code)
      expect(event.error?.class).toBe("none")
      expect(event.detail.cause).toBe("none")
      expect(event.detail.nextAction).toBe("none")
      expect(event.retry.safety).toBe("not-applicable")
      expect(event.retry.dispatched).toBe(false)
    }
  }
  // A success code riding a failed outcome is incoherent, never a
  // silent success and never a cookie rejection.
  const incoherent = sanitizedBugRecord("infinall",
    { step: "cookie-import", outcome: "failed",
      code: "COOKIE_IMPORT_OK", dispatchCount: 0 })
  expect(incoherent.outcome).toBe("failed")
  expect(incoherent.detail.cause).not.toBe("cookie-rejected")
  expect(incoherent.detail.cause).not.toBe("none")
})

test("observe gate signal names the cause even when the site has no named gate", () => {
  // observeGateFields emits gate:"unknown" when a Terms/trial/dialog
  // gate is seen on a site without a named gate enum (e.g. Terms on
  // AskAI, trial on Infinall, dialog on either). The signal is the
  // ground truth; filing it as mapping-missing sends the owner to
  // update a map instead of making the human gate decision.
  const cases = [
    ["askai", "terms-dialog", { termsGate: true },
      "terms-required", "accept-terms-manually-or-stop"],
    ["infinall", "trial-offer", {},
      "terms-required", "accept-terms-manually-or-stop"],
    ["askai", "email-offer", {},
      "terms-required", "accept-terms-manually-or-stop"],
    ["infinall", "cloudflare-challenge", {},
      "human-verification", "solve-verification-in-site-tab"],
    ["askai", "consent-dialog", {},
      "owner-choice-required", "check-site-tab-manually"],
    ["infinall", "panel-dialog", {},
      "owner-choice-required", "check-site-tab-manually"]
  ]
  for (const [site, gateSignal, extra, cause, nextAction] of cases) {
    const event = sanitizedBugRecord(site,
      { step: "cookie-paste", outcome: "observed",
        code: "BROWSER_MAPPING_REQUIRED", dispatchCount: 0,
        gate: "unknown", gateSignal, gateOutcome: "blocked", ...extra })
    expect(event.detail.gateSignal).toBe(gateSignal)
    expect(event.detail.cause).toBe(cause)
    expect(event.detail.nextAction).toBe(nextAction)
  }
})

test("account/model/existing-browser codes classify exactly, same via code-only and error particles", () => {
  const cases = [
    ["BROWSER_ACCOUNT_NOT_CONNECTED", "not-connected", "reconnect-website"],
    ["BROWSER_ACCOUNT_NOT_FOUND", "account-not-found", "enable-account-or-choose-another"],
    ["BROWSER_ACCOUNT_DISABLED", "account-disabled", "enable-account-or-choose-another"],
    ["BROWSER_ACCOUNT_IDENTITY_REQUIRED", "account-model-identity-required", "select-account-scoped-model"],
    ["BROWSER_NOT_READY", "not-connected", "reconnect-website"],
    ["BROWSER_CONNECT_FAILED", "not-connected", "reconnect-website"],
    ["BROWSER_SIGN_IN_FAILED", "not-connected", "reconnect-website"],
    ["BROWSER_SESSION_TAB_CLOSED", "not-connected", "reconnect-website"],
    ["BROWSER_TAB_UNAVAILABLE", "not-connected", "reopen-site-tab"],
    ["BROWSER_WINDOW_CLOSED", "not-connected", "reconnect-website"],
    ["BROWSER_ACCOUNT_MODEL_MISMATCH", "model-unavailable", "choose-another-model"],
    ["BROWSER_MODEL_REQUIRED", "model-unavailable", "choose-another-model"],
    ["BROWSER_MODEL_UNAVAILABLE", "model-unavailable", "choose-another-model"],
    ["MODEL_SELECTION_REQUIRED", "model-unavailable", "choose-another-model"],
    ["MODEL_NOT_IN_ACCOUNT_CATALOGUE", "model-unavailable", "choose-another-model"],
    ["EXISTING_BROWSER_SITE_UNSUPPORTED", "mapping-missing", "update-site-mapping"],
    ["EXISTING_BROWSER_ACCOUNT_UNSUPPORTED", "owner-choice-required", "reconnect-website"],
    ["EXISTING_BROWSER_COOKIE_PASTE_NOT_USED", "invalid-request", "reconnect-website"],
    ["EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED", "invalid-request", "reconnect-website"],
    ["EXISTING_BROWSER_COMMAND_INVALID", "invalid-request", "fix-request-and-retry"],
    ["EXISTING_BROWSER_SITE_INVALID", "invalid-request", "fix-request-and-retry"]
  ]
  for (const site of ["askai", "infinall"]) {
    for (const [code, cause, nextAction] of cases) {
      const viaError = sanitizeBugEvent({ site, operation: "connect",
        stage: "connect-confirm", outcome: "failed",
        error: Object.assign(new Error(`${code}: x`), { code }),
        retry: { dispatched: false } })
      const viaRecord = sanitizedBugRecord(site,
        { step: "connect-confirm", outcome: "failed", code,
          dispatchCount: 0 })
      expect(viaError.error.class).not.toBe("runtime")
      expect(viaError.detail.cause).toBe(cause)
      expect(viaError.detail.nextAction).toBe(nextAction)
      expect(viaRecord.error.class).toBe(viaError.error.class)
      expect(viaRecord.detail.cause).toBe(cause)
      expect(viaRecord.detail.nextAction).toBe(nextAction)
      expect(classifyBugCode(code).errorClass).not.toBe("unknown")
      expect(classifyBugError(
        Object.assign(new Error(code), { code })).class)
        .toBe(viaError.error.class)
    }
  }
})

test("existing-browser mapping truth: unsupported sites are mapping-required, google mode is named", async () => {
  const sender = async () => { throw new Error("must not send") }
  for (const site of SITES) {
    const runtime = new ExistingBrowserRuntime(site, {}, sender)
    const supported = ["duckai", "gemma", "arena", "deepseek"]
      .includes(site)
    expect(runtime.supported).toBe(supported)
    expect(runtime.mappingRequired()).toBe(!supported)
    await runtime.dispose()
  }
  const duck = new ExistingBrowserRuntime("duckai", {}, sender)
  await expect(duck.authorize("google"))
    .rejects.toThrow("EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED")
  await duck.dispose()
  // Unwired sites open their tab in the already-open browser for
  // manual sign-in, then fail closed: only open-site is sent, no
  // discovery or dispatch command ever follows.
  const askaiCommands = []
  const askai = new ExistingBrowserRuntime("askai", {}, async (command) => {
    askaiCommands.push(command.type)
    if (command.type === "open-site")
      return { requestId: command.requestId, ok: true, siteId: "askai",
        state: "ready", created: true,
        session: "browser-managed", guidance: "none" }
    throw new Error("must not discover or dispatch")
  })
  await expect(askai.authorize("browser"))
    .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
  expect(askaiCommands).toEqual(["open-site"])
  await askai.dispose()
})

test("checkpoint/compaction/connections/window/stall families classify exactly on gate-only sites", () => {
  const cases = [
    ["BROWSER_STALL_PAUSED_RESUMABLE", "human-required",
      "human-verification", "solve-verification-in-site-tab"],
    ["BROWSER_ONLY_POLICY", "invalid-request",
      "invalid-request", "fix-request-and-retry"],
    ["BROWSER_CHECKPOINT_CORRUPT", "conversation-state",
      "checkpoint-corrupt", "start-new-conversation"],
    ["BROWSER_CHECKPOINT_EXPIRED", "conversation-state",
      "checkpoint-expired", "start-new-conversation"],
    ["BROWSER_CHECKPOINT_NOT_FOUND", "conversation-state",
      "checkpoint-mismatch", "start-new-conversation"],
    ["BROWSER_COMPACTION_SUMMARY_REQUIRED", "invalid-request",
      "invalid-request", "fix-request-and-retry"],
    ["BROWSER_COMPACTION_RECORD_CORRUPT", "invalid-request",
      "invalid-request", "fix-request-and-retry"],
    ["BROWSER_CONNECTIONS_UNTRUSTED", "not-connected",
      "not-connected", "reconnect-website"],
    ["BROWSER_CONNECTIONS_UNAVAILABLE", "not-connected",
      "not-connected", "reconnect-website"],
    ["BROWSER_WINDOW_TAB_CAP", "one-browser",
      "one-browser-blocked", "finish-or-close-tab-manually"],
    ["EXISTING_BROWSER_FAILED", "bridge",
      "bridge-failed", "open-browser-with-extension"],
    ["EXISTING_BROWSER_RESPONSE_INVALID", "response-invalid",
      "response-invalid", "reload-extension-and-retry"],
    ["EXISTING_BROWSER_STATE_UNKNOWN", "conversation-state",
      "state-unproven", "check-site-tab-manually"],
    ["BROWSER_RESPONSE_INVALID", "response-invalid",
      "response-invalid", "reload-extension-and-retry"],
    ["BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE", "conversation-state",
      "owner-choice-required", "choose-section-or-model-manually"],
    ["BROWSER_ARENA_DRIVER_INVALID", "invalid-request",
      "invalid-request", "fix-request-and-retry"],
    ["BROWSER_ARENA_OBSERVATION_INVALID", "invalid-request",
      "invalid-request", "fix-request-and-retry"],
    ["BROWSER_ARENA_SNAPSHOT_INVALID", "invalid-request",
      "invalid-request", "fix-request-and-retry"],
    ["BROWSER_ARENA_ROUTE_REFUSED", "conversation-state",
      "owner-choice-required", "choose-section-or-model-manually"],
    ["BROWSER_WINDOW_ACCOUNT_JAR_CONFLICT", "conversation-state",
      "one-browser-blocked", "finish-or-close-tab-manually"],
    ["BROWSER_WINDOW_CHECKPOINT_REQUIRED", "conversation-state",
      "checkpoint-mismatch", "start-new-conversation"],
    ["BROWSER_WINDOW_QUEUE_ABORTED", "cancelled",
      "cancelled", "none"],
    ["BROWSER_BUG_MONITOR_UNSAFE", "monitor",
      "local-files-untrusted", "fix-local-file-permissions"],
    ["BROWSER_DIAGNOSTICS_UNSAFE", "monitor",
      "local-files-untrusted", "fix-local-file-permissions"],
    ["BROWSER_OPERATION_FAILED", "operation-failed",
      "diagnostics-failed", "send-bug-monitor-file"],
    ["ARENA_STOP_OWNER_REQUESTED", "cancelled",
      "cancelled", "none"],
    ["ARENA_STOP_CAPTURE_FAILED", "monitor",
      "local-files-untrusted", "fix-local-file-permissions"],
    ["BROWSER_RUNTIME_CLEANUP_PENDING", "transient",
      "timeout", "wait-then-retry-manually"]
  ]
  for (const site of ["askai", "infinall"]) {
    for (const [code, errorClass, cause, nextAction] of cases) {
      const viaError = sanitizeBugEvent({ site, operation: "chat",
        stage: "chat-turn", outcome: "failed",
        error: Object.assign(new Error(`${code}: x`), { code }),
        retry: { dispatched: false } })
      const viaRecord = sanitizedBugRecord(site,
        { step: "chat-dispatch", outcome: "failed", code,
          dispatchCount: 0 })
      expect(viaError.error.class).toBe(errorClass)
      expect(viaError.detail.cause).toBe(cause)
      expect(viaError.detail.nextAction).toBe(nextAction)
      expect(viaRecord.error.class).toBe(errorClass)
      expect(viaRecord.detail.cause).toBe(cause)
      expect(viaRecord.detail.nextAction).toBe(nextAction)
      expect(classifyBugCode(code).errorClass).toBe(errorClass)
    }
  }
})

test("gate-only invariants hold: no candidate dispatch, no existing chat, refresh_token shortcut is Infinall-only", () => {
  for (const site of ["askai", "infinall"]) {
    expect(CANDIDATE_MAPS[site].status).toBe("gate-only-no-candidate-map")
    expect(CANDIDATE_MAPS[site].dispatch).toBe("fail-closed")
    expect(CANDIDATE_MAPS[site].chatMapped).toBe(false)
    expect(CANDIDATE_MAPS[site].selectors).toEqual({})
    expect(evaluateCandidateDriverState(site, {}).canDispatch).toBe(false)
    for (const type of ["discover-models", "chat-turn"]) {
      expect(() => validateExistingBrowserCommand({
        type, requestId: "req-123456", siteId: site,
        ...(type === "chat-turn"
          ? { model: { label: "x", value: "x" }, prompt: "hi" } : {})
      })).toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
    }
  }
  const jwt = "aaaBBB111._-cccDDD222.eeeFFF333"
  const rows = parseSiteCookies(jwt, siteById("infinall"))
  expect(rows).toHaveLength(1)
  expect(rows[0].name).toBe("refresh_token")
  expect(rows[0].url).toBe("https://app.infinall.ai/")
  expect(rows[0].secure).toBe(true)
  expect(rows[0].httpOnly).toBe(true)
  // The same bare value is never guessed into a cookie name elsewhere.
  expect(() => parseSiteCookies(jwt, siteById("askai")))
    .toThrow("COOKIE_IMPORT_NAME_REQUIRED")
  // Sibling subdomain and lookalike domains stay refused for Infinall.
  for (const domain of ["auth.infinall.ai", "app.infinall.ai.evil.test",
    "google.com"]) {
    expect(() => parseSiteCookies(JSON.stringify(
      [{ name: "refresh_token", value: jwt, domain }]),
      siteById("infinall"))).toThrow(/COOKIE_IMPORT_/)
  }
})
