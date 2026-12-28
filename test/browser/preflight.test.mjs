import { test, expect } from "bun:test"
import {
  assessPreflight, runPreflight, assertPreflight, pageObservation, pacingDecision
} from "../../src/browser/preflight.mjs"
import { siteById } from "../../src/browser/sites.mjs"

// Lane 7 fixture proof: preflight catches a dead session, a waiting
// challenge and a wrong model BEFORE the first dispatch, with
// precise codes, and fails closed on unreadable health.

const healthy = (overrides = {}) => ({
  tabOpen: true, onSite: true, mappingReady: true, challenge: false,
  loginState: "authenticated", busy: false, navigationFailure: null,
  composer: { count: 1, editable: true, empty: true },
  catalogueHasModel: true, selectedModelId: "ui-abc123",
  ...overrides
})
const expectation = (overrides = {}) => ({
  siteId: "duckai", modelId: "ui-abc123", auth: "guest-ok",
  requireEmptyComposer: true, requireSelectedModel: true, ...overrides
})

test("healthy session passes every check and dispatches nothing itself", () => {
  const verdict = assessPreflight(healthy(), expectation())
  expect(verdict.ok).toBe(true)
  expect(verdict.code).toBeNull()
  expect(verdict.dispatched).toBe(false)
  expect(verdict.checks.every((check) => check.status === "pass")).toBe(true)
})

test("a challenge already showing surfaces at preflight, not mid-task", () => {
  const verdict = assessPreflight(healthy({ challenge: true }), expectation())
  expect(verdict.ok).toBe(false)
  expect(verdict.code).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(verdict.resumable).toBe(true)
  expect(verdict.guidance).toContain("Solve it yourself")
})

