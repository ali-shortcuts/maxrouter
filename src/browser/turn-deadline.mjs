// Global host-turn deadline + timing thresholds (lane D).
//
// One host turn gets ONE active-time budget (turnTimeoutMs, defaulting
// to timeoutMs) that covers queueing, preparation, catalogue/model
// selection, every internal repair/chunk send and generation
// observation together. Previously timeoutMs bounded only the
// observation after each individual dispatch, so queue + prep +
// challenge + repair + chunk each minted a fresh budget and the host
// spinner could run many multiples of the documented bound.
//
// A visible human challenge earns wall-clock credit on top of the
// active budget, but the credit is a single shared pool
// (captchaWaitMs total per host turn): a challenge that clears and
// flaps back, a second pre-submit pause, or a repair send hitting a
// new challenge all draw from the same pool and can never extend the
// deadline indefinitely. When the pool is exhausted the remaining
// active budget keeps burning, and expiry is a precise
// BROWSER_HOST_TURN_TIMEOUT: pre-dispatch it proves nothing was sent,
// post-dispatch it is uncertain and the turn is reconciled from tab
// evidence, never resent.
//
// Streaming honesty: the website boundary is buffered. No partial
// text is ever emitted as a host chunk, so a slow generation is
// silence until the proven final answer (or this deadline). The
// silence thresholds below are the false-final guard for that model:
// without an explicit terminal marker, a short burst pause must not
// be read as completion.

export const DEFAULT_TURN_TIMEOUT_MS = 120_000
export const DEFAULT_CAPTCHA_WAIT_MS = 300_000
// Absolute cap for any single queue wait that is not already bounded
// by a host-turn deadline (serial profile queue, probe lane, pool
// claim waiters, window gate, window-manager tab queue). A queued
// waiter that expires is removed and its work never starts later.
export const DEFAULT_QUEUE_WAIT_MS = 300_000
export const MAX_QUEUE_WAIT_MS = 3_600_000

const finiteOr = (value, fallback) =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback

// Budget naming must stay exact: rounding a sub-second (or
// non-whole-second) budget to whole seconds named a real 10ms
// budget as "0s", hiding the bound that actually expired.
const formatBudgetMs = (ms) => ms % 1000 === 0
  ? `${ms / 1000}s` : `${ms}ms`

export function queueTimeoutError(stage, capMs, { dispatchUncertain = null } = {}) {
  const safeStage = typeof stage === "string"
    && /^[a-z][a-z0-9-]{0,63}$/.test(stage) ? stage : "queued"
  // Cycle 63 H62-8: the reconcile-uncertain queue is not a
  // pre-dispatch queue. The waiter queued to reconcile an earlier
  // turn whose dispatch state is unknown, so stamping
  // notDispatched:true / dispatchAttempted:false here laundered
  // that uncertain turn into a safe resend. It (or an explicit
  // dispatchUncertain caller) stamps the unknown truth instead:
  // do not resend, check the site tab / reconcile from evidence.
  // Every genuinely pre-dispatch queue keeps its proven stamp.
  const uncertain = dispatchUncertain === true
    || (dispatchUncertain === null && safeStage === "reconcile-uncertain")
  const error = new Error(
    `BROWSER_QUEUE_TIMEOUT: waited in the ${safeStage} queue past its `
    + `${Math.round(finiteOr(capMs, DEFAULT_QUEUE_WAIT_MS) / 1000)}s cap; `
    + (uncertain
      ? "the queued reconciliation will not start later and the "
        + "original turn's dispatch state is unknown, so it may "
        + "already have reached the site: do not resend it, check "
        + "the site tab first and reconcile from tab evidence"
      : "nothing was dispatched and the queued work will not start later"))
  Object.defineProperties(error, {
    queueTimeout: { value: true, configurable: true },
    browserStage: { value: safeStage, configurable: true },
    ...(uncertain
      ? { dispatchUncertain: { value: true, configurable: true },
          dispatchState: { value: "unknown", configurable: true },
          dispatched: { value: null, configurable: true },
          dispatchAttempted: { value: null, configurable: true } }
      : { notDispatched: { value: true, configurable: true },
          dispatchAttempted: { value: false, configurable: true } }),
    automaticRetry: { value: false, configurable: true }
  })
  return error
}

// Resolve a caller queue cap: an explicit finite cap wins, a
// host-turn deadline's remaining active budget bounds it further,
// and the absolute default applies when neither is given. The result
// is always finite and positive: no queue waits forever.
export function resolveQueueWaitMs({ queueTimeoutMs = null, deadline = null } = {}) {
  let cap = Number.isFinite(queueTimeoutMs)
    ? Math.min(Math.max(1, Math.floor(queueTimeoutMs)), MAX_QUEUE_WAIT_MS)
    : DEFAULT_QUEUE_WAIT_MS
  if (deadline && typeof deadline.remainingMs === "function")
    cap = Math.min(cap, Math.max(1, deadline.remainingMs()))
  return cap
}

