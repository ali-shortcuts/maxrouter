// Bug hunt cycle 86 regressions (H85-3, H85-4):
// H85-3 DeepSeek busy was animation-only, so a generation with
// no animating dots/spinner read idle and the unnamed rightmost
// Stop (or a voice/mic icon that never swapped to Send) was
// proven Send by position alone and clicked. Stop/voice icon
// identity (class/id/data/title tokens, SVG title, lone square
// rect glyph) now refuses the send proof with its exact stage,
// busy also reads named Stop / aria-busy / progressbar /
// Generating-Thinking status proof, and no dispatch candidate
// is offered while busy.
// H85-4 a Send inside an ancestor aria-disabled/inert/
// aria-hidden subtree read enabled from its own attributes in
// ui.mjs resolveSendControl and arena-driver disabledOf, and
// was clicked. Both now walk ancestors (nearest explicit
// aria-disabled decides; inert/aria-hidden have no override),
// and the ui send-enabled gate re-proves it at dispatch.
// Synthetic fixture DOM only; no website traffic, no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { resolveSendControl } from "../../src/browser/ui.mjs"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")

// ---- minimal DOM shim (only what the code under test touches) ----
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
    this.rect = { width: 0, height: 0, left: 0, right: 0,
      top: 0, bottom: 0 }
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
    return true
  }
  click() { this.onclick?.() }
  get childNodes() { return [...(this.ownText
      ? [{ nodeType: 3, textContent: this.ownText }] : []),
      ...this.children] }
  cloneNode(deep) {
    const copy = new El(this.tagName, Object.fromEntries(this.attrs),
      this.ownText)
    copy.style = { ...this.style }
    copy.value = this.value
    copy.ownerDocument = this.ownerDocument
    if (deep) for (const child of this.children)
      copy.append(child.cloneNode(true))
    return copy
  }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() { return this.rect }
  matches(selector) {
    if (selector === ":disabled") return this.disabled
    return matchesSelector(this, selector)
  }
}
function matchesSimple(el, simple) {
  if (simple === "*") return true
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
const computed = (el) => ({
  display: el.style?.display ?? "block",
  visibility: "visible", opacity: "1", position: "static",
  color: "", backgroundColor: "", borderColor: "",
  borderTopColor: "", outlineColor: "", boxShadow: "",
  fill: "", stroke: "", animationName: "none", cursor: "",
  pointerEvents: "auto", overflow: "visible",
  overflowX: "visible", overflowY: "visible",
  ...(el.style ?? {})
})

// ---- DeepSeek content surface ----
function deepseekPage({ rightmost = {}, rightmostChild = null,
  extra = null, composerAttrs = {} } = {}) {
  const body = new El("body")
  const document = {
    body, title: "Fixture", readyState: "complete",
    activeElement: body, listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    },
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    getElementById: (id) =>
      body.querySelectorAll("*").find((el) =>
        el.getAttribute("id") === id) ?? null
  }
  body.ownerDocument = document
  const location = { origin: "https://chat.deepseek.com",
    pathname: "/", href: "https://chat.deepseek.com/" }
  const state = { clicks: 0 }
  const composer = new El("textarea",
    { placeholder: "Message DeepSeek", ...composerAttrs })
  const toggle = (label, on) => {
    const el = new El("button", {}, label)
    el.style = { color: on ? "rgb(0, 0, 255)" : "rgb(0, 0, 0)" }
    return el
  }
  const attach = new El("button", { "aria-label": "Attach" })
  const send = new El("button", rightmost)
  if (rightmostChild) send.append(rightmostChild)
  send.onclick = () => { state.clicks++ }
  const answers = new El("div")
  const wrap = new El("div")
  wrap.append(new El("p", {}, "First answer."),
    new El("button", {}, "Read aloud"),
    new El("button", {}, "Usage cost 0"))
  answers.append(wrap)
  body.append(answers, composer, toggle("DeepThink", false),
    toggle("Search", true), attach, send)
  if (extra) body.append(extra)
  for (const el of [body, ...body.querySelectorAll("*")])
    el.ownerDocument ??= document
  let listener = null
  const context = vm.createContext({
    document, location,
    chrome: { runtime: {
      onMessage: { addListener: (fn) => { listener = fn } },
      getManifest: () => ({ version: "0.8" })
    } },
    getComputedStyle: computed,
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
  return { op, state }
}
const discover = (page) => page.op({ type: "maxrouter-op",
  op: "discover-models", siteId: "deepseek", timeoutMs: 10000 })

describe("H85-3 DeepSeek unnamed Stop/voice is never Send", () => {
  test("unnamed Stop-class rightmost icon: busy refusal, zero clicks", async () => {
    const page = deepseekPage({ rightmost: { class: "stop-icon" } })
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CONVERSATION_BUSY")
    expect(res.errorStage).toBe("deepseek-busy")
    expect(res.dispatched).toBe(false)
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("lone square-rect glyph rightmost: busy refusal, zero clicks", async () => {
    const svg = new El("svg")
    svg.append(new El("rect", { width: "12", height: "12" }))
    const page = deepseekPage({ rightmostChild: svg })
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CONVERSATION_BUSY")
    expect(res.errorStage).toBe("deepseek-busy")
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("unnamed voice rightmost icon: deepseek-send-voice, zero clicks", async () => {
    const page = deepseekPage(
      { rightmost: { "data-testid": "voice-input" } })
    const res = await discover(page)
    expect(res).toEqual({ ok: false, error: "BROWSER_LAYOUT_CHANGED",
      dispatched: false, errorStage: "deepseek-send-voice" })
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("named Stop beside a proven Send, nothing animating: busy", async () => {
    const stop = new El("button", { "aria-label": "Stop generating" })
    const page = deepseekPage({ extra: stop })
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CONVERSATION_BUSY")
    expect(res.errorStage).toBe("deepseek-busy")
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("aria-busy composer surface, nothing animating: busy", async () => {
    const page = deepseekPage(
      { composerAttrs: { "aria-busy": "true" } })
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CONVERSATION_BUSY")
    expect(res.errorStage).toBe("deepseek-busy")
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("Generating status leaf, nothing animating: busy", async () => {
    const status = new El("div", { role: "status" }, "Generating...")
    const page = deepseekPage({ extra: status })
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CONVERSATION_BUSY")
    expect(res.errorStage).toBe("deepseek-busy")
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("evidenced unnamed pair still discovers (no identity token)", async () => {
    const page = deepseekPage()
    const res = await discover(page)
    expect(res.ok).toBe(true)
    expect(res.models).toHaveLength(4)
    expect(page.state.clicks).toBe(0)
  }, 30000)

  test("answer quoting Generating... alone is not busy", async () => {
    const quote = new El("p", {}, "Generating...")
    const page = deepseekPage({ extra: quote })
    const res = await discover(page)
    expect(res.ok).toBe(true)
    expect(res.models).toHaveLength(4)
  }, 30000)
})

// ---- ui.mjs resolveSendControl ancestor state ----
const rect = (left, top, width, height) => ({
  left, top, width, height, right: left + width, bottom: top + height })
function uiNode({ id = null, tag = "DIV", label = null, box,
  parent = null, disabled = false, attrs = {} }) {
  const node = {
    tagName: tag, type: null, form: null, parentElement: parent,
    attrs: { ...attrs },
    getBoundingClientRect: () => box,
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
function uiSendPage({ wrapperAttrs, sendAttrs = {} }) {
  const row = uiNode({ box: rect(90, 590, 700, 70) })
  const composer = uiNode({ id: "c", tag: "TEXTAREA",
    box: rect(100, 600, 500, 50), parent: row })
  const wrapper = uiNode({ box: rect(600, 600, 60, 50), parent: row,
    attrs: wrapperAttrs })
  const send = uiNode({ id: "s", tag: "BUTTON", label: "Send",
    box: rect(608, 605, 40, 40), parent: wrapper, attrs: sendAttrs })
  const ask = uiNode({ tag: "BUTTON", label: "Ask",
    box: rect(656, 605, 40, 40), parent: row })
  const all = [composer, send, ask]
  globalThis.document = {
    querySelectorAll: (selector) =>
      selector === "[data-maxrouter-send]"
        ? all.filter((n) => n.attrs["data-maxrouter-send"])
        : selector === "#c" ? [composer] : all
  }
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 800
  globalThis.getComputedStyle = () =>
    ({ display: "block", visibility: "visible", opacity: "1" })
  return { send, ask,
    page: { evaluate: async (fn, arg) => fn(arg),
      locator: (selector) => ({ selector }) } }
}

describe("H85-4 ui Send under a disabled ancestor is not enabled", () => {
  for (const [name, wrapperAttrs] of [
    ["aria-disabled", { "aria-disabled": "true" }],
    ["inert", { inert: "" }],
    ["aria-hidden", { "aria-hidden": "true" }]
  ]) {
    test(`ancestor ${name}: enabled Ask beside it wins, Send read disabled`, async () => {
      const { page, send, ask } = uiSendPage({ wrapperAttrs })
      const resolved = await resolveSendControl(page,
        { composer: "#c", send: "#s" }, { settleMs: 250 })
      expect(resolved.selector)
        .toBe(`[data-maxrouter-send="${ask.attrs["data-maxrouter-send"]}"]`)
      // H38-4: inert/aria-hidden ancestors exclude the Send from
      // candidates entirely (no stamp); aria-disabled keeps it a
      // stamped disabled candidate. Either way Ask wins.
      if (name === "aria-disabled")
        expect(send.attrs["data-maxrouter-send"]).toBeDefined()
    })
  }

  test("explicit aria-disabled=false on Send overrides the group", async () => {
    const { page, send } = uiSendPage({
      wrapperAttrs: { "aria-disabled": "true" },
      sendAttrs: { "aria-disabled": "false" } })
    const resolved = await resolveSendControl(page,
      { composer: "#c", send: "#s" }, { settleMs: 250 })
    expect(resolved.selector)
      .toBe(`[data-maxrouter-send="${send.attrs["data-maxrouter-send"]}"]`)
  })

  test("no ancestor state: reviewed Send still resolves", async () => {
    const { page, send } = uiSendPage({ wrapperAttrs: {} })
    const resolved = await resolveSendControl(page,
      { composer: "#c", send: "#s" }, { settleMs: 250 })
    expect(resolved.selector)
      .toBe(`[data-maxrouter-send="${send.attrs["data-maxrouter-send"]}"]`)
  })
})

// ---- Arena disabledOf ancestor state (real arenaDom evaluate) ----
function arenaPage({ wrapperAttrs = {}, sendAttrs = {} } = {}) {
  const body = new El("body")
  body.rect = rect(0, 0, 1280, 800)
  const document = {
    body,
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    getElementById: () => null
  }
  body.ownerDocument = document
  const state = { clicks: 0 }
  const composer = new El("textarea",
    { "aria-label": "Ask anything..." })
  composer.rect = rect(100, 600, 500, 50)
  composer.value = "hello prompt here"
  const wrapper = new El("div", wrapperAttrs)
  wrapper.rect = rect(600, 600, 60, 50)
  const send = new El("button",
    { "aria-label": "Send message", ...sendAttrs })
  send.rect = rect(608, 605, 40, 40)
  send.onclick = () => { state.clicks++ }
  wrapper.append(send)
  body.append(composer, wrapper)
  for (const el of [body, ...body.querySelectorAll("*")])
    el.ownerDocument ??= document
  const page = {
    url: () => "https://arena.ai/text", isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (fn, arg) => {
      if (typeof arg === "string" || !arg?.action) return false
      state.dom = fn
      globalThis.document = document
      globalThis.location = { origin: "https://arena.ai",
        pathname: "/text", href: "https://arena.ai/text" }
      globalThis.window = { innerWidth: 1280, innerHeight: 800 }
      globalThis.getComputedStyle = computed
      globalThis.CSS = { escape: (value) => String(value) }
      return fn(arg)
    }
  }
  return { page, state }
}

describe("H85-4 Arena Send under a disabled ancestor is never clicked", () => {
  for (const [name, wrapperAttrs] of [
    ["aria-disabled", { "aria-disabled": "true" }],
    ["inert", { inert: "" }],
    ["aria-hidden", { "aria-hidden": "true" }]
  ]) {
    test(`ancestor ${name}: snapshot send.enabled false, zero clicks`, async () => {
      const { page, state } = arenaPage({ wrapperAttrs })
      const driver = createArenaCandidateDriver()
      const snap = await driver.snapshot(page)
      expect(snap.send.count).toBe(1)
      expect(snap.send.enabled).toBe(false)
      const clicked = state.dom({ action: "clickSend",
        arg: { expectedDraft: "hello prompt here" } })
      expect(clicked.ok).toBe(false)
      expect(state.clicks).toBe(0)
    })
  }

  test("explicit aria-disabled=false on Send overrides the group", async () => {
    const { page, state } = arenaPage({
      wrapperAttrs: { "aria-disabled": "true" },
      sendAttrs: { "aria-disabled": "false" } })
    const snap = await createArenaCandidateDriver().snapshot(page)
    expect(snap.send).toEqual({ count: 1, enabled: true })
    expect(state.clicks).toBe(0)
  })

  test("no ancestor state: Send still enabled", async () => {
    const { page } = arenaPage()
    const snap = await createArenaCandidateDriver().snapshot(page)
    expect(snap.send).toEqual({ count: 1, enabled: true })
  })
})
