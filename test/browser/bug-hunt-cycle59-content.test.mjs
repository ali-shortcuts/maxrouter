// Bug hunt cycle 59 regression (extension/content.js):
// H58-2 Gemma sole aria-haspopup=menu trigger was assumed the
// model picker: an account/profile menu was catalogued as
// models and its rows could be clicked. Account-named/chrome/
// far triggers are unproven (picker-trigger), a foreign
// account menu is refused as a catalogue (picker-discover /
// picker-select), account rows are never listed or clicked,
// and a lone footer row beside real models still discovers.
// H58-7 DeepSeek foreign named Send won the send proof by name
// alone; named send must be the rightmost row icon
// (deepseek-send-named-foreign otherwise).
// H58-8 New-chat link href/target were unvalidated; foreign,
// javascript:, new-tab and download links are never clicked
// (new-chat), same-origin same-tab links still work.
// H58-9 answer extraction included hidden text, dropped link
// text, glued table cells, lost PRE indent and dropped plain
// Copy/Edit lines; shared extraction fixes all three paths.
// H58-4 a foreign composer attachment was invisible: it is
// now refused (composer-attachment) before selection, fresh
// thread and dispatch, never sent or destroyed; the attach
// affordance alone is not an attachment. Fixture evidence
// only; no live claim.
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
  get childNodes() { return [...(this.ownText
      ? [{ nodeType: 3, textContent: this.ownText }] : []),
      ...this.children] }
  cloneNode(deep) {
    const copy = new El(this.tagName, Object.fromEntries(this.attrs),
      this.ownText)
    copy.style = { ...this.style }
    copy.value = this.value
    copy.ownerDocument = this.ownerDocument
    if (deep) for (const child of this.children)
      copy.append(child.cloneNode(true))
    return copy
  }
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
      visibility: "visible", opacity: "", position: "static",
      color: "", backgroundColor: "", borderColor: "",
      borderTopColor: "", outlineColor: "", boxShadow: "",
      fill: "", stroke: "", animationName: "none", cursor: "",
      ...(el.style ?? {})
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

const PROMPT = "please explain quasars simply"

// ---- Gemma surface builder ----
function gemmaPage({ triggerText = "Gemma 4 26B", triggerInHeader = false,
  rows = ["Gemma 4 26B", "Llama Free"] } = {}) {
  return loadPage("https://gemmaai.online", (body, document) => {
    const state = { triggerClicks: 0, rowClicks: [] }
    // type="button": the trigger sits inside the composer form,
    // and a default-type button there is a submit control whose
    // click would submit the draft (H68-1 refuses it); a
    // human-usable picker trigger is never a submit control.
    const trigger = new El("button",
      { type: "button", "aria-haspopup": "menu",
        "aria-expanded": "false" }, triggerText)
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    trigger.onclick = () => {
      state.triggerClicks++
      menu.style.display = menu.style.display === "none" ? "block" : "none"
      trigger.setAttribute("aria-expanded",
        String(menu.style.display !== "none"))
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        menu.style.display = "none"
        trigger.setAttribute("aria-expanded", "false")
      }
    })
    for (const label of rows) {
      const row = new El("div", { role: "menuitem" }, label)
      row.onclick = () => state.rowClicks.push(label)
      menu.append(row)
    }
    const form = new El("form", { method: "post" })
    const composer = new El("textarea", { placeholder: "Ask Gemma AI" })
    const send = new El("button",
      { "aria-label": "Send message" }, "Send")
    send.disabled = true
    form.append(composer, send)
    if (triggerInHeader) {
      const header = new El("header")
      header.append(trigger)
      body.append(header, menu, form)
    } else {
      form.append(trigger)
      body.append(menu, form)
    }
    state.trigger = trigger
    return state
  })
}
const gemmaDiscover = (page) => page.op({
  type: "maxrouter-op", op: "discover-models", siteId: "gemma",
  timeoutMs: 5000 })

