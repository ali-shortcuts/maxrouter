// Bug hunt cycle 50 regressions (H49-6/H49-10/H49-11):
// H49-6: ui vacuous-history serving gate let the identity pin alone
// (same stamped composer + pinned dispatch URL, or the exact prompt
// retained in the composer beside the pinned URL) serve an answer
// with no dispatch-bound evidence at all: no busy, no composer
// clear, no streaming growth, no prompt echo. A static foreign
// answer beside a foreign/retained draft was served as this turn.
// The pin is now only corroboration beside real bound evidence.
// H49-10: Arena/DeepSeek checked abort/deadline before onSubmit but
// never after it, so an abort or deadline expiry landing inside
// onSubmit still fired the Send click (Arena's evaluate race does
// not recall a dispatched evaluate). Both drivers now re-gate
// after onSubmit and fail exact not-dispatched, zero clicks.
// H49-11: Arena nameOf ranked placeholder/title above visible text,
// so a foreign control visibly labelled "Delete" with
// title="Send message" was named Send and clicked. Name-from-
// content roles now take visible text before placeholder/title
// (title stays the last-resort name for icon-only controls, and
// textbox/composer placeholder still outranks the draft text).
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { sendDeepSeekChat }
  from "../../src/browser/deepseek-driver.mjs"
import { createHostTurnDeadline }
  from "../../src/browser/turn-deadline.mjs"
import { sendChat } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const PROMPT = "cycle50 unique prompt text"
const spinUntilExpired = (deadline) => {
  while (!deadline.expired()) { /* expiry lands inside onSubmit */ }
}

// ---- ui sendChat fake surface (cycle47 shape) ----
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
function uiPage({ onSend = null } = {}) {
  const state = { composerValue: "", answers: [], sent: 0,
    submitted: 0, url: "https://gemmaai.online/chat",
    echo: { exact: 0, body: 0 } }
  const node = () => {
    const el = {
      isContentEditable: false, innerText: "", readOnly: false,
      parentElement: null,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0,
        bottom: 20, width: 100, height: 20 }),
      getAttribute: () => null,
      matches: () => false
    }
    Object.defineProperty(el, "value", {
      get: () => state.composerValue,
      set: (value) => { state.composerValue = value } })
    return el
  }
  state.composerNode = node()
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      click: async () => {},
      focus: async () => {},
      getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) =>
        fn.toString().includes("activeElement")
          ? true : fn(state.composerNode, arg),
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length,
      nth: (index) => control({
        innerText: async () => state.answers[index],
        locator: () => control({ count: async () => 1 })
      }),
      evaluateAll: async (fn) =>
        fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => state.url,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.maxrouterPromptEcho
          ? state.echo
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha"))
        return control({ count: async () => 0 })
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.error)
        return control({ count: async () => 0 })
      if (selector === SELECTORS.busy)
        return control({ evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.composer)
        return control({
          fill: async (text) => { state.composerValue = text } })
      if (selector === SELECTORS.send
        || selector.startsWith("[data-maxrouter-send="))
        return control({
          click: async (options) => {
            if (options?.trial) return
            state.sent++
            if (onSend) onSend(state)
            else {
              state.composerValue = ""
              state.answers.push("OK")
            }
          }
        })
      return control()
    }
  }
  return { page, state }
}
const uiSend = (page, state) =>
  sendChat(page, siteById("gemma"), SELECTORS, { prompt: PROMPT,
    timeoutMs: 15_000, onSubmit: () => { state.submitted++ } })

describe("H49-6 ui identity pin alone never serves", () => {
  test("static answer beside a foreign draft, same composer + pinned url, no busy/echo: conflict, never served", async () => {
    const { page, state } = uiPage({ onSend: (s) => {
      s.answers.push("foreign static answer")
      s.composerValue = "someone else draft"
    } })
    const error = await rejects(uiSend(page, state))
    expect(error.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).not.toBe(true)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sent).toBe(1)
  })

  test("static answer beside the exact prompt retained in the composer, pinned url, no busy/echo: conflict, never served", async () => {
    const { page, state } = uiPage({ onSend: (s) => {
      s.answers.push("foreign static answer")
      // Composer keeps the exact dispatched prompt (never cleared):
      // retained-exact + url pin alone is not dispatch evidence.
      s.composerValue = PROMPT
    } })
    const error = await rejects(uiSend(page, state))
    expect(error.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).not.toBe(true)
    expect(state.sent).toBe(1)
  })

  test("healthy fast completion, composer cleared, url pinned: returns", async () => {
    const { page, state } = uiPage()
    expect(await uiSend(page, state)).toBe("OK")
    expect(state.sent).toBe(1)
  })
})

