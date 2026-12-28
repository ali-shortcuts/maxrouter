// Arena section-switcher wiring (lane B3): the bridge between the
// pure routing decision (arena-routing.mjs) and the section switcher
// state machine (arena-switcher.mjs) on the runtime/provider path.
//
// Production Arena has NO signed-in reviewed map and NO section
// driver (arena-production.mjs installs an absent-driver switcher),
// so on the live path every dispatch-allowed Arena turn —
// switch, explicit section/router choice, or plain stay — fails
// closed here until the visible UI section is verified,
// before any tab, catalogue or submit work, with no guessed
// selectors and no announcement of a switch that never happened.
// A complete chat selector map alone is not section evidence: only
// a switcher built from signed-in owner-machine evidence (see
// ArenaSectionSwitcher) can verify or change the section, and a
// fixture-mode switcher proves the logic offline while never
// becoming dispatch-eligible.
//
// Rules enforced at this boundary, re-checked even if the routing
// decision was forged or drifted:
// - a switch is executed only between turns, is announced exactly
//   once after it lands, and wrong-section / drift observations
//   refuse dispatch instead of corrective-clicking;
// - Auto and "Max Router"/MaxRouter/-max router labels are explicit-owner-choice
//   only, never inferred, and Auto/Search/Side-by-Side switching
//   never enables agent dispatch (only Chat+Text / Chat+Code are
//   candidates);
// - the verified picker identity must match the routed label, so a
//   switch landing on a different label never dispatches silently.
import { classifyArenaPickerLabel } from "./sites.mjs"
import { isPlaceholderModelLabel } from "./model-identity.mjs"
import { ARENA_SECTIONS, ARENA_DRIVER_STOPS } from "./arena-switcher.mjs"

const SECTION_IDS = new Set(ARENA_SECTIONS.map((s) => s.id))
const CANDIDATES = new Set(
  ARENA_SECTIONS.filter((s) => s.agentCandidate).map((s) => s.id))
// Routing sections that are not switcher dispatch surfaces: Agent
// mode, the "Max Router" picker label, "@" composer side-by-side,
// Image and Video can never be switched to as a dispatch section
// (Image/Video are switchable modalities in the switcher, never
// agent candidates; side-by-side is not a section at all).
const NON_SWITCHABLE = new Set(["agent", "maxrouter-label",
  "side-by-side", "image", "video"])
const freeze = (value) => Object.freeze(value)

export const ARENA_SWITCH_WIRING_CODES = freeze([
  "BROWSER_ARENA_SECTION_UNKNOWN",
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_SWITCH_UNCERTAIN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN", "BROWSER_ARENA_SWITCH_CONFLICT",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "ARENA_SECTION_NOT_AGENT_CANDIDATE",
  "ARENA_ROUTING_HINT_CONFLICT", "ARENA_SWITCH_MID_TURN",
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_RATE_LIMITED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_ACCESS_DENIED", "BROWSER_SITE_ERROR",
  "BROWSER_ARENA_TERMS_REQUIRED", "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
  "BROWSER_ARENA_OBSERVATION_INVALID", "BROWSER_ARENA_TERMS_GATE",
  // Driver stop codes preserved exactly (ARENA_DRIVER_STOPS in
  // arena-switcher.mjs), never collapsed to switch-uncertain.
  "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
  "BROWSER_CATALOGUE_INCOMPLETE", "BROWSER_CATALOGUE_AMBIGUOUS",
  "BROWSER_CATALOGUE_EMPTY", "BROWSER_MODEL_UNAVAILABLE",
  "BROWSER_LAYOUT_CHANGED",
  // Bounded switch/announce outcomes at this boundary.
  "BROWSER_UI_TIMEOUT", "BROWSER_CANCELLED",
  // Production driver absent (arena-production.mjs).
  "BROWSER_MAPPING_REQUIRED"
])

