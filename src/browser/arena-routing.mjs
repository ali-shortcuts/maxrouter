// Arena modality routing: taxonomy + pure routing decisions (lane A).
//
// Evidence basis: docs/ARENA-RUNBOOK.md and the Arena taxonomy in
// sites.mjs (anonymous public-UI snapshots, 2026-12-19). Arena has NO
// reviewed chat map: every section below is unmapped and dispatch
// fail-closed. This module only decides WHERE a request would go and
// whether dispatch may proceed given caller-supplied availability
// evidence; it never clicks, sends, logs in, or claims a backend model.
//
// Rules enforced here:
// - coding/debug -> Code (Text is a suitable announced fallback/stay);
// - research/current-info -> Web Search; comparison -> Side-by-Side
//   (never with a named model); general -> Text;
// - Auto, Agent mode and the MaxRouter picker label are
//   orchestrator-chosen routers: only on explicit owner choice, never
//   inferred, and never presented as a named backend model;
// - candidate gate: only Chat+Text / Chat+Code may ever dispatch.
//   Caller-claimed mappedSections evidence can never flip Search,
//   Side-by-Side, Auto, Agent or the MaxRouter-label section into a
//   dispatchable agent route, owner choice included;
// - a named/router picker label dispatches only with observed
//   per-section catalogue evidence (availability.sectionLabels:
//   { text: [...], code: [...] }) proving the label exists in the
//   target section; invented or wrong-section labels fail closed,
//   and a label present in both sections demands an explicit scope;
// - section switches happen only between turns and are announced,
//   including the announced Code->Text fallback;
// - conversation/checkpoint identity is scoped per section and
//   bound account (hash-only; the opaque hashed account/profile
//   fingerprint, never a raw ID) and a checkpoint is reusable
//   only under the exact section, conversation, model label,
//   settled turn state and account identity it was taken in; an
//   unbound or mismatched leg fails closed with a named refusal;
// - a turn already generating/composing (or in an unknown state)
//   is never dispatch-allowed, stay or switch: only idle,
//   between-turns and awaiting-tool-result may dispatch;
// - unmapped, locked, 403, 429 and challenge states fail closed with
//   no silent model/section substitution and no evasion reroute.
import { createHash } from "node:crypto"
import { classifyArenaPickerLabel } from "./sites.mjs"
import { canonicalModelLabelKey, isPlaceholderModelLabel }
  from "./model-identity.mjs"

const section = (entry) => Object.freeze({
  chatMapped: false, dispatch: "fail-closed",
  evidenceState: "unmapped-fail-closed (anonymous menu evidence only, 2026-12-19; no signed-in reviewed map)",
  requiresExplicitOwnerChoice: false, backendModelClaim: false,
  namedModelAllowed: true, ...entry
})

