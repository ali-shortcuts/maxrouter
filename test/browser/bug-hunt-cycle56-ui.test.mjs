// Bug hunt cycle 56 regression (ui):
// H55-4 post-submit assertSite login error advised "send the same
// turn again" with no dispatched stamp: loginRequiredError now
// stamps dispatch truth exactly (like captchaError); only proven
// pre-dispatch phases advise resend, post-submit/unknown says
// reconcile, do not resend, innerStage gate-login.
// H55-6 hydration refill overwrote a foreign draft typed during
// the fill-hold window with no guard re-run: the draft guard now
// re-runs immediately before every refill; only empty / exact
// expected / strict-prefix (maxlength) states are refillable,
// foreign drafts are preserved, refusal is notDispatched.
// H55-8 Enter recovery proof went stale (draft/focus/composer
// could change after the snapshot) and a failed press still
// stamped onDispatch: composer focus + exact draft + stamped
// identity are re-proven immediately before Enter, a changed
// draft refuses notDispatched with no press, and a failed press
// is possibly-landed uncertain, never stamped, never
// notDispatched.
// H55-11 aux chat POST spelling/subdomain variants
// (title-generation, generateTitle, titles, feedback.json,
// %74itle, aux subdomain label, ?action=) bypassed the exact
// segment set, counted as the chat turn and vetoed a landed
// answer: aux matching is normalized-token based, while real
// chat POSTs (no aux token) are still observed. Fixture only.
import { describe, expect, test as bunTest } from "bun:test"
import { EventEmitter } from "node:events"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { assertSite, createChatNetworkObserver, chatRefusalVetoesCompletion,
  loginRequiredError, sendChat } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const site = siteById("gemma")
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }

describe("H55-4 login error dispatch truth", () => {
  test("post-submit assertSite: do-not-resend, dispatched, gate-login", () => {
    let error = null
    try {
      assertSite({ url: () => "https://accounts.example.test/login" },
        site, { phase: "post-submit" })
    } catch (caught) { error = caught }
    expect(error?.message).toContain("BROWSER_LOGIN_REQUIRED")
    expect(error?.message).not.toContain("send the same turn again")
    expect(error?.message).toContain("do not send this turn again")
    expect(error?.dispatched).toBe(true)
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.notDispatched).toBeUndefined()
    expect(error?.innerStage).toBe("gate-login")
    expect(error?.nextStep).toContain("do not resend")
    expect(error?.loginPhase).toBe("post-submit")
  })
  test("unphased login error is possibly-dispatched, never resend advice", () => {
    const error = loginRequiredError()
    expect(error.message).not.toContain("send the same turn again")
    expect(error.dispatched).toBeNull()
    expect(error.dispatchAttempted).toBe(true)
    expect(error.notDispatched).toBeUndefined()
    expect(error.innerStage).toBe("gate-login")
  })
  test("proven pre-dispatch phases keep resend advice + notDispatched", () => {
    for (const phase of ["preflight", "pre-submit", "dispatch-gate"]) {
      const error = loginRequiredError(phase)
      expect(error.message).toContain("send the same turn again")
      expect(error.dispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
      expect(error.nextStep).toContain("nothing was dispatched")
    }
    let error = null
    try {
      assertSite({ url: () => "https://accounts.example.test/login" },
        site, { phase: "dispatch-gate" })
    } catch (caught) { error = caught }
    expect(error?.notDispatched).toBe(true)
    expect(() => assertSite(
      { url: () => "https://gemmaai.online/chat" }, site,
      { phase: "post-submit" })).not.toThrow()
  })
})

