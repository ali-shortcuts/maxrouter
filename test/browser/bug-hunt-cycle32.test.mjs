// Bug hunt cycle 32 regressions (D31-3/D31-4/D31-6/D31-8):
// D31-3: the Arena dispatch-boundary surface proof checked only a
// subset (challenge/Terms/quota/draft/count/mentions/attribution),
// so mode/modality/login/generating/Send drift during the picker
// identity re-proof still fired Send. The full dispatch surface is
// re-verified immediately before the click, failing closed
// not-dispatched with the exact code/innerStage/next step.
// D31-4: Arena completion never rechecked the answer-history
// hashes, so a thread switch past the click returned another
// thread's answer as this conversation's turn. Completion now
// re-proves every prior answer hash from the dispatch baseline.
// D31-6: a landed Arena answer was returned before the new-error
// check ran, so a fresh error/quota banner beside a completed
// answer was silently ignored. It now fails ambiguous/do-not-resend;
// a banner unchanged from before dispatch still must not veto.
// D31-8: DeepSeek ignored a Terms overlay appearing after the send
// click and burned the bound into a generic uncertain/timeout. It
// now stops precisely as BROWSER_TERMS_REQUIRED, dispatched /
// do-not-resend, innerStage gate-terms.
// Synthetic fake surfaces only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createHash } from "node:crypto"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { sendDeepSeekChat }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const hash = (text) =>
  createHash("sha256").update(text.trim()).digest("hex")

