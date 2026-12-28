// Sprint 86 content/arena residuals regressions:
// H63-12 Gemma Attach catalogue, H68-7/H38-9 picker search/menu
// scope, H38-2 baseline-before-select, H63-4 fresh-thread proof,
// H25-11 send-wait cap, H38-7/Y25 completion draft, H25-6 Arena
// discovery restore, H63-13 draft guard before mode flip,
// H68-10/H13 answer extraction, D35-12/H42-8/H42-9 Arena driver
// stamps, evidence truncation. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { ArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { classifyArenaMenuCapture }
  from "../../src/browser/arena-evidence.mjs"

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")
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
    this.shadowRoot = null
    this._root = null
    this.isConnected = true
  }
  attachShadow() {
    const host = this
    const root = { host, children: [],
      append(...nodes) {
        for (const node of nodes) {
          node.parentElement = null
          node._root = root
          node.ownerDocument ??= host.ownerDocument
          root.children.push(node)
        }
        return root
      } }
    this.shadowRoot = root
    return root
  }
  getRootNode() { return this._root ?? this.ownerDocument ?? null }
  get childNodes() {
    return [...(this.ownText
      ? [{ nodeType: 3, textContent: this.ownText }] : []),
      ...this.children]
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
    this.isConnected = false
  }
  cloneNode(deep) {
    const copy = new El(this.tagName,
      Object.fromEntries(this.attrs), this.ownText)
    copy.style = { ...this.style }
    copy.value = this.value
    copy.ownerDocument = this.ownerDocument
    if (deep) for (const child of this.children)
      copy.append(child.cloneNode(true))
    return copy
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
  if (simple === "*") return true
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
function loadPage(build, origin = "https://duck.ai", pathname = "/") {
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
  const location = { origin, pathname, href: `${origin}${pathname}` }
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
      pointerEvents: "auto", overflow: "visible",
      overflowX: "visible", overflowY: "visible",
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
  return { op, state }
}


// ---- Gemma surface builder ----
function gemmaPage({ triggerLabel = "Gemma 4 26B",
  rows = [["Gemma 4 26B", true]], extra = null,
  sendDelayMs = 0, nextDraft = false } = {}) {
  return loadPage((body, document) => {
    const state = { sends: 0, triggerClicks: 0, rowClicks: 0 }
    const trigger = new El("button",
      { "aria-haspopup": "menu", "aria-expanded": "false" },
      triggerLabel)
    const menu = new El("div", { role: "menu" })
    menu.style.display = "none"
    for (const [label, checked] of rows) {
      const row = new El("div",
        { role: "menuitem", "aria-checked": String(checked) }, label)
      row.onclick = () => {
        state.rowClicks++
        menu.style.display = "none"
        trigger.setAttribute("aria-expanded", "false")
      }
      menu.append(row)
    }
    trigger.onclick = () => {
      state.triggerClicks++
      menu.style.display =
        menu.style.display === "none" ? "block" : "none"
      trigger.setAttribute("aria-expanded",
        String(menu.style.display === "block"))
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        menu.style.display = "none"
        trigger.setAttribute("aria-expanded", "false")
      }
    })
    const composer = new El("textarea",
      { placeholder: "Ask Gemma" })
    const send = new El("button",
      { "aria-label": "Send message" }, "")
    if (sendDelayMs) {
      send.style.display = "none"
      setTimeout(() => { send.style.display = "block" }, sendDelayMs)
    }
    send.onclick = () => {
      state.sends++
      const prompt = composer.value
      composer.value = ""
      const bubble = new El("div", {}, prompt)
      bubble.ownerDocument = document
      body.append(bubble)
      if (nextDraft)
        setTimeout(() => { composer.value = "my next draft" }, 200)
      setTimeout(() => {
        const answer = new El("div",
          { class: "chat-markdown bg-transparent text-foreground" },
          "Gemma answer text.")
        answer.ownerDocument = document
        body.append(answer)
      }, 100)
    }
    body.append(trigger, menu, composer, send)
    state.menu = menu
    state.composer = composer
    state.trigger = trigger
    extra?.(body, document, state)
    return state
  }, "https://gemmaai.online")
}
const gemmaDiscover = (page, timeoutMs = 10000) => page.op({
  type: "maxrouter-op", op: "discover-models", siteId: "gemma",
  timeoutMs })
const gemmaChat = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "gemma",
  model: { label: "Gemma 4 26B", value: "Gemma 4 26B" },
  prompt: "hello gemma prompt", timeoutMs: 20000, ...extra })

