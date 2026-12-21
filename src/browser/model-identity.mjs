// Scoped model identity and catalogue completeness honesty.
//
// Why this module exists (audit 2026-12-19): the legacy model id
// `ui-<sha256(uiValue)[:32]>` encodes only the raw UI value. The same
// value in Arena Chat vs Arena Code, Arena Side-by-Side, or under two
// G4F providers produced the same id with different meanings, and a
// catalogue read could silently skip invalid rows, stop mid lazy-load,
// miscount a virtualized menu, or list locked-but-not-disabled rows
// while still being advertised as complete.
//
// This module is pure: no browser, no I/O, no invented models. Callers
// in ui.mjs discovery and provider listing supply the scope and the
// raw/parsed rows they actually observed; this module only decides
// identity and whether the evidence supports "complete".
//
// Identity v2: `ui2-<sha256(canonical tuple)[:32]>` where the tuple is
// [2, site, mode, modality, provider, uiValue] JSON-encoded, so field
// boundaries cannot be forged with separator characters. Mode and
// modality are labels (case/spacing/hyphen-insensitive, so
// "Side-by-Side" == "side by side"); the provider and UI value are
// exact UI strings (case-sensitive). The Arena compare surface is
// Side-by-Side; "Battle" is rejected for Arena rather than aliased.
//
// Router labels (for example Arena's MaxRouter) are selectable UI
// rows like any other: they are listed and get a scoped identity, but
// they are flagged kind:"router" / orchestratorChosen:true and must
// never be presented as a named backend model. The flag is metadata,
// not part of the hash: reclassifying a row does not re-identify it.
import { createHash } from "node:crypto"

export const MODEL_IDENTITY_VERSION = 2
export const KNOWN_SITE_IDS = Object.freeze([
  "duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"
])
const KNOWN_SITES = new Set(KNOWN_SITE_IDS)
const MAX_VALUE_LENGTH = 256
const MAX_CATALOGUE_ROWS = 2000
// Bidi embedding/override/isolate controls are display-spoofing
// controls, not label text: a label carrying one can render as a
// different model name, so it is invalid identity evidence. Plain
// bidi marks (U+200E/U+200F/U+061C) stay allowed for mixed-direction
// labels.
const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const BIDI_OVERRIDE = /[\u202a-\u202e\u2066-\u2069]/

const invalidIdentity = (detail) => new Error(`INVALID_MODEL_IDENTITY: ${detail}`)
const digestOf = (canonical) =>
  createHash("sha256").update(canonical).digest("hex").slice(0, 32)

// --- Router / orchestrator-chosen labels ------------------------------------

// A label is a router when it says so: the word "router", a camel-case
// "...Router" suffix (MaxRouter), the exact "maxrouter" token, an
// Arena "-max" router-tier suffix (separator -, _ or space, so
// kimi-...-max / model_max / "Model Max"), the exact Arena "Auto"
// orchestrator label, or an explicit reviewed flag/kind on the row.
// This is the ONE label classifier: sites.mjs classifyArenaPickerLabel
// delegates here so a visible label can never be a router in one
// module and a named model in another. Detection only ever adds an
// honesty flag; it never removes a selectable row from a catalogue.
// Only the label fields (name/label/value) are read: a
// description/subtitle that merely mentions a router or a -max tier
// never reclassifies a named model. The -max/Auto conventions are
// Arena's: an explicit non-Arena site context disables them (another
// site's "...-max" or "Auto" may be a named variant); a bare label
// with no site context uses the Arena rule. backendModelKnown is
// always false: a visible UI label, named or router, never proves a
// backend model identity.
const ROUTER_LABEL = /(?:\bmaxrouter\b|\brouters?\b)/i
const ROUTER_SUFFIX = /[a-z]Router\b/
const ARENA_MAX_SUFFIX = /[a-z0-9][\s_-]+max[)\].,;:]*$/i
const ARENA_AUTO_LABEL = /^auto$/i
export function classifyModelLabel(input) {
  const row = input && typeof input === "object" ? input : null
  const labels = row
    ? [row.name, row.label, row.value]
    : [input]
  const siteContext = row ? (row.site ?? row.siteId) : null
  const arenaRulesApply = typeof siteContext !== "string" ||
    siteContext.trim().toLowerCase() === "arena"
  const flagged = row !== null && (row.router === true ||
    row.orchestratorChosen === true || row.kind === "router")
  const router = flagged || labels.some(
    (label) => typeof label === "string" &&
      (ROUTER_LABEL.test(label.trim()) || ROUTER_SUFFIX.test(label.trim()) ||
        (arenaRulesApply && (ARENA_MAX_SUFFIX.test(label.trim()) ||
          ARENA_AUTO_LABEL.test(label.trim())))))
  return Object.freeze(router
    ? { kind: "router", orchestratorChosen: true, backendModelKnown: false }
    : { kind: "named", orchestratorChosen: false, backendModelKnown: false })
}

