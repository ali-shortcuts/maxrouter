// Bug hunt cycle 69 Arena regressions (H68-2, H68-4):
// H68-2: a deferred mutating evaluate re-checked nothing before
// handing the click/fill to the page, so an abort landing during
// the wait still mutated the tab late, with no exact
// not-dispatched vs uncertain stamp. Mutating evaluates under an
// abort signal now wait page-side for a driver gate release; an
// abort before release cancels the gate (provably no click/fill,
// not-dispatched, exact stage), an abort after release is stamped
// uncertain (the mutation may have landed, never resent).
// H68-4: the atomic Send/New Chat re-proof checked busy,
// attachment and composer count but never the draft value or the
// composer identity, so a draft swapped (or a foreign composer
// with the same text) after the dispatch-surface proof was sent
// or destroyed. The click evaluate now re-proves the exact draft
// value and composer key atomically and refuses not-dispatched.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// --- driver-level fake Arena page (cycle 67d pattern) ---
const PROMPT = "hello prompt here"
function arenaPage(hooks = {}) {
  const state = { phase: "pre", calls: [], echoSnapshots: 0,
    gate: { registered: false, released: false, cancelled: false },
    mutations: [] }
  const snap = () => {
    const base = {
      path: "/text",
      mode: { count: 1, current: "Chat", nameKind: "mode" },
      modality: { count: 1, current: "Text" },
      modelTrigger: { count: 1 },
      composer: { count: 1, name: "Ask anything...", value: "",
        editable: true, attachmentCount: 0, attachmentKinds: [] },
      send: { count: 0, enabled: false },
      newChat: { count: 1, kind: "button" },
      answers: [], answersAmbiguous: 0, generatingText: false,
      stop: { count: 0, enabled: false }, termsDialog: false,
      loginCount: 0, errorCount: 0, errorTexts: [],
      composerKey: "K1", urlKey: "U1",
      promptEcho: { exact: 0, body: 0 }, quotaGate: null,
      mentions: [], battleMode: false, picker: null,
      modeOptions: [], modalityOptions: []
    }
    if (state.phase === "filled") {
      base.composer.value = PROMPT
      base.send = { count: 1, enabled: true }
    }
    return structuredClone(base)
  }
  const page = {
    url: () => "https://arena.ai/text", isClosed: () => false,
    keyboard: { press: async () => {} },
    async evaluate(_fn, arg) {
      if (typeof arg === "string") {
        hooks.onChallengeProbe?.(state)
        return false
      }
      const { action } = arg
      state.calls.push({ action, arg: arg.arg })
      if (action === "snapshot") {
        if (arg.arg?.echoPrompt) {
          state.echoSnapshots++
          hooks.onEchoSnapshot?.(state.echoSnapshots, state)
        }
        return snap()
      }
      if (action === "__arenaGatePoll")
        return { ok: true, registered: state.gate.registered }
      if (action === "__arenaGateRelease") {
        state.gate.released = true
        hooks.onGateRelease?.(state)
        return { ok: true }
      }
      if (action === "__arenaGateCancel") {
        state.gate.cancelled = true
        hooks.onGateCancel?.(state)
        return { ok: true }
      }
      if (hooks.onAction) {
        const hooked = await hooks.onAction(action, arg.arg, state)
        if (hooked !== undefined) return hooked
      }
      if (action === "fillComposer") {
        state.phase = "filled"
        state.mutations.push("fill")
        return { ok: true, what: action, count: 1, value: arg.arg.text }
      }
      if (action === "clickSend") {
        state.mutations.push("send")
        return { ok: true, what: action, count: 1 }
      }
      return { ok: true, what: action, count: 1 }
    }
  }
  return { page, state }
}
const arenaSend = (page, options = {}) => {
  const driver = createArenaCandidateDriver()
  driver.bindContext({ section: "text", modelLabel: "claude-1",
    freshStart: true })
  return driver.sendTurn(page, { prompt: PROMPT, expectedAnswers: 0,
    section: "text", timeoutMs: 10_000, ...options })
}

