// Sprint 86 deepseek-ui lane regressions:
// H38-4 hidden Send clone, H38-6/Y26 alert clock, H38-8/B11
// answer-history deadline, H38-11 dispatch-evidence budget (via
// B5 obstructed path timing), H76-6 picker probe bounds, H76-7
// DeepSeek scan bounds, A35/B11 exactModelOption deadline, B5
// proven not-dispatched stamp, Y19 waitForIdle hold, Y33
// usableVisible match cap, H27-10 opacity-0 candidate, H65-9
// aux typing/draft POST refusal veto.
import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { createHash } from "node:crypto"
import {
  assertAnswerHistory, collectPickerRows,
  createChatNetworkObserver, exactModelOption, resolveSendControl,
  sendChat, usableVisible, waitForIdle
} from "../../src/browser/ui.mjs"
import { observeDeepSeekSurface }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rect = (left, top, width, height) => ({
  left, top, width, height, right: left + width, bottom: top + height })

function fakeNode({ id = null, tag = "DIV", type = null, label = null,
  rect: nodeRect, form = null, parent = null, attrs = {},
  style = {} }) {
  const node = {
    tagName: tag, type, form, parentElement: parent, attrs,
    __style: { display: "block", visibility: "visible", opacity: "1",
      pointerEvents: "auto", ...style },
    getBoundingClientRect: () => nodeRect,
    getAttribute: (name) => name === "aria-label" ? label
      : node.attrs[name] ?? null,
    setAttribute: (name, value) => { node.attrs[name] = value },
    removeAttribute: (name) => { delete node.attrs[name] },
    matches: (selector) => selector === ":disabled" ? false
      : selector.startsWith("#") ? id === selector.slice(1) : false,
    contains: (other) => {
      for (let n = other; n; n = n.parentElement) if (n === node) return true
      return false
    },
    closest: (selector) => {
      const tags = selector.split(",").map((part) => part.trim())
      for (let n = node; n; n = n.parentElement)
        if (tags.includes(n.tagName.toLowerCase())) return n
      return null
    },
    getRootNode: () => ({})
  }
  return node
}

describe("H38-4 hidden Send clone never wins", () => {
  test("aria-hidden and pointer-events-none clones are excluded", async () => {
    // Pointer-events: a child explicitly re-enabling it under a
    // none ancestor is legitimately clickable, so that variant
    // parks the clone itself; the others hide via the ancestor.
    for (const hidden of [
      { wrapper: { attrs: { "aria-hidden": "true" } } },
      { wrapper: { attrs: { inert: "" } } },
      { clone: { style: { pointerEvents: "none" } } },
      { wrapper: { style: { opacity: "0" } } }
    ]) {
      const row = fakeNode({ rect: rect(90, 590, 700, 70) })
      const composer = fakeNode({ id: "c", tag: "TEXTAREA",
        rect: rect(100, 600, 500, 50), parent: row })
      const wrapper = fakeNode({ rect: rect(600, 590, 120, 70),
        parent: row, ...(hidden.wrapper || {}) })
      // Larger hidden clone beside the composer.
      const clone = fakeNode({ id: "s", tag: "BUTTON", type: "submit",
        label: "Send", rect: rect(605, 595, 100, 60), parent: wrapper,
        ...(hidden.clone || {}) })
      const real = fakeNode({ tag: "BUTTON", type: "submit",
        label: "Send", rect: rect(720, 605, 40, 40), parent: row })
      const all = [composer, clone, real]
      globalThis.document = {
        querySelectorAll: (selector) =>
          selector === "[data-maxrouter-send]"
            ? all.filter((n) => n.attrs["data-maxrouter-send"])
            : selector === "#c" ? [composer] : [clone, real]
      }
      globalThis.innerWidth = 1280
      globalThis.innerHeight = 800
      globalThis.getComputedStyle = (node) => node.__style
      const page = {
        evaluate: async (fn, arg) => fn(arg),
        locator: (selector) => ({ selector })
      }
      const resolved = await resolveSendControl(page,
        { composer: "#c", send: "#s" }, { settleMs: 250 })
      expect(resolved.selector).toContain("data-maxrouter-send")
      expect(clone.attrs["data-maxrouter-send"]).toBeUndefined()
      expect(real.attrs["data-maxrouter-send"]).toBeTruthy()
    }
  })
})

