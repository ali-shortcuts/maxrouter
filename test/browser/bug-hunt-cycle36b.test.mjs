// Bug hunt cycle 36B regressions (D35-4/D35-5, Arena driver):
// D35-4: a landed/completed Arena answer was returned without
// proving its own model attribution, so an answer routed to (or
// substituted by) another model — or carrying no proven label at
// all — was served as the routed/selected model's answer.
// Completion now proves the landed attribution against the
// dispatch-proven label (or a bound context label) and fails
// closed BROWSER_ARENA_IDENTITY_DRIFT / arena-identity-attribution,
// dispatched/uncertain/do-not-resend, on mismatch or absence.
// D35-5: Arena busy gates (observe, inspectTurnState, freshChat)
// required BOTH the Generating text and an enabled Stop, so a live
// generation showing only one signal read as between-turns:
// observe() opened dialogs into it and freshChat clicked New Chat
// into it. Busy now triggers on either signal alone everywhere;
// idle requires both absent.
// Synthetic fake surfaces only; no website traffic.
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
    composerName, sends: 0, newChatClicks: 0, busyAtNewChatClick: null,
    pickerOpen: false, selected: MODEL_A, modeCount: 1,
    stop: { count: 0, enabled: false }, generatingText: false,
    actions: [], busySnapshots: 0, clearBusyAfter: null }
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
  const snapshot = () => {
    // Optional busy self-clear: after clearBusyAfter busy
    // snapshots the generation finishes (both signals clear).
    if (state.clearBusyAfter !== null
      && (state.generatingText
        || (state.stop.count >= 1 && state.stop.enabled))) {
      state.busySnapshots++
      if (state.busySnapshots > state.clearBusyAfter) {
        state.generatingText = false
        state.stop = { count: 0, enabled: false }
      }
    }
    return {
      path: "/text",
      mode: { count: state.modeCount, current: "Chat" },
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
      termsDialog: false, loginCount: 0,
      errorCount: 0, errorTexts: [],
      composerKey: "composer-1", urlKey: "url-1",
      quotaGate: null, mentions: [], battleMode: false,
      picker: picker(), modeOptions: [], modalityOptions: []
    }
  }
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => { state.pickerOpen = false } },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      state.actions.push(arg.action)
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickModelTrigger":
          state.pickerOpen = true
          return { ok: true, count: 1 }
        case "clickPickerRow":
          state.selected = arg.arg.label
          return { ok: true, count: 1 }
        case "clickNewChat":
          state.newChatClicks++
          state.busyAtNewChatClick = state.generatingText
            || (state.stop.count >= 1 && state.stop.enabled)
          state.answers = []
          state.composerName = "Ask anything..."
          state.composerKey = "composer-2"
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
const driverFor = (page) =>
  createArenaCandidateDriver({ resolvePage: async () => page })
const arenaSend = (page, extra = {}) =>
  createArenaCandidateDriver().sendTurn(page, {
    prompt: "hello", expectedAnswers: 0, section: "text",
    timeoutMs: 15_000, ...extra })
const land = (modelLabel, text = "Real answer") => (s) => {
  s.composerValue = ""
  s.answers.push({ text, modelLabel })
  s.composerName = "Ask followup..."
}

describe("D35-5 Arena busy triggers on either signal alone", () => {
  const signals = [
    ["Generating text alone", (s) => { s.generatingText = true }],
    ["enabled Stop alone",
      (s) => { s.stop = { count: 1, enabled: true } }]
  ]
  for (const [name, arm] of signals) {
    test(`observe: ${name} is busy and opens no dialog`, async () => {
      const { page, state } = arenaPage()
      arm(state)
      const obs = await driverFor(page).observe()
      expect(obs.busy).toBe(true)
      expect(obs.turnState).toBe("generating")
      // Observation mutators never ran into the live generation.
      expect(state.actions.filter((a) => a !== "snapshot"))
        .toEqual([])
    })

    test(`inspectTurnState: ${name} is busy`, async () => {
      const { page, state } = arenaPage()
      arm(state)
      const turn = await driverFor(page).inspectTurnState(page)
      expect(turn.busy).toBe(true)
    })

    test(`freshChat: ${name} waits, New Chat only after idle`,
      async () => {
        const { page, state } = arenaPage({
          answers: [{ text: "old", modelLabel: MODEL_A }],
          composerName: "Ask followup..." })
        arm(state)
        state.clearBusyAfter = 4
        const result = await driverFor(page)
          .freshChat(page, "text", { settleTimeoutMs: 5_000 })
        expect(result.fresh).toBe(true)
        expect(state.newChatClicks).toBe(1)
        expect(state.busyAtNewChatClick).toBe(false)
      })

    test(`dispatch boundary: ${name} blocks Send, not dispatched`,
      async () => {
        const { page, state } = arenaPage()
        const error = await rejects(arenaSend(page, {
          beforeSubmit: async () => arm(state) }))
        expect(error.code).toBe("BROWSER_CONVERSATION_BUSY")
        expect(error.innerStage).toBe("conversation-busy")
        expect(error.notDispatched).toBe(true)
        expect(state.sends).toBe(0)
      })
  }

  test("neither signal (disabled Stop only) is idle", async () => {
    const { page, state } = arenaPage()
    state.stop = { count: 1, enabled: false }
    state.modeCount = 0 // keep observe() out of the dialog flow
    const obs = await driverFor(page).observe()
    expect(obs.busy).toBe(false)
    expect(obs.turnState).toBe("between-turns")
    const turn = await driverFor(page).inspectTurnState(page)
    expect(turn.busy).toBe(false)
  })
})

