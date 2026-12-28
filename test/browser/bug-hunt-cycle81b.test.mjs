// Bug hunt cycle 81 lane B regressions:
// H79-8 Arena discovery mutated Mode/Modality beside a user
// draft with no guard (only the @mention precheck), so a surface
// reset could destroy the draft/attachment with no restore.
// Discovery/selection preparation now proves the composer empty
// before prepare and before every Mode/Modality/picker click on
// the pre-fill path, refusing not-dispatched at composer-draft /
// composer-attachment with zero clicks and the surface intact.
// H79-9 duplicate-label models collapsed into one identity:
// picker discovery keyed only by value, so one label under two
// values listed as indistinguishable rows (and any label-keyed
// step could serve the wrong one). Same label + distinct value
// (or same value + distinct label) now fails closed
// BROWSER_CATALOGUE_AMBIGUOUS at picker-discover, with
// validateModels as the final gate for every adapter. (Exact
// duplicates deduped then; cycle 86 H85-5 supersedes that:
// two exact rows in one window refuse ambiguous.)
// H79-10 Arena canonicalisation dropped ANY prefix before the
// ID token, so "Clone GPT-5" / "Fake GPT-5" became "GPT-5".
// Only known vendor prefixes drop now (mirrored in the in-page
// arenaDom canonicaliser); unknown prefixes and variant
// suffixes stay part of the identity, router labels unchanged.
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"
import { EXISTING_BROWSER_ERROR_STAGES }
  from "../../src/browser/existing-browser.mjs"
import { canonicalArenaModelLabel, arenaLabelMatches }
  from "../../src/browser/arena-driver.mjs"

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

// Arena surface whose Mode/Modality clicks reset the composer,
// as in the H72-1/H79-8 proof shape.
function arenaPage({ mode = "Agent", modality = "Modality: Image",
  draft = DRAFT } = {}) {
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
    const imageOpt = new El("button", {}, "Image")
    const modelTrigger = new El("button",
      { "aria-label": "Model" }, "Model")
    const picker = new El("div",
      { role: "dialog", "aria-label": "Mention a model" })
    picker.style.display = "none"
    picker.append(new El("input",
      { role: "combobox", "aria-label": "Search models" }),
      new El("div", { role: "option", "aria-selected": "true" },
        "Max Router"))
    const composer = new El("textarea",
      { "aria-label": "Ask anything…" })
    composer.value = draft
    modeEl.onclick = () => {
      state.clicks.push("mode-trigger")
      modeOpts.style.display = "block"
    }
    chatOpt.onclick = () => {
      state.clicks.push("mode-chat")
      modeEl.textContent = "Chat"
      modeOpts.style.display = "none"
      composer.value = ""
    }
    modalityEl.onclick = () => {
      state.clicks.push("modality-trigger")
      modalityOpts.style.display = "block"
    }
    textOpt.onclick = () => {
      state.clicks.push("modality-text")
      modalityEl.setAttribute("aria-label", "Modality: Text")
      modalityOpts.style.display = "none"
      composer.value = ""
    }
    // H25-6 (80b1145b): discovery restores the Mode/Modality it
    // borrowed, so the fixture must offer the Agent/Image options
    // a real surface has (precedent 8de7c93b).
    agentOpt.onclick = () => {
      state.clicks.push("mode-agent")
      modeEl.textContent = "Agent"
      modeOpts.style.display = "none"
      composer.value = ""
    }
    imageOpt.onclick = () => {
      state.clicks.push("modality-image")
      modalityEl.setAttribute("aria-label", "Modality: Image")
      modalityOpts.style.display = "none"
      composer.value = ""
    }
    modelTrigger.onclick = () => {
      state.clicks.push("model-trigger")
      picker.style.display = "block"
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") picker.style.display = "none"
    })
    modeOpts.append(chatOpt, agentOpt)
    modalityOpts.append(textOpt, imageOpt)
    body.append(modeEl, modeOpts, modalityEl, modalityOpts,
      modelTrigger, picker, composer)
    Object.assign(state, { modeEl, modalityEl, composer })
    return state
  })
}
const arenaDiscover = (page) => page.op({ type: "maxrouter-op",
  op: "discover-models", siteId: "arena", timeoutMs: 8000 })
