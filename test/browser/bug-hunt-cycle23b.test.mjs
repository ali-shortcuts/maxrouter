// Bug hunt cycle 23 (fixer B): Arena dispatch-boundary proofs.
// H22-2: Terms gate + generating + retained draft was classified
// notDispatched, inviting a blind resend of a turn that may
// already be generating. Only retained draft + no new answer +
// no generation evidence (Generating text, enabled Stop, or a
// busy phase already seen) proves non-dispatch; every other
// post-click Terms shape is uncertain/do-not-resend with exact
// innerStage gate-terms and a check-the-tab next step.
// H22-4: the selected Arena model was proven before the composer
// fill but never re-proved at dispatch, so drift during the
// caller beforeSubmit gate dispatched silently on the new model.
// The picker selection (fresh) / routed attribution
// (continuation) is now re-proved immediately before the Send
// click; drift fails closed not-dispatched, draft retained.
// Synthetic fake surface only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

const MODEL_A = "claude-fixture-1"
const MODEL_B = "gpt-fixture-2"

function arenaPage({ answers = [], composerName = "Ask anything...",
  onSend = null } = {}) {
  const state = { composerValue: "", answers: [...answers],
    composerName, sends: 0, triggerClicks: 0, pickerOpen: false,
    selected: MODEL_A, termsDialog: false,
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
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName, editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: state.answers.map((answer) => ({
      text: answer.text, modelLabel: answer.modelLabel ?? null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: state.generatingText,
    stop: { ...state.stop },
    termsDialog: state.termsDialog, loginCount: 0,
    errorCount: 0, errorTexts: [],
    composerKey: "composer-1", urlKey: "url-1",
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
const send = (driver, page, extra = {}) => driver.sendTurn(page, {
  prompt: "hello", expectedAnswers: 0, section: "text",
  timeoutMs: 15_000, ...extra })

describe("H22-2 Terms gate dispatch stamp", () => {
  test("Terms + retained draft + generating: uncertain, never resend", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      // Draft text still shows while generation runs behind Terms.
      s.termsDialog = true
      s.generatingText = true
      s.stop = { count: 1, enabled: true }
    } })
    const error = await rejects(send(createArenaCandidateDriver(), page))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.notDispatched).toBe(false)
    expect(error.humanChoiceRequired).toBe(true)
    expect(error.innerStage).toBe("gate-terms")
    expect(error.message).toMatch(/draft retained but generation/)
    expect(error.message).toMatch(/must not be resent/)
    expect(error.message).toMatch(/check the Arena tab\/thread first/)
    expect(state.sends).toBe(1)
  })

  test("Terms + retained draft + busy seen, then idle: still uncertain", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.generatingText = true
      s.stop = { count: 1, enabled: true }
      setTimeout(() => {
        s.generatingText = false
        s.stop = { count: 0, enabled: false }
        s.termsDialog = true
      }, 450)
    } })
    const error = await rejects(send(createArenaCandidateDriver(), page))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.notDispatched).toBe(false)
    expect(error.innerStage).toBe("gate-terms")
    expect(state.sends).toBe(1)
  })

  test("Terms + retained draft + idle + no answer: proven not dispatched", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.termsDialog = true
    } })
    const error = await rejects(send(createArenaCandidateDriver(), page))
    expect(error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(error.notDispatched).toBe(true)
    expect(error.humanChoiceRequired).toBe(true)
    expect(error.innerStage).toBe("gate-terms")
    expect(error.message).toMatch(/exact draft retained/)
    expect(error.message).toMatch(/no generation running/)
    expect(error.message).toMatch(/check the thread and retained draft/)
    expect(state.sends).toBe(1)
    expect(state.composerValue).toBe("hello")
  })
})

describe("H22-4 selected model re-proved at dispatch", () => {
  test("selection drift during beforeSubmit fails closed, zero sends", async () => {
    const { page, state } = arenaPage()
    const error = await rejects(send(createArenaCandidateDriver(), page, {
      expectedModel: { name: MODEL_A },
      beforeSubmit: async () => { state.selected = MODEL_B } }))
    expect(error.code).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("arena-identity-stale")
    expect(error.message).toMatch(/drifted before dispatch/)
    expect(error.message).toContain(MODEL_A)
    expect(error.message).toContain(MODEL_B)
    expect(error.message).toMatch(/reselect .* yourself/)
    expect(state.sends).toBe(0)
    // Draft is left in the composer, never sent or cleared.
    expect(state.composerValue).toBe("hello")
    expect(state.pickerOpen).toBe(false)
  })

  test("selection vanishing during beforeSubmit fails closed, zero sends", async () => {
    const { page, state } = arenaPage()
    const error = await rejects(send(createArenaCandidateDriver(), page, {
      expectedModel: { name: MODEL_A },
      beforeSubmit: async () => { state.selected = null } }))
    expect(error.code).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("arena-identity-none")
    expect(state.sends).toBe(0)
    expect(state.composerValue).toBe("hello")
  })

  test("undrifted selection re-proves at dispatch and sends once", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.composerValue = ""
      s.answers.push({ text: "Real answer", modelLabel: MODEL_A })
      s.composerName = "Ask followup..."
    } })
    const text = await send(createArenaCandidateDriver(), page, {
      expectedModel: { name: MODEL_A },
      beforeSubmit: async () => {} })
    expect(text).toBe("Real answer")
    expect(state.sends).toBe(1)
    // selectExact collect + verify collect + dispatch re-proof.
    expect(state.triggerClicks).toBeGreaterThanOrEqual(3)
    expect(state.pickerOpen).toBe(false)
  })

  test("continuation attribution drift during beforeSubmit fails closed", async () => {
    const { page, state } = arenaPage({
      answers: [{ text: "old", modelLabel: MODEL_A }],
      composerName: "Ask followup..." })
    const error = await rejects(send(createArenaCandidateDriver(), page, {
      expectedAnswers: 1,
      expectedModel: { name: MODEL_A },
      beforeSubmit: async () => {
        state.answers[0].modelLabel = MODEL_B } }))
    expect(error.code).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("arena-identity-attribution")
    expect(error.message).toMatch(/drifted before dispatch/)
    expect(state.sends).toBe(0)
  })

  test("expected model with no provable label never dispatches silently", async () => {
    const { page, state } = arenaPage()
    const error = await rejects(send(createArenaCandidateDriver(), page, {
      expectedModel: { id: "opaque-only" } }))
    expect(error.code).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("arena-identity-label")
    expect(state.sends).toBe(0)
  })
})
