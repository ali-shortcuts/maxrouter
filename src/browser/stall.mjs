// Pause-notify-resume and explicit degradation (lane 7).
//
// Owner requirement: an agent mid-coding-task must never get stuck
// on a CAPTCHA/challenge and ruin the project. A challenge may
// PAUSE the agent; it must never destroy or lose work. The rules
// implemented here, on top of checkpoint.mjs:
//
// - Detection before send, during generation, or after a dispatch
//   whose outcome is uncertain all converge on the same shape:
//   persist the paused checkpoint FIRST, surface the already-open
//   visible browser to the human, notify once with a sanitized
//   actionable payload, then wait bounded-ly for the human to clear
//   it. The challenge is never solved, bypassed, clicked or hidden.
// - If the host cannot wait (its own timeout/abort) or the human
//   window expires, the failure is an explicitly coded RESUMABLE
//   error carrying the checkpoint ID, not a generic cancellation
//   that orphans the task. The checkpoint on disk is the resume
//   point either way; host restart loses nothing.
// - Clearance needs two consecutive clear reads (one clear read can
//   be a widget remount), then the exact conversation/turn resumes.
// - An uncertain dispatched turn is NEVER resent. Reconciliation
//   reads evidence: a landed stable answer completes the turn, an
//   exact draft still in the composer proves nothing dispatched, a
//   site refusal fails resumable, anything else keeps the precise
//   uncertainty refusal.
// - The durable internal phase (kind/counts/prompt hash) rides
//   every pause/reconcile/switch/rebind unchanged: it is what
//   distinguishes a landed marker/guard repair answer from a host
//   final after a restart, and it is never laundered into a host
//   turn by a switch or profile rebind.
// - Degradation is explicit, never silent: the owner chooses to
//   wait for clearance OR to switch the agent to another
//   already-connected site/model with a handoff summary. There is
//   no automatic failover and no silent model substitution anywhere
//   in this module; a switch without an explicit owner decision
//   object fails closed, and an uncertain or in-flight dispatched
//   turn is never carried to another site even explicitly — it is
//   reconciled from evidence first, so it cannot be replayed.

import { siteById } from "./sites.mjs"
import { digest } from "./conversations.mjs"
import { checkpointError, verifyResume, requiresReconciliation, CHECKPOINT_TRANSITIONS } from "./checkpoint.mjs"
import { classifyFailure } from "./hardening.mjs"
import { reconcileStableMs, RECONCILE_MIN_READS } from "./turn-deadline.mjs"

export const STALL_CODES = Object.freeze([
  "BROWSER_STALL_PAUSED_RESUMABLE",
  "BROWSER_SWITCH_NOT_EXPLICIT",
  "BROWSER_SWITCH_TARGET_NOT_READY",
  "BROWSER_SWITCH_SAME_TARGET",
  "BROWSER_HANDOFF_INVALID"
])
export const DEFAULT_CHALLENGE_WAIT_MS = 300_000
export const MAX_CHALLENGE_WAIT_MS = 900_000
export const MIN_CHALLENGE_POLL_MS = 250
export const MAX_HANDOFF_BYTES = 16_384

export function stallError(code, { checkpointId = null, challengeWaiting = false, detail = null } = {}) {
  const guidance = {
    BROWSER_STALL_PAUSED_RESUMABLE: "the task is paused at a durable checkpoint and resumes exactly where it stopped; solve the website check yourself in the open plugin browser window, then resume. Nothing was resent, substituted or discarded",
    BROWSER_SWITCH_NOT_EXPLICIT: "switching site/model requires an explicit owner decision; no automatic failover was performed",
    BROWSER_SWITCH_TARGET_NOT_READY: "the switch target must already be connected and pass preflight; connect it explicitly first",
    BROWSER_SWITCH_SAME_TARGET: "the switch target is the current site and model; there is nothing to switch to",
    BROWSER_HANDOFF_INVALID: "the handoff summary must be bounded text supplied by the host composition"
  }[code]
  const error = new Error(`${code}: ${detail ?? guidance}`)
  Object.defineProperties(error, {
    resumable: { value: true, configurable: true },
    // A stall never retries, resends or fails over by itself; the
    // owner clears, waits out pacing, or explicitly switches.
    automaticRetry: { value: false, configurable: true },
    checkpointId: { value: checkpointId, configurable: true },
    ...(challengeWaiting ? { challengeWaiting: { value: true, configurable: true } } : {})
  })
  return error
}

