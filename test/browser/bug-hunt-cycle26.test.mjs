// Bug hunt cycle 26 fixer regressions (cycle 25 hunter H25-1/2/3/4/12):
// H25-1 a generic post-send rejection in the background worker was
// laundered into dispatched:false, inviting a duplicate resend of a
// possibly-landed chat turn. It now fails BROWSER_TURN_UNCERTAIN
// (dispatched:true, tab-message, monitor do-not-resend); only proven
// pre-dispatch failures (no receiver, synchronous send throw) claim
// dispatched:false, and discovery keeps its exact not-dispatched
// verdict. H25-3 handle()'s catch dropped dispatch truth and always
// staged tab-open; it now preserves both. H25-4 an empty/invalid
// requestId dispatched under a shared dedupe key; it is refused
// pre-dispatch naming requestId. H25-12 the evidence sanitizer
// invented "null"/"undefined" entries via RegExp coercion; absent
// values stay absent. H25-2 Arena verifySelection re-proved only
// Mode/Modality/mentions after fill, never the selected model; it
// now re-proves model identity and drift fails closed
// not-dispatched with the exact identity stage.
// Stub tabs/DOM only; no website traffic, no network.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({ onOp, syncThrowOp = false,
  queryThrows = false } = {}) {
  const tabs = []
  const opMessages = []
  const nativeSent = []
  const runtimeHandlers = []
  let nativeHandler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { nativeHandler = fn } },
    postMessage(value) { nativeSent.push(value) }
  }
  const chrome = {
    runtime: {
      id: "a".repeat(32),
      connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { runtimeHandlers.push(fn) } },
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) =>
        `chrome-extension://${"a".repeat(32)}/${path}`,
      reload() {}
    },
    action: {
      setBadgeText: async () => {},
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    },
    tabs: {
      query: async () => {
        if (queryThrows) throw new Error("query boom")
        return [...tabs]
      },
      create: async ({ url }) => {
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true,
          lastAccessed: Date.now() }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: (_id, message) => {
        if (message.type === "maxrouter-state")
          return Promise.resolve(
            { state: "ready", extensionVersion: "0.8" })
        opMessages.push(message)
        if (syncThrowOp) throw new Error("Invalid argument")
        return onOp(message)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  const popupSender = { id: "a".repeat(32),
    url: `chrome-extension://${"a".repeat(32)}/popup.html` }
  return {
    tabs, opMessages, nativeSent,
    hostSend(message) { nativeHandler(message) },
    runtimeSend(message) {
      return new Promise((resolve) => {
        for (const handler of runtimeHandlers)
          handler(message, popupSender, resolve)
      })
    },
    async waitNative(predicate, label) {
      const deadline = Date.now() + 8000
      for (;;) {
        const found = nativeSent.filter(predicate)
        if (found.length) return found
        if (Date.now() >= deadline)
          throw new Error(`no native reply: ${label}`)
        await sleep(10)
      }
    },
    async popupStatus(monitor = null) {
      const pending = this.runtimeSend(
        { type: "maxrouter-popup-status" })
      await sleep(20)
      const request = nativeSent.filter((sent) =>
        sent.type === "popup-status").at(-1)
      expect(request).toBeDefined()
      nativeHandler({ type: "popup-result",
        requestId: request.requestId, ok: true,
        payload: { schema: "maxrouter-extension-popup-v1",
          hostVersion: "0.8", clientVersion: "0.8", monitor,
          recordingEnabled: true } })
      return pending
    }
  }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "m" }, prompt: "hello",
  timeoutMs: 10000, ...extra })

