// Bug hunt cycle 39 regression (src/browser/ui.mjs):
// H38-1 network observer URL-fallback settle swapped refusal
// attribution: an uncounted same-URL request's refusal settled
// this turn's in-flight chat POST, attributed the refusal to this
// turn and vetoed/discarded its landed answer. Settle is now
// exact request identity only.
// H38-3 resolveSendControl tier-4 ancestor-near clicked a foreign
// submit (search/login/newsletter) sharing a tall page ancestor or
// loose geometry. Tier 4 now requires belonging proof.
// H38-5 stale challengeSeen minted CAPTCHA_REQUIRED with unstamped
// "send again" guidance after dispatch. Only a challenge still
// active at expiry is CAPTCHA, dispatch truth is stamped exactly,
// and dispatched/unknown guidance is do-not-resend.
import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import {
  captchaError, chatRefusalTerminal, chatRefusalVetoesCompletion,
  createChatNetworkObserver, resolveSendControl, sendChat
} from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const req = (url) => ({ method: () => "POST", url: () => url })
const res = (request, status) => ({
  request: () => request, url: () => request.url(), status: () => status
})
const CHAT_URL = "https://duck.ai/duckchat/v1/chat"

describe("H38-1 observer settle is identity-only, never URL", () => {
  test("foreign same-URL refusal cannot settle this turn or veto its answer", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, siteById("duckai"))
    // Pre-dispatch aux POST on the same endpoint, cleared at dispatch.
    const aux = req(CHAT_URL)
    page.emit("request", aux)
    observer.markDispatch()
    const chat = req(CHAT_URL)
    page.emit("request", chat)
    expect(observer.state.inFlight).toBe(1)
    // The aux/foreign request answers late with a refusal. Before
    // the fix the URL fallback deleted `chat` from pending and
    // counted this refusal against the turn.
    page.emit("response", res(aux, 418))
    page.emit("requestfailed", req(CHAT_URL))
    expect(observer.state).toMatchObject({
      requests: 1, posts: 0, refusals: 0, refusalsSinceOk: 0,
      failed: 0, ok: 0, inFlight: 1 })
    expect(chatRefusalVetoesCompletion(observer.state)).toBe(false)
    expect(chatRefusalTerminal(observer.state,
      { busy: false, now: Date.now() + 60_000 })).toBe(false)
    // This turn's own response still settles by identity.
    page.emit("response", res(chat, 200))
    expect(observer.state).toMatchObject({
      posts: 1, ok: 1, refusals: 0, inFlight: 0 })
    observer.detach()
  })

  test("own refusal still counts exactly once", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, siteById("duckai"))
    observer.markDispatch()
    const chat = req(CHAT_URL)
    page.emit("request", chat)
    page.emit("response", res(chat, 429))
    page.emit("response", res(chat, 429))
    expect(observer.state).toMatchObject({
      posts: 1, refusals: 1, refusalsSinceOk: 1, inFlight: 0 })
    observer.detach()
  })
})

// Minimal fake DOM executing resolveSendControl's evaluate body.
function fakeNode({ id = null, tag = "DIV", type = null, label = null,
  rect, form = null, parent = null }) {
  const node = {
    tagName: tag, type, form, parentElement: parent, attrs: {},
    getBoundingClientRect: () => rect,
    getAttribute: (name) => name === "aria-label" ? label
      : node.attrs[name] ?? null,
    setAttribute: (name, value) => { node.attrs[name] = value },
    removeAttribute: (name) => { delete node.attrs[name] },
    matches: (selector) => selector === ":disabled" ? false
      : selector.startsWith("#") ? id === selector.slice(1) : false,
    contains: (other) => {
      for (let n = other; n; n = n.parentElement) if (n === node) return true
      return false
    },
    closest: (selector) => {
      const tags = selector.split(",").map((part) => part.trim())
      for (let n = node; n; n = n.parentElement)
        if (tags.includes(n.tagName.toLowerCase())) return n
      return null
    }
  }
  return node
}
const rect = (left, top, width, height) => ({
  left, top, width, height, right: left + width, bottom: top + height })
