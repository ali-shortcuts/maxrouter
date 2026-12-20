// Arena section switcher state machine (lane B).
//
// Arena chat is still UNMAPPED: no signed-in selector evidence exists
// for any section, so in production every section below is
// fail-closed and switchTo() refuses before touching a driver. This
// module is the decision logic that becomes usable only after
// signed-in evidence plus a reviewed map change supply a real driver.
// It therefore contains NO selectors, NO page access and NO send
// path: a driver implementing the abstract interface below is the
// only way in, and the synthetic fixture DOM at the bottom exists so
// the logic can be proven offline. Fixture mode can never dispatch.
//
// Sections are the five owner-facing surfaces: Text, Code,
// Side-by-Side, Search (the "Web Search" modality) and Auto. They are
// not five equivalent agent routes: only Text/Code are agent
// candidates (see sites.mjs taxonomy); Side-by-Side is a comparison
// surface whose answers are never merged, Search is an unmapped
// modality, and Auto is orchestrator-chosen. Switching section never
// by itself makes a section dispatch-eligible.
//
// Abstract driver interface (implemented later from reviewed
// signed-in evidence; observations are normalized data, never DOM):
//
//   driver.observe() -> observation | Promise<observation>
//   driver.activateSection(sectionId) -> ack | Promise<ack>
//        Clicks the one reviewed control for that section. The
//        switcher pre-proves uniqueness from the observation; a
//        driver that still sees duplicates must throw, not guess.
//   driver.scrollPicker() -> picker | Promise<picker>   (optional)
//        Advances a virtualized picker one window and returns the
//        new picker observation. Absent + virtualized = identity
//        unproven = fail closed.
//
//   observation = {
//     section,            // active section id/name, or null
//     candidates,         // [{ section, label, active, disabled, locked }]
//     turnState,          // see ARENA_TURN_STATES
//     busy, draftPresent, // booleans; a draft blocks switching
//     challenge, rateLimited, httpStatus, locked, loginRequired,
//     accountState,       // "signed-in" | "guest" | "unknown"
//     selectedLabel,      // picker trigger label, or null
//     slots,              // Side-by-Side: [{ slot, label }] or null
//     picker              // { open, virtualized, complete, totalCount,
//                         //   rows: [{ label, rowKey, selected,
//                         //            disabled, locked }] } or null
//   }
//
// Rules enforced here:
// - Transitions only between turns: any other turn state, a busy
//   surface, an unsent draft, or an unknown turn state refuses the
//   switch. An uncertain dispatched turn is never resent (there is
//   no send path at all) and blocks switching until reconciled by
//   the stall machinery.
// - Wrong-section detection: the observed active section must match
//   the expected source before activation and the target after it.
//   A third section is drift: stop, never corrective-click in a loop.
// - Locked / 429 / challenge / login are coded stops, in that
//   precedence challenge first (a 429 carrying a visible challenge
//   waits for the human). Nothing retries, rotates or bypasses.
// - Identity is scoped per section: the same visible label in Text
//   and Code is two identities (model-identity.mjs ui2 ids), a
//   MaxRouter/-max label stays an orchestrator-chosen router label,
//   Auto has no named model, and Side-by-Side identity is the pair
//   of slot labels, never a merged single label.
// - Mid-switch stalls checkpoint their phase (snapshot()/restore())
//   so resume re-verifies or re-announces without re-clicking. If
//   activation was attempted and its outcome is unknown, resume
//   refuses to click again unless the owner explicitly retries.
// - A completed switch is announced exactly once via onEvent, even
//   across a stall/resume or a throwing announcer.
import { createHash, randomUUID } from "node:crypto"
import { classifyArenaPickerLabel } from "./sites.mjs"
import { canonicalModelLabelKey, createModelIdentity, isPlaceholderModelLabel, modelScopeKey } from "./model-identity.mjs"

const digest = (text) => createHash("sha256").update(text).digest("hex")
const freeze = (value) => Object.freeze(value)

export const ARENA_SECTIONS = freeze([
  freeze({ id: "text", name: "Text", mode: "Chat", modality: "Text",
    kind: "modality", agentCandidate: true, orchestratorChosen: false }),
  freeze({ id: "code", name: "Code", mode: "Chat", modality: "Code",
    kind: "modality", agentCandidate: true, orchestratorChosen: false }),
  freeze({ id: "side-by-side", name: "Side-by-Side", mode: "Side-by-Side",
    modality: "Text", kind: "comparison-surface",
    agentCandidate: false, orchestratorChosen: false }),
  freeze({ id: "search", name: "Search", mode: "Chat", modality: "Web Search",
    kind: "modality", agentCandidate: false, orchestratorChosen: false }),
  freeze({ id: "auto", name: "Auto", mode: "Chat", modality: "Auto",
    kind: "orchestrator", agentCandidate: false, orchestratorChosen: true })
])
const SECTION_BY_ID = new Map(ARENA_SECTIONS.map((s) => [s.id, s]))
// Exact names and ids only; "Web Search" is the modality spelling of
// the Search section. "Battle" is never an alias for Side-by-Side.
const SECTION_ALIASES = new Map([
  ...ARENA_SECTIONS.flatMap((s) => [[s.id, s], [s.name, s]]),
  ["Web Search", SECTION_BY_ID.get("search")]
])
export function arenaSection(value) {
  const section = typeof value === "string" ? SECTION_ALIASES.get(value) : undefined
  if (!section)
    throw switchError("BROWSER_ARENA_SECTION_UNKNOWN",
      `section must be one of ${ARENA_SECTIONS.map((s) => s.name).join(", ")}`)
  return section
}
const trySection = (value) =>
  typeof value === "string" ? SECTION_ALIASES.get(value) ?? null : null

export const ARENA_TURN_STATES = freeze([
  "between-turns", "composing", "dispatch-pending", "generating",
  "dispatched-uncertain", "awaiting-tool-result", "unknown"
])
export const ARENA_SWITCH_PHASES = freeze([
  "idle", "requested", "source-verified", "activating",
  "target-verifying", "announcing", "completed", "stalled",
  "failed", "drifted"
])
export const ARENA_SWITCH_CODES = freeze([
  "BROWSER_ARENA_SECTION_UNKNOWN", "BROWSER_ARENA_SECTION_UNMAPPED",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
  "BROWSER_ARENA_SWITCH_UNCERTAIN", "BROWSER_ARENA_SWITCH_CONFLICT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_OBSERVATION_INVALID", "BROWSER_ARENA_DRIVER_INVALID",
  "BROWSER_ARENA_SNAPSHOT_INVALID", "BROWSER_CAPTCHA_REQUIRED",
  "BROWSER_RATE_LIMITED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_ACCESS_DENIED", "BROWSER_SITE_ERROR"
])

export function switchError(code, detail, extra = {}) {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    // A switch failure never retries, resends or fails over by itself.
    automaticRetry: { value: false, configurable: true },
    resumable: { value: extra.resumable ?? true, configurable: true },
    ...(extra.snapshot ? { snapshot: { value: extra.snapshot, configurable: true } } : {}),
    ...(extra.stopKind ? { stopKind: { value: extra.stopKind, configurable: true } } : {})
  })
  return error
}

