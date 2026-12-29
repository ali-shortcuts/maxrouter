// Preflight session-health verification (lane 7, stall resilience).
//
// Before a long agent task dispatches its first turn, prove the
// session can actually carry it: tab open and on the site, reviewed
// chat map present, no interactive challenge waiting, login state
// sufficient, the exact selected model still selectable (and, when
// required, still the one selected in the UI), composer uniquely
// ready and empty, no generation already running. A stall that is
// visible at the start must surface at the start with a precise
// coded diagnostic, not twenty tool calls into a coding task.
//
// Preflight is strictly read-only: it never clicks, types, navigates,
// signs in, or touches a challenge. Probes are injected so the
// assessor is fixture-provable without a browser; pageObservation()
// below is the default read-only adapter over the existing ui.mjs
// structural reads. An unreadable probe fails closed as unknown,
// never as healthy.
//
// Verdict priority: a literally visible challenge on an open tab is
// the primary failure even when the document also recorded a
// Cloudflare-style 403/429 or the site chat map is not reviewed yet
// (Arena's challenge-blocked, unmapped shape). The human check is
// the actionable stall: detect-pause-notify-human-resume runs first,
// then a fresh preflight surfaces whatever remains (403/429 coded
// stop, mapping, login). Every other failure stays recorded in
// checks; nothing is hidden by the priority. A 403/429 without a
// visible challenge is a coded stop (action "stop"), never a
// challenge wait, and no verdict ever authorizes an automatic
// retry: automaticRetry is always false.
//
// Composer rule: empty passes; a non-empty composer passes ONLY
// when its contents exactly match an expected draft the caller
// proves is ours (the previous dispatched prompt a site left in
// the composer, or a proven-undispatched draft of this turn).
// Foreign text — anything else, including our draft with a user
// edit — fails BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY and is never
// edited, cleared or dispatched over. The match is computed where
// the value is read and only the boolean travels; draft text never
// enters the observation, verdict or diagnostics.

import { siteById, isSitePage, siteChatMapped } from "./sites.mjs"
import { observeDeepSeekSurface } from "./deepseek-driver.mjs"
import { hasVisibleChallenge, hasActiveGeneration, composerDraftMatchesExpected, usableVisible, hasGemmaQuotaGate } from "./ui.mjs"
import { recordedNavigationFailure } from "./navigation.mjs"
import { NETWORK_FAILURE_CODES, networkFailureMessage } from "./network-errors.mjs"

