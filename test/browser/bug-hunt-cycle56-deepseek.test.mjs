// Bug hunt cycle 56 (fixer DEEPSEEK lane B): H55-2 origin never
// verified (foreign-site send possible), H55-5 freshChat destroys
// an existing user draft, H55-10 Send mouse.click unbounded,
// H55-12 inspect masks login/Terms/ambiguous as clean idle.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { sendDeepSeekChat, freshDeepSeekChat, discoverDeepSeekModels,
  inspectDeepSeekTurnState, DEEPSEEK_ORIGIN }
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
const PROMPT = "hello deepseek cycle56"

function baseScan(overrides = {}) {
  return {
    origin: DEEPSEEK_ORIGIN, pathname: "/",
    composerCount: 1, composerRect: RECT, composerValue: "",
    composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: RECT, hit: OK_HIT },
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
    composerKey: "c1", urlKey: "root", promptEcho: null,
    ...overrides
  }
}
function fakePage({ scan = baseScan(), url = "https://chat.deepseek.com/",
  clickImpl = null } = {}) {
  const state = { clicks: 0, fills: 0, composerValue: scan.composerValue,
    navigations: 0 }
  const page = {
    url: () => url,
    evaluate: async () => (typeof scan === "function" ? scan(state) : scan),
    mouse: { click: async () => {
      state.clicks++
      if (clickImpl) return clickImpl(state)
    } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => { state.fills++; state.composerValue = text },
        inputValue: async () => state.composerValue
      }
      return locator
    },
    goto: async () => { state.navigations++ }
  }
  return { page, state }
}
const send = (page, extra = {}) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { prompt: PROMPT, timeoutMs: 20_000, expectedAnswers: 0, ...extra })

describe("H55-2 foreign origin fails closed before fill/send", () => {
  test("foreign page.url: not-dispatched origin-mismatch, zero fills/clicks", async () => {
    const { page, state } = fakePage({ url: "https://evil.example/" })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_LOGIN_REQUIRED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.authState).toBe("off-origin-redirect")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/chat\.deepseek\.com/)
    expect(state.fills).toBe(0)
    expect(state.clicks).toBe(0)
  })

  test("foreign scan origin (url absent): same stop, zero fills/clicks", async () => {
    const { page, state } = fakePage({
      scan: baseScan({ origin: "https://chat.deepseek.com.evil.example" }) })
    delete page.url
    const error = await rejects(send(page))
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
    expect(state.fills).toBe(0)
    expect(state.clicks).toBe(0)
  })

  test("origin flips foreign after fill: dispatch boundary refuses, zero clicks", async () => {
    let scans = 0
    const { page, state } = fakePage({
      scan: (st) => baseScan({
        composerValue: st.composerValue,
        origin: ++scans >= 3 ? "https://evil.example" : DEEPSEEK_ORIGIN,
        promptEcho: { exact: 0, body: 0, truncated: false } }) })
    const error = await rejects(send(page))
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
  })

  test("discovery on foreign origin lists nothing, zero clicks", async () => {
    const { page, state } = fakePage({ url: "https://evil.example/" })
    const error = await rejects(discoverDeepSeekModels(page))
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
  })

  test("freshChat on foreign origin: no click, no navigation", async () => {
    const { page, state } = fakePage({ url: "https://evil.example/" })
    const error = await rejects(freshDeepSeekChat(page, siteById("deepseek")))
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.navigations).toBe(0)
  })
})

