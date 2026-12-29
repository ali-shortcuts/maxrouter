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
// Scope axes (signed-in structural evidence, 2026-12-20; labels and
// states only, no selectors): Mode is Chat or Agent; Modality is
// Text, Code, Web Search, Image, Video or Auto. A switchable section
// is one Chat modality. They are not equivalent agent routes: only
// Chat+Text / Chat+Code are agent candidates; Web Search/Image/Video
// are outside the agent bridge and Auto is orchestrator-chosen.
// Side-by-side is NOT a section: it is composer state entered via
// "@" adding up to 2 models inside an underlying modality, and its
// answers are never merged. Switching section never by itself makes
// a section dispatch-eligible.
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
//     mode,               // page Mode: "Chat" | "Agent" | null
//     modeCandidates,     // [{ mode, label, active, disabled, locked }]
//     modality,           // page Modality name, or null
//     section,            // active Chat-modality section id/name, or null
//     candidates,         // modality controls:
//                         // [{ section, label, active, disabled, locked }]
//     turnState,          // see ARENA_TURN_STATES
//     busy, draftPresent, // booleans; a draft blocks switching
//     challenge, rateLimited, httpStatus, locked, loginRequired,
//     termsRequired,      // first-send Terms dialog: owner stop only,
//                         // the driver has no accept path at all
//     accountState,       // "signed-in" | "guest" | "unknown"
//     accountFingerprint, // opaque "arena-account-<sha256>" or null;
//                         // never a raw account ID/email
//     selectedLabel,      // picker trigger label, or null
//     composer,           // { sideBySideActive, mentionEntry: "@"|null,
//                         //   mentionModels: [label, label?] }
//     picker              // { open, virtualized, complete, totalCount,
//                         //   filter, searchQuery,
//                         //   rows: [{ label, rowKey, selected,
//                         //            disabled, locked }] } or null
//   }
// Missing Mode/Modality/composer evidence is unproven scope, never a
// default: a driver that cannot report it fails closed.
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
// - Locked / 429 / challenge / login / Terms are coded stops,
//   challenge first (a 429 carrying a visible challenge waits for
//   the human). Nothing retries, rotates, bypasses or auto-accepts
//   Terms: acceptance is the owner's visible choice only.
// - Identity is scoped per (Mode, Modality, picker filter, account
//   state): the same visible label in Text and Code is two
//   identities (model-identity.mjs ui2 ids). A picker read under a
//   different filter (Text/Code/Image/Search) or a non-empty picker
//   search query is a narrowed catalogue and proves no identity for
//   this section. Video/Auto have no observed picker filter, so a
//   picker never proves their identity.
// - "Max Router" (exact spaced spelling; MaxRouter/-max likewise)
//   and Auto are explicit-owner-choice only, enforced here at the
//   driver boundary, not just in routing/wiring: landing on a
//   router label without an explicit exact-label choice stalls.
// - "@" composer side-by-side blocks switching and single-model
//   dispatch while active; its identity is the mentioned pair under
//   the underlying modality, never a merged single label.
// - Mid-switch stalls checkpoint their phase (snapshot()/restore())
//   so resume re-verifies or re-announces without re-clicking. If
//   activation was attempted and its outcome is unknown, resume
//   refuses to click again unless the owner explicitly retries.
//   Snapshot integrity is an UNKEYED hash (corruption detection,
//   not authentication): a restored snapshot is untrusted, so
//   resume requires explicit owner re-authorization in the live
//   call before it may click, announce or become dispatch-
//   eligible, and snapshot-carried explicit-choice/retry claims
//   authorize nothing after restore.
// - Account identity is bound by an opaque hashed fingerprint
//   (accountFingerprint: "arena-account-<sha256>", produced by the
//   driver from the isolated profile/account; a raw account ID or
//   email is never accepted, stored or echoed). Identity scope,
//   the switch checkpoint and dispatch guard all bind its hash;
//   an unknown or changed fingerprint fails closed.
// - A completed switch is announced exactly once via onEvent, even
//   across a stall/resume or a throwing announcer.
import { createHash, randomUUID } from "node:crypto"
import { classifyArenaPickerLabel } from "./sites.mjs"
import { canonicalModelLabelKey, createModelIdentity, isPlaceholderModelLabel, modelScopeKey } from "./model-identity.mjs"
import { ARENA_EVIDENCE_MODES, ARENA_EVIDENCE_MODALITIES, validateArenaSideBySideMentions } from "./arena-evidence.mjs"

const digest = (text) => createHash("sha256").update(text).digest("hex")
const freeze = (value) => Object.freeze(value)
// Opaque account/profile fingerprint: the driver hashes the
// isolated profile/account identity itself; only this hashed form
// may cross into observations, identity scope or checkpoints. A
// raw ID/email never matches, so it can never be stored or echoed.
export const ARENA_ACCOUNT_FINGERPRINT = /^arena-account-[a-f0-9]{64}$/
export function arenaAccountFingerprintHash(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string" || !ARENA_ACCOUNT_FINGERPRINT.test(value))
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "account fingerprint must be the opaque hashed form; raw account identifiers are never accepted")
  return digest(value)
}

export const ARENA_MODES = freeze(["Chat", "Agent"])
// Picker search filters observed signed-in; note "Search" here is
// the filter spelling of the "Web Search" modality. No Video or
// Auto filter was observed, so those sections carry pickerFilter
// null and a picker read can never prove their identity.
export const ARENA_PICKER_FILTERS = freeze(["Text", "Code", "Image", "Search"])
export const ARENA_COMPOSER_SIDE_BY_SIDE = freeze({
  entry: "@", maxModels: 2, kind: "composer-state",
  section: false, agentCandidate: false
})
const sectionDef = (entry) => freeze({ mode: "Chat", kind: "modality",
  agentCandidate: false, orchestratorChosen: false,
  requiresExplicitOwnerChoice: false, ...entry })
export const ARENA_SECTIONS = freeze([
  sectionDef({ id: "text", name: "Text", modality: "Text",
    pickerFilter: "Text", agentCandidate: true }),
  sectionDef({ id: "code", name: "Code", modality: "Code",
    pickerFilter: "Code", agentCandidate: true }),
  sectionDef({ id: "search", name: "Web Search", modality: "Web Search",
    pickerFilter: "Search" }),
  sectionDef({ id: "image", name: "Image", modality: "Image",
    pickerFilter: "Image" }),
  sectionDef({ id: "video", name: "Video", modality: "Video",
    pickerFilter: null }),
  sectionDef({ id: "auto", name: "Auto", modality: "Auto",
    pickerFilter: null, kind: "orchestrator", orchestratorChosen: true,
    requiresExplicitOwnerChoice: true })
])
const SECTION_BY_ID = new Map(ARENA_SECTIONS.map((s) => [s.id, s]))
// Exact names and ids only; "Search" is the picker-filter spelling
// of the Web Search section. Agent/Chat are Modes, "@" side-by-side
// is composer state, "Max Router" is a picker label and "Battle" is
// nothing: none of them is a section alias.
const SECTION_ALIASES = new Map([
  ...ARENA_SECTIONS.flatMap((s) => [[s.id, s], [s.name, s]]),
  ["Search", SECTION_BY_ID.get("search")]
])
export function arenaSection(value) {
  const section = typeof value === "string" ? SECTION_ALIASES.get(value) : undefined
  if (!section)
    throw switchError("BROWSER_ARENA_SECTION_UNKNOWN",
      `section must be one of ${ARENA_SECTIONS.map((s) => s.name).join(", ")}`,
      { innerStage: "arena-section-unknown",
        nextStep: "pick a listed Arena section explicitly; nothing was clicked, substituted or dispatched" })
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
  "BROWSER_ARENA_TERMS_GATE",
  "BROWSER_RATE_LIMITED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_ACCESS_DENIED", "BROWSER_SITE_ERROR",
  "BROWSER_ARENA_TERMS_REQUIRED", "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
  // Driver stop codes (arena-driver.mjs / ui.mjs catalogue and
  // layout failures): preserved exactly across the switcher and
  // wiring boundaries, never collapsed to switch-uncertain.
  "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
  "BROWSER_CATALOGUE_INCOMPLETE", "BROWSER_CATALOGUE_AMBIGUOUS",
  "BROWSER_CATALOGUE_EMPTY", "BROWSER_MODEL_UNAVAILABLE",
  "BROWSER_LAYOUT_CHANGED",
  // Bounded driver-call outcomes (this module's timeout/abort race).
  "BROWSER_UI_TIMEOUT", "BROWSER_CANCELLED",
  // Production driver absent (arena-production.mjs): exact coded
  // mapping-required, never a guessed-selector fallback.
  "BROWSER_MAPPING_REQUIRED"
])

// Precise stop classification for coded driver failures: the exact
// stopKind checkpointed in snapshots plus the one next step the
// owner/host should take. Derived from the code alone at every
// boundary; driver error text (page-adjacent, untrusted) never
// rides through. Only a failure with no allowlisted code becomes
// BROWSER_ARENA_SWITCH_UNCERTAIN.
const driverStop = (stopKind, nextStep) => freeze({ stopKind, nextStep })
export const ARENA_DRIVER_STOPS = freeze({
  BROWSER_CAPTCHA_REQUIRED: driverStop("challenge",
    "solve the human check yourself in the browser window, then "
    + "resume; it is never solved automatically"),
  BROWSER_ARENA_TERMS_GATE: driverStop("terms-gate",
    "make the Terms choice yourself in the browser window, then "
    + "resume; Terms are never accepted automatically"),
  ARENA_TERMS_HUMAN_CHOICE_REQUIRED: driverStop("terms-gate",
    "make the Terms choice yourself in the browser window, then "
    + "resume; Terms are never accepted automatically"),
  BROWSER_ARENA_TERMS_REQUIRED: driverStop("terms-required",
    "make the Terms choice yourself in the browser window, then "
    + "resume; Terms are never accepted automatically"),
  BROWSER_RATE_LIMITED: driverStop("rate-limited",
    "wait for the rate limit to clear, then resume; no automatic "
    + "retry or rotation"),
  BROWSER_LOGIN_REQUIRED: driverStop("login-required",
    "sign in manually in the browser window, then resume"),
  BROWSER_ARENA_SECTION_LOCKED: driverStop("locked",
    "unlock the section or pick an unlocked listed model in the "
    + "browser window, then resume"),
  BROWSER_ACCESS_DENIED: driverStop("access-denied",
    "check the browser window for the access block and clear it "
    + "manually, then resume"),
  BROWSER_SITE_ERROR: driverStop("site-error",
    "check the browser window for the site error, then resume "
    + "once the site recovers"),
  BROWSER_CATALOGUE_INCOMPLETE: driverStop("catalogue-incomplete",
    "reopen or refresh the model picker so the full catalogue "
    + "loads, then retry; no model was substituted"),
  BROWSER_CATALOGUE_AMBIGUOUS: driverStop("catalogue-ambiguous",
    "check the browser window for duplicate picker identities, "
    + "refresh models, and pick one unique listed label"),
  BROWSER_CATALOGUE_EMPTY: driverStop("catalogue-empty",
    "check sign-in and the browser window, refresh models, and "
    + "pick a listed model once the picker shows selectable rows"),
  BROWSER_MODEL_UNAVAILABLE: driverStop("model-unavailable",
    "refresh models and pick a listed selectable model; no other "
    + "model was substituted"),
  BROWSER_LAYOUT_CHANGED: driverStop("layout-changed",
    "stop and update the reviewed selector map from a sanitized "
    + "structural snapshot; do not guess selectors"),
  BROWSER_UI_TIMEOUT: driverStop("driver-timeout",
    "check the browser window, then resume so the section is "
    + "re-verified before any further click; nothing was "
    + "dispatched or resent"),
  BROWSER_CANCELLED: driverStop("cancelled",
    "resume explicitly when ready; the section is re-verified "
    + "before any further click and nothing was dispatched or resent")
})

export function switchError(code, detail, extra = {}) {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    // A switch failure never retries, resends or fails over by itself.
    automaticRetry: { value: false, configurable: true },
    resumable: { value: extra.resumable ?? true, configurable: true },
    ...(extra.snapshot ? { snapshot: { value: extra.snapshot, configurable: true } } : {}),
    ...(extra.stopKind ? { stopKind: { value: extra.stopKind, configurable: true } } : {}),
    ...(extra.nextStep ? { nextStep: { value: extra.nextStep, configurable: true } } : {}),
    ...(typeof extra.innerStage === "string"
      ? { innerStage: { value: extra.innerStage, configurable: true } }
      : {}),
    // Honest dispatch stamp when the producer knows it: true =
    // dispatched, null = dispatch unknown (uncertain turn). Never
    // stamp false here; a switch refusal must not invite a resend.
    ...(extra.dispatched === true || extra.dispatched === null
      ? { dispatched: { value: extra.dispatched, configurable: true },
          notDispatched: { value: false, configurable: true } }
      : {})
  })
  return error
}