// ---- observation validation ------------------------------------------
// Strict shape: a driver observation is evidence, and unknown or
// mistyped fields are a mapping bug that must fail closed, not be
// silently dropped. Bounds keep a hostile/broken page from flooding
// the decision logic.
const OBSERVATION_KEYS = new Set([
  "section", "candidates", "turnState", "busy", "draftPresent",
  "challenge", "rateLimited", "httpStatus", "locked", "loginRequired",
  "accountState", "selectedLabel", "slots", "picker"
])
const CANDIDATE_KEYS = new Set(["section", "label", "active", "disabled", "locked"])
const ROW_KEYS = new Set(["label", "rowKey", "selected", "disabled", "locked"])
const PICKER_KEYS = new Set(["open", "virtualized", "complete", "totalCount", "rows"])
const SLOT_KEYS = new Set(["slot", "label"])
const ACCOUNT_STATES = new Set(["signed-in", "guest", "unknown"])
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v)
const invalidObs = (detail) => switchError("BROWSER_ARENA_OBSERVATION_INVALID", detail)
function exactKeys(object, allowed, label) {
  for (const key of Object.keys(object))
    if (!allowed.has(key)) throw invalidObs(`${label} has unknown field ${key}`)
}
function boolField(object, name, label) {
  const value = object[name]
  if (value === undefined) return false
  if (typeof value !== "boolean") throw invalidObs(`${label}.${name} must be boolean`)
  return value
}
function labelField(value, label, { nullable = true } = {}) {
  if (value === undefined || value === null) {
    if (nullable) return null
    throw invalidObs(`${label} is required`)
  }
  if (typeof value !== "string" || !value.trim() || value.trim().length > 256
      || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value))
    throw invalidObs(`${label} must be a bounded non-empty label without control or bidi-spoof characters`)
  return value.trim()
}

export function validateArenaObservation(raw) {
  if (!isObject(raw)) throw invalidObs("observation must be an object")
  exactKeys(raw, OBSERVATION_KEYS, "observation")
  const section = raw.section === undefined || raw.section === null
    ? null : trySection(raw.section)
  if (raw.section !== undefined && raw.section !== null && !section)
    throw invalidObs("observation.section is not a known Arena section")
  if (!Array.isArray(raw.candidates) || raw.candidates.length > 32)
    throw invalidObs("observation.candidates must be a bounded array")
  const candidates = raw.candidates.map((candidate, index) => {
    if (!isObject(candidate)) throw invalidObs(`candidates[${index}] must be an object`)
    exactKeys(candidate, CANDIDATE_KEYS, `candidates[${index}]`)
    const target = trySection(candidate.section)
    if (!target) throw invalidObs(`candidates[${index}].section is unknown`)
    return freeze({
      section: target.id,
      label: labelField(candidate.label, `candidates[${index}].label`, { nullable: false }),
      active: boolField(candidate, "active", `candidates[${index}]`),
      disabled: boolField(candidate, "disabled", `candidates[${index}]`),
      locked: boolField(candidate, "locked", `candidates[${index}]`)
    })
  })
  const turnState = raw.turnState === undefined ? "unknown" : raw.turnState
  if (!ARENA_TURN_STATES.includes(turnState))
    throw invalidObs("observation.turnState is unknown")
  const accountState = raw.accountState === undefined ? "unknown" : raw.accountState
  if (!ACCOUNT_STATES.has(accountState))
    throw invalidObs("observation.accountState is unknown")
  const httpStatus = raw.httpStatus === undefined ? null : raw.httpStatus
  if (httpStatus !== null
    && (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599))
    throw invalidObs("observation.httpStatus must be an HTTP status or null")
  let slots = null
  if (raw.slots !== undefined && raw.slots !== null) {
    if (!Array.isArray(raw.slots) || raw.slots.length > 4)
      throw invalidObs("observation.slots must be a bounded array or null")
    slots = freeze(raw.slots.map((slot, index) => {
      if (!isObject(slot)) throw invalidObs(`slots[${index}] must be an object`)
      exactKeys(slot, SLOT_KEYS, `slots[${index}]`)
      if (!["slot-a", "slot-b"].includes(slot.slot))
        throw invalidObs(`slots[${index}].slot must be slot-a or slot-b`)
      return freeze({ slot: slot.slot,
        label: labelField(slot.label, `slots[${index}].label`, { nullable: false }) })
    }))
  }
  let picker = null
  if (raw.picker !== undefined && raw.picker !== null) {
    picker = validateArenaPicker(raw.picker)
  }
  return freeze({
    section: section?.id ?? null,
    candidates: freeze(candidates),
    turnState, accountState, httpStatus,
    busy: boolField(raw, "busy", "observation"),
    draftPresent: boolField(raw, "draftPresent", "observation"),
    challenge: boolField(raw, "challenge", "observation"),
    rateLimited: boolField(raw, "rateLimited", "observation"),
    locked: boolField(raw, "locked", "observation"),
    loginRequired: boolField(raw, "loginRequired", "observation"),
    selectedLabel: labelField(raw.selectedLabel, "observation.selectedLabel"),
    slots, picker
  })
}

export function validateArenaPicker(raw) {
  if (!isObject(raw)) throw invalidObs("picker must be an object or null")
  exactKeys(raw, PICKER_KEYS, "picker")
  if (!Array.isArray(raw.rows) || raw.rows.length > 512)
    throw invalidObs("picker.rows must be a bounded array")
  const totalCount = raw.totalCount === undefined ? null : raw.totalCount
  if (totalCount !== null && (!Number.isInteger(totalCount) || totalCount < 0))
    throw invalidObs("picker.totalCount must be a non-negative integer or null")
  const virtualized = boolField(raw, "virtualized", "picker")
  return freeze({
    open: boolField(raw, "open", "picker"),
    virtualized,
    // A non-virtualized menu read is the whole menu unless the
    // driver explicitly reports it incomplete; a virtualized
    // window is complete only when the driver proves it.
    complete: raw.complete === undefined ? !virtualized
      : boolField(raw, "complete", "picker"),
    totalCount,
    rows: freeze(raw.rows.map((row, index) => {
      if (!isObject(row)) throw invalidObs(`picker.rows[${index}] must be an object`)
      exactKeys(row, ROW_KEYS, `picker.rows[${index}]`)
      const rowKey = row.rowKey === undefined ? null : row.rowKey
      if (rowKey !== null && (typeof rowKey !== "string" || !rowKey
        || rowKey.length > 128))
        throw invalidObs(`picker.rows[${index}].rowKey must be a bounded string`)
      return freeze({
        label: labelField(row.label, `picker.rows[${index}].label`, { nullable: false }),
        rowKey,
        selected: boolField(row, "selected", `picker.rows[${index}]`),
        disabled: boolField(row, "disabled", `picker.rows[${index}]`),
        locked: boolField(row, "locked", `picker.rows[${index}]`)
      })
    }))
  })
}

// Coded stops, challenge first: a 429/403 carrying a visible
// challenge is human-actionable; a bare 429 is a pacing stop; locked
// and login never get clicked through. Returns null when clear.
export function classifyArenaStop(observation) {
  const obs = observation?.candidates ? observation
    : validateArenaObservation(observation)
  if (obs.challenge)
    return freeze({ kind: "challenge", code: "BROWSER_CAPTCHA_REQUIRED",
      action: "solve-in-browser" })
  if (obs.rateLimited || obs.httpStatus === 429)
    return freeze({ kind: "rate-limited", code: "BROWSER_RATE_LIMITED",
      action: "stop" })
  if (obs.loginRequired || obs.accountState === "guest"
      || obs.httpStatus === 401)
    return freeze({ kind: "login-required", code: "BROWSER_LOGIN_REQUIRED",
      action: "manual-relogin" })
  if (obs.httpStatus === 403)
    return freeze({ kind: "access-denied", code: "BROWSER_ACCESS_DENIED",
      action: "stop" })
  if (obs.httpStatus !== null && obs.httpStatus >= 400)
    return freeze({ kind: "site-error", code: "BROWSER_SITE_ERROR",
      action: "stop" })
  if (obs.locked)
    return freeze({ kind: "locked", code: "BROWSER_ARENA_SECTION_LOCKED",
      action: "stop" })
  return null
}

