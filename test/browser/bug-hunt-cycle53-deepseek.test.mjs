// Bug hunt cycle 53 (fixer DEEPSEEK): H52-5 fresh-turn completion
// identity vacuous at expectedAnswers=0, H52-6 coordinate-only
// clicks with no disabled/inert/elementFromPoint proof, H52-8
// non-send surface reads unbounded/abort-blind, H52-9 stability
// window measured pre-scan. Synthetic fake surfaces only; no
// website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { sendDeepSeekChat, selectDeepSeekMode, freshDeepSeekChat,
  discoverDeepSeekModels, assertDeepSeekReady,
  assertDeepSeekAnswerHistory, inspectDeepSeekTurnState }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }
const OK_HIT = { ok: true, reason: null }
const PROMPT = "hello deepseek fresh turn"

// Fresh-turn send fake: answer lands on click; prompt echo, busy
// sequence, hit proofs and answer text are configurable.
function freshSendPage({ echoAfter = { exact: 0, body: 0, truncated: false },
  busyScans = 0, sendHit = OK_HIT, answerText = "real answer",
  evaluateDelayMs = 0, textByPostScan = null } = {}) {
  const state = { dispatched: false, composerValue: "", clicks: 0,
    postScans: 0 }
  const scan = () => {
    let answers = [], busy = false
    if (state.dispatched) {
      state.postScans++
      busy = state.postScans <= busyScans
      const text = textByPostScan
        ? textByPostScan(state.postScans) : answerText
      answers = busy ? [] : [text]
    }
    return {
      pathname: state.dispatched ? "/a/chat/one" : "/",
      composerCount: 1, composerRect: RECT,
      composerValue: state.dispatched ? "" : state.composerValue,
      composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT, hit: OK_HIT },
      search: { count: 1, style: BLUE, rect: RECT, hit: OK_HIT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      sendProof: { kind: "pair", count: 2, sendRect: RECT,
        hit: sendHit, reason: null },
      newChatCount: 1, newChatRect: RECT, newChatHit: OK_HIT,
      readAloudCount: answers.length,
      usageCostCount: answers.length,
      answers, answerShapeAmbiguous: false,
      busy, animatedCount: busy ? 1 : 0, errorKind: null,
      challenge: false, termsOverlay: false, loginWall: false,
      freshHeading: !state.dispatched,
      composerKey: "composer-1", urlKey: state.dispatched ? "one" : "root",
      promptEcho: state.dispatched ? echoAfter
        : { exact: 0, body: 0, truncated: false }
    }
  }
  const page = {
    evaluate: async () => {
      if (evaluateDelayMs) await sleep(evaluateDelayMs)
      return scan()
    },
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
const sendFresh = (page) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { prompt: PROMPT, timeoutMs: 20_000, expectedAnswers: 0 })

describe("H52-5 fresh-turn completion requires dispatch-bound evidence", () => {
  test("foreign answer, no echo, no busy: conflict dispatched, not served", async () => {
    const { page, state } = freshSendPage()
    const error = await rejects(sendFresh(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.clicks).toBe(1)
  })

  test("prompt echo newly visible after dispatch serves the answer", async () => {
    const { page } = freshSendPage({
      echoAfter: { exact: 1, body: 1, truncated: false } })
    expect(await sendFresh(page)).toBe("real answer")
  })

  test("busy observed after click then cleared serves without echo", async () => {
    const { page } = freshSendPage({ busyScans: 2 })
    expect(await sendFresh(page)).toBe("real answer")
  })

  test("answer merely quoting the prompt cannot self-prove the echo", async () => {
    const { page } = freshSendPage({
      echoAfter: { exact: 0, body: 1, truncated: false },
      answerText: `you said ${PROMPT} exactly` })
    const error = await rejects(sendFresh(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.dispatched).toBe(true)
  })
})

describe("H52-6 coordinate clicks require hit proof", () => {
  test("obstructed Send refused not-dispatched, zero clicks", async () => {
    const { page, state } = freshSendPage({
      sendHit: { ok: false, reason: "obstructed" } })
    const error = await rejects(sendFresh(page))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("deepseek-send-click")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/obstructed/)
    expect(error.nextStep).toMatch(/nothing was dispatched/)
    expect(state.clicks).toBe(0)
  })

  test("inert toggle refused not-dispatched, zero clicks", async () => {
    let clicks = 0
    const scan = {
      pathname: "/", composerCount: 1, composerRect: RECT,
      composerValue: "", composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT,
        hit: { ok: false, reason: "inert" } },
      search: { count: 1, style: BLUE, rect: RECT, hit: OK_HIT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      sendProof: { kind: "pair", count: 2, sendRect: RECT,
        hit: OK_HIT, reason: null },
      newChatCount: 1, newChatRect: RECT, newChatHit: OK_HIT,
      readAloudCount: 0, usageCostCount: 0, answers: [],
      answerShapeAmbiguous: false, busy: false, animatedCount: 0,
      errorKind: null, challenge: false, termsOverlay: false,
      loginWall: false, freshHeading: true,
      composerKey: "c1", urlKey: "root", promptEcho: null
    }
    const page = { evaluate: async () => scan,
      mouse: { click: async () => { clicks++ } } }
    const error = await rejects(selectDeepSeekMode(page,
      { value: "deepseek-chat:search-on+deepthink-on" }))
    expect(error.innerStage).toBe("deepseek-control-click")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/inert/)
    expect(clicks).toBe(0)
  })

  test("aria-disabled New chat refused, no click or navigation", async () => {
    let clicks = 0, navigations = 0
    const scan = {
      pathname: "/a/chat/one", composerCount: 1, composerRect: RECT,
      composerValue: "", composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT, hit: OK_HIT },
      search: { count: 1, style: BLUE, rect: RECT, hit: OK_HIT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      sendProof: { kind: "pair", count: 2, sendRect: RECT,
        hit: OK_HIT, reason: null },
      newChatCount: 1, newChatRect: RECT,
      newChatHit: { ok: false, reason: "aria-disabled" },
      readAloudCount: 1, usageCostCount: 1, answers: ["old"],
      answerShapeAmbiguous: false, busy: false, animatedCount: 0,
      errorKind: null, challenge: false, termsOverlay: false,
      loginWall: false, freshHeading: false,
      composerKey: "c1", urlKey: "one", promptEcho: null
    }
    const page = { evaluate: async () => scan,
      mouse: { click: async () => { clicks++ } },
      goto: async () => { navigations++; return { status: () => 200 } } }
    const error = await rejects(freshDeepSeekChat(
      page, siteById("deepseek"), { settleTimeoutMs: 900 }))
    expect(error.innerStage).toBe("deepseek-control-click")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/aria-disabled/)
    expect(clicks).toBe(0)
    expect(navigations).toBe(0)
  })
})