describe("D35-4 landed Arena answer attribution is proven", () => {
  const expectDrift = (error, state) => {
    expect(error.code).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(error.innerStage).toBe("arena-identity-attribution")
    // Post-dispatch: uncertain/do-not-resend, never a clean retry.
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.message).toContain(MODEL_A)
    expect(typeof error.nextStep).toBe("string")
    expect(state.sends).toBe(1)
  }

  test("fresh turn landed on another model: not served", async () => {
    const { page, state } = arenaPage({ onSend: land(MODEL_B) })
    const error = await rejects(arenaSend(page, {
      expectedModel: { name: MODEL_A } }))
    expectDrift(error, state)
    expect(error.message).toContain(MODEL_B)
  })

  test("fresh turn landed with no proven label: not served",
    async () => {
      const { page, state } = arenaPage({ onSend: land(null) })
      const error = await rejects(arenaSend(page, {
        expectedModel: { name: MODEL_A } }))
      expectDrift(error, state)
      expect(error.message).toMatch(/missing\/unproven/)
    })

  test("continuation landed on another model: not served",
    async () => {
      const { page, state } = arenaPage({
        answers: [{ text: "prior", modelLabel: MODEL_A }],
        composerName: "Ask followup...",
        onSend: land(MODEL_B, "followup reply") })
      const error = await rejects(arenaSend(page, {
        expectedAnswers: 1, expectedModel: { name: MODEL_A } }))
      expectDrift(error, state)
    })

  test("continuation landed with no proven label: not served",
    async () => {
      const { page, state } = arenaPage({
        answers: [{ text: "prior", modelLabel: MODEL_A }],
        composerName: "Ask followup...",
        onSend: land(null, "followup reply") })
      const error = await rejects(arenaSend(page, {
        expectedAnswers: 1, expectedModel: { name: MODEL_A } }))
      expectDrift(error, state)
    })

  test("bound context label alone still gates the landed answer",
    async () => {
      const { page, state } = arenaPage({ onSend: land(MODEL_B) })
      const driver = createArenaCandidateDriver()
        .bindContext({ section: "text", modelLabel: MODEL_A,
          freshStart: true })
      const error = await rejects(driver.sendTurn(page, {
        prompt: "hello", expectedAnswers: 0, section: "text",
        timeoutMs: 15_000 }))
      expectDrift(error, state)
    })

  test("exact landed attribution is served", async () => {
    const { page, state } = arenaPage({ onSend: land(MODEL_A) })
    const text = await arenaSend(page, {
      expectedModel: { name: MODEL_A } })
    expect(text).toBe("Real answer")
    expect(state.sends).toBe(1)
  })

  test("vendor-prefixed landed attribution is served", async () => {
    const { page, state } = arenaPage({
      onSend: land(`Anthropic ${MODEL_A}`) })
    const text = await arenaSend(page, {
      expectedModel: { name: MODEL_A } })
    expect(text).toBe("Real answer")
    expect(state.sends).toBe(1)
  })

  test("no expected/context model: no identity claimed, served",
    async () => {
      const { page, state } = arenaPage({ onSend: land(null) })
      const text = await arenaSend(page)
      expect(text).toBe("Real answer")
      expect(state.sends).toBe(1)
    })
})