// Wrong-section detection as a pure verdict. `ok` requires the
// observed active section to be exactly the expected one, proven by
// exactly one active candidate agreeing with it, with no stop
// present. Duplicate active candidates or duplicate controls for the
// expected section are ambiguity, never a coin flip.
export function evaluateArenaSection(expectedValue, rawObservation) {
  const expected = arenaSection(expectedValue)
  const obs = validateArenaObservation(rawObservation)
  const reasons = []
  const stop = classifyArenaStop(obs)
  if (stop) reasons.push(`stop:${stop.kind}`)
  const active = obs.candidates.filter((c) => c.active)
  if (active.length > 1) reasons.push("multiple active section controls")
  if (active.length === 0)
    reasons.push("no active section control proves the observed section")
  if (active.length === 1 && obs.section && active[0].section !== obs.section)
    reasons.push("active control disagrees with observed section")
  if (active.length === 1 && active[0].locked)
    reasons.push("active section control is locked")
  if (!obs.section) reasons.push("active section unproven")
  else if (obs.section !== expected.id)
    reasons.push(`wrong section: observed ${obs.section}, expected ${expected.id}`)
  // Duplicate controls anywhere in the section menu are layout
  // drift, and a control whose visible label names a different
  // section contradicts its claimed section: both are ambiguity,
  // never a coin flip.
  const perSection = new Map()
  for (const candidate of obs.candidates) {
    perSection.set(candidate.section,
      (perSection.get(candidate.section) ?? 0) + 1)
    const labelled = trySection(candidate.label)
      ?? ARENA_SECTIONS.find((section) =>
        canonicalModelLabelKey(section.name)
          === canonicalModelLabelKey(candidate.label)) ?? null
    if (labelled && labelled.id !== candidate.section)
      reasons.push(`duplicate or mislabelled control: label `
        + `${JSON.stringify(candidate.label)} names ${labelled.id}, `
        + `not ${candidate.section}`)
  }
  for (const [sectionId, count] of perSection)
    if (count > 1)
      reasons.push(`duplicate controls for section ${sectionId}`)
  return freeze({
    ok: reasons.length === 0,
    expected: expected.id,
    observed: obs.section,
    wrongSection: !!obs.section && obs.section !== expected.id,
    ambiguous: reasons.some((r) => r.includes("multiple") || r.includes("duplicate")),
    stop, reasons: freeze(reasons), observation: obs
  })
}

// ---- identity scoping -------------------------------------------------
// One identity per (section, account state, visible label). The ui2
// model identity already scopes by mode/modality; account state is
// folded into scopeKey so a guest observation can never alias a
// signed-in one. Labels stay in memory only; snapshots carry hashes.
function cleanIdentityLabel(value, { nullable = false } = {}) {
  let clean
  try { clean = labelField(value, "identity.label", { nullable }) }
  catch {
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "selected model label is malformed; attribution unproven")
  }
  if (clean !== null && isPlaceholderModelLabel(clean))
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "selected model attribution is a placeholder, not a picker label")
  return clean
}
export function arenaSectionIdentity(sectionValue, {
  label = null, slots = null, accountState = "unknown"
} = {}) {
  const section = arenaSection(sectionValue)
  if (!ACCOUNT_STATES.has(accountState))
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "accountState must be signed-in, guest or unknown")
  const base = {
    section: section.id, sectionName: section.name, mode: section.mode,
    modality: section.modality, accountState,
    agentCandidate: section.agentCandidate,
    backendModelClaim: false
  }
  if (section.id === "auto") {
    // Orchestrator-chosen: a visible label, if any, is never a named
    // backend model and never becomes a model identity.
    return freeze({ ...base, kind: "orchestrator", orchestratorChosen: true,
      label: label ? cleanIdentityLabel(label) : null,
      modelIdentityId: null, slots: null,
      scopeKey: `arena-scope-${digest(JSON.stringify(
        ["arena", section.id, accountState, "orchestrator"])).slice(0, 32)}` })
  }
  if (section.id === "side-by-side") {
    if (!Array.isArray(slots) || slots.length !== 2
      || new Set(slots.map((s) => s?.slot)).size !== 2
      || slots.some((s) => !["slot-a", "slot-b"].includes(s?.slot)))
      throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
        "Side-by-Side identity requires exactly slot-a and slot-b labels; a single or merged label is never an identity")
    const slotIdentities = freeze([...slots]
      .sort((a, b) => a.slot.localeCompare(b.slot))
      .map((slot) => {
        const slotLabel = cleanIdentityLabel(slot.label)
        const classified = classifyArenaPickerLabel(slotLabel)
        const identity = createModelIdentity({ site: "arena",
          mode: section.mode, modality: section.modality,
          provider: slot.slot, value: slotLabel, name: slotLabel })
        return freeze({ slot: slot.slot, label: slotLabel,
          kind: classified.kind, orchestratorChosen: classified.orchestratorChosen,
          modelIdentityId: identity.id })
      }))
    return freeze({ ...base, kind: "side-by-side", orchestratorChosen: false,
      label: null, modelIdentityId: null, slots: slotIdentities,
      scopeKey: `arena-scope-${digest(JSON.stringify(
        ["arena", section.id, accountState,
          slotIdentities.map((s) => s.modelIdentityId)])).slice(0, 32)}` })
  }
  const cleanLabel = cleanIdentityLabel(label)
  const classified = classifyArenaPickerLabel(cleanLabel)
  const identity = createModelIdentity({ site: "arena", mode: section.mode,
    modality: section.modality, provider: "", value: cleanLabel,
    name: cleanLabel })
  return freeze({ ...base, kind: classified.kind,
    orchestratorChosen: classified.orchestratorChosen,
    label: cleanLabel, modelIdentityId: identity.id, slots: null,
    catalogueScopeKey: modelScopeKey({ site: "arena", mode: section.mode,
      modality: section.modality, provider: "" }),
    scopeKey: `arena-scope-${digest(JSON.stringify(
      ["arena", section.id, accountState, identity.id])).slice(0, 32)}` })
}

// Picker identity proof. Duplicate visible labels are ambiguous even
// when only one is selected: a label that names two rows names
// neither. A virtualized picker that has not been collected to
// completeness proves nothing about the selected row.
export function resolveArenaPickerIdentity(sectionValue, rawPicker, {
  selectedLabel = null, accountState = "unknown"
} = {}) {
  const section = arenaSection(sectionValue)
  if (section.id === "auto" || section.id === "side-by-side")
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      `${section.name} identity does not come from a single picker`)
  const picker = validateArenaPicker(rawPicker)
  if (!picker.open)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "picker is not open; stale rows prove no selected identity")
  if (!picker.complete)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "picker not collected to completeness; selected identity unproven")
  if (picker.totalCount !== null && picker.rows.length !== picker.totalCount)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "picker rows do not match the proven total; identity unproven")
  if (picker.rows.some((row) => isPlaceholderModelLabel(row.label)))
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "picker carries placeholder rows; catalogue evidence is malformed")
  const byLabel = new Map(), byKey = new Map()
  for (const row of picker.rows) {
    const key = canonicalModelLabelKey(row.label)
    if (byLabel.has(key))
      throw switchError("BROWSER_ARENA_SECTION_AMBIGUOUS",
        `duplicate picker label ${JSON.stringify(row.label)}; identity ambiguous`)
    byLabel.set(key, row)
    if (row.rowKey !== null) {
      if (byKey.has(row.rowKey))
        throw switchError("BROWSER_ARENA_SECTION_AMBIGUOUS",
          "duplicate picker row key; identity ambiguous")
      byKey.set(row.rowKey, row)
    }
  }
  const selected = picker.rows.filter((row) => row.selected)
  if (selected.length !== 1)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      `exactly one selected picker row is required, observed ${selected.length}`)
  const row = selected[0]
  if (selectedLabel !== null && labelField(selectedLabel, "selectedLabel") !== row.label)
    throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
      "picker trigger label disagrees with the selected row")
  if (row.locked || row.disabled)
    throw switchError("BROWSER_ARENA_SECTION_LOCKED",
      "the selected picker row is locked or disabled", { stopKind: "locked" })
  return arenaSectionIdentity(section.id, { label: row.label, accountState })
}