const DISPATCH_STATES = new Set(["not-dispatched", "dispatched", "uncertain"])
const STALL_AT_PHASES = new Set([
  "before-send", "during-generation", "after-dispatch-uncertain", "between-turns"
])
// A misspelled/unknown dispatch state is not proof the send never
// happened: it fails closed as uncertain (reconciliation required),
// never as not-dispatched.
function normalizeDispatchState(value) {
  return DISPATCH_STATES.has(value) ? value : "uncertain"
}
const DISPATCH_SEVERITY = { "not-dispatched": 0, dispatched: 1, uncertain: 2 }
function mostSevereDispatchState(...states) {
  return states.map(normalizeDispatchState)
    .sort((a, b) => DISPATCH_SEVERITY[b] - DISPATCH_SEVERITY[a])[0]
}
// The dispatch state a checkpoint itself proves. An uncertain phase
// or stall record can never be downgraded by a later pause/resume.
function checkpointDispatchState(checkpoint) {
  if (checkpoint?.phase === "dispatched-uncertain") return "uncertain"
  return DISPATCH_STATES.has(checkpoint?.stall?.dispatchState)
    ? checkpoint.stall.dispatchState : "not-dispatched"
}
function atPhaseFor(dispatchState) {
  return dispatchState === "not-dispatched" ? "before-send"
    : dispatchState === "dispatched" ? "during-generation"
    : "after-dispatch-uncertain"
}
// The store is authoritative: a stale checkpoint object held by the
// caller must not erase uncertainty (or terminal state) recorded on
// disk since it was read.
async function loadCurrentCheckpoint(store, checkpoint) {
  if (!store || typeof store.load !== "function"
    || !checkpoint?.siteId || !checkpoint?.checkpointId)
    return checkpoint
  return store.load(checkpoint.siteId, checkpoint.checkpointId, { allowExpired: true })
}
// Move a checkpoint to a target phase through legal transition
// edges only. Some stall sequences have no direct edge (a challenge
// after a 429 failed-resumable stop or a paused-login, a landed
// answer reconciled from paused-login): route through intermediate
// phases WITHOUT clearing the stall record, so dispatch uncertainty
// survives a crash between writes and can never be laundered into a
// resendable state. Terminal checkpoints have no path and fail
// closed with the precise conflict; nothing is resurrected.
async function transitionViaLegalPath(store, checkpoint, targetPhase, patch = {}) {
  if (checkpoint.phase === targetPhase)
    return store.update(checkpoint.siteId, checkpoint.checkpointId, (next) => {
      Object.assign(next, patch)
    })
  const queue = [[checkpoint.phase]]
  const seen = new Set([checkpoint.phase])
  let path = null
  while (queue.length && !path) {
    const candidate = queue.shift()
    for (const nextPhase of CHECKPOINT_TRANSITIONS[candidate[candidate.length - 1]] ?? []) {
      if (seen.has(nextPhase)) continue
      const extended = [...candidate, nextPhase]
      if (nextPhase === targetPhase) { path = extended; break }
      seen.add(nextPhase)
      queue.push(extended)
    }
  }
  if (!path)
    throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
      `phase transition ${checkpoint.phase} -> ${targetPhase} is not allowed; an uncertain turn is reconciled, never resent`)
  let current = checkpoint
  for (const phase of path.slice(1, -1))
    current = await store.transition(current.siteId, current.checkpointId, phase, {})
  return store.transition(current.siteId, current.checkpointId, targetPhase, patch)
}

// Classify any turn failure into stall terms so the runtime can
// checkpoint and present it uniformly. dispatchState is the
// caller's proof about the send: "not-dispatched" only when the
// send provably never happened, "dispatched" when submission is
// confirmed, otherwise "uncertain".
export function classifyStall(error, { dispatchState = "uncertain" } = {}) {
  dispatchState = normalizeDispatchState(dispatchState)
  // Only a bounded machine code at the head of the message may ride
  // through as the code; raw error text (page text, URLs, secrets)
  // is never echoed into diagnostics.
  const head = typeof error?.message === "string"
    ? error.message.match(/^([A-Z][A-Z0-9_]{2,63})(?::|\s|$)/) : null
  const code = head ? head[1] : "BROWSER_OPERATION_FAILED"
  const challenge = code === "BROWSER_CAPTCHA_REQUIRED" || error?.challengeWaiting === true
  const kind = challenge ? "challenge"
    : code === "BROWSER_SESSION_EXPIRED" ? "login-expired"
    : code === "BROWSER_LOGIN_REQUIRED" ? "login-required"
    : code === "BROWSER_SESSION_TAB_CLOSED" || code === "BROWSER_PREFLIGHT_TAB_CLOSED" ? "session-tab-closed"
    : error?.hostAborted || code === "BROWSER_CANCELLED" ? "host-timeout"
    : code === "BROWSER_SITE_ERROR" || code === "BROWSER_RATE_LIMITED" || code === "BROWSER_ACCESS_DENIED" ? "site-error"
    : "unknown"
  const atPhase = dispatchState === "not-dispatched" ? "before-send"
    : dispatchState === "dispatched" ? "during-generation"
    : "after-dispatch-uncertain"
  // Deterministic/transient/human/uncertain taxonomy
  // (hardening.mjs). Classification only: it never enables an
  // automatic retry, resend or failover.
  const { failureClass, retryGuidance } =
    classifyFailure(error, { dispatchState })
  return {
    kind, atPhase, dispatchState,
    code: code || "BROWSER_OPERATION_FAILED",
    // Every classified stall is resumable from its checkpoint; the
    // distinction that matters is whether reconciliation must run
    // before any new dispatch.
    resumable: true,
    requiresReconciliation: dispatchState === "uncertain",
    challengeWaiting: challenge,
    // Closed owner-action set. A 403/429 without a visible
    // challenge is a coded stop (pacing/backoff before an explicit
    // next attempt), never a challenge wait; a 403 carrying a
    // visible challenge waits for the human. Nothing auto-retries.
    action: challenge ? "solve-in-browser"
      : kind === "login-expired" || kind === "login-required" ? "manual-relogin"
      : "stop",
    automaticRetry: false,
    failureClass, retryGuidance
  }
}

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  // Awaited bound: keep the timer ref'd. An unref'd bound lets the
  // event loop drain while this promise is still unsettled.
  signal?.addEventListener("abort", () => {
    clearTimeout(timer)
    reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
  }, { once: true })
})