// Bounded driver call: a wedged observe/activate/scroll is
// abandoned at the timeout (or on abort) instead of being awaited
// forever; late settlement/rejection is swallowed and the abort
// listener and timer are removed on every settle path. Abandoning
// the await never claims the driver action did not happen: callers
// treat the outcome as unproven and re-verify before any click.
// H76-4: a mutating call (activateSection) can still land after
// its await is abandoned, so onAbandon receives the still-pending
// driver promise exactly when the timeout/abort fires after the
// driver was actually invoked; the caller tracks that late
// landing instead of letting abandon + re-guard launder it into
// dispatch eligibility under the wrong section.
export const ARENA_DRIVER_TIMEOUT_MS = 30_000
const boundedDriverCall = (invoke,
  { timeoutMs, signal = null, label, onAbandon = null }) =>
  new Promise((resolve, reject) => {
    let settled = false
    let invoked = null
    const finish = (settle, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      settle(value)
    }
    const abandon = (error) => {
      if (!settled && invoked !== null) onAbandon?.(invoked)
      finish(reject, error)
    }
    const onAbort = () => abandon(switchError("BROWSER_CANCELLED",
      `the section driver ${label} was cancelled; `
      + ARENA_DRIVER_STOPS.BROWSER_CANCELLED.nextStep,
      { stopKind: "cancelled",
        nextStep: ARENA_DRIVER_STOPS.BROWSER_CANCELLED.nextStep }))
    const timer = setTimeout(() => abandon(
      switchError("BROWSER_UI_TIMEOUT",
        `the section driver ${label} did not answer within `
        + `${timeoutMs}ms; `
        + ARENA_DRIVER_STOPS.BROWSER_UI_TIMEOUT.nextStep,
        { stopKind: "driver-timeout",
          nextStep: ARENA_DRIVER_STOPS.BROWSER_UI_TIMEOUT.nextStep })),
    timeoutMs)
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    Promise.resolve().then(() => {
      if (settled || signal?.aborted) return undefined
      invoked = Promise.resolve().then(() => invoke())
      return invoked
    }).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error))
  })
const sanitizeDriverTimeout = (value, fallback) =>
  Number.isFinite(value) && value > 0
    ? Math.min(Math.max(1, Math.floor(value)), 300_000) : fallback

// ---- observation validation ------------------------------------------
// Strict shape: a driver observation is evidence, and unknown or
// mistyped fields are a mapping bug that must fail closed, not be
// silently dropped. Bounds keep a hostile/broken page from flooding
// the decision logic.
const OBSERVATION_KEYS = new Set([
  "section", "candidates", "turnState", "busy", "draftPresent",
  "attachmentPresent",
  "challenge", "rateLimited", "httpStatus", "locked", "loginRequired",
  "accountState", "accountFingerprint", "selectedLabel", "slots", "picker",
  // Signed-in evidence axes: Mode and Modality are separate axes,
  // @ mentions remodel Side-by-Side as composer state, and a
  // first-send Terms dialog is a human gate. All optional.
  "mode", "modeCandidates", "modality", "mentions", "termsGate",
  "termsRequired", "composer"
])
const CANDIDATE_KEYS = new Set(["section", "label", "active", "disabled", "locked"])
const MODE_CANDIDATE_KEYS = new Set(["mode", "label", "active", "disabled", "locked"])
const ROW_KEYS = new Set(["label", "rowKey", "selected", "disabled", "locked"])
const PICKER_KEYS = new Set(["open", "virtualized", "complete", "totalCount",
  "filter", "searchQuery", "rows"])