describe("H63-12 Gemma Attach menu is never a catalogue", () => {
  test("sole Attach trigger is not opened as the model picker", async () => {
    const page = gemmaPage({ triggerLabel: "Attach",
      rows: [["Upload file", false], ["Add photo", false]] })
    const res = await gemmaDiscover(page, 2500)
    expect(res.ok).toBe(false)
    expect(res.dispatched).toBe(false)
    expect(page.state.triggerClicks).toBe(0)
    expect(page.state.rowClicks).toBe(0)
  }, 30000)

  test("attach rows under a model trigger are a foreign menu", async () => {
    const page = gemmaPage({
      rows: [["Upload file", false], ["Add photo", false],
        ["Take photo", false]] })
    const res = await gemmaDiscover(page)
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("picker-discover")
    expect(res.dispatched).toBe(false)
    expect(page.state.rowClicks).toBe(0)
  }, 30000)
})

describe("H68-7/H38-9 picker search and menu scope", () => {
  test("prefilled picker search narrows: catalogue incomplete", async () => {
    const page = gemmaPage({ extra: (body, document, state) => {
      const search = new El("input",
        { type: "search", "aria-label": "Search models" })
      search.value = "Gemma 4"
      state.menu.append(search)
    } })
    const res = await gemmaDiscover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("picker-discover")
    expect(res.dispatched).toBe(false)
  }, 30000)

  test("rows across two menu containers are unscoped", async () => {
    const page = gemmaPage({ extra: (body, document, state) => {
      const foreign = new El("div", { role: "menu" })
      foreign.append(new El("div",
        { role: "menuitem", "aria-checked": "false" }, "Foreign Row"))
      const open = state.trigger.onclick
      state.trigger.onclick = () => {
        open()
        for (const el of [foreign, ...foreign.querySelectorAll("*")])
          el.ownerDocument = document
        body.append(foreign)
      }
    } })
    const res = await gemmaDiscover(page)
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("picker-discover")
    expect(res.dispatched).toBe(false)
  }, 30000)
})

describe("H38-2 thread switch during selection", () => {
  test("switch in the picker refuses before fill/dispatch", async () => {
    const page = loadPage((body, document, location) => {
      const state = { sends: 0 }
      const trigger = new El("button",
        { "data-testid": "model-picker-button",
          "aria-expanded": "false" }, "Model A")
      const menu = new El("div", { id: "menu" })
      menu.style.display = "none"
      const row = new El("button",
        { role: "menuitemradio", "data-testid": "model-a",
          "aria-checked": "true" }, "Model A")
      menu.append(row)
      trigger.onclick = () => {
        // The tab switches thread while the picker opens.
        location.href = "https://duck.ai/chat/bbbbbbbb"
        location.pathname = "/chat/bbbbbbbb"
        menu.style.display = "block"
        trigger.setAttribute("aria-expanded", "true")
      }
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") menu.style.display = "none"
      })
      const form = new El("form", { method: "post" })
      const composer = new El("textarea", { name: "user-prompt" })
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.onclick = () => { state.sends++ }
      form.append(composer, send)
      body.append(trigger, menu, form)
      state.composer = composer
      return state
    }, "https://duck.ai", "/chat/aaaaaaaa")
    const res = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
      model: { label: "Model A", value: "model-a" },
      prompt: "hi", timeoutMs: 10000 })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(res.errorStage).toBe("conflict-thread-unproven")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.composer.value).toBe("")
  }, 30000)
})

describe("H63-4 fresh-thread proof", () => {
  test("same-thread query churn is not a fresh transition", async () => {
    const page = loadPage((body, document, location) => {
      const state = { sends: 0, linkClicks: 0 }
      const link = new El("a", { href: "/" }, "New Chat")
      link.onclick = () => {
        state.linkClicks++
        location.href = "https://duck.ai/chat/aaaaaaaa?y=2"
      }
      const trigger = new El("button",
        { "data-testid": "model-picker-button",
          "aria-expanded": "false" }, "Model A")
      const form = new El("form", { method: "post" })
      const composer = new El("textarea", { name: "user-prompt" })
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.onclick = () => { state.sends++ }
      form.append(composer, send)
      body.append(link, trigger, form)
      return state
    }, "https://duck.ai", "/chat/aaaaaaaa")
    const res = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
      model: { label: "Model A", value: "model-a" },
      prompt: "hi", timeoutMs: 3000, freshConversation: true })
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("new-chat-settle")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
  }, 30000)
})