// Pause on a visible challenge and wait for the human to clear it.
// Persists the paused checkpoint BEFORE surfacing/waiting, so a
// host timeout, crash or restart during the wait still resumes
// from exactly this state. Returns { cleared, waitedMs, surfaced,
// checkpoint } on clearance; throws BROWSER_STALL_PAUSED_RESUMABLE
// (tagged resumable + checkpointId + challengeWaiting) when the
// bounded human window expires or the host aborts the wait.
export async function pauseForChallenge({
  store, checkpoint, page = null, probeChallenge, notify = null,
  waitMs = DEFAULT_CHALLENGE_WAIT_MS, pollMs = 500,
  dispatchState = "not-dispatched", atPhase = null,
  signal = null, clock = Date.now, sleep = defaultSleep
} = {}) {
  if (!store || !checkpoint) throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { detail: "a checkpoint store and checkpoint are required to pause safely" })
  if (typeof probeChallenge !== "function")
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: checkpoint.checkpointId, detail: "a read-only challenge probe is required" })
  // Non-finite caller values fall back to the bounded defaults: a
  // NaN wait must not make the durable pause itself fail validation
  // (NaN deadline) or wait unbounded-ly.
  const boundedWait = Number.isFinite(waitMs)
    ? Math.min(Math.max(0, waitMs), MAX_CHALLENGE_WAIT_MS)
    : DEFAULT_CHALLENGE_WAIT_MS
  const boundedPoll = Number.isFinite(pollMs)
    ? Math.max(MIN_CHALLENGE_POLL_MS, pollMs) : 500
  const rawStartedAt = clock()
  const startedAt = Number.isFinite(rawStartedAt)
    ? Math.floor(rawStartedAt) : Date.now()
  const deadline = startedAt + Math.floor(boundedWait)
  const now = () => {
    const value = clock()
    return Number.isFinite(value) ? value : Date.now()
  }
  // A wedged surface/notify/probe/sleep must never wedge the pause:
  // each await races a real timer (capped, and never past the human
  // deadline) plus the host abort. The checkpoint is already durable
  // before any of these run, so abandoning a wedged call and ending
  // resumable loses nothing. Abandoned promises keep a catch handler
  // so a late rejection is never unhandled.
  const boundedCall = (invoke, capMs, clampToDeadline = true) => new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      resolve(result)
    }
    const onAbort = () => finish({ status: "aborted" })
    const remaining = deadline - now()
    const budget = Math.max(0, clampToDeadline ? Math.min(capMs, remaining) : capMs)
    const timer = setTimeout(() => finish({ status: "timeout" }), budget)
    if (signal?.aborted) { finish({ status: "aborted" }); return }
    // Zero budget means the human window already expired: the
    // side effect (surface/notify/probe) must not run at all,
    // not merely be abandoned after it started.
    if (budget <= 0) { finish({ status: "timeout" }); return }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    Promise.resolve().then(invoke).then(
      (value) => finish({ status: "ok", value }),
      (error) => finish({ status: "error", error }))
  })
  // Uncertainty recorded on the checkpoint (or a bogus caller state)
  // can never be downgraded by this pause: clearance then returns to
  // dispatched-uncertain for reconciliation, never to a resend.
  const current = await loadCurrentCheckpoint(store, checkpoint)
  dispatchState = mostSevereDispatchState(
    dispatchState, checkpointDispatchState(checkpoint),
    checkpointDispatchState(current))
  const phase = STALL_AT_PHASES.has(atPhase) && dispatchState !== "uncertain"
    ? atPhase : atPhaseFor(dispatchState)

  // 1. Durable pause first: work is safe before anything else.
  //    Legal-path routing covers a challenge after a 429 stop
  //    (failed-resumable) or a re-login pause (paused-login), which
  //    have no direct paused-challenge edge.
  const paused = await transitionViaLegalPath(store, current, "paused-challenge", {
    stall: {
      kind: "challenge", atPhase: phase, dispatchState,
      since: current.phase === "paused-challenge"
        ? current.stall?.since ?? startedAt : startedAt,
      deadline
    },
    lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
  })

  // 2. Surface the already-open visible browser. bringToFront only:
  //    never navigate, never click, never touch the challenge.
  let surfaced = false
  if (page && !page.isClosed?.() && typeof page.bringToFront === "function") {
    const result = await boundedCall(() => page.bringToFront(), 5_000)
    surfaced = result.status === "ok"
  }

  // 3. Notify once, sanitized: IDs, codes and the owner action only.
  //    No URL, page text, prompt or transcript ever rides this.
  if (typeof notify === "function") {
    // A broken or wedged notification surface must not lose the pause.
    await boundedCall(() => notify(Object.freeze({
        type: "challenge-paused",
        siteId: paused.siteId,
        modelId: paused.modelId,
        checkpointId: paused.checkpointId,
        code: "BROWSER_CAPTCHA_REQUIRED",
        atPhase: phase,
        dispatchState,
        surfaced,
        deadline,
        action: "solve-in-browser",
        automaticRetry: false,
        message: "The website is showing a CAPTCHA/bot check. The agent is paused at a durable checkpoint; solve it yourself in the open plugin browser window and the task resumes exactly where it stopped. Nothing was resent or discarded."
      })), 5_000)
  }

  // 4. Wait for clearance: two consecutive clear reads, respectful
  //    polling, bounded human window, host abort stays resumable.
  //    The iteration cap is a second bound: a sleep/clock pair that
  //    never advances time cannot spin this loop forever.
  let clearReads = 0
  const maxPollIterations = Math.ceil(boundedWait / boundedPoll) + 4
  for (let iteration = 0; ; iteration++) {
    if (signal?.aborted || iteration > maxPollIterations)
      throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: paused.checkpointId, challengeWaiting: true })
    // A wedged probe is unreadable health (still challenged), never
    // clearance and never a hang: it is abandoned at its cap and the
    // bounded window still ends resumable.
    const probe = await boundedCall(() => probeChallenge(), 10_000)
    if (probe.status === "aborted")
      throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: paused.checkpointId, challengeWaiting: true })
    const present = probe.status === "ok" ? probe.value : true
    // Only a literal false is a clear read. A non-boolean result
    // (null/undefined/0 from a wedged or reshaped probe) is
    // unreadable health, never clearance.
    if (present === false) {
      clearReads++
      if (clearReads >= 2) break
    } else clearReads = 0
    if (now() >= deadline)
      throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: paused.checkpointId, challengeWaiting: true })
    const sleepMs = Math.min(boundedPoll, Math.max(1, deadline - now()))
    const slept = await boundedCall(() => sleep(sleepMs, signal), sleepMs + 5_000, false)
    if (slept.status !== "ok")
      throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: paused.checkpointId, challengeWaiting: true })
  }

  // 5. Exact resume: back to the phase the dispatch state dictates.
  //    The store is authoritative over the pause-time copy: the wait
  //    is long, and uncertainty (or a login pause, or a terminal
  //    move) recorded by another writer mid-wait must never be
  //    laundered into a dispatchable phase by clearance.
  const currentAfterWait = await loadCurrentCheckpoint(store, paused)
  dispatchState = mostSevereDispatchState(
    dispatchState, checkpointDispatchState(paused),
    checkpointDispatchState(currentAfterWait))
  if (currentAfterWait.phase !== "paused-challenge"
    && dispatchState !== "uncertain")
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
      checkpointId: paused.checkpointId, challengeWaiting: true,
      detail: "the checkpoint moved while waiting for clearance; it is preserved exactly as recorded and nothing was resent"
    })
  const resumePhase = dispatchState === "uncertain" ? "dispatched-uncertain"
    : currentAfterWait.pendingToolCall ? "awaiting-tool-result" : "ready"
  // Clearance proves the challenge is gone, not that a confirmed
  // dispatched turn landed. Retain the dispatched stall record so
  // the resume phase stays reconciliation-gated (verifyResume /
  // switch / new dispatch) until tab evidence records the outcome;
  // only a provably undispatched turn clears cleanly.
  const resumed = await transitionViaLegalPath(store, currentAfterWait, resumePhase, {
    stall: dispatchState === "dispatched" ? {
      kind: "challenge", atPhase: "during-generation",
      dispatchState: "dispatched",
      since: currentAfterWait.stall?.since ?? startedAt, deadline: null
    } : null,
    lastErrorCode: dispatchState === "dispatched"
      ? "BROWSER_CAPTCHA_REQUIRED" : null
  })
  return { cleared: true, waitedMs: Math.max(0, now() - startedAt), surfaced, checkpoint: resumed, resumePhase }
}

