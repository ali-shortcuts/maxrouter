// Human-in-loop Cloudflare clearance resume (Arena HTTP 403 path).
//
// A 403 interstitial is NOT a dead end and NOT something MaxRouter
// solves: the isolated browser window stays open and in front, the
// owner clicks "Verify you are human" themselves, Cloudflare then
// navigates the same page to the real site UI, and this module only
// OBSERVES that structural transition (challenge widget gone + real
// Arena/login controls present) so the connect flow can continue to
// manual Google sign-in / model discovery without any reload, retry,
// dispatch, evasion, or cookie transfer by the plugin.
//
// Fail-closed rules:
// - challenge visible OR unknown  -> still blocked, keep polling
// - challenge gone but no recognizable site/login UI -> drift,
//   still blocked (never guess clearance from a blank/foreign page)
// - bounded wait; on timeout the profile/window stay preserved and
//   the caller reports the exact 403 guidance again.
import {
  hasVisibleChallengeState, observeAuthenticatedSession, withBoundedRead
} from "./ui.mjs"
import { isSitePage } from "./sites.mjs"

export const CLEARANCE_STATES = Object.freeze([
  "challenge", "cleared-chat", "cleared-login", "unknown-drift"
])

// Pure structural classification. `challenge` is the tri-state from
// hasVisibleChallengeState (true / false / null=unknown); unknown is
// never clearance. `observed` is observeAuthenticatedSession's shape;
// `loginControls` counts exact visible sign-in labels only.
export function classifyClearanceState({ challenge, observed, loginControls, onSite } = {}) {
  if (challenge !== false) return "challenge"
  if (onSite !== true) return "unknown-drift"
  if (observed && (observed.composer === true || observed.picker === true
    || observed.newChat === true)) return "cleared-chat"
  if (Number.isInteger(loginControls) && loginControls > 0)
    return "cleared-login"
  return "unknown-drift"
}

const LOGIN_LABELS = Object.freeze([
  "Log in", "Continue with Google", "Sign up", "Log in with Google"
])

const READ_FAILED = Symbol("clearance-read-failed")
export const CLEARANCE_PROBE_TIMEOUT_MS = 10_000

// Structural probe of the live page. Reads only visible control
// presence and the document title shape; never page text content,
// cookies, or storage. Any read failure is unknown-drift/challenge,
// never clearance. Every read shares one bounded budget: a hung
// title/observe/evaluate is abandoned at the cap and reported as
// unknown, never waited on forever.
export async function probeClearanceState(page, site,
  { timeoutMs = CLEARANCE_PROBE_TIMEOUT_MS } = {}) {
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(Math.floor(timeoutMs), 60_000)
    : CLEARANCE_PROBE_TIMEOUT_MS
  const deadline = Date.now() + budget
  const remaining = () => Math.max(0, deadline - Date.now())
  const readOnSite = () => {
    try { return isSitePage(site, page.url()) } catch { return false }
  }
  let onSite = readOnSite()
  // H79-11: a foreign page is never evaluated and never clears.
  // Clearance is bound to the expected site origin for the whole
  // probe, not only at its first read: the page can navigate away
  // mid-probe (redirect/login lookalike) and foreign login/chat
  // controls must not be read as this site's cleared UI.
  if (!onSite)
    return { state: "unknown-drift", challenge: null, observed: null,
      loginControls: 0, onSite: false, innerStage: "origin-mismatch",
      nextStep: "the tab left the website origin during the human check, so clearance cannot be proven; return to the real site tab and finish the check there" }
  // Interstitial title first: while the site's own check page is
  // up, polling must not evaluate script inside it at all — the
  // human is interacting there and observation stays title-only
  // until the site itself moves the page on. A title read that
  // fails or times out proves nothing about which page is up, so
  // it fails closed as unknown challenge with zero evaluation.
  const title = remaining() > 0 && typeof page?.title === "function"
    ? await withBoundedRead(() => page.title(), remaining(), READ_FAILED)
    : READ_FAILED
  if (typeof title !== "string")
    return { state: "challenge", challenge: null, observed: null, loginControls: 0, onSite }
  if (/just a moment|attention required|checking your browser/i.test(title))
    return { state: "challenge", challenge: true, observed: null, loginControls: 0, onSite }
  const challenge = remaining() > 0
    ? await hasVisibleChallengeState(page,
      { timeoutMs: Math.min(2000, remaining()) }).catch(() => null)
    : null
  if (challenge !== false)
    return { state: "challenge", challenge, observed: null, loginControls: 0, onSite }
  const observed = remaining() > 0
    ? await withBoundedRead(
      () => observeAuthenticatedSession(page, site), remaining(), null)
    : null
  const loginRead = remaining() > 0
    ? await withBoundedRead(() => page.evaluate((labels) => {
      const visible = (node) => {
        const rect = node.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return false
        const style = getComputedStyle(node)
        return style.display !== "none" && style.visibility !== "hidden"
          && Number(style.opacity) !== 0
      }
      let count = 0
      for (const node of document.querySelectorAll("button, a, [role='button']")) {
        if (!visible(node)) continue
        const label = (node.getAttribute("aria-label")
          || node.innerText || "").trim()
        if (labels.includes(label)) count += 1
      }
      return count
    }, [...LOGIN_LABELS]), remaining(), 0)
    : 0
  let loginControls = loginRead
  if (!Number.isInteger(loginControls) || loginControls < 0) loginControls = 0
  // Re-prove origin after every structural read: evidence gathered
  // while the page was leaving the site origin proves nothing
  // about this site, however login/chat-like the foreign page is.
  onSite = readOnSite()
  if (!onSite)
    return { state: "unknown-drift", challenge, observed: null,
      loginControls: 0, onSite: false, innerStage: "origin-mismatch",
      nextStep: "the tab left the website origin during the human check, so clearance cannot be proven; return to the real site tab and finish the check there" }
  return {
    state: classifyClearanceState({ challenge, observed, loginControls, onSite }),
    challenge, observed, loginControls, onSite
  }
}

