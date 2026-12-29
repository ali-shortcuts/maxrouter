// Sprint 86 arena lane: R4/R6/R7/R8/R10, H22-5/H22-6, A1/A3/A4
// and beyond-cap H61 lower (pending tool call spellings).
// Synthetic fake surface only; no website traffic, no dispatch.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { evaluateArenaLifecycle }
  from "../../src/browser/arena-lifecycle.mjs"
import { planArenaToolTurnSection }
  from "../../src/browser/arena-evidence.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

function arenaPage({ rows = null, modality = "Text", answers = [],
  onScroll = null, snapshotDelayMs = 0 } = {}) {
  const state = { composerValue: "", answers: [...answers],
    pickerOpen: false, selected: "claude-fixture-1", clicks: [],
    sends: 0, newChats: 0, freshPolls: 0, transientFresh: false }
  const defaultRows = () => [
    { rawName: "claude-fixture-1",
      selected: state.selected === "claude-fixture-1",
      disabled: false, setSize: 2 },
    { rawName: "gpt-fixture-2",
      selected: state.selected === "gpt-fixture-2",
      disabled: false, setSize: 2 }]
  const picker = () => state.pickerOpen ? {
    dialogCount: 1, searchCount: 1, searchValue: "",
    filters: ["Text", "Code", "Image", "Search"].map((name) => ({
      name, count: 1, pressed: name === "Text", disabled: false })),
    rows: rows ? rows(state) : defaultRows(),
    noModelsFound: false,
    scroll: { scrollable: Boolean(onScroll),
      scrollerDetected: true, atBottom: !onScroll, scrollTop: 0 }
  } : null
  const snapshot = () => ({
    path: "/text",
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: modality },
    modelTrigger: { count: 1 },
    composer: { count: 1, editable: true,
      name: state.answers.length && !state.transientFresh
        ? "Ask followup" : "Ask anything...",
      value: state.composerValue, attachmentCount: 0 },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: state.transientFresh ? [] : state.answers.map((a) => ({
      text: a.text, modelLabel: a.modelLabel ?? null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: false, stop: { count: 0, enabled: false },
    termsDialog: false, loginCount: 0, errorCount: 0,
    errorTexts: [], composerKey: "composer-1", urlKey: "url-1",
    quotaGate: null, mentions: [], battleMode: false,
    picker: picker(), modeOptions: [], modalityOptions: [] })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => { state.pickerOpen = false } },
    evaluate: async (_fn, arg) => {
      if (!arg?.action) return false
      if (snapshotDelayMs && arg.action === "snapshot")
        await new Promise((r) => setTimeout(r, snapshotDelayMs))
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickModelTrigger":
          state.clicks.push(arg.action); state.pickerOpen = true
          return { ok: true, count: 1 }
        case "clickPickerRow":
          state.clicks.push(arg.action)
          state.selected = arg.arg.label
          return { ok: true, count: 1 }
        case "scrollPicker":
          state.clicks.push(arg.action)
          onScroll?.(state)
          return { ok: true, count: 1, scrollable: true,
            scrollerDetected: true, atBottom: true, moved: true }
        case "clickNewChat":
          state.clicks.push(arg.action); state.newChats++
          if (state.transientFresh) {
            // One fresh-shaped poll, then the old thread returns.
            state.freshPolls = 0
          } else state.answers = []
          return { ok: true, count: 1 }
        case "clickSend": {
          state.clicks.push(arg.action); state.sends++
          state.composerValue = ""
          state.answers = [...state.answers,
            { text: "fixture answer",
              modelLabel: state.selected }]
          return { ok: true, count: 1 }
        }
        default:
          state.clicks.push(arg.action)
          return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}
const discover = (driver, page) => driver.discoverCatalogue(page,
  { mode: "Chat", modality: "Text" })

describe("R10/H22-5 lifecycle malformed stop flags", () => {
  const doneShape = { assistantBefore: 0, assistantCount: 1,
    dispatchState: "dispatched", generatingText: false,
    stopControl: { visible: false, enabled: false },
    answerActions: { like: true, dislike: true, copy: true },
    followUpComposer: true, errorCount: 0 }
  test("well-formed done shape still completes", () => {
    expect(evaluateArenaLifecycle(doneShape).state).toBe("done")
  })
  test("malformed challenge/terms/login flags never read as absent", () => {
    for (const field of ["challenge", "termsDialog", "login"])
      for (const value of ["yes", 1, "true"]) {
        const verdict = evaluateArenaLifecycle(
          { ...doneShape, [field]: value })
        expect(verdict.state).toBe("ambiguous")
        expect(verdict.dispatchState).toBe("uncertain")
        expect(verdict.innerStage).toBe("lifecycle-observation")
        expect(verdict.nextStep).toBe("do-not-resend-check-site-tab")
      }
  })
  test("malformed stop/action flags and dispatchState fail closed", () => {
    expect(evaluateArenaLifecycle({ ...doneShape,
      stopControl: { visible: "yes", enabled: true } }).state)
      .toBe("ambiguous")
    expect(evaluateArenaLifecycle({ ...doneShape,
      answerActions: { like: 1, dislike: true, copy: true } }).state)
      .toBe("ambiguous")
    // Unknown dispatchState keeps the existing contract: claimed
    // state reads uncertain, the observed gate still classifies.
    expect(evaluateArenaLifecycle({ ...doneShape,
      termsDialog: true, dispatchState: "sent" }))
      .toMatchObject({ state: "terms-gate",
        dispatchState: "uncertain" })
  })
  test("challenge outranks a completed shape", () => {
    const verdict = evaluateArenaLifecycle(
      { ...doneShape, challenge: true })
    expect(verdict.state).toBe("challenge")
    expect(verdict.dispatchState).not.toBe("not-dispatched")
  })
})

describe("beyond-cap H61 lower pending tool call spellings", () => {
  const base = { fromSection: "text", toSection: "code",
    modelLabel: "Model A", mappedSections: ["code"],
    labelObservedInTarget: true, toolPhase: "between-tool-turns" }
  test("pending call id string blocks the switch", () => {
    for (const pendingToolCall of ["call-123", 7, { id: "x" }, true]) {
      const plan = planArenaToolTurnSection(
        { ...base, pendingToolCall })
      expect(plan.action).toBe("fail-closed")
      expect(plan.dispatchAllowed).toBe(false)
    }
    const onCheckpoint = planArenaToolTurnSection({ ...base,
      checkpoint: { section: "text", pendingToolCall: "call-9" } })
    expect(onCheckpoint.dispatchAllowed).toBe(false)
  })
  test("repair-stamped checkpoint is not cleanly reusable", () => {
    const plan = planArenaToolTurnSection({ ...base,
      fromSection: "code",
      checkpoint: { section: "code",
        internalPhaseKind: "marker-repair" } })
    expect(plan.checkpoint.reusable).toBe(false)
  })
})

describe("R6/R7 picker catalogue evidence", () => {
  test("placeholder row never completes or advertises", async () => {
    const { page } = arenaPage({ rows: () => [
      { rawName: "Loading...", selected: false,
        disabled: false, setSize: 1 }] })
    const error = await rejects(
      discover(createArenaCandidateDriver(), page))
    expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.notDispatched).toBe(true)
  })
  test("multiple selected rows are ambiguous, never complete", async () => {
    const { page } = arenaPage({ rows: () => [
      { rawName: "claude-fixture-1", selected: true,
        disabled: false, setSize: 2 },
      { rawName: "gpt-fixture-2", selected: true,
        disabled: false, setSize: 2 }] })
    const error = await rejects(
      discover(createArenaCandidateDriver(), page))
    expect(error.code).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
    expect(error.innerStage).toBe("arena-identity-multiple")
  })
  test("contradictory aria-setsize fails closed", async () => {
    const { page } = arenaPage({ rows: () => [
      { rawName: "claude-fixture-1", selected: true,
        disabled: false, setSize: 2 },
      { rawName: "gpt-fixture-2", selected: false,
        disabled: false, setSize: 5 }] })
    const error = await rejects(
      discover(createArenaCandidateDriver(), page))
    expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("arena-picker-setsize")
  })
  test("row state drift across scroll windows fails closed", async () => {
    let scrolled = false
    const { page } = arenaPage({
      rows: () => [
        { rawName: "claude-fixture-1", selected: !scrolled,
          disabled: false, setSize: 3 },
        { rawName: "gpt-fixture-2", selected: scrolled,
          disabled: false, setSize: 3 }],
      onScroll: () => { scrolled = true } })
    const error = await rejects(
      discover(createArenaCandidateDriver(), page))
    expect(error.code).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
    expect(error.innerStage).toBe("arena-picker-row-state")
  })
})

describe("R4 history preflight before section mutation", () => {
  test("answer-count drift refuses with zero section clicks", async () => {
    const { page, state } = arenaPage({ modality: "Code",
      answers: [{ text: "old", modelLabel: "claude-fixture-1" }] })
    const error = await rejects(
      createArenaCandidateDriver().sendTurn(page, {
        prompt: "hello", expectedAnswers: 0, section: "text",
        timeoutMs: 15_000 }))
    expect(error.code).toBe("BROWSER_CHAT_NOT_EMPTY")
    expect(error.innerStage).toBe("conflict-answer-count")
    expect(state.clicks).toEqual([])
    expect(state.sends).toBe(0)
  })
})

describe("H22-6 fresh chat stability", () => {
  test("stable fresh shape proves fresh", async () => {
    const { page, state } = arenaPage({
      answers: [{ text: "old", modelLabel: null }] })
    const out = await createArenaCandidateDriver()
      .freshChat(page, "text", { settleTimeoutMs: 5_000 })
    expect(out.fresh).toBe(true)
    expect(state.newChats).toBe(1)
  })
  test("one transient fresh sample never proves fresh", async () => {
    const { page, state } = arenaPage({
      answers: [{ text: "old", modelLabel: null }] })
    state.transientFresh = true
    // First settle poll reads fresh; the old thread then returns.
    const original = page.evaluate
    let pollsAfterClick = 0
    page.evaluate = async (fn, arg) => {
      const out = await original(fn, arg)
      if (arg?.action === "snapshot" && state.newChats > 0) {
        pollsAfterClick++
        if (pollsAfterClick >= 2) state.transientFresh = false
      }
      return out
    }
    const error = await rejects(
      createArenaCandidateDriver().freshChat(page, "text",
        { settleTimeoutMs: 900 }))
    expect(error.innerStage).toBe("new-chat-settle")
    expect(error.notDispatched).toBe(true)
  })
})

describe("A1 shared driver rebind during an operation", () => {
  test("differing profile/context rebind fails closed in flight", async () => {
    const { page } = arenaPage({ snapshotDelayMs: 250 })
    const driver = createArenaCandidateDriver()
    driver.bindProfile("profile-a")
    driver.bindContext({ profile: "profile-a", section: "text",
      modelLabel: "claude-fixture-1", freshStart: true })
    const running = driver.freshChat(page, "text",
      { settleTimeoutMs: 5_000 })
    await new Promise((r) => setTimeout(r, 50))
    expect(() => driver.bindProfile("profile-b"))
      .toThrow(/cannot be rebound/)
    expect(() => driver.bindContext({ profile: "profile-b",
      section: "code", modelLabel: "gpt-fixture-2",
      freshStart: true })).toThrow(/cannot be rebound/)
    const out = await running
    expect(out.fresh).toBe(true)
    // Sequential rebind after the operation is allowed again.
    driver.bindProfile("profile-b")
    expect(driver.accountFingerprint()).not.toBeNull()
  })
})

describe("A4 fullName-only expected model", () => {
  test("fullName-only selects and serves the attributed answer", async () => {
    const { page, state } = arenaPage()
    state.selected = "gpt-fixture-2"
    const out = await createArenaCandidateDriver().sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 15_000,
      expectedModel: { fullName: "Anthropic claude-fixture-1" } })
    expect(out).toBe("fixture answer")
    expect(state.selected).toBe("claude-fixture-1")
    expect(state.sends).toBe(1)
  })
})