// Canonical comparison key for visible labels: two rows a human
// cannot tell apart (case, spacing, NBSP, NFC/NFD, zero-width or
// bidi-control decoration) are the same label for duplicate and
// attribution purposes, even though their raw strings differ. The
// raw label is never rewritten; this key only decides ambiguity.
export function canonicalModelLabelKey(label) {
  if (typeof label !== "string") return null
  return label.normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ").trim().toLowerCase()
}

// Placeholder trigger/menu text ("Model", "Select a model", the
// Code view's bare `Model` dialog button in the public capture) is
// the absence of a selection, never a model label. Minting an
// identity or a catalogue membership from it would dispatch under a
// name no picker row carries.
const PLACEHOLDER_LABELS = new Set([
  "model", "models", "select model", "select a model",
  "choose model", "choose a model", "pick model", "pick a model",
  "no model", "no model selected", "model not selected",
  "unknown", "unknown model", "model unknown",
  "loading", "loading model", "loading models", "none", "n/a"
])
export function isPlaceholderModelLabel(label) {
  const key = canonicalModelLabelKey(label)
  if (key === null || key === "") return true
  if (!/[\p{L}\p{N}]/u.test(key)) return true
  return PLACEHOLDER_LABELS.has(key.replace(/[.…:;!]+$/u, "").trim())
}

// Returns copies of catalogue rows annotated with kind /
// orchestratorChosen / backendModelKnown so listing code can show a
// router honestly instead of as a named backend model.
export function annotateCatalogueRows(rows) {
  if (!Array.isArray(rows)) throw new TypeError("INVALID_CATALOGUE_ROWS: expected an array")
  return rows.map((row) => {
    const base = row && typeof row === "object" ? row : { value: row }
    return { ...base, ...classifyModelLabel(base) }
  })
}

// --- Scoped identity ---------------------------------------------------------

function pickField(input, primary, alias) {
  const a = input[primary], b = alias ? input[alias] : undefined
  if (a !== undefined && b !== undefined && a !== b)
    throw invalidIdentity(`conflicting ${primary}/${alias}`)
  return a !== undefined ? a : b
}
function normalizeLabel(value, field, maxLength) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string") throw invalidIdentity(`${field} must be a string`)
  const normalized = value.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toLowerCase()
  if (!normalized) return null
  if (normalized.length > maxLength || CONTROL.test(value))
    throw invalidIdentity(`${field} is too long or contains control characters`)
  return normalized
}
function normalizeProvider(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string") throw invalidIdentity("provider must be a string")
  const normalized = value.trim().replace(/\s+/g, " ")
  if (!normalized) return null
  if (normalized.length > 128 || CONTROL.test(value))
    throw invalidIdentity("provider is too long or contains control characters")
  return normalized
}
function normalizeValue(value) {
  if (typeof value !== "string" || !value.trim())
    throw invalidIdentity("a non-empty UI value is required")
  if (value.length > MAX_VALUE_LENGTH)
    throw invalidIdentity(`UI value exceeds ${MAX_VALUE_LENGTH} characters`)
  if (CONTROL.test(value)) throw invalidIdentity("UI value contains control characters")
  return value
}
// Discovery admits full labels up to 1024 chars (ui.mjs
// MAX_FULL_NAME_LENGTH). The identity record stores at most 512, but
// a 513-1024 label must still classify (a long "... Router" label is
// a router) and must never make listing code drop the row silently:
// normalizeScope keeps the full label for classification and
// createModelIdentity stores name:null past the stored bound.
const MAX_LABEL_LENGTH = 1024
const MAX_STORED_NAME_LENGTH = 512
function normalizeName(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string") throw invalidIdentity("name must be a string")
  const normalized = value.replace(/\s+/g, " ").trim()
  if (!normalized) return null
  if (normalized.length > MAX_LABEL_LENGTH || CONTROL.test(value))
    throw invalidIdentity("name is too long or contains control characters")
  return normalized
}

