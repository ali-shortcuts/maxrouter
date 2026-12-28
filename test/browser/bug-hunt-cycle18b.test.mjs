// Bug-hunt cycle 18, fixer lane B regressions:
// - Y6: Title-Case/upper-case capability suffixes escaped router
//   classification. stripCapabilitySuffix matched exact case, so
//   "Auto \u00b7 Untested" / "Kimi Max (UNTESTED)" kept the forged
//   suffix and the end-anchored Auto / -max rules never fired,
//   presenting a router label as a named backend model. Suffix
//   matching is now case-insensitive (stacked variants included);
//   legitimately named models keep their name minus only the
//   suffix text and stay named.
// - Y2: ensureFreshThread accepted answers disappearing (same
//   composer, same URL) as fresh-thread proof. Fresh now needs a
//   positive transition (composer replaced, URL changed, or the
//   Arena Ask-followup -> Ask-anything flip) into the empty shape
//   held stable across samples; disappearance alone fails closed
//   new-chat-settle, not-dispatched.
// - Y3: dispatch proof read the filled composer element even
//   after a re-render detached/replaced it; the orphaned node
//   still held our prompt while the live composer differed.
//   Fill proof refuses a detached composer (composer-fill) and
//   the pre-click check re-verifies, with no await before the
//   click, that the filled composer is still connected and the
//   unique current composer and the send control is connected
//   (composer stage, not-dispatched, zero sends).
// Fixture evidence only: a minimal DOM shim runs the real
// extension/content.js; no real site, sign-in, or live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { classifyModelLabel, stripCapabilitySuffix }
  from "../../src/browser/model-identity.mjs"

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
    // Real browsers expose URL; the H63-4 pathname proof needs it.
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

// Duck surface: model-picker trigger, menuitemradio rows carrying
// data-testid values, composer whose send appends one answer.
function duckSurface({
  rows = [{ label: "Model X", value: "model-x", checked: true }],
  triggerLabel = "Model X",
  baselineAnswers = 1,
  onRowClick = null,
  newChat = "replace-composer",
  sendBehavior = "answer"
} = {}) {
  return (body, document, location) => {
    const state = { sends: 0, rowClicks: 0, triggerClicks: 0,
      newChatClicks: 0, selected: rows.find((r) => r.checked)?.value }
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    const trigger = new El("button",
      { "data-testid": "model-picker-button", "aria-expanded": "false" },
      triggerLabel)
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
    for (const row of rows) {
      const el = new El("button",
        { role: "menuitemradio", "data-testid": row.value,
          "aria-checked": String(row.checked === true) }, row.label)
      el.onclick = () => {
        state.rowClicks++
        if (onRowClick) { onRowClick(state, el, setMenu, trigger); return }
        for (const other of menu.children)
          other.setAttribute("aria-checked", String(other === el))
        trigger.textContent = row.label
        state.selected = row.value
        setMenu(false)
      }
      menu.append(el)
    }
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
    for (let i = 0; i < baselineAnswers; i++)
      appendAnswer(`OLD ANSWER ${i}`)
    state.answers = answers
    state.appendAnswer = appendAnswer
    const form = new El("form", { method: "post" })
    const slot = new El("span")
    const wireComposer = (composer) => {
      composer.addEventListener("input", () => {
        if (composer.value && !state.detached
          && (sendBehavior === "detach-on-input"
            || sendBehavior === "detach-on-send-read")) {
          const detach = () => {
            if (state.detached) return
            state.detached = true
            const fresh = wireComposer(
              new El("textarea", { name: "user-prompt" }))
            fresh.ownerDocument = document
            form.children = form.children.map(
              (c) => (c === composer ? fresh : c))
            fresh.parentElement = form
            composer.parentElement = null
            state.composer = fresh
            state.staleComposer = composer
          }
          if (sendBehavior === "detach-on-input") detach()
          else state.detachComposer = detach
        }
        let send = slot.children[0]
        if (composer.value && !send) {
          send = new El("button", { "aria-label": "Ask" }, "Ask")
          send.ownerDocument = document
          slot.append(send)
          if (sendBehavior === "no-click") send.click = undefined
          if (sendBehavior === "detach-on-send-read") {
            let disabledValue = false
            Object.defineProperty(send, "disabled", {
              get: () => { state.detachComposer?.(); return disabledValue },
              set: (v) => { disabledValue = v } })
          }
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
            setTimeout(() => appendAnswer(`Answer to: ${prompt}`), 50)
          }
        }
        if (!composer.value && send) send.remove()
      })
      return composer
    }
    state.composer = wireComposer(
      new El("textarea", { name: "user-prompt" }))
    form.append(state.composer, slot)
    if (newChat !== "none") {
      const button = new El("button", {}, "New Chat")
      button.onclick = () => {
        state.newChatClicks++
        if (newChat === "replace-composer") {
          const fresh = wireComposer(
            new El("textarea", { name: "user-prompt" }))
          fresh.ownerDocument = document
          form.children = form.children.map(
            (c) => (c === state.composer ? fresh : c))
          fresh.parentElement = form
          state.composer.parentElement = null
          state.composer = fresh
          answers.children = []
        } else if (newChat === "clear-answers") {
          answers.children = []
        } else if (newChat === "href") {
          answers.children = []
          // 80b1145b (sprint86 H63-4): query churn on the same
          // pathname is not a fresh transition; a genuine
          // URL-change fresh thread changes the pathname.
          location.pathname = "/fresh"
          location.href = "https://duck.ai/fresh"
        } else if (newChat === "transient") {
          const fresh = wireComposer(
            new El("textarea", { name: "user-prompt" }))
          fresh.ownerDocument = document
          form.children = form.children.map(
            (c) => (c === state.composer ? fresh : c))
          fresh.parentElement = form
          state.composer.parentElement = null
          state.composer = fresh
          answers.children = []
          // Old thread remounts a poll later: stability must
          // refuse to settle on the transient empty shape.
          setTimeout(() => appendAnswer("OLD ANSWER REMOUNTED"), 100)
        }
        // "noop": click swallowed / user-only thread stays put.
      }
      body.append(button)
    }
    body.append(trigger, menu, answers, form)
    return state
  }
}
const duckChat = (page, model, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai", model,
  prompt: "hi", timeoutMs: 20000, ...extra })