// Explicit section choice as carried on host metadata, in every
// accepted spelling. Returns null when nothing explicit was chosen;
// malformed or self-contradicting explicit shapes are reported
// invalid, never silently dropped or resolved by spelling
// precedence: dual namespaces (maxrouter/arena), dual spellings
// (camelCase/snake_case) and owner-choice-vs-section-hint must all
// agree exactly, and an unknown or empty section is malformed, not
// "no choice". Provenance is never upgraded (H68-8): only a section
// named inside arenaOwnerChoice itself is owner-chosen; a section
// hint (arenaSection/arena_section, or a namespaced bare "section")
// beside a label-only owner choice stays a hint and never fills the
// owner's missing section, and a bare top-level "section" is generic
// host metadata that is not read here at all. The runtime refuses
// malformed owner choices earlier; this is the same check at the
// wiring boundary for direct callers.
const isPlainObject = (value) => !!value && typeof value === "object"
  && !Array.isArray(value)
const invalidChoice = (source) => freeze({ invalid: true, source })
function parseOwnerChoice(raw) {
  if (!isPlainObject(raw) || raw.explicit !== true
      || Object.keys(raw).some((key) =>
        !["explicit", "section", "modelLabel"].includes(key))
      || (raw.section === undefined && raw.modelLabel === undefined))
    return invalidChoice("owner-choice")
  let section = null
  if (raw.section !== undefined) {
    if (typeof raw.section !== "string" || raw.section.length > 64
        || !(section = normalizeSection(raw.section)))
      return invalidChoice("owner-choice")
  }
  let modelLabel = null
  if (raw.modelLabel !== undefined) {
    if (typeof raw.modelLabel !== "string" || raw.modelLabel.length > 128
        || !raw.modelLabel.trim()
        || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(raw.modelLabel)
        || isPlaceholderModelLabel(raw.modelLabel))
      return invalidChoice("owner-choice")
    modelLabel = raw.modelLabel.trim()
  }
  return freeze({ source: "owner-choice", ownerExplicit: true,
    section, sectionRaw: raw.section ?? null, modelLabel })
}
function parseNamespaceChoice(raw, { topLevel = false } = {}) {
  if (!isPlainObject(raw)) return invalidChoice("metadata")
  const owners = ["arenaOwnerChoice", "arena_owner_choice"]
    .filter((key) => raw[key] !== undefined)
    .map((key) => parseOwnerChoice(raw[key]))
  if (owners.some((choice) => choice.invalid)) return owners[0]
  if (owners.length === 2
      && (owners[0].section !== owners[1].section
        || owners[0].modelLabel !== owners[1].modelLabel))
    return invalidChoice("owner-choice")
  // A bare "section" is a hint only inside a maxrouter/arena
  // namespace; at the top level it is generic host metadata and is
  // never read as an Arena choice (H68-8).
  const hints = (topLevel
    ? ["arenaSection", "arena_section"]
    : ["arenaSection", "arena_section", "section"])
    .filter((key) => raw[key] !== undefined)
    .map((key) => raw[key])
  let hintSection = null
  for (const hint of hints) {
    const section = typeof hint === "string" && hint.length <= 64
      ? normalizeSection(hint) : null
    if (!section || (hintSection !== null && section !== hintSection))
      return invalidChoice("section-hint")
    hintSection = section
  }
  const owner = owners[0] ?? null
  if (owner && hintSection !== null && owner.section !== null
      && owner.section !== hintSection)
    return invalidChoice("owner-choice")
  // The owner choice crosses exactly as named: a hint section never
  // fills a section the owner omitted (that would launder a hint
  // into an explicit owner section choice, e.g. Auto). Routing
  // still reads the hint as a hint; Auto/router gates below then
  // refuse unless the owner named that section/label themselves.
  if (owner) return owner
  if (hintSection !== null)
    return freeze({ source: "section-hint", ownerExplicit: false,
      section: hintSection, sectionRaw: hints[0], modelLabel: null })
  return null
}
export function arenaExplicitSectionChoice(metadata) {
  if (metadata === null || metadata === undefined) return null
  if (!isPlainObject(metadata)) return invalidChoice("metadata")
  // A top-level arenaOwnerChoice/arenaSection is an explicit owner
  // choice too: it must never be silently ignored (dispatching in a
  // section the owner did not choose). A bare top-level "section" is
  // generic host metadata and is not read here.
  const topLevel = ["arenaOwnerChoice", "arena_owner_choice",
    "arenaSection", "arena_section"]
    .some((key) => metadata[key] !== undefined)
    ? [parseNamespaceChoice(metadata, { topLevel: true })] : []
  const choices = [...topLevel, ...["maxrouter", "arena"]
    .filter((key) => metadata[key] !== undefined)
    .map((key) => parseNamespaceChoice(metadata[key]))]
  if (choices.some((choice) => choice?.invalid))
    return choices.find((choice) => choice?.invalid)
  const present = choices.filter(Boolean)
  if (present.length > 1
      && present.some((choice) => choice.section !== present[0].section
        || choice.modelLabel !== present[0].modelLabel
        || choice.ownerExplicit !== present[0].ownerExplicit))
    return invalidChoice("metadata")
  return present[0] ?? null
}