function normalizeScope(input, { requireValue = true } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalidIdentity("a scope object is required")
  const rawSite = pickField(input, "site", "siteId")
  const site = typeof rawSite === "string" ? rawSite.trim().toLowerCase() : ""
  if (!KNOWN_SITES.has(site))
    throw invalidIdentity("site must be one of the eight reviewed sites")
  const mode = normalizeLabel(input.mode, "mode", 64)
  if (site === "arena" && mode === "battle")
    throw invalidIdentity("the Arena compare surface is Side-by-Side, not Battle")
  const modality = normalizeLabel(input.modality, "modality", 64)
  if (site === "arena") {
    // Arena identity scope is a closed taxonomy surface (sites.mjs),
    // not free text: an unscoped or invented-section identity would
    // collide with / impersonate a real section (the same label in
    // Text and Code names two identities), so it must fail instead
    // of minting. Only surfaces with an observed picker label get
    // identities: Chat+Text, Chat+Code, Chat+Web Search and
    // Side-by-Side+Text (per-slot provider). "Search" is a route
    // name, not the Web Search modality, and is never aliased;
    // Agent mode and the Auto modality are orchestrator-chosen with
    // no individual picker, and Image/Video are outside this text
    // bridge, so none of them mint a model identity. Identity is
    // not dispatch: Chat+Web Search / Side-by-Side identities still
    // fail the routing candidate gate.
    const valid = (mode === "chat" &&
        ["text", "code", "web search"].includes(modality)) ||
      (mode === "side by side" && modality === "text")
    if (!valid)
      throw invalidIdentity("Arena identity requires an explicit taxonomy scope: "
        + "Chat+Text, Chat+Code, Chat+Web Search or Side-by-Side+Text")
  }
  const provider = normalizeProvider(pickField(input, "provider", "providerValue"))
  // DeepSeek Chat has no model selector: identity scope is closed to
  // the four reviewed DeepThink/Search toggle combinations, mode
  // chat, no modality/provider. A forged fifth "model" never mints,
  // and the backend is site-chosen, so kind is always router.
  const DEEPSEEK_VALUES = new Set([
    "deepseek-chat:search-on+deepthink-off",
    "deepseek-chat:search-on+deepthink-on",
    "deepseek-chat:search-off+deepthink-on",
    "deepseek-chat:search-off+deepthink-off"])
  if (site === "deepseek") {
    if (mode !== "chat" || modality !== null || provider !== null)
      throw invalidIdentity("DeepSeek identity requires mode chat with "
        + "no modality or provider (toggle combinations only)")
    if (requireValue) {
      const rawValue = pickField(input, "value", "uiValue")
      if (!DEEPSEEK_VALUES.has(rawValue))
        throw invalidIdentity("DeepSeek identity value must be one of the "
          + "four reviewed toggle combinations")
    }
  }
  // G4F models live under a provider select: a provider-less G4F
  // identity would collide across providers sharing one model value
  // and could never match a model-test claim, so minting fails
  // instead (discovery reads the reviewed #provider select).
  // Scope keys (requireValue false) may carry a pending provider.
  if (requireValue && site === "g4f" && provider === null)
    throw invalidIdentity("G4F identity requires the provider dimension; "
      + "a provider-less G4F model identity is never minted")
  const value = requireValue
    ? normalizeValue(pickField(input, "value", "uiValue")) : null
  const name = normalizeName(input.name ?? input.label)
  let kind = input.kind
  if (kind !== undefined && kind !== "router" && kind !== "named")
    throw invalidIdentity('kind must be "router" or "named"')
  const detected = classifyModelLabel({ site, name, value, router: input.router,
    orchestratorChosen: input.orchestratorChosen }).kind
  if (kind === "named" && detected === "router")
    throw invalidIdentity("a router label cannot be claimed as a named backend model")
  kind = site === "deepseek" || kind === "router" || detected === "router"
    ? "router" : "named"
  return { site, mode, modality, provider, value, name, kind }
}