describe("Y6 Title-Case capability suffix router classification", () => {
  test("Auto/-max labels with cased suffixes classify as router", () => {
    for (const name of [
      "Auto \u00b7 Untested", "Auto (Untested)", "Auto \u00b7 UNTESTED",
      "Auto \u00b7 Tool Marker Proven (L4)",
      "Auto \u00b7 Tools Untested (Owner Enabled) \u00b7 Untested",
      "Kimi Max \u00b7 Untested", "Kimi-Max (Untested)",
      "MaxRouter \u00b7 Untested"
    ]) expect(classifyModelLabel({ site: "arena", name }).kind)
      .toBe("router")
  })

  test("legit named models keep their name and stay named", () => {
    expect(stripCapabilitySuffix("GPT-5 Mini \u00b7 Untested"))
      .toBe("GPT-5 Mini")
    expect(classifyModelLabel(
      { site: "arena", name: "GPT-5 Mini \u00b7 Untested" }).kind)
      .toBe("named")
    expect(classifyModelLabel(
      { site: "arena", name: "Claude Sonnet 4.5" }).kind).toBe("named")
    expect(classifyModelLabel(
      { site: "arena", name: "Automax" }).kind).toBe("named")
    // Arena Auto/-max conventions stay Arena-only off-site.
    expect(classifyModelLabel(
      { site: "duckai", name: "Auto \u00b7 Untested" }).kind)
      .toBe("named")
    expect(stripCapabilitySuffix("Model (L4 Tool Proven)"))
      .toBe("Model")
    expect(stripCapabilitySuffix("\u00b7 Untested")).toBe("")
  })
})

describe("Y2 fresh-thread positive proof", () => {
  test("URL-change transition settles fresh and dispatches", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 1, newChat: "href" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true })
    expect(res.ok).toBe(true)
    expect(page.state.newChatClicks).toBe(1)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("composer-replaced transition settles fresh and dispatches", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 1, newChat: "replace-composer" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true })
    expect(res.ok).toBe(true)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("transient empty shape remounting old answers never settles", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 1, newChat: "transient" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true, timeoutMs: 2500 })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("new-chat-settle")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
  }, 30000)
})

describe("Y3 stale/detached composer dispatch proof", () => {
  test("composer detached during fill: composer-fill, zero sends", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "detach-on-input" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("composer-fill")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("composer replaced after fill: composer stage, zero sends", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "detach-on-send-read" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("composer")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    // Live composer untouched; our draft removed from stale node.
    expect(page.state.composer.value).toBe("")
    expect(page.state.staleComposer.value).toBe("")
  }, 30000)

  test("connected current composer still dispatches exactly once", async () => {
    const page = loadPage("https://duck.ai", duckSurface({}))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" })
    expect(res.ok).toBe(true)
    expect(page.state.sends).toBe(1)
  }, 30000)
})
