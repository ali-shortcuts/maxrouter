// Bug hunt cycle 80c regression (DeepSeek + sites):
// H79-4 the DeepSeek composer fill ran after the proven scan and
// an awaited composer count with no re-proof, so a tab that
// navigated to a foreign origin (or switched thread, or gained a
// foreign draft) in that window received the prompt in its
// composer before the after-fill scan could refuse dispatch.
// The fill now re-proves the full surface immediately before
// filling and re-proves origin/thread/composer/draft atomically
// in the same in-page tick as the mutation.
// H79-6 Playwright engine selectors (text=Send,
// role=button[name="Send"], xpath=..., css=/id=/data-testid=
// engines, internal:*, bare // XPath, >> chaining incl. nth=0,
// regex text pseudos) bypassed the selector-map duplicate/alias
// gate, so discovery could click Send as the model trigger.
// Engine forms now refuse at the selector-map stage in every
// layer; documented CSS (including quoted :has-text) still passes.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { sendDeepSeekChat, DEEPSEEK_ORIGIN }
  from "../../src/browser/deepseek-driver.mjs"
import { mergeSelectorMaps, selectorMap, siteById }
  from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }
const OK_HIT = { ok: true, reason: null }

function scan(overrides = {}) {
  const answers = overrides.answers ?? []
  return {
    origin: DEEPSEEK_ORIGIN, pathname: "/", composerCount: 1,
    composerRect: RECT, composerValue: "", composerEditable: true,
    composerAttachments: 0,
    deepThink: { count: 1, style: NEUTRAL, rect: RECT, hit: OK_HIT },
    search: { count: 1, style: BLUE, rect: RECT, hit: OK_HIT },
    unnamedButtons: [{ rect: RECT, animated: false },
      { rect: RECT, animated: false }],
    sendProof: { kind: "pair", count: 2, sendRect: RECT,
      hit: OK_HIT, reason: null },
    newChatCount: 1, newChatRect: RECT, newChatHit: OK_HIT,
    readAloudCount: answers.length, usageCostCount: answers.length,
    answers, answerShapeAmbiguous: false, busy: false,
    animatedCount: 0, errorKind: null, challenge: false,
    termsOverlay: false, loginWall: false, freshHeading: true,
    composerKey: "composer-1", urlKey: "fresh",
    promptEcho: { exact: 0, body: 0, truncated: false },
    ...overrides
  }
}

const PROMPT = "cycle80c intended prompt"
function fakePage({ pre, onCount = null, atomicVerdict = undefined }) {
  const queue = [...pre]
  const state = { clicks: 0, fills: [], atomicArgs: [], value: "",
    dispatched: false }
  const page = {
    url: () => state.url ?? `${DEEPSEEK_ORIGIN}/`,
    evaluate: async () => {
      if (!state.dispatched)
        return queue.length > 1 ? queue.shift() : queue[0]
      return scan({ pathname: "/a/chat/one", urlKey: "one",
        composerValue: "", answers: ["new answer"],
        promptEcho: { exact: 1, body: 1, truncated: false } })
    },
    mouse: { click: async () => {
      state.clicks++; state.dispatched = true; state.value = "" } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => { onCount?.(state); return 1 },
        fill: async (text) => {
          state.fills.push(text); state.value = text },
        inputValue: async () => state.value
      }
      if (atomicVerdict !== undefined)
        locator.evaluate = async (fn, arg) => {
          state.atomicArgs.push({ fn, arg })
          const verdict = typeof atomicVerdict === "function"
            ? atomicVerdict(arg) : atomicVerdict
          if (verdict?.ok) state.value = arg.text
          return verdict
        }
      return locator
    }
  }
  return { page, state }
}
const send = (page) => sendDeepSeekChat(page, siteById("deepseek"),
  { prompt: PROMPT, expectedAnswers: 0, timeoutMs: 20_000 })

