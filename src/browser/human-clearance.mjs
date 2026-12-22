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
import { hasVisibleChallengeState, observeAuthenticatedSession } from "./ui.mjs"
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

// Structural probe of the live page. Reads only visible control
// presence and the document title shape; never page text content,
// cookies, or storage. Any read failure is unknown-drift/challenge,
// never clearance.
export async function probeClearanceState(page, site) {
  let onSite = false
  try { onSite = isSitePage(site, page.url()) } catch { onSite = false }
  // Interstitial title first: while the site's own check page is
  // up, polling must not evaluate script inside it at all — the
  // human is interacting there and observation stays title-only
  // until the site itself moves the page on.
  let interstitialTitle = false
  try {
    const title = await page.title()
    interstitialTitle = typeof title === "string"
      && /just a moment|attention required|checking your browser/i.test(title)
  } catch { interstitialTitle = false }
  if (interstitialTitle)
    return { state: "challenge", challenge: true, observed: null, loginControls: 0, onSite }
  const challenge = await hasVisibleChallengeState(page, { timeoutMs: 2000 })
    .catch(() => null)
  if (challenge !== false)
    return { state: "challenge", challenge, observed: null, loginControls: 0, onSite }
  const observed = await observeAuthenticatedSession(page, site).catch(() => null)
  let loginControls = 0
  try {
    loginControls = await page.evaluate((labels) => {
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
    }, [...LOGIN_LABELS])
  } catch { loginControls = 0 }
  if (!Number.isInteger(loginControls) || loginControls < 0) loginControls = 0
  return {
    state: classifyClearanceState({ challenge, observed, loginControls, onSite }),
    challenge, observed, loginControls, onSite
  }
}

const defaultSleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return }
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener?.("abort", () => {
    clearTimeout(timer); resolve()
  }, { once: true })
})

// Bounded structural poll. Never clicks, reloads, or navigates: the
// human clears the check and the site itself moves the page on.
// Resolves { cleared, state, polls, elapsedMs }; timeout/abort are
// reported, not thrown, so the caller keeps window+profile preserved
// with exact guidance instead of tearing the setup down.
export async function waitForHumanClearance(page, site, {
  timeoutMs = 1_800_000, pollMs = 2000, signal = null,
  probe = probeClearanceState, sleep = defaultSleep, now = Date.now,
  onState = null
} = {}) {
  const started = now()
  const bound = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1_800_000
  const interval = Number.isFinite(pollMs) && pollMs >= 0 ? pollMs : 2000
  let polls = 0
  let lastState = "challenge"
  for (;;) {
    if (signal?.aborted)
      return { cleared: false, state: lastState, polls,
        elapsedMs: now() - started, aborted: true }
    polls += 1
    let result
    try { result = await probe(page, site) }
    catch { result = { state: "challenge" } }
    lastState = CLEARANCE_STATES.includes(result?.state)
      ? result.state : "unknown-drift"
    try { onState?.(lastState, polls) } catch { /* observation only */ }
    if (lastState === "cleared-chat" || lastState === "cleared-login")
      return { cleared: true, state: lastState, polls,
        elapsedMs: now() - started, aborted: false }
    if (now() - started >= bound)
      return { cleared: false, state: lastState, polls,
        elapsedMs: now() - started, aborted: false }
    await sleep(Math.min(interval, Math.max(0, bound - (now() - started))), signal)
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