describe("H68-2 deferred Arena evaluate vs abort", () => {
  test("abort before the fill evaluate is handed off: no fill, exact not-dispatched stamp", async () => {
    const controller = new AbortController()
    const { page, state } = arenaPage({
      // The second echo snapshot is the pre-fill re-proof; abort
      // lands in its challenge probe, after that snapshot settled
      // and before the deferred fill evaluate is handed off.
      onChallengeProbe: (st) => {
        if (st.echoSnapshots === 2) controller.abort()
      }
    })
    const error = await rejects(arenaSend(page,
      { signal: controller.signal }))
    expect(state.calls.some((c) => c.action === "fillComposer"))
      .toBe(false)
    expect(state.mutations).toEqual([])
    expect(error.name).toBe("AbortError")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("composer-fill")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
  })

  test("abort during the gated fill wait: gate cancelled, never released, no fill lands", async () => {
    const controller = new AbortController()
    let fillStarted
    const fillSeen = new Promise((resolve) => { fillStarted = resolve })
    const { page, state } = arenaPage({
      onAction: (action, _arg, st) => {
        if (action !== "fillComposer") return undefined
        // Page-side gate: the fill waits for release/cancel and
        // only mutates on release (real arenaDom gate semantics).
        st.gate.registered = false
        fillStarted()
        return new Promise((resolve) => {
          const timer = setInterval(() => {
            if (st.gate.released) {
              clearInterval(timer)
              st.phase = "filled"
              st.mutations.push("fill")
              resolve({ ok: true, what: action, count: 1,
                value: PROMPT })
            } else if (st.gate.cancelled) {
              clearInterval(timer)
              resolve({ ok: false, what: action, count: 0,
                cancelled: true })
            }
          }, 5)
        })
      }
    })
    const pending = arenaSend(page, { signal: controller.signal })
    await fillSeen
    await sleep(40)
    controller.abort()
    const error = await rejects(pending)
    await sleep(30)
    expect(state.gate.released).toBe(false)
    expect(state.gate.cancelled).toBe(true)
    expect(state.mutations).toEqual([])
    expect(error.name).toBe("AbortError")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("composer-fill")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
  })

  test("abort after the Send gate release: uncertain stamp, never not-dispatched", async () => {
    const controller = new AbortController()
    let releaseSeen
    const released = new Promise((resolve) => { releaseSeen = resolve })
    const { page, state } = arenaPage({
      onGateRelease: () => releaseSeen(),
      onAction: (action, _arg, st) => {
        if (action !== "clickSend") return undefined
        st.gate.registered = true
        return new Promise((resolve) => {
          const timer = setInterval(() => {
            if (st.gate.released) {
              clearInterval(timer)
              // The click lands after the release; an abort in
              // this window cannot recall it.
              setTimeout(() => {
                st.mutations.push("send")
                resolve({ ok: true, what: action, count: 1 })
              }, 60)
            }
          }, 5)
        })
      }
    })
    const pending = arenaSend(page, { signal: controller.signal })
    await released
    controller.abort()
    const error = await rejects(pending)
    await sleep(90)
    expect(state.mutations).toEqual(["fill", "send"])
    expect(error.notDispatched).toBe(false)
    expect(error.innerStage).toBe("send-click")
    expect(error.nextStep).toMatch(/do not resend/i)
  })
})