// Collect a virtualized picker through the driver's scroll windows.
// Rows dedupe by rowKey when present; the same label under two keys,
// or one key changing label/state, is drift/ambiguity. Collection is
// bounded and a repeated window without completeness fails closed
// instead of scrolling forever.
export async function collectArenaPicker(driver, initialPicker, {
  maxWindows = 16
} = {}) {
  let picker = validateArenaPicker(initialPicker)
  if (!picker.open)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "picker is not open; stale rows prove no selected identity")
  if (!picker.virtualized || picker.complete) return picker
  if (!driver || typeof driver.scrollPicker !== "function")
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "virtualized picker but the driver cannot scroll it; identity unproven")
  const bound = Number.isFinite(maxWindows)
    ? Math.min(Math.max(1, Math.floor(maxWindows)), 64) : 1
  const byKey = new Map(), byLabel = new Map(), seenWindows = new Set()
  let provenTotal = picker.totalCount
  const absorb = (window) => {
    if (!window.open)
      throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
        "picker closed during collection; identity unproven")
    if (!window.virtualized)
      throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
        "picker stopped reporting virtualization during collection")
    if (window.totalCount !== null) {
      if (provenTotal !== null && window.totalCount !== provenTotal)
        throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
          "picker total changed during collection; catalogue scope drifted")
      provenTotal = window.totalCount
    }
    const signature = digest(JSON.stringify(window.rows.map(
      (r) => [r.rowKey, r.label, r.selected, r.disabled, r.locked])))
    if (seenWindows.has(signature)) return false
    seenWindows.add(signature)
    const windowKeys = new Set(), windowLabels = new Set()
    for (const row of window.rows) {
      if (isPlaceholderModelLabel(row.label))
        throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
          "picker carries placeholder rows; catalogue evidence is malformed")
      const key = row.rowKey ?? `label:${canonicalModelLabelKey(row.label)}`
      const labelKey = canonicalModelLabelKey(row.label)
      if (windowKeys.has(key) || windowLabels.has(labelKey))
        throw switchError("BROWSER_ARENA_SECTION_AMBIGUOUS",
          `duplicate picker label ${JSON.stringify(row.label)} within one window`)
      windowKeys.add(key); windowLabels.add(labelKey)
      const prior = byKey.get(key)
      if (prior && JSON.stringify(prior) !== JSON.stringify(row))
        throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
          "a picker row changed identity or state between windows")
      const labelOwner = byLabel.get(labelKey)
      if (labelOwner && labelOwner !== key)
        throw switchError("BROWSER_ARENA_SECTION_AMBIGUOUS",
          `duplicate picker label ${JSON.stringify(row.label)} across windows`)
      byKey.set(key, row); byLabel.set(labelKey, key)
    }
    if (provenTotal !== null && byKey.size > provenTotal)
      throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
        "picker rows exceed the proven total; catalogue scope drifted")
    return true
  }
  absorb(picker)
  for (let window = 0; window < bound; window++) {
    if (provenTotal !== null && byKey.size >= provenTotal) break
    const next = await driver.scrollPicker()
    if (next === null || next === undefined) break
    picker = validateArenaPicker(next)
    const fresh = absorb(picker)
    if (picker.complete) break
    if (!fresh) break
  }
  const rows = [...byKey.values()]
  const complete = picker.complete
    || (provenTotal !== null && rows.length === provenTotal)
  if (!complete || (provenTotal !== null && rows.length !== provenTotal))
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "virtualized picker could not be collected to completeness within the window bound")
  return freeze({ open: true, virtualized: true, complete: true,
    totalCount: provenTotal ?? rows.length, rows: freeze(rows) })
}

// ---- switcher ---------------------------------------------------------
const SNAPSHOT_KEYS = new Set([
  "version", "kind", "switchId", "phase", "from", "to", "turnSequence",
  "dispatchState", "activationAttempted", "announced", "stopKind",
  "accountState", "identityScopeHash", "fixture", "updatedAt",
  "checkpointPhase", "integrity"
])
const DISPATCH_STATES = new Set(["not-dispatched", "dispatched", "uncertain"])
const STOP_KINDS = new Set(["challenge", "rate-limited", "locked",
  "login-required", "identity-unproven", "announce-failed", "unknown",
  "access-denied", "site-error"])
const CHECKPOINT_PHASE_BY_STOP = {
  challenge: "paused-challenge", "login-required": "paused-login"
}

export class ArenaSectionSwitcher {
  #driver; #mapped; #fixture; #onEvent; #clock; #idgen; #maxVerifyReads
  #phase = "idle"; #current = null; #pending = null; #lastIdentity = null
  #inFlight = false; #verified = false

