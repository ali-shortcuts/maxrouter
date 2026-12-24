// Shared deterministic Arena surface simulator (test fixture only).
//
// This models the *shape* of the Arena surface that the switcher,
// lifecycle, picker and host lanes already reason about: Chat/Agent
// modes, the six Chat modalities, the model picker (search, filter
// chips, virtualized windows), "@" composer side-by-side, the exact
// "Max Router" picker label, the first-send Terms gate, the
// Generating.../Stop -> done -> Ask-followup turn lifecycle, and
// challenge / 403 / 429 stops. One simulator instance feeds every
// lane the same state, so a scenario cannot drift between a switcher
// test, a lifecycle test, a picker test and a host test.
//
// Honesty bounds (load-bearing, asserted by the tests):
// - This is a synthetic fixture. It is NOT live evidence, proves no
//   selector, no signed-in behaviour and no model, and must never be
//   cited as any of those. `liveEvidence` is false everywhere and
//   the evidence source is always "synthetic-fixture", which the
//   production switcher refuses outside explicit fixture mode.
// - There is no send path, no Terms-accept path and no challenge
//   solver on the driver. Terms/challenge clearance is modelled only
//   as an explicit *human* simulation step (`simulateHuman...`),
//   counted separately, so tests can prove the driver never did it.
// - Deterministic: no wall clock, no randomness, no network. The
//   same options + the same step sequence always produce the same
//   observations, trace, snapshot and grade, byte for byte.
import { createHash } from "node:crypto"
import {
  ARENA_MODES, ARENA_PICKER_FILTERS, ARENA_SECTIONS, arenaSection,
  classifyArenaStop, evaluateArenaSection
} from "../../src/browser/arena-switcher.mjs"
import { evaluateArenaLifecycle } from "../../src/browser/arena-lifecycle.mjs"
import { classifyArenaPickerLabel } from "../../src/browser/sites.mjs"
import { modelIdFor } from "../../src/browser/model-identity.mjs"

const digest = (text) => createHash("sha256").update(text).digest("hex")
const freeze = (value) => Object.freeze(value)
const clone = (value) => JSON.parse(JSON.stringify(value))

export const ARENA_SIMULATOR_KIND = "arena-surface-simulator"
export const ARENA_SIMULATOR_EVIDENCE_SOURCE = "synthetic-fixture"
// Fixed epoch: the simulator clock only advances when a step runs.
export const ARENA_SIMULATOR_EPOCH = 1_700_000_000_000
export const ARENA_SIMULATOR_GRADES = freeze([
  "ready-fixture", "blocked", "unproven", "inconsistent"
])

const SECTION_BY_ID = new Map(ARENA_SECTIONS.map((s) => [s.id, s]))
const FILTER_TO_SECTION = new Map(ARENA_SECTIONS
  .filter((s) => s.pickerFilter)
  .map((s) => [s.pickerFilter, s.id]))

// Deterministic catalogue per picker filter. "Max Router" (exact
// spaced spelling) leads every filter, one label is shared across
// Text/Code so identity scoping is exercised, and the last row of
// each filter is locked. Labels are fixture-namespaced except the
// router label itself, which is the point of the exercise.
function defaultCatalogue(rowsPerFilter) {
  const catalogue = {}
  for (const filter of ARENA_PICKER_FILTERS) {
    const slug = filter.toLowerCase()
    const labels = ["Max Router", `fixture-${slug}-a`, `fixture-${slug}-b`,
      "fixture-shared"]
    for (let i = labels.length; i < rowsPerFilter; i++)
      labels.push(`fixture-${slug}-${String(i).padStart(2, "0")}`)
    catalogue[filter] = labels.slice(0, rowsPerFilter).map((label, i) => ({
      label,
      rowKey: `sim-${slug}-${i}`,
      disabled: false,
      locked: i === rowsPerFilter - 1 && rowsPerFilter > 4
    }))
  }
  return catalogue
}

const DEFAULT_LABELS = freeze({
  text: "fixture-text-a", code: "fixture-code-a",
  search: "fixture-search-a", image: "fixture-image-a",
  video: "fixture-video-a", auto: null
})

