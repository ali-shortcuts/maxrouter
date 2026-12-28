// Bug hunt cycle 43a regression (extension/content.js):
// H42-1 a duplicate chat-turn delivered while a chat turn was
// already in flight in the tab replied BROWSER_CONVERSATION_BUSY
// with dispatched:false -- a resend invite while the original
// turn may already be sent. A chat duplicate of an in-flight
// chat now fails BROWSER_TURN_UNCERTAIN, dispatched:true, at the
// existing op-in-flight stage (do not resend, wait for the
// original / inspect the tab); non-chat duplicates keep the
// proven not-dispatched busy refusal.
// H42-2 vacuous-history dispatch evidence was not bound to this
// thread: switching after the click to a foreign thread earned
// the evidence from ITS empty composer / busy / streaming
// answer, and the foreign answer was served as ours. Evidence
// now counts only on the exact composer element that held our
// prompt (still the unique current composer at serving, with no
// unbound thread identity), or from our own prompt echo newly
// visible in the thread; otherwise the turn fails dispatched
// BROWSER_CONVERSATION_CONFLICT at conflict-thread-unproven
// (do not resend), never served. Fixture evidence only: a
// minimal DOM shim runs the real extension/content.js; no live
// claim.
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
const PROMPT = "please explain quasars simply"
const duckChat = (page, prompt = PROMPT) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt, timeoutMs: 20000 })
const conflictDispatched = { ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
  errorStage: "conflict-thread-unproven" }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe("H42-1 duplicate delivery while a turn is in flight", () => {
  test("duplicate chat-turn: uncertain dispatched, never a resend invite", async () => {
    const page = loadPage("https://duck.ai",
      duckSurface({ answerDelayMs: 600,
        onSend: (state, prompt) => state.appendUserBubble(prompt) }))
    const original = duckChat(page)
    await sleep(250) // original is in flight, answer not landed
    const duplicate = await duckChat(page)
    expect(duplicate).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "op-in-flight" })
    expect(await original).toEqual(
      { ok: true, text: `Answer to: ${PROMPT}`, dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("discover duplicate during a chat: proven busy refusal kept", async () => {
    const page = loadPage("https://duck.ai",
      duckSurface({ answerDelayMs: 600,
        onSend: (state, prompt) => state.appendUserBubble(prompt) }))
    const original = duckChat(page)
    await sleep(250)
    const duplicate = await page.op({
      type: "maxrouter-op", op: "discover-models", siteId: "duckai",
      timeoutMs: 5000 })
    expect(duplicate).toEqual({ ok: false,
      error: "BROWSER_CONVERSATION_BUSY", dispatched: false,
      errorStage: "op-in-flight" })
    expect((await original).ok).toBe(true)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H42-2 vacuous evidence is bound to this thread/prompt", () => {
  test("switch to empty foreign thread, then its answer: conflict, not served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        // Foreign thread: fresh empty composer, its own thread
        // id, zero answers at first -- the old evidence legs
        // (composerEmpty + exact empty history, identity bind)
        // all fired on this foreign shape.
        state.replaceComposer()
        state.location.href = "https://duck.ai/c/thread-foreign"
        state.location.pathname = "/c/thread-foreign"
        setTimeout(() => state.appendAnswer("FOREIGN ANSWER"), 500)
      } }))
    const res = await duckChat(page)
    expect(res).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("foreign streaming answer growth earns no evidence: conflict", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        state.replaceComposer()
        state.appendAnswer("Foreign partial")
        setTimeout(() =>
          state.replaceAnswer(0, "Foreign partial answer complete"), 500)
      } }))
    const res = await duckChat(page)
    expect(res).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("evidence earned, then switch to foreign answer: conflict", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        // Our composer clears against the exact empty baseline
        // (no corroborating evidence, H79-1), and before our
        // answer lands the
        // tab switches to a foreign thread with a static answer.
        setTimeout(() => {
          state.replaceComposer()
          state.appendAnswer("FOREIGN ANSWER")
        }, 600)
      } }))
    const res = await duckChat(page)
    expect(res).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine remount with our prompt echo visible: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        // First send creates the thread view: composer remounts,
        // our user bubble shows the exact prompt, then the
        // answer lands.
        state.replaceComposer()
        state.appendUserBubble(prompt)
        state.location.href = "https://duck.ai/c/thread-ours"
        state.location.pathname = "/c/thread-ours"
        setTimeout(() =>
          state.appendAnswer(`Answer to: ${prompt}`), 400)
      } }))
    const res = await duckChat(page)
    expect(res).toEqual(
      { ok: true, text: `Answer to: ${PROMPT}`, dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine fresh thread, same composer: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      onSend: (state, prompt) => state.appendUserBubble(prompt) }))
    const res = await duckChat(page)
    expect(res).toEqual(
      { ok: true, text: `Answer to: ${PROMPT}`, dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})