  // sections: { [sectionId]: { mapped, evidenceSource } }. A section
  // is switchable only when mapped with signed-in owner-machine
  // evidence, or with synthetic-fixture evidence in explicit fixture
  // mode. Anything else is unmapped and fails closed; fixture mode
  // can never dispatch even for Text/Code.
  constructor({ driver, sections = {}, fixture = false, onEvent = null,
    clock = Date.now, idgen = randomUUID, maxVerifyReads = 3 } = {}) {
    if (!driver || typeof driver.observe !== "function"
      || typeof driver.activateSection !== "function")
      throw switchError("BROWSER_ARENA_DRIVER_INVALID",
        "driver must implement observe() and activateSection(sectionId); no selector fallback exists")
    if (onEvent !== null && typeof onEvent !== "function")
      throw switchError("BROWSER_ARENA_DRIVER_INVALID", "onEvent must be a function")
    if (typeof clock !== "function" || typeof idgen !== "function"
        || !Number.isFinite(maxVerifyReads))
      throw switchError("BROWSER_ARENA_DRIVER_INVALID",
        "clock and idgen must be functions and maxVerifyReads finite")
    if (!isObject(sections))
      throw switchError("BROWSER_ARENA_DRIVER_INVALID",
        "sections evidence must be an object keyed by section")
    this.#driver = driver
    this.#fixture = fixture === true
    this.#onEvent = onEvent
    this.#clock = clock
    this.#idgen = idgen
    this.#maxVerifyReads = Math.min(Math.max(1, Math.floor(maxVerifyReads)), 10)
    const knownKeys = new Set(ARENA_SECTIONS.flatMap(
      (section) => [section.id, section.name]))
    for (const key of Object.keys(sections))
      if (!knownKeys.has(key))
        throw switchError("BROWSER_ARENA_DRIVER_INVALID",
          `unknown Arena section evidence key ${JSON.stringify(key)}`)
    this.#mapped = new Map(ARENA_SECTIONS.map((section) => {
      const byId = sections[section.id], byName = sections[section.name]
      // Dual spellings must agree exactly; neither silently wins.
      if (byId !== undefined && byName !== undefined
          && JSON.stringify(byId) !== JSON.stringify(byName))
        throw switchError("BROWSER_ARENA_DRIVER_INVALID",
          `conflicting section evidence for ${section.id}`)
      const config = byId ?? byName ?? null
      if (config !== null && (!isObject(config)
          || Object.keys(config).some((key) =>
            !["mapped", "evidenceSource"].includes(key))
          || (config.mapped !== undefined
            && typeof config.mapped !== "boolean")
          || (config.evidenceSource !== undefined
            && typeof config.evidenceSource !== "string")))
        throw switchError("BROWSER_ARENA_DRIVER_INVALID",
          `section evidence for ${section.id} is malformed`)
      const evidenceOk = config?.evidenceSource === "signed-in-owner-machine"
        || (this.#fixture && config?.evidenceSource === "synthetic-fixture")
      return [section.id, config?.mapped === true && evidenceOk]
    }))
  }

  get phase() { return this.#phase }
  get currentSection() { return this.#current }
  get fixture() { return this.#fixture }
  isMapped(sectionValue) { return this.#mapped.get(arenaSection(sectionValue).id) }
  // Dispatch eligibility is narrower than switchability: mapped,
  // non-fixture, agent candidate, currently verified in that section.
  dispatchEligible(sectionValue) {
    const section = arenaSection(sectionValue)
    return !this.#fixture && section.agentCandidate
      && this.#mapped.get(section.id) && this.#current === section.id
      && this.#phase === "completed" && this.#verified
  }

  snapshot() {
    const pending = this.#pending
    const body = {
      version: 1, kind: "arena-section-switch",
      switchId: pending?.switchId ?? null,
      phase: this.#phase,
      from: pending?.from ?? this.#current,
      to: pending?.to ?? this.#current,
      turnSequence: pending?.turnSequence ?? null,
      dispatchState: pending?.dispatchState ?? "not-dispatched",
      activationAttempted: pending?.activationAttempted ?? false,
      announced: pending?.announced ?? false,
      stopKind: pending?.stopKind ?? null,
      accountState: pending?.accountState ?? null,
      identityScopeHash: this.#lastIdentity
        ? digest(this.#lastIdentity.scopeKey) : null,
      fixture: this.#fixture,
      updatedAt: this.#clock(),
      // Mapping onto checkpoint.mjs phases for the integrating lane:
      // the checkpoint schema has no Arena-switch field yet, so this
      // snapshot rides alongside it, never inside it unreviewed.
      checkpointPhase: this.#checkpointPhase()
    }
    return freeze({ ...body,
      integrity: digest(JSON.stringify(body)) })
  }
  #checkpointPhase() {
    if (this.#pending?.dispatchState === "uncertain")
      return "dispatched-uncertain"
    if (this.#phase === "stalled")
      return CHECKPOINT_PHASE_BY_STOP[this.#pending?.stopKind]
        ?? "failed-resumable"
    if (this.#phase === "failed" || this.#phase === "drifted")
      return "failed-resumable"
    return "ready"
  }

  static restore(snapshot, deps = {}) {
    const bad = (detail) => switchError("BROWSER_ARENA_SNAPSHOT_INVALID", detail)
    if (!isObject(snapshot)) throw bad("snapshot must be an object")
    for (const key of Object.keys(snapshot))
      if (!SNAPSHOT_KEYS.has(key)) throw bad(`snapshot has unknown field ${key}`)
    const { integrity, ...body } = snapshot
    if (typeof integrity !== "string"
      || digest(JSON.stringify(body)) !== integrity)
      throw bad("snapshot integrity mismatch; never silently repaired")
    if (body.version !== 1 || body.kind !== "arena-section-switch")
      throw bad("unsupported snapshot version or kind")
    if (!ARENA_SWITCH_PHASES.includes(body.phase)) throw bad("unknown phase")
    if (body.fixture !== (deps.fixture === true))
      throw bad("fixture snapshots never restore into production, or vice versa")
    if (body.from !== null && !SECTION_BY_ID.has(body.from))
      throw bad("from must be a canonical section id or null")
    if (body.to !== null && !SECTION_BY_ID.has(body.to))
      throw bad("to must be a canonical section id or null")
    if (body.switchId !== null && (typeof body.switchId !== "string"
        || !body.switchId || body.switchId.length > 128))
      throw bad("switchId must be a bounded string or null")
    if (!Number.isFinite(body.updatedAt) || body.updatedAt < 0)
      throw bad("updatedAt must be a finite timestamp")
    if (typeof body.fixture !== "boolean") throw bad("fixture must be boolean")
    if (body.turnSequence !== null
      && (!Number.isInteger(body.turnSequence) || body.turnSequence < 0))
      throw bad("turnSequence must be a non-negative integer or null")
    if (!DISPATCH_STATES.has(body.dispatchState)) throw bad("unknown dispatchState")
    if (body.stopKind !== null && !STOP_KINDS.has(body.stopKind))
      throw bad("unknown stopKind")
    if (body.accountState !== null && !ACCOUNT_STATES.has(body.accountState))
      throw bad("unknown accountState")
    if (body.identityScopeHash !== null
      && !/^[a-f0-9]{64}$/.test(body.identityScopeHash ?? ""))
      throw bad("identityScopeHash must be a SHA-256 hash or null")
    for (const flag of ["activationAttempted", "announced"])
      if (typeof body[flag] !== "boolean") throw bad(`${flag} must be boolean`)
    const derivedCheckpoint = body.dispatchState === "uncertain"
      ? "dispatched-uncertain"
      : body.phase === "stalled"
        ? CHECKPOINT_PHASE_BY_STOP[body.stopKind] ?? "failed-resumable"
        : ["failed", "drifted"].includes(body.phase)
          ? "failed-resumable" : "ready"
    if (body.checkpointPhase !== derivedCheckpoint)
      throw bad("checkpointPhase disagrees with the snapshot phase")
    if (body.announced && !body.activationAttempted)
      throw bad("a switch cannot be announced before activation")
    if (body.activationAttempted && body.from !== null
        && body.from === body.to)
      throw bad("an already-there verification never activates a control")
    if (body.phase === "idle" && (body.switchId !== null
        || body.turnSequence !== null || body.activationAttempted
        || body.announced || body.stopKind !== null
        || body.dispatchState !== "not-dispatched" || body.from !== body.to))
      throw bad("an idle snapshot carries no switch identity")
    if (body.phase === "completed" && (!body.switchId || !body.from
        || !body.to || body.stopKind !== null
        || body.dispatchState !== "not-dispatched"
        || (body.from === body.to
          ? body.activationAttempted || body.announced
          : !body.activationAttempted || !body.announced)))
      throw bad("a completed snapshot must be an announced switch or an unannounced already-there verification")
    if (["requested", "source-verified", "activating",
        "target-verifying", "announcing"].includes(body.phase)
        && (!body.switchId || !body.from || !body.to
          || body.from === body.to))
      throw bad("a mid-switch snapshot needs switchId and distinct from/to")
    if (["requested", "source-verified"].includes(body.phase)
        && (body.activationAttempted || body.announced))
      throw bad("a pre-activation snapshot cannot claim activation or announcement")
    if (["activating", "target-verifying", "announcing"].includes(body.phase)
        && !body.activationAttempted)
      throw bad("a post-activation snapshot must record the attempt")
    if (["activating", "target-verifying"].includes(body.phase)
        && body.announced)
      throw bad("announcement happens only in the announcing phase")
    const switcher = new ArenaSectionSwitcher(deps)
    switcher.#phase = body.phase
    switcher.#current = body.phase === "completed" ? body.to : body.from
    // A restored snapshot proves nothing about the live page: the
    // section may have drifted while the process was down, so
    // dispatch eligibility stays off until resume/guard re-verifies.
    switcher.#verified = false
    if (body.phase !== "idle") {
      switcher.#pending = {
        switchId: body.switchId, from: body.from, to: body.to,
        turnSequence: body.turnSequence,
        dispatchState: body.dispatchState,
        activationAttempted: body.activationAttempted,
        announced: body.announced, stopKind: body.stopKind,
        accountState: body.accountState
      }
    }
    return switcher
  }

  async #observe() {
    let raw
    try { raw = await this.#driver.observe() }
    catch (error) { throw this.#driverFailure(error) }
    return validateArenaObservation(raw)
  }
  // A coded driver failure keeps its code; raw page text never rides
  // through. Unknown failures become a precise uncertain stop.
  #driverFailure(error) {
    const head = typeof error?.message === "string"
      ? error.message.match(/^([A-Z][A-Z0-9_]{2,63})(?::|\s|$)/) : null
    const code = head && ARENA_SWITCH_CODES.includes(head[1])
      ? head[1] : "BROWSER_ARENA_SWITCH_UNCERTAIN"
    const stopKind = code === "BROWSER_CAPTCHA_REQUIRED" ? "challenge"
      : code === "BROWSER_RATE_LIMITED" ? "rate-limited"
      : code === "BROWSER_LOGIN_REQUIRED" ? "login-required"
      : code === "BROWSER_ARENA_SECTION_LOCKED" ? "locked"
      : code === "BROWSER_ACCESS_DENIED" ? "access-denied"
      : code === "BROWSER_SITE_ERROR" ? "site-error" : "unknown"
    return switchError(code,
      "the section driver stopped; nothing was resent or retried",
      { stopKind, snapshot: this.snapshot() })
  }
  #emit(event) { this.#onEvent?.(freeze({ ...event, at: this.#clock(),
    fixture: this.#fixture })) }
  #stall(stopKind, code, detail) {
    this.#phase = "stalled"
    this.#verified = false
    if (this.#pending) this.#pending.stopKind = stopKind
    const snapshot = this.snapshot()
    this.#emit({ type: "arena-section-switch-stalled",
      switchId: this.#pending?.switchId ?? null,
      from: this.#pending?.from ?? null, to: this.#pending?.to ?? null,
      stopKind, code })
    throw switchError(code, detail, { stopKind, snapshot })
  }
  #requireMapped(section) {
    if (!this.#mapped.get(section.id))
      throw switchError("BROWSER_ARENA_SECTION_UNMAPPED",
        `${section.name} has no reviewed signed-in map; failing closed without guessed selectors`,
        { snapshot: this.snapshot() })
  }
  #requireBetweenTurns(obs) {
    if (obs.turnState === "dispatched-uncertain") {
      if (this.#pending) this.#pending.dispatchState = "uncertain"
      throw switchError("BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
        "an uncertain dispatched turn blocks switching and is never resent; reconcile it from evidence first",
        { snapshot: this.snapshot() })
    }
    if (obs.turnState !== "between-turns" || obs.busy || obs.draftPresent)
      throw switchError("BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
        `section transitions happen only between turns (observed ${obs.turnState}`
        + `${obs.busy ? ", busy" : ""}${obs.draftPresent ? ", unsent draft present" : ""})`,
        { snapshot: this.snapshot() })
  }
  #stopIfPresent(obs) {
    const stop = classifyArenaStop(obs)
    if (stop) this.#stall(stop.kind, stop.code,
      `section switch stopped: ${stop.kind}; owner action ${stop.action}, no automatic retry`)
  }

  // One operation at a time: a concurrent switch/resume/assert/
  // guard would observe and mutate the same pending state mid-flight
  // and corrupt the checkpoint (a second same-target call used to
  // stall the switch the first call then completed).
  async #exclusive(operation) {
    if (this.#inFlight)
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "another Arena section operation is already in flight; nothing was clicked or dispatched",
        { snapshot: this.snapshot() })
    this.#inFlight = true
    try { return await operation() }
    finally { this.#inFlight = false }
  }

  // Read-only current-section proof for callers (wrong-section and
  // drift detection without switching). Never activates anything.
  async assertSection(expectedValue) {
    return this.#exclusive(() => this.#assertSection(expectedValue))
  }
  async #assertSection(expectedValue) {
    this.#verified = false
    const expected = arenaSection(expectedValue)
    this.#requireMapped(expected)
    const obs = await this.#observe()
    const verdict = evaluateArenaSection(expected.id, obs)
    if (!verdict.ok) {
      if (verdict.stop) this.#stall(verdict.stop.kind, verdict.stop.code,
        `section assertion stopped: ${verdict.stop.kind}`)
      if (verdict.wrongSection && this.#current === expected.id) {
        this.#phase = "drifted"
        this.#verified = false
        throw switchError("BROWSER_ARENA_SECTION_DRIFT",
          `section drifted from ${expected.id} to ${verdict.observed}; dispatch blocked, no corrective click attempted`,
          { snapshot: this.snapshot() })
      }
      throw switchError(verdict.ambiguous
        ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
        verdict.reasons.join("; "), { snapshot: this.snapshot() })
    }
    this.#current = expected.id
    return verdict
  }

  // Pre-dispatch guard: section, mapping, stops, between-turns and
  // identity must all hold for THIS section. Returns the scoped
  // identity; throws coded otherwise. This never sends anything.
  async guardDispatch(expectedValue) {
    return this.#exclusive(() => this.#guardDispatch(expectedValue))
  }
  async #guardDispatch(expectedValue) {
    this.#verified = false
    const expected = arenaSection(expectedValue)
    this.#requireMapped(expected)
    if (this.#fixture || !expected.agentCandidate)
      throw switchError("BROWSER_ARENA_SECTION_UNMAPPED",
        `${expected.name} is not dispatch-eligible${this.#fixture ? " in fixture mode" : ""}; switching there never enables dispatch`,
        { snapshot: this.snapshot() })
    const obs = await this.#observe()
    this.#stopIfPresent(obs)
    const verdict = evaluateArenaSection(expected.id, obs)
    if (!verdict.ok)
      throw switchError(verdict.ambiguous
        ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
        verdict.reasons.join("; "), { snapshot: this.snapshot() })
    this.#requireBetweenTurns(obs)
    const identity = await this.#identityFromObservation(expected, obs)
    this.#current = expected.id
    this.#lastIdentity = identity
    this.#verified = true
    return freeze({ section: expected.id, identity, dispatchEligible: true })
  }

  async #identityFromObservation(section, obs) {
    if (obs.accountState !== "signed-in")
      this.#stall("login-required", "BROWSER_LOGIN_REQUIRED",
        "Arena identity requires a proven signed-in account state")
    try {
      if (section.id === "auto")
        return arenaSectionIdentity("auto",
          { label: obs.selectedLabel, accountState: obs.accountState })
      if (section.id === "side-by-side")
        return arenaSectionIdentity("side-by-side",
          { slots: obs.slots, accountState: obs.accountState })
      if (obs.picker) {
        const picker = await collectArenaPicker(this.#driver, obs.picker)
        return resolveArenaPickerIdentity(section.id, picker,
          { selectedLabel: obs.selectedLabel, accountState: obs.accountState })
      }
      return arenaSectionIdentity(section.id,
        { label: obs.selectedLabel, accountState: obs.accountState })
    } catch (error) {
      if (error?.code === "BROWSER_ARENA_SECTION_LOCKED")
        this.#stall("locked", error.code, error.message)
      if (error?.code === "BROWSER_ARENA_SECTION_AMBIGUOUS"
        || error?.code === "BROWSER_ARENA_IDENTITY_DRIFT")
        throw switchError(error.code, error.message,
          { snapshot: this.snapshot() })
      this.#stall("identity-unproven",
        error?.code ?? "BROWSER_ARENA_IDENTITY_UNPROVEN",
        error?.message ?? "section identity unproven")
    }
  }

  async switchTo(targetValue, options = {}) {
    return this.#exclusive(() => this.#switchTo(targetValue, options))
  }
  async #switchTo(targetValue, { expectedFrom = null, turnSequence = null } = {}) {
    this.#verified = false
    const target = arenaSection(targetValue)
    this.#requireMapped(target)
    if (turnSequence !== null
      && (!Number.isInteger(turnSequence) || turnSequence < 0))
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "turnSequence must be a non-negative integer or null")
    if (this.#pending && ["requested", "source-verified", "activating",
      "target-verifying", "announcing", "stalled"].includes(this.#phase)) {
      if (this.#pending.to === target.id) return this.#resume({ turnSequence })
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        `a switch to ${this.#pending.to} is already ${this.#phase}; finish or abandon it explicitly first`,
        { snapshot: this.snapshot() })
    }
    const obs = await this.#observe()
    this.#stopIfPresent(obs)
    if (!obs.section)
      throw switchError("BROWSER_ARENA_WRONG_SECTION",
        "active section unproven; refusing to switch from an unknown section",
        { snapshot: this.snapshot() })
    const source = arenaSection(obs.section)
    if (expectedFrom !== null && arenaSection(expectedFrom).id !== source.id) {
      this.#phase = "drifted"
      this.#verified = false
      throw switchError("BROWSER_ARENA_SECTION_DRIFT",
        `expected to switch from ${arenaSection(expectedFrom).id} but observed ${source.id}; nothing was clicked`,
        { snapshot: this.snapshot() })
    }
    if (obs.turnState === "dispatched-uncertain" && source.id !== target.id) {
      // Checkpoint the blocked switch as uncertain so a restart
      // cannot launder it into a fresh, resendable state.
      this.#pending = { switchId: this.#idgen(), from: source.id,
        to: target.id, turnSequence, dispatchState: "uncertain",
        activationAttempted: false, announced: false,
        stopKind: "unknown", accountState: obs.accountState }
      this.#phase = "stalled"
    }
    this.#requireBetweenTurns(obs)
    if (source.id === target.id) {
      const verdict = evaluateArenaSection(target.id, obs)
      if (!verdict.ok)
        throw switchError(verdict.ambiguous
          ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      const identity = await this.#identityFromObservation(target, obs)
      this.#current = target.id
      this.#lastIdentity = identity
      this.#verified = true
      this.#phase = "completed"
      this.#pending = { switchId: this.#idgen(), from: target.id,
        to: target.id, turnSequence, dispatchState: "not-dispatched",
        activationAttempted: false, announced: false, stopKind: null,
        accountState: obs.accountState }
      // No transition happened, so no switch event is announced.
      return freeze({ switched: false, alreadyThere: true,
        section: target.id, identity, snapshot: this.snapshot() })
    }
    this.#requireMapped(source)
    this.#pending = { switchId: this.#idgen(), from: source.id,
      to: target.id, turnSequence, dispatchState: "not-dispatched",
      activationAttempted: false, announced: false, stopKind: null,
      accountState: obs.accountState }
    this.#phase = "requested"
    this.#emit({ type: "arena-section-switch-started",
      switchId: this.#pending.switchId, from: source.id, to: target.id })
    return this.#drive(obs)
  }

  async resume(options = {}) {
    return this.#exclusive(() => this.#resume(options))
  }
  async #resume({ turnSequence = null, explicitRetryActivation = false } = {}) {
    if (this.#phase === "completed") {
      // Completed is a claim about a past observation, not the live
      // page: re-verify section and identity before reporting the
      // switch as current (a restored snapshot, or a page that
      // drifted after completion, must not dispatch on stale proof).
      // Verification only: never a click, never a re-announce.
      this.#verified = false
      const target = arenaSection(this.#pending?.to ?? this.#current)
      this.#requireMapped(target)
      const obs = await this.#observe()
      this.#stopIfPresent(obs)
      const verdict = evaluateArenaSection(target.id, obs)
      if (!verdict.ok) {
        if (verdict.wrongSection) {
          this.#phase = "drifted"
          this.#verified = false
          throw switchError("BROWSER_ARENA_SECTION_DRIFT",
            `section drifted from ${target.id} to ${verdict.observed}; dispatch blocked, no corrective click attempted`,
            { snapshot: this.snapshot() })
        }
        throw switchError(verdict.ambiguous
          ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      }
      this.#requireBetweenTurns(obs)
      const identity = await this.#identityFromObservation(target, obs)
      this.#current = target.id
      this.#lastIdentity = identity
      this.#verified = true
      return freeze({ switched: this.#pending?.from !== this.#pending?.to,
        alreadyThere: this.#pending?.from === this.#pending?.to,
        section: this.#current, identity,
        snapshot: this.snapshot() })
    }
    this.#verified = false
    if (!this.#pending || this.#phase === "idle")
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "no mid-switch state to resume", { snapshot: this.snapshot() })
    if (this.#phase === "failed" || this.#phase === "drifted")
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        `a ${this.#phase} switch is never resumed implicitly; start a new explicit switchTo after re-verifying the section`,
        { snapshot: this.snapshot() })
    if (turnSequence !== null && this.#pending.turnSequence !== null
      && turnSequence !== this.#pending.turnSequence)
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "turn sequence moved on since the switch checkpoint; refusing to resume against a different history",
        { snapshot: this.snapshot() })
    if (this.#pending.dispatchState === "uncertain")
      throw switchError("BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
        "the checkpointed turn is uncertain; it is reconciled from evidence, never resent, and blocks section switching",
        { snapshot: this.snapshot() })
    const target = arenaSection(this.#pending.to)
    this.#requireMapped(target)
    const obs = await this.#observe()
    this.#stopIfPresent(obs)
    this.#requireBetweenTurns(obs)
    if (this.#pending.activationAttempted && obs.section === this.#pending.from
      && !explicitRetryActivation)
      this.#stall("unknown", "BROWSER_ARENA_SWITCH_UNCERTAIN",
        "activation was attempted but the source section is still showing; its outcome is unknown, so resume will not click again without an explicit owner retry")
    if (explicitRetryActivation && obs.section === this.#pending.from) {
      this.#pending.activationAttempted = false
      this.#phase = "source-verified"
    }
    return this.#drive(obs)
  }

  // Explicit abandonment of a stalled/failed switch. Clears pending
  // state only; it clicks nothing and resends nothing.
  abandon() {
    if (this.#inFlight)
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "a section operation is in flight; abandonment cannot race it",
        { snapshot: this.snapshot() })
    if (this.#phase === "completed") return this.snapshot()
    this.#pending = null
    this.#phase = "idle"
    this.#verified = false
    return this.snapshot()
  }

  async #drive(firstObservation) {
    const pending = this.#pending
    const target = arenaSection(pending.to)
    let obs = firstObservation
    if (pending.from === pending.to) {
      // Verification-only pending (an already-there check that
      // stalled): prove the section and identity, but never click
      // the active control and never announce a switch that did
      // not happen.
      const verdict = evaluateArenaSection(target.id, obs)
      if (!verdict.ok) {
        if (verdict.wrongSection) {
          this.#phase = "drifted"
          this.#verified = false
          this.#verified = false
          throw switchError("BROWSER_ARENA_SECTION_DRIFT",
            `section drifted from ${target.id} to ${verdict.observed}; dispatch blocked, no corrective click attempted`,
            { snapshot: this.snapshot() })
        }
        throw switchError(verdict.ambiguous
          ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      }
      this.#requireBetweenTurns(obs)
      const identity = await this.#identityFromObservation(target, obs)
      this.#current = target.id
      this.#lastIdentity = identity
      this.#verified = true
      this.#phase = "completed"
      pending.stopKind = null
      return freeze({ switched: false, alreadyThere: true,
        section: target.id, identity, snapshot: this.snapshot() })
    }
    if (!pending.activationAttempted) {
      // Source proof immediately before the one activation click.
      const verdict = evaluateArenaSection(pending.from, obs)
      if (!verdict.ok) {
        if (verdict.wrongSection) {
          this.#phase = "drifted"
          this.#verified = false
          throw switchError("BROWSER_ARENA_SECTION_DRIFT",
            `section drifted to ${verdict.observed} before activation; nothing was clicked`,
            { snapshot: this.snapshot() })
        }
        throw switchError(verdict.ambiguous
          ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      }
      const controls = obs.candidates.filter((c) => c.section === target.id)
      if (controls.length === 0)
        throw switchError("BROWSER_ARENA_SECTION_UNMAPPED",
          `no ${target.name} section control is proven in the observation; failing closed`,
          { snapshot: this.snapshot() })
      if (controls.length > 1)
        throw switchError("BROWSER_ARENA_SECTION_AMBIGUOUS",
          `duplicate ${target.name} section controls; refusing to guess which to click`,
          { snapshot: this.snapshot() })
      if (controls[0].locked || controls[0].disabled)
        this.#stall("locked", "BROWSER_ARENA_SECTION_LOCKED",
          `the ${target.name} section control is locked or disabled`)
      this.#phase = "source-verified"
      this.#phase = "activating"
      // Checkpoint BEFORE the click: a crash or challenge from here
      // resumes as activation-attempted, never as a fresh click.
      pending.activationAttempted = true
      try { await this.#driver.activateSection(target.id) }
      catch (error) {
        const failure = this.#driverFailure(error)
        this.#stall(failure.stopKind ?? "unknown", failure.code,
          "activation stopped mid-switch; the checkpoint phase is preserved for resume")
      }
    }
    this.#phase = "target-verifying"
    for (let read = 0; read < this.#maxVerifyReads; read++) {
      obs = await this.#observe()
      this.#stopIfPresent(obs)
      if (obs.section === target.id) break
      if (obs.section && obs.section !== pending.from) {
        this.#phase = "drifted"
        this.#verified = false
        throw switchError("BROWSER_ARENA_SECTION_DRIFT",
          `switch landed in ${obs.section}, not ${target.id}; no corrective click attempted`,
          { snapshot: this.snapshot() })
      }
      if (read === this.#maxVerifyReads - 1) {
        this.#phase = "failed"
        this.#verified = false
        throw switchError("BROWSER_ARENA_WRONG_SECTION",
          `activation did not take: still in ${pending.from} after ${this.#maxVerifyReads} reads; not re-clicked automatically`,
          { snapshot: this.snapshot() })
      }
    }
    const verdict = evaluateArenaSection(target.id, obs)
    if (!verdict.ok)
      throw switchError(verdict.ambiguous
        ? "BROWSER_ARENA_SECTION_AMBIGUOUS" : "BROWSER_ARENA_WRONG_SECTION",
        verdict.reasons.join("; "), { snapshot: this.snapshot() })
    if (pending.accountState && pending.accountState !== "unknown"
      && obs.accountState !== pending.accountState)
      this.#stall("identity-unproven", "BROWSER_ARENA_IDENTITY_DRIFT",
        "account state changed mid-switch; identity scope cannot carry across")
    this.#requireBetweenTurns(obs)
    const identity = await this.#identityFromObservation(target, obs)
    this.#current = target.id
    this.#lastIdentity = identity
    this.#phase = "announcing"
    if (!pending.announced) {
      // Mark before emitting: a snapshot taken inside the handler (or
      // a crash during it) must never re-announce. A known in-process
      // failure unmarks, so resume re-announces only, never re-clicks.
      pending.announced = true
      try {
        this.#emit({ type: "arena-section-switched",
          switchId: pending.switchId, from: pending.from, to: target.id,
          identityScopeKey: identity.scopeKey,
          modelIdentityId: identity.modelIdentityId,
          orchestratorChosen: identity.orchestratorChosen,
          agentCandidate: target.agentCandidate,
          dispatchEligible: !this.#fixture && target.agentCandidate
            && this.#mapped.get(target.id) })
      } catch {
        pending.announced = false
        this.#stall("announce-failed", "BROWSER_ARENA_SWITCH_UNCERTAIN",
          "the switch landed but announcing it failed; resume re-announces only, never re-clicks")
      }
    }
    this.#phase = "completed"
    this.#verified = true
    pending.stopKind = null
    return freeze({ switched: true, alreadyThere: false,
      section: target.id, identity, snapshot: this.snapshot() })
  }
}

