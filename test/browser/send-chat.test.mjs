import { test as bunTest, expect } from "bun:test"
// Completion stability windows (burst-pause proof) exceed bun's 5 s default.
// Accept both test(name, fn) and test(name, { timeout }, fn): the
// options form must not be passed to bunTest as the test function
// (that made the whole file fail to register, running zero tests).
const test = (name, fnOrOptions, maybeFn) => typeof fnOrOptions === "function"
  ? bunTest(name, fnOrOptions, maybeFn?.timeout ?? 25_000)
  : bunTest(name, maybeFn, fnOrOptions?.timeout ?? 25_000)
import { sendChat, selectModel, waitForIdle, layoutError, attachLayoutDiagnostics } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

// Minimal stateful page mock: enough locator surface for sendChat/selectModel
// without a real browser. No website traffic.
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
function mockPage({ fillTransform = (text) => text, answer = "OK", busyAfterFill = false, clearOnSend = false, errorUntilMs = 0, busyUntilMs = 0, duplicateUntilMs = 0, sendEnableDelayMs = 0, challengeBeforeSend = false, challengeUntilMs = 0, challengeClearAfterMs = 0, initialComposer = "", sendClickError = null, enterSubmits = false, focusFails = false } = {}) {
  const startedAt = Date.now()
  const state = { composerValue: initialComposer, answers: [], sent: 0, submitted: 0, filledAt: 0, sentAt: 0, enterPresses: 0 }
  // Persistent composer element (cycle 53 H52-2): dispatch-bound
  // evidence is stamped on this exact element, so the mock must
  // model one element identity across evaluate calls (with the
  // evaluate argument forwarded), not a fresh object per read.
  const composerNode = {
    isContentEditable: false, readOnly: false, parentElement: null,
    get innerText() { return state.composerValue },
    getBoundingClientRect: () => ({ left: 0, right: 400, top: 0,
      bottom: 50, width: 400, height: 50 }),
    getAttribute: () => null,
    matches: () => false
  }
  Object.defineProperty(composerNode, "value", {
    get: () => state.composerValue,
    set: (value) => { state.composerValue = value } })
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      click: async () => {},
      focus: async () => { if (focusFails) throw new Error("focus refused") },
      getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => fn.toString().includes("activeElement")
        ? !focusFails
        : fn(composerNode, arg),
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length + (duplicateUntilMs && state.sentAt && Date.now() - state.sentAt < duplicateUntilMs ? 1 : 0),
      nth: (index) => control({
        innerText: async () => state.answers[index],
        locator: () => control({ count: async () => 1 })
      }),
      evaluateAll: async (fn) => fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const challengeActive = () =>
    challengeClearAfterMs && Date.now() - startedAt < challengeClearAfterMs
    || challengeBeforeSend && !state.sentAt || challengeUntilMs && state.sentAt && Date.now() - state.sentAt < challengeUntilMs
  const page = {
    url: () => "https://gemmaai.online/chat",
    keyboard: { press: async (key) => {
      if (key !== "Enter") return
      state.enterPresses++
      if (enterSubmits) { state.sent++; state.sentAt = Date.now(); state.composerValue = ""; state.answers.push(answer) }
    } },
    // Interactive-challenge detection is evaluate-based (badge/invisible
    // frames excluded); the mock models a real interactive challenge.
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? Boolean(challengeActive())
        // Send-candidate scan (ui.mjs resolveSendControl): the mock's
        // one send control is the map-tier candidate.
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        // Prompt echo (H46-2/H49-6): the dispatched prompt becomes
        // visible as the user message after Send, beside the
        // stamped composer element, which is the identity-bound
        // evidence serving a vacuous-history answer with a
        // retained composer draft (H52-2: static echo alone, or
        // beside a replaced composer, no longer serves).
        : arg && typeof arg === "object" && arg.maxrouterPromptEcho
          ? { exact: state.sent ? 1 : 0, body: state.sent ? 1 : 0 }
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha")) return control({ count: async () =>
        challengeClearAfterMs && Date.now() - startedAt < challengeClearAfterMs
          || challengeBeforeSend && !state.sentAt || challengeUntilMs && state.sentAt && Date.now() - state.sentAt < challengeUntilMs ? 1 : 0 })
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.error) return control({ count: async () => errorUntilMs && state.sentAt && Date.now() - state.sentAt < errorUntilMs ? 1 : 0 })
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn(
        (busyAfterFill && state.filledAt && !state.sentAt) || (busyUntilMs && state.sentAt && Date.now() - state.sentAt < busyUntilMs)
          ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === SELECTORS.composer) return control({ fill: async (text) => { state.composerValue = fillTransform(text); state.filledAt = Date.now() } })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send=")) return control({
        isEnabled: async () => !sendEnableDelayMs || (state.filledAt && Date.now() - state.filledAt >= sendEnableDelayMs),
        click: async (options) => {
          if (options?.trial) return
          if (sendClickError) throw sendClickError instanceof Error
            ? sendClickError : new Error(sendClickError)
          state.sent++; state.sentAt = Date.now(); if (clearOnSend) state.composerValue = ""; state.answers.push(answer)
        }
      })
      return control()
    }
  }
  return { page, state }
}
const site = siteById("gemma")

