// Bug hunt cycle 73 regressions (extension/content.js):
// H72-1 the Arena @mention guard ran only after Mode/Modality
// preparation clicks, and fresh-chat clicked New Chat before
// selection, so a surface reset could destroy the @mention
// chip, the user's draft and their Side-by-Side state with no
// restore -- or vanish the chip and let discovery/chat proceed
// and dispatch. The guard now runs before any mutating click
// (op entry, prepare, every Mode/Modality/picker/model click,
// and in the same stretch as the fresh/new-chat click) and
// refuses proven not-dispatched at arena-mention-chip-precheck
// with zero clicks; a chip appearing during fill still refuses
// at arena-mention-chip. Fixture evidence only; no live claim.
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
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this }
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
    elementFromPoint: () => null,
    _execCalls: 0,
    _selection: null,
    _createRange: null,
    getSelection() { return this._selection },
    createRange() { return this._createRange?.() ?? null },
    execCommand(command, _ui, value) {
      this._execCalls++
      const active = this.activeElement
      if (command === "insertText" && active?.isContentEditable) {
        active.textContent = value
        return true
      }
      return command === "selectAll"
    }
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

const PROMPT = "please explain quasars simply"
const DRAFT = "my own unsent draft"
const PRECHECK = { ok: false,
  error: "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE", dispatched: false,
  errorStage: "arena-mention-chip-precheck" }

// Arena surface whose Mode/Modality/New Chat clicks reset the
// composer (chip + draft destroyed), as in the H72-1 proof.
function arenaPage({ mode = "Agent", modality = "Modality: Image",
  chip = true, draft = DRAFT, clearOnSwitch = true,
  chipOnFill = false } = {}) {
  return loadPage("https://arena.ai", (body, document) => {
    const state = { clicks: [], dispatches: 0 }
    const modeEl = new El("button",
      { role: "combobox", "aria-label": "Mode" }, mode)
    const modeOpts = new El("div")
    modeOpts.style.display = "none"
    const chatOpt = new El("div", { role: "option" }, "Chat")
    const agentOpt = new El("div", { role: "option" }, "Agent")
    const modalityEl = new El("button",
      { "aria-label": modality }, "Modality")
    const modalityOpts = new El("div")
    modalityOpts.style.display = "none"
    const textOpt = new El("button", {}, "Text")
    const modelTrigger = new El("button",
      { "aria-label": "Model" }, "Model")
    const picker = new El("div",
      { role: "dialog", "aria-label": "Mention a model" })
    picker.style.display = "none"
    picker.append(new El("input",
      { role: "combobox", "aria-label": "Search models" }),
      new El("div", { role: "option", "aria-selected": "true" },
        "Max Router"))
    const newChat = new El("button",
      { "aria-label": "New Chat" }, "New Chat")
    const chipEl = chip ? new El("button",
      { "aria-label": "@Max Router" }, "@Max Router") : null
    const answers = new El("div", { id: "answers" })
    const slot = new El("span")
    let composer = new El("textarea",
      { "aria-label": "Ask anything…" })
    composer.value = draft
    const clearSurface = () => {
      if (!clearOnSwitch) return
      chipEl?.remove()
      composer.value = ""
    }
    modeEl.onclick = () => {
      state.clicks.push("mode-trigger")
      modeOpts.style.display = "block"
    }
    chatOpt.onclick = () => {
      state.clicks.push("mode-chat")
      modeEl.textContent = "Chat"
      modeOpts.style.display = "none"
      clearSurface()
    }
    modalityEl.onclick = () => {
      state.clicks.push("modality-trigger")
      modalityOpts.style.display = "block"
    }
    textOpt.onclick = () => {
      state.clicks.push("modality-text")
      modalityEl.setAttribute("aria-label", "Modality: Text")
      modalityOpts.style.display = "none"
      clearSurface()
    }
    modelTrigger.onclick = () => {
      state.clicks.push("model-trigger")
      picker.style.display = "block"
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") picker.style.display = "none"
    })
    const wire = (box) => {
      let armed = false
      box.addEventListener("input", () => {
        if (chipOnFill && box.value === PROMPT
            && !state.fillChip) {
          state.fillChip = new El("button",
            { "aria-label": "@Max Router" }, "@Max Router")
          state.fillChip.ownerDocument = document
          body.append(state.fillChip)
        }
        if (!box.value || armed) return
        armed = true
        const send = new El("button",
          { "aria-label": "Send message" }, "Send")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.clicks.push("send")
          state.dispatches++
          const prompt = box.value
          box.value = ""
          send.remove()
          setTimeout(() => {
            const wrap = new El("div")
            wrap.append(new El("div", {}, "Max Router"),
              new El("p", {}, `Ans: ${prompt}`),
              new El("button", { "aria-label": "Like" }, "Like"),
              new El("button",
                { "aria-label": "Dislike" }, "Dislike"),
              new El("button", { "aria-label": "Copy" }, "Copy"))
            answers.append(wrap)
            for (const el of wrap.querySelectorAll("*"))
              el.ownerDocument = document
            box.setAttribute("aria-label", "Ask followup…")
          }, 50)
        }
      })
    }
    wire(composer)
    newChat.onclick = () => {
      state.clicks.push("new-chat")
      chipEl?.remove()
      const fresh = new El("textarea",
        { "aria-label": "Ask anything…" })
      fresh.ownerDocument = document
      composer.remove()
      composer = fresh
      state.composer = fresh
      wire(fresh)
      body.append(fresh)
    }
    agentOpt.onclick = () => {
      state.clicks.push("mode-agent")
      modeEl.textContent = "Agent"
      modeOpts.style.display = "none"
      clearSurface()
    }
    modeOpts.append(chatOpt, agentOpt)
    modalityOpts.append(textOpt)
    body.append(modeEl, modeOpts, modalityEl, modalityOpts,
      modelTrigger, newChat, ...(chipEl ? [chipEl] : []),
      picker, answers, composer, slot)
    Object.assign(state, { modeEl, modalityEl, chipEl, composer })
    return state
  })
}
const discover = (page) => page.op({ type: "maxrouter-op",
  op: "discover-models", siteId: "arena", timeoutMs: 8000 })