export const ARENA_ROUTING_SECTIONS = Object.freeze([
  section({ id: "text", label: "Text", kind: "modality",
    purpose: "General single-answer chat with a selectable picker label.",
    modelChoice: "selectable-label", codingSuitability: "suitable",
    evidence: "Chat+Text anonymous picker showed 22 labels (2026-12-19); signed-in lifecycle unmapped." }),
  section({ id: "code", label: "Code", kind: "modality",
    purpose: "Coding/debug work with a selectable picker label; primary coding section.",
    modelChoice: "selectable-label", codingSuitability: "primary",
    evidence: "Chat+Code anonymous picker showed 19 labels (2026-12-19); signed-in lifecycle unmapped. Code modality is not a coding loop or native tool calling." }),
  section({ id: "side-by-side", label: "Side-by-Side", kind: "comparison-surface",
    purpose: "Compare two answers; per-slot attribution unproven, answers never merged or voted by the driver.",
    modelChoice: "comparison-unattributed", codingSuitability: "unsuitable",
    namedModelAllowed: false,
    evidence: "One shared Model trigger with 22 labels in anonymous capture; two slots/attribution/vote requirement unproven." }),
  section({ id: "search", label: "Web Search", kind: "modality",
    purpose: "Research and current-information questions.",
    modelChoice: "unknown-unmapped", codingSuitability: "unsuitable",
    namedModelAllowed: false,
    evidence: "Modality visible in anonymous menus; Search route previously returned HTTP 429 and was excluded, not revisited." }),
  section({ id: "auto", label: "Auto", kind: "modality",
    purpose: "Site-chosen routing; the orchestrator picks, no model can be promised.",
    modelChoice: "orchestrator-chosen", codingSuitability: "unknown-orchestrator",
    requiresExplicitOwnerChoice: true, namedModelAllowed: false,
    evidence: "Visible modality; site-chosen, not a selectable individual model." }),
  section({ id: "agent", label: "Agent", kind: "mode",
    purpose: "Hidden orchestrator mode; no enabled individual model picker observed.",
    modelChoice: "orchestrator-chosen", codingSuitability: "unknown-orchestrator",
    requiresExplicitOwnerChoice: true, namedModelAllowed: false,
    evidence: "Agent view showed no enabled individual Model picker and no Modality picker (anonymous, 2026-12-19)." }),
  section({ id: "maxrouter-label", label: "MaxRouter", kind: "router-label",
    purpose: "Picker router label inside a selectable section (Text/Code); backend unknown and unclaimed. Not this project, not a mode.",
    modelChoice: "orchestrator-chosen", codingSuitability: "unknown-orchestrator",
    requiresExplicitOwnerChoice: true, namedModelAllowed: false,
    evidence: "Router label classification per sites.mjs; presence/selectability must be proven per surface signed-in." }),
  section({ id: "image", label: "Image", kind: "modality",
    purpose: "Image generation; outside this text bridge.",
    modelChoice: "unknown-unmapped", codingSuitability: "unsuitable", namedModelAllowed: false,
    evidence: "Visible modality only; route previously HTTP 429, excluded." }),
  section({ id: "video", label: "Video", kind: "modality",
    purpose: "Video generation; outside this text bridge.",
    modelChoice: "unknown-unmapped", codingSuitability: "unsuitable", namedModelAllowed: false,
    evidence: "Visible only in Code-view modality menu (anonymous); route previously HTTP 429, excluded." })
])
const BY_ID = new Map(ARENA_ROUTING_SECTIONS.map((entry) => [entry.id, entry]))
const ALIASES = new Map([["web-search", "search"], ["websearch", "search"],
  ["sidebyside", "side-by-side"], ["compare", "side-by-side"], ["maxrouter", "maxrouter-label"]])
// Input bounds (security round 2): labels/hints are caller- or
// page-adjacent strings that land in decisions, announcements and
// logs, so length and control/bidi-spoof characters are bounded
// here, at the decision boundary, matching the wiring/identity
// bounds downstream (128-char routed label, 256-char picker row,
// 64-char section name). Availability arrays are evidence lists
// over nine sections / one picker catalogue, never unbounded scans.
const MAX_ROUTED_LABEL_LENGTH = 128
const MAX_CATALOGUE_LABEL_LENGTH = 256
const MAX_SECTION_NAME_LENGTH = 64
const MAX_SECTION_LIST = 32
const MAX_CATALOGUE_LABELS = 512
const MAX_LOCKED_LABELS = 512
const LABEL_CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/
const validLabel = (value, max) => typeof value === "string"
  && !!value.trim() && value.trim().length <= max
  && !LABEL_CONTROL.test(value)
const boundedList = (value, max) => value === undefined
  || (Array.isArray(value) && value.length <= max)
const normalizeSectionId = (value) => {
  if (typeof value !== "string" || value.length > MAX_SECTION_NAME_LENGTH)
    return null
  const key = value.trim().toLowerCase().replace(/[\s_]+/g, "-")
  return BY_ID.has(key) ? key : ALIASES.get(key) ?? null
}
export function arenaRoutingSection(id) {
  const found = BY_ID.get(normalizeSectionId(id))
  if (!found) throw new Error("INVALID_ARENA_SECTION: expected one of "
    + `${[...BY_ID.keys()].join(", ")}; Battle/Max are not Arena sections`)
  return found
}

// Opaque hashed account/profile fingerprint, mirroring
// arena-switcher.mjs: only this form is accepted, so a raw
// account ID/email can never enter scope keys or checkpoints.
const ACCOUNT_FINGERPRINT = /^arena-account-[a-f0-9]{64}$/
const accountFingerprintHash = (value) =>
  typeof value === "string" && ACCOUNT_FINGERPRINT.test(value)
    ? createHash("sha256").update(value).digest("hex") : null

export function arenaConversationScope(sectionId, conversationId,
  accountFingerprint = null) {
  const entry = arenaRoutingSection(sectionId)
  const fingerprintHash = accountFingerprintHash(accountFingerprint)
  const hash = typeof conversationId === "string" && conversationId
    && fingerprintHash
    ? createHash("sha256")
      .update(JSON.stringify([conversationId, fingerprintHash]))
      .digest("hex").slice(0, 32) : null
  return Object.freeze({ section: entry.id,
    accountFingerprintHash: fingerprintHash,
    scopeKey: hash ? `arena/${entry.id}/${hash}` : null })
}