// Reconcile a turn whose dispatch outcome is uncertain, from tab
// evidence only. inspect() returns the inspectTurnState shape
// ({ answers, lastAnswer, busy, challenge, errors, composerValue })
// or null. The landed answer text is returned to the caller and
// only its hash is checkpointed. Nothing here ever resends.
export async function reconcileAfterStall({
  store, checkpoint, inspect, expectedAnswers = 0, draftHash = null, clock = Date.now,
  sleep = defaultSleep
} = {}) {
  if (typeof inspect !== "function")
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: checkpoint?.checkpointId, detail: "a read-only tab inspector is required to reconcile" })
  const uncertain = (state = null) => {
    const error = new Error("BROWSER_TURN_UNCERTAIN: the previous turn may already have been sent; it will not be replayed or carried to another site. Inspect the website tab and reconcile it from evidence before any switch or new dispatch")
    Object.defineProperties(error, {
      resumable: { value: true, configurable: true },
      automaticRetry: { value: false, configurable: true },
      checkpointId: { value: checkpoint.checkpointId, configurable: true },
      // Counts/flags only: lets the in-call caller keep its precise
      // final-gate code when an answer element landed but terminal
      // proof failed, vs a generic no-answer timeout.
      reconcileEvidence: { value: state ? Object.freeze({
        answers: state.answers, errors: state.errors ?? 0,
        done: state.done ?? null, busy: state.busy === true
      }) : null, configurable: true }
    })
    return error
  }
  // The stored checkpoint is authoritative over a stale caller
  // copy (restart rehydration, a pause recorded since the read).
  const current = await loadCurrentCheckpoint(store, checkpoint)
  const state = await inspect().catch(() => null)
  if (!state) throw uncertain()
  if (state.challenge) {
    // Still challenged: stay paused, evidence is not readable yet.
    // Legal-path routing also upgrades a paused-login/failed stop
    // to the challenge pause with uncertainty intact.
    await transitionViaLegalPath(store, current, "paused-challenge", {
      stall: { kind: "challenge", atPhase: "after-dispatch-uncertain", dispatchState: "uncertain", since: clock(), deadline: null },
      lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
    }).catch(() => {})
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: checkpoint.checkpointId, challengeWaiting: true })
  }
  // Landed proof is exact: one dispatched turn produces exactly one
  // new answer, with no visible site error and (when the reviewed
  // map has a terminal marker) that marker still present. A surplus
  // answer column, an error banner beside the answer, or a vanished
  // done marker is ambiguous evidence — reconciliation must keep
  // the uncertainty refusal, never convert the send path's precise
  // final-gate failure (SITE_ERROR / AMBIGUOUS / TIMEOUT) into a
  // cached success.
  // Stability proof (lane D): at least RECONCILE_MIN_READS reads
  // spanning the reconcile silence window, every read agreeing.
  // Two reads 400ms apart can both sit inside one burst pause: a
  // partial would be recorded as landed, or an exact draft declared
  // undispatched moments before a delayed submit lands and the
  // resume dispatch duplicates it. Elapsed time is the later of the
  // injected clock and real monotonic time, so a frozen test clock
  // cannot spin the loop and a fake sleep that advances the clock
  // still proves the span without real waiting.
  const proveStable = async (first, agrees) => {
    const windowMs = reconcileStableMs({ explicitDone: first.done === true })
    const clockStart = clock()
    const realStart = Date.now()
    let reads = 1
    let latest = first
    for (let iteration = 0; iteration < 64; iteration++) {
      const elapsed = Math.max(clock() - clockStart, Date.now() - realStart)
      if (reads >= RECONCILE_MIN_READS && elapsed >= windowMs) return latest
      await sleep(Math.min(250, Math.max(10, windowMs - elapsed)))
      latest = await inspect().catch(() => null)
      reads++
      if (!latest || !agrees(latest)) return null
    }
    return null
  }
  const landed = state.answers === expectedAnswers + 1 && state.lastAnswer
    && !state.busy && !state.errors && state.done !== false
    && !state.challenge
  if (landed) {
    const confirm = await proveStable(state, (read) =>
      read.answers === state.answers && !read.busy
      && read.lastAnswer === state.lastAnswer && !read.challenge
      && !read.errors && read.done !== false)
    if (confirm) {
      const answerHash = digest(state.lastAnswer)
      // Some paused phases have no direct completed edge
      // (paused-login, preflight, failed-resumable): route to the
      // exact resume phase first, stall record retained, then
      // record completion. The landed proof is unchanged.
      const completable = CHECKPOINT_TRANSITIONS[current.phase]?.includes("completed")
        ? current
        : await transitionViaLegalPath(store, current,
          current.pendingToolCall ? "awaiting-tool-result" : "ready", {})
      const completed = await store.update(completable.siteId, completable.checkpointId, (next) => {
        next.phase = "completed"
        next.stall = null
        next.lastErrorCode = null
        const priorAnswerCount = next.history.answerCount
        next.history.answerCount = Math.max(next.history.answerCount, state.answers)
        // The tail is a positional suffix: a repeated answer text
        // is still a new tail entry. Deduplicating by value left a
        // non-suffix tail that misaligns every later offset proof.
        // Append exactly when this landing grows the recorded
        // count, never twice for one landing reconciled again.
        if (state.answers > priorAnswerCount)
          next.history.answerHashes = [...next.history.answerHashes, answerHash].slice(-128)
      })
      // internalPhase is preserved on the completed checkpoint:
      // the caller must still tell a landed repair answer from a
      // host final (fail closed / resume), never guess.
      return { outcome: "landed", text: state.lastAnswer, answerHash,
        checkpoint: completed, internalPhase: completed.internalPhase ?? null }
    }
    throw uncertain(state)
  }
  const normalize = (text) => String(text ?? "").replace(/\r\n?/g, "\n").replace(/\s+$/, "")
  // Restart has no prompt text: the durable internal-phase prompt
  // hash alone proves the exact draft still in the composer.
  const effectiveDraftHash = draftHash
    ?? current.internalPhase?.promptHash ?? checkpoint.internalPhase?.promptHash ?? null
  if (effectiveDraftHash && state.answers === expectedAnswers && !state.busy
    && !state.errors && !state.challenge
    && typeof state.composerValue === "string"
    && digest(normalize(state.composerValue)) === effectiveDraftHash
    && await proveStable(state, (read) =>
      read.answers === expectedAnswers && !read.busy && !read.errors
      && !read.challenge && typeof read.composerValue === "string"
      && digest(normalize(read.composerValue)) === effectiveDraftHash)) {
    // Exact draft still in the composer, no answer, idle: dispatch
    // provably never happened (the challenge blocked it pre-send).
    // Ready with the pending tool call correlation intact is the
    // exact dispatchable resume of that same turn.
    const ready = await transitionViaLegalPath(store, current, "ready", {
      stall: null, lastErrorCode: null
    })
    return { outcome: "not-dispatched", checkpoint: ready,
      internalPhase: ready.internalPhase ?? null }
  }
  if (state.answers === expectedAnswers && !state.busy && state.errors > 0
    && !state.challenge
    && await proveStable(state, (read) =>
      read.answers === expectedAnswers && !read.busy && read.errors > 0
      && !read.challenge)) {
    // The site refused the submitted turn: terminal evidence, fail
    // resumable instead of poisoning every later resume as uncertain.
    const failed = await transitionViaLegalPath(store, current, "failed-resumable", {
      stall: { kind: "site-error", atPhase: "after-dispatch-uncertain", dispatchState: "dispatched", since: clock(), deadline: null },
      lastErrorCode: "BROWSER_SITE_ERROR"
    })
    return { outcome: "site-refused", checkpoint: failed,
      internalPhase: failed.internalPhase ?? null }
  }
  throw uncertain(state)
}

