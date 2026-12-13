import { test, expect } from "bun:test"
import { sendChat, selectModel } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

// Minimal stateful page mock: enough locator surface for sendChat/selectModel
// without a real browser. No website traffic.
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
function mockPage({ fillTransform = (text) => text, answer = "OK" } = {}) {
  const state = { composerValue: "", answers: [], sent: 0, submitted: 0 }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      click: async () => {},
      getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn) => fn({ isContentEditable: false, value: state.composerValue, innerText: state.composerValue }),
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length,
      nth: (index) => control({
        innerText: async () => state.answers[index],
        locator: () => control({ count: async () => 1 })
      }),
      evaluateAll: async (fn) => fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    keyboard: { press: async () => {} },
    locator: (selector) => {
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.error) return control({ count: async () => 0 })
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.composer) return control({ fill: async (text) => { state.composerValue = fillTransform(text) } })
      if (selector === SELECTORS.send) return control({ click: async () => { state.sent++; state.answers.push(answer) } })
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
  const runtime = new BrowserRuntime("g4f")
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

test("explicit model discovery re-navigates a catalogue page poisoned by an earlier 403", async () => {
  const { navigateSite } = await import("../../src/browser/navigation.mjs")
  const runtime = new BrowserRuntime("g4f", { selectors: { assistant: ".a" } })
  const profile = "11111111-1111-4111-8111-111111111111"
  let status = 403, navigations = 0
  const generic = { filter: () => generic, count: async () => 1, isEditable: async () => true, isEnabled: async () => true, getAttribute: async () => null }
  const select = {
    ...generic,
    locator: () => ({ evaluateAll: async (fn) => fn([{ disabled: false, hidden: false, value: "auto", label: "Auto", closest: () => null }]) })
  }
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    goto: async () => { navigations++; return { status: () => status } },
    locator: (selector) => selector === "#model" ? select : generic
  }
  runtime.context = async () => ({ pages: () => [page], newPage: async () => page, close: async () => {} })
  try {
    await expect(navigateSite(page, runtime.site)).rejects.toThrow("BROWSER_ACCESS_DENIED")
    runtime.cataloguePages.set(profile, page)
    status = 200 // site recovered; explicit discovery must not fail forever
    const models = await runtime.models(profile)
    expect(models.size).toBe(1)
    expect(navigations).toBe(2)
  } finally { await runtime.dispose() }
})
