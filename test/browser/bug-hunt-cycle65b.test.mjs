// Bug hunt cycle 65 lane B regressions (extension/content.js):
// H63-5 an attachment chip whose filename contains spaces
// ("my quarterly report final.pdf") matched no guard shape --
// the filename-leaf, remove-chip and image-alt patterns all
// required a single spaceless token -- so a staged foreign
// attachment could be sent unseen with our prompt or destroyed
// by a fresh-thread click. Spaced filenames are now seen and
// refused (composer-attachment); prose and out-of-scope
// filename text still serve.
// H63-3 covered / aria-hidden / offscreen controls were clicked
// and filled with no hit-test: visible() ignored aria-hidden,
// and clickEl/fillComposer never proved the target topmost at
// its centre. aria-hidden subtrees are no longer visible
// candidates, and every click/fill now scrolls into view and
// proves hit-testing first, refusing proven not-dispatched as
// BROWSER_CONTROL_OBSTRUCTED at click-obstructed /
// composer-obstructed (resolve the overlay in the site tab,
// then retry). Legitimate visible controls, including a
// below-fold control that scrolls into view, still work.
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"
import { EXISTING_BROWSER_ERROR_STAGES }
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
    this.onclick = null
    this.onScroll = null
    this.listeners = new Map()
    this.ownText = text
    this.ownerDocument = null
    this.rect = { left: 0, top: 0, width: 0, height: 0 }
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
  scrollIntoView() { this.onScroll?.() }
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

function loadPage(origin, build, { layout = false } = {}) {
  const body = new El("body")
  if (layout) body.rect = { left: 0, top: 0, width: 1000, height: 800 }
  const holder = { state: null }
  const inRect = (el, x, y) => {
    const r = el.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }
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
    elementFromPoint: (x, y) => {
      const state = holder.state
      if (state?.overlay && inRect(state.overlay, x, y))
        return state.overlay
      for (const el of [...(state?.hitStack ?? [])].reverse())
        if (inRect(el, x, y)) return el
      return null
    }
  }
  body.ownerDocument = document
  const location = { origin, pathname: "/", href: `${origin}/` }
  const state = build(body, document, location)
  holder.state = state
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

const PROMPT = "please explain quasars simply"
const at = (el, left, top, width = 120, height = 30) => {
  el.rect = { left, top, width, height }
  return el
}

// ---- Duck surface builder (layout + attachment variants) ----
function duckPage({ attachment = null, sendMode = "normal",
  composerCovered = false, triggerCovered = false,
  composerTwin = false, layout = false } = {}) {
  return loadPage("https://duck.ai", (body, document, location) => {
    const state = { sends: 0, removeClicks: 0, twinClicks: 0,
      triggerClicks: 0, hitStack: [], overlay: null, location }
    const trigger = at(new El("button",
      { "data-testid": "model-picker-button", "aria-expanded": "false" },
      "Model X"), 10, 10)
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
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
    const row = at(new El("button",
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": "true" }, "Model X"), 10, 50)
    row.onclick = () => setMenu(false)
    menu.append(row)
    const answers = new El("div", { id: "answers" })
    const form = new El("form",
      { class: "composer-form", method: "post" })
    const composer = at(new El("textarea", { name: "user-prompt" }),
      10, 200, 400, 60)
    const slot = new El("span")
    const appendAnswer = () => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" })
      leaf.append(at(new El("p", {}, "Quasars are bright cores."),
        10, 400, 400, 60))
      at(leaf, 10, 400, 400, 60)
      const wrap = at(new El("h3", { "data-response-heading": "active" }),
        10, 400, 400, 60)
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      if (attachment === "spaced-on-fill") {
        const chip = new El("div", {}, "my quarterly report final.pdf")
        chip.ownerDocument = document
        form.append(chip)
        state.chip = chip
      }
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.ownerDocument = document
      if (sendMode === "offscreen") at(send, 5000, 200, 60)
      else if (sendMode === "below-fold") {
        at(send, 420, 2000, 60)
        send.onScroll = () => at(send, 420, 200, 60)
      } else at(send, 420, 200, 60)
      if (sendMode === "pointer-none")
        send.style.pointerEvents = "none"
      state.hitStack.push(send)
      state.send = send
      slot.append(send)
      send.onclick = () => {
        state.sends++
        composer.value = ""
        send.remove()
        setTimeout(appendAnswer, 50)
      }
    })
    form.append(composer, slot)
    if (composerTwin) {
      const twin = at(new El("textarea",
        { name: "user-prompt", "aria-hidden": "true" }), 10, 300, 400, 60)
      form.append(twin)
      state.composerTwin = twin
    }
    if (sendMode === "aria-hidden-twin") {
      const twin = at(new El("button",
        { "aria-label": "Ask", "aria-hidden": "true" }, "Ask"), 420, 300, 60)
      twin.onclick = () => { state.twinClicks++ }
      form.append(twin)
    }
    const chipWith = (child) => {
      const chip = new El("div", {})
      chip.append(child)
      form.append(chip)
      state.chip = chip
      return chip
    }
    if (attachment === "spaced-leaf")
      chipWith(new El("span", {}, "my quarterly report final.pdf"))
    else if (attachment === "spaced-size")
      chipWith(new El("span", {}, "my report (2).pdf (1.2 MB)"))
    else if (attachment === "spaced-remove") {
      const remove = new El("button",
        { "aria-label": "Remove my quarterly report final.pdf" }, "x")
      remove.onclick = () => { state.removeClicks++ }
      chipWith(remove)
    } else if (attachment === "spaced-img")
      chipWith(new El("img",
        { src: "/thumb", alt: "holiday photo final.png" }))
    else if (attachment === "prose")
      chipWith(new El("span", {}, "Ask about report.pdf files"))
    else if (attachment === "outside-leaf") {
      const leaf = new El("div", {}, "my quarterly report final.pdf")
      answers.append(leaf)
      state.chip = leaf
    }
    state.hitStack.push(trigger, row, composer)
    if (triggerCovered || composerCovered || sendMode === "covered") {
      const overlay = new El("div", { class: "modal-overlay" })
      if (triggerCovered) at(overlay, 0, 0, 200, 60)
      else if (composerCovered) at(overlay, 0, 190, 500, 90)
      else at(overlay, 400, 190, 120, 60)
      body.append(overlay)
      state.overlay = overlay
    }
    body.append(trigger, menu, answers, form)
    state.composer = composer
    state.form = form
    return state
  }, { layout })
}
const duckChat = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000, ...extra })

