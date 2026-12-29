// Sprint 86 ext-content regressions (extension/content.js):
// D31-1/A7 label===value trigger shortcut bypassed duplicate
// rows; D31-2/D31-7 twin/duplicate proof only in the rendered
// window; H42-11 downward-only picker scan; H83-4 open-shadow
// gate/busy/draft fail-open; H83-5 rival draft unguarded in
// non-fresh select; H83-6 attachment signal gaps; H83-7
// chat-action menu catalogued as models; H83-8 120 ms picker
// settle skipping lagged windows; D35-8 login dialog beside a
// guest composer; D31-11 picker ownership named-but-missing;
// A6 dispatch after host deadline. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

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
function loadPage(build, origin = "https://duck.ai") {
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

// Duck surface: picker trigger + menu rows + composer + send.
function duckSurface({ rows = [["model-a", "Model A", true]],
  triggerAttrs = {}, extra = null } = {}) {
  return (body, document) => {
    const state = { sends: 0, rowClicks: 0, deleteClicks: 0 }
    const trigger = new El("button",
      { "data-testid": "model-picker-button",
        "aria-expanded": "false", ...triggerAttrs },
      rows.find((r) => r[2])?.[1] ?? "Model A")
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
    for (const [value, label, checked] of rows) {
      const option = new El("button",
        { role: "menuitemradio", "data-testid": value,
          "aria-checked": String(checked === true) }, label)
      option.onclick = () => {
        state.rowClicks++
        if (/delete/i.test(label)) state.deleteClicks++
        for (const other of menu.children)
          other.setAttribute("aria-checked", String(other === option))
        trigger.textContent = label
        setMenu(false)
      }
      menu.append(option)
    }
    const form = new El("form", { method: "post", class: "composer" })
    const composer = new El("textarea", { name: "user-prompt" })
    const send = new El("button", { "aria-label": "Ask" }, "Ask")
    send.onclick = () => { state.sends++; composer.value = "" }
    form.append(composer, send)
    body.append(trigger, menu, form)
    state.form = form
    state.composer = composer
    state.menu = menu
    state.trigger = trigger
    extra?.(body, document, state)
    return state
  }
}
const duckChat = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model A", value: "model-a" },
  prompt: "hi", timeoutMs: 20000, ...extra })
const duckDiscover = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "discover-models", siteId: "duckai",
  timeoutMs: 20000, ...extra })

describe("sprint86 picker identity", () => {
  test("chat-action menu is never a catalogue (H83-7)", async () => {
    const page = loadPage(duckSurface({ rows: [
      ["rename", "Rename chat", false],
      ["delete", "Delete chat", false],
      ["archive", "Archive chat", false],
      ["share", "Share chat", false]] }))
    const res = await duckDiscover(page)
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("picker-discover")
    expect(res.dispatched).toBe(false)
    expect(page.state.deleteClicks).toBe(0)
  }, 30000)

  test("duplicate exact rows in one window are ambiguous (D31-7)", async () => {
    const page = loadPage(duckSurface({ rows: [
      ["model-a", "Model A", true],
      ["model-a", "Model A", false]] }))
    const res = await duckDiscover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
    expect(res.dispatched).toBe(false)
  }, 30000)

  test("named-but-missing menu container proves no ownership (D31-11)", async () => {
    const page = loadPage(duckSurface({
      triggerAttrs: { "aria-controls": "missing-menu" } }))
    const res = await duckDiscover(page, { timeoutMs: 3000 })
    expect(res.ok).toBe(false)
    expect(res.dispatched).toBe(false)
  }, 30000)

  test("lagged virtualized windows are all collected (H83-8)", async () => {
    const page = loadPage((body, document) => {
      const state = { sends: 0 }
      const trigger = new El("button",
        { "data-testid": "model-picker-button",
          "aria-expanded": "false" }, "Model A")
      const menu = new El("div", { id: "menu" })
      menu.style.display = "none"
      menu.scrollHeight = 300
      menu.clientHeight = 100
      const windows = [
        [["model-a", "Model A"], ["model-b", "Model B"]],
        [["model-c", "Model C"], ["model-d", "Model D"]],
        [["model-e", "Model E"], ["model-f", "Model F"]]]
      const render = (index) => {
        menu.children = []
        for (const [value, label] of windows[index]) {
          const option = new El("button",
            { role: "menuitemradio", "data-testid": value,
              "aria-checked": String(value === "model-a") }, label)
          option.ownerDocument = document
          menu.append(option)
        }
      }
      render(0)
      trigger.onclick = () => {
        menu.style.display =
          menu.style.display === "none" ? "block" : "none"
        trigger.setAttribute("aria-expanded",
          String(menu.style.display === "block"))
      }
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") menu.style.display = "none"
      })
      menu.addEventListener("scroll", () => {
        const index = Math.min(2,
          Math.floor(menu.scrollTop / 100))
        setTimeout(() => render(index), 250)
      })
      const composer = new El("textarea", { name: "user-prompt" })
      body.append(trigger, menu, composer)
      return state
    })
    const res = await duckDiscover(page)
    expect(res.ok).toBe(true)
    expect(res.models.map((m) => m.value)).toEqual(
      ["model-a", "model-b", "model-c", "model-d",
        "model-e", "model-f"])
  }, 30000)
})

