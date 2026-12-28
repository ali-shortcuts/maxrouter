// Bug hunt cycle 23, fixer A regressions:
// H22-1 DeepSeek history proof TOCTOU: the answer-history proof ran
// once before fill, and the after-fill / pre-click re-verifies only
// rechecked the answer COUNT. A thread switch between proof and
// dispatch into another thread with the same answer count therefore
// delivered the prompt into the wrong conversation. Thread identity
// (answer-history hashes, pathname, and for continuations the URL
// key) must be re-proved on the after-fill and final pre-click scans,
// failing closed not-dispatched before the click; a wrong-thread
// landing that still slips the click must fail closed dispatched /
// do-not-resend at completion instead of looping to a generic timeout.
// Scan queues include the H79-4 pre-fill re-proof scan
// (797662fd) between the history proof and the fill.
// H22-3 DeepSeek post-submit CAPTCHA guidance said "then send
// again", inviting a duplicate resend of an already-dispatched turn.
// Post-submit challenge guidance must say do-not-resend / solve in
// the site tab and check the thread, with dispatched truth preserved;
// pre-submit guidance (nothing dispatched) may still say send again.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  assertDeepSeekSurface, sendDeepSeekChat
} from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const rect = (x) => ({ x, y: 0, width: 32, height: 32, left: x,
  right: x + 32, top: 0, bottom: 32, centerX: x + 16, centerY: 16 })
const PROMPT = "hello deepseek"
function scan(overrides = {}) {
  return { pathname: "/a/chat/s/proven-thread", composerCount: 1,
    composerRect: rect(100), composerValue: "", composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: rect(100) },
    search: { count: 1, style: BLUE, rect: rect(200) },
    unnamedButtons: [{ rect: rect(600), animated: false },
      { rect: rect(650), animated: false }],
    newChatCount: 1, newChatRect: rect(10),
    readAloudCount: 0, usageCostCount: 0, answers: [],
    answerShapeAmbiguous: false, busy: false, animatedCount: 0,
    errorKind: null, challenge: false, loginWall: false,
    termsOverlay: false, freshHeading: false,
    urlKey: "proven-url-key", ...overrides }
}
function fakePage(scans) {
  const queue = [...scans]
  const state = { clicks: 0, value: "", submits: 0 }
  const page = {
    evaluate: async () => queue.length > 1 ? queue.shift() : queue[0],
    mouse: { click: async () => { state.clicks++ } },
    locator: () => ({ filter: () => ({
      count: async () => 1,
      fill: async (text) => { state.value = text },
      inputValue: async () => state.value }) })
  }
  return { page, state }
}
const hash = (text) =>
  createHash("sha256").update(text.trim()).digest("hex")
const PRIOR = "prior proven answer"
const OTHER = "other thread answer"
const NEW = "new answer text"
const draft = (answers, extra = {}) =>
  scan({ answers, composerValue: PROMPT, ...extra })
const done = (answers, extra = {}) =>
  scan({ answers, composerValue: "", ...extra })
const send = (page, state, options = {}) =>
  sendDeepSeekChat(page, siteById("deepseek"), {
    prompt: PROMPT, timeoutMs: 2_500,
    onSubmit: () => { state.submits++ }, ...options })
const failure = (promise) => promise.then(() => null, (error) => error)

