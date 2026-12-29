// Bug hunt cycle 66 (fixer C, DeepSeek): H65-3 continuation had
// no dispatch-bound proof (the fresh-turn echo/thread-bound-busy
// gate was skipped at expectedAnswers>0, so a foreign same-thread
// generation with matching prior history served as this turn) and
// H65-4 fresh turn did not pin the opaque URL key before the
// click (a switch into a foreign user-only thread sharing the
// fresh pathname received the prompt). Synthetic fake surfaces
// only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createHash } from "node:crypto"
import { sendDeepSeekChat, DEEPSEEK_ORIGIN }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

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
const hash = (text) =>
  createHash("sha256").update(text.trim()).digest("hex")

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
    termsOverlay: false, loginWall: false, freshHeading: false,
    composerKey: "composer-1", urlKey: "root",
    promptEcho: { exact: 0, body: 0, truncated: false },
    ...overrides
  }
}

// Pre-click scans are consumed from `pre` in order; after the one
// Send click, `busyScans` busy scans on busyThread precede the
// completed answer on answerThread.
function fakePage({ pre, busyScans = 0, busyThread = null,
  answerThread, answerText = "new answer",
  prior = [], echoAfter = { exact: 0, body: 0, truncated: false } }) {
  const queue = [...pre]
  const state = { clicks: 0, submits: 0, value: "", dispatched: false,
    postScans: 0 }
  const page = {
    url: () => `${DEEPSEEK_ORIGIN}/`,
    evaluate: async () => {
      if (!state.dispatched)
        return queue.length > 1 ? queue.shift() : queue[0]
      state.postScans++
      const busy = state.postScans <= busyScans
      const thread = busy && busyThread ? busyThread : answerThread
      return scan({
        pathname: thread.pathname, urlKey: thread.urlKey,
        composerValue: "", busy, animatedCount: busy ? 1 : 0,
        answers: busy ? prior : [...prior, answerText],
        promptEcho: echoAfter })
    },
    mouse: { click: async () => {
      state.clicks++; state.dispatched = true; state.value = "" } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => { state.value = text },
        inputValue: async () => state.value
      }
      return locator
    }
  }
  return { page, state }
}
const send = (page, state, options) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { timeoutMs: 20_000, onSubmit: () => { state.submits++ }, ...options })

const FRESH_PROMPT = "fresh thread intended prompt"
const freshPre = (urlKeys) => urlKeys.map((urlKey, index) => scan({
  pathname: "/", urlKey, freshHeading: index === 0,
  composerValue: index === 0 ? "" : FRESH_PROMPT }))
const freshPage = (urlKeys, extra = {}) => fakePage({
  pre: freshPre(urlKeys),
  answerThread: { pathname: "/a/chat/one", urlKey: "one" },
  echoAfter: { exact: 1, body: 1, truncated: false }, ...extra })

describe("H65-4 fresh turn pins the URL key before the click", () => {
  test("switch to a foreign user-only thread after fill (same pathname): zero clicks, not dispatched", async () => {
    const { page, state } = freshPage(
      ["fresh", "foreign-user-only", "foreign-user-only"])
    const error = await rejects(send(page, state,
      { prompt: FRESH_PROMPT, expectedAnswers: 0 }))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.dispatched).toBe(false)
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/nothing was dispatched/)
    expect(error.nextStep).toMatch(/proven thread/)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("switch at the final pre-click scan: zero clicks, not dispatched", async () => {
    const { page, state } = freshPage(
      ["fresh", "fresh", "foreign-user-only"])
    const error = await rejects(send(page, state,
      { prompt: FRESH_PROMPT, expectedAnswers: 0 }))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("URL key vanishing after fill is unproven identity: zero clicks", async () => {
    const { page, state } = freshPage(["fresh", null, null])
    const error = await rejects(send(page, state,
      { prompt: FRESH_PROMPT, expectedAnswers: 0 }))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
  })

  test("healthy fresh turn: URL key changes only after dispatch and serves", async () => {
    const { page, state } = freshPage(["fresh", "fresh", "fresh"])
    const answer = await send(page, state,
      { prompt: FRESH_PROMPT, expectedAnswers: 0 })
    expect(answer).toBe("new answer")
    expect(state.clicks).toBe(1)
  })
})

const PRIOR = "prior proven answer"
const CONT_PROMPT = "continuation prompt that must be bound to dispatch"
const THREAD = { pathname: "/a/chat/s/proven", urlKey: "thread-1" }
function continuationPage(extra = {}) {
  const { echoBaseline = { exact: 0, body: 0, truncated: false },
    ...rest } = extra
  const preScan = (composerValue) => scan({
    ...THREAD, answers: [PRIOR], composerValue,
    promptEcho: echoBaseline })
  return fakePage({
    // initial, history proof, after fill, final pre-click
    pre: [preScan(""), preScan(""), preScan(CONT_PROMPT),
      preScan(CONT_PROMPT)],
    prior: [PRIOR], answerThread: THREAD, ...rest })
}
const sendContinuation = (page, state) => send(page, state, {
  prompt: CONT_PROMPT, expectedAnswers: 1,
  expectedAnswerHashes: [hash(PRIOR)] })

describe("H65-3 continuation requires dispatch-bound proof", () => {
  test("foreign same-thread generation, no echo, no busy: conflict dispatched, not served", async () => {
    const { page, state } = continuationPage({
      answerText: "foreign generation answer" })
    const error = await rejects(sendContinuation(page, state))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.message).not.toMatch(/send again/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.clicks).toBe(1)
  })

  test("prompt echo newly visible after dispatch serves", async () => {
    const { page, state } = continuationPage({
      echoAfter: { exact: 1, body: 1, truncated: false } })
    expect(await sendContinuation(page, state)).toBe("new answer")
    expect(state.clicks).toBe(1)
  })

  test("repeated prompt: echo beyond the baseline count serves", async () => {
    const { page, state } = continuationPage({
      echoBaseline: { exact: 1, body: 1, truncated: false },
      echoAfter: { exact: 2, body: 2, truncated: false } })
    expect(await sendContinuation(page, state)).toBe("new answer")
  })

  test("repeated prompt with no new echo and no busy is refused", async () => {
    const { page, state } = continuationPage({
      echoBaseline: { exact: 1, body: 1, truncated: false },
      echoAfter: { exact: 1, body: 1, truncated: false } })
    const error = await rejects(sendContinuation(page, state))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
  })

  test("busy on the exact proven thread serves without echo", async () => {
    const { page, state } = continuationPage({ busyScans: 2 })
    expect(await sendContinuation(page, state)).toBe("new answer")
    expect(state.clicks).toBe(1)
  })

  test("busy only on a foreign thread does not serve", async () => {
    const { page, state } = continuationPage({
      busyScans: 2,
      busyThread: { pathname: "/a/chat/s/foreign",
        urlKey: "foreign" } })
    const error = await rejects(sendContinuation(page, state))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(state.clicks).toBe(1)
  })

  test("answer merely quoting the prompt cannot self-prove the echo", async () => {
    const { page, state } = continuationPage({
      answerText: `you said ${CONT_PROMPT} exactly`,
      echoAfter: { exact: 0, body: 1, truncated: false } })
    const error = await rejects(sendContinuation(page, state))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
  })
})
