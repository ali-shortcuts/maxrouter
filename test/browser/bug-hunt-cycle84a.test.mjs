// Bug hunt cycle 84 lane A regressions (extension/content.js):
// H83-1 foreign composer text after a proven fill laundered
// dispatch truth to dispatched:false (manual/site send plus a
// new draft typed beside busy/answer/echo, or a bare foreign
// replacement with no corroboration sampled yet), inviting a
// host resend duplicating the turn. Corroboration is now judged
// before any foreign-text veto, and a proven prompt replaced by
// foreign text is uncertain/dispatched, never not-sent; the
// foreign draft itself is preserved untouched.
// H83-2 only a LABEL click target was guarded: a non-interactive
// control inside an ancestor <label> forwards a second click to
// the labelled control. Ancestor labels are now guarded, while
// a native interactive control inside a label (which the
// browser does not forward) still works.
// H83-3 a Send submitting a GET/default-method form would put
// the named composer value in the navigation query string, and
// whitespace-padded enumerated attributes (type/formmethod/
// formtarget) were trimmed and misread against browser
// semantics. Only a proven exact POST same-origin _self submit
// is allowed for Send; enumerated values match exactly
// (ASCII case-insensitive, never trimmed).
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8")
const contentJs = await read("../../extension/content.js")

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
    this.inert = false
    this.checked = false
    this.modal = false
    this.onclick = null
    this.listeners = new Map()
    this.ownText = text
    this.ownerDocument = null
    this.rect = { left: 0, top: 0, width: 0, height: 0 }
  }
  get open() { return this.hasAttribute("open") }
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
  matches(selector) {
    if (selector.trim() === ":modal")
      return this.tagName === "DIALOG" && this.open && this.modal
    return matchesSelector(this, selector)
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
  getBoundingClientRect() {
    const { left, top, width, height } = this.rect
    return { left, top, width, height,
      right: left + width, bottom: top + height }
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
    if (attr[2] === "^=" && !value.startsWith(attr[3])) return false
    if (attr[2] === "$=" && !value.endsWith(attr[3])) return false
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
      ?? null,
    elementFromPoint: () => null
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
    innerWidth: 1000,
    innerHeight: 800,
    chrome: { runtime: {
      onMessage: { addListener: (fn) => { listener = fn } },
      getManifest: () => ({ version: "0.8" })
    } },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: "visible", opacity: "", position: "static",
      pointerEvents: "auto", overflow: "visible",
      overflowX: "visible", overflowY: "visible",
      color: "", backgroundColor: "", borderColor: "",
      borderTopColor: "", outlineColor: "", boxShadow: "",
      fill: "", stroke: "", animationName: "none", cursor: "",
      ...(el.style ?? {})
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

const PROMPT = "please explain quasars simply"

// ---- Duck surface builder (label / form-method variants) ----
function duckPage({ formAttrs = { method: "post" },
  sendTag = "button", sendAttrs = {}, sendWrap = null,
  triggerAttrs = {}, triggerWrap = null,
  rowTag = "button", rowAttrs = {}, rowChecked = true,
  rowWrap = null, menuWrap = null,
  onFill = null, sendDelayMs = 0, draft = "" } = {}) {
  return loadPage("https://duck.ai", (body, document, location) => {
    const state = { sends: 0, triggerClicks: 0, rowClicks: 0,
      labelledClicks: 0, location }
    const trigger = new El("button",
      { "data-testid": "model-picker-button",
        "aria-expanded": "false", ...triggerAttrs }, "Model X")
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    const setMenu = (open) => {
      menu.style.display = open ? "block" : "none"
      trigger.setAttribute("aria-expanded", String(open))
    }
    trigger.onclick = () => {
      state.triggerClicks++
      setMenu(menu.style.display === "none")
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenu(false)
    })
    const row = new El(rowTag,
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": String(rowChecked), ...rowAttrs }, "Model X")
    row.onclick = () => { state.rowClicks++; setMenu(false) }
    // A labelled control a forwarding label click would hit.
    const labelled = new El("input",
      { type: "checkbox", id: "agree-box" })
    labelled.onclick = () => { state.labelledClicks++ }
    const wrapLabel = (el, mode) => {
      if (mode === "label-for") {
        const label = new El("label", { for: "agree-box" })
        label.append(el)
        return label
      }
      if (mode === "label-wrap") {
        const label = new El("label", {})
        const box = new El("input", { type: "checkbox" })
        box.onclick = () => { state.labelledClicks++ }
        label.append(box, el)
        return label
      }
      if (mode === "label-missing") {
        const label = new El("label", { for: "no-such-control" })
        label.append(el)
        return label
      }
      return el
    }
    menu.append(wrapLabel(row, rowWrap))
    const answers = new El("div", { id: "answers" })
    const appendAnswer = (text) => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" }, text)
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    state.appendAnswer = appendAnswer
    state.appendUserBubble = (text) => {
      const bubble = new El("div", { class: "user-bubble" }, text)
      bubble.ownerDocument = document
      body.append(bubble)
      return bubble
    }
    const form = new El("form",
      { class: "composer-form", ...formAttrs })
    const composer = new El("textarea", { name: "user-prompt" })
    composer.value = draft
    const slot = new El("span")
    let armed = false
    const showSend = () => {
      if (state.send) return
      const send = new El(sendTag,
        { "aria-label": "Ask", ...sendAttrs }, "Ask")
      send.ownerDocument = document
      state.send = send
      slot.append(wrapLabel(send, sendWrap))
      for (const el of slot.querySelectorAll("*"))
        el.ownerDocument = document
      send.onclick = () => {
        state.sends++
        composer.value = ""
        send.remove()
        setTimeout(() => appendAnswer("Quasars are bright cores."), 50)
      }
    }
    form.addEventListener("input", (event) => {
      if (!event.target.value || armed) return
      armed = true
      state.fills = (state.fills ?? 0) + 1
      onFill?.(state, event.target.value)
      if (sendDelayMs) setTimeout(showSend, sendDelayMs)
      else showSend()
    })
    form.append(composer, slot)
    let triggerRoot = trigger
    if (triggerWrap === "form") {
      const wrap = new El("form", { method: "post" })
      wrap.append(trigger)
      triggerRoot = wrap
    }
    let menuRoot = menu
    if (menuWrap === "form") {
      const wrap = new El("form", { method: "post" })
      wrap.append(menu)
      menuRoot = wrap
    }
    body.append(triggerRoot, menuRoot, answers, labelled, form)
    state.composer = composer
    state.form = form
    return state
  })
}
const duckChat = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000, ...extra })
const duckDiscover = (page) => page.op({
  type: "maxrouter-op", op: "discover-models", siteId: "duckai",
  timeoutMs: 10000 })
