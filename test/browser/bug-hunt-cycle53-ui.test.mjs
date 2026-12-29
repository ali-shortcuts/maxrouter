// Bug hunt cycle 53 regression (ui/content/sites):
// H52-2 fresh-turn serve evidence was not dispatch-bound: a
// static prompt echo first seen beside the already-landed
// candidate (foreign thread's own bubble + answer, composer
// replaced) served alone in ui.mjs and extension/content.js,
// and a static empty foreign composer at the pinned URL earned
// ui evidence through the locator re-resolving to it. Serving
// now requires temporal echo (bubble observed landing while
// the count is still baseline), static echo beside the exact
// stamped/held composer element, or busy/clear/growth sampled
// beside that element; otherwise dispatched
// BROWSER_CONVERSATION_CONFLICT / conflict-thread-unproven,
// do-not-resend.
// H52-7 the generated selectorMap had no duplicate/alias check:
// modelTrigger could be the Send button, composer could be
// send, and slots could alias the reviewed G4F provider/model
// elements. Distinct controls must name distinct elements
// (exact, list-branch, id spelling/pattern, identity attribute)
// at inner stage selector-map.
// H52-10 resolveSendControl near() treated a shared tall
// ancestor (main) as nearness, so a foreign enabled Send
// outranked the real disabled Send beside the composer. Scope
// proof now ranks same-form / composer-row / tight geometry
// over loose geometry; ancestor-only is not near, and enabled
// bypass of a scope-proven disabled Send needs scope proof.
// H52-11 composer ranking was skipped when Send was
// unrendered, so a larger feedback/search decoy won by area
// and received the prompt. Label-kind identity ranking now
// runs without the Send anchor and a decoy-labelled editable
// is never the composer.
// H52-13 picker window evaluateAll was unbounded/abort-blind;
// H52-14 exactModelOption sequential 2s/row reads had no
// overall deadline. Both now share bounded, abort-aware
// deadlines with exact stages. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { collectPickerRows, exactModelOption, resolveSendControl,
  sendChat, usableVisible }
  from "../../src/browser/ui.mjs"
import { selectorMap, siteById } from "../../src/browser/sites.mjs"

describe("H52-7 generated selectorMap refuses duplicate/aliased controls", () => {
  const g4f = siteById("g4f")
  const duck = siteById("duckai")
  test("modelTrigger = Send button refuses, naming both slots", () => {
    let error = null
    try {
      selectorMap(duck, {
        modelTrigger: 'button[aria-label="Send"]',
        modelOptions: '[role="menuitemradio"]',
        modelIdAttribute: "data-testid" })
    } catch (caught) { error = caught }
    expect(error?.message).toContain("INVALID_SELECTORS")
    expect(error?.message).toContain("send")
    expect(error?.message).toContain("modelTrigger")
    expect(error?.innerStage).toBe("selector-map")
    expect(error?.nextStep).toContain("distinct reviewed")
  })
  test("composer = send, newChat = send, options = trigger refuse", () => {
    expect(() => selectorMap(g4f, { composer: "#sendButton" }))
      .toThrow(/composer and send/)
    expect(() => selectorMap(g4f, {
      newChat: 'button[aria-label="Start a new conversation"]',
      send: 'button[aria-label="Start a new conversation"]' }))
      .toThrow(/send and newChat/)
    expect(() => selectorMap(duck, {
      modelTrigger: "#picker", modelOptions: "#picker",
      modelIdAttribute: "text" })).toThrow(/modelTrigger and modelOptions/)
  })
  test("alias spellings refuse: id form, list branch, identity attribute", () => {
    expect(() => selectorMap(g4f, { composer: "textarea#sendButton" }))
      .toThrow(/composer and send/)
    expect(() => selectorMap(g4f, {
      busy: ".stop, #sendButton" })).toThrow(/send and busy/)
    expect(() => selectorMap(duck, {
      modelTrigger: '[aria-label="Send"]',
      modelOptions: '[role="menuitemradio"]',
      modelIdAttribute: "data-testid" }))
      .toThrow(/send and modelTrigger/)
    expect(() => selectorMap(g4f, { composer: '[id^="send"]' }))
      .toThrow(/composer and send/)
  })
  test("G4F provider/model elements cannot be claimed by other slots", () => {
    expect(() => selectorMap(g4f, { send: "#provider" }))
      .toThrow(/send and providerSelect/)
    // Overriding providerSelect away does not free #provider.
    expect(() => selectorMap(g4f, {
      providerSelect: "#other-provider", send: "#provider" }))
      .toThrow(/send and providerSelect/)
    expect(() => selectorMap(g4f, {
      modelTrigger: "#model", modelOptions: ".option",
      modelIdAttribute: "text" })).toThrow(/modelTrigger and modelSelect/)
    expect(() => selectorMap(g4f, { composer: "#model" }))
      .toThrow(/composer and modelSelect/)
  })
  test("reviewed maps and distinct custom maps still pass", () => {
    for (const id of ["duckai", "g4f", "t3-chat", "gemma"])
      expect(() => selectorMap(siteById(id))).not.toThrow()
    expect(selectorMap(g4f, { modelSelect: "#model" }).modelSelect)
      .toBe("#model")
    expect(selectorMap(duck, {
      modelTrigger: "#picker", modelOptions: ".option",
      modelIdAttribute: "text" }).modelTrigger).toBe("#picker")
  })
})