// ---- Arena fake surface (cycle23b shape, extended state) ----
const MODEL_A = "claude-fixture-1"
const MODEL_B = "gpt-fixture-2"
function arenaPage({ answers = [], composerName = "Ask anything...",
  onSend = null, onTriggerClick = null } = {}) {
  const state = { composerValue: "", answers: [...answers],
    composerName, sends: 0, triggerClicks: 0, pickerOpen: false,
    selected: MODEL_A, termsDialog: false, mode: "Chat",
    modality: "Text", loginCount: 0, sendEnabled: null,
    errorCount: 0, errorTexts: [], echo: 0,
    stop: { count: 0, enabled: false }, generatingText: false }
  const picker = () => state.pickerOpen ? {
    dialogCount: 1, searchCount: 1, searchValue: "",
    filters: ["Text", "Code", "Image", "Search"].map((name) => ({
      name, count: 1, pressed: name === "Text", disabled: false })),
    rows: [MODEL_A, MODEL_B].map((rawName) => ({
      rawName, selected: state.selected === rawName,
      disabled: false, setSize: 2 })),
    noModelsFound: false,
    scroll: { scrollable: false, scrollerDetected: true,
      atBottom: true, scrollTop: 0 }
  } : null
  const snapshot = () => ({
    path: "/text",
    mode: { count: 1, current: state.mode },
    modality: { count: 1, current: state.modality },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName, editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: state.sendEnabled ?? Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: state.answers.map((answer) => ({
      text: answer.text, modelLabel: answer.modelLabel ?? null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: state.generatingText,
    stop: { ...state.stop },
    termsDialog: state.termsDialog, loginCount: state.loginCount,
    errorCount: state.errorCount, errorTexts: [...state.errorTexts],
    composerKey: "composer-1", urlKey: "url-1",
    promptEcho: { exact: state.echo, body: state.echo },
    quotaGate: null, mentions: [], battleMode: false,
    picker: picker(), modeOptions: [], modalityOptions: []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => { state.pickerOpen = false } },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickModelTrigger":
          state.triggerClicks++
          state.pickerOpen = true
          onTriggerClick?.(state)
          return { ok: true, count: 1 }
        case "clickPickerRow":
          state.selected = arg.arg.label
          return { ok: true, count: 1 }
        case "clickSend":
          state.sends++
          if (onSend) onSend(state)
          else state.composerValue = ""
          return { ok: true, count: 1 }
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}
const arenaSend = (page, extra = {}) =>
  createArenaCandidateDriver().sendTurn(page, {
    prompt: "hello", expectedAnswers: 0, section: "text",
    timeoutMs: 15_000, ...extra })
const landAnswer = (s, text = "Real answer") => {
  s.composerValue = ""
  // Genuine dispatch (H72-3): the prompt bubble echoes newly
  // after the click; an answer landing with no echo/busy/streaming
  // is a foreign/manual answer and must be refused unproven.
  s.echo++
  s.answers.push({ text, modelLabel: MODEL_A })
  s.composerName = "Ask followup..."
}

describe("D31-3 full Arena dispatch surface re-verified before Send", () => {
  // Drift lands during the dispatch-boundary picker re-proof (the
  // third Model-trigger click: select collect, verify collect,
  // dispatch re-proof), after every earlier validation passed.
  const drifts = [
    // bfa2b29f (cycle 84 H83-11): mode/modality drift during the
    // dispatch identity re-proof is now caught per picker scroll
    // window as catalogue scope drift, before the dispatch-surface
    // proof; still zero sends, not-dispatched, exact next step.
    ["mode leaves Chat", (s) => { s.mode = "Agent" },
      "BROWSER_CATALOGUE_INCOMPLETE", "arena-identity-section"],
    ["modality leaves the section", (s) => { s.modality = "Code" },
      "BROWSER_CATALOGUE_INCOMPLETE", "arena-identity-section"],
    ["login wall appears", (s) => { s.loginCount = 1 },
      "BROWSER_LOGIN_REQUIRED", "gate-login"],
    ["generation starts", (s) => {
        s.generatingText = true
        s.stop = { count: 1, enabled: true } },
      "BROWSER_CONVERSATION_BUSY", "conversation-busy"],
    ["Send disables", (s) => { s.sendEnabled = false },
      "BROWSER_SEND_DISABLED", "send"]
  ]
  for (const [name, drift, code, innerStage] of drifts) {
    test(`${name} during identity re-proof: zero sends, not dispatched`, async () => {
      const { page, state } = arenaPage({
        onTriggerClick: (s) => { if (s.triggerClicks === 3) drift(s) } })
      const error = await rejects(arenaSend(page, {
        expectedModel: { name: MODEL_A } }))
      expect(error.code).toBe(code)
      expect(error.innerStage).toBe(innerStage)
      expect(error.notDispatched).toBe(true)
      expect(error.message).toMatch(/nothing was dispatched/)
      expect(typeof error.nextStep).toBe("string")
      expect(state.sends).toBe(0)
      expect(state.composerValue).toBe("hello")
    })
  }

  test("generating drift with no expected model also fails closed", async () => {
    const { page, state } = arenaPage()
    const error = await rejects(arenaSend(page, {
      beforeSubmit: async () => {
        state.generatingText = true
        state.stop = { count: 1, enabled: true } } }))
    expect(error.code).toBe("BROWSER_CONVERSATION_BUSY")
    expect(error.innerStage).toBe("conversation-busy")
    expect(error.notDispatched).toBe(true)
    expect(state.sends).toBe(0)
  })

  test("undrifted surface still sends once and returns the answer", async () => {
    const { page, state } = arenaPage({ onSend: landAnswer })
    const text = await arenaSend(page, {
      expectedModel: { name: MODEL_A } })
    expect(text).toBe("Real answer")
    expect(state.sends).toBe(1)
  })
})

describe("D31-4 Arena completion re-proves answer-history hashes", () => {
  const prior = { text: "prior proven answer", modelLabel: MODEL_A }
  test("prior answer replaced past the click: conflict, dispatched, never returned", async () => {
    const { page, state } = arenaPage({
      answers: [{ ...prior }], composerName: "Ask followup...",
      onSend: (s) => {
        s.answers[0] = { text: "other thread answer",
          modelLabel: MODEL_A }
        landAnswer(s, "wrong thread reply") } })
    const error = await rejects(arenaSend(page, {
      expectedAnswers: 1, expectedAnswerHashes: [hash(prior.text)],
      expectedModel: { name: MODEL_A } }))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-answer-history")
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/do not resend/i)
    expect(typeof error.nextStep).toBe("string")
    expect(state.sends).toBe(1)
  })

  test("no caller hashes: dispatch baseline still catches the switch", async () => {
    const { page, state } = arenaPage({
      answers: [{ ...prior }], composerName: "Ask followup...",
      onSend: (s) => {
        s.answers[0] = { text: "other thread answer",
          modelLabel: MODEL_A }
        landAnswer(s, "wrong thread reply") } })
    const error = await rejects(arenaSend(page, {
      expectedAnswers: 1, expectedModel: { name: MODEL_A } }))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-answer-history")
    expect(error.notDispatched).toBe(false)
    expect(state.sends).toBe(1)
  })

  test("healthy continuation returns the new answer", async () => {
    const { page, state } = arenaPage({
      answers: [{ ...prior }], composerName: "Ask followup...",
      onSend: (s) => landAnswer(s, "followup reply") })
    const text = await arenaSend(page, {
      expectedAnswers: 1, expectedAnswerHashes: [hash(prior.text)],
      expectedModel: { name: MODEL_A } })
    expect(text).toBe("followup reply")
    expect(state.sends).toBe(1)
  })
})

describe("D31-6 new error banner beside a landed Arena answer", () => {
  test("fresh error banner + completed answer: ambiguous, never returned", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      landAnswer(s)
      s.errorCount = 1
      s.errorTexts = ["Something went wrong"] } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
    expect(error.innerStage).toBe("answer-shape")
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/never resent|do not resend/i)
    expect(typeof error.nextStep).toBe("string")
    expect(state.sends).toBe(1)
  })

  test("banner unchanged from before dispatch does not veto the answer", async () => {
    const { page, state } = arenaPage({ onSend: landAnswer })
    state.errorCount = 1
    state.errorTexts = ["Old banner"]
    const text = await arenaSend(page)
    expect(text).toBe("Real answer")
    expect(state.sends).toBe(1)
  })
})

