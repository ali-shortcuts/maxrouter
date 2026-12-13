import { siteById } from "./sites.mjs"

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
export function navigationFailureCode(error) {
  return typeof error?.message === "string" && Object.hasOwn(MESSAGES, error.message) ? error.message : null
}
export function navigationFailureMessage(code) {
  return typeof code === "string" && Object.hasOwn(MESSAGES, code) ? `${code}: ${MESSAGES[code]}` : null
}
// Remember only the bounded failure code, never a URL/document/session value.
// Re-reading the same denied DOM must not turn an earlier error into models.
const failedPages = new WeakMap()
export function recordedNavigationFailure(page) {
  return failedPages.get(page) ?? null
}
export function assertNavigationAllowed(page) {
  const code = failedPages.get(page)
  if (code) throw new Error(code)
}
function failNavigation(page, code) {
  failedPages.set(page, code)
  throw new Error(code)
}
export async function navigateSite(page, site) {
  // Resolve through the closed allowlist even if a caller supplies another URL.
  const target = siteById(site.id).url
  let response
  try {
    response = await page.goto(target, { waitUntil: "domcontentloaded", timeout: 45_000 })
  } catch (error) {
    return failNavigation(page, error?.name === "TimeoutError" ? "BROWSER_NAVIGATION_TIMEOUT" : "BROWSER_NAVIGATION_FAILED")
  }
  const status = typeof response?.status === "function" ? response.status() : null
  if (!Number.isInteger(status) || status < 200 || status > 599) return failNavigation(page, "BROWSER_NAVIGATION_FAILED")
  if (status === 403) return failNavigation(page, "BROWSER_ACCESS_DENIED")
  if (status === 429) return failNavigation(page, "BROWSER_RATE_LIMITED")
  if (status === 401) return failNavigation(page, "BROWSER_LOGIN_REQUIRED")
  if (status >= 400) return failNavigation(page, "BROWSER_SITE_UNAVAILABLE")
  failedPages.delete(page)
  // Success is only navigation, never proof of session/models/chat readiness.
  return response
}