describe("H58-2 Gemma sole menu trigger is not proof of the model picker", () => {
  test("sole Account trigger: picker-trigger, never opened", async () => {
    const page = gemmaPage({ triggerText: "Account",
      rows: ["Settings", "Sign out"] })
    expect(await gemmaDiscover(page)).toEqual({ ok: false,
      error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
      errorStage: "picker-trigger" })
    expect(page.state.triggerClicks).toBe(0)
    expect(page.state.rowClicks).toEqual([])
  }, 30000)

  test("sole person-name trigger in header: picker-trigger, never opened", async () => {
    const page = gemmaPage({ triggerText: "Ali Example",
      triggerInHeader: true, rows: ["Profile", "Sign out"] })
    expect(await gemmaDiscover(page)).toEqual({ ok: false,
      error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
      errorStage: "picker-trigger" })
    expect(page.state.triggerClicks).toBe(0)
    expect(page.state.rowClicks).toEqual([])
  }, 30000)

  test("near trigger opening an account menu: foreign catalogue refused, no row click", async () => {
    const page = gemmaPage({ triggerText: "Ali Example",
      rows: ["Settings", "Billing", "Sign out"] })
    expect(await gemmaDiscover(page)).toEqual({ ok: false,
      error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
      errorStage: "picker-discover" })
    expect(page.state.rowClicks).toEqual([])
  }, 30000)

  test("selecting an account row label never clicks it", async () => {
    const page = gemmaPage({ triggerText: "Ali Example",
      rows: ["Settings", "Sign out"] })
    const res = await page.op({ type: "maxrouter-op", op: "chat-turn",
      siteId: "gemma", model: { label: "Sign out", value: "Sign out" },
      prompt: PROMPT, timeoutMs: 5000 })
    expect(res.ok).toBe(false)
    expect(res.dispatched).toBe(false)
    expect(page.state.rowClicks).toEqual([])
  }, 30000)

  test("real models beside a lone Settings footer still discover, footer unlisted", async () => {
    const page = gemmaPage({
      rows: ["Gemma 4 26B", "Llama Free", "Settings"] })
    const res = await gemmaDiscover(page)
    expect(res.ok).toBe(true)
    expect(res.models.map((m) => m.label))
      .toEqual(["Gemma 4 26B", "Llama Free"])
  }, 30000)
})