// ---- Arena fake surface (cycle47 shape) ----
const MODEL_A = "claude-fixture-1"
function arenaPage({ onSend = null } = {}) {
  const state = { composerValue: "", answers: [],
    composerName: "Ask anything...", sends: 0,
    composerKey: "composer-1", urlKey: "url-1", path: "/text",
    generating: false, promptEcho: { exact: 0, body: 0 } }
  const snapshot = () => ({
    path: state.path,
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName, editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: state.answers.map((answer) => ({
      text: answer.text, modelLabel: answer.modelLabel ?? null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: state.generating,
    stop: { count: state.generating ? 1 : 0,
      enabled: state.generating },
    termsDialog: false, loginCount: 0,
    errorCount: 0, errorTexts: [],
    composerKey: state.composerKey, urlKey: state.urlKey,
    promptEcho: state.promptEcho,
    quotaGate: null, mentions: [], battleMode: false,
    picker: null, modeOptions: [], modalityOptions: []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickSend":
          state.sends++
          if (onSend) onSend(state)
          else {
            state.composerValue = ""
            state.answers.push({ text: "Real answer",
              modelLabel: MODEL_A })
            state.composerName = "Ask followup..."
          }
          return { ok: true, count: 1 }
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}
const arenaSend = (page, extra = {}) =>
  createArenaCandidateDriver().sendTurn(page, {
    prompt: PROMPT, expectedAnswers: 0, section: "text",
    timeoutMs: 15_000, ...extra })

describe("H49-6 Arena identity pin alone never serves", () => {
  test("static answer beside a foreign draft, same composer + pinned path, no busy/echo: conflict, never served", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.answers.push({ text: "foreign static answer",
        modelLabel: MODEL_A })
      s.composerValue = "someone else draft"
      s.composerName = "Ask followup..."
    } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sends).toBe(1)
  })
})

describe("H49-10 Arena abort/deadline inside onSubmit", () => {
  test("abort landing inside onSubmit: Send never clicks, exact not-dispatched", async () => {
    const { page, state } = arenaPage()
    const controller = new AbortController()
    const error = await rejects(arenaSend(page, {
      signal: controller.signal,
      onSubmit: () => controller.abort() }))
    expect(error.name).toBe("AbortError")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("send-click")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.sends).toBe(0)
  })

  test("deadline expiring inside onSubmit: Send never clicks, exact not-dispatched timeout", async () => {
    const { page, state } = arenaPage()
    const deadline = createHostTurnDeadline(
      { timeoutMs: 600, captchaWaitMs: 0 })
    const error = await rejects(arenaSend(page, {
      deadline,
      onSubmit: () => spinUntilExpired(deadline) }))
    expect(error.message).toContain("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("turn-deadline")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.sends).toBe(0)
  })

  test("healthy onSubmit still dispatches exactly once and returns", async () => {
    const { page, state } = arenaPage()
    let submitted = 0
    expect(await arenaSend(page,
      { onSubmit: () => { submitted++ } })).toBe("Real answer")
    expect(submitted).toBe(1)
    expect(state.sends).toBe(1)
  })
})

// ---- DeepSeek fake surface (cycle48 shape) ----
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }
function deepSeekPage() {
  const state = { dispatched: false, composerValue: "", clicks: 0 }
  const scan = () => {
    const answers = state.dispatched
      ? ["prior proven answer", "real answer"] : ["prior proven answer"]
    return {
      pathname: "/a/chat/one", composerCount: 1, composerRect: RECT,
      composerValue: state.dispatched ? "" : state.composerValue,
      composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT },
      search: { count: 1, style: BLUE, rect: RECT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      sendProof: { kind: "pair", count: 2, sendRect: RECT,
        reason: null },
      newChatCount: 1, newChatRect: RECT,
      readAloudCount: answers.length, usageCostCount: answers.length,
      answers, answerShapeAmbiguous: false,
      busy: false, animatedCount: 0, errorKind: null,
      challenge: false, termsOverlay: false, loginWall: false,
      freshHeading: false, composerKey: "composer-1", urlKey: "one"
    }
  }
  const page = {
    evaluate: async () => scan(),
    mouse: { click: async () => {
      state.clicks++
      state.dispatched = true
      state.composerValue = ""
    } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => { state.composerValue = text },
        inputValue: async () => state.composerValue
      }
      return locator
    }
  }
  return { page, state }
}
const deepSeekSend = (page, extra = {}) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { prompt: "hello deepseek", timeoutMs: 10_000,
    expectedAnswers: 1, ...extra })