// ---- synthetic fixture DOM --------------------------------------------
// A minimal in-memory DOM (elements, dataset, textContent, click)
// plus a driver over it. This models NO observed Arena markup: every
// attribute is fixture-namespaced, and the driver reads structure by
// traversal, not by any selector that could be mistaken for a live
// one. Counters let tests prove exactly what was clicked.
export function createArenaSwitcherFixtureDom({
  section = "text", labels = {}, slots = null, candidates = null,
  turnState = "between-turns", accountState = "signed-in",
  pickerRows = null, pickerWindowSize = null, onActivate = null
} = {}) {
  const state = {
    section: arenaSection(section).id, turnState, accountState,
    challenge: false, rateLimited: false, locked: false,
    loginRequired: false, busy: false, draftPresent: false,
    labels: { text: "fixture-model-a", code: "fixture-model-a",
      search: "fixture-search-model", auto: null, ...labels },
    slots: slots ?? [{ slot: "slot-a", label: "fixture-model-a" },
      { slot: "slot-b", label: "fixture-model-b" }],
    pickerRows, pickerWindowSize, pickerOffset: 0,
    onActivate, candidateOverrides: candidates
  }
  const counters = { observes: 0, activations: [], scrolls: 0 }
  const element = (dataset, textContent, children = []) => ({
    tagName: "DIV", dataset, textContent, children, disabled: false,
    click() { this.dataset.fixtureClicked = "true" }
  })
  function buildDom() {
    const candidateList = state.candidateOverrides ?? ARENA_SECTIONS.map((s) => ({
      section: s.id, label: s.name, active: s.id === state.section,
      disabled: false, locked: false
    }))
    const root = element({ fixtureRoot: "arena-switcher" }, "", [
      element({ fixtureActiveSection: state.section }, state.section),
      ...candidateList.map((c) => element({
        fixtureSectionControl: c.section,
        fixtureActive: String(!!c.active),
        fixtureLocked: String(!!c.locked)
      }, c.label)),
      element({ fixtureTurnState: state.turnState }, state.turnState),
      element({ fixtureSelectedLabel: state.labels[state.section] ?? "" },
        state.labels[state.section] ?? "")
    ])
    for (const [index, child] of root.children.entries())
      if (candidateList[index - 1]?.disabled) child.disabled = true
    return root
  }
  let dom = buildDom()
  const rebuild = () => { dom = buildDom() }
  const pickerObservation = () => {
    if (!state.pickerRows) return null
    const rows = state.pickerRows
    if (!state.pickerWindowSize)
      return { open: true, virtualized: false, complete: true,
        totalCount: rows.length, rows }
    const window = rows.slice(state.pickerOffset,
      state.pickerOffset + state.pickerWindowSize)
    return { open: true, virtualized: true,
      complete: state.pickerOffset + state.pickerWindowSize >= rows.length,
      totalCount: rows.length, rows: window }
  }
  const driver = {
    async observe() {
      counters.observes++
      const controls = dom.children.filter(
        (child) => child.dataset.fixtureSectionControl)
      return {
        section: state.section,
        candidates: controls.map((control) => ({
          section: control.dataset.fixtureSectionControl,
          label: control.textContent,
          active: control.dataset.fixtureActive === "true",
          disabled: control.disabled,
          locked: control.dataset.fixtureLocked === "true"
        })),
        turnState: state.turnState, busy: state.busy,
        draftPresent: state.draftPresent, challenge: state.challenge,
        rateLimited: state.rateLimited,
        httpStatus: state.rateLimited ? 429 : null,
        locked: state.locked, loginRequired: state.loginRequired,
        accountState: state.accountState,
        selectedLabel: state.labels[state.section] ?? null,
        slots: state.section === "side-by-side" ? state.slots : null,
        picker: pickerObservation()
      }
    },
    async activateSection(sectionId) {
      const controls = dom.children.filter(
        (child) => child.dataset.fixtureSectionControl === sectionId)
      if (controls.length !== 1)
        throw new Error("BROWSER_ARENA_SECTION_AMBIGUOUS: fixture control count "
          + controls.length)
      counters.activations.push(sectionId)
      controls[0].click()
      if (state.onActivate) await state.onActivate(sectionId, api)
      if (!state.challenge && !state.rateLimited)
        state.section = sectionId
      state.pickerOffset = 0
      rebuild()
    },
    async scrollPicker() {
      counters.scrolls++
      if (!state.pickerRows || !state.pickerWindowSize) return null
      state.pickerOffset = Math.min(
        state.pickerOffset + state.pickerWindowSize,
        Math.max(0, state.pickerRows.length - state.pickerWindowSize))
      return pickerObservation()
    }
  }
  const api = {
    driver, counters,
    get dom() { return dom },
    get section() { return state.section },
    setSection(next) { state.section = arenaSection(next).id; rebuild() },
    setTurnState(next) { state.turnState = next; rebuild() },
    setAccountState(next) { state.accountState = next },
    setChallenge(value) { state.challenge = !!value },
    setRateLimited(value) { state.rateLimited = !!value },
    setLocked(value) { state.locked = !!value },
    setLoginRequired(value) { state.loginRequired = !!value },
    setBusy(value) { state.busy = !!value },
    setDraftPresent(value) { state.draftPresent = !!value },
    setLabel(sectionId, label) { state.labels[sectionId] = label; rebuild() },
    setSlots(next) { state.slots = next },
    setCandidates(next) { state.candidateOverrides = next; rebuild() },
    setPickerRows(rows, windowSize = null) {
      state.pickerRows = rows; state.pickerWindowSize = windowSize
      state.pickerOffset = 0
    },
    setOnActivate(fn) { state.onActivate = fn }
  }
  return api
}

export const ARENA_SWITCHER_FIXTURE_SECTIONS = freeze(Object.fromEntries(
  ARENA_SECTIONS.map((s) => [s.id,
    freeze({ mapped: true, evidenceSource: "synthetic-fixture" })])))
