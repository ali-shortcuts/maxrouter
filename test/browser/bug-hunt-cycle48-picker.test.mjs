// Bug hunt cycle 48 regression (H46-9): a picker menu that closes
// mid-collection must never return the partial union as a complete
// catalogue. In ui.mjs collectPickerRows an empty window read after
// scrolling (menu gone: no rows, no scroller, atBottom trivially
// true) satisfied the stability proof and returned complete:true
// over the rows seen so far; target mode likewise proved absence
// from a closed menu. The extension/content.js twin pickerDiscover
// treated the same empty read as "reached the end" (no scroller
// without options) and listed the partial window, and pickerSelect
// declared the target unavailable from a menu that had closed
// mid-search. All three now fail BROWSER_CATALOGUE_INCOMPLETE at
// the existing picker-discover/picker-select stage with exact
// why/where/next-step, while a genuinely complete stable picker
// and a scroll-to-proven-bottom picker still collect. Fixture
// evidence only: scripted picker windows plus a minimal DOM shim
// running the real extension/content.js; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { collectPickerRows } from "../../src/browser/ui.mjs"

// ---- ui.mjs collectPickerRows: scripted window sequence ----
const SELECTORS = {
  composer: "#composer", send: "#send", modelTrigger: "#trigger",
  modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid"
}
const row = (value) => ({
  value, name: `Model ${value}`, badges: [], disabled: false,
  upgrade: false, locked: false, checked: false,
  posinset: null, setsize: null
})
const probe = (overrides = {}) => ({
  rendered: 2, setSize: null, setSizes: [], hasPosinset: false,
  maxPosinset: null, posinsets: [], scrollable: false,
  scrollTop: null, scrollHeight: null, clientHeight: null,
  atBottom: true, canScrollDown: false, clipped: false,
  spacer: false, transformed: false, bottomGap: false,
  windowSignals: [], checkedValues: [], scrolled: false,
  filter: {
    present: false, count: 0, prefilled: false,
    composerInsideMenu: false, filterIsComposer: false,
    chips: { present: false, labels: [], activeLabels: [] }
  },
  ...overrides
})
// windows: array of { rows, probe } for plain reads; a scroll action
// answers scrolled:true over the current window, then the next plain
// read advances. The last window repeats (a closed menu stays closed,
// a stable menu stays stable).
function sequencePage(windows) {
  let index = 0
  const locator = {
    filter: () => locator,
    evaluateAll: async (_fn, arg) => {
      const current = windows[Math.min(index, windows.length - 1)]
      if (arg?.action === "scroll" || arg?.action === "scrollUp") {
        index++
        return { rows: current.rows,
          probe: { ...current.probe, scrolled: true } }
      }
      if (arg?.action === "restore")
        return { rows: current.rows, probe: current.probe }
      const next = windows[Math.min(index, windows.length - 1)]
      index++
      return next
    }
  }
  return { locator: () => locator,
    evaluate: async () => false }
}
const scrollableWindow = {
  rows: [row("a"), row("b")],
  probe: probe({ scrollable: true, scrollTop: 0, scrollHeight: 1000,
    clientHeight: 100, atBottom: false, canScrollDown: true,
    windowSignals: ["scrollable-not-bottom"] })
}
const closedWindow = {
  rows: [],
  probe: probe({ rendered: 0 })
}
const collectError = (page, options = {}) =>
  collectPickerRows(page, SELECTORS,
    { settleMs: 1, stabilityMs: 1, ...options })
    .then(() => null, (caught) => caught)

describe("H46-9 ui picker closing mid-collect", () => {
  test("discovery: menu closes after first scroll window, partial union is incomplete", async () => {
    const error = await collectError(
      sequencePage([scrollableWindow, closedWindow]))
    expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.message).toContain("closed")
    expect(error.message).toContain("partial")
    expect(error.innerStage).toBe("picker-discover")
    expect(error.nextStep).toContain("reopen")
  })

  test("target mode: menu closes mid-search, absence is not proven complete", async () => {
    const error = await collectError(
      sequencePage([scrollableWindow, closedWindow]),
      { targetValue: "z" })
    expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("picker-discover")
  })

  test("menu already closed on the first read is incomplete, never an empty complete catalogue", async () => {
    const error = await collectError(sequencePage([closedWindow]))
    expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("picker-discover")
  })

  test("genuine stable non-scrollable picker still collects complete", async () => {
    const stable = { rows: [row("a"), row("b")], probe: probe() }
    const collected = await collectPickerRows(sequencePage([stable]),
      SELECTORS, { settleMs: 1, stabilityMs: 1 })
    expect(collected.complete).toBe(true)
    expect(collected.rawRows.map((entry) => entry.value))
      .toEqual(["a", "b"])
  })
})

// ---- extension/content.js twin: minimal DOM shim ----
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
  const state = build(body, document)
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
  return { op, state }
}
// Duck picker: two rendered rows in a scrollable menu. With
// closeOnScroll the menu closes itself when collection scrolls it
// (user pressed Escape / site re-rendered), so the next window read
// sees no options at all while more rows were never rendered.
function duckPicker({ closeOnScroll = false, scrollHeight = 1000 } = {}) {
  return (body, document) => {
    const trigger = new El("button",
      { "data-testid": "model-picker-button", "aria-expanded": "false" },
      "Model A")
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    menu.scrollHeight = scrollHeight
    menu.clientHeight = 100
    const setMenu = (open) => {
      menu.style.display = open ? "block" : "none"
      trigger.setAttribute("aria-expanded", String(open))
    }
    trigger.onclick = () => setMenu(menu.style.display === "none")
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenu(false)
    })
    if (closeOnScroll)
      menu.addEventListener("scroll", () => setMenu(false))
    for (const [value, label] of [["model-a", "Model A"],
        ["model-b", "Model B"]]) {
      const option = new El("button",
        { role: "menuitemradio", "data-testid": value,
          ...(value === "model-a" ? { "aria-checked": "true" } : {}) },
        label)
      option.onclick = () => setMenu(false)
      menu.append(option)
    }
    const composer = new El("textarea", { name: "user-prompt" })
    body.append(trigger, menu, composer)
    return { menu, trigger }
  }
}
const discover = (page) => page.op({
  type: "maxrouter-op", op: "discover-models", siteId: "duckai",
  timeoutMs: 20000 })

describe("H46-9 content picker closing mid-collect", () => {
  test("discovery: menu closes on scroll, partial window is incomplete not listed", async () => {
    const page = loadPage(duckPicker({ closeOnScroll: true }))
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("picker-discover")
    expect(res.dispatched).toBe(false)
  }, 30000)

  test("discovery: scroll to proven bottom still lists the catalogue", async () => {
    const page = loadPage(duckPicker({ scrollHeight: 200 }))
    const res = await discover(page)
    expect(res.ok).toBe(true)
    expect(res.models).toEqual([
      { label: "Model A", value: "model-a" },
      { label: "Model B", value: "model-b" }])
  }, 30000)

  test("select: menu closes mid-search, target absence is incomplete not unavailable", async () => {
    const page = loadPage(duckPicker({ closeOnScroll: true }))
    const res = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
      model: { label: "Model Z", value: "model-z" },
      prompt: "hello", timeoutMs: 20000 })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("picker-select")
    expect(res.dispatched).toBe(false)
  }, 30000)
})