export const PREFLIGHT_CODES = Object.freeze([
  "BROWSER_PREFLIGHT_TAB_CLOSED",
  "BROWSER_PREFLIGHT_OFF_SITE",
  "BROWSER_MAPPING_REQUIRED",
  "BROWSER_CAPTCHA_REQUIRED",
  "BROWSER_LOGIN_REQUIRED",
  "BROWSER_SESSION_EXPIRED",
  "BROWSER_MODEL_UNAVAILABLE",
  "BROWSER_PREFLIGHT_MODEL_MISMATCH",
  "BROWSER_CONVERSATION_BUSY",
  "BROWSER_PREFLIGHT_COMPOSER_NOT_READY",
  "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
  "BROWSER_PREFLIGHT_UNKNOWN",
  // H56-1: routed Arena section is not a candidate section.
  "BROWSER_ARENA_WRONG_SECTION",
  // H70-10: DeepSeek banner gates surface as themselves.
  "BROWSER_TERMS_REQUIRED",
  "BROWSER_SITE_ERROR",
  // Recorded navigation failures (navigation.mjs closed set) surface
  // through preflight as themselves, so they are part of the closed
  // verdict code set too.
  "BROWSER_ACCESS_DENIED",
  "BROWSER_RATE_LIMITED",
  "BROWSER_SITE_UNAVAILABLE",
  "BROWSER_NAVIGATION_TIMEOUT",
  "BROWSER_NAVIGATION_FAILED",
  // Precise local-network navigation classes surface as themselves.
  ...NETWORK_FAILURE_CODES
])
// The only navigationFailure values assessPreflight may pass through.
// Anything else is untrusted text and fails closed as unknown; it is
// never echoed into the verdict, checks or guidance.
const NAVIGATION_FAILURE_CODES = new Set([
  "BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_SITE_UNAVAILABLE", "BROWSER_NAVIGATION_TIMEOUT",
  "BROWSER_NAVIGATION_FAILED", ...NETWORK_FAILURE_CODES
])
// Owner-facing next step per code. Fixed local strings only; never
// page text, URLs or selectors.
export const PREFLIGHT_GUIDANCE = Object.freeze({
  BROWSER_PREFLIGHT_TAB_CLOSED: "The website tab is closed. Reopen the connection explicitly; checkpoints are preserved and nothing was dispatched.",
  BROWSER_PREFLIGHT_OFF_SITE: "The browser tab is not on the website (sign-in or another page). Finish signing in manually in the isolated browser window, then run preflight again.",
  BROWSER_MAPPING_REQUIRED: "This site's chat map is not reviewed yet; chat stays disabled until the map exists. Nothing was dispatched.",
  BROWSER_CAPTCHA_REQUIRED: "A CAPTCHA/bot check is already showing. Solve it yourself in the open plugin browser window, then run preflight again. It is never solved or bypassed automatically.",
  BROWSER_LOGIN_REQUIRED: "Sign in manually in the isolated browser window (or paste your own site cookie), then run preflight again. Checkpoints are preserved.",
  BROWSER_SESSION_EXPIRED: "The website session expired. Sign in again manually in the isolated browser window; the task checkpoint is preserved and resumes after re-login.",
  BROWSER_MODEL_UNAVAILABLE: "The selected model is not selectable in the website UI right now. Refresh models and pick a listed one; no other model was substituted.",
  BROWSER_PREFLIGHT_MODEL_MISMATCH: "The website UI currently has a different model selected than the task requires. Select the exact model in the browser window or change the task model explicitly; nothing was dispatched.",
  BROWSER_CONVERSATION_BUSY: "A generation is already running in the website tab. Wait for it to finish; it was not interrupted.",
  BROWSER_PREFLIGHT_COMPOSER_NOT_READY: "The chat composer is not uniquely visible and editable. Check the browser window for a consent, sign-in or layout change, then run preflight again.",
  BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY: "The composer already holds a draft. Send or clear it manually in the browser window; preflight never edits or discards your text.",
  BROWSER_PREFLIGHT_UNKNOWN: "Session health could not be read, so the task was not started. Check the browser window, then run preflight again.",
  BROWSER_ARENA_WRONG_SECTION: "The routed Arena section is not a selectable Text/Code section, so preflight refused instead of validating the wrong section. Select a model from the routed section explicitly, then retry; nothing was dispatched.",
  BROWSER_TERMS_REQUIRED: "DeepSeek Chat is showing a Terms dialog (inner stage gate-terms). Accept or decline it yourself in the open plugin browser window; it is never accepted automatically. Nothing was dispatched; make the choice, then run preflight again.",
  BROWSER_SITE_ERROR: "DeepSeek Chat is showing a site-error banner (inner stage deepseek-site-error-banner), so the session is not proven chat-capable. Inspect the DeepSeek tab, then run preflight again; nothing was dispatched.",
  BROWSER_ACCESS_DENIED: "The website returned HTTP 403 for its document. Access is blocked; no automatic retry or bypass was attempted. Checkpoints are preserved and nothing was dispatched.",
  BROWSER_RATE_LIMITED: "The website returned HTTP 429 for its document. Stop until normal access is restored; no automatic retry or session rotation was attempted. Nothing was dispatched.",
  BROWSER_SITE_UNAVAILABLE: "The website document returned an HTTP error. This does not establish a plugin installation or Google login failure. Nothing was dispatched.",
  BROWSER_NAVIGATION_TIMEOUT: "Website browser navigation timed out. No automatic reload or retry was attempted. Nothing was dispatched.",
  BROWSER_NAVIGATION_FAILED: "Website browser navigation did not provide a usable document response. No raw browser error or private URL is shown. Nothing was dispatched.",
  // Fixed local-network guidance, code prefix stripped, plus the
  // preflight dispatch fact every entry here carries.
  ...Object.fromEntries(NETWORK_FAILURE_CODES.map((code) => [code,
    `${networkFailureMessage(code).slice(code.length + 2)} Nothing was dispatched.`]))
})

const LOGIN_STATES = new Set(["authenticated", "guest", "login-required", "expired", "unknown"])

// Gemma quota states (cycle 31 M30-2). The quota banner is a
// terminal gate even though the composer stays editable, so an
// editable composer alone never proves a chat-capable Gemma
// session: only a proven quota-clear read ("clear") passes. A
// guest-quota banner is a login gate, a signed-in limit is a
// rate-limit stop, and an unreadable/absent quota state is unknown
// health that fails closed — never collapsed into guest proof.
// Non-Gemma sites have no such banner in their reviewed maps and
// are unaffected (quota check skipped).
export const QUOTA_INNER_STAGE = "guest-quota-gate"
const QUOTA_GUIDANCE = Object.freeze({
  guest: "Gemma AI guest quota exceeded (inner stage guest-quota-gate). Sign in manually in the browser window, then run preflight again. Nothing was dispatched and the quota is never bypassed.",
  limit: "Gemma AI quota/usage limit reached (inner stage guest-quota-gate). Wait for the limit to reset or upgrade/sign in manually in the browser window, then run preflight again. Nothing was dispatched and the limit is never bypassed.",
  unknown: "Gemma AI quota state could not be verified (inner stage guest-quota-gate), so a chat-capable guest session is not proven. Check the Gemma tab for a quota banner, then run preflight again. Nothing was dispatched."
})
const QUOTA_CODES = Object.freeze({
  guest: "BROWSER_LOGIN_REQUIRED",
  limit: "BROWSER_RATE_LIMITED",
  unknown: "BROWSER_PREFLIGHT_UNKNOWN"
})
// Observation contract: quotaGate is "clear" | "guest" | "limit" |
// "unknown" for Gemma (pageObservation always stamps it on-site).
// Absent, null or malformed is unproven, hence unknown; the
// quotaGateUnknown/guestQuotaGate boolean stamps other producers
// use are honoured too. Returns null for non-Gemma sites.
function quotaStateOf(obs, siteId) {
  if (siteId !== "gemma") return null
  // Most severe stamp wins: a contradictory "clear" beside a
  // guest/unknown stamp never launders a gated session into proof.
  if (obs.quotaGate === "guest" || obs.guestQuotaGate === true) return "guest"
  if (obs.quotaGate === "limit") return "limit"
  if (obs.quotaGate === "unknown" || obs.quotaGateUnknown === true)
    return "unknown"
  if (obs.quotaGate === "clear") return "clear"
  return "unknown"
}