const chat = (page, extra = {}) => page.op({ type: "maxrouter-op",
  op: "chat-turn", siteId: "arena",
  model: { label: "Max Router", value: "Max Router" },
  prompt: PROMPT, timeoutMs: 8000, ...extra })
const intact = (page, mode) => {
  expect(page.state.clicks).toEqual([])
  expect(page.state.dispatches).toBe(0)
  expect(page.state.chipEl.parentElement).not.toBeNull()
  expect(page.state.composer.value).toBe(DRAFT)
  expect(page.state.modeEl.textContent).toBe(mode)
}

describe("H72-1 @mention guard before any mutating click", () => {
  test("discovery, chip cleared by Mode switch: precheck, intact",
    async () => {
      const page = arenaPage()
      expect(await discover(page)).toEqual(PRECHECK)
      intact(page, "Agent")
    }, 30000)

  test("discovery, chip persists through Mode switch: precheck",
    async () => {
      const page = arenaPage({ clearOnSwitch: false })
      expect(await discover(page)).toEqual(PRECHECK)
      intact(page, "Agent")
    }, 30000)

  test("chat, chip + Agent mode + draft: precheck, intact",
    async () => {
      const page = arenaPage()
      expect(await chat(page)).toEqual(PRECHECK)
      intact(page, "Agent")
    }, 30000)

  test("chat, chip + non-Text modality: precheck, zero clicks",
    async () => {
      const page = arenaPage({ mode: "Chat" })
      expect(await chat(page)).toEqual(PRECHECK)
      intact(page, "Chat")
      expect(page.state.modalityEl.getAttribute("aria-label"))
        .toBe("Modality: Image")
    }, 30000)

  test("fresh chat, chip + Chat/Text: New Chat never clicked",
    async () => {
      const page = arenaPage({ mode: "Chat",
        modality: "Modality: Text", draft: "" })
      expect(await chat(page, { freshConversation: true }))
        .toEqual(PRECHECK)
      expect(page.state.clicks).toEqual([])
      expect(page.state.dispatches).toBe(0)
      expect(page.state.chipEl.parentElement).not.toBeNull()
    }, 30000)

  test("chip appearing during fill: arena-mention-chip, no send",
    async () => {
      const page = arenaPage({ mode: "Chat",
        modality: "Modality: Text", chip: false, draft: "",
        chipOnFill: true })
      expect(await chat(page)).toEqual({ ok: false,
        error: "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
        dispatched: false, errorStage: "arena-mention-chip" })
      expect(page.state.dispatches).toBe(0)
      expect(page.state.composer.value).toBe("")
    }, 30000)

  test("clean Agent/Image surface still switches and serves",
    async () => {
      const page = arenaPage({ chip: false, draft: "" })
      const res = await chat(page)
      expect(res.ok).toBe(true)
      expect(res.text).toBe(`Ans: ${PROMPT}`)
      expect(page.state.dispatches).toBe(1)
      expect(page.state.clicks).toContain("mode-chat")
      expect(page.state.clicks).toContain("modality-text")
    }, 30000)

  test("clean discovery switches Mode, lists models, restores Mode (H25-6)",
    async () => {
      const page = arenaPage({ chip: false, draft: "",
        modality: "Modality: Text" })
      const res = await discover(page)
      expect(res.ok).toBe(true)
      expect(res.models.map((m) => m.label)).toEqual(["Max Router"])
      // H25-6: discovery restores the surface it borrowed.
      expect(page.state.modeEl.textContent).toBe("Agent")
    }, 30000)
})

describe("H72-1 stage stays precise through the monitor", () => {
  test("arena-mention-chip-precheck in all enumerations",
    async () => {
      const stage = "arena-mention-chip-precheck"
      expect(BUG_INNER_STAGES).toContain(stage)
      expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
      for (const rel of ["../../extension/content.js",
        "../../extension/background.js", "../../extension/popup.js",
        "../../src/browser/extension-popup.mjs",
        "../../src/browser/bug-monitor.mjs",
        "../../src/browser/existing-browser.mjs"])
        expect(await read(rel), rel).toContain(`"${stage}"`)
    })

  test("monitor: precheck verdict exact why/next step", () => {
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(
        new Error("BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE"),
        { code: "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
          innerStage: "arena-mention-chip-precheck",
          dispatched: false }),
      detail: { innerStage: "arena-mention-chip-precheck" },
      retry: { dispatched: false } })
    expect(event.detail.cause).toBe("owner-choice-required")
    expect(event.detail.innerStage)
      .toBe("arena-mention-chip-precheck")
    expect(event.detail.nextAction)
      .toBe("choose-section-or-model-manually")
  })
})
