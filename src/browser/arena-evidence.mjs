// Arena signed-in evidence safeguards (sections lane).
//
// Evidence basis: f8bdb87 recorded signed-in structural evidence
// from Muse's cloud browser (2026-12-20, NOT the owner machine):
// Mode Chat/Agent; Modality Auto/Text/Code/Web Search/Image/Video;
// picker search with Text/Code/Image/Search filters; Text Models
// dynamic with exact spaced "Max Router" selected plus 19 specific
// labels in that snapshot; side-by-side via @ adding up to 2 models;
// Text at /text; first-send Terms dialog; Generating.../Stop busy
// shape; Like/Dislike/Copy + Ask followup completion shape; a named
// label completed one reply and a follow-up.
//
// That evidence supplies NO DOM selectors. This module is pure
// decision logic over normalized captures: it classifies menus and
// triggers, verifies capture scope, remodels @ side-by-side, stops
// on Terms, and gates tool-bearing agent turns across sections. It
// never clicks, sends, signs in, accepts Terms, or claims a backend
// model or native tool calling. Arena dispatch stays fail-closed
// until owner-machine inspector evidence plus a reviewed map exist;
// caller-claimed mapped evidence here can only ever enable the
// Chat+Text / Chat+Code candidates, exactly like arena-routing.
import { createHash } from "node:crypto"
import { classifyArenaPickerLabel } from "./sites.mjs"
import { canonicalModelLabelKey, isPlaceholderModelLabel }
  from "./model-identity.mjs"

const freeze = (value) => Object.freeze(value)
const isPlainObject = (value) => !!value && typeof value === "object"
  && !Array.isArray(value)

export const ARENA_EVIDENCE_MODES = freeze(["Chat", "Agent"])
export const ARENA_EVIDENCE_MODALITIES = freeze(
  ["Auto", "Text", "Code", "Web Search", "Image", "Video"])
// Picker filter spellings observed signed-in. "Search" here is a
// filter, never the "Web Search" modality; the two never alias.
export const ARENA_PICKER_FILTERS = freeze(["Text", "Code", "Image", "Search"])
// Container/option role vocabularies match the inspector's
// discovery selector (bin/inspect-arena-menus.mjs ARENA_MENU_ROLES /
// ARENA_OPTION_ROLES, plus group/toolbar/checkbox/button shapes the
// classifier also proves): a picker the inspector can discover must
// not stay "ambiguous" forever in classification.
export const ARENA_CONTAINER_ROLES = freeze(
  ["dialog", "alertdialog", "listbox", "menu", "tree", "grid", "group",
    "radiogroup", "tablist", "toolbar"])
export const ARENA_OPTION_ROLES = freeze(
  ["option", "menuitem", "menuitemradio", "menuitemcheckbox", "radio",
    "button", "tab", "checkbox", "treeitem"])
export const ARENA_CAPTURE_PHASES = freeze([
  "menu-open", "picker-open", "terms-gate", "generating", "done",
  "followup-ready", "unknown"
])
export const ARENA_TERMS_STOP_CODE = "ARENA_STOP_TERMS_GATE"
export const ARENA_TERMS_GATE_CODE = "BROWSER_ARENA_TERMS_GATE"

const cleanLabel = (value) => typeof value === "string"
  ? value.trim().replace(/\s+/g, " ") : null
// Axis rows may carry glued description text ("ChatCompare and test
// latest models" in the anonymous capture); the axis name is a
// prefix. Filter and model labels are exact: a model whose name
// merely starts with an axis word is never an axis row.
const axisPrefix = (label, names) => {
  if (!label) return null
  return names.find((name) => label === name
    || (label.startsWith(name) && /[A-Z]/.test(label[name.length] ?? ""))) ?? null
}
const exactIn = (label, names) => label !== null && names.includes(label)

function roleCountsOf(options) {
  const counts = {}
  for (const option of options) {
    const role = ARENA_OPTION_ROLES.includes(option?.role) ? option.role : "none"
    counts[role] = (counts[role] ?? 0) + 1
  }
  return freeze(counts)
}

