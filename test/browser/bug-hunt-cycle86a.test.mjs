// Bug hunt cycle 86 lane A regressions:
// H85-1 (extension/content.js) foreign answer on one shared
// hash: a single-answer baseline ("OK") growing to two, or a
// two-answer baseline in the virtualized same-count shape
// verifying only its last hash, passed the completion history
// proof on that one shared hash alone -- no prompt echo, no
// dispatch-bound evidence -- so a foreign thread carrying the
// same short answer had its answer served as this turn's. A
// verified segment with fewer than two distinct hashes or
// under 32 distinct-answer characters is now weak and demands
// the same dispatch-bound/echo proof as the vacuous shape.
// H85-2 (src/browser/ui.mjs, sites.mjs) Duck New Chat substring
// clicks history: the mapped button:has-text("New Chat")
// resolution had no exact-label/history-list guard, so a
// larger history entry "New Chat ideas" won area ranking and,
// alone, was clicked open. Substring-mapped New Chat now
// resolves exact-label-only outside history lists (filtered
// before ranking) and is re-proved before the click.
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { usableVisible } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")
const PROMPT = "please explain quasars simply"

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
    state.setAnswer = (index, text) => { leaves[index].ownText = text }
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



describe("H85-1 one shared hash never serves a foreign answer", () => {
  test("single shared short answer, wholesale foreign answer, no echo: conflict", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["OK"], answerMode: "none",
      onSend: (state) => {
        setTimeout(() => state.appendAnswer(
          "FOREIGN THREAD ANSWER"), 400)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("two-answer virtualized shape verifying only the shared last hash: conflict", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["An earlier long answer about tides.", "OK"],
      answerMode: "none",
      onSend: (state) => {
        setTimeout(() => {
          state.setAnswer(0, "OK")
          state.setAnswer(1, "FOREIGN THREAD ANSWER")
        }, 400)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("two short distinct answers are still weak history: conflict without echo", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["OK", "Yes"], answerMode: "none",
      onSend: (state) => {
        setTimeout(() => state.appendAnswer(
          "FOREIGN THREAD ANSWER"), 400)
      } }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine turn on a weak baseline with prompt echo: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["OK"], answerMode: "none",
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

  test("genuine virtualized turn on a weak segment with prompt echo: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["An earlier long answer about tides.", "OK"],
      answerMode: "none",
      onSend: (state, prompt) => {
        state.appendUserBubble(prompt)
        setTimeout(() => {
          state.setAnswer(0, "OK")
          state.setAnswer(1, "Quasars are bright galactic cores.")
        }, 400)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.",
      dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("strong distinct history still serves without echo or busy", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: ["Tides follow the Moon around Earth.",
        "Quasars shine from distant galactic cores."],
      answerMode: "none",
      onSend: (state) => {
        setTimeout(() => state.appendAnswer(
          "A genuine later answer with no echo staged."), 400)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "A genuine later answer with no echo staged.",
      dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H85-2 substring New Chat never resolves a history entry", () => {
  const duck = siteById("duckai")
  const node = (id, text, w, h, extra = {}) => ({
    id, innerText: text, textContent: text,
    getBoundingClientRect: () => ({ left: 0, right: w, top: 0,
      bottom: h, width: w, height: h }),
    matches: () => false,
    getAttribute: (name) => extra.attrs?.[name] ?? null,
    parentElement: null,
    getRootNode: () => null,
    closest: (selector) => extra.inHistory ? { tagName: "UL" } : null,
    readOnly: false
  })
  const pageWith = (nodes) => {
    const locators = nodes.map((n) => ({
      node: n,
      filter: () => locators[0],
      count: async () => nodes.length,
      nth: (i) => locators[i],
      evaluate: async (fn, arg) => fn(n, arg)
    }))
    const target = {
      filter: () => target,
      count: async () => nodes.length,
      nth: (i) => locators[i],
      evaluate: async (fn, arg) => fn(nodes[0], arg)
    }
    locators.forEach((locator) => { locator.filter = () => locator })
    return { page: { locator: () => target }, locators, target }
  }
  const opts = { stage: "new-chat", settleMs: 300,
    exactTextLabel: "New Chat" }

  test("mapped Duck selector is the substring form under guard", () => {
    expect(duck.selectors.newChat)
      .toBe('button:has-text("New Chat")')
  })

  test("larger history entry loses to the smaller exact control", async () => {
    const { page, locators } = pageWith([
      node("real", "New Chat", 90, 36),
      node("history", "New Chat ideas", 260, 44)])
    expect(await usableVisible(page, duck.selectors.newChat, opts))
      .toBe(locators[0])
  })

  test("history entry alone resolves to nothing, never clicked", async () => {
    const { page } = pageWith([
      node("history", "New Chat ideas", 260, 44)])
    await expect(usableVisible(page, duck.selectors.newChat, opts))
      .rejects.toThrow(/BROWSER_LAYOUT_CHANGED/)
  })

  test("exact label inside a history list is not the control", async () => {
    const { page } = pageWith([
      node("history", "New Chat", 260, 44, { inHistory: true })])
    await expect(usableVisible(page, duck.selectors.newChat, opts))
      .rejects.toThrow(/BROWSER_LAYOUT_CHANGED/)
  })

  test("aria-current exact label is not the control", async () => {
    const { page } = pageWith([
      node("current", "New Chat", 260, 44,
        { attrs: { "aria-current": "page" } })])
    await expect(usableVisible(page, duck.selectors.newChat, opts))
      .rejects.toThrow(/BROWSER_LAYOUT_CHANGED/)
  })

  test("exact control with reviewed shortcut suffix still resolves", async () => {
    const { page, target } = pageWith([
      node("real", "New Chat \u2318\u21e7U", 140, 36)])
    expect(await usableVisible(page, duck.selectors.newChat, opts))
      .toBe(target)
  })
})