const INTENTS = new Set(["coding", "debug", "research", "current-events",
  "comparison", "general", "image", "video"])
const INTENT_SECTION = { coding: "code", debug: "code", research: "search",
  "current-events": "search", comparison: "side-by-side", general: "text",
  image: "image", video: "video" }

const isPlainObject = (value) => !!value && typeof value === "object"
  && !Array.isArray(value)
const invalidHint = (detail) =>
  new Error(`INVALID_ARENA_ROUTING_HINT: ${detail}`)

function parseHintsNamespace(raw) {
  if (!isPlainObject(raw))
    throw invalidHint("metadata namespace must be an object")
  const hints = {}
  const sectionValues = ["arenaSection", "arena_section", "section"]
    .filter((key) => raw[key] !== undefined).map((key) => raw[key])
  for (const value of sectionValues) {
    const id = normalizeSectionId(value)
    if (!id) throw invalidHint("unknown section (value not shown)")
    if (hints.section !== undefined && hints.section !== id)
      throw invalidHint("conflicting section spellings; refusing to guess")
    hints.section = id
  }
  const intentValues = ["arenaIntent", "arena_intent", "intent"]
    .filter((key) => raw[key] !== undefined).map((key) => raw[key])
  for (const value of intentValues) {
    if (!INTENTS.has(value))
      throw invalidHint("unknown intent (value not shown)")
    if (hints.intent !== undefined && hints.intent !== value)
      throw invalidHint("conflicting intent spellings; refusing to guess")
    hints.intent = value
  }
  for (const [camel, snake] of [["needsCurrentInfo", "needs_current_info"],
      ["compareModels", "compare_models"], ["coding", "coding"]]) {
    const values = [camel, snake]
      .filter((key) => raw[key] !== undefined).map((key) => raw[key])
    for (const value of values) {
      if (typeof value !== "boolean")
        throw invalidHint(`${camel} must be boolean`)
      if (hints[camel] !== undefined && hints[camel] !== value)
        throw invalidHint(`conflicting ${camel} spellings; refusing to guess`)
      hints[camel] = value
    }
  }
  return hints
}

// Dual namespaces (maxrouter/arena) must agree field for field;
// neither spelling silently wins over a contradicting counterpart.
export function parseArenaRoutingHints(metadata) {
  if (metadata === null || metadata === undefined)
    return Object.freeze({})
  if (!isPlainObject(metadata))
    throw invalidHint("metadata must be an object")
  const parsed = ["maxrouter", "arena"]
    .filter((key) => metadata[key] !== undefined)
    .map((key) => parseHintsNamespace(metadata[key]))
  const hints = {}
  for (const entry of parsed)
    for (const [key, value] of Object.entries(entry)) {
      if (hints[key] !== undefined && hints[key] !== value)
        throw invalidHint(
          `conflicting ${key} across metadata namespaces; refusing to guess`)
      hints[key] = value
    }
  return Object.freeze(hints)
}

// Deterministic text heuristic, used ONLY when no intent/hints/metadata
// were supplied. It classifies the request, never the website.
export function classifyArenaRequest(text) {
  const value = typeof text === "string" ? text.toLowerCase() : ""
  // Strongest signal wins: fenced code is coding even when it
  // mentions today()/current/news, and coding keywords beat
  // current-events words (Search is not a coding section). Explicit
  // intent/hints always override this heuristic.
  if (value.includes("```"))
    return Object.freeze({ intent: "coding", section: "code", source: "text-heuristic" })
  if (/\b(compare|side by side|versus|vs\.?)\b/.test(value))
    return Object.freeze({ intent: "comparison", section: "side-by-side", source: "text-heuristic" })
  if (/\b(code|debug|stack trace|bug|function|compile|test|refactor|script)\b/.test(value))
    return Object.freeze({ intent: "coding", section: "code", source: "text-heuristic" })
  if (/\b(latest|today|current|news|recent|price of|weather)\b/.test(value))
    return Object.freeze({ intent: "current-events", section: "search", source: "text-heuristic" })
  return Object.freeze({ intent: "general", section: "text", source: "text-heuristic" })
}

const isRouterLabel = (label) =>
  validLabel(label, MAX_CATALOGUE_LABEL_LENGTH)
    && !isPlaceholderModelLabel(label)
    ? classifyArenaPickerLabel(label).kind === "router" : false