const nativeRefusal = { ok: false,
  error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
  errorStage: "click-native-action" }

describe("H83-1 foreign composer text never launders dispatch", () => {
  test("manual send + foreign next draft + answer: uncertain", async () => {
    let staged = false
    const page = duckPage({ sendDelayMs: 400,
      onFill: (state, prompt) => {
        if (staged) return
        staged = true
        setTimeout(() => {
          // The user sent the filled prompt, the answer landed,
          // and they already typed their next draft.
          state.appendUserBubble(prompt)
          state.appendAnswer("Manual answer body")
          state.composer.value = "my next draft"
        }, 100)
      } })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "send" })
    expect(page.state.sends).toBe(0)
    // The foreign next draft is the user's: preserved.
    expect(page.state.composer.value).toBe("my next draft")
  }, 30000)

  test("foreign replacement, no corroboration yet: uncertain", async () => {
    let staged = false
    const page = duckPage({ sendDelayMs: 400,
      onFill: (state) => {
        if (staged) return
        staged = true
        // Send-plus-new-draft with a late busy marker and a
        // plain edit of the prompt are indistinguishable here.
        setTimeout(() => {
          state.composer.value = "edited or next draft"
        }, 100)
      } })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "send" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("edited or next draft")
  }, 30000)

  test("foreign draft before any fill: not-dispatched, preserved",
    async () => {
      const page = duckPage({ draft: "my own unsent draft" })
      const res = await duckChat(page)
      expect(res.ok).toBe(false)
      expect(res.dispatched).toBe(false)
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("my own unsent draft")
    }, 30000)
})

