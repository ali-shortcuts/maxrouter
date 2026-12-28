// Bug hunt cycle 15 (fixer B): isolated-driver twins of the
// extension S2 fresh-thread proof, plus Arena completion/error
// gating. Synthetic surfaces only; no website traffic.
//
// R2: arena freshChat / deepseek freshDeepSeekChat treated "no
// answers visible" as proof of a fresh thread and returned
// without clicking New Chat. A user-only thread (zero answers,
// follow-up composer / no fresh heading) would have received the
// next turn. Fresh now requires exactly one New Chat control
// click settling into the positively-fresh shape (Arena
// "Ask anything" composer / DeepSeek fresh heading), with an
// observable transition when the page was not already in that
// shape; otherwise not-dispatched new-chat / new-chat-settle.
// R3: Arena completion was accepted while the Stop control was
// still enabled (Generating text gone), serving partial text as
// final; and a pre-existing error banner was read after dispatch
// as this turn's terminal failure. Completion now requires Stop
// gone/disabled too, and only new/changed error banners count
// against the pre-dispatch baseline — an unchanged banner with
// no answer ends uncertain (dispatch-unknown, do not resend),
// never a clean site failure inviting retry.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { freshDeepSeekChat }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

// ---- Arena fake surface ----
function arenaPage({ answers = [], composerName = "Ask anything...",
  newChatCount = 1, errorTexts = [], onNewChat = null,
  onSend = null } = {}) {
  const state = { composerValue: "", answers: [...answers],
    composerName, errorTexts: [...errorTexts], newChatClicks: 0,
    sends: 0, stop: { count: 0, enabled: false },
    generatingText: false, composerKey: "composer-1",
    urlKey: "url-1", path: "/text" }
  const snapshot = () => ({
    path: state.path,
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName, editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: newChatCount, kind: "button" },
    answers: state.answers.map((text) => ({ text, modelLabel: null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: state.generatingText,
    stop: { ...state.stop },
    termsDialog: false, loginCount: 0,
    errorCount: state.errorTexts.length,
    errorTexts: [...state.errorTexts],
    composerKey: state.composerKey, urlKey: state.urlKey,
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
        case "clickNewChat":
          state.newChatClicks++
          onNewChat?.(state)
          return { ok: true, count: 1 }
        case "clickSend":
          state.sends++
          state.composerValue = ""
          onSend?.(state)
          return { ok: true, count: 1 }
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}
const landAnswer = (text) => (state) => {
  state.answers.push(text)
  state.composerName = "Ask followup..."
}

describe("R2 arena freshChat positive proof", () => {
  test("zero answers in a follow-up thread, click swallowed: fail new-chat-settle", async () => {
    const { page, state } = arenaPage({
      composerName: "Ask followup..." })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.freshChat(page, "text",
      { settleTimeoutMs: 900 }))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("new-chat-settle")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/absence of answers alone/)
    expect(state.newChatClicks).toBe(1)
  })

  test("zero answers, New Chat transition to Ask-anything: fresh", async () => {
    const { page, state } = arenaPage({
      composerName: "Ask followup...",
      onNewChat: (s) => { s.composerName = "Ask anything..." } })
    const driver = createArenaCandidateDriver()
    const result = await driver.freshChat(page, "text",
      { settleTimeoutMs: 2_000 })
    expect(result.fresh).toBe(true)
    expect(state.newChatClicks).toBe(1)
  })

  test("already fresh shape still gets exactly one control click", async () => {
    const { page, state } = arenaPage()
    const driver = createArenaCandidateDriver()
    const result = await driver.freshChat(page, "text",
      { settleTimeoutMs: 2_000 })
    expect(result.fresh).toBe(true)
    expect(state.newChatClicks).toBe(1)
  })

  test("prior answers cleared by New Chat: transition proves fresh", async () => {
    const { page, state } = arenaPage({ answers: ["old answer"],
      composerName: "Ask followup...",
      onNewChat: (s) => {
        s.answers = []
        s.composerName = "Ask anything..."
      } })
    const driver = createArenaCandidateDriver()
    const result = await driver.freshChat(page, "text",
      { settleTimeoutMs: 2_000 })
    expect(result.fresh).toBe(true)
    expect(state.newChatClicks).toBe(1)
  })

  test("ambiguous New Chat control: fail new-chat, zero clicks", async () => {
    const { page, state } = arenaPage({ newChatCount: 2 })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.freshChat(page, "text",
      { settleTimeoutMs: 900 }))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("new-chat")
    expect(error.notDispatched).toBe(true)
    expect(state.newChatClicks).toBe(0)
  })
})

describe("R3 arena completion and error gating", () => {
  test("answer is not final while Stop stays enabled", async () => {
    const { page, state } = arenaPage({
      onSend: (s) => {
        landAnswer("Complete-looking partial")(s)
        s.stop = { count: 1, enabled: true }
        s.generatingText = false
        setTimeout(() => { s.stop = { count: 0, enabled: false } },
          1_500)
      } })
    const driver = createArenaCandidateDriver()
    const started = Date.now()
    const text = await driver.sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 15_000 })
    expect(text).toBe("Complete-looking partial")
    // Returned only after Stop cleared, not on the first stable
    // sample beside the enabled Stop control.
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_400)
    expect(state.sends).toBe(1)
  })

  test("pre-existing error banner does not veto a landed answer", async () => {
    const { page, state } = arenaPage({
      errorTexts: ["Old banner"],
      onSend: landAnswer("Real answer") })
    const driver = createArenaCandidateDriver()
    const text = await driver.sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 15_000 })
    expect(text).toBe("Real answer")
    expect(state.sends).toBe(1)
  })

  test("unchanged pre-existing banner, no answer: uncertain, never clean failure", async () => {
    const { page, state } = arenaPage({
      errorTexts: ["Old banner"] })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 15_000 }))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.notDispatched).toBe(false)
    expect(error.innerStage).toBe("generation-stall")
    expect(error.message).toMatch(/must not be resent/)
    expect(state.sends).toBe(1)
  })

  test("new error banner after dispatch is this turn's site failure", async () => {
    const { page, state } = arenaPage({
      onSend: (s) => { s.errorTexts = ["Something went wrong"] } })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 15_000 }))
    expect(error.code).toBe("BROWSER_SITE_ERROR")
    expect(error.notDispatched).toBe(false)
    expect(state.sends).toBe(1)
  })

  test("changed error banner after dispatch counts as new", async () => {
    const { page, state } = arenaPage({
      errorTexts: ["Old banner"],
      onSend: (s) => { s.errorTexts = ["New failure"] } })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 15_000 }))
    expect(error.code).toBe("BROWSER_SITE_ERROR")
    expect(error.notDispatched).toBe(false)
    expect(state.sends).toBe(1)
  })
})