describe("H38-8/B11 answer-history overall deadline", () => {
  test("hanging answer read expires at the total bound, exact stage", async () => {
    const page = { locator: () => ({ filter: () => ({
      count: async () => 3,
      nth: () => ({ innerText: () => new Promise(() => {}) })
    }) }) }
    const started = Date.now()
    const error = await assertAnswerHistory(page, { assistant: ".a" },
      ["a".repeat(64), "b".repeat(64), "c".repeat(64)],
      { timeoutMs: 300 }).then(() => null, (caught) => caught)
    expect(Date.now() - started).toBeLessThan(3000)
    expect(error?.message).toContain("BROWSER_UI_TIMEOUT")
    expect(error?.innerStage).toBe("answer-history-text")
  })

  test("in-page hash proof passes without transferring answer text", async () => {
    const texts = ["first", "second"]
    const hashes = texts.map((text) =>
      createHash("sha256").update(text).digest("hex"))
    const page = { locator: () => ({ filter: () => ({
      count: async () => texts.length,
      evaluateAll: async (fn, arg) =>
        fn(texts.map((innerText) => ({ innerText })), arg),
      nth: () => { throw new Error("must not read text in Node") }
    }) }) }
    await assertAnswerHistory(page, { assistant: ".a" }, hashes)
  })
})

test("A35/B11 exactModelOption deadline bounds a hanging count", async () => {
  const options = { count: () => new Promise(() => {}) }
  const started = Date.now()
  const error = await exactModelOption(options,
    { modelIdAttribute: "data-testid" }, { value: "m" }, null,
    { timeoutMs: 200 }).then(() => null, (caught) => caught)
  expect(Date.now() - started).toBeLessThan(3000)
  expect(error?.innerStage).toBe("model-option-read")
})

test("Y19 waitForIdle never declares idle from one deadline sample", async () => {
  const page = { locator: () => ({ filter: () => ({
    evaluateAll: async (fn) => fn([])
  }) }) }
  const started = Date.now()
  await waitForIdle(page, "#busy", { timeoutMs: 10 })
  expect(Date.now() - started).toBeGreaterThanOrEqual(350)
})

test("Y33 usableVisible caps the duplicate match walk", async () => {
  let evaluates = 0
  const page = { locator: () => ({ filter: () => ({
    count: async () => 5000,
    nth: () => ({ evaluate: async () => { evaluates++; return null } })
  }) }) }
  const error = await usableVisible(page, "#c", { settleMs: 250 })
    .then(() => null, (caught) => caught)
  expect(error?.message).toContain("beyond the reviewed bound of 64")
  expect(evaluates).toBe(0)
})

test("H27-10 opacity-0 lone candidate is not usable", async () => {
  const node = fakeNode({ tag: "TEXTAREA", rect: rect(0, 0, 200, 50),
    style: { opacity: "0" } })
  node.readOnly = false
  globalThis.getComputedStyle = (n) => n.__style
  globalThis.document = { querySelectorAll: () => [] }
  const candidate = {
    filter: () => candidate,
    count: async () => 1,
    evaluate: async (fn, arg) => fn(node, arg)
  }
  const page = { locator: () => candidate }
  await expect(usableVisible(page, "#c",
    { settleMs: 250, editable: true }))
    .rejects.toThrow(/BROWSER_LAYOUT_CHANGED/)
})