describe("H63-5 spaced-filename attachment chip is seen and refused", () => {
  for (const attachment of ["spaced-leaf", "spaced-size",
    "spaced-remove", "spaced-img"]) {
    test(`${attachment}: composer-attachment, never sent or removed`,
      async () => {
        const page = duckPage({ attachment })
        expect(await duckChat(page)).toEqual({ ok: false,
          error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
          errorStage: "composer-attachment" })
        expect(page.state.sends).toBe(0)
        expect(page.state.removeClicks).toBe(0)
        expect(page.state.chip.parentElement).not.toBeNull()
        expect(page.state.composer.value).toBe("")
      }, 30000)
  }

  test("spaced chip staged during fill: refusal, only our draft removed",
    async () => {
      const page = duckPage({ attachment: "spaced-on-fill" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
        errorStage: "composer-attachment" })
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
      expect(page.state.chip.parentElement).not.toBeNull()
    }, 30000)

  test("prose mentioning a filename in the composer still serves",
    async () => {
      const page = duckPage({ attachment: "prose" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("spaced filename in answer history is out of scope: serves",
    async () => {
      const page = duckPage({ attachment: "outside-leaf" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)
})

describe("H63-3 covered/aria-hidden/offscreen controls are never "
  + "clicked or filled", () => {
  test("covered Send: click-obstructed, no click, draft removed",
    async () => {
      const page = duckPage({ layout: true, sendMode: "covered" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CONTROL_OBSTRUCTED", dispatched: false,
        errorStage: "click-obstructed" })
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("offscreen Send that cannot scroll into view: click-obstructed",
    async () => {
      const page = duckPage({ layout: true, sendMode: "offscreen" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CONTROL_OBSTRUCTED", dispatched: false,
        errorStage: "click-obstructed" })
      expect(page.state.sends).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("pointer-events-none Send: click-obstructed, no click",
    async () => {
      const page = duckPage({ layout: true, sendMode: "pointer-none" })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CONTROL_OBSTRUCTED", dispatched: false,
        errorStage: "click-obstructed" })
      expect(page.state.sends).toBe(0)
    }, 30000)

  test("covered model trigger: click-obstructed, trigger never clicked",
    async () => {
      const page = duckPage({ layout: true, triggerCovered: true })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CONTROL_OBSTRUCTED", dispatched: false,
        errorStage: "click-obstructed" })
      expect(page.state.triggerClicks).toBe(0)
      expect(page.state.sends).toBe(0)
    }, 30000)

  test("covered composer: composer-obstructed, never filled",
    async () => {
      const page = duckPage({ layout: true, composerCovered: true })
      expect(await duckChat(page)).toEqual({ ok: false,
        error: "BROWSER_CONTROL_OBSTRUCTED", dispatched: false,
        errorStage: "composer-obstructed" })
      expect(page.state.composer.value).toBe("")
      expect(page.state.sends).toBe(0)
    }, 30000)

  test("aria-hidden Send twin is not a candidate: real Send serves",
    async () => {
      const page = duckPage({ sendMode: "aria-hidden-twin" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.twinClicks).toBe(0)
    }, 30000)

  test("aria-hidden composer twin is not a candidate: turn serves",
    async () => {
      const page = duckPage({ composerTwin: true })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.composerTwin.value).toBe("")
    }, 30000)

  test("legitimate visible controls under layout still serve",
    async () => {
      const page = duckPage({ layout: true })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("below-fold Send that scrolls into view still serves",
    async () => {
      const page = duckPage({ layout: true, sendMode: "below-fold" })
      const res = await duckChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
    }, 30000)
})

describe("H63-3 new inner stages propagate through every layer", () => {
  test("click-obstructed/composer-obstructed in all enumerations",
    async () => {
      for (const stage of ["click-obstructed", "composer-obstructed"]) {
        expect(BUG_INNER_STAGES).toContain(stage)
        expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
        for (const rel of ["../../extension/content.js",
          "../../extension/background.js", "../../extension/popup.js",
          "../../src/browser/extension-popup.mjs",
          "../../src/browser/bug-monitor.mjs",
          "../../src/browser/existing-browser.mjs"])
          expect(await read(rel), rel).toContain(`"${stage}"`)
      }
    })

  test("monitor: obstructed verdict keeps cause, stage, next action",
    () => {
      for (const stage of ["click-obstructed", "composer-obstructed"]) {
        const event = sanitizeBugEvent({
          site: "duckai", operation: "chat", stage: "chat-turn",
          outcome: "failed",
          error: Object.assign(
            new Error("BROWSER_CONTROL_OBSTRUCTED"),
            { code: "BROWSER_CONTROL_OBSTRUCTED",
              innerStage: stage, dispatched: false }),
          detail: { innerStage: stage },
          retry: { dispatched: false } })
        expect(event.detail.cause).toBe("control-obstructed")
        expect(event.detail.innerStage).toBe(stage)
        expect(event.detail.nextAction)
          .toBe("resolve-overlay-in-site-tab")
      }
    })
})