export function createModelIdentity(input) {
  const scope = normalizeScope(input)
  const canonical = JSON.stringify([MODEL_IDENTITY_VERSION, scope.site,
    scope.mode, scope.modality, scope.provider, scope.value])
  return Object.freeze({
    version: MODEL_IDENTITY_VERSION,
    id: `ui2-${digestOf(canonical)}`,
    site: scope.site, mode: scope.mode, modality: scope.modality,
    provider: scope.provider, value: scope.value,
    name: scope.name && scope.name.length <= MAX_STORED_NAME_LENGTH ? scope.name : null,
    kind: scope.kind, orchestratorChosen: scope.kind === "router"
  })
}
export const modelIdFor = (input) => createModelIdentity(input).id

// Tool-claim eligibility for a scoped identity. Only Arena Chat+Text
// and Chat+Code with a named (non-router) label are agent candidates
// (arena-routing.mjs candidate gate: tool-bearing requests need a
// selectable Text/Code section, Side-by-Side carries no named model,
// Web Search/Auto/Agent are not agent routes, and a router label's
// backend is orchestrator-chosen). An L4/L5 flag or owner opt-in on
// any other Arena identity therefore cannot advertise host tools,
// however well-formed the flag record is. Non-Arena identities are
// unaffected; an Arena identity that cannot be read is ineligible.
export function arenaToolClaimEligible(identity) {
  if (!identity || typeof identity !== "object") return false
  const site = typeof identity.site === "string"
    ? identity.site.trim().toLowerCase() : ""
  if (site !== "arena") return site !== ""
  const norm = (v) => typeof v === "string"
    ? v.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ") : ""
  if (norm(identity.mode) !== "chat") return false
  if (!["text", "code"].includes(norm(identity.modality))) return false
  // A kind claim never overrides the label in the same record:
  // createModelIdentity refuses kind:"named" on a router label, so
  // a record carrying both is forged/drifted and fails closed.
  // With no label fields present the kind claim stands alone
  // (provider face strips name/value after deriving kind).
  if (identity.kind !== undefined && identity.kind !== "named")
    return false
  return classifyModelLabel({ site, name: identity.name,
    label: identity.label, value: identity.value,
    router: identity.router,
    orchestratorChosen: identity.orchestratorChosen }).kind === "named"
}

// Groups one catalogue (site/mode/modality/provider) without a model
// value; suitable as a catalogue cache key so Arena Chat and Code, or
// two G4F providers, never share a cached list.
export function modelScopeKey(input) {
  const scope = normalizeScope(input, { requireValue: false })
  return `scope2-${digestOf(JSON.stringify([MODEL_IDENTITY_VERSION,
    scope.site, scope.mode, scope.modality, scope.provider]))}`
}

export function parseModelIdentityId(id) {
  if (typeof id !== "string") return null
  const scoped = /^ui2-([0-9a-f]{32})$/.exec(id)
  if (scoped) return Object.freeze({ version: 2, kind: "scoped", digest: scoped[1] })
  const legacy = /^ui-([0-9a-f]{32})$/.exec(id)
  if (legacy) return Object.freeze({ version: 1, kind: "legacy", digest: legacy[1] })
  return null
}
export function classifyModelId(id) {
  const parsed = parseModelIdentityId(id)
  return parsed ? (parsed.version === 2 ? "scoped-v2" : "legacy-v1") : "invalid"
}
export const isLegacyModelId = (id) => classifyModelId(id) === "legacy-v1"

// Round-trip validation: an identity object is valid only if its id
// recomputes exactly from its scope fields and its router flag is
// consistent with its label. A bare id cannot be validated this way
// because the hash does not encode the scope.
export function validateModelIdentity(identity) {
  try {
    if (!identity || typeof identity !== "object") return false
    if (identity.version !== MODEL_IDENTITY_VERSION) return false
    const recomputed = createModelIdentity({
      site: identity.site, mode: identity.mode, modality: identity.modality,
      provider: identity.provider, value: identity.value,
      name: identity.name ?? undefined, kind: identity.kind
    })
    return recomputed.id === identity.id &&
      recomputed.site === identity.site && recomputed.mode === identity.mode &&
      recomputed.modality === identity.modality &&
      recomputed.provider === identity.provider &&
      recomputed.value === identity.value && recomputed.name === identity.name &&
      recomputed.kind === identity.kind &&
      identity.orchestratorChosen === (identity.kind === "router")
  } catch { return false }
}

// --- Legacy migration --------------------------------------------------------