describe("H25-1 post-send rejection is never dispatched:false", () => {
  test("generic chat rejection fails uncertain, do-not-resend",
    async () => {
      const bg = loadBackground({ onOp: async () => {
        throw new Error("Extension context invalidated.")
      } })
      bg.hostSend(chat("req-h25-1-chat"))
      const [reply] = await bg.waitNative((sent) =>
        sent.requestId === "req-h25-1-chat", "chat uncertain")
      expect(reply).toMatchObject({ ok: false,
        error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
        errorStage: "tab-message" })
      expect(bg.opMessages).toHaveLength(1)
      const status = await bg.popupStatus()
      expect(status.lastError).toMatchObject({
        errorCode: "BROWSER_TURN_UNCERTAIN",
        errorStage: "tab-message", dispatched: true,
        cause: "uncertain-dispatch",
        nextAction: "do-not-resend-check-site-tab" })
    })

  test("generic discovery rejection stays exact not-dispatched",
    async () => {
      const bg = loadBackground({ onOp: async () => {
        throw new Error("Extension context invalidated.")
      } })
      bg.hostSend({ type: "discover-models",
        requestId: "req-h25-1-disc", siteId: "duckai",
        timeoutMs: 10000 })
      const [reply] = await bg.waitNative((sent) =>
        sent.requestId === "req-h25-1-disc", "discovery verdict")
      expect(reply).toMatchObject({ ok: false,
        error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
        errorStage: "tab-message" })
    })

  test("proven pre-dispatch failures still claim dispatched:false",
    async () => {
      const syncBg = loadBackground({ syncThrowOp: true,
        onOp: async () => ({ ok: true }) })
      syncBg.hostSend(chat("req-h25-1-sync"))
      const [syncReply] = await syncBg.waitNative((sent) =>
        sent.requestId === "req-h25-1-sync", "sync throw")
      expect(syncReply).toMatchObject({ ok: false,
        error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
        errorStage: "tab-message" })

      const orphanBg = loadBackground({ onOp: async () => {
        throw new Error(
          "Could not establish connection. Receiving end does not exist.")
      } })
      orphanBg.hostSend(chat("req-h25-1-orphan"))
      const [orphanReply] = await orphanBg.waitNative((sent) =>
        sent.requestId === "req-h25-1-orphan", "no receiver")
      expect(orphanReply).toMatchObject({ ok: false,
        error: "BROWSER_TAB_RELOAD_REQUIRED", dispatched: false,
        errorStage: "content-script-orphaned" })
    })
})

describe("H25-3 handle catch preserves dispatch truth and stage", () => {
  test("throw after dispatch fails uncertain, never tab-open",
    async () => {
      // A thenable whose .then throws makes runOp throw after the
      // dispatch boundary, outside its inner catch: handle()'s
      // catch is the only verdict left.
      const bg = loadBackground({
        onOp: () => ({ then() { throw new Error("thenable boom") } })
      })
      bg.hostSend(chat("req-h25-3-sent"))
      const [reply] = await bg.waitNative((sent) =>
        sent.requestId === "req-h25-3-sent", "catch uncertain")
      expect(reply).toMatchObject({ ok: false,
        error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
        errorStage: "tab-message" })
      const status = await bg.popupStatus()
      expect(status.lastError).toMatchObject({
        errorCode: "BROWSER_TURN_UNCERTAIN", dispatched: true,
        cause: "uncertain-dispatch",
        nextAction: "do-not-resend-check-site-tab" })
    })

  test("pre-dispatch throw names its exact stage, not tab-open",
    async () => {
      const bg = loadBackground({
        onOp: async () => ({ ok: true, text: "x", dispatched: true }) })
      bg.hostSend(chat("req-h25-3-shape", {
        model: { get label() { throw new Error("getter boom") },
          value: "m" } }))
      const [reply] = await bg.waitNative((sent) =>
        sent.requestId === "req-h25-3-shape", "catch shape")
      expect(reply).toMatchObject({ ok: false,
        error: "EXISTING_BROWSER_TAB_FAILED", dispatched: false,
        errorStage: "request-shape" })
    })

  test("site-state throw keeps tab-open and no dispatched field",
    async () => {
      const bg = loadBackground({ queryThrows: true,
        onOp: async () => ({ ok: true }) })
      bg.hostSend({ type: "site-state",
        requestId: "req-h25-3-state", siteId: "duckai" })
      const [reply] = await bg.waitNative((sent) =>
        sent.requestId === "req-h25-3-state", "catch state")
      expect(reply).toMatchObject({ ok: false,
        error: "EXISTING_BROWSER_TAB_FAILED",
        errorStage: "tab-open" })
      expect("dispatched" in reply).toBe(false)
    })
})

