import { test, expect } from "bun:test"
import {
  sanitizeBugEvent, sanitizeTurnEvent, sanitizedBugRecord
} from "../../src/browser/bug-monitor.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"

// Live connect/chat monitor spam + wrong nextAction (v0.4 lane):
// one failure must produce one terminal event, host polling of a
// cached catalogue / a not-connected site must not fill the bounded
// 300-entry monitor, and the recorded next step must be the step
// that actually unblocks the owner.

function runtimeWithSink(site = "duckai") {
  const events = []
  const runtime = new BrowserRuntime(site, {})
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  return { runtime, events }
}
const terminals = (events) => events.filter(
  (event) => event.outcome !== "started" && event.outcome !== "succeeded")

test("connect failure records one terminal, not stage + authorize duplicate", async () => {
  const { runtime, events } = runtimeWithSink()
  try {
    await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE")
  } finally { await runtime.dispose().catch(() => {}) }
  expect(terminals(events)).toHaveLength(1)
  expect(terminals(events)[0].error.code).toBe("BROWSER_GOOGLE_NOT_AVAILABLE")
  // Duck.ai offers no Google button: signing in manually in the tab
  // cannot unblock this; reconnecting via guest/cookie entry can.
  expect(terminals(events)[0].detail.nextAction).toBe("reconnect-website")
})

test("discovery failure records one terminal, not note + catalogue duplicate", async () => {
  const { runtime, events } = runtimeWithSink()
  try {
    await expect(runtime.models("profile-1")).rejects.toThrow()
  } finally { await runtime.dispose().catch(() => {}) }
  expect(terminals(events)).toHaveLength(1)
})

test("cached catalogue polling records nothing per poll", async () => {
  const { runtime, events } = runtimeWithSink()
  try {
    runtime.cacheCatalogue("profile-1",
      new Map([["ui2-x", { id: "ui2-x", name: "X" }]]))
    for (let i = 0; i < 5; i++) await runtime.models("profile-1")
    for (let i = 0; i < 5; i++) await runtime.catalogueFor("profile-1", "ui2-x")
  } finally { await runtime.dispose().catch(() => {}) }
  expect(events).toHaveLength(0)
})

test("repeated not-connected discovery notes coalesce instead of spamming", async () => {
  const { runtime, events } = runtimeWithSink()
  try {
    for (let i = 0; i < 10; i++)
      runtime.noteDiscoveryError("BROWSER_LOGIN_REQUIRED")
    await runtime.flushBugRecords()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // State still updates for doctor/host faces on every note.
    expect(runtime.lastDiscoveryError().code).toBe("BROWSER_LOGIN_REQUIRED")
  } finally { await runtime.dispose().catch(() => {}) }
  expect(events.filter((e) => e.error?.code === "BROWSER_LOGIN_REQUIRED"))
    .toHaveLength(1)
})

test("chat failure: diagnostics terminal is not re-recorded by tool/chat wrappers", async () => {
  const { runtime, events } = runtimeWithSink()
  const error = new Error("BROWSER_SITE_ERROR")
  error.httpStatus = 418
  error.dispatchAttempted = true
  error.snifferSnapshot = { stage: "send-and-wait",
    counts: { assistant: 0, busy: 0 }, fingerprint: null, challenge: false }
  try {
    await expect(runtime.bugOperation(
      { operation: "chat", stage: "chat-turn" }, async () => {
        await runtime.bugOperation(
          { operation: "tool-loop", stage: "tool-turn" }, async () => {
            runtime.attachBugContext(error, { stage: "send-and-wait" })
            await runtime.recordDiagnostics(error, null)
            throw error
          })
      })).rejects.toBe(error)
  } finally { await runtime.dispose().catch(() => {}) }
  expect(terminals(events)).toHaveLength(1)
  expect(terminals(events)[0].stage).toBe("send-and-wait")
})