// Pure assessor: observation + expectation -> verdict. Every check
// is reported, the first failure (in safety order) is the primary
// code, and ok is true only when every required check passed.
export function assessPreflight(observation, expectation = {}) {
  const {
    siteId, modelId,
    auth = "guest-ok",           // "guest-ok" | "required"
    requireEmptyComposer = true,
    requireSelectedModel = false, // exact UI selection must already match
    requireKnownLogin = false     // unknown login state fails closed
  } = expectation
  siteById(siteId)
  if (!["guest-ok", "required"].includes(auth))
    throw new Error("BROWSER_PREFLIGHT_INVALID: auth must be guest-ok or required")
  const obs = observation && typeof observation === "object" ? observation : {}
  const mapMissing = obs.mappingReady === false
  const checks = []
  const check = (name, status, code = null) => checks.push({ name, status, code })
  const fail = (name, code) => check(name, "fail", code)
  const pass = (name) => check(name, "pass")
  const skip = (name) => check(name, "skipped")

  // Tab and location first: nothing else is readable without them.
  if (obs.tabOpen === true) pass("tab-open")
  else if (obs.tabOpen === false) fail("tab-open", "BROWSER_PREFLIGHT_TAB_CLOSED")
  else fail("tab-open", "BROWSER_PREFLIGHT_UNKNOWN")

  if (obs.onSite === true) pass("on-site")
  else if (obs.onSite === false) fail("on-site", "BROWSER_PREFLIGHT_OFF_SITE")
  else fail("on-site", "BROWSER_PREFLIGHT_UNKNOWN")

  // H43-6: an unread navigation state is unknown health, never a
  // skipped check beside ok:true; pageObservation always stamps
  // null or a recorded code.
  if (obs.navigationFailure === null) pass("navigation")
  else if (obs.navigationFailure === undefined)
    fail("navigation", "BROWSER_PREFLIGHT_UNKNOWN")
  else if (NAVIGATION_FAILURE_CODES.has(obs.navigationFailure))
    fail("navigation", obs.navigationFailure)
  else fail("navigation", "BROWSER_PREFLIGHT_UNKNOWN")

  if (obs.mappingReady === true) pass("chat-map")
  else if (obs.mappingReady === false) fail("chat-map", "BROWSER_MAPPING_REQUIRED")
  else fail("chat-map", "BROWSER_PREFLIGHT_UNKNOWN")

  // A challenge visible before the first dispatch is exactly the
  // stall preflight exists to surface early.
  if (obs.challenge === false) pass("challenge")
  else if (obs.challenge === true) fail("challenge", "BROWSER_CAPTCHA_REQUIRED")
  else fail("challenge", "BROWSER_PREFLIGHT_UNKNOWN")

  // Gemma quota gate (M30-2): proven guest/limit banners are exact
  // failures; an unknown quota state fails closed instead of
  // counting the editable composer as guest proof. Unknown quota
  // beside a missing map, closed tab or off-site tab is a dependent
  // read that could not be taken, so it is skipped beside that
  // precise failure rather than invented (known guest/limit facts
  // are still reported exactly).
  const quotaState = quotaStateOf(obs, siteId)
  // Non-Gemma sites get no quota check at all: their check list and
  // verdict shape stay exactly as before this gate existed.
  if (quotaState === null) { /* no quota banner in the reviewed map */ }
  else if (quotaState === "clear") pass("quota")
  else if (quotaState === "unknown"
    && (mapMissing || obs.tabOpen !== true || obs.onSite !== true)) skip("quota")
  else fail("quota", QUOTA_CODES[quotaState])

  // H70-10: a DeepSeek quota/capacity/Terms/site-error banner is
  // a terminal gate even with an editable composer; it must never
  // read as authenticated ok:true. Closed gate set only.
  const siteGate = obs.siteGate === "terms" || obs.termsOverlay === true
    ? "terms"
    : ["quota", "capacity", "verification", "login", "site-error"]
        .includes(obs.siteGate) ? obs.siteGate
    : ["quota", "capacity", "verification", "login"].includes(obs.errorKind)
      ? obs.errorKind
    : obs.errorKind ? "site-error"
    : obs.siteGate === null || obs.siteGate === undefined ? null : "unknown"
  if (siteGate === null) { /* no banner gate observed */ }
  else if (siteGate === "terms") fail("site-gate", "BROWSER_TERMS_REQUIRED")
  else if (siteGate === "quota" || siteGate === "capacity")
    fail("site-gate", "BROWSER_RATE_LIMITED")
  else if (siteGate === "verification" || siteGate === "login")
    fail("site-gate", "BROWSER_LOGIN_REQUIRED")
  else if (siteGate === "site-error") fail("site-gate", "BROWSER_SITE_ERROR")
  else fail("site-gate", "BROWSER_PREFLIGHT_UNKNOWN")

  const loginState = LOGIN_STATES.has(obs.loginState) ? obs.loginState : "unknown"
  if (loginState === "expired") fail("login", "BROWSER_SESSION_EXPIRED")
  else if (loginState === "login-required") fail("login", "BROWSER_LOGIN_REQUIRED")
  else if (loginState === "guest" && auth === "required") fail("login", "BROWSER_LOGIN_REQUIRED")
  // Unknown login never passes (cycle 16 U2): ok:true requires a
  // proven login state (guest or authenticated) for guest-ok and
  // required-auth alike; requireKnownLogin is retained for caller
  // compatibility but no longer gates this. pageObservation proves
  // the functional state from the editable composer (below), so a
  // genuinely chat-capable page is guest/authenticated, not unknown.
  // With no reviewed chat map, login/model unknowns are dependent
  // checks: skipped beside the precise chat-map failure, never
  // invented UNKNOWN failures (verdict is already ok:false).
  else if (loginState === "unknown" && mapMissing) skip("login")
  // Unknown login beside a Gemma quota gate/unknown is the same
  // blocked surface the quota check already names exactly (M30-2);
  // a known login fact (expired/login-required/guest/authenticated)
  // is still evaluated above/below as observed.
  else if (loginState === "unknown"
    && (quotaState === "guest" || quotaState === "limit"
      || quotaState === "unknown")) skip("login")
  else if (loginState === "unknown")
    fail("login", "BROWSER_PREFLIGHT_UNKNOWN")
  else pass("login")

  if (modelId !== undefined && modelId !== null) {
    if (obs.catalogueHasModel === true) pass("model-available")
    else if (obs.catalogueHasModel === false) fail("model-available", "BROWSER_MODEL_UNAVAILABLE")
    // Unknown catalogue membership never passes either (U2): a
    // named model whose availability was not read is unproven,
    // with or without requireSelectedModel.
    else if (mapMissing) skip("model-available")
    else fail("model-available", "BROWSER_PREFLIGHT_UNKNOWN")
    if (requireSelectedModel) {
      if (obs.selectedModelId === modelId) pass("model-selected")
      else if (typeof obs.selectedModelId === "string" && obs.selectedModelId)
        fail("model-selected", "BROWSER_PREFLIGHT_MODEL_MISMATCH")
      else fail("model-selected", "BROWSER_PREFLIGHT_UNKNOWN")
    } else skip("model-selected")
  } else {
    skip("model-available")
    skip("model-selected")
  }

  // Without a reviewed chat map the composer/busy selectors may not
  // exist at all (AskAI/Infinall) or must not be read as chat proof
  // (G4F/T3 partial maps): dependent checks with no observation are
  // skipped, not invented UNKNOWN failures beside the precise
  // chat-map failure. Known facts (busy, a counted composer, foreign
  // draft text) are still reported exactly as observed.
  if (obs.busy === false) pass("idle")
  else if (obs.busy === true) fail("idle", "BROWSER_CONVERSATION_BUSY")
  else if (mapMissing) skip("idle")
  else fail("idle", "BROWSER_PREFLIGHT_UNKNOWN")

  const composer = obs.composer && typeof obs.composer === "object" ? obs.composer : {}
  if (composer.count === 1 && composer.editable === true) pass("composer-ready")
  else if (Number.isInteger(composer.count) || composer.editable === false)
    fail("composer-ready", "BROWSER_PREFLIGHT_COMPOSER_NOT_READY")
  else if (mapMissing) skip("composer-ready")
  else fail("composer-ready", "BROWSER_PREFLIGHT_UNKNOWN")
  if (!requireEmptyComposer) skip("composer-empty")
  else if (composer.empty === true) pass("composer-empty")
  // Exact expected draft only: our own leftover/undispatched prompt,
  // proven by the caller and matched where the value was read.
  // draftMatchesExpected must be literally true; absent/false/other
  // is foreign text and fails closed without touching it.
  else if (composer.empty === false && composer.draftMatchesExpected === true)
    pass("composer-empty")
  else if (composer.empty === false) fail("composer-empty", "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  else if (mapMissing) skip("composer-empty")
  else fail("composer-empty", "BROWSER_PREFLIGHT_UNKNOWN")

  const firstFailure = checks.find((entry) => entry.status === "fail")
  // A visible challenge on an open tab outranks recorded navigation
  // failures (403/429) and a missing chat map as the primary code,
  // so the caller pauses and notifies the human instead of stopping
  // on the less actionable code. A closed tab cannot prove a
  // challenge, so contradictory closed+challenge stays tab-closed.
  const challengeWaiting = obs.tabOpen === true && obs.challenge === true
  // M30-12: a recorded 403/429 document stop outranks tab-closed/
  // off-site as primary: reopen/sign-in-and-retry guidance must
  // never mask an access-denied/rate-limit stop or invite a retry
  // against it. The tab/off-site failures stay named in checks.
  const navigationStop = ["BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED"]
    .includes(obs.navigationFailure)
    ? checks.find((entry) => entry.name === "navigation"
        && entry.status === "fail") : null
  // A precise failure outranks an UNKNOWN one as primary (the
  // unknown fields stay named in unknownFields/checks): unknown
  // login beside a missing composer must not mask the exact
  // composer-not-ready cause.
  const primary = challengeWaiting
    ? checks.find((entry) => entry.name === "challenge") ?? firstFailure
    : navigationStop
    ?? checks.find((entry) => entry.status === "fail"
        && entry.code !== "BROWSER_PREFLIGHT_UNKNOWN") ?? firstFailure
  const code = primary ? primary.code : null
  const unknownFields = checks
    .filter((entry) => entry.code === "BROWSER_PREFLIGHT_UNKNOWN")
    .map((entry) => entry.name)
  // A primary quota failure carries its exact quota guidance (why,
  // inner stage guest-quota-gate, next step) instead of the generic
  // login/429/unknown line for the shared code (M30-2).
  const quotaPrimary = primary?.name === "quota"
    && QUOTA_GUIDANCE[quotaState] ? quotaState : null
  const siteGatePrimary = primary?.name === "site-gate" ? siteGate : null
  const siteGateInnerStage = siteGatePrimary === "terms" ? "gate-terms"
    : siteGatePrimary === "quota" ? "deepseek-quota-banner"
    : siteGatePrimary === "capacity" ? "deepseek-capacity-banner"
    : siteGatePrimary === "verification" ? "deepseek-verification-banner"
    : siteGatePrimary === "login" ? "deepseek-login-banner"
    : siteGatePrimary === "site-error" ? "deepseek-site-error-banner" : null
  const siteGateGuidance = siteGatePrimary === "quota"
    || siteGatePrimary === "capacity"
    ? `DeepSeek Chat stopped the session (${siteGatePrimary} banner at inner stage ${siteGateInnerStage}); it is never retried, rotated or evaded. Wait for normal access or sign in manually in the DeepSeek tab, then run preflight again; nothing was dispatched.`
    : siteGatePrimary === "verification" || siteGatePrimary === "login"
    ? `DeepSeek Chat is showing a ${siteGatePrimary} banner (inner stage ${siteGateInnerStage}). Sign in or complete verification manually in the DeepSeek tab, then run preflight again; nothing was dispatched.`
    : null
  const otherUnknownFields = quotaPrimary
    ? unknownFields.filter((name) => name !== "quota") : unknownFields
  const guidance = code ? (quotaPrimary
      ? QUOTA_GUIDANCE[quotaPrimary]
      : siteGateGuidance ?? PREFLIGHT_GUIDANCE[code] ?? null)
    + (otherUnknownFields.length
      ? ` Unknown fields: ${otherUnknownFields.join(", ")}. Next step: check the browser window for those exact fields (sign-in state, selected model, busy/generation state), then run preflight again; nothing was dispatched.`
      : "") : null
  return {
    ok: !firstFailure,
    code,
    unknownFields,
    guidance,
    nextStep: guidance,
    innerStage: quotaPrimary ? QUOTA_INNER_STAGE : siteGateInnerStage,
    siteGate,
    quotaGate: quotaState,
    // A failed preflight dispatched nothing, so the task is always
    // resumable from its checkpoint once the owner fixes the cause.
    dispatched: false,
    resumable: true,
    // Closed owner-action set: solve the check in the browser, sign
    // in manually, or stop. Pacing/backoff after a 429 is a delay
    // before an explicit next attempt, never an automatic retry.
    challengeWaiting,
    action: !code ? null
      : code === "BROWSER_CAPTCHA_REQUIRED" ? "solve-in-browser"
      : code === "BROWSER_LOGIN_REQUIRED" || code === "BROWSER_SESSION_EXPIRED"
        || code === "BROWSER_TERMS_REQUIRED"
        || code === "BROWSER_PREFLIGHT_OFF_SITE" ? "manual-relogin"
      : "stop",
    automaticRetry: false,
    loginState,
    // H43-6 transparency: ok:true proves only the checks that ran;
    // a session preflight with no model named says so explicitly.
    modelChecked: modelId !== undefined && modelId !== null,
    navigationChecked: obs.navigationFailure !== undefined,
    checks
  }
}

export function preflightError(verdict) {
  // Closed code set even for a hand-built verdict: an arbitrary code
  // or guidance string is never echoed into the thrown diagnostic.
  // The one guidance substitution is this module's own fixed quota
  // string, selected only when the verdict's quota state and code
  // agree exactly (M30-2).
  const code = PREFLIGHT_CODES.includes(verdict?.code)
    ? verdict.code : "BROWSER_PREFLIGHT_UNKNOWN"
  const quotaState = ["guest", "limit", "unknown"].includes(verdict?.quotaGate)
    && QUOTA_CODES[verdict.quotaGate] === code ? verdict.quotaGate : null
  const probeFailure = code === "BROWSER_PREFLIGHT_UNKNOWN"
    && ["timeout", "error"].includes(verdict?.probeFailure)
    && verdict?.innerStage === `preflight-probe-${verdict.probeFailure}`
    ? verdict.probeFailure : null
  const guidance = quotaState ? QUOTA_GUIDANCE[quotaState]
    : probeFailure === "timeout"
      ? "Session health could not be read: the read-only preflight probe timed out (inner stage preflight-probe-timeout), so the task was not started and nothing was dispatched. Next step: check the browser window for a wedged page or dialog, then run preflight again."
    : probeFailure === "error"
      ? "Session health could not be read: the read-only preflight probe failed (inner stage preflight-probe-error), so the task was not started and nothing was dispatched. Next step: check the browser window and site tab, then run preflight again."
    : PREFLIGHT_GUIDANCE[code]
  const error = new Error(`${code}: ${guidance}`)
  Object.defineProperties(error, {
    preflight: { value: verdict, configurable: true },
    resumable: { value: true, configurable: true },
    automaticRetry: { value: false, configurable: true },
    // Preflight is read-only and dispatched nothing: stamp that
    // proof so host faces keep exact retry guidance instead of
    // guessing the dispatch state (M30-1).
    notDispatched: { value: true, configurable: true },
    dispatchAttempted: { value: false, configurable: true },
    // Exact stage for the one arena-section refusal; a hand-built
    // verdict cannot smuggle arbitrary stage/guidance text.
    ...(code === "BROWSER_ARENA_WRONG_SECTION"
      && verdict?.innerStage === "arena-preflight-section" ? {
        innerStage: { value: "arena-preflight-section", configurable: true },
        nextStep: { value: guidance, configurable: true }
      } : {}),
    ...(probeFailure ? {
      innerStage: { value: verdict.innerStage, configurable: true },
      probeFailure: { value: probeFailure, configurable: true },
      nextStep: { value: guidance, configurable: true }
    } : {}),
    ...(quotaState ? {
      innerStage: { value: QUOTA_INNER_STAGE, configurable: true },
      quotaGate: { value: quotaState === "unknown" ? null : quotaState,
        configurable: true },
      guestQuotaGate: { value: quotaState === "guest", configurable: true },
      ...(quotaState === "unknown"
        ? { quotaGateUnknown: { value: true, configurable: true } } : {}),
      nextStep: { value: guidance, configurable: true }
    } : {}),
    ...(["gate-terms", "deepseek-quota-banner", "deepseek-capacity-banner",
      "deepseek-verification-banner", "deepseek-login-banner",
      "deepseek-site-error-banner"].includes(verdict?.innerStage) ? {
        innerStage: { value: verdict.innerStage, configurable: true },
        ...(verdict.innerStage === "gate-terms"
          ? { termsGate: { value: true, configurable: true } } : {}),
        ...(verdict.innerStage.startsWith("deepseek-quota")
          || verdict.innerStage.startsWith("deepseek-capacity")
          ? { quotaGate: { value: "limit", configurable: true } } : {}),
        nextStep: { value: guidance, configurable: true }
      } : {}),
    ...(code === "BROWSER_CAPTCHA_REQUIRED" || verdict?.challengeWaiting === true
      ? { challengeWaiting: { value: true, configurable: true } } : {})
  })
  return error
}

// Run preflight through an injected read-only probe. A probe that
// throws (wedged page, detached frame) is unknown health and fails
// closed; only a host abort propagates as an abort. The probe wait
// itself is bounded and abort-interruptible: a page evaluate that
// never settles must not stall the turn (and every queued turn
// behind it) forever — expiry is the same unknown-health verdict,
// dispatched nothing, resumable by an explicit retry.
export const PREFLIGHT_PROBE_TIMEOUT_MS = 30_000
export async function runPreflight({ probe, expectation, signal, timeoutMs = PREFLIGHT_PROBE_TIMEOUT_MS } = {}) {
  if (typeof probe !== "function") throw new Error("BROWSER_PREFLIGHT_INVALID: a read-only probe function is required")
  signal?.throwIfAborted()
  const boundMs = Number.isFinite(timeoutMs)
    ? Math.min(120_000, Math.max(1, timeoutMs)) : PREFLIGHT_PROBE_TIMEOUT_MS
  let observation
  let probeTimedOut = false
  try {
    observation = await new Promise((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener?.("abort", onAbort)
      }
      const settle = (fn, value) => {
        if (settled) return
        settled = true
        cleanup()
        fn(value)
      }
      // H23-5: every settle path (probe, timeout, abort) removes
      // the abort listener and clears the timer exactly once; a
      // timeout must not leak the listener onto a long-lived signal.
      const timer = setTimeout(() => {
        probeTimedOut = true
        settle(reject, new Error("preflight probe bound expired"))
      }, boundMs)
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
      const onAbort = () =>
        settle(reject, signal.reason ?? new DOMException("Aborted", "AbortError"))
      signal?.addEventListener?.("abort", onAbort, { once: true })
      // Abandoned probe promises keep handlers: a late settle after
      // the bound/abort is never an unhandled rejection.
      Promise.resolve().then(probe).then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error))
    })
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    // H23-6: name the exact probe cause (timeout vs probe error)
    // and inner stage; the raw probe error text never crosses
    // (it can carry a URL), only the bounded class does.
    const verdict = assessPreflight({}, expectation)
    const probeFailure = probeTimedOut ? "timeout" : "error"
    const innerStage = probeTimedOut
      ? "preflight-probe-timeout" : "preflight-probe-error"
    const guidance = probeTimedOut
      ? `Session health could not be read: the read-only preflight probe did not finish within ${boundMs}ms (inner stage ${innerStage}), so the task was not started and nothing was dispatched. Next step: check the browser window for a wedged page or dialog, then run preflight again.`
      : `Session health could not be read: the read-only preflight probe failed (inner stage ${innerStage}), so the task was not started and nothing was dispatched. Next step: check the browser window and site tab, then run preflight again.`
    return { ...verdict, probeFailure, innerStage, guidance,
      nextStep: guidance }
  }
  signal?.throwIfAborted()
  return assessPreflight(observation, expectation)
}
export async function assertPreflight(options) {
  const verdict = await runPreflight(options)
  if (!verdict.ok) throw preflightError(verdict)
  return verdict
}

