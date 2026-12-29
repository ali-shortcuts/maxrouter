// Bug-hunt cycle 11, fixer lane A regressions (extension/content.js):
// - S1: pickerSelect trigger-label shortcut was value-blind. A
//   duplicate-label twin with a different value could be the
//   checked row while the trigger label matched the requested
//   model, and the turn dispatched to the wrong model. The
//   shortcut is proof only when label === value; otherwise the
//   picker opens and the checked row must prove label AND value,
//   and post-click trigger text proves nothing while a label
//   twin is rendered.
// - S2: ensureFreshThread treated "no answers" as a fresh
//   thread. A user-only thread (or unmatched/scrolled-out
//   answers) read as fresh and received the probe turn. Fresh
//   now requires the reviewed New Chat click plus an observable
//   transition into the empty shape, or fails closed
//   not-dispatched (new-chat / new-chat-settle).
// - S7: a pre-click clickEl validation throw at send time was
//   reclassified BROWSER_TURN_UNCERTAIN/dispatched, although no
//   click was delivered. Pre-click failures stay not-dispatched
//   with their exact stage (click-target) and our draft is
//   removed; only a throw from the click itself stays uncertain.
// Fixture evidence only: a minimal DOM shim runs the real
// extension/content.js; no real site, sign-in, or live claim.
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
  return (body, document) => {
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
        let send = slot.children[0]
        if (composer.value && !send) {
          send = new El("button", { "aria-label": "Ask" }, "Ask")
          send.ownerDocument = document
          slot.append(send)
          if (sendBehavior === "no-click") send.click = undefined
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

describe("S1 pickerSelect value proof", () => {
  test("duplicate-label twin checked: target value is selected, not shortcut", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      rows: [
        { label: "Model X", value: "model-x-free", checked: false },
        { label: "Model X", value: "model-x-pro", checked: true }
      ],
      triggerLabel: "Model X"
    }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x-free" })
    expect(res.ok).toBe(true)
    expect(page.state.rowClicks).toBe(1)
    expect(page.state.selected).toBe("model-x-free")
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("target already checked: picker verifies value, no row click", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      rows: [
        { label: "Model X", value: "model-x-free", checked: true },
        { label: "Model X", value: "model-x-pro", checked: false }
      ],
      triggerLabel: "Model X"
    }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x-free" })
    expect(res.ok).toBe(true)
    expect(page.state.triggerClicks).toBeGreaterThan(0)
    expect(page.state.rowClicks).toBe(0)
    expect(page.state.selected).toBe("model-x-free")
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("twin present, click lands trigger label only: fail picker-select, zero sends", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      rows: [
        { label: "Model X", value: "model-x-free", checked: false },
        { label: "Model X", value: "model-x-pro", checked: true }
      ],
      triggerLabel: "Model X",
      // Menu closes and trigger shows the label, but the checked
      // row stays the twin: label text cannot prove the value.
      onRowClick: (state, el, setMenu, trigger) => {
        trigger.textContent = "Model X"
        setMenu(false)
      }
    }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x-free" })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("picker-select")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.selected).toBe("model-x-pro")
  }, 30000)

  test("no twin, checked marker never set: trigger label still proves", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      rows: [
        { label: "Model X", value: "model-x", checked: true },
        { label: "Model Y", value: "model-y", checked: false }
      ],
      triggerLabel: "Model X",
      onRowClick: (state, el, setMenu, trigger) => {
        // The site clears the old checked marker but never sets
        // one on the target (H42-7: a stale checked twin would
        // be a checked conflict and rightly refuse); the exact
        // trigger label is the remaining proof.
        for (const other of el.parentElement.children)
          other.setAttribute("aria-checked", "false")
        trigger.textContent = el.textContent
        state.selected = el.getAttribute("data-testid")
        setMenu(false)
      }
    }))
    const res = await duckChat(page,
      { label: "Model Y", value: "model-y" })
    expect(res.ok).toBe(true)
    expect(page.state.selected).toBe("model-y")
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("label === value identity still opens the picker and proves the checked row (Gemma)", async () => {
    // D31-1 removed the trigger-label shortcut: even label ===
    // value must open the picker, because a duplicate-label twin
    // may be the checked row. The fixture therefore models a
    // real opening menu with the target row checked.
    const page = loadPage("https://gemmaai.online", (body, document) => {
      const state = { sends: 0, triggerClicks: 0 }
      const trigger = new El("button",
        { "aria-haspopup": "menu", "aria-expanded": "false" },
        "Gemma 4 26B")
      const menu = new El("div")
      menu.style.display = "none"
      trigger.onclick = () => {
        state.triggerClicks++
        const open = menu.style.display === "none"
        menu.style.display = open ? "block" : "none"
        trigger.setAttribute("aria-expanded", String(open))
      }
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          menu.style.display = "none"
          trigger.setAttribute("aria-expanded", "false")
        }
      })
      const row = new El("button",
        { role: "menuitem", "aria-checked": "true" }, "Gemma 4 26B")
      row.onclick = () => {
        menu.style.display = "none"
        trigger.setAttribute("aria-expanded", "false")
      }
      menu.append(row)
      const answers = new El("div")
      answers.append(new El("div",
        { class: "chat-markdown bg-transparent text-foreground" },
        "OLD GEMMA"))
      const composer = new El("textarea",
        { placeholder: "Ask Gemma AI" })
      const send = new El("button",
        { "aria-label": "Send message" }, "Send")
      send.disabled = true
      composer.addEventListener("input", () => {
        send.disabled = !composer.value
      })
      send.onclick = () => {
        state.sends++
        const prompt = composer.value
        composer.value = ""
        send.disabled = true
        setTimeout(() => {
          const leaf = new El("div",
            { class: "chat-markdown bg-transparent text-foreground" },
            `Gemma reply: ${prompt}`)
          leaf.ownerDocument = document
          answers.append(leaf)
        }, 50)
      }
      state.composer = composer
      state.send = send
      body.append(trigger, menu, answers, composer, send)
      return state
    })
    const res = await page.op({ type: "maxrouter-op", op: "chat-turn",
      siteId: "gemma",
      model: { label: "Gemma 4 26B", value: "Gemma 4 26B" },
      prompt: "hi gemma", timeoutMs: 20000 })
    expect(res.ok).toBe(true)
    expect(page.state.triggerClicks).toBeGreaterThan(0)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("S2 ensureFreshThread positive proof", () => {
  test("no answers but New Chat transition observed: dispatch in fresh thread", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 0, newChat: "replace-composer" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true })
    expect(res.ok).toBe(true)
    expect(page.state.newChatClicks).toBe(1)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("no answers and no New Chat control: fail new-chat, zero sends", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 0, newChat: "none" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("new-chat")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("no answers, New Chat click swallowed (user-only thread): fail new-chat-settle", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 0, newChat: "noop" }))
    // A user turn with no answer element: zero answers, old thread.
    page.body.append(new El("div", {}, "user: earlier prompt"))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true, timeoutMs: 2500 })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("new-chat-settle")
    expect(res.dispatched).toBe(false)
    expect(page.state.newChatClicks).toBe(1)
    expect(page.state.sends).toBe(0)
  }, 30000)

  // Superseded by cycle 18 Y2: answers disappearing with the
  // same composer and URL is disappearance evidence, not a
  // positive fresh-thread transition, so it now fails closed.
  test("prior answers cleared only: disappearance is not fresh proof", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      baselineAnswers: 1, newChat: "clear-answers" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" },
      { freshConversation: true, timeoutMs: 2500 })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("new-chat-settle")
    expect(res.dispatched).toBe(false)
    expect(page.state.newChatClicks).toBe(1)
    expect(page.state.sends).toBe(0)
  }, 30000)
})

describe("S7 pre-click send failure classification", () => {
  test("send disabled between resolve and click: not-dispatched click-target, draft removed", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "disabled-race" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("click-target")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("send control without a click method: not-dispatched click-target", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "no-click" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
    expect(res.errorStage).toBe("click-target")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("click handler throws after submit: still uncertain/dispatched send-click", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      sendBehavior: "throw" }))
    const res = await duckChat(page,
      { label: "Model X", value: "model-x" })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_TURN_UNCERTAIN")
    expect(res.errorStage).toBe("send-click")
    expect(res.dispatched).toBe(true)
    expect(page.state.sends).toBe(1)
  }, 30000)
})
