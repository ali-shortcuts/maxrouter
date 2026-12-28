// Bug hunt cycle 62a: H61-1 Arena uncertain turn laundered by
// resume/switchTo/abandon into a resendable state; H61-2 DeepSeek
// fresh-turn busy not thread-bound, foreign answer served.
// Synthetic fixtures only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { ARENA_SECTIONS, ArenaSectionSwitcher,
  createArenaSwitcherFixtureDom, ARENA_SWITCHER_FIXTURE_SECTIONS }
  from "../../src/browser/arena-switcher.mjs"
import { sendDeepSeekChat } from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { BUG_INNER_STAGES } from "../../src/browser/bug-monitor.mjs"
import { EXISTING_BROWSER_ERROR_STAGES }
  from "../../src/browser/existing-browser.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const expectUncertainRefusal = (error) => {
  expect(error.code).toBe("BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(error.innerStage).toBe("arena-uncertain-turn")
  expect(error.dispatched).toBeNull()
  expect(error.notDispatched).toBe(false)
  expect(error.nextStep).toMatch(/do not resend/i)
  expect(error.snapshot.dispatchState).toBe("uncertain")
  expect(error.snapshot.checkpointPhase).toBe("dispatched-uncertain")
}
const SIGNED_IN_SECTIONS = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))

describe("H61-1 uncertain Arena turn is never laundered", () => {
  test("completed+uncertain: resume/switchTo/abandon/guard all refuse", async () => {
    const fixture = createArenaSwitcherFixtureDom()
    const switcher = new ArenaSectionSwitcher({
      driver: fixture.driver, sections: SIGNED_IN_SECTIONS })
    await switcher.guardDispatch("text")
    expect(switcher.dispatchEligible("text")).toBe(true)
    fixture.setTurnState("dispatched-uncertain")
    expectUncertainRefusal(await rejects(switcher.guardDispatch("text")))
    expect(switcher.dispatchEligible("text")).toBe(false)
    // Surface calm again: the checkpointed uncertainty still
    // blocks every path back to resendable/dispatch-eligible.
    fixture.setTurnState("between-turns")
    expectUncertainRefusal(await rejects(switcher.resume()))
    expectUncertainRefusal(await rejects(switcher.switchTo("code")))
    expectUncertainRefusal(await rejects(switcher.switchTo("text")))
    expectUncertainRefusal(await rejects(switcher.guardDispatch("text")))
    let abandonError = null
    try { switcher.abandon() } catch (caught) { abandonError = caught }
    expect(abandonError).not.toBeNull()
    expectUncertainRefusal(abandonError)
    // Pending record untouched, nothing clicked, never eligible.
    expect(switcher.snapshot().dispatchState).toBe("uncertain")
    expect(switcher.dispatchEligible("text")).toBe(false)
    expect(fixture.counters.activations).toEqual([])
  })

  test("stalled uncertain: abandon and switch elsewhere refuse", async () => {
    const fixture = createArenaSwitcherFixtureDom(
      { turnState: "dispatched-uncertain" })
    const switcher = new ArenaSectionSwitcher({ driver: fixture.driver,
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
    expectUncertainRefusal(await rejects(
      switcher.switchTo("code", { turnSequence: 3 })))
    fixture.setTurnState("between-turns")
    let abandonError = null
    try { switcher.abandon() } catch (caught) { abandonError = caught }
    expect(abandonError).not.toBeNull()
    expectUncertainRefusal(abandonError)
    expectUncertainRefusal(await rejects(switcher.switchTo("text")))
    expectUncertainRefusal(await rejects(switcher.resume()))
    expect(switcher.snapshot()).toMatchObject({ phase: "stalled",
      dispatchState: "uncertain", from: "text", to: "code" })
    expect(fixture.counters.activations).toEqual([])
  })

  test("arena-uncertain-turn stage is in monitor precision enums", () => {
    expect(BUG_INNER_STAGES).toContain("arena-uncertain-turn")
    expect(EXISTING_BROWSER_ERROR_STAGES.has("arena-uncertain-turn"))
      .toBe(true)
  })
})

const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }
const OK_HIT = { ok: true, reason: null }
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const PROMPT = "hello deepseek fresh turn"

// Fresh send fake: busy scans run on busyThread, the completed
// answer lands on answerThread; echo configurable.
function freshSendPage({ busyScans = 2,
  busyThread = { pathname: "/a/chat/one", urlKey: "one" },
  answerThread = { pathname: "/a/chat/one", urlKey: "one" },
  echoAfter = { exact: 0, body: 0, truncated: false } } = {}) {
  const state = { dispatched: false, composerValue: "", clicks: 0,
    postScans: 0 }
  const scan = () => {
    let answers = [], busy = false
    let thread = { pathname: "/", urlKey: "root" }
    if (state.dispatched) {
      state.postScans++
      busy = state.postScans <= busyScans
      thread = busy ? busyThread : answerThread
      answers = busy ? [] : ["real answer"]
    }
    return {
      pathname: thread.pathname,
      composerCount: 1, composerRect: RECT,
      composerValue: state.dispatched ? "" : state.composerValue,
      composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT, hit: OK_HIT },
      search: { count: 1, style: BLUE, rect: RECT, hit: OK_HIT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      sendProof: { kind: "pair", count: 2, sendRect: RECT,
        hit: OK_HIT, reason: null },
      newChatCount: 1, newChatRect: RECT, newChatHit: OK_HIT,
      readAloudCount: answers.length,
      usageCostCount: answers.length,
      answers, answerShapeAmbiguous: false,
      busy, animatedCount: busy ? 1 : 0, errorKind: null,
      challenge: false, termsOverlay: false, loginWall: false,
      freshHeading: !state.dispatched,
      composerKey: "composer-1", urlKey: thread.urlKey,
      promptEcho: state.dispatched ? echoAfter
        : { exact: 0, body: 0, truncated: false }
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
const sendFresh = (page) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { prompt: PROMPT, timeoutMs: 20_000, expectedAnswers: 0 })

describe("H61-2 DeepSeek fresh busy is thread-bound", () => {
  test("busy on foreign thread does not serve the answer", async () => {
    const { page, state } = freshSendPage({
      busyThread: { pathname: "/a/chat/foreign", urlKey: "foreign" } })
    const error = await rejects(sendFresh(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(error.message).toMatch(/foreign thread/)
    expect(state.clicks).toBe(1)
  })

  test("busy on the exact completion thread still serves", async () => {
    const { page } = freshSendPage()
    expect(await sendFresh(page)).toBe("real answer")
  })

  test("prompt echo still serves with foreign busy", async () => {
    const { page } = freshSendPage({
      busyThread: { pathname: "/a/chat/foreign", urlKey: "foreign" },
      echoAfter: { exact: 1, body: 1, truncated: false } })
    expect(await sendFresh(page)).toBe("real answer")
  })
})
