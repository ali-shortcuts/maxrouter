// Bug hunt cycle 80 lane A regression (extension/content.js):
// H79-1 foreign answer after thread switch on a vacuous
// baseline: the composer element was reused by the foreign
// thread, so composer-clear observed against baseline history
// earned dispatch evidence and the foreign thread's answer
// (no busy, no prompt echo, no thread identity, wholesale
// appearance) was served as this turn's reply. Composer-clear
// is not thread-bound proof over a quiet gap: it now binds
// only a candidate first seen within two polls of the clear
// sample; a later candidate on a vacuous completion proof
// demands corroboration bound to this turn (busy against
// baseline/streaming prefix, streaming prefix growth, or
// prompt echo), else dispatched
// BROWSER_CONVERSATION_CONFLICT / conflict-thread-unproven.
// H79-5 unscoped Send candidates: a foreign enabled "Send"
// (e.g. a same-origin feedback form submit) was the sole
// candidate while the real composer Send was disabled, and
// was clicked. Send candidates are now scoped to the
// composer neighbourhood: a candidate owned by a form that
// does not contain the composer, inside page chrome/dialog
// away from the composer, or (with layout) far from the
// composer is never a candidate; the turn then fails
// not-dispatched at the send stage with our draft removed.
// Fixture evidence only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")
const PROMPT = "please explain quasars simply"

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