function sendPage({ composer, buttons }) {
  const all = [composer, ...buttons]
  globalThis.document = {
    querySelectorAll: (selector) => selector === "[data-maxrouter-send]"
      ? all.filter((n) => n.attrs["data-maxrouter-send"])
      : selector === "#c" ? [composer] : buttons
  }
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 800
  globalThis.getComputedStyle = () =>
    ({ display: "block", visibility: "visible", opacity: "1" })
  return {
    evaluate: async (fn, arg) => fn(arg),
    locator: (selector) => ({ selector })
  }
}
const SELECTORS = { composer: "#c", send: "#s" }

describe("H38-3 tier-4 submit must prove it belongs to the composer", () => {
  test("foreign form submit under a tall shared ancestor is never clicked", async () => {
    const main = fakeNode({ tag: "MAIN", rect: rect(0, 0, 1200, 900) })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), parent: main })
    const searchForm = fakeNode({ tag: "FORM", rect: rect(900, 500, 200, 40),
      parent: main })
    // Within the old loose geometry (gapX 300 < 700, gapY 60 < 220)
    // and sharing the main ancestor: previously tier-4 winner.
    const foreign = fakeNode({ tag: "BUTTON", type: "submit",
      label: "Search", rect: rect(900, 500, 80, 40),
      form: searchForm, parent: searchForm })
    const page = sendPage({ composer, buttons: [foreign] })
    await expect(resolveSendControl(page, SELECTORS, { settleMs: 250 }))
      .rejects.toThrow(/send control is missing/)
    expect(foreign.attrs["data-maxrouter-send"]).toBeUndefined()
  })

  test("foreign-region submit at tight geometry is never clicked", async () => {
    const row = fakeNode({ rect: rect(90, 590, 700, 70) })
    const aside = fakeNode({ tag: "ASIDE", rect: rect(610, 590, 120, 70),
      parent: row })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), parent: row })
    const foreign = fakeNode({ tag: "BUTTON", type: "submit",
      rect: rect(610, 605, 40, 40), parent: aside })
    const page = sendPage({ composer, buttons: [foreign] })
    await expect(resolveSendControl(page, SELECTORS, { settleMs: 250 }))
      .rejects.toThrow(/send control is missing/)
  })

  test("unlabeled submit in the composer row still resolves (tier 4)", async () => {
    const row = fakeNode({ rect: rect(90, 590, 620, 70) })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), parent: row })
    const send = fakeNode({ tag: "BUTTON", type: "submit",
      rect: rect(608, 605, 40, 40), parent: row })
    const page = sendPage({ composer, buttons: [send] })
    const resolved = await resolveSendControl(page, SELECTORS,
      { settleMs: 250 })
    expect(resolved.selector).toContain("data-maxrouter-send")
    expect(send.attrs["data-maxrouter-send"]).toBeTruthy()
  })

  test("same-form submit still resolves by form proof (tier 3)", async () => {
    const form = fakeNode({ tag: "FORM", rect: rect(0, 0, 1200, 900) })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), form, parent: form })
    const send = fakeNode({ tag: "BUTTON", type: "submit",
      rect: rect(1000, 100, 40, 40), form, parent: form })
    const page = sendPage({ composer, buttons: [send] })
    const resolved = await resolveSendControl(page, SELECTORS,
      { settleMs: 250 })
    expect(resolved.selector).toContain("data-maxrouter-send")
  })
})

