// Bug hunt cycle 69 lane A regressions (extension/content.js):
// H68-1 clickEl ignored native form/link semantics: a discovery
// trigger/option that is a submit/reset control (explicit or the
// default button type inside a form) could submit/reset the
// user's draft, an external-link Send navigated away instead of
// dispatching, and a fieldset[disabled] Send read as enabled and
// was falsely dispatched. Native-action clicks are now refused
// proven not-dispatched at click-native-action (the intended
// Send submit and the validated same-origin New chat link keep
// working), and fieldset-disabled form controls (first-legend
// exception honoured) read disabled everywhere.
// H68-3 a native <dialog> was invisible to every gate scan (the
// tag was in no control selector and had no implicit role), so a
// turn could send past an open Terms/challenge dialog. Open
// native dialogs now join the gate scans; a blocking modal
// dialog refuses at gate-dialog, while an unrelated non-modal
// or closed dialog does not break a legitimate turn.
// H68-9 DeepSeek toggleState read styling only: a toggle whose
// aria-pressed/aria-checked proved it on but whose colours read
// neutral was clicked and flipped off. Explicit ARIA/checked
// state is now authoritative over styling; conflicting explicit
// states are ambiguous and fail closed.
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"
import { EXISTING_BROWSER_ERROR_STAGES }
  from "../../src/browser/existing-browser.mjs"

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