// ---- DeepSeek fake surface (cycle23a shape) ----
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const rect = (x) => ({ x, y: 0, width: 32, height: 32, left: x,
  right: x + 32, top: 0, bottom: 32, centerX: x + 16, centerY: 16 })
const PROMPT = "hello deepseek"
function dsScan(overrides = {}) {
  return { pathname: "/", composerCount: 1, composerRect: rect(100),
    composerValue: "", composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: rect(100) },
    search: { count: 1, style: BLUE, rect: rect(200) },
    unnamedButtons: [{ rect: rect(600), animated: false },
      { rect: rect(650), animated: false }],
    newChatCount: 1, newChatRect: rect(10),
    readAloudCount: 0, usageCostCount: 0, answers: [],
    answerShapeAmbiguous: false, busy: false, animatedCount: 0,
    errorKind: null, challenge: false, loginWall: false,
    termsOverlay: false, freshHeading: true,
    urlKey: "fresh-key", ...overrides }
}
function dsPage(scans) {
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
const dsSend = (page, state, options = {}) =>
  sendDeepSeekChat(page, siteById("deepseek"), {
    prompt: PROMPT, timeoutMs: 2_500, expectedAnswers: 0,
    onSubmit: () => { state.submits++ }, ...options })

describe("D31-8 DeepSeek Terms overlay after the send click", () => {
  test("Terms + retained draft post-click: precise terms stop, dispatched, do-not-resend", async () => {
    // 797662fd (cycle 80 H79-4): an extra pre-fill re-proof scan
    // runs before the fill, so the queue carries it explicitly;
    // the Terms scan is still first seen after the click.
    const { page, state } = dsPage([
      dsScan(),                                   // initial
      dsScan(),                                   // pre-fill re-proof
      dsScan({ composerValue: PROMPT }),          // after fill
      dsScan({ composerValue: PROMPT }),          // final pre-click
      dsScan({ composerValue: PROMPT,
        termsOverlay: true })                     // post-click Terms
    ])
    const error = await rejects(dsSend(page, state))
    expect(error.code).toBe("BROWSER_TERMS_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.termsGate).toBe(true)
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.message).not.toMatch(/send again/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.clicks).toBe(1)
    expect(state.submits).toBe(1)
  })

  test("Terms beside busy generation post-click: same precise stop", async () => {
    const { page, state } = dsPage([
      dsScan(),
      dsScan(),                                   // pre-fill re-proof
      dsScan({ composerValue: PROMPT }),
      dsScan({ composerValue: PROMPT }),
      dsScan({ composerValue: "", busy: true, termsOverlay: true })
    ])
    const error = await rejects(dsSend(page, state))
    expect(error.code).toBe("BROWSER_TERMS_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(state.clicks).toBe(1)
  })

  test("pre-submit Terms keeps send-again guidance, zero clicks", async () => {
    const { page, state } = dsPage([dsScan({ termsOverlay: true })])
    const error = await rejects(dsSend(page, state))
    expect(error.code).toBe("BROWSER_TERMS_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.notDispatched).toBe(true)
    expect(error.dispatched).toBe(false)
    expect(error.message).toMatch(/send again/i)
    expect(state.clicks).toBe(0)
    expect(state.submits).toBe(0)
  })
})