const SECTION_ALIASES = new Map([
  ["text", "text"], ["code", "code"], ["search", "search"],
  ["web-search", "search"], ["websearch", "search"],
  ["side-by-side", "side-by-side"], ["sidebyside", "side-by-side"],
  ["compare", "side-by-side"], ["auto", "auto"],
  ["agent", "agent"], ["maxrouter-label", "maxrouter-label"],
  ["maxrouter", "maxrouter-label"], ["max-router", "maxrouter-label"],
  ["image", "image"], ["video", "video"]
])
function normalizeSection(value) {
  if (typeof value !== "string") return null
  const key = value.trim().toLowerCase().replace(/[\s_]+/g, "-")
  return SECTION_ALIASES.get(key) ?? null
}

const isRouterLabel = (label) => typeof label === "string" && !!label.trim()
  && !isPlaceholderModelLabel(label)
  && classifyArenaPickerLabel(label).kind === "router"

// Pure plan: may this dispatch-allowed decision run, and what must
// the switcher prove first? A fail-closed routing decision never
// reaches the switcher. Every dispatch-allowed Arena turn requires
// visible-UI section verification — a plain stay included: the
// conversation's remembered section is a claim, and a page that
// drifted to another section (or a forged stay decision) must not
// dispatch under the wrong section-scoped identity.
export function planArenaSectionSwitch({
  decision, explicitChoice = null, currentSection = null,
  turnState = "between-turns"
} = {}) {
  const base = { required: false, from: normalizeSection(currentSection),
    to: null, explicit: false, sectionHint: false, code: null,
    reason: null }
  if (!decision || typeof decision !== "object" || Array.isArray(decision)
    || decision.dispatchAllowed !== true)
    return freeze({ ...base, reason: "routing did not allow dispatch; switcher not invoked" })
  const to = normalizeSection(decision.targetSection)
  const explicitSection = explicitChoice?.section != null
    ? normalizeSection(explicitChoice.section) : null
  const explicitLabel = typeof explicitChoice?.modelLabel === "string"
    ? explicitChoice.modelLabel.trim() : null
  // "explicit" names owner provenance only (H68-8): a section hint
  // is recorded as a hint, never labelled an explicit owner choice.
  const plan = { ...base, to,
    explicit: explicitChoice?.ownerExplicit === true,
    sectionHint: !!explicitSection
      && explicitChoice?.ownerExplicit !== true }
  const fail = (code, reason) => freeze({ ...plan, required: true, code, reason })
  if (explicitChoice !== null && explicitChoice !== undefined
      && (!isPlainObject(explicitChoice) || explicitChoice.invalid
        || (explicitChoice.section != null && !explicitSection)
        || (explicitChoice.modelLabel != null
          && (typeof explicitChoice.modelLabel !== "string"
            || !explicitLabel
            || isPlaceholderModelLabel(explicitChoice.modelLabel)))
        || (explicitChoice.ownerExplicit !== undefined
          && typeof explicitChoice.ownerExplicit !== "boolean")
        || (explicitChoice.ownerExplicit === true
          && !explicitSection && !explicitLabel)))
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "explicit Arena section choice is malformed; refusing to guess")
  if (decision.backendModelClaim === true)
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "a visible Arena label never proves a backend model; refusing the claim")
  if (!["stay", "switch"].includes(decision.action)
      || (decision.substitution !== undefined
        && !["none", "announced-fallback"].includes(decision.substitution))
      || (decision.modelKind != null
        && !["router", "named-label"].includes(decision.modelKind))
      || (decision.modelLabel != null
        && (typeof decision.modelLabel !== "string"
          || !decision.modelLabel.trim())))
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "routing decision shape is malformed; refusing to guess")
  if (decision.modelLabel != null
      && (decision.modelLabel.length > 128
        || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(decision.modelLabel)))
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "routed model label shape is malformed; refusing to guess")
  if (decision.modelLabel != null
      && isPlaceholderModelLabel(decision.modelLabel))
    return fail("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "routed model label is placeholder trigger text, not a picker label")
  if (currentSection !== null && currentSection !== undefined
      && plan.from === null)
    return fail("BROWSER_ARENA_WRONG_SECTION",
      "current section is not a known Arena section; wrong-section dispatch refused")
  if (!to || NON_SWITCHABLE.has(to) || !SECTION_IDS.has(to))
    return fail("ARENA_SECTION_NOT_AGENT_CANDIDATE",
      "target is not a switchable Arena dispatch section; only Chat+Text/Chat+Code are agent candidates")
  const modelLabel = decision.modelLabel?.trim() ?? null
  const routerLabel = decision.modelKind === "router"
    || isRouterLabel(modelLabel)
  // Auto / MaxRouter-label: explicit owner choice only, re-checked
  // here so an inferred or forged decision cannot ride through.
  if (to === "auto" && !(explicitChoice?.ownerExplicit === true
      && explicitSection === "auto"))
    return fail("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
      "Auto is orchestrator-chosen; only an explicit owner choice may select it, never inference")
  // A router kind with no label names nothing the owner could have
  // chosen: explicit section choice alone never authorizes Auto/
  // MaxRouter routing. The exact label must be owner-chosen.
  if (routerLabel && !(modelLabel
      && explicitChoice?.ownerExplicit === true
      && explicitLabel === modelLabel))
    return fail("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
      "router label is orchestrator-chosen; only an explicit owner choice of that exact label may select it, never inference")
  if (!CANDIDATES.has(to))
    return fail("ARENA_SECTION_NOT_AGENT_CANDIDATE",
      "target section is not an agent candidate; switching there never enables dispatch")
  // The announced fallback is exactly Code -> Text; a forged
  // substitution claim cannot launder any other contradiction.
  const announcedFallback = decision.substitution === "announced-fallback"
    && to === "text"
    && (explicitSection === "code" || plan.from === "code")
  if (decision.substitution === "announced-fallback" && !announcedFallback)
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "announced fallback is only the Code -> Text crossing; nothing was substituted")
  if (explicitSection && explicitSection !== to && !announcedFallback)
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      `explicit section choice ${explicitSection} contradicts routed target ${to}; nothing was substituted`)
  // A remembered Side-by-Side/Agent/MaxRouter-label "section" is
  // composer state / a mode / a picker label, not a switchable
  // section: wrong-section dispatch refused, never switched from.
  if (plan.from && ["agent", "side-by-side", "maxrouter-label"]
      .includes(plan.from))
    return fail("BROWSER_ARENA_WRONG_SECTION",
      "current section is not a switchable Chat modality; wrong-section dispatch refused")
  if (plan.from && plan.from !== to && decision.action === "stay")
    return fail("BROWSER_ARENA_WRONG_SECTION",
      "routing claimed to stay while the conversation is in another section; wrong-section dispatch refused")
  if (decision.action === "switch" && plan.from !== null
      && plan.from === to)
    return fail("ARENA_ROUTING_HINT_CONFLICT",
      "routing claimed a switch into the current section; refusing to guess")
  const betweenTurns = ["between-turns", "idle"].includes(turnState)
  // Awaiting a host tool result: verifying the SAME section for the
  // tool-result turn is required and allowed; switching sections
  // mid-agent-loop is not (the result belongs to the issuing
  // section/model).
  const stayVerification = turnState === "awaiting-tool-result"
    && decision.action === "stay" && plan.from !== null && plan.from === to
  if (!betweenTurns && !stayVerification)
    return fail(turnState === "dispatched-uncertain"
      ? "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN" : "ARENA_SWITCH_MID_TURN",
      "section switch/verification refused outside between-turns; switches happen only between turns")
  return freeze({ ...plan, required: true,
    reason: decision.action === "switch"
      ? "routed section switch must land and be announced before dispatch"
      : explicitChoice?.ownerExplicit === true
        ? "explicit owner choice must be verified in the visible UI before dispatch"
        : explicitSection || routerLabel
          ? "section hint must be verified in the visible UI before dispatch"
          : "current section must be verified in the visible UI before dispatch" })
}

