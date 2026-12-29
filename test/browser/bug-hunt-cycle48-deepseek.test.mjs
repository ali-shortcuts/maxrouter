// Bug hunt cycle 48 (fixer C): DeepSeek fresh-chat gate bypass
// (H46-7) and unbounded pre-click evaluation / ignored host
// deadline (H46-8). Synthetic fake surfaces only; no website
// traffic, no live claim.
//
// H46-7: freshDeepSeekChat never read the quota/capacity banner
// gate and its settle poll read only login/challenge, so a Terms
// overlay or quota banner appearing at fresh-chat was navigated
// past (New chat click / home navigation) or settled through as
// a proven fresh thread. A gate at fresh-chat is a precise human
// stop: exact code/innerStage/nextStep, zero navigation around it.
// H46-8: sendDeepSeekChat never read options.deadline and its
// pre-click evaluates / locator ops / beforeSubmit stamp were
// unbounded and signal-blind, so a wedged or slow pre-click step
// could dispatch the Send click long after the host deadline or
// an abort. Every pre-click await is now bounded by the deadline
// and the abort signal (evaluates also by a per-read cap), and
// the click is re-gated at the dispatch boundary.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { freshDeepSeekChat, sendDeepSeekChat }
  from "../../src/browser/deepseek-driver.mjs"
import { createHostTurnDeadline }
  from "../../src/browser/turn-deadline.mjs"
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

// ---- Fresh-chat fake surface (cycle15b shape + gate state) ----
function freshPage({ freshHeading = true, errorKind = null,
  termsOverlay = false, onNewChat = null, onNavigate = null } = {}) {
  const state = { freshHeading, errorKind, termsOverlay,
    answers: [], composerValue: "", newChatClicks: 0,
    navigations: 0, composerKey: "composer-1", urlKey: "url-1",
    pathname: "/" }
  const scan = () => ({
    pathname: state.pathname, composerCount: 1, composerRect: RECT,
    composerValue: state.composerValue, composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: RECT },
    search: { count: 1, style: BLUE, rect: RECT },
    unnamedButtons: [{ rect: RECT, animated: false },
      { rect: RECT, animated: false }],
    sendProof: { kind: "pair", count: 2, sendRect: RECT,
      reason: null },
    newChatCount: 1, newChatRect: RECT,
    readAloudCount: state.answers.length,
    usageCostCount: state.answers.length,
    answers: [...state.answers], answerShapeAmbiguous: false,
    busy: false, animatedCount: 0, errorKind: state.errorKind,
    challenge: false, termsOverlay: state.termsOverlay,
    loginWall: false, freshHeading: state.freshHeading,
    composerKey: state.composerKey, urlKey: state.urlKey
  })
  const page = {
    evaluate: async () => scan(),
    mouse: { click: async () => {
      state.newChatClicks++
      onNewChat?.(state)
    } },
    goto: async () => {
      state.navigations++
      onNavigate?.(state)
      return { status: () => 200 }
    },
    locator: () => { throw new Error("must not reach composer") }
  }
  return { page, state }
}
const fresh = (page) => freshDeepSeekChat(page, siteById("deepseek"),
  { settleTimeoutMs: 900 })

