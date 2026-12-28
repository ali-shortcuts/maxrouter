// Bug hunt cycle 55 regression (extension/content.js):
// H54-1 the temporal prompt-echo latch was unbound: it
// survived a thread switch after the user bubble landed, so
// the foreign thread's answer was served on evidence from
// the dispatched thread. The latch now binds the thread
// identity, composer element and bubble element(s) observed
// with the transition; a switch after latch invalidates it
// and serving fails dispatched BROWSER_CONVERSATION_CONFLICT
// / conflict-thread-unproven (do not resend), while a
// same-thread echo (including a composer remount that keeps
// the bound bubble) still serves. Draft/textbox leaves are
// not echo, and a truncated baseline scan proves no
// exact-leg increase.
// H54-5 fill/verify-window dispatch was laundered
// not-dispatched: a site auto-send on the fill input/change
// events, or a manual send in the shared tab during the
// send wait / selection re-proof, left errors stamped
// dispatched:false (draft mismatch, busy, layout, gate,
// deadline) that invite a host resend duplicating the turn.
// Corroborated dispatch evidence (prompt gone empty from
// the filled element plus busy / moved history / newly
// visible echo), and a proven prompt simply gone empty,
// now fail BROWSER_TURN_UNCERTAIN dispatched:true at the
// exact stage; a refill over corroborated evidence never
// happens. Proven pre-dispatch (exact draft still held)
// keeps its not-dispatched verdict. Fixture evidence only.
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
  sendDelayMs = 0 } = {}) {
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

const duckChat = (page, prompt = PROMPT) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt, timeoutMs: 20000 })
const conflictDispatched = { ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
  errorStage: "conflict-thread-unproven" }

describe("H54-1 temporal echo latch is bound to the dispatched thread", () => {
  test("thread switch after latch (bubble replaced): conflict, never served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.replaceComposer()
        const bubble = state.appendUserBubble(prompt)
        // The latch lands on the first poll; then the user
        // switches to a foreign thread carrying its own
        // bubble for the same prompt beside its own answer.
        setTimeout(() => {
          bubble.remove()
          state.replaceComposer()
          state.appendUserBubble(prompt)
          state.appendAnswer("FOREIGN ANSWER BODY")
        }, 600)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("thread identity switch after latch: conflict, never served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.location.href = "https://duck.ai/c/thread-aaaaaa"
        state.location.pathname = "/c/thread-aaaaaa"
        state.replaceComposer()
        state.appendUserBubble(prompt)
        setTimeout(() => {
          state.location.href = "https://duck.ai/c/thread-bbbbbb"
          state.location.pathname = "/c/thread-bbbbbb"
          state.appendAnswer("FOREIGN ANSWER BODY")
        }, 600)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("body-leg latch, composer replaced by switch: conflict, never served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state) => {
        state.replaceComposer()
        // Multi-leaf bubble: body leg only, no exact leaf.
        state.appendUserBubbleParts(
          ["please explain quasars", "simply"])
        setTimeout(() => {
          state.replaceComposer()
          state.appendAnswer("FOREIGN ANSWER BODY")
        }, 600)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("same-thread echo, remount after latch keeps bubble: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.replaceComposer()
        state.appendUserBubble(prompt)
        setTimeout(() => state.replaceComposer(), 600)
        setTimeout(() => state.appendAnswer(
          "Quasars are bright galactic cores."), 900)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("draft/textbox leaf is not prompt echo: conflict, never served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.replaceComposer()
        state.appendTextboxLeaf(prompt)
        setTimeout(() => state.appendAnswer(
          "FOREIGN ANSWER BODY"), 400)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("truncated baseline scan proves no exact-leg echo: conflict", async () => {
    const page = loadPage("https://duck.ai", (body, document, location) => {
      const state = duckSurface({
        answerMode: "none",
        onSend: (sent) => {
          sent.removeFillers()
          sent.replaceComposer()
          setTimeout(() => sent.appendAnswer(
            "FOREIGN ANSWER BODY"), 400)
        } })(body, document, location)
      // The prompt bubble already sits in the thread at
      // baseline, but the page is too large to scan, so the
      // baseline exact count is unknown -- not zero.
      state.appendUserBubble(PROMPT)
      state.addFillers(5001)
      return state
    })
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 60000)
})

describe("H54-5 fill/verify-window dispatch is never not-dispatched", () => {
  test("manual send during send wait: uncertain dispatched at send stage", async () => {
    let staged = false
    const page = loadPage("https://duck.ai", duckSurface({
      sendDelayMs: 400,
      onFill: (state, prompt) => {
        if (staged) return
        staged = true
        // The user sends the filled prompt themselves while
        // MaxRouter waits for the Send control.
        setTimeout(() => {
          state.composer.value = ""
          state.appendUserBubble(prompt)
          state.appendAnswer("Manual answer body")
        }, 100)
      } }))
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "send" })
    expect(page.state.sends).toBe(0)
    expect(page.state.fills).toBe(1)
  }, 30000)

  test("proven prompt gone empty in verify window: uncertain, do not resend", async () => {
    let staged = false
    const page = loadPage("https://duck.ai", duckSurface({
      sendDelayMs: 400,
      onFill: (state) => {
        if (staged) return
        staged = true
        // No busy/answer/echo sampled yet: a manual send with
        // a late marker and a wipe are indistinguishable.
        setTimeout(() => { state.composer.value = "" }, 100)
      } }))
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "send" })
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("site auto-send on fill input: uncertain at composer-fill, no refill", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      onFill: (state, prompt) => {
        // The site submits on the input event itself and
        // clears the composer before fill proof can land.
        state.composer.value = ""
        state.appendUserBubble(prompt)
        state.appendAnswer("Auto-sent answer body")
      } }))
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "composer-fill" })
    expect(page.state.sends).toBe(0)
    expect(page.state.fills).toBe(1)
  }, 30000)

  test("busy with exact draft still held: proven not-dispatched", async () => {
    let staged = false
    const page = loadPage("https://duck.ai", duckSurface({
      sendDelayMs: 400,
      onFill: (state) => {
        if (staged) return
        staged = true
        setTimeout(() => state.appendStop(), 100)
      } }))
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_CONVERSATION_BUSY", dispatched: false,
      errorStage: "conversation-busy" })
    expect(page.state.sends).toBe(0)
    // Our proven draft was removed by the pre-dispatch catch.
    expect(page.state.composer.value).toBe("")
  }, 30000)
})