describe("H79-4 DeepSeek fill re-proves before mutating", () => {
  test("foreign navigation during composer count: zero fill, origin-mismatch", async () => {
    const { page, state } = fakePage({
      pre: [scan(), scan({ origin: "https://evil.example" })],
      onCount: (s) => { s.url = "https://evil.example/" } })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_LOGIN_REQUIRED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was filled/)
    expect(state.fills).toEqual([])
    expect(state.clicks).toBe(0)
  })

  test("thread switch during composer count: zero fill, conflict", async () => {
    const { page, state } = fakePage({
      pre: [scan(), scan({ urlKey: "foreign-thread" })] })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(true)
    expect(state.fills).toEqual([])
    expect(state.clicks).toBe(0)
  })

  test("foreign draft appearing during count is never overwritten", async () => {
    const { page, state } = fakePage({
      pre: [scan(), scan({ composerValue: "foreign draft" })] })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_COMPOSER_NOT_EMPTY")
    expect(error.innerStage).toBe("deepseek-composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(state.fills).toEqual([])
    expect(state.clicks).toBe(0)
  })

  test("busy starting during count refuses before fill", async () => {
    const { page, state } = fakePage({
      pre: [scan(), scan({ busy: true })] })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_BUSY")
    expect(error.innerStage).toBe("deepseek-busy")
    expect(state.fills).toEqual([])
    expect(state.clicks).toBe(0)
  })

  test("atomic fill verdicts map to exact refusals, legacy fill unused", async () => {
    const cases = [
      [{ ok: false, reason: "origin" },
        "BROWSER_LOGIN_REQUIRED", "origin-mismatch"],
      [{ ok: false, reason: "thread" },
        "BROWSER_CONVERSATION_CONFLICT", "conflict-thread-unproven"],
      [{ ok: false, reason: "draft" },
        "BROWSER_COMPOSER_NOT_EMPTY", "deepseek-composer-draft"],
      [{ ok: false, reason: "composer", count: 2 },
        "BROWSER_LAYOUT_CHANGED", "deepseek-composer"]
    ]
    for (const [verdict, code, innerStage] of cases) {
      const { page, state } = fakePage({
        pre: [scan(), scan()], atomicVerdict: verdict })
      const error = await rejects(send(page))
      expect(error.code).toBe(code)
      expect(error.innerStage).toBe(innerStage)
      expect(error.notDispatched).toBe(true)
      expect(state.fills).toEqual([])
      expect(state.clicks).toBe(0)
      expect(state.atomicArgs).toHaveLength(1)
      expect(state.atomicArgs[0].arg).toEqual({
        origin: DEEPSEEK_ORIGIN, pathname: "/", urlKey: "fresh",
        text: PROMPT, expectedDrafts: [] })
    }
  })

  test("healthy atomic fill serves the turn exactly once", async () => {
    const { page, state } = fakePage({
      pre: [scan(), scan(), scan({ composerValue: PROMPT }),
        scan({ composerValue: PROMPT })],
      atomicVerdict: (arg) => ({ ok: true, value: arg.text }) })
    expect(await send(page)).toBe("new answer")
    expect(state.clicks).toBe(1)
    expect(state.fills).toEqual([])
    expect(state.atomicArgs).toHaveLength(1)
  })

  test("in-page atomic fill refuses foreign origin/thread/draft and edits nothing", async () => {
    const { page, state } = fakePage({
      pre: [scan(), scan()],
      atomicVerdict: { ok: false, reason: "origin" } })
    await rejects(send(page))
    const fillInPage = state.atomicArgs[0].fn
    const arg = { origin: DEEPSEEK_ORIGIN, pathname: "/",
      urlKey: null, text: PROMPT, expectedDrafts: [] }

    class FakeTextArea {}
    Object.defineProperty(FakeTextArea.prototype, "value", {
      get() { return this._value ?? "" },
      set(next) { this._value = next } })
    const makeNode = (held) => {
      const node = new FakeTextArea()
      node._value = held
      node.disabled = false
      node.readOnly = false
      node.events = []
      node.getAttribute = (name) =>
        name === "placeholder" ? "Message DeepSeek" : null
      node.getBoundingClientRect = () => ({ width: 200, height: 40 })
      node.focus = () => {}
      node.dispatchEvent = (event) => {
        node.events.push(event.type); return true }
      return node
    }
    const saved = {}
    for (const key of ["location", "document", "getComputedStyle",
      "HTMLTextAreaElement", "InputEvent", "Event"]) {
      saved[key] = globalThis[key]
    }
    try {
      globalThis.HTMLTextAreaElement = FakeTextArea
      globalThis.getComputedStyle = () => ({
        display: "block", visibility: "visible", opacity: "1" })
      globalThis.InputEvent = class {
        constructor(type) { this.type = type } }
      globalThis.Event = class {
        constructor(type) { this.type = type } }
      const run = (node, location, composers = [node]) => {
        globalThis.location = location
        globalThis.document = {
          querySelectorAll: () => composers }
        return fillInPage(node, arg)
      }
      const home = { origin: DEEPSEEK_ORIGIN, pathname: "/",
        href: `${DEEPSEEK_ORIGIN}/` }

      let node = makeNode("")
      expect(run(node, { origin: "https://evil.example",
        pathname: "/", href: "https://evil.example/" }))
        .toEqual({ ok: false, reason: "origin" })
      expect(node.value).toBe("")

      node = makeNode("")
      expect(run(node, { ...home, pathname: "/a/chat/foreign" }))
        .toEqual({ ok: false, reason: "thread" })
      expect(node.value).toBe("")

      node = makeNode("foreign draft")
      expect(run(node, home)).toEqual({ ok: false, reason: "draft" })
      expect(node.value).toBe("foreign draft")

      node = makeNode("")
      expect(run(node, home, [node, makeNode("")]).reason)
        .toBe("composer")
      expect(node.value).toBe("")

      node = makeNode("")
      expect(run(node, home)).toEqual({ ok: true, value: PROMPT })
      expect(node.value).toBe(PROMPT)
      expect(node.events).toEqual(["input", "change"])
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete globalThis[key]
        else globalThis[key] = value
      }
    }
  })
})