// ---- fake DOM for usableVisible / resolveSendControl ----
function fakeNode({ id = null, tag = "DIV", type = null, label = null,
  rect, form = null, parent = null, disabled = false }) {
  const node = {
    tagName: tag, type, form, parentElement: parent, attrs: {},
    readOnly: false, isContentEditable: false,
    getBoundingClientRect: () => rect,
    getAttribute: (name) => name === "aria-label" ? label
      : node.attrs[name] ?? null,
    setAttribute: (name, value) => { node.attrs[name] = value },
    removeAttribute: (name) => { delete node.attrs[name] },
    matches: (selector) => selector === ":disabled" ? disabled
      : selector.startsWith("#") ? id === selector.slice(1) : false,
    contains: (other) => {
      for (let n = other; n; n = n.parentElement)
        if (n === node) return true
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
function installGlobals(all, composer) {
  globalThis.document = {
    querySelectorAll: (selector) => selector === "[data-maxrouter-send]"
      ? all.filter((n) => n.attrs["data-maxrouter-send"])
      : selector === "#c" ? [composer] : all
  }
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 800
  globalThis.getComputedStyle = () =>
    ({ display: "block", visibility: "visible", opacity: "1" })
}

describe("H52-11 composer identity ranking without a Send anchor", () => {
  const composerPage = (nodes) => {
    // Send unrendered: the anchor scan finds nothing.
    globalThis.document = { querySelectorAll: () => [] }
    globalThis.innerWidth = 1280
    globalThis.innerHeight = 800
    globalThis.getComputedStyle = () =>
      ({ display: "block", visibility: "visible", opacity: "1" })
    const locators = nodes.map((node) => ({
      node, filter: () => locators[0],
      evaluate: async (fn, arg) => fn(node, arg)
    }))
    const target = {
      filter: () => target,
      count: async () => nodes.length,
      nth: (index) => locators[index],
      evaluate: async (fn, arg) => fn(nodes[0], arg)
    }
    locators.forEach((locator) => { locator.filter = () => locator })
    return { page: { locator: () => target }, locators, target }
  }
  const opts = { stage: "composer", settleMs: 300, editable: true,
    nearSelector: "#send", requireNear: true }
  test("larger feedback decoy loses to the smaller real composer", async () => {
    const decoy = fakeNode({ tag: "TEXTAREA", label: "Feedback",
      rect: rect(0, 0, 700, 200) })
    const real = fakeNode({ tag: "TEXTAREA", label: "Ask Gemma AI",
      rect: rect(0, 300, 400, 50) })
    const { page, locators } = composerPage([decoy, real])
    expect(await usableVisible(page, "textarea", opts))
      .toBe(locators[1])
  })
  test("larger search decoy loses to a neutral composer", async () => {
    const decoy = fakeNode({ tag: "TEXTAREA", label: "Search chats",
      rect: rect(0, 0, 700, 200) })
    const real = fakeNode({ tag: "TEXTAREA", label: null,
      rect: rect(0, 300, 400, 50) })
    const { page, locators } = composerPage([decoy, real])
    expect(await usableVisible(page, "textarea", opts))
      .toBe(locators[1])
  })
  test("lone decoy-labelled editable is never the composer", async () => {
    const decoy = fakeNode({ tag: "TEXTAREA", label: "Feedback",
      rect: rect(0, 0, 700, 200) })
    const { page } = composerPage([decoy])
    await expect(usableVisible(page, "textarea", opts))
      .rejects.toThrow(/BROWSER_LAYOUT_CHANGED/)
  })
  test("lone neutral composer still stands while Send unrendered", async () => {
    const real = fakeNode({ tag: "TEXTAREA", label: "Ask anything",
      rect: rect(0, 300, 400, 50) })
    const { page, target } = composerPage([real])
    expect(await usableVisible(page, "textarea", opts)).toBe(target)
  })
})

describe("H52-10 foreign enabled Send cannot bypass the real disabled Send", () => {
  const SELECTORS = { composer: "#c", send: "#s" }
  const sendPage = ({ composer, buttons }) => {
    installGlobals([composer, ...buttons], composer)
    return { evaluate: async (fn, arg) => fn(arg),
      locator: (selector) => ({ selector }) }
  }
  test("foreign enabled Send in main (loose geometry) loses to disabled row Send", async () => {
    const main = fakeNode({ tag: "MAIN", rect: rect(0, 0, 1200, 900) })
    const row = fakeNode({ rect: rect(90, 590, 620, 70), parent: main })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), parent: row })
    const real = fakeNode({ id: "s", tag: "BUTTON", label: "Send",
      rect: rect(608, 605, 40, 40), parent: row, disabled: true })
    // Enabled, labelled Send, sharing only main + loose geometry.
    const foreign = fakeNode({ tag: "BUTTON", label: "Send",
      rect: rect(900, 500, 80, 40), parent: main })
    const page = sendPage({ composer, buttons: [real, foreign] })
    const resolved = await resolveSendControl(page, SELECTORS,
      { settleMs: 250 })
    expect(resolved.selector)
      .toBe(`[data-maxrouter-send="${real.attrs["data-maxrouter-send"]}"]`)
  })
  test("ancestor-only foreign Send is not near at all", async () => {
    const main = fakeNode({ tag: "MAIN", rect: rect(0, 0, 1200, 900) })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), parent: main })
    const foreign = fakeNode({ tag: "BUTTON", label: "Send",
      rect: rect(1000, 50, 80, 40), parent: main })
    const page = sendPage({ composer, buttons: [foreign] })
    await expect(resolveSendControl(page, SELECTORS, { settleMs: 250 }))
      .rejects.toThrow(/send control is missing/)
    expect(foreign.attrs["data-maxrouter-send"]).toBeUndefined()
  })
  test("drift-labelled enabled Ask beside the composer still bypasses a disabled clone", async () => {
    const row = fakeNode({ rect: rect(90, 590, 700, 70) })
    const composer = fakeNode({ id: "c", tag: "TEXTAREA",
      rect: rect(100, 600, 500, 50), parent: row })
    const clone = fakeNode({ id: "s", tag: "BUTTON", label: "Send",
      rect: rect(608, 605, 40, 40), parent: row, disabled: true })
    const ask = fakeNode({ tag: "BUTTON", type: "submit", label: "Ask",
      rect: rect(656, 605, 40, 40), parent: row })
    const page = sendPage({ composer, buttons: [clone, ask] })
    const resolved = await resolveSendControl(page, SELECTORS,
      { settleMs: 250 })
    expect(resolved.selector)
      .toBe(`[data-maxrouter-send="${ask.attrs["data-maxrouter-send"]}"]`)
  })
})