// Classify one captured menu container. Proven requires a known
// container role AND a row vocabulary that names exactly one kind:
// mode rows, modality rows, picker filters + model rows, or model
// rows under a model-labelled/searchable picker. Mixed vocabularies
// (exact filter "Search" among modality rows, mode+modality rows,
// axis rows among models without picker context) are ambiguous and
// fail closed: they prove no section, picker or catalogue scope.
export function classifyArenaMenuCapture(menu) {
  const allOptions = Array.isArray(menu?.options) ? menu.options : []
  const options = allOptions.slice(0, 250)
  // H82-11: truncation is evidence loss, never a proven menu. Rows
  // past the cap (or dropped for an over-long label) can carry the
  // axis/filter rows that make the vocabulary mixed; silently
  // dropping them proved a model menu that was never fully read.
  const rowsTruncated = allOptions.length > options.length
  const longRowDropped = options.some((option) => {
    const label = cleanLabel(option?.label)
    return label !== null && label.length > 256
  })
  const labels = options.map((option) => cleanLabel(option?.label))
    .filter((label) => label && label.length <= 256)
  const containerRole = ARENA_CONTAINER_ROLES.includes(menu?.role)
    ? menu.role : null
  const label = cleanLabel(menu?.label)
  const filterLabels = labels.filter((entry) =>
    exactIn(entry, ARENA_PICKER_FILTERS))
  const modeRows = labels.filter((entry) =>
    axisPrefix(entry, ARENA_EVIDENCE_MODES))
  const modalityRows = labels.filter((entry) =>
    axisPrefix(entry, ARENA_EVIDENCE_MODALITIES))
  const modelLabels = labels.filter((entry) =>
    !exactIn(entry, ARENA_PICKER_FILTERS)
    && !axisPrefix(entry, ARENA_EVIDENCE_MODES)
    && !axisPrefix(entry, ARENA_EVIDENCE_MODALITIES)
    && !isPlaceholderModelLabel(entry))
  const modalityNonFilterRows = modalityRows.filter((entry) =>
    !exactIn(entry, ARENA_PICKER_FILTERS))
  const pickerContext = /model|suggestions|search/i.test(label ?? "")
    || menu?.searchPresent === true
    || (menu?.attributeCounts?.dataModelMarker ?? 0) > 0
    || options.some((option) => option?.hasModelMarker === true)
  const reasons = []
  let kind = "unknown"
  if (modeRows.length && !modalityRows.length && !modelLabels.length
      && !filterLabels.length) kind = "mode"
  // Exact Text/Code/Image are both filter and modality spellings;
  // without model rows or the Search filter they read as modality.
  else if (modalityRows.length && !modeRows.length && !modelLabels.length
      && !filterLabels.includes("Search")) kind = "modality"
  else if (modelLabels.length && !modeRows.length
      && !modalityNonFilterRows.length
      && (pickerContext || filterLabels.length)) kind = "model"
  else if (filterLabels.includes("Search") && !modelLabels.length
      && !modeRows.length && !modalityRows.length) kind = "filter"
  if (kind === "unknown") reasons.push("mixed-or-unrecognized-row-vocabulary")
  if (filterLabels.includes("Search") && modalityNonFilterRows.length)
    reasons.push("filter-search-is-not-web-search-modality")
  // A capture past the row bound is truncated evidence: rows
  // beyond the bound could carry a mixed vocabulary, so the
  // subset never proves the menu kind.
  if (Array.isArray(menu?.options) && menu.options.length > 250)
    reasons.push("menu-capture-truncated")
  if (!containerRole) reasons.push("container-role-unproven")
  if (labels.some((entry) => isPlaceholderModelLabel(entry)))
    reasons.push("placeholder-row-present")
  if (rowsTruncated) reasons.push("menu-rows-truncated")
  if (longRowDropped) reasons.push("menu-row-label-dropped")
  const state = kind === "unknown" ? "ambiguous"
    : reasons.length ? "ambiguous" : "proven"
  return freeze({
    kind, state, containerRole,
    filterLabels: freeze([...new Set(filterLabels)]),
    // A truncated/dropped-row capture proves no catalogue scope, so
    // its model rows are not exported as a proven label set.
    modelLabels: freeze(kind === "model" && !rowsTruncated
      && !longRowDropped ? modelLabels : []),
    roleCounts: roleCountsOf(options),
    reasons: freeze(reasons)
  })
}

