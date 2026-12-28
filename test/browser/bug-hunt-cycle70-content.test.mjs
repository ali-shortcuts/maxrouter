// Bug hunt cycle 70 regressions (extension/content.js):
// H69-3 a rival editable draft was invisible to the narrow
// Duck/Gemma/DeepSeek composer locators, so a fresh/new-chat
// click destroyed the user's unsent text in that rival. Any
// other visible editable holding user text now refuses proven
// not-dispatched at fresh-chat-draft with zero clicks; an
// empty rival editable still serves.
// H69-6 contenteditable fill ran execCommand selectAll/
// insertText with no focus/selection proof, so it could
// overwrite a rival editor holding focus/selection. Fill now
// proves focus/selection inside the intended composer before
// any execCommand write and refuses not-dispatched at
// composer-identity when proven elsewhere, rival untouched.
// Fixture evidence only; no live claim.
// aria-pressed/aria-checked proved it on but whose colours read
// neutral was clicked and flipped off. Explicit ARIA/checked
// state is now authoritative over styling; conflicting explicit
// states are ambiguous and fail closed.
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

// ---- Duck surface: reviewed composer + New Chat + rival ----
function duckPage({ rival = null } = {}) {
  return loadPage("https://duck.ai", (body, document, location) => {
    const state = { sends: 0, triggerClicks: 0, newChatClicks: 0 }
    const trigger = new El("button",
      { "data-testid": "model-picker-button",
        "aria-expanded": "false" }, "Model X")
    const menu = new El("div", { id: "menu" })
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
      { role: "menuitemradio", "data-testid": "model-x",
        "aria-checked": "true" }, "Model X")
    row.onclick = () => {
      menu.style.display = "none"
      trigger.setAttribute("aria-expanded", "false")
    }
    menu.append(row)
    const answers = new El("div", { id: "answers" })
    const form = new El("form",
      { class: "composer-form", method: "post" })
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    let armed = false
    form.addEventListener("input", (event) => {
      if (!event.target.value || armed) return
      armed = true
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.ownerDocument = document
      slot.append(send)
      send.onclick = () => {
        state.sends++
        event.target.value = ""
        send.remove()
        setTimeout(() => {
        const leaf = new El("div",
          { class: "space-y-4 whitespace-normal" })
        leaf.append(new El("p", {}, "Quasars are bright cores."))
        const wrap = new El("h3", { "data-response-heading": "active" })
        wrap.append(new El("div").append(new El("div").append(leaf)))
        answers.append(wrap)
        for (const el of wrap.querySelectorAll("*"))
          el.ownerDocument = document
        }, 50)
      }
    })
    form.append(composer, slot)
    const newChat = new El("button", {}, "New Chat")
    newChat.onclick = () => {
      state.newChatClicks++
      const fresh = new El("textarea", { name: "user-prompt" })
      fresh.ownerDocument = document
      composer.remove()
      form.append(fresh)
      state.composer = fresh
      location.href = "https://duck.ai/chat/fresh"
    }
    body.append(trigger, menu, answers, form, newChat)
    if (rival) {
      let el
      if (rival.kind === "textarea") {
        el = new El("textarea", { "aria-label": "Notes" })
        el.value = rival.text ?? ""
      } else if (rival.kind === "input") {
        el = new El("input", { type: "text", "aria-label": "Search" })
        el.value = rival.text ?? ""
      } else {
        el = new El("div",
          { contenteditable: "true", "aria-label": "Notes",
            ...(rival.attrs ?? {}) }, rival.text ?? "")
        el.isContentEditable = true
      }
      if (rival.hidden) el.style.display = "none"
      if (rival.readOnly) el.readOnly = true
      body.append(el)
      state.rival = el
    }
    state.composer = composer
    return state
  })
}
const duckFresh = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000, freshConversation: true })