const DRAFT_REFUSAL = { ok: false, error: "BROWSER_CHAT_NOT_EMPTY",
  dispatched: false, errorStage: "composer-draft" }

describe("H79-8 Arena discovery never mutates beside a draft", () => {
  test("Agent + Image + draft: refuse, zero clicks, intact",
    async () => {
      const page = arenaPage()
      expect(await arenaDiscover(page)).toEqual(DRAFT_REFUSAL)
      expect(page.state.clicks).toEqual([])
      expect(page.state.composer.value).toBe(DRAFT)
      expect(page.state.modeEl.textContent).toBe("Agent")
      expect(page.state.modalityEl.getAttribute("aria-label"))
        .toBe("Modality: Image")
    }, 30000)
  test("Chat + Image + draft: modality never switched", async () => {
    const page = arenaPage({ mode: "Chat" })
    expect(await arenaDiscover(page)).toEqual(DRAFT_REFUSAL)
    expect(page.state.clicks).toEqual([])
    expect(page.state.composer.value).toBe(DRAFT)
    expect(page.state.modalityEl.getAttribute("aria-label"))
      .toBe("Modality: Image")
  }, 30000)
  test("Chat + Text + draft: picker never opened beside draft",
    async () => {
      const page = arenaPage({ mode: "Chat",
        modality: "Modality: Text" })
      expect(await arenaDiscover(page)).toEqual(DRAFT_REFUSAL)
      expect(page.state.clicks).toEqual([])
      expect(page.state.composer.value).toBe(DRAFT)
    }, 30000)
  test("clean surface switches, discovers, restores surface", async () => {
    const page = arenaPage({ draft: "" })
    const res = await arenaDiscover(page)
    expect(res.ok).toBe(true)
    expect(res.models.map((m) => m.label)).toEqual(["Max Router"])
    // H25-6: the borrowed Agent/Image surface is restored after
    // the catalogue read, not left flipped to Chat/Text.
    expect(page.state.clicks).toContain("mode-chat")
    expect(page.state.clicks).toContain("modality-text")
    expect(page.state.modeEl.textContent).toBe("Agent")
    expect(page.state.modalityEl.getAttribute("aria-label"))
      .toBe("Modality: Image")
  }, 30000)
})

// Duck picker surface: rows carry data-testid values.
function duckPage(rows) {
  return loadPage("https://duck.ai", (body, document) => {
    const state = { clicks: [] }
    const menu = new El("div", { id: "menu" })
    menu.style.display = "none"
    const trigger = new El("button",
      { "data-testid": "model-picker-button",
        "aria-expanded": "false" }, rows[0]?.label ?? "Model")
    const setMenu = (open) => {
      menu.style.display = open ? "block" : "none"
      trigger.setAttribute("aria-expanded", String(open))
    }
    trigger.onclick = () => {
      state.clicks.push("trigger")
      setMenu(menu.style.display === "none")
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenu(false)
    })
    for (const row of rows) {
      const el = new El("button",
        { role: "menuitemradio", "data-testid": row.value,
          "aria-checked": "false" }, row.label)
      el.onclick = () => state.clicks.push(`row:${row.value}`)
      menu.append(el)
    }
    const composer = new El("textarea", { name: "user-prompt" })
    body.append(trigger, menu, composer)
    return state
  })
}
const duckDiscover = (page) => page.op({ type: "maxrouter-op",
  op: "discover-models", siteId: "duckai", timeoutMs: 8000 })

