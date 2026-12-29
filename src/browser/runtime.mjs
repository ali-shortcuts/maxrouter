import { setTimeout as delay } from "node:timers/promises"
import { siteById, selectorMap, requireChatMapping, requireSiteChatMapping, missingChatControls, manualGoogleStatus, isSitePage, failClosedSiteDetail, failClosedSiteError, SITE_SURFACES } from "./sites.mjs"
import { navigateSite, navigationFailureCode, navigationFailureMessage, recordedNavigationFailure, clearRecordedNavigationFailure } from "./navigation.mjs"
import { probeClearanceState, waitForHumanClearance, clearanceInstructions } from "./human-clearance.mjs"
import { newProfileId, profilePath, validProfileId, removeProfile, readPreservedMappingProfile, rememberPreservedMappingProfile } from "./profiles.mjs"
import { assertReady, freshChat, waitForIdle, discoverModels, selectModel, sendChat, transcriptOf, assertAnswerHistory, observeAuthenticatedSession, describeSessionObservation, attachLayoutDiagnostics, attachSnifferDiagnostics, inspectTurnState, captchaError, hasVisibleChallenge, waitChallengeClear } from "./ui.mjs"
import { confirmationPage } from "./confirmation.mjs"
import { discoverDeepSeekModels, selectDeepSeekMode, freshDeepSeekChat, assertDeepSeekReady, assertDeepSeekAnswerHistory, inspectDeepSeekTurnState, sendDeepSeekChat } from "./deepseek-driver.mjs"
import { cookieMonitorCounts, createSiteCookieImporter, parseSiteCookies } from "./cookies.mjs"
import { ConversationPool, messageKeys, validConversationKey, digest, appendAnswerHash, invalidConversationError } from "./conversations.mjs"
import { conversationConflict } from "./hardening.mjs"
import { normalizeToolRequest, toolCallInstructionsFor, classifySiteToolResponse, toolCallRepairPrompt, MAX_TOOL_CALL_REPAIRS, toolResultPrompt, toolResultDelivery, hostAssistantMessage, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "./tool-calls.mjs"
import { createModelIdentity, classifyModelId, legacyModelId, matchesLegacyModelId, modelScopeKey } from "./model-identity.mjs"
import { accountBudget, assessExactContinuation, planCompaction, compactionError, MAX_SUMMARY_BYTES } from "./compaction.mjs"
import { chunkToolResult, parseToolResultChunkAck, toolResultChunkAckLine } from "./tool-result-chunking.mjs"
import { createAgentGuardState, snapshotGuardState, observeAnswer, observeToolCall, observeToolResult } from "./agent-guards.mjs"
import { CheckpointStore, checkpointError, verifyResume, requiresReconciliation, isInternalResumeEvidence, historyHashOf, profileHashOf, internalPhaseFrom, INTERNAL_RESUME_KINDS } from "./checkpoint.mjs"
import { runPreflight, pageObservation, pacingDecision, preflightError } from "./preflight.mjs"
import { pauseForChallenge, pauseForRelogin, reconcileAfterStall, applyOwnerChoice, stallError } from "./stall.mjs"
import { routeArenaRequest } from "./arena-routing.mjs"
import { arenaExplicitSectionChoice, applyArenaSectionSwitch } from "./arena-switch-wiring.mjs"
import { createArenaProductionSwitcher, applyArenaLifecycleGate, evaluateArenaTurnLifecycle, guardArenaDispatch, arenaDispatchRefusal } from "./arena-production.mjs"
import { ArenaSectionSwitcher } from "./arena-switcher.mjs"
import { ArenaSwitchStore } from "./arena-switch-store.mjs"
import { createArenaCandidateDriver, ARENA_CANDIDATE_SECTIONS, ARENA_CANDIDATE_STATUS } from "./arena-driver.mjs"
import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { configDir, legacyConfigDir, previousConfigDir } from "./config.mjs"
import { readBoundedLocalText } from "./local-text.mjs"

import { validateOptions, effectiveBrowser } from "./options.mjs"
import { launchIsolatedBrowser } from "./cdp-launch.mjs"
import { planOpenSiteWindow, planIdleCleanup, liveBlockers, normalizeBudget, HARD_MAX_TABS_PER_SITE, HARD_MAX_TOTAL_TABS } from "./one-browser.mjs"
import { appendDiagnosticsLog, bugErrorClass } from "./diagnostics.mjs"
import { createHostTurnDeadline, queueTimeoutError, resolveQueueWaitMs,
  reconcileStableMs, busyStuckStableMs, RECONCILE_MIN_READS }
  from "./turn-deadline.mjs"
export { createHostTurnDeadline } from "./turn-deadline.mjs"
import { arenaCandidateBugRecord, bugMonitorEnabled, createTurnEventRecorder, currentBugFlowKey, newBugFlowKey, recordBugEvent, recordBugOperation, sanitizedBugRecord, validBugFlowKey, withBugFlow } from "./bug-monitor.mjs"
export { validateOptions } from "./options.mjs"

// Precise launch-failure classification (live proof 2026-12-21): a
// generic "could not start" hid three distinct, fixable causes —
// a too-long TMPDIR/profile path (Chromium SingletonSocket limit),
// no graphical display for the headed window, and a profile still
// locked by an orphaned browser. Classify from the launch error
// text internally; never surface the raw error (it can contain
// local paths).
export function launchFailureDetail(error) {
  const text = String(error?.message || error || "")
  if (/executable (?:doesn'?t|does not) exist|spawn .*ENOENT|ENOENT.*spawn|no such file or directory/i.test(text))
    return "Exact cause: the configured Chrome/Edge executable was not found on this machine. Install Google Chrome or Microsoft Edge, or remove the executablePath/channel override in browser.json, then try Connect once more; the profile and its sign-in are preserved."
  if (/socket path too long/i.test(text))
    return "Exact cause: the temporary/profile path is too long for the browser singleton socket. Set TMPDIR to a short path (for example /tmp) and keep the MaxRouter profile path short, then try Connect once more."
  if (/headed browser without|missing x server|no display|display.*not set|cannot open display/i.test(text))
    return "Exact cause: no graphical display is available to the host process, and MaxRouter opens a visible browser window. Run the host inside your desktop session (or provide DISPLAY/WAYLAND_DISPLAY to it); remote/headless login is not supported."
  if (/singleton|profile.*in use|already running|process_singleton/i.test(text))
    return "Exact cause: this site's isolated profile is still locked by another browser process. Close that MaxRouter browser window (check for an orphaned Chrome/Edge process for this profile), then try Connect once more; the profile and its sign-in are preserved."
  if (/sandbox|zygote|user namespace/i.test(text))
    return "Exact cause: the browser sandbox could not start. On Linux run the host as a normal non-root user with user namespaces enabled; MaxRouter never disables the sandbox."
  return null
}

export const MAX_PROFILE_QUEUE = 32
export const MAX_RUNTIME_QUEUE = 64
// Keyless fresh-start probes (host model tests) run on bounded parallel
// tabs in the same isolated context, matching the host's own probe
// parallelism (Magpie semaphore 4). Serializing them on the one
// connected tab meant slow generation burned queued probes' host
// timeouts before dispatch: filled-but-never-sent drafts and round-2
// zero dispatch (owner v0.1.5). Keyed/agent/continuation turns stay
// serial on their conversation tab, preserving memory continuity.
export const MAX_PARALLEL_PROBES = 4
// After the recorded anchor closes, a completed warm probe can appear
// busy for the short interval in which its originating operation clears
// diagnostics/drafts and releases its entry. Wait boundedly for that
// cleanup; never promote or reuse the page while it is busy.
const CONNECTED_PAGE_RECOVERY_WAIT_MS = 5_000
const CONNECTED_PAGE_RECOVERY_POLL_MS = 25
// Gentle dispatch (owner v0.1.6): four tabs dispatching in the same
// instant looks bot-like and Duck.ai answered with a CAPTCHA mid-burst.
// Probe SUBMIT instants are staggered at least this far apart, and a
// challenge seen on any probe tab pauses new dispatches site-wide
// until the human clears it. Timing balance: 6 models, host per-probe
// timeout ~60 s, slow generation ~20 s — dispatches at 0/2/4/6 s,
// completions ~20-26 s, last two dispatch ~22/24 s and finish
// ~44 s, inside the host bound. Capping tabs at 3 instead would push
// the last completion to the 60 s edge under slow generation, so the
// stagger (not a lower cap) carries the gentleness.
export const PROBE_STAGGER_MS = 2000
// Human CAPTCHA window: how long a probe pauses (pre-submit) or keeps
// observing (post-submit) while the owner solves the site's bot check
// in the open plugin browser. Five minutes covers noticing the
// window, solving, and generation landing; expiry fails precise
// BROWSER_CAPTCHA_REQUIRED. Never solved or bypassed automatically.
export const CAPTCHA_WAIT_MS = 300_000
// Errors already recorded as a 403/429 pacing stall (inner and
// outer turn catches both see the same error; a frozen error cannot
// carry the pacingRecorded tag, so identity dedupes it here).
const hardStopRecorded = new WeakSet()
// C24: frozen errors cannot carry diagnosticsRecorded; identity set.
const diagnosticsRecordedErrors = new WeakSet()
// Gemma can expose its controls before the page's chat handlers are
// hydrated. Its reviewed guest flow needs an approximately 10 s settle
// after a fresh navigation; Playwright's action timeout is only a bound,
// not a delay. Keep this wait local to fresh Gemma model-test tabs.
export const GEMMA_HYDRATION_SETTLE_MS = 10_000
// Catalogue cache TTL for the chat path: long enough to keep probe
// rounds fast, short enough to bound staleness. models()/refresh
// always rediscover live; an expired entry is never served for
// dispatch, and expired + rediscovery failure is a coded error.
export const CATALOGUE_TTL_MS = 10 * 60_000
// Catalogue cache row cap (G3), matching the discovery completeness
// bound (model-identity MAX_CATALOGUE_ROWS): the cache layer refuses
// an over-cap catalogue whole instead of enriching/caching it, and
// never truncates one into a silently incomplete model list.
export const MAX_CATALOGUE_CACHE_ROWS = 2000
// Chunked tool-result resend bound: missing-parts rounds per delivery.
export const MAX_CHUNK_RESEND_ROUNDS = 2
const UNTESTED_FLAGS = Object.freeze({
  level: -1, listed: false, selectable: false, answers: false, continues: false,
  toolMarker: false, codingLoop: false, toolCallClaim: false,
  codingAgentClaim: false, repairAssisted: false, expiresAt: null
})

// The host oauth credential carries only a local browser-profile
// reference; it does not expire. An epoch expiry reads as expired in
// host oauth semantics: a host that caches the loader within a round
// but revalidates the stored credential between rounds/turns drops it
// as invalid (owner v0.1.9: round 1 reached 2 models, round 2 zero
// dispatch, dsh agent turn "API key is invalid" AUTH). Far-future
// expiry keeps the profile reference valid across rounds and turns;
// reconnecting replaces it explicitly.
export function credentialExpires() { return Date.now() + 10 * 365 * 24 * 3600 * 1000 }

// Fresh-start probe signal that ignores a host per-probe TIMEOUT abort
// (dispatch-after-timeout, owner v0.1.5) while still honouring a user
// cancel. Applied to the whole probe preparation, not only after
// fill: a timeout landing while the probe was queued for a lane slot
// or still navigating/selecting dropped it before dispatch, so later
// model-test rounds sent nothing to the site at all (owner v0.1.11
// rounds 4-5) while filled probes dispatched. One rule for every
// stage: timeout never drops a fresh-start probe; cancel always does.
export function timeoutIgnoringSignal(signal) {
  if (!signal) return signal
  const controller = new AbortController()
  const forward = () => { if (signal.reason?.name !== "TimeoutError") controller.abort(signal.reason) }
  if (signal.aborted) forward()
  else signal.addEventListener("abort", forward, { once: true })
  return controller.signal
}

// Internal protocol answers (chunk acknowledgement / missing-parts
// lines) are never a host final answer. Exact-line match only: a
// model quoting the marker inside prose is ordinary text. Only the
// MAXROUTER spelling is internal; the pre-rename spelling no longer
// parses (legacy purge).
const INTERNAL_PROTOCOL_LINE =
  /^\[\[MAXROUTER_TOOL_RESULT_(?:ACK|MISSING)\]\] delivery=[0-9a-f]{16}(?: part=\d+\/\d+ bytes=\d+-\d+ check=[0-9a-f]{12}| parts=\d+(?:,\d+)*)$/
export function internalProtocolText(text) {
  return typeof text === "string" && INTERNAL_PROTOCOL_LINE.test(text.trim())
}
const sameKeys = (a, b) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((key, index) => key === b[index])

// H75-7: chatTurn results cross host faces (provider sanitizes,
// harness forwards). The raw guard decision carries a repair
// prompt, call hash and free-text notes; only the coded shape may
// leave the runtime in a result. The entry keeps the raw decision
// internally for refusal handling. Malformed decisions drop whole.
const GUARD_RESULT_ACTIONS = new Set(["allow", "accept", "repair",
  "stop", "warn"])
const GUARD_RESULT_KINDS = new Set(["tool-call", "text",
  "tool-result", "tool-call-candidate"])
export function codedGuardDecision(decision) {
  if (!decision || typeof decision !== "object"
      || Array.isArray(decision)
      || !GUARD_RESULT_ACTIONS.has(decision.action)
      || !GUARD_RESULT_KINDS.has(decision.kind)) return null
  const boundedInt = (value) => Number.isInteger(value)
    && value >= 0 && value <= 100_000 ? value : undefined
  const notes = (raw) => (Array.isArray(raw) ? raw : [])
    .filter((note) => note && typeof note === "object"
      && typeof note.code === "string"
      && /^[A-Z][A-Z0-9_]{2,63}$/.test(note.code)
      && typeof note.keyword === "string"
      && /^\$?[A-Za-z][A-Za-z0-9]{0,63}$/.test(note.keyword)
      && typeof note.path === "string" && note.path.length <= 256
      && /^\$(?:\.[A-Za-z0-9_-]{1,64}|\.\[redacted\]|\[\d{1,6}\])*$/
        .test(note.path))
    .slice(0, 20)
    .map((note) => ({ code: note.code, keyword: note.keyword,
      path: note.path,
      ...(typeof note.coveredByDeepValidator === "boolean"
        ? { coveredByDeepValidator: note.coveredByDeepValidator }
        : {}) }))
  return {
    action: decision.action, kind: decision.kind,
    reason: typeof decision.reason === "string"
      && /^[a-z][a-z0-9-]{0,63}$/.test(decision.reason)
      ? decision.reason : null,
    code: typeof decision.code === "string"
      && /^[A-Z][A-Z0-9_]{2,63}$/.test(decision.code)
      ? decision.code : null,
    ...(typeof decision.toolName === "string"
      && /^[A-Za-z0-9_-]{1,64}$/.test(decision.toolName)
      ? { toolName: decision.toolName } : {}),
    ...(typeof decision.acceptedAsDone === "boolean"
      ? { acceptedAsDone: decision.acceptedAsDone
          && decision.action === "accept"
          && decision.kind === "text" && !decision.code } : {}),
    ...(boundedInt(decision.repeats) !== undefined
      ? { repeats: boundedInt(decision.repeats) } : {}),
    ...(boundedInt(decision.period) !== undefined
      ? { period: boundedInt(decision.period) } : {}),
    ...(boundedInt(decision.toolSteps) !== undefined
      ? { toolSteps: boundedInt(decision.toolSteps) } : {}),
    ...(boundedInt(decision.attempt) !== undefined
      ? { attempt: boundedInt(decision.attempt) } : {}),
    ...(notes(decision.issues).length
      ? { issues: notes(decision.issues) } : {}),
    escalations: notes(decision.escalations)
  }
}
export function codedGuardEscalations(decision, escalations) {
  const coded = codedGuardDecision(decision)
  if (coded) return coded.escalations
  return codedGuardDecision({ action: "accept", kind: "text",
    escalations })?.escalations ?? []
}

// Account-bound credential: the refresh marker names the account
// (`browser:<site>:account:<accountId>`) and access is that
// account's isolated profile reference. It serves ONLY that
// account's entry: presented to the legacy site entry or another
// account it is a login failure, never a reroute. A legacy
// credential (`browser:<site>`, the migrated Account 1 form) serves
// a bound entry only when its profile is exactly that account's
// profile (checked by the caller against the registry binding).
export function accountCredentialRefresh(siteId, accountId) {
  return `browser:${siteId}:account:${accountId}`
}
export function profileOf(auth, siteId, accountId = null) {
  if (auth?.type !== "oauth" || !validProfileId(auth.access)) return null
  if (auth.refresh === `browser:${siteId}`)
    return auth.accountId === undefined ? auth.access : null
  // Some hosts drop the refresh field when storing the credential;
  // the profile directory is per-site, so an absent refresh on the
  // unbound entry still names only this site's profile. A present
  // but mismatched refresh (below) stays a login failure, and bound
  // account entries still require their exact refresh form.
  if ((auth.refresh === undefined || auth.refresh === null)
    && accountId === null && auth.accountId === undefined)
    return auth.access
  const prefix = `browser:${siteId}:account:`
  if (typeof auth.refresh === "string" && auth.refresh.startsWith(prefix)) {
    const named = auth.refresh.slice(prefix.length)
    if (!validProfileId(named) || accountId !== named) return null
    if (auth.accountId !== undefined && auth.accountId !== named) return null
    return auth.access
  }
  return null
}
/**
 * Strict validation of an optional bound-account authorize target:
 * exactly {accountId, profileId}, both stable UUIDs, distinct (the
 * credential must never confuse the account with its profile).
 * Returns a frozen copy, or null for the legacy unbound flow.
 */
export function validateBoundAccount(bound) {
  if (bound === undefined || bound === null) return null
  if (!bound || typeof bound !== "object" || Array.isArray(bound)
    || Object.keys(bound).length !== 2
    || !Object.hasOwn(bound, "accountId") || !Object.hasOwn(bound, "profileId")
    || !validProfileId(bound.accountId) || !validProfileId(bound.profileId)
    || bound.accountId === bound.profileId)
    throw new Error("BROWSER_ACCOUNT_INVALID: bound authorize needs exactly the account ID and its isolated profile reference")
  return Object.freeze({ accountId: bound.accountId, profileId: bound.profileId })
}

// Precise terminal site refusal already proven by sendChat: repeated
// chat-POST HTTP refusal (Duck.ai 418 shape: diagnosis/httpStatus) or
// a post-submit quota gate (quotaGate/guestQuotaGate). It is terminal
// evidence, not an uncertain outcome: reconciliation may still prove
// a landed answer, but it must never mask this error as
// BROWSER_TURN_UNCERTAIN or a generic site error, never redispatch it
// on draft evidence (the site may restore the refused draft), and
// never lose its metadata to the bug monitor/doctor. A pre-submit
// quota gate (notDispatched) is not a submitted refusal.
export function preciseSiteRefusal(error) {
  if (!error || error.notDispatched) return false
  if (String(error.message || "").split(":", 1)[0] !== "BROWSER_SITE_ERROR")
    return false
  return error.diagnosis === "site-http-refusal"
    || (Number.isInteger(error.httpStatus)
      && error.httpStatus >= 400 && error.httpStatus <= 599)
    || error.quotaGate === "guest" || error.quotaGate === "limit"
    || error.guestQuotaGate === true
}
function stampPreciseRefusal(error) {
  if (error instanceof Error && Object.isExtensible(error))
    Object.defineProperties(error, {
      dispatchAttempted: { value: true, configurable: true },
      automaticRetry: { value: false, configurable: true }
    })
  return error
}
// Dispatch-truth correction (bug-hunt Z1): a later internal send
// (repair/chunk) can fail before its own dispatch and arrive stamped
// notDispatched, but an earlier send in the same host turn already
// reached the website and landed. Forwarding notDispatched /
// dispatchAttempted:false for the whole turn launders that truth: a
// host reading "never sent" resends a turn the site already received
// (duplicate dispatch). Once a prior send is proven, the error must
// read dispatchAttempted:true with automaticRetry:false and a
// do-not-resend next step; the exact innerStage is preserved and
// resumable/checkpoint stamps are left untouched. Truly-never-sent
// turns (no prior send) keep their notDispatched stamp unchanged.
const PRIOR_DISPATCH_NEXT_STEP = "an earlier send in this turn already "
  + "reached the website; inspect the website tab to see where the "
  + "turn stands and do not resend this turn"
function stampPriorDispatchTruth(error, dispatchCount = null) {
  // Preserve the per-item proof separately: the current internal
  // send may be proven never dispatched (preflight/challenge before
  // the click) even though an earlier send landed. Whole-turn
  // notDispatched must still read false above, but checkpoint
  // normalization needs the item proof, or a dispatch-pending stamp
  // for a never-sent repair item strands the checkpoint.
  const itemNotDispatched = error?.notDispatched === true
    || error?.itemNotDispatched === true
  if (error instanceof Error && Object.isExtensible(error))
    Object.defineProperties(error, {
      notDispatched: { value: false, configurable: true },
      ...(itemNotDispatched
        ? { itemNotDispatched: { value: true, configurable: true } }
        : {}),
      dispatchAttempted: { value: true, configurable: true },
      automaticRetry: { value: false, configurable: true },
      ...(Number.isInteger(dispatchCount) && dispatchCount > 0
        ? { dispatchCount: { value: dispatchCount, configurable: true } }
        : {}),
      nextStep: { value: PRIOR_DISPATCH_NEXT_STEP, configurable: true }
    })
  return error
}
// Memory-only stash so an identical host retry reconciling in this
// process re-surfaces the same precise refusal instead of a generic
// uncertain/site error. Generated message + closed metadata only;
// never persisted (checkpoints stay hash-only), never applied to a
// different transcript.
function stashPreciseRefusal(entry, keys, error) {
  if (!entry || !preciseSiteRefusal(error)) return
  entry.lastPreciseRefusal = Object.freeze({
    keys: [...keys], message: String(error.message),
    httpStatus: Number.isInteger(error.httpStatus) ? error.httpStatus : null,
    diagnosis: typeof error.diagnosis === "string" ? error.diagnosis : null,
    quotaGate: ["guest", "limit"].includes(error.quotaGate) ? error.quotaGate : null,
    guestQuotaGate: error.guestQuotaGate === true,
    innerStage: typeof error.innerStage === "string" ? error.innerStage : null
  })
}
function stashedPreciseRefusal(entry, keys) {
  const stash = entry?.lastPreciseRefusal
  if (!stash || !sameKeys(stash.keys, keys)) return null
  const error = new Error(stash.message)
  Object.defineProperties(error, {
    ...(stash.httpStatus !== null
      ? { httpStatus: { value: stash.httpStatus, configurable: true } } : {}),
    ...(stash.diagnosis
      ? { diagnosis: { value: stash.diagnosis, configurable: true } } : {}),
    ...(stash.quotaGate
      ? { quotaGate: { value: stash.quotaGate, configurable: true } } : {}),
    ...(stash.guestQuotaGate
      ? { guestQuotaGate: { value: true, configurable: true } } : {}),
    ...(stash.innerStage
      ? { innerStage: { value: stash.innerStage, configurable: true } } : {})
  })
  return stampPreciseRefusal(error)
}
// Dispatch-bound site refusal (rate-limit alert shape): sendChat
// proved the banner appeared after the single submit beside the
// stamped, cleared composer with no answer growth, so the refusal
// is bound to this exact turn even when the page carries no prompt
// echo, user bubble or prior history to bind it later. Unlike a
// precise HTTP/quota refusal, this is not a do-not-redispatch
// verdict for a later deliberate round: reconciliation resolves
// the turn site-refused (clearing the uncertain guard) and the
// next explicit round dispatches fresh. Memory-only, exact
// transcript only, cleared by the next submit on the entry.
function stashBoundSiteRefusal(entry, keys, error) {
  if (!entry || error?.siteRefusalBound !== true) return
  if (String(error.message || "").split(":", 1)[0] !== "BROWSER_SITE_ERROR")
    return
  entry.boundSiteRefusal = Object.freeze({ keys: [...keys] })
}
function boundSiteRefusal(entry, keys) {
  const stash = entry?.boundSiteRefusal
  return Boolean(stash && sameKeys(stash.keys, keys))
}


// Browser UI is the only upstream transport. Explicit cookie import only seeds
// that isolated browser; it never creates an HTTP request client or exports tokens.
//
// Coordination state is shared per site across every BrowserRuntime
// instance in this process. A host may instantiate the plugin again per
// request or per model test; with per-instance queues those instances
// drove the one connected tab concurrently (picker open/dismiss races
// failed most probes instantly with BROWSER_CATALOGUE_UNAVAILABLE while
// one reached the website — owner report 2026-12-14). Shared queues,
// contexts, catalogues, connected pages and conversation pools make
// concurrent calls from any instance wait for the single connection
// establishment and then proceed sequentially on the one tab. The last
// instance to dispose closes the shared browsers.
const sharedBySite = new Map()
// Instances that have owned a started Connect flow: their
// runtime.authorization reads null after release, exactly as the
// former per-instance field did, while an instance that never
// owned a flow reads undefined when none is pending.
const authorizationOwners = new WeakSet()
function sharedState(siteId) {
  if (!sharedBySite.has(siteId)) {
    sharedBySite.set(siteId, {
      contexts: new Map(), starting: new Map(), queues: new Map(), queueDepths: new Map(), serialQueues: new Map(),
      cataloguePages: new Map(), catalogues: new Map(), pools: new Map(),
      discoveryInFlight: new Map(), lastDiscoveryErrorByProfile: new Map(),
      connectedPages: new Map(), closedContexts: new Set(), probeLanes: new Map(), challengeGates: new Map(), reconcileChains: new Map(), stallTrackers: new Map(), draftResumePages: new WeakMap(), pendingSignInProfiles: new Set(), gateClosing: new Map(), closingPromises: new Map(), workLeases: new Map(), authorization: undefined, bugMonitorFlows: new WeakSet(), lastDiscoveryError: null, lastDiscoveryErrorProfile: null, refs: 0, reaper: null, checkpointStore: null, durableActivity: null, durableRefresh: null, durableRefreshStore: null, pendingOperations: 0, reconcileChainDepths: new Map()
    })
  }
  return sharedBySite.get(siteId)
}

// ---- One-browser window gate (lane B2 wiring of one-browser.mjs) ----
// Planner-gated context acquisition: at most one open profile per
// site (only the active account window; other account profiles stay
// closed on disk, cookies are never copied), at most
// DEFAULT_MAX_OPEN_SITE_WINDOWS site windows open at once with
// least-recently-used idle eviction or a precise refusal, account
// switch blocked by live work, and idle cleanup closing the idle
// site context. Decisions come from the pure planner; this layer
// only snapshots real runtime state and executes close/open. A
// gate-initiated close (switch/eviction/idle) never bricks the
// profile: it reopens on next use, unlike a user-closed connected
// tab. No shared profile, no WindowManager, no title rewriting.
const ONE_BROWSER_BUDGET = normalizeBudget()
// Bounds for the gate itself: queued planner operations and held
// profile work leases fail closed instead of accumulating without
// limit behind a hung close or a spamming host.
export const MAX_WINDOW_GATE_QUEUE = 32
export const MAX_PROFILE_WORK_LEASES = 64
const GATE_CLOSE_WAIT_MS = 15_000
const windowGate = { chain: Promise.resolve(), depth: 0, reservations: new Map(), lastUsed: new Map(), sequence: 0 }
const windowKey = (siteId, profile) => `${siteId}\0${profile}`
function touchWindow(siteId, profile) {
  windowGate.lastUsed.set(windowKey(siteId, profile),
    { at: Date.now(), sequence: ++windowGate.sequence })
}
function forgetWindow(siteId, profile) {
  windowGate.lastUsed.delete(windowKey(siteId, profile))
}
function gateSerial(operation, { queueTimeoutMs = null, deadline = null } = {}) {
  if (windowGate.depth >= MAX_WINDOW_GATE_QUEUE) {
    const error = new Error("BROWSER_SESSION_CAPACITY: too many site-window operations are already queued; nothing was dispatched; finish or close one, then retry")
    Object.defineProperties(error, {
      innerStage: { value: "queue-capacity", configurable: true },
      browserStage: { value: "window-gate", configurable: true },
      notDispatched: { value: true, configurable: true },
      dispatchAttempted: { value: false, configurable: true },
      nextStep: { value: "finish or close a queued site-window operation, then retry", configurable: true }
    })
    return Promise.reject(error)
  }
  windowGate.depth++
  const capMs = resolveQueueWaitMs({ queueTimeoutMs, deadline })
  let started = false, expired = false
  const run = windowGate.chain.then(() => {
    if (expired) throw queueTimeoutError("window-gate", capMs)
    started = true
    return operation()
  })
  windowGate.chain = run.catch(() => {})
  run.then(() => { windowGate.depth-- }, () => { windowGate.depth-- })
  // Caller-visible queue cap: expiry while still queued rejects
  // precisely and the operation never starts later; once started,
  // the operation's own bounds govern (never cancelled mid-flight).
  let timer = null
  const queueCap = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (!started) { expired = true; reject(queueTimeoutError("window-gate", capMs)) }
    }, capMs)
    // Awaited bound: keep the timer ref'd. An unref'd bound lets the
    // event loop drain while this promise is still unsettled.
  })
  return Promise.race([run, queueCap])
    .finally(() => clearTimeout(timer))
}
// ---- Per-profile serial queue (cycle 41 H40-1) ----
// Explicit FIFO, not a promise chain: a waiter that expires or is
// aborted while queued is REMOVED from the list and its capacity
// slot freed at once. The old chain kept dead waiters in the queue
// depth until every predecessor settled, so new work failed
// BROWSER_SESSION_CAPACITY behind only-expired work; merely
// decrementing the depth on expiry would instead let dead chain
// nodes accumulate without bound behind a hung predecessor.
// shared.queues still holds the latest waiter's promise as the
// profile tail (busy checks, drain waits); it is cleared only when
// the queue fully drains and the tail is still ours. A tail found
// with no queue state (maintenance queued outside this mechanism)
// is awaited before the first waiter runs. The idle reaper's pool
// sweep enqueues here too, so sweep and serial work stay mutually
// exclusive in FIFO order; a queued/running sweep coalesces the
// next interval's sweep instead of accumulating behind stuck work.
function serialQueueState(shared, profile) {
  shared.serialQueues ??= new Map()
  let state = shared.serialQueues.get(profile)
  if (!state) {
    const external = shared.queues.get(profile) || null
    state = { waiters: [], running: false, scheduled: false,
      external, tail: external, sweepQueued: false, sweepPromise: null }
    shared.serialQueues.set(profile, state)
  }
  return state
}
function finishSerialWaiter(waiter) {
  if (waiter.finished) return
  waiter.finished = true
  waiter.finish?.()
}
function scheduleSerialPump(shared, profile, state) {
  if (state.running || state.scheduled) return
  state.scheduled = true
  queueMicrotask(() => {
    state.scheduled = false
    void pumpSerialQueue(shared, profile, state)
  })
}
async function pumpSerialQueue(shared, profile, state) {
  if (state.running) return
  state.running = true
  try {
    if (state.external) {
      const external = state.external
      state.external = null
      await external.catch(() => {})
    }
    while (state.waiters.length) {
      const waiter = state.waiters.shift()
      waiter.started = true
      try { waiter.resolve(await waiter.execute()) }
      catch (error) { waiter.reject(error) }
      finally { finishSerialWaiter(waiter) }
    }
  } finally {
    state.running = false
    if (!state.waiters.length) {
      if (shared.serialQueues?.get(profile) === state)
        shared.serialQueues.delete(profile)
      if (state.tail && shared.queues.get(profile) === state.tail)
        shared.queues.delete(profile)
    } else scheduleSerialPump(shared, profile, state)
  }
}
function enqueueSerialWaiter(shared, profile, waiter) {
  const state = serialQueueState(shared, profile)
  waiter.state = state
  waiter.started = false
  waiter.finished = false
  waiter.promise = new Promise((resolve, reject) => {
    waiter.resolve = resolve
    waiter.reject = reject
  })
  state.waiters.push(waiter)
  state.tail = waiter.promise
  shared.queues.set(profile, waiter.promise)
  scheduleSerialPump(shared, profile, state)
  return waiter
}
// Remove a not-yet-started waiter (queue expiry / abort): it never
// runs, its slot frees immediately, FIFO order of the rest holds.
function removeSerialWaiter(waiter, error) {
  const state = waiter.state
  if (!state || waiter.started || waiter.finished) return false
  const index = state.waiters.indexOf(waiter)
  if (index < 0) return false
  state.waiters.splice(index, 1)
  waiter.reject(error)
  finishSerialWaiter(waiter)
  return true
}
function enqueueSerialMaintenance(shared, profile, operation) {
  const state = serialQueueState(shared, profile)
  if (state.sweepQueued) return state.sweepPromise
  state.sweepQueued = true
  const waiter = { execute: operation,
    finish: () => { state.sweepQueued = false; state.sweepPromise = null } }
  enqueueSerialWaiter(shared, profile, waiter)
  state.sweepPromise = waiter.promise
  return waiter.promise
}
// Wait (boundedly) for a planner-initiated close of this profile to
// settle. New work must never be handed the dying context: it waits
// for the close, then reacquires through the planner, which blocks
// precisely if a switch target is live or reopens the profile after
// an idle/eviction close.
async function waitForGateClose(shared, profile) {
  const closing = shared.closingPromises.get(profile)
  if (!closing) return
  let timer
  try {
    await Promise.race([closing.promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(
        "ONE_BROWSER_WINDOW_CLOSE_FAILED: the site window is still closing; nothing was opened in its place — close it manually, then retry")),
        GATE_CLOSE_WAIT_MS)
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
    })])
  } finally { clearTimeout(timer) }
}
// Durable-activity merge (L1): a checkpoint that survives a restart
// (paused for challenge/login/terms, awaiting a tool result, or
// dispatched-uncertain) is live work for its profile even when this
// process holds no in-memory tracker for it. Without the merge the
// window gate was blind to it: an account switch, LRU eviction or
// idle close could close the very window a paused/uncertain turn
// must resume or reconcile in. The merge is OR-only (durable state
// can add blockers, never clear in-memory ones), matched by
// profile hash only, and refreshed from disk before every gate /
// reap decision. A corrupt or unreadable checkpoint cannot be
// attributed to a profile, so it counts as site-wide busy
// (fail-closed) instead of being ignored. Expired checkpoints stop
// blocking unless their turn still requires reconciliation;
// superseded parents never block over their successor.
function durableFlagsFor(entry) {
  if (entry.expired && !entry.requiresReconciliation) return null
  const flags = {
    awaitingTool: entry.phase === "awaiting-tool-result"
      || !!entry.hasPendingToolCall,
    uncertain: !!entry.requiresReconciliation,
    challenge: entry.phase === "paused-challenge",
    paused: ["paused-challenge", "paused-login", "paused-terms"]
      .includes(entry.phase)
  }
  return Object.values(flags).some(Boolean) ? flags : null
}
function refreshDurableActivity(siteId, shared, storeOverride = null) {
  if (storeOverride) shared.checkpointStore = storeOverride
  const requestedStore = storeOverride ?? shared.checkpointStore
  if (shared.durableRefresh) {
    // Coalesce only refreshes against the same store. A refresh
    // already in flight against a different store (a background
    // oneBrowserWindows/reaper refresh from another runtime whose
    // checkpoint root differs — fixture seams, or a disposed
    // runtime's store) must not answer this caller's gate decision:
    // its durable-activity snapshot describes the other store's
    // checkpoints and could block (or unblock) a profile switch
    // with another profile's uncertain work. Chain a fresh refresh
    // against the requested store instead.
    if (shared.durableRefreshStore === requestedStore)
      return shared.durableRefresh
    return shared.durableRefresh.catch(() => {})
      .then(() => refreshDurableActivity(siteId, shared, requestedStore))
  }
  const run = (async () => {
    let entries
    try {
      const store = requestedStore ?? new CheckpointStore()
      entries = await store.list(siteId)
    } catch {
      shared.durableActivity = { at: Date.now(), siteBusy: true,
        byProfileHash: new Map() }
      return
    }
    const superseded = new Set(entries
      .filter((entry) => !entry.corrupt && entry.parentCheckpointId)
      .map((entry) => entry.parentCheckpointId))
    const byProfileHash = new Map()
    let siteBusy = false
    for (const entry of entries) {
      if (entry.corrupt) { siteBusy = true; continue }
      if (superseded.has(entry.checkpointId)) continue
      const flags = durableFlagsFor(entry)
      if (!flags) continue
      const prior = byProfileHash.get(entry.profileHash) ?? {}
      for (const [flag, value] of Object.entries(flags))
        prior[flag] = prior[flag] || value
      byProfileHash.set(entry.profileHash, prior)
    }
    shared.durableActivity = { at: Date.now(), siteBusy, byProfileHash }
  })().finally(() => {
    if (shared.durableRefresh === run) {
      shared.durableRefresh = null
      shared.durableRefreshStore = null
    }
  })
  shared.durableRefresh = run
  shared.durableRefreshStore = requestedStore
  return run
}
async function refreshDurableActivityForOpenSites(ownSiteId, ownStore) {
  const jobs = []
  for (const [siteId, shared] of sharedBySite) {
    const open = shared.contexts.size > 0 || shared.starting.size > 0
      || windowGate.reservations.has(siteId)
    if (open || siteId === ownSiteId)
      jobs.push(refreshDurableActivity(siteId, shared,
        siteId === ownSiteId ? ownStore : null))
  }
  await Promise.all(jobs)
}
// A challenge gate whose pages are all closed is stale evidence
// from a crashed/closed window, not a live human challenge: it
// must not block switching, eviction, idle cleanup, Arena routing
// or error classification forever. Only a page still open proves a
// challenge is waiting; a page whose state cannot be read proves
// nothing and does not count.
function challengeGateLive(gate) {
  return [...(gate?.pages ?? [])]
    .some((page) => { try { return !page.isClosed() } catch { return false } })
}
// Live-work activity for one open profile, in planner flag shape.
// Sign-in pending counts as busy (the helper flow owns the window);
// the acquiring sign-in profile itself is exempt so its own
// acquisition is not blocked by its own pending state.
function profileActivity(siteId, shared, profile, exceptSignInProfile = null) {
  const pool = shared.pools.get(profile)
  const entries = pool ? [...pool.entries.values()] : []
  const lane = shared.probeLanes.get(profile)
  const paused = [...shared.stallTrackers.values()]
    .filter((tracker) => tracker.profile === profile && tracker.paused)
  // H40-10: a pending sign-in owns only its own profile window;
  // another profile of the same site is not busy because of it.
  const signInPending = shared.pendingSignInProfiles.has(profile)
    && profile !== exceptSignInProfile
  const challengeLive = challengeGateLive(shared.challengeGates.get(profile))
  const durable = shared.durableActivity
  const durableFlags = durable?.byProfileHash
    ?.get(profileHashOf(siteId, profile)) ?? {}
  return {
    busy: (shared.queueDepths.get(profile) || 0) > 0
      // Maintenance queued directly on the profile queue (the
      // reaper's pool sweep) has no queue depth; it still owns the
      // window until it settles.
      || shared.queues.has(profile)
      || (shared.workLeases.get(profile)?.size || 0) > 0
      || (lane?.active || 0) > 0
      || entries.some((entry) => entry.busy || entry.reservation)
      || shared.starting.has(profile)
      || shared.gateClosing.has(profile)
      || windowGate.reservations.get(siteId) === profile
      || signInPending
      || paused.some((tracker) => tracker.paused !== "challenge")
      || durable?.siteBusy === true,
    awaitingTool: entries.some((entry) => !!entry.awaitingToolCallId)
      || !!durableFlags.awaitingTool,
    uncertain: (pool?.uncertain.size || 0) > 0
      || !!durableFlags.uncertain,
    challenge: challengeLive
      || paused.some((tracker) => tracker.paused === "challenge")
      || !!durableFlags.challenge,
    paused: paused.length > 0 || !!durableFlags.paused,
    queued: (lane?.waiters.length || 0) > 0
      || (pool?.tabWaiters.length || 0) > 0
      || entries.some((entry) => (entry.claimWaiters?.length || 0) > 0)
      || (shared.queueDepths.get(profile) || 0) > 1
  }
}
function mergeActivity(activities) {
  const merged = {}
  for (const activity of activities)
    for (const [flag, value] of Object.entries(activity))
      merged[flag] = merged[flag] || value
  return merged
}
// One entry per site with an open/starting/reserved profile. More
// than one profile for a site (legacy or injected state) is marked
// busy so it is never evicted or switched under live work.
function siteWindowSnapshot(exceptSignIn = null) {
  const windows = []
  for (const [siteId, shared] of sharedBySite) {
    const profiles = [...new Set([
      ...shared.contexts.keys(), ...shared.starting.keys(),
      ...(windowGate.reservations.has(siteId)
        ? [windowGate.reservations.get(siteId)] : [])
    ])]
    if (!profiles.length) continue
    const activity = mergeActivity(profiles.map((profile) =>
      profileActivity(siteId, shared, profile,
        exceptSignIn?.site === siteId ? exceptSignIn.profile : null)))
    if (profiles.length > 1) activity.busy = true
    const stamps = profiles
      .map((profile) => windowGate.lastUsed.get(windowKey(siteId, profile)))
      .filter(Boolean)
    windows.push({
      site: siteId, profiles, activity,
      lastUsedAt: stamps.length
        ? Math.max(...stamps.map((stamp) => stamp.sequence)) : 0,
      lastUsedMs: stamps.length
        ? Math.max(...stamps.map((stamp) => stamp.at)) : null
    })
  }
  return windows
}
function invalidateSharedCatalogues(shared, profile) {
  for (const key of [...shared.catalogues.keys()])
    if (key.startsWith(`${profile}\0`)) shared.catalogues.delete(key)
}
// Close one profile context as a planner action (switch, eviction or
// idle cleanup). The profile and sign-in stay on disk; only the
// window closes. A close that fails or hangs refuses precisely and
// the caller opens nothing in its place. The closing marker is
// bound to the exact context object and a settle promise is kept so
// concurrent acquisition/work waits for this close instead of being
// handed the dying context, and a late close event from a replaced
// context cannot strip or brick its successor.
async function closeGateContext(siteId, profile) {
  const shared = sharedBySite.get(siteId)
  const context = shared?.contexts.get(profile)
  const cleanup = () => {
    if (shared?.gateClosing.get(profile) === context)
      shared.gateClosing.delete(profile)
    if (context && shared?.contexts.get(profile) === context)
      shared.contexts.delete(profile)
    shared?.cataloguePages.delete(profile)
    shared?.connectedPages.delete(profile)
    if (shared) invalidateSharedCatalogues(shared, profile)
    shared?.closedContexts.delete(profile)
    const gate = shared?.challengeGates.get(profile)
    if (gate) {
      for (const page of [...gate.pages]) {
        let closed = true
        try { closed = page.isClosed() } catch {}
        if (closed) gate.pages.delete(page)
      }
      if (!gate.pages.size) gate.since = null
    }
    forgetWindow(siteId, profile)
    const closing = shared?.closingPromises.get(profile)
    if (closing && closing.context === context) {
      shared.closingPromises.delete(profile)
      closing.resolve()
    }
  }
  if (!context) { cleanup(); return }
  shared.gateClosing.set(profile, context)
  if (!shared.closingPromises.has(profile)) {
    let resolve
    const promise = new Promise((settle) => { resolve = settle })
    shared.closingPromises.set(profile, { context, promise, resolve })
  }
  let settled = false
  const closing = Promise.resolve().then(() => context.close())
  closing.then(() => { settled = true }, () => { settled = true })
  try {
    await Promise.race([closing, new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("close-timeout")), 10_000)
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
    })])
  } catch {
    // A hung close keeps its gate marker and settle promise so the
    // eventual close is still recognised as planner-initiated and
    // waiters are released only when it actually settles.
    if (settled) cleanup()
    else closing.then(cleanup, cleanup)
    throw new Error(`ONE_BROWSER_WINDOW_CLOSE_FAILED: the ${siteId} site window could not be closed; nothing else was opened and no work was moved — close it manually, then retry`)
  }
  cleanup()
}
// Hard tab ceilings (one-browser budget): a new managed tab is
// refused precisely at the per-site or total hard cap instead of
// growing without bound. Unmanaged user tabs count toward the caps
// and are never closed or adopted to make room. The default
// (lower) tab budget is not enforced here yet: the parallel probe
// lane legitimately opens more tabs than that default, so wiring
// it needs the planner tab decisions reconciled with probing.
//
// The check and the open are one reservation: newPage() is async,
// so two concurrent opens (a conversation tab racing the dedicated
// catalogue tab, parallel probes) would otherwise both pass the
// check at cap-1 and overshoot the hard cap. A reservation is
// taken synchronously before newPage() and released when it
// settles (the landed page then counts itself in pages()); the
// brief double-count can only refuse precisely at the cap, never
// overshoot it.
const tabOpenReservations = new WeakMap() // context -> in-flight opens
let tabOpenReservationsTotal = 0
async function openManagedTab(context) {
  let own
  try { own = context.pages().filter((page) => !page.isClosed()).length }
  catch { throw new Error("BROWSER_SESSION_TAB_CLOSED: the site window is no longer available; no new tab was opened") }
  own += tabOpenReservations.get(context) || 0
  if (own >= HARD_MAX_TABS_PER_SITE)
    throw new Error(`ONE_BROWSER_TAB_BUDGET: this site window already holds ${own} tabs, the hard cap of ${HARD_MAX_TABS_PER_SITE}; finish or close a tab first — unmanaged tabs count and are never closed or adopted`)
  let total = tabOpenReservationsTotal
  for (const shared of sharedBySite.values())
    for (const open of shared.contexts.values()) {
      try { total += open.pages().filter((page) => !page.isClosed()).length }
      catch {}
    }
  if (total >= HARD_MAX_TOTAL_TABS)
    throw new Error(`ONE_BROWSER_TAB_BUDGET: ${total} tabs are open across site windows, the hard cap of ${HARD_MAX_TOTAL_TABS}; finish or close a tab first`)
  tabOpenReservations.set(context, (tabOpenReservations.get(context) || 0) + 1)
  tabOpenReservationsTotal++
  try { return await context.newPage() }
  finally {
    const remaining = (tabOpenReservations.get(context) || 1) - 1
    if (remaining > 0) tabOpenReservations.set(context, remaining)
    else tabOpenReservations.delete(context)
    tabOpenReservationsTotal--
  }
}
// Idle cleanup: planIdleCleanup decides from real tab/activity
// state; only a whole-window idle verdict closes the context here
// (tab-level expiry stays with the conversation pool sweep). Live,
// uncertain, challenge, queued, sign-in-pending and unmanaged-tab
// windows are never idle-closed.
function reapIdleSiteWindowFor(siteId, shared, now, conversationIdleMs, storeOverride = null) {
  return gateSerial(async () => {
    if (shared.refs === 0) return false
    await refreshDurableActivity(siteId, shared, storeOverride)
    let closed = false
    for (const profile of [...shared.contexts.keys()]) {
      const context = shared.contexts.get(profile)
      const pool = shared.pools.get(profile)
      const gateAt = windowGate.lastUsed.get(windowKey(siteId, profile))?.at || 0
      const tabs = []
      const known = new Set()
      let windowLastUsedAt = gateAt
      for (const entry of pool?.entries.values() ?? []) {
        tabs.push({ kind: "conversation", lastUsedAt: entry.lastUsed,
          activity: { busy: !!(entry.busy || entry.reservation),
            awaitingTool: !!entry.awaitingToolCallId,
            uncertain: pool.isUncertainEntry(entry),
            queued: (entry.claimWaiters?.length || 0) > 0 } })
        if (entry.page) known.add(entry.page)
        if (Number.isFinite(entry.lastUsed))
          windowLastUsedAt = Math.max(windowLastUsedAt, entry.lastUsed)
      }
      for (const [page, releasedAt] of pool?.warmPages ?? []) {
        tabs.push({ kind: "warm", lastUsedAt: releasedAt, activity: {} })
        known.add(page)
        windowLastUsedAt = Math.max(windowLastUsedAt, releasedAt)
      }
      const catalogue = shared.cataloguePages.get(profile)
      if (catalogue && !catalogue.isClosed()) {
        tabs.push({ kind: "catalogue", lastUsedAt: gateAt, activity: {} })
        known.add(catalogue)
      }
      const connected = shared.connectedPages.get(profile)
      if (connected && !connected.isClosed() && connected !== catalogue) {
        tabs.push({ kind: "site", lastUsedAt: gateAt, activity: {} })
        known.add(connected)
      }
      for (const page of context.pages?.() ?? []) {
        if (page.isClosed() || known.has(page)) continue
        let blank = false
        try { blank = page.url() === "about:blank" } catch {}
        tabs.push({ kind: blank ? "site" : "unmanaged",
          lastUsedAt: gateAt, activity: {} })
      }
      const plan = planIdleCleanup({ tabs, now, windowLastUsedAt,
        windowActivity: profileActivity(siteId, shared, profile),
        budget: { conversationIdleMs } })
      if (!plan.closeWindow) continue
      try { await closeGateContext(siteId, profile); closed = true }
      catch { /* a failed idle close keeps the window; retry next reap */ }
    }
    return closed
  }).catch((error) => {
    // A full gate queue means acquisitions are already waiting;
    // idle cleanup simply retries on the next reap.
    if (String(error?.message || "").startsWith("BROWSER_SESSION_CAPACITY"))
      return false
    throw error
  })
}

export class BrowserRuntime {
  constructor(siteId, options = {}) {
    validateOptions(options)
    this.site = siteById(siteId)
    // catalogueScope is Arena-only reviewed context (shape validated
    // in options.mjs). Accepting it for another site would silently
    // scope that site's identities by a mode/modality it never had.
    if (options.catalogueScope !== undefined && this.site.id !== "arena")
      throw new Error('INVALID_BROWSER_OPTIONS: catalogueScope is only valid for Arena and must be exactly {mode:"Chat", modality:"Text"|"Code"}')
    this.selectors = selectorMap(this.site, options.selectors)
    this.options = Object.freeze({
      ...options,
      ...(options.catalogueScope
        ? { catalogueScope: Object.freeze({ ...options.catalogueScope }) } : {})
    })
    const shared = this.shared = sharedState(siteId)
    shared.refs++
    // The pending Connect flow is shared per site, like the
    // contexts/queues/pools below: two runtime instances for one
    // site must never run concurrent Connect flows against the one
    // shared window/profile state. The accessor preserves the
    // runtime.authorization surface; only the owning instance may
    // release its pending flow (a non-owner assignment is ignored),
    // and a claim never overwrites a flow already pending.
    Object.defineProperty(this, "authorization", {
      enumerable: true,
      get: () => shared.authorization
        ?? (authorizationOwners.has(this) ? null : undefined),
      set: (value) => {
        if (value === null) {
          if (shared.authorization?.owner === this) {
            shared.authorization = null
            authorizationOwners.add(this)
          }
        } else if (value && !shared.authorization)
          shared.authorization = value
      }
    })
    this.contexts = shared.contexts
    this.starting = shared.starting
    this.queues = shared.queues
    this.queueDepths = shared.queueDepths
    // C25/H40-3: runtime queue cap is shared per site, like the
    // queues themselves; per-instance counting let N instances
    // each admit MAX_RUNTIME_QUEUE against the one shared queue.
    Object.defineProperty(this, "pendingOperations", {
      enumerable: true,
      get: () => shared.pendingOperations ?? 0,
      set: (value) => { shared.pendingOperations = Math.max(0, value) }
    })
    this.helpers = new Set()
    this.cataloguePages = shared.cataloguePages
    this.catalogues = shared.catalogues
    this.pools = shared.pools
    // These two sites keep the owner's connected tab for keyed/agent/
    // continuation turns; keyless fresh-start probes use bounded
    // parallel tabs in the same isolated window (owner request
    // 2026-12-15: a new tab in the same browser, not a new browser).
    // Never the user's everyday Chrome/profile. Not a saved option.
    // DeepSeek joins the connected-tab sites: one window per site,
//    // only the active account open, mode toggles verified on that tab.
    this.reuseConnectedTab = ["gemma", "duckai", "deepseek"].includes(siteId)
    this.connectedPages = shared.connectedPages
    this.closedContexts = shared.closedContexts
    this.probeLanes = shared.probeLanes
    this.challengeGates = shared.challengeGates
    this.workLeases = shared.workLeases
    this.reconcileChains = shared.reconcileChains
    this.draftResumePages = shared.draftResumePages ??= new WeakMap()
    this.inflight = new Set()
    // Stall resilience (lane A wiring of lane 7): serial keyed/agent
    // turns persist a durable checkpoint (hashes/IDs only) via
    // CheckpointStore before dispatch, pause in-call for a human
    // challenge clearance within the captchaWaitMs budget, or fail
    // resumable carrying the checkpoint ID. stallHooks is now only an
    // optional observer ({ onCheckpoint, onPause, onResume }); the
    // persistence itself is unconditional for durable turns and never
    // depends on a host installing hooks. checkpointStore/stallClock/
    // stallSleep are fixture seams (options stay closed by policy).
    this.stallHooks = null
    // Arena production wiring (round 3): the section switcher is
    // always installed for Arena, with an absent driver in
    // production — Arena has no signed-in reviewed section/
    // lifecycle map or driver, so switch/guard/lifecycle refuse
    // exact BROWSER_MAPPING_REQUIRED before dispatch, with no
    // guessed selectors. Only a reviewed map change may install a
    // driver built from signed-in owner-machine evidence through
    // installArenaDriver; host options cannot inject one.
    // arenaSectionAnnouncer, when set, receives the landed-switch
    // announcement exactly once; arenaLifecycleObserver is the
    // reviewed structural lifecycle reader (counts/flags only).
    this.arenaSectionSwitcher = this.site.id === "arena"
      ? createArenaProductionSwitcher() : null
    this.arenaSectionAnnouncer = null
    this.arenaLifecycleObserver = null
    // Per-profile switcher registry + durable snapshot store. Only
    // an installed reviewed driver activates them: with the absent
    // production driver there are zero store reads/writes and every
    // Arena turn still refuses exact BROWSER_MAPPING_REQUIRED.
    // arenaSwitchStore is a fixture seam (options stay closed).
    this.arenaDriverConfig = null
    this.arenaSwitchersByProfile = new Map()
    this.arenaSwitchStore = null
    // Arena candidate structural driver (2026-12-21 evidence): the
    // production default when no custom selector map is configured.
    // Role/accessible-name/text locators only, no guessed CSS/IDs;
    // enabled per dispatch only when every locator validates
    // uniquely on the current page, otherwise zero dispatch.
    // liveChatVerified stays false; live plugin proof is pending
    // owner sign-in. A configured custom selector map keeps the
    // legacy reviewed-map path and never mixes with the candidate.
    this.arenaCandidate = this.site.id === "arena"
      && Object.keys(this.selectors).length === 0
    this.arenaCandidateDriver = null
    // A1 residual: profile the shared candidate driver is bound
    // to; page resolution is scoped to exactly this profile.
    this.arenaBoundProfile = null
    this.arenaCandidateStatus = this.arenaCandidate
      ? ARENA_CANDIDATE_STATUS : null
    this.checkpointStore = null
    // Bug-monitor seam: null uses the bounded local JSONL recorder;
    // tests/hosts may inject a sink. Recording is always fail-soft
    // and never receives prompt/reply/credential/profile content.
    this.bugMonitor = null
    this.bugMonitorHost = null
    this.pendingBugRecords = new Set()
    this.bugMonitorFlows = shared.bugMonitorFlows ??= new WeakSet()
    this.bugRecordedErrors = new WeakSet()
    this.stallClock = null
    this.stallSleep = null
    this.stallPollMs = 500
    this.stallTrackers = shared.stallTrackers
    if (this.arenaCandidate) {
      const driver = createArenaCandidateDriver({
        resolvePage: () => this.arenaCandidatePage(),
        onEvent: (step, fields) => {
          // Validate/discovery/select map to their own particles;
          // turn particles are already recorded by the turn
          // recorder, so their duplicate candidate copy is dropped
          // instead of filed as section-switch.
          const record = arenaCandidateBugRecord(step, fields)
          if (record) void this.recordBug(record)
        } })
      this.arenaCandidateDriver = driver
      this.installArenaDriver(driver, {
        sections: ARENA_CANDIDATE_SECTIONS,
        lifecycleObserver: (context) =>
          driver.lifecycleObservation(null, context),
        announce: () => {} })
    }
    this.catalogueClock = null
    // Fixture seam (options stay closed by policy): tests inject a
    // fake context launcher; production starts the installed
    // Chrome/Edge as a normal visible process on the isolated
    // profile and attaches over loopback CDP (cdp-launch.mjs).
    this.contextLauncher = null
    this.pendingSignInProfile = null
    this.lastCheckpointError = null
    this.disposed = false
    if (!shared.reaper) {
      shared.reaper = setInterval(() => {
        const sweeps = []
        for (const [profile, pool] of shared.pools)
          sweeps.push(enqueueSerialMaintenance(shared, profile,
            () => pool.sweep()))
        // Idle-window cleanup runs after the sweeps settle: a queued
        // sweep owns its window (profileActivity counts it busy), so
        // reaping concurrently would either close under the sweep or
        // never close at all while a pool exists.
        void Promise.allSettled(sweeps).then(() =>
          reapIdleSiteWindowFor(siteId, shared, Date.now(),
            options.conversationIdleMs)).catch(() => {})
      }, Math.min(options.conversationIdleMs || 1_200_000, 60_000))
      shared.reaper.unref?.()
    }
  }
  pool(profile) {
    if (!this.pools.has(profile)) this.pools.set(profile, new ConversationPool({ maximum: this.options.maxConversations || 8, idleMs: this.options.conversationIdleMs || 1_200_000, sharedPage: this.reuseConnectedTab }))
    return this.pools.get(profile)
  }
  // Diagnostics observe the operation; they must never stall it.
  // Recording is initiated synchronously (so call order is the
  // append order and a "started" event is already in flight while
  // the operation runs) but not awaited: each append does locked
  // file work, and awaiting several per operation stacked into
  // multi-second stalls whenever processes recorded in parallel
  // (bound authorize/confirm and validation hops timed out).
  // Pending records are tracked and flushed boundedly on dispose;
  // a contended or failed record is dropped, never surfaced.
  async bugRecord(event) {
    // MAXROUTER_BUG_MONITOR=off disables every recording route,
    // including an injected sink seam.
    if (!bugMonitorEnabled()) return
    // Browser class/effective channel (closed enums, never the
    // executable path): a Duck 418 under bundled Chromium must be
    // separable from a 418 under real Chrome in the monitor alone.
    const browser = effectiveBrowser(this.options)
    const enriched = { ...event, site: this.site.id,
      host: event.host ?? this.bugMonitorHost ?? undefined,
      detail: { browserClass: browser.browserClass,
        effectiveChannel: this.launchedChannel ?? browser.effectiveChannel,
        ...(event.detail || {}),
        // Every particle carries the ambient user-action flowKey;
        // an orphan stage is its own one-particle flow.
        flowKey: validBugFlowKey(event.detail?.flowKey)
          ?? currentBugFlowKey() ?? newBugFlowKey(),
        ...(event.error?.challengeKind && !event.detail?.challengeKind
          ? { challengeKind: event.error.challengeKind } : {}),
        ...(String(event.error?.message || "").startsWith("BROWSER_MAPPING_REQUIRED")
          && !event.detail?.missingControls
          ? { missingControls: missingChatControls(this.selectors) } : {}),
        ...(typeof event.error?.innerStage === "string"
          && !event.detail?.innerStage
          ? { innerStage: event.error.innerStage } : {}) } }
    let recording
    try {
      recording = typeof this.bugMonitor === "function"
        ? this.bugMonitor(enriched)
        : recordBugEvent(enriched)
    } catch { return /* bug monitor never replaces the real outcome */ }
    // Z15: diagnostics backlog is bounded; a hung sink drops new
    // records instead of retaining them without limit.
    if (this.pendingBugRecords.size >= 256) return
    const pending = Promise.resolve(recording).catch(() => {})
    this.pendingBugRecords.add(pending)
    pending.then(() => this.pendingBugRecords.delete(pending))
  }
  async flushBugRecords() {
    if (!this.pendingBugRecords.size) return
    // Bounded: shutdown must not hang on a contended diagnostics
    // lock; records still in flight after the bound are abandoned
    // (they may still land; nothing waits on them).
    let timer
    try {
      await Promise.race([Promise.allSettled([...this.pendingBugRecords]),
        new Promise((resolve) => { timer = setTimeout(resolve, 1_000) })])
    } finally { clearTimeout(timer) } // awaited bound: ref'd, never outlives the race
  }
  async bugOperation(base, operation, options = {}) {
    return recordBugOperation(async (event) => {
      // One failure, one terminal event: an inner stage that
      // already recorded this exact error (Arena routing, section
      // switch, diagnostics) must not be recorded again by the
      // outer operation wrapper as a second chat failure.
      if (event.error instanceof Error
        && (this.bugRecordedErrors.has(event.error)
          || event.error.bugRecorded === true)) return
      if (event.error instanceof Error) this.bugRecordedErrors.add(event.error)
      await this.bugRecord(event)
    }, base, operation, options)
  }
  // Mark an error whose failure stage was already recorded through
  // recordBug (which carries a code, not the error object).
  markBugRecorded(error) {
    if (error instanceof Error) {
      this.bugRecordedErrors.add(error)
      if (Object.isExtensible(error))
        Object.defineProperty(error, "bugRecorded",
          { value: true, configurable: true })
    }
    return error
  }
  // Closed-enum bug-monitor gate for an Observe result: the site
  // gate actually seen (dialog/Terms/trial), never page text.
  observeGateFields(observed) {
    const gate = observed?.gate
    if (!["terms", "trial", "consent", "dialog"].includes(gate)) return {}
    const bySite = { arena: "arena-terms", infinall: "infinall-terms",
      askai: "askai-trial", g4f: "g4f-dialog" }
    return {
      gate: gate === "terms" ? (bySite[this.site.id] ?? "unknown")
        : gate === "trial" ? (this.site.id === "askai" ? "askai-trial" : "unknown")
        : gate === "dialog" || gate === "consent"
          ? (this.site.id === "g4f" ? "g4f-dialog" : "unknown")
        : "unknown",
      gateSignal: gate === "terms" ? "terms-dialog"
        : gate === "trial" ? "trial-offer"
        : gate === "consent" ? "consent-dialog" : "panel-dialog",
      gateOutcome: "blocked",
      ...(gate === "terms" ? { termsGate: true, termsOutcome: "seen" } : {})
    }
  }
  // DeepSeek connect/discovery login stop: record the closed-enum
  // deepseek-login gate at the stage that actually saw it, instead
  // of letting the generic not-ready terminal mask it. No page
  // text, no dispatch; returns true only for that exact shape.
  async recordDeepseekLoginGate(error, step, authPath) {
    if (!this.isDeepSeek) return false
    const code = error?.code
      || String(error?.message || "").split(":", 1)[0]
    if (code !== "BROWSER_LOGIN_REQUIRED") return false
    await this.recordBug({ step, authPath, outcome: "blocked",
      code, gate: "deepseek-login", gateOutcome: "blocked",
      googleReached: null, windowState: "open-preserved",
      profileState: "preserved", dispatchCount: 0 })
    return true
  }

  // Bounded code of a confirmation discovery failure, or null for a
  // raw/unknown error (which must never be reflected to the helper).
  confirmFailureCode(error) {
    const raw = typeof error?.code === "string" ? error.code
      : String(error?.message || "").split(":", 1)[0]
    return /^[A-Z][A-Z0-9_]{2,63}$/.test(raw) ? raw : null
  }
  async recordConfirmFailure(step, authPath, error, started, { forceBlocked = false } = {}) {
    if (await this.recordDeepseekLoginGate(error, step, authPath)) return
    const code = this.confirmFailureCode(error) || "BROWSER_NOT_READY"
    const blocked = forceBlocked || code.includes("TERMS") || [
      "BROWSER_LOGIN_REQUIRED", "BROWSER_SESSION_EXPIRED",
      "BROWSER_CAPTCHA_REQUIRED", "BROWSER_ACCESS_DENIED",
      "BROWSER_RATE_LIMITED", "BROWSER_NOT_READY"
    ].includes(code)
    await this.recordBug({ step, authPath,
      outcome: blocked ? "blocked" : "failed", code,
      googleReached: null, windowState: "open-preserved",
      profileState: "preserved",
      durationMs: Date.now() - started, dispatchCount: 0,
      ...(code === "BROWSER_CAPTCHA_REQUIRED" ? { challenge: true } : {}) })
  }
  // Arena section for one catalogue row / expected model (C36-4):
  // identity is authoritative over the legacy scope alias, exactly
  // as arenaRoutingDecision's sectionForScope(row.identity ??
  // row.scope) and resolveKeyModel read it. Reading scope alone (or
  // scope first) dispatched a Code-identity model in the Text
  // section whenever scope was absent or stale. Returns null when
  // the row carries no recognised modality, so callers keep their
  // documented fallback instead of inventing a section here; a
  // recognised non-text/code modality returns its own section so
  // the driver refuses it precisely instead of silently using Text.
  arenaSectionForModel(model) {
    const scope = model?.identity ?? model?.scope ?? null
    const modality = String(scope?.modality ?? "").trim()
      .replace(/[-_]+/g, " ").replace(/\s+/g, " ").toLowerCase()
    if (modality === "text") return "text"
    if (modality === "code") return "code"
    if (modality === "web search") return "search"
    if (["auto", "image", "video"].includes(modality)) return modality
    return null
  }
  bugModel(modelId, profile = null) {
    let row = null
    try {
      // Hosts present `gemma/ui2-…` / `maxrouter-gemma/ui2-…`; the
      // catalogue keys are the bare scoped ids, so resolve the label
      // through this site's own route prefix too (a foreign prefix
      // never resolves here). DeepSeek's Magpie/OpenCode provider
      // id is `deepseek-chat`, so that exact prefix must strip too
      // or every chat particle loses its mode label.
      const bare = typeof modelId === "string"
        ? modelId.replace(new RegExp(
            `^(?:(?:maxrouter-|multiverse-)?${this.site.id}`
            + `${this.site.id === "deepseek" ? "|deepseek-chat" : ""})`
            + `(?:--[0-9a-f-]{36})?/`), "")
        : modelId
      const catalogue = profile
        ? this.catalogueContaining(profile, bare)
          ?? this.catalogueContaining(profile, modelId) : null
      row = catalogue ? this.resolveCatalogueModel(catalogue, bare)
        ?? this.resolveCatalogueModel(catalogue, modelId) : null
    } catch { row = null }
    const scope = row?.identity ?? row?.scope ?? {}
    const section = this.site.id !== "arena" ? null
      : this.arenaSectionForModel(row)
        ?? this.arenaSectionForModel(
          { identity: { modality: this.options.catalogueScope?.modality } })
    return { id: typeof modelId === "string" ? modelId : null,
      label: typeof row?.name === "string" ? row.name : null,
      auth: scope.auth ?? null,
      mode: scope.mode ?? this.options.catalogueScope?.mode ?? null,
      modality: scope.modality ?? this.options.catalogueScope?.modality ?? null,
      provider: scope.provider ?? null, section }
  }
  bugPage(profile) {
    try { return { state: this.stateCounts(profile) } } catch { return null }
  }
  // Options for every discoverModels call site: the explicit Arena
  // catalogue scope (when configured) travels as the discovery
  // identity scope; other sites never receive one. Without a scope,
  // Arena discovery refuses in discoverUIModels rather than minting
  // unscoped identities that collide across modes/modalities.
  discoveryOptions(extra = {}) {
    if (this.site.id !== "arena") return { ...extra }
    const scope = this.options.catalogueScope
      ?? (this.arenaCandidate ? { mode: "Chat", modality: "Text" } : null)
    return scope ? { ...extra, scope: { ...scope } } : { ...extra }
  }
  // Bind the shared candidate driver to one profile and record
  // that binding for page resolution. A refused rebind (driver
  // operation in flight) leaves the recorded profile untouched.
  bindArenaProfile(profile) {
    this.arenaCandidateDriver.bindProfile(profile)
    this.arenaBoundProfile = profile
  }
  // Current Arena page for candidate validation: the bound
  // profile's connected anchor / catalogue tab first, then its
  // managed conversation tab. No page is opened here.
  arenaCandidatePage(profile = this.arenaBoundProfile) {
    // A1 residual: never hand the driver another profile's page.
    // The shared driver is bound to one profile; resolving any
    // connected/catalogue/pool page profile-blind could validate,
    // select or dispatch in a different account's tab while the
    // turn is attributed to the bound profile. No bound profile
    // (or no page for it) fails closed in the driver.
    if (!profile) return null
    for (const page of [this.connectedPages.get(profile),
      this.cataloguePages.get(profile)])
      if (page && !page.isClosed?.()) return page
    const pool = this.pools.get(profile)
    if (pool)
      for (const entry of pool.entries.values())
        if (entry.page && !entry.page.isClosed?.()) return entry.page
    return null
  }
  // Candidate discovery on one page: explicit catalogueScope wins;
  // otherwise both agent-candidate scopes (Chat+Text, Chat+Code)
  // are discovered and cached separately so identities never merge
  // across modalities. The page modality is restored afterwards.
  async arenaCandidateDiscover(page, profile, signal) {
    const driver = this.arenaCandidateDriver
    this.bindArenaProfile(profile)
    const scopes = this.options.catalogueScope
      ? [{ ...this.options.catalogueScope }]
      : [{ mode: "Chat", modality: "Text" },
        { mode: "Chat", modality: "Code" }]
    const before = await driver.snapshot(page).catch(() => null)
    const merged = new Map()
    try {
      for (const scope of scopes) {
        signal?.throwIfAborted()
        const models = await driver.discoverCatalogue(page, scope)
        this.cacheCatalogue(profile, models)
        for (const [id, row] of models) merged.set(id, row)
      }
    } finally {
      const restore = before?.modality?.current === "Code" ? "code"
        : before?.modality?.current === "Text" ? "text" : null
      if (restore) await driver.activateSection(restore).catch(() => {})
    }
    Object.defineProperty(merged, "catalogue", { value: Object.freeze({
      complete: true, status: "complete",
      scope: Object.freeze({ site: "arena",
        mode: scopes[0].mode, modality: scopes[0].modality,
        provider: null }),
      candidateDriver: ARENA_CANDIDATE_STATUS.status,
      liveChatVerified: false }) })
    return merged
  }
  // Whether connection confirmation must fail as mapping-required:
  // an incomplete chat map, or Arena with a complete map but no
  // explicit catalogue scope (discovery could not mint scoped
  // identities, so confirmation must say so precisely instead of a
  // generic not-ready). Production Arena has neither a complete map
  // nor a scope and stays fail-closed either way.
  mappingRequired() {
    // Candidate Arena: connect confirmation runs structural
    // discovery and connects only when every locator validates
    // uniquely on the signed-in page; otherwise it fails precise
    // and nothing dispatches. Static chatReady stays false.
    if (this.arenaCandidate) return false
    try { requireSiteChatMapping(this.site, this.selectors) } catch { return true }
    return this.site.id === "arena" && !this.options.catalogueScope
  }
  // Exact fail-closed descriptor for the four unsupported-by-design
  // sites on this (isolated) surface; other mapping stops keep the
  // established generic code with their missing-controls detail.
  mappingDetail(operation = "connect") {
    return this.mappingRequired()
      ? failClosedSiteDetail(this.site.id, operation, "isolated") : null
  }
  mappingError(operation = "discovery", extra = {}) {
    return failClosedSiteError(this.site.id, operation, "isolated", extra)
      ?? new Error("BROWSER_MAPPING_REQUIRED: configure "
        + `${missingChatControls(this.selectors).join(", ")}; `
        + "see docs/BROWSER-MAPPING.md")
  }
  // Site-aware lifecycle dispatch: DeepSeek's reviewed structural
  // driver replaces CSS locator resolution only; checkpoint,
  // tool-loop, bug-monitor and host machinery stay shared. Generic
  // CSS paths can never dispatch DeepSeek (empty selector map).
  get isDeepSeek() { return this.site.id === "deepseek" }
  discoverOnPage(page, signal) {
    return this.isDeepSeek ? discoverDeepSeekModels(page, { signal })
      : discoverModels(page, this.site, this.selectors, this.discoveryOptions({ signal }))
  }
  selectOnPage(page, model, options = {}) {
    return this.isDeepSeek ? selectDeepSeekMode(page, model, options)
      : selectModel(page, this.selectors, model, options)
  }
  freshOnPage(page, signal) {
    return this.isDeepSeek ? freshDeepSeekChat(page, this.site, { signal })
      : freshChat(page, this.site, this.selectors, { signal })
  }
  readyOnPage(page, signal) {
    return this.isDeepSeek ? assertDeepSeekReady(page, { signal })
      : assertReady(page, this.site, this.selectors, { signal })
  }
  historyOnPage(page, hashes, options) {
    return this.isDeepSeek ? assertDeepSeekAnswerHistory(page, hashes, options)
      : assertAnswerHistory(page, this.selectors, hashes, options)
  }
  inspectOnPage(page, prompt = null, { promptHash = null } = {}) {
    return this.isDeepSeek
      ? inspectDeepSeekTurnState(page, { prompt })
      : inspectTurnState(page, this.selectors, this.site,
        { prompt, promptHash })
  }
  // Bug monitor (OMNIX-style): every site's stages append one
  // sanitized, structured event under its OWN site id to the
  // canonical bug-monitor/maxrouter-bugs.jsonl, so a 403/429, a
  // Google path that never reached Google, an empty cookie paste, a
  // missing chat map (with its closed-enum missing controls) or a
  // section-switch refusal can be read exactly, without credentials,
  // cookies, personal data or prompt/page content. G4F/AskAI/T3/
  // Infinall stages are never recorded as Arena's.
  // Best-effort: a monitor failure never replaces the real outcome.
  async recordBug(record) {
    // Remember the last terminal stage failure (code + time) so an
    // outer wrapper (authorize) does not record the same failure a
    // second time under a generic stage name.
    if (typeof record?.code === "string"
      && ["failed", "blocked", "fail-closed", "not-reached", "timeout"]
        .includes(record.outcome))
      this.lastBugStageFailure = { code: record.code, at: Date.now(),
        flowKey: currentBugFlowKey() }
    try {
      const failClosed = record?.code === "BROWSER_MAPPING_REQUIRED"
        ? failClosedSiteDetail(this.site.id,
            record.step === "model-discovery" ? "discovery"
              : record.step === "chat-dispatch" ? "chat" : "connect",
            "isolated") : null
      const enriched = record?.code === "BROWSER_MAPPING_REQUIRED"
        ? { ...record,
            ...(!Array.isArray(record.missingControls)
              ? { missingControls: missingChatControls(this.selectors) } : {}),
            ...(failClosed && !record.innerStage
              ? { innerStage: failClosed.innerStage } : {}) }
        : record
      await this.bugRecord(sanitizedBugRecord(this.site.id, enriched))
      return null
    } catch { return null }
  }

  // Install (or, with driver null, remove) the Arena section/
  // lifecycle driver. This is the reviewed-map seam only: host
  // options and request metadata can never reach it. Construction
  // and validation complete before any field changes, so a
  // malformed install keeps the previous wiring intact. Fixture
  // drivers prove integration offline and never dispatch.
  installArenaDriver(driver, { sections = {}, fixture = false,
    lifecycleObserver = null, announce = null, onEvent = null } = {}) {
    if (this.site.id !== "arena"
        || (lifecycleObserver !== null
          && typeof lifecycleObserver !== "function")
        || (announce !== null && typeof announce !== "function"))
      throw Object.assign(new Error("BROWSER_ARENA_DRIVER_INVALID: "
        + "Arena driver install needs an Arena runtime and function "
        + "lifecycleObserver/announce seams"),
        { code: "BROWSER_ARENA_DRIVER_INVALID", automaticRetry: false })
    const switcher = createArenaProductionSwitcher(
      { driver, sections, fixture, onEvent })
    this.arenaSectionSwitcher = switcher
    // Retain the reviewed config so each profile gets its own
    // switcher (accounts never share switch state); reinstalling
    // or removing the driver drops every cached per-profile state.
    this.arenaDriverConfig = driver
      ? { driver, sections, fixture, onEvent } : null
    this.arenaSwitchersByProfile = new Map()
    this.arenaSwitcherLoads = new Map()
    this.arenaLifecycleObserver = driver ? lifecycleObserver : null
    this.arenaSectionAnnouncer = driver ? announce : null
    return switcher
  }
  // The switcher for one profile. Without an installed driver this
  // is the absent production switcher (or a directly assigned seam)
  // and the durable store is never touched. With a driver, the
  // profile's persisted snapshot (if any) is restored untrusted —
  // explicit-choice claims cleared, dispatch off until live
  // re-verification — and a corrupt record fails closed coded,
  // never reset or deleted.
  async arenaSwitcherFor(profile) {
    if (!this.arenaDriverConfig) return this.arenaSectionSwitcher
    const profileHash = profileHashOf(this.site.id, profile)
    const cached = this.arenaSwitchersByProfile.get(profileHash)
    if (cached) return cached
    // H84-9: concurrent first calls for one profile share ONE
    // load/creation. Both missing the cache minted two switchers,
    // the second overwriting the first in the registry while the
    // first caller kept switching/persisting through the orphan.
    this.arenaSwitcherLoads ??= new Map()
    const inFlight = this.arenaSwitcherLoads.get(profileHash)
    if (inFlight) return inFlight
    const config = this.arenaDriverConfig
    const { driver, sections, fixture, onEvent } = config
    const load = (async () => {
      // Fixture mode proves logic offline only: it never reads or
      // writes the durable production record (a fixture snapshot
      // must never be restored into, or pollute, production state).
      if (fixture === true || driver?.candidate === true) {
        // Candidate driver revalidates live on every page; a restored
        // untrusted switch snapshot must never brick or launder it.
        if (driver === this.arenaCandidateDriver)
          this.bindArenaProfile(profile)
        else driver.bindProfile?.(profile)
        return createArenaProductionSwitcher(
          { driver, sections, fixture, onEvent })
      }
      if (!this.arenaSwitchStore) this.arenaSwitchStore = new ArenaSwitchStore()
      const snapshot = await this.arenaSwitchStore.load(profileHash)
      return snapshot
        ? ArenaSectionSwitcher.restore(snapshot,
            { driver, sections, fixture, onEvent })
        : createArenaProductionSwitcher({ driver, sections, fixture, onEvent })
    })()
    this.arenaSwitcherLoads.set(profileHash, load)
    try {
      const switcher = await load
      // A driver reinstall during the load invalidates this
      // creation: never register a switcher built from stale config.
      if (this.arenaDriverConfig === config)
        this.arenaSwitchersByProfile.set(profileHash, switcher)
      return switcher
    } finally {
      if (this.arenaSwitcherLoads.get(profileHash) === load)
        this.arenaSwitcherLoads.delete(profileHash)
    }
  }
  // Write-ahead persist of one profile's switch snapshot before
  // dispatch. No-op without an installed driver (absent-driver
  // zero writes). A persist failure on the success path fails
  // closed before dispatch; on an error path the original refusal
  // is preserved and the failure is attached, never masked.
  async persistArenaSwitch(profile, switcher, priorError = null) {
    if (!this.arenaDriverConfig || this.arenaDriverConfig.fixture === true
        || this.arenaDriverConfig.driver?.candidate === true
        || !switcher || typeof switcher.snapshot !== "function") return
    try {
      if (!this.arenaSwitchStore)
        this.arenaSwitchStore = new ArenaSwitchStore()
      await this.arenaSwitchStore.save(
        profileHashOf(this.site.id, profile), switcher.snapshot())
    } catch (error) {
      if (!priorError) throw error
      try {
        Object.defineProperty(priorError, "arenaSwitchPersistError",
          { value: error?.code ?? "BROWSER_ARENA_SWITCH_RECORD_INVALID",
            configurable: true })
      } catch { /* original refusal stands */ }
    }
  }
  // Lifecycle verdict on the production path: evaluate a supplied
  // structural observation, or read one through the installed
  // lifecycle observer. No observer is exact mapping-required.
  // The verdict (and any checkpoint-resume decision) is recorded
  // counts-only in the bug monitor and never resends or enables
  // dispatch by itself.
  async arenaLifecycleVerdict({ observation, checkpointPhase = null,
    dispatchState = null, context = {} } = {}) {
    if (this.site.id !== "arena")
      throw Object.assign(new Error("BROWSER_MAPPING_REQUIRED: Arena "
        + "lifecycle evaluation is Arena-only; nothing was dispatched"),
        { code: "BROWSER_MAPPING_REQUIRED", automaticRetry: false })
    let observed = observation
    if (observed === undefined) {
      if (typeof this.arenaLifecycleObserver !== "function")
        throw Object.assign(new Error("BROWSER_MAPPING_REQUIRED: Arena "
          + "has no reviewed signed-in lifecycle reader or map; "
          + "failing closed without guessed selectors, nothing was "
          + "dispatched"),
          { code: "BROWSER_MAPPING_REQUIRED", automaticRetry: false })
      observed = await this.arenaLifecycleObserver(context)
    }
    const summary = evaluateArenaTurnLifecycle(
      { observation: observed, checkpointPhase, dispatchState })
    await this.recordArenaLifecycle(summary, observed)
    return summary
  }
  async recordArenaLifecycle(summary, observation = null, context = {}) {
    if (!summary) return null
    const outcome = summary.humanChoiceRequired ? "blocked"
      : ["done", "empty"].includes(summary.state) ? "succeeded"
      : summary.state === "error" ? "failed"
      : summary.state === "generating" ? "started" : "uncertain"
    // Ground-truth dispatch state from the lifecycle verdict: a
    // generating/landed turn was dispatched, an uncertain one may
    // have been; never record either as not-dispatched.
    const dispatched = summary.dispatchState === "dispatched" ? true
      : summary.dispatchState === "not-dispatched" ? false : null
    await this.bugRecord({ operation: "arena-section",
      stage: summary.bugPhase, outcome,
      model: { section: context.section ?? null,
        label: context.modelLabel ?? null },
      ...(summary.code ? { error: new Error(summary.code) } : {}),
      counts: {
        ...(Number.isInteger(observation?.assistantBefore)
          ? { answersBefore: observation.assistantBefore } : {}),
        ...(Number.isInteger(observation?.assistantCount)
          ? { answersObserved: observation.assistantCount } : {}),
        termsDialogs: summary.state === "terms-gate" ? 1 : 0,
        ...(dispatched === null ? {} : { dispatchCount: dispatched ? 1 : 0 }) },
      retry: { dispatched } })
    return null
  }

  // ---- Catalogue cache + discovery honesty (WAVE3-1) ----
  catalogueNow() { return this.catalogueClock ? this.catalogueClock() : Date.now() }
  // Last discovery failure, sanitized to {code, site, operation, at,
  // automaticRetry:false}; cleared on that profile's next successful
  // discovery. Codes only: never page text, selectors or URLs.
  // With a profile, only that profile's own failure (or an unscoped
  // site-level failure, e.g. a missing map) is reported: one
  // account's error never labels another account. Without a profile
  // the legacy site-level read names the latest recorded failure.
  lastDiscoveryError(profile = null) {
    const recorded = profile
      ? this.shared.lastDiscoveryErrorByProfile.get(profile)
        ?? (this.shared.lastDiscoveryErrorProfile === null
          ? this.shared.lastDiscoveryError : null)
      : this.shared.lastDiscoveryError
    return recorded ? { ...recorded } : null
  }
  // Re-derive the legacy site-level error from the per-profile
  // records after one profile's record clears, so another account's
  // still-standing failure stays named instead of being erased.
  #refreshLegacyDiscoveryError() {
    let latest = null
    let latestProfile = null
    for (const [profile, recorded]
        of this.shared.lastDiscoveryErrorByProfile) {
      if (!latest || recorded.at >= latest.at) {
        latest = recorded
        latestProfile = profile
      }
    }
    this.shared.lastDiscoveryError = latest ? { ...latest } : null
    this.shared.lastDiscoveryErrorProfile = latestProfile
  }
  // Precise partial state for a host list read while discovery is
  // still running (live finding 2026-12-21: the first gateway list
  // showed only Gemma's 10 models while the Duck.ai catalogue ran,
  // with no error — readable as "Duck has no models"). While a
  // discovery for this profile is in flight the state is
  // discovering/partial, never idle/empty; a settled failure names
  // its code, and only a settled success reads idle. Codes and
  // timestamps only: never page text, selectors or profile refs.
  discoveryState(profile = null) {
    const inFlight = profile
      ? this.shared.discoveryInFlight.get(profile)
      : this.shared.discoveryInFlight.values().next().value
    if (inFlight) return {
      state: "discovering", partial: true, site: this.site.id,
      operation: "models", startedAt: inFlight.startedAt,
      automaticRetry: false
    }
    const recorded = profile
      ? this.shared.lastDiscoveryErrorByProfile.get(profile) ?? null
      : this.shared.lastDiscoveryError
    if (recorded) return {
      state: "failed", partial: false, site: this.site.id,
      operation: "models", code: recorded.code,
      ...(recorded.innerStage ? { innerStage: recorded.innerStage } : {}),
      at: recorded.at, automaticRetry: false
    }
    return {
      state: "idle", partial: false, site: this.site.id,
      operation: "models", automaticRetry: false
    }
  }
  noteDiscoveryError(error, { record = true, profile = null } = {}) {
    const raw = typeof error === "string" ? error
      : String(error?.message || "").split(":", 1)[0]
    const code = /^[A-Z][A-Z0-9_]{2,63}$/.test(raw) ? raw : "BROWSER_OPERATION_FAILED"
    const detail = code === "BROWSER_MAPPING_REQUIRED"
      ? failClosedSiteDetail(this.site.id, "discovery", "isolated")
      : code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
        ? failClosedSiteDetail(this.site.id, "discovery") : null
    this.shared.lastDiscoveryError = {
      code, site: this.site.id, operation: "models",
      ...(detail ? { innerStage: detail.innerStage,
        nextStep: detail.nextStep } : {}),
      at: this.catalogueNow(), automaticRetry: false
    }
    this.shared.lastDiscoveryErrorProfile = profile ?? null
    if (profile)
      this.shared.lastDiscoveryErrorByProfile.set(profile,
        { ...this.shared.lastDiscoveryError })
    // Monitor recording is coalesced: hosts poll model enumeration
    // for every site, and a not-connected/mapping-required note per
    // poll filled the bounded monitor and evicted real failures.
    // Internal callers whose wrapper records the terminal event
    // pass record:false; provider-face notes (the only record on
    // that path) record at most once per code per six hours: host
    // model polling is hourly, so a one-minute window still wrote
    // one identical failure per poll per site (owner monitor:
    // 22 identical notes per site) and evicted real failures from
    // the bounded file. A changed code records immediately, and
    // lastDiscoveryError state still updates on every note.
    if (record) {
      const now = this.catalogueNow()
      const last = this.lastDiscoveryBugNote
      if (!last || last.code !== code || now - last.at >= 6 * 3_600_000) {
        this.lastDiscoveryBugNote = { code, at: now }
        void this.recordBug({ step: "model-discovery", outcome: "failed", code,
          ...(detail ? { innerStage: detail.innerStage } : {}),
          dispatchCount: 0 })
      }
    }
    return this.lastDiscoveryError(profile)
  }
  catalogueScopeOf(models) {
    const meta = models?.catalogue?.scope
    const row = models instanceof Map ? models.values().next().value : null
    const scope = meta ?? row?.identity ?? row?.scope ?? {}
    return {
      site: scope.site ?? this.site.id, mode: scope.mode ?? null,
      modality: scope.modality ?? null, provider: scope.provider ?? null
    }
  }
  // Enrich live rows with identity/legacyId/tested flags for host
  // faces (provider records, harness, DSH). Discovery alone proves
  // no tested tier: flags stay at the untested baseline unless a
  // row already carries validated model-test flags.
  enrichCatalogue(models) {
    const enriched = new Map()
    for (const model of models.values()) {
      const rawScope = model.identity ?? model.scope ?? null
      let identity = null
      if (rawScope || model.value !== undefined) {
        try {
          const scoped = createModelIdentity({
            site: rawScope?.site ?? this.site.id, mode: rawScope?.mode,
            modality: rawScope?.modality, provider: rawScope?.provider,
            value: rawScope?.value ?? model.value,
            name: model.fullName ?? model.name, kind: model.kind
          })
          identity = { site: scoped.site, mode: scoped.mode,
            modality: scoped.modality, provider: scoped.provider, value: scoped.value }
        } catch { identity = null }
      }
      const flags = model.modelTestFlags ?? model.tested ?? { ...UNTESTED_FLAGS }
      enriched.set(model.id, {
        ...model,
        ...(identity ? { identity, legacyId: legacyModelId(identity.value) } : {}),
        tested: flags, modelTestFlags: flags
      })
    }
    if (models.catalogue)
      Object.defineProperty(enriched, "catalogue", { value: models.catalogue })
    return enriched
  }
  // Opportunistic cross-profile TTL prune (G3): expired entries are
  // dropped on every cache read/write, not only for the profile
  // being read, so dead profiles' catalogues cannot stay resident
  // for the runtime's lifetime. Fresh at exactly the TTL, as before.
  pruneExpiredCatalogues(now = this.catalogueNow()) {
    for (const [key, entry] of [...this.catalogues.entries()])
      if (now - entry.discoveredAt > CATALOGUE_TTL_MS) this.catalogues.delete(key)
  }
  // Cache key is profile + modelScopeKey: Arena Chat/Code or two G4F
  // providers never share a cached list, and one profile's catalogue
  // is never served to another.
  cacheCatalogue(profile, models) {
    // Cap before enrichment: identity hashing 20k rows just to cache
    // them was the G3 resource hole. Discovery already bounds rows
    // at this cap, so the normal path never refuses here.
    if (models instanceof Map && models.size > MAX_CATALOGUE_CACHE_ROWS)
      throw new Error(`BROWSER_CATALOGUE_INCOMPLETE: catalogue exceeded the ${MAX_CATALOGUE_CACHE_ROWS}-row cache bound; nothing was cached`)
    const enriched = this.enrichCatalogue(models)
    const scope = this.catalogueScopeOf(enriched)
    // Mixed-provider catalogues are never cached under the first
    // row's provider: every row must share the catalogue provider
    // dimension, or the whole list is refused. (Mode/modality
    // mismatch stays an evidence-gate refusal, as before.)
    for (const row of enriched.values()) {
      const rowScope = row.identity ?? row.scope
      if (!rowScope) continue
      if ((rowScope.provider ?? null) !== scope.provider)
        throw new Error("BROWSER_CATALOGUE_INCOMPLETE: catalogue rows do not share one identity scope; nothing was cached")
    }
    let scopeKey
    try { scopeKey = modelScopeKey(scope) }
    catch { throw new Error("BROWSER_CATALOGUE_UNAVAILABLE: model identity scope is invalid") }
    const now = this.catalogueNow()
    this.pruneExpiredCatalogues(now)
    this.catalogues.set(`${profile}\0${scopeKey}`, {
      models: enriched, discoveredAt: now, profile, scopeKey, scope
    })
    this.shared.lastDiscoveryErrorByProfile.delete(profile)
    // Only this profile's success clears its own error. An unscoped
    // site-level error clears too (discovery just proved the site
    // works); another account's standing error is re-derived as the
    // legacy site-level read, never erased by this success.
    if (this.shared.lastDiscoveryErrorProfile === profile
        || this.shared.lastDiscoveryErrorProfile === null)
      this.#refreshLegacyDiscoveryError()
    return enriched
  }
  invalidateCatalogues(profile) {
    for (const key of [...this.catalogues.keys()])
      if (key.startsWith(`${profile}\0`)) this.catalogues.delete(key)
  }
  cachedCatalogue(profile, scope = null) {
    this.pruneExpiredCatalogues()
    let best = null
    for (const entry of this.catalogues.values()) {
      if (entry.profile !== profile) continue
      if (scope) {
        let wanted
        try {
          wanted = modelScopeKey({ site: scope.site ?? this.site.id,
            mode: scope.mode ?? null, modality: scope.modality ?? null,
            provider: scope.provider ?? null })
        } catch { return null }
        if (entry.scopeKey !== wanted) continue
      }
      if (!best || entry.discoveredAt > best.discoveredAt) best = entry
    }
    return best?.models ?? null
  }
  // Resolve a scoped ui2- id exactly, or a legacy ui- id through the
  // one catalogue row whose value hashes to it. Ambiguous legacy
  // mappings fail closed; no model is ever substituted.
  resolveCatalogueModel(models, modelId) {
    if (!models || typeof modelId !== "string") return null
    if (models.has(modelId)) return models.get(modelId)
    if (classifyModelId(modelId) !== "legacy-v1") return null
    const matches = [...models.values()].filter((model) =>
      model.legacyId === modelId
      || (model.value !== undefined && matchesLegacyModelId(modelId, model.value)))
    if (matches.length > 1) throw new Error("BROWSER_CATALOGUE_AMBIGUOUS")
    return matches[0] ?? null
  }
  catalogueContaining(profile, modelId) {
    this.pruneExpiredCatalogues()
    // A legacy ui- id encodes only the UI value, so the same value in
    // two scoped catalogues (Arena Text vs Code, two providers) is
    // ambiguous across scopes exactly as within one catalogue:
    // first-cached scope must never silently win dispatch.
    const matches = []
    for (const entry of this.catalogues.values()) {
      if (entry.profile !== profile) continue
      try { if (this.resolveCatalogueModel(entry.models, modelId)) matches.push(entry.models) }
      catch { matches.push(entry.models) }
    }
    if (matches.length > 1) throw new Error("BROWSER_CATALOGUE_AMBIGUOUS")
    return matches[0] ?? null
  }
  // ---- Stall/checkpoint wiring (lane A) ----
  stallNow() { return this.stallClock ? this.stallClock() : Date.now() }
  store() {
    if (!this.checkpointStore) this.checkpointStore = new CheckpointStore()
    this.shared.checkpointStore = this.checkpointStore
    return this.checkpointStore
  }
  // Durable turns are serial keyed/agent turns: they carry a stable
  // host conversation identity a checkpoint can bind to. Keyless
  // fresh-start probes keep the parallel gate/wait path and never
  // write checkpoints (no identity to resume, capacity stays for
  // real agent tasks).
  durableTurn(identity, parallel) { return !parallel && !!(identity.key || identity.agent) }
  // H62-1: an agent-only (keyless) identity has no host conversation
  // key, so profile+agent alone is NOT a conversation identity: two
  // keyless conversations (or two models) under one agent shared one
  // tracker, and the first conversation's checkpointId/lookupDone
  // verdict was served to the second. Keyless trackers are therefore
  // scoped to the exact presented transcript + model; the durable
  // checkpoint (found by the lineage scan in lookupCheckpoint) is
  // the cross-turn truth, the tracker is only a per-turn cache.
  tracker(profile, identity) {
    const key = identity.key
      ? `${profile}\0${identity.agent || ""}\0key:${identity.key}`
      : identity.agent && Array.isArray(identity.keys) && identity.keys.length
        ? `${profile}\0${identity.agent}\0agent-only:${identity.model || ""}\0${digest(JSON.stringify(identity.keys))}`
        : `${profile}\0${identity.agent || ""}\0key:`
    let tracker = this.stallTrackers.get(key)
    if (!tracker) {
      // Bounded like every other guard set: evict oldest non-paused.
      if (this.stallTrackers.size >= 1024) {
        for (const [oldKey, old] of this.stallTrackers) {
          if (!old.paused) { this.stallTrackers.delete(oldKey); break }
        }
      }
      tracker = {
        profile, checkpointId: null, parentCheckpointId: null, lookupDone: false,
        lastDispatchAt: null, lastStallAt: null, consecutiveStalls: 0, paused: null
      }
      this.stallTrackers.set(key, tracker)
    }
    return tracker
  }
  tagStall(error, checkpoint, extra = {}) {
    if (error instanceof Error && Object.isExtensible(error)) {
      Object.defineProperties(error, {
        ...(checkpoint?.checkpointId && !error.checkpointId
          ? { checkpointId: { value: checkpoint.checkpointId, configurable: true } } : {}),
        ...(error.resumable === undefined
          ? { resumable: { value: true, configurable: true } } : {}),
        ...Object.fromEntries(Object.entries(extra).map(([name, value]) =>
          [name, { value, configurable: true }]))
      })
    }
    return error
  }
  // Site-refused reconciliation error: the stashed precise refusal
  // for this exact transcript when known, else the generic refusal —
  // either way dispatchAttempted/automaticRetry stay truthful.
  siteRefusedError(entry, keys, checkpoint) {
    return this.tagStall(stashedPreciseRefusal(entry, keys)
      ?? stampPreciseRefusal(new Error(
        "BROWSER_SITE_ERROR: the website refused the submitted turn; nothing was replayed")),
      checkpoint)
  }
  // A recorded 403/429 is a hard stop wherever it surfaces
  // (navigation, discovery, preflight, send readiness): record it
  // once per error as a pacing stall so the next explicit dispatch
  // waits out the quiet period instead of hammering, and tag it
  // resumable with no automatic retry. Nothing here retries,
  // rotates sessions or switches accounts to evade the stop.
  noteHardStop(error, profile, identity) {
    const code = String(error?.message || "").split(":", 1)[0]
    if (!["BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED"].includes(code)
      || error.pacingRecorded || hardStopRecorded.has(error)) return error
    hardStopRecorded.add(error)
    const tracker = this.tracker(profile, identity)
    tracker.lastStallAt = this.stallNow()
    tracker.consecutiveStalls++
    // K28-4: a 403/429 is an account/site hard stop, not a
    // per-conversation one. Recording it only on this identity's
    // tracker let a new conversation key on the same profile
    // dispatch immediately (waitMs 0) into the same stop. The
    // profile record is shared by every identity on the profile;
    // it only ever delays an explicit dispatch, never retries,
    // rotates accounts, or evades the stop.
    this.shared.profilePacing ??= new Map()
    const profilePacing = this.shared.profilePacing.get(profile)
      ?? { lastStallAt: null, consecutiveStalls: 0 }
    profilePacing.lastStallAt = tracker.lastStallAt
    profilePacing.consecutiveStalls++
    this.shared.profilePacing.set(profile, profilePacing)
    if (error instanceof Error && Object.isExtensible(error))
      Object.defineProperties(error, {
        pacingRecorded: { value: true, configurable: true },
        automaticRetry: { value: false, configurable: true },
        ...(error.resumable === undefined
          ? { resumable: { value: true, configurable: true } } : {})
      })
    return error
  }
  // H62-1 lineage proof for agent-only / managed-alias candidates:
  // the presented transcript must be the checkpointed history, the
  // expected history, or exactly one new turn on top of it (the
  // verifyResume history states), under the same model. Anything
  // else is a different keyless conversation of the same agent and
  // must never inherit this checkpoint (or its uncertainty).
  checkpointLineageMatches(candidate, identity) {
    const keys = identity.keys
    if (!Array.isArray(keys) || !keys.length) return false
    if (identity.model && candidate.modelId !== identity.model) return false
    const stored = candidate.history
    if (!stored) return false
    const presentedHash = historyHashOf(keys)
    return (keys.length === stored.messageCount
        && presentedHash === stored.historyHash)
      || (!!stored.expectedHash && presentedHash === stored.expectedHash)
      || (keys.length === stored.messageCount + 1
        && historyHashOf(keys.slice(0, -1)) === stored.historyHash)
  }
  // Whether a checkpoint may be served to this identity at all:
  // exact conversation-key hash for keyed identities; for keyless
  // agent-only identities the empty-key hash PLUS model+lineage
  // (several keyless conversations share the empty-key hash), and
  // the legacy forms (checkpoint minted under the managed entry id
  // before H62-1, or minted keyless and later presented under the
  // managed conversationId) only with the same lineage proof.
  checkpointBelongsTo(candidate, profile, identity) {
    if (!candidate) return false
    const agentHash = digest(`agent\0${identity.agent || ""}`)
    const profileHash = digest(`profile\0${this.site.id}\0${profile}`)
    if (candidate.agentHash !== agentHash
      || candidate.profileHash !== profileHash) return false
    const exactHash = digest(
      `conversation\0${identity.agent || ""}\0${identity.key || ""}`)
    const emptyHash = digest(`conversation\0${identity.agent || ""}\0`)
    if (identity.key) {
      if (candidate.conversationKeyHash === exactHash) return true
      const managed = /^conv-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(identity.key)
      return managed && candidate.conversationKeyHash === emptyHash
        && this.checkpointLineageMatches(candidate, identity)
    }
    // Explicit compaction rollover re-keys the transcript, so the
    // effective keys alone cannot prove which conversation a
    // checkpoint belongs to. H71-4: agent+model+empty-key hash is
    // NOT a conversation identity (every keyless conversation of
    // one agent shares it), so a rollover candidate must prove
    // lineage against the original (pre-compaction) keys the host
    // presented, or against the effective keys when the checkpoint
    // was already minted for the compacted seed. A foreign
    // checkpoint is ignored exactly like any other non-belonging
    // candidate: it is never adopted, superseded, parent-linked or
    // allowed to block this rollover with its uncertainty, while a
    // same-conversation uncertain checkpoint still reaches
    // ensureCheckpoint's verdict and refuses (never a silent fresh
    // dispatch over an uncertain checkpoint).
    if (identity.compactionRollover) {
      if (!identity.model || candidate.modelId !== identity.model)
        return false
      const originalKeys = identity.compactionOriginalKeys
        ?? identity.compactionRollover?.originalKeys
      return this.checkpointLineageMatches(candidate, identity)
        || (Array.isArray(originalKeys) && originalKeys.length > 0
          && this.checkpointLineageMatches(candidate,
            { ...identity, keys: originalKeys }))
    }
    return this.checkpointLineageMatches(candidate, identity)
  }
  // Find the durable checkpoint for this exact identity, including
  // after a host restart (new runtime, empty pool): scan the bounded
  // per-site store and match identity hashes only. Corrupt files are
  // evidence: a tracker-known corrupt checkpoint fails closed; an
  // unknown corrupt file cannot be attributed and is skipped.
  async lookupCheckpoint(profile, identity) {
    const tracker = this.tracker(profile, identity)
    const store = this.store()
    // Precise expired-evidence refusal (H66-1): reconciliation-bound
    // and internal-resume checkpoints fail closed with the exact
    // kind/phase, dispatch proof and next step, on the first scan
    // and on every repeat lookup alike. A completed internal turn
    // landed (dispatched); any other expired evidence may have
    // landed, so unknown stays unknown (dispatched null, never a
    // proven not-dispatched the monitor could advise resending).
    const expiredEvidenceError = (candidate) => {
      const internalKind = candidate.internalPhase?.kind ?? null
      const internal = isInternalResumeEvidence(candidate)
      const landed = internal && candidate.phase === "completed"
        && !requiresReconciliation(candidate)
      return this.tagStall(new Error(internal
        ? `BROWSER_CHECKPOINT_EXPIRED: the checkpoint lifetime elapsed with an internal ${internalKind} turn recorded durably (phase ${candidate.phase}); its state machine cannot be resumed after restart and the exact request will not be resent or replaced as fresh; start a new conversation explicitly`
        : "BROWSER_CHECKPOINT_EXPIRED: the checkpoint lifetime elapsed while its dispatch outcome was still unrecorded; the turn may have landed and will not be resent or replaced as fresh; start a new conversation explicitly"),
      candidate, {
        innerStage: "reconcile-uncertain",
        nextStep: internal
          ? "do-not-resend: check the site tab for the internal turn, then start a new conversation explicitly; never resend the exact request as fresh"
          : "do-not-resend: check the site tab and reconcile the turn from tab evidence before any new dispatch; start a new conversation explicitly if it cannot be reconciled",
        automaticRetry: false,
        ...(internal ? { internalKind,
          internalPhase: candidate.internalPhase } : {}),
        ...(landed
          ? { dispatchState: "dispatched", dispatchAttempted: true }
          : { dispatchState: "uncertain", dispatched: null })
      })
    }
    if (tracker.checkpointId) {
      try {
        const known = await store.load(this.site.id, tracker.checkpointId)
        // Never serve a tracker-cached checkpoint to a different
        // conversation/model (H62-1 collision): re-prove belonging
        // on every fast-path return, else fall through to the scan.
        if (this.checkpointBelongsTo(known, profile, identity)) return known
        tracker.checkpointId = null
        tracker.lookupDone = false
      } catch (error) {
        if (error?.checkpointCode === "BROWSER_CHECKPOINT_EXPIRED") {
          // Repeat lookup of expired evidence refuses with the same
          // precision as the scan, not the generic load expiry.
          const known = await store.load(this.site.id,
            tracker.checkpointId, { allowExpired: true })
            .catch(() => null)
          if (known && this.checkpointBelongsTo(known, profile, identity)
            && (requiresReconciliation(known)
              || isInternalResumeEvidence(known)))
            throw expiredEvidenceError(known)
          // H24-5: an expired CLEAN tracker-known checkpoint is
          // prune-able, not a brick until restart: clear the
          // tracker and fall through to the scan (which may find
          // a live successor, C32-5).
          tracker.checkpointId = null
          tracker.lookupDone = false
        }
        if (error?.checkpointCode !== "BROWSER_CHECKPOINT_NOT_FOUND") throw error
        tracker.checkpointId = null
        tracker.lookupDone = false
      }
    }
    // H84-2: a negative verdict is never cached. Another host or
    // process sharing this store can record a dispatched-uncertain
    // checkpoint after a lookup found nothing; serving the cached
    // null forever let ensureCheckpoint mint a fresh dispatchable
    // checkpoint over that uncertainty and resend the turn. The
    // store is bounded per site, so re-scan whenever no checkpoint
    // is tracker-known. lookupDone still records that a scan ran
    // (diagnostics/close paths), it just proves nothing about now.
    const candidates = []
    const expiredEvidence = []
    for (const listed of await store.list(this.site.id)) {
      if (listed.corrupt || !listed.checkpointId) continue
      // Expired records load as evidence (allowExpired) so identity
      // can be proven before expiry is judged: skipping them here
      // would let an expired uncertain turn be resent as fresh
      // after a restart. A load failure is never cached as absent:
      // only a file deleted between list and load is absent, every
      // other failure fails closed and lookupDone stays false, so
      // the next lookup re-scans instead of trusting a permanent
      // negative verdict.
      let candidate
      try {
        candidate = await store.load(this.site.id, listed.checkpointId,
          { allowExpired: true })
      } catch (error) {
        if (error?.checkpointCode === "BROWSER_CHECKPOINT_NOT_FOUND") continue
        throw error
      }
      if (!this.checkpointBelongsTo(candidate, profile, identity)) continue
      if (listed.expired) {
        // Expiry refuses resume; it does not erase the proof a
        // turn may have landed. A reconciliation-bound checkpoint
        // or internal-resume evidence (H66-1: a completed
        // chunk-part, a ready repair stamp) fails closed precisely
        // (the tracker keeps its ID, so repeat lookups refuse the
        // same way) instead of being skipped for a fresh
        // dispatchable checkpoint. An expired clean boundary is
        // prune-able and allows a fresh start.
        if (requiresReconciliation(candidate)
          || isInternalResumeEvidence(candidate))
          expiredEvidence.push(candidate)
        continue
      }
      candidates.push(candidate)
    }
    // Restart selection is safety- then lineage-aware, never
    // latest-wins (H84-1). A reconciliation-bound record
    // (dispatched-uncertain, dispatch-pending, dispatched/unknown
    // stall) outranks every dispatchable record however new: a
    // newer ready checkpoint must never hide an unrecorded
    // dispatch outcome behind a resend. Next, a leaf (non-parent)
    // outranks its parent in either direction: a completed child
    // is the exact-retry guard for the turn its stale ready parent
    // would resend, while a live child of a completed/switched
    // parent is the current turn and must not be bricked by the
    // retired parent. Internal-resume evidence then outranks plain
    // records, live outranks terminal among unrelated leaves, and
    // only then does recency decide.
    // C32-5: expired evidence superseded by a live successor
    // child does not brick lookup; only unsuperseded expired
    // evidence refuses.
    const successorParents = new Set(candidates
      .map((candidate) => candidate.parentCheckpointId).filter(Boolean))
    const blockingExpired = expiredEvidence.find((candidate) =>
      !successorParents.has(candidate.checkpointId))
    if (blockingExpired) {
      tracker.checkpointId = blockingExpired.checkpointId
      throw expiredEvidenceError(blockingExpired)
    }
    const parentIds = successorParents
    const rank = (candidate) => [
      requiresReconciliation(candidate) ? 0 : 1,
      parentIds.has(candidate.checkpointId) ? 1 : 0,
      isInternalResumeEvidence(candidate) ? 0 : 1,
      ["completed", "switched"].includes(candidate.phase) ? 1 : 0,
      -candidate.updatedAt, -candidate.createdAt
    ]
    candidates.sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)]
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]
      return a.checkpointId < b.checkpointId ? -1 : 1
    })
    const best = candidates[0] ?? null
    if (best && candidates.length > 1)
      this.lastCheckpointLookupSelection = {
        innerStage: "checkpoint-selection",
        where: "durable checkpoint store for this conversation",
        why: requiresReconciliation(best)
          ? "a reconciliation-bound checkpoint outranks every dispatchable record, so an unrecorded dispatch outcome is never hidden behind a resend"
          : parentIds.size
            ? "the leaf successor outranks its parent checkpoint, so neither a completed exact-retry guard nor a live child turn is hidden by the retired parent"
            : "the safest, then newest, checkpoint for this conversation was selected",
        checkpointId: best.checkpointId, phase: best.phase,
        candidateCount: candidates.length,
        nextStep: requiresReconciliation(best)
          ? "do-not-resend: reconcile the selected checkpoint from tab evidence before any new dispatch"
          : "continue from the selected checkpoint; do not dispatch from a superseded parent record"
      }
    tracker.lookupDone = true
    if (best) tracker.checkpointId = best.checkpointId
    return best
  }
  // The one resume verdict for a durable checkpoint against the
  // presented history. verdict.requiresReconciliation is the gate:
  // dispatch-pending (stamped before submit, outcome unrecorded
  // after a restart), dispatched-uncertain, and paused turns whose
  // stall dispatchState is dispatched/uncertain must reconcile from
  // tab evidence before any submit; exact history alone never proves
  // a resend safe. Callers route on this, never on phase guesses.
  checkpointVerdict(checkpoint, profile, identity, keys, messages) {
    const tail = messages?.at(-1)
    return verifyResume(checkpoint, {
      siteId: this.site.id, profileId: profile, modelId: identity.model,
      messageKeys: keys, tailRole: tail?.role ?? null,
      tailToolCallId: tail?.tool_call_id ?? null, now: this.stallNow()
    })
  }
  checkpointRequiresReconciliation(checkpoint, profile, identity, keys, messages) {
    if (!checkpoint) return false
    return this.checkpointVerdict(
      checkpoint, profile, identity, keys, messages).requiresReconciliation
  }
  // Arena dispatch boundary: routeArenaRequest over real runtime
  // state only. Mapped means a complete reviewed selector map
  // (requireChatMapping) plus the sections evidenced by cached
  // catalogue scopes for this profile; with no cached catalogue a
  // complete map covers only the selectable Text/Code candidates,
  // never Search/Auto/Agent/Side-by-Side. Locked comes from the
  // cached catalogue rows, challenge from the live challenge gate /
  // paused stall tracker. Production Arena has no reviewed map, so
  // every section is unmapped and dispatch fails closed here, before
  // any tab, catalogue or submit work. A section switch is decided
  // only between turns; chatTurn then executes/verifies it through
  // the section switcher wiring (arena-switch-wiring.mjs), which
  // fails closed while no signed-in section map/driver exists and
  // announces a switch only after it actually lands.
  arenaRoutingDecision(profile, request, identity, toolPolicy) {
    if (this.site.id !== "arena") return null
    let mappingError = null
    if (!this.arenaCandidate) {
      try { requireChatMapping(this.selectors) }
      catch (error) { mappingError = error }
    }
    // Exact taxonomy scopes only: an invented mode/modality/provider
    // combination is not section evidence and never merges into a
    // real section's catalogue (a slot-scoped or Agent-scoped list
    // must not evidence Chat+Text labels).
    const sectionForScope = (scope) => {
      if (!scope || typeof scope !== "object") return null
      if (scope.site !== undefined && scope.site !== null
          && String(scope.site).trim().toLowerCase() !== "arena")
        return null
      const mode = String(scope.mode ?? "").trim().toLowerCase()
        .replace(/[-_]+/g, " ").replace(/\s+/g, " ")
      const modality = String(scope.modality ?? "").trim().toLowerCase()
        .replace(/[-_]+/g, " ").replace(/\s+/g, " ")
      const provider = scope.provider === undefined
        || scope.provider === null || scope.provider === ""
        ? null : scope.provider
      if (mode === "chat" && provider === null) {
        if (modality === "text") return "text"
        if (modality === "code") return "code"
        if (modality === "web search") return "search"
        if (["auto", "image", "video"].includes(modality)) return modality
        return null
      }
      if (mode === "side by side" && modality === "text"
          && [null, "slot-a", "slot-b"].includes(provider))
        return "side-by-side"
      if (mode === "agent" && modality === "" && provider === null)
        return "agent"
      return null
    }
    this.pruneExpiredCatalogues()
    const cachedSections = new Set(), lockedSections = new Set()
    // Observed per-section picker labels from cached catalogues: the
    // membership evidence routeArenaRequest requires before a named
    // or router label may dispatch in a section.
    const sectionLabels = {}
    for (const cached of this.catalogues.values()) {
      if (cached.profile !== profile) continue
      const section = sectionForScope(cached.scope)
      if (!section) continue
      // Only a complete catalogue is membership/mapped evidence; a
      // partial list proves neither the section nor its labels.
      if (cached.models?.catalogue?.complete !== true) continue
      const rows = [...cached.models.values()]
      // Every row must carry the catalogue's own scope: a row
      // scoped to another section taints the whole catalogue as
      // evidence for this section.
      if (rows.some((row) =>
          sectionForScope(row.identity ?? row.scope) !== section))
        continue
      cachedSections.add(section)
      // Duplicates are preserved, never deduplicated into clean
      // evidence: routing refuses duplicate catalogue labels.
      sectionLabels[section] = [
        ...(sectionLabels[section] ?? []),
        ...rows.map((row) => row.name)
          .filter((name) => typeof name === "string" && name)
      ]
      if (rows.length && rows.every((row) =>
        row.locked === true || row.disabled === true || row.upgrade === true))
        lockedSections.add(section)
    }
    let row = null
    try {
      const catalogue = this.catalogueContaining(profile, identity.model)
      row = catalogue ? this.resolveCatalogueModel(catalogue, identity.model) : null
    } catch { row = null }
    const modelLabel = typeof row?.name === "string" && row.name ? row.name : null
    const lockedModelLabels = modelLabel
      && (row.locked === true || row.disabled === true || row.upgrade === true)
      ? [modelLabel] : []
    // Closed gate pages are stale evidence, not a live challenge:
    // routing must not fail closed as captcha forever after the
    // challenged window closed. A live gate page or a paused
    // challenge tracker still fails closed with the exact next
    // step (solve it in the browser window; never bypassed).
    const challenge = challengeGateLive(this.challengeGates.get(profile))
      || [...this.stallTrackers.values()].some((tracker) =>
        tracker.profile === profile && tracker.paused === "challenge")
    const pool = this.pools.get(profile)
    const entry = pool && identity.key
      ? [...pool.entries.values()].find((candidate) =>
          candidate.scope === `${identity.agent}\0${identity.key}`
          || candidate.id === identity.key) ?? null
      : null
    const currentSection = typeof entry?.arenaSection === "string"
      ? entry.arenaSection : null
    // Awaiting a host tool result is not between-turns for section
    // switching: the tool result belongs to the section/model that
    // issued the call, so a switch mid-loop must refuse (routing and
    // wiring both gate on this state). A stay in the same section
    // still verifies and dispatches the tool-result turn.
    const arenaTurnState = entry?.busy
      ? (entry.submitted ? "generating" : "composing")
      : (entry?.awaitingToolCallId || entry?.awaitingToolCallName
          || entry?.toolTurnState?.pending)
        ? "awaiting-tool-result" : "between-turns"
    // Explicit owner choice rides host metadata only, in one bounded
    // shape; anything malformed or self-contradicting across dual
    // namespaces/spellings fails closed as an invalid hint instead
    // of being silently dropped, guessed or resolved by precedence.
    const explicitChoice = arenaExplicitSectionChoice(request.metadata)
    let ownerChoice = null
    if (explicitChoice?.invalid && explicitChoice.source === "owner-choice") {
      return Object.freeze({
        action: "fail-closed", code: "INVALID_ARENA_ROUTING_HINT",
        targetSection: currentSection, section: null, modelLabel,
        modelKind: null, backendModelClaim: false, substitution: "none",
        dispatchAllowed: false, announcement: null,
        reason: "arenaOwnerChoice must be {section and/or modelLabel, explicit:true} with agreeing spellings",
        identity: Object.freeze({ section: currentSection, scopeKey: null,
          newScopeRequired: false, checkpointReusable: false })
      })
    }
    if (explicitChoice?.ownerExplicit === true) {
      ownerChoice = { explicit: true,
        ...(explicitChoice.section
          ? { section: explicitChoice.section } : {}),
        ...(explicitChoice.modelLabel
          ? { modelLabel: explicitChoice.modelLabel } : {}) }
    }
    // A scoped catalogue row (ui2 identity) is itself an explicit
    // section+label choice: the same label in Text and Code names
    // two scoped identities and must not read as ambiguous.
    const rowSectionEarly = row
      ? sectionForScope(row.identity ?? row.scope) : null
    if (!ownerChoice && modelLabel && rowSectionEarly)
      ownerChoice = { explicit: true, section: rowSectionEarly,
        modelLabel }
    const tailText = [...request.messages].reverse()
      .find((message) => message.role === "user")?.content
    const decision = routeArenaRequest({
      metadata: request.metadata,
      ...(ownerChoice ? { ownerChoice } : {}),
      ...(modelLabel ? { explicitModelLabel: modelLabel } : {}),
      ...(toolPolicy?.enabled && toolPolicy.tools?.length
        ? { tools: toolPolicy.tools } : {}),
      // The text heuristic never hijacks a turn with a selected
      // catalogue model: that selection already names its section.
      ...(!modelLabel && typeof tailText === "string" && tailText
        ? { text: tailText } : {}),
      lockedModelLabels,
      current: {
        section: currentSection,
        turnState: arenaTurnState,
        conversationId: identity.key ?? null,
        checkpointSection: currentSection
      },
      availability: {
        mappedSections: mappingError ? []
          : this.arenaCandidate ? ["text", "code"]
          : cachedSections.size ? [...cachedSections] : ["text", "code"],
        lockedSections: [...lockedSections],
        sectionLabels,
        challenge
      }
    })
    // Candidate Arena dispatch requires a validated catalogue model
    // for this profile in a complete section catalogue. Without one
    // the driver would dispatch under whatever model the page happens
    // to show — a silent substitution. Fail closed before any tab
    // work; liveChatVerified stays false either way.
    if (this.arenaCandidate && decision.dispatchAllowed
        && (!modelLabel || !cachedSections.has(decision.targetSection))) {
      return Object.freeze({ ...decision, action: "fail-closed",
        code: "ARENA_SECTION_UNMAPPED", dispatchAllowed: false,
        announcement: null,
        reason: "Arena candidate driver has no validated catalogue model for this profile in the target section; connect and discover models first, nothing was substituted",
        currentSection, turnState: arenaTurnState, explicitChoice,
        mappingRequired: "BROWSER_MAPPING_REQUIRED: Arena candidate structural driver is not live-verified (liveChatVerified false) and no complete catalogue for this profile validates the selected model; nothing was dispatched" })
    }
    // A routed target that contradicts the selected catalogue row
    // (owner label != selected label, or target section != the row's
    // scoped section) would dispatch a different model/section than
    // the decision announces: fail closed, never substitute. The
    // announced Code->Text fallback is the one sanctioned crossing.
    const rowSection = row ? sectionForScope(row.identity ?? row.scope) : null
    const conflict = decision.dispatchAllowed && (
      (ownerChoice?.modelLabel && modelLabel
        && ownerChoice.modelLabel !== modelLabel)
        ? "explicit owner model label does not match the selected catalogue model; select that label's model explicitly, nothing was substituted"
        : (rowSection && decision.targetSection !== rowSection
          && !(decision.substitution === "announced-fallback"
            && decision.targetSection === "text"))
          ? `selected model is scoped to Arena section ${rowSection}, not ${decision.targetSection}; select a model from the target section explicitly, nothing was substituted`
          : null)
    if (conflict) {
      return Object.freeze({ ...decision, action: "fail-closed",
        code: "ARENA_ROUTING_HINT_CONFLICT", dispatchAllowed: false,
        announcement: null, reason: conflict })
    }
    const enriched = Object.freeze({ ...decision,
      currentSection,
      turnState: arenaTurnState,
      explicitChoice })
    return mappingError && decision.code === "ARENA_SECTION_UNMAPPED"
      ? Object.freeze({ ...enriched,
          mappingRequired: String(mappingError.message || "") })
      : enriched
  }
  // Ensure a verified checkpoint exists before dispatch. An existing
  // checkpoint must verify exactly against the presented history
  // (verifyResume): mismatch fails closed with the precise code,
  // except a host fresh-start reusing its key for a new transcript
  // while nothing is paused/uncertain, which supersedes with a
  // parent-linked checkpoint instead of bricking the session.
  async ensureCheckpoint(profile, identity, entry, keys, messages) {
    // Agent-only lineage proof needs the presented keys on the
    // identity; callers that pass them separately still bind.
    if (!identity.keys?.length && keys?.length)
      identity = { ...identity, keys }
    const tracker = this.tracker(profile, identity)
    const store = this.store()
    let checkpoint = await this.lookupCheckpoint(profile, identity)
    // Durable internal phase vs in-memory state machine: a landed/
    // queued marker/guard/chunk repair whose state machine is gone
    // (host restart) must never be laundered into a fresh host
    // dispatch of the exact request. In-process resume (matching
    // toolTurnState) proceeds; uncertain phases proceed to tab
    // reconciliation, which then fails closed on a landed repair
    // answer; a new deliberate message (history grows) continues.
    const internalKind = checkpoint?.internalPhase?.kind ?? null
    const internalResume = INTERNAL_RESUME_KINDS.includes(internalKind)
    const stateMatches = !!(entry?.toolTurnState
      && sameKeys(entry.toolTurnState.keys, keys)
      && (entry.toolTurnState.pending || entry.toolTurnState.landedText))
    const refuseInternal = () => {
      throw this.tagStall(new Error(
        `BROWSER_TURN_UNCERTAIN: an internal ${internalKind} turn was recorded durably but its state machine cannot be resumed after restart; it was not returned as the final answer and the exact request will not be resent; send a new deliberate message to continue`),
        checkpoint, { repairExhausted: true, internalKind,
          internalPhase: checkpoint.internalPhase })
    }
    if (checkpoint?.phase === "completed") {
      const verdict = this.checkpointVerdict(
        checkpoint, profile, identity, keys, messages)
      const stored = checkpoint.history
      const prefixOfStored = Array.isArray(keys) && keys.length > 0
        && stored.messageHashes?.length === stored.messageCount
        && keys.length === stored.messageCount - 1
        && keys.every((key, index) => key === stored.messageHashes[index])
      if (internalResume && !stateMatches
        && (["exact", "expected"].includes(verdict.historyState)
          || prefixOfStored))
        refuseInternal()
      // H78-3: a completed checkpoint proves the presented turn
      // already landed (a recorded answer exists). Superseding it
      // unconditionally minted a fresh dispatchable checkpoint for
      // an exact retry, so the landed turn was resent as fresh
      // after a restart (the in-process cached retry never reaches
      // here). Refuse the exact retry precisely: presented keys
      // equal to the checkpointed history ("exact"), equal to the
      // dispatched request ("expected"), or the checkpointed
      // history minus its final recorded turn (history stored
      // including the assistant key, presented without it; only
      // provable while the full hash tail is stored). A live
      // internal state machine for this exact turn still resumes
      // (stateMatches), a deliberate model change still
      // supersedes, and a new deliberate message (history grows
      // past the completed turn) or a fresh transcript reusing
      // the key still supersedes below.
      const recordedAnswer = stored.answerCount > 0
        || stored.answerHashes?.length > 0
      const exactRetry = recordedAnswer && !stateMatches
        && !verdict.mismatches.includes("BROWSER_CHECKPOINT_MODEL_MISMATCH")
        && (["exact", "expected"].includes(verdict.historyState)
          || prefixOfStored)
      if (exactRetry)
        throw this.tagStall(new Error(
          "BROWSER_CHECKPOINT_TERMINAL: this exact request already completed and its answer landed; it will not be superseded or resent as fresh; send a new deliberate message including the completed answer, or start a new conversation explicitly"),
          checkpoint, {
            innerStage: "checkpoint-completed-exact-retry",
            where: "durable checkpoint for this conversation",
            why: "the completed checkpoint records a landed answer for exactly the presented history, so a fresh checkpoint would dispatch the same turn again",
            dispatchState: "dispatched", dispatchAttempted: true,
            automaticRetry: false,
            nextStep: "do-not-resend: continue with a new deliberate message that includes the completed answer in the history, or start a new conversation explicitly"
          })
      tracker.parentCheckpointId = checkpoint.checkpointId
      tracker.checkpointId = null
      checkpoint = null
    }
    if (checkpoint?.phase === "switched") {
      throw this.tagStall(new Error(
        "BROWSER_CHECKPOINT_TERMINAL: this task was explicitly switched to another site/model; continue it there or start a new conversation"),
        checkpoint)
    }
    // The verdict travels with the tracker/entry so the restart path
    // routes on requiresReconciliation itself: dispatch-pending and
    // paused-dispatched checkpoints reconcile from tab evidence
    // before submit and are never superseded or resent as fresh.
    tracker.requiresReconciliation = false
    if (entry) entry.checkpointRequiresReconciliation = false
    if (checkpoint) {
      const verdict = this.checkpointVerdict(
        checkpoint, profile, identity, keys, messages)
      tracker.requiresReconciliation = verdict.requiresReconciliation
      if (entry) entry.checkpointRequiresReconciliation =
        verdict.requiresReconciliation
      if (!verdict.ok) {
        // H71-4: an explicit rollover seeds a new conversation, so
        // a clean same-identity checkpoint (proven by key hash or
        // original/effective lineage in checkpointBelongsTo) is
        // parent-linked and superseded instead of bricking the
        // rollover on the expected history mismatch. Uncertain,
        // paused and internal-resume checkpoints are never
        // superseded: their verdict refusal stands exactly.
        const supersedable = (identity.freshStart
            || (identity.compactionRollover && !internalResume))
          && !verdict.requiresReconciliation
          && ["preflight", "ready", "awaiting-tool-result", "failed-resumable"].includes(checkpoint.phase)
          && verdict.mismatches.every((code) =>
            code === "BROWSER_CHECKPOINT_HISTORY_MISMATCH"
            || code === "BROWSER_CHECKPOINT_MODEL_MISMATCH")
        if (!supersedable) {
          const code = verdict.mismatches[0] || "BROWSER_CHECKPOINT_CONFLICT"
          throw this.tagStall(new Error(
            `${code}: the presented history does not match the durable checkpoint; nothing was dispatched or replayed`),
            checkpoint)
        }
        tracker.parentCheckpointId = checkpoint.checkpointId
        tracker.checkpointId = null
        tracker.requiresReconciliation = false
        if (entry) entry.checkpointRequiresReconciliation = false
        checkpoint = null
      } else if (internalResume && !stateMatches
        && ["exact", "expected"].includes(verdict.historyState)
        && !verdict.requiresReconciliation) {
        // A reconciliation-bound internal turn proceeds to tab
        // evidence instead: landed repair answers fail closed there,
        // an exact draft proves not-dispatched, ambiguity refuses.
        refuseInternal()
      }
    }
    if (!checkpoint) {
      const createInput = {
        siteId: this.site.id, profileId: profile,
        // H62-1: never mint under the managed entry id. An agent-only
        // host never re-presents that id, so the checkpoint was
        // unfindable after a restart and the uncertain turn was
        // resent as fresh. The empty key is what lookupCheckpoint
        // hashes for keyless identities; model+lineage proof there
        // keeps distinct keyless conversations apart, and a later
        // managed-conversationId presentation alias-matches it.
        conversationKey: identity.key || "",
        agent: identity.agent || "", modelId: identity.model,
        phase: "preflight",
        messageKeys: keys.slice(0, -1), expectedMessageKeys: keys,
        answerHashes: [...(entry?.answerHashes ?? [])],
        answerCount: entry?.answers ?? 0,
        pendingToolCall: entry?.awaitingToolCallId && entry?.awaitingToolCallName
          ? { id: entry.awaitingToolCallId, name: entry.awaitingToolCallName } : null,
        parentCheckpointId: tracker.parentCheckpointId
      }
      // H84-3: capacity pressure frees exactly the slots each
      // failed create proves it needs, one terminal guard at a
      // time. The old prune deleted EVERY completed/switched
      // checkpoint site-wide, erasing other conversations'
      // exact-retry and switched guards so their landed turns
      // could be resent as fresh. Expired terminal records go
      // first, then the oldest; this conversation's parent guard
      // and internal-resume evidence (H66-1) are kept while any
      // other candidate exists, and paused/uncertain/corrupt
      // records are never pruned here.
      for (let attempt = 0; ; attempt++) {
        try {
          checkpoint = await store.create(createInput)
          break
        } catch (error) {
          if (error?.checkpointCode !== "BROWSER_CHECKPOINT_CAPACITY"
            || attempt >= 8) throw error
          const candidates = (await store.list(this.site.id))
            .filter((listed) => !listed.corrupt && listed.checkpointId
              && ["completed", "switched"].includes(listed.phase)
              && !listed.internalResumeEvidence)
            .sort((a, b) =>
              (b.expired ? 1 : 0) - (a.expired ? 1 : 0)
              || (a.checkpointId === tracker.parentCheckpointId ? 1 : 0)
                - (b.checkpointId === tracker.parentCheckpointId ? 1 : 0)
              || (a.updatedAt ?? 0) - (b.updatedAt ?? 0)
              || (a.checkpointId < b.checkpointId ? -1 : 1))
          if (!candidates.length) throw error
          const victim = candidates[0]
          await store.remove(this.site.id, victim.checkpointId)
          this.lastCheckpointCapacityPrune = {
            innerStage: "checkpoint-capacity-prune",
            where: "durable checkpoint store for this site",
            why: "checkpoint creation hit the per-site capacity bound, so exactly one terminal guard was pruned to free the one slot this create needs; every other conversation's guard was kept",
            checkpointId: victim.checkpointId, phase: victim.phase,
            expired: !!victim.expired,
            remainingTerminalGuards: candidates.length - 1,
            nextStep: "no action: creation retries once per pruned guard; if capacity still refuses, finish or explicitly delete a stored task instead of pruning more guards"
          }
        }
      }
      tracker.checkpointId = checkpoint.checkpointId
      tracker.lookupDone = true
    }
    if (entry) {
      entry.checkpointId = checkpoint.checkpointId
      entry.checkpointProfile = profile
      entry.checkpointIdentity = identity
    }
    return checkpoint
  }
  async checkpointTransition(profile, identity, checkpoint, phase, patch = {}) {
    // Compare-and-swap on the exact checkpoint version this
    // decision was based on (same pattern as stall.mjs): without
    // it, store.update retry-merges a stale phase/stall patch over
    // a concurrent writer's dispatched-uncertain record through a
    // legal edge (dispatched-uncertain -> ready/paused-challenge)
    // and erases the uncertainty, allowing a duplicate send. A CAS
    // mismatch fails closed as BROWSER_CHECKPOINT_CONFLICT with
    // innerStage checkpoint-cas on the first read and every retry;
    // the caller re-reads and re-decides with uncertainty intact.
    const next = await this.store().transition(
      this.site.id, checkpoint.checkpointId, phase, patch,
      { expectedSequence: checkpoint.sequence })
    this.tracker(profile, identity).checkpointId = next.checkpointId
    return next
  }
  // Persist the challenge pause as soon as a challenge is seen, so a
  // host timeout/restart mid-pause still resumes exactly (C32-1).
  // Persists are chained on the entry and snapshot `submitted` at
  // signal time: a pre-submit persist queued before the click must
  // never land after (and overwrite) the submit upgrade, and a
  // challenge flapping back after submit must upgrade a paused
  // not-dispatched record to dispatched. The old persist only acted
  // on dispatch-pending, so the flap left not-dispatched durable
  // and a crash after submit resurrected a resendable duplicate
  // send. `upgradeOnly` (the onSubmit hook) only fixes an existing
  // paused not-dispatched record; a plain dispatch-pending submit
  // with no challenge seen invents no pause. A genuinely
  // undispatched pause is left exactly resendable.
  // H71-1: the success path never awaits this persist, so a queued
  // persist whose lookup was delayed could land during the NEXT
  // turn on the reused entry/checkpoint and overwrite that turn's
  // dispatch-pending or paused not-dispatched record with the
  // stale turn's snapshot (a not-dispatched claim behind a real
  // submit is a duplicate-send invite). The persist therefore
  // captures the turn generation, checkpoint ID, presented keys
  // and dispatch count at signal time and refuses as an exact
  // no-op when the checkpoint it finds is no longer that turn's:
  // a replaced checkpoint or a history that no longer lineage-
  // matches the captured keys is always stale, and a generation/
  // dispatch advance blocks any not-dispatched claim (the one
  // submit a pre-submit signal may legitimately precede is
  // allowed, and a dispatched upgrade on the same lineage stays
  // truthful for an exact retry of the same turn).
  queueChallengeStallPersist(profile, identity, entry,
    { captchaWaitMs = CAPTCHA_WAIT_MS, deadline = null,
      upgradeOnly = false } = {}) {
    const submitted = entry?.submitted === true
    const turnGeneration = entry?.stallPersistTurnGeneration ?? null
    const capturedCheckpointId = entry?.checkpointId
      ?? this.tracker(profile, identity).checkpointId ?? null
    const capturedKeys = Array.isArray(identity.keys)
        && identity.keys.length ? [...identity.keys]
      : Array.isArray(entry?.inFlightKeys) && entry.inFlightKeys.length
        ? [...entry.inFlightKeys] : null
    const capturedDispatches = Number.isInteger(entry?.dispatches)
      ? entry.dispatches : null
    const refuseStale = (reason) => {
      this.lastStallPersistRefusal = {
        innerStage: "gate-challenge",
        reason,
        where: "durable checkpoint for the turn that signalled "
          + "the challenge",
        nextStep: "no action: the stale challenge-stall persist "
          + "was refused as a no-op and the current turn's "
          + "checkpoint record was left unchanged; do not resend "
          + "the earlier turn from this record"
      }
    }
    const staleReason = (current) => {
      if (capturedCheckpointId
        && current.checkpointId !== capturedCheckpointId)
        return "checkpoint-replaced"
      const lineageProven = !!(capturedKeys && current.history
        && this.checkpointLineageMatches(current,
          { ...identity, keys: capturedKeys,
            model: identity.model ?? current.modelId }))
      if (capturedKeys && current.history && !lineageProven)
        return "checkpoint-history-advanced"
      const generationAdvanced = turnGeneration !== null
        && entry.stallPersistTurnGeneration !== turnGeneration
      const dispatchesAdvanced = capturedDispatches !== null
        && Number.isInteger(entry.dispatches)
        && entry.dispatches
          > capturedDispatches + (submitted ? 0 : 1)
      if (!generationAdvanced && !dispatchesAdvanced) return null
      // Same-lineage dispatched truth (paused upgrade, or a
      // dispatched pause) remains exact for this turn even across
      // an exact-retry generation; only a not-dispatched claim
      // from a stale snapshot is refused, and without lineage
      // proof nothing stale may write at all.
      if (lineageProven && submitted) return null
      if (lineageProven && current.phase !== "dispatch-pending")
        return null
      return generationAdvanced
        ? "turn-generation-advanced" : "dispatch-count-advanced"
    }
    const run = async () => {
      // A newer turn already claimed this entry for different
      // keys: refuse before the lookup can touch its checkpoint.
      if (turnGeneration !== null
        && entry.stallPersistTurnGeneration !== turnGeneration
        && capturedKeys && Array.isArray(entry.inFlightKeys)
        && entry.inFlightKeys.length
        && !sameKeys(entry.inFlightKeys, capturedKeys)) {
        refuseStale("turn-generation-advanced")
        return
      }
      for (let attempt = 0; ; attempt++) {
        const current = await this.lookupCheckpoint(profile, identity)
        if (!current) return
        const stale = staleReason(current)
        if (stale) { refuseStale(stale); return }
        const now = this.stallNow()
        const stallDeadline = now
          + (deadline ? deadline.challengeRemainingMs() : captchaWaitMs)
        try {
          if (current.phase === "dispatch-pending" && !upgradeOnly) {
            await this.checkpointTransition(profile, identity, current,
              "paused-challenge", {
                stall: {
                  kind: "challenge",
                  atPhase: submitted ? "during-generation" : "before-send",
                  dispatchState: submitted
                    ? "dispatched" : "not-dispatched",
                  since: now, deadline: stallDeadline
                },
                lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
              })
          } else if (current.phase === "paused-challenge" && submitted
            && (!current.stall
              || current.stall.dispatchState === "not-dispatched")) {
            // Flap/submit upgrade: submission is proven in this
            // process, so the durable record must stop claiming
            // not-dispatched before any crash can resurrect it as
            // resendable. Keep the original pause start.
            await this.checkpointTransition(profile, identity, current,
              "paused-challenge", {
                stall: {
                  kind: "challenge",
                  atPhase: "during-generation",
                  dispatchState: "dispatched",
                  since: current.stall?.since ?? now,
                  deadline: stallDeadline
                },
                lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
              })
          }
          return
        } catch (error) {
          // A concurrent writer moved the checkpoint first: re-read
          // and re-decide once from the stored state (uncertainty
          // intact) instead of overwriting it or giving up.
          if (attempt >= 1
            || !(error?.casConflict || error?.sequenceConflict))
            throw error
        }
      }
    }
    const prior = entry.stallPersistPromise ?? Promise.resolve()
    entry.stallPersistPromise = prior.catch(() => {}).then(run)
      .catch((error) => {
        // Exact why/where/innerStage/next step: a failed upgrade
        // can leave a stale not-dispatched record behind a real
        // submit, so the guidance is do-not-resend, never retry.
        const detail = String(error?.message || error).slice(0, 200)
        this.lastCheckpointError =
          `challenge stall persist failed at gate-challenge `
          + `(innerStage gate-challenge): ${detail}; where: durable `
          + `checkpoint for this turn; next step: do not resend this `
          + `turn; check the site tab/thread and reconcile from tab `
          + `evidence before any new dispatch`
        const recorded = new Error(
          `BROWSER_CAPTCHA_REQUIRED: challenge stall persist failed `
          + `at gate-challenge; do not resend this turn; check the `
          + `site tab/thread and reconcile from tab evidence before `
          + `any new dispatch`)
        Object.defineProperties(recorded, {
          innerStage: { value: "gate-challenge", configurable: true },
          challengeWaiting: { value: true, configurable: true },
          nextStep: { value: "do-not-resend: check the site "
            + "tab/thread and reconcile from tab evidence before "
            + "any new dispatch", configurable: true }
        })
        return this.bugRecord({
          operation: "chat", stage: "chat-dispatch",
          outcome: "failed", error: recorded,
          detail: { innerStage: "gate-challenge" }
        }).catch(() => {})
      })
    return entry.stallPersistPromise
  }
  checkpointHistory(keys, entry, expectedKeys = null) {
    return {
      messageCount: keys.length,
      messageHashes: keys.slice(-512),
      historyHash: historyHashOf(keys),
      expectedHash: expectedKeys ? historyHashOf(expectedKeys) : null,
      answerCount: entry?.answers ?? 0,
      answerHashes: [...(entry?.answerHashes ?? [])].slice(-128)
    }
  }
  // Hash-only internal-phase stamp for one internal/host dispatch:
  // kind, bounded repair/send counts, chunk coordinates and the
  // prompt hash (normalized like the draft proof). No prose.
  promptHashOf(prompt) {
    return typeof prompt === "string" && prompt
      ? digest(prompt.replace(/\r\n?/g, "\n").replace(/\s+$/, "")) : null
  }
  internalPhaseStamp(state, item, prompt, sends) {
    return internalPhaseFrom({
      kind: item.kind,
      markerRepairs: state.markerRepairs, guardRepairs: state.guardRepairs,
      ackRepairs: state.ackRepairs, sends,
      part: item.part ?? null,
      partCount: state.chunk?.manifest.partCount ?? null,
      promptHash: this.promptHashOf(prompt)
    })
  }
  // A provably-not-dispatched internal turn may only resume its
  // in-memory state machine; after a restart the exact request
  // fails closed instead of dispatching the host prompt/draft.
  assertInternalResumable(entry, keys, checkpoint) {
    const kind = checkpoint?.internalPhase?.kind ?? null
    if (!INTERNAL_RESUME_KINDS.includes(kind)) return
    const state = entry?.toolTurnState
    if (state && sameKeys(state.keys, keys) && (state.pending || state.landedText))
      return
    throw this.tagStall(new Error(
      `BROWSER_TURN_UNCERTAIN: an internal ${kind} turn was recorded durably but its state machine cannot be resumed after restart; nothing was resent; send a new deliberate message to continue`),
      checkpoint, { repairExhausted: true, internalKind: kind,
        internalPhase: checkpoint.internalPhase })
  }
  // Record a tool-call/turn boundary durably (hashes only), then emit
  // the observer snapshot. A persistence failure is recorded and
  // surfaced on the snapshot, never silently swallowed into a claim
  // that the turn is resumable.
  async recordCheckpointBoundary(profile, identity, entry, keys, {
    pendingToolCall = null, phase = null, lastErrorCode = null, event = null,
    preservePendingToolCall = false, internalPhase = undefined,
    outcomeObserved = false, expectedSequence = null
  } = {}) {
    let checkpoint = await this.lookupCheckpoint(profile, identity)
    // H84-5: a boundary requested for a checkpoint that vanished
    // (capacity prune / explicit deletion) must fail precise,
    // never silently succeed: callers claimed a durable boundary
    // (repair stamp, turn-complete) that was never persisted.
    if (!checkpoint) {
      const error = new Error("BROWSER_CHECKPOINT_BOUNDARY_FAILED: the durable checkpoint vanished before its boundary could be recorded; success is not claimed and the turn will not be resent")
      Object.defineProperties(error, {
        innerStage: { value: "checkpoint-boundary", configurable: true },
        checkpointCode: { value: "BROWSER_CHECKPOINT_BOUNDARY_FAILED",
          configurable: true },
        automaticRetry: { value: false, configurable: true },
        nextStep: { value: "do-not-resend: check the site tab/thread for the landed answer, then send a new deliberate message", configurable: true }
      })
      throw error
    }
    // Checkpoint transition table has no dispatch-pending ->
    // awaiting-tool-result edge (lane 7 module, not edited here):
    // pass through ready, which is legal from both sides.
    if (!phase && pendingToolCall && checkpoint.phase === "dispatch-pending")
      checkpoint = await this.checkpointTransition(
        profile, identity, checkpoint, "ready", { stall: null, lastErrorCode: null })
    let next
    if (phase) {
      // Same reconciliation guard as store.recordBoundary, checked
      // on the draft inside update so a concurrent move is
      // re-proven on every retry, plus CAS on the version read
      // here (or the caller's pre-guard version): the phase branch
      // must never overwrite a dispatched-uncertain record, nor
      // clear other reconciliation proof (dispatch-pending, a
      // dispatched/uncertain stall record, a paused phase) into a
      // clean phase unless this process observed the landed
      // outcome. A target that itself stays reconciliation-bound
      // (dispatch-pending, a paused phase keeping its stall)
      // preserves the proof and is allowed.
      next = await this.store().update(this.site.id, checkpoint.checkpointId, (draft) => {
        if (draft.phase === "dispatched-uncertain"
          && phase !== "dispatched-uncertain")
          throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
            "an uncertain dispatched turn must be reconciled from tab evidence before a new boundary is recorded; it is never overwritten or resent",
            { innerStage: "checkpoint-cas", dispatchState: "uncertain",
              nextStep: "re-read the checkpoint and reconcile the uncertain turn from tab evidence before any new dispatch; do not resend it" })
        const pausedTarget = ["paused-challenge", "paused-login", "paused-terms"].includes(phase)
        if (!outcomeObserved && requiresReconciliation(draft)
          && !requiresReconciliation({
            phase, stall: pausedTarget ? draft.stall : null }))
          throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
            "this checkpoint still requires reconciliation from tab evidence; a new boundary was not recorded over it",
            { innerStage: "checkpoint-cas", dispatchState: "uncertain",
              nextStep: "re-read the checkpoint and reconcile the uncertain turn from tab evidence before any new dispatch; do not resend it" })
        draft.history = this.checkpointHistory(keys, entry)
        if (!preservePendingToolCall)
          draft.pendingToolCall = pendingToolCall
            ? { idHash: digest(pendingToolCall.id), name: pendingToolCall.name, argumentsHash: pendingToolCall.argumentsText ? digest(pendingToolCall.argumentsText) : null }
            : null
        draft.phase = phase
        // Landing in a paused phase must not erase the dispatch
        // proof the pause carries; every other boundary records a
        // landed outcome and clears it.
        if (!["paused-challenge", "paused-login", "paused-terms"].includes(phase))
          draft.stall = null
        // undefined preserves the durable stamp (repair-exhausted
        // evidence); an explicit stamp/null replaces/clears it.
        if (internalPhase !== undefined)
          draft.internalPhase = internalPhaseFrom(internalPhase)
        draft.lastErrorCode = lastErrorCode
      }, { expectedSequence: expectedSequence ?? checkpoint.sequence })
    } else {
      next = await this.store().recordBoundary(this.site.id, checkpoint.checkpointId, {
        messageKeys: entry.expected?.length ? entry.expected : keys,
        answerHashes: [...entry.answerHashes], answerCount: entry.answers,
        pendingToolCall,
        // This boundary is recorded only after the landed answer
        // was observed in this process (turn-complete / tool-call
        // boundary), which is what may clear reconciliation proof.
        outcomeObserved: true,
        // Host boundary clears the internal phase unless stamped.
        internalPhase: internalPhase ?? null
      })
    }
    this.tracker(profile, identity).checkpointId = next.checkpointId
    if (entry) entry.checkpointId = next.checkpointId
    if (event) this.emitCheckpoint(event, entry, {
      checkpointId: next.checkpointId, phase: next.phase, resumable: true,
      awaitingToolCallId: pendingToolCall?.id ?? null,
      awaitingToolCallName: pendingToolCall?.name ?? null
    })
    return next
  }
  // The one preflight: lane 7 runPreflight over the read-only
  // pageObservation. ui.preflightCheck is retired from the runtime
  // path (duplicate); its checks are subsumed except the site-error
  // count, which sendChat still enforces before submit.
  // expectedDrafts: exact composer contents that are provably ours
  // (previous dispatched prompt left in the composer, or this
  // turn's proven-undispatched draft). The composer must be empty
  // or hold exactly one of them; foreign text fails closed as
  // BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY and is never cleared.
  // There is deliberately no blanket empty-check bypass: a resume
  // flag alone must not let the fill clobber a user's draft.
  async turnPreflight(page, profile, identity, signal, { expectedDrafts = [], section: routedSection = null, catalogue = null } = {}) {
    // H84-5: a missing identity/page is a precise preflight
    // refusal, never a TypeError masking the real stop.
    if (!identity || typeof identity.model !== "string"
        || !page || page.isClosed?.())
      return { ok: false,
        code: !page || page.isClosed?.()
          ? "BROWSER_SESSION_TAB_CLOSED" : "BROWSER_PREFLIGHT_UNKNOWN",
        innerStage: "preflight",
        nextStep: "reconnect the site tab and retry deliberately; nothing was dispatched",
        dispatched: false, resumable: true,
        automaticRetry: false, checks: [] }
    if (this.arenaCandidate) {
      // Candidate preflight: every locator validates uniquely on
      // this page, signed-in, no Terms/challenge/quota, composer
      // empty or exactly our expected draft. Read-only.
      const driver = this.arenaCandidateDriver
      this.bindArenaProfile(profile)
      // H56-1: the routed targetSection (incl. the announced
      // Code->Text fallback) decides preflight, never the selected
      // row's scoped section; an unrouted/non-candidate section
      // fails closed exact instead of validating the wrong section.
      const section = routedSection
        ?? this.bugModel(identity.model, profile).section ?? "text"
      if (!["text", "code"].includes(section))
        return { ok: false, code: "BROWSER_ARENA_WRONG_SECTION",
          innerStage: "arena-preflight-section",
          nextStep: "select a model from the routed Arena section explicitly, then retry; nothing was dispatched",
          dispatched: false, resumable: true,
          automaticRetry: false, checks: [] }
      try {
        const snap = await driver.snapshot(page)
        if (snap?.challenge)
          return { ok: false, code: "BROWSER_CAPTCHA_REQUIRED",
            challengeWaiting: true, dispatched: false, resumable: true,
            automaticRetry: false, checks: [] }
        if (snap?.loginCount > 0)
          return { ok: false, code: "BROWSER_LOGIN_REQUIRED",
            dispatched: false, resumable: true, automaticRetry: false,
            checks: [] }
        const held = snap?.composer?.value ?? ""
        if (held.trim() && !expectedDrafts.some((draft) =>
          String(draft).trim() === held.trim()))
          return { ok: false,
            code: "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
            dispatched: false, resumable: true, automaticRetry: false,
            checks: [] }
        const verdict = await driver.validate(page, { section })
        if (!verdict.enabled)
          return { ok: false, code: "BROWSER_MAPPING_REQUIRED",
            dispatched: false, resumable: true, automaticRetry: false,
            checks: [], candidateFailures: verdict.failures }
        return { ok: true, code: null, dispatched: false,
          resumable: true, automaticRetry: false, checks: [] }
      } catch {
        return { ok: false, code: "BROWSER_PREFLIGHT_UNKNOWN",
          dispatched: false, resumable: true, automaticRetry: false,
          checks: [] }
      }
    }
    return runPreflight({
      probe: () => pageObservation(page, this.site, this.selectors, {
        modelId: identity.model,
        // The catalogue this turn already resolved its model from
        // is the availability proof; re-deriving it from the cache
        // alone read unknown (and refused dispatch) whenever that
        // catalogue was not cached, had expired, or was invalidated
        // between resolution and preflight, even though the exact
        // model was proven selectable moments earlier in this turn.
        // No catalogue supplied: the cache read stands, and an
        // absent/unknown membership still fails closed.
        catalogue: catalogue instanceof Map ? catalogue
          : this.catalogueContaining(profile, identity.model),
        expectedDrafts
      }),
      expectation: {
        siteId: this.site.id, modelId: identity.model,
        auth: "guest-ok", requireEmptyComposer: true
      },
      signal
    })
  }
  // Pause in-call for the human to clear a visible challenge.
  // pauseForChallenge persists the paused checkpoint first, surfaces
  // the browser (bringToFront), notifies once (sanitized), waits
  // bounded, and requires two clear reads. Expiry/abort throws
  // BROWSER_STALL_PAUSED_RESUMABLE with the checkpoint durable.
  async pauseChallenge({ profile, identity, entry, page, checkpoint, dispatchState, signal, waitMs, deadline = null }) {
    const tracker = this.tracker(profile, identity)
    tracker.paused = "challenge"
    tracker.lastStallAt = this.stallNow()
    tracker.consecutiveStalls++
    try {
      // Shared challenge credit (lane D): repeated pauses and flaps in
      // one host turn draw one captchaWaitMs pool in total.
      const boundedWaitMs = deadline
        ? Math.min(waitMs ?? deadline.challengeRemainingMs(),
            deadline.challengeRemainingMs())
        : waitMs ?? (this.options.captchaWaitMs || CAPTCHA_WAIT_MS)
      if (deadline && boundedWaitMs <= 0)
        throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
          checkpointId: checkpoint?.checkpointId, challengeWaiting: true,
          detail: "the shared human-challenge pause budget for this host turn is exhausted; the checkpoint is preserved and nothing was resent" })
      const endChallenge = deadline?.beginChallenge()
      let result
      try {
        result = await pauseForChallenge({
          store: this.store(), checkpoint, page,
          probeChallenge: () => hasVisibleChallenge(page),
          notify: async (payload) => this.notifyPause(true, entry, "challenge", payload),
          waitMs: boundedWaitMs,
          pollMs: this.stallPollMs, dispatchState, signal,
          clock: () => this.stallNow(),
          ...(this.stallSleep ? { sleep: this.stallSleep } : {})
        })
      } finally { endChallenge?.() }
      tracker.paused = null
      tracker.checkpointId = result.checkpoint.checkpointId
      this.notifyPause(false, entry, "challenge", { checkpointId: result.checkpoint.checkpointId })
      return result
    } finally {
      // Expiry/abort/budget-exhausted throws end the in-call pause:
      // the live tracker must not stay paused (the profile would
      // read busy/challenge forever). Resumability is carried by
      // the durable paused-challenge checkpoint, not this flag.
      if (tracker.paused === "challenge") tracker.paused = null
    }
  }
  async pauseRelogin({ profile, identity, entry, checkpoint, kind, code }) {
    const tracker = this.tracker(profile, identity)
    tracker.paused = "login"
    tracker.lastStallAt = this.stallNow()
    tracker.consecutiveStalls++
    try {
      const plan = await pauseForRelogin({
        store: this.store(), checkpoint, kind, clock: () => this.stallNow()
      })
      tracker.checkpointId = plan.checkpoint.checkpointId
      this.notifyPause(true, entry, "login", {
        checkpointId: plan.checkpoint.checkpointId, action: plan.action
      })
      // Preserve the exact stall message and dispatch proof from
      // pauseForRelogin: a missing/unknown dispatch state is
      // uncertain, never not-dispatched. Only a provably
      // undispatched turn may be sent again after sign-in; an
      // uncertain (or confirmed-dispatched, outcome unrecorded)
      // turn is reconciled from tab evidence and never resent, so
      // its guidance and next step say do-not-resend exactly and
      // carry no dispatchAttempted boolean when uncertain.
      const dispatchState = ["not-dispatched", "dispatched", "uncertain"]
        .includes(plan.checkpoint.stall?.dispatchState)
        ? plan.checkpoint.stall.dispatchState : "uncertain"
      const nextStep = dispatchState === "not-dispatched"
        ? "sign in manually in the open plugin browser window, then send the same turn again"
        : "do-not-resend: sign in manually in the open plugin browser window, then reconcile this turn from tab evidence before any new dispatch"
      const error = new Error(`${code}: ${plan.message} Next step: ${nextStep}.`)
      throw this.tagStall(error, plan.checkpoint, {
        loginPhase: "preflight", dispatchState, nextStep,
        automaticRetry: false,
        ...(dispatchState === "uncertain" ? {}
          : { dispatchAttempted: dispatchState === "dispatched" })
      })
    } finally {
      // This pause never waits in-call: it persists the durable
      // paused-login checkpoint and throws its resumable error.
      // Clear the live flag on every exit (including that throw
      // and a pauseForRelogin failure) so the profile does not
      // read busy forever; resume state stays in the checkpoint
      // and preflight success still clears the flag as before.
      if (tracker.paused === "login") tracker.paused = null
    }
  }
  // Respectful serial pacing before submit: pacingDecision only ever
  // delays an explicit dispatch; it never retries anything itself.
  async pacingWait(profile, identity, signal, deadline = null) {
    const tracker = this.tracker(profile, identity)
    // Submit instants are per profile, not per lane: a probe that
    // just dispatched on another tab of this account counts toward
    // the serial gap exactly like this conversation's own dispatch.
    const gateDispatchAt = this.challengeGates.get(profile)?.lastDispatchAt
    const lastDispatchAt = Math.max(
      tracker.lastDispatchAt ?? 0,
      Number.isFinite(gateDispatchAt) ? gateDispatchAt : 0) || null
    // K28-4: merge the profile hard-stop record so a fresh
    // conversation key waits out the same quiet period.
    const profilePacing = this.shared.profilePacing?.get(profile)
    const decision = pacingDecision({
      now: this.stallNow(), lastDispatchAt,
      lastStallAt: Math.max(tracker.lastStallAt ?? 0,
        profilePacing?.lastStallAt ?? 0) || null,
      consecutiveStalls: Math.max(tracker.consecutiveStalls,
        profilePacing?.consecutiveStalls ?? 0)
    })
    if (decision.waitMs > 0) {
      const boundedWait = deadline
        ? Math.min(decision.waitMs, Math.max(0, deadline.remainingMs()))
        : decision.waitMs
      if (this.stallSleep) await this.stallSleep(boundedWait)
      else await delay(boundedWait, undefined, { signal })
      signal?.throwIfAborted()
      deadline?.assert("dispatch-gate", { dispatched: false })
    }
    return decision
  }
  // Reconcile a possibly-dispatched turn from tab evidence only.
  // Landed completes, exact draft proves not-dispatched, site refusal
  // fails resumable, anything else keeps the uncertainty refusal.
  // Nothing here ever resends.
  async reconcileCheckpoint({ profile, identity, entry, page, checkpoint, prompt }) {
    const normalize = (text) => String(text ?? "").replace(/\r\n?/g, "\n").replace(/\s+$/, "")
    try {
      const expectedAnswers = entry?.answersAtDispatch ?? checkpoint.history.answerCount
      // Prior answer hashes are the thread binding; the checkpoint
      // copy covers restart, where the entry was just rehydrated.
      const priorHashes = entry?.answerHashes?.length
        ? entry.answerHashes : checkpoint.history.answerHashes ?? []
      // H62-3 (runtime side): capture the binding of the evidence
      // reads so a site-refused outcome can be checked before any
      // caller clears the uncertain guard. Contract with stall.mjs:
      // reconcileAfterStall should itself require binding for the
      // site-refused branch and return it as `binding` (a bound
      // kind: thread-history/prompt-echo/user-turn) or throw the
      // unbound uncertain refusal; until/unless it does, the
      // post-check below restores uncertainty durably instead of
      // letting a foreign banner clear the guard.
      let lastBinding = null
      const promptHash = prompt ? digest(normalize(prompt))
        : checkpoint.internalPhase?.promptHash ?? null
      const bindingOf = (state) => {
        if (state?.binding?.kind === "conflict") return "conflict"
        if (state?.binding?.bound === true
          && ["thread-history", "prompt-echo", "user-turn"]
            .includes(state.binding.kind)) return state.binding.kind
        const echo = state?.promptEcho
        if (Number.isInteger(echo?.exact) && Number.isInteger(echo?.body)
          && (echo.exact >= 1 || echo.body >= 1)) return "prompt-echo"
        if (promptHash && typeof state?.lastUserHash === "string"
          && state.lastUserHash === promptHash) return "user-turn"
        if (promptHash && typeof state?.composerValue === "string"
          && digest(normalize(state.composerValue)) === promptHash)
          return "exact-draft"
        return null
      }
      const reconciled = await reconcileAfterStall({
        store: this.store(), checkpoint,
        inspect: async () => {
          const state = this.arenaCandidate
            ? await this.arenaCandidateDriver.inspectTurnState(page,
              { prompt })
            : await this.inspectOnPage(page, prompt, { promptHash })
          if (!state) return state
          // H56-4: a landed answer serves only bound to this
          // dispatch. Prior-history drift is positive foreign
          // evidence (conflict, never outvoted by an echo); a
          // verified history binds the thread; otherwise the
          // prompt-echo / user-turn legs in stall.mjs must bind.
          // H56-1: Arena history is asserted in the routed section
          // the turn dispatched in (entry.arenaSection), not the
          // selected row's scoped section.
          if (state.answers > expectedAnswers) {
            if (this.arenaCandidate && state.arenaSection
              && entry?.arenaSection
              && state.arenaSection !== entry.arenaSection) {
              lastBinding = "conflict"
              return { ...state, binding: { kind: "conflict" } }
            }
            if (priorHashes.length) {
              try {
                if (this.arenaCandidate)
                  await this.arenaCandidateDriver.assertContinuation(page, {
                    sectionId: entry?.arenaSection
                      ?? this.bugModel(identity.model, profile).section
                      ?? "text",
                    expectedAnswers: state.answers,
                    expectedAnswerHashes: priorHashes })
                else
                  await this.historyOnPage(page, priorHashes,
                    { answerCount: expectedAnswers,
                      additional: state.answers - expectedAnswers })
              } catch {
                lastBinding = "conflict"
                return { ...state, binding: { kind: "conflict" } }
              }
              lastBinding = "thread-history"
              return { ...state,
                binding: { kind: "thread-history", bound: true } }
            }
          }
          // Refused/draft shapes (answers unchanged): prior-history
          // verification binds the thread exactly like the landed
          // shape; drift is conflict. Without prior hashes the
          // prompt-echo/user-turn/exact-draft legs decide.
          if (state.answers === expectedAnswers && priorHashes.length
            && !this.arenaCandidate) {
            try {
              await this.historyOnPage(page, priorHashes,
                { answerCount: expectedAnswers, additional: 0 })
              lastBinding = "thread-history"
              return { ...state,
                binding: { kind: "thread-history", bound: true } }
            } catch {
              lastBinding = "conflict"
              return { ...state, binding: { kind: "conflict" } }
            }
          }
          // Dispatch-bound alert refusal captured by sendChat for
          // this exact transcript binds the refused shape only;
          // history drift above already returned conflict and is
          // never outvoted by it.
          if (state.answers === expectedAnswers && state.errors > 0
            && !state.busy && !state.challenge
            && boundSiteRefusal(entry, identity.keys)) {
            lastBinding = "dispatch-alert"
            return { ...state,
              binding: { kind: "dispatch-alert", bound: true } }
          }
          lastBinding = bindingOf(state)
          return state
        },
        expectedAnswers,
        draftHash: prompt ? digest(normalize(prompt)) : null,
        promptHash: prompt ? digest(normalize(prompt)) : null,
        requireBinding: true,
        clock: () => this.stallNow()
      })
      if (reconciled.outcome === "site-refused") {
        const bound = ["thread-history", "prompt-echo", "user-turn",
          "exact-draft", "dispatch-alert"]
          .includes(reconciled.binding ?? lastBinding)
          || !!stashedPreciseRefusal(entry, identity.keys)
        if (!bound) {
          // Foreign/unbound banner: stall already recorded
          // failed-resumable, which would clear the guard and
          // enable a resend of a possibly-landed turn. Restore
          // dispatched-uncertain durably (failed-resumable -> ready
          // -> dispatch-pending -> dispatched-uncertain, stall dispatchState uncertain
          // throughout) and refuse uncertain; nothing is cleared
          // by callers because this throws.
          let restored = reconciled.checkpoint
          try {
            if (restored.phase === "failed-resumable")
              restored = await this.checkpointTransition(
                profile, identity, restored, "ready", {
                  stall: { kind: "site-error",
                    atPhase: "after-dispatch-uncertain",
                    dispatchState: "uncertain",
                    since: this.stallNow(), deadline: null },
                  lastErrorCode: "BROWSER_TURN_UNCERTAIN" })
            if (restored.phase === "ready")
              restored = await this.checkpointTransition(
                profile, identity, restored, "dispatch-pending", {
                  stall: { kind: "site-error",
                    atPhase: "after-dispatch-uncertain",
                    dispatchState: "uncertain",
                    since: this.stallNow(), deadline: null },
                  lastErrorCode: "BROWSER_TURN_UNCERTAIN" })
            if (restored.phase === "dispatch-pending")
              restored = await this.checkpointTransition(
                profile, identity, restored, "dispatched-uncertain", {
                  stall: { kind: "site-error",
                    atPhase: "after-dispatch-uncertain",
                    dispatchState: "uncertain",
                    since: this.stallNow(), deadline: null },
                  lastErrorCode: "BROWSER_TURN_UNCERTAIN" })
          } catch { /* refusal below stands either way */ }
          const error = new Error(
            "BROWSER_TURN_UNCERTAIN: an error banner is visible but it is not bound to the dispatched thread/prompt (no thread-history, prompt-echo or user-turn proof), so it may belong to a foreign thread and does not clear the uncertain guard; the dispatched turn will not be replayed")
          Object.defineProperties(error, {
            dispatchState: { value: "uncertain", configurable: true },
            automaticRetry: { value: false, configurable: true },
            resumable: { value: true, configurable: true },
            innerStage: { value: "reconcile-unbound-refusal",
              configurable: true },
            nextStep: { value: "do-not-resend: return the tab to the dispatched thread, then reconcile this turn from tab evidence before any new dispatch",
              configurable: true }
          })
          throw this.tagStall(error, restored)
        }
        return { ...reconciled,
          binding: reconciled.binding ?? lastBinding }
      }
      return reconciled
    } catch (error) {
      throw this.tagStall(error, checkpoint)
    }
  }
  // Tool instructions with schema delta (F5): full schemas once per
  // conversation (and again when the tool set hash changes or after
  // a restart reseed); later turns carry a short reminder with tool
  // names. Repair turns add the one relevant schema when arguments
  // were invalid. entry.toolSchemasSentFor is only set on submit, so
  // a pre-dispatch failure never claims schemas were delivered.
  toolInstructionsFor(entry, policy, { repair = null } = {}) {
    if (!policy?.enabled || !policy.tools?.length) {
      if (entry) {
        entry.pendingToolSchemaHash = null
        entry.pendingToolSchemaFull = false
      }
      return ""
    }
    // Shared weak-model decision: full schemas once per schema hash,
    // a short reminder after, full again once turnsSinceFullSchema
    // reaches MAX_SCHEMA_REMINDER_TURNS, plus the one relevant schema
    // on an argument repair. The pending hash/full flag are consumed
    // by onSubmit only, so a pre-dispatch failure never claims the
    // schemas (or the gap reset) were delivered.
    const decided = toolCallInstructionsFor(policy, {
      sentSchemaHash: entry?.toolSchemasSentFor ?? null,
      turnsSinceFullSchema: entry ? entry.turnsSinceFullSchema ?? 0 : undefined,
      repair
    })
    if (entry) {
      entry.pendingToolSchemaHash = decided.schemaHash
      entry.pendingToolSchemaFull = decided.fullSchemas
    }
    return decided.instructions
  }
  // Consume the pending schema-delivery claim on submit. Only a
  // final dispatch carries the tool instructions (chunked delivery
  // appends them to the final part), so a non-final chunk part or
  // ack-repair dispatch must not claim the schemas were delivered:
  // an interrupted delivery would otherwise leave the next turn
  // with a reminder for schemas the model never received.
  consumePendingToolSchema(entry) {
    if (!entry?.pendingToolSchemaHash) return
    const pending = entry.toolTurnState?.pending
    if (pending && pending.final === false) return
    entry.toolSchemasSentFor = entry.pendingToolSchemaHash
    entry.turnsSinceFullSchema = entry.pendingToolSchemaFull
      ? 0 : (entry.turnsSinceFullSchema ?? 0) + 1
    entry.pendingToolSchemaHash = null
    entry.pendingToolSchemaFull = false
  }
  // Hold a bounded in-process work lease on one profile for the
  // whole host operation (including pre-queue catalogue/account
  // resolution, where no queue depth or lane activity exists yet).
  // While held, account switch, window eviction and idle cleanup
  // all see the profile as busy and refuse/skip precisely; the
  // lease never moves work to another account. Release is
  // idempotent. Hosts (harness/MCP) acquire through connection();
  // chatTurn acquires its own.
  acquireProfileWork(profile) {
    if (!validProfileId(profile)) throw new Error("BROWSER_LOGIN_REQUIRED")
    // C32-4: leases are identity tokens, not a bare count. A stale
    // release after dispose cleared the map must not decrement a
    // successor lease acquired since.
    let leases = this.shared.workLeases.get(profile)
    if (!leases || typeof leases === "number") {
      leases = new Set(); this.shared.workLeases.set(profile, leases)
    }
    if (leases.size >= MAX_PROFILE_WORK_LEASES) {
      const error = new Error("BROWSER_SESSION_CAPACITY: too much concurrent work is already held on this account; nothing was dispatched; wait for held work to finish, then retry")
      Object.defineProperties(error, {
        innerStage: { value: "queue-capacity", configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        nextStep: { value: "wait for held work on this account to finish, then retry", configurable: true }
      })
      throw error
    }
    const token = {}
    leases.add(token)
    touchWindow(this.site.id, profile)
    let released = false
    return Object.freeze({
      release: () => {
        if (released) return
        released = true
        touchWindow(this.site.id, profile)
        const current = this.shared.workLeases.get(profile)
        if (current instanceof Set) {
          current.delete(token)
          if (!current.size) this.shared.workLeases.delete(profile)
        }
      }
    })
  }
  // C36-5: join an in-flight context opening without losing this
  // caller's intent. A signIn joiner marks the pending sign-in
  // (the starter may be a plain acquisition); a create joiner
  // whose starter cannot create waits for it to settle and then
  // acquires fresh instead of inheriting its profile-unavailable
  // failure; a joiner abort stops only the joiner waiting, never
  // the shared opening.
  async joinStartingContext(profile,
    { create = false, signIn = false, signal = null,
      deadline = null, joinAttempt = 0 } = {}) {
    const opening = this.starting.get(profile)
    if (!opening) return this.context(profile,
      { create, signIn, signal, deadline })
    const intent = this.shared.startingIntents?.get(profile)
      ?? { create: false, signIn: false }
    if (signIn && !intent.signIn) {
      this.shared.pendingSignInProfiles.add(profile)
      this.pendingSignInProfile = profile
      opening.catch(() => {
        this.shared.pendingSignInProfiles.delete(profile)
        if (this.pendingSignInProfile === profile)
          this.pendingSignInProfile = null
      })
    }
    const strongerIntent = (create && !intent.create)
      || (signIn && !intent.signIn)
    let onAbort = null
    const aborted = new Promise((_, reject) => {
      if (!signal) return
      onAbort = () => reject(signal.reason
        ?? new DOMException("Aborted", "AbortError"))
      signal.addEventListener("abort", onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try {
      const context = await Promise.race([opening, aborted])
      deadline?.assert("queued", { dispatched: false })
      signal?.throwIfAborted()
      return context
    } catch (error) {
      if (signal?.aborted) throw error
      if (strongerIntent && joinAttempt < 3)
        return this.context(profile, { create, signIn, signal,
          deadline, joinAttempt: joinAttempt + 1 })
      throw error
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort)
    }
  }
  async context(profile, { create = false, signIn = false, signal = null, deadline = null, joinAttempt = 0 } = {}) {
    // H40-2: a cancelled/expired turn must not switch, evict or
    // launch a window after its caller gave up.
    signal?.throwIfAborted()
    deadline?.assert("queued", { dispatched: false })
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    // Validate before any planner action: an invalid or (without
    // create) nonexistent profile must never close the open account
    // window or evict another site on its way to failing.
    if (!validProfileId(profile))
      throw new Error("BROWSER_PROFILE_UNAVAILABLE: check local directory permissions; do not share profiles")
    if (this.shared.gateClosing.has(profile)) {
      await waitForGateClose(this.shared, profile)
      return this.context(profile,
        { create, signIn, signal, deadline, joinAttempt })
    }
    const existing = this.contexts.get(profile) ?? null
    const otherOpen = [...this.contexts.keys(), ...this.starting.keys()]
      .some((candidate) => candidate !== profile)
      || (windowGate.reservations.has(this.site.id)
        && windowGate.reservations.get(this.site.id) !== profile)
    if (existing && !otherOpen) {
      if (signIn) {
        this.shared.pendingSignInProfiles.add(profile)
        this.pendingSignInProfile = profile
      }
      touchWindow(this.site.id, profile)
      return existing
    }
    if (!existing && !create && this.reuseConnectedTab
      && this.closedContexts.has(profile))
      throw new Error("BROWSER_SESSION_TAB_CLOSED: reopen the connection explicitly; no browser was restarted")
    if (this.starting.has(profile))
      return this.joinStartingContext(profile,
        { create, signIn, signal, deadline, joinAttempt })
    if (!existing && !create) {
      try { await profilePath(this.site.id, profile, { create: false }) }
      catch { throw new Error("BROWSER_PROFILE_UNAVAILABLE: check local directory permissions; do not share profiles") }
      // Re-check after the await: a concurrent acquisition may have
      // opened or started this exact profile meanwhile.
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      if (this.shared.gateClosing.has(profile)) {
        await waitForGateClose(this.shared, profile)
        return this.context(profile,
          { create, signIn, signal, deadline, joinAttempt })
      }
      if (this.starting.has(profile))
        return this.joinStartingContext(profile,
          { create, signIn, signal, deadline, joinAttempt })
      const opened = this.contexts.get(profile)
      if (opened && ![...this.contexts.keys()]
        .some((candidate) => candidate !== profile)) {
        if (signIn) {
          this.shared.pendingSignInProfiles.add(profile)
          this.pendingSignInProfile = profile
        }
        touchWindow(this.site.id, profile)
        return opened
      }
    }
    if (signIn) {
      this.shared.pendingSignInProfiles.add(profile)
      this.pendingSignInProfile = profile
    }
    let succeeded = false
    const opening = (async () => {
      // Planner gate, serialised across sites: switch inside this
      // site slot first (blocked precisely by live work, including
      // a legacy second open profile for this site), then the
      // concurrent-window budget (LRU idle eviction or refusal).
      // The reservation + starting entry make a launching window
      // count as live for every concurrent acquisition.
      let reuse = null
      await gateSerial(async () => {
        signal?.throwIfAborted()
        deadline?.assert("queued", { dispatched: false })
        await refreshDurableActivityForOpenSites(this.site.id,
          this.store())
        const exceptSignIn = signIn ? { site: this.site.id, profile } : null
        let snapshot = siteWindowSnapshot(exceptSignIn)
        const sameSite = snapshot.find((window) => window.site === this.site.id)
        const others = sameSite
          ? sameSite.profiles.filter((candidate) => candidate !== profile) : []
        if (others.length) {
          const blockers = liveBlockers(mergeActivity(others.map((other) =>
            profileActivity(this.site.id, this.shared, other,
              signIn ? profile : null))))
          if (blockers.length)
            throw new Error(`ONE_BROWSER_SWITCH_BLOCKED: ${this.site.label} has live work (${blockers.join(", ")}); the open account window was not closed, nothing was launched or resent and no other account was substituted — finish or handle it, then switch explicitly`)
          for (const other of others) await closeGateContext(this.site.id, other)
          snapshot = siteWindowSnapshot(exceptSignIn)
        }
        const otherWindows = snapshot.filter((window) => window.site !== this.site.id)
        const plan = planOpenSiteWindow({ site: this.site.id,
          openWindows: otherWindows.map((window) => ({ site: window.site,
            lastUsedAt: window.lastUsedAt, activity: window.activity })),
          budget: ONE_BROWSER_BUDGET })
        if (plan.action === "refuse")
          throw new Error(`${plan.code}: ${plan.detail}`)
        if (plan.evict) {
          const evicted = otherWindows.find((window) => window.site === plan.evict)
          for (const evictedProfile of evicted.profiles)
            await closeGateContext(plan.evict, evictedProfile)
        }
        windowGate.reservations.set(this.site.id, profile)
        touchWindow(this.site.id, profile)
        reuse = this.contexts.get(profile) ?? null
      }, { deadline })
      signal?.throwIfAborted()
      deadline?.assert("queued", { dispatched: false })
      if (reuse) {
        // Already-open profile whose legacy sibling window(s) the
        // gate just closed: reuse the live context, never relaunch.
        touchWindow(this.site.id, profile)
        succeeded = true
        return reuse
      }
      let path
      try { path = await profilePath(this.site.id, profile, { create }) }
      catch { throw new Error("BROWSER_PROFILE_UNAVAILABLE: check local directory permissions; do not share profiles") }
      let context
      const launchStarted = performance.now()
      try {
        const launchOptions = {
          headless: false, chromiumSandbox: true,
          ...(this.options.executablePath ? { executablePath: this.options.executablePath } : { channel: this.options.channel || "chrome" }),
          viewport: null, acceptDownloads: false
        }
        const launch = (options) => this.contextLauncher
          ? this.contextLauncher(path, options)
          : launchIsolatedBrowser({ profileDir: path,
              channel: options.channel ?? "chrome",
              executablePath: options.executablePath ?? null })
        try { context = await launch(launchOptions) }
        catch (error) {
          // Docs promise Chrome or Edge: an unconfigured install on
          // Edge-only Windows must not fail every site. Fall back only
          // when Chrome itself is missing, never on profile-lock or
          // other launch errors, and never override explicit config.
          const missing = /executable doesn'?t exist|no such file|not found|ENOENT/i.test(String(error?.message || ""))
          if (!this.options.executablePath && !this.options.channel && missing) {
            context = await launch({ ...launchOptions, channel: "msedge" })
            this.launchedChannel = "msedge"
          }
          else throw error
        }
      } catch (error) {
        const detail = launchFailureDetail(error)
        void this.recordBug({ step: "browser-launch", outcome: "failed",
          code: "BROWSER_LAUNCH_FAILED",
          durationMs: performance.now() - launchStarted, dispatchCount: 0 })
        throw new Error('BROWSER_LAUNCH_FAILED: Chrome/Edge could not start. Install Google Chrome, or set "channel": "msedge" for Microsoft Edge (exactly "msedge"; executablePath overrides channel), close any other MaxRouter browser window for this site, then try Connect once more. On Linux do not run as root (the browser sandbox cannot start as root and is never disabled). Run maxrouter doctor to see which browser was found. Remote/headless Google login is not supported.' + (detail ? ` ${detail}` : ""))
      }
      if (this.shared.refs === 0) { await context.close().catch(() => {}); throw new Error("BROWSER_RUNTIME_CLOSED") }
      context.setDefaultTimeout(10_000)
      context.on("close", () => {
        // Planner-initiated closes (switch/eviction/idle) reopen on
        // next use; only a user-closed connected tab stays closed.
        // Identity-guarded: a late close event from a replaced
        // context must not strip or brick its successor.
        const planner = this.shared.gateClosing.get(profile) === context
        if (planner) this.shared.gateClosing.delete(profile)
        if (this.contexts.get(profile) !== context) return
        if (!planner && this.reuseConnectedTab) this.closedContexts.add(profile)
        this.contexts.delete(profile)
        this.cataloguePages.delete(profile)
        this.connectedPages.delete(profile)
        this.invalidateCatalogues(profile)
        const gate = this.challengeGates.get(profile)
        if (gate) { gate.pages.clear(); gate.since = null }
        forgetWindow(this.site.id, profile)
        void withBugFlow(newBugFlowKey(), () =>
          this.recordBug({ step: "tab-close", outcome: "observed",
            code: null, dispatchCount: 0 }))
      })
      void this.recordBug({ step: "browser-launch", outcome: "succeeded",
        code: null, durationMs: performance.now() - launchStarted,
        dispatchCount: 0 })
      this.contexts.set(profile, context)
      // An explicit reconnect launched a fresh context for this profile:
      // the stale closed marker must not brick it for the runtime's life.
      this.closedContexts.delete(profile)
      touchWindow(this.site.id, profile)
      succeeded = true
      return context
    })().finally(() => {
      this.starting.delete(profile)
      if (this.shared.startingIntents?.get(profile)?.opening === opening)
        this.shared.startingIntents.delete(profile)
      if (windowGate.reservations.get(this.site.id) === profile)
        windowGate.reservations.delete(this.site.id)
      // A failed sign-in acquisition must not leave a pending
      // marker that blocks every later switch for this site.
      if (signIn && !succeeded) {
        this.shared.pendingSignInProfiles.delete(profile)
        if (this.pendingSignInProfile === profile)
          this.pendingSignInProfile = null
      }
    })
    this.starting.set(profile, opening)
    this.shared.startingIntents ??= new Map()
    this.shared.startingIntents.set(profile,
      { create, signIn, opening })
    return opening
  }
  async authorize(mode = "browser", inlineCookies, bound = null) {
    // One flowKey for the whole connect action: google-path /
    // cookie-validate / connect-open / connect-confirm stage
    // particles, the started particle and any terminal record all
    // link, including deferred helper validate/import callbacks
    // that re-enter this flow (see #authorizeCookiePaste/Fresh).
    return withBugFlow(currentBugFlowKey() ?? newBugFlowKey(),
      () => this.#authorizeFlow(mode, inlineCookies, bound))
  }
  async #authorizeFlow(mode = "browser", inlineCookies, bound = null) {
    const started = performance.now()
    const startedAt = Date.now()
    const stage = ["browser", "cookies", "google", "cookie-paste"].includes(mode)
      ? `connect-${mode}` : "connect-invalid"
    let flow
    try { flow = await this.#authorizeInner(mode, inlineCookies, validateBoundAccount(bound)) }
    catch (error) {
      // One failure, one terminal: an inner connect stage that
      // already recorded this exact code during this authorize
      // (google-path, cookie-paste, connect-confirm, ...) is the
      // terminal record; a second generic connect-* event for the
      // same code only spammed the bounded monitor.
      const code = String(error?.message || "").split(":", 1)[0]
      // Flow-scoped: a concurrent connect (another account) that
      // recorded the same code inside this window must not
      // suppress this flow's terminal particle.
      const alreadyRecorded = this.lastBugStageFailure?.code === code
        && this.lastBugStageFailure.at >= startedAt
        && this.lastBugStageFailure.flowKey != null
        && this.lastBugStageFailure.flowKey === currentBugFlowKey()
      if (!alreadyRecorded)
        await this.bugRecord({ operation: "connect", stage,
          outcome: String(error?.message || "").startsWith("BROWSER_CAPTCHA") ? "blocked" : "failed",
          durationMs: performance.now() - started, error,
          retry: { dispatched: false } })
      throw error
    }
    if (flow && typeof flow === "object" && !this.bugMonitorFlows.has(flow)) {
      this.bugMonitorFlows.add(flow)
      await this.bugRecord({ operation: "connect", stage, outcome: "started",
        durationMs: performance.now() - started, retry: { dispatched: false } })
      // The flow itself records its terminal connect-confirm /
      // cookie-paste stage exactly once; recording the callback
      // outcome here too duplicated every connect failure.
    }
    return flow
  }
  async #authorizeInner(mode = "browser", inlineCookies, bound = null) {
    if (!["browser", "cookies", "google", "cookie-paste"].includes(mode)) throw new Error("INVALID_BROWSER_AUTH_MODE")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    const existing = this.shared.authorization
    if (existing) {
      // A pending flow belongs to its account (or the legacy entry):
      // another account's authorize never receives its helper/profile.
      // The pending flow is shared per site, so this guard also
      // covers a flow started by another runtime instance.
      const pendingBound = existing.bound ?? null
      if ((pendingBound?.accountId ?? null) !== (bound?.accountId ?? null)
        || (pendingBound?.profileId ?? null) !== (bound?.profileId ?? null))
        throw new Error("BROWSER_SIGN_IN_IN_PROGRESS: a connection for a different account is already pending; finish or cancel it before connecting this account — no profile was shared")
      if (existing.mode !== mode) throw new Error(`BROWSER_SIGN_IN_IN_PROGRESS: a ${existing.mode} connection is already pending; finish or cancel it before starting a ${mode} connection`)
      // A supplied paste is a credential for a specific account: never drop
      // it silently and complete with the pending flow's earlier session.
      // The paste is neither retained nor compared; cancel first, then paste.
      if (typeof inlineCookies === "string") throw new Error("BROWSER_SIGN_IN_IN_PROGRESS: a cookie-paste connection is already pending; finish or cancel it before pasting different cookies — the new paste was not applied")
      return existing.opening
    }
    // Claim the shared per-site slot synchronously, before any
    // validation await below: two instances (or two clicks) racing
    // an inline paste would otherwise both pass the guard above
    // while validation/recordBug awaits, then launch concurrent
    // Connect flows. Only this claim's release may clear the slot,
    // and only while it is still the pending flow, so a late
    // release never clears a successor flow.
    const priorAuthorization = this.shared.authorization
    let settleOpening, failOpening, openingStarted = false
    const opening = new Promise((resolve, reject) => {
      settleOpening = resolve; failOpening = reject
    })
    // A fail-fast validation throw is reported to this caller
    // directly; without a waiter the deferred rejection must not
    // surface as an unhandled rejection. Waiters still see it.
    opening.catch(() => {})
    const pending = { mode, opening, bound, owner: this }
    this.shared.authorization = pending
    const release = () => {
      if (this.shared.authorization !== pending) return
      // A flow that actually started releases to null; a fail-fast
      // validation throw restores the exact prior state, as if no
      // flow had ever been pending.
      this.shared.authorization = openingStarted ? null : priorAuthorization
      if (openingStarted && this.pendingSignInProfile) {
        this.shared.pendingSignInProfiles.delete(this.pendingSignInProfile)
        this.pendingSignInProfile = null
      }
    }
    try {
      if (mode === "google" && manualGoogleStatus(this.site.id) !== "if-offered") {
        // Duck.ai and G4F offer no Continue with Google button at all: this is
        // the correct fail-closed outcome, not a missing feature. Name the site
        // and its two real methods so the caller never guesses a Google button.
        const reason = this.site.id === "duckai"
          ? "Duck.ai does not offer Continue with Google; use guest access or paste own site cookies instead"
          : this.site.id === "g4f"
            ? "G4F Chat does not offer Continue with Google; use guest access or paste own site cookies instead"
            : this.site.id === "t3-chat"
              // not-observed, scoped to the guest landing/after-send
              // page; the sign-in surface was never observed, so this
              // is not a proven absence there.
              ? "no Continue with Google was observed on the T3 Chat guest landing or after-send page, and its sign-in surface is unobserved; use guest access or paste own site cookies instead, and chat stays disabled until a reviewed map exists (BROWSER_MAPPING_REQUIRED)"
              : this.site.id === "infinall"
                // not-observed, not a proven absence: a Google GSI iframe
                // and text were seen, but no visibly rendered button a
                // user could click; the missing chat map is separate.
                ? "no visibly rendered Continue with Google button has been observed on Infinall; use browser sign-in or paste own site cookies instead, and chat stays disabled until a reviewed map exists (BROWSER_MAPPING_REQUIRED)"
                : "Google sign-in is not available in the reviewed website UI"
        await this.recordBug({ step: "google-path", authPath: "google",
          outcome: "not-reached", code: "BROWSER_GOOGLE_NOT_AVAILABLE",
          googleReached: false, windowState: "not-opened",
          profileState: "not-created", dispatchCount: 0 })
        throw new Error(`BROWSER_GOOGLE_NOT_AVAILABLE: ${reason}. No fallback was started.`)
      }
      // Fail fast for the two auth paths when the chat map is missing.
      // The browser/guest path keeps its setup-only launch for inspection, and
      // the cookie-paste host path already opens no browser and no profile
      // until a valid paste is accepted; Google and cookie-file paths must
      // never create a profile and launch a browser for a connection that
      // cannot confirm (Gaps G2, G4). No profile is created on this throw.
      if ((mode === "google" || mode === "cookies") && this.mappingRequired()) {
        await this.recordBug({ step: mode === "google" ? "google-path" : "cookie-import",
          authPath: mode, outcome: "not-reached", code: "BROWSER_MAPPING_REQUIRED",
          googleReached: mode === "google" ? false : null,
          windowState: "not-opened", profileState: "not-created", dispatchCount: 0 })
        throw mode === "google" && this.site.id === "arena"
          ? new Error("BROWSER_MAPPING_REQUIRED: the Google path cannot confirm a connection until a reviewed chat map is implemented; no browser was opened, no profile was created, and Continue with Google was not reached. For signed-in mapping, use Connect website (browser setup) and click Continue with Google yourself inside the isolated browser only if Arena offers it, or run the Arena menu inspector (npm run inspect:arena) on your own computer. No guest or cookie fallback was started. This stage was recorded in maxrouter-bugs.jsonl. See docs/ARENA-RUNBOOK.md.")
          : this.mappingError("connect", { messageSuffix:
              "This path cannot confirm a connection; no browser was opened and no profile was created." })
      }
      // Inline cookie paste (owner rule): when the host passes the pasted
      // export with the call, the whole export is validated BEFORE any
      // browser launch or profile creation. Invalid text throws here with
      // no pending setup, no helper server and no browser. A host that
      // passes nothing keeps the loopback helper-page flow below.
      const inline = mode === "cookie-paste" && typeof inlineCookies === "string"
      if (inline) {
        try {
          const rows = parseSiteCookies(inlineCookies, this.site)
          await this.recordBug({ step: "cookie-validate", authPath: "cookie-paste",
            outcome: "succeeded", code: "COOKIE_VALIDATE_OK",
            counts: cookieMonitorCounts(rows),
            windowState: "not-opened", profileState: "not-created", dispatchCount: 0 })
        } catch (error) {
          await this.recordBug({ step: "cookie-validate", authPath: "cookie-paste",
            outcome: "fail-closed",
            code: String(error?.message || "COOKIE_IMPORT_INVALID").split(":", 1)[0],
            detailRule: typeof error?.rule === "string" ? error.rule : null,
            ...(Number.isInteger(error?.rowIndex) ? { counts: { cookieRow: error.rowIndex + 1 } } : {}),
            windowState: "not-opened", profileState: "not-created", dispatchCount: 0 })
          throw error
        }
      }
      // Bound cookie import replaces the site session in the account's
      // own profile (the importer clears that site's cookies first);
      // refusing nonempty profiles made the method unusable after any
      // Connect attempt had created the profile.
      openingStarted = true
      authorizationOwners.add(this)
      const flowOpening = mode === "cookie-paste"
        ? inline ? this.#authorizeInlineCookiePaste(inlineCookies, bound) : this.#authorizeCookiePaste(bound)
        : this.#authorizeFresh(mode, bound)
      flowOpening.then(settleOpening, failOpening)
      // Retain the same flow until its callback settles, including startup and
      // failure cleanup. Repeated host clicks must not create more Chrome setups.
      flowOpening.then((flow) => flow.callback().then(release, release), release).catch(release)
      return opening
    } catch (error) {
      failOpening(error)
      release()
      throw error
    }
  }
  // Success credential for one authorize flow. Bound flows name
  // their account in the refresh marker + accountId field; legacy
  // flows keep the shipped shape byte-for-byte.
  #credential(profile, method, bound) {
    return bound
      ? { type: "success", access: profile,
          refresh: accountCredentialRefresh(this.site.id, bound.accountId),
          accountId: bound.accountId, expires: credentialExpires(), method }
      : { type: "success", access: profile, refresh: `browser:${this.site.id}`,
          expires: credentialExpires(), method }
  }
  // Preserved mapping profile: while the map is missing, Connect
  // reuses the one preserved isolated profile for this site instead
  // of minting a fresh profile and orphaning the signed-in session.
  // Bound accounts always use their registered profile. Deletion
  // of a preserved profile is explicit only (CLI forget
  // --mapping-profile --confirm).
  //
  // Returns the profile plus its provenance: `preserved` is true
  // for a pre-existing profile (bound account or preserved
  // marker) that a cancelled/failed Connect must never delete,
  // and false only for a profile freshly minted by this call,
  // which failure cleanup may remove.
  async #authorizeProfile(bound, mappingRequired) {
    if (bound) return { profile: bound.profileId, preserved: true }
    // Candidate Arena is not mapping-required, but its signed-in
    // isolated profile is likewise preserved and reused by the next
    // Connect instead of orphaning the owner's session.
    // A preserved profile (e.g. a cookie session whose discovery
    // failed) is reused by the next Connect on every site, mapped
    // or not; minting a fresh profile would orphan that session and
    // make "no re-paste needed" false.
    const preserved = await readPreservedMappingProfile(this.site.id).catch(() => null)
    if (preserved) return { profile: preserved, preserved: true }
    // P3: a legacy reconnect must reuse the profile the saved
    // legacy connection already names. Minting a fresh profile
    // overwrote connections.json with a new reference, and the
    // next legacy merge then created a duplicate account slot
    // for it while the active slot kept pointing at the stale
    // profile. The saved profile is preserved (never deleted by
    // a failed reconnect); an unreadable/invalid connections
    // file mints nothing and fails closed via the read below
    // only when it names this site unusably -- absence is the
    // ordinary first-connect shape.
    const legacy = this.#legacyConnectionProfile()
    if (legacy) return { profile: legacy, preserved: true }
    return { profile: newProfileId(), preserved: false }
  }
  async #preserveMappingProfile(profile, bound, mappingRequired) {
    if (!bound)
      await rememberPreservedMappingProfile(this.site.id, profile).catch(() => {})
  }
  // On success the candidate/mapping profile is remembered, not
  // forgotten: the next Connect reuses the same isolated profile,
  // so a human-cleared site check and the signed-in session are
  // not thrown away and re-challenged from a fresh profile.
  async #settlePreservedProfile(profile, bound, mappingRequired) {
    if (bound) return
    // P3: remember the connected profile for every unbound
    // success, mapped or not. Forgetting it on a mapped site
    // made the next legacy reconnect mint a fresh profile and
    // duplicate the account (see #authorizeProfile). Explicit
    // deletion stays available via forget --mapping-profile.
    await rememberPreservedMappingProfile(this.site.id, profile).catch(() => {})
  }
  // Saved legacy connection profile for this site, merged across
  // the same config layers readHarnessConnections reads (legacy,
  // previous, current; current wins), with the same trust
  // refusal. Returns null when no layer names this site; a
  // malformed/untrusted file throws coded instead of minting a
  // duplicate profile over it.
  #legacyConnectionProfile() {
    const files = []
    const legacyDir = legacyConfigDir()
    if (legacyDir) files.push(join(legacyDir, "connections.json"))
    const previousDir = previousConfigDir()
    if (previousDir) files.push(join(previousDir, "connections.json"))
    files.push(join(configDir(), "connections.json"))
    let profile = null
    for (const file of files) {
      const text = readBoundedLocalText(file, 32_768,
        { unreadable: "BROWSER_CONNECTIONS_UNREADABLE",
          tooLarge: "BROWSER_CONNECTIONS_INVALID",
          untrusted: "BROWSER_CONNECTIONS_UNTRUSTED" })
      if (text === null) continue
      let data
      try { data = JSON.parse(text) } catch {
        throw new Error("BROWSER_CONNECTIONS_INVALID") }
      if (!data || typeof data !== "object" || Array.isArray(data)
        || Object.keys(data).length !== 1
        || !Object.hasOwn(data, "connections")
        || !data.connections || typeof data.connections !== "object"
        || Array.isArray(data.connections))
        throw new Error("BROWSER_CONNECTIONS_INVALID")
      const named = data.connections[this.site.id]
      if (named !== undefined) {
        if (!validProfileId(named))
          throw new Error("BROWSER_CONNECTIONS_INVALID")
        profile = named
      }
    }
    return profile
  }
  // Human-in-loop clearance resume for a recorded 403: if the owner
  // cleared the site's check in the visible isolated window and the
  // page structurally reached the real site/login UI, clear exactly
  // that recorded stop so sign-in/discovery continue in the same
  // window/profile — no reload, retry, click, or dispatch by us.
  // Still-challenge or drift keeps the stop exactly as recorded.
  async #resumeAfterHumanClearance(page, authPath) {
    const accessCode = recordedNavigationFailure(page)
    if (accessCode !== "BROWSER_ACCESS_DENIED") return false
    const probe = await probeClearanceState(page, this.site).catch(() => null)
    if (!probe || (probe.state !== "cleared-chat"
      && probe.state !== "cleared-login")) return false
    if (!clearRecordedNavigationFailure(page, accessCode)) return false
    await this.recordBug({ step: "connect-clearance", authPath,
      outcome: "succeeded", code: null, googleReached: null,
      windowState: "open-preserved", profileState: "preserved",
      dispatchCount: 0, challenge: false,
      ...(probe.observed ? { observed: probe.observed } : {}) })
    return true
  }
  // Bounded background watch while the confirmation helper is open:
  // bring the isolated window to front once, poll structure only,
  // and clear the recorded 403 the moment the human's clearance
  // lands the real UI. Timeout/abort leaves window+profile preserved
  // with the exact 403 guidance already shown; nothing is retried.
  #watchHumanClearance(page, authPath, signal) {
    const flowKey = currentBugFlowKey()
    const watch = withBugFlow(flowKey, async () => {
      try { await page.bringToFront?.() } catch { /* window stays open */ }
      const result = await waitForHumanClearance(page, this.site, { signal })
      if (result.cleared) {
        await this.#resumeAfterHumanClearance(page, authPath)
        try { await page.bringToFront?.() } catch { /* sign-in continues there */ }
      } else if (!result.aborted && !this.disposed) {
        await this.recordBug({ step: "connect-clearance", authPath,
          outcome: "timeout", code: "BROWSER_ACCESS_DENIED",
          googleReached: false, windowState: "open-preserved",
          profileState: "preserved", durationMs: result.elapsedMs,
          dispatchCount: 0, challenge: result.state === "challenge" })
      }
      return result
    })
    watch.catch(() => {})
    return watch
  }
  async #authorizeCookiePaste(bound = null) {
    const mappingRequired = this.mappingRequired()
    // Cookie profiles are always preserved and reused: deleting the
    // profile when discovery cannot finish yet (consent/language
    // screen, challenge) threw away the pasted session and forced a
    // re-paste on every attempt.
    const preserveProfile = true
    // Bound: the account's registered isolated profile, in place.
    // Nothing is copied from another account and a fresh unregistered
    // profile is never created for a named account.
    const { profile } = await this.#authorizeProfile(bound, preserveProfile)
    let context, helper, attempted = false, finished = false
    const browserClosed = () => helper?.cancel()
    const cleanup = async () => {
      if (context) {
        context.off?.("close", browserClosed)
        await context.close().catch(() => {})
      }
      this.cataloguePages.delete(profile)
      this.invalidateCatalogues(profile)
      // A bound account's registered profile is never deleted by a
      // cancelled/failed connect; it may hold that account's session.
      await this.#preserveMappingProfile(profile, bound, preserveProfile)
    }
    helper = await confirmationPage({
      label: this.site.label, mappingRequired, pasteCookies: true, cookieFirst: mappingRequired, candidateNotice: this.arenaCandidate,
      mappingDetail: this.mappingDetail("connect"),
      importCookies: async (text, signal) => {
        signal?.throwIfAborted()
        if (attempted) throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
        // Validate the entire bounded own-site export before starting Chrome.
        // Invalid text may be corrected; launch/mutation is a single attempt.
        // The bug monitor records only the code/rule, never the paste.
        let validatedRows
        try { validatedRows = parseSiteCookies(text, this.site) }
        catch (error) {
          await this.recordBug({ step: "cookie-validate", authPath: "cookie-paste",
            outcome: "fail-closed",
            code: String(error?.message || "COOKIE_IMPORT_INVALID").split(":", 1)[0],
            detailRule: typeof error?.rule === "string" ? error.rule : null,
            ...(Number.isInteger(error?.rowIndex) ? { counts: { cookieRow: error.rowIndex + 1 } } : {}),
            windowState: "not-opened", profileState: "not-created", dispatchCount: 0 })
          throw error
        }
        await this.recordBug({ step: "cookie-validate", authPath: "cookie-paste",
          outcome: "succeeded", code: "COOKIE_VALIDATE_OK",
          counts: cookieMonitorCounts(validatedRows),
          windowState: "not-opened", profileState: "preserved", dispatchCount: 0 })
        if (finished || this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
        // Cancel/timeout before launch: no browser, no cookie mutation.
        signal?.throwIfAborted()
        attempted = true
        try {
          context = await this.context(profile, { create: true, signIn: true })
          if (finished || this.disposed || signal?.aborted) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
          context.once?.("close", browserClosed)
          const page = context.pages()[0] || await openManagedTab(context)
          signal?.throwIfAborted()
          await createSiteCookieImporter(context, page, this.site)(text, { signal })
          await this.recordBug({ step: "cookie-import", authPath: "cookie-paste",
            outcome: "succeeded", code: "COOKIE_IMPORT_OK",
            // Duck.ai/Gemma discovery can succeed as guest: an
            // invalid session must never read as signed-in proof.
            ...(this.site.id === "duckai" || this.site.id === "gemma"
              ? { detailRule: "signed-in-unproven" } : {}),
            counts: cookieMonitorCounts(validatedRows),
            windowState: "open-preserved", profileState: "preserved", dispatchCount: 0 })
          if (finished || this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
        } catch (error) {
          if (signal?.aborted) throw signal.reason
          await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
            outcome: "blocked",
            code: error?.browserAccessCode || "COOKIE_IMPORT_RESTART_REQUIRED",
            googleReached: false, windowState: "open-preserved",
            profileState: "preserved", dispatchCount: 0 })
          if (error?.message === "COOKIE_IMPORT_RESTART_REQUIRED"
            || String(error?.message || "").startsWith("ONE_BROWSER_")) throw error
          throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
        }
      },
      validate: async (signal) => {
        const validateStarted = Date.now()
        let confirmFailureRecorded = false, lastConfirmError = null
        signal?.throwIfAborted()
        if (!context || finished || this.disposed) throw new Error("BROWSER_NOT_READY")
        for (const page of context.pages()) {
          signal?.throwIfAborted()
          let pageUrl = null
          try { pageUrl = page.url() } catch { continue }
          if (!isSitePage(this.site, pageUrl)) continue
          // Cookie-first (round 3): while the chat map is missing, a
          // validated paste has established the authenticated session.
          // Observe which generic controls the live page shows so the
          // map CAN be built; this never claims chat works and never
          // installs a selector. Chat still requires a reviewed map.
          if (mappingRequired) {
            await this.#resumeAfterHumanClearance(page, "cookie-paste")
            const accessCode = recordedNavigationFailure(page)
            const challenge = await hasVisibleChallenge(page).catch(() => true)
            if (accessCode) {
              await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
                outcome: "blocked", code: accessCode, googleReached: false,
                windowState: "open-preserved", profileState: "preserved",
                dispatchCount: 0, challenge })
              return { observed: null, accessCode, challenge }
            }
            try {
              const observed = await observeAuthenticatedSession(page, this.site)
              if (challenge && !observed.composer && !observed.picker) {
                await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
                  outcome: "blocked", code: "BROWSER_CAPTCHA_REQUIRED",
                  googleReached: false, windowState: "open-preserved",
                  profileState: "preserved", dispatchCount: 0, challenge, observed })
                return { observed: null, accessCode: "BROWSER_CAPTCHA_REQUIRED", challenge }
              }
              await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
                outcome: "observed", code: "BROWSER_MAPPING_REQUIRED",
                windowState: "open-preserved", profileState: "preserved",
                dispatchCount: 0, challenge, observed,
                ...this.observeGateFields(observed),
                ...(observed.loginWall ? { gate: "deepseek-login" } : {}) })
              return { observed, challenge }
            } catch {}
            continue
          }
          if (this.arenaCandidate) {
            await this.#resumeAfterHumanClearance(page, "cookie-paste")
            const accessCode = recordedNavigationFailure(page)
            if (accessCode === "BROWSER_ACCESS_DENIED"
              || accessCode === "BROWSER_RATE_LIMITED") {
              const challenge = await hasVisibleChallenge(page).catch(() => true)
              await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
                outcome: "blocked", code: accessCode, googleReached: false,
                windowState: "open-preserved", profileState: "preserved",
                dispatchCount: 0, challenge })
              return { observed: null, accessCode, challenge }
            }
          }
          try {
            signal?.throwIfAborted()
            const models = this.arenaCandidate ? await this.arenaCandidateDiscover(page, profile) : await this.discoverOnPage(page)
            // Cancelled during discovery: cache nothing, connect nothing.
            signal?.throwIfAborted()
            this.cataloguePages.set(profile, page)
            if (!this.arenaCandidate) this.cacheCatalogue(profile, models)
            return models.size
          } catch (error) {
            if (signal?.aborted) throw signal.reason
            confirmFailureRecorded = true
            lastConfirmError = error
            await this.recordConfirmFailure("cookie-paste", "cookie-paste",
              error, validateStarted, { forceBlocked: this.arenaCandidate })
          }
        }
        // Cookie-first with no observable on-site page (redirect to a
        // login/auth host, or observation failed): the missing map is
        // still the precise known blocker, never a generic not-ready
        // that invites repeating the paste to repair it.
        if (mappingRequired) {
          if (!confirmFailureRecorded)
            await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
              outcome: "not-reached", code: "BROWSER_MAPPING_REQUIRED",
              googleReached: null, windowState: "open-preserved",
              profileState: "preserved",
              durationMs: Date.now() - validateStarted, dispatchCount: 0 })
          return { observed: null }
        }
        if (!confirmFailureRecorded)
          await this.recordConfirmFailure("cookie-paste", "cookie-paste",
            new Error("BROWSER_NOT_READY"), validateStarted)
        throw new Error(this.confirmFailureCode(lastConfirmError)
          || "BROWSER_NOT_READY")
      }
    })
    this.helpers.add(helper)
    if (this.disposed) helper.cancel()
    const completed = helper.completion.then(async () => {
      finished = true
      // Success settle: mapping/candidate profiles stay remembered for
      // reuse; other sites retire the preserved marker (the credential
      // names the profile). Failure preservation lives in cleanup().
      await this.#settlePreservedProfile(profile, bound, mappingRequired)
      // Record which path actually confirmed (Gap G9). The host must
      // never record a guest confirmation as a Google login, or a
      // cookie confirmation as a Google login.
      return this.#credential(profile, "cookie-paste", bound)
    }).catch(async (error) => {
      finished = true
      await cleanup()
      const code = String(error?.message || "BROWSER_SIGN_IN_FAILED").split(":", 1)[0]
      // Observe already recorded this terminal stage exactly once.
      if (!((mappingRequired || this.arenaCandidate) && ["BROWSER_MAPPING_REQUIRED", "BROWSER_ACCESS_DENIED",
        "BROWSER_RATE_LIMITED", "BROWSER_CAPTCHA_REQUIRED"].includes(code)))
      await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
        outcome: code === "BROWSER_SIGN_IN_CANCELLED" ? "cancelled"
          : code === "BROWSER_SIGN_IN_TIMEOUT" ? "timeout" : "failed",
        code, windowState: "closed",
        profileState: "preserved", dispatchCount: 0 })
      throw error
    }).finally(() => {
      context?.off?.("close", browserClosed)
      this.helpers.delete(helper)
    })
    completed.catch(() => {})
    return {
      url: helper.url, method: "auto",
      instructions: mappingRequired
        ? "Cookie entry is step 1 for this site: paste your own selected-site cookie into the empty local field (name=value, or the JSON export), never into host credentials or chat. No website browser or Google is opened by selecting this method. Only a valid own-site paste starts the isolated browser on the authenticated site so the map can be observed. Confirming reports what the live page shows; it does not connect chat. Chat stays unavailable until a reviewed map exists. This method never clicks Google or falls back to browser login." + (this.mappingDetail("connect") ? ` ${this.mappingDetail("connect").message} Inner stage: ${this.mappingDetail("connect").innerStage}.` : "")
        : "Paste your own selected-site cookie into the empty local field (name=value, or the JSON export), never into host credentials or chat. No website browser or Google is opened by selecting this method. Only a valid own-site paste starts the isolated browser; cookies are applied before visiting the fixed website. This method never clicks Google or falls back to browser login. Confirm only after usable chat/models are visible." + (this.arenaCandidate ? " Candidate driver: connection confirms only when every locator validates uniquely on the current signed-in page; ambiguity, drift, Terms or challenge fail closed with zero dispatch. liveChatVerified is false and live plugin proof is pending owner sign-in; no model is claimed before that validation." : ""),
      callback: () => completed
    }
  }
  async #authorizeInlineCookiePaste(text, bound = null) {
    // No helper server, no helper URL, no browser opened for entry: the
    // host already collected the paste (the method's password prompt) and
    // passed it here. The export was validated in authorize() before any
    // launch; this method applies it once into a fresh profile and runs
    // the same validate/observe logic as the helper path's validate().
    const mappingRequired = this.mappingRequired()
    const preserveProfile = true
    const { profile } = await this.#authorizeProfile(bound, preserveProfile)
    let context
    const cleanup = async () => {
      if (context) await context.close().catch(() => {})
      this.cataloguePages.delete(profile)
      this.invalidateCatalogues(profile)
      await this.#preserveMappingProfile(profile, bound, preserveProfile)
    }
    // A single shared promise: the pending-setup wrapper's immediate
    // callback call and the host's Finish call await the same one
    // attempt. One mutation only, one profile, no second import. The
    // work starts here, after validation in authorize(); the flow is
    // returned at once, so the host's authorize call is not held by it.
    const completed = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      // Already validated in authorize() before any launch;
      // re-parsing (pure, no mutation) gives the monitor counts.
      const validatedRows = parseSiteCookies(text, this.site)
      try {
        context = await this.context(profile, { create: true, signIn: true })
        if (this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
        const page = context.pages()[0] || await openManagedTab(context)
        await createSiteCookieImporter(context, page, this.site)(text)
        // Same cookie-import OK particle as helper/legacy paths:
        // the inline path must not be invisible in the monitor.
        await this.recordBug({ step: "cookie-import", authPath: "cookie-paste",
          outcome: "succeeded", code: "COOKIE_IMPORT_OK",
          ...(this.site.id === "duckai" || this.site.id === "gemma"
            ? { detailRule: "signed-in-unproven" } : {}),
          counts: cookieMonitorCounts(validatedRows),
          windowState: "open-preserved", profileState: "preserved", dispatchCount: 0 })
        if (this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      } catch (error) {
        await cleanup()
        await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
          outcome: "blocked",
          code: error?.browserAccessCode
            || String(error?.message || "COOKIE_IMPORT_RESTART_REQUIRED").split(":", 1)[0],
          googleReached: false, windowState: "closed",
          profileState: "preserved", dispatchCount: 0 })
        if (String(error?.message || "").startsWith("ONE_BROWSER_")) throw error
        if (error?.message === "COOKIE_IMPORT_RESTART_REQUIRED") {
          const access = navigationFailureMessage(error.browserAccessCode)
          // A missing chat map is known before entry and cookie
          // entry cannot repair it: a landing that cannot be
          // observed on the site (off-site redirect / no usable
          // document, BROWSER_NAVIGATION_FAILED) must not mask that
          // predetermined verdict as a generic navigation failure
          // inviting a fresh-profile re-paste. The navigation code
          // rides in the suffix; a proven access stop (403/429)
          // keeps its precise headline below.
          if (mappingRequired
            && error.browserAccessCode === "BROWSER_NAVIGATION_FAILED")
            return { type: "failed", error: this.mappingError("connect", {
              messageSuffix: "Cookie entry cannot repair the missing chat map. The page could not be observed on the site (it may have redirected to a login page; BROWSER_NAVIGATION_FAILED), so no controls are reported. No chat was sent. The isolated profile is preserved and reused by the next Connect.",
              observedGateCode: "BROWSER_NAVIGATION_FAILED"
            }).message }
          if (error.browserAccessCode === "BROWSER_RATE_LIMITED")
            throw new Error(`${access} Cookie import stopped at the rate limit. Wait until normal access is restored, then explicitly reconnect; do not rotate session, profile or account, do not re-paste cookies, and do not resend to evade the limit.`)
          throw new Error(`${access ? `${access} ` : ""}Cookie import could not finish safely. Cancel and start a new connection with a fresh profile; no second import can be applied to this profile.`)
        }
        throw error
      }
      // Same validate/observe logic as the helper path's validate().
      const validateStarted = Date.now()
      let confirmFailureRecorded = false, lastConfirmError = null
      for (const candidate of context.pages()) {
        let candidateUrl = null
        try { candidateUrl = candidate.url() } catch { continue }
        if (!isSitePage(this.site, candidateUrl)) continue
        if (mappingRequired) {
          try {
            const observed = await observeAuthenticatedSession(candidate, this.site)
            await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
              outcome: "observed", code: "BROWSER_MAPPING_REQUIRED",
              windowState: "closed", profileState: "preserved",
              dispatchCount: 0, observed,
              ...this.observeGateFields(observed),
              ...(observed.loginWall ? { gate: "deepseek-login" } : {}) })
            // Cookie-first: paste applied (sign-in not proven), chat
            // still requires a reviewed map. Report directly, never
            // finish as a connection; profile preserved for reuse.
            await cleanup()
            return { type: "failed", error: this.mappingError("connect", {
              messageSuffix: `Cookie paste applied (sign-in state not proven). ${describeSessionObservation(observed)} No chat was sent. The isolated profile is preserved and reused by the next Connect.`
            }).message }
          } catch {}
          continue
        }
        try {
          const models = this.arenaCandidate ? await this.arenaCandidateDiscover(candidate, profile) : await this.discoverOnPage(candidate)
          this.cataloguePages.set(profile, candidate)
          // Candidate discovery already cached each scope separately;
          // caching the merged list would mix Text/Code identities.
          if (!this.arenaCandidate) this.cacheCatalogue(profile, models)
          await this.#settlePreservedProfile(profile, bound, mappingRequired)
          return this.#credential(profile, "cookie-paste", bound)
        } catch (error) {
          // Precise confirm-failure particle + code, exactly as
          // the helper path: discarding the discovery error left
          // a generic BROWSER_NOT_READY and no monitor trace.
          confirmFailureRecorded = true
          lastConfirmError = error
          await this.recordConfirmFailure("cookie-paste", "cookie-paste",
            error, validateStarted, { forceBlocked: this.arenaCandidate })
        }
      }
      await cleanup()
      // As in the helper path: an unobservable landing (off-site
      // redirect) must not mask the known missing map.
      if (mappingRequired)
        return { type: "failed", error: this.mappingError("connect", {
          messageSuffix: "Cookie paste applied (sign-in state not proven). The page could not be observed on the site (it may have redirected to a login page), so no controls are reported. No chat was sent. The isolated profile is preserved and reused by the next Connect."
        }).message }
      if (!confirmFailureRecorded)
        await this.recordConfirmFailure("cookie-paste", "cookie-paste",
          new Error("BROWSER_NOT_READY"), validateStarted)
      throw new Error(`${this.confirmFailureCode(lastConfirmError) || "BROWSER_NOT_READY"}: cookies were applied and the isolated profile is preserved; finish any consent/language/sign-in screen in the browser window, then reconnect — no re-paste is needed`)
    })()
    completed.catch(() => {})
    return {
      // Empty URL: Magpie opens no browser for a sign-in with no page
      // (its openError is a no-op without a URL) and its waiting box
      // shows these instructions instead of a link line. The host's
      // Finish call invokes this callback and completes the sign-in.
      url: "", method: "auto",
      instructions: mappingRequired
        ? "Cookie entry is step 1 for this site: applying your pasted cookies in the plugin's isolated browser so the page can be observed (sign-in state not proven). The chat map is still missing, so this reports what the live page shows and does not connect chat; no chat is sent. No helper page was opened and no browser link is needed." + (this.mappingDetail("connect") ? ` ${this.mappingDetail("connect").message} Inner stage: ${this.mappingDetail("connect").innerStage}.` : "")
        : "Applying your pasted cookies in the plugin's isolated browser and discovering models. No helper page was opened and no browser link is needed; this sign-in finishes on its own." + (this.arenaCandidate ? " Candidate driver: connection confirms only when every locator validates uniquely on the current signed-in page; ambiguity, drift, Terms or challenge fail closed with zero dispatch. liveChatVerified is false and live plugin proof is pending owner sign-in; no model is claimed before that validation." : ""),
      callback: () => completed
    }
  }
  async #authorizeFresh(mode, bound = null) {
    // A missing chat map must not prevent the owner from opening the site.
    // It still blocks confirmation: browser access is not a working chat bridge.
    const mappingRequired = this.mappingRequired()
    const { profile, preserved: preservedProfile } =
      await this.#authorizeProfile(bound, mappingRequired)
    // Failure cleanup by provenance, identical on every failure
    // path below (launch failure, helper cancel/timeout, outer
    // setup failure): a pre-existing preserved/bound profile and
    // a mapping-required/candidate profile survive with their
    // signed-in session; only a profile freshly minted by this
    // call on a mapped site is removed.
    const keepProfile = mappingRequired || this.arenaCandidate
      || preservedProfile
    const settleFailedProfile = async () => {
      if (keepProfile)
        await this.#preserveMappingProfile(profile, bound, true)
      else if (!bound)
        await removeProfile(this.site.id, profile).catch(() => {})
    }
    const connectStarted = Date.now()
    let context
    // C1: authorize must never navigate/close a window holding
    // live work for this profile.
    const preExistingContext = this.contexts.has(profile)
    if (preExistingContext) {
      const blockers = liveBlockers(profileActivity(
        this.site.id, this.shared, profile, profile))
      if (blockers.length)
        throw new Error(`BROWSER_SIGN_IN_IN_PROGRESS: ${this.site.label} has live work (${blockers.join(", ")}); the open window was not navigated or closed — finish it, then connect explicitly`)
    }
    try {
      context = await this.context(profile, { create: true, signIn: true })
    }
    catch (error) {
      await settleFailedProfile()
      await this.recordBug({ step: "connect-open", authPath: mode,
        outcome: "failed",
        code: String(error?.message || "BROWSER_LAUNCH_FAILED").split(":", 1)[0],
        googleReached: mode === "google" || mode === "browser" ? false : null,
        windowState: "closed", profileState: keepProfile ? "preserved" : "removed",
        durationMs: Date.now() - connectStarted, dispatchCount: 0 })
      throw error
    }
    try {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      const page = context.pages()[0] || await openManagedTab(context)
      // Cookie mode imports before navigating the provider; no pre-import
      // anonymous session is silently combined with the supplied session.
      let navigationNote = ""
      let navigationCode = null
      if (mode !== "cookies") {
        const navigationStarted = Date.now()
        try { await navigateSite(page, this.site) }
        catch (error) {
          // 403/429/challenge/slow first load must not tear down the
          // setup before the owner can act in the visible window: the
          // window and its isolated profile stay preserved open, the
          // owner may complete an ordinary website check manually,
          // and nothing is bypassed, reloaded or retried for them.
          const code = navigationFailureCode(error) || "BROWSER_NAVIGATION_FAILED"
          navigationCode = code
          const status = code === "BROWSER_ACCESS_DENIED" ? "HTTP 403"
            : code === "BROWSER_RATE_LIMITED" ? "HTTP 429"
            : code === "BROWSER_LOGIN_REQUIRED" ? "HTTP 401" : code
          navigationNote = code === "BROWSER_ACCESS_DENIED"
            ? clearanceInstructions(this.site.label)
              + `This stage was recorded in maxrouter-bugs.jsonl for ${this.site.label} (no credentials, cookies or page content). `
            : `${this.site.label} answered ${status} (${code}) on first load, before sign-in: Continue with Google was not reached. The isolated profile is preserved and reused by the next Connect. If the website shows an ordinary check, complete it yourself in that window; MaxRouter will not bypass, solve, reload or retry it, and no guest or cookie fallback was started. If access stays refused, stop and cancel this setup, and only reconnect explicitly after normal access returns. This stage was recorded in maxrouter-bugs.jsonl for ${this.site.label} (no credentials, cookies or page content). `
          const challenge = await hasVisibleChallenge(page).catch(() => true)
          const observed = await observeAuthenticatedSession(page, this.site).catch(() => null)
          let viewport = null
          try { viewport = page.viewportSize?.() ?? null } catch { viewport = null }
          await this.recordBug({ step: mode === "google" ? "google-path" : "connect-navigation",
            authPath: mode, outcome: "blocked", code, googleReached: false,
            windowState: "open-preserved", profileState: "preserved",
            durationMs: Date.now() - navigationStarted, dispatchCount: 0,
            challenge, observed, viewport, ...this.observeGateFields(observed) })
        }
      }
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      // One importer for the whole setup: its attempted guard is the
      // one-mutation boundary. Recreating it per POST let a failed
      // navigation be followed by a second cookie application.
      const cookieImporter = mode === "cookies"
        ? createSiteCookieImporter(context, page, this.site) : null
      const helper = await confirmationPage({
        label: this.site.label, mappingRequired, candidateNotice: this.arenaCandidate, guestOnly: this.site.id === "duckai", manualGoogle: mode === "google",
        mappingDetail: this.mappingDetail("connect"),
        // Browser setup observation: while the map is missing the
        // owner may sign in manually (Continue with Google if offered)
        // and Observe reports generic controls + the access stop,
        // returning BROWSER_MAPPING_REQUIRED without connecting.
        // Cookie-file import stays refused in this state.
        ...(mappingRequired && mode !== "cookies" ? { mappingObservation: "browser" } : {}),
        ...(navigationNote ? { accessNotice: navigationNote.trim() } : {}),
        ...(mode === "cookies" ? { importCookies: async (text, signal) => {
          signal?.throwIfAborted()
          let rows
          try { rows = parseSiteCookies(text, this.site) }
          catch (error) {
            await this.recordBug({ step: "cookie-validate", authPath: "cookies",
              outcome: "fail-closed",
              code: String(error?.message || "COOKIE_IMPORT_INVALID").split(":", 1)[0],
              detailRule: typeof error?.rule === "string" ? error.rule : null,
              ...(Number.isInteger(error?.rowIndex) ? { counts: { cookieRow: error.rowIndex + 1 } } : {}),
              windowState: "open-preserved", profileState: "preserved", dispatchCount: 0 })
            throw error
          }
          await this.recordBug({ step: "cookie-validate", authPath: "cookies",
            outcome: "succeeded", code: "COOKIE_VALIDATE_OK",
            counts: cookieMonitorCounts(rows),
            windowState: "open-preserved", profileState: "preserved", dispatchCount: 0 })
          signal?.throwIfAborted()
          await cookieImporter(text, { signal })
          await this.recordBug({ step: "cookie-import", authPath: "cookies",
            outcome: "succeeded", code: "COOKIE_IMPORT_OK",
            ...(this.site.id === "duckai" || this.site.id === "gemma"
              ? { detailRule: "signed-in-unproven" } : {}),
            counts: cookieMonitorCounts(rows),
            windowState: "open-preserved", profileState: "preserved", dispatchCount: 0 })
        } } : {}),
        validate: async (signal) => {
          signal?.throwIfAborted()
          const validateStarted = Date.now()
          let confirmFailureRecorded = false, lastConfirmError = null
          for (const candidate of context.pages()) {
            signal?.throwIfAborted()
            let candidateUrl = null
            try { candidateUrl = candidate.url() } catch { continue }
            if (!isSitePage(this.site, candidateUrl)) continue
            if (mappingRequired) {
              await this.#resumeAfterHumanClearance(candidate, mode)
              const accessCode = recordedNavigationFailure(candidate)
              const challenge = await hasVisibleChallenge(candidate).catch(() => true)
              if (accessCode) {
                await this.recordBug({ step: "connect-confirm", authPath: mode,
                  outcome: "blocked", code: accessCode, googleReached: false,
                  windowState: "open-preserved", profileState: "preserved",
                  durationMs: Date.now() - validateStarted, dispatchCount: 0,
                  challenge })
                return { observed: null, accessCode, challenge }
              }
              try {
                const observed = await observeAuthenticatedSession(candidate, this.site)
                // A challenge widget beside a usable composer/picker is
                // recorded, not allowed to mask the observation; a
                // challenge with no chat controls is the precise stop.
                if (challenge && !observed.composer && !observed.picker) {
                  await this.recordBug({ step: "connect-confirm", authPath: mode,
                    outcome: "blocked", code: "BROWSER_CAPTCHA_REQUIRED",
                    googleReached: null, windowState: "open-preserved",
                    profileState: "preserved",
                    durationMs: Date.now() - validateStarted, dispatchCount: 0,
                    challenge, observed, ...this.observeGateFields(observed) })
                  return { observed: null, accessCode: "BROWSER_CAPTCHA_REQUIRED", challenge }
                }
                await this.recordBug({ step: "connect-confirm", authPath: mode,
                  outcome: "observed", code: "BROWSER_MAPPING_REQUIRED",
                  googleReached: null, windowState: "open-preserved",
                  profileState: "preserved",
                  durationMs: Date.now() - validateStarted, dispatchCount: 0,
                  challenge, observed, ...this.observeGateFields(observed),
                  ...(observed.loginWall ? { gate: "deepseek-login", gateOutcome: "blocked" } : {}) })
                return { observed, challenge }
              } catch { continue }
            }
            // Candidate Arena on a page whose navigation was refused
            // (403/429): settle promptly with that precise access
            // stop, exactly like Observe — never run structural
            // discovery against the denied page, never hang the host
            // in "connecting", profile preserved, zero dispatch.
            if (this.arenaCandidate) {
              await this.#resumeAfterHumanClearance(candidate, mode)
              const accessCode = recordedNavigationFailure(candidate)
              if (accessCode === "BROWSER_ACCESS_DENIED"
                || accessCode === "BROWSER_RATE_LIMITED") {
                const challenge = await hasVisibleChallenge(candidate).catch(() => true)
                await this.recordBug({ step: "connect-confirm", authPath: mode,
                  outcome: "blocked", code: accessCode, googleReached: false,
                  windowState: "open-preserved", profileState: "preserved",
                  durationMs: Date.now() - validateStarted,
                  dispatchCount: 0, challenge })
                return { observed: null, accessCode, challenge }
              }
            }
            try {
              signal?.throwIfAborted()
              const models = this.arenaCandidate ? await this.arenaCandidateDiscover(candidate, profile) : await this.discoverOnPage(candidate)
              signal?.throwIfAborted()
              this.cataloguePages.set(profile, candidate)
              if (!this.arenaCandidate) this.cacheCatalogue(profile, models)
              return models.size
            } catch (error) {
              if (signal?.aborted) throw signal.reason
              confirmFailureRecorded = true
              lastConfirmError = error
              await this.recordConfirmFailure("connect-confirm", mode,
                error, validateStarted,
                { forceBlocked: this.arenaCandidate })
            }
          }
          if (mappingRequired) {
            await this.recordBug({ step: "connect-confirm", authPath: mode,
              outcome: "not-reached", code: "BROWSER_MAPPING_REQUIRED",
              googleReached: navigationCode ? false : null,
              windowState: "open-preserved", profileState: "preserved",
              durationMs: Date.now() - validateStarted, dispatchCount: 0 })
            return { observed: null }
          }
          if (!confirmFailureRecorded)
            await this.recordConfirmFailure("connect-confirm", mode,
              new Error("BROWSER_NOT_READY"), validateStarted)
          throw new Error(this.confirmFailureCode(lastConfirmError)
            || "BROWSER_NOT_READY")
        }
      })
      if (this.disposed) { helper.cancel(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      // ONE window: confirmation is a second tab in this isolated
      // browser, never a helper URL for the host to open in the
      // owner's personal Chrome (two Chrome icons confused owners
      // and verification was attempted in the wrong window).
      let helperPage
      try {
        helperPage = await context.newPage()
        await helperPage.goto(helper.url)
        helperPage.once?.("close", () => helper.cancel())
        await page.bringToFront?.()
      } catch (error) { helper.cancel(); throw error }
      const browserClosed = () => helper.cancel()
      context.once?.("close", browserClosed)
      // Closing the last website window is cancellation, not a reusable
      // pending setup pointing at a dead context. Cover closure during helper
      // startup too, before the close listener could be attached.
      if (!context.pages().length) helper.cancel()
      this.helpers.add(helper)
      // 403 human check: keep the isolated window in front and poll
      // structure only until the owner's clearance lands the real
      // UI (then manual sign-in/discovery continue in this setup),
      // bounded by the helper lifetime; abort on any completion.
      const clearanceWatch = navigationCode === "BROWSER_ACCESS_DENIED"
        ? new AbortController() : null
      if (clearanceWatch)
        this.#watchHumanClearance(page, mode, clearanceWatch.signal)
      const completed = helper.completion.then(async () => {
        await helperPage.close?.().catch(() => {})
        await page.bringToFront?.().catch(() => {})
        await this.#settlePreservedProfile(profile, bound, mappingRequired)
        await this.recordBug({ step: "connect-confirm", authPath: mode,
          outcome: "succeeded", code: null,
          googleReached: null, // confirmation proves chat/models, not Google identity
          windowState: "open-preserved", profileState: "preserved",
          durationMs: Date.now() - connectStarted, dispatchCount: 0 })
        // Record which path actually confirmed (Gap G9).
        return this.#credential(profile, mode, bound)
      }).catch(async (error) => {
        // C1: only close a context this flow opened; a reused
        // live context stays for its work.
        if (!preExistingContext) await context.close().catch(() => {})
        this.cataloguePages.delete(profile)
        this.invalidateCatalogues(profile)
        // A mapping-required or preserved setup sign-in is kept
        // for later use; deleting it forced the owner to sign in
        // from zero each time.
        await settleFailedProfile()
        const code = String(error?.message || "BROWSER_SIGN_IN_FAILED").split(":", 1)[0]
        if (!((mappingRequired || this.arenaCandidate) && ["BROWSER_MAPPING_REQUIRED", "BROWSER_ACCESS_DENIED",
          "BROWSER_RATE_LIMITED", "BROWSER_CAPTCHA_REQUIRED"].includes(code)))
        await this.recordBug({ step: "connect-confirm", authPath: mode,
          outcome: code === "BROWSER_SIGN_IN_CANCELLED" ? "cancelled"
            : code === "BROWSER_SIGN_IN_TIMEOUT" ? "timeout" : "failed",
          code, googleReached: navigationCode ? false : null,
          windowState: "closed",
          profileState: keepProfile ? "preserved" : "removed",
          durationMs: Date.now() - connectStarted, dispatchCount: 0 })
        throw error
      }).finally(() => {
        clearanceWatch?.abort()
        context.off?.("close", browserClosed)
        this.helpers.delete(helper)
      })
      completed.catch(() => {})
      return {
        // Empty: host must not open anything in personal Chrome;
        // site + confirmation tabs are already in one window.
        url: "", method: "auto",
        instructions: `ONE MaxRouter window with TWO tabs is open. Tab 1 is ${this.site.label}: do any security verification and sign-in ONLY there. Tab 2 is titled "MaxRouter Confirm — ${this.site.label}": switch to it only to Confirm or Cancel. Your personal Chrome is not used and no second Chrome window is needed. ` + navigationNote + (mode === "google" ? "Manual Google sign-in: open the website's Google option yourself, only if offered, and complete sign-in manually in the isolated website browser. The plugin never clicks Google, handles Google tokens or imports cookies for this method. If the website does not offer Google, cancel rather than using a different method silently. Confirmation checks usable chat/models, not Google identity. " : "") + (mappingRequired
          ? "Chat integration is not configured for this site. This is setup/inspection only, not a Google sign-in error. Sign in manually in the isolated browser if you choose, including Continue with Google only if the website offers it; the plugin never clicks Google. Then switch to the MaxRouter Confirm tab in the same window and choose Observe page: it reports generic visible controls and returns BROWSER_MAPPING_REQUIRED without connecting chat or sending anything. Cookie-file import is unavailable until a reviewed chat map is implemented; do not extract cookies or repeat sign-in to repair this missing map. Choosing Observe or cancelling finishes this attempt promptly and keeps this isolated profile on your computer; the next Connect for this site reuses it for later mapping. Delete it only explicitly with: maxrouter forget <site> --mapping-profile --confirm. " + (this.site.id === "arena" ? "See docs/ARENA-RUNBOOK.md." : "See docs/BROWSER-MAPPING.md.") + (this.mappingDetail("connect") ? ` ${this.mappingDetail("connect").message} Inner stage: ${this.mappingDetail("connect").innerStage}.` : "")
          : mode === "cookies"
            ? "Select your own site's JSON cookie file on the MaxRouter Confirm tab in the same window. The website tab may stay blank until import. It is imported only into that separate browser, never into host credentials or an API client. Check the website, then confirm to discover models. Never provide Google cookies or share this file in chat."
            : mode === "google"
              ? "Keep both tabs in the one MaxRouter window open while you complete the website's manual Google sign-in. Open a usable text chat on the original website and switch to the MaxRouter Confirm tab to confirm models. Cancel if Google is unavailable; no sign-in button is clicked automatically and no cookie file is requested."
            : this.site.id === "deepseek"
              ? "DeepSeek Chat has no guest chat. Sign in manually in the isolated browser (email/phone flow, or Log in with Google / Login with Apple only if visibly offered), solve any website check and enter any verification code yourself; the plugin never fills credentials, clicks Google/Apple, solves checks, or enters codes. Sign-in may create an account and activate Terms/Privacy consent. DeepSeek Terms bar robot/automatic capture-copying and account sharing, free chat has an unpublished daily quota (never unlimited), and data is stored/processed in China: continuing is your explicit opt-in at your own account risk. After sign-in, confirm to list the DeepThink/Search modes. "
            : (this.site.id === "duckai" ? "Guest access: no Google sign-in is required. " : "Sign in on the website where required; use its Google option only if offered, or guest access where allowed. ") + "The isolated website browser manages its own session cookies; no cookie extraction or re-import is needed. It is not your personal Chrome profile. Do not sign in to Chrome or enable browser sync. Finish website welcome/language/consent screens in the website tab, then switch to the MaxRouter Confirm tab in the same window. Repeated connection clicks reuse this pending setup; use Cancel connection on the Confirm tab to abandon it.") + (this.arenaCandidate ? " Candidate driver: connection confirms only when every locator validates uniquely on the current signed-in page; ambiguity, drift, Terms or challenge fail closed with zero dispatch. liveChatVerified is false and live plugin proof is pending owner sign-in; no model is claimed before that validation." : ""),
        callback: () => completed
      }
    } catch (error) {
      await context.close().catch(() => {})
      await settleFailedProfile()
      await this.recordBug({ step: "connect-open", authPath: mode,
        outcome: "failed",
        code: navigationFailureCode(error)
          || String(error?.message || "BROWSER_SIGN_IN_FAILED").split(":", 1)[0],
        googleReached: false, windowState: "closed",
        profileState: keepProfile ? "preserved" : "removed",
        durationMs: Date.now() - connectStarted, dispatchCount: 0 })
      // Preserve only bounded application codes, never the raw page/browser
      // exception. Access denial/rate limiting is not a Google login failure.
      const access = navigationFailureCode(error)
      if (access) throw new Error(access)
      throw new Error("BROWSER_SIGN_IN_FAILED: check local browser and site access; see the mapping guide")
    }
  }
  async serial(profile, operation, signal, { queueTimeoutMs = null, deadline = null } = {}) {
    if (!validProfileId(profile)) throw new Error("BROWSER_LOGIN_REQUIRED")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    signal?.throwIfAborted()
    // Work starting while this profile's window is planner-closing
    // (idle/eviction/switch) waits for the close, then its operation
    // reacquires through the planner — it never runs against the
    // dying context. No await on the normal path, so queue-depth
    // marking stays synchronous for concurrent switch checks.
    if (this.shared.gateClosing.has(profile)) {
      await waitForGateClose(this.shared, profile)
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      signal?.throwIfAborted()
    }
    touchWindow(this.site.id, profile)
    const depth = this.queueDepths.get(profile) || 0
    if (depth >= MAX_PROFILE_QUEUE
      || this.pendingOperations >= MAX_RUNTIME_QUEUE) {
      // Exact capacity diagnosis: which bound, the live counts, and
      // the next step. innerStage queue-capacity is the existing
      // allowlisted stamp the bug monitor maps to
      // conversation-busy / wait-for-current-operation; nothing was
      // dispatched, so a later retry is safe.
      const bound = depth >= MAX_PROFILE_QUEUE
        ? "profile queue" : "runtime queue"
      const error = new Error(
        `BROWSER_SESSION_CAPACITY: serial ${bound} is full `
        + `(profile depth ${depth}/${MAX_PROFILE_QUEUE}, `
        + `runtime pending ${this.pendingOperations}/${MAX_RUNTIME_QUEUE}); `
        + "nothing was dispatched; wait for queued work to finish "
        + "or cancel it, then retry")
      Object.defineProperties(error, {
        innerStage: { value: "queue-capacity", configurable: true },
        browserStage: { value: "queued", configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        nextStep: { value: "wait for queued work to finish or cancel it, then retry", configurable: true }
      })
      throw error
    }
    this.queueDepths.set(profile, depth + 1)
    this.pendingOperations++
    // Queue time cap (lane D): work that waits past its cap (or the
    // host-turn deadline) never starts later. Expiry/abort while
    // queued removes the waiter and frees its slot at once
    // (H40-1); abort after start only stops the caller waiting,
    // the operation continues and frees its slot on completion.
    const capMs = resolveQueueWaitMs({ queueTimeoutMs, deadline })
    const waiter = {
      started: false,
      execute: () => {
        if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
        signal?.throwIfAborted()
        deadline?.assert("queued", { dispatched: false })
        return operation()
      },
      finish: () => {
        // Completion is window use: a long turn must not look idle
        // from its start instant and be closed immediately after.
        // A dead queued waiter never used the window.
        if (waiter.started) touchWindow(this.site.id, profile)
        this.pendingOperations--
        const remaining = (this.queueDepths.get(profile) || 1) - 1
        if (remaining > 0) this.queueDepths.set(profile, remaining)
        else this.queueDepths.delete(profile)
      }
    }
    enqueueSerialWaiter(this.shared, profile, waiter)
    const current = waiter.promise
    this.inflight.add(current)
    current.then(() => this.inflight.delete(current),
      () => this.inflight.delete(current))
    const queueTimer = setTimeout(() => {
      // Awaited bound: keep the timer ref'd. An unref'd bound lets
      // the event loop drain while this promise is still unsettled.
      if (!waiter.started)
        removeSerialWaiter(waiter, queueTimeoutError("queued", capMs))
    }, capMs)
    const onAbortRemove = () => {
      if (!waiter.started)
        removeSerialWaiter(waiter,
          signal.reason ?? new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbortRemove, { once: true })
    let onAbort
    try {
      if (!signal) return await current
      const cancelled = new Promise((_, reject) => {
        onAbort = () => reject(
          signal.reason ?? new DOMException("Aborted", "AbortError"))
        signal.addEventListener("abort", onAbort, { once: true })
        if (signal.aborted) onAbort()
      })
      return await Promise.race([current, cancelled])
    } finally {
      clearTimeout(queueTimer)
      signal?.removeEventListener("abort", onAbortRemove)
      if (onAbort) signal?.removeEventListener("abort", onAbort)
    }
  }
  // Caller-visible cancellation race shared by both lanes: the host
  // stops waiting on abort, but the operation itself continues in the
  // background so a dispatched turn is observed and recorded truthfully
  // instead of poisoning later identical probes as uncertain.
  async raceAbort(current, signal) {
    this.inflight.add(current)
    current.then(() => this.inflight.delete(current), () => this.inflight.delete(current))
    if (!signal) return current
    let onAbort
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      signal.addEventListener("abort", onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try { return await Promise.race([current, cancelled]) }
    finally { signal.removeEventListener("abort", onAbort) }
  }
  async parallelProbe(profile, operation, signal, opSignal = signal, { queueTimeoutMs = null, deadline = null } = {}) {
    if (!validProfileId(profile)) throw new Error("BROWSER_LOGIN_REQUIRED")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    opSignal?.throwIfAborted()
    if (this.shared.gateClosing.has(profile)) {
      await waitForGateClose(this.shared, profile)
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      opSignal?.throwIfAborted()
    }
    touchWindow(this.site.id, profile)
    let lane = this.probeLanes.get(profile)
    if (!lane) { lane = { active: 0, waiters: [] }; this.probeLanes.set(profile, lane) }
    if (lane.active + lane.waiters.length >= MAX_PROFILE_QUEUE
      || this.pendingOperations >= MAX_RUNTIME_QUEUE) {
      const error = new Error(
        `BROWSER_SESSION_CAPACITY: probe lane is full `
        + `(lane ${lane.active + lane.waiters.length}/${MAX_PROFILE_QUEUE}, `
        + `runtime pending ${this.pendingOperations}/${MAX_RUNTIME_QUEUE}); `
        + "nothing was dispatched; wait for queued probes to finish, then retry")
      Object.defineProperties(error, {
        innerStage: { value: "queue-capacity", configurable: true },
        browserStage: { value: "probe-lane-wait", configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        nextStep: { value: "wait for queued probes to finish, then retry", configurable: true }
      })
      throw error
    }
    this.pendingOperations++
    if (lane.active >= MAX_PARALLEL_PROBES) {
      const capMs = resolveQueueWaitMs({ queueTimeoutMs, deadline })
      const endLanePacing = deadline?.beginPacing?.()
      try { await new Promise((resolve, reject) => {
        const waiter = { resolve, reject, timer: null }
        // Lane queue time cap: an expired waiter is removed and its
        // probe never dispatches when a slot later frees. The host
        // per-probe TIMEOUT still does not drop it; the global
        // host-turn deadline cap does, precisely.
        waiter.timer = setTimeout(() => {
          const index = lane.waiters.indexOf(waiter)
          if (index < 0) return
          lane.waiters.splice(index, 1)
          reject(queueTimeoutError("probe-lane-wait", capMs))
        }, capMs)
        // Awaited bound: keep the timer ref'd. An unref'd bound lets the
        // event loop drain while this promise is still unsettled.
        const settleResolve = waiter.resolve
        waiter.resolve = () => {
          clearTimeout(waiter.timer)
          if (waiter.onAbort) signal?.removeEventListener("abort", waiter.onAbort)
          settleResolve()
        }
        lane.waiters.push(waiter)
        waiter.onAbort = () => {
          // Host per-probe timeout must not drop a queued probe: it
          // stays queued, dispatches once when a slot frees, and its
          // completion is recorded (same rule as a filled probe).
          // Only a user cancel removes the waiter.
          if (signal.reason?.name === "TimeoutError" && opSignal !== signal) return
          const index = lane.waiters.indexOf(waiter)
          if (index >= 0) {
            lane.waiters.splice(index, 1)
            clearTimeout(waiter.timer)
            const error = signal.reason ?? new DOMException("Aborted", "AbortError")
            if (error instanceof Error && Object.isExtensible(error))
              Object.defineProperties(error, {
                browserStage: { value: "probe-lane-wait", configurable: true },
                ...(challengeGateLive(this.challengeGates.get(profile))
                  ? { challengeWaiting: { value: true, configurable: true } } : {})
              })
            reject(error)
          }
        }
        signal?.addEventListener("abort", waiter.onAbort, { once: true })
      }) } catch (error) { this.pendingOperations--; throw error } finally { endLanePacing?.() }
      // Slot was handed off by the releaser; active already counts us.
    } else lane.active++
    const current = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      opSignal?.throwIfAborted()
      deadline?.assert("probe-lane-wait", { dispatched: false })
      return operation()
    })()
    const release = () => {
      this.pendingOperations--
      touchWindow(this.site.id, profile)
      const waiter = lane.waiters.shift()
      if (waiter) waiter.resolve()
      else lane.active--
      if (!lane.active && !lane.waiters.length) this.probeLanes.delete(profile)
    }
    current.then(release, release)
    return this.raceAbort(current, signal)
  }
  // Site-wide challenge gate + dispatch stagger for parallel probes.
  // A challenge is a site-level signal: while one probe tab waits for
  // the human, new probe dispatches pause instead of piling more
  // bot-like traffic onto the site. The gate chain also serializes
  // submit instants at least PROBE_STAGGER_MS apart. Waiting ignores
  // a host TIMEOUT abort (the probe still dispatches and records,
  // like dispatch-after-timeout); a user cancel stops pre-submit.
  challengeGate(profile) {
    let gate = this.challengeGates.get(profile)
    if (!gate) {
      gate = { pages: new Set(), since: null, lastDispatchAt: 0, chain: Promise.resolve(), challengeAccumulatedMs: 0, challengeClearedAt: null }
      this.challengeGates.set(profile, gate)
    }
    return gate
  }
  noteChallenge(profile, active, page) {
    const gate = this.challengeGate(profile)
    if (active) {
      // Flap-proof: a challenge returning shortly after clearing
      // resumes the same accumulated window instead of minting a
      // fresh human window each flap.
      if (!gate.pages.size) {
        if (gate.challengeClearedAt
          && Date.now() - gate.challengeClearedAt > 30_000)
          gate.challengeAccumulatedMs = 0
        gate.since = Date.now()
      }
      gate.pages.add(page)
    } else {
      gate.pages.delete(page)
      if (!gate.pages.size && gate.since !== null) {
        gate.challengeAccumulatedMs += Date.now() - gate.since
        gate.since = null
        gate.challengeClearedAt = Date.now()
      }
    }
  }
  async probeDispatchGate(profile, signal, deadline = null) {
    const gate = this.challengeGate(profile)
    const captchaWaitMs = this.options.captchaWaitMs || CAPTCHA_WAIT_MS
    // Total gate wait cap (chain queue + stagger + challenge): the
    // host-turn active budget plus its one shared challenge credit,
    // or the captcha window plus stagger allowance without one.
    const gateStartedAt = Date.now()
    const capMs = deadline
      ? deadline.remainingMs() + deadline.challengeRemainingMs()
      : captchaWaitMs + 60_000
    let gateExpired = false
    const endQueuePacing = deadline?.beginPacing?.()
    const turn = gate.chain.then(async () => {
      endQueuePacing?.()
      if (gateExpired) throw queueTimeoutError("dispatch-gate", capMs)
      deadline?.assert("dispatch-gate", { dispatched: false })
      const endChallenge = gate.pages.size
        ? deadline?.beginChallenge() : null
      let endStaggerPacing = null
      try {
      // One shared human window across flaps: accumulated active
      // challenge time plus the current episode, never a fresh
      // window per flap or per queued probe in the gate chain.
      const gateDeadline = () => (gate.since ?? Date.now())
        + Math.max(0, captchaWaitMs - (gate.challengeAccumulatedMs ?? 0))
      // Re-validate challenged tabs instead of trusting the note
      // forever: if the owning probe already failed at its bound and
      // the human solves the challenge afterwards, nobody calls
      // noteChallenge(false) and a stale gate would leave every later
      // probe filled and waiting at beforeSubmit (owner v0.1.7).
      // A tab is pruned when closed, or when its challenge is gone on
      // two consecutive checks (one clear read can be a remount).
      const clearReads = new Map()
      let lastRecheck = 0
      let confirmedActive = true
      for (;;) {
        if (signal?.aborted && signal.reason?.name !== "TimeoutError") throw signal.reason
        for (const challenged of gate.pages) if (challenged.isClosed()) gate.pages.delete(challenged)
        if (gate.pages.size && Date.now() - lastRecheck >= 500) {
          lastRecheck = Date.now()
          confirmedActive = false
          // G4/Z12: rechecks run in parallel, each bounded; one
          // hung page read must not poison the gate chain forever
          // (a timed-out read counts as still-challenged).
          const reads = await Promise.all([...gate.pages].map(
            async (challenged) => {
              let timer
              const active = await Promise.race([
                hasVisibleChallenge(challenged).catch(() => true),
                new Promise((resolve) => {
                  timer = setTimeout(() => resolve(true), 2_000)
                })
              ]).finally(() => clearTimeout(timer))
              return [challenged, active]
            }))
          for (const [challenged, active] of reads) {
            if (active) {
              confirmedActive = true
              clearReads.delete(challenged)
            } else if ((clearReads.get(challenged) || 0) + 1 >= 2) { gate.pages.delete(challenged); clearReads.delete(challenged) }
            else clearReads.set(challenged, (clearReads.get(challenged) || 0) + 1)
          }
          if (!gate.pages.size && gate.since !== null) {
            gate.challengeAccumulatedMs = (gate.challengeAccumulatedMs ?? 0)
              + Date.now() - gate.since
            gate.since = null
            gate.challengeClearedAt = Date.now()
          }
        }
        const staggerWait = gate.lastDispatchAt + PROBE_STAGGER_MS - Date.now()
        if (!gate.pages.size && staggerWait > 0)
          endStaggerPacing ??= deadline?.beginPacing?.() ?? null
        else if (endStaggerPacing) { endStaggerPacing(); endStaggerPacing = null }
        if (!gate.pages.size && staggerWait <= 0) break
        // Deadline expiry fails precise only while a challenge is
        // confirmed present on the latest recheck. A stale note whose
        // challenge already cleared must prune and release, not throw
        // on the first waiter that arrives after the old deadline.
        if (gate.pages.size && confirmedActive && Date.now() >= gateDeadline()) throw captchaError("dispatch-gate", "visible-interactive",
          { dispatched: false })
        if (Date.now() - gateStartedAt >= capMs)
          throw queueTimeoutError("dispatch-gate", capMs)
        deadline?.assert("dispatch-gate", { dispatched: false })
        await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(10, staggerWait))))
      }
      // Provisional stamp at gate release; noteProbeDispatch
      // re-stamps at the actual submit click, and queued gate
      // waiters re-read it every poll, so submit instants (not
      // gate releases) end up at least PROBE_STAGGER_MS apart
      // even when post-gate checks delay the first click.
      if (gateExpired) throw queueTimeoutError("dispatch-gate", capMs)
      gate.lastDispatchAt = Date.now()
      } finally { endChallenge?.(); endStaggerPacing?.() }
    })
    // A failed gate turn (cancel/CAPTCHA bound) must not poison the chain.
    gate.chain = turn.catch(() => {})
    let gateTimer = null
    const gateCap = new Promise((_, reject) => {
      gateTimer = setTimeout(() => {
        gateExpired = true
        reject(queueTimeoutError("dispatch-gate", capMs))
      }, Math.max(1, capMs))
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
    })
    // H71-7: a user cancel while QUEUED in the gate chain rejects
    // the caller (and frees its probe-lane slot) at once instead
    // of holding it until every predecessor's challenge/stagger
    // wait ends. The chain node itself stays linked for FIFO
    // order and, marked expired, never dispatches or stamps a
    // dispatch instant when its turn comes. A host TimeoutError
    // keeps the dispatch-after-timeout rule and does not cancel.
    let onGateAbort = null
    const gateAbort = new Promise((_, reject) => {
      if (!signal) return
      onGateAbort = () => {
        if (signal.reason?.name === "TimeoutError") return
        gateExpired = true
        reject(signal.reason
          ?? new DOMException("Aborted", "AbortError"))
      }
      signal.addEventListener("abort", onGateAbort, { once: true })
      if (signal.aborted) onGateAbort()
    })
    return Promise.race([turn, gateCap, gateAbort])
      .finally(() => {
        clearTimeout(gateTimer)
        if (onGateAbort) signal?.removeEventListener("abort", onGateAbort)
        endQueuePacing?.()
      })
  }
  noteProbeDispatch(profile) {
    this.challengeGate(profile).lastDispatchAt = Date.now()
  }
  // Uncertain-turn reconciliation for keyless fresh-start probes.
  // Evidence from the originating tab decides, never a guess:
  // - answer landed (count grew, idle, stable text): record completion
  //   (clears the uncertain mark); serve it only to the same model.
  // - exact draft still in the composer, no answer, idle: dispatch
  //   provably never happened (challenge blocked pre-submit); clear
  //   the mark and let the probe dispatch fresh.
  // - anything else (tab gone, still generating past the bound,
  //   composer empty with no answer): no evidence either way, the
  //   uncertain refusal stands and nothing is replayed.
  // Returns { text, conversationId, cached: true } when the landed
  // answer serves this probe, null when the caller should proceed
  // with a fresh dispatch, and throws BROWSER_TURN_UNCERTAIN when the
  // refusal stands. Keyed/continuation semantics never reach here.
  async reconcileUncertain(profile, identity, prompt, signal, deadline = null,
    toolPolicy = null) {
    // Serialize reconciliation per profile: identical probes share one
    // uncertain fingerprint, and concurrent reconcilers raced — the
    // winner recorded the landed answer while losers saw the entry
    // already completed, matched neither evidence branch, and died
    // TURN_UNCERTAIN at the bound (round-2 partial failure). Queued
    // reconcilers re-read the record after the winner clears it.
    // H40-7: bound queued reconcilers per profile; each queued
    // entry retains identity/prompt closures behind a hung head.
    this.shared.reconcileChainDepths ??= new Map()
    const chainDepth = this.shared.reconcileChainDepths.get(profile) || 0
    if (chainDepth >= 32) {
      const error = new Error("BROWSER_SESSION_CAPACITY: too many uncertain-turn reconciliations are already queued for this account; nothing was dispatched; reconcile the queued turn from tab evidence first, then retry")
      Object.defineProperties(error, {
        innerStage: { value: "reconcile-uncertain", configurable: true },
        dispatchState: { value: "uncertain", configurable: true },
        automaticRetry: { value: false, configurable: true },
        nextStep: { value: "do-not-resend: reconcile the queued uncertain turn from tab evidence before any new dispatch", configurable: true }
      })
      throw error
    }
    this.shared.reconcileChainDepths.set(profile, chainDepth + 1)
    const previous = this.reconcileChains.get(profile) || Promise.resolve()
    // Reconcile-chain queue cap: a queued reconciler past its cap
    // never runs later (and never dispatches anything either way).
    const capMs = resolveQueueWaitMs({ deadline })
    let started = false, queueExpired = false
    const current = previous.catch(() => {}).then(() => {
      if (queueExpired) throw queueTimeoutError("reconcile-uncertain", capMs)
      started = true
      return this.reconcileUncertainOnce(profile, identity, prompt, signal, deadline,
        toolPolicy)
    })
    this.reconcileChains.set(profile, current.catch(() => {}))
    let timer = null
    const queueCap = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (!started) {
          queueExpired = true
          reject(queueTimeoutError("reconcile-uncertain", capMs))
        }
      }, capMs)
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
    })
    return Promise.race([current, queueCap])
      .finally(() => {
        clearTimeout(timer)
        const depth = (this.shared.reconcileChainDepths?.get(profile) || 1) - 1
        if (depth > 0) this.shared.reconcileChainDepths.set(profile, depth)
        else this.shared.reconcileChainDepths?.delete(profile)
      })
  }
  async reconcileUncertainOnce(profile, identity, prompt, signal, hostDeadline = null,
    toolPolicy = null) {
    const pool = this.pool(profile)
    // Bounded by the host-turn deadline when present; otherwise a
    // finite reconcile bound long enough for the busy-stuck silence
    // proof, never an open-ended wait.
    // Cap at 45 s inside the host budget: adding the challenge
    // credit on top double-counted it (remainingMs already
    // includes accrued credit) and let reconcile outlive the
    // host deadline, so the generic host-turn timeout masked
    // the precise BROWSER_TURN_UNCERTAIN refusal.
    const deadline = Date.now() + (hostDeadline
      ? Math.min(45_000, Math.max(0, hostDeadline.remainingMs()))
      : Math.min(Math.max(this.options.timeoutMs || 120_000, 45_000), 45_000))
    // No uncertain mark yet, but the identical probe is still
    // generating in the background (host timed out round 1, plugin
    // still observing — the slow default-model shape): wait bounded
    // for it to settle instead of refusing this round instantly.
    // A landed answer serves this exact probe (same transcript, same
    // model, recorded completion); a discarded entry means nothing
    // dispatched and the caller proceeds fresh; an uncertain mark
    // appearing meanwhile falls through to the evidence logic below;
    // still generating at the bound keeps the precise refusal and
    // nothing is replayed.
    if (!pool.uncertainRecord(identity.keys, identity.agent, identity.model)) {
      const inFlight = pool.inFlightEntry(identity.keys, identity.agent, identity.model)
      if (inFlight) {
        while (inFlight.busy) {
          if (Date.now() >= deadline || signal?.aborted) throw new Error("BROWSER_TURN_UNCERTAIN")
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        if (!pool.entries.has(inFlight.id)) return null
        if (inFlight.answers > 0 && inFlight.answer
          && inFlight.request.length === identity.keys.length
          && inFlight.request.every((key, index) => key === identity.keys[index])) {
          // Replayed completion re-checks the current tool policy
          // before serving, exactly like the cached claim (H59-4).
          this.assertCachedToolPolicy(inFlight, toolPolicy,
            "reconcile-cached")
          const cachedToolCall = inFlight.assistantMessage
            ?.tool_calls?.[0] ?? null
          if (cachedToolCall && inFlight.guardDecision
            && (["stop", "repair"].includes(inFlight.guardDecision.action)
              || (Array.isArray(inFlight.guardDecision.escalations)
                && inFlight.guardDecision.escalations.length)))
            throw this.guardRefusalError(inFlight.guardDecision)
          return { text: inFlight.answer, toolCall: cachedToolCall,
            assistantMessage: inFlight.assistantMessage ?? null,
            guardDecision: codedGuardDecision(inFlight.guardDecision),
            conversationId: inFlight.id, cached: true }
        }
        if (!pool.uncertainRecord(identity.keys, identity.agent, identity.model)) return null
      } else return null
    }
    const record = pool.uncertainRecord(identity.keys, identity.agent, identity.model)
    if (!record) return null
    const entry = record.entryId ? pool.entries.get(record.entryId) : null
    // Every refusal carries the sniffer snapshot from the originating
    // tab: an uncertain probe that silently never dispatches again
    // (owner Luna zero-dispatch, rounds 5-6 zero) must name its
    // ans/busy/err counts in the banner and diagnostics log.
    const uncertainError = async (evidenceKind = null) => {
      // A proven precise refusal (Duck 418 / quota) for this exact
      // probe is never masked as generic uncertainty on retry.
      const error = stashedPreciseRefusal(entry, identity.keys)
        ?? new Error(evidenceKind === "unbound"
          ? "BROWSER_TURN_UNCERTAIN: a stable new answer is visible but it is not bound to the dispatched probe prompt (no prompt-echo or user-turn proof), so it may belong to a foreign thread and is not served; the dispatched probe will not be replayed"
          : evidenceKind === "surplus"
            ? "BROWSER_TURN_UNCERTAIN: the tab shows more answers than the one dispatched probe can explain, so the visible answer may belong to a foreign thread and is not served; the dispatched probe will not be replayed"
            : evidenceKind === "unbound-refused"
              ? "BROWSER_TURN_UNCERTAIN: an error banner is visible but it is not bound to the dispatched probe prompt, so it may belong to a foreign thread and does not clear the uncertain guard; the dispatched probe will not be replayed"
              : evidenceKind === "conflict-draft"
                ? "BROWSER_TURN_UNCERTAIN: the exact draft is visible in the composer but the tab binding conflicts with the dispatched probe thread, so the draft may belong to a foreign thread and does not clear the uncertain guard; the dispatched probe will not be replayed"
                : evidenceKind === "unbound-draft"
                  ? "BROWSER_TURN_UNCERTAIN: the exact draft is visible in the composer but it is not bound to the dispatched probe thread (no thread-history, prompt-echo or user-turn proof), so it may belong to a foreign thread and does not clear the uncertain guard; the dispatched probe will not be replayed"
                  : "BROWSER_TURN_UNCERTAIN")
      // Exact why/where/next step, dispatch truth honest: unknown
      // is "uncertain", never a notDispatched/dispatchAttempted
      // boolean this evidence cannot prove.
      if (error instanceof Error && Object.isExtensible(error)) {
        const stamps = {
          dispatchState: "uncertain", automaticRetry: false,
          resumable: true,
          innerStage: evidenceKind === "unbound"
            ? "reconcile-unbound-answer"
            : evidenceKind === "surplus"
              ? "reconcile-surplus-answer"
              : evidenceKind === "unbound-refused"
                ? "reconcile-unbound-refusal"
                : evidenceKind === "conflict-draft"
                  ? "reconcile-conflict-draft"
                  : evidenceKind === "unbound-draft"
                    ? "reconcile-unbound-draft" : "reconcile-uncertain",
          nextStep: "do-not-resend: return the tab to the dispatched thread, then reconcile this probe from tab evidence before any new dispatch"
        }
        for (const [name, value] of Object.entries(stamps))
          if (error[name] === undefined)
            Object.defineProperty(error, name,
              { value, configurable: true })
      }
      if (entry && !entry.page.isClosed())
        await attachSnifferDiagnostics(error, entry.page, this.selectors,
          { stage: "reconcile-uncertain" }).catch(() => {})
      return error
    }
    if (!entry || entry.page.isClosed())
      throw await uncertainError()
    // The originating turn may still be under background observation
    // (host timed out, plugin still watching): wait bounded for it to
    // settle instead of refusing round 2 instantly. Its completion
    // clears the mark; expiry keeps the precise refusal.
    while (entry.busy) {
      if (Date.now() >= deadline || signal?.aborted) throw await uncertainError()
      await new Promise((resolve) => setTimeout(resolve, 250))
      if (!pool.uncertainRecord(identity.keys, identity.agent, identity.model)) return null
      if (entry.page.isClosed()) throw await uncertainError()
    }
    // Evidence loop. Terminal evidence decides quickly; only a live
    // generation or an active challenge justifies waiting. A stable
    // terminal state with no deciding evidence fails fast precise
    // instead of holding the reconcile chain (and every later round)
    // for the full bound while the host timeout masks the cause —
    // that chain wedge is how rounds degrade to silent zero dispatch.
    let stableSince = null, stableKey = null
    let evidenceCandidate = null
    const proveEvidence = (kind, state) => {
      const key = `${kind}|${state.answers}|${state.lastAnswer}|${state.errors}`
      if (!evidenceCandidate || evidenceCandidate.key !== key)
        evidenceCandidate = { key, since: Date.now(), reads: 1 }
      else evidenceCandidate.reads++
      return evidenceCandidate.reads >= RECONCILE_MIN_READS
        && Date.now() - evidenceCandidate.since
          >= reconcileStableMs({ explicitDone: state.done === true })
    }
    // H62-2 binding proof, mirroring the durable stall reconcile
    // (H56-4): the dispatched prompt's user bubble still visible
    // (prompt-echo counts), the penultimate user turn hashing to
    // the dispatched prompt (user-turn), or an explicit bound
    // binding from the inspector. A conflict is positive foreign
    // evidence and is never outvoted. The prompt must reach the
    // inspector or no echo evidence exists at all.
    const normalizePrompt = (text) => String(text ?? "")
      .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
    const promptHash = typeof prompt === "string" && prompt
      ? digest(normalizePrompt(prompt)) : null
    const bindingOf = (state) => {
      if (state?.binding?.kind === "conflict") return "conflict"
      if (state?.binding?.bound === true
        && ["thread-history", "prompt-echo", "user-turn"]
          .includes(state.binding.kind)) return state.binding.kind
      const echo = state?.promptEcho
      if (Number.isInteger(echo?.exact) && Number.isInteger(echo?.body)
        && (echo.exact >= 1 || echo.body >= 1)) return "prompt-echo"
      if (promptHash && typeof state?.lastUserHash === "string"
        && state.lastUserHash === promptHash) return "user-turn"
      if (typeof state?.composerValue === "string" && prompt
        && normalizePrompt(state.composerValue) === normalizePrompt(prompt))
        return "exact-draft"
      // Dispatch-bound alert refusal captured by sendChat for this
      // exact transcript: binds only the refused shape (banner up,
      // answers unchanged), never a landed answer or a draft.
      if (state?.errors > 0 && state?.answers === entry.answers
        && boundSiteRefusal(entry, identity.keys))
        return "dispatch-alert"
      return null
    }
    for (;;) {
      const state = await this.inspectOnPage(entry.page, prompt)
      if (!state) throw await uncertainError()
      if (state.busy || state.challenge) evidenceCandidate = null
      let binding = bindingOf(state)
      // H78-1: an exact draft (or an error banner) binds the
      // composer/banner text only; a foreign thread can hold an
      // identical draft, so clearing the uncertain guard on it
      // alone enabled a duplicate dispatch of a turn that may
      // already have landed in the real thread — even under an
      // explicit binding conflict, which the draft branch used to
      // ignore entirely. Mirror the durable stall reconcile
      // (H75-1/H62-3): draft/refused evidence clears only with a
      // positive binding (thread-history, prompt-echo or
      // user-turn). Prior answer hashes verify the thread exactly
      // like reconcileCheckpoint; drift is conflict, never
      // outvoted by the draft. Arena candidate history is asserted
      // through its driver on the landed shape only, so it is not
      // guessed here.
      const exactDraft = state.answers === entry.answers
        && typeof state.composerValue === "string" && prompt
        && normalizePrompt(state.composerValue) === normalizePrompt(prompt)
      if (state.answers === entry.answers && !state.busy
        && !state.challenge && (exactDraft || state.errors > 0)
        && binding !== "conflict"
        && !["thread-history", "prompt-echo", "user-turn"].includes(binding)
        && entry.answerHashes?.length && !this.arenaCandidate) {
        try {
          await this.historyOnPage(entry.page, entry.answerHashes,
            { answerCount: entry.answers, additional: 0 })
          binding = "thread-history"
        } catch { binding = "conflict" }
      }
      const positiveBinding = ["thread-history", "prompt-echo",
        "user-turn", "dispatch-alert"].includes(binding)
      // Unbound/conflicting draft evidence never matures a proof
      // started under a bound read on another thread shape.
      if (exactDraft && !positiveBinding) evidenceCandidate = null
      // H62-2: exactly one new answer, bound to this dispatch. A
      // surplus count is foreign/ambiguous evidence, never the
      // landed probe (the old >= served a foreign thread's last
      // answer and recorded its count over this entry).
      const landed = state.answers === entry.answers + 1
        && state.lastAnswer && !state.challenge
        && binding && binding !== "conflict" && binding !== "exact-draft"
      const surplus = state.answers > entry.answers + 1
        && state.lastAnswer && !state.challenge
      const unboundLanded = state.answers === entry.answers + 1
        && state.lastAnswer && !state.challenge
        && (!binding || binding === "conflict" || binding === "exact-draft")
      if (landed && !state.busy && !state.errors && state.done !== false) {
        // Landed proof is strict (lane D): >=3 reads spanning the
        // reconcile silence window, all agreeing, binding included
        // in the evidence key so a binding flip resets the proof.
        // A partial holding for 2 reads / 400ms inside a burst
        // pause is never landed.
        if (proveEvidence(`landed:${binding}`, state)) {
          entry.lastPreciseRefusal = null
          return this.landedParallel(pool, entry, record, identity, state.lastAnswer,
          state.answers, toolPolicy)
        }
      } else if (exactDraft && !state.busy && !state.challenge
        && !state.errors
        // H78-1: positive binding only; exact-draft/conflict/no
        // binding keeps the guard (see above).
        && positiveBinding
        // Draft duplicate guard: the exact draft must hold idle
        // across the same silence window; a delayed submit landing
        // meanwhile resets the proof instead of duplicating. The
        // binding rides the evidence key, so a binding flip resets
        // the proof instead of maturing across threads.
        && proveEvidence(`draft:${binding}`, state)) {
        // Restored refused draft after a proven 418/quota refusal:
        // never fresh-dispatch it in this retry.
        if (stashedPreciseRefusal(entry, identity.keys))
          throw await uncertainError()
        // H78-2: clear only this entry's own guard; a scope-only
        // clear resolved the earliest same-scope guard, which can
        // belong to another entry whose turn is still unresolved.
        pool.clearUncertain(identity.keys, identity.agent, identity.model, entry)
        // The entry never became a website conversation; drop it and
        // keep its tab warm for the fresh dispatch. The exact draft
        // is still in that tab's composer: mark the page so the
        // fresh dispatch in this same retry passes preflight on
        // the exact proven-undispatched draft (expectedDrafts).
        this.draftResumePages.set(entry.page, prompt)
        pool.entries.delete(entry.id)
        pool.releaseWarm(entry.page)
        return null
      } else if (!state.busy && !state.challenge && state.errors > 0
        && state.answers === entry.answers
        // H62-3 (parallel side): a foreign error banner must not
        // clear this probe's uncertain guard and enable a resend.
        // Only banner evidence positively bound to the dispatched
        // thread/prompt (H78-1: an exact draft beside the banner
        // is not binding) or a proven precise refusal for this
        // exact probe clears it.
        && (positiveBinding
          || stashedPreciseRefusal(entry, identity.keys))
        && proveEvidence(`refused:${positiveBinding ? binding : "precise"}`, state)) {
        // Site refused the submitted turn (rate-limit/error alert, no
        // answer): terminal evidence, not an uncertain success. Clear
        // the mark so an explicit retest can dispatch fresh instead
        // of poisoning every later round for this model. A proven
        // precise refusal surfaces as itself instead of silently
        // fresh-dispatching the refused probe in this retry.
        if (stashedPreciseRefusal(entry, identity.keys))
          throw await uncertainError()
        pool.clearUncertain(identity.keys, identity.agent, identity.model, entry)
        pool.entries.delete(entry.id)
        pool.releaseWarm(entry.page)
        return null
      }
      const evidenceKind = surplus && !state.busy && !state.errors
        ? "surplus"
        : unboundLanded && !state.busy && !state.errors ? "unbound"
        : exactDraft && !state.busy && !state.challenge
          && !state.errors && !positiveBinding
          ? (binding === "conflict" ? "conflict-draft" : "unbound-draft")
          : state.answers === entry.answers && state.errors > 0
            && !state.busy && !positiveBinding
            && !stashedPreciseRefusal(entry, identity.keys)
            ? "unbound-refused" : null
      if (Date.now() >= deadline || signal?.aborted)
        throw await uncertainError(evidenceKind)
      const key = `${state.answers}|${state.busy}|${state.challenge}|${state.errors}|${state.lastAnswer}|${binding}|${state.composerValue === null ? "null" : state.composerValue ? "filled" : "empty"}`
      if (key !== stableKey) { stableKey = key; stableSince = Date.now() }
      // Busy-stuck landed answer: text stable across reads spanning
      // 12 s with the composer cleared is completion evidence even if
      // the busy marker never detaches. Shorter windows return
      // still-streaming partials as answers (slow generation holds a
      // partial stable for its whole run), so the window must exceed
      // streaming chunk cadence; the 30 s reconcile deadline bounds it.
      // Composer must be proven empty (null = unreadable/disagreeing
      // is unknown, never cleared) and no error may ride along.
      if (landed && state.busy
        && Date.now() - stableSince >= busyStuckStableMs({ textChanged: true })
        && state.composerValue === "" && state.errors === 0
        && state.done !== false) {
        return this.landedParallel(pool, entry, record, identity, state.lastAnswer,
          state.answers, toolPolicy)
      }
      // Fail fast only when no evidence candidate is maturing: a
      // landed/draft/refused shape inside its silence window must
      // get the full window to prove or reset.
      const maturing = evidenceCandidate
        && Date.now() - evidenceCandidate.since
          < reconcileStableMs({ explicitDone: state.done === true })
        && ((landed && !state.busy)
          || (state.answers === entry.answers && !state.busy))
      if (!maturing && !state.busy && !state.challenge
        && Date.now() - stableSince >= 2000)
        throw await uncertainError(evidenceKind)
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  // The one fresh cached catalogue enumeration may serve for this
  // profile, or null. Ambiguous scope (two fresh catalogues, e.g.
  // Arena Text+Code) serves nothing: enumeration must not guess a
  // section. A discovery error recorded after the catalogue was
  // cached also serves nothing, so a later login/layout failure is
  // never masked by the earlier list.
  #freshCatalogueForEnumeration(profile) {
    this.pruneExpiredCatalogues()
    const entries = [...this.catalogues.values()]
      .filter((entry) => entry.profile === profile && entry.models?.size > 0)
    if (entries.length !== 1) return null
    const [entry] = entries
    // Only this profile's own later failure (or an unscoped
    // site-level one) invalidates its cache: another account's
    // error must not force this account to rediscover.
    const error = this.shared.lastDiscoveryErrorByProfile.get(profile)
      ?? (this.shared.lastDiscoveryErrorProfile === null
        ? this.shared.lastDiscoveryError : null)
    if (error && error.at >= entry.discoveredAt) return null
    return entry.models
  }
  // Host enumeration vs explicit refresh: authorize() already
  // discovers and caches the catalogue for this exact profile, so a
  // host gateway enumerating models right after connect (Magpie
  // /v1/models, OpenCode provider refresh) must not depend on a
  // second live discovery succeeding seconds later — that flake
  // rendered a just-proven 23-model catalogue as gateway 0. Within
  // CATALOGUE_TTL_MS, and only when no discovery error was recorded
  // after that catalogue, enumeration serves the cached live
  // discovery; chat still verifies the exact selection against the
  // live picker before any submit. Explicit refresh
  // ({forceRefresh:true}: the refresh-models host action, the L0
  // model-test probe) always rediscovers and surfaces its precise
  // error. A missing map never serves a cache, an expired cache is
  // never served, and no disk catalogue is read or written.
  async models(profile, signal, options = {}) {
    // An incomplete map fails before the serial lane, any browser
    // launch or navigation: discovery must never mask the precise
    // BROWSER_MAPPING_REQUIRED behind a launch/login/429 failure,
    // and a catalogue tab must not be opened for a site that cannot
    // confirm chat (G4F/AskAI/T3/Infinall partial or empty maps).
    const started = performance.now()
    // True once this call is waiting on (or owns) a registered
    // in-flight discovery: that discovery notes/records its own
    // precise failure exactly once, so waiters never duplicate the
    // monitor terminal or the lastDiscoveryError note.
    let discoveryShared = false
    try {
      // Mapping-required (incomplete map, or custom-map Arena
      // without an explicit catalogueScope) precedes login-required:
      // signing in cannot repair a missing map or scope. Candidate
      // Arena has no selector map to require; its structural
      // validation runs inside discovery and fails closed there.
      if (this.mappingRequired()) throw this.mappingError("discovery")
      if (!this.arenaCandidate) requireSiteChatMapping(this.site, this.selectors)
      signal?.throwIfAborted()
      // Z6: concurrent explicit refreshes coalesce onto the
      // in-flight refresh instead of queueing serial discoveries
      // that starve chat; a non-refresh discovery still gets a
      // fresh owner run after it (below).
      if (options?.forceRefresh === true) {
        const inFlightRefresh = this.shared.discoveryInFlight.get(profile)
        if (inFlightRefresh?.forceRefresh) {
          discoveryShared = true
          return await this.raceAbort(inFlightRefresh.promise, signal)
        }
      }
      if (options?.forceRefresh !== true) {
        // Enumeration cache: a single fresh scope only (ambiguous
        // Arena Text+Code serves nothing and rediscovers live).
        const cached = this.#freshCatalogueForEnumeration(profile)
        // A cache hit is not a monitor particle: hosts enumerate on
        // every refresh/poll and every chat turn reuses the cache,
        // so recording each hit evicted real failures from the
        // bounded monitor. The live discovery that filled the cache
        // already recorded its catalogue-complete terminal.
        if (cached) return cached
        // Enumeration during discovery waits for that discovery and
        // serves its result (or its precise shared failure) instead
        // of queueing a second full discovery behind it — the
        // second discovery kept the host list partial for another
        // whole catalogue run, readable as "this site has no
        // models" (live finding 2026-12-21). Registration below is
        // synchronous, so concurrent enumeration on any instance of
        // this site coalesces onto the one in-flight discovery.
        const inFlight = this.shared.discoveryInFlight.get(profile)
        if (inFlight) {
          discoveryShared = true
          return await this.raceAbort(inFlight.promise, signal)
        }
      }
      // Owner path. Explicit refresh always rediscovers: it never
      // shares an in-flight enumeration, it waits for it in the
      // serial lane and then discovers live itself. The shared
      // discovery is not bound to one caller's signal — a caller
      // abort stops that caller waiting (raceAbort) while the
      // bounded discovery finishes and caches for the next
      // enumeration; it never cancels the waiters sharing it.
      const entry = { startedAt: this.catalogueNow(),
        forceRefresh: options?.forceRefresh === true, promise: null }
      entry.promise = (async () => {
        try {
          return await this.serial(profile,
            () => this.readModels(profile, undefined))
        } catch (error) {
          this.noteDiscoveryError(error, { record: false, profile })
          if (!(error instanceof Error) || !this.bugRecordedErrors.has(error))
            await this.bugRecord({ operation: "discovery", stage: "catalogue",
              outcome: "failed", durationMs: performance.now() - started, error,
              page: this.bugPage(profile), retry: { dispatched: false } })
          throw error
        }
      })()
      this.shared.discoveryInFlight.set(profile, entry)
      const clear = () => {
        if (this.shared.discoveryInFlight.get(profile) === entry)
          this.shared.discoveryInFlight.delete(profile)
      }
      entry.promise.then(clear, clear)
      discoveryShared = true
      return await this.raceAbort(entry.promise, signal)
    } catch (error) {
      // A caller abort is not a discovery failure: it must not
      // poison lastDiscoveryError or the monitor, and the shared
      // discovery keeps running for its other waiters.
      if (signal?.aborted && (error === signal.reason
        || error?.name === "AbortError" || error?.name === "TimeoutError"))
        throw error
      if (discoveryShared) throw error
      this.noteDiscoveryError(error, { record: false, profile })
      if (!(error instanceof Error) || !this.bugRecordedErrors.has(error))
        await this.bugRecord({ operation: "discovery", stage: "catalogue",
          outcome: "failed", durationMs: performance.now() - started, error,
          page: this.bugPage(profile), retry: { dispatched: false } })
      throw error
    }
  }
  // Catalogue for a chat turn: reuse a fresh (TTL-bounded) live
  // discovery instead of opening the model picker twice per probe.
  // Identity is still verified exactly by selectModel against the
  // live picker before any submit; a cached model that vanished
  // fails there, invalidates the cache, and the next turn
  // rediscovers. A model absent from the cache, or an expired
  // cache, forces one fresh discovery; expired + rediscovery
  // failure is a coded error, never dispatch on a stale catalogue.
  async catalogueFor(profile, modelId, signal, { serialDiscovery = false, deadline = null } = {}) {
    // A cached catalogue never resurrects an unmapped site: model
    // selection/probe paths reach here without chatTurn's gate, and
    // must refuse before reading the cache or touching a page.
    try { if (!this.arenaCandidate) requireSiteChatMapping(this.site, this.selectors) }
    catch (error) {
      this.noteDiscoveryError(error, { record: false, profile })
      await this.bugRecord({ operation: "discovery", stage: "catalogue",
        outcome: "failed", durationMs: 0, error,
        model: this.bugModel(modelId, profile), page: this.bugPage(profile),
        retry: { dispatched: false } })
      throw error
    }
    const cached = this.catalogueContaining(profile, modelId)
    if (cached) return cached // cache hit: no monitor record (see models())
    // A discovery already in flight for this profile (host
    // enumeration/refresh) is waited for, never raced with a
    // second picker read on the catalogue tab; its precise
    // failure surfaces here instead of an automatic re-discovery.
    const inFlight = this.shared.discoveryInFlight.get(profile)
    if (inFlight) {
      // Z7: waiting on in-flight discovery is deadline-bound.
      if (deadline) {
        const expiry = deadline.expiryPromise("queued", { dispatched: false })
        try {
          await Promise.race([this.raceAbort(inFlight.promise, signal), expiry])
        } finally { expiry.cancel?.() }
      } else await this.raceAbort(inFlight.promise, signal)
      deadline?.assert("queued", { dispatched: false })
      const waited = this.catalogueContaining(profile, modelId)
      if (waited) return waited
    }
    // Concurrent turns must not race discovery; a cache miss
    // discovers through the serial lane exactly once when asked.
    try {
      return await (serialDiscovery
        ? this.serial(profile, () => this.readModels(profile, signal), signal, { deadline })
        : this.readModels(profile, signal))
    } catch (error) {
      this.noteDiscoveryError(error, { record: false, profile })
      throw error
    }
  }
  // Conversation evidence on a tab: visible assistant answers
  // (Arena: driver snapshot answers). Read-only. K28-5: an
  // unreadable page fails CLOSED (reads as holding a
  // conversation): the old fail-open false let picker discovery
  // run on, navigate, or adopt a live thread whose answer locator
  // merely errored. Only a proven-empty read returns false; a
  // closed/absent tab holds nothing readable.
  async pageHoldsConversation(candidate) {
    if (!candidate || candidate.isClosed()) return false
    if (this.arenaCandidate) {
      const snap = await this.arenaCandidateDriver.snapshot(candidate)
        .catch(() => null)
      if (!snap || !Array.isArray(snap.answers)) return true
      return snap.answers.length > 0
    }
    if (!this.selectors.assistant) return false
    try {
      return await candidate.locator(this.selectors.assistant)
        .filter({ visible: true }).count() > 0
    } catch { return true }
  }
  async connectedPage(profile, signal, { evidence = false } = {}) {
    // Managed tabs only (H44-3): the recorded connected/catalogue
    // anchor, pool conversation tabs and warm probe tabs are tabs
    // MaxRouter opened and owns. An unmanaged tab the user opened
    // or reopened in the same window is never adopted, read as the
    // anchor/catalogue, or navigated — adopting one let discovery
    // navigate an open thread view home and destroy it.
    const recorded = [this.connectedPages.get(profile),
      this.cataloguePages.get(profile)]
    // K28-6: a recorded anchor the user navigated off-site is not
    // returned unchecked as the connected/evidence tab. Prefer an
    // on-site (or blank launch) recorded tab; an off-site recorded
    // tab falls through to the reopen scan, which never adopts or
    // navigates it. Evidence callers additionally require the
    // recorded on-site tab itself, not busy with another turn:
    // reading a busy/off-site tab as reconciliation evidence can
    // serve a foreign answer.
    const siteOrigin = new URL(this.site.url).origin
    const anchorUsable = (candidate) => {
      if (!candidate || candidate.isClosed()) return false
      if (candidate.url() === "about:blank") return !evidence
      try { return new URL(candidate.url()).origin === siteOrigin }
      catch { return false }
    }
    let page = recorded.find(anchorUsable)
      ?? recorded.find((candidate) => candidate && !candidate.isClosed()
        && !evidence && candidate.url() === "about:blank")
      ?? (evidence ? null
        : recorded.find((candidate) => candidate && candidate.isClosed())
          ?? null)
    if (evidence) {
      if (!page) {
        const error = new Error("BROWSER_TURN_UNCERTAIN: the recorded evidence tab is closed, off-site, or unavailable and the turn will not be resent")
        Object.defineProperties(error, {
          innerStage: { value: "reconcile-uncertain", configurable: true },
          nextStep: { value: "do-not-resend: check the site tab for the landed answer and reconcile from tab evidence before any new dispatch", configurable: true },
          automaticRetry: { value: false, configurable: true }
        })
        throw error
      }
      if (this.pool(profile).pageHasBusyEntry(page)) {
        const error = new Error("BROWSER_CONVERSATION_BUSY: the evidence tab is busy with another turn; it was not read as reconciliation evidence and nothing was dispatched")
        Object.defineProperties(error, {
          innerStage: { value: "conversation-busy", configurable: true },
          notDispatched: { value: true, configurable: true },
          dispatchAttempted: { value: false, configurable: true },
          automaticRetry: { value: false, configurable: true },
          nextStep: { value: "wait for the in-flight turn on that tab to finish, then reconcile the uncertain turn from its evidence; do not resend", configurable: true }
        })
        throw error
      }
      this.connectedPages.set(profile, page)
      return page
    }
    if (page?.isClosed()) {
      // Promote only a completed/provably-undispatched warm probe
      // from this same isolated profile (a managed tab). A warm
      // page can remain marked busy for the short interval in
      // which its operation finishes cleanup; wait boundedly for
      // that state to clear rather than failing a concurrent
      // independent probe. Busy, uncertain and navigation-failed
      // pages are never promoted, and no unmanaged tab is adopted
      // in their place.
      const closedPage = page
      const context = this.contexts.get(profile) ?? page.context?.() ?? null
      const pool = this.pool(profile)
      const origin = new URL(this.site.url).origin
      const sameOrigin = (candidate) => {
        if (candidate.isClosed()) return false
        try { return new URL(candidate.url()).origin === origin } catch { return false }
      }
      const safeCandidate = (candidate) => sameOrigin(candidate)
        && !pool.pageHasUncertain(candidate) && !pool.pageHasBusyEntry(candidate)
        && !recordedNavigationFailure(candidate)
      const deadline = Date.now() + CONNECTED_PAGE_RECOVERY_WAIT_MS
      for (;;) {
        signal?.throwIfAborted()
        // Another request may already have promoted the warm page while we
        // were waiting. Reuse that established anchor, not a second tab.
        const established = [this.connectedPages.get(profile),
          this.cataloguePages.get(profile)]
          .find((candidate) => candidate && candidate !== closedPage
            && !candidate.isClosed())
        if (established && safeCandidate(established)) {
          if (!pool.warmPages.has(established) || pool.promoteWarm(established)) {
            page = established
            break
          }
        }
        const pages = context?.pages() || []
        const warm = pages.find((candidate) => pool.warmPages.has(candidate) && safeCandidate(candidate))
        if (warm && pool.promoteWarm(warm)) {
          page = warm
          this.cataloguePages.set(profile, page)
          break
        }
        const busyWarmExists = pages.some((candidate) => pool.warmPages.has(candidate)
          && sameOrigin(candidate) && !pool.pageHasUncertain(candidate)
          && !recordedNavigationFailure(candidate) && pool.pageHasBusyEntry(candidate))
        if (!busyWarmExists || Date.now() >= deadline) {
          const error = new Error("BROWSER_SESSION_TAB_CLOSED: the connected website tab was closed and no managed warm/catalogue tab remains; unmanaged tabs in the window are never adopted or navigated, and no new tab was opened. Next step: run Connect again, or refresh models so discovery opens its own managed catalogue tab; your other tabs were left untouched")
          Object.defineProperties(error, {
            innerStage: { value: "connected-tab-closed", configurable: true },
            nextStep: { value: "run Connect again, or refresh models so discovery opens its own managed catalogue tab; unmanaged tabs are never adopted",
              configurable: true },
            notDispatched: { value: true, configurable: true },
            dispatchAttempted: { value: false, configurable: true },
            automaticRetry: { value: false, configurable: true }
          })
          throw error
        }
        await delay(CONNECTED_PAGE_RECOVERY_POLL_MS, undefined, { signal })
      }
    }
    if (!page) {
      const context = await this.context(profile)
      const pages = context.pages().filter((candidate) => !candidate.isClosed())
      // Initial profile reopening only: never navigate away a tab
      // the user is using (e.g. a manual Google sign-in), and never
      // adopt a same-origin tab holding a conversation — that is
      // an unmanaged thread view, and recording it as the anchor
      // let discovery navigate it home (H44-3). A same-origin tab
      // with no conversation evidence may serve as the reopened
      // anchor without navigation; a blank launch tab may be
      // navigated to the fixed site root. Anything else refuses
      // precise and discovery opens its own managed tab instead.
      const origin = new URL(this.site.url).origin
      const onSite = pages.filter((candidate) => {
        try { return new URL(candidate.url()).origin === origin }
        catch { return false }
      })
      for (const candidate of onSite) {
        // H78-6: a tab carrying uncertain dispatch evidence is
        // never adopted as the anchor/catalogue, even with no
        // visible answer yet; discovery must leave it untouched.
        if (this.pool(profile).pageHasUncertain(candidate)) continue
        if (!await this.pageHoldsConversation(candidate)) {
          page = candidate
          break
        }
      }
      page ??= pages.find((candidate) => candidate.url() === "about:blank")
      if (!page) {
        const threadTab = onSite.length > 0
        const error = new Error(threadTab
          ? "BROWSER_DISCOVERY_WOULD_DISTURB: the only site tab in this window holds a conversation MaxRouter does not manage; it was not adopted, read as the catalogue, or navigated. Next step: refresh models so discovery opens its own managed catalogue tab, or run Connect again; your thread tab was left untouched"
          : pages.length
            ? "BROWSER_NOT_READY: finish signing in on the website tab, then retry; no tab was navigated away"
            : "BROWSER_SESSION_TAB_CLOSED: no existing website tab; no new tab was opened")
        Object.defineProperties(error, {
          innerStage: { value: threadTab
            ? "unmanaged-thread-tab" : "connected-tab-missing",
            configurable: true },
          nextStep: { value: threadTab
            ? "refresh models so discovery opens its own managed catalogue tab, or run Connect again; the unmanaged thread tab is never adopted or navigated"
            : "finish signing in on the website tab, then retry",
            configurable: true },
          notDispatched: { value: true, configurable: true },
          dispatchAttempted: { value: false, configurable: true },
          automaticRetry: { value: false, configurable: true }
        })
        throw error
      }
      // A denied document can leave the tab on about:blank; its
      // recorded 403/429 is a retained stop, never a blank tab to
      // navigate again as a fresh probe.
      const recordedStop = recordedNavigationFailure(page)
      if (recordedStop === "BROWSER_ACCESS_DENIED"
        || recordedStop === "BROWSER_RATE_LIMITED")
        throw new Error(recordedStop)
      this.connectedPages.set(profile, page)
      // Only initial profile reopening may need navigation on its existing
      // blank tab. Once selected, never reload it for a chat/model probe.
      if (new URL(page.url()).origin !== new URL(this.site.url).origin) await navigateSite(page, this.site)
    }
    this.connectedPages.set(profile, page)
    return page
  }
  // Discovery side-effect guard: model discovery never clicks New
  // Chat, never sends, and never detaches or navigates a tab that
  // holds a conversation. It runs on a dedicated plugin-owned
  // catalogue tab in the same isolated context; the connected
  // anchor is catalogue/sign-in only. When no catalogue tab can be
  // opened and the anchor holds a conversation, discovery refuses
  // precisely (BROWSER_DISCOVERY_WOULD_DISTURB) instead of
  // destroying the thread. Unmanaged user tabs are never adopted.
  async readModels(profile, signal) {
    return this.bugOperation({ operation: "discovery", stage: "catalogue",
      page: this.bugPage(profile), retry: { dispatched: false } }, async () => {
      signal?.throwIfAborted()
      try {
        if (!this.arenaCandidate) requireSiteChatMapping(this.site, this.selectors)
        const models = await this.discoverCatalogue(profile, signal)
        // Candidate discovery caches each scope separately inside
        // arenaCandidateDiscover; the merged return must not be
        // cached as one mixed-modality catalogue.
        return this.arenaCandidate ? models
          : this.cacheCatalogue(profile, models)
      } catch (error) {
        this.noteDiscoveryError(error, { record: false, profile })
        throw error
      }
    }, { resultCounts: (models) => ({ models: models?.size ?? 0 }),
      resultStage: () => "catalogue-complete" })
  }
  async discoverCatalogue(profile, signal) {
    const pool = this.pool(profile)
    const anchor = this.connectedPages.get(profile) ?? null
    let page = this.cataloguePages.get(profile) ?? null
    if (page?.isClosed()) { page = null; this.cataloguePages.delete(profile) }
    // A recorded 403/429 is a retained hard stop, scoped to exactly
    // those two codes: discovery must not re-probe the site (no new
    // tab, no navigation, no DOM read) until the owner explicitly
    // reconnects. Other recorded failures (401/5xx/timeout) keep the
    // explicit-refresh re-navigation path below.
    const hardStop = (candidate) => {
      if (!candidate || candidate.isClosed()) return null
      const code = recordedNavigationFailure(candidate)
      return code === "BROWSER_ACCESS_DENIED" || code === "BROWSER_RATE_LIMITED" ? code : null
    }
    const retainedStop = hardStop(anchor) ?? hardStop(page)
    if (retainedStop) throw new Error(retainedStop)
    // C36-9: awaitingToolCallName and a live tool-turn state are
    // conversation evidence exactly like awaitingToolCallId: a
    // tab mid tool-turn (name-only pending call, repair/chunk
    // state machine) must never read as a free catalogue tab.
    const entryOn = (candidate) => [...pool.entries.values()].some((entry) =>
      entry.page === candidate
      && (entry.answers > 0 || entry.busy || entry.awaitingToolCallId
        || entry.awaitingToolCallName || entry.toolTurnState
        || entry.reservation))
    // H78-6: uncertain dispatch evidence on a tab makes it
    // reconciliation evidence, exactly like a held conversation:
    // catalogue discovery must never run on, navigate, click
    // through or otherwise mutate that tab (picker discovery
    // would destroy the landed/uncertain state). Such a tab is
    // skipped for a dedicated catalogue tab, or discovery
    // refuses precise when none can be opened.
    const uncertainOn = (candidate) => !!candidate
      && pool.pageHasUncertain(candidate)
    const anchorUncertain = uncertainOn(anchor)
    const hasAnswers = (candidate) => this.pageHoldsConversation(candidate)
    const anchorHoldsConversation = anchor
      ? anchorUncertain || entryOn(anchor) || await hasAnswers(anchor) : false
    // H44-3: a recorded catalogue page that now holds a
    // conversation, or that the user navigated off-site, is never
    // read as the catalogue or navigated home — discovery opens
    // its own dedicated managed tab and leaves that tab untouched.
    // (Previously only an entry/anchor conversation was excluded,
    // so an adopted unmanaged thread tab reached the navigate-home
    // recovery below and its thread view was destroyed.)
    const pageOffSite = page && (() => {
      try { return new URL(page.url()).origin !== new URL(this.site.url).origin }
      catch { return true }
    })()
    if (page && (uncertainOn(page) || entryOn(page) || pageOffSite || await hasAnswers(page)))
      page = null // dedicated catalogue tab required; never disturb this tab
    let openedDedicated = false
    if (!page && !anchorHoldsConversation) {
      // Tab architecture: the connected anchor doubles as the
      // catalogue tab (authorize() records it as such) and each
      // conversation owns its own tab. Only when the anchor holds a
      // conversation does discovery open a dedicated catalogue tab
      // above; opening one unconditionally on a models()-first /
      // profile-reopen path left a permanent extra tab
      // (anchor + catalogue + conversation) that no flow reclaimed.
      // Adopt only an on-site anchor with no conversation evidence:
      // an off-site sign-in tab is never navigated or read as the
      // catalogue, and a recorded navigation failure keeps the
      // dedicated-tab retry path below.
      const candidate = anchor && !anchor.isClosed() ? anchor
        : await this.connectedPage(profile, signal).catch((error) => {
          // A retained 403/429 stop must not fall through to opening
          // a dedicated catalogue tab: that is the re-probe it forbids.
          if (error?.message === "BROWSER_ACCESS_DENIED"
            || error?.message === "BROWSER_RATE_LIMITED") throw error
          return null
        })
      const onSite = candidate && (() => {
        try { return new URL(candidate.url()).origin === new URL(this.site.url).origin }
        catch { return false }
      })()
      // An on-site candidate carrying a retained 403/429 stop ends
      // discovery here; opening a dedicated catalogue tab would be
      // exactly the re-probe the stop forbids.
      if (candidate && onSite && hardStop(candidate)) throw new Error(hardStop(candidate))
      if (candidate && onSite && !uncertainOn(candidate)
        && !entryOn(candidate)
        && !recordedNavigationFailure(candidate)
        && !await hasAnswers(candidate)) {
        page = candidate
        this.cataloguePages.set(profile, page)
      }
    }
    if (!page) {
      // Open MaxRouter's own managed catalogue tab in the profile
      // context. context() itself refuses precise when the window
      // was closed by the user (retained stop), so this never
      // silently relaunches a closed window or adopts a user tab.
      const openTab = async () => {
        const known = this.contexts.get(profile)
        // Retained stop: the recorded anchor closed and no open
        // context is known — discovery must not silently relaunch
        // a replacement window/tab. Only a still-open window
        // (known context, e.g. holding the user's own tab) may
        // gain MaxRouter's own managed catalogue tab.
        if (!known && anchor?.isClosed())
          throw new Error("BROWSER_SESSION_TAB_CLOSED: the connected website tab was closed; no replacement tab or window was opened. Next step: run Connect again")
        const context = known ?? await this.context(profile)
        return openManagedTab(context)
      }
      try {
        page = await openTab()
      } catch (error) {
        if (String(error?.message || "").startsWith("ONE_BROWSER_TAB_BUDGET"))
          throw error
        if (anchorHoldsConversation) {
          const disturb = new Error(anchorUncertain
            ? "BROWSER_DISCOVERY_WOULD_DISTURB: the connected tab carries uncertain dispatch evidence and no separate catalogue tab could be opened; discovery did not run on, navigate or mutate that tab. Next step: reconcile the uncertain turn from that tab first, then refresh models; do not resend"
            : "BROWSER_DISCOVERY_WOULD_DISTURB: the connected tab holds a conversation and no separate catalogue tab could be opened; nothing was sent, cleared or detached")
          Object.defineProperties(disturb, {
            innerStage: { value: anchorUncertain
              ? "reconcile-uncertain" : "conflict-tab-live",
              configurable: true },
            nextStep: { value: anchorUncertain
              ? "do-not-resend: reconcile the uncertain turn from the connected tab's evidence, then refresh models so discovery opens its own managed catalogue tab"
              : "finish or close the conversation tab manually, then refresh models; discovery never disturbs a held conversation",
              configurable: true },
            notDispatched: { value: true, configurable: true },
            dispatchAttempted: { value: false, configurable: true },
            automaticRetry: { value: false, configurable: true }
          })
          throw disturb
        }
        throw error
      }
      if (!page || page.isClosed() || entryOn(page) || uncertainOn(page)) {
        if (anchorHoldsConversation || uncertainOn(page)) {
          const disturb = new Error("BROWSER_DISCOVERY_WOULD_DISTURB: the only available tab carries a conversation or uncertain dispatch evidence and no separate catalogue tab could be opened; discovery did not run on, navigate or mutate that tab. Next step: reconcile the uncertain turn from that tab first, then refresh models; do not resend")
          Object.defineProperties(disturb, {
            innerStage: { value: "reconcile-uncertain", configurable: true },
            nextStep: { value: "do-not-resend: reconcile the uncertain turn from that tab's evidence, then refresh models so discovery opens its own managed catalogue tab",
              configurable: true },
            notDispatched: { value: true, configurable: true },
            dispatchAttempted: { value: false, configurable: true },
            automaticRetry: { value: false, configurable: true }
          })
          throw disturb
        }
        throw new Error("BROWSER_SESSION_TAB_CLOSED: no catalogue tab could be opened")
      }
      openedDedicated = true
      this.cataloguePages.set(profile, page)
    }
    signal?.throwIfAborted()
    // H78-6 final guard: whatever path selected this page, an
    // uncertain-evidence tab is never navigated or discovered on.
    if (uncertainOn(page)) {
      const disturb = new Error("BROWSER_DISCOVERY_WOULD_DISTURB: the selected catalogue tab carries uncertain dispatch evidence; discovery did not run on, navigate or mutate that tab. Next step: reconcile the uncertain turn from that tab first, then refresh models; do not resend")
      Object.defineProperties(disturb, {
        innerStage: { value: "reconcile-uncertain", configurable: true },
        nextStep: { value: "do-not-resend: reconcile the uncertain turn from that tab's evidence, then refresh models so discovery opens its own managed catalogue tab",
          configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        automaticRetry: { value: false, configurable: true }
      })
      throw disturb
    }
    const onSite = () => {
      try { return new URL(page.url()).origin === new URL(this.site.url).origin }
      catch { return false }
    }
    // A recorded 403/429 on the catalogue page is a retained stop,
    // cleared only by an explicit reconnect: discovery throws it
    // instead of re-navigating. Explicit discovery may still
    // re-navigate the plugin-owned catalogue page once after a
    // recorded 401/5xx/timeout, or home when it holds a conversation
    // with no picker; never the anchor, never New Chat.
    if (hardStop(page)) throw new Error(hardStop(page))
    if (!onSite() && !openedDedicated) {
      // Defensive: a pre-existing tab that is off-site here is one
      // the user navigated; never navigate it back (H44-3).
      const error = new Error("BROWSER_DISCOVERY_WOULD_DISTURB: the recorded catalogue tab is no longer on the site and may hold your own view; it was not navigated. Next step: refresh models again so discovery opens its own managed catalogue tab")
      Object.defineProperties(error, {
        innerStage: { value: "catalogue-tab-off-site", configurable: true },
        nextStep: { value: "refresh models again so discovery opens its own managed catalogue tab; the off-site tab is never navigated",
          configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        automaticRetry: { value: false, configurable: true }
      })
      throw error
    }
    if (!onSite() || recordedNavigationFailure(page))
      await navigateSite(page, this.site)
    signal?.throwIfAborted()
    if (this.arenaCandidate)
      return this.arenaCandidateDiscover(page, profile, signal)
    try {
      return await this.discoverOnPage(page, signal)
    } catch (error) {
      if (!String(error?.message || "").startsWith("BROWSER_LAYOUT_CHANGED")) throw error
      if (!await hasAnswers(page)) throw error
      if (!openedDedicated || page === anchor || entryOn(page)) {
        // H44-3: navigate-home recovery is only for a tab this
        // discovery opened itself. A pre-existing tab showing a
        // conversation without a picker may be the user's thread
        // view; navigating it home would destroy that view.
        const disturb = new Error("BROWSER_DISCOVERY_WOULD_DISTURB: the catalogue tab shows a conversation without a model picker and was not opened by this discovery; it was not navigated home, sent to, cleared or detached. Next step: refresh models again so discovery opens its own managed catalogue tab")
        Object.defineProperties(disturb, {
          innerStage: { value: "catalogue-conversation-no-picker",
            configurable: true },
          nextStep: { value: "refresh models again so discovery opens its own managed catalogue tab; the conversation tab is never navigated home",
            configurable: true },
          notDispatched: { value: true, configurable: true },
          dispatchAttempted: { value: false, configurable: true },
          automaticRetry: { value: false, configurable: true }
        })
        throw disturb
      }
      // Conversation page without a picker (Duck.ai Reply shape)
      // on the tab this discovery opened: navigate that managed
      // catalogue tab home and discover there. No New Chat click,
      // no detach, serial thread intact.
      signal?.throwIfAborted()
      await waitForIdle(page, this.selectors.busy, { signal }).catch(() => {})
      signal?.throwIfAborted()
      await navigateSite(page, this.site)
      return this.discoverOnPage(page, signal)
    }
  }
  async chat(profile, request, signal) { return (await this.chatTurn(profile, request, signal)).text }

  // Sniffer evidence sink: append the sanitized structural snapshot
  // to the bounded local diagnostics log (docs/DIAGNOSTICS.md).
  // Best-effort only; a log failure never replaces the real error.
  // Idle cleanup for this site window (also run by the shared
  // reaper): closes the context only on a planner closeWindow
  // verdict. Returns whether a window was closed.
  async reapIdleSiteWindow(now = Date.now()) {
    return reapIdleSiteWindowFor(this.site.id, this.shared, now,
      this.options.conversationIdleMs, this.store())
  }
  // Sanitised one-browser window snapshot: site, open-profile count,
  // live blockers and last use only — never a profile ID or path.
  oneBrowserWindows() {
    // Status is synchronous: serve the last durable-activity merge
    // and kick a throttled refresh so the next read is current.
    // Gate/reap decisions always refresh before deciding.
    for (const [siteId, shared] of sharedBySite)
      if ((shared.contexts.size > 0 || shared.starting.size > 0)
        && (!shared.durableActivity
          || Date.now() - shared.durableActivity.at > 5_000))
        void refreshDurableActivity(siteId, shared,
          siteId === this.site.id ? this.store() : null)
    return siteWindowSnapshot()
      .sort((a, b) => a.site.localeCompare(b.site))
      .map((window) => ({
        site: window.site,
        openProfiles: window.profiles.length,
        blockers: liveBlockers(window.activity),
        lastUsedAt: window.lastUsedMs
      }))
  }
  // Sanitized runtime state counts: the sniffer evidence for a wedge
  // that never reaches a page (lane queue behind a challenge gate,
  // pool/uncertain growth). Counts only, never identifiers.
  stateCounts(profile) {
    const pool = this.pools.get(profile)
    const lane = this.probeLanes.get(profile)
    const context = this.contexts.get(profile)
    return {
      laneActive: lane?.active || 0,
      laneWaiters: lane?.waiters.length || 0,
      gatePages: this.challengeGates.get(profile)?.pages.size || 0,
      entries: pool?.entries.size || 0,
      warmPages: pool?.warmPages.size || 0,
      uncertain: pool?.uncertain.size || 0,
      guardSaturated: pool?.uncertainSaturated ? 1 : 0,
      pages: context ? context.pages().filter((page) => !page.isClosed()).length : 0,
      queueDepth: this.queueDepths.get(profile) || 0,
      claimCounts: pool?.claimCounts() ?? null
    }
  }
  attachStateDiagnostics(error, profile) {
    if (!(error instanceof Error) || !Object.isExtensible(error) || error.stateDetail) return error
    let state
    try { state = this.stateCounts(profile) } catch { return error }
    Object.defineProperties(error, {
      snifferState: { value: state, configurable: true },
      stateDetail: { value: `state=lane${state.laneActive}/${state.laneWaiters},gate${state.gatePages},entries${state.entries},warm${state.warmPages},uncertain${state.uncertain},guardSaturated${state.guardSaturated},pages${state.pages}`, configurable: true }
    })
    return error
  }
  // Bug monitor context (OMNIX-style structured recorder): counts,
  // enums and timing only — never prompt/answer/tool content,
  // credentials, cookies or personal data. The diagnostics writer
  // re-sanitizes every field before it reaches disk.
  attachBugContext(error, { entry = null, identity = null, stage = null,
    startedAt = null, answersBefore = null, toolResultTurn = false,
    profile = null } = {}) {
    if (!(error instanceof Error) || !Object.isExtensible(error)
      || error.bugContext) return error
    const code = error.name === "TimeoutError" || error.name === "AbortError"
      ? "BROWSER_CANCELLED" : String(error.message || "").split(":", 1)[0]
    const state = entry?.toolTurnState ?? null
    // A repair-exhausted terminal cleared the state machine; its
    // preserved snapshot is this error's ground truth (stage,
    // sends, repair breakdown), not cumulative entry counters.
    const preserved = !state && error.repairExhausted === true
      ? entry?.lastToolLoop ?? null : null
    const pendingKind = state?.pending?.kind ?? preserved?.stage ?? null
    const loopStage = ["guard-repair", "marker-repair", "ack-repair",
      "chunk-part", "chunk-final", "chunk-completion"].includes(pendingKind)
      ? pendingKind
      : toolResultTurn || entry?.awaitingToolCallId || entry?.awaitingToolCallName
        ? "final-confirmation" : "host"
    const outcome = code === "BROWSER_TURN_UNCERTAIN" ? "uncertain"
      : error.guestQuotaGate && error.notDispatched ? "login-required"
      : error.guestQuotaGate ? "site-refused"
      : code === "BROWSER_LOGIN_REQUIRED" ? "login-required"
      : code === "BROWSER_SITE_ERROR" ? "site-refused"
      : code === "BROWSER_CANCELLED" ? "cancelled" : "failed"
    const counts = error.snifferSnapshot?.counts ?? {}
    let modelName = null
    try {
      modelName = identity?.model
        ? this.resolveCatalogueModel(
            this.catalogueContaining(profile, identity.model), identity.model)?.name
          ?? null : null
    } catch { modelName = null }
    Object.defineProperties(error, {
      bugContext: {
        value: Object.freeze({
          schema: "maxrouter-bug-v1", site: this.site.id,
          step: stage || error.browserStage || error.innerStage || null,
          model: modelName, modelId: identity?.model ?? entry?.model ?? null,
          timing: {
            elapsedMs: startedAt ? Math.max(0, Date.now() - startedAt) : null,
            timeoutMs: this.options.turnTimeoutMs || this.options.timeoutMs || 120_000
          },
          errorClass: bugErrorClass(code, error),
          fingerprint: error.snifferSnapshot?.fingerprint ?? null,
          toolLoop: {
            stage: loopStage, outcome,
            sends: state?.sends ?? preserved?.sends
              ?? entry?.dispatches ?? null,
            guardRepairs: state?.guardRepairs ?? preserved?.guardRepairs ?? null,
            markerRepairs: state?.markerRepairs ?? preserved?.markerRepairs ?? null,
            ackRepairs: state?.ackRepairs ?? preserved?.ackRepairs ?? null,
            answersBefore,
            answersObserved: Number.isInteger(counts.assistant)
              ? counts.assistant : entry?.answers ?? null,
            expectedAnswers: entry?.answersAtDispatch ?? answersBefore,
            busy: Number.isInteger(counts.busy) ? counts.busy > 0 : null
          }
        }),
        configurable: true
      }
    })
    return error
  }
  async recordDiagnostics(error, profile) {
    // C24: diagnostics must never mask the turn error, including
    // on a frozen error object.
    if (!(error instanceof Error) || error.diagnosticsRecorded
      || diagnosticsRecordedErrors.has(error)) return
    if (profile) this.attachStateDiagnostics(error, profile)
    const snapshot = error.snifferSnapshot
      ? { ...error.snifferSnapshot, state: error.snifferState }
      : error.snifferState ? {
          stage: error.browserStage || null,
          code: error.name === "TimeoutError" || error.name === "AbortError"
            ? "BROWSER_CANCELLED" : String(error.message || "").split(":", 1)[0] || null,
          challenge: !!error.challengeWaiting || (error.snifferState.gatePages > 0),
          state: error.snifferState
        } : null
    if (!snapshot) return
    // Every recorded failure carries the bug-monitor shape, even
    // when the throw site had no entry/identity context to attach.
    if (!error.bugContext) this.attachBugContext(error, {
      stage: snapshot.stage || error.browserStage || error.innerStage || null
    })
    if (error.bugContext) snapshot.bug = {
      ...error.bugContext,
      fingerprint: error.bugContext.fingerprint ?? snapshot.fingerprint ?? null
    }
    diagnosticsRecordedErrors.add(error)
    if (Object.isExtensible(error))
      Object.defineProperties(error, { diagnosticsRecorded: { value: true, configurable: true } })
    await appendDiagnosticsLog(this.site.id, snapshot).catch(() => {})
    // One failure, one bug-monitor terminal: if an inner wrapper
    // (discovery catalogue, Arena routing, ...) already recorded
    // this exact error, the diagnostics snapshot must not add a
    // second terminal; and once diagnostics records it, the outer
    // tool-loop/chat wrappers must not record it again.
    if (this.bugRecordedErrors.has(error) || error.bugRecorded === true)
      return
    this.markBugRecorded(error)
    // Canonical bug monitor: Gemma quota/tool-loop precision lands in
    // the one maxrouter-bugs.jsonl (detail.toolLoop/guestQuotaGate),
    // alongside the sniffer snapshot above. Allowlist-only fields.
    if (error.bugContext) {
      const bug = error.bugContext
      const loop = bug.toolLoop || {}
      await this.bugRecord({
        operation: loop.stage && loop.stage !== "host" ? "tool-loop" : "chat",
        stage: bug.step || snapshot.stage || "unknown",
        outcome: loop.outcome === "uncertain" ? "uncertain"
          : ["login-required", "site-refused"].includes(loop.outcome) ? "blocked"
          : loop.outcome === "cancelled" ? "cancelled" : "failed",
        durationMs: bug.timing?.elapsedMs ?? 0,
        model: { ...this.bugModel(
            typeof bug.modelId === "string" && bug.modelId.includes("/")
              ? bug.modelId.split("/").at(-1) : bug.modelId, null),
          label: bug.model },
        error,
        page: { fingerprint: bug.fingerprint ?? snapshot.fingerprint ?? null,
          counts: snapshot.counts, viewport: snapshot.viewport,
          challenge: snapshot.challenge },
        retry: { dispatched: typeof error.dispatchAttempted === "boolean"
          ? error.dispatchAttempted : error.notDispatched ? false : null },
        counts: { sends: loop.sends, guardRepairs: loop.guardRepairs,
          markerRepairs: loop.markerRepairs, ackRepairs: loop.ackRepairs,
          // Canonical dispatch count for this host turn (the
          // stamped turn count outranks the loop send tally, which
          // can be cumulative over the conversation).
          dispatchCount: Number.isInteger(error.dispatchCount)
            ? error.dispatchCount : loop.sends,
          answersBefore: loop.answersBefore,
          answersObserved: loop.answersObserved,
          expectedAnswers: loop.expectedAnswers },
        detail: { stepOutcome: loop.outcome, timeoutMs: bug.timing?.timeoutMs,
          busy: loop.busy,
          ...(error.guestQuotaGate === true ? { guestQuotaGate: true } : {}),
          quotaGate: error.quotaGate ?? null,
          diagnosis: typeof error.diagnosis === "string" ? error.diagnosis : null,
          httpStatus: Number.isInteger(error.httpStatus) ? error.httpStatus : null,
          challengeKind: typeof error.challengeKind === "string"
            ? error.challengeKind : null,
          toolLoop: { stage: loop.stage, outcome: loop.outcome } }
      })
    }
    // The bugContext event above is this failure's terminal record;
    // a second chat-dispatch event for the same error duplicated
    // every diagnosed chat failure in the monitor.
    if (!error.bugContext) await this.recordBug({ step: "chat-dispatch", outcome: "failed",
      code: snapshot.code, challenge: snapshot.challenge,
      counts: snapshot.counts, viewport: snapshot.viewport,
      pageFingerprint: snapshot.fingerprint, dispatchCount: null,
      dispatched: typeof error.dispatchAttempted === "boolean"
        ? error.dispatchAttempted : error.notDispatched ? false : null,
      diagnosis: typeof error.diagnosis === "string" ? error.diagnosis : null,
      httpStatus: Number.isInteger(error.httpStatus) ? error.httpStatus : null,
      quotaGate: ["guest", "limit"].includes(error.quotaGate)
        ? error.quotaGate : null,
      guestQuotaGate: error.guestQuotaGate === true })
  }
  // Own tab per conversation (F6): a warm completed probe tab, else
  // a new tab in the same isolated context. The connected anchor
  // is sign-in/catalogue only and is never handed to a conversation.
  async openConversationPage(profile, pool, signal) {
    const warm = pool.acquireWarm()
    if (warm) return warm
    const context = this.contexts.get(profile)
    if (context) return openManagedTab(context)
    if (this.reuseConnectedTab) {
      const anchor = await this.connectedPage(profile, signal)
      return openManagedTab(anchor.context())
    }
    const opened = await this.context(profile)
    return openManagedTab(opened)
  }
  // Pool-routed manual claim (R5): repair-continuation, resumeEntry
  // and uncertain-reconcile handles go through the pool's own claim
  // handle so release/rollback wake FIFO entry/tab waiters exactly
  // like a pool.claim handle, and a queued waiter is never stolen
  // from: when the entry is idle but claim-queued, this claim queues
  // behind the existing waiters (waking the head first, in case a
  // previous manual release left it stranded) and only takes the
  // entry at the head of the queue. A busy/reserved entry refuses
  // precise instead of queueing a shape pool.find cannot validate.
  // A saturated uncertain-turn guard refuses every dispatching
  // manual claim (repair continuation, resumeEntry, internal
  // resume) exactly like pool.claim/find/create: no entry is taken
  // and nothing is sent until the host restarts. The sole
  // exemption is the reconcile-only handle, which reads landed
  // evidence and dispatches nothing itself; any resumed dispatch
  // loops back through the guarded pool claim.
  async claimManualEntry(pool, entry, keys, signal, deadline = null, { allowSaturated = false } = {}) {
    if (!allowSaturated) pool.assertGuardNotSaturated()
    let waiter = null
    try {
      for (;;) {
        // H71-8: never claim an entry whose tab is closed. The
        // thread/evidence lived in that tab; claiming it dispatched
        // into a dead page or a fresh tab without the thread. A
        // submitted/uncertain entry keeps its guard and refuses
        // uncertain (never resent); an unsubmitted entry refuses
        // tab-closed precise. Nothing is claimed either way.
        if (entry.page?.isClosed?.()) {
          const uncertain = entry.submitted
            || pool.isUncertainEntry(entry)
          const error = new Error(uncertain
            ? "BROWSER_TURN_UNCERTAIN: the conversation tab was closed while its turn outcome is unrecorded; the turn will not be resent"
            : "BROWSER_SESSION_TAB_CLOSED: the conversation tab was closed; this conversation cannot continue in a fresh tab without its thread and nothing was dispatched")
          Object.defineProperties(error, {
            innerStage: { value: uncertain
              ? "reconcile-uncertain" : "conversation-tab-closed",
              configurable: true },
            ...(uncertain ? {} : {
              notDispatched: { value: true, configurable: true },
              dispatchAttempted: { value: false, configurable: true } }),
            automaticRetry: { value: false, configurable: true },
            nextStep: { value: uncertain
              ? "do-not-resend: check the site thread for the landed answer before any new dispatch"
              : "start a new conversation or reconnect; do not resend this turn into a fresh tab",
              configurable: true }
          })
          throw error
        }
        if (entry.busy || entry.reservation) {
          // A waiter that already queued and then lost the claim
          // race (another claim took the entry between its wake and
          // this retry) re-waits within its original queue bound
          // instead of failing BUSY at once: the waiter's timer
          // covers the whole queue stay, re-waits included, and the
          // holder's release wakes the FIFO head again. Only a
          // claim that never queued refuses busy immediately, as
          // before. The busy check and the promise reset below are
          // one synchronous section, so no release wake is missed.
          if (!waiter) {
            const error = new Error("BROWSER_CONVERSATION_BUSY: the "
              + "conversation entry is busy or reserved by another "
              + "turn; nothing was dispatched")
            Object.defineProperties(error, {
              innerStage: { value: "conversation-busy", configurable: true },
              notDispatched: { value: true, configurable: true },
              dispatchAttempted: { value: false, configurable: true },
              automaticRetry: { value: false, configurable: true },
              nextStep: { value: "wait for the in-flight turn on this "
                + "conversation to finish, then send a new deliberate "
                + "request; do not dispatch a parallel turn into the "
                + "same tab", configurable: true }
            })
            throw error
          }
          waiter.ready = false
          waiter.promise = new Promise((resolve, reject) => {
            waiter.resolve = resolve; waiter.reject = reject
          })
          await waiter.promise
          signal?.throwIfAborted()
          continue
        }
        entry.claimWaiters ??= []
        const head = entry.claimWaiters.find((candidate) => !candidate.settled)
        if (!head || head === waiter) {
          // Saturation may have latched while this claim queued.
          if (!allowSaturated) pool.assertGuardNotSaturated()
          if (waiter) pool._removeWaiter(entry.claimWaiters, waiter)
          entry.busy = true
          entry.lastUsed = pool.clock()
          entry.fingerprint = digest(JSON.stringify([entry.agent, keys]))
          entry.inFlightKeys = [...keys]
          return pool._claimHandle("entry", entry, [])
        }
        if (!waiter) {
          pool._wakeEntryWaiter(entry)
          waiter = pool._enqueueWaiter(entry.claimWaiters, "entry-wait", { signal, deadline })
        } else {
          waiter.ready = false
          waiter.promise = new Promise((resolve, reject) => {
            waiter.resolve = resolve; waiter.reject = reject
          })
        }
        await waiter.promise
        signal?.throwIfAborted()
      }
    } catch (error) {
      if (waiter) {
        pool._removeWaiter(entry.claimWaiters, waiter)
        pool._wakeEntryWaiter(entry)
      }
      // A queued manual claim that finally gives up (queue bound
      // exhausted while re-waiting) names the exact stage and next
      // step; nothing was dispatched by this claim.
      if (error?.queueTimeout === true && error instanceof Error
        && Object.isExtensible(error))
        Object.defineProperties(error, {
          ...(error.innerStage === undefined
            ? { innerStage: { value: "queue-deadline", configurable: true } }
            : {}),
          nextStep: { value: "the conversation stayed busy past the "
            + "claim queue bound and this claim was removed; wait for "
            + "the in-flight turn to finish, then send a new "
            + "deliberate request", configurable: true }
        })
      throw error
    }
  }
  // Bounded wait for an in-flight turn on this entry to settle
  // (R5): a duplicate host retry must never reconcile concurrently
  // with the still-generating original. Returns true when the entry
  // settled, false at the bound / on abort (caller keeps the
  // precise uncertain refusal; nothing is dispatched either way).
  async waitEntrySettled(entry, signal, hostDeadline = null) {
    const deadline = Date.now() + Math.min(
      this.options.turnTimeoutMs || this.options.timeoutMs || 120_000,
      30_000,
      hostDeadline ? Math.max(0, hostDeadline.remainingMs()) : 30_000)
    while (entry.busy) {
      if (signal?.aborted) throw signal.reason
      if (Date.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return true
  }
  // Classify a reconciled landed answer against the persisted
  // tool-turn state machine (R3). Internal turns (chunk part,
  // ack/marker/guard repair) resume the state machine and are
  // never returned as the host final; a chunk-final/completion
  // answer that is an ack/missing line is internal too. Only a
  // host-final item's ordinary answer completes the host turn.
  // With no state machine (host restart), the durable internal
  // phase distinguishes a landed repair answer: it fails closed
  // in completeLandedTurn, never the host final. Old checkpoints
  // (no internalPhase) and host/chunk-final stamps stay "final",
  // as does an internal protocol line check there.
  landedDisposition(entry, keys, text, checkpoint = null) {
    const state = entry?.toolTurnState
    if (state?.pending && sameKeys(state.keys, keys)) {
      const kind = state.pending.kind
      if (INTERNAL_RESUME_KINDS.includes(kind)) return "resume"
      if ((kind === "chunk-final" || kind === "chunk-completion")
        && internalProtocolText(text)) return "resume"
      return "final"
    }
    if (INTERNAL_RESUME_KINDS.includes(checkpoint?.internalPhase?.kind))
      return "fail-closed"
    return "final"
  }
  // Record a landed internal answer exactly once and stash it for
  // the state machine to process on resume (no redispatch of the
  // pending item, remaining queue/counters preserved).
  prepareLandedResume(pool, entry, keys, text) {
    const state = entry.toolTurnState
    // H78-7: recording the same landed answer twice double-counts
    // it (count + hash) and breaks history proof offsets.
    if (state.landedRecorded && state.landedText === text) {
      entry.submitted = false
      pool.clearUncertain(keys, entry.agent, entry.model, entry)
      return
    }
    appendAnswerHash(entry, digest(text))
    entry.answers++
    entry.submitted = false
    state.landedText = text
    state.landedRecorded = true
    pool.clearUncertain(keys, entry.agent, entry.model, entry)
  }
  // One landed-answer handling for every reconcile site: resume
  // the internal state machine, or complete the host turn with
  // honest dispatch accounting and chunk completion.
  handleLandedTurn(pool, entry, keys, reconciled, toolPolicy) {
    if (this.landedDisposition(entry, keys, reconciled.text, reconciled.checkpoint) === "resume") {
      this.prepareLandedResume(pool, entry, keys, reconciled.text)
      return { resume: true, checkpoint: reconciled.checkpoint }
    }
    const state = entry.toolTurnState
    const sends = state && sameKeys(state.keys, keys) ? state.sends : 0
    const chunk = state && sameKeys(state.keys, keys) ? state.chunk : null
    const result = this.completeLandedTurn(pool, entry, keys, reconciled, toolPolicy)
    if (chunk) {
      chunk.completed = true
      chunk.acked.add(chunk.manifest.partCount)
    }
    if (state && sameKeys(state.keys, keys)) entry.toolTurnState = null
    return { resume: false, result: { ...result, dispatchCount: sends },
      checkpoint: reconciled.checkpoint }
  }
  // One classification + guard assessment for every landed answer
  // (H59-5/H59-6): a repair-classified envelope, a guard repair/
  // stop, schema escalations and any unexpected decision are a
  // refusal here exactly as on the primary send path, never a
  // final text answer. A landed answer cannot be repair-turned,
  // so the caller records it terminally and refuses precise
  // before any pool completion or durable final-answer persist.
  assessLandedAnswer(entry, text, toolPolicy) {
    const classified = classifySiteToolResponse(text, toolPolicy)
    if (classified.kind === "repair")
      return { classified, toolCall: null, guardDecision: null,
        guardEscalations: [],
        refusal: { code: classified.code, reason: classified.reason,
          decision: null } }
    const toolCall = classified.kind === "tool-call"
      ? classified.toolCall : null
    const guardDecision = this.observeGuardAnswer(
      entry, text, toolPolicy, classified)
    const guardEscalations = Array.isArray(guardDecision?.escalations)
      ? guardDecision.escalations : []
    const guardRefused = guardEscalations.length > 0
      || (toolCall
        ? guardDecision?.action !== "allow"
        : !!toolPolicy?.enabled && guardDecision?.action !== "accept")
    if (!guardRefused)
      return { classified, toolCall, guardDecision, guardEscalations,
        refusal: null }
    const code = guardEscalations.length
        && ["allow", "accept"].includes(guardDecision?.action)
      ? "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED"
      : guardDecision?.code || "BROWSER_AGENT_GUARD_INVALID_INPUT"
    return { classified, toolCall, guardDecision, guardEscalations,
      refusal: { code, reason: guardDecision?.reason ?? "guard-refused",
        decision: guardDecision } }
  }
  // Precise landed/cached refusal: exact code as the message (the
  // established contract), innerStage naming where it refused and
  // nextStep naming the only safe continuation; nothing was
  // dispatched or resent by the refusal itself.
  landedRefusalError(refusal, innerStage, nextStep = null) {
    const error = refusal.decision
      ? this.guardRefusalError({ ...refusal.decision, code: refusal.code })
      : new Error(refusal.code)
    Object.defineProperties(error, {
      innerStage: { value: innerStage, configurable: true },
      refusalReason: { value: refusal.reason ?? null, configurable: true },
      nextStep: { value: nextStep
        ?? "the landed answer was recorded but not returned as the "
          + "final answer and the turn will not be resent; send a new "
          + "deliberate message to continue", configurable: true },
      repairExhausted: { value: true, configurable: true },
      resumable: { value: true, configurable: true }
    })
    return error
  }
  // Cached/replayed answers re-check the CURRENT tool policy
  // before serving (H59-4): the recorded answer is re-classified
  // under this request's tools/tool_choice, so a call that is now
  // disabled, unlisted, forced-mismatched or schema-invalid (or
  // prose where a call is now required, or an envelope recorded
  // as text) is refused precise instead of executing under the
  // stale policy that produced it. The cached entry is left
  // untouched: a retry under a policy that still allows it
  // serves exactly as before, with the original call id.
  assertCachedToolPolicy(entry, toolPolicy, innerStage = "cached-retry") {
    const text = typeof entry?.answer === "string" ? entry.answer : ""
    const cachedToolCall = entry?.assistantMessage?.tool_calls?.[0] ?? null
    const classified = classifySiteToolResponse(text, toolPolicy)
    const refuse = (code, reason) => {
      throw this.landedRefusalError({ code, reason, decision: null },
        innerStage,
        "the cached answer does not satisfy this request's current "
          + "tool policy and was not served or executed; nothing was "
          + "dispatched; retry with the tool policy that produced it "
          + "or send a new deliberate message")
    }
    if (classified.kind === "repair")
      refuse(classified.code, classified.reason)
    if (!cachedToolCall) {
      if (classified.kind === "tool-call")
        refuse("BROWSER_TOOL_CALL_NOT_ALLOWED",
          "cached-text-now-tool-call")
      return
    }
    const canonical = (value) => {
      try {
        const parsed = JSON.parse(value)
        const sort = (item) => Array.isArray(item) ? item.map(sort)
          : item && typeof item === "object"
            ? Object.fromEntries(Object.keys(item).sort()
              .map((key) => [key, sort(item[key])]))
            : item
        return JSON.stringify(sort(parsed))
      } catch { return null }
    }
    if (classified.kind !== "tool-call"
      || classified.toolCall.function.name
        !== cachedToolCall.function?.name
      || canonical(classified.toolCall.function.arguments) === null
      || canonical(classified.toolCall.function.arguments)
        !== canonical(cachedToolCall.function?.arguments))
      refuse("BROWSER_TOOL_CALL_NOT_ALLOWED",
        "cached-tool-policy-mismatch")
  }
  // Parallel-probe landed answer: internal turns resume their
  // state machine instead of completing as the probe final (R3);
  // every other landed answer runs the same classification and
  // guards as the primary path before completion (H59-5).
  landedParallel(pool, entry, record, identity, text, tabAnswers,
    toolPolicy = null) {
    if (this.landedDisposition(entry, identity.keys, text) === "resume") {
      this.prepareLandedResume(pool, entry, identity.keys, text)
      // C36-8: exactly the one landed answer counts (recorded by
      // prepareLandedResume). The raw tab answer count can include
      // foreign/prior rows and inflated entry.answers past the
      // recorded history.
      void tabAnswers
      return { internalResume: true, entry, text, conversationId: entry.id }
    }
    if (internalProtocolText(text))
      throw new Error("BROWSER_TURN_UNCERTAIN")
    const assessed = this.assessLandedAnswer(entry, text, toolPolicy)
    if (assessed.refusal) {
      // Record the landed answer exactly once (count + hash) and
      // clear the uncertain mark so it is never resent, but never
      // pool-complete it as a final answer a cached retry could
      // resurrect. A different-model probe is not failed by this
      // model's refused answer; it proceeds with its own dispatch.
      // C36-8: count the one landed answer, never the raw tab
      // row count (foreign/prior rows are not this history).
      appendAnswerHash(entry, digest(text))
      entry.answers++
      entry.submitted = false
      entry.resumeDraft = false
      entry.awaitingToolCallId = null
      entry.awaitingToolCallName = null
      entry.repairExhaustedKeys = [...record.keys]
      entry.repairExhaustedCode = assessed.refusal.code
      pool.clearUncertain(record.keys, entry.agent, entry.model, entry)
      pool.releaseWarm(entry.page)
      if (record.model === identity.model)
        throw this.landedRefusalError(assessed.refusal, "landed-parallel")
      return null
    }
    const assistantMessage = assessed.toolCall
      ? hostAssistantMessage(assessed.toolCall)
      : { role: "assistant", content: text }
    // C36-8: pool.complete counts the one landed answer; never
    // overwrite the logical count with the raw tab row count.
    pool.complete(entry, record.keys, text, assistantMessage)
    entry.awaitingToolCallName = assessed.toolCall
      ? assessed.toolCall.function.name : null
    entry.repairExhaustedKeys = null
    entry.repairExhaustedCode = null
    pool.releaseWarm(entry.page)
    if (record.model === identity.model)
      return { text, toolCall: assessed.toolCall, assistantMessage,
        guardDecision: codedGuardDecision(assessed.guardDecision),
        guardEscalations: codedGuardEscalations(
          assessed.guardDecision, assessed.guardEscalations),
        conversationId: entry.id, cached: true }
    return null
  }
  // C36-1: Arena section state and the candidate driver's bound
  // context are profile-global, but the switch/bind ran before any
  // claim or lane: two concurrent turns could bind/switch over
  // each other and the first then dispatched under the second's
  // section/model. One Arena turn per profile holds this lock
  // from the routing boundary until the turn settles; queued
  // turns wait FIFO with pacing credit, a queue cap, and abort
  // removal (nothing dispatched while queued).
  async acquireArenaTurnLock(profile, signal, deadline = null) {
    this.shared.arenaTurnLocks ??= new Map()
    const locks = this.shared.arenaTurnLocks
    let lock = locks.get(profile)
    if (!lock) { lock = { held: false, waiters: [] }; locks.set(profile, lock) }
    const makeRelease = () => {
      let released = false
      return () => {
        if (released) return
        released = true
        const next = lock.waiters.find((waiter) => !waiter.settled)
        if (next) {
          lock.waiters.splice(lock.waiters.indexOf(next), 1)
          next.grant(makeRelease())
        } else {
          lock.held = false
          if (locks.get(profile) === lock) locks.delete(profile)
        }
      }
    }
    if (!lock.held && !lock.waiters.length) {
      signal?.throwIfAborted()
      deadline?.assert("arena-section-wait", { dispatched: false })
      lock.held = true
      return makeRelease()
    }
    const capMs = resolveQueueWaitMs({ deadline })
    const endPacing = deadline?.beginPacing?.()
    try {
      return await new Promise((resolve, reject) => {
        const waiter = { settled: false, timer: null, onAbort: null,
          grant: (release) => {
            if (waiter.settled) { release(); return }
            waiter.settled = true
            clearTimeout(waiter.timer)
            if (waiter.onAbort)
              signal?.removeEventListener("abort", waiter.onAbort)
            resolve(release)
          } }
        const failWaiter = (error) => {
          if (waiter.settled) return
          waiter.settled = true
          const index = lock.waiters.indexOf(waiter)
          if (index >= 0) lock.waiters.splice(index, 1)
          clearTimeout(waiter.timer)
          if (waiter.onAbort)
            signal?.removeEventListener("abort", waiter.onAbort)
          if (error instanceof Error && Object.isExtensible(error))
            Object.defineProperties(error, {
              innerStage: { value: "arena-section-wait",
                configurable: true },
              notDispatched: { value: true, configurable: true },
              dispatchAttempted: { value: false, configurable: true },
              automaticRetry: { value: false, configurable: true },
              nextStep: { value: "wait for the running Arena turn on this account to finish, then retry deliberately; nothing was dispatched", configurable: true }
            })
          reject(error)
        }
        waiter.timer = setTimeout(() => failWaiter(
          queueTimeoutError("arena-section-wait", capMs)), capMs)
        if (signal) {
          waiter.onAbort = () => failWaiter(signal.reason
            ?? new DOMException("Aborted", "AbortError"))
          signal.addEventListener("abort", waiter.onAbort,
            { once: true })
          if (signal.aborted) { waiter.onAbort(); return }
        }
        lock.waiters.push(waiter)
      })
    } finally { endPacing?.() }
  }
  async chatTurn(profile, request, signal, scope = {}) {
    // The work lease is taken synchronously, before any await, so
    // pre-queue validation/catalogue resolution is already live
    // work for switch/eviction/idle decisions. An invalid profile
    // keeps the body's existing precise errors.
    const lease = validProfileId(profile)
      ? this.acquireProfileWork(profile) : null
    // Global host-turn deadline (lane D): one active budget for
    // queue + prep + catalogue + every repair/chunk send, plus one
    // shared human-challenge credit. The caller-visible race makes
    // expiry precise even if a sub-operation hangs; the inner work
    // keeps its lease until it settles, dispatch gates assert the
    // deadline so expired work never sends later, and a dispatched
    // turn keeps observing/recording truthfully in the background
    // (never resent) exactly like the host-abort race.
    const deadline = createHostTurnDeadline({
      timeoutMs: this.options.timeoutMs || 120_000,
      turnTimeoutMs: this.options.turnTimeoutMs ?? null,
      captchaWaitMs: this.options.captchaWaitMs || CAPTCHA_WAIT_MS
    })
    const turnHolder = {}
    const inner = this.bugOperation({ operation: "chat", stage: "chat-turn",
        model: this.bugModel(request?.model, profile),
        page: this.bugPage(profile),
        counts: { tools: Array.isArray(request?.tools) ? request.tools.length : 0,
          messageCount: Array.isArray(request?.messages) ? request.messages.length : 0 },
        retry: { dispatched: null } },
      () => this.#chatTurnInner(profile, request, signal, scope, deadline, turnHolder),
      { resultStage: (result) => result?.cached ? "chat-cached" : "chat-complete",
        resultCounts: (result) => ({
          dispatchCount: result?.dispatchCount ?? (result?.cached ? 0 : 1),
          answerCount: result?.answerCountAfter ?? 0 }) })
    inner.then(() => { lease?.release(); turnHolder.arenaRelease?.() },
      () => { lease?.release(); turnHolder.arenaRelease?.() })
    // Deadline hierarchy: expiry starts a grace window in which
    // the inner turn's precise verdict (response timeout,
    // uncertain, captcha, cancel) wins over the generic host-turn
    // timeout. The observation bound is the same budget, so the
    // precise error lands within a poll+snapshot of expiry, but
    // the post-error path (diagnostic snapshot, uncertain-turn
    // recording, bug-monitor flush) is several sequential page
    // reads and file appends: on a loaded host that outlived a
    // 2.5 s grace and the generic code masked the precise stall
    // verdict. The inner operation is bounded by this same
    // deadline, so a longer grace only delays the generic code
    // for a genuinely hung inner operation.
    const expiryTimer = deadline.expiryPromise("host-turn")
    const expiry = expiryTimer.catch(async (error) => {
      const grace = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 10_000)
        // Awaited bound: keep the timer ref'd. An unref'd bound lets the
        // event loop drain while this promise is still unsettled.
      })
      const settled = await Promise.race([
        inner.then((value) => ({ value }), (innerError) => ({ innerError })),
        grace
      ])
      if (settled?.innerError) throw settled.innerError
      if (settled && "value" in settled) return settled.value
      throw error
    })
    // Once the race settles, stop the expiry polling timer; it
    // must not keep waking until the deadline after the turn ends.
    return Promise.race([inner, expiry])
      .finally(() => expiryTimer.cancel())
  }
  async #chatTurnInner(profile, request, signal, scope = {}, deadline = null, turnHolder = {}) {
    // Unsupported-by-design precedes request-shape validation: a
    // malformed turn on G4F/AskAI/T3/Infinall must still name the
    // predetermined stop, never a generic invalid-request mask.
    if (this.mappingRequired()
      && failClosedSiteDetail(this.site.id, "chat", "isolated"))
      throw this.mappingError("chat")
    // The website remains a text UI. Host tool schemas are translated into
    // a strict one-call text envelope; OpenCode/DSH still execute the real
    // tool locally and enforce their own permissions. No tool runs in this
    // plugin process. Tool history is validated and returned as untrusted
    // result text on the next browser turn.
    const toolPolicy = normalizeToolRequest(request)
    // F2: pool lookup/claim happens BEFORE transcript bounds. Shape
    // validation here is bound-free accounting; an exact
    // continuation is bound-checked on its new tail only, and a
    // cached retry bypasses bounds entirely. The seed transcript is
    // rendered later, after compaction assessment.
    if (!Array.isArray(request.messages) || !request.messages.length)
      throw new Error("INVALID_MESSAGES")
    accountBudget(request.messages)
    // `keys`/`presentedMessages` are the canonical key space for
    // this turn: normally the presented history itself, but after a
    // compaction rollover the original host history is aliased onto
    // the effective (compacted) keys below (R7), so claim, pool,
    // checkpoint, uncertain and landed handling all name one space.
    let keys = messageKeys(request.messages)
    let presentedMessages = request.messages
    if (!["user", "tool"].includes(request.messages.at(-1)?.role))
      throw new Error("BROWSER_USER_TURN_REQUIRED: the final message must be a user or tool turn")
    if (typeof request.model !== "string") throw new Error("BROWSER_MODEL_REQUIRED")
    if (request.n !== undefined && request.n !== 1) throw new Error("BROWSER_SINGLE_RESPONSE_ONLY")
    // Sampling/token parameters the website UI cannot honor (response_format,
    // temperature, top_p, max_tokens, max_completion_tokens, seed, stop)
    // are ACCEPTED AND IGNORED, never rejected: the site decides sampling
    // and reply length, and every standard AI SDK caller may send them.
    // Magpie's "Test models" always sends max_tokens: 16 on its Chat probe
    // (yetone/magpie internal/provider/test.go tinyBody); rejecting it made
    // every model fail the test with 400 BROWSER_UNSUPPORTED_PARAMETER
    // although discovery worked. Tool calling and multi-response (n) are
    // still rejected above because they change what is sent, not
    // only how the site samples it.
    // F1: messages MUST reach pool.find. Without them toolResults is
    // always empty and a continuation with an outstanding tool call
    // throws BROWSER_TOOL_RESULT_INVALID, so no website model could
    // complete one tool round-trip in any host.
    const identity = {
      key: scope.key ?? request.conversation_id ?? null,
      agent: scope.agent ?? "", model: request.model, keys,
      messages: request.messages
    }
    // No assistant history = fresh start (host model-test probes,
    // including retests and rounds reusing one conversation key).
    // See ConversationPool.find: duplicate/closed initial-request
    // guards do not brick fresh starts, exact retries stay cached,
    // continuations keep every guard, and uncertain submissions are
    // still never replayed.
    identity.freshStart = !request.messages.some((message) => message.role === "assistant")
    if (identity.key !== null && !validConversationKey(identity.key))
      throw invalidConversationError("conversation_id")
    if (identity.agent && !/^[a-f0-9]{64}$/.test(identity.agent))
      throw invalidConversationError("x-maxrouter-agent-scope")
    // Arena dispatch boundary: routing decision over real mapped /
    // locked / challenge state before any claim, catalogue or tab
    // work. Fail-closed decisions dispatch nothing and carry the
    // decision (announced switch/fallback rides allowed results).
    const arenaStarted = Date.now()
    let arenaRouting = this.arenaRoutingDecision(
      profile, request, identity, toolPolicy)
    if (arenaRouting && !arenaRouting.dispatchAllowed) {
      // One terminal record for this refusal (chat-routing with
      // section/from/to); the outer chat operation must not record
      // the same failure again.
      await this.recordBug({ step: "chat-routing",
        section: arenaRouting.targetSection ?? null,
        route: arenaRouting.targetSection ?? null, phase: "pre-dispatch",
        fromSection: arenaRouting.currentSection ?? null,
        toSection: arenaRouting.targetSection ?? null,
        modelLabel: arenaRouting.modelLabel ?? null,
        outcome: "fail-closed", code: arenaRouting.code,
        ...(arenaRouting.innerStage
          ? { innerStage: arenaRouting.innerStage } : {}),
        challenge: arenaRouting.code === "BROWSER_CAPTCHA_REQUIRED",
        challengeKind: arenaRouting.code === "BROWSER_CAPTCHA_REQUIRED"
          ? "visible-interactive" : null,
        durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
      const error = new Error(
        `${arenaRouting.code}: ${arenaRouting.reason}`
        + (arenaRouting.mappingRequired
          ? `; ${arenaRouting.mappingRequired}` : "")
        + "; nothing was dispatched")
      this.markBugRecorded(error)
      Object.defineProperties(error, {
        arenaRouting: { value: arenaRouting, configurable: true },
        ...(arenaRouting.innerStage ? { innerStage: {
          value: arenaRouting.innerStage, configurable: true } } : {}),
        ...(arenaRouting.nextStep ? { nextStep: {
          value: arenaRouting.nextStep, configurable: true } } : {}),
        dispatchAttempted: { value: false, configurable: true },
        ...(arenaRouting.code === "BROWSER_CAPTCHA_REQUIRED"
          ? { challengeWaiting: { value: true, configurable: true } } : {})
      })
      throw error
    }
    if (arenaRouting) {
      // C36-1: serialize the profile-global section switch/bind
      // and the whole turn it governs (released by chatTurn when
      // the inner turn settles).
      turnHolder.arenaRelease = await this.acquireArenaTurnLock(
        profile, signal, deadline)
      // Section switcher wiring: a routed switch, an explicit
      // section choice, or an explicit router label must be
      // verified/landed in the visible UI between turns and
      // announced before dispatch. Without a signed-in section
      // map/driver this fails closed here — no guessed selectors,
      // no announcement of a switch that never happened.
      let applied
      const arenaSwitcher = await this.arenaSwitcherFor(profile)
      if (this.arenaCandidate)
        this.arenaCandidateDriver.bindContext({ profile,
          section: arenaRouting.targetSection,
          modelLabel: arenaRouting.modelLabel ?? null,
          freshStart: identity.freshStart })
        this.arenaBoundProfile = profile
      try {
        applied = await applyArenaSectionSwitch({
          decision: arenaRouting,
          explicitChoice: arenaRouting.explicitChoice ?? null,
          currentSection: arenaRouting.currentSection ?? null,
          turnState: arenaRouting.turnState ?? "between-turns",
          switcher: arenaSwitcher,
          announce: this.arenaSectionAnnouncer
        })
        // Write-ahead: the landed switch state is durable for this
        // profile before guard/lifecycle/dispatch; a persist
        // failure fails closed here, nothing dispatched.
        await this.persistArenaSwitch(profile, arenaSwitcher)
      } catch (error) {
        await this.persistArenaSwitch(profile, arenaSwitcher, error)
        await this.recordBug({ step: "section-switch",
          section: arenaRouting.targetSection ?? null,
          route: arenaRouting.targetSection ?? null, phase: "section-switch",
          fromSection: arenaRouting.currentSection ?? null,
          toSection: arenaRouting.targetSection ?? null,
          modelLabel: arenaRouting.modelLabel ?? null,
          outcome: "fail-closed",
          code: error?.code || String(error?.message || "").split(":", 1)[0],
          durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
        throw this.markBugRecorded(error)
      }
      arenaRouting = applied.decision
      // Dispatch guard + lifecycle gate (round 3): re-verify the
      // landed section/identity, then evaluate the turn lifecycle
      // through the reviewed structural reader. Only an observed
      // empty/not-dispatched turn proceeds; Terms stops for a
      // human choice, generating/landed/uncertain shapes are
      // never dispatched over or resent, and an absent lifecycle
      // reader is exact BROWSER_MAPPING_REQUIRED.
      try {
        await guardArenaDispatch({ decision: arenaRouting,
          switcher: arenaSwitcher,
          explicitChoice: arenaRouting.explicitChoice ?? null })
        await this.persistArenaSwitch(profile, arenaSwitcher)
        arenaRouting = Object.freeze({ ...arenaRouting,
          sectionSwitch: Object.freeze({
            ...applied.sectionSwitch, guardVerified: true }) })
        const lifecycle = await applyArenaLifecycleGate({
          observer: this.arenaLifecycleObserver,
          context: { section: arenaRouting.targetSection,
            modelLabel: arenaRouting.modelLabel ?? null,
            assistantBefore: request.messages
              .filter((message) => message.role === "assistant").length,
            turnState: arenaRouting.turnState ?? "between-turns" } })
        arenaRouting = Object.freeze({ ...arenaRouting, lifecycle })
        await this.recordArenaLifecycle(lifecycle, null,
          { section: arenaRouting.targetSection ?? null,
            modelLabel: arenaRouting.modelLabel ?? null })
      } catch (error) {
        const lifecycle = error?.arenaLifecycle ?? null
        if (lifecycle) await this.recordArenaLifecycle(lifecycle, null,
          { section: arenaRouting.targetSection ?? null,
            modelLabel: arenaRouting.modelLabel ?? null })
        await this.recordBug({ step: "section-switch",
          section: arenaRouting.targetSection ?? null,
          modelLabel: arenaRouting.modelLabel ?? null,
          outcome: "fail-closed",
          code: error?.code
            || String(error?.message || "").split(":", 1)[0],
          durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
        throw this.markBugRecorded(
          arenaDispatchRefusal(error, arenaRouting, lifecycle))
      }
      await this.recordBug({ step: "section-switch",
        section: arenaRouting.targetSection ?? null,
        route: arenaRouting.targetSection ?? null, phase: "section-switch",
        fromSection: arenaRouting.currentSection ?? null,
        toSection: arenaRouting.targetSection ?? null,
        modelLabel: arenaRouting.modelLabel ?? null,
        outcome: "succeeded", code: null,
        durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
    }
    if (!this.arenaCandidate) requireSiteChatMapping(this.site, this.selectors)
    // Scoped ui2- ids are canonical. A legacy ui- id migrates
    // exactly once through the live catalogue row whose value
    // hashes to it; ambiguous/unmapped legacy ids fail closed and
    // no model is substituted.
    if (classifyModelId(identity.model) === "legacy-v1") {
      const cached = this.catalogueContaining(profile, identity.model)
      const catalogue = cached ?? await this.catalogueFor(
        profile, identity.model, signal, { serialDiscovery: true, deadline })
      const resolved = this.resolveCatalogueModel(catalogue, identity.model)
      if (!resolved) throw new Error("BROWSER_MODEL_UNAVAILABLE")
      identity.model = resolved.id
    } else if ((/^ui2-/.test(identity.model)
        || /^ui-[0-9a-f]{16,}$/.test(identity.model))
      && classifyModelId(identity.model) === "invalid") {
      throw new Error("BROWSER_MODEL_UNAVAILABLE")
    }
    // R7 compaction safety, BEFORE pool claim: claim can stale-retire
    // a same-key completed entry (closing its tab) or evict another
    // completed entry at the tab bound, so summary shape/size, the
    // compaction plan and seed bounds are all validated here, while
    // nothing has been retired, evicted or dispatched. A bad summary
    // or an insufficient plan therefore never destroys the old
    // conversation. An explicit summary is never silently ignored:
    // on a seedable shape it forces a rollover plan even within
    // bounds (or refuses precise, e.g. nothing to summarize); on a
    // live/cached/continuation shape it refuses precise and the old
    // conversation stays continuable without the summary.
    const pool = this.pool(profile)
    const compactionSummary = request.compaction_summary
    const compactionExplicit = request.compaction_explicit === true
    if ((compactionSummary !== undefined || compactionExplicit)
      && !(compactionExplicit && typeof compactionSummary === "string"
        && compactionSummary.trim()))
      throw new Error("BROWSER_COMPACTION_SUMMARY_REQUIRED: explicit rollover needs compaction_summary text plus compaction_explicit:true; no summary is invented")
    if (compactionExplicit
      && Buffer.byteLength(compactionSummary) > MAX_SUMMARY_BYTES)
      throw compactionError("BROWSER_COMPACTION_SUMMARY_TOO_LARGE",
        `summary is ${Buffer.byteLength(compactionSummary)} UTF-8 bytes, over the ${MAX_SUMMARY_BYTES}-byte bound; remedy: shorten the host summary (it is never truncated silently)`,
        { bound: "summary-bytes", limit: MAX_SUMMARY_BYTES,
          actual: Buffer.byteLength(compactionSummary) })
    // Rollover alias (R7 key desync): after a rollover the canonical
    // pool/checkpoint/uncertain keys are the effective (compacted)
    // keys, but the host still presents the original history (the
    // record it receives is hash-only, so it cannot reconstruct the
    // compacted messages). The entry therefore remembers, in memory
    // only, the original->effective mapping; a presented original
    // history (exact retry, or original + answer + new tail) is
    // translated onto the effective keys before claim, so cached,
    // continuation, repair and uncertain-reconcile handling all name
    // the one effective space. A different explicit summary is not
    // translated: it is a new rollover intent, validated below
    // against the history as presented.
    const aliasMatches = [...pool.entries.values()].filter((entry) => {
      const alias = entry.compactionAlias
      if (!alias || entry.agent !== identity.agent
        || entry.model !== identity.model) return false
      if (identity.key && entry.id !== identity.key
        && entry.scope !== `${identity.agent}\0${identity.key}`) return false
      const prefixOf = (prefix) => keys.length >= prefix.length
        && prefix.every((key, index) => key === keys[index])
      return prefixOf(alias.originalKeys) || prefixOf(alias.effectiveKeys)
    })
    if (aliasMatches.length > 1)
      throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
    const aliasEntry = aliasMatches[0] ?? null
    const alias = aliasEntry?.compactionAlias ?? null
    const aliasOriginalPrefix = !!(alias
      && keys.length >= alias.originalKeys.length
      && alias.originalKeys.every((key, index) => key === keys[index]))
    const aliasApplied = !!(alias && compactionExplicit
      && digest(compactionSummary) === alias.summaryHash)
    if (aliasOriginalPrefix && !(compactionExplicit && !aliasApplied)) {
      presentedMessages = [...alias.effectiveMessages,
        ...request.messages.slice(alias.originalKeys.length)]
      keys = [...alias.effectiveKeys, ...keys.slice(alias.originalKeys.length)]
      identity.keys = keys
      identity.messages = presentedMessages
      identity.freshStart = !presentedMessages
        .some((message) => message.role === "assistant")
    }
    const candidate = aliasEntry ?? (identity.key
      ? pool.entries.get(identity.key) ?? [...pool.entries.values()].find(
        (item) => item.scope === `${identity.agent}\0${identity.key}`) ?? null
      : [...pool.entries.values()].filter((item) =>
        item.agent === identity.agent && item.model === identity.model
        && (sameKeys(keys, item.request ?? [])
          || (item.expected?.length
            && keys.length === item.expected.length + 1
            && item.expected.every((key, index) => key === keys[index]))))[0]
        ?? null)
    const exactContinuationShape = !!(candidate?.expected?.length
      && keys.length === candidate.expected.length + 1
      && candidate.expected.every((key, index) => key === keys[index]))
    const cachedShape = !!(candidate?.request?.length
      && candidate.model === identity.model
      && sameKeys(keys, candidate.request))
    const liveShape = !!(candidate && (pool.isLiveEntry(candidate)
      || candidate.toolTurnState || candidate.repairExhaustedKeys
      || candidate.resumeEntry))
    const managedKey = !!identity.key
      && /^conv-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(identity.key)
    // The only claim shape that retires the candidate itself: a
    // fresh transcript reusing a host key over a completed idle
    // entry (ConversationPool.find stale branch). Every other
    // candidate shape either continues/caches that entry or refuses
    // in claim without retiring it; eviction of a different entry
    // can only happen on the seed/reservation shape.
    const staleShape = !!(candidate && identity.key && identity.freshStart
      && !managedKey && !cachedShape && !exactContinuationShape && !liveShape)
    const seedShape = !candidate || staleShape
    // An invalid model must never evict/retire a valid conversation:
    // claim() at the tab bound evicts LRU before the in-lane
    // catalogue check rejected the model, destroying the existing
    // tab for a request that could never dispatch. But a cached
    // catalogue can also be stale relative to the host gateway's
    // listed models (owner Windows: Duck models listed, yet no
    // request ever reached the site). A cache miss therefore forces
    // one fresh discovery here, before any claim; only a model
    // still absent after that refresh refuses, still pre-claim.
    // Cached retries/continuations (non-seed shapes) bypass this
    // exactly as they bypass the catalogue.
    if (seedShape && this.cachedCatalogue(profile)
        && !this.catalogueContaining(profile, identity.model)) {
      const refreshed = await this.catalogueFor(
        profile, identity.model, signal, { serialDiscovery: true, deadline })
      if (!this.resolveCatalogueModel(refreshed, identity.model))
        throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
    }
    let compactionPlan = null
    // A repair-exhausted exact retry already refuses precise in the
    // claim loop; compaction preflight must not mask that code.
    const repairExact = !!(candidate?.repairExhaustedKeys
      && sameKeys(candidate.repairExhaustedKeys, keys))
    if (!repairExact && compactionExplicit && !aliasApplied) {
      if (!seedShape)
        throw conversationConflict("conflict-compaction-rollover", "explicit compaction rollover was not applied: it seeds a new conversation and cannot replace the live, cached or exact-continuation conversation for this identity in place; nothing was dispatched and the existing conversation is unchanged; continue without compaction_summary/compaction_explicit, or start a new conversation key with the host summary")
      // Force: within bounds is not a reason to drop an explicit
      // summary on the floor. planCompaction still refuses precise
      // when there is nothing to summarize or the compacted history
      // cannot fit; both happen here, before any retire/evict.
      // C12: never pass null when the presented history ends in
      // an unanswered tool call; compaction must preserve it.
      const lastPresented = presentedMessages.at(-1)
      const pendingToolCallId = lastPresented?.role === "assistant"
        ? lastPresented.tool_calls?.at(-1)?.id ?? null : null
      compactionPlan = planCompaction(presentedMessages, {
        summary: compactionSummary, force: true, pendingToolCallId
      })
    } else if (!repairExact && !compactionExplicit && seedShape) {
      const accounting = accountBudget(presentedMessages)
      if (!accounting.withinBounds) {
        const first = accounting.violations[0]
        const error = new Error(
          `BROWSER_BOUNDS_EXCEEDED: bound=${first.bound} limit=${first.limit} actual=${first.actual} overBy=${first.overBy}; remedy: ${first.remedy}`)
        Object.defineProperties(error, {
          code: { value: "BROWSER_BOUNDS_EXCEEDED" },
          violations: { value: accounting.violations }
        })
        throw error
      }
    }
    // aliasApplied: the same summary already rolled this
    // conversation over; the cached/continuation/resume/reconcile
    // path proceeds in effective keys and no second rollover is
    // planned, dispatched or claimed in the result.
    // Keyless fresh-start = host model-test probe shape (timeout
    // aborts never drop it, challenge gate + stagger apply). Every
    // conversation owns its tab (F6), so keyed parent/child turns
    // run on the same bounded turn lane instead of one serial queue.
    const parallel = identity.freshStart && !identity.key
    const durable = this.durableTurn(identity, parallel)
    const opSignal = parallel ? timeoutIgnoringSignal(signal) : signal
    const holder = { stage: parallel ? "probe-lane-wait" : "queued", hostSignal: signal, page: null, checkpointId: null }
    // Resolve the durable checkpoint before queueing so a queued
    // waiter that aborts is tagged with its checkpoint/challenge
    // state instead of a bare cancellation.
    if (durable) {
      const existing = await this.lookupCheckpoint(profile, identity)
      holder.checkpointId = existing?.checkpointId ?? null
    }
    // F6: claim the conversation BEFORE taking a turn slot.
    // Cached exact retries bypass the lane, bounds and catalogue;
    // busy continuations queue as entry-wait and new conversations
    // at the tab bound as tab-wait, neither holding a slot. The
    // handle is released on every exit; an unsubmitted reservation
    // rolls back without burning the host scope.
    let handle = null, found = null
    // Claim loop: pool claim, pool-routed manual handles (repair
    // continuation / resumeEntry) and uncertain reconciliation all
    // funnel through here. Reconciliation that proves an internal
    // answer landed, or a turn provably not dispatched, loops back
    // to a normal claim so the resumed dispatch holds a real pool
    // handle (FIFO fairness, waiter wake) instead of a hand-rolled
    // busy flag. Bounded: each iteration either claims, returns a
    // landed host answer, or throws precise.
    for (let claimAttempt = 0; !handle; claimAttempt++) {
      if (claimAttempt > 8) throw new Error("BROWSER_TURN_UNCERTAIN")
      // H62-4: the managed conversationId returned to the host is
      // the entry id, not its host scope (an entry created under a
      // host key has scope agent+hostKey). Matching scope only let
      // a managed-id retry bypass the repair-exhaustion / resume /
      // internal-resume guards below and redispatch the exact
      // exhausted request. Match the managed id under the same
      // agent as the same entry.
      const scopeEntry = identity.key
        ? [...pool.entries.values()].find((item) =>
          item.scope === `${identity.agent}\0${identity.key}`
          || (item.id === identity.key && item.agent === identity.agent))
        : null
      // F4: repair exhaustion is terminal for that exact request. An
      // identical host retry refuses without dispatch; a new
      // deliberate user message continues the same conversation.
      if (scopeEntry?.repairExhaustedKeys) {
        const exhausted = scopeEntry.repairExhaustedKeys
        if (sameKeys(exhausted, keys)) {
          const checkpoint = durable ? await this.lookupCheckpoint(profile, identity) : null
          throw this.tagStall(new Error(
            `${scopeEntry.repairExhaustedCode || "BROWSER_TOOL_CALL_INVALID"}: repair attempts were exhausted for this exact request and it will not be resent; send a new deliberate message to continue`),
            checkpoint, { repairExhausted: true })
        }
        if (keys.length === exhausted.length + 1
          && exhausted.every((key, index) => key === keys[index])
          && request.messages.at(-1)?.role === "user") {
          // Same validation pool.find would apply: model identity
          // and no outstanding tool call may be bypassed (R5).
          if (scopeEntry.model !== identity.model)
            throw conversationConflict("conflict-model-mismatch")
          if (scopeEntry.awaitingToolCallId)
            throw new Error("BROWSER_TOOL_RESULT_INVALID")
          handle = await this.claimManualEntry(pool, scopeEntry, keys, opSignal, deadline)
          found = { entry: scopeEntry, toolResults: [], repairContinuation: true }
          break
        }
      }
      if (scopeEntry?.resumeEntry && !scopeEntry.busy
        && !scopeEntry.reservation && scopeEntry.model === identity.model
        && !scopeEntry.awaitingToolCallId) {
        handle = await this.claimManualEntry(pool, scopeEntry, keys, opSignal, deadline)
        scopeEntry.resumeEntry = false
        found = { entry: scopeEntry, toolResults: [], resumeFresh: true }
        break
      }
      // Internal state-machine resume for this exact turn: claim
      // the entry directly (pool-routed). pool.find would treat a
      // first-turn repair/chunk entry as a stale fresh start and
      // retire it, redispatching the original prompt (R3/R4).
      if (scopeEntry?.toolTurnState
        && sameKeys(scopeEntry.toolTurnState.keys, keys)
        && (scopeEntry.toolTurnState.pending || scopeEntry.toolTurnState.landedText)
        && !scopeEntry.submitted) {
        if (scopeEntry.model !== identity.model)
          throw conversationConflict("conflict-model-mismatch")
        const tail = request.messages.at(-1)
        if (scopeEntry.awaitingToolCallId
          && !(tail?.role === "tool" && tail.tool_call_id === scopeEntry.awaitingToolCallId))
          throw new Error("BROWSER_TOOL_RESULT_INVALID")
        handle = await this.claimManualEntry(pool, scopeEntry, keys, opSignal, deadline)
        found = { entry: scopeEntry,
          toolResults: scopeEntry.awaitingToolCallId ? [tail] : [],
          internalResume: true }
        break
      }
      try {
        handle = await pool.claim(identity, {
          signal: opSignal, onWait: (stage) => { holder.stage = stage },
          deadline
        })
        break
      } catch (error) {
        const code = String(error?.message || "")
        // A keyed first turn whose uncertain entry is still live
        // surfaces from pool.find as an identity CONFLICT (stale
        // branch live guard) before the uncertain guard; with an
        // uncertain record for this exact transcript it is the
        // same reconciliation case, never a fresh dispatch (R1).
        const uncertainConflict = code.startsWith("BROWSER_CONVERSATION_CONFLICT")
          && !parallel
          && (pool.uncertainRecord(keys, identity.agent, identity.model)
            || pool.hasUncertainTranscript(keys, identity.agent))
        if (!code.startsWith("BROWSER_TURN_UNCERTAIN") && !uncertainConflict)
          throw error
        holder.stage = "reconcile-uncertain"
        if (parallel) {
          const seedPrompt = presentedMessages.length === 1
            && typeof presentedMessages[0].content === "string"
            ? presentedMessages[0].content : transcriptOf(presentedMessages)
          const reconciled = await this.reconcileUncertain(
            profile, identity, seedPrompt + this.toolInstructionsFor(null, toolPolicy), opSignal, deadline,
            toolPolicy)
            .catch((reconcileError) => {
              if (reconcileError instanceof Error && Object.isExtensible(reconcileError))
                Object.defineProperties(reconcileError, { browserStage: { value: "reconcile-uncertain", configurable: true } })
              throw reconcileError
            })
          if (reconciled?.internalResume) {
            handle = await this.claimManualEntry(pool, reconciled.entry, keys, opSignal, deadline)
            found = { entry: reconciled.entry, toolResults: [], internalResume: true }
            break
          }
          if (reconciled) return { ...reconciled, dispatchCount: 0, completionStable: true }
          continue
        }
        const record = pool.uncertainRecord(keys, identity.agent, identity.model)
        const entry = (record?.entryId ? pool.entries.get(record.entryId) : null) || scopeEntry
        const checkpoint = durable ? await this.lookupCheckpoint(profile, identity) : null
        if (!entry || !entry.page || entry.page.isClosed() || !checkpoint)
          // Live Duck.ai evidence (2026-12-21): the host retried an
          // uncertain submitted turn, find() surfaced it as an
          // identity CONFLICT, and reconciliation was impossible
          // (tab closed), so the caller saw CONFLICT instead of the
          // true state. An uncertain record for this exact
          // transcript means the turn is uncertain, never a history
          // conflict; nothing is dispatched either way.
          throw this.tagStall(uncertainConflict
            ? new Error("BROWSER_TURN_UNCERTAIN") : error, checkpoint)
        // R5: never reconcile concurrently with the in-flight
        // original turn. Wait bounded for it to settle, then loop
        // back to claim (cached if it completed, reconcile if it
        // settled uncertain); at the bound the refusal stands.
        if (entry.busy) {
          if (!await this.waitEntrySettled(entry, opSignal, deadline))
            throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
          continue
        }
        // Serialize reconcilers for this scope: two identical
        // retries must not both read evidence and both record.
        const chainKey = `${profile}\0${identity.agent}\0${identity.key || digest(JSON.stringify(keys))}`
        const previous = this.reconcileChains.get(chainKey) || Promise.resolve()
        let releaseChain
        const chainTurn = new Promise((resolve) => { releaseChain = resolve })
        const chainPromise = previous.catch(() => {}).then(() => chainTurn)
        this.reconcileChains.set(chainKey, chainPromise)
        // Forget the slot only once it settles, never when it is
        // merely released: a queue-timed-out waiter releases its
        // turn early (finally below) while its slot is still linked
        // behind `previous`, so later reconcilers keep FIFO order
        // behind the holder instead of racing it. Deleting the map
        // entry on release would break that link; never releasing
        // on timeout (the old shape) wedged the scope chain forever.
        chainPromise.then(() => {
          if (this.reconcileChains.get(chainKey) === chainPromise)
            this.reconcileChains.delete(chainKey)
        })
        try {
          // Chain queue cap: waiting past the host-turn deadline is a
          // precise queue timeout; the reconcile never runs later for
          // this caller and nothing is dispatched. The race lives
          // inside the try so the finally releases this chain slot
          // on timeout exactly like on success/return/continue.
          const capMs = resolveQueueWaitMs({ deadline })
          await Promise.race([previous.catch(() => {}),
            new Promise((_, reject) => {
              const timer = setTimeout(() => reject(
                queueTimeoutError("reconcile-uncertain", capMs)), capMs)
              // Awaited bound: keep the timer ref'd. An unref'd bound lets the
              // event loop drain while this promise is still unsettled.
              previous.catch(() => {}).then(() => clearTimeout(timer))
            })])
          if (entry.busy) {
            // Another reconciler/turn took the entry while we
            // queued; loop back through claim instead of racing it.
            if (!await this.waitEntrySettled(entry, opSignal, deadline))
              throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
            continue
          }
          // Pool-routed reconcile handle: release wakes FIFO
          // waiters. Reconciliation dispatches nothing itself; a
          // resumed internal dispatch re-claims normally below.
          let reconcileHandle
          try {
            reconcileHandle = await this.claimManualEntry(pool, entry, keys, opSignal, deadline, { allowSaturated: true })
          } catch (claimError) {
            if (!String(claimError?.message || "").startsWith("BROWSER_CONVERSATION_BUSY"))
              throw claimError
            if (!await this.waitEntrySettled(entry, opSignal, deadline))
              throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
            continue
          }
          let reconciled
          try {
            reconciled = await this.reconcileCheckpoint({
              profile, identity, entry, page: entry.page, checkpoint,
              prompt: entry.currentPrompt ?? null
            })
          } catch (reconcileError) {
            const precise = stashedPreciseRefusal(entry, keys)
            if (precise
              && String(reconcileError?.message || "").startsWith("BROWSER_TURN_UNCERTAIN"))
              throw this.tagStall(precise, checkpoint)
            throw reconcileError
          } finally { reconcileHandle.release() }
          if (reconciled.outcome === "landed") {
            entry.lastPreciseRefusal = null
            const answersBefore = entry.answers
            const landed = this.handleLandedTurn(pool, entry, keys, reconciled, toolPolicy)
            if (!landed.resume)
              return { ...landed.result, conversationId: entry.id, cached: false,
                dispatchCount: 0, completionStable: true, onlyNewTurnSent: true,
                answerCountBefore: answersBefore,
                answerCountAfter: entry.answers,
                ...(arenaRouting ? { arenaRouting } : {}) }
            // Internal answer landed: recorded + stashed; loop to
            // claim and resume the remaining internal queue.
            continue
          }
          if (reconciled.outcome === "not-dispatched") {
            const precise = stashedPreciseRefusal(entry, keys)
            if (precise) {
              // Restored refused draft: never redispatch it.
              const failed = await this.checkpointTransition(
                profile, identity, reconciled.checkpoint, "failed-resumable", {
                  stall: { kind: "site-error",
                    atPhase: "after-dispatch-uncertain",
                    dispatchState: "dispatched",
                    since: this.stallNow(), deadline: null },
                  lastErrorCode: "BROWSER_SITE_ERROR"
                }).catch(() => reconciled.checkpoint)
              entry.submitted = false
              entry.resumeDraft = false
              pool.clearUncertain(keys, identity.agent, identity.model, entry)
              throw this.tagStall(precise, failed)
            }
            this.assertInternalResumable(entry, keys, reconciled.checkpoint)
            entry.submitted = false
            entry.resumeDraft = true
            pool.clearUncertain(keys, identity.agent, identity.model, entry)
            continue
          }
          if (reconciled.outcome === "site-refused") {
            entry.submitted = false
            pool.clearUncertain(keys, identity.agent, identity.model, entry)
            throw this.siteRefusedError(entry, keys, reconciled.checkpoint)
          }
          throw this.tagStall(error, checkpoint)
        } finally {
          // Advance the chain on every exit (landed, continue,
          // throw, queue timeout). Map cleanup runs when the slot
          // settles, registered where the slot was created above.
          releaseChain()
        }
      }
    }
    if (handle.cached) {
      const entry = handle.entry
      const cachedToolCall = entry.assistantMessage?.tool_calls?.[0] ?? null
      const cachedDecision = entry.guardDecision ?? null
      // Cached handles settle exactly once too (release is a pool
      // no-op for cached, but the exit matrix stays uniform).
      handle.release()
      // H59-4: a cached retry is served only if the recorded
      // answer still satisfies THIS request's tool policy.
      this.assertCachedToolPolicy(entry, toolPolicy, "cached-retry")
      if (cachedToolCall && cachedDecision
        && (["stop", "repair"].includes(cachedDecision.action)
          || (Array.isArray(cachedDecision.escalations)
            && cachedDecision.escalations.length))) {
        const error = this.guardRefusalError(cachedDecision)
        Object.defineProperties(error, {
          innerStage: { value: "cached-retry", configurable: true },
          nextStep: { value: "the cached tool call was refused by "
            + "the agent guard and was not served or executed; "
            + "nothing was dispatched; send a new deliberate message",
            configurable: true }
        })
        throw error
      }
      return { text: entry.answer,
        toolCall: entry.assistantMessage?.tool_calls?.[0] ?? null,
        conversationId: entry.id, cached: true, dispatchCount: 0,
        completionStable: true, onlyNewTurnSent: false,
        answerCountBefore: entry.answers, answerCountAfter: entry.answers,
        guardDecision: codedGuardDecision(cachedDecision),
        guardEscalations: codedGuardEscalations(cachedDecision,
          cachedDecision?.escalations),
        ...(arenaRouting ? { arenaRouting } : {}) }
    }
    if (!found && handle.kind === "entry")
      found = { entry: handle.entry, toolResults: handle.toolResults ?? [] }
    const operation = async () => {
      const operationStartedAt = Date.now()
      const signal = opSignal
      let effectiveMessages = presentedMessages
      let effectiveKeys = keys
      let compactionResult = null
      let entry = handle.entry
      // H71-1: each host-turn operation is a new stall-persist
      // generation on the reused entry, so a challenge-stall
      // persist queued by an earlier turn can prove it is stale
      // instead of landing on this turn's checkpoint.
      entry.stallPersistTurnGeneration =
        (entry.stallPersistTurnGeneration ?? 0) + 1
      if (arenaRouting?.targetSection)
        entry.arenaSection = arenaRouting.targetSection
      const answersBefore = entry.answers
      // F2/R7 bounds/compaction assessment. Summary shape/size, the
      // rollover plan and seed bounds were already validated before
      // pool claim (above), so nothing here can retire/evict first
      // and refuse after; this block only applies the pre-validated
      // plan, or tail-checks an exact continuation.
      {
        const exactContinuation = found?.entry?.expected?.length
          && keys.length === found.entry.expected.length + 1
          && found.entry.expected.every((key, index) => key === keys[index])
        let accounting = null
        if (compactionPlan) {
          // Race guard: the preflight seed shape changed under us
          // (a concurrent turn claimed/continued this identity).
          // Refuse precise; the claimed entry is released by the
          // settle path and its tab is never retired here.
          if (found?.entry)
            throw conversationConflict("conflict-compaction-rollover", "explicit compaction rollover was not applied: the conversation for this identity became live before the rollover could seed; nothing was dispatched; continue without compaction_summary/compaction_explicit, or start a new conversation key with the host summary")
          const plan = compactionPlan
          compactionResult = plan
          effectiveMessages = plan.compactedMessages
          effectiveKeys = messageKeys(effectiveMessages)
          entry.compactionRecord = plan.record
          // One canonical key space from here on (R7): pool
          // fingerprint/in-flight, checkpoint, uncertain marking,
          // tool-turn state and completion all use effective keys;
          // the alias maps the host's original history onto them.
          // Memory-only, like the last answer/current prompt; the
          // durable checkpoint stays hash-only and stores neither
          // the summary nor the compacted messages.
          entry.compactionAlias = {
            originalKeys: [...keys],
            effectiveKeys: [...effectiveKeys],
            effectiveMessages: plan.compactedMessages,
            summaryHash: plan.record.summary.hash
          }
          entry.fingerprint = digest(JSON.stringify([entry.agent, effectiveKeys]))
          entry.inFlightKeys = [...effectiveKeys]
          identity.keys = effectiveKeys
          identity.messages = effectiveMessages
          identity.compactionRollover = true
          // H71-4: the pre-compaction keys are the lineage proof
          // that binds a durable checkpoint to THIS conversation;
          // without them a rollover must not adopt any same-agent
          // checkpoint (see checkpointBelongsTo).
          identity.compactionOriginalKeys = [...keys]
          accounting = plan.accountingAfter
          this.emitCheckpoint("compaction-rollover", entry, {
            compaction: { summarizedCount: plan.record.summarized.count,
              beforeHistoryHash: plan.record.before.historyHash,
              afterHistoryHash: plan.record.after.historyHash }
          })
        } else if (exactContinuation) {
          try {
            const assessed = assessExactContinuation({
              presentedMessages,
              expectedMessageKeys: found.entry.expected,
              pendingToolCallId: found.entry.awaitingToolCallId ?? null
            })
            accounting = assessed.fullAccounting
          } catch (error) {
            // An oversized tail tool result is chunk/spill
            // deliverable (F3), not a bounds refusal.
            if (error?.code === "BROWSER_BOUNDS_EXCEEDED"
              && error.violations?.every((v) => v.bound === "tool-result-chars"))
              accounting = accountBudget(presentedMessages)
            else throw error
          }
        } else {
          accounting = accountBudget(presentedMessages)
          if (!accounting.withinBounds) {
            // Seed shapes were refused pre-claim; reaching here is
            // a live/race shape. An explicit summary in that shape
            // was not applied and must not read as a bounds remedy
            // the host already followed.
            if (compactionExplicit && !aliasApplied)
              throw conversationConflict("conflict-compaction-rollover", "explicit compaction rollover was not applied: it seeds a new conversation and cannot replace the live conversation for this identity in place; nothing was dispatched and the existing conversation is unchanged; continue without compaction_summary/compaction_explicit, or start a new conversation key with the host summary")
            const first = accounting.violations[0]
            const error = new Error(
              `BROWSER_BOUNDS_EXCEEDED: bound=${first.bound} limit=${first.limit} actual=${first.actual} overBy=${first.overBy}; remedy: ${first.remedy}`)
            Object.defineProperties(error, {
              code: { value: "BROWSER_BOUNDS_EXCEEDED" },
              violations: { value: accounting.violations }
            })
            throw error
          }
        }
        if (accounting && (accounting.approaching.length || !accounting.withinBounds))
          this.emitCheckpoint("compaction-approaching", entry, {
            compaction: { approaching: accounting.approaching,
              messageCount: accounting.messageCount,
              transcriptBytes: accounting.transcriptBytes,
              headroom: accounting.headroom }
          })
      }
      if (!found && !identity.key && effectiveMessages.some((message) => message.role === "assistant")
        && !compactionResult)
        throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
      // Durable checkpoint verified/created before touching the
      // browser: a history/model mismatch fails closed here, and a
      // catalogue/login/challenge failure below is already resumable.
      let checkpoint = null
      if (durable) {
        checkpoint = await this.ensureCheckpoint(
          profile, identity, entry, effectiveKeys, effectiveMessages)
        holder.checkpointId = checkpoint.checkpointId
      }
      // verdict.requiresReconciliation routes dispatch-pending and
      // paused-dispatched checkpoints to tab-evidence reconciliation
      // before any submit, on restart and in-process alike. The one
      // exception is a live in-process internal state machine for
      // this exact turn, which resumes its pending item itself
      // (its uncertain case already reconciled in the claim loop).
      const internalStateLive = !!(entry.toolTurnState
        && sameKeys(entry.toolTurnState.keys, effectiveKeys)
        && (entry.toolTurnState.pending || entry.toolTurnState.landedText))
      const reconcileFirst = durable && checkpoint && !internalStateLive
        && this.checkpointRequiresReconciliation(
          checkpoint, profile, identity, effectiveKeys, effectiveMessages)
      let model, nextPrompt, available, delivery = null, deliveryContent = null
      let deliveryInstructions = ""
      entry.submitted = false
      // Per-host-turn dispatch baseline: entry.dispatches is
      // cumulative over the conversation, and entry.submitted
      // resets when an internal answer lands, so neither alone
      // proves whether THIS turn reached the site (a repair-
      // exhausted agent turn dispatched several times yet read
      // submitted:false). The delta is the truthful attempt count.
      const dispatchBaseline = entry.dispatches ?? 0
      let page = entry.page ?? null
      if (!page) {
        signal?.throwIfAborted()
        holder.stage = "catalogue"
        try {
          available = await this.catalogueFor(profile, identity.model, signal, { serialDiscovery: true, deadline })
        } catch (error) {
          if (error instanceof Error && Object.isExtensible(error))
            Object.defineProperties(error, { browserStage: { value: "catalogue", configurable: true } })
          const diagPage = this.cataloguePages?.get?.(profile) || this.connectedPages?.get?.(profile)
          if (diagPage && !diagPage.isClosed?.())
            await attachLayoutDiagnostics(error, diagPage, this.selectors).catch(() => {})
          await this.recordDiagnostics(error, profile)
          throw this.tagStall(error, checkpoint)
        }
        if (!this.resolveCatalogueModel(available, identity.model))
          throw this.tagStall(new Error("BROWSER_MODEL_UNAVAILABLE"), checkpoint)
        // Own tab per conversation (F6); the anchor is sign-in/
        // catalogue only, except reconciliation evidence below: a
        // dispatch-pending / paused-dispatched turn's tab is read,
        // never fresh-chatted away or resent.
        const restartEvidence = reconcileFirst
        if (restartEvidence) {
          page = await this.connectedPage(profile, signal, { evidence: true }).catch(() => null)
          if (!page)
            throw this.tagStall(new Error(
              "BROWSER_TURN_UNCERTAIN: the evidence tab is unavailable and the turn will not be resent"),
              checkpoint)
          handle.attach(page, { ownPage: false })
        } else {
          page = await this.openConversationPage(profile, pool, signal)
          handle.attach(page, { ownPage: true })
        }
      }
      holder.page = page
      if (this.draftResumePages.has(page)) {
        entry.resumeDraft = true
        // The exact proven-undispatched draft text, carried so
        // preflight can match it precisely instead of bypassing
        // the empty-composer check for whatever is in the tab.
        entry.resumeDraftPrompt = this.draftResumePages.get(page)
        this.draftResumePages.delete(page)
      }
      // Cancellation never closes the tab: closing destroys the
      // evidence a possibly-dispatched turn needs for reconciliation
      // (F10). sendChat observes bounded after abort; cleanup below
      // runs only after that observation settles.
      let browserStage = holder.stage = "open-conversation", completedTurn = false
      let turnRecorder = null
      try {
        signal?.throwIfAborted()
        // Host-restart rehydration of an uncertain turn: the durable
        // checkpoint verdict requires reconciliation (dispatch-
        // pending, dispatched-uncertain, or paused-dispatched), so
        // the tab is evidence. Never freshChat it away; reconcile
        // first, and submit only on exact not-dispatched proof.
        const restartUncertain = reconcileFirst
        if (restartUncertain) {
          browserStage = holder.stage = "reconcile-uncertain"
          if (!available)
            available = await this.catalogueFor(profile, identity.model,
              signal, { serialDiscovery: true, deadline })
          model = this.resolveCatalogueModel(available, identity.model)
          if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
          model = { ...model, labelUnique: [...available.values()].filter((m) => m.name === model.name).length === 1 }
          entry.answers = checkpoint.history.answerCount
          entry.answerHashes = [...checkpoint.history.answerHashes]
          entry.request = effectiveKeys.slice(0, -1)
          entry.expected = effectiveKeys.slice(0, -1)
          entry.awaitingToolCallName = checkpoint.pendingToolCall?.name ?? null
          entry.checkpointId = checkpoint.checkpointId
          if (checkpoint.phase === "paused-challenge"
            || await hasVisibleChallenge(page).catch(() => false)) {
            const paused = await this.pauseChallenge({
              profile, identity, entry, page, checkpoint,
              dispatchState: "uncertain", signal, deadline
            })
            checkpoint = paused.checkpoint
          }
          const reconciled = await this.reconcileCheckpoint({
            profile, identity, entry, page, checkpoint, prompt: null
          }).catch((reconcileError) => {
            const precise = stashedPreciseRefusal(entry, effectiveKeys)
            if (precise
              && String(reconcileError?.message || "").startsWith("BROWSER_TURN_UNCERTAIN"))
              throw this.tagStall(precise, checkpoint)
            throw reconcileError
          })
          if (reconciled.outcome === "landed") {
            entry.lastPreciseRefusal = null
            // No in-process state machine survives a restart: the
            // durable internal phase makes a landed marker/guard
            // repair (or ack line) fail closed inside
            // completeLandedTurn instead of completing the host
            // turn with it (R3/WAVE6-1).
            const landed = this.handleLandedTurn(pool, entry, effectiveKeys, reconciled, toolPolicy)
            if (landed.resume)
              throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), landed.checkpoint)
            completedTurn = true
            return { ...landed.result, conversationId: entry.id, cached: false, dispatchCount: 0, completionStable: true, onlyNewTurnSent: true, answerCountBefore: answersBefore, answerCountAfter: entry.answers, ...(arenaRouting ? { arenaRouting } : {}) }
          }
          if (reconciled.outcome === "site-refused") {
            entry.submitted = false
            throw this.siteRefusedError(entry, effectiveKeys, reconciled.checkpoint)
          }
          const preciseDraft = stashedPreciseRefusal(entry, effectiveKeys)
          if (preciseDraft) {
            // Restored refused draft: never redispatch it.
            const failed = await this.checkpointTransition(
              profile, identity, reconciled.checkpoint, "failed-resumable", {
                stall: { kind: "site-error",
                  atPhase: "after-dispatch-uncertain",
                  dispatchState: "dispatched",
                  since: this.stallNow(), deadline: null },
                lastErrorCode: "BROWSER_SITE_ERROR"
              }).catch(() => reconciled.checkpoint)
            entry.submitted = false
            entry.resumeDraft = false
            throw this.tagStall(preciseDraft, failed)
          }
          // Internal repair draft after restart: state machine is
          // gone, so fail closed instead of dispatching host/draft.
          this.assertInternalResumable(entry, effectiveKeys, reconciled.checkpoint)
          // Provably not dispatched (exact draft still present): the
          // exact turn may now dispatch once on this tab. The draft
          // is still in the composer; preflight accepts it only as
          // the exact expected draft, never as a blanket bypass.
          entry.submitted = false
          entry.resumeDraft = true
          checkpoint = reconciled.checkpoint
          found = {
            entry,
            toolResults: request.messages.at(-1)?.role === "tool"
              ? [request.messages.at(-1)] : []
          }
          if ((this.isDeepSeek || this.selectors.modelTrigger) && model.value !== null)
            await this.selectOnPage(page, model,
              { preserveCurrent: true, allowAbsentTrigger: true, signal })
        } else if (handle.kind === "reservation" || found?.resumeFresh) {
          // New conversation on its OWN tab (F6). The connected
          // anchor is never navigated, detached or freshChat-ed;
          // challenge/login walls surface at the dispatch preflight
          // below with the durable checkpoint preserved.
          browserStage = holder.stage = "new-chat"
          signal?.throwIfAborted()
          // A fresh own tab starts blank and must navigate home; a
          // tab already on the site goes through freshChat below
          // (serial) instead of a redundant reload. Parallel probes
          // always navigate home to clear a warm tab's conversation.
          let onSite = false
          try { onSite = new URL(page.url()).origin === new URL(this.site.url).origin } catch {}
          if (parallel || !onSite) await navigateSite(page, this.site)
          if (parallel && this.site.id === "gemma") {
            browserStage = holder.stage = "gemma-hydration"
            await delay(GEMMA_HYDRATION_SETTLE_MS, undefined, { signal })
          }
          if (!parallel) {
            signal?.throwIfAborted()
            try {
              await (this.arenaCandidate
                ? this.arenaCandidateDriver.freshChat(page,
                  arenaRouting?.targetSection ?? "text")
                : this.freshOnPage(page, signal))
            } catch (error) {
              const code = String(error?.message || "").split(":", 1)[0]
              if (durable && ["BROWSER_LOGIN_REQUIRED", "BROWSER_SESSION_EXPIRED"].includes(code)) {
                await this.pauseRelogin({
                  profile, identity, entry, checkpoint,
                  kind: code === "BROWSER_SESSION_EXPIRED" ? "login-expired" : "login-required",
                  code
                })
              }
              if (!durable || !error?.challengeWaiting) throw error
              const paused = await this.pauseChallenge({
                profile, identity, entry, page, checkpoint,
                dispatchState: "not-dispatched", signal, deadline
              })
              checkpoint = paused.checkpoint
              await (this.arenaCandidate
                ? this.arenaCandidateDriver.freshChat(page,
                  arenaRouting?.targetSection ?? "text")
                : this.freshOnPage(page, signal))
            }
          }
          if (!available)
            available = await this.catalogueFor(profile, identity.model, signal,
              { serialDiscovery: true, deadline })
          model = this.resolveCatalogueModel(available, identity.model)
          if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
          model = { ...model, labelUnique: [...available.values()].filter((m) => m.name === model.name).length === 1 }
          browserStage = holder.stage = "select-model"
          signal?.throwIfAborted()
          try {
            if (this.arenaCandidate)
              await this.arenaCandidateDriver.selectExact(page,
                model.name, arenaRouting?.targetSection
                  ?? this.arenaSectionForModel(model) ?? "text")
            else if ((this.isDeepSeek || this.selectors.modelSelect || this.selectors.modelTrigger)
              && model.value !== null)
              await this.selectOnPage(page, model, { signal })
          } catch (error) {
            if (!String(error?.message || "").startsWith("BROWSER_MODEL_UNAVAILABLE")) throw error
            this.invalidateCatalogues(profile)
            browserStage = holder.stage = "conversation-catalogue"
            const models = this.arenaCandidate
              ? await this.arenaCandidateDiscover(page, profile, signal)
              : this.cacheCatalogue(profile,
                await this.discoverOnPage(page, signal))
            available = models
            model = this.resolveCatalogueModel(models, identity.model)
            if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
            model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
            browserStage = holder.stage = "select-model"
            signal?.throwIfAborted()
            if (this.arenaCandidate)
              await this.arenaCandidateDriver.selectExact(page,
                model.name, arenaRouting?.targetSection
                  ?? this.arenaSectionForModel(model) ?? "text")
            else await this.selectOnPage(page, model, { signal })
          }
          if (durable) checkpoint = await this.ensureCheckpoint(
            profile, identity, entry, effectiveKeys, effectiveMessages)
        } else {
          // Continuation validation; a challenge/login wall here is a
          // stall at the boundary, not a layout failure: pause with
          // the durable checkpoint, then revalidate exactly once.
          browserStage = holder.stage = "validate-continuation"
          for (let attempt = 0; ; attempt++) {
            try {
              if (this.arenaCandidate) {
                const sectionId = arenaRouting?.targetSection
                  ?? this.bugModel(entry.model, profile).section ?? "text"
                await this.arenaCandidateDriver.assertContinuation(page, {
                  sectionId, expectedAnswers: entry.answers,
                  expectedAnswerHashes: entry.answerHashes })
              } else {
                await this.readyOnPage(page, signal)
                await this.historyOnPage(page, entry.answerHashes, { answerCount: entry.answers })
              }
              const models = await this.catalogueFor(profile, entry.model, signal, { serialDiscovery: true, deadline })
              available = models
              model = this.resolveCatalogueModel(models, entry.model)
              if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE")
              model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
              if (this.arenaCandidate) {
                // Continuation: routed attribution is identity; the
                // mention selection is never changed mid-conversation.
                const snap = await this.arenaCandidateDriver.snapshot(page)
                const routed = snap.answers.at(-1)?.modelLabel
                if (routed && model.name
                  && !routed.endsWith(model.name)
                  && !model.name.endsWith(routed))
                  throw Object.assign(new Error("BROWSER_ARENA_IDENTITY_DRIFT: routed model attribution does not match the catalogue model; nothing was substituted"),
                    { innerStage: "arena-identity-attribution" })
              } else {
                if (this.selectors.modelSelect && model.value !== null) await selectModel(page, this.selectors, model, { preserveCurrent: true, signal })
                if ((this.isDeepSeek || this.selectors.modelTrigger) && model.value !== null) {
                  await this.selectOnPage(page, model,
                    { preserveCurrent: true, allowAbsentTrigger: entry.answers > 0, signal })
                  await this.historyOnPage(page, entry.answerHashes, { answerCount: entry.answers })
                }
              }
              break
            } catch (error) {
              const code = String(error?.message || "").split(":", 1)[0]
              if (durable && attempt === 0 && error?.challengeWaiting) {
                const paused = await this.pauseChallenge({
                  profile, identity, entry, page, checkpoint,
                  dispatchState: "not-dispatched", signal, deadline
                })
                checkpoint = paused.checkpoint
                continue
              }
              if (durable && ["BROWSER_LOGIN_REQUIRED", "BROWSER_SESSION_EXPIRED"].includes(code)) {
                await this.pauseRelogin({
                  profile, identity, entry, checkpoint,
                  kind: code === "BROWSER_SESSION_EXPIRED" ? "login-expired" : "login-required",
                  code
                })
              }
              throw error
            }
          }
        }
        const instructions = this.toolInstructionsFor(entry, toolPolicy)
        // Resuming a persisted internal state machine for this
        // exact host turn: guards already observed this tool
        // result on the first attempt; re-seeding/re-observing
        // would double-count loop evidence (R3/R4 resume).
        const resumingToolTurn = !!(entry.toolTurnState
          && sameKeys(entry.toolTurnState.keys, effectiveKeys)
          && (entry.toolTurnState.pending || entry.toolTurnState.landedText))
        if (found?.toolResults?.length) {
          // Agent guards observe the host result for the pending
          // allowed call; seed the pending call from presented
          // history when this entry predates guard state (restart).
          const guardState = this.guardStateFor(entry)
          if (!resumingToolTurn && !guardState.calls.some((record) => !record.completed)) {
            const callMessage = [...presentedMessages].reverse()
              .find((message) => message.role === "assistant" && message.tool_calls?.length === 1)
            if (callMessage) {
              // Seeding a historical call is still a guard gate: a
              // repair/stop/escalation here refuses the turn precise
              // before dispatch instead of proceeding unguarded.
              const seedDecision = this.observeGuardAnswer(entry, "", toolPolicy, {
                kind: "tool-call", toolCall: callMessage.tool_calls[0]
              })
              if (seedDecision && seedDecision.action !== "allow")
                throw this.guardRefusalError(seedDecision)
            }
          }
          const guardWarning = resumingToolTurn ? null
            : this.observeGuardToolResult(entry, found.toolResults[0])
          if (guardWarning?.action === "stop")
            throw this.guardRefusalError(guardWarning)
          // F3: inline / chunked (ack state machine in
          // completeToolTurn) / spill descriptor pass-through.
          delivery = toolResultDelivery(found.toolResults,
            entry.awaitingToolCallId ?? request.messages.at(-1)?.tool_call_id,
            entry.awaitingToolCallName ?? undefined, {
              ...(request.spill !== undefined ? { spill: request.spill } : {}),
              ...(request.spill_summary !== undefined ? { summary: request.spill_summary } : {}),
              ...(request.spill_read_tool !== undefined ? { readToolName: request.spill_read_tool } : {})
            })
          const resultMessage = found.toolResults[0]
          deliveryContent = typeof resultMessage.content === "string"
            ? resultMessage.content
            : Array.isArray(resultMessage.content)
              ? resultMessage.content.map((part) => part.text).join("\n") : ""
          const instructionText = typeof request.tool_result_instruction === "string"
            && request.tool_result_instruction.length <= 2_000
            ? `\n\n${request.tool_result_instruction}` : ""
          deliveryInstructions = instructions + instructionText
            + (guardWarning?.action === "warn"
              ? "\n\nNote: recent attempts failed with exactly the same error. Do not retry the same approach; read the error, fix its cause, or explain the blocker in a final answer."
              : "")
          nextPrompt = delivery.kind === "chunked" ? delivery.prompts[0] : delivery.prompt
          if (delivery.kind !== "chunked") nextPrompt += deliveryInstructions
        } else if (found && !(entry.answers === 0 && entry.request.length === 0)) {
          nextPrompt = transcriptOf([request.messages.at(-1)]) + instructions
        } else {
          const seed = effectiveMessages.length === 1 && effectiveMessages[0].role === "user"
            ? (typeof effectiveMessages[0].content === "string"
              ? effectiveMessages[0].content
              : effectiveMessages[0].content.map((part) => part.text).join("\n"))
            : transcriptOf(effectiveMessages)
          nextPrompt = seed + instructions
        }
        // Exact drafts that may legitimately sit in the composer:
        // the previous dispatched prompt (sites/fixtures that do
        // not clear the composer after dispatch leave it there on
        // a continuation — history was just revalidated, so
        // replacing it cannot duplicate that turn), this turn's
        // own prompt (a proven-undispatched draft from a resume,
        // or a fill a prior attempt left unsent), and a pending
        // internal prompt being resumed. Anything else is foreign
        // user text: preflight refuses and nothing is cleared.
        // Captured before currentPrompt is overwritten below.
        const expectedDrafts = [...new Set([
          entry.currentPrompt, nextPrompt, entry.resumeDraftPrompt,
          resumingToolTurn ? entry.toolTurnState.pendingPrompt : null
        ].filter((draft) => typeof draft === "string" && draft.trim()))]
        entry.resumeDraftPrompt = null
        entry.currentPrompt = resumingToolTurn && entry.toolTurnState.pendingPrompt
          ? entry.toolTurnState.pendingPrompt : nextPrompt
        if (resumingToolTurn && entry.toolTurnState.pending && !entry.submitted)
          entry.resumeDraft = true
        // The one preflight (lane 7 runPreflight/pageObservation)
        // before dispatch: challenge pauses in-call for durable
        // turns and probes; login expiry pauses for manual re-login
        // with the checkpoint preserved; every other failure is a
        // precise resumable code with nothing dispatched.
        deadline?.assert("preflight", { dispatched: false })
        browserStage = holder.stage = "preflight"
        let verdict = await this.turnPreflight(page, profile, identity, signal,
          { expectedDrafts, section: arenaRouting?.targetSection ?? null,
            catalogue: available ?? null })
        if (!verdict.ok && verdict.code === "BROWSER_CAPTCHA_REQUIRED" && parallel) {
          this.notifyPause(true, entry, "preflight")
          const cleared = await waitChallengeClear(page, {
            timeoutMs: this.options.captchaWaitMs || CAPTCHA_WAIT_MS, signal,
            deadline,
            onChallenge: (active) => this.noteChallenge(profile, active, page)
          })
          this.notifyPause(false, entry, "preflight")
          if (!cleared) throw captchaError("preflight")
          verdict = await this.turnPreflight(page, profile, identity, signal,
            { expectedDrafts, section: arenaRouting?.targetSection ?? null,
              catalogue: available ?? null })
        } else if (!verdict.ok && verdict.code === "BROWSER_CAPTCHA_REQUIRED" && durable) {
          const paused = await this.pauseChallenge({
            profile, identity, entry, page, checkpoint,
            dispatchState: "not-dispatched", signal, deadline
          })
          checkpoint = paused.checkpoint
          verdict = await this.turnPreflight(page, profile, identity, signal,
            { expectedDrafts, section: arenaRouting?.targetSection ?? null,
              catalogue: available ?? null })
          if (!verdict.ok && verdict.code === "BROWSER_CAPTCHA_REQUIRED")
            throw this.tagStall(captchaError("preflight"), checkpoint)
        } else if (!verdict.ok && durable
          && ["BROWSER_LOGIN_REQUIRED", "BROWSER_SESSION_EXPIRED", "BROWSER_PREFLIGHT_OFF_SITE"].includes(verdict.code)) {
          await this.pauseRelogin({
            profile, identity, entry, checkpoint,
            kind: verdict.code === "BROWSER_LOGIN_REQUIRED" ? "login-required" : "login-expired",
            code: verdict.code === "BROWSER_LOGIN_REQUIRED" ? "BROWSER_LOGIN_REQUIRED" : "BROWSER_SESSION_EXPIRED"
          })
        }
        if (!verdict.ok) {
          // A 403/429 verdict is recorded as a pacing stall by the
          // turn catch (noteHardStop), like every other surface.
          const error = preflightError(verdict)
          if (durable) this.emitCheckpoint("preflight-blocked", entry, {
            checkpointId: checkpoint.checkpointId, phase: "preflight", resumable: true
          })
          throw this.tagStall(error, checkpoint)
        }
        if (durable) {
          checkpoint = await this.lookupCheckpoint(profile, identity)
          // Never launder a reconciliation-bound checkpoint into
          // ready at preflight: dispatch-pending / paused-dispatched
          // state reaching submit without tab-evidence reconciliation
          // is an uncertain turn, refused here rather than resent.
          if (checkpoint && !internalStateLive
            && this.checkpointRequiresReconciliation(checkpoint, profile,
              identity, effectiveKeys, effectiveMessages))
            throw this.tagStall(new Error(
              "BROWSER_TURN_UNCERTAIN: the previous turn's dispatch outcome is unrecorded and was not reconciled from tab evidence; it will not be resent"),
              checkpoint)
          if (["preflight", "paused-login", "failed-resumable", "paused-challenge"].includes(checkpoint.phase))
            checkpoint = await this.checkpointTransition(profile, identity, checkpoint, "ready",
              { stall: null, lastErrorCode: null })
          this.tracker(profile, identity).paused = null
          holder.checkpointId = checkpoint.checkpointId
        }
        this.emitCheckpoint("preflight-ok", entry, {
          phase: "preflight", checkpointId: checkpoint?.checkpointId ?? null
        })
        // Bug monitor (bug-monitor.mjs): one structured JSON event
        // per turn step in bug-monitor/maxrouter-bugs.jsonl — site,
        // step, model identity hash, timing, error class, page-state
        // fingerprint/counts, outcome; never prompt/answer content,
        // credentials or personal data. Best-effort: a monitor write
        // failure never breaks the turn.
        const turnModel = this.bugModel(model?.id ?? identity.model, profile)
        turnRecorder = createTurnEventRecorder({
          site: this.site.id,
          // Exact model identity on every particle (label/auth/mode/
          // modality/provider), matching the outer chat operation —
          // not only the id hash.
          model: { ...turnModel,
            section: arenaRouting?.targetSection ?? turnModel.section },
          sink: (event) => this.bugRecord(event)
        })
        turnRecorder.record("model-selected", { outcome: "ok",
          timeoutMs: this.options.timeoutMs || 120_000 })
        deadline?.assert("send-and-wait", { dispatched: false })
        browserStage = holder.stage = "send-and-wait"
        const captchaWaitMs = this.options.captchaWaitMs || CAPTCHA_WAIT_MS
        let result, dispatchAttempt = 0, internalResumes = 0
        for (;;) {
          try {
            result = await this.completeToolTurn({
              page, pool, entry, keys: effectiveKeys, prompt: nextPrompt, toolPolicy,
              toolResultDelivery: delivery, toolResultContent: deliveryContent,
              instructions: delivery?.kind === "chunked" ? deliveryInstructions : "",
              checkpointContext: durable ? { profile, identity, messages: effectiveMessages } : null,
              sendOptions: {
                // sendChat re-proves empty-or-exact-draft at fill
                // time, closing the preflight-to-fill race where
                // the user types into the shared tab.
                expectedDrafts,
                // H56-1: dispatch in the routed targetSection
                // (announced fallback included), never silently in
                // the selected row's scoped section.
                ...(arenaRouting?.targetSection
                  ? { section: arenaRouting.targetSection } : {}),
                signal, timeoutMs: this.options.timeoutMs || 120_000,
                deadline,
                dispatchAfterTimeoutAbort: identity.freshStart && !identity.key,
                abortObserveMs: identity.freshStart && !identity.key ? (this.options.timeoutMs || 120_000) : 15_000,
                // Probes pause inside sendChat; serial durable turns
                // surface the challenge to the runtime pause/reconcile
                // loop below so the checkpoint drives the resume.
                captchaPause: parallel,
                captchaWaitMs,
                onChallenge: (active) => {
                  if (parallel) this.noteChallenge(profile, active, page)
                  this.notifyPause(active, entry, "send-and-wait")
                  if (durable && active) {
                    // Persist the paused state as soon as the
                    // challenge is seen, including a flap back
                    // after submit upgrading a pre-send
                    // not-dispatched record to dispatched (C32-1),
                    // so a host timeout/restart mid-pause resumes
                    // exactly and never resends a submitted turn.
                    this.queueChallengeStallPersist(profile, identity, entry,
                      { captchaWaitMs, deadline })
                  }
                },
                beforeSubmit: parallel
                  ? async () => { holder.stage = "dispatch-gate"; try { await this.probeDispatchGate(profile, signal, deadline) } finally { holder.stage = "send-and-wait" } }
                  : async () => {
                      holder.stage = "dispatch-gate"
                      try {
                        await this.pacingWait(profile, identity, signal, deadline)
                        if (durable) {
                          let current = await this.lookupCheckpoint(profile, identity)
                          // The submit stamp is the restart proof.
                          // A checkpoint that vanished (capacity
                          // eviction of a clean ready boundary,
                          // explicit deletion) or sits in a phase
                          // whose previous outcome is unrecorded
                          // must fail closed here, never dispatch
                          // uncheckpointed or over uncertainty.
                          const refuseSubmit = (detail) => {
                            // Z1: an earlier internal send in this
                            // host turn already landed (answers grew
                            // past the turn baseline), so this
                            // refusal must not stamp the whole turn
                            // notDispatched: a host would resend it.
                            const priorLanded = entry.answers > answersBefore
                            const error = new Error(`BROWSER_TURN_UNCERTAIN: ${detail}; `
                              + (priorLanded
                                ? "this send was not dispatched, but an earlier send in this turn already reached the website; do not resend this turn"
                                : "nothing was dispatched"))
                            Object.defineProperties(error, {
                              ...(priorLanded
                                ? { notDispatched: { value: false, configurable: true },
                                    dispatchAttempted: { value: true, configurable: true },
                                    automaticRetry: { value: false, configurable: true },
                                    nextStep: { value: PRIOR_DISPATCH_NEXT_STEP, configurable: true } }
                                : { notDispatched: { value: true, configurable: true } }),
                              resumable: { value: true, configurable: true },
                              ...(current?.checkpointId
                                ? { checkpointId: { value: current.checkpointId, configurable: true } } : {})
                            })
                            throw error
                          }
                          if (!current)
                            refuseSubmit("the durable checkpoint vanished before submit")
                          if (current.phase !== "dispatch-pending"
                            && requiresReconciliation(current)
                            && !(current.phase === "paused-challenge"
                              && current.stall?.dispatchState === "not-dispatched"))
                            refuseSubmit("the previous turn's dispatch outcome is unrecorded and must reconcile from tab evidence first")
                          if (current.phase !== "dispatch-pending") {
                            if (["preflight", "failed-resumable", "paused-login", "paused-challenge"].includes(current.phase))
                              current = await this.checkpointTransition(
                                profile, identity, current, "ready", { stall: null, lastErrorCode: null })
                            if (["ready", "awaiting-tool-result"].includes(current.phase)) {
                              // Stamp the internal phase atomically
                              // with dispatch-pending: host vs
                              // marker/guard/chunk repair, counts
                              // and prompt hash only. A restart
                              // landing this answer can then tell
                              // a repair answer from a host final.
                              const toolState = entry.toolTurnState
                              const pendingItem = toolState?.pending
                                ?? { kind: "host", part: null }
                              const stamp = toolState
                                ? this.internalPhaseStamp(toolState, pendingItem,
                                    toolState.pendingPrompt ?? entry.currentPrompt,
                                    Math.max(1, toolState.sends))
                                : internalPhaseFrom({
                                    kind: "host", markerRepairs: 0, guardRepairs: 0,
                                    ackRepairs: 0, sends: 1, part: null, partCount: null,
                                    promptHash: this.promptHashOf(entry.currentPrompt)
                                  })
                              current = await this.checkpointTransition(
                                profile, identity, current, "dispatch-pending",
                                { internalPhase: stamp })
                            }
                          }
                          if (current.phase !== "dispatch-pending")
                            refuseSubmit(`checkpoint phase ${current.phase} cannot stamp a submit`)
                          holder.checkpointId = current.checkpointId
                        }
                        entry.answersAtDispatch = entry.answers
                        this.tracker(profile, identity).lastDispatchAt = this.stallNow()
                      } finally { holder.stage = "send-and-wait" }
                    },
                expectedModel: model,
                onEvent: turnRecorder.record,
                // Every lane stamps the shared profile gate at the
                // actual submit instant, so probe stagger and
                // serial pacing space all dispatches of the account.
                onDispatch: () => this.noteProbeDispatch(profile),
                onSubmit: () => {
                  entry.submitted = true
                  // A new submit supersedes any earlier bound-refusal
                  // proof on this entry; it must never bind a later
                  // turn's banner.
                  entry.boundSiteRefusal = null
                  entry.dispatches = (entry.dispatches ?? 0) + 1
                  this.consumePendingToolSchema(entry)
                  // A pre-send challenge may have persisted paused
                  // not-dispatched; submission now proves that
                  // record stale, so upgrade it before any crash
                  // can resurrect a resendable duplicate (C32-1).
                  // Upgrade-only: a normal dispatch-pending submit
                  // invents no challenge pause.
                  if (durable)
                    this.queueChallengeStallPersist(profile, identity, entry,
                      { captchaWaitMs, deadline, upgradeOnly: true })
                }
              }
            })
            break
          } catch (error) {
            await entry.stallPersistPromise?.catch(() => {})
            const code = String(error?.message || "").split(":", 1)[0]
            if (error?.repairExhausted) {
              if (durable) {
                // Repair exhaustion is reached only after landed
                // answers observed in this process; a boundary
                // refusal (e.g. a concurrent dispatched-uncertain
                // record) is recorded exactly on the thrown error
                // instead of swallowed, and the uncertain record
                // itself is never overwritten.
                let boundaryError = null
                const recorded = await this.recordCheckpointBoundary(
                  profile, identity, entry, effectiveKeys, {
                    phase: "failed-resumable", lastErrorCode: code,
                    event: "tool-call-repair-exhausted",
                    outcomeObserved: true
                  }).catch((caught) => { boundaryError = caught; return null })
                if (boundaryError) {
                  this.lastCheckpointError =
                    String(boundaryError?.message || boundaryError).slice(0, 200)
                  throw this.tagStall(error, recorded || checkpoint, {
                    checkpointBoundaryCode:
                      boundaryError.checkpointCode
                      ?? String(boundaryError?.message || "").split(":", 1)[0],
                    ...(boundaryError.innerStage
                      ? { checkpointBoundaryInnerStage: boundaryError.innerStage }
                      : {}),
                    ...(boundaryError.nextStep
                      ? { checkpointBoundaryNextStep: boundaryError.nextStep }
                      : {})
                  })
                }
                throw this.tagStall(error, recorded || checkpoint)
              }
              throw error
            }
            const challenge = error?.challengeWaiting === true
              || code === "BROWSER_CAPTCHA_REQUIRED"
            const uncertainCode = ["BROWSER_RESPONSE_TIMEOUT", "BROWSER_TURN_UNCERTAIN", "BROWSER_SITE_ERROR", "BROWSER_HOST_TURN_TIMEOUT"].includes(code)
            // Precise terminal refusal (Duck 418 / post-submit quota)
            // already proven by sendChat for a submitted turn.
            const preciseRefusal = entry.submitted && preciseSiteRefusal(error)
            if (preciseRefusal) {
              stampPreciseRefusal(error)
              stashPreciseRefusal(entry, effectiveKeys, error)
            }
            // Dispatch-bound alert refusal: stash before any
            // reconciliation below so the refused shape can bind
            // to this turn without prompt echo/history.
            if (entry.submitted)
              stashBoundSiteRefusal(entry, effectiveKeys, error)
            if (durable && (challenge || uncertainCode && entry.submitted)) {
              let current = await this.lookupCheckpoint(profile, identity) || checkpoint
              if (entry.submitted && current.phase === "dispatch-pending")
                current = await this.checkpointTransition(
                  profile, identity, current, "dispatched-uncertain")
              // In-process proof this item never submitted (onSubmit
              // fires immediately before the single Send click and
              // sets entry.submitted): the dispatch-pending stamp
              // beforeSubmit wrote is provably stale, so normalize
              // it to ready before the challenge pause. Without
              // this, pauseForChallenge rightly distrusts a caller
              // not-dispatched claim against a dispatch-pending
              // checkpoint, merges it to uncertain, and a repair
              // prompt blocked pre-submit by a challenge could
              // never resume exactly after clearance. A submitted
              // item keeps dispatched-uncertain above, untouched.
              if (challenge && !entry.submitted
                && current.phase === "dispatch-pending")
                current = await this.checkpointTransition(
                  profile, identity, current, "ready",
                  { stall: null, lastErrorCode: null })
              if (challenge) {
                const remaining = deadline
                  ? deadline.challengeRemainingMs() : captchaWaitMs
                if (remaining <= 0)
                  throw this.tagStall(stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
                    checkpointId: current.checkpointId, challengeWaiting: true
                  }), current, { challengeWaiting: true })
                const paused = await this.pauseChallenge({
                  profile, identity, entry, page, checkpoint: current,
                  dispatchState: entry.submitted ? "uncertain" : "not-dispatched",
                  signal, waitMs: remaining, deadline
                })
                current = paused.checkpoint
                checkpoint = current
                if (!entry.submitted) {
                  // Provably never dispatched: exact resume once
                  // after human clearance is not a resend.
                  if (dispatchAttempt >= 1)
                    throw this.tagStall(captchaError("dispatch-gate"), current)
                  dispatchAttempt++
                  continue
                }
              }
              if (entry.submitted) {
                const reconciled = await this.reconcileCheckpoint({
                  profile, identity, entry, page, checkpoint: current,
                  prompt: entry.currentPrompt ?? nextPrompt
                }).catch((reconcileError) => {
                  // Reconciliation could not prove the turn landed:
                  // keep the send path's precise final-gate code
                  // (SITE_ERROR / RESPONSE_TIMEOUT) instead of
                  // masking it as a generic uncertainty. The entry
                  // stays quarantined uncertain either way and is
                  // never replayed. A challenge pause propagates
                  // as itself.
                  if (preciseRefusal
                    && String(reconcileError?.message || "").startsWith("BROWSER_TURN_UNCERTAIN"))
                    // No landed/site-refused evidence in the tab does
                    // not downgrade the proven HTTP/quota refusal to
                    // generic uncertainty; the checkpoint stays
                    // dispatched-uncertain and the turn is quarantined.
                    throw this.tagStall(stampPreciseRefusal(error), current)
                  if (uncertainCode
                    && String(reconcileError?.message || "").startsWith("BROWSER_TURN_UNCERTAIN")
                    && reconcileError.reconcileEvidence?.answers
                      > (entry.answersAtDispatch ?? entry.answers))
                    throw this.tagStall(error, current)
                  throw reconcileError
                })
                if (reconciled.outcome === "landed") {
                  entry.lastPreciseRefusal = null
                  // R3: an internal answer (chunk ack, repair)
                  // resumes the state machine in-call; only a
                  // host-final answer completes the turn, with
                  // dispatchCount from the state machine.
                  const landed = this.handleLandedTurn(
                    pool, entry, effectiveKeys, reconciled, toolPolicy)
                  checkpoint = landed.checkpoint
                  if (landed.resume) {
                    if (++internalResumes > 64)
                      throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
                    continue
                  }
                  result = landed.result
                  break
                }
                if (reconciled.outcome === "not-dispatched") {
                  if (preciseRefusal) {
                    // Exact draft in the composer after a proven
                    // HTTP/quota refusal is a restored refused draft,
                    // not proof nothing was dispatched: never
                    // redispatch it. Record the terminal refusal
                    // resumable and surface it precisely.
                    const failed = await this.checkpointTransition(
                      profile, identity, reconciled.checkpoint,
                      "failed-resumable", {
                        stall: { kind: "site-error",
                          atPhase: "after-dispatch-uncertain",
                          dispatchState: "dispatched",
                          since: this.stallNow(), deadline: null },
                        lastErrorCode: "BROWSER_SITE_ERROR"
                      }).catch(() => reconciled.checkpoint)
                    entry.submitted = false
                    entry.resumeDraft = false
                    pool.clearUncertain(effectiveKeys, identity.agent, identity.model, entry)
                    throw this.tagStall(stampPreciseRefusal(error), failed)
                  }
                  this.assertInternalResumable(entry, effectiveKeys, reconciled.checkpoint)
                  // R4: resume re-enters completeToolTurn, whose
                  // persisted queue head is the pending internal
                  // item — never the original host prompt.
                  entry.submitted = false
                  entry.resumeDraft = true
                  pool.clearUncertain(effectiveKeys, identity.agent, identity.model, entry)
                  checkpoint = reconciled.checkpoint
                  if (dispatchAttempt >= 1)
                    throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
                  dispatchAttempt++
                  continue
                }
                if (reconciled.outcome === "site-refused") {
                  entry.submitted = false
                  pool.clearUncertain(effectiveKeys, identity.agent, identity.model, entry)
                  // The precise refusal (418/quota metadata) is the
                  // error; a generic replacement would lose it. The
                  // submitted dispatch stays truthful on the error
                  // even though the entry is resumable again.
                  throw this.tagStall(preciseRefusal
                    ? stampPreciseRefusal(error)
                    : stampPreciseRefusal(new Error(
                      "BROWSER_SITE_ERROR: the website refused the submitted turn; nothing was replayed")),
                    reconciled.checkpoint)
                }
              }
            }
            if (durable && (error?.notDispatched
              || (error?.itemNotDispatched && !entry.submitted))) {
              // Whole-turn notDispatched, or this internal item
              // proven never dispatched after a prior landed send
              // (itemNotDispatched, stamped by
              // stampPriorDispatchTruth): the dispatch-pending
              // stamp is provably stale, normalize to ready. The
              // thrown error keeps prior-dispatch truth for the
              // host turn as a whole.
              let current = await this.lookupCheckpoint(profile, identity)
              if (current?.phase === "dispatch-pending")
                current = await this.checkpointTransition(
                  profile, identity, current, "ready", { stall: null, lastErrorCode: null })
              throw this.tagStall(error, current || checkpoint)
            }
            if (durable && entry.submitted) {
              // Any other post-submit failure is uncertain until
              // reconciled from evidence; record that durably and
              // keep the tab. The turn is never resent.
              let current = await this.lookupCheckpoint(profile, identity)
              if (current && ["dispatch-pending", "paused-challenge"].includes(current.phase))
                current = await this.checkpointTransition(
                  profile, identity, current, "dispatched-uncertain").catch(() => current)
              throw this.tagStall(error, current || checkpoint)
            }
            throw error
          }
        }
        const { text, toolCall } = result
        completedTurn = true
        turnRecorder?.record("turn-outcome", { outcome: "complete",
          dispatchCount: result.dispatchCount ?? 1 })
        // Timeline order: every turn event lands before the outer
        // chat operation's terminal event.
        await turnRecorder?.flush()
        if (durable) {
          this.tracker(profile, identity).consecutiveStalls = 0
          // A landed turn proves the site accepts this profile
          // again; the shared hard-stop streak resets with it.
          const profilePacing = this.shared.profilePacing?.get(profile)
          if (profilePacing) profilePacing.consecutiveStalls = 0
        }
        if (parallel) pool.releaseWarm(page)
        signal?.throwIfAborted()
        return { text, toolCall, conversationId: entry.id, cached: false,
          dispatchCount: result.dispatchCount ?? 1, completionStable: true,
          onlyNewTurnSent: !!found, answerCountBefore: answersBefore,
          answerCountAfter: entry.answers,
          guardDecision: codedGuardDecision(
            result.guardDecision ?? entry.guardDecision),
          guardEscalations: codedGuardEscalations(
            result.guardDecision ?? entry.guardDecision,
            result.guardEscalations
              ?? result.guardDecision?.escalations),
          ...(compactionResult ? { compaction: { record: compactionResult.record } } : {}),
          ...(arenaRouting ? { arenaRouting } : {}) }
      } catch (error) {
        const outcomeCode = String(error?.message || "").split(":", 1)[0]
        // Dispatch truth for THIS host turn: sends attempted since
        // the baseline (internal repair/chunk sends included), a
        // still-submitted entry, or an already-stamped attempt.
        // entry.submitted alone resets when an internal answer
        // lands, which made repair-exhausted agent turns read as
        // never dispatched. Proven not-delivered stays false.
        const dispatchAttempts = Math.max(0,
          (entry?.dispatches ?? 0) - dispatchBaseline)
        const dispatchCount = Number.isInteger(error?.dispatchCount)
          ? error.dispatchCount : dispatchAttempts
        // Z1: notDispatched on a later internal send must not
        // launder a prior landed send in this host turn. Prior
        // proof: answers grew past the turn baseline, or the tool
        // loop attempted more than one send (a second send exists
        // only after a landed answer). A single send proven not
        // delivered keeps notDispatched exactly.
        const priorLanded = !!entry && (entry.answers > answersBefore
          || (entry.toolTurnState?.sends ?? 0) > 1
          || (entry.lastToolLoop?.sends ?? 0) > 1)
        if (error?.notDispatched === true && priorLanded)
          stampPriorDispatchTruth(error, Math.max(dispatchCount, 1))
        const dispatched = error?.notDispatched !== true
          && (error?.dispatchAttempted === true
            || entry?.submitted === true || dispatchAttempts > 0)
        turnRecorder?.record("turn-outcome", {
          outcome: /UNCERTAIN|RESPONSE_TIMEOUT/.test(outcomeCode) ? "uncertain" : "error",
          errorClass: /^[A-Z][A-Z0-9_]{2,63}$/.test(outcomeCode) ? outcomeCode : null,
          diagnosis: typeof error?.diagnosis === "string" ? error.diagnosis : null,
          httpStatus: Number.isInteger(error?.httpStatus) ? error.httpStatus : null,
          quotaGate: ["guest", "limit"].includes(error?.quotaGate)
            ? error.quotaGate : null,
          challengeKind: typeof error?.challengeKind === "string"
            ? error.challengeKind : null,
          dispatched, dispatchCount
        })
        this.noteHardStop(error, profile, identity)
        if (error?.notDispatched && entry) entry.submitted = false
        await entry?.stallPersistPromise?.catch(() => {})
        if (error instanceof Error && Object.isExtensible(error)) {
          // A proven submitted refusal stays dispatchAttempted even
          // when reconciliation made the entry resumable again
          // (entry.submitted reset); never rewrite it to false.
          // dispatchAttempted records the attempt even when
          // notDispatched later proved non-delivery; host/bug
          // faces derive delivered-ness from notDispatched.
          const attempted = error.dispatchAttempted === true
            || entry?.submitted === true || dispatchAttempts > 0
          Object.defineProperties(error, {
            browserStage: { value: browserStage, configurable: true },
            dispatchAttempted: { value: attempted, configurable: true },
            dispatchCount: { value: dispatchCount, configurable: true },
            ...(attempted
              ? { automaticRetry: { value: false, configurable: true } } : {})
          })
          if (dispatched && preciseSiteRefusal(error) && entry)
            stashPreciseRefusal(entry, effectiveKeys, error)
          if (dispatched && entry)
            stashBoundSiteRefusal(entry, effectiveKeys, error)
        }
        if (page && !page.isClosed?.()) {
          await attachLayoutDiagnostics(error, page, this.selectors).catch(() => {})
          await attachSnifferDiagnostics(error, page, this.selectors, { stage: browserStage }).catch(() => {})
        }
        this.attachBugContext(error, {
          entry, identity, stage: browserStage, profile,
          startedAt: operationStartedAt, answersBefore,
          toolResultTurn: presentedMessages.at(-1)?.role === "tool"
        })
        await turnRecorder?.flush()
        await this.recordDiagnostics(error, profile)
        if (entry && !completedTurn && !entry.submitted && page && !page.isClosed?.()) {
          await page.locator(this.selectors.composer).filter({ visible: true }).first()
            .evaluate((node, prompt) => {
              const value = node.isContentEditable ? node.innerText : node.value
              if (value === prompt) {
                if (node.isContentEditable) node.innerText = ""
                else { node.value = ""; node.dispatchEvent(new Event("input", { bubbles: true })) }
              }
            }, nextPrompt).catch(() => {})
        }
        if (entry) {
          if (completedTurn) {
            if (parallel) pool.releaseWarm(page)
          } else if (entry.submitted) {
            // Keep entry + tab as reconciliation evidence on every
            // lane; retiring/closing here destroys the only proof of
            // whether the turn landed (F10).
            pool.markUncertain(effectiveKeys, {
              agent: identity.agent, entry,
              model: parallel ? identity.model : null
            })
          } else if (error?.repairExhausted) {
            // F4 terminal state: keep the conversation so a new
            // deliberate message continues it; identical retries are
            // refused by the repairExhaustedKeys guard above.
          } else if (durable && (error?.checkpointId || error?.resumable)) {
            // Paused/preflight/login failure before dispatch: keep
            // the entry and tab so the exact turn resumes.
            if (!entry.submitted && entry.answers === 0 && !entry.request.length)
              entry.resumeEntry = true
          } else if (entry.answers === 0) {
            if (parallel && !recordedNavigationFailure(page)) pool.releaseWarm(page)
            await pool.discardUnsubmitted(entry)
          } else if (/^BROWSER_(CONVERSATION_CONFLICT|CHAT_NOT_EMPTY|AMBIGUOUS_RESPONSE)/.test(String(error?.message || ""))) {
            await pool.retire(entry)
          }
        } else if (parallel && page && !page.isClosed?.() && !recordedNavigationFailure(page)) {
          pool.releaseWarm(page)
        } else if (page && entry?.ownPage) await page.close().catch(() => {})
        throw error
      }
    }
    // R2: the claim settles exactly once on EVERY exit. The
    // operation's own finally settles it after the operation (not
    // the caller-visible abort race) finishes; if parallelProbe
    // refuses before ever invoking the operation (disposed,
    // capacity, abort before/while lane-queued), the catch below
    // settles it instead. An unsubmitted reservation rolls back
    // without burning the scope; every other claim unbusies and
    // wakes FIFO waiters. The pool handle's own released guard
    // plus this flag make double-settle impossible.
    let operationStarted = false, handleSettled = false
    const settleHandle = async (error) => {
      if (handleSettled) return
      handleSettled = true
      const entry = handle.entry
      if (error && !error?.resumable && !error?.repairExhausted
        && handle.kind === "reservation" && !entry.submitted
        && entry.answers === 0 && !entry.request.length)
        await handle.rollback().catch(() => {})
      else handle.release()
    }
    const trackedOperation = async () => {
      operationStarted = true
      try {
        return await operation()
      } catch (error) {
        await settleHandle(error)
        throw error
      } finally {
        await settleHandle(null)
      }
    }
    try {
      return await this.parallelProbe(profile, trackedOperation, signal, opSignal, { deadline })
    } catch (error) {
      this.noteHardStop(error, profile, identity)
      if (!operationStarted) await settleHandle(error)
      if (error instanceof Error && Object.isExtensible(error)) {
        const tracker = durable ? this.tracker(profile, identity) : null
        // H24-6: ambient challenge state of OTHER conversations
        // must not overstate this turn; only its own tracker.
        const serialChallengeWaiting = tracker?.paused === "challenge"
        const checkpointId = error.checkpointId || holder.checkpointId || tracker?.checkpointId || null
        Object.defineProperties(error, {
          ...(signal?.aborted && !(error.checkpointId && error.resumable)
            ? { hostAborted: { value: true, configurable: true } } : {}),
          ...(!error.browserStage && holder.stage
            ? { browserStage: { value: holder.stage, configurable: true } } : {}),
          ...((challengeGateLive(this.challengeGates.get(profile)) || serialChallengeWaiting)
              && !error.challengeWaiting
            ? { challengeWaiting: { value: true, configurable: true } } : {}),
          ...(checkpointId && !error.checkpointId
            ? { checkpointId: { value: checkpointId, configurable: true } } : {}),
          ...(checkpointId && error.resumable === undefined
            ? { resumable: { value: true, configurable: true } } : {})
        })
        if (signal?.aborted && holder.page && !holder.page.isClosed?.())
          await attachSnifferDiagnostics(error, holder.page, this.selectors,
            { stage: holder.stage, forceCode: "BROWSER_CANCELLED" }).catch(() => {})
        await this.recordDiagnostics(error, profile)
      }
      throw error
    }
  }
  // Record a reconciled landed answer as the completed turn. The
  // checkpoint is already completed by reconcileAfterStall; only the
  // hash was persisted, the text returns to the host exactly once.
  completeLandedTurn(pool, entry, keys, reconciled, toolPolicy) {
    const text = reconciled.text
    // R3 fail-closed: a landed chunk ack/missing line in a tool
    // context is an internal answer whose state machine is not
    // available here (host restart / lost state). It is never the
    // host final, the delivery is not marked complete, and the
    // exact request is terminal so it cannot be resent; a new
    // deliberate message continues the conversation. The landed
    // answer is recorded in count/hash so continuation validation
    // still proves tab history exactly.
    const internalPhase = reconciled.checkpoint?.internalPhase ?? null
    const internalRestart = INTERNAL_RESUME_KINDS.includes(internalPhase?.kind)
    if (internalRestart || (internalProtocolText(text)
      && (entry.awaitingToolCallId || entry.awaitingToolCallName || toolPolicy?.enabled))) {
      const alreadyRecorded = entry.answers
          >= reconciled.checkpoint.history.answerCount
        && entry.answerHashes.at(-1) === digest(text)
        && entry.answersAtDispatch
          !== reconciled.checkpoint.history.answerCount - 1
      entry.answers = Math.max(entry.answers, reconciled.checkpoint.history.answerCount)
      // Positional suffix tail: a landed answer identical to the
      // previous one still occupies its own slot; only an already
      // recorded landing (restart rehydration) is not re-appended.
      if (!alreadyRecorded) appendAnswerHash(entry, digest(text))
      entry.awaitingToolCallId = null
      entry.awaitingToolCallName = null
      entry.submitted = false
      entry.resumeDraft = false
      entry.repairExhaustedKeys = [...keys]
      entry.repairExhaustedCode = "BROWSER_TURN_UNCERTAIN"
      pool.clearUncertain(keys, entry.agent, entry.model, entry)
      const error = new Error(internalRestart
        ? `BROWSER_TURN_UNCERTAIN: an internal ${internalPhase.kind} answer landed but its state machine cannot be resumed after restart; it was not returned as the final answer and the turn will not be resent; send a new deliberate message to continue`
        : "BROWSER_TURN_UNCERTAIN: an internal tool-result delivery answer landed but its delivery state cannot be resumed; it was not returned as the final answer and the turn will not be resent; send a new deliberate message to continue")
      Object.defineProperties(error, {
        repairExhausted: { value: true, configurable: true },
        resumable: { value: true, configurable: true },
        checkpointId: { value: reconciled.checkpoint.checkpointId, configurable: true },
        ...(internalRestart ? {
          internalKind: { value: internalPhase.kind, configurable: true },
          internalPhase: { value: { ...internalPhase }, configurable: true }
        } : {})
      })
      throw error
    }
    // H59-6: repair-classified envelopes refuse here exactly
    // like guard refusals; they never complete as final text and
    // never reach the durable turn-complete persist below.
    const alreadyRecorded = entry.answers
        >= reconciled.checkpoint.history.answerCount
      && entry.answerHashes.at(-1) === digest(text)
      && entry.answersAtDispatch
        !== reconciled.checkpoint.history.answerCount - 1
    // H78-7: an already-recorded landing keeps its exact count
    // and hash; complete() must not count/hash it again.
    entry.answers = alreadyRecorded
      ? reconciled.checkpoint.history.answerCount
      : Math.max(0, reconciled.checkpoint.history.answerCount - 1)
    const assessed = this.assessLandedAnswer(entry, text, toolPolicy)
    const { toolCall, guardDecision, guardEscalations } = assessed
    const assistantMessage = toolCall ? hostAssistantMessage(toolCall)
      : { role: "assistant", content: text }
    if (assessed.refusal) {
      const code = assessed.refusal.code
      entry.answers = Math.max(entry.answers,
        reconciled.checkpoint.history.answerCount)
      if (!alreadyRecorded) appendAnswerHash(entry, digest(text))
      entry.submitted = false
      entry.resumeDraft = false
      entry.awaitingToolCallId = null
      entry.awaitingToolCallName = null
      entry.repairExhaustedKeys = [...keys]
      entry.repairExhaustedCode = code
      pool.clearUncertain(keys, entry.agent, entry.model, entry)
      throw this.landedRefusalError(assessed.refusal, "landed-turn")
    }
    pool.complete(entry, keys, text, assistantMessage,
      { alreadyRecorded })
    entry.awaitingToolCallName = toolCall ? toolCall.function.name : null
    entry.submitted = false
    entry.resumeDraft = false
    entry.repairExhaustedKeys = null
    entry.repairExhaustedCode = null
    this.emitCheckpoint(toolCall ? "tool-call-boundary" : "turn-complete", entry, {
      checkpointId: reconciled.checkpoint.checkpointId, phase: "completed", resumable: true,
      awaitingToolCallId: toolCall?.id ?? null,
      awaitingToolCallName: toolCall?.function.name ?? null
    })
    return { text, toolCall, assistantMessage,
      guardDecision: codedGuardDecision(guardDecision),
      guardEscalations: codedGuardEscalations(
        guardDecision, guardEscalations) }
  }
  // Checkpoint observer snapshot at boundaries and pause/resume
  // points. Persistence happens in the flow before this is emitted
  // for durable turns; the snapshot carries identity + hashes only.
  emitCheckpoint(event, entry, extra = {}) {
    const snapshot = {
      event, site: this.site.id, at: new Date().toISOString(),
      conversationId: entry?.id ?? null, model: entry?.model ?? null,
      checkpointId: extra.checkpointId ?? entry?.checkpointId ?? null,
      answers: entry?.answers ?? 0,
      answerHashes: [...(entry?.answerHashes ?? [])],
      awaitingToolCallId: extra.awaitingToolCallId ?? entry?.awaitingToolCallId ?? null,
      awaitingToolCallName: extra.awaitingToolCallName ?? entry?.awaitingToolCallName ?? null,
      phase: extra.phase ?? null, resumable: extra.resumable ?? null,
      // Hash-only guard snapshot, spill totals and compaction
      // pressure ride the checkpoint snapshot; never locators,
      // summary text, prompts or transcripts.
      ...(entry?.guardState ? { guard: (() => {
        try { return snapshotGuardState(entry.guardState) }
        catch { return { invalid: true, code: "BROWSER_AGENT_GUARD_INVALID_INPUT" } }
      })() } : {}),
      ...((extra.spill ?? entry?.lastSpillDelivery)
        ? { spill: { totalBytes: (extra.spill ?? entry.lastSpillDelivery).totalBytes,
            sha256: (extra.spill ?? entry.lastSpillDelivery).sha256 } } : {}),
      ...(extra.compaction ? { compaction: extra.compaction } : {})
    }
    try { this.stallHooks?.onCheckpoint?.(snapshot) }
    catch (error) { this.lastCheckpointError = String(error?.message || error).slice(0, 200) }
    return snapshot
  }
  notifyPause(active, entry, phase, payload = {}) {
    const event = {
      site: this.site.id, conversationId: entry?.id ?? null, phase,
      checkpointId: payload.checkpointId ?? entry?.checkpointId ?? null,
      ...(payload.action ? { action: payload.action } : {}),
      ...(payload.code ? { code: payload.code } : {}),
      ...(payload.message ? { message: payload.message } : {}),
      at: new Date().toISOString()
    }
    try { (active ? this.stallHooks?.onPause : this.stallHooks?.onResume)?.(event) }
    catch (error) { this.lastCheckpointError = String(error?.message || error).slice(0, 200) }
    if (active) this.emitCheckpoint("paused", entry, {
      phase, resumable: true, checkpointId: event.checkpointId
    })
  }
  // The one explicit-switch path: applyOwnerChoice over the durable
  // checkpoint. Never silent, never automatic, an uncertain turn is
  // never carried to another site, and the target must already be
  // connected and preflight-ok. The legacy snapshot descriptor is
  // retired; switching requires the durable checkpoint.
  async siteSwitchHandoff({
    toSiteId, toModelId, checkpoint, userConfirmed = false, decision = null,
    targetProfileId, targetConnected = false, targetPreflight = null,
    handoffSummary = null
  } = {}) {
    const target = siteById(toSiteId)
    const effectiveDecision = decision
      ?? (userConfirmed ? { action: "switch", explicit: true } : null)
    if (!effectiveDecision || effectiveDecision.explicit !== true
      || effectiveDecision.action !== "switch")
      throw stallError("BROWSER_SWITCH_NOT_EXPLICIT", {
        checkpointId: checkpoint?.checkpointId ?? null
      })
    if (!checkpoint?.checkpointId || !checkpoint?.siteId)
      throw stallError("BROWSER_SWITCH_TARGET_NOT_READY", {
        detail: "a durable checkpoint is required to switch sites mid-task; nothing was substituted"
      })
    if (checkpoint.phase === "dispatched-uncertain"
      || checkpoint.stall?.dispatchState === "uncertain")
      throw this.tagStall(new Error(
        "BROWSER_TURN_UNCERTAIN: an uncertain turn must reconcile on its original site before any switch"),
        checkpoint)
    return applyOwnerChoice({
      store: this.store(), checkpoint, decision: effectiveDecision,
      target: {
        siteId: target.id, modelId: toModelId, profileId: targetProfileId,
        connected: targetConnected, preflight: targetPreflight
      },
      handoffSummary, clock: () => this.stallNow()
    })
  }
  // One host turn with bounded tool-call repair. A malformed marker
  // answer is recorded (hash + count) and answered with a repair
  // prompt as a NEW turn on the same page/entry, at most
  // MAX_TOOL_CALL_REPAIRS times; exhaustion is terminal for that
  // exact request (F4) and throws the classified code. The recorded
  // answer is never resent or replayed, and pool.complete runs once,
  // with the final message and the original request keys.
  // ---- Agent guards (per-entry state) ----
  // Fail closed (H3): a guard exception, a malformed guard decision
  // or an unprovable deep-schema escalation is a precise coded
  // "stop" decision, never a silent null that lets the classified
  // tool call proceed to the host unguarded. Callers must refuse on
  // "stop" (and on "repair" where no repair turn is possible)
  // before any pool completion, so a cached exact retry cannot
  // resurrect a refused call. Escalation notes (coded keyword/path
  // only) ride the decision and the refusal error; they are never
  // dropped and never allow dispatch, because this runtime has no
  // host-validation channel that could prove them instead.
  guardStopDecision(entry, kind, code, reason, extra = {}) {
    const decision = {
      action: "stop", kind, reason, code,
      acceptedAsDone: false, repairPrompt: null, escalations: [], ...extra
    }
    if (entry && typeof entry === "object") entry.guardDecision = decision
    return decision
  }
  guardErrorDecision(entry, kind) {
    // The guard's own coded detail is not echoed: the precise code
    // is the contract, and unexpected exception text is untrusted.
    return this.guardStopDecision(entry, kind,
      "BROWSER_AGENT_GUARD_INVALID_INPUT", "guard-error")
  }
  guardRefusalError(decision) {
    const code = typeof decision?.code === "string" && decision.code
      ? decision.code : "BROWSER_AGENT_GUARD_INVALID_INPUT"
    const error = new Error(code)
    Object.defineProperties(error, {
      guardDecision: { value: codedGuardDecision(decision),
        configurable: true },
      guardEscalations: {
        value: codedGuardEscalations(decision, decision?.escalations),
        configurable: true
      }
    })
    return error
  }
  guardStateFor(entry) {
    if (!entry || typeof entry !== "object")
      throw new Error("BROWSER_AGENT_GUARD_INVALID_INPUT: guard state has no conversation entry")
    try {
      // Validate/sanitize an existing state on every use: a corrupt
      // state fails closed precise here, before any dispatch,
      // instead of throwing uncoded deep inside an observer.
      entry.guardState = entry.guardState
        ? snapshotGuardState(entry.guardState)
        : createAgentGuardState(entry.guardOptions ?? {})
    } catch {
      throw new Error("BROWSER_AGENT_GUARD_INVALID_INPUT: guard state is missing or malformed")
    }
    return entry.guardState
  }
  // Record the host result for the guard's pending allowed call.
  // No pending call (restart, seeded history) is not an error here:
  // correlation is proven by the pool, the guard simply has no
  // loop evidence yet. Oversized results hash to a digest token so
  // distinct results never equate in loop detection. A guard
  // exception while a call is pending is a coded stop: the caller
  // refuses the turn instead of proceeding unguarded.
  observeGuardToolResult(entry, result = {}) {
    if (!entry || typeof entry !== "object")
      return this.guardStopDecision(null, "tool-result",
        "BROWSER_AGENT_GUARD_INVALID_INPUT", "guard-error")
    try {
      const state = this.guardStateFor(entry)
      if (!state.calls.some((record) => !record.completed)) return null
      let content = typeof result.content === "string" ? result.content
        : Array.isArray(result.content)
          ? result.content.map((part) => part?.text ?? "").join("\n")
          : String(result.content ?? "")
      if (content.length > 900_000)
        content = `sha256:${createHash("sha256").update(content).digest("hex")}`
      const observed = observeToolResult(state, {
        content, isError: result.is_error === true || result.isError === true
          || result.status === "error"
      })
      const decision = observed?.decision
      if (!decision || !["accept", "warn"].includes(decision.action)
        || !observed.state || typeof observed.state !== "object")
        return this.guardErrorDecision(entry, "tool-result")
      if (Array.isArray(decision.escalations) && decision.escalations.length)
        return this.guardStopDecision(entry, "tool-result",
          "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", "schema-escalated",
          { escalations: decision.escalations })
      entry.guardState = observed.state
      entry.guardDecision = decision
      return decision
    } catch { return this.guardErrorDecision(entry, "tool-result") }
  }
  observeGuardAnswer(entry, text, toolPolicy, classified) {
    const kind = classified?.kind === "tool-call" ? "tool-call" : "text"
    if (!entry || typeof entry !== "object")
      return this.guardStopDecision(null, kind,
        "BROWSER_AGENT_GUARD_INVALID_INPUT", "guard-error")
    if (!toolPolicy?.enabled)
      // No tools offered: prose guard is off by design for text,
      // but a tool call without an enabled policy is inconsistent
      // and must never dispatch.
      return kind === "tool-call"
        ? this.guardStopDecision(entry, kind,
            "BROWSER_AGENT_GUARD_INVALID_INPUT", "guard-error")
        : null
    try {
      const state = this.guardStateFor(entry)
      let observed
      if (kind === "tool-call") {
        const name = classified.toolCall.function.name
        const definition = Array.isArray(toolPolicy.tools)
          ? toolPolicy.tools.find((tool) => tool?.function?.name === name) ?? null
          : null
        // No definition means the schema cannot be proven at all:
        // refuse precise instead of skipping deep validation.
        if (!definition)
          return this.guardStopDecision(entry, kind,
            "BROWSER_AGENT_GUARD_INVALID_INPUT", "tool-definition-missing",
            { toolName: typeof name === "string" ? name : null })
        observed = observeToolCall(state, {
          name, arguments: classified.toolCall.function.arguments
        }, { policy: toolPolicy, definition, omitRepairFormatBlock: true })
      } else {
        observed = observeAnswer(state, text, { policy: toolPolicy, omitRepairFormatBlock: true })
      }
      const decision = observed?.decision
      const actions = kind === "tool-call"
        ? ["allow", "repair", "stop"] : ["accept", "repair", "stop"]
      if (!decision || !actions.includes(decision.action)
        || !observed.state || typeof observed.state !== "object")
        return this.guardErrorDecision(entry, kind)
      const escalations = Array.isArray(decision.escalations)
        ? decision.escalations : []
      if (escalations.length && ["allow", "accept"].includes(decision.action)) {
        // Unprovable schema: refusal with the coded notes, and the
        // observed state (which records the call as pending) is
        // NOT adopted, because the call was never dispatched.
        return this.guardStopDecision(entry, kind,
          "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", "schema-escalated", {
            toolName: decision.toolName ?? null,
            hash: decision.hash ?? null, escalations
          })
      }
      entry.guardState = observed.state
      entry.guardDecision = decision
      return decision
    } catch { return this.guardErrorDecision(entry, kind) }
  }
  // One host turn with bounded tool-call repair, agent guards and
  // chunked tool-result delivery. A malformed marker / guard repair
  // answer is recorded (hash + count) and answered with a repair
  // prompt as a NEW turn on the same page/entry; exhaustion is
  // terminal for that exact request (F4). Chunk acknowledgements
  // are internal turns: exact ack advances, a missing-parts report
  // resends only the named parts with fresh nonces (bounded
  // rounds), a completed deliveryId is deduped and never
  // redelivered. Nothing uncertain is ever resent.
  async completeToolTurn(args) {
    const { entry, toolPolicy } = args ?? {}
    // Monitor ground truth for this host turn: repair breakdown,
    // sends and the last internal stage, read from the live state
    // machine or the snapshot terminal()/success preserved before
    // clearing it. A stale snapshot from a previous turn is dropped
    // first so it can never be attributed to this one.
    if (entry && typeof entry === "object") entry.lastToolLoop = null
    const loopSnapshot = () => {
      const state = entry?.toolTurnState ?? entry?.lastToolLoop ?? null
      if (!state) return null
      const stage = state.pending?.kind ?? state.lastKind ?? state.stage ?? "host"
      return {
        stage: ["host", "marker-repair", "guard-repair", "ack-repair",
          "chunk-part", "chunk-final", "chunk-completion"].includes(stage)
          ? stage : "unknown",
        sends: state.sends ?? 0,
        markerRepairs: state.markerRepairs ?? 0,
        guardRepairs: state.guardRepairs ?? 0,
        ackRepairs: state.ackRepairs ?? 0
      }
    }
    const loopCounts = () => {
      const snap = loopSnapshot()
      return snap ? { sends: snap.sends,
        dispatchCount: snap.sends,
        repairCount: snap.markerRepairs + snap.guardRepairs + snap.ackRepairs,
        markerRepairs: snap.markerRepairs,
        guardRepairs: snap.guardRepairs,
        ackRepairs: snap.ackRepairs } : {}
    }
    const loopDetail = (outcome) => {
      const snap = loopSnapshot()
      return snap ? { toolLoop: { stage: snap.stage, outcome } } : {}
    }
    return this.bugOperation({ operation: "tool-loop", stage: "tool-turn",
      model: this.bugModel(entry?.model),
      counts: { tools: Array.isArray(toolPolicy?.tools) ? toolPolicy.tools.length : 0 },
      retry: { dispatched: entry?.submitted === true ? true : null } },
    () => this.#completeToolTurnInner(args),
    { resultStage: (result) => result?.toolCall ? "tool-call" : "tool-final",
      resultCounts: (result) => ({ ...loopCounts(),
        dispatchCount: result?.dispatchCount ?? 0,
        repairCount: entry?.lastRepairCount ?? 0 }),
      resultDetail: () => loopDetail("succeeded"),
      errorCounts: () => loopCounts(),
      errorDetail: (error) => loopDetail(
        String(error?.message || "").startsWith("BROWSER_TURN_UNCERTAIN")
          ? "uncertain" : "failed") })
  }
  async #completeToolTurnInner({ page, pool, entry, keys, prompt, toolPolicy, sendOptions,
    checkpointContext = null, toolResultDelivery: delivery = null,
    toolResultContent = null, instructions = "" }) {
    this.guardStateFor(entry)
    const turnDeadline = sendOptions?.deadline ?? createHostTurnDeadline({
      timeoutMs: sendOptions?.timeoutMs || this.options.timeoutMs || 120_000,
      turnTimeoutMs: sendOptions?.turnTimeoutMs ?? this.options.turnTimeoutMs ?? null,
      captchaWaitMs: sendOptions?.captchaWaitMs
        || this.options.captchaWaitMs || CAPTCHA_WAIT_MS
    })
    if (delivery?.kind === "spill" && delivery.spill)
      entry.lastSpillDelivery = delivery.spill
    // Resumable state machine (R3/R4): queue, counters, chunk and
    // the pending item persist on the entry (memory-only) for this
    // exact host turn. A challenge/not-dispatched resume re-enters
    // here and continues the pending internal item — the original
    // host prompt is never resent after internal progress. A landed
    // internal answer stashed by reconciliation is processed as
    // the pending item's answer with no dispatch. An uncertain
    // pending item with no landed evidence refuses, never resends.
    let state = entry.toolTurnState
    if (state && !sameKeys(state.keys, keys)) {
      if (state.pending && entry.submitted && !state.landedText)
        throw new Error("BROWSER_TURN_UNCERTAIN")
      // A new deliberate host turn abandons a provably
      // undispatched internal queue; chunk ack state survives in
      // entry.chunkDeliveries for dedupe.
      state = entry.toolTurnState = null
    }
    let chunk = state?.chunk ?? null
    const completionPrompt = () => [
      `Delivery ${chunk.manifest.deliveryId} is now complete: parts 1 to ${chunk.manifest.partCount}, ` +
      `${chunk.manifest.totalBytes} total bytes, complete-result SHA-256 ${chunk.manifest.sha256}. ` +
      "Verify the reassembly from the parts you received, then continue the same task: " +
      "request exactly ONE tool using the required marker format and wait for its result, " +
      "or give the user your final answer. Do not guess any content you did not receive."
    ].join("\n")
    const renderParts = () => {
      if (!delivery?.manifest)
        throw new Error("BROWSER_TOOL_RESULT_CHUNK_INVALID")
      if (toolResultContent === null) return delivery.prompts
      const rendered = chunkToolResult(toolResultContent, {
        toolName: delivery.toolName, callId: delivery.callId, failed: delivery.failed
      })
      if (rendered.manifest.deliveryId !== delivery.manifest.deliveryId)
        throw new Error("BROWSER_TOOL_RESULT_CHUNK_INVALID")
      return rendered.prompts
    }
    if (!state) {
      const queue = []
      if (delivery?.kind === "chunked") {
        entry.chunkDeliveries ??= new Map()
        const existing = entry.chunkDeliveries.get(delivery.manifest.deliveryId)
        if (existing?.completed)
          throw new Error("BROWSER_TOOL_RESULT_CHUNK_DUPLICATE: that delivery already completed and will not be redelivered")
        chunk = existing ?? {
          manifest: delivery.manifest, acked: new Set(), resendRounds: 0, completed: false
        }
        entry.chunkDeliveries.set(delivery.manifest.deliveryId, chunk)
        while (entry.chunkDeliveries.size > 32) {
          const oldest = [...entry.chunkDeliveries.entries()]
            .find(([, candidate]) => candidate.completed && candidate !== chunk)
          if (!oldest) break
          entry.chunkDeliveries.delete(oldest[0])
        }
        const prompts = renderParts()
        for (let part = 1; part <= chunk.manifest.partCount; part++)
          if (!chunk.acked.has(part))
            queue.push({ part, prompt: prompts[part - 1],
              final: part === chunk.manifest.partCount,
              kind: part === chunk.manifest.partCount ? "chunk-final" : "chunk-part" })
        if (!queue.length)
          queue.push({ part: null, prompt: completionPrompt(), final: true, kind: "chunk-completion" })
      } else {
        queue.push({ part: null, prompt, final: true, kind: "host" })
      }
      state = entry.toolTurnState = {
        keys: [...keys], queue, chunk, sends: 0,
        markerRepairs: 0, guardRepairs: 0, ackRepairs: 0,
        pending: null, pendingPrompt: null,
        landedText: null, landedRecorded: false, instructions
      }
    } else if (instructions && !state.instructions) {
      state.instructions = instructions
    }
    const queue = state.queue
    chunk = state.chunk
    // H78-7: capture the landed-recorded proof at loop top. The
    // old recordAnswer compared against state.landedText after
    // the loop had already cleared it, so a resumed landed answer
    // was counted and hashed a second time on every path.
    let landedAlreadyRecorded = false
    const recordAnswer = (text) => {
      if (!landedAlreadyRecorded) {
        appendAnswerHash(entry, digest(text))
        entry.answers++
      }
      landedAlreadyRecorded = false
      state.landedRecorded = false
      entry.submitted = false
      entry.resumeDraft = false
    }
    // Stamp the queued internal item at the repair boundary too:
    // a crash before the pre-dispatch boundary still leaves the
    // repair kind/counts durable, never a bare host-looking ready.
    const stampFor = (nextItem, prompt) => this.internalPhaseStamp(
      state, nextItem, prompt, state.sends + 1)
    const recordRepairBoundary = async (event, internalPhase = undefined) => {
      if (checkpointContext) {
        // The landed answer that queued this repair was observed
        // in this process, which is what may clear reconciliation
        // proof — never a dispatched-uncertain record. A boundary
        // failure is surfaced exactly (code/innerStage/nextStep
        // preserved) and fails closed before the repair dispatch:
        // dispatching the repair without its durable stamp would
        // let a restart launder it into a host turn or a resend.
        try {
          await this.recordCheckpointBoundary(
            checkpointContext.profile, checkpointContext.identity, entry, keys,
            { phase: "ready", event, preservePendingToolCall: true,
              internalPhase, outcomeObserved: true })
        } catch (error) {
          this.lastCheckpointError =
            String(error?.message || error).slice(0, 200)
          if (error instanceof Error && Object.isExtensible(error))
            Object.defineProperties(error, {
              ...(error.resumable === undefined
                ? { resumable: { value: true, configurable: true } } : {}),
              automaticRetry: { value: false, configurable: true },
              // Prior sends in this turn already reached the
              // website; never stamp this failure not-dispatched.
              ...(state.sends > 0 ? {
                notDispatched: { value: false, configurable: true },
                dispatchAttempted: { value: true, configurable: true },
                dispatchCount: { value: state.sends, configurable: true }
              } : {}),
              ...(error.nextStep || state.sends === 0 ? {}
                : { nextStep: { value: PRIOR_DISPATCH_NEXT_STEP,
                    configurable: true } })
            })
          throw error
        }
      } else this.emitCheckpoint(event, entry, { phase: "repair" })
    }
    // K28-1: retain the queued repair/resend item as the pending
    // item BEFORE its durable repair-boundary write. The old order
    // (boundary first, queue.unshift after) dropped the item when
    // the write failed: pending was already cleared and the repair
    // was in no queue, so a resume dispatched the NEXT queued item
    // (chunk part 2 with part 1 never acked) or terminally failed.
    // As pending with entry.submitted false, every resume path
    // (claim, checkpoint guard, loop re-entry) already recognizes
    // it and re-queues it at the head; the pre-dispatch internal
    // boundary re-stamps it durably and still fails closed before
    // dispatch if the write keeps failing. On boundary success
    // the loop top re-queues pending exactly as a resume would.
    const queueRepairBoundary = async (event, item, stampPrompt) => {
      if (queue[0] === item) queue.shift()
      state.pending = item
      state.pendingPrompt = item.prompt
        + (item.final && !item.instructionsIncluded
          ? state.instructions : "")
      await recordRepairBoundary(event, stampFor(item, stampPrompt))
    }
    // Durable internal-turn boundary before each internal dispatch
    // (R3): checkpoint history (answer count/hashes, host keys)
    // reflects every internal answer recorded so far, so restart
    // reconciliation counts from the true tab state. The pending
    // tool call proof is preserved. A persistence failure fails
    // closed before dispatch; the pending item stays resumable.
    const recordInternalBoundary = async (item, prompt) => {
      if (!checkpointContext) return
      try {
        let checkpoint = await this.lookupCheckpoint(
          checkpointContext.profile, checkpointContext.identity)
        if (checkpoint?.phase === "completed")
          checkpoint = await this.ensureCheckpoint(
            checkpointContext.profile, checkpointContext.identity,
            entry, keys, checkpointContext.messages ?? [])
        if (!checkpoint)
          throw new Error("BROWSER_TURN_UNCERTAIN: the durable checkpoint vanished before an internal dispatch; nothing was sent uncheckpointed")
        if (checkpoint.phase === "dispatched-uncertain")
          throw new Error("BROWSER_TURN_UNCERTAIN")
        // A reconciliation-bound checkpoint may only normalize when
        // the landed answer is already recorded in the entry beyond
        // the checkpoint's answer count (chunk ack after a challenge
        // pause); otherwise the previous outcome is still unrecorded
        // and this internal dispatch could be a resend.
        if (requiresReconciliation(checkpoint)
          && checkpoint.history.answerCount >= entry.answers
          && !(checkpoint.phase === "paused-challenge"
            && checkpoint.stall?.dispatchState === "not-dispatched"))
          throw new Error("BROWSER_TURN_UNCERTAIN")
        // The previous internal answer is recorded in entry/history
        // by the time the next internal item dispatches (chunk ack,
        // repair), so a paused/preflight/failed phase left by a
        // challenge during that generation normalizes to ready with
        // its stall cleared in the same boundary write. Keeping the
        // paused phase (and clearing its stall) would leave a
        // checkpoint that neither gates reconciliation nor stamps
        // dispatch-pending for this send.
        const boundaryPhase = ["ready", "awaiting-tool-result", "dispatch-pending"]
          .includes(checkpoint.phase) ? checkpoint.phase : "ready"
        await this.recordCheckpointBoundary(
          checkpointContext.profile, checkpointContext.identity, entry, keys,
          { phase: boundaryPhase,
            event: "internal-turn-dispatch", preservePendingToolCall: true,
            internalPhase: stampFor(item, prompt),
            // The pre-guard above proved the landed outcome (or a
            // provably undispatched pause); CAS on that exact
            // version so a concurrent uncertain record between the
            // guard and this write conflicts instead of clearing.
            outcomeObserved: true, expectedSequence: checkpoint.sequence })
      } catch (error) {
        // Z1: this boundary runs before an internal send; when a
        // prior send already landed (state.sends > 0 here, since a
        // repair/chunk item exists only after a landed answer),
        // stamping notDispatched would launder the whole turn to
        // "never sent" and invite a duplicate resend. Stamp the
        // prior-dispatch truth instead, preserving innerStage.
        if (state.sends > 0) {
          // Preserve an exact checkpoint nextStep (CAS/boundary
          // refusal) over the generic prior-dispatch guidance.
          const exactNextStep = error?.nextStep
          stampPriorDispatchTruth(error, state.sends)
          if (exactNextStep && error instanceof Error
            && Object.isExtensible(error))
            Object.defineProperty(error, "nextStep",
              { value: exactNextStep, configurable: true })
          if (error instanceof Error && Object.isExtensible(error)
            && error.resumable === undefined)
            Object.defineProperties(error, {
              resumable: { value: true, configurable: true }
            })
        } else if (error instanceof Error && Object.isExtensible(error)
          && error.notDispatched === undefined)
          Object.defineProperties(error, {
            notDispatched: { value: true, configurable: true },
            resumable: { value: true, configurable: true }
          })
        throw error
      }
    }
    const terminal = (code, guardDecision = null) => {
      entry.lastRepairCount = (state?.markerRepairs ?? 0)
        + (state?.guardRepairs ?? 0) + (state?.ackRepairs ?? 0)
      // Preserve the loop ground truth before clearing the state
      // machine: the monitor terminal (and bugContext) must name
      // the repair breakdown/stage that actually happened.
      entry.lastToolLoop = { sends: state.sends,
        markerRepairs: state.markerRepairs, guardRepairs: state.guardRepairs,
        ackRepairs: state.ackRepairs, stage: state.lastKind ?? "host" }
      entry.toolTurnState = null
      entry.repairExhaustedKeys = [...keys]
      entry.repairExhaustedCode = code
      this.emitCheckpoint("tool-call-repair-exhausted", entry, {
        phase: "repair-exhausted", resumable: true
      })
      const error = guardDecision
        ? this.guardRefusalError({ ...guardDecision, code })
        : new Error(code)
      Object.defineProperties(error, {
        repairExhausted: { value: true, configurable: true },
        resumable: { value: true, configurable: true },
        // Repair exhaustion is reached only after landed website
        // answers, so the sends that produced them are dispatched
        // turns; stamp the count before the state machine is
        // cleared, or every downstream face reads dispatched:false
        // for a turn the site already received several times.
        dispatchAttempted: { value: state.sends > 0, configurable: true },
        dispatchCount: { value: state.sends, configurable: true },
        ...(state.sends > 0
          ? { automaticRetry: { value: false, configurable: true } } : {})
      })
      return error
    }
    const partCount = chunk?.manifest.partCount ?? 1
    const maxSends = partCount * (1 + MAX_CHUNK_RESEND_ROUNDS) + 8
    // One shared repair budget for this host turn: marker, guard and
    // ack repairs together may dispatch at most MAX_TOOL_CALL_REPAIRS
    // (2) repair turns, never 2+2+2 (or a separate guard allowance).
    const repairsUsed = () =>
      state.markerRepairs + state.guardRepairs + state.ackRepairs
    for (;;) {
      let item, text
      landedAlreadyRecorded = false
      if (state.landedText !== null && state.pending) {
        item = state.pending
        text = state.landedText
        landedAlreadyRecorded = state.landedRecorded === true
        state.landedText = null
        entry.currentPrompt = state.pendingPrompt
      } else {
        if (state.pending) {
          // Re-entry with a pending item and no landed evidence:
          // submitted means uncertain (never resend); unsubmitted
          // means provably not dispatched, so the same item — not
          // the original host prompt — dispatches once (R4).
          if (entry.submitted) throw new Error("BROWSER_TURN_UNCERTAIN")
          queue.unshift(state.pending)
          if (state.pending.counted && state.sends > 0) state.sends--
          state.pending.counted = false
          state.pending = null
          state.pendingPrompt = null
        }
        if (!queue.length) throw terminal("BROWSER_TOOL_RESULT_ACK_INVALID")
        item = queue.shift()
        state.pending = item
        const nextPrompt = item.prompt
          + (item.final && !item.instructionsIncluded ? state.instructions : "")
        state.pendingPrompt = nextPrompt
        // The composer may still hold the previous internal/host
        // prompt exactly; that (and this item's own prompt) is the
        // only non-empty content sendChat may replace. Foreign
        // text typed mid-loop fails closed at the fill guard.
        const priorPrompt = entry.currentPrompt
        entry.currentPrompt = nextPrompt
        if (item.kind !== "host") await recordInternalBoundary(item, nextPrompt)
        if (++state.sends > maxSends) throw terminal("BROWSER_TOOL_RESULT_ACK_INVALID")
        item.counted = true
        // Repair/chunk sends share the host-turn budget: each send
        // gets only the remaining active time, never a fresh
        // timeoutMs. Expiry before this item dispatches is precise
        // and the pending item stays resumable, never resent.
        // Z1: sends was just incremented for this item, so
        // sends > 1 proves an earlier send in this turn landed;
        // deadline expiry / a pre-dispatch failure of THIS item
        // must then read dispatched-uncertain, never notDispatched
        // for the whole turn (duplicate-resend risk).
        const priorSendLanded = state.sends > 1
        try {
        turnDeadline.assert(item.kind || "host",
          { dispatched: priorSendLanded })
        text = await this.sendTurn(page, {
          ...sendOptions, prompt: nextPrompt,
          deadline: turnDeadline,
          timeoutMs: Math.max(1, Math.min(
            sendOptions?.timeoutMs || this.options.timeoutMs || 120_000,
            turnDeadline.remainingMs())),
          expectedDrafts: [...new Set([
            ...(sendOptions.expectedDrafts ?? []), priorPrompt, nextPrompt
          ].filter((draft) => typeof draft === "string" && draft.trim()))],
          expectedAnswers: entry.answers,
          expectedAnswerHashes: [...entry.answerHashes]
        })
        } catch (error) {
          if (priorSendLanded && (error?.notDispatched === true
            || error?.hostTurnTimeout === true))
            stampPriorDispatchTruth(error, state.sends)
          throw error
        }
      }
      state.pending = null
      state.pendingPrompt = null
      state.lastKind = item.kind ?? "host"
      // Internal chunk acknowledgement turns.
      if (chunk && item.part !== null && item.part < partCount) {
        let parsed = null
        try { parsed = parseToolResultChunkAck(text, chunk.manifest) } catch {}
        recordAnswer(text)
        if (parsed?.kind === "ack" && parsed.part === item.part) {
          chunk.acked.add(item.part)
          continue
        }
        const namedMissing = parsed?.kind === "missing"
          ? parsed.parts.filter((part) => part <= item.part) : []
        if (parsed?.kind === "missing" && namedMissing.length) {
          if (++chunk.resendRounds > MAX_CHUNK_RESEND_ROUNDS)
            throw terminal("BROWSER_TOOL_RESULT_MISSING_PARTS")
          const named = namedMissing
          for (const part of named) chunk.acked.delete(part)
          let prompts
          try { prompts = renderParts() } catch { throw terminal("BROWSER_TOOL_RESULT_ACK_INVALID") } // fresh nonces, same boundaries
          const resent = named.map((part) => ({
            part, prompt: prompts[part - 1], final: false, kind: "chunk-part"
          }))
          const remaining = queue.filter((queued) => !named.includes(queued.part))
          queue.length = 0
          queue.push(...resent, ...remaining)
          await queueRepairBoundary("tool-result-chunk-resend",
            resent[0], resent[0].prompt)
          continue
        }
        if (++state.ackRepairs > MAX_TOOL_CALL_REPAIRS || repairsUsed() > MAX_TOOL_CALL_REPAIRS)
          throw terminal("BROWSER_TOOL_RESULT_ACK_INVALID")
        const ackRepairItem = {
          part: item.part, final: false, kind: "ack-repair",
          prompt: "Your previous reply was not the exact acknowledgement line. " +
            "The tool result delivery is not complete yet. Reply with exactly this one line and nothing else:\n" +
            toolResultChunkAckLine(chunk.manifest, item.part)
        }
        await queueRepairBoundary("tool-result-chunk-ack-repair",
          ackRepairItem, ackRepairItem.prompt)
        continue
      }
      if (chunk && !chunk.completed) {
        let parsed = null
        try { parsed = parseToolResultChunkAck(text, chunk.manifest) } catch {}
        if (parsed?.kind === "missing") {
          recordAnswer(text)
          if (++chunk.resendRounds > MAX_CHUNK_RESEND_ROUNDS)
            throw terminal("BROWSER_TOOL_RESULT_MISSING_PARTS")
          let prompts
          try { prompts = renderParts() } catch { throw terminal("BROWSER_TOOL_RESULT_ACK_INVALID") }
          const resent = parsed.parts.map((part) => part < partCount
            ? { part, prompt: prompts[part - 1], final: false, kind: "chunk-part" }
            : { part, prompt: prompts[part - 1], final: true, kind: "chunk-final" })
          queue.length = 0
          queue.push(...resent)
          if (!parsed.parts.includes(partCount))
            queue.push({ part: null, prompt: completionPrompt(), final: true, kind: "chunk-completion" })
          await queueRepairBoundary("tool-result-chunk-resend",
            resent[0],
            resent[0].prompt + (resent[0].final ? state.instructions : ""))
          continue
        }
        if (parsed?.kind === "ack") {
          // An ack line on the final part/completion is internal,
          // never the host final (R3): record it, mark the final
          // part acked, and ask for the actual continuation.
          recordAnswer(text)
          chunk.acked.add(partCount)
          if (++state.ackRepairs > MAX_TOOL_CALL_REPAIRS || repairsUsed() > MAX_TOOL_CALL_REPAIRS)
            throw terminal("BROWSER_TOOL_RESULT_ACK_INVALID")
          const completionItem = { part: null, prompt: completionPrompt(), final: true, kind: "chunk-completion" }
          await queueRepairBoundary("tool-result-chunk-ack-repair",
            completionItem, completionItem.prompt + state.instructions)
          continue
        }
        chunk.completed = true
        chunk.acked.add(partCount)
      }
      const classified = classifySiteToolResponse(text, toolPolicy)
      if (classified.kind === "repair" && repairsUsed() < MAX_TOOL_CALL_REPAIRS) {
        recordAnswer(text)
        state.markerRepairs++
        const markerItem = {
          part: null, final: true, kind: "marker-repair",
          instructionsIncluded: true,
          // Guidance only here; toolInstructionsFor appends the
          // tools/format/schema block exactly once.
          prompt: toolCallRepairPrompt(classified, toolPolicy, repairsUsed(),
              { omitFormatBlock: true })
            + "\n" + this.toolInstructionsFor(entry, toolPolicy, { repair: classified })
        }
        await queueRepairBoundary("tool-call-repair",
          markerItem, markerItem.prompt)
        continue
      }
      if (classified.kind === "repair") {
        recordAnswer(text)
        throw terminal(classified.code)
      }
      const guardDecision = this.observeGuardAnswer(entry, text, toolPolicy, classified)
      if (guardDecision?.action === "repair" && guardDecision.repairPrompt) {
        recordAnswer(text)
        if (++state.guardRepairs > MAX_TOOL_CALL_REPAIRS
          || repairsUsed() > MAX_TOOL_CALL_REPAIRS)
          throw terminal(guardDecision.code || "BROWSER_AGENT_GUARD_INVALID_INPUT",
            guardDecision)
        const guardItem = {
          part: null, final: true, kind: "guard-repair",
          instructionsIncluded: true,
          // Guard guidance only (omitRepairFormatBlock in
          // observeGuardAnswer); instructions append format once.
          // The guard decision is the repair classification: an
          // arguments-invalid guard repair resends the one relevant
          // schema with the reminder, exactly like a marker repair.
          prompt: guardDecision.repairPrompt
            + "\n" + this.toolInstructionsFor(entry, toolPolicy,
              { repair: guardDecision })
        }
        await queueRepairBoundary("agent-guard-repair",
          guardItem, guardItem.prompt)
        continue
      }
      // Stop, a repair with no prompt, escalations on an allow, or
      // any unexpected/missing decision refuse precise here: the
      // only fall-through to the host is an explicit guard allow
      // (tool call) or accept (text) with no escalations.
      const guardEscalations = Array.isArray(guardDecision?.escalations)
        ? guardDecision.escalations : []
      const guardRefused = guardDecision?.action === "stop"
        || guardDecision?.action === "repair"
        || guardEscalations.length > 0
        || (classified.kind === "tool-call"
          ? guardDecision?.action !== "allow"
          : !!toolPolicy?.enabled && guardDecision?.action !== "accept")
      if (guardRefused) {
        recordAnswer(text)
        // C32-10: the landed answer is observed, so the uncertain
        // guard clears and the boundary records; otherwise a
        // keyless retry loops on TURN_UNCERTAIN forever. Terminal
        // repairExhaustedKeys still refuse the exact retry.
        pool.clearUncertain(keys, entry.agent, entry.model, entry)
        if (checkpointContext)
          await this.recordCheckpointBoundary(
            checkpointContext.profile, checkpointContext.identity,
            entry, keys, { phase: "ready", event: "agent-guard-refused",
              outcomeObserved: true }).catch((error) => {
              this.lastCheckpointError =
                String(error?.message || error).slice(0, 200)
            })
        const code = guardEscalations.length
            && ["allow", "accept"].includes(guardDecision?.action)
          ? "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED"
          : guardDecision?.code || "BROWSER_AGENT_GUARD_INVALID_INPUT"
        throw terminal(code, guardDecision)
      }
      const toolCall = classified.kind === "tool-call" ? classified.toolCall : null
      const assistantMessage = toolCall ? hostAssistantMessage(toolCall) : { role: "assistant", content: text }
      const sends = state.sends
      entry.lastRepairCount = (state.markerRepairs ?? 0)
        + (state.guardRepairs ?? 0) + (state.ackRepairs ?? 0)
      entry.lastToolLoop = { sends,
        markerRepairs: state.markerRepairs, guardRepairs: state.guardRepairs,
        ackRepairs: state.ackRepairs, stage: state.lastKind ?? "host" }
      entry.toolTurnState = null
      pool.complete(entry, keys, text, assistantMessage,
        { internalToolTurn: true,
          alreadyRecorded: landedAlreadyRecorded })
      landedAlreadyRecorded = false
      state.landedRecorded = false
      entry.awaitingToolCallName = toolCall ? toolCall.function.name : null
      entry.submitted = false
      entry.resumeDraft = false
      entry.repairExhaustedKeys = null
      entry.repairExhaustedCode = null
      if (checkpointContext) {
        await this.recordCheckpointBoundary(
          checkpointContext.profile, checkpointContext.identity, entry, keys, {
            pendingToolCall: toolCall
              ? { id: toolCall.id, name: toolCall.function.name, argumentsText: toolCall.function.arguments }
              : null,
            event: toolCall ? "tool-call-boundary" : "turn-complete"
          }).catch((error) => {
            this.lastCheckpointError = String(error?.message || error).slice(0, 200)
            this.emitCheckpoint(toolCall ? "tool-call-boundary" : "turn-complete", entry, {
              phase: "boundary-persist-failed", resumable: false,
              awaitingToolCallId: toolCall?.id ?? null,
              awaitingToolCallName: toolCall?.function.name ?? null
            })
            // C32-3: returning success with the old checkpoint
            // durable lets the next turn re-serve/replay from
            // stale history. Fail precise instead: the answer
            // landed (dispatch truth), the exact retry is
            // terminal, a new deliberate message continues.
            entry.repairExhaustedKeys = [...keys]
            entry.repairExhaustedCode = "BROWSER_CHECKPOINT_BOUNDARY_FAILED"
            const failure = new Error(
              "BROWSER_CHECKPOINT_BOUNDARY_FAILED: the website answer landed but its completion boundary could not be persisted, so success is not claimed and the exact turn will not be resent; send a new deliberate message to continue")
            Object.defineProperties(failure, {
              innerStage: { value: "boundary-persist-failed", configurable: true },
              repairExhausted: { value: true, configurable: true },
              resumable: { value: true, configurable: true },
              dispatchAttempted: { value: true, configurable: true },
              dispatchCount: { value: sends, configurable: true },
              automaticRetry: { value: false, configurable: true },
              nextStep: { value: "do-not-resend: check the site tab for the landed answer, then send a new deliberate message", configurable: true }
            })
            throw failure
          })
      } else {
        this.emitCheckpoint(toolCall ? "tool-call-boundary" : "turn-complete", entry, {
          awaitingToolCallId: toolCall?.id ?? null,
          awaitingToolCallName: toolCall?.function.name ?? null
        })
      }
      return { text, toolCall, assistantMessage, dispatchCount: sends,
        guardDecision: codedGuardDecision(guardDecision),
        guardEscalations: codedGuardEscalations(
          guardDecision, guardDecision?.escalations) }
    }
  }
  async sendTurn(page, options) {
    if (this.arenaCandidate) {
      // C36-4: the expected model's own identity decides its
      // section before any catalogue-scope default: bugModel with
      // no profile can only report the configured catalogueScope
      // modality, so consulting it first (and scope.modality only
      // after) dispatched Code-identity models as Text.
      const section = options?.section
        ?? this.arenaSectionForModel(options?.expectedModel)
        ?? this.bugModel(options?.expectedModel?.id, null).section
        ?? "text"
      return this.arenaCandidateDriver.sendTurn(page,
        { ...options, section })
    }
    // sendChat re-checks via assertReady, but refuse before reading
    // the page at all on an incomplete map.
    requireSiteChatMapping(this.site, this.selectors)
    return this.isDeepSeek ? sendDeepSeekChat(page, this.site, options)
      : sendChat(page, this.site, this.selectors, options)
  }
  // Live auth verification for model-test claims (H44-2): a claim
  // identity carries guest/signed-in, so the probe must prove the
  // live session actually is that state before any tier evidence
  // is minted. Previously key.auth was never read, so one session
  // could mint both a guest and a signed-in claim (and proof in
  // both states unlocks the auth-blind host faces). Only reviewed
  // readers count as proof:
  // - Arena candidate: driver snapshot signed-in shape (unique
  //   New Chat/composer/model trigger, zero login controls) or a
  //   visible login control for guest; anything else unknown.
  // - DeepSeek (login-gated, no guest chat): pageObservation
  //   "authenticated" only; a guest claim can never verify.
  // - Guest-mapped sites (Duck.ai/Gemma): pageObservation "guest"
  //   functional proof (on-site, uniquely editable composer, no
  //   login/quota gate) verifies guest only, never signed-in —
  //   no reviewed signed-in reader exists for these maps, so a
  //   signed-in claim fails closed unverified instead of minting.
  // - Every other state (unknown, login-required, no managed live
  //   tab, unreadable page) fails closed before any dispatch.
  // Returns the verified state ("guest" | "signed-in"); throws a
  // precise blocked code otherwise and records it in the monitor.
  async verifyModelTestAuth(profile, key, signal) {
    signal?.throwIfAborted()
    const wanted = key?.auth
    const refuse = async (code, verified, why, nextStep) => {
      const error = new Error(`${code}: ${why}. Next step: ${nextStep}; nothing was dispatched and no claim was minted`)
      Object.defineProperties(error, {
        innerStage: { value: "model-test-auth-verify", configurable: true },
        nextStep: { value: nextStep, configurable: true },
        authState: { value: verified ?? "unknown", configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        automaticRetry: { value: false, configurable: true }
      })
      await this.recordBug({ step: "model-test-auth-verify",
        outcome: "blocked", code, innerStage: "model-test-auth-verify",
        // Monitor closed enum: login-required records as signed-out.
        authState: verified === "login-required" ? "signed-out"
          : verified ?? "unknown", dispatchCount: 0 })
        .catch(() => {})
      throw error
    }
    if (!["guest", "signed-in"].includes(wanted))
      return refuse("MODEL_TEST_AUTH_UNVERIFIED", "unknown",
        "the model-test identity carries no explicit guest/signed-in state to verify against the live session",
        "run the model test with an explicit auth state (guest or signed-in) matching the live session")
    const page = [this.cataloguePages.get(profile),
      this.connectedPages.get(profile)]
      .find((candidate) => candidate && !candidate.isClosed()) ?? null
    if (!page)
      return refuse("MODEL_TEST_AUTH_UNVERIFIED", "unknown",
        `no live managed ${this.site.label} tab is open, so the ${wanted} state cannot be verified`,
        "connect the site or refresh models first so a managed tab is open, then run the model test again")
    let verified = "unknown"
    try {
      if (this.arenaCandidate) {
        const snap = await this.arenaCandidateDriver.snapshot(page)
        verified = snap?.newChat?.count === 1
          && snap?.composer?.count === 1
          && snap?.modelTrigger?.count === 1
          && snap?.loginCount === 0
          ? "signed-in"
          : snap?.loginCount > 0 ? "guest" : "unknown"
      } else {
        const observed = await pageObservation(page, this.site,
          this.selectors, {})
        const guestChat = SITE_SURFACES[this.site.id]?.auth?.guestChat
        verified = observed.loginState === "authenticated"
          ? "signed-in"
          : observed.loginState === "guest" && guestChat === "mapped"
            ? "guest"
            : observed.loginState === "login-required"
              ? "login-required" : "unknown"
      }
    } catch {
      if (signal?.aborted) throw signal.reason
      verified = "unknown"
    }
    signal?.throwIfAborted()
    if (verified === wanted) return verified
    if (verified === "guest" || verified === "signed-in"
      || verified === "login-required")
      return refuse("MODEL_TEST_AUTH_MISMATCH", verified,
        `the live ${this.site.label} session is verified ${verified}, not ${wanted}; a ${wanted} claim cannot be minted from this session`,
        wanted === "signed-in"
          ? "sign in manually in the site tab, then run the signed-in model test again (or run it as guest)"
          : "sign out or use a guest session, then run the guest model test again (or run it as signed-in)")
    return refuse("MODEL_TEST_AUTH_UNVERIFIED", verified,
      `the live ${this.site.label} session auth state could not be verified as ${wanted} by a reviewed reader`,
      wanted === "signed-in"
        ? "sign in manually in the site tab and refresh models, then run the signed-in model test again; signed-in is never claimed from an unverified session"
        : "open the site tab as guest with a usable composer and refresh models, then run the guest model test again")
  }
  // ---- Model-test probe adapter (model-tests.mjs probe shape) ----
  // Honest fields only: dispatch counts, cached and answer counts
  // come from the actual chatTurn result/entry; completionStable
  // is claimed only when sendChat returned a stable completion.
  // runCodingLoop is deliberately absent (precise unsupported via
  // probe.unsupported): the runtime has no disposable host
  // workspace, so L5 cannot be proven here and is never faked.
  async modelTestProbe(profile, signal) {
    // modelId -> {key, messages, conversationId, toolCall, tools,
    // identity, auth} (identity binds the session, H56-2)
    const sessions = new Map()
    // C36-2: the probe contract passes tools only on sendTurn;
    // sendToolResult carries none. The session therefore retains
    // the exact definitions (cloned, so caller mutation cannot
    // rewrite the pending turn's schemas) and re-presents them on
    // the tool-result turn — dropping them left chatTurn with a
    // tool message but no tool policy: no instructions, no guard
    // observation, and a follow-up marker read as plain text.
    const retainedTools = (tools) => {
      if (!Array.isArray(tools) || !tools.length) return null
      try { return structuredClone(tools) } catch { return tools }
    }
    const validateKey = (key) => {
      // H44-2: auth is part of the claim identity and must be
      // explicit; a key without it can never be verified against
      // the live session, so it mints nothing.
      if (!key || key.site !== this.site.id || typeof key.model !== "string"
        || !["guest", "signed-in"].includes(key.auth))
        throw new Error("MODEL_TEST_KEY_INVALID: model-test key needs site, model and explicit auth (guest or signed-in) verified against the live session; nothing was dispatched")
      return key
    }
    // Every probe method re-verifies live auth before returning
    // claimable evidence or dispatching: the session may have
    // signed in/out between tiers, and one session must never
    // mint both guest and signed-in claims.
    const verifyAuth = (key) => this.verifyModelTestAuth(profile, key, signal)
    // H56-2: a probe session is bound to the exact identity it
    // was created under, including the verified auth state. The
    // sessions map is keyed by model row only, so without this
    // binding a conversation started as guest could be continued
    // as signed-in (or the reverse, or under another mode/
    // modality/provider) after the live session changed, minting
    // a claim for an identity whose history was never proven.
    // Reuse under a different identity refuses precise, before
    // any dispatch, and leaves the bound session untouched; a
    // fresh conversation for the new identity is the next step.
    const normalizeScope = (value) => value === null || value === undefined
      ? null
      : String(value).trim().replace(/[-_]+/g, " ")
        .replace(/\s+/g, " ").toLowerCase()
    const sessionIdentity = (key, row, verifiedAuth) => JSON.stringify([
      key.site, key.model, row.id, normalizeScope(key.mode),
      normalizeScope(key.modality), key.provider ?? null, verifiedAuth])
    const verifiedAuthFor = async (key) => {
      const verified = await verifyAuth(key)
      if (verified !== key.auth) {
        const nextStep = "sign in or out manually in the site tab so the live session matches the model-test auth state, then run the model test again"
        const error = new Error(
          `MODEL_TEST_AUTH_UNVERIFIED: the live ${this.site.label} session was not verified as ${key.auth}. Next step: ${nextStep}; nothing was dispatched and no claim was minted`)
        Object.defineProperties(error, {
          innerStage: { value: "model-test-auth-verify", configurable: true },
          nextStep: { value: nextStep, configurable: true },
          authState: { value: "unknown", configurable: true },
          notDispatched: { value: true, configurable: true },
          dispatchAttempted: { value: false, configurable: true },
          automaticRetry: { value: false, configurable: true }
        })
        throw error
      }
      return verified
    }
    // H84-10: auth verified BEFORE dispatch can change during it
    // (sign-out/in, session expiry). Re-verify after the turn,
    // before the answer/session state can mint a claim: a changed
    // session invalidates the probe session identity and the
    // answer is not returned as claimable evidence. Dispatch
    // truth stays exact (the turn may have been sent; never
    // resent), unlike the pre-dispatch refusal stamps.
    const reverifyAuthAfterDispatch = async (key, session,
      dispatchCount) => {
      try { await verifiedAuthFor(key) } catch (error) {
        if (session) {
          session.identity = null
          session.toolCall = null
        }
        const code = String(error?.message || "")
          .split(":", 1)[0] || "MODEL_TEST_AUTH_UNVERIFIED"
        const failure = new Error(
          `${code}: the live session auth state changed or became unverifiable during the model-test turn, so its answer cannot mint a claim for ${key.auth}. Next step: start a fresh model-test conversation under the verified auth state and re-prove its tiers; do not resend this turn`)
        Object.defineProperties(failure, {
          innerStage: { value: "model-test-auth-reverify",
            configurable: true },
          nextStep: { value: "start a fresh model-test conversation under the verified auth state and re-prove its tiers; do not resend this turn", configurable: true },
          authState: { value: error?.authState ?? "unknown",
            configurable: true },
          notDispatched: { value: false, configurable: true },
          dispatchAttempted: { value: dispatchCount > 0,
            configurable: true },
          dispatchCount: { value: dispatchCount,
            configurable: true },
          automaticRetry: { value: false, configurable: true }
        })
        throw failure
      }
    }
    const refuseSessionIdentity = async (session, verifiedAuth) => {
      const nextStep = "start a fresh model-test conversation for this exact identity (conversation \"fresh\") and re-prove its tiers in order; the existing probe session belongs to a different verified identity and was left untouched"
      const error = new Error(
        `MODEL_TEST_SESSION_IDENTITY_MISMATCH: this probe session was created under a different verified identity (auth ${session.auth ?? "unknown"}) than the current ${verifiedAuth} identity, so its history cannot mint a claim for this identity. Next step: ${nextStep}; nothing was dispatched`)
      Object.defineProperties(error, {
        innerStage: { value: "model-test-probe-session", configurable: true },
        nextStep: { value: nextStep, configurable: true },
        authState: { value: verifiedAuth, configurable: true },
        sessionAuthState: { value: session.auth ?? "unknown", configurable: true },
        notDispatched: { value: true, configurable: true },
        dispatchAttempted: { value: false, configurable: true },
        automaticRetry: { value: false, configurable: true }
      })
      await this.recordBug({ step: "model-test-auth-verify",
        outcome: "blocked", code: "MODEL_TEST_SESSION_IDENTITY_MISMATCH",
        innerStage: "model-test-probe-session",
        authState: verifiedAuth, dispatchCount: 0 }).catch(() => {})
      throw error
    }
    const resolveKeyModel = async (key) => {
      const catalogue = await this.catalogueFor(profile, key.model, signal,
        { serialDiscovery: true })
      const row = this.resolveCatalogueModel(catalogue, key.model)
      if (!row) throw new Error("BROWSER_MODEL_UNAVAILABLE")
      const scope = row.identity ?? row.scope ?? {}
      for (const field of ["mode", "modality", "provider"]) {
        const wanted = key[field] ?? null
        const actual = scope[field] ?? null
        const normalize = (v) => v === null ? null
          : String(v).trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toLowerCase()
        if (field === "provider" ? wanted !== actual
          : normalize(wanted) !== normalize(actual))
          throw new Error("MODEL_TEST_IDENTITY_MISMATCH")
      }
      return { catalogue, row }
    }
    const turnResult = (result, session) => ({
      answerText: result.toolCall
        ? `${TOOL_CALL_OPEN}\n${JSON.stringify({
            name: result.toolCall.function.name,
            arguments: JSON.parse(result.toolCall.function.arguments)
          })}\n${TOOL_CALL_CLOSE}`
        : result.text,
      conversationId: result.conversationId,
      cached: result.cached === true,
      dispatchCount: result.dispatchCount ?? (result.cached ? 0 : 1),
      answerCountBefore: result.answerCountBefore ?? 0,
      answerCountAfter: result.answerCountAfter ?? 0,
      completionStable: result.completionStable === true,
      onlyNewTurnSent: result.onlyNewTurnSent === true
    })
    const errorResult = (error, session) => {
      const code = String(error?.message || "").split(":", 1)[0]
      const entry = session?.conversationId
        ? this.pool(profile).entries.get(session.conversationId) : null
      return {
        answerText: "",
        conversationId: session?.conversationId ?? null,
        cached: false,
        // H24-11: exact count, never binary.
        dispatchCount: Number.isInteger(error?.dispatchCount)
          ? error.dispatchCount
          : Math.max(0, (entry?.dispatches ?? 0)
            - (session?.dispatchBaseline ?? 0)),
        answerCountBefore: session?.answerCount ?? 0,
        answerCountAfter: session?.answerCount ?? 0,
        completionStable: false,
        onlyNewTurnSent: false,
        ...(error?.challengeWaiting || code === "BROWSER_CAPTCHA_REQUIRED"
          ? { challenge: true } : {}),
        errorCode: /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : "MODEL_TEST_PROBE_FAILED"
      }
    }
    return {
      unsupported: Object.freeze(["runCodingLoop"]),
      listModels: async (key) => {
        validateKey(key)
        const models = await this.models(profile, signal, { forceRefresh: true })
        // Discovery established the managed catalogue tab; bind
        // the listing to the verified live auth state before any
        // L0 claim can mint from it (H44-2).
        await verifyAuth(key)
        const meta = models.catalogue ?? null
        // H53-3: selectable/locked are evidence, not defaults.
        // Discovery stamps them only where classification proved
        // them (ui catalogue rows classified selectable, DeepSeek
        // toggle rows, enabled Arena picker rows with locked
        // unread); a row without that evidence reports null
        // (unknown/unproven) so L0 fails closed instead of minting
        // a Listed claim from fabricated true/false. A locked or
        // disabled row is proven not selectable even if a stale
        // selectable flag rides along (strongest exclusion wins,
        // as in classifyCatalogueRow).
        const boolOrNull = (value) =>
          typeof value === "boolean" ? value : null
        await verifyAuth(key)
        return {
          models: [...models.values()].map((row) => ({
            model: row?.id,
            selectable: row?.locked === true || row?.disabled === true
              ? false : boolOrNull(row?.selectable),
            locked: boolOrNull(row?.locked)
          })),
          // Completeness (incl. second-read stability and the
          // checked-identity guard in ui discovery) is proven by
          // the catalogue meta; without it nothing is claimed.
          completenessProof: meta?.complete === true,
          checkedUnchanged: meta?.complete === true,
          dispatchCount: 0
        }
      },
      selectModel: async (key) => {
        validateKey(key)
        const { row } = await resolveKeyModel(key)
        await verifyAuth(key)
        if (this.arenaCandidate || (this.isDeepSeek && row.value !== null)) {
          const pool = this.pool(profile)
          const page = await this.openConversationPage(profile, pool, signal)
          try {
            await navigateSite(page, this.site)
            if (this.arenaCandidate) {
              // C36-4: identity-first, like every other section
              // derivation; scope alone missed Code identities.
              const sectionId = this.arenaSectionForModel(row) ?? "text"
              await this.arenaCandidateDriver.freshChat(page, sectionId)
              await this.arenaCandidateDriver.selectExact(page,
                row.name, sectionId)
              await verifyAuth(key); return { selectedModel: row.id,
                identityProof: "checked-state",
                reverifiedAfterFill: false, dispatchCount: 0,
                interstitial: null }
            }
            // Prove DeepSeek toggle-mode selection on a dedicated
            // tab: select, fill, re-verify preserveCurrent.
            // Nothing is dispatched.
            await this.freshOnPage(page, signal)
            const model = { ...row, labelUnique: true }
            await this.selectOnPage(page, model, { signal })
            await page.locator('textarea[placeholder="Message DeepSeek"]')
              .filter({ visible: true }).first()
              .fill("model-test selection probe")
            await this.selectOnPage(page, model,
              { preserveCurrent: true, signal })
            await verifyAuth(key); return { selectedModel: row.id, identityProof: "toggle-state",
              reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }
          } finally { await page.close().catch(() => {}) }
        }
        if (this.selectors.modelSelect && row.value !== null) {
          // Prove selection on a dedicated tab: select, fill the
          // composer, re-verify preserveCurrent, close the tab.
          // Nothing is dispatched.
          const pool = this.pool(profile)
          const page = await this.openConversationPage(profile, pool, signal)
          try {
            await navigateSite(page, this.site)
            const model = { ...row, labelUnique: true }
            await selectModel(page, this.selectors, model, { signal })
            const composer = page.locator(this.selectors.composer)
              .filter({ visible: true }).first()
            await composer.fill("model-test selection probe").catch(async () => {
              await composer.evaluate((node, text) => {
                if (node.isContentEditable) node.innerText = text
                else { node.value = text; node.dispatchEvent(new Event("input", { bubbles: true })) }
              }, "model-test selection probe")
            })
            await selectModel(page, this.selectors, model,
              { preserveCurrent: true, signal })
            await verifyAuth(key); return { selectedModel: row.id, identityProof: "selected-option",
              reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }
          } finally { await page.close().catch(() => {}) }
        }
        if (this.selectors.modelTrigger && row.value !== null) {
          const pool = this.pool(profile)
          const page = await this.openConversationPage(profile, pool, signal)
          try {
            await navigateSite(page, this.site)
            await (this.arenaCandidate
                ? this.arenaCandidateDriver.freshChat(page,
                  arenaRouting?.targetSection ?? "text")
                : this.freshOnPage(page, signal)).catch(() => {})
            const catalogue = this.catalogueContaining(profile, row.id)
            const labelUnique = catalogue
              ? [...catalogue.values()].filter((m) => m.name === row.name).length === 1
              : false
            const model = { ...row, labelUnique }
            await selectModel(page, this.selectors, model, { signal })
            const composer = page.locator(this.selectors.composer)
              .filter({ visible: true }).first()
            await composer.fill("model-test selection probe").catch(async () => {
              await composer.evaluate((node, text) => {
                if (node.isContentEditable) node.innerText = text
                else { node.value = text; node.dispatchEvent(new Event("input", { bubbles: true })) }
              }, "model-test selection probe")
            })
            await selectModel(page, this.selectors, model,
              { preserveCurrent: true, allowAbsentTrigger: false, signal })
            await verifyAuth(key); return { selectedModel: row.id,
              identityProof: labelUnique ? "trigger-label" : "checked-state",
              reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }
          } finally { await page.close().catch(() => {}) }
        }
        throw new Error("MODEL_TEST_SELECTION_UNPROVABLE: this site map has no selectable model control to prove")
      },
      sendTurn: async ({ key, prompt, conversation, tools } = {}) => {
        validateKey(key)
        const { row } = await resolveKeyModel(key)
        const verifiedAuth = await verifiedAuthFor(key)
        const identity = sessionIdentity(key, row, verifiedAuth)
        let session = sessions.get(row.id)
        // H56-2: continuation reuses history, so it is only the
        // same conversation under the exact bound identity.
        if (conversation === "same" && session
          && session.identity !== identity)
          await refuseSessionIdentity(session, verifiedAuth)
        if (conversation !== "same" || !session) {
          if (session?.key)
            await this.closeConversation(profile, session.key, "").catch(() => {})
          session = { key: `model-test-${randomUUID()}`, messages: [],
            conversationId: null, toolCall: null, answerCount: 0,
            tools: null, identity, auth: verifiedAuth, dispatchBaseline: 0 }
          sessions.set(row.id, session)
        }
        // The latest sendTurn defines the session tool set: a
        // tool-less turn clears it so schemas never leak into a
        // plain continuation, a tool turn retains them for the
        // sendToolResult that follows (C36-2).
        session.dispatchBaseline = this.pool(profile).entries.get(session.conversationId)?.dispatches ?? 0
        session.tools = retainedTools(tools)
        const messages = [...session.messages, { role: "user", content: prompt }]
        try {
          const result = await this.chatTurn(profile, {
            model: row.id, messages,
            ...(session.tools ? { tools: session.tools,
              tool_choice: { type: "function",
                function: { name: session.tools[0].function.name } } } : {})
          }, signal, { key: session.key, agent: "" })
          await reverifyAuthAfterDispatch(key, session,
            result.dispatchCount ?? (result.cached ? 0 : 1))
          session.messages = [...messages, result.toolCall
            ? { role: "assistant", content: null, tool_calls: [result.toolCall] }
            : { role: "assistant", content: result.text }]
          session.conversationId = result.conversationId
          session.toolCall = result.toolCall ?? null
          session.answerCount = result.answerCountAfter ?? session.answerCount + 1
          return turnResult(result, session)
        } catch (error) {
          if (signal?.aborted) throw error
          return errorResult(error, session)
        }
      },
      sendToolResult: async ({ key, toolCall, result, instruction, tools } = {}) => {
        validateKey(key)
        const { row } = await resolveKeyModel(key)
        const verifiedAuth = await verifiedAuthFor(key)
        const session = sessions.get(row.id)
        // H56-2: the pending tool call belongs to the bound
        // identity; its result turn cannot mint under another.
        if (session
          && session.identity !== sessionIdentity(key, row, verifiedAuth))
          await refuseSessionIdentity(session, verifiedAuth)
        if (!session?.toolCall)
          throw new Error("MODEL_TEST_PROBE_INVALID: no pending tool call in this probe session; nothing was dispatched — run the tool-marker sendTurn first, then send its result")
        const pendingName = session.toolCall.function.name
        if (toolCall?.name !== undefined && toolCall.name !== pendingName)
          throw new Error(`MODEL_TEST_PROBE_INVALID: tool result names ${toolCall.name} but the pending probe call is ${pendingName}; nothing was dispatched — send the result for the pending call only`)
        // C36-2: explicit tools on this call win; otherwise the
        // definitions retained from sendTurn ride the result turn.
        // Neither present means the pending call cannot be
        // continued under a tool policy — refuse precise here
        // instead of dispatching a tool message with tools dropped.
        const turnTools = retainedTools(tools) ?? session.tools
        if (!turnTools)
          throw new Error("MODEL_TEST_PROBE_INVALID: no tool definitions retained for the pending probe call; nothing was dispatched — restart the probe turn with sendTurn tools so the result turn keeps its tool policy")
        session.tools = turnTools
        const messages = [...session.messages, {
          role: "tool", tool_call_id: session.toolCall.id,
          name: pendingName,
          content: typeof result === "string" ? result : JSON.stringify(result)
        }]
        try {
          const turn = await this.chatTurn(profile, {
            model: row.id, messages,
            // Auto, never the sendTurn forced choice: the model
            // must be free to answer from the result (L4 expects
            // exactly that), while a chained marker still parses
            // under the retained schemas.
            tools: turnTools, tool_choice: "auto",
            ...(instruction ? { tool_result_instruction: instruction } : {})
          }, signal, { key: session.key, agent: "" })
          await reverifyAuthAfterDispatch(key, session,
            turn.dispatchCount ?? (turn.cached ? 0 : 1))
          session.messages = [...messages, turn.toolCall
            ? { role: "assistant", content: null, tool_calls: [turn.toolCall] }
            : { role: "assistant", content: turn.text }]
          session.conversationId = turn.conversationId
          session.toolCall = turn.toolCall ?? null
          session.answerCount = turn.answerCountAfter ?? session.answerCount + 1
          return turnResult(turn, session)
        } catch (error) {
          if (signal?.aborted) throw error
          return errorResult(error, session)
        }
      }
    }
  }
  async closeConversation(profile, key, agent = "", signal) {
    // Serial lane only orders close against discovery; turns run
    // on the bounded turn lane, so a busy conversation surfaces
    // BROWSER_CONVERSATION_BUSY immediately instead of queueing
    // behind its generation. A cancelled queued close never runs.
    return this.serial(profile, () => this.closeConversationNow(profile, key, agent), signal)
  }
  async closeConversationNow(profile, key, agent = "") {
    const pool = this.pool(profile)
    const entry = pool.entries.get(key)
      ?? [...pool.entries.values()].find((item) => item.scope === `${agent}\0${key}`)
    // pool.close throws BROWSER_CONVERSATION_BUSY for a busy/
    // reservation/claim-queued conversation: surfacing that
    // immediately is the contract; never queue behind the turn
    // and then yank its tab.
    const closed = await pool.close(key, agent)
    // Explicit owner close ends the task: remove its checkpoint
    // unless it is paused/uncertain evidence that must survive.
    // Dispatch-pending is stamped before submit, so its outcome is
    // just as unrecorded as dispatched-uncertain: retain every
    // reconciliation-bound checkpoint, never delete the only proof
    // a turn may have landed. A load failure retains too (null).
    if (closed && entry?.checkpointId) {
      const checkpoint = await this.store().load(this.site.id, entry.checkpointId,
        { allowExpired: true }).catch(() => null)
      if (checkpoint && !requiresReconciliation(checkpoint)
        && !["paused-challenge", "paused-login", "paused-terms"].includes(checkpoint.phase)) {
        await this.store().remove(this.site.id, checkpoint.checkpointId).catch(() => {})
        const tracker = this.tracker(profile, { key, agent })
        if (tracker.checkpointId === checkpoint.checkpointId) {
          tracker.checkpointId = null
          tracker.lookupDone = false
        }
      }
    }
    return closed
  }
  async dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const helper of this.helpers) helper.cancel()
    // Another live instance for this site still owns the shared
    // browsers/queues: disposing this instance must not close the tab
    // its queued probes are waiting on.
    if (--this.shared.refs > 0) {
      let timer
      try {
        await Promise.race([Promise.allSettled([...this.inflight]),
          new Promise((resolve) => { timer = setTimeout(resolve, 15_000) })])
      } finally { clearTimeout(timer) } // awaited bound: ref'd, never outlives the race
      await this.flushBugRecords()
      return
    }
    clearInterval(this.shared.reaper)
    this.shared.reaper = null
    // Let in-flight operations and a pending authorization's cleanup
    // settle before closing contexts, bounded so a long chat cannot hang
    // host shutdown forever.
    const settling = Promise.allSettled([
      ...this.inflight,
      ...(this.authorization ? [this.authorization.opening.then((flow) => flow.callback())] : [])
    ])
    let settleTimer
    try {
      await Promise.race([settling,
        new Promise((resolve) => { settleTimer = setTimeout(resolve, 15_000) })])
    } finally { clearTimeout(settleTimer) } // awaited bound: ref'd, never outlives the race
    // Teardown is bounded too: a hung launch or context close must
    // not hang host shutdown forever. State is cleared regardless;
    // a still-closing browser keeps its profile lock, so a later
    // launch of that profile fails precisely instead of sharing it.
    const teardown = (async () => {
      await Promise.allSettled([...this.starting.values()])
      await Promise.allSettled([...this.pools.values()].map((pool) => pool.dispose()))
      await Promise.allSettled([...this.contexts.values()].map((context) => context.close()))
    })()
    let teardownTimer
    try {
      await Promise.race([teardown,
        new Promise((resolve) => { teardownTimer = setTimeout(resolve, 15_000) })])
    } finally { clearTimeout(teardownTimer) } // awaited bound: ref'd, never outlives the race
    // G10/Z2: queued serial waiters never dispatch after dispose;
    // shared queues/discovery/starting do not leak to a successor
    // instance of this site.
    for (const state of [...(this.shared.serialQueues?.values() ?? [])])
      for (const waiter of [...state.waiters])
        removeSerialWaiter(waiter, new Error("BROWSER_RUNTIME_CLOSED"))
    this.shared.serialQueues?.clear()
    this.shared.queues.clear()
    this.shared.queueDepths.clear()
    this.shared.discoveryInFlight.clear()
    this.shared.starting.clear()
    this.shared.startingIntents?.clear()
    this.shared.durableRefresh = null
    this.shared.durableRefreshStore = null
    this.shared.reconcileChainDepths?.clear()
    this.shared.pendingOperations = 0
    this.contexts.clear()
    this.catalogues.clear()
    this.cataloguePages.clear()
    this.pools.clear()
    this.challengeGates.clear()
    this.connectedPages.clear()
    this.closedContexts.clear()
    this.probeLanes.clear()
    this.reconcileChains.clear()
    this.stallTrackers.clear()
    this.shared.profilePacing?.clear()
    this.shared.pendingSignInProfiles.clear()
    this.shared.gateClosing.clear()
    for (const closing of this.shared.closingPromises.values())
      closing.resolve()
    this.shared.closingPromises.clear()
    this.shared.workLeases.clear()
    if (windowGate.reservations.get(this.site.id))
      windowGate.reservations.delete(this.site.id)
    for (const key of [...windowGate.lastUsed.keys()])
      if (key.startsWith(`${this.site.id}\0`)) windowGate.lastUsed.delete(key)
    // Only the owning instance releases its pending Connect flow:
    // a non-owner dispose (above, refs > 0) never clears it, and
    // this last-instance teardown clears it only when this
    // instance owns it. A late owner release is identity-guarded
    // and cannot clear a successor flow.
    if (this.shared.authorization?.owner === this)
      this.shared.authorization = null
    this.shared.lastDiscoveryError = null
    this.shared.checkpointStore = null
    this.shared.durableActivity = null
    this.shared.lastDiscoveryErrorProfile = null
    this.shared.lastDiscoveryErrorByProfile.clear()
    await this.flushBugRecords()
  }
}