// Minimal stateful page mock (same shape as send-chat.test.mjs).
function mockPage({ onFill = null, sendClickError = null,
  enterBehavior = "submit", onFocus = null } = {}) {
  const state = { composerValue: "", answers: [], sent: 0,
    submitted: 0, fills: 0, enterPresses: 0, dispatchStamps: 0 }
  const composerNode = {
    isContentEditable: false, readOnly: false, parentElement: null,
    get innerText() { return state.composerValue },
    getBoundingClientRect: () => ({ left: 0, right: 400, top: 0,
      bottom: 50, width: 400, height: 50 }),
    getAttribute: () => null, matches: () => false,
    contains: () => false
  }
  Object.defineProperty(composerNode, "value", {
    get: () => state.composerValue,
    set: (value) => { state.composerValue = value } })
  globalThis.document = { activeElement: composerNode,
    querySelectorAll: () => [] }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {},
      focus: async () => { onFocus?.(state) },
      getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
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
    url: () => "https://gemmaai.online/chat",
    keyboard: { press: async (key) => {
      if (key !== "Enter") return
      state.enterPresses++
      if (enterBehavior === "submit" || enterBehavior === "land-then-throw") {
        state.sent++; state.composerValue = ""; state.answers.push("OK")
      }
      if (enterBehavior === "land-then-throw"
        || enterBehavior === "throw")
        throw new Error("press failed: page navigating")
    } },
    evaluate: async (_fn, arg) =>
      arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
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
        fill: async (text) => {
          state.fills++
          state.composerValue = onFill
            ? onFill(text, state) : text
        } })
      if (selector === SELECTORS.send
        || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async (options) => {
          if (options?.trial) return
          if (sendClickError) throw sendClickError
          state.sent++; state.answers.push("OK")
        } })
      return control()
    }
  }
  return { page, state }
}
const notDeliveredClick = () => {
  const error = new Error("locator.click: Timeout 5000ms exceeded.\n"
    + "Call log:\n  - attempting click action\n"
    + "  - waiting for element to be visible, enabled and stable")
  error.name = "TimeoutError"
  return error
}
const run = (page, state, extra = {}) => sendChat(page, site, SELECTORS, {
  prompt: "hello turn", timeoutMs: 10_000,
  expectedDrafts: ["hello turn"],
  onSubmit: () => { state.submitted++ },
  onDispatch: () => { state.dispatchStamps++ }, ...extra
}).then((text) => ({ text }), (error) => ({ error }))

