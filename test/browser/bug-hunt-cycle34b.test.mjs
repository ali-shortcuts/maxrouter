// Bug hunt cycle 34b regression (extension/content.js +
// bug monitor/CLI guidance): E33-2 the content script captured
// only a baseline answer count, with no thread/URL continuity
// proof between baseline, the send click and completion, so a
// thread switch during fill could send into -- or serve the
// answer of -- a foreign conversation. The baseline now binds
// the URL conversation identity (where exposed) and a hash of
// every baseline answer, re-proved synchronously before the
// click (drift: BROWSER_CONVERSATION_CONFLICT at
// conflict-thread-unproven, proven not-dispatched) and at
// completion (drift: same code/stage, dispatched, never resent,
// foreign answer never served). Monitor/CLI next steps follow
// the dispatch stamp. Fixture evidence only: a minimal DOM shim
// runs the real extension/content.js; no real site or live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import { nextStepForCode } from "../../src/browser/cli-errors.mjs"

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


// Duck surface: checked model row (picker shortcut), one baseline
// answer, composer whose send appends one answer. drift arms the
// exact thread switch under test: onFill fires when our prompt is
// filled (before the click), onSend after the click lands.
function duckSurface({ onFill = null, onSend = null } = {}) {
  return (body, document, location) => {
    const state = { sends: 0, location }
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
    appendAnswer("OLD ANSWER")
    state.replaceAnswer = (index, text) => {
      leaves[index].ownText = text
    }
    state.appendAnswer = appendAnswer
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    composer.addEventListener("input", () => {
      if (composer.value) onFill?.(state)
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
          onSend?.(state)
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
const inThread = (id) => (body, document, location) => {
  location.href = `https://duck.ai/c/${id}`
  location.pathname = `/c/${id}`
}

describe("E33-2 pre-click thread drift fails not-dispatched", () => {
  test("URL thread switch during fill: conflict, zero sends, draft removed", async () => {
    const page = loadPage("https://duck.ai", (body, document, location) => {
      inThread("thread-aaaaaa")(body, document, location)
      return duckSurface({ onFill: (state) => {
        state.location.href = "https://duck.ai/c/thread-bbbbbb"
        state.location.pathname = "/c/thread-bbbbbb"
      } })(body, document, location)
    })
    const res = await duckChat(page)
    expect(res).toEqual({ ok: false,
      error: "BROWSER_CONVERSATION_CONFLICT", dispatched: false,
      errorStage: "conflict-thread-unproven" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
    const validated = validateExistingBrowserResponse(
      { requestId: "request-1", ...res }, "request-1", "chat-turn")
    expect(validated.dispatched).toBe(false)
    expect(validated.errorStage).toBe("conflict-thread-unproven")
  }, 30000)

  test("same-count foreign history during fill: conflict, zero sends", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      onFill: (state) => state.replaceAnswer(0, "FOREIGN ANSWER") }))
    const res = await duckChat(page)
    expect(res).toEqual({ ok: false,
      error: "BROWSER_CONVERSATION_CONFLICT", dispatched: false,
      errorStage: "conflict-thread-unproven" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)
})

describe("E33-2 completion drift never serves a foreign answer", () => {
  test("URL thread switch after the click: conflict dispatched", async () => {
    const page = loadPage("https://duck.ai", (body, document, location) => {
      inThread("thread-aaaaaa")(body, document, location)
      return duckSurface({ onSend: (state) => {
        setTimeout(() => {
          state.location.href = "https://duck.ai/c/thread-bbbbbb"
          state.location.pathname = "/c/thread-bbbbbb"
        }, 100)
      } })(body, document, location)
    })
    const res = await duckChat(page)
    expect(res).toEqual({ ok: false,
      error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
      errorStage: "conflict-thread-unproven" })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("foreign history prefix at completion: conflict dispatched", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      onSend: (state) => state.replaceAnswer(0, "FOREIGN ANSWER") }))
    const res = await duckChat(page)
    expect(res).toEqual({ ok: false,
      error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
      errorStage: "conflict-thread-unproven" })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("E33-2 proven continuity still serves the answer", () => {
  test("same thread identity throughout: answer served", async () => {
    const page = loadPage("https://duck.ai", (body, document, location) => {
      inThread("thread-aaaaaa")(body, document, location)
      return duckSurface()(body, document, location)
    })
    const res = await duckChat(page)
    expect(res).toEqual(
      { ok: true, text: "Answer to: hi", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("first send creating the thread id: answer served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      onSend: (state) => {
        state.location.href = "https://duck.ai/c/thread-newone"
        state.location.pathname = "/c/thread-newone"
      } }))
    const res = await duckChat(page)
    expect(res).toEqual(
      { ok: true, text: "Answer to: hi", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("E33-2 monitor/CLI guidance follows the dispatch stamp", () => {
  const conflict = (dispatched) => Object.assign(
    new Error("BROWSER_CONVERSATION_CONFLICT: thread drift"),
    { innerStage: "conflict-thread-unproven", dispatched,
      ...(dispatched ? { dispatchAttempted: true }
        : { notDispatched: true }) })
  test("dispatched drift: do-not-resend in monitor and CLI", () => {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn",
      error: conflict(true) })
    expect(event.detail.innerStage).toBe("conflict-thread-unproven")
    expect(event.detail.cause).toBe("conversation-conflict")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(nextStepForCode("BROWSER_CONVERSATION_CONFLICT",
      conflict(true), "conflict-thread-unproven"))
      .toContain("do not resend this turn")
  })
  test("not-dispatched drift: start-new guidance kept", () => {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn",
      error: conflict(false) })
    expect(event.detail.cause).toBe("conversation-conflict")
    expect(event.detail.nextAction).toBe("start-new-conversation")
    expect(nextStepForCode("BROWSER_CONVERSATION_CONFLICT",
      conflict(false), "conflict-thread-unproven"))
      .toContain("nothing was dispatched")
  })
})