function wiringError(code, reason, decision, sectionSwitch, extra = {}) {
  const error = new Error(`${code}: ${reason}; nothing was dispatched`)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    automaticRetry: { value: false, configurable: true },
    arenaRouting: { value: freeze({
      ...decision, action: "fail-closed", code, dispatchAllowed: false,
      announcement: extra.announcement ?? null, sectionSwitch
    }), configurable: true },
    sectionSwitch: { value: sectionSwitch, configurable: true },
    ...(extra.snapshot
      ? { snapshot: { value: extra.snapshot, configurable: true } } : {}),
    ...(extra.stopKind
      ? { stopKind: { value: extra.stopKind, configurable: true } } : {}),
    ...(extra.nextStep
      ? { nextStep: { value: extra.nextStep, configurable: true } } : {}),
    ...(typeof extra.innerStage === "string"
      ? { innerStage: { value: extra.innerStage, configurable: true } }
      : {})
  })
  return error
}

// Bounded await at this boundary: a wedged switcher or announcer
// is abandoned at the timeout (or on abort) instead of awaited
// forever; late settlement/rejection is swallowed and the abort
// listener and timer are removed on every settle path. Abandoning
// a switch await never claims the switch did not land: the caller
// reports the outcome as unproven and dispatch stays refused.
const boundedWiringCall = (invoke, { timeoutMs, signal = null }) =>
  new Promise((resolve, reject) => {
    let settled = false
    const finish = (settle, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      settle(value)
    }
    const coded = (code) => {
      const error = new Error(code)
      Object.defineProperty(error, "code",
        { value: code, configurable: true })
      return error
    }
    const onAbort = () => finish(reject, coded("BROWSER_CANCELLED"))
    const timer = setTimeout(
      () => finish(reject, coded("BROWSER_UI_TIMEOUT")), timeoutMs)
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    Promise.resolve().then(() => {
      if (settled || signal?.aborted) return undefined
      return invoke()
    }).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error))
  })