// Trigger capture: exact visible vocabulary only, attribute PRESENCE
// booleans only. A named-model trigger label is exported only when
// it is the exact router label or the generic Model word: an
// arbitrary trigger text may be account/person-shaped and is dropped
// rather than exported. Unknown roles drop the row entirely.
const TRIGGER_KINDS = new Map([
  ["Chat", "mode"], ["Agent", "mode"],
  ["Auto", "modality"], ["Text", "modality"], ["Code", "modality"],
  ["Web Search", "modality"], ["Image", "modality"], ["Video", "modality"],
  ["Model", "model"], ["Max Router", "model"], ["MaxRouter", "model"],
  ["Search", "filter"], ["Stop", "stop"], ["Generating...", "generating"],
  ["Ask followup", "followup"], ["Like", "answer-action"],
  ["Dislike", "answer-action"], ["Copy", "answer-action"],
  ["New Chat", "new-chat"], ["Send", "send"]
])
const TRIGGER_ROLES = new Set(["button", "textbox", "combobox", "tab",
  "menuitem", "option", "radio", "link"])
const TRIGGER_ATTRIBUTES = ["ariaHaspopup", "ariaExpanded", "ariaControls",
  "ariaSelected", "ariaChecked", "ariaPressed", "ariaDisabled",
  "dataModelMarker"]
export function sanitizeArenaTriggerCaptures(triggers) {
  const out = []
  for (const trigger of Array.isArray(triggers) ? triggers.slice(0, 64) : []) {
    const label = cleanLabel(trigger?.label)
    const kind = label ? TRIGGER_KINDS.get(label) : undefined
    if (!kind || !TRIGGER_ROLES.has(trigger?.role)) continue
    const attributes = {}
    for (const key of TRIGGER_ATTRIBUTES)
      if (trigger.attributes?.[key] === true) attributes[key] = true
    out.push(freeze({ kind, label, role: trigger.role,
      disabled: trigger.disabled === true,
      attributes: freeze(attributes) }))
  }
  return freeze(out)
}

// Capture phase from structural flags only. Terms outranks every
// other shape (a Terms dialog over a generating surface is still a
// human gate); contradictory busy+done shapes are ambiguous, never
// resolved by precedence into a completion claim.
export function deriveArenaCapturePhase(flags = {}) {
  const source = isPlainObject(flags) ? flags : {}
  if (source.termsDialog === true)
    return freeze({ phase: "terms-gate", state: "proven" })
  const generating = source.generating === true || source.stopControl === true
  const done = source.answerActions === true
  const followup = source.followupComposer === true
  if (generating && (done || followup))
    return freeze({ phase: "unknown", state: "ambiguous" })
  if (generating) return freeze({ phase: "generating", state: "proven" })
  if (done && followup) return freeze({ phase: "followup-ready", state: "proven" })
  if (done) return freeze({ phase: "done", state: "proven" })
  if (followup) return freeze({ phase: "followup-ready", state: "proven" })
  if (source.pickerOpen === true)
    return freeze({ phase: "picker-open", state: "proven" })
  if (source.menuOpen === true)
    return freeze({ phase: "menu-open", state: "proven" })
  return freeze({ phase: "unknown", state: "unknown" })
}

export function classifyArenaTermsGate(observation = {}) {
  if (!isPlainObject(observation) || observation.termsDialog !== true
      && observation.termsGate !== true) return null
  return freeze({
    kind: "terms-gate", code: ARENA_TERMS_STOP_CODE,
    browserCode: ARENA_TERMS_GATE_CODE, action: "owner-terms-choice",
    autoAccept: false, dispatchAllowed: false, resendAllowed: false,
    reason: "first-send Terms dialog is the owner's visible choice; "
      + "the driver never auto-accepts, clicks through, or resends"
  })
}

