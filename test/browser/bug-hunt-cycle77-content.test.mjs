// Bug hunt cycle 77 regressions (extension/content.js):
// H76-1 a pre-send failure after a site remount carried the
// staged prompt into a fresh live composer cleared only the
// orphaned filled element and stamped dispatched:false, so a
// retry could duplicate-send the still-staged prompt. Cleanup
// now clears/proves the exact prompt absent from the filled
// element and every live composer candidate; unproven absence
// is BROWSER_TURN_UNCERTAIN dispatched at the exact stage
// (monitor: do-not-resend, inspect the tab).
// H76-2 a staged attachment inside an open shadow root beside
// the composer was invisible to the composer-attachment guard
// (querySelectorAll never pierces shadow roots) and rode along
// with our prompt. The guard now traverses open shadow roots
// in the container, sibling trays and a body-level tray host,
// refusing proven not-dispatched at composer-attachment.
// H76-3 Arena's Like/Dislike/Copy trio can render early while
// the answer still streams; 700 ms of stability then delivered
// the paused partial as complete. The Arena candidate must now
// hold silent for the long Arena window, and resumed growth
// resets it, so only the full text serves.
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
    this.shadowRoot = null
    this._root = null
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
      node._root ??= this._root ?? null
      node.ownerDocument ??= this.ownerDocument
      this.children.push(node)
    }
    return this
  }
  // Open shadow root (H76-2): children live outside the light
  // tree -- parentElement null, getRootNode() is the root whose
  // host is this element, querySelectorAll never reaches them.
  attachShadow() {
    const host = this
    const root = {
      host,
      children: [],
      append(...nodes) {
        for (const node of nodes) {
          node.parentElement = null
          node._root = root
          node.ownerDocument ??= host.ownerDocument
          root.children.push(node)
        }
        return root
      }
    }
    this.shadowRoot = root
    return root
  }
  getRootNode() {
    return this._root ?? this.ownerDocument ?? null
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

// ---- Duck surface builder (remount + shadow-tray variants) ----
function duckPage({ remount = false, remountLocked = false,
  shadowTray = null } = {}) {
  return loadPage("https://duck.ai", (body, document) => {
    const state = { sends: 0, removeClicks: 0 }
    const trigger = new El("button",
      { "data-testid": "model-picker-button",
        "aria-expanded": "false" }, "Model X")
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    const setMenu = (open) => {
      menu.style.display = open ? "block" : "none"
      trigger.setAttribute("aria-expanded", String(open))
    }
    const form = new El("form",
      { class: "composer-form", method: "post" })
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    form.append(composer, slot)
    trigger.onclick = () => {
      const open = menu.style.display === "none"
      setMenu(open)
      // Site remount (H76-1): opening the picker during
      // selection re-proof replaces the filled composer with a
      // fresh live one carrying the exact staged prompt; the
      // filled element is orphaned.
      if (open && remount && composer.value === PROMPT
        && !state.liveComposer) {
        const fresh = new El("textarea", { name: "user-prompt" })
        fresh.value = composer.value
        fresh.ownerDocument = document
        if (remountLocked) {
          let held = fresh.value
          Object.defineProperty(fresh, "value", {
            get: () => held,
            set: (value) => { if (value) held = value }
          })
        }
        form.children = form.children.map((child) =>
          child === composer ? fresh : child)
        fresh.parentElement = form
        composer.parentElement = null
        state.liveComposer = fresh
      }
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenu(false)
    })
    const row = new El("button",
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": "true" }, "Model X")
    row.onclick = () => setMenu(false)
    menu.append(row)
    const answers = new El("div", { id: "answers" })
    const oldLeaf = new El("div",
      { class: "space-y-4 whitespace-normal" })
    oldLeaf.append(new El("p", {}, "OLD ANSWER"))
    const oldWrap = new El("h3",
      { "data-response-heading": "active" }, "Duck.ai said")
    oldWrap.append(new El("div").append(new El("div").append(oldLeaf)))
    answers.append(oldWrap)
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.ownerDocument = document
      slot.append(send)
      send.onclick = () => {
        state.sends++
        composer.value = ""
        send.remove()
        setTimeout(() => {
          const leaf = new El("div",
            { class: "space-y-4 whitespace-normal" })
          leaf.append(new El("p", {}, "NEW ANSWER"))
          const wrap = new El("h3",
            { "data-response-heading": "active" }, "Duck.ai said")
          wrap.append(new El("div").append(new El("div").append(leaf)))
          answers.append(wrap)
          for (const el of wrap.querySelectorAll("*"))
            el.ownerDocument = document
        }, 50)
      }
    })
    // Shadow-DOM staged attachment (H76-2) variants.
    let tray = null
    if (shadowTray) {
      tray = new El("div", { id: "tray" })
      const root = tray.attachShadow({ mode: "open" })
      if (shadowTray === "benign") {
        root.append(new El("div", {}, "weekly digest"),
          new El("button", {}, "Dismiss"))
      } else if (shadowTray === "filename-only") {
        root.append(new El("span", {}, "private-report.pdf"))
      } else {
        const chip = new El("div", { class: "attachment-chip" },
          "private-report.pdf ")
        const remove = new El("button", {}, "Remove attachment")
        remove.onclick = () => { state.removeClicks++ }
        chip.append(remove)
        root.append(chip)
        state.chip = chip
      }
      if (shadowTray === "hidden") tray.style.display = "none"
    }
    if (shadowTray === "in-form" || shadowTray === "filename-only")
      form.append(tray)
    body.append(trigger, menu, answers)
    if (tray && shadowTray !== "in-form"
      && shadowTray !== "filename-only") body.append(tray)
    body.append(form)
    state.composer = composer
    state.form = form
    state.tray = tray
    return state
  })
}
const duckChat = (page, extra = {}) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000, ...extra })