// Session expiry mid-task: preserve the checkpoint, guide the owner
// through manual re-login, and prove identity afterwards. Login is
// never automated and credentials are never collected here.
export async function pauseForRelogin({ store, checkpoint, kind = "login-expired", clock = Date.now } = {}) {
  if (!["login-expired", "login-required"].includes(kind))
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", { checkpointId: checkpoint?.checkpointId, detail: "re-login pause kind must be login-expired or login-required" })
  const current = await loadCurrentCheckpoint(store, checkpoint)
  // A re-login pause must never erase dispatch uncertainty: the most
  // severe state proven by the stored checkpoint or the caller's copy
  // is carried into the pause, so resume still requires tab-evidence
  // reconciliation instead of becoming a resend.
  const dispatchState = mostSevereDispatchState(
    checkpointDispatchState(checkpoint), checkpointDispatchState(current))
  const atPhase = dispatchState === "not-dispatched"
    ? "between-turns" : atPhaseFor(dispatchState)
  const lastErrorCode = kind === "login-expired"
    ? "BROWSER_SESSION_EXPIRED" : "BROWSER_LOGIN_REQUIRED"
  const paused = current.phase === "paused-login"
    && current.stall?.dispatchState === dispatchState
    ? current
    : await transitionViaLegalPath(store, current, "paused-login", {
      stall: {
        kind, atPhase, dispatchState,
        since: current.phase === "paused-login"
          ? current.stall?.since ?? clock() : clock(),
        deadline: null
      },
      lastErrorCode
    })
  return {
    action: "manual-relogin",
    checkpoint: paused,
    steps: Object.freeze([
      "open-connected-browser",       // the already-open isolated window
      "sign-in-manually",             // website's own flow or own-site cookie paste
      "run-preflight",                // prove session health before resuming
      "resume-from-checkpoint"        // exact history/plan/tool correlation
    ]),
    message: dispatchState === "uncertain"
      ? "The website session needs a manual sign-in. The task checkpoint is preserved, including the uncertain dispatched turn: after signing in, that turn is reconciled from tab evidence and is never resent."
      : "The website session needs a manual sign-in. The task checkpoint is preserved; after signing in and passing preflight, the agent resumes exactly where it stopped."
  }
}