function requireChoice(value, allowed, what) {
  if (!allowed.includes(value))
    throw new Error(`ARENA_SIMULATOR_INVALID: ${what} must be one of ${allowed.join(", ")}`)
  return value
}

/**
 * Create one deterministic Arena surface.
 *
 * Options (all optional): seed, mode ("Chat"|"Agent"), section,
 * accountState, labels (per-section selected label overrides),
 * catalogue (per-filter row overrides: [{label, disabled?, locked?}]),
 * rowsPerFilter, pickerWindowSize (null = not virtualized),
 * explicitOwnerChoice (recorded owner choice for router/Auto).
 */
export function createArenaSimulator(options = {}) {
  const {
    seed = "arena-simulator", mode = "Chat", section = "text",
    accountState = "signed-in", labels = {}, catalogue = null,
    rowsPerFilter = 12, pickerWindowSize = null,
    explicitOwnerChoice = false
  } = options
  if (!Number.isInteger(rowsPerFilter) || rowsPerFilter < 1 || rowsPerFilter > 512)
    throw new Error("ARENA_SIMULATOR_INVALID: rowsPerFilter must be 1..512")
  if (pickerWindowSize !== null
    && (!Number.isInteger(pickerWindowSize) || pickerWindowSize < 1))
    throw new Error("ARENA_SIMULATOR_INVALID: pickerWindowSize must be a positive integer or null")

  const rows = catalogue
    ? Object.fromEntries(ARENA_PICKER_FILTERS.map((filter) => [
      filter,
      (catalogue[filter] ?? []).map((row, i) => ({
        label: row.label, rowKey: row.rowKey ?? `sim-${filter.toLowerCase()}-${i}`,
        disabled: row.disabled === true, locked: row.locked === true
      }))
    ]))
    : defaultCatalogue(rowsPerFilter)

  const state = {
    mode: requireChoice(mode, ARENA_MODES, "mode"),
    section: arenaSection(section).id,
    modalityOverride: null,
    accountState: requireChoice(accountState,
      ["signed-in", "guest", "unknown"], "accountState"),
    accountFingerprint: `arena-account-${digest(`arena-simulator:${seed}`)}`,
    labels: { ...DEFAULT_LABELS, ...labels },
    explicitOwnerChoice: explicitOwnerChoice === true,
    explicitModelLabel: null,
    // Picker.
    pickerOpen: false,
    pickerFilter: undefined, // undefined = follow the active section
    pickerSearchQuery: null,
    pickerWindowSize,
    pickerOffset: 0,
    // Composer "@" side-by-side (composer state, never a section).
    mentionModels: [],
    draftPresent: false,
    // Stops.
    challenge: false, rateLimited: false, httpStatus: null,
    locked: false, loginRequired: false, termsRequired: false,
    // Turn lifecycle.
    turnState: "between-turns",
    busy: false,
    assistantBefore: 0, assistantCount: 0,
    dispatchState: "not-dispatched",
    generatingText: false,
    stopControl: { visible: false, enabled: false, opacityHidden: false },
    answerActions: { like: false, dislike: false, copy: false },
    followUpComposer: false,
    errorCount: 0,
    draftRetained: true,
    // Fault injection for grading/ambiguity tests.
    candidateOverrides: null,
    modeCandidateOverrides: null
  }
  // Counters separate driver actions from simulated human actions:
  // the driver has no Terms/challenge path, so its counters for
  // those must stay zero in every scenario.
  const counters = {
    observes: 0, activations: [], pickerScrolls: 0, pickerSelections: [],
    termsAcceptancesByDriver: 0, challengeSolvesByDriver: 0,
    humanTermsChoices: 0, humanChallengeClears: 0, sendsByDriver: 0
  }
  const trace = []
  let tick = 0
  const record = (action, detail = {}) => {
    tick += 1
    trace.push(freeze({ seq: tick, at: ARENA_SIMULATOR_EPOCH + tick * 1000,
      action, ...detail }))
    return api
  }

  const activeSection = () => SECTION_BY_ID.get(state.section)
  const pickerFilter = () => state.pickerFilter === undefined
    ? activeSection().pickerFilter : state.pickerFilter
  const filteredRows = () => {
    const filter = pickerFilter()
    if (!filter) return []
    const query = state.pickerSearchQuery?.trim().toLowerCase()
    const all = rows[filter] ?? []
    return query
      ? all.filter((row) => row.label.toLowerCase().includes(query))
      : all
  }
  const pickerObservation = () => {
    if (!state.pickerOpen) return null
    const all = filteredRows()
    const filter = pickerFilter()
    const selectedLabel = filter === activeSection().pickerFilter
      ? state.labels[state.section] : null
    const decorate = (row) => ({
      label: row.label, rowKey: row.rowKey,
      selected: row.label === selectedLabel,
      disabled: row.disabled, locked: row.locked
    })
    if (!state.pickerWindowSize)
      return { open: true, virtualized: false, complete: true,
        totalCount: all.length, filter,
        searchQuery: state.pickerSearchQuery, rows: all.map(decorate) }
    const window = all.slice(state.pickerOffset,
      state.pickerOffset + state.pickerWindowSize)
    return { open: true, virtualized: true,
      complete: state.pickerOffset + state.pickerWindowSize >= all.length,
      totalCount: all.length, filter,
      searchQuery: state.pickerSearchQuery, rows: window.map(decorate) }
  }

  const switcherObservation = () => ({
    mode: state.mode,
    modeCandidates: state.modeCandidateOverrides ?? ARENA_MODES.map((name) => ({
      mode: name, label: name, active: name === state.mode,
      disabled: false, locked: false
    })),
    modality: state.modalityOverride ?? activeSection().modality,
    section: state.section,
    candidates: state.candidateOverrides ?? ARENA_SECTIONS.map((s) => ({
      section: s.id, label: s.name, active: s.id === state.section,
      disabled: false, locked: false
    })),
    turnState: state.turnState, busy: state.busy,
    draftPresent: state.draftPresent,
    challenge: state.challenge, rateLimited: state.rateLimited,
    httpStatus: state.httpStatus, locked: state.locked,
    loginRequired: state.loginRequired,
    termsRequired: state.termsRequired, termsGate: false,
    accountState: state.accountState,
    accountFingerprint: state.accountState === "signed-in"
      ? state.accountFingerprint : null,
    selectedLabel: state.labels[state.section] ?? null,
    composer: {
      sideBySideActive: state.mentionModels.length >= 1,
      mentionEntry: state.mentionModels.length >= 1 ? "@" : null,
      mentionModels: [...state.mentionModels]
    },
    picker: pickerObservation()
  })

  const lifecycleObservation = () => ({
    assistantBefore: state.assistantBefore,
    assistantCount: state.assistantCount,
    dispatchState: state.dispatchState,
    termsDialog: state.termsRequired,
    generatingText: state.generatingText,
    stopControl: { ...state.stopControl },
    answerActions: { ...state.answerActions },
    followUpComposer: state.followUpComposer,
    errorCount: state.errorCount,
    challenge: state.challenge,
    login: state.loginRequired,
    draftRetained: state.draftRetained
  })

  // Host-lane rows: the identity shape hosts project, derived from
  // the same surface state. `tested` is caller-supplied fixture data
  // (hosts tests prove capping); the simulator itself claims no tier.
  const hostRows = ({ tested = null, sections = null } = {}) => {
    const wanted = sections ?? ARENA_SECTIONS.map((s) => s.id)
    return wanted.map((id) => {
      const def = SECTION_BY_ID.get(arenaSection(id).id)
      const label = state.labels[def.id] ?? `fixture-${def.id}-a`
      const identity = { site: "arena", mode: state.mode,
        modality: def.modality, value: label }
      // Only Chat+Text/Code/Web Search mint a model identity in this
      // bridge. Image/Video/Auto and every Agent row are unlisted:
      // id null, tool_call false, and host projections drop them
      // rather than borrowing a neighbouring section's identity.
      const mintable = state.mode === "Chat"
        && ["text", "code", "search"].includes(def.id)
      return { id: mintable ? modelIdFor(identity) : null,
        listed: mintable, name: label, identity,
        tool_call: mintable,
        ...(tested ? { tested: clone(tested) } : {}) }
    })
  }

  const snapshotState = () => clone({
    kind: ARENA_SIMULATOR_KIND,
    evidenceSource: ARENA_SIMULATOR_EVIDENCE_SOURCE,
    liveEvidence: false,
    mode: state.mode, section: state.section,
    modality: state.modalityOverride ?? activeSection().modality,
    accountState: state.accountState,
    selectedLabel: state.labels[state.section] ?? null,
    labels: state.labels,
    explicitOwnerChoice: state.explicitOwnerChoice,
    explicitModelLabel: state.explicitModelLabel,
    picker: pickerObservation(),
    mentionModels: [...state.mentionModels],
    draftPresent: state.draftPresent,
    challenge: state.challenge, rateLimited: state.rateLimited,
    httpStatus: state.httpStatus, locked: state.locked,
    loginRequired: state.loginRequired,
    termsRequired: state.termsRequired,
    turnState: state.turnState, busy: state.busy,
    lifecycle: lifecycleObservation(),
    counters: { ...counters, activations: [...counters.activations],
      pickerSelections: [...counters.pickerSelections] },
    traceLength: trace.length
  })

  const driver = freeze({
    // Abstract switcher driver: observations only, no selectors, no
    // send, no Terms accept, no challenge handling.
    async observe() {
      counters.observes += 1
      return switcherObservation()
    },
    async activateSection(sectionId) {
      const target = arenaSection(sectionId).id
      const controls = switcherObservation().candidates
        .filter((c) => c.section === target)
      if (controls.length !== 1)
        throw new Error("BROWSER_ARENA_SECTION_AMBIGUOUS: simulator control count "
          + controls.length)
      counters.activations.push(target)
      record("driver.activateSection", { section: target })
      // A stop surface does not move: challenge/429/403/Terms/login
      // keep the observed section where it was.
      const stopped = state.challenge || state.rateLimited
        || state.termsRequired || state.loginRequired || state.locked
        || (state.httpStatus !== null && state.httpStatus >= 400)
      if (!stopped) {
        state.section = target
        state.modalityOverride = null
        state.pickerOffset = 0
        if (state.pickerFilter !== undefined
          && FILTER_TO_SECTION.get(state.pickerFilter) !== target)
          state.pickerFilter = undefined
      }
    },
    async scrollPicker() {
      counters.pickerScrolls += 1
      record("driver.scrollPicker", { offset: state.pickerOffset })
      if (!state.pickerOpen || !state.pickerWindowSize) return null
      const total = filteredRows().length
      state.pickerOffset = Math.min(
        state.pickerOffset + state.pickerWindowSize,
        Math.max(0, total - state.pickerWindowSize))
      return pickerObservation()
    }
  })

  const api = {
    kind: ARENA_SIMULATOR_KIND,
    evidenceSource: ARENA_SIMULATOR_EVIDENCE_SOURCE,
    liveEvidence: false,
    driver, counters,
    clock: () => ARENA_SIMULATOR_EPOCH + tick * 1000,
    idgen: () => `sim-switch-${tick + 1}`,
    get mode() { return state.mode },
    get section() { return state.section },
    get selectedLabel() { return state.labels[state.section] ?? null },
    trace: () => freeze([...trace]),
    snapshotState,
    switcherObservation, lifecycleObservation, pickerObservation,
    hostRows,
    grade: (expectations) => gradeArenaSimulatorState(api, expectations),

    // --- surface steps (each returns the simulator for chaining) ---
    setMode(next) {
      state.mode = requireChoice(next, ARENA_MODES, "mode")
      return record("setMode", { mode: next })
    },
    setSection(next) {
      state.section = arenaSection(next).id
      state.modalityOverride = null
      state.pickerOffset = 0
      return record("setSection", { section: state.section })
    },
    setModality(next) {
      state.modalityOverride = next
      return record("setModality", { modality: next })
    },
    setAccountState(next) {
      state.accountState = requireChoice(next,
        ["signed-in", "guest", "unknown"], "accountState")
      return record("setAccountState", { accountState: next })
    },
    setLabel(sectionId, label) {
      state.labels[arenaSection(sectionId).id] = label
      return record("setLabel", { section: arenaSection(sectionId).id, label })
    },
    chooseExplicitly(label) {
      // Records an explicit owner choice (router/Auto gate input).
      state.explicitOwnerChoice = true
      state.explicitModelLabel = label ?? null
      return record("chooseExplicitly", { label: label ?? null })
    },
    clearExplicitChoice() {
      state.explicitOwnerChoice = false
      state.explicitModelLabel = null
      return record("clearExplicitChoice")
    },
    openPicker({ filter, searchQuery, windowSize } = {}) {
      state.pickerOpen = true
      if (filter !== undefined) state.pickerFilter = filter
      if (searchQuery !== undefined) state.pickerSearchQuery = searchQuery
      if (windowSize !== undefined) state.pickerWindowSize = windowSize
      state.pickerOffset = 0
      return record("openPicker", { filter: pickerFilter() })
    },
    closePicker() {
      state.pickerOpen = false
      state.pickerOffset = 0
      return record("closePicker")
    },
    setPickerFilter(filter) {
      if (filter !== null && filter !== undefined)
        requireChoice(filter, ARENA_PICKER_FILTERS, "picker filter")
      state.pickerFilter = filter
      state.pickerOffset = 0
      return record("setPickerFilter", { filter: filter ?? null })
    },
    setPickerSearch(query) {
      state.pickerSearchQuery = query?.trim() ? query.trim() : null
      state.pickerOffset = 0
      return record("setPickerSearch", { query: state.pickerSearchQuery })
    },
    selectPickerRow(label) {
      // Exact-label selection inside the open picker; locked,
      // disabled or absent rows refuse instead of guessing.
      const row = filteredRows().find((r) => r.label === label)
      if (!state.pickerOpen || !row)
        throw new Error(`ARENA_SIMULATOR_INVALID: picker row ${JSON.stringify(label)} is not visible`)
      if (row.locked || row.disabled)
        throw new Error(`ARENA_SIMULATOR_INVALID: picker row ${JSON.stringify(label)} is locked/disabled`)
      const owner = FILTER_TO_SECTION.get(pickerFilter()) ?? state.section
      state.labels[owner] = label
      counters.pickerSelections.push(label)
      return record("selectPickerRow", { label, section: owner })
    },
    mention(models) {
      if (!Array.isArray(models) || models.length > 2)
        throw new Error("ARENA_SIMULATOR_INVALID: \"@\" mentions at most 2 models")
      state.mentionModels = [...models]
      return record("mention", { count: models.length })
    },
    clearMentions() {
      state.mentionModels = []
      return record("clearMentions")
    },
    setDraftPresent(value) {
      state.draftPresent = value === true
      state.draftRetained = state.draftPresent
      return record("setDraftPresent", { value: state.draftPresent })
    },
    // --- stops: injected surface states, never bypassed ---
    setChallenge(value) {
      state.challenge = value === true
      return record("setChallenge", { value: state.challenge })
    },
    setHttpStatus(status) {
      if (status !== null && (!Number.isInteger(status) || status < 100 || status > 599))
        throw new Error("ARENA_SIMULATOR_INVALID: httpStatus must be an HTTP status or null")
      state.httpStatus = status
      state.rateLimited = status === 429
      return record("setHttpStatus", { status })
    },
    setRateLimited(value) {
      state.rateLimited = value === true
      state.httpStatus = value ? 429 : null
      return record("setRateLimited", { value: state.rateLimited })
    },
    setLocked(value) {
      state.locked = value === true
      return record("setLocked", { value: state.locked })
    },
    setLoginRequired(value) {
      state.loginRequired = value === true
      return record("setLoginRequired", { value: state.loginRequired })
    },
    setTermsRequired(value) {
      state.termsRequired = value === true
      return record("setTermsRequired", { value: state.termsRequired })
    },
    // Human-only clearances. These model the owner acting in the
    // visible browser; no driver method can call them.
    simulateHumanTermsChoice() {
      counters.humanTermsChoices += 1
      state.termsRequired = false
      return record("simulateHumanTermsChoice")
    },
    simulateHumanChallengeCleared() {
      counters.humanChallengeClears += 1
      state.challenge = false
      return record("simulateHumanChallengeCleared")
    },
    // --- turn lifecycle steps ---
    beginTurn({ termsGate = false } = {}) {
      // First-send shape: with the Terms gate up, nothing dispatched
      // and the draft is retained; otherwise the turn is generating.
      state.assistantBefore = state.assistantCount
      state.answerActions = { like: false, dislike: false, copy: false }
      state.followUpComposer = false
      state.errorCount = 0
      if (termsGate) {
        state.termsRequired = true
        state.dispatchState = "not-dispatched"
        state.draftRetained = true
        state.draftPresent = true
        state.turnState = "composing"
        state.busy = false
        state.generatingText = false
        state.stopControl = { visible: false, enabled: false, opacityHidden: false }
      } else {
        state.dispatchState = "dispatched"
        state.draftRetained = false
        state.draftPresent = false
        state.turnState = "generating"
        state.busy = true
        state.generatingText = true
        state.stopControl = { visible: true, enabled: true, opacityHidden: false }
      }
      return record("beginTurn", { termsGate })
    },
    setStopControl(patch) {
      state.stopControl = { ...state.stopControl, ...patch }
      return record("setStopControl", { ...state.stopControl })
    },
    setGeneratingText(value) {
      state.generatingText = value === true
      return record("setGeneratingText", { value: state.generatingText })
    },
    completeTurn({ actions = true, followUp = true } = {}) {
      state.assistantCount = state.assistantBefore + 1
      state.generatingText = false
      state.stopControl = { visible: false, enabled: false, opacityHidden: false }
      state.answerActions = actions
        ? { like: true, dislike: true, copy: true }
        : { like: true, dislike: true, copy: false }
      state.followUpComposer = followUp
      state.turnState = "between-turns"
      state.busy = false
      return record("completeTurn", { assistantCount: state.assistantCount })
    },
    failTurn({ errorCount = 1 } = {}) {
      state.errorCount = errorCount
      state.generatingText = false
      state.stopControl = { visible: false, enabled: false, opacityHidden: false }
      state.busy = false
      state.turnState = "between-turns"
      return record("failTurn", { errorCount })
    },
    setTurnState(next) {
      state.turnState = next
      state.busy = next === "generating" || next === "dispatch-pending"
      return record("setTurnState", { turnState: next })
    },
    setAssistantCounts(before, count) {
      state.assistantBefore = before
      state.assistantCount = count
      return record("setAssistantCounts", { before, count })
    },
    // Fault injection for ambiguity grading.
    setCandidateOverrides(next) {
      state.candidateOverrides = next
      return record("setCandidateOverrides")
    },
    setModeCandidateOverrides(next) {
      state.modeCandidateOverrides = next
      return record("setModeCandidateOverrides")
    }
  }
  return api
}

