// Arena production wiring (round 3): ArenaSectionSwitcher and the
// lifecycle evaluator on the runtime/provider dispatch path.
//
// Production Arena has NO reviewed signed-in section/lifecycle
// driver and NO selector map for either surface, so the production
// switcher is always installed with an absent driver: every
// switch/guard/assert/resume and every lifecycle gate refuses with
// the exact coded BROWSER_MAPPING_REQUIRED, before any tab,
// catalogue or submit work, with no guessed selectors and no
// dispatch. Host options cannot inject a driver; only a reviewed
// map change (signed-in owner-machine evidence) may install one
// through BrowserRuntime.installArenaDriver, and a fixture driver
// proves the integration offline while fixture mode never
// dispatches.
//
// The lifecycle gate runs after the section switch lands and the
// dispatch guard re-verifies it, immediately before generic
// dispatch: only an observed empty/not-dispatched turn may proceed.
// Terms is a human-choice stop (never auto-accepted, no accept
// path exists), generating/done/uncertain shapes are never resent,
// and classification alone never enables dispatch.
import { ArenaSectionSwitcher, switchError } from "./arena-switcher.mjs"
import {
  evaluateArenaLifecycle, evaluateArenaResume
} from "./arena-lifecycle.mjs"

export const ARENA_MAPPING_REQUIRED_CODE = "BROWSER_MAPPING_REQUIRED"
const freeze = (value) => Object.freeze(value)
const mappingRequired = (detail) => switchError(
  ARENA_MAPPING_REQUIRED_CODE,
  detail ?? "Arena has no reviewed signed-in section/lifecycle driver "
    + "or map; failing closed without guessed selectors, "
    + "nothing was dispatched")

// The absent driver satisfies the abstract shape only so the
// switcher can be constructed in production; every entry point
// refuses in #requireDriver before touching it, and if anything
// ever did call it, it throws the same exact code. It contains no
// selectors, no page access and no Terms-accept path.
export function createArenaAbsentDriver() {
  const refuse = async () => { throw mappingRequired() }
  return freeze({ driverAbsent: true, observe: refuse,
    activateSection: refuse, scrollPicker: refuse })
}

// Production switcher factory. No driver (the production default)
// installs the absent driver and forces every section unmapped,
// whatever evidence was claimed. A supplied driver is validated by
// the switcher constructor; sections/fixture pass through exactly,
// so fixture evidence stays fixture and never dispatch-eligible.
export function createArenaProductionSwitcher({
  driver = null, sections = {}, fixture = false, onEvent = null,
  clock, idgen, maxVerifyReads
} = {}) {
  const absent = driver === null || driver === undefined
  return new ArenaSectionSwitcher({
    driver: absent ? createArenaAbsentDriver() : driver,
    sections: absent ? {} : sections,
    fixture: absent ? false : fixture,
    driverAbsent: absent,
    onEvent,
    ...(clock !== undefined ? { clock } : {}),
    ...(idgen !== undefined ? { idgen } : {}),
    ...(maxVerifyReads !== undefined ? { maxVerifyReads } : {})
  })
}

// Coded lifecycle summary: the only lifecycle shape that rides
// arenaRouting to provider/harness faces. Counts and closed enums
// only; observation prose/answer text has no field here.
export function arenaLifecycleSummary(verdict, resume = null) {
  return freeze({
    state: verdict.state,
    code: verdict.code ?? null,
    checkpointPhase: verdict.checkpointPhase,
    // Lifecycle phase stays the verdict's; a checkpoint-resume
    // decision is named by resumeAction, never by overwriting the
    // stage the turn actually reached.
    bugPhase: verdict.bugPhase,
    // Dispatch truth is part of the verdict: dropping it made the
    // bug-monitor particle claim nothing was dispatched for a
    // generating/landed turn. Closed enum only.
    dispatchState: ["not-dispatched", "dispatched", "uncertain"]
      .includes(verdict.dispatchState) ? verdict.dispatchState : "uncertain",
    resumeAction: resume?.resumeAction ?? verdict.resumeAction,
    driverAction: verdict.driverAction,
    humanChoiceRequired: verdict.humanChoiceRequired === true,
    resendAllowed: false,
    dispatchAllowed: false,
    assistantDelta: verdict.assistantDelta ?? null,
    exactlyOneIncrement: verdict.exactlyOneIncrement === true
  })
}