// ---- DeepSeek surface builder ----
function deepseekPage({ namedFirst = false, richAnswer = false } = {}) {
  return loadPage("https://chat.deepseek.com", (body, document) => {
    const state = { sends: 0, foreignClicks: 0 }
    const composer = new El("textarea",
      { placeholder: "Message DeepSeek" })
    const toggle = (label, on) => {
      const el = new El("button", {}, label)
      el.style = { color: on ? "rgb(0, 0, 255)" : "rgb(0, 0, 0)" }
      return el
    }
    const attach = new El("button", { "aria-label": "Attach" })
    const named = new El("button", { "aria-label": "Send" })
    const unnamed = new El("button", {})
    const answers = new El("div", { id: "answers" })
    const appendAnswer = (build) => {
      const wrap = new El("div")
      build(wrap)
      wrap.append(new El("button", {}, "Read aloud"),
        new El("button", {}, "Usage cost 0"))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    appendAnswer((wrap) => wrap.append(new El("p", {}, "First answer.")))
    const dispatch = () => {
      state.sends++
      const prompt = composer.value
      composer.value = ""
      const bubble = new El("div", {}, prompt)
      bubble.ownerDocument = document
      body.append(bubble)
      setTimeout(() => appendAnswer((wrap) => {
        if (!richAnswer) {
          wrap.append(new El("p", {}, `Answer to: ${prompt}`))
          return
        }
        const hidden = new El("span", { "aria-hidden": "true" },
          "HIDDEN SECRET")
        const p = new El("p", {}, "See ")
        p.append(new El("a", { href: "https://example.com/docs" },
          "the docs"))
        const table = new El("table")
        const row = new El("tr")
        row.append(new El("td", {}, "alpha"), new El("td", {}, "1"))
        table.append(row)
        wrap.append(hidden, p, table,
          new El("pre", {}, "def f():\n    return 1"),
          new El("p", {}, "Copy"), new El("p", {}, "Edit"),
          new El("button", {}, "Copy"))
      }), 50)
    }
    if (namedFirst) {
      named.onclick = () => { state.foreignClicks++ }
      unnamed.onclick = dispatch
      body.append(answers, composer, toggle("DeepThink", false),
        toggle("Search", true), named, attach, unnamed)
    } else {
      named.onclick = dispatch
      body.append(answers, composer, toggle("DeepThink", false),
        toggle("Search", true), attach, named)
    }
    state.composer = composer
    return state
  })
}

describe("H58-7 DeepSeek foreign named Send never wins the proof", () => {
  test("named Send left of the real unnamed send: named-foreign refusal", async () => {
    const page = deepseekPage({ namedFirst: true })
    expect(await page.op({ type: "maxrouter-op",
      op: "discover-models", siteId: "deepseek",
      timeoutMs: 10000 })).toEqual({ ok: false,
      error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
      errorStage: "deepseek-send-named-foreign" })
    expect(page.state.foreignClicks).toBe(0)
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("named Send as rightmost row icon still discovers", async () => {
    const page = deepseekPage()
    const res = await page.op({ type: "maxrouter-op",
      op: "discover-models", siteId: "deepseek", timeoutMs: 5000 })
    expect(res.ok).toBe(true)
    expect(res.models).toHaveLength(4)
  }, 30000)
})

// ---- Duck surface builder ----
function duckPage({ newChat = null, attachment = null,
  attachOnFill = false, richAnswer = false } = {}) {
  return loadPage("https://duck.ai", (body, document, location) => {
    const state = { sends: 0, newChatClicks: 0, removeClicks: 0,
      location }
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
    const form = new El("form",
      { class: "composer-form", method: "post" })
    let composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    const appendAnswer = () => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" })
      if (richAnswer) {
        const hidden = new El("span", {}, "HIDDEN SECRET")
        hidden.style.display = "none"
        const sr = new El("span", { class: "sr-only" }, "SR SECRET")
        const p = new El("p", {}, "See ")
        p.append(new El("a", { href: "https://example.com/docs" },
          "the docs"))
        const table = new El("table")
        const head = new El("tr")
        head.append(new El("th", {}, "Name"), new El("th", {}, "Value"))
        const rowEl = new El("tr")
        rowEl.append(new El("td", {}, "alpha"), new El("td", {}, "1"))
        table.append(head, rowEl)
        leaf.append(hidden, sr, p, table,
          new El("pre", {}, "def f():\n    return 1"),
          new El("p", {}, "Copy"), new El("p", {}, "Edit"),
          new El("button", {}, "Copy"))
      } else {
        leaf.append(new El("p", {}, "Quasars are bright cores."))
      }
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    let armed = false
    const wireComposer = (el) => {
      el.addEventListener("input", () => {
        if (!el.value || armed) return
        armed = true
        if (attachOnFill) {
          const chip = new El("div", { class: "attachment-chip" },
            "report.pdf")
          chip.ownerDocument = document
          form.append(chip)
          state.chip = chip
        }
        const send = new El("button", { "aria-label": "Ask" }, "Ask")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.sends++
          el.value = ""
          send.remove()
          setTimeout(appendAnswer, 50)
        }
      })
    }
    wireComposer(composer)
    form.append(composer, slot)
    if (attachment === "chip") {
      const chip = new El("div", { class: "attachment-chip" })
      chip.append(new El("span", {}, "report.pdf"))
      const remove = new El("button",
        { "aria-label": "Remove attachment" }, "x")
      remove.onclick = () => { state.removeClicks++ }
      chip.append(remove)
      form.append(chip)
      state.chip = chip
    } else if (attachment === "file-input") {
      const input = new El("input", { type: "file" })
      input.files = [{ name: "report.pdf" }]
      form.append(input)
      state.fileInput = input
    } else if (attachment === "affordance") {
      form.append(new El("button",
        { "aria-label": "Attach file", class: "attachment-btn" }))
    }
    body.append(trigger, menu, answers, form)
    if (newChat) {
      const link = new El("a", newChat, "New chat")
      link.onclick = () => {
        state.newChatClicks++
        location.href = "https://duck.ai/chat/new-thread"
        location.pathname = "/chat/new-thread"
        const fresh = new El("textarea", { name: "user-prompt" })
        fresh.ownerDocument = document
        composer.remove()
        composer = fresh
        state.composer = fresh
        wireComposer(fresh)
        form.append(fresh)
      }
      body.append(link)
      state.newChatLink = link
    }
    state.composer = composer
    state.form = form
    return state
  })
}
const duckChat = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000, ...extra })