const sanitizeWiringTimeout = (value, fallback) =>
  Number.isFinite(value) && value > 0
    ? Math.min(Math.max(1, Math.floor(value)), 600_000) : fallback

// Execute the plan against a switcher (or its absence). Resolves
// with the enriched decision only when the section is verified and
// dispatch-eligible; throws a coded error carrying the fail-closed
// decision otherwise. `announce(text)` is called exactly once for a
// landed switch, after it lands; an announcer failure refuses
// dispatch without re-clicking. Both awaits are bounded
// (timeoutMs for the switch, announceTimeoutMs for the announcer,
// abortable via signal): a wedged switcher/announcer fails closed
// with its precise code instead of hanging the dispatch path.
export async function applyArenaSectionSwitch({
  decision, explicitChoice = null, currentSection = null,
  turnState = "between-turns", switcher = null, announce = null,
  turnSequence = null, explicitOwnerReauthorization = false,
  timeoutMs = 180_000, announceTimeoutMs = 30_000, signal = null
} = {}) {
  const plan = planArenaSectionSwitch(
    { decision, explicitChoice, currentSection, turnState })
  if (!plan.required)
    return freeze({ decision, sectionSwitch: freeze({
      state: "not-required", from: plan.from, to: plan.to,
      announced: false, fixture: false }) })
  const refused = (state = "refused") => freeze({
    state, from: plan.from, to: plan.to, announced: false,
    fixture: switcher?.fixture === true })
  if (plan.code)
    throw wiringError(plan.code, plan.reason, decision, refused())
  if (!switcher || typeof switcher.switchTo !== "function"
    || typeof switcher.dispatchEligible !== "function"
    || switcher.driverAbsent === true)
    throw wiringError("BROWSER_MAPPING_REQUIRED",
      "Arena has no reviewed signed-in section/lifecycle driver or map; "
      + "failing closed without guessed selectors", decision, refused())
  let result
  try {
    result = await boundedWiringCall(() => switcher.switchTo(plan.to, {
      expectedFrom: plan.from, turnSequence,
      // Explicit choice crosses only from the owner choice, never
      // from the routed decision label alone.
      explicitOwnerChoice: explicitChoice?.ownerExplicit === true,
      explicitModelLabel: explicitChoice?.ownerExplicit === true
        ? explicitChoice?.modelLabel ?? null : null,
      // Only an explicit owner re-authorization in this call may
      // switch from a restored snapshot; routing metadata never
      // carries it.
      explicitOwnerReauthorization:
        explicitOwnerReauthorization === true }),
    { timeoutMs: sanitizeWiringTimeout(timeoutMs, 180_000), signal })
  } catch (error) {
    const code = ARENA_SWITCH_WIRING_CODES.includes(error?.code)
      ? error.code : "BROWSER_ARENA_SWITCH_UNCERTAIN"
    // Switcher error text/snapshots are untrusted page-adjacent data:
    // only the allowlisted code crosses this boundary, never an echo.
    // A coded driver stop (Terms human choice, catalogue
    // incomplete/ambiguous/empty, model unavailable, layout
    // changed, driver timeout/cancelled) keeps its exact code and
    // gains its precise stopKind/next step from the shared table;
    // only a truly unknown failure becomes switch-uncertain.
    const stop = ARENA_DRIVER_STOPS[code] ?? null
    throw wiringError(code,
      stop
        ? `section switcher stopped (${stop.stopKind}); ${stop.nextStep}`
        : "section switcher refused verification; nothing was clicked or dispatched",
      decision, refused(),
      { stopKind: stop?.stopKind ?? null,
        nextStep: stop?.nextStep ?? null })
  }
  const identity = result?.identity ?? null
  // Re-check the verified identity shape at this boundary: a
  // placeholder label, a backend-model claim, or a router label
  // presented as a named model never dispatches, whoever produced
  // the switcher result.
  const expectedModality = plan.to === "code" ? "Code" : "Text"
  if (identity && (typeof identity !== "object"
      || identity.backendModelClaim !== false
      || identity.accountState !== "signed-in"
      || !/^[a-f0-9]{64}$/.test(identity.accountFingerprintHash ?? "")
      || identity.agentCandidate !== true
      || identity.composerSideBySide === true
      || identity.kind === "composer-side-by-side"
      || identity.mode !== "Chat" || identity.modality !== expectedModality
      || typeof identity.scopeKey !== "string"
      || !/^arena-scope-[0-9a-f]{32}$/.test(identity.scopeKey)
      || typeof identity.label !== "string" || !identity.label.trim()
      || identity.label.length > 128
      || isPlaceholderModelLabel(identity.label)
      || !["named-label", "router"].includes(identity.kind)
      || (isRouterLabel(identity.label)
        && (identity.kind !== "router"
          || identity.orchestratorChosen !== true))
      || (!isRouterLabel(identity.label)
        && (identity.kind !== "named-label"
          || identity.orchestratorChosen !== false))))
    throw wiringError("BROWSER_ARENA_IDENTITY_UNPROVEN",
      "verified section identity is malformed or claims more than a visible label proves",
      decision, freeze({
        state: result?.switched ? "switched" : "already-there",
        from: plan.from, to: plan.to, announced: false,
        fixture: switcher.fixture === true,
        identityScopeKey: null }))
  // Observed source section from the switch snapshot when the
  // remembered section was unknown (first turn): the announcement
  // names the section actually switched from, never "unknown"
  // when the switcher proved it.
  const observedFrom = SECTION_IDS.has(result?.snapshot?.from)
    && result.snapshot.from !== plan.to ? result.snapshot.from : null
  const landed = freeze({
    state: result?.switched ? "switched" : "already-there",
    from: plan.from ?? observedFrom, to: plan.to, announced: false,
    fixture: switcher.fixture === true,
    identityScopeKey: identity?.scopeKey ?? null })
  if (!identity || identity.section !== plan.to)
    throw wiringError("BROWSER_ARENA_IDENTITY_DRIFT",
      "verified identity section does not match the routed target",
      decision, landed, { innerStage: "arena-identity-section" })
  // A router identity landing without an explicit exact-label owner
  // choice refuses even if the routed decision omitted the label.
  if (isRouterLabel(identity.label)
      && !(explicitChoice?.ownerExplicit === true
        && typeof explicitChoice?.modelLabel === "string"
        && explicitChoice.modelLabel.trim() === identity.label))
    throw wiringError("ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
      "verified router label was not explicitly chosen by the owner; nothing was substituted",
      decision, landed)
  if (decision.modelLabel
      && identity.label !== decision.modelLabel.trim())
    throw wiringError("BROWSER_ARENA_IDENTITY_DRIFT",
      "verified picker label does not match the routed label; nothing was substituted",
      decision, landed, { innerStage: "arena-identity-label" })
  const announcement = result.switched
    ? decision.substitution === "announced-fallback"
      ? `Arena section switch: ${landed.from ?? "code"} -> ${plan.to} between turns (announced fallback, no silent substitution).`
      : `Arena section switch: ${landed.from ?? "unknown"} -> ${plan.to} between turns.`
    : null
  let announced = false
  if (announcement && announce !== null) {
    if (typeof announce !== "function")
      throw wiringError("BROWSER_ARENA_SWITCH_UNCERTAIN",
        "section switch landed but the announcer is not callable; dispatch refused, switch not re-clicked",
        decision, landed)
    try {
      await boundedWiringCall(() => announce(announcement),
        { timeoutMs: sanitizeWiringTimeout(announceTimeoutMs, 30_000),
          signal })
      announced = true
    } catch {
      throw wiringError("BROWSER_ARENA_SWITCH_UNCERTAIN",
        "section switch landed but announcing it failed or did not finish within its bound; dispatch refused, switch not re-clicked",
        decision, landed)
    }
  }
  const sectionSwitch = freeze({ ...landed, announced })
  if (!switcher.dispatchEligible(plan.to))
    throw wiringError("BROWSER_ARENA_SECTION_UNMAPPED",
      switcher.fixture === true
        ? "switch verified in fixture mode only; fixture evidence never enables dispatch"
        : "target section is not dispatch-eligible after section verification",
      decision, sectionSwitch, { announcement })
  return freeze({
    decision: freeze({ ...decision,
      action: result.switched ? "switch" : "stay",
      announcement, sectionSwitch }),
    sectionSwitch
  })
}