// The abort listener is removed on every settle path: a listener
// left behind per poll would accumulate on the caller's long-lived
// signal for the whole human window.
const defaultSleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return }
  const settle = () => {
    clearTimeout(timer)
    signal?.removeEventListener?.("abort", settle)
    resolve()
  }
  const timer = setTimeout(settle, ms)
  signal?.addEventListener?.("abort", settle, { once: true })
})

// Bounded structural poll. Never clicks, reloads, or navigates: the
// human clears the check and the site itself moves the page on.
// Resolves { cleared, state, polls, elapsedMs }; timeout/abort are
// reported, not thrown, so the caller keeps window+profile preserved
// with exact guidance instead of tearing the setup down.
export async function waitForHumanClearance(page, site, {
  timeoutMs = 1_800_000, pollMs = 2000, signal = null,
  probe = probeClearanceState, sleep = defaultSleep, now = Date.now,
  onState = null, probeTimeoutMs = 15_000
} = {}) {
  const clock = () => {
    const value = now()
    return Number.isFinite(value) ? value : Date.now()
  }
  const started = clock()
  const elapsed = () => Math.max(0, clock() - started)
  const bound = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.floor(timeoutMs) : 1_800_000
  const interval = Number.isFinite(pollMs)
    ? Math.max(25, Math.floor(pollMs)) : 2000
  const probeCap = Number.isFinite(probeTimeoutMs) && probeTimeoutMs > 0
    ? Math.min(Math.floor(probeTimeoutMs), 60_000) : 15_000
  // Race one await against a real timer and the abort signal: a
  // wedged probe/sleep is abandoned (late rejections swallowed),
  // never allowed to outlive the human window or the abort.
  const boundedAwait = (invoke, capMs) => new Promise((resolve) => {
    let settled = false
    const finish = (outcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      resolve(outcome)
    }
    const onAbort = () => finish({ status: "aborted" })
    const timer = setTimeout(
      () => finish({ status: "timeout" }), Math.max(0, capMs))
    if (signal?.aborted) { finish({ status: "aborted" }); return }
    // Zero budget: do not invoke the probe/sleep at all.
    if (capMs <= 0) { finish({ status: "timeout" }); return }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    // An abort landing before the deferred invoke runs must not
    // start the probe/sleep at all.
    Promise.resolve().then(() => {
      if (settled || signal?.aborted) return undefined
      return invoke()
    }).then(
      (value) => finish({ status: "ok", value }),
      () => finish({ status: "error" }))
  })
  let polls = 0
  let lastState = "challenge"
  // Iteration cap is a second bound: a sleep/clock pair that never
  // advances time cannot spin this loop forever.
  const maxPolls = Math.ceil(bound / interval) + 4
  for (;;) {
    if (signal?.aborted || polls > maxPolls)
      return { cleared: false, state: lastState, polls,
        elapsedMs: elapsed(), aborted: signal?.aborted === true }
    // Bound already reached: end with the last proven state
    // instead of probing at zero budget and overwriting it with
    // an unreadable-health guess.
    if (polls > 0 && elapsed() >= bound)
      return { cleared: false, state: lastState, polls,
        elapsedMs: elapsed(), aborted: false }
    polls += 1
    const remaining = Math.max(0, bound - elapsed())
    const outcome = await boundedAwait(
      () => probe(page, site,
        { timeoutMs: Math.min(probeCap, Math.max(1, remaining)) }),
      Math.min(probeCap, remaining))
    if (outcome.status === "aborted")
      return { cleared: false, state: lastState, polls,
        elapsedMs: elapsed(), aborted: true }
    // A probe abandoned at its cap is unreadable health (still
    // challenged), never clearance; the bounded window decides
    // whether polling continues or the wait ends.
    const result = outcome.status === "ok" ? outcome.value
      : { state: "challenge" }
    lastState = CLEARANCE_STATES.includes(result?.state)
      ? result.state : "unknown-drift"
    // Defense in depth (H79-11): a cleared verdict carrying an
    // explicit off-origin proof is drift, never clearance.
    if (result?.onSite === false
      && (lastState === "cleared-chat" || lastState === "cleared-login"))
      lastState = "unknown-drift"
    try { onState?.(lastState, polls) } catch { /* observation only */ }
    if (lastState === "cleared-chat" || lastState === "cleared-login")
      return { cleared: true, state: lastState, polls,
        elapsedMs: elapsed(), aborted: false }
    if (elapsed() >= bound)
      return { cleared: false, state: lastState, polls,
        elapsedMs: elapsed(), aborted: false }
    const sleepMs = Math.min(interval, Math.max(0, bound - elapsed()))
    const sleepStartedAt = elapsed()
    // The cap must not race the sleep at the same duration: a cap
    // timer created before the sleep's own timer fires first, so
    // every poll was abandoned as a "timeout" and the sleep's abort
    // listener was left behind. The cap is the sleep plus a bounded
    // slack, so a normal sleep wins its race (and settles, removing
    // its listener) and probes stay spaced pollMs apart, while a
    // wedged sleep is still abandoned and re-probed; only that
    // wedged case can overshoot the bound, by at most the slack.
    const sleepCap = sleepMs + Math.min(250, sleepMs)
    const slept = await boundedAwait(
      () => sleep(sleepMs, signal), sleepCap)
    if (slept.status === "aborted")
      return { cleared: false, state: lastState, polls,
        elapsedMs: elapsed(), aborted: true }
    // A sleep that returns early must not turn polling into a busy
    // loop: wait out the remainder of the interval (bounded by the
    // overall window and the abort signal) before re-probing.
    const earlyBy = sleepStartedAt + sleepMs - elapsed()
    if (earlyBy > 0 && elapsed() < bound) {
      const remainder = Math.min(earlyBy, bound - elapsed())
      const waited = await boundedAwait(
        () => defaultSleep(remainder, signal),
        remainder + Math.min(250, remainder))
      if (waited.status === "aborted")
        return { cleared: false, state: lastState, polls,
          elapsedMs: elapsed(), aborted: true }
    }
  }
}

export function clearanceInstructions(label) {
  return `${label} is showing a human check (HTTP 403, `
    + "BROWSER_ACCESS_DENIED) in the isolated "
    + "browser window, which stays open in front. This is ONE MaxRouter window with TWO tabs: verify ONLY in the website tab, then switch to the MaxRouter Confirm tab in the same window. Your personal Chrome is not used. Click \"Verify you are "
    + "human\" yourself in that window and let the site finish; MaxRouter "
    + "never clicks, solves, reloads or retries the check. It watches "
    + "the page structure only: once the real site or its sign-in page "
    + "appears, sign in manually there (Continue with Google only if "
    + "offered), then switch to the MaxRouter Confirm tab in the same window and confirm to discover models. "
    + "Nothing was dispatched, and the isolated profile is preserved "
    + "if the check does not clear. "
}