describe("H76-1 remounted live composer never keeps the staged "
  + "prompt under a not-sent stamp", () => {
  test("remount during verify: live prompt cleared, "
    + "not-dispatched, zero sends", async () => {
    const page = duckPage({ remount: true })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
      errorStage: "composer" })
    expect(page.state.sends).toBe(0)
    expect(page.state.liveComposer).toBeTruthy()
    expect(page.state.liveComposer.value).toBe("")
    expect(page.state.composer.value).toBe("")
  }, 30000)

  test("remount that cannot be cleared: uncertain dispatched, "
    + "do-not-resend, zero sends", async () => {
    const page = duckPage({ remount: true, remountLocked: true })
    expect(await duckChat(page)).toEqual({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "composer" })
    expect(page.state.sends).toBe(0)
    expect(page.state.liveComposer.value).toBe(PROMPT)
  }, 30000)
})

describe("H76-2 shadow-DOM staged attachment is seen and refused",
  () => {
    for (const shadowTray of ["body", "in-form", "filename-only"]) {
      test(`${shadowTray}: composer-attachment, never sent `
        + "or removed", async () => {
        const page = duckPage({ shadowTray })
        expect(await duckChat(page)).toEqual({ ok: false,
          error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
          errorStage: "composer-attachment" })
        expect(page.state.sends).toBe(0)
        expect(page.state.removeClicks).toBe(0)
        expect(page.state.composer.value).toBe("")
      }, 30000)
    }

    test("benign shadow content beside the composer serves",
      async () => {
        const page = duckPage({ shadowTray: "benign" })
        const res = await duckChat(page)
        expect(res.ok).toBe(true)
        expect(page.state.sends).toBe(1)
      }, 30000)

    test("hidden shadow tray is not a staged attachment: serves",
      async () => {
        const page = duckPage({ shadowTray: "hidden" })
        const res = await duckChat(page)
        expect(res.ok).toBe(true)
        expect(page.state.sends).toBe(1)
      }, 30000)
  })