describe("H25-11 send wait and H38-7/Y25 completion draft", () => {
  test("Send rendering after the old 5s cap still dispatches", async () => {
    const page = gemmaPage({ sendDelayMs: 5500 })
    const res = await gemmaChat(page)
    expect(res.ok).toBe(true)
    expect(res.text).toBe("Gemma answer text.")
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("user next draft during generation does not poison", async () => {
    const page = gemmaPage({ nextDraft: true })
    const res = await gemmaChat(page)
    expect(res.ok).toBe(true)
    expect(res.text).toBe("Gemma answer text.")
    expect(page.state.sends).toBe(1)
    expect(page.state.composer.value).toBe("my next draft")
  }, 30000)
})

// ---- Arena content surface (mode/modality/picker) ----
function arenaContentPage({ draft = "" } = {}) {
  return loadPage((body, document) => {
    const state = { sends: 0, modeClicks: 0, modalityClicks: 0 }
    const mode = new El("div",
      { role: "combobox", "aria-label": "Mode" }, "Agent")
    const modeOptions = new El("div")
    modeOptions.style.display = "none"
    for (const name of ["Chat", "Agent"]) {
      const option = new El("div", { role: "option" }, name)
      option.onclick = () => {
        mode.ownText = name
        modeOptions.style.display = "none"
      }
      modeOptions.append(option)
    }
    mode.onclick = () => {
      state.modeClicks++
      modeOptions.style.display =
        modeOptions.style.display === "none" ? "block" : "none"
    }
    const modality = new El("button",
      { "aria-label": "Modality: Image" }, "Modality: Image")
    const modalityOptions = new El("div")
    modalityOptions.style.display = "none"
    for (const name of ["Text", "Image"]) {
      const option = new El("button", {}, name)
      option.onclick = () => {
        modality.setAttribute("aria-label", `Modality: ${name}`)
        modality.ownText = `Modality: ${name}`
        modalityOptions.style.display = "none"
      }
      modalityOptions.append(option)
    }
    modality.onclick = () => {
      state.modalityClicks++
      modalityOptions.style.display =
        modalityOptions.style.display === "none" ? "block" : "none"
    }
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
    composer.value = draft
    body.append(mode, modeOptions, modality, modalityOptions,
      modelTrigger, dialog, composer)
    state.mode = mode
    state.modality = modality
    state.composer = composer
    return state
  }, "https://arena.ai")
}

describe("H25-6/H63-13 Arena discovery surface", () => {
  test("discovery restores Mode and Modality after the read", async () => {
    const page = arenaContentPage()
    const res = await page.op({
      type: "maxrouter-op", op: "discover-models", siteId: "arena",
      timeoutMs: 15000 })
    expect(res.ok).toBe(true)
    expect(res.models).toEqual([{ label: "Model X", value: "Model X" }])
    expect(page.state.mode.ownText).toBe("Agent")
    expect(page.state.modality.getAttribute("aria-label"))
      .toBe("Modality: Image")
  }, 30000)

  test("draft guard runs before any mode flip", async () => {
    const page = arenaContentPage({ draft: "my unsent draft" })
    const res = await page.op({
      type: "maxrouter-op", op: "discover-models", siteId: "arena",
      timeoutMs: 10000 })
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("composer-draft")
    expect(res.dispatched).toBe(false)
    expect(page.state.modeClicks).toBe(0)
    expect(page.state.modalityClicks).toBe(0)
    expect(page.state.mode.ownText).toBe("Agent")
    expect(page.state.composer.value).toBe("my unsent draft")
  }, 30000)
})

// ---- DeepSeek duplicate body (H68-10) + answer lines (H13) ----
function deepseekPage({ deepThinkStyle = null } = {}) {
  return loadPage((body, document) => {
    const state = { sends: 0, toggleClicks: 0 }
    const composer = new El("textarea",
      { placeholder: "Message DeepSeek" })
    const toggle = (label, on) => {
      const el = new El("button", {}, label)
      el.style = { color: on ? "rgb(0, 0, 255)" : "rgb(0, 0, 0)" }
      if (label === "DeepThink" && deepThinkStyle)
        el.style = deepThinkStyle
      el.onclick = () => { state.toggleClicks++ }
      return el
    }
    const attach = new El("button", { "aria-label": "Attach" })
    const named = new El("button", { "aria-label": "Send" })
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
    named.onclick = () => {
      state.sends++
      const prompt = composer.value
      composer.value = ""
      const bubble = new El("div", {}, prompt)
      bubble.ownerDocument = document
      body.append(bubble)
      setTimeout(() => appendAnswer((wrap) => {
        const first = new El("div")
        first.append(new El("p", {}, "Verse line stays."))
        const second = new El("div")
        second.append(new El("p", {}, "Verse line stays."))
        const linkP = new El("p", {}, "See ")
        linkP.append(new El("a",
          { href: "https://example.com/docs" }, "the docs"))
        wrap.append(first, second, linkP, new El("p", {}, "Copy"))
      }), 50)
    }
    body.append(answers, composer, toggle("DeepThink", false),
      toggle("Search", true), attach, named)
    return state
  }, "https://chat.deepseek.com")
}

describe("H68-10/H13 answer extraction keeps repeated lines", () => {
  test("identical visible sections and Copy line survive", async () => {
    const page = deepseekPage()
    const res = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "deepseek",
      model: { label: "DeepSeek Chat (Search on)",
        value: "deepseek-chat:search-on+deepthink-off" },
      prompt: "repeat the verse", timeoutMs: 15000 })
    expect(res.ok).toBe(true)
    expect(res.text.split("Verse line stays.").length - 1).toBe(2)
    expect(res.text).toContain("the docs")
    expect(res.text).toContain("Copy")
    expect(page.state.sends).toBe(1)
  }, 30000)
})