// ---- Duck surface builder (native-semantics / dialog variants) ----
function duckPage({ triggerAttrs = {}, triggerWrap = null,
  rowTag = "button", rowAttrs = {}, rowChecked = true,
  menuWrap = null,
  sendKind = "normal", dialog = null, newChat = null,
  draft = "" } = {}) {
  return loadPage("https://duck.ai", (body, document, location) => {
    const state = { sends: 0, triggerClicks: 0, rowClicks: 0,
      newChatClicks: 0, location }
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
    menu.append(row)
    const answers = new El("div", { id: "answers" })
    // Exact POST chat form (H83-3): a GET/default form Send
    // is refused, so the legitimate fixture form posts.
    const form = new El("form",
      { class: "composer-form", method: "post" })
    const composer = new El("textarea", { name: "user-prompt" })
    composer.value = draft
    const slot = new El("span")
    const appendAnswer = () => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" })
      leaf.append(new El("p", {}, "Quasars are bright cores."))
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    let armed = false
    form.addEventListener("input", (event) => {
      const composer = event.target
      if (!composer.value || armed) return
      armed = true
      let send
      if (sendKind === "link-external")
        send = new El("a",
          { role: "button", "aria-label": "Ask",
            href: "https://evil.example/send" }, "Ask")
      else if (sendKind === "reset")
        send = new El("button",
          { type: "reset", "aria-label": "Ask" }, "Ask")
      else if (sendKind === "submit")
        send = new El("button",
          { type: "submit", "aria-label": "Ask" }, "Ask")
      else if (sendKind === "submit-foreign-form")
        send = new El("button",
          { type: "submit", "aria-label": "Ask",
            formaction: "https://evil.example/collect" }, "Ask")
      else
        send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.ownerDocument = document
      state.send = send
      if (sendKind === "fieldset") {
        const fieldset = new El("fieldset", { disabled: "" })
        fieldset.ownerDocument = document
        fieldset.append(send)
        slot.append(fieldset)
      } else slot.append(send)
      send.onclick = () => {
        state.sends++
        composer.value = ""
        send.remove()
        setTimeout(appendAnswer, 50)
      }
    })
    form.append(composer, slot)
    let triggerRoot = trigger
    if (triggerWrap === "form") {
      const wrap = new El("form", {})
      wrap.append(trigger)
      triggerRoot = wrap
    } else if (triggerWrap === "fieldset") {
      const wrap = new El("fieldset", { disabled: "" })
      wrap.append(trigger)
      triggerRoot = wrap
    } else if (triggerWrap === "fieldset-legend") {
      const wrap = new El("fieldset", { disabled: "" })
      const legend = new El("legend")
      legend.append(trigger)
      wrap.append(legend)
      triggerRoot = wrap
    }
    let menuRoot = menu
    if (menuWrap === "form") {
      const wrap = new El("form", {})
      wrap.append(menu)
      menuRoot = wrap
    }
    body.append(triggerRoot, menuRoot, answers, form)
    if (newChat) {
      const control = newChat.href
        ? new El("a", { href: newChat.href }, "New chat")
        : new El("button", newChat.attrs ?? {}, "New Chat")
      if (newChat.inForm) {
        const wrap = new El("form", {})
        wrap.append(control)
        body.append(wrap)
      } else body.append(control)
      control.onclick = () => {
        state.newChatClicks++
        const fresh = new El("textarea", { name: "user-prompt" })
        fresh.ownerDocument = document
        composer.remove()
        form.append(fresh)
        state.composer = fresh
        location.href = "https://duck.ai/chat/fresh"
      }
    }
    if (dialog) {
      const el = new El("dialog",
        dialog.open === false ? {} : { open: "" })
      el.modal = dialog.modal === true
      el.append(new El("p", {}, dialog.text))
      for (const label of dialog.buttons ?? [])
        el.append(new El("button", { type: "button" }, label))
      body.append(el)
      state.dialog = el
    }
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

describe("H68-1 native form/link semantics are never clicked through", () => {
  test("discovery trigger type=submit in a form: refused, draft intact",
    async () => {
      const page = duckPage({ triggerAttrs: { type: "submit" },
        triggerWrap: "form", draft: "my own unsent draft" })
      expect(await duckDiscover(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-native-action" })
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.composer.value).toBe("my own unsent draft")
    }, 30000)

  test("discovery trigger default-type button in a form: refused",
    async () => {
      const page = duckPage({ triggerWrap: "form",
        draft: "my own unsent draft" })
      expect(await duckDiscover(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-native-action" })
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.composer.value).toBe("my own unsent draft")
    }, 30000)

  test("discovery trigger type=reset: refused, nothing reset",
    async () => {
      const page = duckPage({ triggerAttrs: { type: "reset" },
        triggerWrap: "form", draft: "my own unsent draft" })
      const res = await duckDiscover(page)
      expect(res.errorStage).toBe("click-native-action")
      expect(res.dispatched).toBe(false)
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.composer.value).toBe("my own unsent draft")
    }, 30000)

  test("model row as submit control in a form: refused pre-send",
    async () => {
      const page = duckPage({ rowChecked: false, menuWrap: "form",
        rowAttrs: { type: "submit" } })
      const res = await duckChat(page)
      expect(res).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-native-action" })
      expect(page.state.rowClicks).toBe(0)
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("external-link Send: refused not-dispatched, draft removed",
    async () => {
      const page = duckPage({ sendKind: "link-external" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-native-action" })
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("reset Send: refused not-dispatched, draft removed",
    async () => {
      const page = duckPage({ sendKind: "reset" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-native-action" })
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("submit Send with foreign formaction: refused, no leak",
    async () => {
      const page = duckPage({ sendKind: "submit-foreign-form" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-native-action" })
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("legitimate type=submit Send in the chat form still serves",
    async () => {
      const page = duckPage({ sendKind: "submit" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("fieldset[disabled] Send is never dispatched",
    async () => {
      const page = duckPage({ sendKind: "fieldset" })
      const res = await duckChat(page)
      expect(res.ok).toBe(false)
      expect(res.dispatched).toBe(false)
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("fieldset[disabled] trigger: click-target, never clicked",
    async () => {
      const page = duckPage({ triggerWrap: "fieldset" })
      expect(await duckDiscover(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "click-target" })
      expect(page.state.triggerClicks).toBe(0)
    }, 30000)

  test("first-legend exception: trigger in legend still discovers",
    async () => {
      const page = duckPage({ triggerWrap: "fieldset-legend" })
      const res = await duckDiscover(page)
      expect(res.ok).toBe(true)
      expect(page.state.triggerClicks).toBeGreaterThan(0)
    }, 30000)

  test("validated same-origin New chat link still serves fresh turn",
    async () => {
      const page = duckPage({ newChat: { href: "/" } })
      const res = await duckChat(page, { freshConversation: true })
      expect(res.ok).toBe(true)
      expect(page.state.newChatClicks).toBe(1)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("New Chat submit button in a form: refused, draft intact",
    async () => {
      const page = duckPage({
        newChat: { attrs: { type: "submit" }, inForm: true } })
      const res = await duckChat(page, { freshConversation: true })
      expect(res.errorStage).toBe("click-native-action")
      expect(res.dispatched).toBe(false)
      expect(page.state.newChatClicks).toBe(0)
      expect(page.state.sends).toBe(0)
    }, 30000)
})

describe("H68-3 native <dialog> joins every gate scan", () => {
  test("open non-modal Terms dialog: gate-terms, nothing clicked",
    async () => {
      const page = duckPage({ dialog: {
        text: "Please review our Terms of Service to continue.",
        buttons: ["Agree"] } })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_TERMS_REQUIRED", dispatched: false,
        errorStage: "gate-terms" })
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("open native challenge dialog: gate-challenge, no dispatch",
    async () => {
      const page = duckPage({ dialog: {
        text: "Security verification: verify you are human.",
        buttons: ["Verify"] } })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CAPTCHA_REQUIRED", dispatched: false,
        errorStage: "gate-challenge" })
      expect(page.state.sends).toBe(0)
    }, 30000)

  test("blocking modal dialog: gate-dialog obstructed, probe unknown",
    async () => {
      const page = duckPage({ dialog: { modal: true,
        text: "What is new in this release.",
        buttons: ["Close"] } })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CONTROL_OBSTRUCTED", dispatched: false,
        errorStage: "gate-dialog" })
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.sends).toBe(0)
      const probe = await page.op({ type: "maxrouter-state" })
      expect(probe.state).toBe("unknown")
    }, 30000)

  test("unrelated open non-modal dialog does not break the turn",
    async () => {
      const page = duckPage({ dialog: {
        text: "Keyboard shortcuts reference.",
        buttons: ["Close"] } })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("closed Terms dialog does not gate the turn",
    async () => {
      const page = duckPage({ dialog: { open: false,
        text: "Please review our Terms of Service to continue.",
        buttons: ["Agree"] } })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)
})

// ---- DeepSeek surface builder (toggle-state variants) ----
function deepseekPage({ searchAttrs = {}, deepThinkAttrs = {},
  searchOn = true, deepThinkOn = false, dialog = null } = {}) {
  return loadPage("https://chat.deepseek.com", (body, document) => {
    const state = { sends: 0, toggleClicks: [] }
    const composer = new El("textarea",
      { placeholder: "Message DeepSeek" })
    const toggle = (label, on, attrs) => {
      const el = new El("button", attrs, label)
      el.style = { color: on ? "rgb(0, 0, 255)" : "rgb(0, 0, 0)" }
      el.onclick = () => {
        state.toggleClicks.push(label)
        const pressed = el.getAttribute("aria-pressed")
        if (pressed !== null)
          el.setAttribute("aria-pressed",
            pressed === "true" ? "false" : "true")
        const checked = el.getAttribute("aria-checked")
        if (checked !== null)
          el.setAttribute("aria-checked",
            checked === "true" ? "false" : "true")
        el.style = { color: el.style.color === "rgb(0, 0, 255)"
          ? "rgb(0, 0, 0)" : "rgb(0, 0, 255)" }
      }
      return el
    }
    const attach = new El("button", { "aria-label": "Attach" })
    const named = new El("button", { "aria-label": "Send" })
    const answers = new El("div", { id: "answers" })
    const appendAnswer = (text) => {
      const wrap = new El("div")
      wrap.append(new El("p", {}, text),
        new El("button", {}, "Read aloud"),
        new El("button", {}, "Usage cost 0"))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    appendAnswer("First answer.")
    named.onclick = () => {
      state.sends++
      const prompt = composer.value
      composer.value = ""
      const bubble = new El("div", {}, prompt)
      bubble.ownerDocument = document
      body.append(bubble)
      setTimeout(() => appendAnswer(`Answer to: ${prompt}`), 50)
    }
    body.append(answers, composer,
      toggle("DeepThink", deepThinkOn, deepThinkAttrs),
      toggle("Search", searchOn, searchAttrs), attach, named)
    if (dialog) {
      const el = new El("dialog", { open: "" })
      el.modal = dialog.modal === true
      el.append(new El("p", {}, dialog.text))
      body.append(el)
    }
    state.composer = composer
    return state
  })
}
const deepseekChat = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "deepseek",
  model: { label: "DeepSeek Chat (Search on)",
    value: "deepseek-chat:search-on+deepthink-off" },
  prompt: PROMPT, timeoutMs: 20000 })

describe("H68-9 DeepSeek toggle state honours explicit ARIA state", () => {
  test("aria-pressed=true with neutral styling: on, never flipped",
    async () => {
      const page = deepseekPage({
        searchOn: false, searchAttrs: { "aria-pressed": "true" },
        deepThinkAttrs: { "aria-pressed": "false" } })
      const res = await deepseekChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.toggleClicks).toEqual([])
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("aria-checked=false with blue styling: off, never flipped",
    async () => {
      const page = deepseekPage({
        searchOn: true, searchAttrs: { "aria-checked": "true" },
        deepThinkOn: true,
        deepThinkAttrs: { "aria-checked": "false" } })
      const res = await deepseekChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.toggleClicks).toEqual([])
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("conflicting aria-pressed/aria-checked: ambiguous, no click",
    async () => {
      const page = deepseekPage({
        searchAttrs: { "aria-pressed": "true",
          "aria-checked": "false" } })
      const res = await page.op({ type: "maxrouter-op",
        op: "discover-models", siteId: "deepseek",
        timeoutMs: 10000 })
      expect(res.ok).toBe(false)
      expect(res.dispatched).toBe(false)
      expect(page.state.toggleClicks).toEqual([])
      expect(page.state.sends).toBe(0)
    }, 30000)

  test("open native dialog quota banner gates DeepSeek discovery",
    async () => {
      const page = deepseekPage({ dialog: {
        text: "Daily limit reached. Please try again tomorrow." } })
      const res = await page.op({ type: "maxrouter-op",
        op: "discover-models", siteId: "deepseek",
        timeoutMs: 10000 })
      expect(res).toEqual({ ok: false,
        error: "BROWSER_RATE_LIMITED", dispatched: false,
        errorStage: "deepseek-quota-banner",
        authState: "quota-limit", quotaGate: "limit" })
      expect(page.state.sends).toBe(0)
    }, 30000)
})

describe("H68-1/H68-3 new inner stages propagate through every layer",
  () => {
    test("click-native-action/gate-dialog in all enumerations",
      async () => {
        for (const stage of ["click-native-action", "gate-dialog"]) {
          expect(BUG_INNER_STAGES).toContain(stage)
          expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
          for (const rel of ["../../extension/content.js",
            "../../extension/background.js", "../../extension/popup.js",
            "../../src/browser/extension-popup.mjs",
            "../../src/browser/bug-monitor.mjs",
            "../../src/browser/existing-browser.mjs"])
            expect(await read(rel), rel).toContain(`"${stage}"`)
        }
      })

    test("monitor: native-action and dialog verdicts stay precise",
      () => {
        const native = sanitizeBugEvent({
          site: "duckai", operation: "discovery",
          stage: "model-discovery", outcome: "failed",
          error: Object.assign(
            new Error("BROWSER_LAYOUT_CHANGED"),
            { code: "BROWSER_LAYOUT_CHANGED",
              innerStage: "click-native-action",
              dispatched: false }),
          detail: { innerStage: "click-native-action" },
          retry: { dispatched: false } })
        expect(native.detail.cause).toBe("layout-changed")
        expect(native.detail.innerStage).toBe("click-native-action")
        expect(native.detail.nextAction)
          .toBe("check-site-tab-manually")
        const dialog = sanitizeBugEvent({
          site: "duckai", operation: "chat", stage: "chat-turn",
          outcome: "failed",
          error: Object.assign(
            new Error("BROWSER_CONTROL_OBSTRUCTED"),
            { code: "BROWSER_CONTROL_OBSTRUCTED",
              innerStage: "gate-dialog", dispatched: false }),
          detail: { innerStage: "gate-dialog" },
          retry: { dispatched: false } })
        expect(dialog.detail.cause).toBe("control-obstructed")
        expect(dialog.detail.innerStage).toBe("gate-dialog")
        expect(dialog.detail.nextAction)
          .toBe("resolve-overlay-in-site-tab")
      })
  })