// @ side-by-side remodel: signed-in entry adds up to 2 models via @
// in the composer, not two independent pickers. Identity is the
// ORDERED mention pair; one mention is not a comparison, duplicates
// name no pair, and attribution/vote stay unproven, so comparison
// answers never dispatch as an agent/tool route.
export function validateArenaSideBySideMentions(mentions) {
  const fail = (code, reason) => freeze({ ok: false, code, reason,
    entry: "@", mentionCount: Array.isArray(mentions) ? mentions.length : 0,
    mentions: freeze([]), dispatchAllowed: false,
    attributionMapped: false, voteRequirement: "unknown", scopeKey: null })
  if (!Array.isArray(mentions) || mentions.length !== 2)
    return fail("ARENA_SIDE_BY_SIDE_MENTIONS_REQUIRED",
      "@ side-by-side identity requires exactly 2 ordered mentions (up to 2 observed); fewer is not a comparison and more is unproven")
  const labels = mentions.map((mention) =>
    cleanLabel(typeof mention === "string" ? mention : mention?.label))
  if (labels.some((label) => !label || label.length > 256
      || isPlaceholderModelLabel(label)))
    return fail("ARENA_SIDE_BY_SIDE_MENTION_INVALID",
      "each @ mention must be a bounded visible picker label, never placeholder trigger text")
  if (canonicalModelLabelKey(labels[0]) === canonicalModelLabelKey(labels[1]))
    return fail("ARENA_SIDE_BY_SIDE_MENTION_DUPLICATE",
      "the same label mentioned twice names no comparison pair")
  const classified = labels.map((label, index) => {
    const entry = classifyArenaPickerLabel(label)
    return freeze({ position: index + 1, label, kind: entry.kind,
      orchestratorChosen: entry.orchestratorChosen,
      backendModelClaim: false })
  })
  return freeze({ ok: true, code: null, entry: "@", mentionCount: 2,
    mentions: freeze(classified), dispatchAllowed: false,
    attributionMapped: false, voteRequirement: "unknown",
    scopeKey: `arena-scope-${createHash("sha256").update(JSON.stringify(
      ["arena", "side-by-side", "@", labels])).digest("hex").slice(0, 32)}`,
    reason: "ordered @ mention pair recorded; per-mention attribution and vote requirement unmapped, dispatch fail-closed" })
}

const VIEW_SCOPE = freeze({
  text: freeze({ path: "/text", mode: "Chat", modality: "Text", filter: "Text" }),
  code: freeze({ path: "/code", mode: "Chat", modality: "Code", filter: "Code" }),
  side: freeze({ path: "/side-by-side", mode: null, modality: null, filter: null })
})
// Scope verification binds one capture to exactly one surface:
// view, route path, selected Mode, selected Modality, picker filter
// and auth state must all agree. A filter never substitutes for the
// modality, the legacy /text/direct alias never proves /text scope,
// and guest/unknown auth never proves owner-mapping scope.
export function verifyArenaCaptureScope(input = {}) {
  const source = isPlainObject(input) ? input : {}
  const expected = VIEW_SCOPE[source.view] ?? null
  const reasons = []
  if (!expected) reasons.push("view-out-of-scope")
  const aliasPath = source.view === "text" && source.path === "/text/direct"
  if (expected && source.path !== expected.path)
    reasons.push(aliasPath ? "legacy-alias-path-not-dispatch-scope"
      : "path-mismatch")
  if (expected?.mode && source.mode !== expected.mode)
    reasons.push("mode-mismatch")
  if (expected && !expected.mode
      && !ARENA_EVIDENCE_MODES.includes(source.mode))
    reasons.push("mode-unproven")
  if (expected?.modality && source.modality !== expected.modality)
    reasons.push("modality-mismatch")
  if (expected && !expected.modality
      && !ARENA_EVIDENCE_MODALITIES.includes(source.modality))
    reasons.push("modality-unproven")
  const filter = source.filter ?? null
  if (filter !== null && !ARENA_PICKER_FILTERS.includes(filter))
    reasons.push("filter-unknown")
  // The picker filter is part of the scope proof, not decoration:
  // a Text/Code capture with no proven filter has not proven which
  // catalogue it read, and a filter claimed on the side-by-side
  // surface (which has no picker filter) is out of scope.
  else if (expected?.filter && filter === null)
    reasons.push("filter-unproven")
  else if (expected?.filter && filter !== expected.filter)
    reasons.push("filter-scope-mismatch")
  else if (expected && !expected.filter && filter !== null)
    reasons.push("filter-scope-mismatch")
  if (source.authState !== "signed-in") reasons.push("auth-not-signed-in")
  let mentions = null
  if (source.view === "side") {
    mentions = validateArenaSideBySideMentions(source.mentions ?? [])
    if (!mentions.ok) reasons.push("side-by-side-mentions-unproven")
  }
  return freeze({
    ok: reasons.length === 0,
    code: reasons.length ? "ARENA_CAPTURE_SCOPE_UNVERIFIED" : null,
    view: expected ? source.view : null, aliasPath,
    mode: ARENA_EVIDENCE_MODES.includes(source.mode) ? source.mode : null,
    modality: ARENA_EVIDENCE_MODALITIES.includes(source.modality)
      ? source.modality : null,
    filter, mentions, reasons: freeze(reasons)
  })
}