// Lifecycle + resume evaluation as one production verdict. Pure
// classification over a structural observation; the resume branch
// names the only permitted next action and never resends or
// enables dispatch (the Terms dispatch-once branch is a first
// dispatch after an observed human choice, still gated by the
// reviewed map that does not exist yet).
export function evaluateArenaTurnLifecycle({
  observation, checkpointPhase = null, dispatchState = null
} = {}) {
  const verdict = evaluateArenaLifecycle(observation)
  const resume = checkpointPhase === null || checkpointPhase === undefined
    ? null
    : evaluateArenaResume({ checkpointPhase, dispatchState, observation })
  return arenaLifecycleSummary(verdict, resume)
}

function lifecycleError(code, detail, summary) {
  const error = new Error(`${code}: ${detail}; nothing was dispatched`)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    automaticRetry: { value: false, configurable: true },
    humanChoiceRequired: {
      value: summary?.humanChoiceRequired === true, configurable: true },
    checkpointPhase: {
      value: summary?.checkpointPhase ?? null, configurable: true },
    arenaLifecycle: { value: summary, configurable: true }
  })
  return error
}
const OBSERVER_CODES = new Set([
  ARENA_MAPPING_REQUIRED_CODE, "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
  "BROWSER_ARENA_TERMS_REQUIRED", "BROWSER_CAPTCHA_REQUIRED",
  "BROWSER_LOGIN_REQUIRED", "BROWSER_RATE_LIMITED",
  "BROWSER_ACCESS_DENIED", "BROWSER_SITE_ERROR",
  "BROWSER_AMBIGUOUS_RESPONSE"
])

// Pre-dispatch lifecycle gate. `observer(context)` is the reviewed
// structural reader (counts/flags only); absent or non-callable is
// exact mapping-required. Only empty + not-dispatched proceeds:
// Terms stops for a human choice, a generating or already-landed
// turn is never dispatched over or resent, and every other shape
// fails closed with its lifecycle code.
export async function applyArenaLifecycleGate({ observer = null,
  context = {} } = {}) {
  if (typeof observer !== "function")
    throw lifecycleError(ARENA_MAPPING_REQUIRED_CODE,
      "Arena has no reviewed signed-in lifecycle reader or map; "
      + "failing closed without guessed selectors", null)
  let observation
  try { observation = await observer(context) }
  catch (error) {
    const code = OBSERVER_CODES.has(error?.code) ? error.code
      : ARENA_MAPPING_REQUIRED_CODE
    throw lifecycleError(code,
      "the Arena lifecycle reader stopped; nothing was resent or retried",
      null)
  }
  const verdict = evaluateArenaLifecycle(observation)
  const summary = arenaLifecycleSummary(verdict)
  if (verdict.state === "empty"
      && verdict.dispatchState === "not-dispatched")
    return summary
  const code = verdict.state === "terms-gate"
    ? "ARENA_TERMS_HUMAN_CHOICE_REQUIRED"
    : verdict.state === "generating"
      ? "BROWSER_CONVERSATION_BUSY"
      : verdict.state === "done" || verdict.state === "empty"
        ? "BROWSER_TURN_UNCERTAIN"
        : verdict.code ?? "BROWSER_AMBIGUOUS_RESPONSE"
  const detail = verdict.state === "terms-gate"
    ? "Arena Terms dialog requires a human choice in the browser "
      + "window; it is never accepted automatically"
    : verdict.state === "generating"
      ? "an Arena turn is already generating; nothing was dispatched over it"
      : verdict.state === "done"
        ? "an Arena answer already landed for this turn; it is "
          + "reconciled from evidence, never resent"
        : "Arena lifecycle state does not prove a dispatchable empty turn"
  throw lifecycleError(code, detail, summary)
}

