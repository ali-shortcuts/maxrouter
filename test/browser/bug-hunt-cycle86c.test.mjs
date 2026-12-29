// Bug-hunt cycle 86 lane C regressions (H85-5, H85-6, H85-7):
// - H85-5 discovery collapsed exact-duplicate model rows: two
//   picker rows sharing label+value (possibly routed to
//   different providers/accounts) advertised as one model, and
//   a later selection click could land on either. Exact
//   duplicates in one rendered window, in the content catalogue
//   gate, and in the host catalogue now refuse
//   BROWSER_CATALOGUE_AMBIGUOUS; virtualized overlap across
//   scroll windows still collapses in the picker.
// - H85-6 native-action proof missed popover/invoker
//   activation: a Send-shaped button carrying popovertarget or
//   commandfor/command was clicked (dispatched/uncertain)
//   instead of refused not-dispatched at click-native-action.
// - H85-7 every op stole OS focus (active tab creation +
//   windows.update focused + tabs.update active) and the
//   composer fill parked the user's keystrokes in the site.
//   Routine ops now create/run in an inactive background tab,
//   textarea fill takes no focus, and fill/click release focus.
//   Explicit Connect (open-site, manual sign-in) and a sign-in
//   redirect still surface the tab: human action is required
//   there. Residual: a background tab may be timer-throttled
//   or pause site rendering until viewed; live Windows proof
//   must confirm answers still land, and no such claim is made.
// Fixture evidence only; no live Chrome/Windows claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { ExistingBrowserRuntime }
  from "../../src/browser/existing-browser.mjs"

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8")
const contentJs = await read("../../extension/content.js")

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
    this.inert = false
    this.checked = false
    this.modal = false
    this.onclick = null
    this.listeners = new Map()
    this.ownText = text
    this.ownerDocument = null
    this.rect = { left: 0, top: 0, width: 0, height: 0 }
  }
  get open() { return this.hasAttribute("open") }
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
  matches(selector) {
    if (selector.trim() === ":modal")
      return this.tagName === "DIALOG" && this.open && this.modal
    return matchesSelector(this, selector)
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
  focus() {
    this.focusCount = (this.focusCount ?? 0) + 1
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }
  blur() {
    this.blurCount = (this.blurCount ?? 0) + 1
    if (this.ownerDocument?.activeElement === this)
      this.ownerDocument.activeElement = this.ownerDocument.body
  }
  scrollIntoView() {}
  getBoundingClientRect() {
    const { left, top, width, height } = this.rect
    return { left, top, width, height,
      right: left + width, bottom: top + height }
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
    if (attr[2] === "^=" && !value.startsWith(attr[3])) return false
    if (attr[2] === "$=" && !value.endsWith(attr[3])) return false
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
      ?? null,
    elementFromPoint: () => null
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
    innerWidth: 1000,
    innerHeight: 800,
    chrome: { runtime: {
      onMessage: { addListener: (fn) => { listener = fn } },
      getManifest: () => ({ version: "0.8" })
    } },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: "visible", opacity: "", position: "static",
      pointerEvents: "auto", overflow: "visible",
      overflowX: "visible", overflowY: "visible",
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


// ---- Duck surface: picker rows + composer/send variants ----
function duckPage({ rows = [["Model X", "model-x"]],
  sendAttrs = {} } = {}) {
  return loadPage("https://duck.ai", (body, document) => {
    const state = { sends: 0 }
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
    for (const [label, value] of rows) {
      const row = new El("button",
        { role: "menuitemradio", "data-testid": value,
          "aria-checked": value === "model-x" ? "true" : "false" },
        label)
      row.onclick = () => setMenu(false)
      menu.append(row)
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
    appendAnswer("OLD ANSWER")
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    composer.addEventListener("input", () => {
      let send = slot.children[0]
      if (composer.value && !send) {
        send = new El("button",
          { "aria-label": "Ask", ...sendAttrs }, "Ask")
        send.ownerDocument = document
        state.send = send
        slot.append(send)
        send.onclick = () => {
          state.sends++
          state.activeAtSend = document.activeElement
          // A genuine turn leaves the user's prompt bubble in
          // the thread: persistent dispatch-bound echo proof.
          // Without it this fixture's only proof was the
          // composer-clear leg, time-boxed to two polls
          // (300ms wall) in content.js; under suite load a
          // stretched poll gap expired that window and the
          // genuine turn failed conflict-thread-unproven
          // (measured batch flake, isolated pass). The
          // clear-leg window itself is a security bound
          // (H79-1) and is not widened.
          const bubble = new El("div",
            { class: "user-bubble" }, composer.value)
          bubble.ownerDocument = document
          body.append(bubble)
          composer.value = ""
          send.remove()
          setTimeout(() => appendAnswer("NEW ANSWER"), 50)
        }
      }
      if (!composer.value && send) send.remove()
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  })
}
const chatOp = (page, timeoutMs = 20000) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: "hi there prompt", timeoutMs })

describe("H85-5 exact-duplicate model rows refuse", () => {
  const runtimeWith = (models) => new ExistingBrowserRuntime(
    "duckai", {}, async (command) => ({
      requestId: command.requestId, ok: true, siteId: "duckai",
      models }))
  test("host: exact duplicate rows are ambiguous, not collapsed",
    async () => {
      const runtime = runtimeWith([
        { label: "GPT-5", value: "gpt-5" },
        { label: "GPT-5", value: "gpt-5" },
        { label: "Claude", value: "claude" }])
      const error = await runtime.models(runtime.profileId)
        .then(() => null, (e) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error.message)
        .toContain("BROWSER_CATALOGUE_AMBIGUOUS")
      expect(error.innerStage).toBe("catalogue-identity")
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
    })
  test("host control: unique rows still discover", async () => {
    const runtime = runtimeWith([
      { label: "GPT-5", value: "gpt-5" },
      { label: "Claude", value: "claude" }])
    const models = await runtime.models(runtime.profileId)
    expect(models.size).toBe(2)
  })
  test("content: two exact rows in one picker window refuse",
    async () => {
      const page = duckPage({ rows: [["Model X", "model-x"],
        ["Model X", "model-x"], ["Model Y", "model-y"]] })
      const res = await page.op({ type: "maxrouter-op",
        op: "discover-models", siteId: "duckai", timeoutMs: 10000 })
      expect(res.ok).toBe(false)
      expect(res.error).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
      expect(res.dispatched).toBe(false)
      expect(res.errorStage).toBe("picker-discover")
    })
  test("content control: unique picker rows discover", async () => {
    const page = duckPage({ rows: [["Model X", "model-x"],
      ["Model Y", "model-y"]] })
    const res = await page.op({ type: "maxrouter-op",
      op: "discover-models", siteId: "duckai", timeoutMs: 10000 })
    expect(res.ok).toBe(true)
    expect(res.models).toEqual([
      { label: "Model X", value: "model-x" },
      { label: "Model Y", value: "model-y" }])
  })
})

describe("H85-6 popover/invoker native action refuses", () => {
  for (const [name, sendAttrs] of [
    ["popovertarget", { popovertarget: "account-menu" }],
    ["popovertargetaction", { popovertargetaction: "show" }],
    ["commandfor+command",
      { commandfor: "account-menu", command: "toggle-popover" }],
    ["command alone", { command: "show-modal" }]
  ]) {
    test(`send with ${name}: not-dispatched, never clicked`,
      async () => {
        const page = duckPage({ sendAttrs })
        const res = await chatOp(page, 10000)
        expect(res.ok).toBe(false)
        expect(res.error).toBe("BROWSER_LAYOUT_CHANGED")
        expect(res.dispatched).toBe(false)
        expect(res.errorStage).toBe("click-native-action")
        expect(page.state.sends).toBe(0)
        // Our staged draft is removed, not left for a stray Enter.
        expect(page.state.composer.value).toBe("")
      })
  }
})

describe("H85-7 focus is not stolen or parked", () => {
  test("content: textarea fill takes no focus, send focus released",
    async () => {
      const page = duckPage()
      const res = await chatOp(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.composer.focusCount ?? 0).toBe(0)
      // After the turn, keyboard focus is on neither the
      // composer nor the (removed) send control.
      expect(page.document.activeElement).toBe(page.body)
    }, 30000)

  async function bgHarness() {
    const bg = await read("../../extension/background.js")
    let nativeHandler = null
    const replies = [], createdOpts = [], windowUpdates = [],
      tabUpdates = []
    const tabsById = new Map()
    let seq = 100
    const regular = { id: 8, incognito: false, type: "normal" }
    const chrome = {
      runtime: {
        id: "extid",
        getManifest: () => ({ version: "0.8" }),
        getURL: (path) => `chrome-extension://extid/${path}`,
        connectNative: () => ({
          onMessage: { addListener: (fn) => { nativeHandler = fn } },
          onDisconnect: { addListener: () => {} },
          postMessage: (message) => {
            if (message.requestId
              && !String(message.type).startsWith("self-update"))
              replies.push(message)
          }
        }),
        onMessage: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        reload: () => {}
      },
      action: { setBadgeText: async () => {},
        setTitle: async () => {},
        setBadgeBackgroundColor: async () => {} },
      windows: {
        getLastFocused: async () => regular,
        getAll: async () => [regular],
        update: async (id, opts) => { windowUpdates.push([id, opts]) }
      },
      tabs: {
        get: async (id) => {
          const tab = tabsById.get(id)
          if (!tab) throw new Error("no tab")
          return tab
        },
        query: async () => [...tabsById.values()],
        create: async (opts) => {
          createdOpts.push(opts)
          const tab = { id: ++seq, windowId: opts.windowId,
            url: opts.url, title: "Duck.ai", status: "complete",
            active: opts.active === true, incognito: false }
          tabsById.set(tab.id, tab)
          return tab
        },
        remove: async (id) => { tabsById.delete(id) },
        update: async (id, opts) => { tabUpdates.push([id, opts]) },
        sendMessage: async (id, message) => message.op
          === "discover-models"
          ? { ok: true, models: [{ label: "Model X",
              value: "model-x" }] }
          : { state: "ready", extensionVersion: "0.8" }
      }
    }
    const context = vm.createContext({ chrome, console,
      setTimeout, clearTimeout, Promise, Date, Math, JSON,
      Object, Array, Map, Set, String, Number, RegExp, Error })
    vm.runInContext(bg, context)
    const tick = async () => {
      for (let i = 0; i < 40; i++)
        await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return { replies, createdOpts, windowUpdates, tabUpdates,
      send: async (message) => { nativeHandler(message); await tick() } }
  }

  test("background: discovery creates inactive, focuses nothing",
    async () => {
      const h = await bgHarness()
      await h.send({ type: "discover-models", requestId: "d1",
        siteId: "duckai", timeoutMs: 30000 })
      expect(h.replies.at(-1).ok).toBe(true)
      expect(h.createdOpts).toEqual([
        { url: "https://duck.ai/", active: false, windowId: 8 }])
      expect(h.windowUpdates).toEqual([])
      expect(h.tabUpdates).toEqual([])
    })
  test("background control: explicit Connect still surfaces tab",
    async () => {
      const h = await bgHarness()
      await h.send({ type: "open-site", requestId: "o1",
        siteId: "duckai" })
      expect(h.replies.at(-1).ok).toBe(true)
      expect(h.createdOpts).toEqual([
        { url: "https://duck.ai/", active: true, windowId: 8 }])
      expect(h.windowUpdates).toEqual([[8, { focused: true }]])
      expect(h.tabUpdates).toHaveLength(1)
      expect(h.tabUpdates[0][1]).toEqual({ active: true })
    })
})
