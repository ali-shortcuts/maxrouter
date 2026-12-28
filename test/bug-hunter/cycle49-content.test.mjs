// Bug hunt cycle 49 regression (extension/content.js):
// H42-7 model/mode/account were not re-proved at dispatch
// (TOCTOU). Duck/Gemma had no post-selection re-proof at all:
// a model drift during composer fill dispatched to the drifted
// model. Arena/DeepSeek re-verified after fill but BEFORE the
// send-button wait (up to 5 s), so a mode/toggle/model flip
// during that wait still dispatched. Dispatch must re-prove
// the exact selected model (and mode/modality/toggles where
// the surface exposes them) after the send wait and again
// synchronously in the no-await stretch before the click,
// failing closed not-dispatched with the exact existing
// code/innerStage on drift; our proven draft is removed and
// nothing is sent. No-drift turns keep serving. Fixture
// evidence only: a minimal DOM shim runs the real
// extension/content.js; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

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
      visibility: "visible", opacity: "", position: "static",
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

// Duck surface with an empty baseline. answerMode "append" lands
// our answer after answerDelayMs; "none" lands nothing (the
// onSend hook stages whatever the scenario needs: a foreign
// thread switch replaces the composer element, a genuine

const PROMPT = "please explain quasars simply"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Duck surface: trigger + picker rows Model X (checked) / Model Y.
// drift: "fill" flips selection as soon as our draft lands;
// "send-wait" flips it while the send control is still delayed.
function duckSurface({ drift = null } = {}) {
  return (body, document) => {
    const state = { sends: 0 }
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
    const rowX = new El("button",
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": "true" }, "Model X")
    const rowY = new El("button",
      { role: "menuitemradio", "data-testid": "model-y",
        "aria-checked": "false" }, "Model Y")
    rowX.onclick = () => setMenu(false)
    rowY.onclick = () => setMenu(false)
    menu.append(rowX, rowY)
    const flip = () => {
      trigger.ownText = "Model Y"
      rowX.setAttribute("aria-checked", "false")
      rowY.setAttribute("aria-checked", "true")
    }
    const answers = new El("div", { id: "answers" })
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      if (drift === "fill") flip()
      if (drift === "send-wait") setTimeout(flip, 150)
      const show = () => {
        const send = new El("button", { "aria-label": "Ask" }, "Ask")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.sends++
          const prompt = composer.value
          composer.value = ""
          send.remove()
          const leaf = new El("div",
            { class: "space-y-4 whitespace-normal" },
            `Answer to: ${prompt}`)
          const wrap = new El("h3",
            { "data-response-heading": "active" })
          wrap.append(new El("div").append(new El("div").append(leaf)))
          setTimeout(() => {
            answers.append(wrap)
            for (const el of wrap.querySelectorAll("*"))
              el.ownerDocument = document
          }, 50)
        }
      }
      if (drift === "send-wait") setTimeout(show, 450)
      else show()
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  }
}
const duckChat = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000 })

// Gemma surface: aria-haspopup menu trigger, menuitem rows
// (label === value), delayed send, drift during the send wait.
function gemmaSurface({ drift = false } = {}) {
  return (body, document) => {
    const state = { sends: 0 }
    const trigger = new El("button",
      { "aria-haspopup": "menu", "aria-expanded": "false" }, "Model X")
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
    const rowX = new El("button",
      { role: "menuitem", "aria-checked": "true" }, "Model X")
    const rowY = new El("button",
      { role: "menuitem", "aria-checked": "false" }, "Model Y")
    rowX.onclick = () => setMenu(false)
    rowY.onclick = () => setMenu(false)
    menu.append(rowX, rowY)
    const answers = new El("div", { id: "answers" })
    const composer = new El("textarea",
      { "aria-label": "Ask Gemma" })
    const slot = new El("span")
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      if (drift) setTimeout(() => {
        trigger.ownText = "Model Y"
        rowX.setAttribute("aria-checked", "false")
        rowY.setAttribute("aria-checked", "true")
      }, 150)
      setTimeout(() => {
        const send = new El("button",
          { "aria-label": "Send message" }, "")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.sends++
          const prompt = composer.value
          composer.value = ""
          send.remove()
          const leaf = new El("div",
            { class: "chat-markdown bg-transparent text-foreground" },
            `Answer to: ${prompt}`)
          leaf.ownerDocument = document
          setTimeout(() => answers.append(leaf), 50)
        }
      }, 450)
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  }
}