// ---- DeepSeek fake surface ----
const BLUE = { color: "rgb(37, 99, 235)",
  backgroundColor: "rgba(37, 99, 235, 0.12)",
  borderColor: "rgb(37, 99, 235)" }
const NEUTRAL = { color: "rgb(55, 65, 81)",
  backgroundColor: "rgba(0, 0, 0, 0)",
  borderColor: "rgb(209, 213, 219)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }

function deepSeekPage({ answers = [], freshHeading = false,
  newChatRect = RECT, onNewChat = null, onNavigate = null } = {}) {
  const state = { composerValue: "", answers: [...answers],
    freshHeading, newChatClicks: 0, navigations: 0,
    composerKey: "composer-1", urlKey: "url-1", pathname: "/" }
  const scan = () => ({
    pathname: state.pathname, composerCount: 1, composerRect: RECT,
    composerValue: state.composerValue, composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: RECT },
    search: { count: 1, style: BLUE, rect: RECT },
    unnamedButtons: [{ rect: RECT, animated: false },
      { rect: RECT, animated: false }],
    sendProof: { kind: "pair", count: 2, sendRect: RECT,
      reason: null },
    newChatCount: newChatRect ? 1 : 0, newChatRect,
    readAloudCount: state.answers.length,
    usageCostCount: state.answers.length,
    answers: [...state.answers], answerShapeAmbiguous: false,
    busy: false, animatedCount: 0, errorKind: null,
    challenge: false, termsOverlay: false, loginWall: false,
    freshHeading: state.freshHeading,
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
const deepseek = () => siteById("deepseek")

describe("R2 deepseek freshDeepSeekChat positive proof", () => {
  test("zero answers without fresh heading, click and home swallowed: fail new-chat-settle", async () => {
    const { page, state } = deepSeekPage()
    const error = await rejects(freshDeepSeekChat(page, deepseek(),
      { settleTimeoutMs: 900 }))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("new-chat-settle")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/absence of answers alone/)
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(1)
  })

  test("zero answers, New chat transition to fresh heading: fresh", async () => {
    const { page, state } = deepSeekPage({
      onNewChat: (s) => { s.freshHeading = true } })
    const scan = await freshDeepSeekChat(page, deepseek(),
      { settleTimeoutMs: 2_000 })
    expect(scan.doneCount).toBe(0)
    expect(scan.freshHeading).toBe(true)
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(0)
  })

  test("already fresh shape still gets exactly one control click", async () => {
    const { page, state } = deepSeekPage({ freshHeading: true })
    const scan = await freshDeepSeekChat(page, deepseek(),
      { settleTimeoutMs: 2_000 })
    expect(scan.doneCount).toBe(0)
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(0)
  })

  test("prior answers cleared by New chat: transition proves fresh", async () => {
    const { page, state } = deepSeekPage({ answers: ["old answer"],
      onNewChat: (s) => {
        s.answers = []
        s.freshHeading = true
      } })
    const scan = await freshDeepSeekChat(page, deepseek(),
      { settleTimeoutMs: 2_000 })
    expect(scan.doneCount).toBe(0)
    expect(state.newChatClicks).toBe(1)
  })

  test("no New chat control: home navigation must land positively fresh", async () => {
    const { page, state } = deepSeekPage({ answers: ["old answer"],
      newChatRect: null,
      onNavigate: (s) => {
        s.answers = []
        s.freshHeading = true
      } })
    const scan = await freshDeepSeekChat(page, deepseek(),
      { settleTimeoutMs: 2_000 })
    expect(scan.doneCount).toBe(0)
    expect(scan.freshHeading).toBe(true)
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(1)
  })
})