// Silence required before stable text may be read as the final
// answer. An explicit done marker is terminal proof, so a short
// stability window only guards the final render. Busy-detach alone
// (the Duck.ai/Gemma shape, no done selector) can be a burst pause
// between reasoning/answer phases, so the text must hold through a
// long silence. Never seeing busy at all is the weakest evidence
// (fast generation, or a missed busy marker over a partial), so it
// needs the longest silence.
export function completionStableMs({ explicitDone = false, sawBusy = false } = {}) {
  if (explicitDone) return 1000
  return sawBusy ? 5000 : 8000
}

// Stop/busy marker stuck visible while text sits stable: completion
// on stability alone is a guess against the site's own busy signal,
// so it needs a silence far beyond streaming chunk cadence and
// burst pauses, whether or not the text was seen to change.
export function busyStuckStableMs({ textChanged = false } = {}) {
  return textChanged ? 30_000 : 30_000
}

// Reconciliation landed/draft proof: at least three reads spanning
// this silence, all agreeing. Two reads 400ms apart can both land
// inside one burst pause and record a partial as the answer, or
// declare an exact draft undispatched moments before a delayed
// submit lands (duplicate dispatch on resume).
export function reconcileStableMs({ explicitDone = false } = {}) {
  return explicitDone ? 1500 : 3000
}
export const RECONCILE_MIN_READS = 3