// ---- ui sendChat fake surface (cycle 47 shape, identity live) ----
const UI_SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
const PROMPT = "please explain quasars simply"
function uiPage({ onSend = null } = {}) {
  // Reset the fake-DOM globals earlier describes installed: the
  // composer candidate scan must not see their anchors.
  globalThis.document = { querySelectorAll: () => [] }
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 800
  globalThis.getComputedStyle = () =>
    ({ display: "block", visibility: "visible", opacity: "1" })
  const state = { composerValue: "", answers: [], sent: 0,
    submitted: 0, url: "https://gemmaai.online/chat",
    echo: { exact: 0, body: 0 }, busyUntil: 0, answerAt: 0,
    pendingAnswer: null }
  const node = () => {
    const el = { isContentEditable: false, innerText: "",
      readOnly: false, parentElement: null,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0,
        bottom: 20, width: 100, height: 20 }),
      getAttribute: () => null, matches: () => false }
    Object.defineProperty(el, "value", {
      get: () => state.composerValue,
      set: (value) => { state.composerValue = value } })
    return el
  }
  state.composerNode = node()
  state.newNode = node
  const visibleAnswers = () =>
    state.pendingAnswer && Date.now() >= state.answerAt
      ? [state.pendingAnswer] : state.answers
  const control = (extra = {}) => {
    const locator = { filter: () => locator,
      count: async () => 1, isEditable: async () => true,
      isEnabled: async () => true, click: async () => {},
      focus: async () => {}, getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) =>
        fn.toString().includes("activeElement")
          ? true : fn(state.composerNode, arg),
      evaluateAll: async (fn) => fn([]), ...extra }
    return locator
  }
  const answersLocator = () => {
    const locator = { filter: () => locator,
      count: async () => visibleAnswers().length,
      nth: (index) => control({
        innerText: async () => visibleAnswers()[index],
        locator: () => control({ count: async () => 1 }) }),
      evaluateAll: async (fn) =>
        fn(visibleAnswers().map((text) => ({ innerText: text }))) }
    return locator
  }
  const page = {
    url: () => state.url,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.maxrouterPromptEcho
          ? state.echo
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, scope: 2, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha"))
        return control({ count: async () => 0 })
      if (selector === UI_SELECTORS.assistant) return answersLocator()
      if (selector === UI_SELECTORS.error)
        return control({ count: async () => 0 })
      if (selector === UI_SELECTORS.busy)
        return control({ evaluateAll: async (fn) => fn(
          Date.now() < state.busyUntil
            ? [{ matches: () => false, getAttribute: () => null,
                parentElement: null, getRootNode: () => ({}) }]
            : []) })
      if (selector === UI_SELECTORS.composer)
        return control({ fill: async (text) => {
          state.composerValue = text } })
      if (selector === UI_SELECTORS.send
        || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async (options) => {
          if (options?.trial) return
          state.sent++
          if (onSend) onSend(state)
          else { state.composerValue = ""; state.answers.push("OK") }
        } })
      return control()
    }
  }
  return { page, state }
}
const uiSend = (page, state) => sendChat(page, siteById("gemma"),
  UI_SELECTORS, { prompt: PROMPT, timeoutMs: 15_000,
    onSubmit: () => { state.submitted++ } })