test("sendChat refuses a truncated composer fill before submit", async () => {
  const { page, state } = mockPage({ fillTransform: (text) => text.slice(0, 10) })
  await expect(sendChat(page, site, SELECTORS, {
    prompt: "a much longer prompt that the site truncated",
    onSubmit: () => { state.submitted++ }
  })).rejects.toThrow("BROWSER_COMPOSER_MISMATCH")
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
})

test("sendChat sends the exact filled prompt and returns the answer", async () => {
  const { page, state } = mockPage()
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", onSubmit: () => { state.submitted++ } })
  expect(text).toBe("OK")
  expect(state.submitted).toBe(1)
  expect(state.sent).toBe(1)
})

test("sendChat never Enter-recovers an ambiguous click failure: uncertain, no second submit", async () => {
  // R1: a click failure that does not prove non-delivery (anything
  // but the send-click actionability timeout) may already have
  // dispatched. Enter must not follow it, and the failure is
  // uncertain — never notDispatched, which the runtime could resend.
  const { page, state } = mockPage({ sendClickError: "boom", enterSubmits: true })
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 4000, onSubmit: () => { state.submitted++ }
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(error?.notDispatched).toBeUndefined()
  expect(state.enterPresses).toBe(0)
  expect(state.sent).toBe(0)
})

test("sendChat Enter-recovers only a proven not-dispatched click, exactly once", async () => {
  // The send-click actionability timeout proves the click never
  // delivered; bounded negative evidence (exact draft, no busy,
  // count unchanged, no challenge/error, Send enabled, trial click
  // clean) proves not-dispatched. Enter is the first delivered
  // submit and dispatches exactly once.
  const timeout = new Error("locator.click: Timeout 5000ms exceeded.\nCall log:\n  - attempting click action\n  - waiting for element to be visible, enabled and stable")
  timeout.name = "TimeoutError"
  const { page, state } = mockPage({ sendClickError: timeout, enterSubmits: true })
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 10_000, onSubmit: () => { state.submitted++ }
  })
  expect(text).toBe("OK")
  expect(state.enterPresses).toBe(1)
  expect(state.sent).toBe(1)
})

test("sendChat never Enter-recovers a click timeout after the click performed", async () => {
  // Playwright's click timeout also covers waiting for scheduled
  // navigations AFTER the click action completes. That timeout does
  // not prove non-delivery: the exact draft may still be showing
  // while the submitted turn is queued, and Enter would submit a
  // second identical turn.
  const timeout = new Error("locator.click: Timeout 5000ms exceeded.\nCall log:\n  - attempting click action\n  - performing click action\n  - click action done\n  - waiting for scheduled navigations to finish")
  timeout.name = "TimeoutError"
  const { page, state } = mockPage({ sendClickError: timeout, enterSubmits: true })
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 4000, onSubmit: () => { state.submitted++ }
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(error?.notDispatched).toBeUndefined()
  expect(state.enterPresses).toBe(0)
  expect(state.sent).toBe(0)
})

test("sendChat never Enter-recovers when composer focus cannot be proven", async () => {
  // Enter goes to whatever holds focus. If focusing the composer
  // fails (modal, remount, user clicked elsewhere), pressing Enter
  // could activate a foreign control instead of submitting.
  const timeout = new Error("locator.click: Timeout 5000ms exceeded.\nCall log:\n  - attempting click action\n  - waiting for element to be visible, enabled and stable")
  timeout.name = "TimeoutError"
  const { page, state } = mockPage({
    sendClickError: timeout, enterSubmits: true, focusFails: true
  })
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 4000, onSubmit: () => { state.submitted++ }
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(state.enterPresses).toBe(0)
  expect(state.sent).toBe(0)
})