test("nextAction names the step that actually unblocks", () => {
  const cases = [
    // Arena Terms human choice is a Terms stop, never a CAPTCHA.
    ["ARENA_TERMS_HUMAN_CHOICE_REQUIRED", false, "terms-required", "accept-terms-manually-or-stop"],
    ["BROWSER_GOOGLE_NOT_AVAILABLE", false, "login-required", "reconnect-website"],
    ["BROWSER_ACCOUNT_NOT_CONNECTED", false, "not-connected", "reconnect-website"],
    ["BROWSER_ACCOUNT_NOT_FOUND", false, "account-not-found", "enable-account-or-choose-another"],
    ["BROWSER_NOT_READY", false, "not-connected", "reconnect-website"],
    ["BROWSER_SESSION_TAB_CLOSED", false, "not-connected", "reconnect-website"],
    ["BROWSER_MODEL_REQUIRED", false, "model-unavailable", "choose-another-model"],
    ["MODEL_SELECTION_REQUIRED", false, "model-unavailable", "choose-another-model"],
    ["MODEL_NOT_IN_ACCOUNT_CATALOGUE", false, "model-unavailable", "choose-another-model"],
    ["INVALID_MESSAGES", false, "invalid-request", "fix-request-and-retry"],
    ["BROWSER_UNSUPPORTED_PARAMETER", false, "invalid-request", "fix-request-and-retry"],
    ["INVALID_BROWSER_EXECUTABLE", false, "launch-failed", "install-or-configure-browser"],
    ["INVALID_BROWSER_CHANNEL", false, "launch-failed", "install-or-configure-browser"],
    ["COOKIE_IMPORT_RESTART_REQUIRED", false, "cookie-rejected", "reconnect-website"],
    ["BROWSER_LAYOUT", false, "layout-changed", "update-site-mapping"],
    // A response timeout with unknown dispatch must never advise a
    // resend: the turn may already be on the site.
    ["BROWSER_RESPONSE_TIMEOUT", null, "timeout", "do-not-resend-check-site-tab"],
    ["BROWSER_RESPONSE_TIMEOUT", false, "timeout", "wait-then-retry-manually"],
    ["BROWSER_RESPONSE_TIMEOUT", true, "timeout", "do-not-resend-check-site-tab"],
    // Queue/busy/sign-in timeouts happen before any dispatch.
    ["BROWSER_QUEUE_TIMEOUT", null, "timeout", "wait-then-retry-manually"],
    ["BROWSER_SIGN_IN_TIMEOUT", null, "timeout", "wait-then-retry-manually"]
  ]
  for (const [code, dispatched, cause, nextAction] of cases) {
    const event = sanitizeBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "failed", error: new Error(code),
      retry: { dispatched } })
    expect([code, event.detail.cause, event.detail.nextAction])
      .toEqual([code, cause, nextAction])
  }
})

test("codeless blocked particles derive cause/nextAction from their stage", () => {
  const challenge = sanitizeTurnEvent(
    { site: "duckai", step: "challenge-seen", outcome: "challenge" })
  expect(challenge.detail.cause).toBe("human-verification")
  expect(challenge.detail.nextAction).toBe("solve-verification-in-site-tab")
  expect(challenge.retry.safety).not.toBe("not-applicable")

  const terms = sanitizeTurnEvent(
    { site: "arena", step: "terms-seen", outcome: "challenge" })
  expect(terms.detail.cause).toBe("terms-required")
  expect(terms.detail.nextAction).toBe("accept-terms-manually-or-stop")

  const uncertain = sanitizeTurnEvent(
    { site: "duckai", step: "dispatch-uncertain", outcome: "uncertain" })
  expect(uncertain.detail.cause).toBe("uncertain-dispatch")
  expect(uncertain.detail.nextAction).toBe("do-not-resend-check-site-tab")

  const stall = sanitizeTurnEvent(
    { site: "duckai", step: "stall-timeout", outcome: "uncertain" })
  expect(stall.detail.nextAction).toBe("do-not-resend-check-site-tab")

  const verification = sanitizedBugRecord("arena",
    { step: "verification-seen", outcome: "blocked", dispatchCount: 0 })
  expect(verification.detail.nextAction).toBe("solve-verification-in-site-tab")
})

test("hourly host polling notes coalesce across the poll cadence", async () => {
  const { runtime, events } = runtimeWithSink()
  let now = 1_700_000_000_000
  runtime.catalogueClock = () => now
  try {
    // Owner monitor shape: identical note once per hour per site.
    for (let hour = 0; hour < 5; hour++) {
      runtime.noteDiscoveryError("BROWSER_ACCOUNT_NOT_CONNECTED")
      now += 3_600_000
    }
    await runtime.flushBugRecords()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events.filter(
      (e) => e.error?.code === "BROWSER_ACCOUNT_NOT_CONNECTED"))
      .toHaveLength(1)
    // A changed code is new evidence and records immediately.
    runtime.noteDiscoveryError("BROWSER_LAYOUT_CHANGED")
    await runtime.flushBugRecords()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events.filter(
      (e) => e.error?.code === "BROWSER_LAYOUT_CHANGED"))
      .toHaveLength(1)
  } finally { await runtime.dispose().catch(() => {}) }
})

test("response validation names the rejected field, never its value", () => {
  const cases = [
    [{ requestId: "request-1", ok: true, siteId: "arena",
      origin: "https://evil.example" }, "origin"],
    [{ requestId: "request-1", ok: true, state: "bogus" }, "state"],
    [{ requestId: "request-1", ok: false }, "error"],
    [{ requestId: "request-1", ok: true,
      models: [{ label: "X" }] }, "models"],
    [{ requestId: "request-1", ok: true, extensionVersion: "0.7.1" },
      "extensionVersion"]
  ]
  for (const [reply, field] of cases) {
    let caught = null
    try { validateExistingBrowserResponse(reply, "request-1") }
    catch (error) { caught = error }
    expect(caught?.message).toContain("EXISTING_BROWSER_RESPONSE_INVALID")
    expect(caught?.validationField).toBe(field)
  }
})