describe("H58-8 New-chat link destination is validated before any click", () => {
  for (const [name, attrs] of [
    ["foreign origin", { href: "https://evil.example/new" }],
    ["javascript href", { href: "javascript:alert(1)" }],
    ["new-tab target", { href: "/", target: "_blank" }],
    ["download link", { href: "/", download: "" }]
  ]) {
    test(`${name}: refused at new-chat, link never clicked`, async () => {
      const page = duckPage({ newChat: attrs })
      expect(await duckChat(page, { freshConversation: true }))
        .toEqual({ ok: false, error: "BROWSER_LAYOUT_CHANGED",
          dispatched: false, errorStage: "new-chat" })
      expect(page.state.newChatClicks).toBe(0)
      expect(page.state.sends).toBe(0)
    }, 30000)
  }

  test("same-origin same-tab link still opens the fresh thread", async () => {
    const page = duckPage({ newChat: { href: "/" } })
    const res = await duckChat(page, { freshConversation: true })
    expect(res.ok).toBe(true)
    expect(res.dispatched).toBe(true)
    expect(page.state.newChatClicks).toBe(1)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H58-4 foreign composer attachment is seen and refused", () => {
  test("attachment chip beside empty draft: refused, chip untouched", async () => {
    const page = duckPage({ attachment: "chip" })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
      errorStage: "composer-attachment" })
    expect(page.state.sends).toBe(0)
    expect(page.state.removeClicks).toBe(0)
    expect(page.state.chip.parentElement).not.toBeNull()
  }, 30000)

  test("staged file input: refused, selection untouched", async () => {
    const page = duckPage({ attachment: "file-input" })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
      errorStage: "composer-attachment" })
    expect(page.state.sends).toBe(0)
    expect(page.state.fileInput.files).toHaveLength(1)
  }, 30000)

  test("attachment staged during fill: sync refusal, only our draft removed", async () => {
    const page = duckPage({ attachOnFill: true })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
      errorStage: "composer-attachment" })
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
    expect(page.state.chip.parentElement).not.toBeNull()
  }, 30000)

  test("fresh thread never destroys a staged attachment", async () => {
    const page = duckPage({ attachment: "chip",
      newChat: { href: "/" } })
    expect(await duckChat(page, { freshConversation: true }))
      .toEqual({ ok: false, error: "BROWSER_CHAT_NOT_EMPTY",
        dispatched: false, errorStage: "composer-attachment" })
    expect(page.state.newChatClicks).toBe(0)
    expect(page.state.chip.parentElement).not.toBeNull()
  }, 30000)

  test("attach affordance alone is not an attachment: turn serves", async () => {
    const page = duckPage({ attachment: "affordance" })
    const res = await duckChat(page)
    expect(res.ok).toBe(true)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H58-9 answer extraction fidelity", () => {
  test("Duck selector path: hidden out, link/table/PRE/Copy-Edit kept", async () => {
    const page = duckPage({ richAnswer: true })
    const res = await duckChat(page)
    expect(res.ok).toBe(true)
    expect(res.text).toBe([
      "See the docs", "",
      "Name | Value",
      "alpha | 1", "",
      "def f():",
      "    return 1", "",
      "Copy", "",
      "Edit"
    ].join("\n"))
    expect(res.text).not.toContain("SECRET")
  }, 30000)

  test("DeepSeek path: hidden out, link/table/PRE/Copy-Edit kept", async () => {
    const page = deepseekPage({ richAnswer: true })
    const res = await page.op({ type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek",
      model: { label: "DeepSeek Chat (Search on)",
        value: "deepseek-chat:search-on+deepthink-off" },
      prompt: PROMPT, timeoutMs: 20000 })
    expect(res.ok).toBe(true)
    expect(res.text).toBe([
      "See the docs", "",
      "alpha | 1", "",
      "def f():",
      "    return 1", "",
      "Copy", "",
      "Edit"
    ].join("\n"))
    expect(res.text).not.toContain("SECRET")
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H58-9 Arena extraction path", () => {
  test("hidden out, link/table/PRE/Copy-Edit kept, trio chrome removed", async () => {
    const page = loadPage("https://arena.ai", (body, document) => {
      const state = { sends: 0 }
      const mode = new El("div",
        { role: "combobox", "aria-label": "Mode" }, "Chat")
      const modality = new El("button",
        { "aria-label": "Modality: Text" }, "Modality: Text")
      const modelTrigger = new El("button",
        { "aria-label": "Model" }, "Model")
      const dialog = new El("div",
        { role: "dialog", "aria-label": "Mention a model" })
      dialog.style.display = "none"
      dialog.append(new El("input", { "aria-label": "Search models" }),
        new El("div", { role: "option", "aria-selected": "true" },
          "Model X"))
      modelTrigger.onclick = () => {
        dialog.style.display =
          dialog.style.display === "none" ? "block" : "none"
      }
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") dialog.style.display = "none"
      })
      const composer = new El("textarea",
        { "aria-label": "Ask anything" })
      const slot = new El("span")
      let armed = false
      composer.addEventListener("input", () => {
        if (!composer.value || armed) return
        armed = true
        const send = new El("button",
          { "aria-label": "Send message" }, "Send message")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.sends++
          const prompt = composer.value
          composer.value = ""
          composer.setAttribute("aria-label", "Ask followup")
          send.remove()
          const bubble = new El("div", {}, prompt)
          bubble.ownerDocument = document
          body.append(bubble)
          setTimeout(() => {
            const wrap = new El("div")
            const hidden = new El("span",
              { "aria-hidden": "true" }, "HIDDEN SECRET")
            const p = new El("p", {}, "See ")
            p.append(new El("a",
              { href: "https://example.com/docs" }, "the docs"))
            const table = new El("table")
            const row = new El("tr")
            row.append(new El("td", {}, "alpha"),
              new El("td", {}, "1"))
            table.append(row)
            wrap.append(hidden, p, table,
              new El("pre", {}, "def f():\n    return 1"),
              new El("p", {}, "Copy"), new El("p", {}, "Edit"),
              new El("button", {}, "Like"),
              new El("button", {}, "Dislike"),
              new El("button", {}, "Copy"))
            body.append(wrap)
            for (const el of wrap.querySelectorAll("*"))
              el.ownerDocument = document
          }, 50)
        }
      })
      body.append(mode, modality, modelTrigger, dialog, composer, slot)
      return state
    })
    const res = await page.op({ type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Model X", value: "Model X" },
      prompt: PROMPT, timeoutMs: 20000 })
    expect(res.ok).toBe(true)
    expect(res.text).toBe([
      "See the docs",
      "alpha | 1",
      "def f():",
      "    return 1",
      "Copy",
      "Edit"
    ].join("\n"))
    expect(res.text).not.toContain("SECRET")
    expect(page.state.sends).toBe(1)
  }, 30000)
})