test("H65-9 aux typing/draft ok never cancels a refusal veto", () => {
  const page = new EventEmitter()
  const observer = createChatNetworkObserver(page, siteById("duckai"))
  observer.markDispatch()
  const req = (url) => ({ method: () => "POST", url: () => url })
  const res = (request, status) => ({
    request: () => request, url: () => request.url(),
    status: () => status })
  const chat = req("https://duck.ai/duckchat/v1/chat")
  page.emit("request", chat)
  page.emit("response", res(chat, 418))
  expect(observer.state.refusalsSinceOk).toBe(1)
  for (const auxUrl of [
    "https://duck.ai/duckchat/v1/chat/typing",
    "https://duck.ai/duckchat/v1/chat/draft",
    "https://duck.ai/duckchat/v1/chat?action=typing"
  ]) {
    const aux = req(auxUrl)
    page.emit("request", aux)
    page.emit("response", res(aux, 200))
  }
  expect(observer.state.refusalsSinceOk).toBe(1)
  expect(observer.state.ok).toBe(0)
  observer.detach()
})

test("H76-6 picker probe bounds a deeply nested row", async () => {
  let innerTextReads = 0
  const makeNode = (parent, depth) => {
    const node = {
      tagName: "DIV", parentElement: parent, children: [],
      childNodes: [{ nodeType: 3, textContent: depth === 0 ? "Model" : "x" }],
      attrs: depth === 0 ? { "data-testid": "m" } : {},
      get innerText() { innerTextReads++; return "Model" },
      getAttribute: (name) => node.attrs[name] ?? null,
      hasAttribute: () => false,
      matches: () => false,
      getBoundingClientRect: () =>
        ({ width: 200, height: 32, top: 0, bottom: 32, left: 0, right: 200 }),
      querySelectorAll: () => {
        const out = []
        const walk = (n) => { for (const c of n.children) { out.push(c); walk(c) } }
        walk(node)
        return out
      },
      contains: (other) => {
        for (let n = other; n; n = n.parentElement)
          if (n === node) return true
        return false
      },
      getRootNode: () => ({})
    }
    if (parent) parent.children.push(node)
    return node
  }
  const root = makeNode(null, 0)
  let current = root
  for (let i = 1; i <= 800; i++) current = makeNode(current, i)
  globalThis.document = { querySelectorAll: () => [] }
  globalThis.getComputedStyle = () => ({})
  const options = {
    filter: () => options,
    evaluateAll: async (fn, arg) => fn([root], arg)
  }
  const page = { locator: () => options }
  const collected = await collectPickerRows(page,
    { modelOptions: "[role='option']", modelIdAttribute: "data-testid",
      composer: null, modelTrigger: null },
    { settleMs: 1, stabilityMs: 1, maxMs: 5000 })
  // Truncated scan fails closed as not-selectable, and no
  // aggregated innerText was ever read.
  expect(collected.rawRows[0].disabled).toBe(true)
  expect(innerTextReads).toBe(0)
})

test("H76-7 DeepSeek scan never aggregates ancestor text", async () => {
  let elementTextReads = 0
  const history = "word ".repeat(40_000)
  const divs = Array.from({ length: 100 }, () => ({
    tagName: "DIV", children: [],
    childNodes: [{ nodeType: 3, textContent: history }],
    get textContent() { elementTextReads++; return history },
    getAttribute: () => null, hasAttribute: () => false,
    getBoundingClientRect: () =>
      ({ x: 0, y: 500, width: 100, height: 40, left: 0, right: 100,
        top: 500, bottom: 540 }),
    querySelectorAll: () => [], closest: () => null,
    contains: () => false
  }))
  const composer = {
    tagName: "TEXTAREA", children: [], childNodes: [],
    textContent: "", value: "", disabled: false, readOnly: false,
    getAttribute: (name) =>
      name === "placeholder" ? "Message DeepSeek" : null,
    hasAttribute: () => false,
    getBoundingClientRect: () =>
      ({ x: 0, y: 500, width: 100, height: 40, left: 0, right: 100,
        top: 500, bottom: 540 }),
    querySelectorAll: () => [], closest: () => null,
    contains: () => false
  }
  globalThis.document = { querySelectorAll: (selector) =>
    selector === "textarea" ? [composer]
      : selector.includes("div") ? divs : [] }
  globalThis.location = { origin: "https://chat.deepseek.com",
    pathname: "/", href: "https://chat.deepseek.com/" }
  globalThis.window = { innerWidth: 1200, innerHeight: 900 }
  globalThis.getComputedStyle = () => ({ display: "block",
    visibility: "visible", opacity: "1", cursor: "auto",
    position: "static", animationName: "none", pointerEvents: "auto" })
  const page = { evaluate: async (fn, arg) => fn(arg) }
  await observeDeepSeekSurface(page).catch(() => {})
  expect(elementTextReads).toBe(0)
})

