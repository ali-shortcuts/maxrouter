// Bug-hunt cycle 20, fixer lane B regression (finding H2):
// the content-script deadline was not hard. clampTimeout raised
// any budget to a 1000 ms floor, waitFor sampled before checking
// expiry, and picker/identity scans ran unchecked, so a send
// click could dispatch after the host deadline had expired and
// the host could retry -- a duplicate send. The budget is now
// never raised, waitFor checks expiry before its first sample,
// every mutating picker/identity/fill/new-chat/toggle step
// re-checks expiry, and the send click re-checks immediately
// before dispatch. Expiry pre-dispatch fails proven
// not-dispatched: BROWSER_UI_TIMEOUT, existing closed-enum
// stage op-deadline, field timeoutMs.
// Fixture evidence only: a minimal DOM shim with a controllable
// clock runs the real extension/content.js; no real site,
// sign-in, or live claim.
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
  get isConnected() {
    for (let node = this; node; node = node.parentElement)
      if (node === this.ownerDocument?.body) return true
    return false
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

// Controllable clock: fake now = real elapsed + offset, so real
// polling still advances time and a fixture hook can jump the
// offset past the op deadline at an exact step.
function loadPage(build) {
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
  const location = { origin: "https://duck.ai", pathname: "/",
    href: "https://duck.ai/" }
  const clock = { offset: 0, start: Date.now() }
  const state = build(body, document, clock)
  for (const el of [body, ...body.querySelectorAll("*")])
    el.ownerDocument ??= document
  let listener = null
  class FakeDate extends Date {
    static now() { return clock.start + clock.offset
      + (Date.now() - clock.start) }
  }
  const context = vm.createContext({
    document,
    location,
    Date: FakeDate,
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
  return { op, state, clock }
}

// Duck surface: picker trigger + checked row, composer whose
// input reveals an Ask send button; send appends one answer.
// Hooks jump the clock at exact steps: onTriggerClick (picker
// open), onFill (composer input with our prompt), and
// expireOnSendProof (send isConnected read in the pre-click
// live-composer proof, after the send wait sampled it).
function duckSurface({ onTriggerClick = null, onFill = null,
  expireOnSendProof = false } = {}) {
  return (body, document, clock) => {
    const state = { sends: 0, rowClicks: 0, triggerClicks: 0 }
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    const trigger = new El("button",
      { "data-testid": "model-picker-button", "aria-expanded": "false" },
      "Model X")
    const setMenu = (open) => {
      menu.style.display = open ? "block" : "none"
      trigger.setAttribute("aria-expanded", String(open))
    }
    trigger.onclick = () => {
      state.triggerClicks++
      setMenu(menu.style.display === "none")
      onTriggerClick?.(clock)
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenu(false)
    })
    const row = new El("button",
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": "true" }, "Model X")
    row.onclick = () => { state.rowClicks++; setMenu(false) }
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
    const slot = new El("span")
    let fillJumped = false
    composer.addEventListener("input", () => {
      if (composer.value && onFill && !fillJumped) {
        fillJumped = true
        onFill(clock)
      }
      let send = slot.children[0]
      if (composer.value && !send) {
        send = new El("button", { "aria-label": "Ask" }, "Ask")
        send.ownerDocument = document
        slot.append(send)
        if (expireOnSendProof) {
          let jumped = false
          Object.defineProperty(send, "isConnected", {
            get: () => {
              if (!jumped) { jumped = true; clock.offset += 60000 }
              return true
            } })
        }
        send.onclick = () => {
          state.sends++
          const prompt = composer.value
          composer.value = ""
          send.remove()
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
const chat = (page, timeoutMs) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: "hi", timeoutMs })

describe("H2 hard content deadline (source shape)", () => {
  test("clampTimeout never raises a supplied budget to a floor", () => {
    const clamp = contentJs.match(
      /const clampTimeout = \(value, fallback, max\) => \{[^}]+\}/)[0]
    expect(clamp).not.toContain("1000")
    expect(clamp).toContain("Math.floor(n)")
  })

  test("waitFor checks expiry before the first sample", () => {
    const waitFor = contentJs.slice(
      contentJs.indexOf("async function waitFor"))
    const expiry = waitFor.indexOf("if (Date.now() >= end) return null")
    const sample = waitFor.indexOf("const value = check()")
    expect(expiry).toBeGreaterThan(-1)
    expect(expiry).toBeLessThan(sample)
  })

  test("send click and picker/identity scans are deadline-gated", () => {
    const sendGate = contentJs.indexOf(
      "requireBeforeDeadline(deadline);\n      clickEl(send")
    expect(sendGate).toBeGreaterThan(-1)
    // Arena identity scan threads the deadline through.
    expect(contentJs).toContain(
      "async function scanPicker(dialog, deadline, guardFn, visit)")
    expect(contentJs).toContain(
      "await scanPicker(dialog, deadline, guardFn,")
    // Every mutating click site is gated (picker trigger/row,
    // Arena mode/modality/scope/dialog/select, DeepSeek toggle,
    // new-chat, send) plus fill/scan/wait checkpoints.
    const gates = contentJs.match(/requireBeforeDeadline\(deadline\)/g)
    expect(gates.length).toBeGreaterThanOrEqual(20)
  })
})

describe("H2 hard content deadline (behavior)", () => {
  test("sub-1000ms budget is not raised: expiry in picker stops pre-dispatch", async () => {
    // Budget 100 ms; opening the picker jumps the clock 500 ms.
    // The old 1000 ms floor would have selected, filled and
    // dispatched inside the raised budget.
    const page = loadPage(duckSurface({
      onTriggerClick: (clock) => { clock.offset += 500 } }))
    const res = await chat(page, 100)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_UI_TIMEOUT")
    expect(res.errorStage).toBe("op-deadline")
    expect(res.field).toBe("timeoutMs")
    expect(res.dispatched).toBe(false)
    expect(page.state.rowClicks).toBe(0)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("expiry during fill: op-deadline, draft removed, zero sends", async () => {
    const page = loadPage(duckSurface({
      onFill: (clock) => { clock.offset += 60000 } }))
    const res = await chat(page, 5000)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_UI_TIMEOUT")
    expect(res.errorStage).toBe("op-deadline")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("expiry after send-wait sample, before click: never dispatched", async () => {
    const page = loadPage(duckSurface({ expireOnSendProof: true }))
    const res = await chat(page, 5000)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_UI_TIMEOUT")
    expect(res.errorStage).toBe("op-deadline")
    expect(res.field).toBe("timeoutMs")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("legit in-budget chat still dispatches exactly once", async () => {
    const page = loadPage(duckSurface())
    const res = await chat(page, 20000)
    expect(res.ok).toBe(true)
    expect(res.dispatched).toBe(true)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("legit short-budget discovery that fits still succeeds", async () => {
    const page = loadPage(duckSurface())
    const res = await page.op({
      type: "maxrouter-op", op: "discover-models",
      siteId: "duckai", timeoutMs: 900 })
    expect(res.ok).toBe(true)
    expect(res.models).toEqual([{ label: "Model X", value: "model-x" }])
    expect(page.state.sends).toBe(0)
  }, 30000)
})