describe("sprint86 gates, rival draft, attachment", () => {
  test("login dialog beside guest composer gates (D35-8)", async () => {
    const page = loadPage(duckSurface({ extra: (body) => {
      const dialog = new El("div", { role: "dialog" },
        "Sign in to continue")
      dialog.append(new El("button", {}, "Sign in"))
      body.append(dialog)
    } }))
    const res = await duckChat(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LOGIN_REQUIRED")
    expect(res.errorStage).toBe("gate-login")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("shadow login dialog gates (H83-4)", async () => {
    const page = loadPage(duckSurface({ extra: (body) => {
      const host = new El("div")
      const root = host.attachShadow()
      const dialog = new El("div", { role: "dialog" },
        "Sign in to continue")
      dialog.append(new El("button", {}, "Sign in"))
      root.append(dialog)
      body.append(host)
    } }))
    const res = await duckChat(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_LOGIN_REQUIRED")
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("rival draft blocks non-fresh select (H83-5)", async () => {
    const page = loadPage(duckSurface({ extra: (body) => {
      const rival = new El("textarea", { name: "other" })
      rival.value = "my unsent draft"
      body.append(rival)
    } }))
    const res = await duckChat(page)
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("fresh-chat-draft")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
    expect(page.state.rowClicks).toBe(0)
  }, 30000)

  test("heic attachment chip is refused (H83-6)", async () => {
    const page = loadPage(duckSurface({
      extra: (body, document, state) => {
        state.form.append(new El("div", {}, "photo.heic"))
      } }))
    const res = await duckChat(page)
    expect(res.ok).toBe(false)
    expect(res.errorStage).toBe("composer-attachment")
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
  }, 30000)

  test("tiny host deadline never dispatches (A6)", async () => {
    const page = loadPage(duckSurface())
    const res = await duckChat(page, { timeoutMs: 1 })
    expect(res.ok).toBe(false)
    expect(res.dispatched).toBe(false)
    expect(page.state.sends).toBe(0)
  }, 30000)
})

describe("sprint86 Gemma duplicate shortcut", () => {
  test("label===value duplicate rows are not shortcut (D31-1/A7)", async () => {
    const page = loadPage((body, document) => {
      const state = { sends: 0, triggerClicks: 0 }
      const trigger = new El("button",
        { "aria-haspopup": "menu", "aria-expanded": "false" },
        "Gemma 4 26B")
      const menu = new El("div")
      menu.style.display = "none"
      for (let i = 0; i < 2; i++) {
        const row = new El("div",
          { role: "menuitem",
            "aria-checked": String(i === 1) }, "Gemma 4 26B")
        row.onclick = () => { menu.style.display = "none" }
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
        if (event.key === "Escape") menu.style.display = "none"
      })
      const composer = new El("textarea",
        { placeholder: "Ask Gemma" })
      const send = new El("button",
        { "aria-label": "Send message" }, "")
      send.onclick = () => { state.sends++ }
      body.append(trigger, menu, composer, send)
      return state
    }, "https://gemmaai.online")
    const res = await page.op({
      type: "maxrouter-op", op: "chat-turn", siteId: "gemma",
      model: { label: "Gemma 4 26B", value: "Gemma 4 26B" },
      prompt: "hi", timeoutMs: 20000 })
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
    expect(res.dispatched).toBe(false)
    expect(page.state.triggerClicks).toBeGreaterThan(0)
    expect(page.state.sends).toBe(0)
  }, 30000)
})