describe("H49-10 DeepSeek abort/deadline inside onSubmit", () => {
  test("abort landing inside onSubmit: Send never clicks, exact not-dispatched", async () => {
    const { page, state } = deepSeekPage()
    const controller = new AbortController()
    const error = await rejects(deepSeekSend(page, {
      signal: controller.signal,
      onSubmit: () => controller.abort() }))
    expect(error.name).toBe("AbortError")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("deepseek-send-click")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.clicks).toBe(0)
  })

  test("deadline expiring inside onSubmit: Send never clicks, exact not-dispatched timeout", async () => {
    const { page, state } = deepSeekPage()
    const deadline = createHostTurnDeadline(
      { timeoutMs: 600, captchaWaitMs: 0 })
    const error = await rejects(deepSeekSend(page, {
      deadline,
      onSubmit: () => spinUntilExpired(deadline) }))
    expect(error.code).toBe("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("turn-deadline")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.clicks).toBe(0)
  })

  test("healthy onSubmit still clicks exactly once and returns", async () => {
    const { page, state } = deepSeekPage()
    let submitted = 0
    expect(await deepSeekSend(page,
      { onSubmit: () => { submitted++ } })).toBe("real answer")
    expect(submitted).toBe(1)
    expect(state.clicks).toBe(1)
  })
})

// ---- Arena in-page DOM engine (nameOf) over a minimal DOM shim ----
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.value = attrs.value ?? ""
    this.disabled = false
    this.readOnly = false
    this.isContentEditable = attrs.contenteditable === "true"
    this.hidden = false
    this.clicks = 0
    this.ownText = text
  }
  get id() { return this.attrs.get("id") ?? "" }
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
      + this.children.map((c) => c.textContent).join(" ")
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
      if (selector === "label" && node.tagName === "LABEL") return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selector === "*") found.push(child)
        walk(child)
      }
    }
    if (selector === "*") walk(this)
    return found
  }
  cloneNode(deep) {
    const copy = new El(this.tagName, Object.fromEntries(this.attrs),
      this.ownText)
    copy.value = this.value
    if (deep) copy.append(...this.children.map((c) => c.cloneNode(true)))
    return copy
  }
  click() { this.clicks++ }
  focus() {}
  scrollIntoView() {}
  dispatchEvent() { return true }
  getBoundingClientRect() {
    return { width: 100, height: 20, left: 0, right: 100,
      top: 0, bottom: 20 }
  }
}
function arenaDomPage(extra) {
  const body = new El("body")
  const composer = new El("textarea",
    { placeholder: "Ask anything..." })
  body.append(
    new El("button", {}, "New Chat"),
    new El("div", { role: "combobox", "aria-label": "Mode" }, "Chat"),
    new El("button", {}, "Modality: Text"),
    new El("button", { "aria-label": "Model" }, "Model"),
    composer)
  const state = { composer, topEl: null, domFn: null }
  extra?.(body, state)
  const document = {
    body,
    querySelectorAll: (selector) =>
      selector === "body *" || selector === "*"
        ? body.querySelectorAll("*") : [],
    getElementById: (id) =>
      body.querySelectorAll("*").find((el) => el.id === id) ?? null,
    elementFromPoint: () => state.topEl
  }
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    evaluate: async (fn, arg) => {
      const saved = {}
      const globals = {
        document,
        location: { pathname: "/text", href: "https://arena.ai/text" },
        window: { innerWidth: 1280, innerHeight: 800 },
        innerWidth: 1280, innerHeight: 800,
        CSS: { escape: (value) => String(value) },
        getComputedStyle: () => ({
          display: "block", visibility: "visible", opacity: "1",
          position: "static", pointerEvents: "auto",
          overflow: "visible", overflowX: "visible",
          overflowY: "visible" })
      }
      for (const [key, value] of Object.entries(globals)) {
        saved[key] = globalThis[key]
        globalThis[key] = value
      }
      try {
        if (arg && typeof arg === "object" && arg.action) {
          state.domFn = fn
          return fn(arg)
        }
        return fn(arg)
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete globalThis[key]
          else globalThis[key] = value
        }
      }
    }
  }
  return { page, state, body }
}
const arenaSnapshot = (page) =>
  createArenaCandidateDriver().snapshot(page)