// Reproduces the pre-v2 id so stored host selections can be matched
// once and migrated explicitly. Never use it for new listings.
export function legacyModelId(value) {
  return `ui-${digestOf(normalizeValue(value))}`
}
export function matchesLegacyModelId(id, value) {
  try { return isLegacyModelId(id) && legacyModelId(value) === id }
  catch { return false }
}
export function migrateLegacyModelId(id, scope) {
  const identity = createModelIdentity(scope)
  if (!matchesLegacyModelId(id, identity.value))
    throw new Error("LEGACY_MODEL_ID_MISMATCH: legacy id does not encode this scope's UI value")
  return identity.id
}

// --- Catalogue completeness --------------------------------------------------

// Locked-marker vocabulary, matched only against explicit badge/marker
// fields on a row, never against the model name: a model literally
// named "Search Pro" or "Upgrade Preview" stays selectable, while a
// row carrying a separate "Pro" badge is locked. Per-site reviewed
// additions go through the lockedMarkers option.
export const LOCKED_MARKER_VOCABULARY = Object.freeze([
  "pro", "plus", "premium", "locked", "paywall", "subscribe",
  "subscription", "sign in", "log in", "upgrade", "members only",
  "paid plan", "billing required"
])
const normalizeMarker = (text) => text.toLowerCase()
  .replace(/[-_]+/g, " ").replace(/[^\p{L}\p{N} ]+/gu, " ")
  .replace(/\s+/g, " ").trim()
export function isLockedMarkerText(text, extraMarkers = []) {
  if (typeof text !== "string") return false
  const normalized = ` ${normalizeMarker(text)} `
  if (normalized.trim() === "") return false
  const vocabulary = [...LOCKED_MARKER_VOCABULARY,
    ...(Array.isArray(extraMarkers) ? extraMarkers : [])]
  return vocabulary.some((marker) => typeof marker === "string" &&
    normalized.includes(` ${normalizeMarker(marker)} `))
}
const isUpgradeMarkerText = (text) =>
  typeof text === "string" && ` ${normalizeMarker(text)} `.includes(" upgrade ")

function markerTexts(row) {
  const texts = []
  for (const field of ["badge", "marker", "lockLabel", "accessLabel"])
    if (typeof row[field] === "string") texts.push(row[field])
  for (const field of ["badges", "markers"])
    if (Array.isArray(row[field]))
      for (const entry of row[field]) if (typeof entry === "string") texts.push(entry)
  return texts
}
const truthyFlag = (value) => value === true || value === "true"
export function rowName(row) {
  if (!row || typeof row !== "object") return null
  const name = row.name ?? row.label
  return typeof name === "string" && name.replace(/\s+/g, " ").trim()
    ? name.replace(/\s+/g, " ").trim() : null
}
function rowValueValid(row) {
  return row && typeof row === "object" && typeof row.value === "string" &&
    row.value.trim() !== "" && row.value.length <= MAX_VALUE_LENGTH &&
    !CONTROL.test(row.value)
}

// One rendered row, classified by the strongest exclusion evidence.
// Disabled wins first (a disabled placeholder with an empty value is
// normal, not a skipped model), then upgrade/locked markers, then
// invalid shape, else selectable.
export function classifyCatalogueRow(row, { lockedMarkers = [] } = {}) {
  if (!row || typeof row !== "object") return "invalid"
  if (truthyFlag(row.disabled) || truthyFlag(row.ariaDisabled) ||
      truthyFlag(row.hidden) || truthyFlag(row.inert)) return "disabled"
  const markers = markerTexts(row)
  if (truthyFlag(row.upgrade) || truthyFlag(row.requiresUpgrade) ||
      markers.some(isUpgradeMarkerText)) return "upgrade"
  if (truthyFlag(row.locked) || truthyFlag(row.dataLocked) ||
      truthyFlag(row.paywalled) || truthyFlag(row.requiresSubscription) ||
      markers.some((text) => isLockedMarkerText(text, lockedMarkers))) return "locked"
  const name = rowName(row)
  if (!rowValueValid(row) || name === null || BIDI_OVERRIDE.test(name)) return "invalid"
  return "selectable"
}