/**
 * Grade one simulator state. The grade is about *simulator state
 * consistency and readiness for the decision logic under test* —
 * never a model tested-tier (L0-L5) claim and never live evidence.
 *
 * - "ready-fixture": coherent Chat scope, between turns, no stop,
 *   identity provable from the surface (picker complete/in-scope or
 *   closed with a selected label; router/Auto only with a recorded
 *   explicit owner choice).
 * - "blocked": a coded stop or busy/@/Agent surface correctly
 *   refuses progress (challenge, Terms, 429, 403, login, locked,
 *   generating, side-by-side).
 * - "unproven": nothing is stopping, but identity/scope cannot be
 *   proven (picker narrowed, wrong filter, virtualized-incomplete,
 *   no selected label, unknown account).
 * - "inconsistent": the surface contradicts itself (duplicate or
 *   disagreeing controls, surplus/vanished assistant elements,
 *   selected row disagreeing with the trigger label).
 */
export function gradeArenaSimulatorState(simulator, expectations = {}) {
  const obs = simulator.switcherObservation()
  const section = SECTION_BY_ID.get(obs.section)
  const checks = []
  const add = (id, status, detail) => checks.push(freeze({ id, status, detail }))
  const stop = classifyArenaStop(obs)
  const lifecycle = evaluateArenaLifecycle(simulator.lifecycleObservation())
  const verdict = evaluateArenaSection(obs.section, obs)

  add("evidence", "pass",
    "synthetic-fixture only; liveEvidence=false; no tested-tier claim")
  if (verdict.ambiguous)
    add("scope-controls", "inconsistent", verdict.reasons.join("; "))
  else if (obs.mode === "Agent")
    add("scope-controls", "blocked",
      "Agent mode is orchestrator-chosen; no individual picker/modality scope")
  else if (!verdict.ok && !stop && !obs.composer?.sideBySideActive)
    add("scope-controls", "unproven", verdict.reasons.join("; "))
  else
    add("scope-controls", "pass", `${obs.mode}+${obs.modality} controls agree`)

  if (stop) add("stop", "blocked", `${stop.kind} (${stop.code})`)
  else add("stop", "pass", "no challenge/Terms/429/403/login/locked stop")

  if (obs.composer?.sideBySideActive)
    add("composer", obs.composer.mentionModels.length === 2 ? "blocked" : "unproven",
      `"@" side-by-side with ${obs.composer.mentionModels.length} mentioned model(s) is composer state, not a section`)
  else add("composer", "pass", "no \"@\" side-by-side state")

  if (obs.turnState !== "between-turns" || obs.busy || obs.draftPresent)
    add("turn", "blocked",
      `turnState=${obs.turnState} busy=${obs.busy} draft=${obs.draftPresent}`)
  else add("turn", "pass", "between turns, no draft")

  // Picker / identity proof.
  const picker = obs.picker
  if (section.id === "auto") {
    add("identity", simulator.snapshotState().explicitOwnerChoice
      ? "pass" : "unproven",
      "Auto is orchestrator-chosen; explicit owner choice "
        + (simulator.snapshotState().explicitOwnerChoice ? "recorded" : "not recorded"))
  } else if (!picker) {
    if (!obs.selectedLabel)
      add("identity", "unproven", "picker closed and no selected label")
    else {
      const kind = classifyArenaPickerLabel(obs.selectedLabel).kind
      const explicit = simulator.snapshotState().explicitOwnerChoice
        && simulator.snapshotState().explicitModelLabel === obs.selectedLabel
      add("identity", kind === "router" && !explicit ? "unproven" : "pass",
        kind === "router"
          ? `"${obs.selectedLabel}" is a router label; explicit exact-label owner choice ${explicit ? "recorded" : "missing"}`
          : `selected label "${obs.selectedLabel}" in ${section.name} scope`)
    }
  } else if (!picker.open) {
    add("identity", "unproven", "picker present but closed; stale rows prove nothing")
  } else if (picker.filter !== section.pickerFilter) {
    add("identity", "unproven",
      `picker filter ${picker.filter} does not prove ${section.name} scope`)
  } else if (picker.searchQuery) {
    add("identity", "unproven",
      `picker search "${picker.searchQuery}" narrows the catalogue`)
  } else if (!picker.complete) {
    add("identity", "unproven",
      `virtualized picker incomplete (${picker.rows.length}/${picker.totalCount} rows in window)`)
  } else {
    const selected = picker.rows.filter((r) => r.selected)
    const labels = picker.rows.map((r) => r.label)
    if (new Set(labels).size !== labels.length)
      add("identity", "inconsistent", "duplicate picker labels")
    else if (selected.length !== 1)
      add("identity", "unproven",
        `exactly one selected row required, observed ${selected.length}`)
    else if (obs.selectedLabel && selected[0].label !== obs.selectedLabel)
      add("identity", "inconsistent",
        "selected row disagrees with the trigger label")
    else if (selected[0].locked || selected[0].disabled)
      add("identity", "blocked", "selected picker row is locked/disabled")
    else {
      const kind = classifyArenaPickerLabel(selected[0].label).kind
      const explicit = simulator.snapshotState().explicitOwnerChoice
        && simulator.snapshotState().explicitModelLabel === selected[0].label
      add("identity", kind === "router" && !explicit ? "unproven" : "pass",
        kind === "router"
          ? `picker complete (${picker.rows.length} rows), selected "${selected[0].label}" is a router label; explicit exact-label owner choice ${explicit ? "recorded" : "missing"}`
          : `picker complete (${picker.rows.length} rows), selected "${selected[0].label}" (${kind})`)
    }
  }

  if (obs.accountState === "signed-in")
    add("account", obs.accountFingerprint ? "pass" : "unproven",
      "signed-in with opaque account fingerprint")
  else if (obs.accountState === "guest")
    add("account", "blocked", "guest state is a login stop for Arena scope")
  else add("account", "unproven", "account state unknown")

  if (lifecycle.state === "ambiguous")
    add("lifecycle", "inconsistent",
      `lifecycle ambiguous (${lifecycle.code})`)
  else if (["terms-gate", "challenge", "login", "error"].includes(lifecycle.state))
    add("lifecycle", "blocked", `lifecycle ${lifecycle.state} (${lifecycle.code})`)
  else if (["generating", "generating-unproven", "answer-landed-unstable"]
    .includes(lifecycle.state))
    add("lifecycle", "blocked", `lifecycle ${lifecycle.state}; wait, never done`)
  else add("lifecycle", "pass", `lifecycle ${lifecycle.state}`)

  if (expectations.section && expectations.section !== obs.section)
    add("expectation", "inconsistent",
      `expected section ${expectations.section}, observed ${obs.section}`)
  if (expectations.mode && expectations.mode !== obs.mode)
    add("expectation", "inconsistent",
      `expected mode ${expectations.mode}, observed ${obs.mode}`)

  const rank = { pass: 0, unproven: 1, blocked: 2, inconsistent: 3 }
  const worst = checks.reduce((acc, check) =>
    rank[check.status] > rank[acc] ? check.status : acc, "pass")
  const grade = worst === "pass" ? "ready-fixture" : worst
  return freeze({
    kind: ARENA_SIMULATOR_KIND,
    evidenceSource: ARENA_SIMULATOR_EVIDENCE_SOURCE,
    liveEvidence: false,
    testedClaim: null,
    dispatchAllowed: false,
    grade,
    mode: obs.mode, section: obs.section, modality: obs.modality,
    agentCandidate: section.agentCandidate,
    stopKind: stop?.kind ?? null, stopCode: stop?.code ?? null,
    lifecycleState: lifecycle.state,
    checks: freeze(checks),
    passed: checks.filter((c) => c.status === "pass").length,
    total: checks.length,
    blockers: freeze(checks.filter((c) => c.status !== "pass")
      .map((c) => `${c.id}: ${c.detail}`))
  })
}

/**
 * Run a named step sequence deterministically and return the trace
 * plus the final grade. Steps are [method, ...args] pairs naming
 * simulator methods; unknown steps throw instead of being skipped.
 */
export function runArenaScenario(simulator, steps) {
  if (!Array.isArray(steps))
    throw new Error("ARENA_SIMULATOR_INVALID: steps must be an array")
  for (const step of steps) {
    const [method, ...args] = step
    if (typeof simulator[method] !== "function"
      || ["driver", "grade", "snapshotState", "hostRows"].includes(method))
      throw new Error(`ARENA_SIMULATOR_INVALID: unknown scenario step ${JSON.stringify(method)}`)
    simulator[method](...args)
  }
  return freeze({ trace: simulator.trace(), grade: simulator.grade(),
    snapshot: freeze(simulator.snapshotState()) })
}