// Attach the fail-closed routing record to a guard/lifecycle
// refusal so provider/harness faces forward the coded decision
// (section switch outcome, lifecycle summary) and never a silent
// substitution. The landed-switch announcement, when one truthfully
// happened, is preserved; dispatch stays disallowed.
export function arenaDispatchRefusal(error, decision, lifecycle = null) {
  const head = typeof error?.message === "string"
    ? error.message.match(/^([A-Z][A-Z0-9_]{2,63})(?::|\s|$)/)?.[1] : null
  const code = typeof error?.code === "string" ? error.code
    : head ?? "BROWSER_AMBIGUOUS_RESPONSE"
  const sectionSwitch = decision?.sectionSwitch
    ? freeze({ ...decision.sectionSwitch,
        guardVerified: decision.sectionSwitch.guardVerified === true })
    : null
  const arenaRouting = freeze({
    ...decision, action: "fail-closed", code, dispatchAllowed: false,
    announcement: decision?.announcement ?? null,
    ...(sectionSwitch ? { sectionSwitch } : {}),
    ...(lifecycle ? { lifecycle } : {})
  })
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    automaticRetry: { value: false, configurable: true },
    arenaRouting: { value: arenaRouting, configurable: true },
    ...(sectionSwitch
      ? { sectionSwitch: { value: sectionSwitch, configurable: true } }
      : {}),
    ...(typeof error.innerStage === "string"
      ? { innerStage: { value: error.innerStage, configurable: true } }
      : {})
  })
  return error
}

const GUARD_CODES = new Set([
  ARENA_MAPPING_REQUIRED_CODE, "BROWSER_ARENA_SECTION_UNKNOWN",
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_SWITCH_UNCERTAIN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN", "BROWSER_ARENA_SWITCH_CONFLICT",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "BROWSER_CAPTCHA_REQUIRED",
  "BROWSER_RATE_LIMITED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_ACCESS_DENIED", "BROWSER_SITE_ERROR",
  "BROWSER_ARENA_TERMS_REQUIRED", "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
  "BROWSER_ARENA_OBSERVATION_INVALID"
])

// Dispatch guard re-verification between the landed/verified
// section switch and generic dispatch: the visible section,
// identity and between-turns state must still hold for the routed
// target, so drift after the switch refuses instead of dispatching
// under the wrong section-scoped identity. Absent driver is exact
// mapping-required; the guard itself never clicks or sends.
export async function guardArenaDispatch({ decision, switcher = null,
  explicitChoice = null, explicitOwnerReauthorization = false } = {}) {
  if (!switcher || typeof switcher.guardDispatch !== "function"
      || switcher.driverAbsent === true)
    throw arenaDispatchRefusal(mappingRequired(), decision)
  let guard
  try {
    guard = await switcher.guardDispatch(decision.targetSection, {
      // Only an explicit owner re-authorization in this call may
      // verify a restored snapshot; ordinary routing metadata
      // never carries it.
      explicitOwnerReauthorization:
        explicitOwnerReauthorization === true,
      explicitOwnerChoice: explicitChoice?.ownerExplicit === true,
      explicitModelLabel: explicitChoice?.ownerExplicit === true
        ? explicitChoice?.modelLabel ?? null : null })
  } catch (error) {
    const code = GUARD_CODES.has(error?.code) ? error.code
      : "BROWSER_ARENA_SWITCH_UNCERTAIN"
    throw arenaDispatchRefusal(new Error(
      `${code}: Arena dispatch guard refused verification; `
      + "nothing was clicked or dispatched"), decision)
  }
  const identity = guard?.identity ?? null
  if (!identity || identity.section !== decision.targetSection
      || (decision.modelLabel
        && identity.label !== decision.modelLabel.trim())
      || guard.dispatchEligible !== true)
    throw arenaDispatchRefusal(Object.assign(new Error(
      "BROWSER_ARENA_IDENTITY_DRIFT: guarded Arena identity does not "
      + "match the routed section/label; nothing was substituted"),
      { innerStage: !identity ? "arena-identity-none"
          : identity.section !== decision.targetSection
            ? "arena-identity-section" : "arena-identity-label" }),
      decision)
  return freeze({ section: guard.section, guardVerified: true,
    identityScopeKey: identity.scopeKey ?? null })
}