// Tool-bearing agent turns across Arena sections. Only Chat+Text
// and Chat+Code may ever carry the sequential text-marker tool
// bridge (never native tool calling); Web Search, Side-by-Side/@,
// Auto, Agent, Image, Video and the Max Router label-as-section
// fail closed even when claimed mapped or explicitly chosen. The
// exact "Max Router" label inside Text/Code is orchestrator-chosen:
// explicit owner choice of that exact label plus observed catalogue
// scope are both required, and it is never a named backend model.
//
// Section switching happens only BETWEEN tool turns: a pending tool
// call, marker/guard/ack repair, chunk delivery, generating,
// dispatched-uncertain or Terms gate blocks any switch, and a
// checkpoint carrying a pending call or internal repair stamp can
// never be laundered into the new section. A repair continuation in
// the SAME section/scope is not a switch and keeps its repair
// state; a landed switch re-instructs the marker bridge in the new
// section under a new checkpoint scope linked to its parent.
const TOOL_CANDIDATES = new Set(["text", "code"])
const TOOL_SECTIONS = new Set(["text", "code", "search", "side-by-side",
  "auto", "agent", "image", "video", "maxrouter-label"])
const SWITCH_BLOCKING_PHASES = new Set(["awaiting-tool-result",
  "marker-repair", "guard-repair", "ack-repair", "chunk-part",
  "chunk-final", "chunk-completion", "generating",
  "dispatched-uncertain", "terms-gate", "dispatch-pending"])