// sendChat mock shared by B5 and H38-6.
function sendPage({ obstructed = false, alertDuringBusy = false } = {}) {
  const state = { composerValue: "", sent: 0, sentAt: 0 }
  const composerNode = {
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(next) { state.composerValue = next },
    get innerText() { return state.composerValue },
    tagName: "TEXTAREA", parentElement: null, readOnly: false,
    getBoundingClientRect: () => rect(100, 600, 500, 50),
    getAttribute: () => null, matches: () => false,
    getRootNode: () => ({})
  }
  const busy = () => state.sentAt
    && Date.now() - state.sentAt < 1200
  const answerLanded = () => state.sentAt
    && Date.now() - state.sentAt >= 1200
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      locator: () => control({ count: async () => 0 }),
      ...extra
    }
    return locator
  }
  const SEL = { composer: "#c", send: "#s", newChat: "#n",
    assistant: ".a", busy: "#busy", error: ".err", done: ".done" }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, scope: 3, disabled: false, area: 1000 }]
          : arg && typeof arg === "object" && arg.maxrouterPromptEcho
            ? { exact: 0, body: 0 }
            : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === SEL.assistant) {
        const locator = { filter: () => locator,
          count: async () => answerLanded() ? 1 : 0,
          nth: () => control({
            innerText: async () => "Answer",
            locator: () => control({
              count: async () => answerLanded() ? 1 : 0 }) }),
          evaluateAll: async (fn, arg) => fn(
            answerLanded() ? [{ innerText: "Answer" }] : [], arg) }
        return locator
      }
      if (selector === SEL.error) return control({
        count: async () => alertDuringBusy && busy() ? 1 : 0 })
      if (selector === SEL.busy) return control({
        evaluateAll: async (fn) => fn(busy()
          ? [{ matches: () => false, getAttribute: () => null,
              parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === SEL.composer) return control({
        fill: async (text) => { state.composerValue = text } })
      if (selector === SEL.send
        || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async (options) => {
          if (options?.trial) return
          if (obstructed) {
            const error = new Error(
              "Timeout 5000ms exceeded. waiting for element to be visible, enabled and stable; <div> intercepts pointer events")
            error.name = "TimeoutError"
            throw error
          }
          state.sent++; state.sentAt = Date.now()
          state.composerValue = ""
        } })
      return control()
    }
  }
  return { page, state, SEL }
}

test("B5 obstructed click keeps proven not-dispatched stamp", async () => {
  const { page, SEL } = sendPage({ obstructed: true })
  const error = await sendChat(page, siteById("gemma"), SEL, {
    prompt: "hello", timeoutMs: 10_000
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_CONTROL_OBSTRUCTED")
  expect(error?.notDispatched).toBe(true)
  expect(error?.dispatched).toBe(false)
  expect(error?.innerStage).toBe("send-click")
  expect(error?.nextStep).toContain("nothing was dispatched")
}, 20_000)

test("H38-6/Y26 alert aged during busy does not discard landed answer", async () => {
  const { page, state, SEL } = sendPage({ alertDuringBusy: true })
  const answer = await sendChat(page, siteById("gemma"), SEL, {
    prompt: "hello", timeoutMs: 15_000
  })
  expect(state.sent).toBe(1)
  expect(answer).toBe("Answer")
}, 20_000)