const REASON_DETAILS = {
  "invalid-input": "catalogue evidence was malformed; completeness cannot be proven",
  "empty-catalogue": "no usable models were parsed",
  "catalogue-too-large": "rendered rows exceeded the reviewed catalogue bound",
  "skipped-invalid-rows": "rendered rows with an invalid or over-long value or empty name were skipped",
  "skipped-selectable-rows": "selectable rendered rows are missing from the parsed list",
  "stability-not-proven": "only one catalogue read was supplied; lazy population is unproven",
  "unstable-reads": "two catalogue reads differ; the menu was still populating or changed",
  "virtualized-incomplete": "aria-setsize positions were never observed; selectable rows may be hidden",
  "virtualization-count-inconsistent": "observed rows exceed aria-setsize; count evidence is inconsistent",
  "invalid-setsize": "aria-setsize evidence was malformed",
  "locked-row-listed": "locked-but-not-disabled rows leaked into the usable list",
  "disabled-row-listed": "disabled rows leaked into the usable list",
  "upgrade-row-listed": "upgrade rows leaked into the usable list",
  "parsed-row-not-in-raw": "parsed rows have no rendered-row evidence",
  "invalid-parsed-rows": "parsed rows are malformed",
  "duplicate-rows": "exact duplicate rendered rows were collapsed without an allowance",
  "duplicate-value-conflict": "one UI value carries conflicting visible names",
  "duplicate-parsed-rows": "the parsed list repeats a UI value",
  "duplicate-visible-names": "visible names repeat where text identity requires uniqueness"
}
const emptyCounts = () => ({
  raw: 0, parsed: 0, advertised: 0, selectable: 0, distinctSelectable: 0, disabled: 0,
  upgrade: 0, locked: 0, invalid: 0, skipped: 0, exactDuplicates: 0,
  conflictingDuplicates: 0, leakedLocked: 0, leakedDisabled: 0,
  leakedUpgrade: 0, routers: 0, rawRouters: 0, unstableAdded: 0,
  unstableRemoved: 0, setSize: null, expectedSelectable: null,
  missingFromSetSize: null
})