// After manual re-login: same isolated profile resumes in place; a
// different profile (fresh cookie import) may only continue with an
// explicit owner rebind decision, and then honestly as a reseed
// from host history, never as pretend tab continuity.
export async function resumeAfterRelogin({
  store, checkpoint, profileId, preflight, messageKeys = [], modelId = null,
  ownerDecision = null, clock = null
} = {}) {
  const current = await loadCurrentCheckpoint(store, checkpoint)
  // Re-login proves identity, not dispatch outcome. An uncertain
  // turn (in the stored checkpoint or the caller's copy) stays
  // uncertain until reconcileAfterStall reads tab evidence; it is
  // never downgraded to a dispatchable phase here, in either the
  // same-profile or the profile-rebind path.
  if (checkpointDispatchState(checkpoint) === "uncertain"
    || checkpointDispatchState(current) === "uncertain")
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
      checkpointId: current.checkpointId,
      detail: "the previous turn's dispatch is uncertain; reconcile it from tab evidence before resuming. Re-login does not clear uncertainty and nothing was resent"
    })
  if (!preflight?.ok) {
    // Only a bounded machine code may ride into the diagnostic.
    const code = typeof preflight?.code === "string"
      && /^[A-Z][A-Z0-9_]{2,63}$/.test(preflight.code)
      ? preflight.code : "not run"
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
      checkpointId: current.checkpointId,
      detail: `preflight has not passed (${code}); the checkpoint stays paused and nothing was dispatched`
    })
  }
  // loadCurrentCheckpoint loads expired records as evidence
  // (allowExpired); verifyResume must still refuse them here, on
  // the same clock the store writes with.
  const now = typeof clock === "function" ? clock()
    : typeof store?.clock === "function" ? store.clock() : Date.now()
  const verdict = verifyResume(current, {
    siteId: current.siteId, profileId,
    modelId: modelId ?? current.modelId, messageKeys,
    allowProfileRebind: true, now
  })
  if (verdict.requiresReconciliation)
    throw stallError("BROWSER_STALL_PAUSED_RESUMABLE", {
      checkpointId: current.checkpointId,
      detail: "the previous turn's dispatch is uncertain; reconcile it from tab evidence before resuming. Nothing was resent"
    })
  const historyMismatches = verdict.mismatches.filter((code) => code !== "BROWSER_CHECKPOINT_PROFILE_MISMATCH")
  if (historyMismatches.length)
    throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
      `resume verification failed (${historyMismatches.join(", ")}); nothing was dispatched`)
  if (verdict.resumeMode === "reseed-from-host-history") {
    if (ownerDecision?.action !== "rebind-profile" || ownerDecision?.explicit !== true)
      throw checkpointError("BROWSER_CHECKPOINT_PROFILE_MISMATCH",
        "the re-login created a different isolated profile; continuing from it requires an explicit owner rebind decision")
    // Prove the parent can retire BEFORE creating the child, like
    // the explicit switch path: a parent that cannot reach the
    // terminal switched phase must fail here, not after a live
    // duplicate child exists.
    if (!CHECKPOINT_TRANSITIONS[current.phase]?.includes("switched"))
      throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
        `phase transition ${current.phase} -> switched is not allowed; no rebind was performed and no child checkpoint was created`)
    const child = await store.create({
      siteId: current.siteId, profileId, modelId: current.modelId,
      phase: "preflight", messageKeys, parentCheckpointId: current.checkpointId,
      identityHashes: { conversationKeyHash: current.conversationKeyHash, agentHash: current.agentHash },
      planItems: current.plan.items.map((item) => ({ id: item.id, status: item.status, labelHash: item.labelHash })),
      workspace: current.workspace
    })
    try {
      const carried = await store.update(child.siteId, child.checkpointId, (next) => {
        next.pendingToolCall = current.pendingToolCall
        next.internalPhase = current.internalPhase ?? null
        next.history.answerHashes = current.history.answerHashes
        next.history.answerCount = current.history.answerCount
        next.history.expectedHash = current.history.expectedHash
      })
      // Retire the parent exactly like an explicit switch: the
      // child is the one live continuation, and a repeated resume
      // against the terminal parent fails closed in verifyResume
      // instead of minting a duplicate child. Same site/model;
      // the handoff hash is the host-history hash the reseed
      // proves, with no summary text persisted.
      const parent = await store.transition(
        current.siteId, current.checkpointId, "switched", {
          stall: null,
          switchInfo: {
            toSiteId: current.siteId, toModelId: current.modelId,
            handoffHash: current.history.historyHash, handoffBytes: 0,
            decidedAt: Math.floor(now)
          }
        })
      return { checkpoint: carried, parentCheckpoint: parent,
        resumeMode: verdict.resumeMode,
        parentCheckpointId: current.checkpointId }
    } catch (error) {
      // No half-completed rebind: if carrying state or retiring
      // the parent fails (e.g. a concurrent resume retired it
      // first), remove the child so exactly one live continuation
      // remains.
      await store.remove(child.siteId, child.checkpointId).catch(() => {})
      throw error
    }
  }
  const resumed = await transitionViaLegalPath(store, current,
    current.pendingToolCall ? "awaiting-tool-result" : "ready",
    { stall: null, lastErrorCode: null })
  return { checkpoint: resumed, resumeMode: verdict.resumeMode }
}