export function createHostTurnDeadline({
  timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
  turnTimeoutMs = null,
  captchaWaitMs = DEFAULT_CAPTCHA_WAIT_MS,
  now = Date.now
} = {}) {
  // B34: foreign/direct callers bypass options validation, so the
  // budget itself is capped at the validated turnTimeoutMs maximum
  // (options.mjs: 1_800_000); an uncapped budget would mint a
  // practically unbounded deadline and expiry poll.
  const activeBudgetMs = Math.min(1_800_000,
    finiteOr(turnTimeoutMs, finiteOr(timeoutMs, DEFAULT_TURN_TIMEOUT_MS)))
  const challengeBudgetMs = Number.isFinite(captchaWaitMs)
    ? Math.min(Math.max(0, Math.floor(captchaWaitMs)), 900_000)
    : DEFAULT_CAPTCHA_WAIT_MS
  // B34: a foreign/backwards clock must never extend the deadline
  // or mint challenge/pacing credit; reads are monotonic-floored.
  let clockFloor = -Infinity
  const clock = () => {
    const value = now()
    const raw = Number.isFinite(value) ? value : Date.now()
    clockFloor = Math.max(clockFloor, raw)
    return clockFloor
  }
  const startedAt = clock()
  let challengeUsedMs = 0
  let challengeDepth = 0
  // Plugin-imposed pacing (probe dispatch stagger, probe-lane queue)
  // is not site generation: a queued probe must not burn its active
  // budget before dispatch, or healthy models late in a parallel
  // round time out on queueing alone. Bounded shared pool, separate
  // from the human-challenge credit.
  const pacingBudgetMs = 60_000
  let pacingUsedMs = 0
  let pacingDepth = 0
  // C36-11: challenge and pacing intervals can overlap (a queued
  // probe pacing behind a challenge gate). Crediting both pools
  // for the same wall-clock segment double-counted it and pushed
  // the deadline out twice. Credit is therefore union accounting:
  // each segment between depth transitions credits at most its
  // own length, bounded by the remaining pool(s) active in it,
  // and consumes every active pool it drew on.
  let creditedMs = 0
  let segmentSince = null
  const settleSegment = () => {
    if (segmentSince === null) return
    const now = clock()
    const segmentMs = Math.max(0, now - segmentSince)
    segmentSince = now
    if (!segmentMs) return
    const challengeRoom = challengeDepth > 0
      ? Math.max(0, challengeBudgetMs - challengeUsedMs) : 0
    const pacingRoom = pacingDepth > 0
      ? Math.max(0, pacingBudgetMs - pacingUsedMs) : 0
    const credit = Math.min(segmentMs,
      Math.max(challengeRoom, pacingRoom))
    creditedMs += credit
    if (challengeDepth > 0)
      challengeUsedMs = Math.min(challengeBudgetMs,
        challengeUsedMs + credit)
    if (pacingDepth > 0)
      pacingUsedMs = Math.min(pacingBudgetMs, pacingUsedMs + credit)
  }
  const beginSegment = () => {
    settleSegment()
    segmentSince = (challengeDepth > 0 || pacingDepth > 0)
      ? clock() : null
  }
  const challengeCreditMs = () => {
    settleSegment()
    return Math.min(challengeBudgetMs, challengeUsedMs)
  }
  const deadlineAt = () => {
    settleSegment()
    return startedAt + activeBudgetMs + creditedMs
  }
  const remainingMs = () => Math.max(0, deadlineAt() - clock())
  const challengeRemainingMs = () =>
    Math.max(0, challengeBudgetMs - challengeCreditMs())
  const expired = () => remainingMs() <= 0

  const timeoutError = (stage, { dispatched = null } = {}) => {
    const safeStage = typeof stage === "string"
      && /^[a-z][a-z0-9-]{0,63}$/.test(stage) ? stage : "host-turn"
    const error = new Error(
      `BROWSER_HOST_TURN_TIMEOUT: the host turn exceeded its total `
      + `${formatBudgetMs(activeBudgetMs)} active budget`
      + (challengeBudgetMs
        ? ` plus up to ${formatBudgetMs(challengeBudgetMs)} of shared human-challenge pause`
        : "")
      + ` at stage ${safeStage}; `
      + (dispatched === true
        ? "the turn may already have been sent, so it is uncertain, will not be resent, and must be reconciled from tab evidence"
        : dispatched === false
          ? "nothing was dispatched for this stage and it will not start later"
          : "the recorded dispatch state stands, nothing will be resent, and an uncertain turn must be reconciled from tab evidence"))
    Object.defineProperties(error, {
      hostTurnTimeout: { value: true, configurable: true },
      browserStage: { value: safeStage, configurable: true },
      ...(dispatched === null || dispatched === undefined
        ? {}
        : { dispatchAttempted: { value: dispatched === true, configurable: true } }),
      ...(dispatched === false
        ? { notDispatched: { value: true, configurable: true } }
        : { resumable: { value: true, configurable: true } }),
      automaticRetry: { value: false, configurable: true },
      turnTimeoutMs: { value: activeBudgetMs, configurable: true }
    })
    return error
  }

  return Object.freeze({
    startedAt,
    activeBudgetMs,
    challengeBudgetMs,
    deadlineAt,
    remainingMs,
    challengeRemainingMs,
    expired,
    timeoutError,
    assert(stage, options = {}) {
      if (expired()) throw timeoutError(stage, options)
    },
    // Mark a human-challenge pause. Nested/overlapping marks (the
    // runtime pause and the sendChat observation can both see the
    // same challenge) share one credit interval; the returned end
    // function is idempotent. Credit stops accruing at the shared
    // cap, so flapping can never extend the deadline indefinitely.
    beginChallenge() {
      settleSegment()
      challengeDepth++
      beginSegment()
      let ended = false
      return () => {
        if (ended) return
        ended = true
        settleSegment()
        challengeDepth = Math.max(0, challengeDepth - 1)
        beginSegment()
      }
    },
    challengeActive: () => challengeDepth > 0,
    beginPacing() {
      settleSegment()
      pacingDepth++
      beginSegment()
      let ended = false
      return () => {
        if (ended) return
        ended = true
        settleSegment()
        pacingDepth = Math.max(0, pacingDepth - 1)
        beginSegment()
      }
    },
    // Resolve/reject helper for caller-visible racing: rejects with
    // the precise timeout error once the deadline truly expires
    // (challenge credit keeps pushing it out only up to the cap).
    // The underlying work is not cancelled here; dispatch gates
    // assert the deadline so expired work never sends later. The
    // returned promise carries cancel(): once the caller's race
    // settles, cancel stops the polling timer instead of waking
    // every 250ms until the (possibly far) deadline. A cancelled
    // promise simply never settles; cancel is idempotent.
    expiryPromise(stage, options = {}) {
      let timer = null
      let cancelled = false
      const promise = new Promise((_, reject) => {
        const check = () => {
          if (cancelled) return
          if (expired()) { reject(timeoutError(stage, options)); return }
          const wait = Math.min(Math.max(10, remainingMs()), 250)
          timer = setTimeout(check, wait)
          // No unref: expiryPromise is raced by an awaiting
          // caller; an unref'd poll lets the event loop drain
          // while the race is still pending when nothing else
          // holds it. cancel() clears the timer on settle.
        }
        check()
      })
      promise.cancel = () => {
        cancelled = true
        if (timer) clearTimeout(timer)
        timer = null
      }
      return promise
    }
  })
}
