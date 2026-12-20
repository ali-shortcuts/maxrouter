import { chromium } from "playwright-core"
import { setTimeout as delay } from "node:timers/promises"
import { siteById, selectorMap, requireChatMapping, manualGoogleStatus, isSitePage } from "./sites.mjs"
import { navigateSite, navigationFailureCode, navigationFailureMessage, recordedNavigationFailure } from "./navigation.mjs"
import { newProfileId, profilePath, validProfileId, removeProfile } from "./profiles.mjs"
import { assertReady, freshChat, waitForIdle, discoverModels, selectModel, sendChat, transcriptOf, assertAnswerHistory, observeAuthenticatedSession, describeSessionObservation, attachLayoutDiagnostics, attachSnifferDiagnostics, inspectTurnState, captchaError, hasVisibleChallenge, waitChallengeClear } from "./ui.mjs"
import { confirmationPage } from "./confirmation.mjs"
import { createSiteCookieImporter, parseSiteCookies } from "./cookies.mjs"
import { ConversationPool, messageKeys, validConversationKey, digest, appendAnswerHash } from "./conversations.mjs"
import { normalizeToolRequest, toolCallInstructionsFor, classifySiteToolResponse, toolCallRepairPrompt, MAX_TOOL_CALL_REPAIRS, toolResultPrompt, toolResultDelivery, hostAssistantMessage, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "./tool-calls.mjs"
import { createModelIdentity, classifyModelId, legacyModelId, matchesLegacyModelId, modelScopeKey } from "./model-identity.mjs"
import { accountBudget, assessExactContinuation, planCompaction, compactionError, MAX_SUMMARY_BYTES } from "./compaction.mjs"
import { chunkToolResult, parseToolResultChunkAck, toolResultChunkAckLine } from "./tool-result-chunking.mjs"
import { createAgentGuardState, snapshotGuardState, observeAnswer, observeToolCall, observeToolResult } from "./agent-guards.mjs"
import { CheckpointStore, verifyResume, requiresReconciliation, historyHashOf, internalPhaseFrom, INTERNAL_RESUME_KINDS } from "./checkpoint.mjs"
import { runPreflight, pageObservation, pacingDecision, preflightError } from "./preflight.mjs"
import { pauseForChallenge, pauseForRelogin, reconcileAfterStall, applyOwnerChoice, stallError } from "./stall.mjs"
import { routeArenaRequest } from "./arena-routing.mjs"
import { arenaExplicitSectionChoice, applyArenaSectionSwitch } from "./arena-switch-wiring.mjs"
import { createHash, randomUUID } from "node:crypto"

import { validateOptions } from "./options.mjs"
import { planOpenSiteWindow, planIdleCleanup, liveBlockers, normalizeBudget, HARD_MAX_TABS_PER_SITE, HARD_MAX_TOTAL_TABS } from "./one-browser.mjs"
import { appendDiagnosticsLog, bugErrorClass } from "./diagnostics.mjs"
import { createTurnEventRecorder, recordBugEvent, recordBugOperation, sanitizedBugRecord } from "./bug-monitor.mjs"
export { validateOptions } from "./options.mjs"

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
// model quoting the marker inside prose is ordinary text. Both the
// primary MAXROUTER spelling and the exact legacy MULTIVERSE spelling
// are internal, so a landed legacy ack is never served as a final.
const INTERNAL_PROTOCOL_LINE =
  /^\[\[(?:MAXROUTER|MULTIVERSE)_TOOL_RESULT_(?:ACK|MISSING)\]\] delivery=[0-9a-f]{16}(?: part=\d+\/\d+ bytes=\d+-\d+ check=[0-9a-f]{12}| parts=\d+(?:,\d+)*)$/
export function internalProtocolText(text) {
  return typeof text === "string" && INTERNAL_PROTOCOL_LINE.test(text.trim())
}
const sameKeys = (a, b) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((key, index) => key === b[index])

export function profileOf(auth, siteId) {
  if (auth?.type !== "oauth" || auth.refresh !== `browser:${siteId}` || !validProfileId(auth.access)) return null
  return auth.access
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
function sharedState(siteId) {
  if (!sharedBySite.has(siteId)) {
    sharedBySite.set(siteId, {
      contexts: new Map(), starting: new Map(), queues: new Map(), queueDepths: new Map(),
      cataloguePages: new Map(), catalogues: new Map(), pools: new Map(),
      connectedPages: new Map(), closedContexts: new Set(), probeLanes: new Map(), challengeGates: new Map(), reconcileChains: new Map(), stallTrackers: new Map(), draftResumePages: new WeakMap(), pendingSignInProfiles: new Set(), gateClosing: new Map(), closingPromises: new Map(), workLeases: new Map(), lastDiscoveryError: null, refs: 0, reaper: null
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
function gateSerial(operation) {
  if (windowGate.depth >= MAX_WINDOW_GATE_QUEUE)
    return Promise.reject(new Error("BROWSER_SESSION_CAPACITY: too many site-window operations are already queued; finish or close one, then retry"))
  windowGate.depth++
  const run = windowGate.chain.then(operation)
  windowGate.chain = run.catch(() => {})
  run.then(() => { windowGate.depth-- }, () => { windowGate.depth-- })
  return run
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
      timer.unref?.()
    })])
  } finally { clearTimeout(timer) }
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
      || paused.some((tracker) => tracker.paused !== "challenge"),
    awaitingTool: entries.some((entry) => !!entry.awaitingToolCallId),
    uncertain: (pool?.uncertain.size || 0) > 0,
    challenge: challengeLive
      || paused.some((tracker) => tracker.paused === "challenge"),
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
      timer.unref?.()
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
function assertTabBudget(context) {
  let own
  try { own = context.pages().filter((page) => !page.isClosed()).length }
  catch { throw new Error("BROWSER_SESSION_TAB_CLOSED: the site window is no longer available; no new tab was opened") }
  if (own >= HARD_MAX_TABS_PER_SITE)
    throw new Error(`ONE_BROWSER_TAB_BUDGET: this site window already holds ${own} tabs, the hard cap of ${HARD_MAX_TABS_PER_SITE}; finish or close a tab first — unmanaged tabs count and are never closed or adopted`)
  let total = 0
  for (const shared of sharedBySite.values())
    for (const open of shared.contexts.values()) {
      try { total += open.pages().filter((page) => !page.isClosed()).length }
      catch {}
    }
  if (total >= HARD_MAX_TOTAL_TABS)
    throw new Error(`ONE_BROWSER_TAB_BUDGET: ${total} tabs are open across site windows, the hard cap of ${HARD_MAX_TOTAL_TABS}; finish or close a tab first`)
}
// Idle cleanup: planIdleCleanup decides from real tab/activity
// state; only a whole-window idle verdict closes the context here
// (tab-level expiry stays with the conversation pool sweep). Live,
// uncertain, challenge, queued, sign-in-pending and unmanaged-tab
// windows are never idle-closed.
function reapIdleSiteWindowFor(siteId, shared, now, conversationIdleMs) {
  return gateSerial(async () => {
    if (shared.refs === 0) return false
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
    this.reuseConnectedTab = ["gemma", "duckai"].includes(siteId)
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
    // Arena section switcher seam (lane B3): production stays null —
    // Arena has no signed-in reviewed section map or driver, so any
    // routed switch or explicit section/router choice fails closed
    // in applyArenaSectionSwitch before dispatch. Only a reviewed
    // map change may install a switcher built from signed-in
    // owner-machine evidence; host options cannot inject one.
    // arenaSectionAnnouncer, when set, receives the landed-switch
    // announcement exactly once.
    this.arenaSectionSwitcher = null
    this.arenaSectionAnnouncer = null
    this.checkpointStore = null
    // Bug-monitor seam: null uses the bounded local JSONL recorder;
    // tests/hosts may inject a sink. Recording is always fail-soft
    // and never receives prompt/reply/credential/profile content.
    this.bugMonitor = null
    this.bugMonitorHost = null
    this.bugMonitorFlows = new WeakSet()
    this.bugRecordedErrors = new WeakSet()
    this.stallClock = null
    this.stallSleep = null
    this.stallPollMs = 500
    this.stallTrackers = shared.stallTrackers
    this.catalogueClock = null
    // Fixture seam (options stay closed by policy): tests inject a
    // fake persistent-context launcher; production always uses
    // Playwright's launchPersistentContext on the isolated profile.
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
  async bugRecord(event) {
    const enriched = { ...event, site: this.site.id,
      host: event.host ?? this.bugMonitorHost ?? undefined }
    try {
      if (typeof this.bugMonitor === "function") await this.bugMonitor(enriched)
      else await recordBugEvent(enriched)
    } catch { /* bug monitor never replaces the real outcome */ }
  }
  async bugOperation(base, operation, options = {}) {
    return recordBugOperation(async (event) => {
      if (event.error instanceof Error) this.bugRecordedErrors.add(event.error)
      await this.bugRecord(event)
    }, base, operation, options)
  }
  bugModel(modelId, profile = null) {
    let row = null
    try {
      const catalogue = profile ? this.catalogueContaining(profile, modelId) : null
      row = catalogue ? this.resolveCatalogueModel(catalogue, modelId) : null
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
    return this.site.id === "arena" && this.options.catalogueScope
      ? { ...extra, scope: { ...this.options.catalogueScope } }
      : { ...extra }
  }
  // Whether connection confirmation must fail as mapping-required:
  // an incomplete chat map, or Arena with a complete map but no
  // explicit catalogue scope (discovery could not mint scoped
  // identities, so confirmation must say so precisely instead of a
  // generic not-ready). Production Arena has neither a complete map
  // nor a scope and stays fail-closed either way.
  mappingRequired() {
    try { requireChatMapping(this.selectors) } catch { return true }
    return this.site.id === "arena" && !this.options.catalogueScope
  }
  // Bug monitor (OMNIX-style): Arena stages append one sanitized,
  // structured event to the canonical diagnostics/maxrouter-bugs.jsonl
  // so a Cloudflare
  // 403, a Google path that never reached Google, an empty cookie
  // paste or a section-switch refusal can be read exactly, without
  // credentials, cookies, personal data or prompt/page content.
  // Best-effort: a monitor failure never replaces the real outcome.
  async recordBug(record) {
    if (this.site.id !== "arena") return null
    try { await this.bugRecord(sanitizedBugRecord("arena", record)); return null }
    catch { return null }
  }

  // ---- Catalogue cache + discovery honesty (WAVE3-1) ----
  catalogueNow() { return this.catalogueClock ? this.catalogueClock() : Date.now() }
  // Last discovery failure, sanitized to {code, site, operation, at,
  // automaticRetry:false}; cleared on the next successful discovery.
  // Codes only: never page text, selectors or URLs.
  lastDiscoveryError() {
    const recorded = this.shared.lastDiscoveryError
    return recorded ? { ...recorded } : null
  }
  noteDiscoveryError(error) {
    const raw = typeof error === "string" ? error
      : String(error?.message || "").split(":", 1)[0]
    const code = /^[A-Z][A-Z0-9_]{2,63}$/.test(raw) ? raw : "BROWSER_OPERATION_FAILED"
    this.shared.lastDiscoveryError = {
      code, site: this.site.id, operation: "models",
      at: this.catalogueNow(), automaticRetry: false
    }
    void this.recordBug({ step: "model-discovery", outcome: "failed", code,
      dispatchCount: 0 })
    return this.lastDiscoveryError()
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
    let scopeKey
    try { scopeKey = modelScopeKey(scope) }
    catch { throw new Error("BROWSER_CATALOGUE_UNAVAILABLE: model identity scope is invalid") }
    const now = this.catalogueNow()
    this.pruneExpiredCatalogues(now)
    this.catalogues.set(`${profile}\0${scopeKey}`, {
      models: enriched, discoveredAt: now, profile, scopeKey, scope
    })
    this.shared.lastDiscoveryError = null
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
      if (listed.corrupt || listed.expired || !listed.checkpointId) continue
      const candidate = await store.load(this.site.id, listed.checkpointId).catch(() => null)
      if (!candidate) continue
      if (candidate.conversationKeyHash === conversationKeyHash
        && candidate.agentHash === agentHash && candidate.profileHash === profileHash)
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
      tailToolCallId: tail?.tool_call_id ?? null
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
    try { requireChatMapping(this.selectors) }
    catch (error) { mappingError = error }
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
        turnState: entry?.busy
          ? (entry.submitted ? "generating" : "composing") : "between-turns",
        conversationId: identity.key ?? null,
        checkpointSection: currentSection
      },
      availability: {
        mappedSections: mappingError ? []
          : cachedSections.size ? [...cachedSections] : ["text", "code"],
        lockedSections: [...lockedSections],
        sectionLabels,
        challenge
      }
    })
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
      turnState: entry?.busy
        ? (entry.submitted ? "generating" : "composing") : "between-turns",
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
        if (!["paused-challenge", "paused-login"].includes(phase))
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
  async pauseChallenge({ profile, identity, entry, page, checkpoint, dispatchState, signal, waitMs }) {
    const tracker = this.tracker(profile, identity)
    tracker.paused = "challenge"
    tracker.lastStallAt = this.stallNow()
    tracker.consecutiveStalls++
    const result = await pauseForChallenge({
      store: this.store(), checkpoint, page,
      probeChallenge: () => hasVisibleChallenge(page),
      notify: async (payload) => this.notifyPause(true, entry, "challenge", payload),
      waitMs: waitMs ?? (this.options.captchaWaitMs || CAPTCHA_WAIT_MS),
      pollMs: this.stallPollMs, dispatchState, signal,
      clock: () => this.stallNow(),
      ...(this.stallSleep ? { sleep: this.stallSleep } : {})
    })
    tracker.paused = null
    tracker.checkpointId = result.checkpoint.checkpointId
    this.notifyPause(false, entry, "challenge", { checkpointId: result.checkpoint.checkpointId })
    return result
  }
  async pauseRelogin({ profile, identity, entry, checkpoint, kind, code }) {
    const tracker = this.tracker(profile, identity)
    tracker.paused = "login"
    tracker.lastStallAt = this.stallNow()
    tracker.consecutiveStalls++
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
  }
  // Respectful serial pacing before submit: pacingDecision only ever
  // delays an explicit dispatch; it never retries anything itself.
  async pacingWait(profile, identity, signal) {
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
      if (this.stallSleep) await this.stallSleep(decision.waitMs)
      else await delay(decision.waitMs, undefined, { signal })
      signal?.throwIfAborted()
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
          const state = await inspectTurnState(page, this.selectors, this.site)
          // A landed answer is only evidence for THIS conversation
          // if the prior answer history still matches exactly: an
          // externally edited/replaced earlier answer (drift during
          // generation) must not let reconciliation accept an answer
          // produced in a changed thread. Conflict, never replay.
          if (state && entry?.answerHashes?.length
            && state.answers > expectedAnswers)
            await assertAnswerHistory(page, this.selectors,
              entry.answerHashes,
              { answerCount: expectedAnswers,
                additional: state.answers - expectedAnswers })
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
      try {
        const launchOptions = {
          headless: false, chromiumSandbox: true,
          ...(this.options.executablePath ? { executablePath: this.options.executablePath } : { channel: this.options.channel || "chrome" }),
          viewport: null, acceptDownloads: false
        }
        const launch = (options) => this.contextLauncher
          ? this.contextLauncher(path, options)
          : chromium.launchPersistentContext(path, options)
        try { context = await launch(launchOptions) }
        catch (error) {
          // Docs promise Chrome or Edge: an unconfigured install on
          // Edge-only Windows must not fail every site. Fall back only
          // when Chrome itself is missing, never on profile-lock or
          // other launch errors, and never override explicit config.
          const missing = /executable doesn'?t exist|no such file|not found|ENOENT/i.test(String(error?.message || ""))
          if (!this.options.executablePath && !this.options.channel && missing)
            context = await launch({ ...launchOptions, channel: "msedge" })
          else throw error
        }
      } catch {
        throw new Error("BROWSER_LAUNCH_FAILED: Chrome/Edge could not start. Install Google Chrome or Microsoft Edge, close any other MaxRouter browser window for this site, then try Connect once more. Remote/headless Google login is not supported.")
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
      })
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
  async authorize(mode = "browser", inlineCookies) {
    const started = performance.now()
    const stage = ["browser", "cookies", "google", "cookie-paste"].includes(mode)
      ? `connect-${mode}` : "connect-invalid"
    let flow
    try { flow = await this.#authorizeInner(mode, inlineCookies) }
    catch (error) {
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
      // Callback returns the same completion promise in every flow;
      // observe it once without changing host-visible behaviour.
      Promise.resolve().then(() => flow.callback()).then(async (result) => {
        const failed = result?.type === "failed"
        await this.bugRecord({ operation: "connect", stage: "connect-confirm",
          outcome: failed ? "blocked" : "succeeded",
          durationMs: performance.now() - started,
          error: failed ? new Error(String(result.error || "BROWSER_NOT_READY").split(":", 1)[0]) : null,
          retry: { dispatched: false } })
      }, async (error) => {
        await this.bugRecord({ operation: "connect", stage: "connect-confirm",
          outcome: "failed", durationMs: performance.now() - started, error,
          retry: { dispatched: false } })
      }).catch(() => {})
    }
    return flow
  }
  async #authorizeInner(mode = "browser", inlineCookies) {
    if (!["browser", "cookies", "google", "cookie-paste"].includes(mode)) throw new Error("INVALID_BROWSER_AUTH_MODE")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    if (this.authorization) {
      if (this.authorization.mode !== mode) throw new Error(`BROWSER_SIGN_IN_IN_PROGRESS: a ${this.authorization.mode} connection is already pending; finish or cancel it before starting a ${mode} connection`)
      // A supplied paste is a credential for a specific account: never drop
      // it silently and complete with the pending flow's earlier session.
      // The paste is neither retained nor compared; cancel first, then paste.
      if (typeof inlineCookies === "string") throw new Error("BROWSER_SIGN_IN_IN_PROGRESS: a cookie-paste connection is already pending; finish or cancel it before pasting different cookies — the new paste was not applied")
      return this.authorization.opening
    }
    if (mode === "google" && manualGoogleStatus(this.site.id) !== "if-offered") {
      // Duck.ai and G4F offer no Continue with Google button at all: this is
      // the correct fail-closed outcome, not a missing feature. Name the site
      // and its two real methods so the caller never guesses a Google button.
      const reason = this.site.id === "duckai"
        ? "Duck.ai does not offer Continue with Google; use guest access or paste own site cookies instead"
        : this.site.id === "g4f"
          ? "G4F Chat does not offer Continue with Google; use guest access or paste own site cookies instead"
          : this.site.id === "t3-chat"
            ? "T3 Chat does not offer Continue with Google; use guest access or paste own site cookies instead"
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
      try { parseSiteCookies(inlineCookies, this.site) }
      catch (error) {
        await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
          outcome: "fail-closed",
          code: String(error?.message || "COOKIE_IMPORT_INVALID").split(":", 1)[0],
          detailRule: typeof error?.rule === "string" ? error.rule : null,
          windowState: "not-opened", profileState: "not-created", dispatchCount: 0 })
        throw error
      }
    }
    const opening = mode === "cookie-paste"
      ? inline ? this.#authorizeInlineCookiePaste(inlineCookies) : this.#authorizeCookiePaste()
      : this.#authorizeFresh(mode)
    const pending = this.authorization = { mode, opening }
    const release = () => {
      if (this.authorization === pending) this.authorization = null
      if (this.pendingSignInProfile) {
        this.shared.pendingSignInProfiles.delete(this.pendingSignInProfile)
        this.pendingSignInProfile = null
      }
    }
    // Retain the same flow until its callback settles, including startup and
    // failure cleanup. Repeated host clicks must not create more Chrome setups.
    opening.then((flow) => flow.callback().then(release, release), release).catch(release)
    return opening
  }
  async #authorizeCookiePaste() {
    const mappingRequired = this.mappingRequired()
    const profile = newProfileId()
    let context, helper, attempted = false, finished = false
    const browserClosed = () => helper?.cancel()
    const cleanup = async () => {
      if (context) {
        context.off?.("close", browserClosed)
        await context.close().catch(() => {})
      }
      this.cataloguePages.delete(profile)
      this.invalidateCatalogues(profile)
      await removeProfile(this.site.id, profile).catch(() => {})
    }
    helper = await confirmationPage({
      label: this.site.label, mappingRequired, pasteCookies: true, cookieFirst: mappingRequired,
      importCookies: async (text) => {
        if (attempted) throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
        // Validate the entire bounded own-site export before starting Chrome.
        // Invalid text may be corrected; launch/mutation is a single attempt.
        // The bug monitor records only the code/rule, never the paste.
        try { parseSiteCookies(text, this.site) }
        catch (error) {
          await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
            outcome: "fail-closed",
            code: String(error?.message || "COOKIE_IMPORT_INVALID").split(":", 1)[0],
            detailRule: typeof error?.rule === "string" ? error.rule : null,
            windowState: "not-opened", profileState: "not-created", dispatchCount: 0 })
          throw error
        }
        if (finished || this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
        attempted = true
        try {
          context = await this.context(profile, { create: true, signIn: true })
          if (finished || this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
          context.once?.("close", browserClosed)
          const page = context.pages()[0] || await context.newPage()
          await createSiteCookieImporter(context, page, this.site)(text)
          if (finished || this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
        } catch (error) {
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
      validate: async () => {
        if (!context || finished || this.disposed) throw new Error("BROWSER_NOT_READY")
        for (const page of context.pages()) {
          let pageUrl = null
          try { pageUrl = page.url() } catch { continue }
          if (!isSitePage(this.site, pageUrl)) continue
          // Cookie-first (round 3): while the chat map is missing, a
          // validated paste has established the authenticated session.
          // Observe which generic controls the live page shows so the
          // map CAN be built; this never claims chat works and never
          // installs a selector. Chat still requires a reviewed map.
          if (mappingRequired) {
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
              const observed = await observeAuthenticatedSession(page)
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
                dispatchCount: 0, challenge, observed })
              return { observed, challenge }
            } catch {}
            continue
          }
          try {
            const models = await discoverModels(page, this.site, this.selectors, this.discoveryOptions())
            this.cataloguePages.set(profile, page)
            this.cacheCatalogue(profile, models)
            return models.size
          } catch {}
        }
        // Cookie-first with no observable on-site page (redirect to a
        // login/auth host, or observation failed): the missing map is
        // still the precise known blocker, never a generic not-ready
        // that invites repeating the paste to repair it.
        if (mappingRequired) return { observed: null }
        throw new Error("BROWSER_NOT_READY")
      }
    })
    this.helpers.add(helper)
    if (this.disposed) helper.cancel()
    const completed = helper.completion.then(() => {
      finished = true
      // Record which path actually confirmed (Gap G9). The host must
      // never record a guest confirmation as a Google login, or a
      // cookie confirmation as a Google login.
      return { type: "success", access: profile, refresh: `browser:${this.site.id}`, expires: credentialExpires(), method: "cookie-paste" }
    }).catch(async (error) => {
      finished = true
      await cleanup()
      const code = String(error?.message || "BROWSER_SIGN_IN_FAILED").split(":", 1)[0]
      await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
        outcome: code === "BROWSER_SIGN_IN_CANCELLED" ? "cancelled"
          : code === "BROWSER_SIGN_IN_TIMEOUT" ? "timeout" : "failed",
        code, windowState: "closed", profileState: "removed", dispatchCount: 0 })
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
        : "Paste your own selected-site cookie into the empty local field (name=value, or the JSON export), never into host credentials or chat. No website browser or Google is opened by selecting this method. Only a valid own-site paste starts the isolated browser; cookies are applied before visiting the fixed website. This method never clicks Google or falls back to browser login. Confirm only after usable chat/models are visible.",
      callback: () => completed
    }
  }
  async #authorizeInlineCookiePaste(text) {
    // No helper server, no helper URL, no browser opened for entry: the
    // host already collected the paste (the method's password prompt) and
    // passed it here. The export was validated in authorize() before any
    // launch; this method applies it once into a fresh profile and runs
    // the same validate/observe logic as the helper path's validate().
    const mappingRequired = this.mappingRequired()
    const profile = newProfileId()
    let context
    const cleanup = async () => {
      if (context) await context.close().catch(() => {})
      this.cataloguePages.delete(profile)
      this.invalidateCatalogues(profile)
      await removeProfile(this.site.id, profile).catch(() => {})
    }
    // A single shared promise: the pending-setup wrapper's immediate
    // callback call and the host's Finish call await the same one
    // attempt. One mutation only, one profile, no second import. The
    // work starts here, after validation in authorize(); the flow is
    // returned at once, so the host's authorize call is not held by it.
    const completed = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      try {
        context = await this.context(profile, { create: true, signIn: true })
        if (this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
        const page = context.pages()[0] || await context.newPage()
        await createSiteCookieImporter(context, page, this.site)(text)
        if (this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      } catch (error) {
        await cleanup()
        await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
          outcome: "blocked",
          code: error?.browserAccessCode
            || String(error?.message || "COOKIE_IMPORT_RESTART_REQUIRED").split(":", 1)[0],
          googleReached: false, windowState: "closed",
          profileState: "removed", dispatchCount: 0 })
        if (String(error?.message || "").startsWith("ONE_BROWSER_")) throw error
        if (error?.message === "COOKIE_IMPORT_RESTART_REQUIRED") {
          const access = navigationFailureMessage(error.browserAccessCode)
          throw new Error(`${access ? `${access} ` : ""}Cookie import could not finish safely. Cancel and start a new connection with a fresh profile; no second import can be applied to this profile.`)
        }
        throw error
      }
      // Same validate/observe logic as the helper path's validate().
      for (const candidate of context.pages()) {
        let candidateUrl = null
        try { candidateUrl = candidate.url() } catch { continue }
        if (!isSitePage(this.site, candidateUrl)) continue
        if (mappingRequired) {
          try {
            const observed = await observeAuthenticatedSession(candidate)
            await this.recordBug({ step: "cookie-paste", authPath: "cookie-paste",
              outcome: "observed", code: "BROWSER_MAPPING_REQUIRED",
              windowState: "closed", profileState: "removed",
              dispatchCount: 0, observed })
            // Cookie-first: the session is established but chat still
            // requires a reviewed map. Report the observation directly
            // and never finish as a connection. There is no helper page
            // to keep the session open for inspection, so the fresh
            // profile is removed after the observation is captured.
            await cleanup()
            return { type: "failed", error: `BROWSER_MAPPING_REQUIRED: Cookie session established, but chat is unavailable until a reviewed chat map is configured. ${describeSessionObservation(observed)} No chat was sent.` }
          } catch {}
          continue
        }
        try {
          const models = await discoverModels(candidate, this.site, this.selectors, this.discoveryOptions())
          this.cataloguePages.set(profile, candidate)
          this.cacheCatalogue(profile, models)
          return { type: "success", access: profile, refresh: `browser:${this.site.id}`, expires: credentialExpires(), method: "cookie-paste" }
        } catch {}
      }
      await cleanup()
      // As in the helper path: an unobservable landing (off-site
      // redirect) must not mask the known missing map.
      if (mappingRequired)
        return { type: "failed", error: "BROWSER_MAPPING_REQUIRED: Cookie session established, but chat is unavailable until a reviewed chat map is configured. The authenticated page could not be observed on the site (it may have redirected to a login page), so no controls are reported. No chat was sent." }
      throw new Error("BROWSER_NOT_READY")
    })()
    completed.catch(() => {})
    return {
      // Empty URL: Magpie opens no browser for a sign-in with no page
      // (its openError is a no-op without a URL) and its waiting box
      // shows these instructions instead of a link line. The host's
      // Finish call invokes this callback and completes the sign-in.
      url: "", method: "auto",
      instructions: mappingRequired
        ? "Cookie entry is step 1 for this site: applying your pasted cookies in the plugin's isolated browser so the authenticated page can be observed. The chat map is still missing, so this reports what the live page shows and does not connect chat; no chat is sent. No helper page was opened and no browser link is needed."
        : "Applying your pasted cookies in the plugin's isolated browser and discovering models. No helper page was opened and no browser link is needed; this sign-in finishes on its own.",
      callback: () => completed
    }
  }
  async #authorizeFresh(mode) {
    // A missing chat map must not prevent the owner from opening the site.
    // It still blocks confirmation: browser access is not a working chat bridge.
    const mappingRequired = this.mappingRequired()
    const profile = newProfileId()
    const connectStarted = Date.now()
    let context
    try { context = await this.context(profile, { create: true, signIn: true }) }
    catch (error) {
      // Only this new, never-connected profile may be removed on a launch
      // failure. A failed reopen of an existing account must keep its data.
      await removeProfile(this.site.id, profile).catch(() => {})
      await this.recordBug({ step: "connect-open", authPath: mode,
        outcome: "failed",
        code: String(error?.message || "BROWSER_LAUNCH_FAILED").split(":", 1)[0],
        googleReached: mode === "google" || mode === "browser" ? false : null,
        windowState: "closed", profileState: "removed",
        durationMs: Date.now() - connectStarted, dispatchCount: 0 })
      throw error
    }
    try {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      const page = context.pages()[0] || await context.newPage()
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
          navigationNote = `${this.site.label} answered ${status} (${code}) on first load, before sign-in: Continue with Google was not reached. The isolated browser window and its profile are preserved open for you. If the website shows an ordinary check, complete it yourself in that window; MaxRouter will not bypass, solve, reload or retry it, and no guest or cookie fallback was started. If access stays refused, stop and cancel this setup, and only reconnect explicitly after normal access returns.${this.site.id === "arena" ? " This stage was recorded in maxrouter-bugs.jsonl (no credentials, cookies or page content)." : ""} `
          const challenge = await hasVisibleChallenge(page).catch(() => true)
          const observed = await observeAuthenticatedSession(page).catch(() => null)
          let viewport = null
          try { viewport = page.viewportSize?.() ?? null } catch { viewport = null }
          await this.recordBug({ step: mode === "google" ? "google-path" : "connect-navigation",
            authPath: mode, outcome: "blocked", code, googleReached: false,
            windowState: "open-preserved", profileState: "preserved",
            durationMs: Date.now() - navigationStarted, dispatchCount: 0,
            challenge, observed, viewport })
        }
      }
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      const helper = await confirmationPage({
        label: this.site.label, mappingRequired, guestOnly: this.site.id === "duckai", manualGoogle: mode === "google",
        // Browser setup observation: while the map is missing the
        // owner may sign in manually (Continue with Google if offered)
        // and Observe reports generic controls + the access stop,
        // returning BROWSER_MAPPING_REQUIRED without connecting.
        // Cookie-file import stays refused in this state.
        ...(mappingRequired && mode !== "cookies" ? { mappingObservation: "browser" } : {}),
        ...(navigationNote ? { accessNotice: navigationNote.trim() } : {}),
        ...(mode === "cookies" ? { importCookies: createSiteCookieImporter(context, page, this.site) } : {}),
        validate: async () => {
          const validateStarted = Date.now()
          for (const candidate of context.pages()) {
            let candidateUrl = null
            try { candidateUrl = candidate.url() } catch { continue }
            if (!isSitePage(this.site, candidateUrl)) continue
            if (mappingRequired) {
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
                const observed = await observeAuthenticatedSession(candidate)
                // A challenge widget beside a usable composer/picker is
                // recorded, not allowed to mask the observation; a
                // challenge with no chat controls is the precise stop.
                if (challenge && !observed.composer && !observed.picker) {
                  await this.recordBug({ step: "connect-confirm", authPath: mode,
                    outcome: "blocked", code: "BROWSER_CAPTCHA_REQUIRED",
                    googleReached: null, windowState: "open-preserved",
                    profileState: "preserved",
                    durationMs: Date.now() - validateStarted, dispatchCount: 0,
                    challenge, observed })
                  return { observed: null, accessCode: "BROWSER_CAPTCHA_REQUIRED", challenge }
                }
                await this.recordBug({ step: "connect-confirm", authPath: mode,
                  outcome: "observed", code: "BROWSER_MAPPING_REQUIRED",
                  googleReached: null, windowState: "open-preserved",
                  profileState: "preserved",
                  durationMs: Date.now() - validateStarted, dispatchCount: 0,
                  challenge, observed })
                return { observed, challenge }
              } catch { continue }
            }
            try {
              const models = await discoverModels(candidate, this.site, this.selectors, this.discoveryOptions())
              this.cataloguePages.set(profile, candidate)
              this.cacheCatalogue(profile, models)
              return models.size
            } catch {}
          }
          if (mappingRequired) {
            await this.recordBug({ step: "connect-confirm", authPath: mode,
              outcome: "not-reached", code: "BROWSER_MAPPING_REQUIRED",
              googleReached: navigationCode ? false : null,
              windowState: "open-preserved", profileState: "preserved",
              durationMs: Date.now() - validateStarted, dispatchCount: 0 })
            return { observed: null }
          }
          throw new Error("BROWSER_NOT_READY")
        }
      })
      if (this.disposed) { helper.cancel(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      const browserClosed = () => helper.cancel()
      context.once?.("close", browserClosed)
      // Closing the last website window is cancellation, not a reusable
      // pending setup pointing at a dead context. Cover closure during helper
      // startup too, before the close listener could be attached.
      if (!context.pages().length) helper.cancel()
      this.helpers.add(helper)
      const completed = helper.completion.then(async () => {
        await this.recordBug({ step: "connect-confirm", authPath: mode,
          outcome: "succeeded", code: null,
          googleReached: null, // confirmation proves chat/models, not Google identity
          windowState: "open-preserved", profileState: "preserved",
          durationMs: Date.now() - connectStarted, dispatchCount: 0 })
        // Record which path actually confirmed (Gap G9).
        return { type: "success", access: profile, refresh: `browser:${this.site.id}`, expires: credentialExpires(), method: mode }
      }).catch(async (error) => {
        await context.close().catch(() => {})
        this.cataloguePages.delete(profile)
        this.invalidateCatalogues(profile)
        // A mapping-required setup sign-in is kept for later mapping;
        // deleting it forced the owner to sign in from zero each time.
        if (!mappingRequired) await removeProfile(this.site.id, profile).catch(() => {})
        const code = String(error?.message || "BROWSER_SIGN_IN_FAILED").split(":", 1)[0]
        await this.recordBug({ step: "connect-confirm", authPath: mode,
          outcome: code === "BROWSER_SIGN_IN_CANCELLED" ? "cancelled"
            : code === "BROWSER_SIGN_IN_TIMEOUT" ? "timeout" : "failed",
          code, googleReached: navigationCode ? false : null,
          windowState: "closed",
          profileState: mappingRequired ? "preserved" : "removed",
          durationMs: Date.now() - connectStarted, dispatchCount: 0 })
        throw error
      }).finally(() => {
        context.off?.("close", browserClosed)
        this.helpers.delete(helper)
      })
      completed.catch(() => {})
      return {
        url: helper.url, method: "auto",
        instructions: navigationNote + (mode === "google" ? "Manual Google sign-in: open the website's Google option yourself, only if offered, and complete sign-in manually in the isolated website browser. The plugin never clicks Google, handles Google tokens or imports cookies for this method. If the website does not offer Google, cancel rather than using a different method silently. Confirmation checks usable chat/models, not Google identity. " : "") + (mappingRequired
          ? "Chat integration is not configured for this site. This is setup/inspection only, not a Google sign-in error. Sign in manually in the isolated browser if you choose, including Continue with Google only if the website offers it; the plugin never clicks Google. Then choose Observe page on the local helper: it reports generic visible controls and returns BROWSER_MAPPING_REQUIRED without connecting chat or sending anything. Cookie-file import is unavailable until a reviewed chat map is implemented; do not extract cookies or repeat sign-in to repair this missing map. Cancelling closes the window and keeps this isolated profile on your computer for later mapping. See docs/ARENA-RUNBOOK.md."
          : mode === "cookies"
            ? "Select your own site's JSON cookie file on the local helper page. The fresh website browser may stay blank until import. It is imported only into that separate browser, never into host credentials or an API client. Check the website, then confirm to discover models. Never provide Google cookies or share this file in chat."
            : mode === "google"
              ? "Keep the local helper open while you complete the website's manual Google sign-in. Open a usable text chat on the original website and return to confirm models. Cancel if Google is unavailable; no sign-in button is clicked automatically and no cookie file is requested."
            : (this.site.id === "duckai" ? "Guest access: no Google sign-in is required. " : "Sign in on the website where required; use its Google option only if offered, or guest access where allowed. ") + "The isolated website browser manages its own session cookies; no cookie extraction or re-import is needed. It is not your personal Chrome profile. Do not sign in to Chrome or enable browser sync. Keep the helper page open and finish website welcome/language/consent screens in the separate window before confirming. Repeated connection clicks reuse this pending setup; use Cancel connection on the helper to abandon it."),
        callback: () => completed
      }
    } catch (error) {
      await context.close().catch(() => {})
      await removeProfile(this.site.id, profile).catch(() => {})
      await this.recordBug({ step: "connect-open", authPath: mode,
        outcome: "failed",
        code: navigationFailureCode(error)
          || String(error?.message || "BROWSER_SIGN_IN_FAILED").split(":", 1)[0],
        googleReached: false, windowState: "closed", profileState: "removed",
        durationMs: Date.now() - connectStarted, dispatchCount: 0 })
      // Preserve only bounded application codes, never the raw page/browser
      // exception. Access denial/rate limiting is not a Google login failure.
      const access = navigationFailureCode(error)
      if (access) throw new Error(access)
      throw new Error("BROWSER_SIGN_IN_FAILED: check local browser and site access; see the mapping guide")
    }
  }
  async serial(profile, operation, signal) {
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
    const current = previous.catch(() => {}).then(() => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      signal?.throwIfAborted()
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
  async parallelProbe(profile, operation, signal, opSignal = signal) {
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
      await new Promise((resolve, reject) => {
        const waiter = { resolve, reject }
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
      })
      // Slot was handed off by the releaser; active already counts us.
    } else lane.active++
    const current = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      opSignal?.throwIfAborted()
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
      gate = { pages: new Set(), since: null, lastDispatchAt: 0, chain: Promise.resolve() }
      this.challengeGates.set(profile, gate)
    }
    return gate
  }
  noteChallenge(profile, active, page) {
    const gate = this.challengeGate(profile)
    if (active) {
      if (!gate.pages.size) gate.since = Date.now()
      gate.pages.add(page)
    } else {
      gate.pages.delete(page)
      if (!gate.pages.size) gate.since = null
    }
  }
  async probeDispatchGate(profile, signal) {
    const gate = this.challengeGate(profile)
    const captchaWaitMs = this.options.captchaWaitMs || CAPTCHA_WAIT_MS
    const turn = gate.chain.then(async () => {
      // One shared human window from the challenge's first sighting,
      // not a fresh window per queued probe in the gate chain.
      const deadline = (gate.since ?? Date.now()) + captchaWaitMs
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
          if (!gate.pages.size) gate.since = null
        }
        const staggerWait = gate.lastDispatchAt + PROBE_STAGGER_MS - Date.now()
        if (!gate.pages.size && staggerWait <= 0) break
        // Deadline expiry fails precise only while a challenge is
        // confirmed present on the latest recheck. A stale note whose
        // challenge already cleared must prune and release, not throw
        // on the first waiter that arrives after the old deadline.
        if (gate.pages.size && confirmedActive && Date.now() >= deadline) throw captchaError()
        await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(10, staggerWait))))
      }
      // Provisional stamp at gate release; noteProbeDispatch
      // re-stamps at the actual submit click, and queued gate
      // waiters re-read it every poll, so submit instants (not
      // gate releases) end up at least PROBE_STAGGER_MS apart
      // even when post-gate checks delay the first click.
      gate.lastDispatchAt = Date.now()
    })
    // A failed gate turn (cancel/CAPTCHA bound) must not poison the chain.
    gate.chain = turn.catch(() => {})
    return turn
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
  async reconcileUncertain(profile, identity, prompt, signal) {
    // Serialize reconciliation per profile: identical probes share one
    // uncertain fingerprint, and concurrent reconcilers raced — the
    // winner recorded the landed answer while losers saw the entry
    // already completed, matched neither evidence branch, and died
    // TURN_UNCERTAIN at the bound (round-2 partial failure). Queued
    // reconcilers re-read the record after the winner clears it.
    const previous = this.reconcileChains.get(profile) || Promise.resolve()
    const current = previous.catch(() => {}).then(() => this.reconcileUncertainOnce(profile, identity, prompt, signal))
    this.reconcileChains.set(profile, current.catch(() => {}))
    return current
  }
  async reconcileUncertainOnce(profile, identity, prompt, signal) {
    const pool = this.pool(profile)
    const deadline = Date.now() + Math.min(this.options.timeoutMs || 120_000, 30_000)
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
      const error = new Error("BROWSER_TURN_UNCERTAIN")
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
    for (;;) {
      const state = await inspectTurnState(entry.page, this.selectors, this.site)
      if (!state) throw await uncertainError()
      const landed = state.answers >= entry.answers + 1 && state.lastAnswer && !state.challenge
      if (landed && !state.busy) {
        // Require the landed text to hold across a second read so a
        // still-streaming partial is never recorded as the answer.
        // Count may exceed entry.answers + 1 when a thinking panel
        // also matches the assistant selector; the last answer is
        // still the landed turn's text.
        await new Promise((resolve) => setTimeout(resolve, 400))
        const confirm = await inspectTurnState(entry.page, this.selectors, this.site)
        if (confirm && confirm.answers === state.answers && !confirm.busy
          && confirm.lastAnswer === state.lastAnswer) {
          return this.landedParallel(pool, entry, record, identity, state.lastAnswer, state.answers)
        }
      } else if (state.answers === entry.answers && !state.busy && !state.challenge
        && state.composerValue !== null
        && state.composerValue.replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          === prompt.replace(/\r\n?/g, "\n").replace(/\s+$/, "")) {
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
        && state.answers === entry.answers) {
        // Site refused the submitted turn (rate-limit/error alert, no
        // answer): terminal evidence, not an uncertain success. Clear
        // the mark so an explicit retest can dispatch fresh instead
        // of poisoning every later round for this model.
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
      if (landed && state.busy && Date.now() - stableSince >= 12_000
        && !(state.composerValue || "").trim()) {
        return this.landedParallel(pool, entry, record, identity, state.lastAnswer, state.answers)
      }
      if (!state.busy && !state.challenge && Date.now() - stableSince >= 2000)
        throw await uncertainError()
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  async models(profile, signal) {
    // An incomplete map fails before the serial lane, any browser
    // launch or navigation: discovery must never mask the precise
    // BROWSER_MAPPING_REQUIRED behind a launch/login/429 failure,
    // and a catalogue tab must not be opened for a site that cannot
    // confirm chat (G4F/AskAI/T3/Infinall partial or empty maps).
    const started = performance.now()
    try {
      requireChatMapping(this.selectors)
      return await this.serial(profile, () => this.readModels(profile, signal), signal)
    } catch (error) {
      this.noteDiscoveryError(error)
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
  async catalogueFor(profile, modelId, signal, { serialDiscovery = false } = {}) {
    // A cached catalogue never resurrects an unmapped site: model
    // selection/probe paths reach here without chatTurn's gate, and
    // must refuse before reading the cache or touching a page.
    try { requireChatMapping(this.selectors) }
    catch (error) {
      this.noteDiscoveryError(error)
      await this.bugRecord({ operation: "discovery", stage: "catalogue",
        outcome: "failed", durationMs: 0, error,
        model: this.bugModel(modelId, profile), page: this.bugPage(profile),
        retry: { dispatched: false } })
      throw error
    }
    const cached = this.catalogueContaining(profile, modelId)
    if (cached) {
      await this.bugRecord({ operation: "discovery", stage: "catalogue-cache",
        outcome: "succeeded", durationMs: 0,
        model: this.bugModel(modelId, profile), counts: { models: cached.size },
        retry: { dispatched: false } })
      return cached
    }
    // Concurrent turns must not race discovery; a cache miss
    // discovers through the serial lane exactly once when asked.
    try {
      return await (serialDiscovery
        ? this.serial(profile, () => this.readModels(profile, signal), signal)
        : this.readModels(profile, signal))
    } catch (error) {
      this.noteDiscoveryError(error)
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
        requireChatMapping(this.selectors)
        const models = await this.discoverCatalogue(profile, signal)
        return this.cacheCatalogue(profile, models)
      } catch (error) {
        this.noteDiscoveryError(error)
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
      if (!candidate || candidate.isClosed() || !this.selectors.assistant) return false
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
        : await this.connectedPage(profile, signal).catch(() => null)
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
        if (context) { assertTabBudget(context); return context.newPage() }
        const anchorPage = await this.connectedPage(profile, signal)
        assertTabBudget(anchorPage.context())
        return anchorPage.context().newPage()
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
    try {
      return await discoverModels(page, this.site, this.selectors, this.discoveryOptions({ signal }))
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
      return discoverModels(page, this.site, this.selectors, this.discoveryOptions({ signal }))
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
      this.options.conversationIdleMs)
  }
  // Sanitised one-browser window snapshot: site, open-profile count,
  // live blockers and last use only — never a profile ID or path.
  oneBrowserWindows() {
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
      stateDetail: { value: `state=lane${state.laneActive}/${state.laneWaiters},gate${state.gatePages},entries${state.entries},warm${state.warmPages},uncertain${state.uncertain},pages${state.pages}`, configurable: true }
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
    const pendingKind = state?.pending?.kind ?? null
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
            timeoutMs: this.options.timeoutMs || 120_000
          },
          errorClass: bugErrorClass(code, error),
          fingerprint: error.snifferSnapshot?.fingerprint ?? null,
          toolLoop: {
            stage: loopStage, outcome,
            sends: state?.sends ?? entry?.dispatches ?? null,
            guardRepairs: state?.guardRepairs ?? null,
            markerRepairs: state?.markerRepairs ?? null,
            ackRepairs: state?.ackRepairs ?? null,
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
        model: { id: typeof bug.modelId === "string" && bug.modelId.includes("/")
          ? bug.modelId.split("/").at(-1) : bug.modelId, label: bug.model },
        error,
        page: { fingerprint: bug.fingerprint ?? snapshot.fingerprint ?? null,
          counts: snapshot.counts, viewport: snapshot.viewport,
          challenge: snapshot.challenge },
        retry: { dispatched: typeof error.dispatchAttempted === "boolean"
          ? error.dispatchAttempted : error.notDispatched ? false : null },
        counts: { sends: loop.sends, guardRepairs: loop.guardRepairs,
          markerRepairs: loop.markerRepairs, ackRepairs: loop.ackRepairs,
          answersBefore: loop.answersBefore,
          answersObserved: loop.answersObserved,
          expectedAnswers: loop.expectedAnswers },
        detail: { stepOutcome: loop.outcome, timeoutMs: bug.timing?.timeoutMs,
          busy: loop.busy, guestQuotaGate: error.guestQuotaGate === true,
          toolLoop: { stage: loop.stage, outcome: loop.outcome } }
      })
    }
    await this.recordBug({ step: "chat-dispatch", outcome: "failed",
      code: snapshot.code, challenge: snapshot.challenge,
      counts: snapshot.counts, viewport: snapshot.viewport,
      pageFingerprint: snapshot.fingerprint, dispatchCount: null })
  }
  // Own tab per conversation (F6): a warm completed probe tab, else
  // a new tab in the same isolated context. The connected anchor
  // is sign-in/catalogue only and is never handed to a conversation.
  async openConversationPage(profile, pool, signal) {
    const warm = pool.acquireWarm()
    if (warm) return warm
    const context = this.contexts.get(profile)
    if (context) { assertTabBudget(context); return context.newPage() }
    if (this.reuseConnectedTab) {
      const anchor = await this.connectedPage(profile, signal)
      assertTabBudget(anchor.context())
      return anchor.context().newPage()
    }
    const opened = await this.context(profile)
    assertTabBudget(opened)
    return opened.newPage()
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
  async claimManualEntry(pool, entry, keys, signal) {
    let waiter = null
    try {
      for (;;) {
        if (entry.busy || entry.reservation)
          throw new Error("BROWSER_CONVERSATION_BUSY")
        entry.claimWaiters ??= []
        const head = entry.claimWaiters.find((candidate) => !candidate.settled)
        if (!head || head === waiter) {
          if (waiter) pool._removeWaiter(entry.claimWaiters, waiter)
          entry.busy = true
          entry.lastUsed = pool.clock()
          entry.fingerprint = digest(JSON.stringify([entry.agent, keys]))
          entry.inFlightKeys = [...keys]
          return pool._claimHandle("entry", entry, [])
        }
        if (!waiter) {
          pool._wakeEntryWaiter(entry)
          waiter = pool._enqueueWaiter(entry.claimWaiters, "entry-wait", { signal })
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
  async waitEntrySettled(entry, signal) {
    const deadline = Date.now()
      + Math.min(this.options.timeoutMs || 120_000, 30_000)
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
    try {
      return await this.bugOperation({ operation: "chat", stage: "chat-turn",
        model: this.bugModel(request?.model, profile),
        page: this.bugPage(profile),
        counts: { tools: Array.isArray(request?.tools) ? request.tools.length : 0,
          messageCount: Array.isArray(request?.messages) ? request.messages.length : 0 },
        retry: { dispatched: null } },
      () => this.#chatTurnInner(profile, request, signal, scope),
      { resultStage: (result) => result?.cached ? "chat-cached" : "chat-complete",
        resultCounts: (result) => ({
          dispatchCount: result?.dispatchCount ?? (result?.cached ? 0 : 1),
          answerCount: result?.answerCountAfter ?? 0 }) })
    } finally { lease?.release() }
  }
  async #chatTurnInner(profile, request, signal, scope = {}) {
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
    if (identity.key !== null && !validConversationKey(identity.key) || identity.agent && !/^[a-f0-9]{64}$/.test(identity.agent)) throw new Error("BROWSER_INVALID_CONVERSATION")
    // Arena dispatch boundary: routing decision over real mapped /
    // locked / challenge state before any claim, catalogue or tab
    // work. Fail-closed decisions dispatch nothing and carry the
    // decision (announced switch/fallback rides allowed results).
    const arenaStarted = Date.now()
    let arenaRouting = this.arenaRoutingDecision(
      profile, request, identity, toolPolicy)
    if (arenaRouting && !arenaRouting.dispatchAllowed) {
      await this.bugRecord({ operation: "arena-section", stage: "arena-routing",
        outcome: arenaRouting.code === "BROWSER_CAPTCHA_REQUIRED" ? "blocked" : "failed",
        durationMs: 0,
        model: { ...this.bugModel(identity.model, profile),
          section: arenaRouting.targetSection ?? null },
        error: new Error(arenaRouting.code || "ARENA_SECTION_UNMAPPED"),
        page: this.bugPage(profile), retry: { dispatched: false } })
      await this.recordBug({ step: "chat-routing",
        section: arenaRouting.targetSection ?? null,
        modelLabel: arenaRouting.modelLabel ?? null,
        outcome: "fail-closed", code: arenaRouting.code,
        challenge: arenaRouting.code === "BROWSER_CAPTCHA_REQUIRED",
        durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
      const error = new Error(
        `${arenaRouting.code}: ${arenaRouting.reason}`
        + (arenaRouting.mappingRequired
          ? `; ${arenaRouting.mappingRequired}` : "")
        + "; nothing was dispatched")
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
      try {
        applied = await applyArenaSectionSwitch({
          decision: arenaRouting,
          explicitChoice: arenaRouting.explicitChoice ?? null,
          currentSection: arenaRouting.currentSection ?? null,
          turnState: arenaRouting.turnState ?? "between-turns",
          switcher: this.arenaSectionSwitcher,
          announce: this.arenaSectionAnnouncer
        })
      } catch (error) {
        await this.recordBug({ step: "section-switch",
          section: arenaRouting.targetSection ?? null,
          modelLabel: arenaRouting.modelLabel ?? null,
          outcome: "fail-closed",
          code: error?.code || String(error?.message || "").split(":", 1)[0],
          durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
        throw error
      }
      await this.recordBug({ step: "section-switch",
        section: arenaRouting.targetSection ?? null,
        modelLabel: arenaRouting.modelLabel ?? null,
        outcome: "succeeded", code: null,
        durationMs: Date.now() - arenaStarted, dispatchCount: 0 })
      arenaRouting = applied.decision
    }
    requireChatMapping(this.selectors)
    // Scoped ui2- ids are canonical. A legacy ui- id migrates
    // exactly once through the live catalogue row whose value
    // hashes to it; ambiguous/unmapped legacy ids fail closed and
    // no model is substituted.
    if (classifyModelId(identity.model) === "legacy-v1") {
      const cached = this.catalogueContaining(profile, identity.model)
      const catalogue = cached ?? await this.catalogueFor(
        profile, identity.model, signal, { serialDiscovery: true })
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
    // tab for a request that could never dispatch. When a fresh
    // cached catalogue exists for this profile and no cached scope
    // contains the model, refuse here, before any claim. With no
    // cache, discovery still happens in-lane as before; cached
    // retries/continuations (non-seed shapes) bypass this exactly
    // as they bypass the catalogue.
    if (seedShape && this.cachedCatalogue(profile)
      && !this.catalogueContaining(profile, identity.model))
      throw new Error("BROWSER_MODEL_UNAVAILABLE")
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
          handle = await this.claimManualEntry(pool, scopeEntry, keys, opSignal)
          found = { entry: scopeEntry, toolResults: [], repairContinuation: true }
          break
        }
      }
      if (scopeEntry?.resumeEntry && !scopeEntry.busy
        && !scopeEntry.reservation && scopeEntry.model === identity.model
        && !scopeEntry.awaitingToolCallId) {
        handle = await this.claimManualEntry(pool, scopeEntry, keys, opSignal)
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
        handle = await this.claimManualEntry(pool, scopeEntry, keys, opSignal)
        found = { entry: scopeEntry,
          toolResults: scopeEntry.awaitingToolCallId ? [tail] : [],
          internalResume: true }
        break
      }
      try {
        handle = await pool.claim(identity, {
          signal: opSignal, onWait: (stage) => { holder.stage = stage }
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
            profile, identity, seedPrompt + this.toolInstructionsFor(null, toolPolicy), opSignal)
            .catch((reconcileError) => {
              if (reconcileError instanceof Error && Object.isExtensible(reconcileError))
                Object.defineProperties(reconcileError, { browserStage: { value: "reconcile-uncertain", configurable: true } })
              throw reconcileError
            })
          if (reconciled?.internalResume) {
            handle = await this.claimManualEntry(pool, reconciled.entry, keys, opSignal)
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
          throw this.tagStall(error, checkpoint)
        // R5: never reconcile concurrently with the in-flight
        // original turn. Wait bounded for it to settle, then loop
        // back to claim (cached if it completed, reconcile if it
        // settled uncertain); at the bound the refusal stands.
        if (entry.busy) {
          if (!await this.waitEntrySettled(entry, opSignal))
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
        await previous.catch(() => {})
        try {
          if (entry.busy) {
            // Another reconciler/turn took the entry while we
            // queued; loop back through claim instead of racing it.
            if (!await this.waitEntrySettled(entry, opSignal))
              throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
            continue
          }
          // Pool-routed reconcile handle: release wakes FIFO
          // waiters. Reconciliation dispatches nothing itself; a
          // resumed internal dispatch re-claims normally below.
          let reconcileHandle
          try {
            reconcileHandle = await this.claimManualEntry(pool, entry, keys, opSignal)
          } catch (claimError) {
            if (!String(claimError?.message || "").startsWith("BROWSER_CONVERSATION_BUSY"))
              throw claimError
            if (!await this.waitEntrySettled(entry, opSignal))
              throw this.tagStall(new Error("BROWSER_TURN_UNCERTAIN"), checkpoint)
            continue
          }
          let reconciled
          try {
            reconciled = await this.reconcileCheckpoint({
              profile, identity, entry, page: entry.page, checkpoint,
              prompt: entry.currentPrompt ?? null
            })
          } finally { reconcileHandle.release() }
          if (reconciled.outcome === "landed") {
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
            this.assertInternalResumable(entry, keys, reconciled.checkpoint)
            entry.submitted = false
            entry.resumeDraft = true
            pool.clearUncertain(keys, identity.agent, identity.model)
            continue
          }
          if (reconciled.outcome === "site-refused") {
            entry.submitted = false
            pool.clearUncertain(keys, identity.agent, identity.model)
            throw this.tagStall(new Error(
              "BROWSER_SITE_ERROR: the website refused the submitted turn; nothing was replayed"),
              reconciled.checkpoint)
          }
          throw this.tagStall(error, checkpoint)
        } finally {
          releaseChain()
          if (this.reconcileChains.get(chainKey) === chainPromise)
            this.reconcileChains.delete(chainKey)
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
      let page = entry.page ?? null
      if (!page) {
        signal?.throwIfAborted()
        holder.stage = "catalogue"
        try {
          available = await this.catalogueFor(profile, identity.model, signal, { serialDiscovery: true })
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
              signal, { serialDiscovery: true })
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
              dispatchState: "uncertain", signal
            })
            checkpoint = paused.checkpoint
          }
          const reconciled = await this.reconcileCheckpoint({
            profile, identity, entry, page, checkpoint, prompt: null
          })
          if (reconciled.outcome === "landed") {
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
            throw this.tagStall(new Error(
              "BROWSER_SITE_ERROR: the website refused the submitted turn; nothing was replayed"),
              reconciled.checkpoint)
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
          if (this.selectors.modelTrigger && model.value !== null)
            await selectModel(page, this.selectors, model,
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
              await freshChat(page, this.site, this.selectors, { signal })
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
                dispatchState: "not-dispatched", signal
              })
              checkpoint = paused.checkpoint
              await freshChat(page, this.site, this.selectors, { signal })
            }
          }
          if (!available)
            available = await this.catalogueFor(profile, identity.model, signal,
              { serialDiscovery: true })
          model = this.resolveCatalogueModel(available, identity.model)
          if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
          model = { ...model, labelUnique: [...available.values()].filter((m) => m.name === model.name).length === 1 }
          browserStage = holder.stage = "select-model"
          signal?.throwIfAborted()
          try {
            if ((this.selectors.modelSelect || this.selectors.modelTrigger)
              && model.value !== null)
              await selectModel(page, this.selectors, model, { signal })
          } catch (error) {
            if (!String(error?.message || "").startsWith("BROWSER_MODEL_UNAVAILABLE")) throw error
            this.invalidateCatalogues(profile)
            browserStage = holder.stage = "conversation-catalogue"
            const models = this.cacheCatalogue(profile,
              await discoverModels(page, this.site, this.selectors, this.discoveryOptions({ signal })))
            model = this.resolveCatalogueModel(models, identity.model)
            if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
            model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
            browserStage = holder.stage = "select-model"
            signal?.throwIfAborted()
            await selectModel(page, this.selectors, model, { signal })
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
              await assertReady(page, this.site, this.selectors, { signal })
              await assertAnswerHistory(page, this.selectors, entry.answerHashes, { answerCount: entry.answers })
              const models = await this.catalogueFor(profile, entry.model, signal, { serialDiscovery: true })
              model = this.resolveCatalogueModel(models, entry.model)
              if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE")
              model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
              if (this.selectors.modelSelect && model.value !== null) await selectModel(page, this.selectors, model, { preserveCurrent: true, signal })
              if (this.selectors.modelTrigger && model.value !== null) {
                await selectModel(page, this.selectors, model,
                  { preserveCurrent: true, allowAbsentTrigger: entry.answers > 0, signal })
                await assertAnswerHistory(page, this.selectors, entry.answerHashes, { answerCount: entry.answers })
              }
              break
            } catch (error) {
              const code = String(error?.message || "").split(":", 1)[0]
              if (durable && attempt === 0 && error?.challengeWaiting) {
                const paused = await this.pauseChallenge({
                  profile, identity, entry, page, checkpoint,
                  dispatchState: "not-dispatched", signal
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
        browserStage = holder.stage = "preflight"
        let verdict = await this.turnPreflight(page, profile, identity, signal,
          { expectedDrafts })
        if (!verdict.ok && verdict.code === "BROWSER_CAPTCHA_REQUIRED" && parallel) {
          this.notifyPause(true, entry, "preflight")
          const cleared = await waitChallengeClear(page, {
            timeoutMs: this.options.captchaWaitMs || CAPTCHA_WAIT_MS, signal,
            onChallenge: (active) => this.noteChallenge(profile, active, page)
          })
          this.notifyPause(false, entry, "preflight")
          if (!cleared) throw captchaError("preflight")
          verdict = await this.turnPreflight(page, profile, identity, signal,
            { expectedDrafts })
        } else if (!verdict.ok && verdict.code === "BROWSER_CAPTCHA_REQUIRED" && durable) {
          const paused = await this.pauseChallenge({
            profile, identity, entry, page, checkpoint,
            dispatchState: "not-dispatched", signal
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
        // per turn step in diagnostics/maxrouter-bugs.jsonl — site,
        // step, model identity hash, timing, error class, page-state
        // fingerprint/counts, outcome; never prompt/answer content,
        // credentials or personal data. Best-effort: a monitor write
        // failure never breaks the turn.
        turnRecorder = createTurnEventRecorder({
          site: this.site.id,
          modelId: model?.id ?? identity.model,
          sink: (event) => this.bugRecord(event)
        })
        turnRecorder.record("model-selected", { outcome: "ok",
          timeoutMs: this.options.timeoutMs || 120_000 })
        browserStage = holder.stage = "send-and-wait"
        const captchaWaitMs = this.options.captchaWaitMs || CAPTCHA_WAIT_MS
        const stallDeadline = this.stallNow() + captchaWaitMs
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
                              deadline: this.stallNow() + captchaWaitMs
                            },
                            lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
                          })
                    })().catch((error) => {
                      this.lastCheckpointError = String(error?.message || error).slice(0, 200)
                    })
                  }
                },
                beforeSubmit: parallel
                  ? async () => { holder.stage = "dispatch-gate"; try { await this.probeDispatchGate(profile, signal) } finally { holder.stage = "send-and-wait" } }
                  : async () => {
                      holder.stage = "dispatch-gate"
                      try {
                        await this.pacingWait(profile, identity, signal)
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
            const uncertainCode = ["BROWSER_RESPONSE_TIMEOUT", "BROWSER_TURN_UNCERTAIN", "BROWSER_SITE_ERROR"].includes(code)
            if (durable && (challenge || uncertainCode && entry.submitted)) {
              let current = await this.lookupCheckpoint(profile, identity) || checkpoint
              if (entry.submitted && current.phase === "dispatch-pending")
                current = await this.checkpointTransition(
                  profile, identity, current, "dispatched-uncertain")
              if (challenge) {
                const remaining = stallDeadline - this.stallNow()
                if (remaining <= 0)
                  throw this.tagStall(stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
                    checkpointId: current.checkpointId, challengeWaiting: true
                  }), current, { challengeWaiting: true })
                const paused = await this.pauseChallenge({
                  profile, identity, entry, page, checkpoint: current,
                  dispatchState: entry.submitted ? "uncertain" : "not-dispatched",
                  signal, waitMs: remaining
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
                  if (uncertainCode
                    && String(reconcileError?.message || "").startsWith("BROWSER_TURN_UNCERTAIN")
                    && reconcileError.reconcileEvidence?.answers
                      > (entry.answersAtDispatch ?? entry.answers))
                    throw this.tagStall(error, current)
                  throw reconcileError
                })
                if (reconciled.outcome === "landed") {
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
                  throw this.tagStall(new Error(
                    "BROWSER_SITE_ERROR: the website refused the submitted turn; nothing was replayed"),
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
        turnRecorder?.record("turn-outcome", {
          outcome: /UNCERTAIN|RESPONSE_TIMEOUT/.test(outcomeCode) ? "uncertain" : "error",
          errorClass: /^[A-Z][A-Z0-9_]{2,63}$/.test(outcomeCode) ? outcomeCode : null
        })
        this.noteHardStop(error, profile, identity)
        if (error?.notDispatched && entry) entry.submitted = false
        await entry?.stallPersistPromise?.catch(() => {})
        if (error instanceof Error && Object.isExtensible(error)) {
          Object.defineProperties(error, {
            browserStage: { value: browserStage, configurable: true },
            dispatchAttempted: { value: entry?.submitted === true, configurable: true }
          })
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
      return await this.parallelProbe(profile, trackedOperation, signal, opSignal)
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
      entry.answers = Math.max(entry.answers, reconciled.checkpoint.history.answerCount)
      const hash = digest(text)
      if (entry.answerHashes.at(-1) !== hash) appendAnswerHash(entry, hash)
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
      entry.answers = Math.max(entry.answers, reconciled.checkpoint.history.answerCount)
      if (entry.answerHashes.at(-1) !== digest(text))
        appendAnswerHash(entry, digest(text))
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
    return this.bugOperation({ operation: "tool-loop", stage: "tool-turn",
      model: this.bugModel(entry?.model),
      counts: { tools: Array.isArray(toolPolicy?.tools) ? toolPolicy.tools.length : 0 },
      retry: { dispatched: entry?.submitted === true ? true : null } },
    () => this.#completeToolTurnInner(args),
    { resultStage: (result) => result?.toolCall ? "tool-call" : "tool-final",
      resultCounts: (result) => ({ dispatchCount: result?.dispatchCount ?? 0,
        repairCount: (entry?.toolTurnState?.markerRepairs ?? 0)
          + (entry?.toolTurnState?.guardRepairs ?? 0)
          + (entry?.toolTurnState?.ackRepairs ?? 0) }) })
  }
  async #completeToolTurnInner({ page, pool, entry, keys, prompt, toolPolicy, sendOptions,
    checkpointContext = null, toolResultDelivery: delivery = null,
    toolResultContent = null, instructions = "" }) {
    this.guardStateFor(entry)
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
        resumable: { value: true, configurable: true }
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
        text = await this.sendTurn(page, {
          ...sendOptions, prompt: nextPrompt,
          expectedDrafts: [...new Set([
            ...(sendOptions.expectedDrafts ?? []), priorPrompt, nextPrompt
          ].filter((draft) => typeof draft === "string" && draft.trim()))],
          expectedAnswers: entry.answers,
          expectedAnswerHashes: [...entry.answerHashes]
        })
      }
      state.pending = null
      state.pendingPrompt = null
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
            "No tool was executed. Reply with exactly this one line and nothing else:\n" +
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
      entry.toolTurnState = null
      pool.complete(entry, keys, text, assistantMessage)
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
    // sendChat re-checks via assertReady, but refuse before reading
    // the page at all on an incomplete map.
    requireChatMapping(this.selectors)
    return sendChat(page, this.site, this.selectors, options)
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
        const models = await this.models(profile, signal)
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
            await freshChat(page, this.site, this.selectors, { signal }).catch(() => {})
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
    if (closed && entry?.checkpointId) {
      const checkpoint = await this.store().load(this.site.id, entry.checkpointId)
        .catch(() => null)
      if (checkpoint && !["paused-challenge", "paused-login", "dispatched-uncertain"].includes(checkpoint.phase)) {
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
      await Promise.race([Promise.allSettled([...this.inflight]),
        new Promise((resolve) => setTimeout(resolve, 15_000).unref?.())])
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
    await Promise.race([settling, new Promise((resolve) => setTimeout(resolve, 15_000).unref?.())])
    // Teardown is bounded too: a hung launch or context close must
    // not hang host shutdown forever. State is cleared regardless;
    // a still-closing browser keeps its profile lock, so a later
    // launch of that profile fails precisely instead of sharing it.
    const teardown = (async () => {
      await Promise.allSettled([...this.starting.values()])
      await Promise.allSettled([...this.pools.values()].map((pool) => pool.dispose()))
      await Promise.allSettled([...this.contexts.values()].map((context) => context.close()))
    })()
    await Promise.race([teardown,
      new Promise((resolve) => setTimeout(resolve, 15_000).unref?.())])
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
    this.shared.lastDiscoveryError = null
  }
}