test("dead and expired sessions are distinguished precisely", () => {
  expect(assessPreflight(healthy({ loginState: "expired" }), expectation()).code)
    .toBe("BROWSER_SESSION_EXPIRED")
  expect(assessPreflight(healthy({ loginState: "login-required" }), expectation()).code)
    .toBe("BROWSER_LOGIN_REQUIRED")
  expect(assessPreflight(healthy({ loginState: "guest" }), expectation({ auth: "required" })).code)
    .toBe("BROWSER_LOGIN_REQUIRED")
  expect(assessPreflight(healthy({ loginState: "guest" }), expectation()).ok).toBe(true)
  expect(assessPreflight(healthy({ tabOpen: false }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_TAB_CLOSED")
  expect(assessPreflight(healthy({ onSite: false }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_OFF_SITE")
  expect(assessPreflight(healthy({ navigationFailure: "BROWSER_ACCESS_DENIED" }), expectation()).code)
    .toBe("BROWSER_ACCESS_DENIED")
})

test("wrong or vanished model fails closed; no substitution is offered", () => {
  expect(assessPreflight(healthy({ selectedModelId: "ui-other" }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_MODEL_MISMATCH")
  expect(assessPreflight(healthy({ catalogueHasModel: false }), expectation()).code)
    .toBe("BROWSER_MODEL_UNAVAILABLE")
  expect(assessPreflight(healthy({ mappingReady: false }), expectation()).code)
    .toBe("BROWSER_MAPPING_REQUIRED")
})

test("busy generation and a held draft block preflight without touching them", () => {
  expect(assessPreflight(healthy({ busy: true }), expectation()).code)
    .toBe("BROWSER_CONVERSATION_BUSY")
  expect(assessPreflight(healthy({ composer: { count: 1, editable: true, empty: false } }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  expect(assessPreflight(healthy({ composer: { count: 2, editable: true, empty: true } }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_READY")
  expect(assessPreflight(healthy({ composer: { count: 1, editable: false, empty: true } }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_READY")
})

test("exact expected draft passes; foreign or edited draft fails closed", () => {
  // Continuation: the site left our previous dispatched prompt in
  // the composer. Matched exactly where it was read, it passes.
  const exact = assessPreflight(healthy({
    composer: { count: 1, editable: true, empty: false, draftMatchesExpected: true }
  }), expectation())
  expect(exact.ok).toBe(true)
  // Foreign user text, an edited copy of our draft, and a missing
  // match proof all read the same: refuse, touch nothing.
  for (const draftMatchesExpected of [false, undefined, null, "yes", 1]) {
    const verdict = assessPreflight(healthy({
      composer: { count: 1, editable: true, empty: false, draftMatchesExpected }
    }), expectation())
    expect(verdict.ok).toBe(false)
    expect(verdict.code).toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(verdict.dispatched).toBe(false)
  }
})

test("pageObservation matches expected drafts exactly and never leaks draft text", async () => {
  // Picker present: a picker-less map is not chat-ready (cycle 28).
  const selectors = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", modelSelect: "#m" }
  const makePage = (composerValue) => ({
    isClosed: () => false,
    url: () => "https://duck.ai/",
    evaluate: async () => false,
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        first: () => locator,
        isEditable: async () => true,
        evaluate: async (fn) => fn({ isContentEditable: false, value: composerValue, innerText: composerValue }),
        evaluateAll: async (fn) => fn([])
      }
      return locator
    }
  })
  const site = siteById("duckai")
  const previousPrompt = "SECRET-PREVIOUS-PROMPT line one\r\nline two"
  // CRLF/trailing-whitespace editor artifacts still match exactly.
  const exact = await pageObservation(
    makePage("SECRET-PREVIOUS-PROMPT line one\nline two\n"), site, selectors,
    { expectedDrafts: [previousPrompt, "next prompt"] })
  expect(exact.composer).toEqual({
    count: 1, editable: true, empty: false, draftMatchesExpected: true
  })
  expect(JSON.stringify(exact)).not.toContain("SECRET-PREVIOUS-PROMPT")
  expect(assessPreflight(exact, expectation({ modelId: null, requireSelectedModel: false })).ok).toBe(true)
  // One user character appended: foreign, fails closed, un-echoed.
  const edited = await pageObservation(
    makePage("SECRET-PREVIOUS-PROMPT line one\nline two!"), site, selectors,
    { expectedDrafts: [previousPrompt, "next prompt"] })
  expect(edited.composer.draftMatchesExpected).toBe(false)
  const verdict = assessPreflight(edited, expectation({ modelId: null, requireSelectedModel: false }))
  expect(verdict.code).toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  expect(JSON.stringify(verdict)).not.toContain("SECRET-PREVIOUS-PROMPT")
  // No expected drafts supplied: any held text is foreign.
  const foreign = await pageObservation(makePage("user draft"), site, selectors, {})
  expect(foreign.composer.draftMatchesExpected).toBe(false)
})

test("unreadable health fails closed as unknown, never as healthy", async () => {
  expect(assessPreflight({}, expectation()).code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  expect(assessPreflight(healthy({ challenge: null }), expectation()).code)
    .toBe("BROWSER_PREFLIGHT_UNKNOWN")
  const verdict = await runPreflight({
    probe: async () => { throw new Error("wedged page") }, expectation: expectation()
  })
  expect(verdict.ok).toBe(false)
  expect(verdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  await expect(assertPreflight({
    probe: async () => healthy({ challenge: true }), expectation: expectation()
  })).rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
  const controller = new AbortController()
  controller.abort(new DOMException("Aborted", "AbortError"))
  await expect(runPreflight({
    probe: async () => healthy(), expectation: expectation(), signal: controller.signal
  })).rejects.toThrow("Aborted")
})

test("pageObservation reads a fixture page read-only, including challenge state", async () => {
  // Picker present: a picker-less map is not chat-ready (cycle 28).
  const selectors = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", modelSelect: "#m" }
  const makePage = ({ challenge = false, composerValue = "" } = {}) => ({
    isClosed: () => false,
    url: () => "https://duck.ai/",
    evaluate: async (_fn, arg) => typeof arg === "string" && arg.includes("recaptcha") ? challenge : false,
    locator: (selector) => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        first: () => locator,
        isEditable: async () => true,
        evaluate: async (fn) => fn({ isContentEditable: false, value: composerValue, innerText: composerValue }),
        evaluateAll: async (fn) => fn([])
      }
      return locator
    }
  })
  const site = siteById("duckai")
  const ok = await pageObservation(makePage(), site, selectors, {
    modelId: "ui-abc123", catalogue: new Map([["ui-abc123", {}]]), selectedModelId: "ui-abc123"
  })
  expect(assessPreflight(ok, expectation()).ok).toBe(true)
  const challenged = await pageObservation(makePage({ challenge: true }), site, selectors, {})
  expect(challenged.challenge).toBe(true)
  expect(assessPreflight(challenged, expectation()).code).toBe("BROWSER_CAPTCHA_REQUIRED")
  const closed = await pageObservation({ isClosed: () => true }, site, selectors, {})
  expect(assessPreflight(closed, expectation()).code).toBe("BROWSER_PREFLIGHT_TAB_CLOSED")
})

test("pacing enforces a dispatch gap and a bounded stall quiet period", () => {
  const now = 1_700_000_000_000
  expect(pacingDecision({ now }).waitMs).toBe(0)
  expect(pacingDecision({ now, lastDispatchAt: now - 500 }).reason).toBe("dispatch-gap")
  expect(pacingDecision({ now, lastDispatchAt: now - 500 }).waitMs).toBe(1500)
  const quiet = pacingDecision({ now, lastStallAt: now - 1000, consecutiveStalls: 3 })
  expect(quiet.reason).toBe("stall-quiet-period")
  expect(quiet.waitMs).toBe(19_000)
  // Even a long stall streak stays bounded; pacing only delays an
  // explicit dispatch, it never retries anything by itself.
  expect(pacingDecision({ now, lastStallAt: now, consecutiveStalls: 99 }).waitMs).toBe(120_000)
})

test("arbitrary navigationFailure text fails closed un-echoed; future pacing is bounded", () => {
  const verdict = assessPreflight(
    healthy({ navigationFailure: "SECRET-MARKER-9f3c" }), expectation())
  expect(verdict.ok).toBe(false)
  expect(verdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  expect(JSON.stringify(verdict)).not.toContain("SECRET-MARKER-9f3c")
  const now = 1_700_000_000_000
  expect(pacingDecision({ now, lastDispatchAt: now + 10 ** 12 }).waitMs).toBe(2_000)
  expect(pacingDecision({
    now, lastStallAt: now + 10 ** 12, consecutiveStalls: 99
  }).waitMs).toBe(120_000)
})

test("pageObservation with no selectors reports mapping-required instead of throwing", async () => {
  const page = {
    isClosed: () => false,
    url: () => "https://duck.ai/",
    evaluate: async () => false,
    locator: () => {
      const locator = {
        filter: () => locator, count: async () => 0, first: () => locator,
        isEditable: async () => false, evaluate: async () => null,
        evaluateAll: async () => []
      }
      return locator
    }
  }
  const observation = await pageObservation(page, siteById("duckai"), null)
  expect(observation.mappingReady).toBe(false)
  expect(assessPreflight(observation, expectation()).code)
    .toBe("BROWSER_MAPPING_REQUIRED")
})

test("required auth with unknown login fails closed without requireKnownLogin", () => {
  const verdict = assessPreflight(
    healthy({ loginState: "unknown" }), expectation({ auth: "required" }))
  expect(verdict.ok).toBe(false)
  expect(verdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  expect(verdict.checks.find((check) => check.name === "login").status).toBe("fail")
  // Unknown login never passes, guest-ok included (cycle 16 U2):
  // ok:true requires a proven guest/authenticated state, and the
  // verdict names the exact unknown field plus the next step.
  const unknown = assessPreflight(
    healthy({ loginState: "unknown" }), expectation())
  expect(unknown.ok).toBe(false)
  expect(unknown.unknownFields).toEqual(["login"])
  expect(unknown.guidance).toContain("Unknown fields: login")
  expect(assessPreflight(
    healthy({ loginState: "unknown" }), expectation({ requireKnownLogin: true })).ok).toBe(false)
})
