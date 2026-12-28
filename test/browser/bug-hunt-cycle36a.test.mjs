// Bug hunt cycle 36a regression (extension/content.js +
// src/browser/ui.mjs):
// D35-1 thread continuity was vacuous on an empty baseline
// (0 -> 1 verifies zero baseline hashes) and on a single-answer
// baseline in the virtualized shape (1 -> 1, offset one, also
// zero hashes): a static foreign/pre-existing answer in a
// thread switched to after the send click was served as this
// turn's reply. A vacuous completion proof with no thread
// identity proven before the click now demands observed
// dispatch evidence (busy against exact baseline history,
// busy beside a streaming prefix-exact answer, candidate
// prefix growth, or prompt echo; composer-clear evidence was
// time-boxed to two polls by cycle 80 H79-1 -- a switch
// reusing the composer element makes its empty state true in
// the foreign thread too); without it the turn fails
// dispatched BROWSER_CONVERSATION_CONFLICT at
// conflict-thread-unproven (do not resend), never served.
// D35-2 reconciliation read an unknown error count as zero:
// inspectTurnState's bounded error-count read fell back to 0 on
// timeout/throw, so landed/draft proofs could pass on a tab
// actually showing a refusal banner. An unreadable count now
// voids the snapshot (null, fail-closed uncertain in every
// caller); preflightCheck fails closed the same way instead of
// passing into dispatch. Fixture evidence only: a minimal DOM
// shim runs the real extension/content.js; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { inspectTurnState, preflightCheck }
  from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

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

// Duck surface: checked model row, configurable baseline answers,
// composer whose send clears synchronously. answerMode decides
// what the site does after the click: "append" lands our answer
// 50 ms later, "replace" rewrites the last answer 50 ms later
// (virtualized/single-element shape), "none" lands nothing (the
// onSend hook stages the foreign static answer instead).
function duckSurface({ baselineAnswers = ["OLD ANSWER"],
  onSend = null, answerMode = "append" } = {}) {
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
    for (const text of baselineAnswers) appendAnswer(text)
    state.replaceAnswer = (index, text) => {
      leaves[index].ownText = text
    }
    state.appendAnswer = appendAnswer
    state.appendUserBubble = (text) => {
      const bubble = new El("div", { class: "user-bubble" }, text)
      bubble.ownerDocument = document
      body.append(bubble)
      return bubble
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
          onSend?.(state)
          if (answerMode === "append")
            setTimeout(() => appendAnswer(`Answer to: ${prompt}`), 50)
          else if (answerMode === "replace")
            setTimeout(() =>
              state.replaceAnswer(leaves.length - 1,
                `Answer to: ${prompt}`), 50)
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
const conflictDispatched = { ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
  errorStage: "conflict-thread-unproven" }

describe("D35-1 vacuous continuity never serves a foreign answer", () => {
  test("empty baseline, static foreign answer after click: conflict dispatched", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: [], answerMode: "none",
      onSend: (state) => state.appendAnswer("FOREIGN ANSWER") }))
    const res = await duckChat(page)
    expect(res).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("empty baseline, foreign answer plus a new thread id: still conflict", async () => {
    // An identity first appearing beside the static answer is
    // not continuity proof; only pre-click identity or observed
    // dispatch evidence is.
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: [], answerMode: "none",
      onSend: (state) => {
        state.location.href = "https://duck.ai/c/thread-foreign"
        state.location.pathname = "/c/thread-foreign"
        state.appendAnswer("FOREIGN ANSWER")
      } }))
    const res = await duckChat(page)
    expect(res).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("single-answer baseline, static foreign replacement: conflict dispatched", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["OLD ANSWER"], answerMode: "none",
      onSend: (state) => state.replaceAnswer(0, "FOREIGN ANSWER") }))
    const res = await duckChat(page)
    expect(res).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("D35-1 genuine vacuous-shape turns still serve", () => {
  test("empty baseline, echo shows then answer lands: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: [],
      onSend: (state) => state.appendUserBubble("hi") }))
    const res = await duckChat(page)
    expect(res).toEqual(
      { ok: true, text: "Answer to: hi", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("single-answer virtualized replacement after echo: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["OLD ANSWER"], answerMode: "replace",
      onSend: (state) => state.appendUserBubble("hi") }))
    const res = await duckChat(page)
    expect(res).toEqual(
      { ok: true, text: "Answer to: hi", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("empty baseline, streaming prefix growth: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: [], answerMode: "none",
      onSend: (state) => {
        state.appendAnswer("Partial")
        setTimeout(() =>
          state.replaceAnswer(0, "Partial answer complete"), 400)
      } }))
    const res = await duckChat(page)
    expect(res).toEqual({ ok: true,
      text: "Partial answer complete", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

// ---- D35-2: unknown error count is never zero ----
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", error: ".err" }
function fakePage({ errorCount = 0 } = {}) {
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn) =>
        fn({ isContentEditable: false, value: "", innerText: "" }),
      evaluateAll: async (fn, arg) => fn([], arg),
      nth: () => control(),
      first: () => control(),
      ...extra
    }
    return locator
  }
  return {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === SELECTORS.assistant)
        return control({ count: async () => 1,
          nth: () => control({ innerText: async () => "Answer" }) })
      if (selector === SELECTORS.error)
        return control({ count: async () => {
          if (typeof errorCount === "function") return errorCount()
          return errorCount
        } })
      if (selector === SELECTORS.busy)
        return control({ evaluateAll: async (fn) => fn([]) })
      return control()
    }
  }
}

describe("D35-2 unknown error count fails closed", () => {
  test("inspectTurnState: throwing error count voids the snapshot", async () => {
    const page = fakePage({ errorCount: () => {
      throw new Error("Execution context was destroyed") } })
    expect(await inspectTurnState(page, SELECTORS)).toBeNull()
  })

  test("inspectTurnState: non-integer error count voids the snapshot", async () => {
    expect(await inspectTurnState(
      fakePage({ errorCount: Number.NaN }), SELECTORS)).toBeNull()
    expect(await inspectTurnState(
      fakePage({ errorCount: -1 }), SELECTORS)).toBeNull()
  })

  test("inspectTurnState: proven counts still read exactly", async () => {
    const clear = await inspectTurnState(
      fakePage({ errorCount: 0 }), SELECTORS)
    expect(clear.errors).toBe(0)
    expect(clear.answers).toBe(1)
    expect(clear.lastAnswer).toBe("Answer")
    const refused = await inspectTurnState(
      fakePage({ errorCount: 2 }), SELECTORS)
    expect(refused.errors).toBe(2)
  })

  test("inspectTurnState: no error selector is reviewed absence, still 0", async () => {
    const { error, ...noError } = SELECTORS
    const state = await inspectTurnState(
      fakePage({ errorCount: () => { throw new Error("unused") } }),
      noError)
    expect(state.errors).toBe(0)
  })

  test("preflightCheck: unreadable error count fails closed, nothing sent", async () => {
    const page = fakePage({ errorCount: () => {
      throw new Error("Execution context was destroyed") } })
    const error = await preflightCheck(page, siteById("gemma"),
      SELECTORS).then(() => null, (e) => e)
    expect(error.message).toContain("BROWSER_SITE_ERROR")
    expect(error.message).toContain("could not verify")
    expect(error.message).toContain("nothing was sent")
    expect(error.message).toContain("phase: preflight")
  })

  test("preflightCheck: proven zero errors still passes", async () => {
    const result = await preflightCheck(fakePage({ errorCount: 0 }),
      siteById("gemma"), SELECTORS)
    expect(result.ok).toBe(true)
    expect(result.checks.error).toBe(false)
  })
})
