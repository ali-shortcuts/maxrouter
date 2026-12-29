// Bug hunt cycle 66 lane B regressions (extension/content.js):
// H65-6 Arena composer choice: a decoy textbox whose name merely
// starts with "Ask anything" ("Ask anything about this file") won
// over the real composer, so the draft/attachment checks read the
// empty decoy and the site Send dispatched the user's real draft.
// The reviewed composer name is now exact (optional ellipsis), and
// a rival editable textbox holding a draft or a staged attachment
// makes the composer ambiguous (composer stage, not-dispatched,
// both drafts untouched) instead of invisible.
// H65-7 an attachment chip rendered as a sibling of the composer
// form (outside the first form/composer-marked ancestor) was
// invisible to the attachment guard, so the user's file rode along
// with our prompt. A composer-marked ancestor above the form now
// wins as the neighbourhood, and direct siblings of the container
// are scanned for strong attachment signals (answer history with
// its Like/Dislike trio stays out of scope and still serves).
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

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

// ---- Duck surface builder (attachment placement variants) ----
function duckPage({ placement = "none" } = {}) {
  return loadPage("https://duck.ai", (body, document) => {
    const state = { sends: 0, sentPrompt: null }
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
    const oldLeaf = new El("div",
      { class: "space-y-4 whitespace-normal" })
    oldLeaf.append(new El("p", {}, "Old answer."))
    const oldWrap = new El("h3", { "data-response-heading": "active" })
    oldWrap.append(new El("div").append(new El("div").append(oldLeaf)))
    answers.append(oldWrap)
    const form = new El("form", { method: "post" })
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    let armed = false
    composer.addEventListener("input", () => {
      if (!composer.value || armed) return
      armed = true
      const send = new El("button", { "aria-label": "Ask" }, "Ask")
      send.ownerDocument = document
      state.send = send
      slot.append(send)
      send.onclick = () => {
        state.sends++
        state.sentPrompt = composer.value
        composer.value = ""
        send.remove()
        setTimeout(() => {
          const leaf = new El("div",
            { class: "space-y-4 whitespace-normal" })
          leaf.append(new El("p", {}, "Quasars are bright cores."))
          const wrap = new El("h3",
            { "data-response-heading": "active" })
          wrap.append(new El("div").append(new El("div").append(leaf)))
          answers.append(wrap)
          for (const el of wrap.querySelectorAll("*"))
            el.ownerDocument = document
        }, 50)
      }
    })
    form.append(composer, slot)
    const chip = new El("div", { class: "attachment-chip" },
      "secret.pdf")
    state.chip = chip
    let column = null
    if (placement === "sibling-marked") {
      const area = new El("div", { class: "composer-area" })
      area.append(chip, form)
      column = area
    } else if (placement === "sibling-unmarked") {
      const wrap = new El("div", { class: "wrap" })
      wrap.append(chip, form)
      column = wrap
    } else if (placement === "sibling-filename-leaf") {
      const wrap = new El("div", { class: "wrap" })
      const leaf = new El("div", {}, "secret.pdf")
      state.chip = leaf
      wrap.append(leaf, form)
      column = wrap
    } else if (placement === "sibling-tray") {
      const wrap = new El("div", { class: "wrap" })
      const tray = new El("div", { class: "attachments" })
      tray.append(chip)
      wrap.append(tray, form)
      column = wrap
    } else if (placement === "sibling-remove") {
      const wrap = new El("div", { class: "wrap" })
      const remove = new El("button",
        { "aria-label": "Remove attachment" }, "x")
      remove.onclick = () => { state.removeClicks = 1 }
      const holder = new El("div")
      holder.append(remove)
      state.chip = holder
      wrap.append(holder, form)
      column = wrap
    } else if (placement === "history-chip") {
      // A chip inside answer history (with its Like/Dislike
      // trio) in the same column as the form is history, not a
      // staged attachment: the turn must still serve.
      const history = new El("div", { class: "history" })
      history.append(chip, new El("button", {}, "Like"),
        new El("button", {}, "Dislike"))
      column = new El("div", { class: "column" })
      column.append(answers, history, form)
      body.append(trigger, menu, column)
      state.composer = composer
      return state
    } else if (placement === "history-filename") {
      const leaf = new El("div", {}, "secret.pdf")
      state.chip = leaf
      answers.append(leaf)
      column = form
    } else {
      column = form
    }
    body.append(trigger, menu, answers, column)
    state.composer = composer
    return state
  })
}
const duckChat = (page) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt: PROMPT, timeoutMs: 20000 })

describe("H65-7 attachment chip sibling of the composer form", () => {
  for (const placement of ["sibling-marked", "sibling-unmarked",
    "sibling-filename-leaf", "sibling-tray", "sibling-remove"]) {
    test(`${placement}: composer-attachment, never sent`,
      async () => {
        const page = duckPage({ placement })
        expect(await duckChat(page)).toEqual({ ok: false,
          error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
          errorStage: "composer-attachment" })
        expect(page.state.sends).toBe(0)
        expect(page.state.removeClicks ?? 0).toBe(0)
        expect(page.state.chip.parentElement).not.toBeNull()
        expect(page.state.composer.value).toBe("")
      }, 30000)
  }

  for (const placement of ["none", "history-chip",
    "history-filename"]) {
    test(`${placement}: no staged attachment, turn serves`,
      async () => {
        const page = duckPage({ placement })
        const res = await duckChat(page)
        expect(res.ok).toBe(true)
        expect(page.state.sends).toBe(1)
        expect(page.state.sentPrompt).toBe(PROMPT)
      }, 30000)
  }
})