// Default read-only observation over a live page, using only the
// existing structural reads. selectedModelId / catalogueHasModel /
// loginState refinements are supplied by the caller when the site
// map can prove them; absent proof stays unknown, never invented.
// H70 beyond-cap: every page read is bounded; a wedged evaluate
// is unknown health (fallback), never an unbounded hang.
const PAGE_READ_BOUND_MS = 5_000
async function boundedRead(work, fallback) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), PAGE_READ_BOUND_MS)
      })])
  } catch { return fallback } finally { clearTimeout(timer) }
}
export async function pageObservation(page, site, selectors, {
  selectedModelId = null, catalogue = null, modelId = null, loginState = null,
  expectedDrafts = []
} = {}) {
  if (!page || page.isClosed?.())
    return { tabOpen: false, onSite: false, mappingReady: false, challenge: null,
      loginState: "unknown", busy: null, composer: {}, navigationFailure: null,
      selectedModelId: null, catalogueHasModel: null, quotaGate: null }
  // No selector map at all is the extreme incomplete map: report
  // mapping-required, never throw a raw TypeError at the caller.
  const map = selectors && typeof selectors === "object" && !Array.isArray(selectors)
    ? selectors : {}
  const mappingReady = siteChatMapped(site, map)
  const navigationFailure = recordedNavigationFailure(page)
  let composer = {}
  let deepSeekScan = null
  if (mappingReady && site.id === "deepseek") {
    // Structural driver surface: composer/busy/login/challenge from
    // the same scan the send path verifies; draft text never leaves.
    deepSeekScan = await boundedRead(
      () => observeDeepSeekSurface(page), null)
    if (deepSeekScan) composer = {
      count: deepSeekScan.composerCount,
      editable: deepSeekScan.composerEditable,
      empty: typeof deepSeekScan.composerValue === "string"
        ? !deepSeekScan.composerValue.trim() : null,
      draftMatchesExpected: typeof deepSeekScan.composerValue === "string"
        ? composerDraftMatchesExpected(deepSeekScan.composerValue, expectedDrafts)
        : null }
  } else if (mappingReady && map.composer) {
    try {
      // Resolve the composer exactly as the send path does
      // (usableVisible): narrow/responsive layouts render an
      // off-viewport mobile+desktop duplicate that is
      // Playwright-visible but unusable, and counting it made
      // preflight refuse every probe on such a page as
      // BROWSER_LOGIN_REQUIRED (owner narrow-window shape) even
      // though sendChat dispatches fine. Equally usable duplicates
      // still fail closed here as composer-not-ready.
      const input = await usableVisible(page, map.composer,
        { stage: "composer", editable: true, nearSelector: map.send, requireNear: true })
      const editable = await input.isEditable().catch(() => false)
      const value = await input
        .evaluate((node) => node.isContentEditable ? node.innerText : node.value)
        .catch(() => null)
      // Only the exact-match boolean leaves this read; the draft
      // text itself is never copied into the observation.
      composer = { count: 1, editable,
        empty: typeof value === "string" ? !value.trim() : null,
        draftMatchesExpected: typeof value === "string"
          ? composerDraftMatchesExpected(value, expectedDrafts) : null }
    } catch {
      // Missing or ambiguous composer: report the visible count so
      // the verdict is the precise composer-not-ready, never a
      // guessed login state.
      const count = await page.locator(map.composer)
        .filter({ visible: true }).count().catch(() => null)
      composer = Number.isInteger(count)
        ? { count, editable: false, empty: null, draftMatchesExpected: null }
        : {}
    }
  }
  const onSite = isSitePage(site, page.url())
  // Gemma quota read (M30-2): the full gate, not guest-only. A
  // limit banner or an unreadable quota state must not collapse
  // into functional guest proof below. Only an on-site Gemma page
  // is read; off-site/closed/non-Gemma carries null and the
  // assessor skips the dependent unknown beside that precise
  // failure. A page with no evaluate cannot prove quota-clear.
  let quotaGate = null
  if (site.id === "gemma" && onSite) {
    if (typeof page.evaluate !== "function") quotaGate = "unknown"
    else {
      const gate = await boundedRead(
        () => hasGemmaQuotaGate(page, site, map), { kind: "unknown" })
      quotaGate = gate === null ? "clear"
        : ["guest", "limit", "unknown"].includes(gate?.kind)
          ? gate.kind : "unknown"
    }
  }
  return {
    tabOpen: true,
    onSite,
    mappingReady,
    siteGate: deepSeekScan
      ? deepSeekScan.termsOverlay === true ? "terms"
        : ["quota", "capacity", "verification", "login"]
            .includes(deepSeekScan.errorKind) ? deepSeekScan.errorKind
        : deepSeekScan.errorKind ? "site-error" : null
      : null,
    challenge: deepSeekScan ? deepSeekScan.challenge
      : await boundedRead(() => hasVisibleChallenge(page), null),
    // Functional session proof only: on-site with an editable
    // composer means the session can chat (guest or authenticated);
    // off-site, or a uniquely resolved but locked composer, reads
    // as login-required. A missing/ambiguous composer is a layout
    // fact, not login proof, so it stays unknown and the precise
    // composer-not-ready check names it. A site-specific probe may
    // pass a sharper loginState (including "expired") when its
    // reviewed map can prove one.
    // Gemma quota banner is a gate even though the composer stays
    // editable: guest quota reads login-required, a limit or
    // unknown quota state reads unknown (never guest proof), and
    // the quota check names the exact code/inner stage (M30-2).
    loginState: loginState ?? (!onSite
      || deepSeekScan?.loginWall === true
      || deepSeekScan?.errorKind === "login"
      || deepSeekScan?.errorKind === "verification"
      || (composer.count === 1 && composer.editable === false)
      || quotaGate === "guest"
      ? "login-required"
      : deepSeekScan?.termsOverlay === true
        || ["quota", "capacity", "site-error"].includes(
          deepSeekScan?.errorKind)
        || (deepSeekScan?.errorKind
          && !["login", "verification"].includes(deepSeekScan.errorKind))
        || quotaGate === "limit" || quotaGate === "unknown"
        ? "unknown"
      // Functional proof (U2): on-site with a uniquely editable
      // composer and no login/quota gate proves the session can
      // chat. DeepSeek is login-gated with no guest chat, so that
      // proof is authenticated there; elsewhere the auth level is
      // unproven beyond chat-capable, recorded honestly as guest
      // (passes guest-ok, fails required-auth closed). Without
      // that proof the state stays unknown and preflight fails.
      : composer.count === 1 && composer.editable === true
        ? site.id === "deepseek" ? "authenticated" : "guest"
        : "unknown"),
    quotaGate,
    // Busy is proven only by reading the busy selector (U2): a
    // done/completion selector alone never proves idle, so an
    // unread busy state is null (unknown) and fails closed.
    busy: deepSeekScan ? deepSeekScan.busy
      : map.busy
      ? await boundedRead(() => hasActiveGeneration(page, map.busy), null)
      : null,
    composer,
    navigationFailure: navigationFailure ? String(navigationFailure).split(":")[0] : null,
    selectedModelId,
    catalogueHasModel: catalogue && modelId ? catalogue.has(modelId) : null
  }
}

