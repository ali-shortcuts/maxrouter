import { setTimeout as delay } from "node:timers/promises"
import { siteById, selectorMap, requireChatMapping, requireSiteChatMapping, missingChatControls, manualGoogleStatus, isSitePage } from "./sites.mjs"
import { navigateSite, navigationFailureCode, navigationFailureMessage, recordedNavigationFailure, clearRecordedNavigationFailure } from "./navigation.mjs"
import { probeClearanceState, waitForHumanClearance, clearanceInstructions } from "./human-clearance.mjs"
import { newProfileId, profilePath, validProfileId, removeProfile, readPreservedMappingProfile, rememberPreservedMappingProfile, forgetPreservedMappingProfile } from "./profiles.mjs"
import { assertReady, freshChat, waitForIdle, discoverModels, selectModel, sendChat, transcriptOf, assertAnswerHistory, observeAuthenticatedSession, describeSessionObservation, attachLayoutDiagnostics, attachSnifferDiagnostics, inspectTurnState, captchaError, hasVisibleChallenge, waitChallengeClear } from "./ui.mjs"
import { confirmationPage } from "./confirmation.mjs"
import { discoverDeepSeekModels, selectDeepSeekMode, freshDeepSeekChat, assertDeepSeekReady, assertDeepSeekAnswerHistory, inspectDeepSeekTurnState, sendDeepSeekChat } from "./deepseek-driver.mjs"
import { cookieMonitorCounts, createSiteCookieImporter, parseSiteCookies } from "./cookies.mjs"
import { ConversationPool, messageKeys, validConversationKey, digest, appendAnswerHash, invalidConversationError } from "./conversations.mjs"
import { normalizeToolRequest, toolCallInstructionsFor, classifySiteToolResponse, toolCallRepairPrompt, MAX_TOOL_CALL_REPAIRS, toolResultPrompt, toolResultDelivery, hostAssistantMessage, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "./tool-calls.mjs"
import { createModelIdentity, classifyModelId, legacyModelId, matchesLegacyModelId, modelScopeKey } from "./model-identity.mjs"
import { accountBudget, assessExactContinuation, planCompaction, compactionError, MAX_SUMMARY_BYTES } from "./compaction.mjs"
import { chunkToolResult, parseToolResultChunkAck, toolResultChunkAckLine } from "./tool-result-chunking.mjs"
import { createAgentGuardState, snapshotGuardState, observeAnswer, observeToolCall, observeToolResult } from "./agent-guards.mjs"
import { CheckpointStore, verifyResume, requiresReconciliation, historyHashOf, profileHashOf, internalPhaseFrom, INTERNAL_RESUME_KINDS } from "./checkpoint.mjs"
import { runPreflight, pageObservation, pacingDecision, preflightError } from "./preflight.mjs"
import { pauseForChallenge, pauseForRelogin, reconcileAfterStall, applyOwnerChoice, stallError } from "./stall.mjs"
import { routeArenaRequest } from "./arena-routing.mjs"
import { arenaExplicitSectionChoice, applyArenaSectionSwitch } from "./arena-switch-wiring.mjs"
import { createArenaProductionSwitcher, applyArenaLifecycleGate, evaluateArenaTurnLifecycle, guardArenaDispatch, arenaDispatchRefusal } from "./arena-production.mjs"
import { ArenaSectionSwitcher } from "./arena-switcher.mjs"
import { ArenaSwitchStore } from "./arena-switch-store.mjs"
import { createArenaCandidateDriver, ARENA_CANDIDATE_SECTIONS, ARENA_CANDIDATE_STATUS } from "./arena-driver.mjs"
import { createHash, randomUUID } from "node:crypto"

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
      contexts: new Map(), starting: new Map(), queues: new Map(), queueDepths: new Map(),
      cataloguePages: new Map(), catalogues: new Map(), pools: new Map(),
      discoveryInFlight: new Map(), lastDiscoveryErrorByProfile: new Map(),
      connectedPages: new Map(), closedContexts: new Set(), probeLanes: new Map(), challengeGates: new Map(), reconcileChains: new Map(), stallTrackers: new Map(), draftResumePages: new WeakMap(), pendingSignInProfiles: new Set(), gateClosing: new Map(), closingPromises: new Map(), workLeases: new Map(), authorization: undefined, bugMonitorFlows: new WeakSet(), lastDiscoveryError: null, lastDiscoveryErrorProfile: null, refs: 0, reaper: null, checkpointStore: null, durableActivity: null, durableRefresh: null, durableRefreshStore: null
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
  if (windowGate.depth >= MAX_WINDOW_GATE_QUEUE)
    return Promise.reject(new Error("BROWSER_SESSION_CAPACITY: too many site-window operations are already queued; finish or close one, then retry"))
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
  const signInPending = [...shared.pendingSignInProfiles]
    .some((pending) => pending !== exceptSignInProfile)
  // A challenge gate whose pages are all closed is stale evidence
  // from a crashed/closed window, not a live human challenge: it
  // must not block switching, eviction or idle cleanup forever.
  const challengeLive = [...(shared.challengeGates.get(profile)?.pages ?? [])]
    .some((page) => { try { return !page.isClosed() } catch { return false } })
  const durable = shared.durableActivity
  const durableFlags = durable?.byProfileHash
    ?.get(profileHashOf(siteId, profile)) ?? {}
  return {
    busy: (shared.queueDepths.get(profile) || 0) > 0
      // Maintenance queued directly on the profile queue (the
      // reaper's pool sweep) has no queue depth; it still owns the
      // window until it settles.
      || shared.queues.has(profile)
      || (shared.workLeases.get(profile) || 0) > 0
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
        ? Math.min(...stamps.map((stamp) => stamp.sequence)) : 0,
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
    this.pendingOperations = 0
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
        for (const [profile, pool] of shared.pools) {
          const previous = shared.queues.get(profile) || Promise.resolve()
          const current = previous.catch(() => {}).then(() => pool.sweep())
          shared.queues.set(profile, current)
          sweeps.push(current)
          current.then(() => { if (shared.queues.get(profile) === current) shared.queues.delete(profile) },
            () => { if (shared.queues.get(profile) === current) shared.queues.delete(profile) })
        }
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
          ? { missingControls: missingChatControls(this.selectors) } : {}) } }
    let recording
    try {
      recording = typeof this.bugMonitor === "function"
        ? this.bugMonitor(enriched)
        : recordBugEvent(enriched)
    } catch { return /* bug monitor never replaces the real outcome */ }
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
    const modality = String(scope.modality ?? this.options.catalogueScope?.modality ?? "").toLowerCase()
    const section = this.site.id !== "arena" ? null
      : modality === "text" ? "text" : modality === "code" ? "code"
      : modality === "web search" ? "search"
      : ["auto", "image", "video"].includes(modality) ? modality : null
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
  // Current Arena page for candidate validation: the connected
  // anchor / catalogue tab first, then any managed conversation tab.
  // No page is opened here; absence fails closed in the driver.
  arenaCandidatePage() {
    for (const page of [...this.connectedPages.values(),
      ...this.cataloguePages.values()])
      if (page && !page.isClosed?.()) return page
    for (const pool of this.pools.values())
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
    driver.bindProfile(profile)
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
  inspectOnPage(page) {
    return this.isDeepSeek ? inspectDeepSeekTurnState(page)
      : inspectTurnState(page, this.selectors, this.site)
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
      const enriched = record?.code === "BROWSER_MAPPING_REQUIRED"
        && !Array.isArray(record.missingControls)
        ? { ...record, missingControls: missingChatControls(this.selectors) }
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
    const { driver, sections, fixture, onEvent } = this.arenaDriverConfig
    // Fixture mode proves logic offline only: it never reads or
    // writes the durable production record (a fixture snapshot
    // must never be restored into, or pollute, production state).
    if (fixture === true || driver?.candidate === true) {
      // Candidate driver revalidates live on every page; a restored
      // untrusted switch snapshot must never brick or launder it.
      driver.bindProfile?.(profile)
      const switcher = createArenaProductionSwitcher(
        { driver, sections, fixture, onEvent })
      this.arenaSwitchersByProfile.set(profileHash, switcher)
      return switcher
    }
    if (!this.arenaSwitchStore) this.arenaSwitchStore = new ArenaSwitchStore()
    const snapshot = await this.arenaSwitchStore.load(profileHash)
    const switcher = snapshot
      ? ArenaSectionSwitcher.restore(snapshot,
          { driver, sections, fixture, onEvent })
      : createArenaProductionSwitcher({ driver, sections, fixture, onEvent })
    this.arenaSwitchersByProfile.set(profileHash, switcher)
    return switcher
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
      operation: "models", code: recorded.code, at: recorded.at,
      automaticRetry: false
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
    this.shared.lastDiscoveryError = {
      code, site: this.site.id, operation: "models",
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
  tracker(profile, identity) {
    const key = `${profile}\0${identity.agent || ""}\0${identity.key || ""}`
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
    if (error instanceof Error && Object.isExtensible(error))
      Object.defineProperties(error, {
        pacingRecorded: { value: true, configurable: true },
        automaticRetry: { value: false, configurable: true },
        ...(error.resumable === undefined
          ? { resumable: { value: true, configurable: true } } : {})
      })
    return error
  }
  // Find the durable checkpoint for this exact identity, including
  // after a host restart (new runtime, empty pool): scan the bounded
  // per-site store and match identity hashes only. Corrupt files are
  // evidence: a tracker-known corrupt checkpoint fails closed; an
  // unknown corrupt file cannot be attributed and is skipped.
  async lookupCheckpoint(profile, identity) {
    const tracker = this.tracker(profile, identity)
    const store = this.store()
    if (tracker.checkpointId) {
      try { return await store.load(this.site.id, tracker.checkpointId) }
      catch (error) {
        if (error?.checkpointCode !== "BROWSER_CHECKPOINT_NOT_FOUND") throw error
        tracker.checkpointId = null
        tracker.lookupDone = false
      }
    }
    if (tracker.lookupDone) return null
    const conversationKeyHash = digest(`conversation\0${identity.agent || ""}\0${identity.key || ""}`)
    const agentHash = digest(`agent\0${identity.agent || ""}`)
    const profileHash = digest(`profile\0${this.site.id}\0${profile}`)
    const candidates = []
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
      if (candidate.conversationKeyHash !== conversationKeyHash
        || candidate.agentHash !== agentHash
        || candidate.profileHash !== profileHash) continue
      if (listed.expired) {
        // Expiry refuses resume; it does not erase the proof a
        // turn may have landed. A reconciliation-bound checkpoint
        // fails closed precisely (the tracker keeps its ID, so
        // repeat lookups refuse the same way) instead of being
        // skipped for a fresh dispatchable checkpoint. An expired
        // clean boundary is prune-able and allows a fresh start.
        if (requiresReconciliation(candidate)) {
          tracker.checkpointId = candidate.checkpointId
          throw this.tagStall(new Error(
            "BROWSER_CHECKPOINT_EXPIRED: the checkpoint lifetime elapsed while its dispatch outcome was still unrecorded; the turn may have landed and will not be resent or replaced as fresh; start a new conversation explicitly"),
            candidate)
        }
        continue
      }
      candidates.push(candidate)
    }
    // Restart selection is lineage-aware, not latest-wins: a switch
    // parent is retired (switched) AFTER its live child is created,
    // and a superseded checkpoint is the parent of its successor,
    // so either can carry the newest updatedAt. Resurrecting one
    // bricks or replays the task. Live non-parent checkpoints win;
    // terminal state is returned only when nothing live exists, so
    // ensureCheckpoint can still name it precisely.
    const parentIds = new Set(candidates
      .map((candidate) => candidate.parentCheckpointId).filter(Boolean))
    const rank = (candidate) => [
      ["completed", "switched"].includes(candidate.phase) ? 1 : 0,
      parentIds.has(candidate.checkpointId) ? 1 : 0,
      -candidate.updatedAt, -candidate.createdAt
    ]
    candidates.sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)]
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]
      return a.checkpointId < b.checkpointId ? -1 : 1
    })
    const best = candidates[0] ?? null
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
    const challenge = (this.challengeGates.get(profile)?.pages.size ?? 0) > 0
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
          && decision.substitution !== "announced-fallback")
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
      if (internalResume && !stateMatches) {
        const verdict = this.checkpointVerdict(
          checkpoint, profile, identity, keys, messages)
        if (["exact", "expected"].includes(verdict.historyState)) refuseInternal()
      }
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
        const supersedable = identity.freshStart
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
        conversationKey: identity.key || entry?.id || "",
        agent: identity.agent || "", modelId: identity.model,
        phase: "preflight",
        messageKeys: keys.slice(0, -1), expectedMessageKeys: keys,
        answerHashes: [...(entry?.answerHashes ?? [])],
        answerCount: entry?.answers ?? 0,
        pendingToolCall: entry?.awaitingToolCallId && entry?.awaitingToolCallName
          ? { id: entry.awaitingToolCallId, name: entry.awaitingToolCallName } : null,
        parentCheckpointId: tracker.parentCheckpointId
      }
      try {
        checkpoint = await store.create(createInput)
      } catch (error) {
        if (error?.checkpointCode !== "BROWSER_CHECKPOINT_CAPACITY") throw error
        // Terminal checkpoints have no resume value; pruning them
        // (never paused/uncertain/corrupt evidence) keeps a long-lived
        // host from bricking on the per-site capacity bound.
        let pruned = 0
        for (const listed of await store.list(this.site.id)) {
          if (listed.corrupt || !listed.checkpointId) continue
          if (["completed", "switched"].includes(listed.phase)
            && !(listed.phase === "completed"
              && INTERNAL_RESUME_KINDS.includes(listed.internalKind))) {
            await store.remove(this.site.id, listed.checkpointId)
            pruned++
          }
        }
        if (!pruned) throw error
        checkpoint = await store.create(createInput)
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
    const next = await this.store().transition(this.site.id, checkpoint.checkpointId, phase, patch)
    this.tracker(profile, identity).checkpointId = next.checkpointId
    return next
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
    preservePendingToolCall = false, internalPhase = undefined
  } = {}) {
    let checkpoint = await this.lookupCheckpoint(profile, identity)
    if (!checkpoint) return null
    // Checkpoint transition table has no dispatch-pending ->
    // awaiting-tool-result edge (lane 7 module, not edited here):
    // pass through ready, which is legal from both sides.
    if (!phase && pendingToolCall && checkpoint.phase === "dispatch-pending")
      checkpoint = await this.checkpointTransition(
        profile, identity, checkpoint, "ready", { stall: null, lastErrorCode: null })
    let next
    if (phase) {
      next = await this.store().update(this.site.id, checkpoint.checkpointId, (draft) => {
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
      })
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
  async turnPreflight(page, profile, identity, signal, { expectedDrafts = [] } = {}) {
    if (this.arenaCandidate) {
      // Candidate preflight: every locator validates uniquely on
      // this page, signed-in, no Terms/challenge/quota, composer
      // empty or exactly our expected draft. Read-only.
      const driver = this.arenaCandidateDriver
      driver.bindProfile(profile)
      const section = this.bugModel(identity.model, profile).section
        ?? "text"
      try {
        const snap = await driver.snapshot(page)
        if (snap.challenge)
          return { ok: false, code: "BROWSER_CAPTCHA_REQUIRED",
            challengeWaiting: true, dispatched: false, resumable: true,
            automaticRetry: false, checks: [] }
        if (snap.loginCount > 0)
          return { ok: false, code: "BROWSER_LOGIN_REQUIRED",
            dispatched: false, resumable: true, automaticRetry: false,
            checks: [] }
        const held = snap.composer.value ?? ""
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
        catalogue: this.catalogueContaining(profile, identity.model),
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
      const error = new Error(
        `${code}: sign in manually in the open plugin browser window, then send the same turn again; the task checkpoint is preserved and resumes exactly where it stopped`)
      throw this.tagStall(error, plan.checkpoint, { loginPhase: "preflight" })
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
    const decision = pacingDecision({
      now: this.stallNow(), lastDispatchAt,
      lastStallAt: tracker.lastStallAt, consecutiveStalls: tracker.consecutiveStalls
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
      return await reconcileAfterStall({
        store: this.store(), checkpoint,
        inspect: async () => {
          const state = this.arenaCandidate
            ? await this.arenaCandidateDriver.inspectTurnState(page)
            : await this.inspectOnPage(page)
          // A landed answer is only evidence for THIS conversation
          // if the prior answer history still matches exactly: an
          // externally edited/replaced earlier answer (drift during
          // generation) must not let reconciliation accept an answer
          // produced in a changed thread. Conflict, never replay.
          if (state && entry?.answerHashes?.length
            && state.answers > expectedAnswers) {
            if (this.arenaCandidate)
              await this.arenaCandidateDriver.assertContinuation(page, {
                sectionId: this.bugModel(identity.model, profile).section
                  ?? "text",
                expectedAnswers: state.answers,
                expectedAnswerHashes: entry.answerHashes })
            else
              await this.historyOnPage(page, entry.answerHashes,
                { answerCount: expectedAnswers,
                  additional: state.answers - expectedAnswers })
          }
          return state
        },
        expectedAnswers,
        draftHash: prompt ? digest(normalize(prompt)) : null,
        clock: () => this.stallNow()
      })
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
    const count = this.shared.workLeases.get(profile) || 0
    if (count >= MAX_PROFILE_WORK_LEASES)
      throw new Error("BROWSER_SESSION_CAPACITY: too much concurrent work is already held on this account")
    this.shared.workLeases.set(profile, count + 1)
    touchWindow(this.site.id, profile)
    let released = false
    return Object.freeze({
      release: () => {
        if (released) return
        released = true
        touchWindow(this.site.id, profile)
        const remaining = (this.shared.workLeases.get(profile) || 1) - 1
        if (remaining > 0) this.shared.workLeases.set(profile, remaining)
        else this.shared.workLeases.delete(profile)
      }
    })
  }
  async context(profile, { create = false, signIn = false } = {}) {
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    // Validate before any planner action: an invalid or (without
    // create) nonexistent profile must never close the open account
    // window or evict another site on its way to failing.
    if (!validProfileId(profile))
      throw new Error("BROWSER_PROFILE_UNAVAILABLE: check local directory permissions; do not share profiles")
    if (this.shared.gateClosing.has(profile)) {
      await waitForGateClose(this.shared, profile)
      return this.context(profile, { create, signIn })
    }
    const existing = this.contexts.get(profile) ?? null
    const otherOpen = [...this.contexts.keys(), ...this.starting.keys()]
      .some((candidate) => candidate !== profile)
      || (windowGate.reservations.has(this.site.id)
        && windowGate.reservations.get(this.site.id) !== profile)
    if (existing && !otherOpen) {
      touchWindow(this.site.id, profile)
      return existing
    }
    if (!existing && !create && this.reuseConnectedTab
      && this.closedContexts.has(profile))
      throw new Error("BROWSER_SESSION_TAB_CLOSED: reopen the connection explicitly; no browser was restarted")
    if (this.starting.has(profile)) return this.starting.get(profile)
    if (!existing && !create) {
      try { await profilePath(this.site.id, profile, { create: false }) }
      catch { throw new Error("BROWSER_PROFILE_UNAVAILABLE: check local directory permissions; do not share profiles") }
      // Re-check after the await: a concurrent acquisition may have
      // opened or started this exact profile meanwhile.
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      if (this.shared.gateClosing.has(profile)) {
        await waitForGateClose(this.shared, profile)
        return this.context(profile, { create, signIn })
      }
      if (this.starting.has(profile)) return this.starting.get(profile)
      const opened = this.contexts.get(profile)
      if (opened && ![...this.contexts.keys()]
        .some((candidate) => candidate !== profile)) {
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
      })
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
        throw new Error(mode === "google" && this.site.id === "arena"
          ? "BROWSER_MAPPING_REQUIRED: the Google path cannot confirm a connection until a reviewed chat map is implemented; no browser was opened, no profile was created, and Continue with Google was not reached. For signed-in mapping, use Connect website (browser setup) and click Continue with Google yourself inside the isolated browser only if Arena offers it, or run the Arena menu inspector (npm run inspect:arena) on your own computer. No guest or cookie fallback was started. This stage was recorded in maxrouter-bugs.jsonl. See docs/ARENA-RUNBOOK.md."
          : "BROWSER_MAPPING_REQUIRED: this path cannot confirm a connection until a reviewed chat map is implemented; no browser was opened and no profile was created; see docs/BROWSER-MAPPING.md")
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
    if (mappingRequired || this.arenaCandidate)
      await rememberPreservedMappingProfile(this.site.id, profile).catch(() => {})
    else await forgetPreservedMappingProfile(this.site.id).catch(() => {})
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
        ? "Cookie entry is step 1 for this site: paste your own selected-site cookie into the empty local field (name=value, or the JSON export), never into host credentials or chat. No website browser or Google is opened by selecting this method. Only a valid own-site paste starts the isolated browser on the authenticated site so the map can be observed. Confirming reports what the live page shows; it does not connect chat. Chat stays unavailable until a reviewed map exists. This method never clicks Google or falls back to browser login."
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
            return { type: "failed", error: `BROWSER_MAPPING_REQUIRED: Cookie paste applied (sign-in state not proven), but chat is unavailable until a reviewed chat map is configured. ${describeSessionObservation(observed)} No chat was sent. The isolated profile is preserved and reused by the next Connect.` }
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
        return { type: "failed", error: "BROWSER_MAPPING_REQUIRED: Cookie paste applied (sign-in state not proven), but chat is unavailable until a reviewed chat map is configured. The page could not be observed on the site (it may have redirected to a login page), so no controls are reported. No chat was sent. The isolated profile is preserved and reused by the next Connect." }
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
        ? "Cookie entry is step 1 for this site: applying your pasted cookies in the plugin's isolated browser so the page can be observed (sign-in state not proven). The chat map is still missing, so this reports what the live page shows and does not connect chat; no chat is sent. No helper page was opened and no browser link is needed."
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
        await context.close().catch(() => {})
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
          ? "Chat integration is not configured for this site. This is setup/inspection only, not a Google sign-in error. Sign in manually in the isolated browser if you choose, including Continue with Google only if the website offers it; the plugin never clicks Google. Then switch to the MaxRouter Confirm tab in the same window and choose Observe page: it reports generic visible controls and returns BROWSER_MAPPING_REQUIRED without connecting chat or sending anything. Cookie-file import is unavailable until a reviewed chat map is implemented; do not extract cookies or repeat sign-in to repair this missing map. Choosing Observe or cancelling finishes this attempt promptly and keeps this isolated profile on your computer; the next Connect for this site reuses it for later mapping. Delete it only explicitly with: maxrouter forget <site> --mapping-profile --confirm. " + (this.site.id === "arena" ? "See docs/ARENA-RUNBOOK.md." : "See docs/BROWSER-MAPPING.md.")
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
    if (depth >= MAX_PROFILE_QUEUE || this.pendingOperations >= MAX_RUNTIME_QUEUE) throw new Error("BROWSER_SESSION_CAPACITY")
    this.queueDepths.set(profile, depth + 1)
    this.pendingOperations++
    const previous = this.queues.get(profile) || Promise.resolve()
    // Queue time cap (lane D): work that waits past its cap (or the
    // host-turn deadline) never starts later.
    const capMs = resolveQueueWaitMs({ queueTimeoutMs, deadline })
    let started = false, queueExpired = false
    const current = previous.catch(() => {}).then(() => {
      if (queueExpired) throw queueTimeoutError("queued", capMs)
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      signal?.throwIfAborted()
      deadline?.assert("queued", { dispatched: false })
      started = true
      return operation()
    })
    this.queues.set(profile, current)
    this.inflight.add(current)
    current.then(() => this.inflight.delete(current), () => this.inflight.delete(current))
    const clear = () => {
      // Completion is window use: a long turn must not look idle
      // from its start instant and be closed immediately after.
      touchWindow(this.site.id, profile)
      this.pendingOperations--
      const remaining = this.queueDepths.get(profile) - 1
      if (remaining) this.queueDepths.set(profile, remaining)
      else this.queueDepths.delete(profile)
      if (this.queues.get(profile) === current) this.queues.delete(profile)
    }
    current.then(clear, clear)
    let queueTimer = null
    const queueCap = new Promise((_, reject) => {
      queueTimer = setTimeout(() => {
        if (!started) {
          queueExpired = true
          reject(queueTimeoutError("queued", capMs))
        }
      }, capMs)
      // Awaited bound: keep the timer ref'd. An unref'd bound lets the
      // event loop drain while this promise is still unsettled.
    })
    if (!signal) {
      try { return await Promise.race([current, queueCap]) }
      finally { clearTimeout(queueTimer) }
    }
    let onAbort
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      signal.addEventListener("abort", onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try { return await Promise.race([current, cancelled, queueCap]) }
    finally {
      clearTimeout(queueTimer)
      signal.removeEventListener("abort", onAbort)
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
    if (lane.active + lane.waiters.length >= MAX_PROFILE_QUEUE) throw new Error("BROWSER_SESSION_CAPACITY")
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
        waiter.resolve = () => { clearTimeout(waiter.timer); settleResolve() }
        lane.waiters.push(waiter)
        signal?.addEventListener("abort", () => {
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
                ...(this.challengeGates.get(profile)?.pages.size
                  ? { challengeWaiting: { value: true, configurable: true } } : {})
              })
            reject(error)
          }
        }, { once: true })
      }) } finally { endLanePacing?.() }
      // Slot was handed off by the releaser; active already counts us.
    } else lane.active++
    const current = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      opSignal?.throwIfAborted()
      deadline?.assert("probe-lane-wait", { dispatched: false })
      return operation()
    })()
    const release = () => {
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
          for (const challenged of [...gate.pages]) {
            if (await hasVisibleChallenge(challenged).catch(() => true)) {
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
        if (gate.pages.size && confirmedActive && Date.now() >= gateDeadline()) throw captchaError()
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
    return Promise.race([turn, gateCap])
      .finally(() => { clearTimeout(gateTimer); endQueuePacing?.() })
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
  async reconcileUncertain(profile, identity, prompt, signal, deadline = null) {
    // Serialize reconciliation per profile: identical probes share one
    // uncertain fingerprint, and concurrent reconcilers raced — the
    // winner recorded the landed answer while losers saw the entry
    // already completed, matched neither evidence branch, and died
    // TURN_UNCERTAIN at the bound (round-2 partial failure). Queued
    // reconcilers re-read the record after the winner clears it.
    const previous = this.reconcileChains.get(profile) || Promise.resolve()
    // Reconcile-chain queue cap: a queued reconciler past its cap
    // never runs later (and never dispatches anything either way).
    const capMs = resolveQueueWaitMs({ deadline })
    let started = false, queueExpired = false
    const current = previous.catch(() => {}).then(() => {
      if (queueExpired) throw queueTimeoutError("reconcile-uncertain", capMs)
      started = true
      return this.reconcileUncertainOnce(profile, identity, prompt, signal, deadline)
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
      .finally(() => clearTimeout(timer))
  }
  async reconcileUncertainOnce(profile, identity, prompt, signal, hostDeadline = null) {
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
          return { text: inFlight.answer, conversationId: inFlight.id, cached: true }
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
    const uncertainError = async () => {
      // A proven precise refusal (Duck 418 / quota) for this exact
      // probe is never masked as generic uncertainty on retry.
      const error = stashedPreciseRefusal(entry, identity.keys)
        ?? new Error("BROWSER_TURN_UNCERTAIN")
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
    for (;;) {
      const state = await this.inspectOnPage(entry.page)
      if (!state) throw await uncertainError()
      if (state.busy || state.challenge) evidenceCandidate = null
      const landed = state.answers >= entry.answers + 1 && state.lastAnswer && !state.challenge
      if (landed && !state.busy && !state.errors && state.done !== false) {
        // Landed proof is strict (lane D): >=3 reads spanning the
        // reconcile silence window, all agreeing. A partial holding
        // for 2 reads / 400ms inside a burst pause is never landed.
        // Count may exceed entry.answers + 1 when a thinking panel
        // also matches the assistant selector; the last answer is
        // still the landed turn's text.
        if (proveEvidence("landed", state)) {
          entry.lastPreciseRefusal = null
          return this.landedParallel(pool, entry, record, identity, state.lastAnswer, state.answers)
        }
      } else if (state.answers === entry.answers && !state.busy && !state.challenge
        && !state.errors
        && state.composerValue !== null
        && state.composerValue.replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          === prompt.replace(/\r\n?/g, "\n").replace(/\s+$/, "")
        // Draft duplicate guard: the exact draft must hold idle
        // across the same silence window; a delayed submit landing
        // meanwhile resets the proof instead of duplicating.
        && proveEvidence("draft", state)) {
        // Restored refused draft after a proven 418/quota refusal:
        // never fresh-dispatch it in this retry.
        if (stashedPreciseRefusal(entry, identity.keys))
          throw await uncertainError()
        pool.clearUncertain(identity.keys, identity.agent, identity.model)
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
        && proveEvidence("refused", state)) {
        // Site refused the submitted turn (rate-limit/error alert, no
        // answer): terminal evidence, not an uncertain success. Clear
        // the mark so an explicit retest can dispatch fresh instead
        // of poisoning every later round for this model. A proven
        // precise refusal surfaces as itself instead of silently
        // fresh-dispatching the refused probe in this retry.
        if (stashedPreciseRefusal(entry, identity.keys))
          throw await uncertainError()
        pool.clearUncertain(identity.keys, identity.agent, identity.model)
        pool.entries.delete(entry.id)
        pool.releaseWarm(entry.page)
        return null
      }
      if (Date.now() >= deadline || signal?.aborted) throw await uncertainError()
      const key = `${state.answers}|${state.busy}|${state.challenge}|${state.errors}|${state.lastAnswer}|${state.composerValue === null ? "null" : state.composerValue ? "filled" : "empty"}`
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
        return this.landedParallel(pool, entry, record, identity, state.lastAnswer, state.answers)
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
        throw await uncertainError()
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
      if (this.mappingRequired()) throw new Error("BROWSER_MAPPING_REQUIRED")
      if (!this.arenaCandidate) requireSiteChatMapping(this.site, this.selectors)
      signal?.throwIfAborted()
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
      await this.raceAbort(inFlight.promise, signal)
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
  async connectedPage(profile, signal) {
    let page = this.connectedPages.get(profile) || this.cataloguePages.get(profile)
    if (page?.isClosed()) {
      // Prefer a safe same-origin tab the user reopened. Otherwise promote
      // a completed/provably-undispatched warm probe from this same isolated
      // profile. A warm page can remain marked busy for the short interval
      // in which its operation finishes cleanup; wait boundedly for that
      // state to clear rather than failing a concurrent independent probe.
      // Busy, uncertain and navigation-failed pages are never promoted.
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
        const established = this.connectedPages.get(profile) || this.cataloguePages.get(profile)
        if (established && established !== closedPage && safeCandidate(established)) {
          if (!pool.warmPages.has(established) || pool.promoteWarm(established)) {
            page = established
            break
          }
        }
        const pages = context?.pages() || []
        const managed = new Set([...pool.entries.values()].map((entry) => entry.page))
        for (const warm of pool.warmPages.keys()) managed.add(warm)
        const adopted = pages.find((candidate) => !managed.has(candidate) && safeCandidate(candidate))
        if (adopted) {
          this.cataloguePages.set(profile, adopted)
          this.invalidateCatalogues(profile)
          page = adopted
          break
        }
        const warm = pages.find((candidate) => pool.warmPages.has(candidate) && safeCandidate(candidate))
        if (warm && pool.promoteWarm(warm)) {
          page = warm
          this.cataloguePages.set(profile, page)
          break
        }
        const busyWarmExists = pages.some((candidate) => pool.warmPages.has(candidate)
          && sameOrigin(candidate) && !pool.pageHasUncertain(candidate)
          && !recordedNavigationFailure(candidate) && pool.pageHasBusyEntry(candidate))
        if (!busyWarmExists || Date.now() >= deadline)
          throw new Error("BROWSER_SESSION_TAB_CLOSED: the connected website tab was closed; no safe existing tab was available; no new tab was opened")
        await delay(CONNECTED_PAGE_RECOVERY_POLL_MS, undefined, { signal })
      }
    }
    if (!page) {
      const context = await this.context(profile)
      const pages = context.pages().filter((candidate) => !candidate.isClosed())
      // Never navigate away a tab the user is using (e.g. a manual Google
      // sign-in): only reuse a tab already on the site origin or blank.
      page = pages.find((candidate) => new URL(candidate.url()).origin === new URL(this.site.url).origin)
        || pages.find((candidate) => candidate.url() === "about:blank")
      if (!page) throw new Error(pages.length
        ? "BROWSER_NOT_READY: finish signing in on the website tab, then retry; no tab was navigated away"
        : "BROWSER_SESSION_TAB_CLOSED: no existing website tab; no new tab was opened")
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
    const entryOn = (candidate) => [...pool.entries.values()].some((entry) =>
      entry.page === candidate
      && (entry.answers > 0 || entry.busy || entry.awaitingToolCallId || entry.reservation))
    const hasAnswers = async (candidate) => {
      if (!candidate || candidate.isClosed()) return false
      if (this.arenaCandidate) {
        const snap = await this.arenaCandidateDriver.snapshot(candidate)
          .catch(() => null)
        return (snap?.answers.length ?? 0) > 0
      }
      if (!this.selectors.assistant) return false
      return await candidate.locator(this.selectors.assistant)
        .filter({ visible: true }).count().catch(() => 0) > 0
    }
    const anchorHoldsConversation = anchor
      ? entryOn(anchor) || await hasAnswers(anchor) : false
    if (page && (entryOn(page) || (page === anchor && anchorHoldsConversation)))
      page = null // dedicated catalogue tab required; never disturb this tab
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
      if (candidate && onSite && !entryOn(candidate)
        && !recordedNavigationFailure(candidate)
        && !await hasAnswers(candidate)) {
        page = candidate
        this.cataloguePages.set(profile, page)
      }
    }
    if (!page) {
      const context = this.contexts.get(profile)
        ?? (this.reuseConnectedTab ? null : await this.context(profile))
      const openTab = async () => {
        if (context) return openManagedTab(context)
        const anchorPage = await this.connectedPage(profile, signal)
        return openManagedTab(anchorPage.context())
      }
      try {
        page = await openTab()
      } catch (error) {
        if (String(error?.message || "").startsWith("ONE_BROWSER_TAB_BUDGET"))
          throw error
        if (anchorHoldsConversation)
          throw new Error("BROWSER_DISCOVERY_WOULD_DISTURB: the connected tab holds a conversation and no separate catalogue tab could be opened; nothing was sent, cleared or detached")
        throw error
      }
      if (!page || page.isClosed() || entryOn(page)) {
        if (anchorHoldsConversation)
          throw new Error("BROWSER_DISCOVERY_WOULD_DISTURB: the connected tab holds a conversation and no separate catalogue tab could be opened; nothing was sent, cleared or detached")
        throw new Error("BROWSER_SESSION_TAB_CLOSED: no catalogue tab could be opened")
      }
      this.cataloguePages.set(profile, page)
    }
    signal?.throwIfAborted()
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
    if (!onSite() || recordedNavigationFailure(page))
      await navigateSite(page, this.site)
    signal?.throwIfAborted()
    if (this.arenaCandidate)
      return this.arenaCandidateDiscover(page, profile, signal)
    try {
      return await this.discoverOnPage(page, signal)
    } catch (error) {
      if (!String(error?.message || "").startsWith("BROWSER_LAYOUT_CHANGED")) throw error
      if (page === anchor || entryOn(page))
        throw new Error("BROWSER_DISCOVERY_WOULD_DISTURB: discovery would disturb the conversation tab; nothing was sent, cleared or detached")
      if (!await hasAnswers(page)) throw error
      // Conversation page without a picker (Duck.ai Reply shape):
      // navigate the dedicated catalogue tab home and discover
      // there. No New Chat click, no detach, serial thread intact.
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
    if (!(error instanceof Error) || error.diagnosticsRecorded) return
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
        if (entry.busy || entry.reservation)
          throw new Error("BROWSER_CONVERSATION_BUSY")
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
    appendAnswerHash(entry, digest(text))
    entry.answers++
    entry.submitted = false
    state.landedText = text
    state.landedRecorded = true
    pool.clearUncertain(keys, entry.agent, entry.model)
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
  // Parallel-probe landed answer: internal turns resume their
  // state machine instead of completing as the probe final (R3).
  landedParallel(pool, entry, record, identity, text, tabAnswers) {
    if (this.landedDisposition(entry, identity.keys, text) === "resume") {
      this.prepareLandedResume(pool, entry, identity.keys, text)
      entry.answers = Math.max(entry.answers, tabAnswers)
      return { internalResume: true, entry, text, conversationId: entry.id }
    }
    if (internalProtocolText(text))
      throw new Error("BROWSER_TURN_UNCERTAIN")
    pool.complete(entry, record.keys, text)
    entry.answers = tabAnswers
    pool.releaseWarm(entry.page)
    if (record.model === identity.model)
      return { text, conversationId: entry.id, cached: true }
    return null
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
    const inner = this.bugOperation({ operation: "chat", stage: "chat-turn",
        model: this.bugModel(request?.model, profile),
        page: this.bugPage(profile),
        counts: { tools: Array.isArray(request?.tools) ? request.tools.length : 0,
          messageCount: Array.isArray(request?.messages) ? request.messages.length : 0 },
        retry: { dispatched: null } },
      () => this.#chatTurnInner(profile, request, signal, scope, deadline),
      { resultStage: (result) => result?.cached ? "chat-cached" : "chat-complete",
        resultCounts: (result) => ({
          dispatchCount: result?.dispatchCount ?? (result?.cached ? 0 : 1),
          answerCount: result?.answerCountAfter ?? 0 }) })
    inner.then(() => lease?.release(), () => lease?.release())
    // Deadline hierarchy: expiry starts a short grace window in
    // which the inner turn's precise verdict (response timeout,
    // uncertain, captcha, cancel) wins over the generic host-turn
    // timeout. The observation bound is the same budget, so the
    // precise error lands within a poll+snapshot of expiry; only a
    // genuinely hung inner operation surfaces the generic code.
    const expiryTimer = deadline.expiryPromise("host-turn")
    const expiry = expiryTimer.catch(async (error) => {
      const grace = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 2_500)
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
  async #chatTurnInner(profile, request, signal, scope = {}, deadline = null) {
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
        ...(arenaRouting.code === "BROWSER_CAPTCHA_REQUIRED"
          ? { challengeWaiting: { value: true, configurable: true } } : {})
      })
      throw error
    }
    if (arenaRouting) {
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
        throw new Error("BROWSER_CONVERSATION_CONFLICT: explicit compaction rollover was not applied: it seeds a new conversation and cannot replace the live, cached or exact-continuation conversation for this identity in place; nothing was dispatched and the existing conversation is unchanged; continue without compaction_summary/compaction_explicit, or start a new conversation key with the host summary")
      // Force: within bounds is not a reason to drop an explicit
      // summary on the floor. planCompaction still refuses precise
      // when there is nothing to summarize or the compacted history
      // cannot fit; both happen here, before any retire/evict.
      compactionPlan = planCompaction(presentedMessages, {
        summary: compactionSummary, force: true, pendingToolCallId: null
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
      const scopeEntry = identity.key
        ? [...pool.entries.values()].find((item) => item.scope === `${identity.agent}\0${identity.key}`)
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
            throw new Error("BROWSER_CONVERSATION_CONFLICT")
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
          throw new Error("BROWSER_CONVERSATION_CONFLICT")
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
            profile, identity, seedPrompt + this.toolInstructionsFor(null, toolPolicy), opSignal, deadline)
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
              pool.clearUncertain(keys, identity.agent, identity.model)
              throw this.tagStall(precise, failed)
            }
            this.assertInternalResumable(entry, keys, reconciled.checkpoint)
            entry.submitted = false
            entry.resumeDraft = true
            pool.clearUncertain(keys, identity.agent, identity.model)
            continue
          }
          if (reconciled.outcome === "site-refused") {
            entry.submitted = false
            pool.clearUncertain(keys, identity.agent, identity.model)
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
      if (cachedToolCall && cachedDecision
        && (["stop", "repair"].includes(cachedDecision.action)
          || (Array.isArray(cachedDecision.escalations)
            && cachedDecision.escalations.length)))
        throw this.guardRefusalError(cachedDecision)
      return { text: entry.answer,
        toolCall: entry.assistantMessage?.tool_calls?.[0] ?? null,
        conversationId: entry.id, cached: true, dispatchCount: 0,
        completionStable: true, onlyNewTurnSent: false,
        answerCountBefore: entry.answers, answerCountAfter: entry.answers,
        guardDecision: cachedDecision,
        guardEscalations: Array.isArray(cachedDecision?.escalations)
          ? cachedDecision.escalations : [],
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
            throw new Error("BROWSER_CONVERSATION_CONFLICT: explicit compaction rollover was not applied: the conversation for this identity became live before the rollover could seed; nothing was dispatched; continue without compaction_summary/compaction_explicit, or start a new conversation key with the host summary")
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
              throw new Error("BROWSER_CONVERSATION_CONFLICT: explicit compaction rollover was not applied: it seeds a new conversation and cannot replace the live conversation for this identity in place; nothing was dispatched and the existing conversation is unchanged; continue without compaction_summary/compaction_explicit, or start a new conversation key with the host summary")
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
          page = await this.connectedPage(profile, signal).catch(() => null)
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
                model.name, (String(model.scope?.modality ?? model.identity?.modality ?? "").toLowerCase() === "code" ? "code" : "text"))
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
            model = this.resolveCatalogueModel(models, identity.model)
            if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
            model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
            browserStage = holder.stage = "select-model"
            signal?.throwIfAborted()
            if (this.arenaCandidate)
              await this.arenaCandidateDriver.selectExact(page,
                model.name, (String(model.scope?.modality ?? model.identity?.modality ?? "").toLowerCase() === "code" ? "code" : "text"))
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
                  throw new Error("BROWSER_ARENA_IDENTITY_DRIFT: routed model attribution does not match the catalogue model; nothing was substituted")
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
          { expectedDrafts })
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
            { expectedDrafts })
        } else if (!verdict.ok && verdict.code === "BROWSER_CAPTCHA_REQUIRED" && durable) {
          const paused = await this.pauseChallenge({
            profile, identity, entry, page, checkpoint,
            dispatchState: "not-dispatched", signal, deadline
          })
          checkpoint = paused.checkpoint
          verdict = await this.turnPreflight(page, profile, identity, signal,
            { expectedDrafts })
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
                    // challenge is seen during generation, so a host
                    // timeout/restart mid-pause still resumes exactly.
                    entry.stallPersistPromise = (async () => {
                      const current = await this.lookupCheckpoint(profile, identity)
                      if (current?.phase === "dispatch-pending")
                        await this.checkpointTransition(profile, identity, current,
                          "paused-challenge", {
                            stall: {
                              kind: "challenge",
                              atPhase: entry.submitted ? "during-generation" : "before-send",
                              dispatchState: entry.submitted ? "dispatched" : "not-dispatched",
                              since: this.stallNow(),
                              deadline: this.stallNow() + (deadline ? deadline.challengeRemainingMs() : captchaWaitMs)
                            },
                            lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
                          })
                    })().catch((error) => {
                      this.lastCheckpointError = String(error?.message || error).slice(0, 200)
                    })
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
                            const error = new Error(`BROWSER_TURN_UNCERTAIN: ${detail}; nothing was dispatched`)
                            Object.defineProperties(error, {
                              notDispatched: { value: true, configurable: true },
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
                  entry.dispatches = (entry.dispatches ?? 0) + 1
                  this.consumePendingToolSchema(entry)
                }
              }
            })
            break
          } catch (error) {
            await entry.stallPersistPromise?.catch(() => {})
            const code = String(error?.message || "").split(":", 1)[0]
            if (error?.repairExhausted) {
              if (durable) {
                const recorded = await this.recordCheckpointBoundary(
                  profile, identity, entry, effectiveKeys, {
                    phase: "failed-resumable", lastErrorCode: code,
                    event: "tool-call-repair-exhausted"
                  }).catch(() => null)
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
            if (durable && (challenge || uncertainCode && entry.submitted)) {
              let current = await this.lookupCheckpoint(profile, identity) || checkpoint
              if (entry.submitted && current.phase === "dispatch-pending")
                current = await this.checkpointTransition(
                  profile, identity, current, "dispatched-uncertain")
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
                    pool.clearUncertain(effectiveKeys, identity.agent, identity.model)
                    throw this.tagStall(stampPreciseRefusal(error), failed)
                  }
                  this.assertInternalResumable(entry, effectiveKeys, reconciled.checkpoint)
                  // R4: resume re-enters completeToolTurn, whose
                  // persisted queue head is the pending internal
                  // item — never the original host prompt.
                  entry.submitted = false
                  entry.resumeDraft = true
                  pool.clearUncertain(effectiveKeys, identity.agent, identity.model)
                  checkpoint = reconciled.checkpoint
                  if (dispatchAttempt >= 1)
                    throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
                  dispatchAttempt++
                  continue
                }
                if (reconciled.outcome === "site-refused") {
                  entry.submitted = false
                  pool.clearUncertain(effectiveKeys, identity.agent, identity.model)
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
            if (durable && error?.notDispatched) {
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
        if (durable) this.tracker(profile, identity).consecutiveStalls = 0
        if (parallel) pool.releaseWarm(page)
        signal?.throwIfAborted()
        return { text, toolCall, conversationId: entry.id, cached: false,
          dispatchCount: result.dispatchCount ?? 1, completionStable: true,
          onlyNewTurnSent: !!found, answerCountBefore: answersBefore,
          answerCountAfter: entry.answers,
          guardDecision: result.guardDecision ?? entry.guardDecision ?? null,
          guardEscalations: result.guardEscalations
            ?? result.guardDecision?.escalations ?? [],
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
        const serialChallengeWaiting = tracker?.paused === "challenge"
          || [...this.stallTrackers.values()].some((item) =>
            item.profile === profile && item.paused === "challenge")
        const checkpointId = error.checkpointId || holder.checkpointId || tracker?.checkpointId || null
        Object.defineProperties(error, {
          ...(signal?.aborted && !(error.checkpointId && error.resumable)
            ? { hostAborted: { value: true, configurable: true } } : {}),
          ...(!error.browserStage && holder.stage
            ? { browserStage: { value: holder.stage, configurable: true } } : {}),
          ...((this.challengeGates.get(profile)?.pages.size || serialChallengeWaiting)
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
      pool.clearUncertain(keys, entry.agent, entry.model)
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
    const classified = classifySiteToolResponse(text, toolPolicy)
    const toolCall = classified.kind === "tool-call" ? classified.toolCall : null
    const assistantMessage = toolCall ? hostAssistantMessage(toolCall) : { role: "assistant", content: text }
    entry.answers = Math.max(0, reconciled.checkpoint.history.answerCount - 1)
    const guardDecision = this.observeGuardAnswer(entry, text, toolPolicy, classified)
    // A landed answer cannot be repair-turned, so repair, stop,
    // escalations and any unexpected decision all refuse precise
    // BEFORE pool completion: a cached exact retry must never
    // resurrect a refused tool call.
    const guardEscalations = Array.isArray(guardDecision?.escalations)
      ? guardDecision.escalations : []
    const guardRefused = guardEscalations.length > 0
      || (toolCall
        ? guardDecision?.action !== "allow"
        : !!toolPolicy?.enabled && guardDecision?.action !== "accept")
    if (guardRefused) {
      const code = guardEscalations.length
          && ["allow", "accept"].includes(guardDecision?.action)
        ? "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED"
        : guardDecision?.code || "BROWSER_AGENT_GUARD_INVALID_INPUT"
      const alreadyRecorded = entry.answers
          >= reconciled.checkpoint.history.answerCount
        && entry.answerHashes.at(-1) === digest(text)
        && entry.answersAtDispatch
          !== reconciled.checkpoint.history.answerCount - 1
      entry.answers = Math.max(entry.answers, reconciled.checkpoint.history.answerCount)
      if (!alreadyRecorded) appendAnswerHash(entry, digest(text))
      entry.submitted = false
      entry.resumeDraft = false
      entry.repairExhaustedKeys = [...keys]
      entry.repairExhaustedCode = code
      const error = this.guardRefusalError({ ...guardDecision, code })
      Object.defineProperties(error, {
        repairExhausted: { value: true, configurable: true },
        resumable: { value: true, configurable: true }
      })
      throw error
    }
    pool.complete(entry, keys, text, assistantMessage)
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
    return { text, toolCall, assistantMessage, guardDecision,
      guardEscalations }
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
      guardDecision: { value: decision ?? null, configurable: true },
      guardEscalations: {
        value: Array.isArray(decision?.escalations) ? decision.escalations : [],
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
    const recordAnswer = (text) => {
      // A landed internal answer was already recorded exactly once
      // by prepareLandedResume before the resume claim.
      if (!(state.landedRecorded && text === state.landedText)) {
        appendAnswerHash(entry, digest(text))
        entry.answers++
      }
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
        await this.recordCheckpointBoundary(
          checkpointContext.profile, checkpointContext.identity, entry, keys,
          { phase: "ready", event, preservePendingToolCall: true, internalPhase }
        ).catch((error) => {
          this.lastCheckpointError = String(error?.message || error).slice(0, 200)
        })
      } else this.emitCheckpoint(event, entry, { phase: "repair" })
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
            internalPhase: stampFor(item, prompt) })
      } catch (error) {
        if (error instanceof Error && Object.isExtensible(error)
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
      if (state.landedText !== null && state.pending) {
        item = state.pending
        text = state.landedText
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
        turnDeadline.assert(item.kind || "host", { dispatched: false })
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
          await recordRepairBoundary("tool-result-chunk-resend",
            stampFor(resent[0], resent[0].prompt))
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
        await recordRepairBoundary("tool-result-chunk-ack-repair",
          stampFor(ackRepairItem, ackRepairItem.prompt))
        queue.unshift(ackRepairItem)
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
          await recordRepairBoundary("tool-result-chunk-resend",
            stampFor(resent[0],
              resent[0].prompt + (resent[0].final ? state.instructions : "")))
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
          await recordRepairBoundary("tool-result-chunk-ack-repair",
            stampFor(completionItem, completionItem.prompt + state.instructions))
          queue.unshift(completionItem)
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
        await recordRepairBoundary("tool-call-repair",
          stampFor(markerItem, markerItem.prompt))
        queue.unshift(markerItem)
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
        await recordRepairBoundary("agent-guard-repair",
          stampFor(guardItem, guardItem.prompt))
        queue.unshift(guardItem)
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
      pool.complete(entry, keys, text, assistantMessage, { internalToolTurn: true })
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
          })
      } else {
        this.emitCheckpoint(toolCall ? "tool-call-boundary" : "turn-complete", entry, {
          awaitingToolCallId: toolCall?.id ?? null,
          awaitingToolCallName: toolCall?.function.name ?? null
        })
      }
      return { text, toolCall, assistantMessage, dispatchCount: sends, guardDecision,
        guardEscalations: Array.isArray(guardDecision?.escalations)
          ? guardDecision.escalations : [] }
    }
  }
  async sendTurn(page, options) {
    if (this.arenaCandidate) {
      const section = options?.section
        ?? this.bugModel(options?.expectedModel?.id, null).section
        ?? (String(options?.expectedModel?.scope?.modality ?? "")
          .toLowerCase() === "code" ? "code" : "text")
      return this.arenaCandidateDriver.sendTurn(page,
        { ...options, section })
    }
    // sendChat re-checks via assertReady, but refuse before reading
    // the page at all on an incomplete map.
    requireSiteChatMapping(this.site, this.selectors)
    return this.isDeepSeek ? sendDeepSeekChat(page, this.site, options)
      : sendChat(page, this.site, this.selectors, options)
  }
  // ---- Model-test probe adapter (model-tests.mjs probe shape) ----
  // Honest fields only: dispatch counts, cached and answer counts
  // come from the actual chatTurn result/entry; completionStable
  // is claimed only when sendChat returned a stable completion.
  // runCodingLoop is deliberately absent (precise unsupported via
  // probe.unsupported): the runtime has no disposable host
  // workspace, so L5 cannot be proven here and is never faked.
  async modelTestProbe(profile, signal) {
    const sessions = new Map() // modelId -> {key, messages, conversationId, toolCall}
    const validateKey = (key) => {
      if (!key || key.site !== this.site.id || typeof key.model !== "string")
        throw new Error("MODEL_TEST_KEY_INVALID")
      return key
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
        dispatchCount: entry?.dispatches ? 1 : 0,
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
        const meta = models.catalogue ?? null
        return {
          models: [...models.values()].map((row) => ({
            model: row.id, selectable: true, locked: false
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
        if (this.arenaCandidate || (this.isDeepSeek && row.value !== null)) {
          const pool = this.pool(profile)
          const page = await this.openConversationPage(profile, pool, signal)
          try {
            await navigateSite(page, this.site)
            if (this.arenaCandidate) {
              const sectionId = String(row.scope?.modality ?? "")
                .toLowerCase() === "code" ? "code" : "text"
              await this.arenaCandidateDriver.freshChat(page, sectionId)
              await this.arenaCandidateDriver.selectExact(page,
                row.name, sectionId)
              return { selectedModel: row.id,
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
            return { selectedModel: row.id, identityProof: "toggle-state",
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
            return { selectedModel: row.id, identityProof: "selected-option",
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
            return { selectedModel: row.id,
              identityProof: labelUnique ? "trigger-label" : "checked-state",
              reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }
          } finally { await page.close().catch(() => {}) }
        }
        throw new Error("MODEL_TEST_SELECTION_UNPROVABLE: this site map has no selectable model control to prove")
      },
      sendTurn: async ({ key, prompt, conversation, tools } = {}) => {
        validateKey(key)
        const { row } = await resolveKeyModel(key)
        let session = sessions.get(row.id)
        if (conversation !== "same" || !session) {
          if (session?.key)
            await this.closeConversation(profile, session.key, "").catch(() => {})
          session = { key: `model-test-${randomUUID()}`, messages: [],
            conversationId: null, toolCall: null, answerCount: 0 }
          sessions.set(row.id, session)
        }
        const messages = [...session.messages, { role: "user", content: prompt }]
        try {
          const result = await this.chatTurn(profile, {
            model: row.id, messages,
            ...(tools ? { tools, tool_choice: { type: "function",
              function: { name: tools[0].function.name } } } : {})
          }, signal, { key: session.key, agent: "" })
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
      sendToolResult: async ({ key, toolCall, result, instruction } = {}) => {
        validateKey(key)
        const { row } = await resolveKeyModel(key)
        const session = sessions.get(row.id)
        if (!session?.toolCall)
          throw new Error("MODEL_TEST_PROBE_INVALID: no pending tool call in this probe session")
        const messages = [...session.messages, {
          role: "tool", tool_call_id: session.toolCall.id,
          name: toolCall?.name ?? session.toolCall.function.name,
          content: typeof result === "string" ? result : JSON.stringify(result)
        }]
        try {
          const turn = await this.chatTurn(profile, {
            model: row.id, messages,
            ...(instruction ? { tool_result_instruction: instruction } : {})
          }, signal, { key: session.key, agent: "" })
          session.messages = [...messages,
            { role: "assistant", content: turn.text }]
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