test("sendChat never fills over a foreign draft; exact expected draft may be replaced", async () => {
  // Foreign user text in the shared tab: refuse before fill, leave
  // it byte-identical, dispatch nothing.
  const foreign = mockPage({ initialComposer: "my unsent draft" })
  const error = await sendChat(foreign.page, site, SELECTORS, {
    prompt: "next turn", expectedDrafts: ["previous prompt", "next turn"],
    onSubmit: () => { foreign.state.submitted++ }
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  expect(error?.notDispatched).toBe(true)
  expect(foreign.state.composerValue).toBe("my unsent draft")
  expect(foreign.state.filledAt).toBe(0)
  expect(foreign.state.submitted).toBe(0)
  expect(foreign.state.sent).toBe(0)
  // Our previous dispatched prompt left in the composer (site did
  // not clear it): exact match, replaced by the next turn, one send.
  const leftover = mockPage({ initialComposer: "previous prompt" })
  const text = await sendChat(leftover.page, site, SELECTORS, {
    prompt: "next turn", expectedDrafts: ["previous prompt", "next turn"],
    onSubmit: () => { leftover.state.submitted++ }
  })
  expect(text).toBe("OK")
  expect(leftover.state.composerValue).toBe("next turn")
  expect(leftover.state.submitted).toBe(1)
  expect(leftover.state.sent).toBe(1)
  // Edited leftover is foreign again.
  const edited = mockPage({ initialComposer: "previous prompt!" })
  await expect(sendChat(edited.page, site, SELECTORS, {
    prompt: "next turn", expectedDrafts: ["previous prompt", "next turn"]
  })).rejects.toThrow("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  expect(edited.state.composerValue).toBe("previous prompt!")
  expect(edited.state.sent).toBe(0)
})

test("sendChat fails fast on a terminal oversized answer instead of timing out", async () => {
  const { page } = mockPage({ answer: "x".repeat(2_000_001) })
  const started = Date.now()
  await expect(sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 30_000 }))
    .rejects.toThrow("BROWSER_RESPONSE_TOO_LARGE")
  expect(Date.now() - started).toBeLessThan(10_000)
})

test("model-picker dismiss failure never masks the real selection error", async () => {
  const selectors = { modelTrigger: "#t", modelOptions: ".opt", modelIdAttribute: "data-model" }
  const option = {
    filter: () => option,
    count: async () => 1,
    first: () => ({ waitFor: async ({ state }) => {
      if (state === "hidden") { const error = new Error("still visible"); error.name = "TimeoutError"; throw error }
    } }),
    nth: () => ({
      innerText: async () => "Wanted Model",
      getAttribute: async (name) => name === "data-model" ? "wanted" : name === "aria-checked" ? "false" : null,
      evaluate: async () => true,
      isEnabled: async () => true,
      click: async () => {}
    }),
    and: () => ({ count: async () => 0 })
  }
  const trigger = {
    filter: () => trigger,
    count: async () => 1,
    innerText: async () => "Other Model",
    getAttribute: async (name) => name === "aria-expanded" ? "true" : null,
    click: async () => {}
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    // Escape never hides the menu: dismiss would time out after 5 s.
    keyboard: { press: async () => {} },
    locator: (selector) => selector === "#t" ? trigger : option
  }
  // preserveCurrent with a different displayed model is a conflict; the
  // failing dismiss in `finally` must not replace it with a UI timeout.
  await expect(selectModel(page, selectors, { value: "wanted", name: "Wanted Model" }, { preserveCurrent: true }))
    .rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
})

test("model discovery never navigates away a user's non-site tab", async () => {
  // Complete fixture map (production G4F stays unmapped and now
  // refuses discovery before touching any tab): this test proves the
  // mapped discovery path still leaves a user's sign-in tab alone.
  const runtime = new BrowserRuntime("g4f", { selectors: { assistant: ".a" } })
  const navigations = []
  const signInTab = {
    url: () => "https://accounts.google.com/signin",
    isClosed: () => false,
    goto: async (url) => { navigations.push(["signin", url]); return { status: () => 200 } }
  }
  const freshTab = {
    url: () => "about:blank",
    isClosed: () => false,
    goto: async (url) => { navigations.push(["fresh", url]); return { status: () => 200 } },
    locator: () => ({ filter: () => ({ count: async () => 0 }) })
  }
  runtime.context = async () => ({ pages: () => [signInTab], newPage: async () => freshTab, close: async () => {} })
  try {
    await expect(runtime.models("11111111-1111-4111-8111-111111111111")).rejects.toThrow()
    // The sign-in tab is untouched; discovery used a fresh tab instead.
    expect(navigations.filter(([tab]) => tab === "signin")).toEqual([])
    expect(navigations.filter(([tab]) => tab === "fresh").length).toBe(1)
  } finally { await runtime.dispose() }
})

test("explicit model discovery retains a catalogue page 403 stop, but re-navigates after a 5xx", async () => {
  const { navigateSite } = await import("../../src/browser/navigation.mjs")
  const runtime = new BrowserRuntime("g4f", { selectors: { assistant: ".a" } })
  const profile = "11111111-1111-4111-8111-111111111111"
  let status = 403, navigations = 0
  const genericNode = { isContentEditable: false, value: "", innerText: "" }
  const generic = { filter: () => generic, count: async () => 1, isEditable: async () => true, isEnabled: async () => true, getAttribute: async () => null, evaluate: async (fn, arg) => fn(genericNode, arg) }
  const select = {
    ...generic,
    locator: () => ({ evaluateAll: async (fn) => fn([{ disabled: false, hidden: false, value: "auto", label: "Auto", closest: () => null }]) })
  }
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    // A real page answers the structural challenge probe; without
    // evaluate the probe fails closed as challenge-present (M3).
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : { width: 1280, height: 800 },
    goto: async () => { navigations++; return { status: () => status } },
    locator: (selector) => selector.includes("recaptcha")
      ? { filter: () => ({ count: async () => 0 }) }
      : selector === "#model" ? select
      : selector === "#provider" ? { ...generic,
          locator: () => ({ evaluateAll: async (fn) => fn([{
            disabled: false, hidden: false, selected: true,
            value: "provider-a", label: "Provider A",
            getAttribute: () => null, closest: () => null }]) }) }
      : generic
  }
  runtime.context = async () => ({ pages: () => [page], newPage: async () => page, close: async () => {} })
  try {
    await expect(navigateSite(page, runtime.site)).rejects.toThrow("BROWSER_ACCESS_DENIED")
    runtime.cataloguePages.set(profile, page)
    status = 200 // site recovered, but a 403 is a retained stop:
    // discovery must not re-probe it; only explicit reconnect clears it.
    await expect(runtime.models(profile)).rejects.toThrow("BROWSER_ACCESS_DENIED")
    await expect(runtime.models(profile)).rejects.toThrow("BROWSER_ACCESS_DENIED")
    expect(navigations).toBe(1)
    // A recorded 5xx is not a hard stop: explicit discovery still
    // re-navigates the catalogue page once and recovers.
    status = 500
    await expect(navigateSite(page, runtime.site)).rejects.toThrow("BROWSER_SITE_UNAVAILABLE")
    status = 200
    const models = await runtime.models(profile)
    expect(models.size).toBe(1)
    expect(navigations).toBe(3)
  } finally { await runtime.dispose() }
})