describe("H46-7 fresh-chat never navigates past Terms/quota gates", () => {
  test("quota banner already up: precise stop, zero click/navigation", async () => {
    const { page, state } = freshPage({ errorKind: "quota" })
    const error = await rejects(fresh(page))
    expect(error.code).toBe("BROWSER_RATE_LIMITED")
    expect(error.innerStage).toBe("deepseek-quota-banner")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/fresh-chat/)
    expect(error.nextStep).toMatch(/wait|sign in/i)
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(0)
  })

  test("capacity banner already up: precise stop, zero click/navigation", async () => {
    const { page, state } = freshPage({ errorKind: "capacity" })
    const error = await rejects(fresh(page))
    expect(error.code).toBe("BROWSER_RATE_LIMITED")
    expect(error.innerStage).toBe("deepseek-capacity-banner")
    expect(error.notDispatched).toBe(true)
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(0)
  })

  test("Terms overlay appears after New chat click beside fresh shape: stop, no home navigation", async () => {
    const { page, state } = freshPage({
      onNewChat: (s) => { s.termsOverlay = true } })
    const error = await rejects(fresh(page))
    expect(error.code).toBe("BROWSER_TERMS_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/fresh-chat/)
    expect(error.nextStep).toMatch(/Terms choice yourself/)
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(0)
  })

  test("quota banner appears after New chat click beside fresh shape: stop, no home navigation", async () => {
    const { page, state } = freshPage({
      onNewChat: (s) => { s.errorKind = "quota" } })
    const error = await rejects(fresh(page))
    expect(error.code).toBe("BROWSER_RATE_LIMITED")
    expect(error.innerStage).toBe("deepseek-quota-banner")
    expect(error.notDispatched).toBe(true)
    expect(state.navigations).toBe(0)
  })

  test("Terms overlay with no fresh shape: gate stop, never home navigation around it", async () => {
    const { page, state } = freshPage({ freshHeading: false,
      onNewChat: (s) => { s.termsOverlay = true } })
    const error = await rejects(fresh(page))
    expect(error.code).toBe("BROWSER_TERMS_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(state.navigations).toBe(0)
  })

  test("healthy fresh shape still settles with one click, no navigation", async () => {
    const { page, state } = freshPage()
    const scan = await fresh(page)
    expect(scan.doneCount).toBe(0)
    expect(scan.freshHeading).toBe(true)
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(0)
  })
})

// ---- Send fake surface: one prior answer, answer lands on click --
function sendPage({ evaluateDelayMs = 0, fillDelayMs = 0 } = {}) {
  const state = { dispatched: false, composerValue: "", clicks: 0,
    evaluates: 0 }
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
    evaluate: async () => {
      state.evaluates++
      // Only the first (pre-click) read is slow/wedged; a late
      // dispatch would then complete normally, which is exactly
      // the duplicate/late-send shape under test.
      if (state.evaluates === 1 && evaluateDelayMs)
        await sleep(evaluateDelayMs)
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
        fill: async (text) => {
          if (fillDelayMs) await sleep(fillDelayMs)
          state.composerValue = text
        },
        inputValue: async () => state.composerValue
      }
      return locator
    }
  }
  return { page, state }
}
const send = (page, extra = {}) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { prompt: "hello deepseek", timeoutMs: 10_000,
    expectedAnswers: 1, ...extra })

describe("H46-8 pre-click steps are deadline/abort bounded", () => {
  test("host deadline expires during slow pre-click evaluate: no late click", async () => {
    const { page, state } = sendPage({ evaluateDelayMs: 400 })
    const deadline = createHostTurnDeadline(
      { timeoutMs: 120, captchaWaitMs: 0 })
    const started = Date.now()
    const error = await rejects(send(page, { deadline }))
    expect(error.code).toBe("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.innerStage).toBe("turn-deadline")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.clicks).toBe(0)
    expect(Date.now() - started).toBeLessThan(350)
  })

  test("abort during slow pre-click evaluate: no late click", async () => {
    const { page, state } = sendPage({ evaluateDelayMs: 400 })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    const started = Date.now()
    const error = await rejects(send(page,
      { signal: controller.signal }))
    expect(error.name).toBe("AbortError")
    expect(state.clicks).toBe(0)
    expect(Date.now() - started).toBeLessThan(350)
  })

  test("host deadline expires during composer fill: no late click", async () => {
    const { page, state } = sendPage({ fillDelayMs: 400 })
    const deadline = createHostTurnDeadline(
      { timeoutMs: 120, captchaWaitMs: 0 })
    const error = await rejects(send(page, { deadline }))
    // H58-1: the fill was already invoked when the deadline
    // fired and may still land, so the verdict is
    // mutation-unknown uncertain, never not-dispatched.
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("composer-fill")
    expect(error.mutationUnknown).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(state.clicks).toBe(0)
  })

  test("host deadline expires during beforeSubmit stamp: no late click", async () => {
    const { page, state } = sendPage()
    const deadline = createHostTurnDeadline(
      { timeoutMs: 120, captchaWaitMs: 0 })
    const error = await rejects(send(page, { deadline,
      beforeSubmit: async () => { await sleep(400) } }))
    expect(error.code).toBe("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
  })

  test("wedged pre-click evaluate with no host deadline is bounded by timeoutMs", async () => {
    const { page, state } = sendPage({ evaluateDelayMs: 1_000 })
    const started = Date.now()
    const error = await rejects(send(page, { timeoutMs: 150 }))
    expect(error.code).toBe("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(Date.now() - started).toBeLessThan(700)
  })

  test("already-expired host deadline refuses before any page read", async () => {
    const { page, state } = sendPage()
    const deadline = createHostTurnDeadline(
      { timeoutMs: 1, captchaWaitMs: 0 })
    await sleep(10)
    const error = await rejects(send(page, { deadline }))
    expect(error.code).toBe("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(state.evaluates).toBe(0)
    expect(state.clicks).toBe(0)
  })

  test("healthy send inside a generous deadline still completes", async () => {
    const { page, state } = sendPage()
    const deadline = createHostTurnDeadline(
      { timeoutMs: 10_000, captchaWaitMs: 0 })
    expect(await send(page, { deadline })).toBe("real answer")
    expect(state.clicks).toBe(1)
  })
})