describe("H83-2 ancestor label forwarding is never clicked through", () => {
  test("Send div inside label[for]: refused, no double click",
    async () => {
      const page = duckPage({ sendTag: "div",
        sendAttrs: { role: "button" }, sendWrap: "label-for" })
      expect(await duckChat(page)).toEqual(nativeRefusal)
      expect(page.state.labelledClicks).toBe(0)
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("Send span inside wrapping label: refused", async () => {
    const page = duckPage({ sendTag: "span",
      sendAttrs: { role: "button" }, sendWrap: "label-wrap" })
    expect(await duckChat(page)).toEqual(nativeRefusal)
    expect(page.state.labelledClicks).toBe(0)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("Send span inside label[for]: refused, draft removed",
    async () => {
      const page = duckPage({ sendTag: "span",
        sendAttrs: { role: "button" }, sendWrap: "label-for" })
      expect(await duckChat(page)).toEqual(nativeRefusal)
      expect(page.state.sends).toBe(0)
      expect(page.state.labelledClicks).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("interactive Send button inside a label still serves",
    async () => {
      // The browser does not forward a click on interactive
      // content inside a label to the labelled control.
      const page = duckPage({ sendWrap: "label-wrap" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.labelledClicks).toBe(0)
    }, 30000)

  test("Send span in label with no labelled control still serves",
    async () => {
      const page = duckPage({ sendTag: "span",
        sendAttrs: { role: "button" }, sendWrap: "label-missing" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)
})

describe("H83-3 GET/default form Send and enumerated attrs", () => {
  for (const [name, formAttrs, sendAttrs] of [
    ["default method (no method attribute)", {}, {}],
    ["explicit method=get", { method: "get" }, {}],
    ["invalid method falls back to GET", { method: "carrier" }, {}],
    ["whitespace method is not POST", { method: " post " }, {}],
    ["formmethod=get overrides POST form",
      { method: "post" }, { formmethod: "get" }],
    ["whitespace formmethod is not POST",
      { method: "post" }, { formmethod: " post " }],
    ["whitespace formtarget is a named context",
      { method: "post" }, { formtarget: " _self " }],
    ["whitespace form target is a named context",
      { method: "post", target: " _self " }, {}],
    ["button type=' button ' is a submit control in a GET form",
      {}, { type: " button " }]
  ]) {
    test(`Send refused not-dispatched: ${name}`, async () => {
      const page = duckPage({ formAttrs, sendAttrs })
      expect(await duckChat(page)).toEqual(nativeRefusal)
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)
  }

  for (const [name, formAttrs, sendAttrs] of [
    ["method=POST (ASCII case-insensitive)", { method: "POST" }, {}],
    ["formmethod=post overrides GET form",
      { method: "get" }, { formmethod: "post" }],
    ["button type=' button ' submits the POST chat form",
      { method: "post" }, { type: " button " }],
    ["exact formtarget=_self", { method: "post" },
      { formtarget: "_self" }]
  ]) {
    test(`legitimate Send still serves: ${name}`, async () => {
      const page = duckPage({ formAttrs, sendAttrs })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)
  }

  test("trigger type=' button ' in a form is submit: refused",
    async () => {
      const page = duckPage({
        triggerAttrs: { type: " button " }, triggerWrap: "form",
        draft: "my own unsent draft" })
      expect(await duckDiscover(page)).toEqual(nativeRefusal)
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.composer.value).toBe("my own unsent draft")
    }, 30000)

  test("Send input type=' submit ' is a text input: still serves",
    async () => {
      // Even in a GET form: a whitespace type is not a submit
      // control, so no native submission can leak the prompt.
      const page = duckPage({ formAttrs: {}, sendTag: "input",
        sendAttrs: { role: "button", type: " submit " } })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("monitor: native-action refusal stays precise", () => {
    const native = sanitizeBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(new Error("BROWSER_LAYOUT_CHANGED"),
        { code: "BROWSER_LAYOUT_CHANGED",
          innerStage: "click-native-action", dispatched: false }),
      detail: { innerStage: "click-native-action" },
      retry: { dispatched: false } })
    expect(native.detail.cause).toBe("layout-changed")
    expect(native.detail.innerStage).toBe("click-native-action")
    expect(native.detail.nextAction).toBe("check-site-tab-manually")
    const uncertain = sanitizeBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(new Error("BROWSER_TURN_UNCERTAIN"),
        { code: "BROWSER_TURN_UNCERTAIN", innerStage: "send",
          dispatched: true }),
      detail: { innerStage: "send" },
      retry: { dispatched: true } })
    expect(uncertain.detail.innerStage).toBe("send")
    expect(uncertain.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })
})
