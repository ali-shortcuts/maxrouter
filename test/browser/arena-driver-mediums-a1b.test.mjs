// Arena driver mediums (hunter report): picker completeness proof,
// send-click evaluate failure classification, picker-search wedge,
// observe() cleanup, and observation boolean strictness. Fake page
// only: no live Arena, no dispatch, no guessed selectors. The fake
// answers the driver's structural actions with canned snapshots.
import { test, expect } from "bun:test"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { validateArenaObservation, validateArenaPicker,
  classifyArenaStop } from "../../src/browser/arena-switcher.mjs"

const row = (rawName, extra = {}) => ({
  rawName, selected: false, disabled: false, setSize: null, ...extra
})

function fakePage({
  rows = [row("model-a-1", { selected: true }), row("model-b-2")],
  scrollable = false, atBottom = true, searchRows = null,
  clickSendThrows = false
} = {}) {
  const state = {
    pickerOpen: false, searchValue: "", composerValue: "",
    modeOpen: false, modalityOpen: false, selected: null,
    rows: rows.map((r) => ({ ...r })), actions: []
  }
  const snapshot = () => ({
    path: "/text",
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: "Ask anything", editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: [], generatingText: false,
    stop: { count: 0, enabled: false },
    termsDialog: false, loginCount: 0, errorCount: 0,
    quotaGate: null, mentions: [], battleMode: false,
    picker: state.pickerOpen ? {
      dialogCount: 1, searchCount: 1, searchValue: state.searchValue,
      filters: [{ name: "Text", count: 1, pressed: true, disabled: false }],
      rows: (state.searchValue && searchRows ? searchRows : state.rows)
        .map((r) => ({ ...r,
          selected: state.selected ? r.rawName === state.selected
            : r.selected })),
      noModelsFound: false,
      scroll: { scrollable, atBottom, scrollTop: 0, scrollerDetected: true }
    } : null,
    modeOptions: state.modeOpen
      ? [{ title: "Chat", disabled: false },
        { title: "Agent", disabled: false }] : [],
    modalityOptions: state.modalityOpen
      ? [{ title: "Text", disabled: false },
        { title: "Code", disabled: false }] : []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {
      state.pickerOpen = false
      state.modeOpen = false
      state.modalityOpen = false
    } },
    evaluate: async (_fn, arg) => {
      // Challenge probe passes a selector string, not an action.
      if (!arg || typeof arg !== "object" || !arg.action) return false
      const { action, arg: inner = {} } = arg
      state.actions.push(action)
      switch (action) {
        case "snapshot": return snapshot()
        case "clickModelTrigger":
          state.pickerOpen = true; return { ok: true, count: 1 }
        case "clickModeTrigger":
          state.modeOpen = true; return { ok: true, count: 1 }
        case "clickModalityTrigger":
          state.modalityOpen = true; return { ok: true, count: 1 }
        case "clickPickerRow": {
          const found = (state.searchValue && searchRows
            ? searchRows : state.rows)
            .find((r) => r.rawName === inner.label)
          if (!found) return { ok: false, count: 0 }
          state.selected = inner.label
          if (!state.rows.some((r) => r.rawName === inner.label))
            state.rows = [...state.rows, { ...found }]
          return { ok: true, count: 1 }
        }
        case "setSearch":
          if (!state.pickerOpen) return { ok: false, count: 0 }
          state.searchValue = inner.text
          return { ok: true, count: 1 }
        case "scrollPicker":
          return { ok: true, scrollable, atBottom, moved: false, scrollerDetected: true }
        case "fillComposer":
          state.composerValue = inner.text
          return { ok: true, count: 1 }
        case "clickSend":
          if (clickSendThrows)
            throw new Error("evaluate exploded mid-click")
          return { ok: true, count: 1 }
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

test("picker: aria-setsize proving missing rows is never complete (non-scrollable)", async () => {
  const { page } = fakePage({ rows: [
    row("model-a-1", { selected: true, setSize: 5 }),
    row("model-b-2", { setSize: 5 })] })
  const driver = createArenaCandidateDriver()
  const error = await rejects(driver.discoverCatalogue(page,
    { mode: "Chat", modality: "Text" }))
  expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
  expect(error.notDispatched).toBe(true)
})

test("picker: aria-setsize proving missing rows is never complete (at bottom)", async () => {
  const { page } = fakePage({ scrollable: true, atBottom: true, rows: [
    row("model-a-1", { selected: true, setSize: 5 }),
    row("model-b-2", { setSize: 5 })] })
  const driver = createArenaCandidateDriver()
  const error = await rejects(driver.discoverCatalogue(page,
    { mode: "Chat", modality: "Text" }))
  expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
})

test("picker: collected rows are bounded, never unbounded", async () => {
  const rows = Array.from({ length: 513 }, (_, i) =>
    row(`model-${i + 1}`, { selected: i === 0, setSize: 513 }))
  const { page } = fakePage({ rows })
  const driver = createArenaCandidateDriver()
  const error = await rejects(driver.discoverCatalogue(page,
    { mode: "Chat", modality: "Text" }))
  expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
  expect(error.notDispatched).toBe(true)
})

test("scrollPicker: at-bottom window with setsize beyond it is not complete", async () => {
  const { page, state } = fakePage({ scrollable: true, atBottom: true,
    rows: [row("model-a-1", { selected: true, setSize: 5 }),
      row("model-b-2", { setSize: 5 })] })
  state.pickerOpen = true
  const driver = createArenaCandidateDriver(
    { resolvePage: async () => page })
  const window_ = await driver.scrollPicker()
  expect(window_.complete).toBe(false)
  expect(window_.totalCount).toBe(5)
})

test("send: click evaluate throw after onSubmit is uncertain, never raw", async () => {
  const { page } = fakePage({ clickSendThrows: true })
  const driver = createArenaCandidateDriver()
  let submits = 0
  const error = await rejects(driver.sendTurn(page, {
    prompt: "hello", expectedAnswers: 0, section: "text",
    timeoutMs: 5000, onSubmit: () => { submits++ } }))
  expect(submits).toBe(1)
  expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
  expect(error.notDispatched).toBe(false)
  expect(error.message).not.toContain("evaluate exploded")
})

test("selectExact search does not wedge the verify collect or discovery", async () => {
  const { page, state } = fakePage({
    rows: [row("model-a-1", { selected: true })],
    searchRows: [row("Max Router")] })
  const driver = createArenaCandidateDriver()
  const result = await driver.selectExact(page, "Max Router", "text")
  expect(result.selected).toBe(true)
  expect(state.searchValue).toBe("")
  expect(state.pickerOpen).toBe(false)
  // Discovery right after must not hit a prefilled-search wedge.
  const models = await driver.discoverCatalogue(page,
    { mode: "Chat", modality: "Text" })
  expect([...models.values()].map((m) => m.name)).toContain("Max Router")
})

test("selectExact failed search clears its own query and closes dialogs", async () => {
  const { page, state } = fakePage({
    rows: [row("model-a-1", { selected: true })],
    searchRows: [] })
  const driver = createArenaCandidateDriver()
  const error = await rejects(
    driver.selectExact(page, "Max Router", "text"))
  expect(error.code).toBe("BROWSER_MODEL_UNAVAILABLE")
  expect(state.searchValue).toBe("")
  expect(state.pickerOpen).toBe(false)
  const models = await driver.discoverCatalogue(page,
    { mode: "Chat", modality: "Text" })
  expect(models.size).toBe(1)
})

test("observe: a throw mid-observation still closes every dialog it opened", async () => {
  const { page, state } = fakePage({ rows: [
    row("model-a-1", { selected: true }), row("model-a-1")] })
  const driver = createArenaCandidateDriver(
    { resolvePage: async () => page })
  const error = await rejects(driver.observe())
  expect(error.code).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
  expect(state.pickerOpen).toBe(false)
  expect(state.modeOpen).toBe(false)
  expect(state.modalityOpen).toBe(false)
})

const completeObs = (extra = {}) => ({
  mode: "Chat",
  modeCandidates: [
    { mode: "Chat", label: "Chat", active: true, disabled: false,
      locked: false },
    { mode: "Agent", label: "Agent", active: false, disabled: false,
      locked: false }],
  modality: "Text", section: "text",
  candidates: [
    { section: "text", label: "Text", active: true, disabled: false,
      locked: false },
    { section: "code", label: "Code", active: false, disabled: false,
      locked: false }],
  turnState: "between-turns", busy: false, draftPresent: false,
  challenge: false, rateLimited: false, httpStatus: null,
  locked: false, loginRequired: false, termsRequired: false,
  termsGate: false, accountState: "signed-in",
  accountFingerprint: `arena-account-${"a".repeat(64)}`,
  selectedLabel: "model-a-1",
  composer: { sideBySideActive: false, mentionEntry: null,
    mentionModels: [] },
  picker: null, ...extra
})

test("observation: missing booleans are invalid, never default-clear", () => {
  expect(validateArenaObservation(completeObs()).challenge).toBe(false)
  for (const field of ["busy", "draftPresent", "challenge",
    "rateLimited", "locked", "loginRequired", "termsRequired",
    "termsGate"]) {
    const raw = completeObs()
    delete raw[field]
    expect(() => validateArenaObservation(raw), field)
      .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
    // classifyArenaStop must not skip validation just because a
    // candidates array is present.
    expect(() => classifyArenaStop(raw), field)
      .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  }
  const candidate = completeObs()
  delete candidate.candidates[0].disabled
  expect(() => validateArenaObservation(candidate))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  const modeCandidate = completeObs()
  delete modeCandidate.modeCandidates[0].locked
  expect(() => validateArenaObservation(modeCandidate))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  const composer = completeObs()
  delete composer.composer.sideBySideActive
  expect(() => validateArenaObservation(composer))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
})

test("picker observation: missing open/virtualized/complete/row booleans invalid", () => {
  const picker = { open: true, virtualized: false, complete: true,
    totalCount: 1, filter: "Text", searchQuery: null,
    rows: [{ label: "model-a-1", rowKey: "model-a-1", selected: true,
      disabled: false, locked: false }] }
  expect(validateArenaPicker(picker).complete).toBe(true)
  for (const field of ["open", "virtualized", "complete"]) {
    const raw = { ...picker }
    delete raw[field]
    expect(() => validateArenaPicker(raw), field)
      .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  }
  for (const field of ["selected", "disabled", "locked"]) {
    const raw = { ...picker, rows: [{ ...picker.rows[0] }] }
    delete raw.rows[0][field]
    expect(() => validateArenaPicker(raw), field)
      .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  }
})