describe("H68-4 driver passes exact draft + identity to the click", () => {
  test("Send atomic draft drift refuses not-dispatched at composer-draft", async () => {
    const { page, state } = arenaPage({
      onAction: (action) => action === "clickSend"
        ? { ok: false, what: action, count: 1, draftDrift: true }
        : undefined
    })
    const error = await rejects(arenaSend(page))
    const click = state.calls.find((c) => c.action === "clickSend")
    expect(click.arg.expectedDraft).toBe(PROMPT)
    expect(click.arg.expectedComposerKey).toBe("K1")
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
  })

  test("Send atomic composer-identity drift refuses not-dispatched", async () => {
    const { page } = arenaPage({
      onAction: (action) => action === "clickSend"
        ? { ok: false, what: action, count: 1,
            composerIdentityDrift: true }
        : undefined
    })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("composer-identity")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
  })

  test("New Chat atomic draft drift refuses not-dispatched, draft preserved", async () => {
    const { page, state } = arenaPage({
      onAction: (action) => action === "clickNewChat"
        ? { ok: false, what: action, count: 1, draftDrift: true }
        : undefined
    })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.freshChat(page, "text"))
    const click = state.calls.find((c) => c.action === "clickNewChat")
    expect(click.arg.expectedDraft).toBe("")
    expect(click.arg.expectedComposerKey).toBe("K1")
    expect(error.innerStage).toBe("composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
  })
})

// --- real page-side arenaDom against a minimal fake DOM ---
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.childNodes = this.children
    this.parentElement = null
    this.ownText = text
    this.style = attrs.style ?? {}
    this.hidden = attrs.hidden === true
    this.value = ""
    this.isContentEditable = false
    this.clicks = 0
    this.scrollTop = 0
    this.scrollHeight = 0
    this.clientHeight = 0
  }
  append(...kids) {
    for (const kid of kids) {
      kid.parentElement = this
      this.children.push(kid)
    }
    return this
  }
  getAttribute(name) { return this.attrs.get(name) ?? null }
  hasAttribute(name) { return this.attrs.has(name) }
  get innerText() {
    return this.ownText
      + this.children.map((kid) => kid.innerText).join(" ")
  }
  get textContent() { return this.innerText }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentElement)
      if (cur === this) return true
    return false
  }
  closest(selector) {
    for (let cur = this; cur; cur = cur.parentElement)
      if (selector === "label" && cur.tagName === "LABEL") return cur
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selector === "*"
          || child.tagName === selector.toUpperCase()) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
  focus() {}
  scrollIntoView() {}
  click() { this.clicks++ }
  dispatchEvent() { return true }
  getBoundingClientRect() {
    return { width: 100, height: 20, left: 0, right: 100,
      top: 0, bottom: 20 }
  }
}

async function captureArenaDom() {
  let captured = null
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      captured = fn
      return { answers: [], answersAmbiguous: 0 }
    }
  }
  await createArenaCandidateDriver().snapshot(page)
  expect(typeof captured).toBe("function")
  return captured
}

async function withDom(body, fn) {
  const document = {
    body,
    querySelectorAll: (selector) =>
      body.querySelectorAll(selector === "body *" ? "*" : selector),
    querySelector: () => null,
    getElementById: () => null,
    elementFromPoint: () => body.children[0] ?? null
  }
  const saved = {}
  const globals = {
    document,
    location: { pathname: "/text", href: "https://arena.ai/text",
      origin: "https://arena.ai" },
    window: { innerWidth: 1200, innerHeight: 800 },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: el.style?.visibility ?? "visible",
      opacity: el.style?.opacity ?? "1",
      position: "static", overflow: "visible",
      overflowX: "visible", overflowY: el.style?.overflowY ?? "visible",
      pointerEvents: "auto"
    }),
    CSS: { escape: (value) => value },
    HTMLTextAreaElement: class {},
    HTMLInputElement: class {},
    InputEvent: class { constructor(type, init = {}) {
      this.type = type; this.data = init.data } },
    Event: class { constructor(type) { this.type = type } }
  }
  for (const [key, value] of Object.entries(globals)) {
    saved[key] = globalThis[key]
    globalThis[key] = value
  }
  try { return await fn() } finally {
    for (const key of Object.keys(globals)) globalThis[key] = saved[key]
  }
}