describe("H69-3 rival editable draft blocks fresh/new-chat", () => {
  for (const kind of ["contenteditable", "textarea", "input"]) {
    test(`Duck rival ${kind} draft: fresh-chat-draft, zero clicks`,
      async () => {
        const page = duckPage({ rival: { kind, text: DRAFT } })
        expect(await duckFresh(page)).toEqual({ ok: false,
          error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
          errorStage: "fresh-chat-draft" })
        expect(page.state.newChatClicks).toBe(0)
        expect(page.state.triggerClicks).toBe(0)
        expect(page.state.sends).toBe(0)
        const rival = page.state.rival
        expect(rival.isContentEditable
          ? rival.textContent : rival.value).toBe(DRAFT)
        expect(page.state.composer.value).toBe("")
      }, 30000)
  }

  test("Duck empty rival editable still serves the fresh turn",
    async () => {
      const page = duckPage({ rival: { kind: "contenteditable" } })
      const res = await duckFresh(page)
      expect(res.ok).toBe(true)
      expect(page.state.newChatClicks).toBe(1)
      expect(page.state.sends).toBe(1)
    }, 30000)

  test("Duck hidden/read-only rival text is not a live draft",
    async () => {
      for (const rival of [
        { kind: "contenteditable", text: DRAFT, hidden: true },
        { kind: "textarea", text: DRAFT, readOnly: true }]) {
        const page = duckPage({ rival })
        const res = await duckFresh(page)
        expect(res.ok).toBe(true)
        expect(page.state.newChatClicks).toBe(1)
        expect(page.state.sends).toBe(1)
      }
    }, 30000)

  test("Gemma rival contenteditable draft: fresh-chat-draft",
    async () => {
      const page = loadPage("https://gemmaai.online",
        (body, document) => {
          const state = { newChatClicks: 0, sends: 0 }
          const composer = new El("textarea",
            { "aria-label": "Ask Gemma" })
          const send = new El("button",
            { "aria-label": "Send message" }, "Send message")
          send.onclick = () => { state.sends++ }
          const newChat = new El("button",
            { "aria-label": "Start a new chat from the sidebar" },
            "New chat")
          newChat.onclick = () => { state.newChatClicks++ }
          const rival = new El("div",
            { contenteditable: "true", "aria-label": "Notes" },
            DRAFT)
          rival.isContentEditable = true
          body.append(composer, send, newChat, rival)
          state.rival = rival
          return state
        })
      expect(await page.op({ type: "maxrouter-op", op: "chat-turn",
        siteId: "gemma",
        model: { label: "Gemma", value: "Gemma" },
        prompt: PROMPT, timeoutMs: 20000,
        freshConversation: true })).toEqual({ ok: false,
        error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
        errorStage: "fresh-chat-draft" })
      expect(page.state.newChatClicks).toBe(0)
      expect(page.state.sends).toBe(0)
      expect(page.state.rival.textContent).toBe(DRAFT)
    }, 30000)

  test("DeepSeek rival contenteditable draft: fresh-chat-draft",
    async () => {
      const page = loadPage("https://chat.deepseek.com",
        (body, document) => {
          const state = { newChatClicks: 0, sends: 0 }
          const composer = new El("textarea",
            { placeholder: "Message DeepSeek" })
          const toggle = (label, on) => {
            const el = new El("button",
              { "aria-pressed": String(on) }, label)
            el.style = { color: on ? "rgb(0, 0, 255)" : "rgb(0, 0, 0)" }
            return el
          }
          const attach = new El("button", { "aria-label": "Attach" })
          const send = new El("button", { "aria-label": "Send" })
          send.onclick = () => { state.sends++ }
          const answers = new El("div")
          const wrap = new El("div")
          wrap.append(new El("p", {}, "First answer."),
            new El("button", {}, "Read aloud"),
            new El("button", {}, "Usage cost 0"))
          answers.append(wrap)
          const newChat = new El("button", {}, "New chat")
          newChat.onclick = () => { state.newChatClicks++ }
          const rival = new El("div",
            { contenteditable: "true", "aria-label": "Notes" },
            DRAFT)
          rival.isContentEditable = true
          body.append(answers, composer, toggle("DeepThink", false),
            toggle("Search", true), attach, send, newChat, rival)
          state.rival = rival
          return state
        })
      expect(await page.op({ type: "maxrouter-op", op: "chat-turn",
        siteId: "deepseek",
        model: { label: "DeepSeek Chat (Search on)",
          value: "deepseek-chat:search-on+deepthink-off" },
        prompt: PROMPT, timeoutMs: 20000,
        freshConversation: true })).toEqual({ ok: false,
        error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
        errorStage: "fresh-chat-draft" })
      expect(page.state.newChatClicks).toBe(0)
      expect(page.state.sends).toBe(0)
      expect(page.state.rival.textContent).toBe(DRAFT)
    }, 30000)
})