const rejects = async (promise) =>
  promise.then(() => null, (error) => error)

describe("H52-2 ui fresh-turn evidence must be dispatch-bound", () => {
  test("static echo + foreign answer, composer replaced, url moved: conflict, never served", async () => {
    const { page, state } = uiPage({ onSend: (s) => {
      s.answers.push("foreign thread answer")
      s.composerValue = ""
      s.composerNode = s.newNode()
      s.url = "https://gemmaai.online/chat/foreign"
      s.echo = { exact: 1, body: 1 }
    } })
    const error = await rejects(uiSend(page, state))
    expect(error?.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-thread-unproven")
    expect(error?.notDispatched).not.toBe(true)
    expect(error?.message).toMatch(/do not resend/i)
    expect(error?.nextStep).toMatch(/do not resend/i)
    expect(state.sent).toBe(1)
  }, 30000)
  test("static empty foreign composer at the pinned url earns nothing: conflict", async () => {
    const { page, state } = uiPage({ onSend: (s) => {
      s.answers.push("foreign same-url answer")
      s.composerValue = ""
      s.composerNode = s.newNode()
      // URL pinned (same-URL SPA switch), no echo, no busy.
    } })
    const error = await rejects(uiSend(page, state))
    expect(error?.innerStage).toBe("conflict-thread-unproven")
    expect(error?.notDispatched).not.toBe(true)
    expect(state.sent).toBe(1)
  }, 30000)
  test("temporal echo (bubble before answer) carries a remount: returns", async () => {
    const { page, state } = uiPage({ onSend: (s) => {
      s.composerValue = ""
      s.composerNode = s.newNode()
      s.url = "https://gemmaai.online/chat/ours"
      s.echo = { exact: 1, body: 1 }
      s.pendingAnswer = "echo-bound answer"
      s.answerAt = Date.now() + 600
    } })
    expect(await uiSend(page, state)).toBe("echo-bound answer")
    expect(state.sent).toBe(1)
  }, 30000)
  test("healthy clear beside the stamped composer still returns", async () => {
    const { page, state } = uiPage()
    expect(await uiSend(page, state)).toBe("OK")
    expect(state.sent).toBe(1)
  }, 30000)
})

// ---- extension content.js twin ----
const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")

// ---- minimal DOM shim (only what content.js touches) ----
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.style = {}
    this.value = attrs.value ?? ""
    this.disabled = false
    this.readOnly = false
    this.isContentEditable = false
    this.hidden = false
    this.scrollTop = 0
    this.scrollHeight = 0
    this.clientHeight = 0
    this.onclick = null
    this.listeners = new Map()
    this.ownText = text
    this.ownerDocument = null
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  hasAttribute(name) { return this.attrs.has(name) }
  removeAttribute(name) { this.attrs.delete(name) }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this
      node.ownerDocument ??= this.ownerDocument
      this.children.push(node)
    }
    return this
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  get textContent() {
    return this.ownText
      + this.children.map((c) => c.textContent).join("")
  }
  set textContent(value) { this.ownText = String(value); this.children = [] }
  get innerText() { return this.textContent }
  contains(el) {
    for (let node = el; node; node = node.parentElement)
      if (node === this) return true
    return false
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement)
      if (matchesSelector(node, selector)) return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  dispatchEvent(event) {
    event.target ??= this
    for (let node = this; node; node = node.parentElement)
      for (const fn of node.listeners?.get(event.type) ?? []) fn(event)
    if (event.bubbles && this.ownerDocument)
      for (const fn of this.ownerDocument.listeners.get(event.type) ?? [])
        fn(event)
    return true
  }
  click() { this.onclick?.() }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 }
  }
}
function matchesSimple(el, simple) {
  const tag = simple.match(/^[a-zA-Z][\w-]*/)?.[0]
  if (tag && el.tagName !== tag.toUpperCase()) return false
  for (const cls of simple.matchAll(/\.([\w-]+)/g))
    if (!(el.getAttribute("class") ?? "").split(/\s+/).includes(cls[1]))
      return false
  for (const attr of simple.matchAll(
    /\[([\w-]+)(?:([*^$]?=)'([^']*)')?\]/g)) {
    const value = el.getAttribute(attr[1])
    if (value === null) return false
    if (attr[2] === "=" && value !== attr[3]) return false
    if (attr[2] === "*=" && !value.includes(attr[3])) return false
  }
  return true
}
function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false
  return selector.split(",").some((part) => {
    const parts = part.trim().match(/(?:[^\s'"]|'[^']*'|"[^"]*")+/g) ?? []
    if (!matchesSimple(el, parts.at(-1))) return false
    let node = el.parentElement
    for (let i = parts.length - 2; i >= 0; i--) {
      while (node && !matchesSimple(node, parts[i]))
        node = node.parentElement
      if (!node) return false
      node = node.parentElement
    }
    return true
  })
}

function loadPage(origin, build) {
  const body = new El("body")
  const document = {
    body,
    title: "Fixture",
    readyState: "complete",
    activeElement: body,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    },
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    getElementById: (id) =>
      body.querySelectorAll("*").find((el) => el.getAttribute("id") === id)
      ?? null
  }
  body.ownerDocument = document
  const location = { origin, pathname: "/", href: `${origin}/` }
  const state = build(body, document, location)
  for (const el of [body, ...body.querySelectorAll("*")])
    el.ownerDocument ??= document
  let listener = null
  const context = vm.createContext({
    document,
    location,
    chrome: { runtime: {
      onMessage: { addListener: (fn) => { listener = fn } },
      getManifest: () => ({ version: "0.8" })
    } },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: "visible", opacity: "", position: "static"
    }),
    Event: class { constructor(type, init = {}) {
      this.type = type; this.bubbles = init.bubbles === true } },
    KeyboardEvent: class { constructor(type, init = {}) {
      this.type = type; this.key = init.key; this.bubbles = true } },
    InputEvent: class { constructor(type, init = {}) {
      this.type = type; this.bubbles = true; this.data = init.data } },
    setTimeout, clearTimeout, console, URL
  })
  context.globalThis = context
  vm.runInContext(contentJs, context)
  const op = (message) => new Promise((resolve) => {
    const keep = listener(message, {}, resolve)
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" })
  })
  return { op, state, document, body, location }
}