// Duck surface with an empty baseline. onFill fires on the
// fill input event (auto-send / manual-send staging);
// sendDelayMs delays the Send control so the verify window
// can be staged deterministically; onSend stages the
// post-click thread (remount, switch, foreign answer).
function duckSurface({ onSend = null, onFill = null,
  answerMode = "append", answerDelayMs = 50,
  sendDelayMs = 0, baselineAnswers = [] } = {}) {
  return (body, document, location) => {
    const state = { sends: 0, fills: 0, location, body, document }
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
    for (const text of baselineAnswers) appendAnswer(text)
    state.replaceLastAnswer = (text) => { leaves.at(-1).ownText = text }
    state.appendUserBubble = (text) => {
      const bubble = new El("div", { class: "user-bubble" }, text)
      bubble.ownerDocument = document
      body.append(bubble)
      return bubble
    }
    state.appendUserBubbleParts = (parts) => {
      const bubble = new El("div", { class: "user-bubble" })
      for (const part of parts) bubble.append(new El("p", {}, part))
      bubble.ownerDocument = document
      for (const el of bubble.querySelectorAll("*"))
        el.ownerDocument = document
      body.append(bubble)
      return bubble
    }
    // An editable draft box carrying text: never echo evidence.
    state.appendTextboxLeaf = (text) => {
      const box = new El("div",
        { role: "textbox", contenteditable: "true" }, text)
      box.isContentEditable = true
      box.ownerDocument = document
      body.append(box)
      return box
    }
    state.appendStop = () => {
      const stop = new El("button",
        { "aria-label": "Stop generating" }, "Stop")
      stop.ownerDocument = document
      body.append(stop)
      return stop
    }
    let fillers = []
    state.addFillers = (count) => {
      for (let i = 0; i < count; i++) {
        const filler = new El("div", {}, `filler ${i}`)
        filler.ownerDocument = document
        fillers.push(filler)
        body.append(filler)
      }
    }
    state.removeFillers = () => {
      for (const filler of fillers) filler.remove()
      fillers = []
    }
    // A thread switch / remount: the filled composer element
    // is gone and a fresh empty composer stands in its place.
    state.replaceComposer = () => {
      state.composer.remove()
      const fresh = new El("textarea", { name: "user-prompt" })
      fresh.ownerDocument = document
      body.append(fresh)
      state.composer = fresh
      return fresh
    }
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    const showSend = () => {
      if (slot.children[0]) return
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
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
    composer.addEventListener("input", () => {
      if (!composer.value) {
        if (!sendDelayMs && slot.children[0]) slot.children[0].remove()
        return
      }
      state.fills++
      onFill?.(state, composer.value)
      if (sendDelayMs) setTimeout(showSend, sendDelayMs)
      else if (composer.value) showSend()
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  }
}

const duckChat = (page, prompt = PROMPT, timeoutMs = 20000) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt, timeoutMs })
const conflictDispatched = { ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
  errorStage: "conflict-thread-unproven" }


describe("H79-1 vacuous baseline: stale composer-clear never serves", () => {
  test("composer reused by foreign thread, wholesale foreign answer: conflict, never served", async () => {
    // Hunter A4 shape: click clears the composer, the user
    // switches thread 400 ms later, the SPA reuses the same
    // composer element, the URL carries no thread id, and the
    // foreign thread's answer appears with no busy marker and
    // no prompt echo. Clear-against-baseline was the only
    // evidence and it is not bound to the candidate's thread.
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        setTimeout(() => state.appendAnswer(
          "FOREIGN THREAD ANSWER"), 400)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("single-answer virtualized wholesale replacement after clear only: conflict", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["OLD ANSWER"], answerMode: "none",
      onSend: (state) => {
        setTimeout(() => state.replaceLastAnswer(
          "FOREIGN THREAD ANSWER"), 400)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine fast answer inside the clear window: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        setTimeout(() => state.appendAnswer(
          "Quasars are bright galactic cores."), 50)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.",
      dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine turn with prompt echo bubble: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.appendUserBubble(prompt)
        setTimeout(() => state.appendAnswer(
          "Quasars are bright galactic cores."), 400)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.",
      dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine turn with busy marker against baseline: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        const stop = state.appendStop()
        setTimeout(() => {
          stop.remove()
          state.appendAnswer("Quasars are bright galactic cores.")
        }, 500)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.",
      dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine streaming prefix growth beside same composer: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        state.appendAnswer("Quasars are")
        setTimeout(() => state.replaceLastAnswer(
          "Quasars are bright galactic cores."), 500)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.",
      dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

// Duck surface whose real Send stays disabled while a foreign
// enabled "Send" sits in a same-origin feedback form (hunter
// A2), or whose real Ask is enabled inside the composer form
// beside that foreign form.
function foreignSendSurface({ realSendEnabled }) {
  return (body, document, location) => {
    const state = { sends: 0, foreignClicks: 0, location }
    const trigger = new El("button",
      { "data-testid": "model-picker-button",
        "aria-expanded": "false" }, "Model X")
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
    const composer = new El("textarea", { name: "user-prompt" })
    const composerForm = new El("form",
      { action: "https://duck.ai/", method: "post" })
    const realSend = new El("button",
      realSendEnabled ? {} : { disabled: "true" }, "Send")
    if (!realSendEnabled) realSend.disabled = true
    realSend.onclick = () => {
      state.sends++
      const prompt = composer.value
      composer.value = ""
      const bubble = new El("div", { class: "user-bubble" }, prompt)
      bubble.ownerDocument = document
      body.append(bubble)
      setTimeout(() => appendAnswer(
        "Quasars are bright galactic cores."), 300)
    }
    composerForm.append(composer, realSend)
    const feedback = new El("form",
      { action: "https://duck.ai/feedback", method: "post" })
    const foreign = new El("button", { type: "submit" }, "Send")
    foreign.onclick = () => { state.foreignClicks++ }
    feedback.append(foreign)
    state.composer = composer
    body.append(trigger, menu, answers, composerForm, feedback)
    return state
  }
}

describe("H79-5 Send candidates are scoped to the composer", () => {
  test("foreign feedback-form Send is never clicked while real Send is disabled", async () => {
    const page = loadPage("https://duck.ai",
      foreignSendSurface({ realSendEnabled: false }))
    // H25-11 (80b1145b): no fixed send-wait cap -- a disabled
    // real Send may enable late inside the budget, so the wait
    // runs to the caller deadline and expiry is op-deadline,
    // never a layout verdict. The foreign Send is still never
    // clicked and nothing is dispatched.
    const res = await duckChat(page, PROMPT, 4000)
    expect(page.state.foreignClicks).toBe(0)
    expect(page.state.sends).toBe(0)
    expect(res.ok).toBe(false)
    expect(res.dispatched).toBe(false)
    expect(res.error).toBe("BROWSER_UI_TIMEOUT")
    expect(res.errorStage).toBe("op-deadline")
    // Our staged draft was removed, never left for a resend.
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("real Send inside the composer form serves beside a foreign form Send", async () => {
    const page = loadPage("https://duck.ai",
      foreignSendSurface({ realSendEnabled: true }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.",
      dispatched: true })
    expect(page.state.foreignClicks).toBe(0)
    expect(page.state.sends).toBe(1)
  }, 30000)
})
