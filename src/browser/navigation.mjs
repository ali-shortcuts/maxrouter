import { isSitePage, siteById } from "./sites.mjs"
import {
  NETWORK_FAILURE_CODES, classifyNetworkError, networkFailureMessage
} from "./network-errors.mjs"

// Observe only the main document response produced by browser navigation.
// Never fetch/replay a URL, read a body/header, inspect subresources or retry.
const MESSAGES = Object.freeze({
  BROWSER_ACCESS_DENIED: "The website returned HTTP 403 for its document. Access is blocked; no automatic retry or bypass was attempted.",
  BROWSER_RATE_LIMITED: "The website returned HTTP 429 for its document. Stop until normal access is restored; no automatic retry or session rotation was attempted.",
  BROWSER_LOGIN_REQUIRED: "The website returned HTTP 401 for its document. A permitted website session is required; login is not automated.",
  BROWSER_SITE_UNAVAILABLE: "The website document returned an HTTP error. This does not establish a plugin installation or Google login failure.",
  BROWSER_NAVIGATION_TIMEOUT: "Website browser navigation timed out. No automatic reload or retry was attempted.",
  BROWSER_NAVIGATION_FAILED: "Website browser navigation did not provide a usable document response. No raw browser error or private URL is shown."
})
const NETWORK_CODES = new Set(NETWORK_FAILURE_CODES)
export function navigationFailureCode(error) {
  return typeof error?.message === "string"
    && (Object.hasOwn(MESSAGES, error.message) || NETWORK_CODES.has(error.message))
    ? error.message : null
}
export function navigationFailureMessage(code) {
  if (typeof code === "string" && Object.hasOwn(MESSAGES, code))
    return `${code}: ${MESSAGES[code]}`
  // Precise local-network classes (proxy tunnel/connect, TLS, DNS,
  // refused/reset/timeout) carry their own fixed guidance; the raw
  // browser error (which can carry proxy userinfo) is never shown.
  return networkFailureMessage(code)
}
// Remember only the bounded failure code, never a URL/document/session value.
// Re-reading the same denied DOM must not turn an earlier error into models.
const failedPages = new WeakMap()
export function recordedNavigationFailure(page) {
  return failedPages.get(page) ?? null
}
// Human clearance resume: the owner cleared the site's own check in
// the visible window and the page structurally reached the real site
// UI (human-clearance.mjs). Only the exact recorded code may be
// cleared, only by that structural proof — never by a reload/retry.
export function clearRecordedNavigationFailure(page, expectedCode) {
  if (!expectedCode || failedPages.get(page) !== expectedCode) return false
  failedPages.delete(page)
  return true
}
export function assertNavigationAllowed(page) {
  const code = failedPages.get(page)
  if (code) throw new Error(code)
}
function failNavigation(page, code, { innerStage = null, nextStep = null,
  preserveRecorded = false } = {}) {
  // A foreign-origin verdict must never launder an earlier hard
  // failure (403/429/401) into a milder code or clear it: the exact
  // recorded code stays until an on-origin 2xx or proven human
  // clearance replaces it.
  if (!(preserveRecorded && failedPages.get(page)))
    failedPages.set(page, code)
  const error = new Error(code)
  if (innerStage || nextStep) Object.defineProperties(error, {
    ...(innerStage ? { innerStage: { value: innerStage, configurable: true } } : {}),
    ...(nextStep ? { nextStep: { value: nextStep, configurable: true } } : {})
  })
  throw error
}
export async function navigateSite(page, site) {
  // Resolve through the closed allowlist even if a caller supplies another URL.
  const resolvedSite = siteById(site.id)
  const target = resolvedSite.url
  let response
  // Cloudflare-style interstitials can return 403 yet never fire
  // DOMContentLoaded, so awaiting goto alone misreports them as a
  // 45s navigation timeout. Observe only the main-document response
  // status (never headers/body/subresources) and fail fast on an
  // HTTP error document; successful documents still wait for DOM.
  let deniedStatus = null
  let deniedWon = false
  let resolveDenied
  const denied = new Promise((resolve) => { resolveDenied = resolve })
  const onResponse = (candidate) => {
    try {
      const request = candidate?.request?.()
      if (!request?.isNavigationRequest?.()) return
      // Fail fast only on a verifiably main-frame document; without a
      // mainFrame() to check against, a subframe error must not deny
      // the site — the goto verdict below decides instead.
      if (typeof page.mainFrame !== "function" || candidate.frame?.() !== page.mainFrame()) return
      const status = candidate.status?.()
      // B7 residual: a main-frame error document only denies the
      // site when it is the site's own origin. A foreign-origin
      // >=400 (SSO bounce, parked/lookalike redirect hop) must not
      // win the race against a final on-origin document, nor
      // overwrite a recorded hard failure. URL evidence present
      // and foreign (or unparseable) is ignored here and judged by
      // the goto verdict; only a response with no URL accessor at
      // all (test doubles) keeps the no-evidence fail-fast.
      if (typeof candidate.url === "function") {
        const candidateUrl = candidate.url()
        if (candidateUrl !== undefined && candidateUrl !== null
          && !isSitePage(resolvedSite, candidateUrl)) return
      }
      if (Number.isInteger(status) && status >= 400 && status <= 599) {
        deniedStatus = status
        resolveDenied(status)
      }
    } catch { /* structural observation only; goto verdict remains */ }
  }
  // Observation is best-effort: a throwing on/off must never leak a raw
  // error or override the goto verdict.
  try { if (typeof page.on === "function") page.on("response", onResponse) } catch { /* goto verdict remains */ }
  try {
    // Normalize a synchronous throw / non-promise return into the same
    // redacted, recorded failure path as an asynchronous rejection.
    let goto
    try { goto = Promise.resolve(page.goto(target, { waitUntil: "domcontentloaded", timeout: 45_000 })) }
    catch (error) { goto = Promise.reject(error) }
    goto.catch(() => {})
    const outcome = await Promise.race([
      goto.then((value) => ({ response: value }), (error) => ({ error })),
      denied.then((status) => ({ deniedStatus: status }))
    ])
    if (outcome.deniedStatus) {
      deniedWon = true
      response = { status: () => outcome.deniedStatus }
    } else if (outcome.error) {
      if (deniedStatus) {
        deniedWon = true
        response = { status: () => deniedStatus }
      }
      // A Playwright goto timeout is a navigation timeout (the DOM
      // may simply never settle); any other transport error is
      // classified precisely from its allowlisted net:: token, and
      // ambiguous/unknown evidence stays the generic failure.
      else return failNavigation(page, outcome.error?.name === "TimeoutError"
        ? "BROWSER_NAVIGATION_TIMEOUT"
        : classifyNetworkError(outcome.error) ?? "BROWSER_NAVIGATION_FAILED")
    } else response = outcome.response
  } finally {
    try {
      if (typeof page.off === "function") page.off("response", onResponse)
      else if (typeof page.removeListener === "function") page.removeListener("response", onResponse)
    } catch { /* goto verdict remains */ }
  }
  const status = typeof response?.status === "function" ? response.status() : null
  // Only a final 2xx document is usable navigation evidence. A
  // terminal 3xx (redirect not followed, 304, multiple choices)
  // is not a loaded site page and must never clear a recorded
  // failure or read as success; intermediate redirect responses
  // in a chain are observed above and never deny the final 2xx.
  if (!Number.isInteger(status) || status < 200 || status > 599) return failNavigation(page, "BROWSER_NAVIGATION_FAILED")
  // H79-12 + B7 residual: the final document, whatever its status,
  // is site evidence only on the site's own origin. A redirect
  // chain landing on a foreign origin (phishing/login lookalike,
  // parked domain) is not the site page: a foreign 2xx must not
  // clear a recorded hard failure or read as success, and a
  // foreign >=400 must not record as the site's own access denial
  // or overwrite an earlier recorded code. Final-URL evidence is
  // the response URL when the browser provides one, else the page
  // URL; no URL accessor at all (test doubles) is the only
  // no-evidence case, an accessor that throws or returns a
  // non-URL is unproven and fails closed. A denied status that
  // already won the race above was origin-gated at observation
  // time, so the (possibly since-moved) page URL does not
  // re-judge it.
  if (!deniedWon) {
    let finalUrl = null, urlEvidence = false
    for (const read of [() => response?.url?.(), () => page?.url?.()]) {
      try {
        const value = read()
        if (typeof value === "string" && value) {
          finalUrl = value; urlEvidence = true; break
        }
        if (value !== undefined && value !== null) urlEvidence = true
      } catch { urlEvidence = true }
    }
    if (urlEvidence && !isSitePage(resolvedSite, finalUrl))
      return failNavigation(page, "BROWSER_NAVIGATION_FAILED", {
        innerStage: "origin-mismatch", preserveRecorded: true,
        nextStep: "the site redirected to a different origin, so this page is not the website; return to the site tab, check the address is the real site, and connect again deliberately; nothing was dispatched"
      })
  }
  if (status === 403) return failNavigation(page, "BROWSER_ACCESS_DENIED")
  if (status === 429) return failNavigation(page, "BROWSER_RATE_LIMITED")
  if (status === 401) return failNavigation(page, "BROWSER_LOGIN_REQUIRED")
  if (status >= 400) return failNavigation(page, "BROWSER_SITE_UNAVAILABLE")
  if (status >= 300) return failNavigation(page, "BROWSER_NAVIGATION_FAILED")
  failedPages.delete(page)
  // Success is only navigation, never proof of session/models/chat readiness.
  return response
}