describe("H55-6 hydration refill draft guard", () => {
  test("foreign draft typed during hold is preserved, never refilled over", async () => {
    const { page, state } = mockPage({ onFill: (text, s) => {
      // User replaces the composer contents during the 300 ms hold.
      setTimeout(() => { s.composerValue = "my foreign draft" }, 50)
      return text
    } })
    const { error } = await run(page, state)
    expect(error?.message)
      .toContain("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(error?.notDispatched).toBe(true)
    expect(error?.innerStage).toBe("composer-draft")
    expect(error?.nextStep).toContain("nothing was edited")
    expect(state.composerValue).toBe("my foreign draft")
    expect(state.fills).toBe(1)
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("edit appended to our prompt during hold is foreign, preserved", async () => {
    const { page, state } = mockPage({ onFill: (text, s) => {
      setTimeout(() => { s.composerValue = `${text} plus my edit` }, 50)
      return text
    } })
    const { error } = await run(page, state)
    expect(error?.message)
      .toContain("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(error?.notDispatched).toBe(true)
    expect(state.composerValue).toBe("hello turn plus my edit")
    expect(state.fills).toBe(1)
    expect(state.sent).toBe(0)
  })
  test("hydration wipe to empty still refills and sends once", async () => {
    const { page, state } = mockPage({
      onFill: (text, s) => (s.fills === 1 ? "" : text) })
    const { text, error } = await run(page, state)
    expect(error).toBeUndefined()
    expect(text).toBe("OK")
    expect(state.fills).toBe(2)
    expect(state.sent).toBe(1)
  })
  test("maxlength prefix still refills bounded, then mismatch precise", async () => {
    const { page, state } = mockPage({
      onFill: (text) => text.slice(0, 4) })
    const { error } = await run(page, state)
    expect(error?.message).toContain("BROWSER_COMPOSER_MISMATCH")
    expect(state.fills).toBe(3)
    expect(state.sent).toBe(0)
  })
})

describe("H55-8 Enter recovery re-proof and press stamp", () => {
  test("draft changed after snapshot: no Enter, notDispatched, preserved", async () => {
    const { page, state } = mockPage({
      sendClickError: notDeliveredClick(),
      // Focus await is where the shared-tab edit lands: after the
      // not-dispatched snapshot, before the press.
      onFocus: (s) => { s.composerValue = "foreign replacement" } })
    const { error } = await run(page, state)
    expect(error?.message)
      .toContain("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(error?.notDispatched).toBe(true)
    expect(error?.innerStage).toBe("send-recovery-trial")
    expect(state.enterPresses).toBe(0)
    expect(state.dispatchStamps).toBe(0)
    expect(state.composerValue).toBe("foreign replacement")
    expect(state.sent).toBe(0)
  })
  test("failed press that may have landed: uncertain, no stamp", async () => {
    const { page, state } = mockPage({
      sendClickError: notDeliveredClick(),
      enterBehavior: "land-then-throw" })
    const { error } = await run(page, state)
    expect(error?.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error?.message).toContain("may already have landed")
    expect(error?.notDispatched).toBeUndefined()
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.innerStage).toBe("send-recovery-trial")
    expect(error?.nextStep).toContain("do not resend")
    expect(state.enterPresses).toBe(1)
    expect(state.dispatchStamps).toBe(0)
  })
  test("failed press with no landing: still uncertain, never notDispatched", async () => {
    const { page, state } = mockPage({
      sendClickError: notDeliveredClick(), enterBehavior: "throw" })
    const { error } = await run(page, state)
    expect(error?.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error?.notDispatched).toBeUndefined()
    expect(state.dispatchStamps).toBe(0)
    expect(state.sent).toBe(0)
  })
  test("proven Enter still dispatches once and stamps once", async () => {
    const { page, state } = mockPage({
      sendClickError: notDeliveredClick() })
    const { text, error } = await run(page, state)
    expect(error).toBeUndefined()
    expect(text).toBe("OK")
    expect(state.enterPresses).toBe(1)
    expect(state.dispatchStamps).toBe(1)
    expect(state.sent).toBe(1)
  })
})

describe("H55-11 aux POST spelling/subdomain variants", () => {
  const req = (url) => ({ method: () => "POST", url: () => url })
  const res = (request, status) => ({ request: () => request,
    url: () => request.url(), status: () => status })
  const auxUrls = [
    "https://gemmaai.online/api/chat/title-generation",
    "https://gemmaai.online/api/chat/generateTitle",
    "https://gemmaai.online/api/chat/titles",
    "https://gemmaai.online/api/chat/feedback.json",
    "https://gemmaai.online/api/chat/%74itle",
    "https://gemmaai.online/api/chat/rename_chat",
    "https://gemmaai.online/api/chat/share-link",
    "https://api.gemmaai.online/api/chat/title-generation",
    "https://title-api.gemmaai.online/api/chat",
    "https://feedback.gemmaai.online/api/chat/completions",
    "https://gemmaai.online/api/chat?action=generate-title",
    "https://gemmaai.online/api/CHAT/Title-Generation"
  ]
  test("aux variants neither count, refuse, nor veto a landed answer", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, site)
    observer.markDispatch()
    for (const url of auxUrls) {
      const request = req(url)
      page.emit("request", request)
      page.emit("response", res(request, 429))
    }
    expect(observer.state).toMatchObject({ requests: 0, posts: 0,
      refusals: 0, failed: 0, inFlight: 0 })
    expect(chatRefusalVetoesCompletion(observer.state)).toBe(false)
    observer.detach()
  })
  test("aux variant in flight does not veto; its ok cancels nothing", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, site)
    observer.markDispatch()
    const chat = req("https://gemmaai.online/api/chat/guest")
    page.emit("request", chat)
    page.emit("response", res(chat, 429))
    const aux = req("https://api.gemmaai.online/api/chat/generateTitle")
    page.emit("request", aux)
    expect(observer.state.inFlight).toBe(0)
    page.emit("response", res(aux, 200))
    expect(observer.state).toMatchObject({ requests: 1, posts: 1,
      ok: 0, refusalsSinceOk: 1, inFlight: 0 })
    observer.detach()
  })
  test("real chat POSTs are still observed, incl. spelling variants", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, site)
    observer.markDispatch()
    for (const url of [
      "https://gemmaai.online/api/chat/guest",
      "https://api.gemmaai.online/v1/chat/completions",
      "https://gemmaai.online/api/Chat",
      "https://gemmaai.online/api/chat-completions",
      "https://gemmaai.online/api/conversation/generate",
      // Substring lookalikes carry no aux token.
      "https://gemmaai.online/api/chat/untitled",
      "https://gemmaai.online/api/chat/entitled"
    ]) {
      const request = req(url)
      page.emit("request", request)
      page.emit("response", res(request, 200))
    }
    expect(observer.state).toMatchObject({ requests: 7, posts: 7,
      ok: 7, refusals: 0, inFlight: 0 })
    observer.detach()
  })
})