// Assess whether parsedRows honestly represent rawRows.
//
// rawRows: every rendered row the caller observed (the deduplicated
// union when a virtualized menu was scrolled), each {value, name,
// badges?, disabled?, locked?, ...}. Badge texts must be passed in
// badges/markers, separate from the model name.
// parsedRows: the usable list the caller would advertise.
// secondReadRows: a later raw read; without it stability is unproven
// unless requireStabilityProof is explicitly false.
// setSize: aria-setsize when present. It counts all positions,
// including disabled/upgrade/locked rows, so the selectable target is
// setSize minus observed non-selectable rows, never setSize itself.
//
// Returns {status: "complete"|"partial", complete, reasons:
// [{code, count, detail}], counts, routerIndexes}. Reasons carry
// codes and counts only, never raw row text. Malformed evidence is
// partial, never complete and never thrown into a listing path.
export function assessCatalogueCompleteness(input) {
  const counts = emptyCounts()
  const reasonCounts = new Map()
  const addReason = (code, count = 1) => {
    if (count > 0) reasonCounts.set(code, (reasonCounts.get(code) || 0) + count)
  }
  const finish = (routerIndexes = []) => {
    const reasons = [...reasonCounts.entries()].map(([code, count]) =>
      Object.freeze({ code, count, detail: REASON_DETAILS[code] || code }))
    return Object.freeze({
      status: reasons.length ? "partial" : "complete",
      complete: reasons.length === 0,
      reasons: Object.freeze(reasons),
      counts: Object.freeze(counts),
      routerIndexes: Object.freeze(routerIndexes)
    })
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !Array.isArray(input.rawRows) || !Array.isArray(input.parsedRows) ||
      (input.secondReadRows !== undefined && !Array.isArray(input.secondReadRows)) ||
      (input.lockedMarkers !== undefined &&
        (!Array.isArray(input.lockedMarkers) ||
          input.lockedMarkers.some((marker) => typeof marker !== "string")))) {
    addReason("invalid-input")
    return finish()
  }
  const { rawRows, parsedRows, secondReadRows } = input
  const options = { lockedMarkers: input.lockedMarkers || [] }
  counts.raw = rawRows.length
  counts.parsed = parsedRows.length
  if (rawRows.length > MAX_CATALOGUE_ROWS) addReason("catalogue-too-large")

  const classified = rawRows.map((row) => ({ row, kind: classifyCatalogueRow(row, options) }))
  for (const { kind } of classified) counts[kind === "selectable" ? "selectable" : kind]++
  counts.rawRouters = rawRows.filter(
    (row) => classifyModelLabel({ site: input.site, ...row }).kind === "router").length

  const signature = (row) => JSON.stringify([row.value, rowName(row)])
  const selectable = classified.filter((entry) => entry.kind === "selectable")
  const selectableSignatures = new Set(selectable.map(({ row }) => signature(row)))
  counts.distinctSelectable = selectableSignatures.size

  // Duplicates among selectable rows: exact repeats (native Popular/All
  // groups) may be allowed explicitly; one value with conflicting
  // names is ambiguous under any allowance.
  counts.exactDuplicates = selectable.length - selectableSignatures.size
  if (counts.exactDuplicates && input.allowExactDuplicates !== true)
    addReason("duplicate-rows", counts.exactDuplicates)
  const namesByValue = new Map()
  for (const { row } of selectable) {
    if (!namesByValue.has(row.value)) namesByValue.set(row.value, new Set())
    namesByValue.get(row.value).add(rowName(row))
  }
  const conflictingValues = new Set([...namesByValue.entries()]
    .filter(([, names]) => names.size > 1).map(([value]) => value))
  // A selectable value shadowed by a disabled/locked/upgrade row with
  // the same value is equally ambiguous: exact selection matches both
  // rows and refuses, so listing the selectable twin advertises a
  // model that cannot be selected (or, natively, whichever twin the
  // select happens to pick first).
  const shadowedValues = new Set(classified
    .filter(({ kind }) => ["disabled", "locked", "upgrade"].includes(kind))
    .map(({ row }) => row?.value)
    .filter((value) => typeof value === "string" && namesByValue.has(value)))
  for (const value of shadowedValues) conflictingValues.add(value)
  counts.conflictingDuplicates = conflictingValues.size
  if (counts.conflictingDuplicates)
    addReason("duplicate-value-conflict", counts.conflictingDuplicates)
  if (input.requireUniqueNames === true || input.site === "arena") {
    // Text identity is the visible label, so uniqueness is judged on
    // the folded label a host/agent actually sees: case variants,
    // NFC/NFD spellings and zero-width/format characters must not
    // evade the check by being byte-distinct but visually identical.
    // Arena requires it under attribute identity too (duplicate
    // visible rows are indistinguishable to hosts), and the router
    // label's spelling variants ("Max Router" / "MaxRouter" /
    // "max-router") are one label: a dynamic rename listing both
    // spellings is ambiguous, never two routers.
    const foldName = (name) => {
      const folded = name.normalize("NFC")
        .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")
        .replace(/\s+/g, " ").trim().toLowerCase()
      return folded.replace(/[\s_-]+/g, "") === "maxrouter" ? "maxrouter" : folded
    }
    const valuesByName = new Map()
    for (const { row } of selectable) {
      const name = foldName(rowName(row))
      if (!valuesByName.has(name)) valuesByName.set(name, new Set())
      valuesByName.get(name).add(row.value)
    }
    const repeated = [...valuesByName.values()].filter((values) => values.size > 1).length
    if (repeated) addReason("duplicate-visible-names", repeated)
  }

  // Parsed list: match by exact UI value (names may be truncated for
  // display). A parsed row without a value may match a unique visible
  // name; anything else has no rendered evidence.
  const rawValuesByKind = { selectable: new Set(), disabled: new Set(),
    upgrade: new Set(), locked: new Set(), invalid: new Set() }
  for (const { row, kind } of classified)
    if (row && typeof row.value === "string") rawValuesByKind[kind].add(row.value)
  const selectableValues = rawValuesByKind.selectable
  const uniqueNameValue = new Map()
  for (const { row } of selectable) {
    const name = rowName(row)
    uniqueNameValue.set(name, uniqueNameValue.has(name) ? null : row.value)
  }
  const parsedValues = []
  const routerIndexes = []
  let invalidParsed = 0, notInRaw = 0
  parsedRows.forEach((row, index) => {
    if (classifyModelLabel({ site: input.site, ...row }).kind === "router") routerIndexes.push(index)
    if (!row || typeof row !== "object") { invalidParsed++; return }
    let value = typeof row.value === "string" && row.value ? row.value : null
    if (value === null && rowName(row) !== null)
      value = uniqueNameValue.get(rowName(row)) ?? null
    if (value === null) { invalidParsed++; return }
    parsedValues.push(value)
    if (![...Object.values(rawValuesByKind)].some((values) => values.has(value)))
      notInRaw++
  })
  counts.routers = routerIndexes.length
  if (invalidParsed) addReason("invalid-parsed-rows", invalidParsed)
  if (notInRaw) addReason("parsed-row-not-in-raw", notInRaw)
  const parsedValueSet = new Set(parsedValues)
  const duplicateParsed = parsedValues.length - parsedValueSet.size
  if (duplicateParsed) addReason("duplicate-parsed-rows", duplicateParsed)
  // Advertised = distinct parsed values a host would list. On a
  // complete catalogue this equals distinctSelectable (enabled,
  // non-Upgrade/locked rows only): raw 23 with 13 Upgrade rows
  // advertises 10, never 23.
  counts.advertised = parsedValueSet.size
  for (const [kind, code, countKey] of [
    ["locked", "locked-row-listed", "leakedLocked"],
    ["disabled", "disabled-row-listed", "leakedDisabled"],
    ["upgrade", "upgrade-row-listed", "leakedUpgrade"]
  ]) {
    counts[countKey] = [...parsedValueSet]
      .filter((value) => rawValuesByKind[kind].has(value) &&
        !selectableValues.has(value)).length
    if (counts[countKey]) addReason(code, counts[countKey])
  }

  // Skipped rows: invalid rendered rows were dropped silently, and
  // selectable values absent from the parsed list never reached hosts.
  const skippedSelectable = [...selectableValues]
    .filter((value) => !parsedValueSet.has(value)).length
  if (counts.invalid) addReason("skipped-invalid-rows", counts.invalid)
  if (skippedSelectable) addReason("skipped-selectable-rows", skippedSelectable)
  counts.skipped = counts.invalid + skippedSelectable
  if (parsedValueSet.size === 0) addReason("empty-catalogue")

  // Lazy-menu stability: the selectable/invalid signature set must not
  // change between reads. Filtered rows appearing or leaving do not
  // change the usable catalogue and are not instability.
  const stabilitySignatures = (rows) => new Set(rows
    .filter((row) => ["selectable", "invalid"]
      .includes(classifyCatalogueRow(row, options)))
    .map((row) => row && typeof row === "object"
      ? JSON.stringify([row.value ?? null, rowName(row)]) : "invalid-row"))
  if (secondReadRows === undefined) {
    if (input.requireStabilityProof !== false) addReason("stability-not-proven")
  } else {
    const first = stabilitySignatures(rawRows)
    const second = stabilitySignatures(secondReadRows)
    counts.unstableAdded = [...second].filter((sig) => !first.has(sig)).length
    counts.unstableRemoved = [...first].filter((sig) => !second.has(sig)).length
    if (counts.unstableAdded || counts.unstableRemoved)
      addReason("unstable-reads", counts.unstableAdded + counts.unstableRemoved)
  }

  // Virtualization math: setSize counts every position. Observed
  // non-selectable rows explain part of it; unobserved positions may
  // hide selectable models, and more observed positions than setSize
  // means the count evidence itself is inconsistent. Only DISTINCT
  // observed rows count as positions: exact duplicate renderings
  // (native Popular/All groups) neither fill unobserved positions nor
  // inflate the count past setSize.
  if (input.setSize !== undefined && input.setSize !== null) {
    if (!Number.isInteger(input.setSize) || input.setSize < 0 ||
        input.setSize > MAX_CATALOGUE_ROWS) {
      addReason("invalid-setsize")
    } else {
      counts.setSize = input.setSize
      const positionSignature = ({ row, kind }) =>
        JSON.stringify([kind, row.value ?? null, rowName(row)])
      // Non-object entries are malformed evidence, not rendered
      // positions, so they cannot fill setSize either.
      const rendered = classified.filter(
        (entry) => entry.row && typeof entry.row === "object")
      const observedPositions = new Set(rendered.map(positionSignature)).size
      const nonSelectableDistinct = new Set(rendered
        .filter((entry) => entry.kind !== "selectable")
        .map(positionSignature)).size
      counts.expectedSelectable = Math.max(0, input.setSize - nonSelectableDistinct)
      counts.missingFromSetSize = Math.max(0, input.setSize - observedPositions)
      if (observedPositions < input.setSize)
        addReason("virtualized-incomplete", counts.missingFromSetSize)
      if (observedPositions > input.setSize)
        addReason("virtualization-count-inconsistent", observedPositions - input.setSize)
    }
  }
  return finish(routerIndexes)
}