// Respectful pacing between dispatches and after stalls: a floor
// between submit instants, and a bounded, growing quiet period
// after challenges/failures. This only ever DELAYS an explicit
// next dispatch; it never retries a submitted message by itself.
export const MIN_DISPATCH_GAP_MS = 2_000
export const MAX_STALL_QUIET_MS = 120_000
export function pacingDecision({
  now = Date.now(), lastDispatchAt = null, lastStallAt = null,
  consecutiveStalls = 0, minGapMs = MIN_DISPATCH_GAP_MS
} = {}) {
  // Clock skew / restored state can put the last instants in the
  // future; elapsed time is floored at zero so the wait is at most
  // the full gap/quiet period, never an unbounded future-derived
  // delay. Every input is sanitized and the result is hard-clamped.
  const at = Number.isFinite(now) ? now : Date.now()
  const gapMs = Number.isFinite(minGapMs)
    ? Math.min(MAX_STALL_QUIET_MS, Math.max(0, minGapMs)) : MIN_DISPATCH_GAP_MS
  let waitMs = 0
  let reason = "ready"
  if (Number.isFinite(lastDispatchAt)) {
    const elapsed = Math.max(0, at - lastDispatchAt)
    if (elapsed < gapMs) {
      waitMs = Math.max(waitMs, gapMs - elapsed)
      reason = "dispatch-gap"
    }
  }
  // The stall counter is a count, not a measurement: fractional,
  // negative or non-numeric restored values prove no stall streak
  // and invent no quiet period (the dispatch gap still applies).
  const stalls = Number.isInteger(consecutiveStalls) && consecutiveStalls > 0
    ? consecutiveStalls : 0
  if (Number.isFinite(lastStallAt) && stalls > 0) {
    const quietMs = Math.min(MAX_STALL_QUIET_MS, 5_000 * 2 ** Math.min(stalls - 1, 5))
    const elapsed = Math.max(0, at - lastStallAt)
    if (elapsed < quietMs) {
      const stallWait = quietMs - elapsed
      if (stallWait > waitMs) { waitMs = stallWait; reason = "stall-quiet-period" }
    }
  }
  const boundedWaitMs = Math.min(MAX_STALL_QUIET_MS, Math.max(0, Math.ceil(waitMs)))
  return {
    waitMs: boundedWaitMs,
    reason,
    // Backoff only delays an explicit next dispatch (e.g. after a
    // 429 coded stop); it never retries anything by itself.
    action: boundedWaitMs > 0 ? "wait" : "ready",
    automaticRetry: false
  }
}