const REPAIR_PHASES = new Set(["marker-repair", "guard-repair", "ack-repair"])
export function planArenaToolTurnSection(input = {}) {
  const source = isPlainObject(input) ? input : {}
  const from = TOOL_SECTIONS.has(source.fromSection) ? source.fromSection : null
  const to = TOOL_SECTIONS.has(source.toSection) ? source.toSection : null
  const label = cleanLabel(source.modelLabel)
  const routerLabel = !!label && !isPlaceholderModelLabel(label)
    && classifyArenaPickerLabel(label).kind === "router"
  const decision = ({ action, code = null, dispatchAllowed = false, reason,
      announcement = null, repairStateCarries = false,
      checkpointReusable = false }) => freeze({
    action, code, fromSection: from, toSection: to,
    modelLabel: label, modelKind: label ? (routerLabel ? "router" : "named-label") : null,
    backendModelClaim: false, dispatchAllowed, announcement, reason,
    marker: freeze({
      reinstructRequired: dispatchAllowed && from !== null && from !== to,
      repairStateCarries,
      nativeToolCallingClaim: false,
      bridge: "sequential-text-marker"
    }),
    checkpoint: freeze({
      reusable: checkpointReusable,
      newScopeRequired: from !== null && to !== null && from !== to,
      parentLinkRequired: from !== null && to !== null && from !== to
    })
  })
  const fail = (code, reason) =>
    decision({ action: "fail-closed", code, reason })
  if (!to) return fail("INVALID_ARENA_SECTION",
    "target is not an Arena section; Battle/Max are not sections")
  // An unknown/absent source section is unproven, never a "stay":
  // dispatch requires knowing which section the turn leaves.
  if (!from) return fail("INVALID_ARENA_SECTION",
    "source is not a proven Arena section; unknown source never dispatches")
  if (!label) return fail("ARENA_LABEL_NOT_IN_SECTION",
    "no model label was observed in the target section; attribution unproven")
  if (label && isPlaceholderModelLabel(label))
    return fail("ARENA_LABEL_NOT_IN_SECTION",
      "placeholder trigger text is not a picker label; attribution unproven")
  if (!TOOL_CANDIDATES.has(to))
    return fail("ARENA_SECTION_NOT_AGENT_CANDIDATE",
      `${to} never carries tool-bearing agent turns; only Chat+Text/Chat+Code are candidates, claimed mapping and @ mentions included`)
  const mapped = new Set(Array.isArray(source.mappedSections)
    ? source.mappedSections.filter((entry) => TOOL_SECTIONS.has(entry)) : [])
  if (!mapped.has(to))
    return fail("ARENA_SECTION_UNMAPPED",
      `${to} has no reviewed signed-in chat map; tool dispatch fail-closed`)
  if (source.labelObservedInTarget !== true)
    return fail("ARENA_LABEL_CATALOGUE_REQUIRED",
      "label membership in the target section catalogue is unproven; invented or wrong-section labels never dispatch")
  const explicit = isPlainObject(source.explicitChoice)
    ? source.explicitChoice : null
  if (explicit?.section && explicit.section !== to)
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "explicit section choice contradicts the tool-turn target; nothing was substituted")
  if (explicit?.modelLabel
      && cleanLabel(explicit.modelLabel) !== label)
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "explicit model choice contradicts the observed target label; nothing was substituted")
  if (routerLabel && !(explicit?.ownerExplicit === true
      && cleanLabel(explicit.modelLabel) === label))
    return fail("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
      "router label is orchestrator-chosen; only an explicit owner choice of that exact label may select it, never inference")
  const phase = typeof source.toolPhase === "string"
    ? source.toolPhase : "unknown"
  // An unrecognized phase (including idle/unknown) proves nothing
  // about turn state; only between-tool-turns (switch or stay) and
  // same-section repair continuations may ever dispatch.
  if (phase !== "between-tool-turns" && !REPAIR_PHASES.has(phase)
      && !SWITCH_BLOCKING_PHASES.has(phase))
    return fail("ARENA_SWITCH_MID_TOOL_TURN",
      "tool phase is unproven; switches and tool turns happen only between tool turns")
  const checkpoint = isPlainObject(source.checkpoint) ? source.checkpoint : null
  const switching = from !== null && from !== to
  // Beyond-cap H61 lower: a pending call named by its id string
  // ("call-123") or carried on the checkpoint in a non-boolean
  // spelling bypassed the pending proof and switched sections
  // mid-tool-turn. Any present pending evidence that is not an
  // explicit false/null counts as pending, never as absent.
  const pendingEvidence = (value) => value !== undefined
    && value !== null && value !== false
  const pending = pendingEvidence(source.pendingToolCall)
    || pendingEvidence(checkpoint?.pendingToolCall)
  // H82-10: pending/uncertain state blocks dispatch in the SAME
  // section too, not only a switch. A between-tool-turns claim
  // beside a pending call, a dispatched-uncertain/dispatch-pending
  // checkpoint, or an unreconciled repair stamp was laundered into
  // dispatchAllowed stay; the turn must reconcile/deliver first.
  const checkpointPhase = typeof checkpoint?.phase === "string"
    ? checkpoint.phase : null
  if (checkpointPhase === "dispatched-uncertain"
      || checkpointPhase === "dispatch-pending")
    return fail("ARENA_SWITCH_UNCERTAIN_TURN",
      `checkpoint phase ${checkpointPhase} requires tab-evidence reconciliation before any dispatch, same section included; nothing was resent`)
  if (["generating", "terms-gate", "paused-challenge",
      "paused-login", "paused-terms"].includes(checkpointPhase))
    return fail("ARENA_SWITCH_MID_TOOL_TURN",
      `checkpoint phase ${checkpointPhase} blocks dispatch until the pause/generation resolves; nothing was dispatched`)
  if (pending && phase === "between-tool-turns")
    return fail("ARENA_SWITCH_PENDING_TOOL_CALL",
      "a pending tool call contradicts a between-tool-turns claim; deliver its result or reconcile it in the same scope before dispatching")
  if (checkpointPhase === "awaiting-tool-result"
      && !pendingEvidence(checkpoint?.pendingToolCall))
    return fail("ARENA_SWITCH_PENDING_TOOL_CALL",
      "an awaiting-tool-result checkpoint without pending-call proof is unreconciled state; nothing was dispatched")
  const internalKind = checkpoint?.internalPhaseKind ?? null
  if (REPAIR_PHASES.has(internalKind)
      && !(REPAIR_PHASES.has(phase) && internalKind === phase))
    return fail("ARENA_SWITCH_PENDING_TOOL_CALL",
      "a checkpoint repair stamp that does not match the claimed repair phase is unreconciled repair state; it finishes or fails in its own scope before dispatch")
  if (phase === "terms-gate")
    return fail("ARENA_TERMS_GATE",
      "Terms gate is the owner's visible choice; nothing dispatched, accepted or resent")
  if (switching && pending)
    return fail("ARENA_SWITCH_PENDING_TOOL_CALL",
      "a pending tool call blocks section switching until its result is delivered and reconciled in the same scope")
  if (switching && checkpoint?.internalPhaseKind
      && REPAIR_PHASES.has(checkpoint.internalPhaseKind))
    return fail("ARENA_SWITCH_PENDING_TOOL_CALL",
      "a checkpoint repair stamp blocks section switching; repair finishes or fails in its own section scope")
  if (switching && SWITCH_BLOCKING_PHASES.has(phase))
    return fail(phase === "dispatched-uncertain"
        ? "ARENA_SWITCH_UNCERTAIN_TURN" : "ARENA_SWITCH_MID_TOOL_TURN",
      `section switch refused during ${phase}; switches happen only between tool turns`)
  if (!switching && phase !== "between-tool-turns"
      && !REPAIR_PHASES.has(phase))
    return fail("ARENA_SWITCH_MID_TOOL_TURN",
      `tool turn refused during ${phase}; reconcile the current turn first`)
  if (checkpoint && checkpoint.section && checkpoint.section !== to
      && !switching)
    return fail("ARENA_CHECKPOINT_SECTION_MISMATCH",
      "checkpoint was taken in another section; it is never reused across sections")
  const repairContinuation = !switching && REPAIR_PHASES.has(phase)
  return decision({
    action: switching ? "switch" : "stay", dispatchAllowed: true,
    repairStateCarries: repairContinuation,
    // A repair-stamped checkpoint is reusable only as the repair
    // continuation itself; beside a between-tool-turns phase the
    // stamp is unreconciled repair state, never a clean reuse.
    checkpointReusable: !switching && !!checkpoint
      && checkpoint.section === to && !pending
      && (!REPAIR_PHASES.has(checkpoint.internalPhaseKind)
        || repairContinuation),
    announcement: switching
      ? `Arena section switch: ${from} -> ${to} between tool turns. Marker bridge re-instructed in the new section; new checkpoint scope, prior checkpoint not reused.`
      : null,
    reason: repairContinuation
      ? "repair continuation in the same section scope"
      : switching ? "between-tool-turns section switch"
        : "tool turn in the current candidate section"
  })
}