// ---- Arena surface: contenteditable composer + rival editor ----
// The rival is named "Search models" so the Arena candidate
// guard excludes it; only the fill focus/selection proof can
// keep execCommand from writing into it (H69-6). The rival is
// empty: since H83-5 a rival holding draft text refuses earlier
// at fresh-chat-draft (covered above), so the fill proof is
// exercised against the empty rival it still must not touch.
function arenaPage({ focusMode = "composer",
  selectionAnchor = null, reanchor = false } = {}) {
  return loadPage("https://arena.ai", (body, document) => {
    const state = { sends: 0, sentText: null }
    const mode = new El("div",
      { role: "combobox", "aria-label": "Mode" }, "Chat")
    const modality = new El("button",
      { "aria-label": "Modality: Text" }, "Modality: Text")
    const modelTrigger = new El("button",
      { "aria-label": "Model" }, "Model")
    const dialog = new El("div",
      { role: "dialog", "aria-label": "Mention a model" })
    dialog.style.display = "none"
    dialog.append(new El("div",
      { role: "option", "aria-selected": "true" }, "Model X"))
    modelTrigger.onclick = () => {
      dialog.style.display =
        dialog.style.display === "none" ? "block" : "none"
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") dialog.style.display = "none"
    })
    const composer = new El("div",
      { role: "textbox", contenteditable: "true",
        "aria-label": "Ask anything" })
    composer.isContentEditable = true
    const rival = new El("div",
      { role: "textbox", contenteditable: "true",
        "aria-label": "Search models" }, "")
    rival.isContentEditable = true
    const slot = new El("span")
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.textContent || armed) return
      armed = true
      const send = new El("button",
        { "aria-label": "Send message" }, "Send message")
      send.ownerDocument = document
      slot.append(send)
      send.onclick = () => {
        state.sends++
        state.sentText = composer.textContent
        composer.textContent = ""
        composer.setAttribute("aria-label", "Ask followup")
        send.remove()
        const bubble = new El("div", {}, state.sentText)
        bubble.ownerDocument = document
        body.append(bubble)
        setTimeout(() => {
          const wrap = new El("div")
          wrap.append(new El("p", {}, "Quasars are bright cores."),
            new El("button", {}, "Like"),
            new El("button", {}, "Dislike"),
            new El("button", {}, "Copy"))
          body.append(wrap)
          for (const el of wrap.querySelectorAll("*"))
            el.ownerDocument = document
        }, 50)
      }
    })
    if (focusMode === "rival")
      composer.focus = () => { document.activeElement = rival }
    else if (focusMode === "none") {
      composer.focus = () => {}
      for (const el of [mode, modality, modelTrigger, rival])
        el.focus = () => {}
    }
    body.append(mode, modality, modelTrigger, dialog,
      composer, rival, slot)
    if (selectionAnchor) {
      const anchor = selectionAnchor === "rival" ? rival : composer
      document._selection = {
        anchorNode: anchor,
        removeAllRanges() { this.anchorNode = null },
        addRange(range) { this.anchorNode = range.node }
      }
      if (reanchor)
        document._createRange = () => ({
          node: null,
          selectNodeContents(el) { this.node = el },
          collapse() {}
        })
    }
    state.composer = composer
    state.rival = rival
    return state
  })
}
const arenaChat = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "arena",
  model: { label: "Model X", value: "Model X" },
  prompt: PROMPT, timeoutMs: 20000 })