// ---- Arena surface builder (early-trio variant) ----
function arenaPage({ earlyTrio = false } = {}) {
  return loadPage("https://arena.ai", (body, document) => {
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
          const answer = new El("p", {},
            earlyTrio ? "PARTIAL" : "Quasars are bright cores.")
          wrap.append(answer,
            new El("button", {}, "Like"),
            new El("button", {}, "Dislike"),
            new El("button", {}, "Copy"))
          body.append(wrap)
          for (const el of wrap.querySelectorAll("*"))
            el.ownerDocument = document
          if (earlyTrio) {
            // Stream pauses with the trio already rendered and
            // no busy marker, then growth resumes (H76-3).
            setTimeout(() => {
              answer.ownText = "PARTIAL PLUS THE REST"
            }, 2600)
          }
        }, 50)
      }
    })
    body.append(mode, modality, modelTrigger, dialog, composer,
      slot)
    state.composer = composer
    return state
  })
}
const arenaChat = (page, timeoutMs = 20000) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "arena",
  model: { label: "Model X", value: "Model X" },
  prompt: PROMPT, timeoutMs })

describe("H76-3 early Arena trio never delivers a paused partial "
  + "as complete", () => {
  test("trio renders early, stream pauses, growth resumes: "
    + "only the full text serves", async () => {
    const page = arenaPage({ earlyTrio: true })
    const started = Date.now()
    const res = await arenaChat(page)
    expect(res.ok).toBe(true)
    expect(res.dispatched).toBe(true)
    expect(res.text).toBe("PARTIAL PLUS THE REST")
    expect(page.state.sends).toBe(1)
    // The partial was stable and trio-complete well past the
    // old 700 ms window; serving must wait out the pause.
    expect(Date.now() - started).toBeGreaterThan(2600)
  }, 30000)

  test("settled Arena answer still serves", async () => {
    const page = arenaPage()
    const res = await arenaChat(page)
    expect(res.ok).toBe(true)
    expect(res.text).toBe("Quasars are bright cores.")
    expect(page.state.sends).toBe(1)
  }, 30000)
})

describe("H76 monitor precision: exact stage, cause, next action",
  () => {
    test("stages are allowlisted in every enumeration", () => {
      for (const stage of ["composer", "composer-attachment"]) {
        expect(BUG_INNER_STAGES).toContain(stage)
        expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
      }
    })

    test("uncertain remount verdict: do-not-resend at composer",
      () => {
        const event = sanitizeBugEvent({
          site: "duckai", operation: "chat", stage: "chat-turn",
          outcome: "failed",
          error: Object.assign(
            new Error("BROWSER_TURN_UNCERTAIN"),
            { code: "BROWSER_TURN_UNCERTAIN",
              innerStage: "composer", dispatched: true }),
          detail: { innerStage: "composer" },
          retry: { dispatched: true } })
        expect(event.detail.innerStage).toBe("composer")
        expect(event.detail.cause).toBe("uncertain-dispatch")
        expect(event.detail.nextAction)
          .toBe("do-not-resend-check-site-tab")
      })

    test("shadow attachment verdict: exact stage kept", () => {
      const event = sanitizeBugEvent({
        site: "duckai", operation: "chat", stage: "chat-turn",
        outcome: "failed",
        error: Object.assign(
          new Error("BROWSER_CHAT_NOT_EMPTY"),
          { code: "BROWSER_CHAT_NOT_EMPTY",
            innerStage: "composer-attachment",
            dispatched: false }),
        detail: { innerStage: "composer-attachment" },
        retry: { dispatched: false } })
      expect(event.detail.innerStage).toBe("composer-attachment")
      expect(event.detail.cause).toBe("composer-draft-present")
      expect(event.detail.nextAction)
        .toBe("clear-composer-draft-manually")
    })
  })
