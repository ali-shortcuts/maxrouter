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
import { hasVisibleChallenge, hasActiveGeneration, composerDraftMatchesExpected, usableVisible, hasGemmaGuestQuotaGate } from "./ui.mjs"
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

  if (obs.navigationFailure === null) pass("navigation")
  else if (obs.navigationFailure === undefined) skip("navigation")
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

  const loginState = LOGIN_STATES.has(obs.loginState) ? obs.loginState : "unknown"
  if (loginState === "expired") fail("login", "BROWSER_SESSION_EXPIRED")
  else if (loginState === "login-required") fail("login", "BROWSER_LOGIN_REQUIRED")
  else if (loginState === "guest" && auth === "required") fail("login", "BROWSER_LOGIN_REQUIRED")
  // Unknown login can never satisfy a required-auth expectation,
  // with or without requireKnownLogin (that flag additionally makes
  // unknown fail closed for guest-ok sites). The only production
  // caller (runtime turnPreflight) is guest-ok; Arena-style required
  // auth must prove authenticated, not merely not-proven-guest.
  else if (loginState === "unknown" && (requireKnownLogin || auth === "required"))
    fail("login", "BROWSER_PREFLIGHT_UNKNOWN")
  else if (loginState === "unknown") check("login", "unknown")
  else pass("login")

  if (modelId !== undefined && modelId !== null) {
    if (obs.catalogueHasModel === true) pass("model-available")
    else if (obs.catalogueHasModel === false) fail("model-available", "BROWSER_MODEL_UNAVAILABLE")
    else if (requireSelectedModel) fail("model-available", "BROWSER_PREFLIGHT_UNKNOWN")
    else check("model-available", "unknown")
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
  const mapMissing = obs.mappingReady === false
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
  const primary = challengeWaiting
    ? checks.find((entry) => entry.name === "challenge") ?? firstFailure
    : firstFailure
  const code = primary ? primary.code : null
  return {
    ok: !firstFailure,
    code,
    guidance: code ? PREFLIGHT_GUIDANCE[code] ?? null : null,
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
        || code === "BROWSER_PREFLIGHT_OFF_SITE" ? "manual-relogin"
      : "stop",
    automaticRetry: false,
    loginState,
    checks
  }
}

export function preflightError(verdict) {
  // Closed code set even for a hand-built verdict: an arbitrary code
  // or guidance string is never echoed into the thrown diagnostic.
  const code = PREFLIGHT_CODES.includes(verdict?.code)
    ? verdict.code : "BROWSER_PREFLIGHT_UNKNOWN"
  const error = new Error(`${code}: ${PREFLIGHT_GUIDANCE[code]}`)
  Object.defineProperties(error, {
    preflight: { value: verdict, configurable: true },
    resumable: { value: true, configurable: true },
    automaticRetry: { value: false, configurable: true },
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
  try {
    observation = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("preflight probe bound expired")), boundMs)
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
      const onAbort = () => {
        clearTimeout(timer)
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      }
      signal?.addEventListener?.("abort", onAbort, { once: true })
      // Abandoned probe promises keep handlers: a late settle after
      // the bound/abort is never an unhandled rejection.
      Promise.resolve().then(probe).then(
        (value) => { clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort); resolve(value) },
        (error) => { clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort); reject(error) })
    })
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    return assessPreflight({}, expectation)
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
export async function pageObservation(page, site, selectors, {
  selectedModelId = null, catalogue = null, modelId = null, loginState = null,
  expectedDrafts = []
} = {}) {
  if (!page || page.isClosed?.())
    return { tabOpen: false, onSite: false, mappingReady: false, challenge: null,
      loginState: "unknown", busy: null, composer: {}, navigationFailure: null,
      selectedModelId: null, catalogueHasModel: null }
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
    deepSeekScan = await observeDeepSeekSurface(page).catch(() => null)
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
  return {
    tabOpen: true,
    onSite,
    mappingReady,
    challenge: deepSeekScan ? deepSeekScan.challenge
      : await hasVisibleChallenge(page).catch(() => null),
    // Functional session proof only: on-site with an editable
    // composer means the session can chat (guest or authenticated);
    // off-site, or a uniquely resolved but locked composer, reads
    // as login-required. A missing/ambiguous composer is a layout
    // fact, not login proof, so it stays unknown and the precise
    // composer-not-ready check names it. A site-specific probe may
    // pass a sharper loginState (including "expired") when its
    // reviewed map can prove one.
    // Gemma guest-quota banner is a login gate even though the
    // composer stays editable: preflight must name it before the
    // first dispatch instead of letting the turn burn the bound.
    loginState: loginState ?? (!onSite
      || deepSeekScan?.loginWall === true
      || deepSeekScan?.errorKind === "login"
      || deepSeekScan?.errorKind === "verification"
      || (composer.count === 1 && composer.editable === false)
      || await hasGemmaGuestQuotaGate(page, site, map)
      ? "login-required" : "unknown"),
    busy: deepSeekScan ? deepSeekScan.busy
      : map.busy
      ? await hasActiveGeneration(page, map.busy).catch(() => null)
      : map.done ? false : null,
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