// DeepSeek surface: Search-off/DeepThink-off mode, send icon
// present but disabled until after the toggle flip, so the old
// verify-before-send-wait passed and the click dispatched
// under the drifted toggle state.
function deepseekSurface({ drift = false } = {}) {
  return (body, document) => {
    const state = { sends: 0 }
    const composer = new El("textarea",
      { placeholder: "Message DeepSeek" })
    const toggle = (label) => {
      const el = new El("button", {}, label)
      el.style = { color: "rgb(60, 60, 60)", cursor: "pointer" }
      return el
    }
    const deepThink = toggle("DeepThink")
    const search = toggle("Search")
    const attach = new El("button", {}, "")
    const send = new El("button", {}, "")
    send.disabled = true
    const answers = new El("div", { id: "answers" })
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      if (drift) setTimeout(() => {
        search.style = { color: "rgb(0, 80, 220)", cursor: "pointer" }
      }, 150)
      setTimeout(() => { send.disabled = false }, 450)
    })
    send.onclick = () => {
      state.sends++
      composer.value = ""
      const wrap = new El("div")
      wrap.append(new El("div", {}, "DeepSeek answer"),
        new El("button", {}, "Read aloud"),
        new El("button", {}, "Usage cost 0"))
      setTimeout(() => {
        answers.append(wrap)
        for (const el of wrap.querySelectorAll("*"))
          el.ownerDocument = document
      }, 50)
    }
    state.composer = composer
    body.append(composer, deepThink, search, attach, send, answers)
    return state
  }
}
const deepseekChat = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "deepseek",
  model: { label: "DeepSeek Chat (Search off)",
    value: "deepseek-chat:search-off+deepthink-off" },
  prompt: PROMPT, timeoutMs: 20000 })

// Arena surface: Mode Chat combobox, Modality Text, model
// picker dialog with Model X checked, send delayed; drift
// flips Mode to Agent during the send wait.
function arenaSurface({ drift = false } = {}) {
  return (body, document) => {
    const state = { sends: 0 }
    const mode = new El("div",
      { role: "combobox", "aria-label": "Mode" }, "Chat")
    const modality = new El("button",
      { "aria-label": "Modality: Text" }, "Modality: Text")
    const modelTrigger = new El("button",
      { "aria-label": "Model" }, "Model")
    const dialog = new El("div",
      { role: "dialog", "aria-label": "Mention a model" })
    dialog.style.display = "none"
    const search = new El("input", { "aria-label": "Search models" })
    const rowX = new El("div",
      { role: "option", "aria-selected": "true" }, "Model X")
    const rowY = new El("div",
      { role: "option", "aria-selected": "false" }, "Model Y")
    dialog.append(search, rowX, rowY)
    modelTrigger.onclick = () => {
      dialog.style.display =
        dialog.style.display === "none" ? "block" : "none"
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") dialog.style.display = "none"
    })
    const composer = new El("textarea",
      { "aria-label": "Ask anything" })
    const slot = new El("span")
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      if (drift) setTimeout(() => { mode.ownText = "Agent" }, 150)
      setTimeout(() => {
        const send = new El("button",
          { "aria-label": "Send message" }, "Send message")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => { state.sends++ }
      }, 450)
    })
    state.composer = composer
    body.append(mode, modality, modelTrigger, dialog, composer, slot)
    return state
  }
}

describe("H42-7 selection re-proved at dispatch", () => {
  test("duck model drift during fill: not dispatched", async () => {
    const page = loadPage("https://duck.ai",
      duckSurface({ drift: "fill" }))
    const result = await duckChat(page)
    expect(result).toMatchObject({ ok: false, dispatched: false,
      errorStage: "picker-select" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 15000)
  test("duck model drift during send wait: not dispatched", async () => {
    const page = loadPage("https://duck.ai",
      duckSurface({ drift: "send-wait" }))
    const result = await duckChat(page)
    expect(result).toMatchObject({ ok: false, dispatched: false,
      errorStage: "picker-select" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 15000)
  test("duck no drift: served exactly once", async () => {
    const page = loadPage("https://duck.ai", duckSurface())
    const result = await duckChat(page)
    expect(result).toMatchObject({ ok: true, dispatched: true,
      text: `Answer to: ${PROMPT}` })
    expect(page.state.sends).toBe(1)
  }, 15000)
  test("gemma model drift during send wait: not dispatched", async () => {
    const page = loadPage("https://gemmaai.online",
      gemmaSurface({ drift: true }))
    const result = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "gemma",
      model: { label: "Model X", value: "Model X" },
      prompt: PROMPT, timeoutMs: 20000 })
    expect(result).toMatchObject({ ok: false, dispatched: false,
      errorStage: "picker-select" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 15000)
  test("deepseek toggle flip during send wait: not dispatched", async () => {
    const page = loadPage("https://chat.deepseek.com",
      deepseekSurface({ drift: true }))
    const result = await deepseekChat(page)
    expect(result).toMatchObject({ ok: false, dispatched: false,
      errorStage: "deepseek-verify-selection" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 15000)
  test("deepseek no drift: served exactly once", async () => {
    const page = loadPage("https://chat.deepseek.com",
      deepseekSurface())
    const result = await deepseekChat(page)
    expect(result).toMatchObject({ ok: true, dispatched: true,
      text: "DeepSeek answer" })
    expect(page.state.sends).toBe(1)
  }, 15000)
  test("arena mode flip during send wait: not dispatched", async () => {
    const page = loadPage("https://arena.ai",
      arenaSurface({ drift: true }))
    const result = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "arena",
      model: { label: "Model X", value: "Model X" },
      prompt: PROMPT, timeoutMs: 20000 })
    expect(result).toMatchObject({ ok: false, dispatched: false,
      errorStage: "arena-prepare" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 15000)
})