describe("H55-5 freshChat preserves an existing user draft", () => {
  test("non-empty draft: refused not-dispatched, draft preserved, zero clicks", async () => {
    const scan = baseScan({ composerValue: "my unsent draft",
      pathname: "/a/chat/one", freshHeading: false })
    const { page, state } = fakePage({ scan })
    const error = await rejects(freshDeepSeekChat(page, siteById("deepseek")))
    expect(error.code).toBe("BROWSER_COMPOSER_NOT_EMPTY")
    expect(error.innerStage).toBe("deepseek-composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/preserved/)
    expect(state.clicks).toBe(0)
    expect(state.navigations).toBe(0)
    expect(scan.composerValue).toBe("my unsent draft")
  })

  test("exact caller-proven expected draft may roll over", async () => {
    let clicked = false
    const { page, state } = fakePage({
      scan: () => baseScan(clicked
        ? { composerValue: "", composerKey: "c2", urlKey: "fresh" }
        : { composerValue: "our proven draft",
            pathname: "/a/chat/one", freshHeading: false }),
      clickImpl: () => { clicked = true } })
    const settled = await freshDeepSeekChat(page, siteById("deepseek"),
      { expectedDrafts: ["our proven draft"], settleTimeoutMs: 5_000 })
    expect(settled.freshHeading).toBe(true)
    expect(state.clicks).toBe(1)
  })
})

describe("H55-10 Send click is bounded, timeout is dispatch-unknown", () => {
  const sendPage = (clickImpl) => fakePage({
    scan: (st) => baseScan({ composerValue: st.composerValue,
      promptEcho: { exact: 0, body: 0, truncated: false } }),
    clickImpl })

  test("wedged click exceeds cap: uncertain dispatched, never not-dispatched", async () => {
    const { page, state } = sendPage(() => new Promise(() => {}))
    const started = Date.now()
    const error = await rejects(send(page, { sendClickCapMs: 120 }))
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("deepseek-send-click")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/)
    expect(state.clicks).toBe(1)
  })

  test("abort during click: uncertain dispatched, never not-dispatched", async () => {
    const controller = new AbortController()
    const { page } = sendPage(async () => {
      controller.abort()
      await sleep(10_000)
    })
    const error = await rejects(send(page, { signal: controller.signal }))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("deepseek-send-click")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
  })

  test("click rejection: uncertain dispatched with exact next step", async () => {
    const { page } = sendPage(async () => { throw new Error("detached") })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("deepseek-send-click")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/)
  })
})

describe("H55-12 inspect reports gate/ambiguous exactly, never clean idle", () => {
  const inspect = (scan) =>
    inspectDeepSeekTurnState(fakePage({ scan }).page)

  test("login wall: gate login, errors, not done", async () => {
    const state = await inspect(baseScan({ loginWall: true,
      composerCount: 0, composerValue: null, pathname: "/sign_in" }))
    expect(state.gate).toBe("login")
    expect(state.loginWall).toBe(true)
    expect(state.innerStage).toBe("gate-login")
    expect(state.errors).toBe(1)
    expect(state.done).toBe(false)
    expect(state.nextStep).toMatch(/sign in manually/)
  })

  test("Terms overlay: gate terms, errors, not done", async () => {
    const state = await inspect(baseScan({ termsOverlay: true }))
    expect(state.gate).toBe("terms")
    expect(state.termsOverlay).toBe(true)
    expect(state.innerStage).toBe("gate-terms")
    expect(state.errors).toBe(1)
    expect(state.done).toBe(false)
    expect(state.nextStep).toMatch(/Terms choice/)
  })

  test("ambiguous answer shape: unknown count, never zero/clean", async () => {
    const state = await inspect(baseScan({ answerShapeAmbiguous: true,
      answers: ["partial"], readAloudCount: 1, usageCostCount: 0 }))
    expect(state.gate).toBe("ambiguous")
    expect(state.ambiguous).toBe(true)
    expect(state.innerStage).toBe("deepseek-answers")
    expect(state.answers).toBe(-1)
    expect(state.errors).toBe(1)
    expect(state.done).toBe(false)
    expect(state.lastAnswer).toBe("")
  })

  test("foreign origin: gate origin-mismatch, unknown count", async () => {
    const state = await inspect(baseScan({ origin: "https://evil.example" }))
    expect(state.gate).toBe("origin-mismatch")
    expect(state.innerStage).toBe("origin-mismatch")
    expect(state.answers).toBe(-1)
    expect(state.errors).toBe(1)
    expect(state.done).toBe(false)
  })

  test("challenge and banner gates keep exact stage", async () => {
    const challenge = await inspect(baseScan({ challenge: true }))
    expect(challenge.gate).toBe("challenge")
    expect(challenge.challenge).toBe(true)
    expect(challenge.innerStage).toBe("gate-challenge")
    expect(challenge.errors).toBe(1)
    const quota = await inspect(baseScan({ errorKind: "quota" }))
    expect(quota.gate).toBe("quota")
    expect(quota.innerStage).toBe("deepseek-quota-banner")
    expect(quota.quotaGate).toBe("limit")
    expect(quota.errors).toBe(1)
  })

  test("clean idle stays clean: no gate, zero errors", async () => {
    const state = await inspect(baseScan())
    expect(state.gate).toBeNull()
    expect(state.innerStage).toBeNull()
    expect(state.errors).toBe(0)
    expect(state.answers).toBe(0)
    expect(state.busy).toBe(false)
    expect(state.done).toBe(false)
  })
})