test("final pre-submit gate refuses dispatch when generation starts during preparation", async () => {
  const { page, state } = mockPage({ busyAfterFill: true })
  await expect(sendChat(page, site, SELECTORS, { prompt: "hello", onSubmit: () => { state.submitted++ } }))
    .rejects.toThrow("BROWSER_CONVERSATION_BUSY")
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
})

test("generation starting during preparation with Send disabled refuses busy promptly, not after the enable window", async () => {
  // Concurrent-ask shape: another turn dispatched on this tab after
  // the pre-fill busy check, so generation is active and Send stays
  // disabled for its whole run. The queued ask must refuse busy at
  // once (first turn intact, zero dispatch), never wait out the
  // 10 s send-enable window into a host-budget timeout or a
  // dispatch into the other turn's thread at generation end.
  const { page, state } = mockPage({ busyAfterFill: true, sendEnableDelayMs: 60_000 })
  const started = Date.now()
  await expect(sendChat(page, site, SELECTORS, { prompt: "hello", onSubmit: () => { state.submitted++ } }))
    .rejects.toThrow("BROWSER_CONVERSATION_BUSY")
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
})

test("fast answer with no Stop ever rendered completes via new-element corroboration", { timeout: 20_000 }, async () => {
  const { page, state } = mockPage({ clearOnSend: true })
  const noDone = { ...SELECTORS, done: undefined }
  // No busy, no done: weakest evidence needs the longest silence.
  const text = await sendChat(page, site, noDone, { prompt: "hello", timeoutMs: 15_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

test("terminal empty answer fails precisely instead of timing out", async () => {
  const { page } = mockPage({ answer: "" })
  const started = Date.now()
  await expect(sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 30_000 }))
    .rejects.toThrow("empty answer")
  expect(Date.now() - started).toBeLessThan(10_000)
})

test("transient alert during generation does not kill a recoverable turn", async () => {
  const { page, state } = mockPage({ errorUntilMs: 500, busyUntilMs: 800 })
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 10_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

test("transient duplicate answer node settles instead of instant ambiguity", async () => {
  const { page, state } = mockPage({ duplicateUntilMs: 300, busyUntilMs: 200 })
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 10_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

test("slow Send enablement beyond the old 2 s debounce is observed", async () => {
  const { page, state } = mockPage({ sendEnableDelayMs: 3500 })
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 15_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

test("waitForIdle requires idle to hold, catching Stop that renders late", async () => {
  const started = Date.now()
  const page = { locator: () => ({ filter: () => ({ evaluateAll: async (fn) => {
    const elapsed = Date.now() - started
    return fn(elapsed >= 250 && elapsed < 800
      ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }] : [])
  } }) }) }
  await waitForIdle(page, "#busy", { timeoutMs: 5000 })
  expect(Date.now() - started).toBeGreaterThanOrEqual(800)
})

test("generation starting during the model preserve-check is caught by the final gate", async () => {
  const { page, state } = mockPage()
  const selectors = { ...SELECTORS, modelTrigger: "#t", modelOptions: ".opt", modelIdAttribute: "text" }
  const baseLocator = page.locator
  page.locator = (selector) => {
    if (selector === "#t") {
      const trigger = { filter: () => trigger, count: async () => 1,
        innerText: async () => { state.busyNow = true; return "Model A" } }
      return trigger
    }
    if (selector === ".opt") { const o = { filter: () => o, count: async () => 0 }; return o }
    if (selector === SELECTORS.busy) {
      const busy = { filter: () => busy, evaluateAll: async (fn) => fn(state.busyNow
        ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }] : []) }
      return busy
    }
    return baseLocator(selector)
  }
  await expect(sendChat(page, site, selectors, {
    prompt: "hello", expectedModel: { value: "Model A", name: "Model A" },
    onSubmit: () => { state.submitted++ }
  })).rejects.toThrow("BROWSER_CONVERSATION_BUSY")
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
})

test("visible CAPTCHA blocks dispatch precisely; nothing is solved or sent", async () => {
  const { page, state } = mockPage({ challengeBeforeSend: true })
  await expect(sendChat(page, site, SELECTORS, { prompt: "hello", onSubmit: () => { state.submitted++ } }))
    .rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
})

test("CAPTCHA after submit pauses bounded-ly and resumes when the human clears it", async () => {
  const { page, state } = mockPage({ challengeUntilMs: 1200, busyUntilMs: 300 })
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 15_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

test("persistent CAPTCHA after submit fails precisely, never as a fake timeout", async () => {
  const { page, state } = mockPage({ challengeUntilMs: 60_000 })
  await expect(sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 2000, captchaWaitMs: 2000 }))
    .rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
  expect(state.sent).toBe(1)
})

// Owner report 2026-12-14: a host model-test timeout aborting after
// the single submit used to abandon completion observation and mark
// the turn uncertain, poisoning every later identical probe. The
// dispatched turn is now observed to completion (bounded), so a
// landed answer returns normally and is recorded as completed.
test("abort after submit still observes the landed answer", async () => {
  const { page, state } = mockPage({ clearOnSend: true })
  const controller = new AbortController()
  const pending = sendChat(page, site, SELECTORS, {
    prompt: "hello", signal: controller.signal, timeoutMs: 10_000,
    onSubmit: () => { state.submitted++ }
  })
  for (let waited = 0; state.sent === 0 && waited < 5000; waited += 10)
    await new Promise((resolve) => setTimeout(resolve, 10))
  expect(state.sent).toBe(1)
  controller.abort()
  expect(await pending).toBe("OK")
  expect(state.submitted).toBe(1)
})

test("abort after submit with no landed answer fails bounded as response timeout", async () => {
  const { page, state } = mockPage({ busyUntilMs: 60_000 })
  const controller = new AbortController()
  const started = Date.now()
  const pending = sendChat(page, site, SELECTORS, {
    prompt: "hello", signal: controller.signal, timeoutMs: 60_000, abortObserveMs: 400,
    onSubmit: () => { state.submitted++ }
  })
  for (let waited = 0; state.sent === 0 && waited < 5000; waited += 10)
    await new Promise((resolve) => setTimeout(resolve, 10))
  expect(state.sent).toBe(1)
  controller.abort()
  // Explicit race guard: this test must fail, never hang the suite
  // (it hung both Windows CI jobs at the 10-minute job timeout).
  const outcome = await Promise.race([
    pending.then(() => "resolved", (error) => String(error?.message ?? error)),
    new Promise((resolve) => setTimeout(() => resolve("still-pending"), 10_000))
  ])
  expect(outcome).toContain("BROWSER_RESPONSE_TIMEOUT")
  expect(Date.now() - started).toBeLessThan(5000)
  expect(state.sent).toBe(1)
})

// Owner v0.1.5 screenshot: probe filled, model selected, Send visible,
// never dispatched — host per-probe timeout landed after fill. A
// fresh-start probe opting in dispatches once on host TIMEOUT abort
// and observes completion; a user cancel still stops pre-submit.
test("host timeout after fill still dispatches a fresh-start probe once", async () => {
  const { page, state } = mockPage({ clearOnSend: true })
  const signal = AbortSignal.timeout(1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(signal.aborted).toBe(true)
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hello", signal, timeoutMs: 10_000, abortObserveMs: 10_000,
    dispatchAfterTimeoutAbort: true, onSubmit: () => { state.submitted++ }
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
  expect(state.submitted).toBe(1)
})

test("user cancel after fill never dispatches, even for a fresh-start probe", async () => {
  const { page, state } = mockPage({ clearOnSend: true })
  const controller = new AbortController()
  controller.abort()
  await expect(sendChat(page, site, SELECTORS, {
    prompt: "hello", signal: controller.signal, timeoutMs: 10_000,
    dispatchAfterTimeoutAbort: true, onSubmit: () => { state.submitted++ }
  })).rejects.toThrow()
  expect(state.sent).toBe(0)
  expect(state.submitted).toBe(0)
})

// Owner v0.1.4: banner said only "stage new-chat" (the runtime's outer
// stage) while the broken control inside freshChat stayed unknown.
// Layout errors must carry inner stage + visible counts + viewport,
// never page text/selectors/URLs.
test("layout diagnostics carry inner stage, counts and viewport only", async () => {
  const counts = { "#c": 2, "#s": 0, "#n": 0, "#t": 1 }
  const page = {
    viewportSize: () => ({ width: 800, height: 600 }),
    locator: (selector) => ({ filter: () => ({ count: async () => counts[selector] ?? 0 }) })
  }
  const error = layoutError("send")
  expect(error.innerStage).toBe("send")
  await attachLayoutDiagnostics(error, page, { composer: "#c", send: "#s", newChat: "#n", modelTrigger: "#t" })
  expect(error.layoutDetail).toBe("composer=2 send=0 new-chat=0 model-trigger=1 viewport=800x600")
  expect(error.message).not.toContain("#s")
  const other = new Error("BROWSER_SITE_ERROR: secret page text")
  await attachLayoutDiagnostics(other, page, { composer: "#c" })
  expect(other.layoutDetail).toBeUndefined()
})

// Owner v0.1.6: a mid-burst CAPTCHA solved manually after the old
// observation bound left the answer unrecorded and poisoned round 2.
test("pre-submit CAPTCHA pause waits for the human, then dispatches exactly once", async () => {
  const { page, state } = mockPage({ challengeClearAfterMs: 1200 })
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 15_000, captchaPause: true, captchaWaitMs: 10_000,
    onSubmit: () => { state.submitted++ }
  })
  expect(text).toBe("OK")
  expect(state.submitted).toBe(1)
  expect(state.sent).toBe(1)
})

test("pre-submit CAPTCHA bound expiry fails precise, nothing dispatched into the challenge", async () => {
  const { page, state } = mockPage({ challengeBeforeSend: true })
  await expect(sendChat(page, site, SELECTORS, {
    prompt: "hello", captchaPause: true, captchaWaitMs: 1000,
    onSubmit: () => { state.submitted++ }
  })).rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
})

test("post-submit CAPTCHA pause is credited past the active bound until the answer lands", async () => {
  const { page, state } = mockPage({ challengeUntilMs: 3000, busyUntilMs: 300 })
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 5000, captchaPause: true, captchaWaitMs: 10_000
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})
