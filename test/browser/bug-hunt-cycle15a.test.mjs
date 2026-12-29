// Bug-hunt cycle 15, fixer lane A regression (extension/content.js):
// R1 duplicate-send laundering. After the send click was
// delivered, a raw/unclassified throw in the post-dispatch wait
// loop (guard, busy, composer read, answer read) escaped
// chatTurn and the message handler stamped it
// BROWSER_LAYOUT_CHANGED with dispatched:false -- "nothing
// sent" -- so the host could resend a turn the site may
// already have received. Post-dispatch failures are now
// BROWSER_TURN_UNCERTAIN with dispatched:true (monitor:
// uncertain, retry unsafe, do not resend), preserving the
// exact stage when a helper named one, else the closed-enum
// unexpected-error stage already present in every stage
// allowlist. Proven pre-click failures keep their exact
// not-dispatched verdict (S7 boundary), and a proven
// pre-dispatch raw throw stays dispatched:false.
// Fixture evidence only: a minimal DOM shim runs the real
// extension/content.js; no real site, sign-in, or live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"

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
    setTimeout, clearTimeout, console
  })
  context.globalThis = context
  vm.runInContext(contentJs, context)
  const op = (message) => new Promise((resolve) => {
    const keep = listener(message, {}, resolve)
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" })
  })
  return { op, state, document, body, location }
}

// Duck surface: checked model row (picker shortcut), composer
// whose send appends one answer. sendBehavior arms the exact
// failure under test; poison makes a DOM read throw raw.
function duckSurface({ sendBehavior = "answer" } = {}) {
  return (body, document) => {
    const state = { sends: 0, poison: false }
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
    const appendAnswer = (text) => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" }, text)
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    appendAnswer("OLD ANSWER")
    const composer = new El("textarea", { name: "user-prompt" })
    let composerText = ""
    Object.defineProperty(composer, "value", {
      get() {
        if (state.poison) throw new Error("composer read exploded")
        return composerText
      },
      set(next) { composerText = String(next) }
    })
    if (sendBehavior === "poison-composer-before-send")
      state.poison = true
    const slot = new El("span")
    composer.addEventListener("input", () => {
      let send = slot.children[0]
      if (composer.value && !send) {
        send = new El("button", { "aria-label": "Ask" }, "Ask")
        send.ownerDocument = document
        slot.append(send)
        if (sendBehavior === "disabled-race") {
          let reads = 0
          Object.defineProperty(send, "disabled",
            { get: () => ++reads > 1 })
        }
        send.onclick = () => {
          state.sends++
          if (sendBehavior === "throw")
            throw new Error("handler exploded after submit")
          const prompt = composer.value
          composer.value = ""
          send.remove()
          if (sendBehavior === "poison-composer-after-send")
            state.poison = true
          if (sendBehavior === "poison-guard-after-send") {
            const poison = new El("button", {}, "Poison")
            Object.defineProperty(poison, "hidden", {
              get() { throw new Error("visibility read exploded") }
            })
            poison.ownerDocument = document
            body.append(poison)
          }
          if (sendBehavior === "answer")
            setTimeout(() => appendAnswer(`Answer to: ${prompt}`), 50)
        }
      }
      if (!composer.value && send) send.remove()
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  }
}
const duckChat = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: "hi", timeoutMs: 20000 })

describe("R1 post-dispatch raw errors are uncertain, never not-sent", () => {
  test("composer read throws after the send click: TURN_UNCERTAIN dispatched", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "poison-composer-after-send" }))
    const res = await duckChat(page)
    expect(res).toEqual({
      ok: false, error: "BROWSER_TURN_UNCERTAIN",
      dispatched: true, errorStage: "unexpected-error" })
    expect(page.state.sends).toBe(1)
    // The host response validator accepts exactly this reply.
    const validated = validateExistingBrowserResponse(
      { requestId: "request-1", ...res }, "request-1", "chat-turn")
    expect(validated.error).toBe("BROWSER_TURN_UNCERTAIN")
    expect(validated.dispatched).toBe(true)
    expect(validated.errorStage).toBe("unexpected-error")
  }, 30000)

  test("guard read throws after the send click: TURN_UNCERTAIN dispatched", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "poison-guard-after-send" }))
    const res = await duckChat(page)
    expect(res).toEqual({
      ok: false, error: "BROWSER_TURN_UNCERTAIN",
      dispatched: true, errorStage: "unexpected-error" })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("click handler throws after submit: still uncertain send-click", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "throw" }))
    const res = await duckChat(page)
    expect(res).toEqual({
      ok: false, error: "BROWSER_TURN_UNCERTAIN",
      dispatched: true, errorStage: "send-click" })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("R1 proven not-dispatched boundary is unchanged", () => {
  test("send disabled between resolve and click: not-dispatched click-target", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "disabled-race" }))
    const res = await duckChat(page)
    expect(res).toEqual({
      ok: false, error: "BROWSER_LAYOUT_CHANGED",
      dispatched: false, errorStage: "click-target" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("raw throw before any dispatch: dispatched false, zero sends", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "poison-composer-before-send" }))
    const res = await duckChat(page)
    expect(res).toEqual({
      ok: false, error: "BROWSER_LAYOUT_CHANGED",
      dispatched: false, errorStage: "unexpected-error" })
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("successful turn still returns the answer dispatched", async () => {
    const page = loadPage("https://duck.ai", duckSurface())
    const res = await duckChat(page)
    expect(res).toEqual({
      ok: true, text: "Answer to: hi", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})