describe("R11 invisible blue geometry is not toggle-on", () => {
  test("blue outline/border/shadow with no geometry reads off", async () => {
    const page = deepseekPage({ deepThinkStyle: {
      color: "rgb(0, 0, 0)",
      outlineColor: "rgb(0, 0, 255)", outlineStyle: "none",
      outlineWidth: "0px",
      borderColor: "rgb(0, 0, 255)", borderStyle: "hidden",
      borderWidth: "0px",
      borderTopColor: "rgb(0, 0, 255)", borderTopStyle: "none",
      borderTopWidth: "0px",
      boxShadow: "rgb(0, 0, 255) 0px 0px 0px 0px" } })
    const res = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "deepseek",
      model: { label: "DeepSeek Chat (Search on)",
        value: "deepseek-chat:search-on+deepthink-off" },
      prompt: "repeat the verse", timeoutMs: 15000 })
    expect(res.ok).toBe(true)
    expect(page.state.toggleClicks).toBe(0)
    expect(page.state.sends).toBe(1)
  }, 30000)
})

// ---- Arena driver stamps (D35-12/H42-8/H42-9) + evidence ----
describe("Arena driver pre-dispatch stamps", () => {
  test("raw evaluate rejection is stamped not-dispatched", async () => {
    const page = {
      url: () => "https://arena.ai/",
      isClosed: () => false,
      evaluate: async () => { throw new Error("context destroyed") }
    }
    const driver = new ArenaCandidateDriver({
      resolvePage: async () => page })
    let caught = null
    try { await driver.snapshot() } catch (error) { caught = error }
    expect(caught).toBeTruthy()
    expect(caught.notDispatched).toBe(true)
    expect(caught.innerStage).toBe("turn-snapshot")
    expect(caught.nextStep).toContain("not dispatched")
  }, 30000)

  test("aborted turn is a stamped cancellation, never raw", async () => {
    const page = {
      url: () => "https://arena.ai/",
      isClosed: () => false,
      evaluate: async () => { throw new Error("unreached") }
    }
    const driver = new ArenaCandidateDriver({
      resolvePage: async () => page })
    const controller = new AbortController()
    controller.abort()
    let caught = null
    try {
      await driver.sendTurn(page, {
        prompt: "hi", signal: controller.signal, timeoutMs: 5000 })
    } catch (error) { caught = error }
    expect(caught).toBeTruthy()
    expect(caught.code).toBe("BROWSER_CANCELLED")
    expect(caught.notDispatched).toBe(true)
    expect(caught.innerStage).toBe("arena-prepare")
    expect(caught.nextStep).toContain("nothing was dispatched")
  }, 30000)

  test("truncated evidence menu never proves its kind", () => {
    const options = Array.from({ length: 251 }, (_, i) => ({
      role: "option", label: `Model ${i}` }))
    const verdict = classifyArenaMenuCapture({
      role: "menu", label: "Mention a model", options })
    expect(verdict.state).toBe("ambiguous")
    expect(verdict.reasons).toContain("menu-capture-truncated")
  })
})