// Duck surface with an empty baseline. answerMode "append" lands
// our answer after answerDelayMs; "none" lands nothing (the
// onSend hook stages whatever the scenario needs: a foreign
// thread switch replaces the composer element, a genuine
// remount keeps our prompt echo visible).
function duckSurface({ onSend = null, answerMode = "append",
  answerDelayMs = 50 } = {}) {
  return (body, document, location) => {
    const state = { sends: 0, location, body, document }
    const trigger = new El("button",
      { "data-testid": "model-picker-button", "aria-expanded": "false" },
      "Model X")
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    const setMenu = (open) => {
      menu.style.display = open ? "block" : "none"
      trigger.setAttribute("aria-expanded", String(open))
    }
    trigger.onclick = () => setMenu(menu.style.display === "none")
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenu(false)
    })
    const row = new El("button",
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": "true" }, "Model X")
    row.onclick = () => setMenu(false)
    menu.append(row)
    const answers = new El("div", { id: "answers" })
    const leaves = []
    const appendAnswer = (text) => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" }, text)
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      leaves.push(leaf)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    state.appendAnswer = appendAnswer
    state.replaceAnswer = (index, text) => { leaves[index].ownText = text }
    state.appendUserBubble = (text) => {
      const bubble = new El("div", { class: "user-bubble" }, text)
      bubble.ownerDocument = document
      body.append(bubble)
    }
    state.appendUserBubbleParts = (parts) => {
      const bubble = new El("div", { class: "user-bubble" })
      for (const part of parts) bubble.append(new El("p", {}, part))
      bubble.ownerDocument = document
      for (const el of bubble.querySelectorAll("*"))
        el.ownerDocument = document
      body.append(bubble)
    }
    // A history-sidebar entry / hidden leaf carrying text.
    state.appendChromeLeaf = (text, wrapTag = "aside",
      wrapAttrs = {}) => {
      const wrap = new El(wrapTag, wrapAttrs)
      const leaf = new El("div", {}, text)
      wrap.append(leaf)
      wrap.ownerDocument = document
      leaf.ownerDocument = document
      body.append(wrap)
      return wrap
    }
    // An answer whose body is several leaf parts (e.g. a leaf
    // quoting the prompt exactly, plus other answer text).
    state.appendAnswerParts = (parts) => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" })
      for (const part of parts) leaf.append(new El("div", {}, part))
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      leaves.push(leaf)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    // A thread switch / remount: the filled composer element is
    // gone and a fresh empty composer stands in its place.
    state.replaceComposer = () => {
      state.composer.remove()
      const fresh = new El("textarea", { name: "user-prompt" })
      fresh.ownerDocument = document
      body.append(fresh)
      state.composer = fresh
    }
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    composer.addEventListener("input", () => {
      let send = slot.children[0]
      if (composer.value && !send) {
        send = new El("button", { "aria-label": "Ask" }, "Ask")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.sends++
          const prompt = composer.value
          composer.value = ""
          send.remove()
          onSend?.(state, prompt)
          if (answerMode === "append")
            setTimeout(() => appendAnswer(`Answer to: ${prompt}`),
              answerDelayMs)
        }
      }
      if (!composer.value && send) send.remove()
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  }
}