describe("H22-1 history/thread identity re-proved at dispatch boundary", () => {
  test("thread switch after proof, same answer count, at final scan: zero clicks, not dispatched", async () => {
    const { page, state } = fakePage([
      scan({ answers: [PRIOR] }),          // initial
      scan({ answers: [PRIOR] }),          // history proof
      scan({ answers: [PRIOR] }),          // pre-fill re-proof
      draft([PRIOR]),                      // after fill
      draft([OTHER]),                      // final pre-click: switched
      done([OTHER, NEW])                   // would-be completion
    ])
    const error = await failure(send(page, state,
      { expectedAnswers: 1, expectedAnswerHashes: [hash(PRIOR)] }))
    expect(error?.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-answer-history")
    expect(error?.notDispatched).toBe(true)
    expect(error?.dispatched).toBe(false)
    expect(error?.message).toMatch(/nothing was dispatched/)
    expect(error?.nextStep).toMatch(/proven thread/)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("thread switch between proof and fill is caught on the after-fill scan", async () => {
    const { page, state } = fakePage([
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),          // pre-fill re-proof
      draft([OTHER]),                      // after fill: switched
      draft([OTHER]),
      done([OTHER, NEW])
    ])
    const error = await failure(send(page, state,
      { expectedAnswers: 1, expectedAnswerHashes: [hash(PRIOR)] }))
    expect(error?.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("no caller hashes: identity derived from the proven scan still catches a same-count switch", async () => {
    const { page, state } = fakePage([
      scan({ answers: [PRIOR] }),          // initial (no history evaluate)
      scan({ answers: [PRIOR] }),          // pre-fill re-proof
      draft([PRIOR]),                      // after fill
      draft([OTHER]),                      // final pre-click: switched
      done([OTHER, NEW])
    ])
    const error = await failure(send(page, state, { expectedAnswers: 1 }))
    expect(error?.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("identical answers but a different thread URL key still fails closed pre-click", async () => {
    const { page, state } = fakePage([
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),          // pre-fill re-proof
      draft([PRIOR]),
      draft([PRIOR], { urlKey: "other-url-key" }),
      done([PRIOR, NEW], { urlKey: "other-url-key" })
    ])
    const error = await failure(send(page, state,
      { expectedAnswers: 1, expectedAnswerHashes: [hash(PRIOR)] }))
    expect(error?.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-thread-unproven")
    expect(error?.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("fresh turn: pathname drift before dispatch fails closed, zero clicks", async () => {
    const { page, state } = fakePage([
      scan({ pathname: "/", urlKey: "fresh-key", freshHeading: true }),
      scan({ pathname: "/", urlKey: "fresh-key", freshHeading: true }),
      draft([], { pathname: "/", urlKey: "fresh-key" }),
      draft([], { pathname: "/a/chat/s/other-thread",
        urlKey: "other-key" }),
      done([NEW], { pathname: "/a/chat/s/other-thread" })
    ])
    const error = await failure(send(page, state, { expectedAnswers: 0 }))
    expect(error?.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-thread-unproven")
    expect(error?.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })

  test("healthy continuation still dispatches once and returns the new answer", async () => {
    const { page, state } = fakePage([
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),          // pre-fill re-proof
      draft([PRIOR]),
      draft([PRIOR]),
      done([PRIOR, NEW])
    ])
    const answer = await send(page, state,
      { expectedAnswers: 1, expectedAnswerHashes: [hash(PRIOR)],
        timeoutMs: 10_000 })
    expect(answer).toBe(NEW)
    expect(state.clicks).toBe(1)
    expect(state.submits).toBe(1)
  }, 15_000)

  test("wrong-thread landing past the click fails closed dispatched, do-not-resend, not a generic timeout", async () => {
    const { page, state } = fakePage([
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),
      scan({ answers: [PRIOR] }),          // pre-fill re-proof
      draft([PRIOR]),
      draft([PRIOR]),                      // final proof passes...
      done([OTHER, NEW])                   // ...click lands elsewhere
    ])
    const error = await failure(send(page, state,
      { expectedAnswers: 1, expectedAnswerHashes: [hash(PRIOR)],
        timeoutMs: 12_000 }))
    expect(error?.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
    expect(error?.innerStage).toBe("deepseek-answers")
    expect(error?.dispatched).toBe(true)
    expect(error?.notDispatched).toBe(false)
    expect(error?.message).toMatch(/do not resend/i)
    expect(error?.message).not.toMatch(/send again/i)
    expect(error?.nextStep).toMatch(/check the .*thread/i)
    expect(state.clicks).toBe(1)
  }, 20_000)
})

describe("H22-3 post-submit CAPTCHA guidance never invites a resend", () => {
  test("challenge appearing after the send click: do-not-resend, dispatched truth preserved", async () => {
    const { page, state } = fakePage([
      scan({ pathname: "/", urlKey: "fresh-key", freshHeading: true }),
      scan({ pathname: "/", urlKey: "fresh-key", freshHeading: true }),
      draft([], { pathname: "/", urlKey: "fresh-key" }),
      draft([], { pathname: "/", urlKey: "fresh-key" }),
      scan({ pathname: "/", challenge: true })
    ])
    const error = await failure(send(page, state, { expectedAnswers: 0 }))
    expect(error?.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(error?.innerStage).toBe("gate-challenge")
    expect(error?.dispatched).toBe(true)
    expect(error?.notDispatched).toBe(false)
    expect(error?.message).not.toMatch(/send again/i)
    expect(error?.message).toMatch(/do not resend/i)
    expect(error?.message).toMatch(/check the thread/i)
    expect(error?.nextStep).toMatch(/do not resend/i)
    expect(state.clicks).toBe(1)
  })

  test("completion-phase surface assert carries dispatched challenge guidance", () => {
    let error = null
    try {
      assertDeepSeekSurface(scan({ challenge: true }),
        { phase: "completion", dispatched: true })
    } catch (caught) { error = caught }
    expect(error?.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(error?.dispatched).toBe(true)
    expect(error?.notDispatched).toBe(false)
    expect(error?.message).not.toMatch(/send again/i)
    expect(error?.message).toMatch(/do not resend/i)
  })

  test("pre-submit challenge keeps send-again guidance: nothing was dispatched", async () => {
    const { page, state } = fakePage([scan({ challenge: true })])
    const error = await failure(send(page, state, { expectedAnswers: 0 }))
    expect(error?.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(error?.notDispatched).toBe(true)
    expect(error?.dispatched).toBe(false)
    expect(error?.message).toMatch(/send again/i)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })
})