describe("H79-9 duplicate labels never collapse into one identity", () => {
  test("same label, distinct values: ambiguous, no catalogue",
    async () => {
      const page = duckPage([
        { label: "Model X", value: "model-x-free" },
        { label: "Model X", value: "model-x-pro" }])
      expect(await duckDiscover(page)).toEqual({ ok: false,
        error: "BROWSER_CATALOGUE_AMBIGUOUS", dispatched: false,
        errorStage: "picker-discover" })
      expect(page.state.clicks).toEqual(["trigger"])
    }, 30000)
  test("same value, distinct labels: ambiguous", async () => {
    const page = duckPage([
      { label: "Model X", value: "model-x" },
      { label: "Model Y", value: "model-x" }])
    expect(await duckDiscover(page)).toEqual({ ok: false,
      error: "BROWSER_CATALOGUE_AMBIGUOUS", dispatched: false,
      errorStage: "picker-discover" })
  }, 30000)
  test("exact duplicates in one window refuse (H85-5 supersedes)",
    async () => {
      const page = duckPage([
        { label: "Model X", value: "model-x" },
        { label: "Model X", value: "model-x" },
        { label: "Model Y", value: "model-y" }])
      expect(await duckDiscover(page)).toEqual({ ok: false,
        error: "BROWSER_CATALOGUE_AMBIGUOUS", dispatched: false,
        errorStage: "picker-discover" })
    }, 30000)
})

describe("H79-10 only known vendor prefixes drop", () => {
  test("unknown prefix keeps identity distinct from base model", () => {
    for (const raw of ["Clone GPT-5", "Fake GPT-5",
      "Vendor abc1-def", "OpenAI Clone GPT-5",
      "Not Anthropic claude-fixture-1"])
      expect(canonicalArenaModelLabel(raw)).toBe(raw)
    expect(arenaLabelMatches("Clone GPT-5", "GPT-5")).toBe(false)
    expect(arenaLabelMatches("Fake GPT-5", "GPT-5")).toBe(false)
    expect(canonicalArenaModelLabel("Clone GPT-5"))
      .not.toBe(canonicalArenaModelLabel("GPT-5"))
  })
  test("known vendor prefixes still drop, variants stay", () => {
    expect(canonicalArenaModelLabel("Anthropic claude-fixture-1"))
      .toBe("claude-fixture-1")
    expect(canonicalArenaModelLabel("OpenAI GPT-5 Mini"))
      .toBe("GPT-5 Mini")
    expect(canonicalArenaModelLabel("Google gemini-2.5-pro"))
      .toBe("gemini-2.5-pro")
    expect(canonicalArenaModelLabel("Meta llama-4-scout"))
      .toBe("llama-4-scout")
    expect(canonicalArenaModelLabel("xAI grok-4")).toBe("grok-4")
    expect(canonicalArenaModelLabel("Moonshot AI kimi-k2"))
      .toBe("kimi-k2")
    expect(arenaLabelMatches("OpenAI GPT-5", "GPT-5")).toBe(true)
    expect(arenaLabelMatches("OpenAI GPT-5 Mini", "GPT-5"))
      .toBe(false)
  })
  test("router and bare labels unchanged", () => {
    expect(canonicalArenaModelLabel("Max Router")).toBe("Max Router")
    expect(canonicalArenaModelLabel("GPT-5")).toBe("GPT-5")
    expect(canonicalArenaModelLabel("GPT-5 Mini")).toBe("GPT-5 Mini")
  })
})

describe("H79-8/9 stages stay precise through the monitor", () => {
  test("stages in closed enumerations", () => {
    for (const stage of ["composer-draft", "composer-attachment",
      "picker-discover", "catalogue-validate"]) {
      expect(BUG_INNER_STAGES).toContain(stage)
      expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
    }
  })
  test("monitor: draft refusal exact why/next step", () => {
    const event = sanitizeBugEvent({
      site: "arena", operation: "discovery", stage: "catalogue",
      outcome: "failed",
      error: Object.assign(new Error("BROWSER_CHAT_NOT_EMPTY"),
        { code: "BROWSER_CHAT_NOT_EMPTY",
          innerStage: "composer-draft", dispatched: false }),
      detail: { innerStage: "composer-draft" },
      retry: { dispatched: false } })
    expect(event.detail.cause).toBe("composer-draft-present")
    expect(event.detail.innerStage).toBe("composer-draft")
    expect(event.detail.nextAction)
      .toBe("clear-composer-draft-manually")
  })
})