describe("H25-4 invalid requestId never dispatches or dedupes", () => {
  test("empty/invalid ids refuse pre-dispatch naming requestId",
    async () => {
      const bg = loadBackground({
        onOp: async () => ({ ok: true, text: "x", dispatched: true }) })
      const invalid = ["", "   ", "bad id", "x".repeat(129),
        42, null, undefined]
      for (const requestId of invalid)
        bg.hostSend(chat(requestId))
      await sleep(100)
      expect(bg.opMessages).toHaveLength(0)
      const refusals = bg.nativeSent.filter((sent) =>
        sent.error === "BROWSER_REQUEST_INVALID")
      expect(refusals).toHaveLength(invalid.length)
      for (const refusal of refusals)
        expect(refusal).toMatchObject({ ok: false,
          dispatched: false, errorStage: "request-shape",
          field: "requestId" })
      // A short but unique id is still a real dedupe key and
      // dispatches normally.
      bg.hostSend(chat("req-1"))
      const [ok] = await bg.waitNative((sent) =>
        sent.requestId === "req-1", "valid short id")
      expect(ok.ok).toBe(true)
      expect(bg.opMessages).toHaveLength(1)
    })

  test("invalid open-site id creates no tab, no dispatched field",
    async () => {
      const bg = loadBackground({
        onOp: async () => ({ ok: true }) })
      bg.hostSend({ type: "open-site", requestId: "",
        siteId: "duckai" })
      const [reply] = await bg.waitNative((sent) =>
        sent.error === "BROWSER_REQUEST_INVALID", "open refusal")
      expect(reply).toMatchObject({ ok: false,
        errorStage: "request-shape", field: "requestId" })
      expect("dispatched" in reply).toBe(false)
      expect(bg.tabs).toHaveLength(0)
    })
})

describe("H25-12 evidence sanitizer invents nothing", () => {
  test("null/undefined/non-string evidence entries stay absent",
    async () => {
      const bg = loadBackground({
        onOp: async () => ({ ok: true }) })
      const status = await bg.popupStatus({
        totals: { events: 1, failures: 1, successes: 0 },
        lastError: { errorCode: "BROWSER_LAYOUT_CHANGED",
          evidence: {
            present: [null, undefined, "composer", 42, true],
            missing: [null, undefined, "send-button", {}],
            complete: false, completeWith: null } },
        recent: [] })
      const evidence = status.monitor.lastError.evidence
      expect(evidence.present).toEqual(["composer"])
      expect(evidence.missing).toEqual(["send-button"])
      expect(evidence.completeWith).toBeNull()
    })
})

