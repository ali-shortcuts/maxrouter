// Bug-hunt cycle 16, fixer lane A regression (doctor / preflight /
// bug-monitor): monitor truth must fail closed.
// U1: a malformed/unexpected doctor bridge ping reply passed as
// reachable (any non-ok:false value fell through to ok:true).
// U2: preflight ok:true with unknown login/model, and busy:false
// invented from a done selector without reading busy state.
// U3: an invalid outcome sanitized to succeeded (bug event) /
// started (turn event), counting garbage as success.
// U4: retry/resend guidance (and manual safety) with dispatched
// unknown/null, advising a resend of a possibly-landed turn.
// Fixture evidence only; no live site/browser claim.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runDoctor } from "../../src/doctor.mjs"
import { assessPreflight, pageObservation }
  from "../../src/browser/preflight.mjs"
import { sanitizeBugEvent, sanitizeTurnEvent }
  from "../../src/browser/bug-monitor.mjs"
import { siteById } from "../../src/browser/sites.mjs"

async function doctorWithPing(ping) {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle16-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  try {
    return await runDoctor({
      existingBrowserProbe: async () => ping })
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}
const bridgeCheck = (report) =>
  report.checks.find((check) => check.id === "existing-browser-bridge")

describe("U1 doctor bridge ping garbage never passes reachable", () => {
  test("malformed replies fail with code/innerStage/next step", async () => {
    for (const ping of [null, undefined, "pong", 42, [], {},
      { ok: "yes" }, { versionSkew: true },
      { ok: true, error: "EXISTING_BROWSER_TAB_FAILED" },
      { ok: true, versionSkew: "yes" },
      { ok: true, requestId: "someone-else" },
      { ok: false }, { ok: false, error: "garbage" },
      { ok: false, error: "EXISTING_BROWSER_TAB_FAILED",
        errorStage: "Not A Stage" }]) {
      const report = await doctorWithPing(ping)
      expect(report.existingBrowserBridge.reachable).toBe(false)
      expect(report.existingBrowserBridge.code)
        .toBe("EXISTING_BROWSER_RESPONSE_INVALID")
      expect(report.existingBrowserBridge.innerStage).toBe("reply-shape")
      const check = bridgeCheck(report)
      expect(check.ok).toBe(false)
      expect(check.detail).toContain("EXISTING_BROWSER_RESPONSE_INVALID")
      expect(check.detail).toContain("inner stage reply-shape")
      expect(check.detail).toContain("Next step:")
      expect(check.detail).not.toContain("bridge reachable:")
    }
  })

  test("well-formed ok and ok:false replies keep exact verdicts", async () => {
    const up = await doctorWithPing({ ok: true })
    expect(up.existingBrowserBridge.reachable).toBe(true)
    expect(bridgeCheck(up).ok).toBe(true)
    const skew = await doctorWithPing({ ok: true, versionSkew: true,
      extensionVersion: "0.7", hostVersion: "0.8" })
    expect(skew.existingBrowserBridge.reachable).toBe(true)
    expect(bridgeCheck(skew).warning).toBe(true)
    const down = await doctorWithPing({ ok: false,
      error: "EXISTING_BROWSER_TAB_FAILED", errorStage: "tab-open" })
    expect(down.existingBrowserBridge).toMatchObject({
      reachable: false, code: "EXISTING_BROWSER_TAB_FAILED",
      innerStage: "tab-open" })
    expect(bridgeCheck(down).detail).toContain("inner stage tab-open")
  })
})

const healthy = (overrides = {}) => ({
  tabOpen: true, onSite: true, mappingReady: true, challenge: false,
  loginState: "authenticated", busy: false, navigationFailure: null,
  composer: { count: 1, editable: true, empty: true },
  catalogueHasModel: true, selectedModelId: "ui-abc123", ...overrides
})
const expectation = (overrides = {}) => ({
  siteId: "duckai", modelId: "ui-abc123", auth: "guest-ok",
  requireEmptyComposer: true, requireSelectedModel: false, ...overrides
})

describe("U2 preflight unknown login/model/busy never ok:true", () => {
  test("unknown login fails closed even for guest-ok", () => {
    const verdict = assessPreflight(
      healthy({ loginState: "unknown" }), expectation())
    expect(verdict.ok).toBe(false)
    expect(verdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
    expect(verdict.unknownFields).toEqual(["login"])
    expect(verdict.guidance).toContain("Unknown fields: login")
    expect(verdict.guidance).toContain("Next step:")
    expect(assessPreflight(healthy({ loginState: "guest" }),
      expectation()).ok).toBe(true)
  })

  test("unknown model availability fails without requireSelectedModel", () => {
    const verdict = assessPreflight(
      healthy({ catalogueHasModel: null }), expectation())
    expect(verdict.ok).toBe(false)
    expect(verdict.unknownFields).toEqual(["model-available"])
    expect(verdict.guidance).toContain("model-available")
  })

  test("unread busy fails; precise failure outranks unknown primary", () => {
    const verdict = assessPreflight(healthy({ busy: null }), expectation())
    expect(verdict.ok).toBe(false)
    expect(verdict.unknownFields).toEqual(["idle"])
    const masked = assessPreflight(healthy({
      loginState: "unknown",
      composer: { count: 0, editable: false, empty: null }
    }), expectation())
    expect(masked.ok).toBe(false)
    expect(masked.code).toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_READY")
    expect(masked.unknownFields).toEqual(["login", "composer-empty"])
  })

  test("pageObservation: done selector alone never proves idle; editable composer proves guest", async () => {
    // A picker-less map is not chat-mapped (7a28241c), so the
    // fixture map carries a model select like a reviewed map.
    const selectors = { composer: "#c", send: "#s", newChat: "#n",
      assistant: ".a", done: "#done", modelSelect: "#m" }
    const page = {
      isClosed: () => false,
      url: () => "https://duck.ai/",
      evaluate: async () => false,
      locator: () => {
        const locator = {
          filter: () => locator, count: async () => 1,
          first: () => locator, isEditable: async () => true,
          evaluate: async (fn) => fn(
            { isContentEditable: false, value: "", innerText: "" }),
          evaluateAll: async (fn) => fn([])
        }
        return locator
      }
    }
    const observed = await pageObservation(
      page, siteById("duckai"), selectors,
      { modelId: "ui-abc123",
        catalogue: new Map([["ui-abc123", {}]]) })
    expect(observed.busy).toBeNull()
    expect(observed.loginState).toBe("guest")
    const verdict = assessPreflight(observed, expectation())
    expect(verdict.ok).toBe(false)
    expect(verdict.unknownFields).toEqual(["idle"])
  })
})

describe("U3 invalid outcome fails closed, never succeeded/started", () => {
  test("bug event present-but-invalid outcome is failed", () => {
    for (const outcome of ["bogus", "ok", 42, null, true]) {
      const event = sanitizeBugEvent(
        { site: "duckai", operation: "chat", outcome })
      expect(event.outcome).toBe("failed")
    }
    // Absent outcome keeps the legacy derivation; valid outcomes
    // are untouched.
    expect(sanitizeBugEvent({ site: "duckai", operation: "connect" })
      .outcome).toBe("succeeded")
    expect(sanitizeBugEvent({ site: "duckai", operation: "chat",
      outcome: "succeeded" }).outcome).toBe("succeeded")
    expect(sanitizeBugEvent({ site: "duckai", operation: "chat",
      outcome: "started" }).outcome).toBe("started")
  })

  test("turn event present-but-invalid outcome is failed, absent is started", () => {
    for (const outcome of ["bogus", 42, null]) { // "ok" is a valid turn outcome
      const event = sanitizeTurnEvent(
        { site: "duckai", step: "dispatch", outcome })
      expect(event.outcome).toBe("failed")
    }
    expect(sanitizeTurnEvent({ site: "duckai", step: "composer-filled" })
      .outcome).toBe("started")
    expect(sanitizeTurnEvent({ site: "duckai", step: "completion",
      outcome: "complete" }).outcome).toBe("succeeded")
  })
})

describe("U4 retry guidance only when proven not-dispatched", () => {
  const chatEvent = (code, dispatched, extra = {}) => sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "chat-turn",
    outcome: "failed", error: new Error(code),
    retry: { dispatched }, ...extra })

  test("response-invalid / site-error unknown dispatch: do not resend", () => {
    for (const code of ["BROWSER_RESPONSE_INVALID",
      "EXISTING_BROWSER_RESPONSE_INVALID", "BROWSER_SITE_ERROR",
      "BROWSER_RATE_LIMITED"]) {
      for (const dispatched of [null, true]) {
        const event = chatEvent(code, dispatched)
        expect(event.detail.nextAction)
          .toBe("do-not-resend-check-site-tab")
        expect(event.retry.safety)
          .toBe(dispatched === true ? "unsafe" : "unknown")
        expect(event.retry.automaticRetry).toBe(false)
      }
      const notSent = chatEvent(code, false)
      expect(notSent.detail.nextAction).not.toBe(
        "do-not-resend-check-site-tab")
      expect(notSent.retry.safety).not.toBe("unsafe")
    }
  })

  test("manual/safe safety claims with unknown dispatch drop to unknown", () => {
    for (const safety of ["manual", "safe", "unknown"]) {
      const event = sanitizeBugEvent({ site: "duckai",
        operation: "chat", stage: "chat-turn", outcome: "failed",
        error: new Error("BROWSER_RESPONSE_INVALID"),
        retry: { dispatched: null, safety } })
      expect(event.retry.safety).toBe("unknown")
      expect(event.detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    }
  })

  test("proven pre-dispatch timeouts and non-chat ops keep guidance", () => {
    const queue = chatEvent("BROWSER_QUEUE_TIMEOUT", null)
    expect(queue.detail.nextAction).toBe("wait-then-retry-manually")
    const connect = sanitizeBugEvent({ site: "duckai",
      operation: "connect", stage: "connect-confirm",
      outcome: "failed", error: new Error("BROWSER_RESPONSE_INVALID") })
    expect(connect.detail.nextAction).toBe("reload-extension-and-retry")
    expect(connect.retry.safety).toBe("manual")
  })
})