export function routeArenaRequest(input = {}) {
  const malformed = (reason) => decision({
    action: "fail-closed", code: "INVALID_ARENA_ROUTING_HINT",
    targetSection: null, modelLabel: null,
    input: isPlainObject(input) ? input : {}, currentSection: null, reason })
  if (!isPlainObject(input))
    return malformed("routing input must be an object")
  const availability = input.availability ?? {}
  if (!isPlainObject(availability)
      || !boundedList(availability.mappedSections, MAX_SECTION_LIST)
      || !boundedList(availability.lockedSections, MAX_SECTION_LIST)
      || (availability.sectionLabels !== undefined
        && (!isPlainObject(availability.sectionLabels)
          || Object.keys(availability.sectionLabels).length > 16
          || !boundedList(availability.sectionLabels.text,
            MAX_CATALOGUE_LABELS)
          || !boundedList(availability.sectionLabels.code,
            MAX_CATALOGUE_LABELS)))
      || (availability.httpStatus !== undefined
        && availability.httpStatus !== null
        && (!Number.isInteger(availability.httpStatus)
          || availability.httpStatus < 100
          || availability.httpStatus > 599))
      || ["challenge", "rateLimited", "loginRequired", "termsGate"].some((key) =>
        availability[key] !== undefined
        && typeof availability[key] !== "boolean")
      || !boundedList(input.lockedModelLabels, MAX_LOCKED_LABELS)
      || (input.lockedModelLabels ?? []).some((label) =>
        !validLabel(label, MAX_CATALOGUE_LABEL_LENGTH))
      || (input.tools !== undefined && !Array.isArray(input.tools))
      || (input.current !== undefined && input.current !== null
        && (!isPlainObject(input.current)
          || (input.current.conversationId !== undefined
            && input.current.conversationId !== null
            && (typeof input.current.conversationId !== "string"
              || input.current.conversationId.length > 512))
          || (input.current.checkpointConversationId !== undefined
            && input.current.checkpointConversationId !== null
            && (typeof input.current.checkpointConversationId !== "string"
              || input.current.checkpointConversationId.length > 512))
          || (input.current.checkpointModelLabel !== undefined
            && input.current.checkpointModelLabel !== null
            && !validLabel(input.current.checkpointModelLabel,
              MAX_ROUTED_LABEL_LENGTH))
          || ["turnState", "checkpointTurnState"].some((key) =>
            input.current[key] !== undefined
            && input.current[key] !== null
            && (typeof input.current[key] !== "string"
              || input.current[key].length > 64))))
      || (input.hints !== undefined && !isPlainObject(input.hints))
      || (input.ownerChoice !== undefined && input.ownerChoice !== null
        && !isPlainObject(input.ownerChoice))
      || (input.explicitSection !== undefined
        && typeof input.explicitSection !== "string")
      || (input.explicitModelLabel !== undefined
        && !validLabel(input.explicitModelLabel,
          MAX_ROUTED_LABEL_LENGTH))
      || (input.text !== undefined && typeof input.text !== "string"))
    return malformed("routing input shape is malformed; refusing to guess")
  const ownerRaw = input.ownerChoice ?? null
  if (ownerRaw && ownerRaw.explicit === true
      && ((ownerRaw.section !== undefined
          && typeof ownerRaw.section !== "string")
        || (ownerRaw.modelLabel !== undefined
          && !validLabel(ownerRaw.modelLabel, MAX_ROUTED_LABEL_LENGTH))
        || (ownerRaw.section === undefined
          && ownerRaw.modelLabel === undefined)))
    return malformed("owner choice shape is malformed; refusing to guess")
  const mapped = new Set((availability.mappedSections ?? [])
    .map(normalizeSectionId).filter(Boolean))
  const lockedSections = new Set((availability.lockedSections ?? [])
    .map(normalizeSectionId).filter(Boolean))
  const currentSection = normalizeSectionId(input.current?.section)
  const owner = ownerRaw?.explicit === true ? ownerRaw : null
  const labelSources = [owner?.modelLabel, input.explicitModelLabel]
    .filter((label) => label !== undefined)
    .map((label) => label.trim())
  if (new Set(labelSources).size > 1)
    return decision({ action: "fail-closed",
      code: "ARENA_ROUTING_HINT_CONFLICT", targetSection: currentSection,
      modelLabel: labelSources[0], input, currentSection,
      reason: "owner model label conflicts with the explicit model label; refusing to guess" })
  const modelLabel = labelSources[0] ?? null
  const routerLabel = isRouterLabel(modelLabel)
  // Observed per-section picker catalogues, the only membership
  // evidence a label may dispatch on. Absent/malformed evidence is
  // no evidence (null), never an assumed-complete catalogue.
  const sectionLabels = availability.sectionLabels
    && typeof availability.sectionLabels === "object"
    && !Array.isArray(availability.sectionLabels)
    ? availability.sectionLabels : {}
  // A catalogue carrying non-string, empty, placeholder, over-long
  // or control/bidi-spoof rows is malformed evidence, not a
  // catalogue with rows to skip.
  const labelsFor = (sectionId) => {
    const labels = sectionLabels[sectionId]
    if (!Array.isArray(labels) || labels.length > MAX_CATALOGUE_LABELS)
      return null
    if (labels.some((label) =>
        !validLabel(label, MAX_CATALOGUE_LABEL_LENGTH)
        || isPlaceholderModelLabel(label)))
      return null
    return labels.map((label) => label.trim())
  }
  const duplicateLabelsIn = (sectionId) => {
    const labels = labelsFor(sectionId)
    if (labels === null) return false
    const seen = new Set()
    for (const label of labels) {
      const key = canonicalModelLabelKey(label)
      if (seen.has(key)) return true
      seen.add(key)
    }
    return false
  }
  const labelObservedIn = (sectionId) => {
    const labels = labelsFor(sectionId)
    return labels === null ? null
      : typeof modelLabel === "string" && labels.includes(modelLabel.trim())
  }
  let hints
  try {
    const direct = input.hints ?? {}
    if (Object.keys(direct).length > 16)
      throw invalidHint("too many routing hints; refusing to guess")
    for (const [key, value] of Object.entries(direct)) {
      if (key === "section" && !normalizeSectionId(value))
        throw invalidHint("unknown section (value not shown)")
      if (key === "intent" && !INTENTS.has(value))
        throw invalidHint("unknown intent (value not shown)")
      if (["needsCurrentInfo", "compareModels", "coding"].includes(key)
          && typeof value !== "boolean")
        throw invalidHint(`${key} must be boolean`)
      if (!["section", "intent", "needsCurrentInfo", "compareModels",
          "coding"].includes(key))
        throw invalidHint("unknown hint (key not shown)")
    }
    const metadataHints = parseArenaRoutingHints(input.metadata)
    if (direct.section !== undefined && metadataHints.section !== undefined
        && normalizeSectionId(direct.section) !== metadataHints.section)
      throw invalidHint("conflicting section hints; refusing to guess")
    hints = { ...metadataHints, ...direct,
      ...(direct.section !== undefined
        ? { section: normalizeSectionId(direct.section) } : {}) }
  }
  catch (error) {
    return decision({ action: "fail-closed", code: "INVALID_ARENA_ROUTING_HINT",
      targetSection: currentSection, modelLabel, reason: error.message, input, currentSection })
  }
  const intent = input.intent ?? hints.intent ?? null
  if (intent !== null && !INTENTS.has(intent))
    return decision({ action: "fail-closed", code: "INVALID_ARENA_ROUTING_HINT",
      targetSection: currentSection, modelLabel, input, currentSection,
      reason: "unknown intent (value not shown)" })
  if (input.intent && hints.intent && input.intent !== hints.intent)
    return decision({ action: "fail-closed", code: "ARENA_ROUTING_HINT_CONFLICT",
      targetSection: currentSection, modelLabel, input, currentSection,
      reason: `intent ${input.intent} conflicts with metadata intent ${hints.intent}; refusing to guess` })

  // Resolve target section.
  let target = null, substitution = "none", reason = "", ambiguousLabel = false
  const sectionSources = [owner?.section, input.explicitSection, hints.section]
    .filter((section) => section !== undefined)
  const requestedSection = normalizeSectionId(sectionSources[0])
  if (sectionSources.length > 1
      && new Set(sectionSources.map(normalizeSectionId)).size > 1)
    return decision({ action: "fail-closed",
      code: "ARENA_ROUTING_HINT_CONFLICT", targetSection: currentSection,
      modelLabel, input, currentSection,
      reason: "conflicting explicit section sources; refusing to guess" })
  if (owner?.section || input.explicitSection || hints.section) {
    if (!requestedSection)
      return decision({ action: "fail-closed", code: "INVALID_ARENA_SECTION",
        targetSection: currentSection, modelLabel, input, currentSection,
        reason: "requested section is not an Arena section" })
    target = requestedSection
    reason = owner?.section ? "explicit owner section choice" : "explicit section hint"
  } else if (intent) {
    target = INTENT_SECTION[intent]
    reason = `intent ${intent}`
    // Coding may stay in Text (suitable) instead of forcing a switch.
    if (target === "code" && currentSection === "text") {
      target = "text"; reason = `intent ${intent}; staying in suitable Text section`
    }
  } else if (hints.compareModels) { target = "side-by-side"; reason = "compareModels hint" }
  else if (hints.needsCurrentInfo) { target = "search"; reason = "needsCurrentInfo hint" }
  else if (routerLabel || modelLabel) {
    target = ["text", "code"].includes(currentSection) ? currentSection : "text"
    reason = "picker label lives in a selectable section"
    // The same visible label in both sections names two scoped
    // identities; without an explicit/current section scope the
    // router must demand one, never pick Text silently.
    ambiguousLabel = !["text", "code"].includes(currentSection)
      && labelObservedIn("text") === true && labelObservedIn("code") === true
  } else if (hints.coding || (Array.isArray(input.tools) && input.tools.length)) {
    target = ["text", "code"].includes(currentSection) ? currentSection : "code"
    reason = hints.coding ? "coding hint" : "tool-bearing agent request"
  } else if (typeof input.text === "string" && input.text) {
    const classified = classifyArenaRequest(input.text)
    target = classified.section; reason = `text heuristic: ${classified.intent}`
    if (target === "code" && currentSection === "text") target = "text"
  } else { target = currentSection ?? "text"; reason = "general request" }

  const entry = BY_ID.get(target)
  const fail = (code, why, extra = {}) => decision({ action: "fail-closed", code,
    targetSection: target, modelLabel, routerLabel, substitution, input, currentSection, reason: why, ...extra })

  if (target === "image" || target === "video")
    return fail("ARENA_SECTION_OUT_OF_SCOPE", `${entry.label} generation is outside this text bridge`)
  // Label membership: a label may dispatch only where observed
  // catalogue evidence proves it exists. No catalogue, no dispatch;
  // a label observed only in the other section is never substituted.
  const membershipFailure = (sectionId) => {
    if (!modelLabel) return null
    const observed = labelObservedIn(sectionId)
    const refuse = (code, why) => decision({ action: "fail-closed", code,
      targetSection: sectionId, modelLabel, routerLabel, substitution,
      input, currentSection, reason: why })
    if (duplicateLabelsIn(sectionId))
      return refuse("ARENA_LABEL_SECTION_AMBIGUOUS",
        `the observed ${sectionId} picker catalogue carries duplicate labels; a label naming two rows names neither`)
    if (observed === null)
      return refuse("ARENA_LABEL_CATALOGUE_REQUIRED",
        `no observed ${sectionId} picker catalogue supplied; label ${modelLabel} membership is unproven, dispatch fail-closed`)
    if (!observed)
      return refuse("ARENA_LABEL_NOT_IN_SECTION",
        `label ${modelLabel} is not in the observed ${sectionId} picker catalogue; invented or wrong-section labels never dispatch`)
    return null
  }
  if (modelLabel && isPlaceholderModelLabel(modelLabel))
    return fail("ARENA_LABEL_NOT_IN_SECTION",
      `label ${modelLabel} is placeholder trigger text, not a picker label; attribution unproven`)
  // Orchestrator-chosen routes need explicit owner choice.
  const wantsRouter = entry.requiresExplicitOwnerChoice || routerLabel
  const ownerChoseRouter = owner && (normalizeSectionId(owner.section) === target
    || (routerLabel && owner.modelLabel?.trim() === modelLabel))
  if (wantsRouter && !ownerChoseRouter)
    return fail("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
      `${routerLabel && !entry.requiresExplicitOwnerChoice ? `router label ${modelLabel}` : entry.label} is orchestrator-chosen; only an explicit owner choice may select it, never inference`)
  if (target === "side-by-side" && modelLabel)
    return fail("ARENA_COMPARISON_NO_NAMED_MODEL",
      "Side-by-Side never carries a named model (attribution unproven); refusing to name one")
  if (!entry.namedModelAllowed && modelLabel && !routerLabel)
    return fail("ARENA_ORCHESTRATOR_NO_NAMED_MODEL",
      `${entry.label} is orchestrator-chosen/unknown; a named model cannot be promised there`)
  if (Array.isArray(input.tools) && input.tools.length
      && !["text", "code"].includes(target))
    return fail("ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION",
      "tool-bearing agent requests need a selectable Text/Code section")
  if (modelLabel && (input.lockedModelLabels ?? []).some((label) =>
      typeof label === "string"
      && canonicalModelLabelKey(label) === canonicalModelLabelKey(modelLabel)))
    return fail("ARENA_MODEL_LOCKED",
      `model label ${modelLabel} is locked; never silently substituted`)
  if (ambiguousLabel)
    return fail("ARENA_LABEL_SECTION_AMBIGUOUS",
      `label ${modelLabel} exists in both Text and Code catalogues and names two scoped identities; an explicit section scope is required`)

  // H79-13: a generating/composing/unknown turn state is never
  // dispatch-allowed, including a stay in the same section (the
  // switch-only guard let a second dispatch ride a live turn).
  // Awaiting a host tool result is the one non-idle dispatchable
  // state, and only as a stay (switches refuse below). A switch
  // mid-turn keeps its established ARENA_SWITCH_MID_TURN verdict.
  const currentTurnState = input.current?.turnState ?? "idle"
  const dispatchableTurnState = ["idle", "between-turns",
    "awaiting-tool-result"].includes(currentTurnState)
  if (!dispatchableTurnState
      && !(currentSection !== null && currentSection !== target))
    return fail("ARENA_TURN_IN_PROGRESS",
      `Arena turn state ${["generating", "composing"].includes(currentTurnState) ? currentTurnState : "unproven"}: a turn is already in progress in ${target}, so nothing new was dispatched; wait for it to finish or reconcile it from the tab before sending again`,
      { innerStage: "conversation-busy",
        nextStep: "wait-for-current-operation: let the in-progress Arena turn finish (or reconcile it from the site tab if its outcome is uncertain), then send again; do not resend while it is generating" })

  // Availability gates: hard stops, no evasion reroute.
  if (availability.challenge === true)
    return fail("BROWSER_CAPTCHA_REQUIRED", "a live challenge page is open; solve it yourself in the browser window, then send again; nothing was dispatched and it is never bypassed")
  if (availability.termsGate === true)
    return fail("ARENA_TERMS_GATE", "first-send Terms dialog is the owner's visible choice; never auto-accepted, clicked through or resent around")
  if (availability.httpStatus === 401 || availability.loginRequired === true)
    return fail("ARENA_LOGIN_REQUIRED", "login/session gate; stop, no automated sign-in or cookie re-import loop")
  if (availability.rateLimited === true || availability.httpStatus === 429)
    return fail("ARENA_RATE_LIMITED", "HTTP 429: hard stop, no retry or section/account switch to evade")
  if (availability.httpStatus === 403)
    return fail("ARENA_ACCESS_DENIED", "HTTP 403: stop; no bypass, proxy, or fallback transport")
  if (typeof availability.httpStatus === "number"
      && availability.httpStatus >= 400)
    return fail("ARENA_ACCESS_DENIED",
      `HTTP ${availability.httpStatus}: stop; no bypass, proxy, or fallback transport`)
  if (lockedSections.has(target))
    return fail("ARENA_SECTION_LOCKED", `${entry.label} is locked/gated; not selectable, no substitution`)
  if (!mapped.has(target)) {
    // Announced coding fallback Code -> Text when Text alone is mapped.
    // It is still a section switch: between turns only, and a label
    // must be observed in Text, not merely requested for Code.
    if (target === "code" && mapped.has("text") && !lockedSections.has("text")) {
      const turnState = input.current?.turnState ?? "idle"
      if (currentSection !== null && currentSection !== "text"
          && !["idle", "between-turns"].includes(turnState))
        return fail("ARENA_SWITCH_MID_TURN",
          `announced fallback switch ${currentSection} -> text refused while a turn is in progress; switches happen only between turns`)
      const membership = membershipFailure("text")
      if (membership) return membership
      substitution = "announced-fallback"
      return decision({ action: currentSection === "text" ? "stay" : "switch",
        code: null, targetSection: "text", modelLabel, routerLabel, substitution,
        input, currentSection, dispatchAllowed: true,
        announcement: "Arena section switch: code is unmapped, using mapped text for this coding request (announced fallback, no silent substitution).",
        reason: "coding fallback code->text, announced" })
    }
    return fail("ARENA_SECTION_UNMAPPED",
      `${entry.label} has no reviewed signed-in chat map; dispatch fail-closed (${reason})`)
  }

  // Candidate gate: claimed-mapped evidence never makes a
  // non-candidate section dispatchable. Only Chat+Text / Chat+Code
  // have candidate skeletons; Search, Side-by-Side, Auto, Agent and
  // the MaxRouter-label section fail closed here even when the
  // caller claims them mapped and the owner chose them explicitly.
  if (!["text", "code"].includes(target))
    return fail("ARENA_SECTION_NOT_AGENT_CANDIDATE",
      `${entry.label} is not an agent candidate section (only Chat+Text/Chat+Code are); claimed mapped evidence cannot enable dispatch there`)
  const membership = membershipFailure(target)
  if (membership) return membership

  const switching = currentSection !== null && currentSection !== target
  const turnState = input.current?.turnState ?? "idle"
  if (switching && !["idle", "between-turns"].includes(turnState))
    return fail("ARENA_SWITCH_MID_TURN",
      `section switch ${currentSection} -> ${target} refused while a turn is in progress; switches happen only between turns`)
  return decision({ action: switching ? "switch" : "stay", code: null,
    targetSection: target, modelLabel, routerLabel, substitution, input,
    currentSection, dispatchAllowed: true, reason,
    announcement: switching
      ? `Arena section switch: ${currentSection} -> ${target} between turns (${reason}). New section-scoped conversation/checkpoint identity; prior checkpoint is not reused across sections.`
      : null })
}

