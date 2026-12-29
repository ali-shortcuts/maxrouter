// Bug hunt cycle 52 regression (extension/content.js +
// extension/background.js):
// H51-2 the prompt-echo proof counted a leaf whose exact text
// is our prompt ANYWHERE on the page -- including the history
// sidebar (where our own sent thread's title appears while a
// foreign thread is being viewed) and hidden/aria-hidden
// leaves -- and the body leg counted raw body text including
// sidebar/hidden subtrees. A foreign answer could therefore be
// served on echo evidence that never was the user message in
// the viewed thread. Echo evidence must be a visible leaf in
// the conversation surface: never inside navigation/sidebar/
// history chrome, never hidden or aria-hidden, and the body
// leg counts only that same visible conversation surface.
// H51-5 the background per-site queue depth cap freed a slot
// when queued work expired/was cancelled, but the retained
// promise chain still held every expired/cancelled node's
// closure (and its up-to-120k-char prompt) until the head
// settled, so expiry churn behind a hung head retained prompts
// without bound (OOM) despite the depth cap. Retained chain
// nodes and retained prompt chars are now bounded per site;
// excess work refuses exact not-dispatched
// BROWSER_SESSION_CAPACITY at queue-capacity naming the
// retained depth/chars and bounds, and drains back to
// accepting work once the chain settles. Fixture evidence
// only: DOM/chrome shims run the real extension scripts; no
// live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")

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
      ?? null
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
  return { op, state, document, body, location }
}

// Duck surface with an empty baseline. answerMode "append" lands
// our answer after answerDelayMs; "none" lands nothing (the
// onSend hook stages whatever the scenario needs: a foreign
// thread switch replaces the composer element, a genuine
// remount keeps our prompt echo visible).
function duckSurface({ onSend = null, answerMode = "append",
  answerDelayMs = 50 } = {}) {
  return (body, document, location) => {
    const state = { sends: 0, location, body, document }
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
    const leaves = []
    const appendAnswer = (text) => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" }, text)
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      leaves.push(leaf)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    state.appendAnswer = appendAnswer
    state.replaceAnswer = (index, text) => { leaves[index].ownText = text }
    state.appendUserBubble = (text) => {
      const bubble = new El("div", { class: "user-bubble" }, text)
      bubble.ownerDocument = document
      body.append(bubble)
    }
    state.appendUserBubbleParts = (parts) => {
      const bubble = new El("div", { class: "user-bubble" })
      for (const part of parts) bubble.append(new El("p", {}, part))
      bubble.ownerDocument = document
      for (const el of bubble.querySelectorAll("*"))
        el.ownerDocument = document
      body.append(bubble)
    }
    // A history-sidebar entry / hidden leaf carrying text.
    state.appendChromeLeaf = (text, wrapTag = "aside",
      wrapAttrs = {}) => {
      const wrap = new El(wrapTag, wrapAttrs)
      const leaf = new El("div", {}, text)
      wrap.append(leaf)
      wrap.ownerDocument = document
      leaf.ownerDocument = document
      body.append(wrap)
      return wrap
    }
    // An answer whose body is several leaf parts (e.g. a leaf
    // quoting the prompt exactly, plus other answer text).
    state.appendAnswerParts = (parts) => {
      const leaf = new El("div",
        { class: "space-y-4 whitespace-normal" })
      for (const part of parts) leaf.append(new El("div", {}, part))
      const wrap = new El("h3", { "data-response-heading": "active" })
      wrap.append(new El("div").append(new El("div").append(leaf)))
      answers.append(wrap)
      leaves.push(leaf)
      for (const el of wrap.querySelectorAll("*"))
        el.ownerDocument = document
    }
    // A thread switch / remount: the filled composer element is
    // gone and a fresh empty composer stands in its place.
    state.replaceComposer = () => {
      state.composer.remove()
      const fresh = new El("textarea", { name: "user-prompt" })
      fresh.ownerDocument = document
      body.append(fresh)
      state.composer = fresh
    }
    const composer = new El("textarea", { name: "user-prompt" })
    const slot = new El("span")
    composer.addEventListener("input", () => {
      let send = slot.children[0]
      if (composer.value && !send) {
        send = new El("button", { "aria-label": "Ask" }, "Ask")
        send.ownerDocument = document
        slot.append(send)
        send.onclick = () => {
          state.sends++
          const prompt = composer.value
          composer.value = ""
          send.remove()
          onSend?.(state, prompt)
          if (answerMode === "append")
            setTimeout(() => appendAnswer(`Answer to: ${prompt}`),
              answerDelayMs)
        }
      }
      if (!composer.value && send) send.remove()
    })
    state.composer = composer
    body.append(trigger, menu, answers, composer, slot)
    return state
  }
}
const PROMPT = "please explain quasars simply"
const duckChat = (page, prompt = PROMPT) => page.op({
  type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
  model: { label: "Model X", value: "model-x" },
  prompt, timeoutMs: 20000 })
