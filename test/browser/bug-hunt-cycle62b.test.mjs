// Bug hunt cycle 62b regression (ui):
// H61-5 freshChat draft/attachment guard was silently skipped
// when the composer could not be resolved, then New Chat / home
// navigation destroyed a hidden draft or attachment. An
// unresolvable or unreadable composer now fails closed
// not-dispatched (fresh-chat-draft) before any click/navigation.
// H61-6 composer identity stamp failure was fail-open: a null
// stamp made every later assert pass, so a same-origin
// account/thread switch was invisible for the whole turn.
// Stamping now fails closed (composer-identity) before
// fill/dispatch/catalogue. Fixture only; no website traffic.
import { describe, expect, test as bunTest } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { discoverUIModels, freshChat, sendChat }
  from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const site = siteById("gemma")
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }

function mockPage({ composerCount = 1, stampMode = "ok",
  heldValue = undefined } = {}) {
  const state = { composerValue: "", answers: [], sent: 0,
    submitted: 0, fills: 0, newChatClicks: 0, navigations: 0,
    url: "https://gemmaai.online/chat" }
  const makeNode = () => {
    const node = {
      isContentEditable: false, readOnly: false, parentElement: null,
      get innerText() { return state.composerValue },
      getBoundingClientRect: () => ({ left: 0, right: 400, top: 0,
        bottom: 50, width: 400, height: 50 }),
      getAttribute: () => null, matches: () => false,
      contains: () => false
    }
    Object.defineProperty(node, "value", {
      get: () => heldValue !== undefined
        ? heldValue : state.composerValue,
      set: (value) => { state.composerValue = value } })
    return node
  }
  state.node = makeNode()
  globalThis.document = { activeElement: state.node,
    querySelectorAll: () => [] }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, focus: async () => {},
      getAttribute: async () => null, innerText: async () => "",
      first: () => locator, nth: () => locator,
      waitFor: async () => {},
      evaluate: async (fn, arg) => {
        if (String(fn).includes("__maxrouterComposerKey")) {
          if (stampMode === "null") return null
          if (stampMode === "throw")
            throw new Error("detached element")
        }
        return fn(state.node, arg)
      },
      evaluateAll: async (fn) => fn([]), ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length,
      nth: (index) => control({
        innerText: async () => state.answers[index],
        locator: () => control({ count: async () => 1 }) }),
      evaluateAll: async (fn) =>
        fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => state.url,
    goto: async () => { state.navigations++; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      arg && typeof arg === "object" && arg.maxrouterUserTurn ? 0
      : arg && typeof arg === "object" && arg.maxrouterAttachment
        ? false
      : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
      : arg && typeof arg === "object" && arg.maxrouterPromptEcho
        ? { exact: state.sent ? 1 : 0, body: state.sent ? 1 : 0 }
      : arg && typeof arg === "object" && arg.token
        ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      : typeof arg === "string" && arg.includes("recaptcha") ? false
      : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha"))
        return control({ count: async () => 0 })
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.error || selector === SELECTORS.busy)
        return control({ count: async () => 0,
          evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.composer) return control({
        count: async () => composerCount,
        fill: async (text) => {
          state.fills++; state.composerValue = text
        } })
      if (selector === SELECTORS.newChat) return control({
        click: async () => {
          state.newChatClicks++
          state.composerValue = ""; state.answers = []
        } })
      if (selector === SELECTORS.send
        || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async (options) => {
          if (options?.trial) return
          state.sent++; state.answers.push("OK")
        } })
      return control()
    }
  }
  return { page, state }
}
const run = (page, state) =>
  sendChat(page, site, SELECTORS, {
    prompt: "hello turn", timeoutMs: 10_000,
    expectedDrafts: ["hello turn"],
    onSubmit: () => { state.submitted++ }
  }).then((text) => ({ text }), (error) => ({ error }))

describe("H61-5 freshChat unresolvable composer fails closed", () => {
  test("missing composer: no click, no navigation, draft preserved", async () => {
    const { page, state } = mockPage({ composerCount: 0 })
    state.composerValue = "hidden unsent draft"
    const error = await freshChat(page, site, SELECTORS)
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_PREFLIGHT_UNKNOWN")
    expect(error?.message).toContain("hidden draft or attachment")
    expect(error?.innerStage).toBe("fresh-chat-draft")
    expect(error?.notDispatched).toBe(true)
    expect(error?.nextStep).toContain("nothing was clicked")
    expect(state.composerValue).toBe("hidden unsent draft")
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(0)
  })
  test("unreadable composer contents: fail closed, nothing destroyed", async () => {
    const { page, state } = mockPage({ heldValue: null })
    const error = await freshChat(page, site, SELECTORS)
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_PREFLIGHT_UNKNOWN")
    expect(error?.innerStage).toBe("fresh-chat-draft")
    expect(error?.notDispatched).toBe(true)
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(0)
  })
  test("positive control: resolvable empty composer proceeds", async () => {
    const { page, state } = mockPage()
    state.answers = ["old"]
    await freshChat(page, site, SELECTORS)
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(0)
  })
})

describe("H61-6 composer stamp failure fails closed", () => {
  test("stamp read-back null: no fill, no dispatch", async () => {
    const { page, state } = mockPage({ stampMode: "null" })
    const { error } = await run(page, state)
    expect(error?.message).toContain("BROWSER_PREFLIGHT_UNKNOWN")
    expect(error?.message).toContain("account/thread switch")
    expect(error?.innerStage).toBe("composer-identity")
    expect(error?.notDispatched).toBe(true)
    expect(error?.nextStep).toContain("nothing was dispatched")
    expect(state.fills).toBe(0)
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("stamp evaluate throws: no fill, no dispatch", async () => {
    const { page, state } = mockPage({ stampMode: "throw" })
    const { error } = await run(page, state)
    expect(error?.message).toContain("BROWSER_PREFLIGHT_UNKNOWN")
    expect(error?.innerStage).toBe("composer-identity")
    expect(error?.notDispatched).toBe(true)
    expect(state.fills).toBe(0)
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("stamp failure in discovery: no catalogue minted", async () => {
    const { page } = mockPage({ stampMode: "null" })
    const error = await discoverUIModels(page, site,
      { ...SELECTORS, modelSelect: "#ms" })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_PREFLIGHT_UNKNOWN")
    expect(error?.innerStage).toBe("composer-identity")
    expect(error?.notDispatched).toBe(true)
  })
  test("positive control: stampable composer sends normally", async () => {
    const { page, state } = mockPage()
    const { text, error } = await run(page, state)
    expect(error).toBeUndefined()
    expect(text).toContain("OK")
    expect(state.sent).toBe(1)
  })
})