// Closed checkpoint-refusal vocabulary: the first unproven leg,
// in binding order, plus the exact next step. Never echoes IDs.
function checkpointBinding({ dispatchAllowed, switching, targetSection,
    currentSection, modelLabel, input, accountHash,
    checkpointAccountHash }) {
  const current = input?.current ?? {}
  const turnState = current.turnState ?? "idle"
  const checkpointLabel = typeof current.checkpointModelLabel === "string"
    ? current.checkpointModelLabel.trim() : null
  const legs = [
    ["dispatch-not-allowed", dispatchAllowed],
    ["section-switch", !switching && targetSection !== null
      && currentSection === targetSection],
    ["checkpoint-section-unbound",
      normalizeSectionId(current.checkpointSection) !== null
      && normalizeSectionId(current.checkpointSection) === targetSection],
    ["checkpoint-conversation-unbound",
      typeof current.conversationId === "string"
      && current.conversationId.length > 0
      && current.checkpointConversationId === current.conversationId],
    ["checkpoint-model-unbound", modelLabel
      ? checkpointLabel !== null
        && canonicalModelLabelKey(checkpointLabel)
          === canonicalModelLabelKey(modelLabel)
      : checkpointLabel === null],
    ["checkpoint-state-unbound",
      ["idle", "between-turns", "completed"]
        .includes(current.checkpointTurnState)
      && ["idle", "between-turns", "awaiting-tool-result"]
        .includes(turnState)],
    ["checkpoint-account-unbound", accountHash !== null
      && accountHash === checkpointAccountHash]
  ]
  const refused = legs.find(([, proven]) => !proven)
  return Object.freeze({
    checkpointReusable: !refused,
    checkpointRefusal: refused ? refused[0] : null,
    checkpointInnerStage: refused ? {
      "dispatch-not-allowed": "conversation-busy",
      "section-switch": "arena-identity-section",
      "checkpoint-section-unbound": "arena-identity-section",
      "checkpoint-conversation-unbound": "conflict-history-mismatch",
      "checkpoint-model-unbound": "arena-identity-label",
      "checkpoint-state-unbound": "conversation-busy",
      "checkpoint-account-unbound": "arena-identity-account"
    }[refused[0]] : null,
    checkpointNextStep: refused
      ? "do-not-reuse-checkpoint: the checkpoint is not bound to this exact section/conversation/model/state/account; reconcile from the site tab or start a new conversation, never resend under an unbound checkpoint"
      : null
  })
}