const SLOT_KEYS = new Set(["slot", "label"])
const MENTION_KEYS = new Set(["label"])
const COMPOSER_KEYS = new Set(["sideBySideActive", "mentionEntry", "mentionModels"])
const ACCOUNT_STATES = new Set(["signed-in", "guest", "unknown"])
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v)
const invalidObs = (detail) => switchError("BROWSER_ARENA_OBSERVATION_INVALID", detail)
function exactKeys(object, allowed, label) {
  for (const key of Object.keys(object))
    if (!allowed.has(key)) throw invalidObs(`${label} has unknown field ${key}`)
}
// Missing is unknown, never clear: a boolean the driver did not
// report (challenge, locked, picker complete, ...) must not default
// to the safe-looking false/complete value. Absence is malformed
// evidence and fails closed like any mistyped field.
function boolField(object, name, label) {
  const value = object[name]
  if (typeof value !== "boolean")
    throw invalidObs(`${label}.${name} is required and must be boolean; `
      + "a missing boolean is unknown, never default-clear")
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

// Composer "@" side-by-side state. Active requires the "@" entry
// and 1..2 mentioned models (up to 2 observed); inactive requires
// no entry and no mentions. Anything between is malformed evidence,
// never a section. Absent composer evidence stays null = unproven.
export function validateArenaComposer(raw) {
  if (raw === undefined || raw === null) return null
  if (!isObject(raw)) throw invalidObs("composer must be an object or null")
  exactKeys(raw, COMPOSER_KEYS, "composer")
  const active = boolField(raw, "sideBySideActive", "composer")
  const entry = raw.mentionEntry === undefined ? null : raw.mentionEntry
  if (entry !== null && entry !== ARENA_COMPOSER_SIDE_BY_SIDE.entry)
    throw invalidObs("composer.mentionEntry must be \"@\" or null")
  if (!Array.isArray(raw.mentionModels)
      || raw.mentionModels.length > ARENA_COMPOSER_SIDE_BY_SIDE.maxModels)
    throw invalidObs("composer.mentionModels must list at most 2 models")
  const mentionModels = freeze(raw.mentionModels.map((label, index) =>
    labelField(label, `composer.mentionModels[${index}]`,
      { nullable: false })))
  if (active !== (entry === "@" && mentionModels.length >= 1))
    throw invalidObs("composer side-by-side state disagrees with its "
      + "\"@\" entry / mentioned models")
  if (!active && mentionModels.length !== 0)
    throw invalidObs("inactive composer side-by-side lists no models")
  return freeze({ sideBySideActive: active, mentionEntry: entry,
    mentionModels })
}

export function validateArenaObservation(raw) {
  if (!isObject(raw)) throw invalidObs("observation must be an object")
  exactKeys(raw, OBSERVATION_KEYS, "observation")
  const mode = raw.mode === undefined ? null : raw.mode
  if (mode !== null && !ARENA_MODES.includes(mode))
    throw invalidObs("observation.mode must be Chat, Agent or null")
  const modalitySection = raw.modality === undefined || raw.modality === null
    ? null : trySection(raw.modality)
  // Modality is the exact page label ("Web Search", not its filter
  // spelling "Search" and not a section id): scope evidence is exact.
  if (raw.modality !== undefined && raw.modality !== null
      && (!modalitySection || modalitySection.modality !== raw.modality))
    throw invalidObs("observation.modality is not an exact Arena modality")
  if (raw.modeCandidates !== undefined
      && (!Array.isArray(raw.modeCandidates) || raw.modeCandidates.length > 8))
    throw invalidObs("observation.modeCandidates must be a bounded array")
  const modeCandidates = freeze((raw.modeCandidates ?? []).map(
    (candidate, index) => {
      if (!isObject(candidate))
        throw invalidObs(`modeCandidates[${index}] must be an object`)
      exactKeys(candidate, MODE_CANDIDATE_KEYS, `modeCandidates[${index}]`)
      if (!ARENA_MODES.includes(candidate.mode))
        throw invalidObs(`modeCandidates[${index}].mode is unknown`)
      return freeze({
        mode: candidate.mode,
        label: labelField(candidate.label,
          `modeCandidates[${index}].label`, { nullable: false }),
        active: boolField(candidate, "active", `modeCandidates[${index}]`),
        disabled: boolField(candidate, "disabled", `modeCandidates[${index}]`),
        locked: boolField(candidate, "locked", `modeCandidates[${index}]`)
      })
    }))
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
  const accountFingerprint = raw.accountFingerprint === undefined
    ? null : raw.accountFingerprint
  if (accountFingerprint !== null
      && (typeof accountFingerprint !== "string"
        || !ARENA_ACCOUNT_FINGERPRINT.test(accountFingerprint)))
    throw invalidObs("observation.accountFingerprint must be the "
      + "opaque hashed form or null; raw account identifiers are "
      + "never accepted")
  if (accountFingerprint !== null && accountState !== "signed-in")
    throw invalidObs("observation.accountFingerprint claimed while "
      + "not signed-in; account identity is contradictory")
  const httpStatus = raw.httpStatus === undefined ? null : raw.httpStatus
  if (httpStatus !== null
    && (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599))
    throw invalidObs("observation.httpStatus must be an HTTP status or null")
  let slots = null
  if (raw.slots !== undefined && raw.slots !== null) {
    if (!Array.isArray(raw.slots) || raw.slots.length === 0 || raw.slots.length > 4)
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
  let mentions = null
  if (raw.mentions !== undefined && raw.mentions !== null) {
    if (!Array.isArray(raw.mentions) || raw.mentions.length > 2)
      throw invalidObs("observation.mentions holds at most 2 @ mentions")
    mentions = freeze(raw.mentions.map((mention, index) => {
      if (!isObject(mention)) throw invalidObs(`mentions[${index}] must be an object`)
      exactKeys(mention, MENTION_KEYS, `mentions[${index}]`)
      return freeze({ label: labelField(mention.label,
        `mentions[${index}].label`, { nullable: false }) })
    }))
    if (mentions.length === 2
        && !validateArenaSideBySideMentions(
          mentions.map((mention) => mention.label)).ok)
      throw invalidObs("observation.mentions is not a valid ordered @ pair")
  }
  return freeze({
    mode, modeCandidates,
    modality: modalitySection?.modality ?? null,
    section: section?.id ?? null,
    candidates: freeze(candidates),
    turnState, accountState, accountFingerprint, httpStatus,
    busy: boolField(raw, "busy", "observation"),
    draftPresent: boolField(raw, "draftPresent", "observation"),
    // H58-4: a foreign composer attachment blocks switching
    // exactly like a draft. The candidate driver always reports
    // it; a legacy driver omitting it is read as no attachment
    // evidence (never as proof a switch may destroy one — the
    // driver's own entry guard still refuses).
    attachmentPresent: raw.attachmentPresent === undefined
      ? false : boolField(raw, "attachmentPresent", "observation"),
    challenge: boolField(raw, "challenge", "observation"),
    rateLimited: boolField(raw, "rateLimited", "observation"),
    locked: boolField(raw, "locked", "observation"),
    loginRequired: boolField(raw, "loginRequired", "observation"),
    termsRequired: boolField(raw, "termsRequired", "observation"),
    selectedLabel: labelField(raw.selectedLabel, "observation.selectedLabel"),
    slots, mentions, composer: validateArenaComposer(raw.composer),
    termsGate: boolField(raw, "termsGate", "observation"),
    picker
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
  const filter = raw.filter === undefined ? null : raw.filter
  if (filter !== null && !ARENA_PICKER_FILTERS.includes(filter))
    throw invalidObs("picker.filter must be Text, Code, Image, Search or null")
  let searchQuery = raw.searchQuery === undefined ? null : raw.searchQuery
  if (searchQuery !== null) {
    if (typeof searchQuery !== "string" || searchQuery.length > 128
        || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/
          .test(searchQuery))
      throw invalidObs("picker.searchQuery must be a bounded string or null")
    searchQuery = searchQuery.trim() || null
  }
  return freeze({
    open: boolField(raw, "open", "picker"),
    virtualized, filter, searchQuery,
    // Completeness is proven by the driver, never inferred from a
    // missing field or from non-virtualization alone.
    complete: boolField(raw, "complete", "picker"),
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
// challenge is human-actionable; a first-send Terms dialog is the
// owner's visible choice and is never auto-accepted (the driver
// interface has no accept path); a bare 429 is a pacing stop; locked
// and login never get clicked through. Returns null when clear.
export function classifyArenaStop(observation) {
  // Always validate: a raw observation carrying a candidates array
  // is not thereby proven, and missing stop booleans must not read
  // as clear. A validated observation revalidates unchanged.
  const obs = validateArenaObservation(observation)
  if (obs.challenge)
    return freeze({ kind: "challenge", code: "BROWSER_CAPTCHA_REQUIRED",
      action: "solve-in-browser" })
  // Terms is the owner's visible choice: never auto-accepted,
  // clicked through or resent around, whatever else is showing.
  if (obs.termsGate)
    return freeze({ kind: "terms-gate", code: "BROWSER_ARENA_TERMS_GATE",
      action: "owner-terms-choice" })
  if (obs.termsRequired)
    return freeze({ kind: "terms-required",
      code: "BROWSER_ARENA_TERMS_REQUIRED",
      action: "owner-accept-in-browser" })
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

// Wrong-section detection as a pure scope verdict. `ok` requires
// page Mode Chat and the exact expected Modality, each proven by
// exactly one agreeing active control with its exact visible label,
// the observed section matching, no stop present, and no "@"
// composer side-by-side state (composer state is not a section and
// never proves single-model scope). Duplicate controls anywhere on
// either axis are ambiguity, never a coin flip.
export function evaluateArenaSection(expectedValue, rawObservation) {
  const expected = arenaSection(expectedValue)
  const obs = validateArenaObservation(rawObservation)
  const reasons = []
  const stop = classifyArenaStop(obs)
  if (stop) reasons.push(`stop:${stop.kind}`)
  // Mode axis: Chat only. Agent is orchestrator-chosen with no
  // proven individual picker/modality scope for this bridge.
  if (!obs.mode) reasons.push("mode unproven: page Mode not reported")
  else if (obs.mode !== expected.mode)
    reasons.push(`wrong mode: observed ${obs.mode}, expected ${expected.mode}`)
  const activeModes = obs.modeCandidates.filter((c) => c.active)
  if (activeModes.length > 1)
    reasons.push("multiple active mode controls")
  if (activeModes.length === 0)
    reasons.push("no active mode control proves the observed mode")
  if (activeModes.length === 1 && obs.mode
      && activeModes[0].mode !== obs.mode)
    reasons.push("active mode control disagrees with observed mode")
  if (activeModes.length === 1 && activeModes[0].locked)
    reasons.push("active mode control is locked")
  const perMode = new Map()
  for (const candidate of obs.modeCandidates) {
    perMode.set(candidate.mode, (perMode.get(candidate.mode) ?? 0) + 1)
    if (candidate.label !== candidate.mode)
      reasons.push(`duplicate or mislabelled mode control: label `
        + `${JSON.stringify(candidate.label)} does not name ${candidate.mode}`)
  }
  for (const [modeName, count] of perMode)
    if (count > 1) reasons.push(`duplicate controls for mode ${modeName}`)
  // Modality axis.
  if (!obs.modality)
    reasons.push("modality unproven: page Modality not reported")
  else if (obs.modality !== expected.modality)
    reasons.push(`wrong modality: observed ${obs.modality}, `
      + `expected ${expected.modality}`)
  if (!obs.composer)
    reasons.push("composer state unproven: \"@\" side-by-side not reported")
  else if (obs.composer.sideBySideActive)
    reasons.push("composer-side-by-side: \"@\" mentioned models are "
      + "composer state inside the underlying modality, not a section "
      + "or single-model scope")
  const active = obs.candidates.filter((c) => c.active)
  if (active.length > 1) reasons.push("multiple active section controls")
  if (active.length === 0)
    reasons.push("no active section control proves the observed section")
  if (active.length === 1 && obs.section && active[0].section !== obs.section)
    reasons.push("active control disagrees with observed section")
  if (active.length === 1 && active[0].locked)
    reasons.push("active section control is locked")
  // Mode/Modality axes, when observed, must agree with the section:
  // a Code section under Text modality (or Agent mode) is drift.
  if (obs.mode && obs.mode !== expected.mode
      && expected.id !== "side-by-side")
    reasons.push(`mode mismatch: observed ${obs.mode}, expected ${expected.mode}`)
  if (obs.modality && obs.modality !== expected.modality)
    reasons.push(`modality mismatch: observed ${obs.modality}, expected ${expected.modality}`)
  if (!obs.section) reasons.push("active section unproven")
  else if (obs.section !== expected.id)
    reasons.push(`wrong section: observed ${obs.section}, expected ${expected.id}`)
  // Duplicate controls anywhere in the modality menu are layout
  // drift, and a control whose visible label is not exactly its
  // modality name (or the "Search" filter spelling of Web Search)
  // contradicts its claimed section: both are ambiguity, never a
  // coin flip. A merely similar label ("Coding", "text") proves
  // nothing about which control the driver would click.
  const perSection = new Map()
  for (const candidate of obs.candidates) {
    perSection.set(candidate.section,
      (perSection.get(candidate.section) ?? 0) + 1)
    const claimed = SECTION_BY_ID.get(candidate.section)
    const exactLabels = claimed.id === "search"
      ? [claimed.name, "Search"] : [claimed.name]
    if (!exactLabels.includes(candidate.label))
      reasons.push(`duplicate or mislabelled control: label `
        + `${JSON.stringify(candidate.label)} does not exactly name `
        + `${candidate.section}`)
  }
  for (const [sectionId, count] of perSection)
    if (count > 1)
      reasons.push(`duplicate controls for section ${sectionId}`)
  const composerSideBySide = obs.composer?.sideBySideActive === true
  return freeze({
    ok: reasons.length === 0,
    expected: expected.id,
    observed: obs.section,
    mode: obs.mode, modality: obs.modality,
    pickerFilter: expected.pickerFilter,
    composerSideBySide,
    wrongSection: (!!obs.section && obs.section !== expected.id)
      || (!!obs.mode && obs.mode !== expected.mode)
      || (!!obs.modality && obs.modality !== expected.modality),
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
// Model identities mint only for taxonomy scopes with an observed
// picker label (Chat+Text/Code/Web Search). Image/Video labels are
// scoped observations, never minted model identities (outside this
// text bridge); their scopeKey still binds mode/modality/filter.
const MINTABLE_SECTIONS = new Set(["text", "code", "search"])
function mintModelIdentityId(section, provider, label) {
  if (!MINTABLE_SECTIONS.has(section.id)) return null
  return createModelIdentity({ site: "arena", mode: section.mode,
    modality: section.modality, provider, value: label,
    name: label }).id
}
export function arenaSectionIdentity(sectionValue, {
  label = null, slots = null, mentions = null, composer = null,
  pickerFilter = undefined, accountState = "unknown",
  accountFingerprint = null
} = {}) {
  // "@" side-by-side is composer state, not a section (arenaSection
  // rejects it); the legacy identity entry keeps working as a
  // comparison-surface identity over the ordered @ mentions/slots.
  // A bare Side-by-Side label (no @ mentions/slots/composer state)
  // is not a section identity at all: unknown section, fail closed.
  const section = (sectionValue === "side-by-side" || sectionValue === "Side-by-Side")
      && (mentions != null || slots != null || composer != null)
    ? freeze({ id: "side-by-side", name: "Side-by-Side", mode: "Chat",
        modality: "Text", pickerFilter: null, agentCandidate: false,
        orchestratorChosen: false })
    : arenaSection(sectionValue)
  if (!ACCOUNT_STATES.has(accountState))
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "accountState must be signed-in, guest or unknown")
  // Signed-in identity binds WHICH account, not just that one is
  // signed in: unknown fingerprint = unproven identity. A
  // fingerprint claimed for guest/unknown is contradictory.
  const accountFingerprintHash =
    arenaAccountFingerprintHash(accountFingerprint)
  if (accountState === "signed-in" && accountFingerprintHash === null)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "signed-in identity requires the opaque account fingerprint; "
      + "unknown account identity fails closed")
  if (accountState !== "signed-in" && accountFingerprintHash !== null)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "account fingerprint claimed while not signed-in; account "
      + "identity is contradictory")
  let composerState = null
  try { composerState = validateArenaComposer(composer) }
  catch {
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "composer side-by-side state is malformed; attribution unproven")
  }
  const base = {
    section: section.id, sectionName: section.name, mode: section.mode,
    modality: section.modality, pickerFilter: section.pickerFilter,
    accountState, accountFingerprintHash,
    agentCandidate: section.agentCandidate,
    composerSideBySide: composerState?.sideBySideActive === true,
    backendModelClaim: false
  }
  if (pickerFilter !== undefined && pickerFilter !== section.pickerFilter)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      `picker filter ${JSON.stringify(pickerFilter)} does not prove `
      + `${section.name} catalogue scope (expected `
      + `${JSON.stringify(section.pickerFilter)})`)
  if (composerState?.sideBySideActive) {
    // "@" pair under the underlying modality: exactly two mentioned
    // models, per-slot identities, never merged, never an agent
    // candidate whatever the modality. One mention is incomplete.
    if (composerState.mentionModels.length !== 2)
      throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
        "composer side-by-side identity requires exactly two "
        + "\"@\" mentioned models; a single or merged label is never "
        + "an identity")
    const slotIdentities = freeze(composerState.mentionModels.map(
      (mention, index) => {
        const slot = index === 0 ? "slot-a" : "slot-b"
        const slotLabel = cleanIdentityLabel(mention)
        const classified = classifyArenaPickerLabel(slotLabel)
        return freeze({ slot, label: slotLabel,
          kind: classified.kind,
          orchestratorChosen: classified.orchestratorChosen,
          modelIdentityId: mintModelIdentityId(section, slot, slotLabel) })
      }))
    return freeze({ ...base, kind: "composer-side-by-side",
      agentCandidate: false,
      orchestratorChosen: slotIdentities.some(
        (slot) => slot.orchestratorChosen),
      label: null, modelIdentityId: null, slots: slotIdentities,
      scopeKey: `arena-scope-${digest(JSON.stringify(
        ["arena", section.mode, section.id, section.pickerFilter,
          accountState, accountFingerprintHash, "composer-side-by-side",
          slotIdentities.map((slot) => slot.modelIdentityId
            ?? digest(slot.label))]))
        .slice(0, 32)}` })
  }
  if (section.id === "auto") {
    // Orchestrator-chosen: a visible label, if any, is never a named
    // backend model and never becomes a model identity.
    return freeze({ ...base, kind: "orchestrator", orchestratorChosen: true,
      label: label ? cleanIdentityLabel(label) : null,
      modelIdentityId: null, slots: null,
      scopeKey: `arena-scope-${digest(JSON.stringify(
        ["arena", section.mode, section.id, accountState,
          accountFingerprintHash, "orchestrator"])).slice(0, 32)}` })
  }
  if (section.id === "side-by-side") {
    // Signed-in remodel: @ mentions (ordered, up to 2) are the
    // primary identity; legacy slot-a/slot-b stays accepted for
    // older fixture drivers. Both present must agree in order.
    if (mentions !== null && mentions !== undefined) {
      const verdict = validateArenaSideBySideMentions(mentions)
      if (!verdict.ok)
        throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN", verdict.reason)
      const mentionIdentities = freeze(verdict.mentions.map((mention) => {
        const slot = mention.position === 1 ? "slot-a" : "slot-b"
        const identity = createModelIdentity({ site: "arena",
          mode: section.mode, modality: section.modality,
          provider: slot, value: mention.label, name: mention.label })
        return freeze({ slot, position: mention.position,
          label: mention.label, kind: mention.kind,
          orchestratorChosen: mention.orchestratorChosen,
          modelIdentityId: identity.id })
      }))
      if (slots !== null && slots !== undefined
          && JSON.stringify([...slots].sort((a, b) =>
              String(a?.slot).localeCompare(String(b?.slot)))
              .map((slot) => slot?.label))
            !== JSON.stringify(mentionIdentities.map((m) => m.label)))
        throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
          "@ mentions disagree with slot labels; refusing to guess",
          { innerStage: "arena-identity-mentions" })
      return freeze({ ...base, kind: "side-by-side", entry: "@",
        orchestratorChosen: false, label: null, modelIdentityId: null,
        slots: mentionIdentities, mentions: mentionIdentities,
        attributionMapped: false, voteRequirement: "unknown",
        scopeKey: `arena-scope-${digest(JSON.stringify(
          ["arena", section.id, accountState, accountFingerprintHash, "@",
            mentionIdentities.map((m) => m.modelIdentityId)])).slice(0, 32)}` })
    }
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
        ["arena", section.id, accountState, accountFingerprintHash,
          slotIdentities.map((s) => s.modelIdentityId)])).slice(0, 32)}` })
  }
  const cleanLabel = cleanIdentityLabel(label)
  const classified = classifyArenaPickerLabel(cleanLabel)
  const modelIdentityId = mintModelIdentityId(section, "", cleanLabel)
  return freeze({ ...base, kind: classified.kind,
    orchestratorChosen: classified.orchestratorChosen,
    label: cleanLabel, modelIdentityId, slots: null,
    catalogueScopeKey: modelIdentityId === null ? null
      : modelScopeKey({ site: "arena", mode: section.mode,
        modality: section.modality, provider: "" }),
    scopeKey: `arena-scope-${digest(JSON.stringify(
      ["arena", section.mode, section.id, section.pickerFilter,
        accountState, accountFingerprintHash,
        modelIdentityId ?? digest(cleanLabel)]))
      .slice(0, 32)}` })
}

// Picker identity proof. Duplicate visible labels are ambiguous even
// when only one is selected: a label that names two rows names
// neither. A virtualized picker that has not been collected to
// completeness proves nothing about the selected row. Catalogue
// scope is part of the proof: the picker filter must be exactly
// this section's observed filter and the picker search query must
// be empty, or the rows are a narrowed/wrong-scope catalogue.
export function resolveArenaPickerIdentity(sectionValue, rawPicker, {
  selectedLabel = null, accountState = "unknown", composer = null,
  accountFingerprint = null
} = {}) {
  const section = arenaSection(sectionValue)
  if (section.pickerFilter === null)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      `${section.name} has no observed picker filter; a picker read `
      + "proves no identity for it")
  const picker = validateArenaPicker(rawPicker)
  if (picker.filter !== section.pickerFilter)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      `picker filter ${JSON.stringify(picker.filter)} does not prove `
      + `${section.name} catalogue scope (expected `
      + `${JSON.stringify(section.pickerFilter)})`)
  if (picker.searchQuery !== null)
    throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "picker search query narrows the catalogue; selected identity "
      + "scope unproven")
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
      "picker trigger label disagrees with the selected row",
      { innerStage: "arena-identity-trigger" })
  if (row.locked || row.disabled)
    throw switchError("BROWSER_ARENA_SECTION_LOCKED",
      "the selected picker row is locked or disabled", { stopKind: "locked" })
  return arenaSectionIdentity(section.id,
    { label: row.label, accountState, composer, accountFingerprint,
      pickerFilter: picker.filter })
}

// Collect a virtualized picker through the driver's scroll windows.
// Rows dedupe by rowKey when present; the same label under two keys,
// or one key changing label/state, is drift/ambiguity. Collection is
// bounded in windows and in total time (timeoutMs across every
// scroll, abortable via signal) and a repeated window without
// completeness fails closed instead of scrolling forever. A coded
// driver stop from a scroll keeps its exact code.
export async function collectArenaPicker(driver, initialPicker, {
  maxWindows = 16, timeoutMs = 60_000, signal = null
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
  const scopeFilter = picker.filter, scopeSearch = picker.searchQuery
  const absorb = (window) => {
    if (!window.open)
      throw switchError("BROWSER_ARENA_IDENTITY_UNPROVEN",
        "picker closed during collection; identity unproven")
    if (!window.virtualized)
      throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
        "picker stopped reporting virtualization during collection",
          { innerStage: "arena-identity-picker-scope" })
    if (window.filter !== scopeFilter
        || window.searchQuery !== scopeSearch)
      throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
        "picker filter/search scope changed during collection; "
        + "catalogue scope drifted",
        { innerStage: "arena-identity-picker-scope" })
    if (window.totalCount !== null) {
      if (provenTotal !== null && window.totalCount !== provenTotal)
        throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
          "picker total changed during collection; catalogue scope drifted",
          { innerStage: "arena-identity-picker-scope" })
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
          "a picker row changed identity or state between windows",
          { innerStage: "arena-identity-picker-scope" })
      const labelOwner = byLabel.get(labelKey)
      if (labelOwner && labelOwner !== key)
        throw switchError("BROWSER_ARENA_SECTION_AMBIGUOUS",
          `duplicate picker label ${JSON.stringify(row.label)} across windows`)
      byKey.set(key, row); byLabel.set(labelKey, key)
    }
    if (provenTotal !== null && byKey.size > provenTotal)
      throw switchError("BROWSER_ARENA_IDENTITY_DRIFT",
        "picker rows exceed the proven total; catalogue scope drifted",
          { innerStage: "arena-identity-picker-scope" })
    return true
  }
  absorb(picker)
  const deadline = Date.now() + sanitizeDriverTimeout(timeoutMs, 60_000)
  for (let window = 0; window < bound; window++) {
    if (provenTotal !== null && byKey.size >= provenTotal) break
    const remaining = deadline - Date.now()
    if (remaining <= 0)
      throw switchError("BROWSER_UI_TIMEOUT",
        "picker collection did not complete within its total "
        + "bound; " + ARENA_DRIVER_STOPS.BROWSER_UI_TIMEOUT.nextStep,
        { stopKind: "driver-timeout",
          nextStep: ARENA_DRIVER_STOPS.BROWSER_UI_TIMEOUT.nextStep })
    const next = await boundedDriverCall(
      () => driver.scrollPicker(),
      { timeoutMs: remaining, signal, label: "picker scroll" })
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
    totalCount: provenTotal ?? rows.length,
    filter: scopeFilter, searchQuery: scopeSearch, rows: freeze(rows) })
}

// Pure driver decision: given a target and one page observation,
// may the driver click, is it already there, or must it refuse
// (coded, nothing clicked)? This is the pre-activation scope gate
// switchTo() runs; it never touches a driver itself. Explicit
// owner choice is required for Auto here, and for a router label
// at identity verification after landing (the landed label is not
// known before the click, so it cannot be pre-authorized blindly).
export function decideArenaSectionSwitch({
  target: targetValue, observation, expectedFrom = null,
  explicitOwnerChoice = false, explicitModelLabel = null
} = {}) {
  let target
  try { target = arenaSection(targetValue) }
  catch (error) {
    return freeze({ action: "refuse", code: error.code,
      from: null, to: null, mode: null, modality: null,
      pickerFilter: null, composerSideBySide: false,
      reasons: freeze([error.message]) })
  }
  const base = { from: null, to: target.id, mode: null, modality: null,
    pickerFilter: target.pickerFilter, composerSideBySide: false }
  const refuse = (code, reasons, extra = {}) => freeze({
    ...base, ...extra, action: "refuse", code,
    reasons: freeze(reasons) })
  if (target.requiresExplicitOwnerChoice && explicitOwnerChoice !== true)
    return refuse("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
      [`${target.name} is orchestrator-chosen; only an explicit `
        + "owner choice may select it, never inference"])
  let obs
  try { obs = validateArenaObservation(observation) }
  catch (error) { return refuse(error.code, [error.message]) }
  const scope = { from: obs.section, mode: obs.mode,
    modality: obs.modality,
    composerSideBySide: obs.composer?.sideBySideActive === true }
  const stop = classifyArenaStop(obs)
  if (stop) return refuse(stop.code, [`stop:${stop.kind}`], scope)
  if (obs.accountState === "signed-in" && !obs.accountFingerprint)
    return refuse("BROWSER_ARENA_IDENTITY_UNPROVEN",
      ["signed-in account identity is unknown (no opaque account "
        + "fingerprint); refusing to switch under an unbound account"],
      scope)
  if (obs.composer?.sideBySideActive)
    return refuse("BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
      ["\"@\" composer side-by-side is active inside "
        + `${obs.modality ?? "an unproven modality"}; clear it `
        + "between turns before switching section"], scope)
  if (!obs.section)
    return refuse("BROWSER_ARENA_WRONG_SECTION",
      ["active section unproven; refusing to switch from an "
        + "unknown section"], scope)
  const source = SECTION_BY_ID.get(obs.section)
  if (expectedFrom !== null) {
    let expected
    try { expected = arenaSection(expectedFrom) }
    catch (error) { return refuse(error.code, [error.message], scope) }
    if (expected.id !== source.id)
      return refuse("BROWSER_ARENA_SECTION_DRIFT",
        [`expected to switch from ${expected.id} but observed `
          + `${source.id}; nothing was clicked`], scope)
  }
  if (obs.turnState === "dispatched-uncertain")
    return refuse("BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
      ["an uncertain dispatched turn blocks switching and is "
        + "never resent"], scope)
  if (obs.turnState !== "between-turns" || obs.busy || obs.draftPresent
      || obs.attachmentPresent)
    return refuse("BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
      [`section transitions happen only between turns (observed `
        + `${obs.turnState}${obs.busy ? ", busy" : ""}`
        + `${obs.draftPresent ? ", unsent draft present" : ""}`
        + `${obs.attachmentPresent ? ", foreign attachment present" : ""})`], scope)
  const verdict = evaluateArenaSection(source.id, obs)
  if (!verdict.ok)
    return refuse(verdict.ambiguous
      ? "BROWSER_ARENA_SECTION_AMBIGUOUS"
      : "BROWSER_ARENA_WRONG_SECTION", verdict.reasons, scope)
  if (source.id === target.id) {
    // Already-there router label is known before any click, so the
    // explicit exact-label gate applies in the decision itself.
    if (obs.selectedLabel
        && classifyArenaPickerLabel(obs.selectedLabel).orchestratorChosen
        && !(explicitOwnerChoice === true
          && explicitModelLabel === obs.selectedLabel))
      return refuse("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
        ["router label is orchestrator-chosen; only an explicit "
          + "owner choice of that exact label may select it, "
          + "never inference"], scope)
    return freeze({ ...base, ...scope, action: "already-there",
      code: null, reasons: freeze([]) })
  }
  const controls = obs.candidates.filter((c) => c.section === target.id)
  if (controls.length === 0)
    return refuse("BROWSER_ARENA_SECTION_UNMAPPED",
      [`no ${target.name} modality control is proven in the `
        + "observation; failing closed"], scope)
  if (controls.length > 1)
    return refuse("BROWSER_ARENA_SECTION_AMBIGUOUS",
      [`duplicate ${target.name} modality controls; refusing to `
        + "guess which to click"], scope)
  if (controls[0].locked || controls[0].disabled)
    return refuse("BROWSER_ARENA_SECTION_LOCKED",
      [`the ${target.name} modality control is locked or disabled`],
      scope)
  if (controls[0].label !== target.name
      && !(target.id === "search" && controls[0].label === "Search"))
    return refuse("BROWSER_ARENA_SECTION_AMBIGUOUS",
      [`target control label ${JSON.stringify(controls[0].label)} `
        + `does not exactly name ${target.name}`], scope)
  return freeze({ ...base, ...scope, action: "switch", code: null,
    reasons: freeze([]) })
}

// ---- switcher ---------------------------------------------------------
const SNAPSHOT_KEYS = new Set([
  "version", "kind", "switchId", "phase", "from", "to", "turnSequence",
  "dispatchState", "activationAttempted", "announced", "stopKind",
  "accountState", "identityScopeHash", "fixture", "updatedAt",
  "checkpointPhase", "integrity",
  // v2: explicit owner choice is a flag plus a hash of the exact
  // router label; the label itself never rides in a snapshot.
  "explicitOwnerChoice", "explicitModelLabelHash",
  // v3: hash of the opaque account fingerprint binding the switch
  // to one account/profile; never the fingerprint or a raw ID.
  "accountFingerprintHash"
])
const DISPATCH_STATES = new Set(["not-dispatched", "dispatched", "uncertain"])
const STOP_KINDS = new Set(["challenge", "terms-gate", "rate-limited", "locked",
  "login-required", "identity-unproven", "announce-failed", "unknown",
  "access-denied", "site-error", "terms-required",
  // Precise driver stops (ARENA_DRIVER_STOPS): checkpointed exactly,
  // never flattened to unknown/identity-unproven.
  "catalogue-incomplete", "catalogue-ambiguous", "catalogue-empty",
  "model-unavailable", "layout-changed", "driver-timeout", "cancelled"])
const CHECKPOINT_PHASE_BY_STOP = {
  challenge: "paused-challenge", "login-required": "paused-login",
  // Terms stops pause for a human choice exactly like lifecycle
  // and checkpoint.mjs; never failed-resumable (which would invite
  // an automatic retry past a Terms gate).
  "terms-gate": "paused-terms", "terms-required": "paused-terms"
}

export class ArenaSectionSwitcher {
  #driver; #mapped; #fixture; #onEvent; #clock; #idgen; #maxVerifyReads
  #driverTimeoutMs = ARENA_DRIVER_TIMEOUT_MS
  #driverAbsent = false
  #phase = "idle"; #current = null; #pending = null; #lastIdentity = null
  #inFlight = false; #verified = false
  // Restored snapshots are untrusted (unkeyed integrity): resume
  // needs explicit owner re-authorization in the live call, and
  // snapshot-carried explicit-choice claims are cleared on restore.
  #restoredUntrusted = false
  // True only inside a fresh switchTo carrying explicit owner
  // re-authorization: that call may establish an account binding
  // from live identity verification (distrust clears only when
  // verification succeeds). Resume/guard never set it, so an
  // unbound restored pending switch still never clicks/verifies.
  #restoredSwitchReauthorized = false
  #boundAccountFingerprintHash = null
  // H76-4: an activateSection whose bounded await timed out (or
  // was cancelled) may still land afterwards and move the page to
  // `to` at any moment. While this record exists dispatch is never
  // eligible: unsettled, guard/switch/resume refuse outright (an
  // observation taken now proves nothing about the section once
  // the click lands); settled, eligibility stays off until the
  // next guard/switch/resume re-observes the live section after
  // the landing and reconciles it. Abandonment never clears it.
  #lateActivation = null

  // sections: { [sectionId]: { mapped, evidenceSource } }. A section
  // is switchable only when mapped with signed-in owner-machine
  // evidence, or with synthetic-fixture evidence in explicit fixture
  // mode. Anything else is unmapped and fails closed; fixture mode
  // can never dispatch even for Text/Code.
  // driverTimeoutMs bounds every single driver call (observe,
  // activateSection) and the total picker collection, so no switch
  // path awaits a wedged driver forever.
  constructor({ driver, sections = {}, fixture = false, onEvent = null,
    clock = Date.now, idgen = randomUUID, maxVerifyReads = 3,
    driverAbsent = false, driverTimeoutMs = ARENA_DRIVER_TIMEOUT_MS } = {}) {
    if (!Number.isFinite(driverTimeoutMs) || driverTimeoutMs <= 0)
      throw switchError("BROWSER_ARENA_DRIVER_INVALID",
        "driverTimeoutMs must be a positive finite bound")
    if (typeof driverAbsent !== "boolean")
      throw switchError("BROWSER_ARENA_DRIVER_INVALID",
        "driverAbsent must be boolean")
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
    this.#driverAbsent = driverAbsent
    // An absent driver verifies nothing: claimed section evidence
    // without a driver is not a map, and fixture claims do not
    // turn absence into a fixture.
    this.#fixture = !driverAbsent && fixture === true
    this.#onEvent = onEvent
    this.#clock = clock
    this.#idgen = idgen
    this.#maxVerifyReads = Math.min(Math.max(1, Math.floor(maxVerifyReads)), 10)
    this.#driverTimeoutMs = sanitizeDriverTimeout(
      driverTimeoutMs, ARENA_DRIVER_TIMEOUT_MS)
    const knownKeys = new Set([...SECTION_ALIASES.keys()])
    for (const key of Object.keys(sections))
      if (!knownKeys.has(key))
        throw switchError("BROWSER_ARENA_DRIVER_INVALID",
          `unknown Arena section evidence key ${JSON.stringify(key)}`)
    this.#mapped = new Map(ARENA_SECTIONS.map((section) => {
      const spellings = [section.id, section.name,
        ...(section.id === "search" ? ["Search"] : [])]
        .map((key) => sections[key]).filter((v) => v !== undefined)
      // Dual spellings must agree exactly; neither silently wins.
      if (spellings.some((v) => JSON.stringify(v)
          !== JSON.stringify(spellings[0])))
        throw switchError("BROWSER_ARENA_DRIVER_INVALID",
          `conflicting section evidence for ${section.id}`)
      const config = spellings[0] ?? null
      if (config !== null && (!isObject(config)
          || Object.keys(config).some((key) =>
            !["mapped", "evidenceSource"].includes(key))
          || (config.mapped !== undefined
            && typeof config.mapped !== "boolean")
          || (config.evidenceSource !== undefined
            && typeof config.evidenceSource !== "string")))
        throw switchError("BROWSER_ARENA_DRIVER_INVALID",
          `section evidence for ${section.id} is malformed`)
      // Candidate structural driver (arena-driver.mjs): role/name
      // locators from signed-in structural evidence, enabled per
      // page only when every locator validates uniquely. It maps
      // ONLY the Chat+Text/Code agent candidates; Web Search/Image/
      // Video/Auto stay explicit-only/unmapped here, fixture mode
      // can never use it, and liveChatVerified stays false.
      const evidenceOk = config?.evidenceSource === "signed-in-owner-machine"
        || (this.#fixture && config?.evidenceSource === "synthetic-fixture")
        || (!this.#fixture
          && config?.evidenceSource === "candidate-structural"
          && section.agentCandidate)
      return [section.id, !this.#driverAbsent
        && config?.mapped === true && evidenceOk]
    }))
  }

  get phase() { return this.#phase }
  get currentSection() { return this.#current }
  get fixture() { return this.#fixture }
  get driverAbsent() { return this.#driverAbsent }
  // Exact production refusal: no reviewed signed-in section driver
  // exists, so switch/guard/assert/resume refuse before any driver
  // touch, click or dispatch, with no guessed selectors.
  #requireDriver() {
    if (this.#driverAbsent)
      throw switchError("BROWSER_MAPPING_REQUIRED",
        "Arena has no reviewed signed-in section/lifecycle driver or map; "
        + "failing closed without guessed selectors, nothing was dispatched",
        { snapshot: this.snapshot() })
  }
  // H61-1: a checkpointed uncertain (dispatched-unknown) turn is
  // terminal for every laundering path: resume (completed phase
  // included), switchTo (any target, any phase) and abandon must
  // refuse with this exact refusal and leave the pending record
  // untouched, so the turn can never become resendable or
  // dispatch-eligible again. dispatched:null is the honest stamp
  // (it may have landed); never false, never not-dispatched.
  #uncertainTurnRefusal(action) {
    return switchError("BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
      `the checkpointed turn is uncertain (dispatched-unknown); `
      + `${action} cannot clear, resume or abandon it into a `
      + "resendable state; it is reconciled from evidence first "
      + "and is never resent",
      { snapshot: this.snapshot(), dispatched: null,
        innerStage: "arena-uncertain-turn",
        nextStep: "check the Arena thread for the dispatched turn "
          + "and reconcile it from evidence; do not resend it" })
  }
  #refuseUncertainTurn(action) {
    if (this.#pending?.dispatchState === "uncertain") {
      this.#verified = false
      throw this.#uncertainTurnRefusal(action)
    }
  }
  // H76-4 gate, run before the first live observation of every
  // guard/switch/resume: an unsettled late activation refuses
  // with the exact why/where/next step (the click may still land
  // and move the page, so no observation or eligibility proof
  // taken now can be trusted at dispatch); a settled one is
  // reconciled by this operation's live re-observation, which is
  // the only proof that can re-establish eligibility.
  #reconcileLateActivation(action) {
    const late = this.#lateActivation
    if (!late) return
    if (late.settled) { this.#lateActivation = null; return }
    this.#verified = false
    throw switchError("BROWSER_ARENA_SWITCH_UNCERTAIN",
      `an earlier activation of the ${late.to} section timed out `
      + "and may still land; "
      + `${action} cannot verify or dispatch until it settles, `
      + "because the page section can still change under any "
      + "proof taken now; nothing was dispatched or resent",
      { snapshot: this.snapshot(), stopKind: "driver-timeout",
        innerStage: "arena-modality-settle",
        nextStep: "check the Arena tab in the browser window, wait "
          + "for the section to settle, then retry so the live "
          + "section and model are re-verified before dispatch; "
          + "do not dispatch under the previously guarded section" })
  }
  // Record a timed-out/cancelled activation's still-pending driver
  // promise. Settlement (landed or failed) invalidates any cached
  // verification at once; the record itself stays until a live
  // guard/switch/resume re-observes the section after it.
  #trackLateActivation(to, promise) {
    const late = { to, settled: false }
    this.#lateActivation = late
    this.#verified = false
    const settle = () => {
      if (late.settled) return
      late.settled = true
      this.#verified = false
      this.#emit({ type: "arena-section-activation-late-settled",
        to })
    }
    Promise.resolve(promise).then(settle, settle)
  }
  isMapped(sectionValue) { return this.#mapped.get(arenaSection(sectionValue).id) }
  // Dispatch eligibility is narrower than switchability: mapped,
  // non-fixture, agent candidate, currently verified in that section
  // under a completed verification/switch naming that section.
  // guardDispatch success establishes exactly this state, so the
  // two can never disagree about a guarded section.
  dispatchEligible(sectionValue) {
    const section = arenaSection(sectionValue)
    return !this.#driverAbsent && !this.#fixture && !this.#restoredUntrusted
      && !this.#lateActivation
      && section.agentCandidate
      && this.#mapped.get(section.id) && this.#current === section.id
      && this.#phase === "completed" && this.#verified
      && this.#pending?.dispatchState !== "uncertain"
      && this.#pending?.to === section.id
  }

  snapshot() {
    const pending = this.#pending
    const body = {
      version: 3, kind: "arena-section-switch",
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
      explicitOwnerChoice: pending?.explicitOwnerChoice ?? false,
      // Coherence: a label hash may ride only under an explicit
      // owner choice; restore rejects the combination otherwise,
      // so never emit it (explicit-false clears the label).
      explicitModelLabelHash: pending?.explicitOwnerChoice === true
        ? (pending.explicitModelLabel
          ? digest(pending.explicitModelLabel)
          : pending.explicitModelLabelHash ?? null)
        : null,
      accountFingerprintHash: pending?.accountFingerprintHash
        ?? this.#boundAccountFingerprintHash,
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
    const bad = (detail) => switchError("BROWSER_ARENA_SNAPSHOT_INVALID",
      detail, { innerStage: "arena-snapshot-restore",
        nextStep: "the saved Arena snapshot was not trusted, repaired or replayed; start a new conversation explicitly or reselect the Arena section" })
    if (!isObject(snapshot)) throw bad("snapshot must be an object")
    for (const key of Object.keys(snapshot))
      if (!SNAPSHOT_KEYS.has(key)) throw bad(`snapshot has unknown field ${key}`)
    const { integrity, ...body } = snapshot
    if (typeof integrity !== "string"
      || digest(JSON.stringify(body)) !== integrity)
      throw bad("snapshot integrity mismatch; never silently repaired")
    // v1 snapshots restore with no explicit choice recorded (router/
    // Auto resume then needs a fresh explicit choice); v2 carries
    // the flag + label hash; v3 adds the account fingerprint hash.
    // A body smuggling another version's fields, or missing its
    // own, is malformed. Pre-v3 snapshots carry no account
    // binding: they restore for inspection/abandonment but resume
    // fails closed (unknown account), never clicks or verifies.
    if (![1, 2, 3].includes(body.version)
        || body.kind !== "arena-section-switch")
      throw bad("unsupported snapshot version or kind")
    if (body.version === 1 && ("explicitOwnerChoice" in body
        || "explicitModelLabelHash" in body
        || "accountFingerprintHash" in body))
      throw bad("v1 snapshot carries v2/v3 fields")
    if (body.version === 2 && "accountFingerprintHash" in body)
      throw bad("v2 snapshot carries the v3 account-binding field")
    if (body.version === 3 && body.accountFingerprintHash !== null
        && !/^[a-f0-9]{64}$/.test(body.accountFingerprintHash ?? ""))
      throw bad("accountFingerprintHash must be a SHA-256 hash or null")
    if (body.version >= 2 && (typeof body.explicitOwnerChoice !== "boolean"
        || (body.explicitModelLabelHash !== null
          && !/^[a-f0-9]{64}$/.test(body.explicitModelLabelHash ?? ""))
        || (body.explicitModelLabelHash !== null
          && body.explicitOwnerChoice !== true)))
      throw bad("explicit-choice snapshot fields are malformed")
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
    if (body.phase === "stalled" && (!body.switchId || !body.from
        || !body.to || body.stopKind === null))
      throw bad("a stalled snapshot needs switch identity and a stop kind")
    const switcher = new ArenaSectionSwitcher(deps)
    switcher.#restoredUntrusted = true
    switcher.#boundAccountFingerprintHash =
      body.accountFingerprintHash ?? null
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
        accountState: body.accountState,
        accountFingerprintHash: body.accountFingerprintHash ?? null,
        // Snapshot-carried explicit choice is forgeable (unkeyed
        // integrity): cleared, so router/Auto resume needs a fresh
        // explicit owner choice in the live call.
        explicitOwnerChoice: false,
        explicitModelLabel: null,
        explicitModelLabelHash: null
      }
    }
    return switcher
  }

  async #observe() {
    let raw
    try {
      raw = await boundedDriverCall(() => this.#driver.observe(),
        { timeoutMs: this.#driverTimeoutMs, label: "observe" })
    } catch (error) { throw this.#driverFailure(error) }
    return validateArenaObservation(raw)
  }
  // A coded driver failure keeps its exact code, precise stopKind
  // and next step (ARENA_DRIVER_STOPS): Terms human choice,
  // catalogue incomplete/ambiguous/empty, model unavailable and
  // layout changed are owner-actionable stops, never collapsed to
  // switch-uncertain. The code may ride on error.code (candidate
  // driver) or as the message head (catalogue/layout errors); both
  // present but disagreeing is malformed and fails closed. Raw page
  // text never rides through. Only a failure with no allowlisted
  // code becomes BROWSER_ARENA_SWITCH_UNCERTAIN.
  #driverFailure(error) {
    const head = typeof error?.message === "string"
      ? error.message.match(/^([A-Z][A-Z0-9_]{2,63})(?::|\s|$)/)?.[1]
        ?? null : null
    const coded = typeof error?.code === "string"
      && ARENA_SWITCH_CODES.includes(error.code) ? error.code : null
    const headed = head && ARENA_SWITCH_CODES.includes(head) ? head : null
    const code = coded && headed && coded !== headed
      ? "BROWSER_ARENA_SWITCH_UNCERTAIN"
      : coded ?? headed ?? "BROWSER_ARENA_SWITCH_UNCERTAIN"
    const stop = ARENA_DRIVER_STOPS[code] ?? null
    const nextStep = stop?.nextStep
      ?? "check the browser window, then resume so the section is "
        + "re-verified before any further click; nothing was "
        + "dispatched or resent"
    return switchError(code,
      `the section driver stopped (${stop?.stopKind ?? "unknown"}); `
      + `${nextStep}; nothing was resent or retried`,
      { stopKind: stop?.stopKind ?? "unknown", nextStep,
        snapshot: this.snapshot() })
  }
  #emit(event) { this.#onEvent?.(freeze({ ...event, at: this.#clock(),
    fixture: this.#fixture })) }
  #stall(stopKind, code, detail, extra = {}) {
    this.#phase = "stalled"
    this.#verified = false
    if (this.#pending) this.#pending.stopKind = stopKind
    const snapshot = this.snapshot()
    this.#emit({ type: "arena-section-switch-stalled",
      switchId: this.#pending?.switchId ?? null,
      from: this.#pending?.from ?? null, to: this.#pending?.to ?? null,
      stopKind, code })
    throw switchError(code, detail,
      { stopKind, snapshot, nextStep: extra.nextStep ?? null })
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
      this.#verified = false
      throw this.#uncertainTurnRefusal("section switching")
    }
    if (obs.turnState !== "between-turns" || obs.busy || obs.draftPresent
      || obs.attachmentPresent)
      throw switchError("BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
        `section transitions happen only between turns (observed ${obs.turnState}`
        + `${obs.busy ? ", busy" : ""}${obs.draftPresent ? ", unsent draft present" : ""}${obs.attachmentPresent ? ", foreign attachment present" : ""})`,
        { snapshot: this.snapshot() })
  }
  #stopIfPresent(obs) {
    const stop = classifyArenaStop(obs)
    if (stop) this.#stall(stop.kind, stop.code,
      `section switch stopped: ${stop.kind}; owner action ${stop.action}, no automatic retry`,
      { nextStep: ARENA_DRIVER_STOPS[stop.code]?.nextStep ?? null })
  }
  // "@" composer side-by-side blocks switching/dispatch while
  // active: it is composer state inside the underlying modality,
  // and carrying it across a modality click (or dispatching it as
  // a single model) would mis-scope the turn. Clear it between
  // turns in the visible UI first; the driver never clears it.
  #requireComposerClear(obs) {
    if (obs.composer?.sideBySideActive)
      throw switchError("BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
        "\"@\" composer side-by-side is active inside "
        + `${obs.modality ?? "an unproven modality"}; it is composer `
        + "state, not a section, and blocks section switching and "
        + "single-model dispatch until cleared between turns",
        { snapshot: this.snapshot() })
  }
  // Account binding: the observed fingerprint hash must match the
  // hash bound at switch start / in the checkpoint. Unknown
  // (signed-in without fingerprint, or an unbound restored
  // snapshot) and changed accounts fail closed; a binding is
  // established only from a live observation in this process,
  // never from restored snapshot state.
  #requireAccountBinding(obs) {
    const hash = arenaAccountFingerprintHash(obs.accountFingerprint)
    const bound = this.#pending?.accountFingerprintHash
      ?? this.#boundAccountFingerprintHash
    const fail = (code, detail) => {
      this.#verified = false
      if (this.#pending) this.#stall("identity-unproven", code, detail)
      throw switchError(code, detail, { snapshot: this.snapshot(),
        innerStage: "arena-identity-account" })
    }
    if (hash === null)
      fail("BROWSER_ARENA_IDENTITY_UNPROVEN",
        "signed-in account identity is unknown (no opaque account "
        + "fingerprint); failing closed without clicking or dispatching")
    if (bound !== null && hash !== bound)
      fail("BROWSER_ARENA_IDENTITY_DRIFT",
        "account identity changed; the checkpoint/identity scope "
        + "cannot carry across accounts")
    if (bound === null && this.#restoredUntrusted
        && !this.#restoredSwitchReauthorized)
      fail("BROWSER_ARENA_IDENTITY_UNPROVEN",
        "restored snapshot carries no account binding; unknown "
        + "account identity fails closed and cannot be established "
        + "from untrusted snapshot state")
    if (this.#pending && !this.#pending.accountFingerprintHash)
      this.#pending.accountFingerprintHash = hash
    this.#boundAccountFingerprintHash = hash
    return hash
  }
  #verdictCode(verdict) {
    return verdict.composerSideBySide
      ? "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE"
      : verdict.ambiguous
        ? "BROWSER_ARENA_SECTION_AMBIGUOUS"
        : "BROWSER_ARENA_WRONG_SECTION"
  }
  // Normalize an explicit owner choice from call options, falling
  // back to the checkpointed pending choice. A label without the
  // explicit flag authorizes nothing.
  #explicitChoice({ explicitOwnerChoice, explicitModelLabel } = {}) {
    if (explicitOwnerChoice !== undefined
        && typeof explicitOwnerChoice !== "boolean")
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "explicitOwnerChoice must be boolean")
    let label = null
    if (explicitModelLabel !== undefined && explicitModelLabel !== null) {
      try { label = labelField(explicitModelLabel, "explicitModelLabel",
        { nullable: false }) }
      catch {
        throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
          "explicitModelLabel must be a bounded non-empty label")
      }
      if (isPlaceholderModelLabel(label))
        throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
          "explicitModelLabel is placeholder text, not a picker label")
    }
    const pending = this.#pending
    return freeze({
      ownerChoice: explicitOwnerChoice === true
        || (explicitOwnerChoice === undefined
          && pending?.explicitOwnerChoice === true),
      modelLabel: explicitOwnerChoice === true ? label
        : explicitOwnerChoice === false ? null
        : pending?.explicitModelLabel ?? null,
      modelLabelHash: explicitOwnerChoice === true && label
        ? digest(label)
        : explicitOwnerChoice === false ? null
        : pending?.explicitModelLabelHash ?? null
    })
  }
  #recordExplicitChoice(explicit) {
    if (!this.#pending) return
    this.#pending.explicitOwnerChoice = explicit.ownerChoice
    this.#pending.explicitModelLabel = explicit.modelLabel
    this.#pending.explicitModelLabelHash = explicit.modelLabelHash
  }
  // Explicit Max Router / Auto gate at identity verification: an
  // orchestrator-chosen identity is usable only under an explicit
  // owner choice, and a router label only under that exact label.
  #requireExplicitIdentity(section, identity, explicit) {
    if (!identity.orchestratorChosen) return
    const authorized = explicit.ownerChoice && (section.id === "auto"
      || (identity.label !== null
        && (explicit.modelLabel === identity.label
          || explicit.modelLabelHash === digest(identity.label))))
    if (authorized) return
    const detail = section.id === "auto"
      ? "Auto is orchestrator-chosen; only an explicit owner choice "
        + "may select it, never inference"
      : "router label is orchestrator-chosen; only an explicit owner "
        + "choice of that exact label may select it, never inference"
    if (this.#pending && ["requested", "source-verified", "activating",
      "target-verifying", "announcing", "stalled"].includes(this.#phase))
      this.#stall("identity-unproven",
        "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", detail)
    throw switchError("ARENA_ROUTER_REQUIRES_OWNER_CHOICE", detail,
      { snapshot: this.snapshot() })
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
    this.#requireDriver()
    this.#verified = false
    this.#restoredSwitchReauthorized = false
    const expected = arenaSection(expectedValue)
    this.#requireMapped(expected)
    const obs = await this.#observe()
    const verdict = evaluateArenaSection(expected.id, obs)
    // Observational only: a stop/drift verdict throws coded but
    // never stalls, drifts or rewrites a healthy pending/completed
    // record (that used to brick idle/completed state into an
    // identity-less stalled snapshot). #verified stays false, so
    // dispatch eligibility is off until guard/resume re-verifies.
    if (!verdict.ok) {
      if (verdict.stop)
        throw switchError(verdict.stop.code,
          `section assertion stopped: ${verdict.stop.kind}; owner action ${verdict.stop.action}, no automatic retry`,
          { stopKind: verdict.stop.kind, snapshot: this.snapshot() })
      if (verdict.wrongSection && this.#current === expected.id)
        throw switchError("BROWSER_ARENA_SECTION_DRIFT",
          `section drifted from ${expected.id} to ${verdict.observed}; dispatch blocked, no corrective click attempted`,
          { snapshot: this.snapshot() })
      throw switchError(this.#verdictCode(verdict),
        verdict.reasons.join("; "), { snapshot: this.snapshot() })
    }
    if (this.#boundAccountFingerprintHash !== null
        || this.#pending?.accountFingerprintHash)
      this.#requireAccountBinding(obs)
    // Never overwrite current under a pending record naming a
    // different section: the snapshot would describe the old
    // section while current claimed the new one.
    if (!this.#pending || this.#pending.to === expected.id)
      this.#current = expected.id
    return verdict
  }

  // Pre-dispatch guard: section, mapping, stops, between-turns and
  // identity must all hold for THIS section. Returns the scoped
  // identity; throws coded otherwise. This never sends anything.
  async guardDispatch(expectedValue, options = {}) {
    return this.#exclusive(() => this.#guardDispatch(expectedValue, options))
  }
  async #guardDispatch(expectedValue, options = {}) {
    this.#requireDriver()
    this.#restoredSwitchReauthorized = false
    const explicit = this.#explicitChoice(options)
    this.#verified = false
    // A restored snapshot is untrusted (unkeyed integrity): the
    // guard may verify dispatch only under explicit owner
    // re-authorization in THIS live call, exactly like resume.
    // Without it a forged completed snapshot with a matching
    // fingerprint could launder itself into dispatch eligibility.
    if (options.explicitOwnerReauthorization !== undefined
        && typeof options.explicitOwnerReauthorization !== "boolean")
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "explicitOwnerReauthorization must be boolean")
    if (this.#restoredUntrusted
        && options.explicitOwnerReauthorization !== true)
      throw switchError(
        "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
        "restored Arena switch snapshot is untrusted (unkeyed "
        + "integrity); explicit owner re-authorization is required "
        + "before the guard may verify dispatch",
        { snapshot: this.snapshot() })
    const expected = arenaSection(expectedValue)
    this.#requireMapped(expected)
    if (this.#fixture || !expected.agentCandidate)
      throw switchError("BROWSER_ARENA_SECTION_UNMAPPED",
        `${expected.name} is not dispatch-eligible${this.#fixture ? " in fixture mode" : ""}; switching there never enables dispatch`,
        { snapshot: this.snapshot() })
    // A guard is a stay verification, never a resume bypass: an
    // unresolved switch (mid-switch, stalled, failed, drifted) or a
    // checkpointed uncertain turn refuses here and must be resumed,
    // abandoned or reconciled first. The stalled states a guard
    // may retry are its own already-there verification stall and
    // an identity-unproven stall naming this section: guarding
    // never clicks, it only re-observes section/identity live, so
    // a changed/unknown account keeps reporting its identity code
    // (never a generic conflict) and a restored account re-proves.
    this.#refuseUncertainTurn("the dispatch guard")
    this.#reconcileLateActivation("the dispatch guard")
    // An identity-unproven stall may be re-observed by the guard
    // only when completing it stays coherent: an already-there
    // verification (from === to) or an announced switch. An
    // unannounced from !== to switch must resume/announce first;
    // the guard never completes (and persists) an unannounced
    // switch that restore would reject.
    const verificationStall = this.#phase === "stalled"
      && (!this.#pending || (this.#pending.from === expected.id
        && this.#pending.to === expected.id)
        || (this.#pending.stopKind === "identity-unproven"
          && this.#pending.to === expected.id
          && (this.#pending.from === expected.id
            || this.#pending.announced === true)))
    // Narrow exception: a pre-activation switch request (nothing
    // clicked yet) may be superseded by explicitly guarding its
    // source section as a stay; success replaces the request with
    // the live verification, failure leaves it resumable.
    const unclickedSource = ["requested", "source-verified"]
        .includes(this.#phase)
      && this.#pending?.activationAttempted === false
      && this.#pending?.from === expected.id
    if (!["idle", "completed"].includes(this.#phase)
        && !verificationStall && !unclickedSource)
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        `a section switch is ${this.#phase}; resume or abandon it explicitly before guarding dispatch`,
        { snapshot: this.snapshot() })
    // Checkpoint an idle guard as an already-there verification so
    // a stop/uncertain stall snapshots resumably (like switchTo's
    // already-there path); a plain refusal removes it again, so a
    // wrong-section guard never blocks a later real switch.
    const createdPending = this.#phase === "idle" && !this.#pending
    if (createdPending) this.#pending = {
      switchId: this.#idgen(), from: expected.id, to: expected.id,
      turnSequence: null, dispatchState: "not-dispatched",
      activationAttempted: false, announced: false, stopKind: null,
      accountState: "unknown",
      explicitOwnerChoice: explicit.ownerChoice,
      explicitModelLabel: explicit.ownerChoice
        ? explicit.modelLabel : null,
      explicitModelLabelHash: explicit.ownerChoice
        ? explicit.modelLabelHash : null }
    try {
      const obs = await this.#observe()
      if (createdPending) this.#pending.accountState = obs.accountState
      this.#stopIfPresent(obs)
      const verdict = evaluateArenaSection(expected.id, obs)
      if (!verdict.ok)
        throw switchError(this.#verdictCode(verdict),
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      this.#requireBetweenTurns(obs)
      const identity = await this.#identityFromObservation(
        expected, obs, explicit)
      // Success establishes the completed state dispatchEligible
      // reads: keep a matching completed/verification pending (its
      // announced-switch history included), replace a stale pending
      // naming another section with this live verification.
      if (!this.#pending || this.#pending.to !== expected.id)
        this.#pending = {
          switchId: this.#idgen(), from: expected.id, to: expected.id,
          turnSequence: null, dispatchState: "not-dispatched",
          activationAttempted: false, announced: false, stopKind: null,
          accountState: obs.accountState,
          explicitOwnerChoice: explicit.ownerChoice,
          explicitModelLabel: explicit.ownerChoice
            ? explicit.modelLabel : null,
          explicitModelLabelHash: explicit.ownerChoice
            ? explicit.modelLabelHash : null }
      else if (explicit.ownerChoice) this.#recordExplicitChoice(explicit)
      this.#pending.stopKind = null
      this.#pending.accountState = obs.accountState
      this.#current = expected.id
      this.#lastIdentity = identity
      this.#phase = "completed"
      this.#verified = true
      this.#restoredUntrusted = false
    this.#restoredSwitchReauthorized = false
      this.#restoredSwitchReauthorized = false
      return freeze({ section: expected.id, identity,
        dispatchEligible: this.dispatchEligible(expected.id) })
    } catch (error) {
      if (createdPending && this.#pending?.dispatchState === "uncertain") {
        this.#phase = "stalled"
        this.#pending.stopKind ??= "unknown"
      } else if (createdPending && this.#phase !== "stalled") {
        this.#pending = null
        this.#phase = "idle"
      } else throw error
      // The error snapshot was taken before this cleanup/checkpoint
      // transition; refresh it so it always round-trips restore().
      if (error && typeof error === "object" && "snapshot" in error)
        Object.defineProperty(error, "snapshot",
          { value: this.snapshot(), configurable: true })
      throw error
    }
  }

  async #identityFromObservation(section, obs, explicit) {
    if (obs.accountState !== "signed-in")
      this.#stall("login-required", "BROWSER_LOGIN_REQUIRED",
        "Arena identity requires a proven signed-in account state")
    this.#requireAccountBinding(obs)
    this.#requireComposerClear(obs)
    let identity
    try {
      if (section.id === "auto")
        identity = arenaSectionIdentity("auto",
          { label: obs.selectedLabel, accountState: obs.accountState,
            accountFingerprint: obs.accountFingerprint,
            composer: obs.composer })
      else if (section.id === "side-by-side")
        identity = arenaSectionIdentity("side-by-side",
          { slots: obs.slots, mentions: obs.mentions,
            composer: obs.composer, accountState: obs.accountState,
            accountFingerprint: obs.accountFingerprint })
      else if (obs.picker) {
        const picker = await collectArenaPicker(this.#driver, obs.picker,
          { timeoutMs: this.#driverTimeoutMs })
        identity = resolveArenaPickerIdentity(section.id, picker,
          { selectedLabel: obs.selectedLabel,
            accountState: obs.accountState,
            accountFingerprint: obs.accountFingerprint,
            composer: obs.composer })
      } else
        identity = arenaSectionIdentity(section.id,
          { label: obs.selectedLabel, accountState: obs.accountState,
            accountFingerprint: obs.accountFingerprint,
            composer: obs.composer })
    } catch (error) {
      // A coded driver stop during picker collection (Terms human
      // choice, catalogue incomplete/ambiguous/empty, model
      // unavailable, layout changed, driver timeout) stalls with
      // its exact code/stopKind/next step; its message text is
      // page-adjacent and never echoed.
      const driverStop = ARENA_DRIVER_STOPS[error?.code] ?? null
      if (driverStop && error.code !== "BROWSER_ARENA_SECTION_LOCKED")
        this.#stall(driverStop.stopKind, error.code,
          `section identity stopped (${driverStop.stopKind}); `
          + `${driverStop.nextStep}; nothing was dispatched or resent`,
          { nextStep: driverStop.nextStep })
      if (error?.code === "BROWSER_ARENA_SECTION_LOCKED")
        this.#stall("locked", error.code, error.message,
          { nextStep: driverStop?.nextStep ?? null })
      if (error?.code === "BROWSER_ARENA_SECTION_AMBIGUOUS"
        || error?.code === "BROWSER_ARENA_IDENTITY_DRIFT")
        throw switchError(error.code, error.message,
          { snapshot: this.snapshot() })
      const known = ARENA_SWITCH_CODES.includes(error?.code)
      this.#stall("identity-unproven",
        known ? error.code : "BROWSER_ARENA_IDENTITY_UNPROVEN",
        known ? error.message : "section identity unproven")
    }
    this.#requireExplicitIdentity(section, identity,
      explicit ?? this.#explicitChoice())
    return identity
  }

  async switchTo(targetValue, options = {}) {
    return this.#exclusive(() => this.#switchTo(targetValue, options))
  }
  async #switchTo(targetValue, options = {}) {
    this.#requireDriver()
    const { expectedFrom = null, turnSequence = null } = options
    this.#verified = false
    const target = arenaSection(targetValue)
    this.#requireMapped(target)
    if (turnSequence !== null
      && (!Number.isInteger(turnSequence) || turnSequence < 0))
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "turnSequence must be a non-negative integer or null")
    const explicit = this.#explicitChoice(options)
    if (options.explicitOwnerReauthorization !== undefined
        && typeof options.explicitOwnerReauthorization !== "boolean")
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "explicitOwnerReauthorization must be boolean")
    // H61-1: before same-target resume routing and before any
    // fresh pending record could overwrite the uncertain one
    // (completed/failed/drifted phases included).
    this.#refuseUncertainTurn("switchTo")
    this.#reconcileLateActivation("switchTo")
    if (this.#pending && ["requested", "source-verified", "activating",
      "target-verifying", "announcing", "stalled"].includes(this.#phase)) {
      if (this.#pending.to === target.id) return this.#resume(options)
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        `a switch to ${this.#pending.to} is already ${this.#phase}; finish or abandon it explicitly first`,
        { snapshot: this.snapshot() })
    }
    // A restored snapshot is untrusted (unkeyed integrity) in every
    // phase, completed included: a fresh switchTo is routed work,
    // not owner re-authorization, so it must not launder restored
    // state (bound or unbound) into a trusted switch/guard sequence.
    // Refused before the driver is touched, exactly like resume
    // and guardDispatch.
    if (this.#restoredUntrusted
        && options.explicitOwnerReauthorization !== true)
      throw switchError(
        "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
        "restored Arena switch snapshot is untrusted (unkeyed "
        + "integrity); explicit owner re-authorization is required "
        + "before a new switch may observe, click or verify dispatch",
        { snapshot: this.snapshot() })
    if (options.explicitOwnerReauthorization === true)
      this.#restoredSwitchReauthorized = true
    // Auto is explicit-owner-choice only, refused before the driver
    // is touched at all (no observe, no click).
    if (target.requiresExplicitOwnerChoice && !explicit.ownerChoice)
      throw switchError("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
        `${target.name} is orchestrator-chosen; only an explicit `
        + "owner choice may select it, never inference",
        { snapshot: this.snapshot() })
    const obs = await this.#observe()
    // Restored-snapshot distrust clears only on successful live
    // identity verification below (explicit owner re-authorization
    // was checked above); a failed attempt must not launder the
    // restored state into trusted state. The account binding from
    // the snapshot still applies either way.
    if (this.#boundAccountFingerprintHash !== null
        && obs.accountState === "signed-in"
        && !classifyArenaStop(obs))
      this.#requireAccountBinding(obs)
    if (!obs.section) {
      this.#stopIfPresent(obs)
      throw switchError("BROWSER_ARENA_WRONG_SECTION",
        "active section unproven; refusing to switch from an unknown section",
        { snapshot: this.snapshot() })
    }
    const source = arenaSection(obs.section)
    if (expectedFrom !== null && arenaSection(expectedFrom).id !== source.id) {
      this.#phase = "drifted"
      this.#verified = false
      throw switchError("BROWSER_ARENA_SECTION_DRIFT",
        `expected to switch from ${arenaSection(expectedFrom).id} but observed ${source.id}; nothing was clicked`,
        { snapshot: this.snapshot() })
    }
    const pendingFor = (from, to) => ({
      switchId: this.#idgen(), from, to, turnSequence,
      dispatchState: "not-dispatched", activationAttempted: false,
      announced: false, stopKind: null, accountState: obs.accountState,
      accountFingerprintHash: this.#boundAccountFingerprintHash
        ?? (this.#restoredUntrusted && !this.#restoredSwitchReauthorized
          ? null
          : arenaAccountFingerprintHash(obs.accountFingerprint)),
      explicitOwnerChoice: explicit.ownerChoice,
      explicitModelLabel: explicit.modelLabel,
      explicitModelLabelHash: explicit.modelLabelHash })
    if (source.id === target.id) {
      // Already-there verification: checkpoint first so a stop or
      // identity stall resumes as verification only (never a click,
      // never an announcement). Scope verdicts refuse before that.
      const verdict = evaluateArenaSection(target.id, obs)
      if (!verdict.ok && !verdict.stop)
        throw switchError(this.#verdictCode(verdict),
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      this.#pending = pendingFor(target.id, target.id)
      this.#phase = "stalled"
      this.#stopIfPresent(obs)
      this.#requireBetweenTurns(obs)
      const identity = await this.#identityFromObservation(
        target, obs, explicit)
      this.#current = target.id
      this.#lastIdentity = identity
      this.#verified = true
      this.#restoredUntrusted = false
    this.#restoredSwitchReauthorized = false
      this.#restoredSwitchReauthorized = false
      this.#phase = "completed"
      this.#pending.stopKind = null
      // No transition happened, so no switch event is announced.
      return freeze({ switched: false, alreadyThere: true,
        section: target.id, identity, snapshot: this.snapshot() })
    }
    this.#requireMapped(source)
    // Checkpoint the intended switch before the decision gate so
    // stops (challenge/Terms/429/locked/login) stall resumably and
    // an uncertain turn can never be laundered into a fresh state.
    this.#pending = pendingFor(source.id, target.id)
    this.#phase = "requested"
    const decision = decideArenaSectionSwitch({
      target: target.id, observation: obs, expectedFrom,
      explicitOwnerChoice: explicit.ownerChoice,
      explicitModelLabel: explicit.modelLabel })
    if (decision.action === "refuse") {
      if (decision.code === "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN") {
        this.#pending.dispatchState = "uncertain"
        this.#phase = "stalled"
        this.#pending.stopKind = "unknown"
      }
      const stop = classifyArenaStop(obs)
      if (stop && decision.code === stop.code)
        this.#stall(stop.kind, stop.code,
          `section switch stopped: ${stop.kind}; owner action `
          + `${stop.action}, no automatic retry`)
      if (decision.code === "BROWSER_ARENA_SECTION_LOCKED")
        this.#stall("locked", decision.code, decision.reasons.join("; "))
      if (decision.code === "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
        throw this.#uncertainTurnRefusal("section switching")
      throw switchError(decision.code, decision.reasons.join("; "),
        { snapshot: this.snapshot() })
    }
    this.#emit({ type: "arena-section-switch-started",
      switchId: this.#pending.switchId, from: source.id, to: target.id })
    return this.#drive(obs)
  }

  async resume(options = {}) {
    return this.#exclusive(() => this.#resume(options))
  }
  async #resume(options = {}) {
    this.#requireDriver()
    this.#restoredSwitchReauthorized = false
    const { turnSequence = null, explicitRetryActivation = false,
      explicitOwnerReauthorization = false } = options
    if (typeof explicitOwnerReauthorization !== "boolean")
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "explicitOwnerReauthorization must be boolean")
    const explicit = this.#explicitChoice(options)
    // H61-1: before the completed-phase re-verification below,
    // which used to launder a completed+uncertain record back to
    // verified/dispatch-eligible once the surface looked calm.
    this.#refuseUncertainTurn("resume")
    this.#reconcileLateActivation("resume")
    // Restored state is untrusted (unkeyed snapshot integrity):
    // resume may click, announce or become dispatch-eligible only
    // under explicit owner re-authorization in THIS live call. A
    // flag inside the snapshot itself authorizes nothing. Checked
    // after conflict/uncertainty refusals below for those phases,
    // and before any driver touch otherwise.
    const requireReauthorization = () => {
      if (this.#restoredUntrusted && !explicitOwnerReauthorization)
        throw switchError(
          "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
          "restored Arena switch snapshot is untrusted (unkeyed "
          + "integrity); explicit owner re-authorization is required "
          + "before resume may click, announce or verify dispatch",
          { snapshot: this.snapshot() })
    }
    if (this.#phase === "completed") {
      requireReauthorization()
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
        throw switchError(this.#verdictCode(verdict),
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      }
      this.#requireBetweenTurns(obs)
      this.#recordExplicitChoice(explicit)
      const identity = await this.#identityFromObservation(
        target, obs, explicit)
      this.#current = target.id
      this.#lastIdentity = identity
      this.#verified = true
      this.#restoredUntrusted = false
    this.#restoredSwitchReauthorized = false
      this.#restoredSwitchReauthorized = false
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
    requireReauthorization()
    const target = arenaSection(this.#pending.to)
    this.#requireMapped(target)
    if (target.requiresExplicitOwnerChoice && !explicit.ownerChoice)
      throw switchError("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
        `${target.name} is orchestrator-chosen; only an explicit `
        + "owner choice may select it, never inference",
        { snapshot: this.snapshot() })
    this.#recordExplicitChoice(explicit)
    const obs = await this.#observe()
    this.#stopIfPresent(obs)
    this.#requireComposerClear(obs)
    this.#requireBetweenTurns(obs)
    if (obs.accountState !== "signed-in")
      this.#stall("login-required", "BROWSER_LOGIN_REQUIRED",
        "Arena resume requires a proven signed-in account state")
    this.#requireAccountBinding(obs)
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

  // Explicit abandonment of a stalled/failed/completed switch.
  // Clears pending state and dispatch eligibility only; it clicks
  // nothing and resends nothing. Abandonment is not owner
  // re-authorization: a restored snapshot stays untrusted and its
  // account binding survives, so abandon-then-switch/guard cannot
  // launder restored state into trusted dispatch. H76-4: it also
  // never clears a late-activation record — the abandoned click
  // may still land, and only its settlement plus a live
  // re-observation can re-establish eligibility.
  abandon() {
    if (this.#inFlight)
      throw switchError("BROWSER_ARENA_SWITCH_CONFLICT",
        "a section operation is in flight; abandonment cannot race it",
        { snapshot: this.snapshot() })
    // H61-1: abandonment must never clear an uncertain turn into
    // a fresh resendable state.
    this.#refuseUncertainTurn("abandon")
    this.#boundAccountFingerprintHash =
      this.#pending?.accountFingerprintHash
      ?? this.#boundAccountFingerprintHash
      ?? this.#lastIdentity?.accountFingerprintHash ?? null
    this.#pending = null
    this.#phase = "idle"
    this.#verified = false
    this.#restoredSwitchReauthorized = false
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
        throw switchError(this.#verdictCode(verdict),
          verdict.reasons.join("; "), { snapshot: this.snapshot() })
      }
      this.#requireBetweenTurns(obs)
      const identity = await this.#identityFromObservation(target, obs)
      this.#current = target.id
      this.#lastIdentity = identity
      this.#verified = true
      this.#restoredUntrusted = false
    this.#restoredSwitchReauthorized = false
      this.#restoredSwitchReauthorized = false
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
        throw switchError(this.#verdictCode(verdict),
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
      if (obs.accountState !== "signed-in")
        this.#stall("login-required", "BROWSER_LOGIN_REQUIRED",
          "Arena switch requires a proven signed-in account state")
      this.#requireAccountBinding(obs)
      this.#phase = "source-verified"
      this.#phase = "activating"
      // Checkpoint BEFORE the click: a crash or challenge from here
      // resumes as activation-attempted, never as a fresh click.
      pending.activationAttempted = true
      try {
        await boundedDriverCall(
          () => this.#driver.activateSection(target.id),
          { timeoutMs: this.#driverTimeoutMs, label: "activateSection",
            // H76-4: the abandoned click may still land; track it
            // so abandon + re-guard can never dispatch under the
            // previously guarded section once it does.
            onAbandon: (promise) =>
              this.#trackLateActivation(target.id, promise) })
      } catch (error) {
        const failure = this.#driverFailure(error)
        this.#stall(failure.stopKind ?? "unknown", failure.code,
          "activation stopped mid-switch; the checkpoint phase is "
          + "preserved for resume"
          + (this.#lateActivation && !this.#lateActivation.settled
            ? `; the ${target.id} activation may still land, so `
              + "dispatch stays blocked until it settles and the "
              + "live section is re-verified"
            : "")
          + `; ${failure.nextStep}`,
          { nextStep: failure.nextStep ?? null })
      }
    }
    this.#phase = "target-verifying"
    for (let read = 0; read < this.#maxVerifyReads; read++) {
      obs = await this.#observe()
      this.#stopIfPresent(obs)
      if (obs.section === target.id) break
      // Mode/Modality scope drift mid-switch is drift even when the
      // section id still reads as the source: Agent mode or a third
      // modality is never corrected with another click.
      const fromModality = SECTION_BY_ID.get(pending.from)?.modality
      if ((obs.mode && obs.mode !== "Chat")
          || (obs.modality && obs.modality !== fromModality
            && obs.modality !== target.modality)) {
        this.#phase = "drifted"
        this.#verified = false
        throw switchError("BROWSER_ARENA_SECTION_DRIFT",
          `switch scope drifted to mode ${obs.mode ?? "unproven"} / `
          + `modality ${obs.modality ?? "unproven"}, not Chat + `
          + `${target.modality}; no corrective click attempted`,
          { snapshot: this.snapshot() })
      }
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
      throw switchError(this.#verdictCode(verdict),
        verdict.reasons.join("; "), { snapshot: this.snapshot() })
    if (pending.accountState && pending.accountState !== "unknown"
      && obs.accountState !== pending.accountState)
      this.#stall("identity-unproven", "BROWSER_ARENA_IDENTITY_DRIFT",
        "account state changed mid-switch; identity scope cannot carry across")
    if (obs.accountState === "signed-in")
      this.#requireAccountBinding(obs)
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
          mode: target.mode, modality: target.modality,
          pickerFilter: target.pickerFilter,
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
      this.#restoredUntrusted = false
    this.#restoredSwitchReauthorized = false
      this.#restoredSwitchReauthorized = false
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
  section = "text", labels = {}, candidates = null,
  mode = "Chat", modality = null, composerMentionModels = [],
  termsRequired = false, pickerFilter = undefined,
  pickerSearchQuery = null,
  turnState = "between-turns", accountState = "signed-in",
  accountFingerprint = `arena-account-${digest("arena-fixture-account")}`,
  pickerRows = null, pickerWindowSize = null, onActivate = null
} = {}) {
  const state = {
    section: arenaSection(section).id, mode, modality,
    turnState, accountState, accountFingerprint,
    challenge: false, rateLimited: false, locked: false,
    loginRequired: false, termsRequired: !!termsRequired,
    busy: false, draftPresent: false, attachmentPresent: false,
    labels: { text: "fixture-model-a", code: "fixture-model-a",
      search: "fixture-search-model", image: "fixture-image-model",
      video: "fixture-video-model", auto: null, ...labels },
    composerMentionModels: [...composerMentionModels],
    pickerFilter, pickerSearchQuery,
    pickerRows, pickerWindowSize, pickerOffset: 0,
    onActivate, candidateOverrides: candidates
  }
  // termsAcceptances exists only to prove it stays zero: the
  // fixture driver deliberately has no acceptTerms path.
  const counters = { observes: 0, activations: [], scrolls: 0,
    termsAcceptances: 0 }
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
      element({ fixtureActiveMode: state.mode ?? "" }, state.mode ?? ""),
      ...ARENA_MODES.map((name) => element({
        fixtureModeControl: name,
        fixtureActive: String(name === state.mode),
        fixtureLocked: "false"
      }, name)),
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
    for (const child of root.children) {
      const index = candidateList.findIndex(
        (c) => c.section === child.dataset.fixtureSectionControl)
      if (index >= 0 && candidateList[index].disabled) child.disabled = true
    }
    return root
  }
  let dom = buildDom()
  const rebuild = () => { dom = buildDom() }
  const pickerObservation = () => {
    if (!state.pickerRows) return null
    // Fixture rows are emitted with every boolean explicit: the
    // observation contract treats a missing boolean as unknown.
    const rows = state.pickerRows.map((row) => ({
      label: row.label, rowKey: row.rowKey ?? null,
      selected: row.selected === true,
      disabled: row.disabled === true, locked: row.locked === true }))
    const scope = {
      filter: state.pickerFilter === undefined
        ? SECTION_BY_ID.get(state.section).pickerFilter
        : state.pickerFilter,
      searchQuery: state.pickerSearchQuery
    }
    if (!state.pickerWindowSize)
      return { open: true, virtualized: false, complete: true,
        totalCount: rows.length, ...scope, rows }
    const window = rows.slice(state.pickerOffset,
      state.pickerOffset + state.pickerWindowSize)
    return { open: true, virtualized: true,
      complete: state.pickerOffset + state.pickerWindowSize >= rows.length,
      totalCount: rows.length, ...scope, rows: window }
  }
  const driver = {
    async observe() {
      counters.observes++
      const controls = dom.children.filter(
        (child) => child.dataset.fixtureSectionControl)
      const modeControls = dom.children.filter(
        (child) => child.dataset.fixtureModeControl)
      const mentionModels = [...state.composerMentionModels]
      return {
        mode: state.mode,
        modeCandidates: modeControls.map((control) => ({
          mode: control.dataset.fixtureModeControl,
          label: control.textContent,
          active: control.dataset.fixtureActive === "true",
          disabled: control.disabled,
          locked: control.dataset.fixtureLocked === "true"
        })),
        modality: state.modality
          ?? SECTION_BY_ID.get(state.section).modality,
        section: state.section,
        candidates: controls.map((control) => ({
          section: control.dataset.fixtureSectionControl,
          label: control.textContent,
          active: control.dataset.fixtureActive === "true",
          disabled: control.disabled,
          locked: control.dataset.fixtureLocked === "true"
        })),
        turnState: state.turnState, busy: state.busy,
        draftPresent: state.draftPresent,
        attachmentPresent: state.attachmentPresent,
        challenge: state.challenge,
        rateLimited: state.rateLimited,
        httpStatus: state.rateLimited ? 429 : null,
        locked: state.locked, loginRequired: state.loginRequired,
        termsRequired: state.termsRequired, termsGate: false,
        accountState: state.accountState,
        accountFingerprint: state.accountState === "signed-in"
          ? state.accountFingerprint : null,
        selectedLabel: state.labels[state.section] ?? null,
        composer: {
          sideBySideActive: mentionModels.length >= 1,
          mentionEntry: mentionModels.length >= 1 ? "@" : null,
          mentionModels
        },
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
      if (!state.challenge && !state.rateLimited) {
        state.section = sectionId
        state.modality = null
      }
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
    setSection(next) {
      state.section = arenaSection(next).id; state.modality = null; rebuild()
    },
    setMode(next) { state.mode = next; rebuild() },
    setModality(next) { state.modality = next },
    setComposerMentionModels(next) {
      state.composerMentionModels = [...next]
    },
    setTermsRequired(value) { state.termsRequired = !!value },
    setPickerFilter(value) { state.pickerFilter = value },
    setPickerSearchQuery(value) { state.pickerSearchQuery = value },
    setTurnState(next) { state.turnState = next; rebuild() },
    setAccountState(next) { state.accountState = next },
    setAccountFingerprint(next) { state.accountFingerprint = next },
    setChallenge(value) { state.challenge = !!value },
    setRateLimited(value) { state.rateLimited = !!value },
    setLocked(value) { state.locked = !!value },
    setLoginRequired(value) { state.loginRequired = !!value },
    setBusy(value) { state.busy = !!value },
    setDraftPresent(value) { state.draftPresent = !!value },
    setLabel(sectionId, label) { state.labels[sectionId] = label; rebuild() },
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