describe("H49-11 Arena visible text outranks title/placeholder", () => {
  test("foreign Delete/Archive controls titled/placeholdered Send message are never the Send control", async () => {
    const del = new El("button", { title: "Send message" }, "Delete")
    const archive = new El("button",
      { placeholder: "Send message" }, "Archive")
    const { page, state } = arenaDomPage((body) => {
      body.append(del, archive)
    })
    const snap = await arenaSnapshot(page)
    expect(snap.send.count).toBe(0)
    state.topEl = del
    const clicked = await page.evaluate(state.domFn,
      { action: "clickSend", arg: {} })
    expect(clicked.ok).toBe(false)
    expect(del.clicks).toBe(0)
    expect(archive.clicks).toBe(0)
  })

  test("real aria Send beside a foreign titled control: exactly one, click lands on the real Send only", async () => {
    const del = new El("button", { title: "Send message" }, "Delete")
    const send = new El("button",
      { "aria-label": "Send message" }, "Send")
    const { page, state } = arenaDomPage((body) => {
      body.append(del, send)
    })
    const snap = await arenaSnapshot(page)
    expect(snap.send.count).toBe(1)
    state.topEl = send
    const clicked = await page.evaluate(state.domFn,
      { action: "clickSend", arg: {} })
    expect(clicked.ok).toBe(true)
    expect(send.clicks).toBe(1)
    expect(del.clicks).toBe(0)
  })

  test("visible-text Send message with a foreign title still resolves as Send", async () => {
    const send = new El("button", { title: "Delete" }, "Send message")
    const { page } = arenaDomPage((body) => { body.append(send) })
    const snap = await arenaSnapshot(page)
    expect(snap.send.count).toBe(1)
  })

  test("icon-only button keeps title as its last-resort name", async () => {
    const send = new El("button", { title: "Send message" }, "")
    const { page } = arenaDomPage((body) => { body.append(send) })
    const snap = await arenaSnapshot(page)
    expect(snap.send.count).toBe(1)
  })

  test("picker option visible text outranks its title", async () => {
    const { page } = arenaDomPage((body) => {
      const dialog = new El("div",
        { role: "dialog", "aria-label": "Mention a model" })
      dialog.append(
        new El("input",
          { role: "combobox", "aria-label": "Search models" }),
        new El("div",
          { role: "option", "aria-selected": "true",
            title: "gpt-fixture-9" }, "claude-fixture-1"))
      body.append(dialog)
    })
    const snap = await arenaSnapshot(page)
    expect(snap.picker.rows.map((row) => row.rawName))
      .toEqual(["claude-fixture-1"])
  })

  test("composer placeholder still outranks the draft text", async () => {
    const { page } = arenaDomPage((body, state) => {
      state.composer.remove()
      const editable = new El("div",
        { contenteditable: "true", placeholder: "Ask anything..." },
        "my draft text")
      body.append(editable)
    })
    const snap = await arenaSnapshot(page)
    expect(snap.composer.count).toBe(1)
    expect(snap.composer.name).toBe("Ask anything...")
  })
})