const conflictDispatched = { ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: true,
  errorStage: "conflict-thread-unproven" }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe("H51-2 prompt echo counts only the visible conversation surface", () => {
  const foreignWith = (stage) => loadPage("https://duck.ai", duckSurface({
    answerMode: "none",
    onSend: (state, prompt) => {
      // Switch to a foreign thread (composer replaced, no user
      // bubble of ours in the viewed thread); stage() plants
      // the echo-shaped text outside the conversation surface.
      state.replaceComposer()
      stage(state, prompt)
      setTimeout(() => state.appendAnswer("FOREIGN ANSWER BODY"), 400)
    } }))

  test("sidebar history leaf with exact prompt: conflict, not served", async () => {
    const page = foreignWith((state, prompt) =>
      state.appendChromeLeaf(prompt, "aside"))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("nav leaf with exact prompt: conflict, not served", async () => {
    const page = foreignWith((state, prompt) =>
      state.appendChromeLeaf(prompt, "nav"))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("role=navigation leaf with exact prompt: conflict", async () => {
    const page = foreignWith((state, prompt) =>
      state.appendChromeLeaf(prompt, "div", { role: "navigation" }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("sidebar-class leaf with exact prompt: conflict", async () => {
    const page = foreignWith((state, prompt) =>
      state.appendChromeLeaf(prompt, "div",
        { class: "chat-history-sidebar" }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("hidden (display:none) leaf with exact prompt: conflict", async () => {
    const page = foreignWith((state, prompt) => {
      const wrap = state.appendChromeLeaf(prompt, "div")
      wrap.style.display = "none"
    })
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("aria-hidden leaf with exact prompt: conflict", async () => {
    const page = foreignWith((state, prompt) =>
      state.appendChromeLeaf(prompt, "div", { "aria-hidden": "true" }))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("sidebar leaf merely containing the prompt (body leg): conflict", async () => {
    const page = foreignWith((state, prompt) =>
      state.appendChromeLeaf(`Recent chat: ${prompt} (continued)`,
        "aside"))
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("hidden leaf merely containing the prompt (body leg): conflict", async () => {
    const page = foreignWith((state, prompt) => {
      const wrap = state.appendChromeLeaf(
        `Template: ${prompt} -- end`, "div")
      wrap.style.display = "none"
    })
    expect(await duckChat(page)).toEqual(conflictDispatched)
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine remount, visible user bubble: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.replaceComposer()
        state.appendUserBubble(prompt)
        setTimeout(() => state.appendAnswer(
          "Quasars are bright galactic cores."), 400)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)

  test("genuine remount, multi-leaf user bubble: served", async () => {
    const page = loadPage("https://duck.ai", duckSurface({
      answerMode: "none",
      onSend: (state, prompt) => {
        state.replaceComposer()
        const [first, ...rest] = prompt.split(" ")
        state.appendUserBubbleParts([first, rest.join(" ")])
        setTimeout(() => state.appendAnswer(
          "Quasars are bright galactic cores."), 400)
      } }))
    expect(await duckChat(page)).toEqual({ ok: true,
      text: "Quasars are bright galactic cores.", dispatched: true })
    expect(page.state.sends).toBe(1)
  }, 30000)
})

// ---- background queue retained-chain bound (H51-5) ----
const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")

function loadBackground(onOp) {
  const tabs = []
  const replies = []
  const opMessages = []
  let handler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { handler = fn } },
    postMessage(value) { replies.push(value) }
  }
  const chrome = {
    runtime: {
      id: "test-extension-id",
      connectNative: () => port,
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) => `chrome-extension://test-extension-id/${path}`,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} }
    },
    tabs: {
      query: async ({ url } = {}) => {
        const origin = typeof url === "string"
          ? url.replace(/\/\*$/, "") : ""
        return tabs.filter((tab) => !origin
          || (tab.url || "").startsWith(origin + "/")
          || tab.url === origin)
      },
      create: async ({ url }) => {
        const tab = { id: tabs.length + 1, windowId: 1, url,
          title: "Site", status: "complete", active: true,
          lastAccessed: Date.now() }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id)
        if (!tab) throw new Error("No tab with id")
        return tab
      },
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready" }
        opMessages.push(message)
        return onOp(message, id)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    },
    action: {
      setBadgeText: async () => {}, setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  async function waitReply(requestId, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const reply = replies.find(
        (entry) => entry.requestId === requestId)
      if (reply) return reply
      if (Date.now() >= deadline)
        throw new Error(
          `no reply for ${requestId}: ${replies.length} replies`)
      await sleep(15)
    }
  }
  return { send: (message) => handler(message), waitReply,
    replies, opMessages }
}
const chat = (requestId, prompt, timeoutMs) => ({
  type: "chat-turn", requestId, siteId: "arena",
  model: { label: "M", value: "M" }, prompt, timeoutMs })

describe("H51-5 retained queue chain is bounded despite expiry churn", () => {
  test("expired max-size prompts still count: next max prompt refused exact", async () => {
    const bg = loadBackground(async (message) => {
      if (message.prompt === "blocker") await sleep(3000)
      return { ok: true, text: "OK", dispatched: true }
    })
    bg.send(chat("req-c52-blocker", "blocker", 20000))
    // Fill the live depth (32 incl. blocker) with max-size
    // prompts that expire while queued (1000ms budget, 250ms
    // dispatch margin): depth frees, but the retained chain
    // still holds every prompt until the blocker settles.
    const big = "x".repeat(120000)
    for (let i = 0; i < 31; i++)
      bg.send(chat(`req-c52-big-${i}`, big, 1000))
    const expired = await bg.waitReply("req-c52-big-30")
    expect(expired.error).toBe("BROWSER_UI_TIMEOUT")
    expect(expired.errorStage).toBe("queue-deadline")
    expect(expired.dispatched).toBe(false)
    // Live depth is back to 1, yet retained prompt chars are at
    // the bound: one more max prompt must refuse, proven
    // not-dispatched, naming retained chars/depth and bounds.
    bg.send(chat("req-c52-overflow", big, 20000))
    const refused = await bg.waitReply("req-c52-overflow")
    expect(refused.ok).toBe(false)
    expect(refused.error).toBe("BROWSER_SESSION_CAPACITY")
    expect(refused.errorStage).toBe("queue-capacity")
    expect(refused.dispatched).toBe(false)
    expect(refused.retainedDepth).toBe(32)
    expect(refused.retainedCap).toBe(64)
    expect(refused.retainedChars).toBe(31 * 120000 + "blocker".length)
    expect(refused.retainedCharsCap).toBe(32 * 120000)
    expect(refused.queueDepth).toBe(1)
    expect(refused.queueCap).toBe(32)
    // The refused prompt never dispatched; expired ones neither.
    expect((await bg.waitReply("req-c52-blocker")).ok).toBe(true)
    await sleep(300)
    expect(bg.opMessages.map((message) => message.prompt))
      .toEqual(["blocker"])
    // Once the chain drains, retained accounting frees and new
    // work is accepted again (no permanent capacity brick).
    bg.send(chat("req-c52-after", "after", 20000))
    expect((await bg.waitReply("req-c52-after")).ok).toBe(true)
  }, 30000)

  test("small-prompt expiry churn hits the retained chain cap", async () => {
    const bg = loadBackground(async (message) => {
      if (message.prompt === "blocker") await sleep(4500)
      return { ok: true, text: "OK", dispatched: true }
    })
    bg.send(chat("req-c52-chain-blocker", "blocker", 20000))
    // Two batches of 31 expiring small prompts + 1 more:
    // retained nodes = blocker + 63 = 64, the chain cap.
    let seq = 0
    for (const batch of [31, 31, 1]) {
      const ids = []
      for (let i = 0; i < batch; i++) {
        const id = `req-c52-chain-${seq++}`
        ids.push(id)
        bg.send(chat(id, `small ${id}`, 1000))
      }
      for (const id of ids) {
        const reply = await bg.waitReply(id)
        expect(reply.errorStage).toBe("queue-deadline")
        expect(reply.dispatched).toBe(false)
      }
    }
    bg.send(chat("req-c52-chain-overflow", "one too many", 20000))
    const refused = await bg.waitReply("req-c52-chain-overflow")
    expect(refused.ok).toBe(false)
    expect(refused.error).toBe("BROWSER_SESSION_CAPACITY")
    expect(refused.errorStage).toBe("queue-capacity")
    expect(refused.dispatched).toBe(false)
    expect(refused.retainedDepth).toBe(64)
    expect(refused.retainedCap).toBe(64)
    expect((await bg.waitReply("req-c52-chain-blocker")).ok).toBe(true)
    await sleep(300)
    expect(bg.opMessages.map((message) => message.prompt))
      .toEqual(["blocker"])
  }, 30000)
})