describe("H69-6 contenteditable fill proves focus/selection", () => {
  test("focus redirected to rival editor: composer-identity, intact",
    async () => {
      const page = arenaPage({ focusMode: "rival" })
      expect(await arenaChat(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "composer-identity" })
      expect(page.state.sends).toBe(0)
      expect(page.state.rival.textContent).toBe("")
      expect(page.state.composer.textContent).toBe("")
      expect(page.document._execCalls).toBe(0)
    }, 30000)

  test("selection parked in rival editor: composer-identity, intact",
    async () => {
      const page = arenaPage({ focusMode: "none",
        selectionAnchor: "rival" })
      expect(await arenaChat(page)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "composer-identity" })
      expect(page.state.sends).toBe(0)
      expect(page.state.rival.textContent).toBe("")
      expect(page.state.composer.textContent).toBe("")
      expect(page.document._execCalls).toBe(0)
    }, 30000)

  test("proven focus inside composer: execCommand fill serves",
    async () => {
      const page = arenaPage()
      const res = await arenaChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.sentText).toBe(PROMPT)
      expect(page.state.rival.textContent).toBe("")
      expect(page.document._execCalls).toBeGreaterThan(0)
    }, 30000)

  test("stale outside selection re-anchored inside composer serves",
    async () => {
      const page = arenaPage({ selectionAnchor: "rival",
        reanchor: true })
      const res = await arenaChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.sentText).toBe(PROMPT)
      expect(page.state.rival.textContent).toBe("")
    }, 30000)

  test("focus does not land, no rival proven: direct write serves",
    async () => {
      const page = arenaPage({ focusMode: "none" })
      const res = await arenaChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.sentText).toBe(PROMPT)
      expect(page.state.rival.textContent).toBe("")
      expect(page.document._execCalls).toBe(0)
    }, 30000)
})

describe("H69-3/H69-6 stages stay precise through the monitor", () => {
  test("fresh-chat-draft and composer-identity in all enumerations",
    async () => {
      for (const stage of ["fresh-chat-draft", "composer-identity"]) {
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

  test("monitor: rival-draft and fill-identity verdicts precise",
    () => {
      const rival = sanitizeBugEvent({
        site: "duckai", operation: "chat", stage: "chat-turn",
        outcome: "failed",
        error: Object.assign(new Error("BROWSER_CHAT_NOT_EMPTY"),
          { code: "BROWSER_CHAT_NOT_EMPTY",
            innerStage: "fresh-chat-draft", dispatched: false }),
        detail: { innerStage: "fresh-chat-draft" },
        retry: { dispatched: false } })
      expect(rival.detail.cause).toBe("composer-draft-present")
      expect(rival.detail.innerStage).toBe("fresh-chat-draft")
      expect(rival.detail.nextAction)
        .toBe("clear-composer-draft-manually")
      const identity = sanitizeBugEvent({
        site: "arena", operation: "chat", stage: "chat-turn",
        outcome: "failed",
        error: Object.assign(new Error("BROWSER_LAYOUT_CHANGED"),
          { code: "BROWSER_LAYOUT_CHANGED",
            innerStage: "composer-identity", dispatched: false }),
        detail: { innerStage: "composer-identity" },
        retry: { dispatched: false } })
      expect(identity.detail.cause).toBe("layout-changed")
      expect(identity.detail.innerStage).toBe("composer-identity")
      expect(identity.detail.nextAction)
        .toBe("check-site-tab-manually")
    })
})