// ---- Arena surface builder (decoy / rival composer variants) ----
function arenaPage({ reviewedName = "Ask anything",
  rival = null, rivalDraftOnFill = false } = {}) {
  return loadPage("https://arena.ai", (body, document) => {
    const state = { sends: 0, sentReal: null }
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
    // The site's real composer: Send is bound to it, whatever
    // textbox a decoy name made us fill.
    const real = new El("textarea",
      { "aria-label": rival?.realName ?? reviewedName })
    if (rival?.realDraft) real.value = rival.realDraft
    const decoy = rival?.decoyName
      ? new El("textarea", { "aria-label": rival.decoyName }) : null
    const extra = rival?.extraName
      ? new El("textarea", { "aria-label": rival.extraName }) : null
    if (extra && rival.extraDraft) extra.value = rival.extraDraft
    const slot = new El("span")
    let armed = false
    const arm = (filled) => {
      if (!filled.value || armed) return
      armed = true
      if (rivalDraftOnFill && extra)
        extra.value = "USER SECRET DRAFT"
      const send = new El("button",
        { "aria-label": "Send message" }, "Send message")
      send.ownerDocument = document
      slot.append(send)
      send.onclick = () => {
        state.sends++
        state.sentReal = real.value
        real.value = ""
        real.setAttribute("aria-label", "Ask followup")
        send.remove()
        const bubble = new El("div", {}, filled.value)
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
    }
    for (const box of [real, decoy, extra].filter(Boolean))
      box.addEventListener("input", () => arm(box))
    const parts = [mode, modality, modelTrigger, dialog, real]
    if (rival?.extraChip) {
      const holder = new El("div", { class: "composer-area" })
      holder.append(extra, new El("div",
        { class: "attachment-chip" }, "secret.pdf"))
      parts.push(holder)
    } else if (extra) parts.push(extra)
    if (decoy) parts.push(decoy)
    parts.push(slot)
    body.append(...parts)
    state.real = real
    state.decoy = decoy
    state.extra = extra
    return state
  })
}
const arenaChat = (page, timeoutMs = 20000) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "arena",
  model: { label: "Model X", value: "Model X" },
  prompt: PROMPT, timeoutMs })

describe("H65-6 decoy Ask-anything textbox never wins the composer", () => {
  test("prefix decoy beside real draft: composer, nothing sent",
    async () => {
      const page = arenaPage({ rival: {
        realName: "Message Arena", realDraft: "USER SECRET DRAFT",
        decoyName: "Ask anything about this file" } })
      expect(await arenaChat(page, 4000)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "composer" })
      expect(page.state.sends).toBe(0)
      expect(page.state.real.value).toBe("USER SECRET DRAFT")
      expect(page.state.decoy.value).toBe("")
    }, 30000)

  test("exact-name decoy beside real draft: composer, nothing sent",
    async () => {
      const page = arenaPage({ rival: {
        realName: "Message Arena", realDraft: "USER SECRET DRAFT",
        decoyName: "Ask anything" } })
      expect(await arenaChat(page, 4000)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "composer" })
      expect(page.state.sends).toBe(0)
      expect(page.state.real.value).toBe("USER SECRET DRAFT")
      expect(page.state.decoy.value).toBe("")
    }, 30000)

  test("rival textbox with staged attachment: composer, not sent",
    async () => {
      const page = arenaPage({ rival: {
        extraName: "Message Arena", extraChip: true } })
      expect(await arenaChat(page, 4000)).toEqual({ ok: false,
        error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
        errorStage: "composer" })
      expect(page.state.sends).toBe(0)
      expect(page.state.real.value).toBe("")
    }, 30000)

  test("rival draft appears during fill: fresh-chat-draft, our draft removed",
    async () => {
      const page = arenaPage({ rival: { extraName: "Message Arena" },
        rivalDraftOnFill: true })
      // Sprint86 ext-content (e205fcc0): the synchronous pre-click
      // rival-draft proof names this exactly instead of the old
      // generic composer layout verdict; nothing is sent and the
      // rival draft stays intact below.
      expect(await arenaChat(page)).toEqual({ ok: false,
        error: "BROWSER_CHAT_NOT_EMPTY", dispatched: false,
        errorStage: "fresh-chat-draft" })
      expect(page.state.sends).toBe(0)
      expect(page.state.real.value).toBe("")
      expect(page.state.extra.value).toBe("USER SECRET DRAFT")
    }, 30000)

  test("empty rival textbox does not block the reviewed composer",
    async () => {
      const page = arenaPage({ rival: { extraName: "Search chats" } })
      const res = await arenaChat(page)
      expect(res.ok).toBe(true)
      expect(page.state.sends).toBe(1)
      expect(page.state.sentReal).toBe(PROMPT)
    }, 30000)

  for (const reviewedName of ["Ask anything\u2026",
    "Ask anything...", "Ask followup"]) {
    test(`reviewed name ${JSON.stringify(reviewedName)} serves`,
      async () => {
        const page = arenaPage({ reviewedName })
        const res = await arenaChat(page)
        expect(res.ok).toBe(true)
        expect(page.state.sends).toBe(1)
        expect(page.state.sentReal).toBe(PROMPT)
      }, 30000)
  }
})