// Explicit graceful degradation. The owner chooses:
//   { action: "wait", explicit: true }    -> stay paused, resume on clearance
//   { action: "switch", explicit: true }  -> continue on another
//     already-connected site/model with a handoff summary.
// Anything else, including a missing decision, fails closed. There
// is deliberately no code path here that picks a target by itself.
export async function applyOwnerChoice({
  store, checkpoint, decision, target = null, handoffSummary = null, clock = Date.now
} = {}) {
  if (!decision || decision.explicit !== true || !["wait", "switch"].includes(decision.action))
    throw stallError("BROWSER_SWITCH_NOT_EXPLICIT", { checkpointId: checkpoint?.checkpointId })
  if (decision.action === "wait") {
    // Report the durable state, not a stale caller copy.
    const current = await loadCurrentCheckpoint(store, checkpoint)
    return {
      action: "wait",
      checkpoint: current,
      message: "Waiting for the owner to clear the website check; the agent stays paused at its checkpoint and resumes exactly where it stopped."
    }
  }
  if (!target || typeof target.siteId !== "string" || !target.siteId.trim()
    || typeof target.modelId !== "string" || !target.modelId.trim()
    || typeof target.profileId !== "string" || !target.profileId
    || target.connected !== true || target.preflight?.ok !== true)
    throw stallError("BROWSER_SWITCH_TARGET_NOT_READY", { checkpointId: checkpoint.checkpointId })
  siteById(target.siteId)
  if (typeof handoffSummary !== "string" || !handoffSummary.trim()
    || Buffer.byteLength(handoffSummary, "utf8") > MAX_HANDOFF_BYTES)
    throw stallError("BROWSER_HANDOFF_INVALID", { checkpointId: checkpoint.checkpointId })
  const handoffHash = digest(handoffSummary)
  const handoffBytes = Buffer.byteLength(handoffSummary, "utf8")

  // Prove the parent can actually switch BEFORE creating the child:
  // a terminal (or dispatch-pending) parent must fail here, not
  // after a live child checkpoint exists on the target site. The
  // stored checkpoint is authoritative over the caller's copy.
  const current = await loadCurrentCheckpoint(store, checkpoint)
  if (target.siteId === current.siteId && target.modelId === current.modelId)
    throw stallError("BROWSER_SWITCH_SAME_TARGET", { checkpointId: checkpoint.checkpointId })
  // An uncertain or in-flight dispatched turn is never carried to
  // another site, even by explicit choice: seeding the handoff
  // there would replay a turn that may already have landed here.
  // Reconcile it from tab evidence first; only a proven outcome
  // (landed, not-dispatched, site-refused) may then switch.
  if (requiresReconciliation(current)
    || checkpointDispatchState(checkpoint) === "uncertain"
    || checkpointDispatchState(current) === "uncertain") {
    const error = new Error("BROWSER_TURN_UNCERTAIN: the previous turn may already have been sent; it will not be replayed or carried to another site. Reconcile it from tab evidence before switching; no child checkpoint was created")
    Object.defineProperties(error, {
      resumable: { value: true, configurable: true },
      automaticRetry: { value: false, configurable: true },
      checkpointId: { value: current.checkpointId, configurable: true }
    })
    throw error
  }
  if (!CHECKPOINT_TRANSITIONS[current.phase]?.includes("switched"))
    throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
      `phase transition ${current.phase} -> switched is not allowed; no switch was performed and no child checkpoint was created`)

  // Child checkpoint on the target carries the exact correlation
  // state (history hashes, pending tool call, plan, workspace);
  // the summary text itself is returned to the host composition to
  // seed the new conversation and is never persisted, only hashed.
  const child = await store.create({
    siteId: target.siteId, profileId: target.profileId, modelId: target.modelId,
    phase: "preflight",
    identityHashes: { conversationKeyHash: current.conversationKeyHash, agentHash: current.agentHash },
    messageKeys: current.history.messageHashes.length === current.history.messageCount
      ? current.history.messageHashes : [],
    parentCheckpointId: current.checkpointId,
    planItems: current.plan.items.map((item) => ({ id: item.id, status: item.status, labelHash: item.labelHash })),
    workspace: current.workspace
  })
  let carried, parent
  try {
    carried = await store.update(child.siteId, child.checkpointId, (next) => {
      next.pendingToolCall = current.pendingToolCall
      next.internalPhase = current.internalPhase ?? null
      next.history = JSON.parse(JSON.stringify(current.history))
    })
    parent = await store.transition(current.siteId, current.checkpointId, "switched", {
      stall: null,
      switchInfo: {
        toSiteId: target.siteId, toModelId: target.modelId,
        handoffHash, handoffBytes, decidedAt: clock()
      }
    })
  } catch (error) {
    // No half-completed switch: if carrying state or retiring the
    // parent fails (e.g. the parent moved concurrently), remove the
    // child so no orphan live checkpoint remains on the target.
    await store.remove(child.siteId, child.checkpointId).catch(() => {})
    throw error
  }
  return {
    action: "switch",
    checkpoint: carried,
    parentCheckpoint: parent,
    handoff: {
      summary: handoffSummary,
      summaryHash: handoffHash,
      bytes: handoffBytes,
      fromSiteId: current.siteId,
      fromModelId: current.modelId,
      toSiteId: target.siteId,
      toModelId: target.modelId,
      // If a tool result is outstanding, the host executes the tool
      // and the result must be presented to the new site with the
      // handoff; correlation IDs are unchanged.
      requiresToolResultFirst: !!current.pendingToolCall,
      seedGuidance: "Seed the new conversation with the handoff summary plus the host history; verify the child checkpoint before the first dispatch. The previous site/model was not silently substituted: this switch was the owner's explicit choice."
    }
  }
}