describe("H52-8 non-send surface reads are bounded and abort-aware", () => {
  const hangingPage = () => ({
    evaluate: () => new Promise(() => {}),
    mouse: { click: async () => {} },
    goto: async () => ({ status: () => 200 })
  })

  test("discovery read past its cap is a precise timeout", async () => {
    const started = Date.now()
    const error = await rejects(discoverDeepSeekModels(
      hangingPage(), { readCapMs: 100 }))
    expect(error.code).toBe("BROWSER_UI_TIMEOUT")
    expect(error.innerStage).toBe("deepseek-surface-read")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test("ready read stops at abort instead of hanging", async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    const started = Date.now()
    const error = await rejects(assertDeepSeekReady(
      hangingPage(), { signal: controller.signal }))
    expect(error.name).toBe("AbortError")
    expect(error.innerStage).toBe("deepseek-surface-read")
    expect(error.notDispatched).toBe(true)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test("select, fresh-chat and history reads are capped", async () => {
    for (const run of [
      () => selectDeepSeekMode(hangingPage(),
        { value: "deepseek-chat:search-on+deepthink-off" },
        { readCapMs: 100 }),
      () => freshDeepSeekChat(hangingPage(), siteById("deepseek"),
        { readCapMs: 100 }),
      () => assertDeepSeekAnswerHistory(hangingPage(), [],
        { readCapMs: 100 })
    ]) {
      const error = await rejects(run())
      expect(error.code).toBe("BROWSER_UI_TIMEOUT")
      expect(error.innerStage).toBe("deepseek-surface-read")
      expect(error.notDispatched).toBe(true)
    }
  })

  test("inspect read is capped and reports unknown, never hangs", async () => {
    const started = Date.now()
    expect(await inspectDeepSeekTurnState(
      hangingPage(), { readCapMs: 100 })).toBeNull()
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

describe("H52-9 stability covers the post-scan interval", () => {
  test("stream resuming after the final scan is not served as partial", async () => {
    // Slow scans: partial text through the mature candidate and
    // the final scan, extended text from the confirm re-sample.
    const { page } = freshSendPage({
      echoAfter: { exact: 1, body: 1, truncated: false },
      evaluateDelayMs: 400,
      textByPostScan: (scan) => scan <= 4
        ? "partial answer" : "partial answer extended in full"
    })
    expect(await sendFresh(page))
      .toBe("partial answer extended in full")
  })
})