describe("H79-6 Playwright engine selectors refuse at selector-map", () => {
  const duck = siteById("duckai")
  const g4f = siteById("g4f")
  const picker = { modelOptions: '[role="menuitem"]',
    modelIdAttribute: "text" }
  const refusal = (fn) => {
    try { fn() } catch (error) { return error }
    return null
  }

  test("engine forms cannot alias Send as the discovery trigger", () => {
    for (const modelTrigger of [
      "text=Send", 'text="Send"', "text=/^Send$/",
      'role=button[name="Send"]', 'xpath=//button[@aria-label="Send"]',
      '//button[@aria-label="Send"]', "..//button",
      'css=button[aria-label="Send"]', "id=sendButton",
      "data-testid=model-picker-button", "label=Send",
      "placeholder=Send", "alt=Send", "title=Send",
      'internal:text="Send"', 'internal:role=button[name="Send"]',
      'button[aria-label="Send"] >> nth=0',
      "button >> visible=true",
      'iframe >> button[aria-label="Send"]',
      'button[aria-label="Model"], text=Send',
      "button:has-text(/Send/)", 'button:text-matches("Send", "i")',
      "t\\65xt=Send"
    ]) {
      const error = refusal(() =>
        selectorMap(duck, { modelTrigger, ...picker }))
      expect(error?.message).toContain("INVALID_SELECTORS")
      expect(error?.message).toContain("modelTrigger")
      expect(error?.innerStage).toBe("selector-map")
      expect(error?.nextStep).toContain("distinct reviewed")
      expect(error?.nextStep).toContain("CSS")
    }
  })

  test("engine forms refuse in every slot and layer, never echoing text", () => {
    const secret = refusal(() => selectorMap(duck, {
      modelTrigger: "text=SECRET-DRAFT-TEXT", ...picker }))
    expect(secret?.message).not.toContain("SECRET-DRAFT-TEXT")
    expect(refusal(() => selectorMap(g4f, { composer: "id=sendButton" }))
      ?.innerStage).toBe("selector-map")
    expect(refusal(() => selectorMap(duck, { send: "text=Send" }))
      ?.message).toContain("send")
    expect(refusal(() => mergeSelectorMaps({ send: "text=Send" }, {}))
      ?.innerStage).toBe("selector-map")
    expect(refusal(() => mergeSelectorMaps({}, { send: "text=Send" }))
      ?.innerStage).toBe("selector-map")
  })

  test("documented CSS and reviewed production maps still pass", () => {
    for (const id of ["duckai", "g4f", "t3-chat", "gemma"])
      expect(() => selectorMap(siteById(id), {})).not.toThrow()
    expect(() => selectorMap(duck, {
      newChat: 'button:has-text("New Chat")' })).not.toThrow()
    expect(() => selectorMap(duck, {
      modelTrigger: 'button[ aria-label = "Select model" ]',
      ...picker })).not.toThrow()
    expect(() => selectorMap(duck, {
      modelTrigger: 'button[aria-label="text=Send"]',
      ...picker })).not.toThrow()
    expect(() => selectorMap(duck, {
      modelTrigger: 'button[aria-label="a >> b"]',
      ...picker })).not.toThrow()
    expect(() => selectorMap(duck, {
      modelTrigger: 'div:nth-child(2n+1) > button[aria-label="Model"]',
      modelOptions: '[role="menuitem"]',
      modelIdAttribute: "data-testid" })).not.toThrow()
  })
})