describe("H38-5 captcha dispatch truth and stale challenge", () => {
  test("post-submit captcha is stamped dispatched with do-not-resend guidance", () => {
    const error = captchaError("post-submit")
    expect(error.dispatched).toBe(true)
    expect(error.dispatchAttempted).toBe(true)
    expect(error.notDispatched).toBeUndefined()
    expect(error.innerStage).toBe("gate-challenge")
    expect(error.message).toContain("do not send this turn again")
    expect(error.message).not.toContain("then send again")
    expect(error.nextStep).toContain("do not resend")
  })

  test("pre-dispatch captcha proves not-dispatched and may resend", () => {
    for (const phase of ["preflight", "pre-submit", "dispatch-gate"]) {
      const error = captchaError(phase)
      expect(error.dispatched).toBe(false)
      expect(error.notDispatched).toBe(true)
      expect(error.message).toContain("then send again")
    }
  })

  test("unknown dispatch stamp never invites a resend", () => {
    const error = captchaError()
    expect(error.dispatched).toBeNull()
    expect(error.notDispatched).toBeUndefined()
    expect(error.message).toContain("do not send this turn again")
    expect(error.message).not.toContain("then send again")
  })
})

// sendChat mock: challenge appears after the click; no answer lands.
function challengePage({ challengeAfterSendMs }) {
  // H38-3 fixtures install a fake global document; it must not
  // leak into sendChat's usableVisible anchor proof (a foreign
  // button then reads as the Send anchor and the composer is
  // "far" from it). This fixture models no global DOM.
  delete globalThis.document
  delete globalThis.innerWidth
  delete globalThis.innerHeight
  delete globalThis.getComputedStyle
  const state = { composerValue: "", sent: 0, sentAt: 0 }
  const challengeActive = () =>
    state.sentAt && Date.now() - state.sentAt < challengeAfterSendMs
  // One persistent composer element (H58-3 identity stamp): a
  // fresh object per evaluate models a remount, not a stable tab.
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const SEL = { composer: "#c", send: "#s", newChat: "#n",
    assistant: ".a", busy: "#busy", error: ".err" }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha")
        ? Boolean(challengeActive())
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === SEL.assistant) {
        const locator = { filter: () => locator,
          count: async () => 0,
          nth: () => control({ locator: () => control({
            count: async () => 0 }) }),
          evaluateAll: async (fn, arg) => fn([], arg) }
        return locator
      }
      if (selector === SEL.error) return control({ count: async () => 0 })
      if (selector === SEL.busy) return control({
        evaluateAll: async (fn) => fn(
          state.sentAt && Date.now() - state.sentAt < 300
            ? [{ matches: () => false, getAttribute: () => null,
              parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === SEL.composer) return control({
        fill: async (text) => { state.composerValue = text } })
      if (selector === SEL.send
        || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => {
          state.sent++; state.sentAt = Date.now(); state.composerValue = ""
        } })
      return control()
    }
  }
  return { page, state, SEL }
}

describe("H38-5 stale challenge at bound expiry", () => {
  test("cleared challenge yields dispatched stall, not CAPTCHA resend", async () => {
    const { page, state, SEL } = challengePage(
      { challengeAfterSendMs: 800 })
    const error = await sendChat(page, siteById("gemma"), SEL, {
      prompt: "hello", timeoutMs: 2000, captchaWaitMs: 1000,
      captchaPause: true
    }).then(() => null, (caught) => caught)
    expect(state.sent).toBe(1)
    expect(error?.message).toContain("BROWSER_RESPONSE_TIMEOUT")
    expect(error?.message).not.toContain("CAPTCHA")
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.notDispatched).toBeUndefined()
    expect(error?.stallDetail?.challengeSeen).toBe(true)
  }, 20_000)

  test("challenge still active at expiry is CAPTCHA, stamped dispatched", async () => {
    const { page, state, SEL } = challengePage(
      { challengeAfterSendMs: 60_000 })
    const error = await sendChat(page, siteById("gemma"), SEL, {
      prompt: "hello", timeoutMs: 1500, captchaWaitMs: 1000,
      captchaPause: true
    }).then(() => null, (caught) => caught)
    expect(state.sent).toBe(1)
    expect(error?.message).toContain("BROWSER_CAPTCHA_REQUIRED")
    expect(error?.message).toContain("do not send this turn again")
    expect(error?.dispatched).toBe(true)
    expect(error?.notDispatched).toBeUndefined()
    expect(error?.innerStage).toBe("gate-challenge")
  }, 20_000)
})