// ---- Arena content fixture (trimmed from arena-identity-drift) ----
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
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  hasAttribute(name) { return this.attrs.has(name) }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this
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
  get childNodes() {
    const nodes = []
    if (this.ownText)
      nodes.push({ nodeType: 3, textContent: this.ownText })
    return [...nodes, ...this.children]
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
  cloneNode(deep) {
    const copy = new El(this.tagName, Object.fromEntries(this.attrs),
      this.ownText)
    copy.style = { ...this.style }
    copy.value = this.value
    if (deep) copy.append(...this.children.map((c) => c.cloneNode(true)))
    return copy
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
    const parts = part.trim().split(/\s+/)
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
function loadArena(onInput = null) {
  const body = new El("body")
  const document = {
    body, title: "Arena", readyState: "complete",
    activeElement: body, listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    },
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    getElementById: (id) =>
      body.querySelectorAll("*").find(
        (el) => el.getAttribute("id") === id) ?? null
  }
  body.ownerDocument = document
  const state = { dispatches: 0, selected: "model-alpha-1" }
  const picker = new El("div",
    { id: "picker", role: "dialog", "aria-label": "Mention a model" })
  picker.style.display = "none"
  picker.append(new El("input",
    { role: "combobox", "aria-label": "Search models" }))
  const rows = [
    new El("div", { role: "option", "aria-selected": "true" },
      "model-alpha-1"),
    new El("div", { role: "option", "aria-selected": "false" },
      "model-beta-2")]
  picker.append(...rows)
  state.rows = rows
  state.picker = picker
  for (const row of rows)
    row.onclick = () => {
      for (const el of rows) el.setAttribute("aria-selected", "false")
      row.setAttribute("aria-selected", "true")
      picker.style.display = "none"
      state.selected = row.textContent.trim()
    }
  const modelButton = new El("button", { "aria-label": "Model" }, "Model")
  modelButton.onclick = () => { picker.style.display = "block" }
  const answers = new El("div", { id: "answers" })
  const composer = new El("textarea", { "aria-label": "Ask anything" })
  const sendSlot = new El("div")
  body.append(
    new El("button", { role: "combobox", "aria-label": "Mode" }, "Chat"),
    new El("button", { "aria-label": "Modality: Text" }, "Modality"),
    modelButton, picker, answers, composer, sendSlot)
  composer.addEventListener("input", () => {
    let send = sendSlot.children[0]
    if (composer.value && !send) {
      send = new El("button", { "aria-label": "Send message" }, "Send")
      sendSlot.append(send)
      send.ownerDocument = document
      send.onclick = () => {
        state.dispatches++
        const prompt = composer.value
        composer.value = ""
        send.remove()
        setTimeout(() => {
          const wrap = new El("div")
          wrap.append(
            new El("div", {}, state.selected ?? "model"),
            new El("p", {}, `Ans: ${prompt}`),
            new El("div").append(
              new El("button", { "aria-label": "Like" }, "Like"),
              new El("button", { "aria-label": "Dislike" }, "Dislike"),
              new El("button", { "aria-label": "Copy" }, "Copy")))
          answers.append(wrap)
          for (const el of wrap.querySelectorAll("*"))
            el.ownerDocument = document
          composer.setAttribute("aria-label", "Ask followup")
        }, 50)
      }
    }
    if (!composer.value && send) send.remove()
    onInput?.(state)
  })
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") picker.style.display = "none"
  })
  for (const el of [body, ...body.querySelectorAll("*")])
    el.ownerDocument = document
  let listener = null
  const context = vm.createContext({
    document,
    location: { origin: "https://arena.ai", pathname: "/" },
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
    setTimeout, clearTimeout, console
  })
  context.globalThis = context
  vm.runInContext(contentJs, context)
  const op = (message) => new Promise((resolve) => {
    const keep = listener(message, {}, resolve)
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" })
  })
  return { op, state }
}
const arenaChat = (page) => page.op({ type: "maxrouter-op",
  op: "chat-turn", siteId: "arena",
  model: { label: "model-beta-2", value: "model-beta-2" },
  prompt: "hi arena", timeoutMs: 20000 })

describe("H25-2 Arena model re-proved after fill", () => {
  test("selection reverting during fill fails drift, zero dispatch",
    async () => {
      let reverted = false
      const page = loadArena((state) => {
        // Site re-render during fill reverts the checked row to
        // the previously selected model after select proved beta.
        if (reverted || state.selected !== "model-beta-2") return
        reverted = true
        state.rows[0].setAttribute("aria-selected", "true")
        state.rows[1].setAttribute("aria-selected", "false")
        state.selected = "model-alpha-1"
      })
      const res = await arenaChat(page)
      expect(res.ok).toBe(false)
      expect(res.error).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
      expect(res.errorStage).toBe("arena-identity-stale")
      expect(res.dispatched).toBe(false)
      expect(page.state.dispatches).toBe(0)
    })

  test("stable selection re-proves and dispatches exactly once",
    async () => {
      const page = loadArena()
      const res = await arenaChat(page)
      expect(res).toMatchObject({ ok: true })
      expect(page.state.selected).toBe("model-beta-2")
      expect(page.state.dispatches).toBe(1)
    })
})