const duckChat = (page, prompt = PROMPT) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt, timeoutMs: 20000 })
const conflictDispatched = { ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
  errorStage: "conflict-thread-unproven" }

describe("H52-2 content fresh-turn evidence must be dispatch-bound", () => {
  test("static echo + foreign answer, composer replaced: conflict, never served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        // Foreign thread already carrying a bubble for the same
        // prompt beside its completed answer: both appear in
        // one jump, no temporal transition was ever sampled.
        state.replaceComposer()
        state.appendUserBubble(prompt)
        state.appendAnswer("FOREIGN ANSWER BODY")
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)
  test("temporal echo (bubble before answer) carries a remount: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.replaceComposer()
        state.appendUserBubble(prompt)
        setTimeout(() => state.appendAnswer(
          "Quasars are bright galactic cores."), 400)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
  test("static empty foreign composer + answer, no echo: conflict", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        state.replaceComposer()
        state.appendAnswer("FOREIGN ANSWER BODY")
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H52-13/H52-14 picker reads are bounded and abort-aware", () => {
  const PICKER = { modelOptions: ".opt", modelIdAttribute: "data-model",
    composer: "#c", modelTrigger: "#t" }
  test("hanging picker window read expires at the collection bound", async () => {
    const options = { filter: () => options,
      evaluateAll: () => new Promise(() => {}) }
    const page = { locator: () => options }
    const started = Date.now()
    const error = await collectPickerRows(page, PICKER,
      { maxMs: 300, settleMs: 1, stabilityMs: 1 })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error?.innerStage).toBe("picker-discover")
    expect(error?.nextStep).toContain("nothing was dispatched")
    expect(Date.now() - started).toBeLessThan(3_000)
  }, 30000)
  test("abort during a hanging picker window read is exact not-dispatched", async () => {
    const options = { filter: () => options,
      evaluateAll: () => new Promise(() => {}) }
    const page = { locator: () => options }
    const controller = new AbortController()
    const started = Date.now()
    const pending = collectPickerRows(page, PICKER,
      { signal: controller.signal, settleMs: 1, stabilityMs: 1 })
    setTimeout(() => controller.abort(), 50)
    const error = await pending.then(() => null, (caught) => caught)
    expect(error?.name).toBe("AbortError")
    expect(error?.innerStage).toBe("picker-discover")
    expect(error?.notDispatched).toBe(true)
    expect(Date.now() - started).toBeLessThan(3_000)
  }, 30000)
  test("exactModelOption overall deadline bounds sequential slow rows", async () => {
    const row = { innerText: () => new Promise(() => {}),
      getAttribute: () => new Promise(() => {}) }
    const options = { count: async () => 50, nth: () => row }
    const started = Date.now()
    const error = await exactModelOption(options,
      { modelIdAttribute: "data-model" }, { value: "wanted" },
      null, { timeoutMs: 300 })
      .then(() => null, (caught) => caught)
    // Per-row read is capped by the remaining overall bound; the
    // row timeout surfaces as the exact model-option-read stage
    // instead of 50 sequential 2s reads.
    expect(error?.message).toContain("BROWSER_UI_TIMEOUT")
    expect(error?.innerStage).toBe("model-option-read")
    expect(Date.now() - started).toBeLessThan(3_000)
  }, 30000)
  test("exactModelOption abort between rows is exact not-dispatched", async () => {
    const controller = new AbortController()
    let reads = 0
    const row = { getAttribute: async () => {
      if (++reads === 2) controller.abort()
      return "other"
    } }
    const options = { count: async () => 50, nth: () => row }
    const error = await exactModelOption(options,
      { modelIdAttribute: "data-model" }, { value: "wanted" },
      null, { signal: controller.signal, timeoutMs: 10_000 })
      .then(() => null, (caught) => caught)
    expect(error?.name).toBe("AbortError")
    expect(error?.innerStage).toBe("model-option-read")
    expect(error?.notDispatched).toBe(true)
    expect(reads).toBeLessThan(50)
  }, 30000)
  test("exactModelOption batches attribute identity reads in one evaluateAll", async () => {
    // CI round 3: sequential per-row getAttribute round-trips,
    // paid twice per selection (open + verify reopen), burned
    // host per-probe timeouts before dispatch under load. The
    // batch reads the same attribute on the same rows in one
    // in-page pass; per-row locator reads must not happen.
    let rowReads = 0, batches = 0
    const values = ["a", "wanted", "b"]
    const rows = values.map((value) => ({
      getAttribute: async () => { rowReads++; return value },
      evaluate: async () => true,
      isEnabled: async () => true
    }))
    const options = {
      count: async () => rows.length,
      nth: (i) => rows[i],
      evaluateAll: async (fn, attribute) => {
        batches++
        return fn(values.map((value) => ({
          getAttribute: (name) =>
            name === attribute ? value : null
        })), attribute)
      }
    }
    const match = await exactModelOption(options,
      { modelIdAttribute: "data-model" }, { value: "wanted" },
      null, { timeoutMs: 10_000 })
    expect(match).toBe(rows[1])
    expect(batches).toBe(1)
    expect(rowReads).toBe(0)
    // A duplicate identity in the batch still fails closed.
    values[2] = "wanted"
    const error = await exactModelOption(options,
      { modelIdAttribute: "data-model" }, { value: "wanted" },
      null, { timeoutMs: 10_000 })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_MODEL_UNAVAILABLE")
  }, 30000)
})