describe("H68-4 atomic Send/New Chat draft + identity re-proof", () => {
  test("Send refuses a swapped draft; exact draft clicks once", async () => {
    const arenaDom = await captureArenaDom()
    const body = new El("body")
    const composer = new El("textarea",
      { "aria-label": "Ask anything..." })
    composer.value = "foreign swapped draft"
    const send = new El("button", { "aria-label": "Send message" },
      "Send")
    body.append(composer, send)
    await withDom(body, () => {
      globalThis.document.elementFromPoint = () => send
      const drift = arenaDom({ action: "clickSend",
        arg: { expectedDraft: PROMPT } })
      expect(drift.ok).toBe(false)
      expect(drift.draftDrift).toBe(true)
      expect(send.clicks).toBe(0)
      composer.value = PROMPT
      const exact = arenaDom({ action: "clickSend",
        arg: { expectedDraft: PROMPT } })
      expect(exact.ok).toBe(true)
      expect(send.clicks).toBe(1)
    })
  })

  test("Send refuses a foreign composer holding the same draft text", async () => {
    const arenaDom = await captureArenaDom()
    const body = new El("body")
    const composer = new El("textarea",
      { "aria-label": "Ask anything..." })
    composer.value = PROMPT
    composer.__maxrouterComposerKey = "K2-foreign"
    const send = new El("button", { "aria-label": "Send message" },
      "Send")
    body.append(composer, send)
    await withDom(body, () => {
      globalThis.document.elementFromPoint = () => send
      const drift = arenaDom({ action: "clickSend",
        arg: { expectedDraft: PROMPT, expectedComposerKey: "K1" } })
      expect(drift.ok).toBe(false)
      expect(drift.composerIdentityDrift).toBe(true)
      expect(send.clicks).toBe(0)
    })
  })

  test("New Chat refuses a draft that appeared after the entry guard", async () => {
    const arenaDom = await captureArenaDom()
    const body = new El("body")
    const composer = new El("textarea",
      { "aria-label": "Ask anything..." })
    composer.value = "user draft typed late"
    const newChat = new El("button", { "aria-label": "New Chat" },
      "New Chat")
    body.append(composer, newChat)
    await withDom(body, () => {
      globalThis.document.elementFromPoint = () => newChat
      const drift = arenaDom({ action: "clickNewChat",
        arg: { expectedDraft: "" } })
      expect(drift.ok).toBe(false)
      expect(drift.draftDrift).toBe(true)
      expect(newChat.clicks).toBe(0)
      composer.value = ""
      const exact = arenaDom({ action: "clickNewChat",
        arg: { expectedDraft: "" } })
      expect(exact.ok).toBe(true)
      expect(newChat.clicks).toBe(1)
    })
  })

  test("gated mutating evaluate waits for release; cancel never clicks", async () => {
    const arenaDom = await captureArenaDom()
    const body = new El("body")
    const composer = new El("textarea",
      { "aria-label": "Ask anything..." })
    composer.value = PROMPT
    const send = new El("button", { "aria-label": "Send message" },
      "Send")
    body.append(composer, send)
    await withDom(body, async () => {
      globalThis.document.elementFromPoint = () => send
      const cancelled = arenaDom({ action: "clickSend",
        arg: { expectedDraft: PROMPT, __gateId: "gate-cancel",
          __mutateDeadlineEpochMs: Date.now() + 5_000 } })
      await sleep(20)
      expect(send.clicks).toBe(0)
      const poll = arenaDom({ action: "__arenaGatePoll",
        arg: { __gateId: "gate-cancel" } })
      expect(poll.registered).toBe(true)
      arenaDom({ action: "__arenaGateCancel",
        arg: { __gateId: "gate-cancel" } })
      const cancelledResult = await cancelled
      expect(cancelledResult.ok).toBe(false)
      expect(cancelledResult.cancelled).toBe(true)
      expect(send.clicks).toBe(0)

      const released = arenaDom({ action: "clickSend",
        arg: { expectedDraft: PROMPT, __gateId: "gate-release",
          __mutateDeadlineEpochMs: Date.now() + 5_000 } })
      await sleep(20)
      expect(send.clicks).toBe(0)
      arenaDom({ action: "__arenaGateRelease",
        arg: { __gateId: "gate-release" } })
      const releasedResult = await released
      expect(releasedResult.ok).toBe(true)
      expect(send.clicks).toBe(1)
    })
  })
})