function decision({ action, code, targetSection, modelLabel = null, routerLabel = false,
    substitution = "none", input, currentSection, dispatchAllowed = false,
    announcement = null, reason, innerStage = null, nextStep = null }) {
  const switching = currentSection !== null && targetSection !== null
    && currentSection !== targetSection
  const scope = targetSection
    ? arenaConversationScope(targetSection, input?.current?.conversationId,
      input?.current?.accountFingerprint) : null
  const accountHash = accountFingerprintHash(
    input?.current?.accountFingerprint)
  const checkpointAccountHash = accountFingerprintHash(
    input?.current?.checkpointAccountFingerprint)
  return Object.freeze({
    action, code, targetSection,
    section: targetSection ? BY_ID.get(targetSection) : null,
    modelLabel, modelKind: modelLabel ? (routerLabel ? "router" : "named-label") : null,
    backendModelClaim: false, substitution, dispatchAllowed,
    announcement, reason, innerStage, nextStep,
    identity: Object.freeze({
      section: targetSection, scopeKey: scope?.scopeKey ?? null,
      newScopeRequired: switching,
      // Reusable only under the exact identity it was taken in
      // (H79-13): same section, same conversation, same model
      // label, a settled checkpoint turn state under a
      // dispatchable current turn state, and the same bound
      // account (unknown/changed account fails closed), with
      // dispatch actually allowed. Every leg must be proven by
      // its own checkpoint field: a checkpointSection claim
      // alone, a missing conversation/model/state binding, or a
      // raw account identifier proves nothing and refuses with
      // the named leg below.
      ...checkpointBinding({ dispatchAllowed, switching, targetSection,
        currentSection, modelLabel, input, accountHash,
        checkpointAccountHash })
    })
  })
}
