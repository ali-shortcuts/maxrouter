import { navigateSite, navigationFailureCode } from "./navigation.mjs"

// Plain paste (owner rule): the user copies a cookie from the browser and
// pastes it as-is, without building JSON. Accept the standard cookie
// syntaxes: one `name=value`, several separated by `;` (a Cookie header),
// or one Set-Cookie line with attributes (`Domain`, `Path`, `Expires`,
// `Max-Age`, `SameSite`, `Secure`, `HttpOnly`). Newlines separate pastes
// too. The domain defaults to the selected site's own host, so a bare
// `name=value` needs no domain. Except for the separately reviewed Infinall
// refresh_token shortcut below, a bare value needs an explicit cookie name.
// Known attribute names after the first pair
// belong to that cookie; any other `name=value` starts a new one.
const PLAIN_ATTRIBUTES = new Set(["domain", "path", "expires", "max-age", "samesite"])
// Every rejection carries a precise rule (and row index when known) so the
// owner's paste test reports exactly what to fix. Rules are fixed local
// strings; cookie names/values/domains are never echoed.
function cookieError(code, rule, rowIndex) {
  const error = new Error(code)
  Object.defineProperties(error, {
    rule: { value: rule },
    ...(typeof rowIndex === "number" ? { rowIndex: { value: rowIndex } } : {})
  })
  return error
}
function parsePlainCookies(text, host, now) {
  const segments = text.replace(/[\r\n]+/g, ";").split(";").map((segment) => segment.trim()).filter(Boolean)
  if (!segments.length) throw cookieError("COOKIE_IMPORT_INVALID", "empty-paste")
  const rows = []
  let current = null
  let seenAttributes = new Set()
  for (const segment of segments) {
    const eq = segment.indexOf("=")
    if (eq === -1) {
      const flag = segment.toLowerCase()
      if (current && (flag === "secure" || flag === "httponly")) {
        if (seenAttributes.has(flag)) throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-attribute", rows.length - 1)
        seenAttributes.add(flag)
        current[flag === "secure" ? "secure" : "httpOnly"] = true; continue
      }
      // A single bare segment is a value with no cookie name; name it so.
      if (!current && segments.length === 1) throw cookieError("COOKIE_IMPORT_NAME_REQUIRED", "missing-name")
      throw cookieError("COOKIE_IMPORT_INVALID", "malformed-segment", rows.length)
    }
    const key = segment.slice(0, eq).trim()
    const value = segment.slice(eq + 1).trim()
    if (!key) throw cookieError("COOKIE_IMPORT_NAME_REQUIRED", "missing-name", rows.length)
    if (!value) throw cookieError("COOKIE_IMPORT_INVALID", "empty-value", rows.length)
    const lower = key.toLowerCase()
    // Known Set-Cookie attributes in name=value form must never mint
    // extra cookies named Secure/HttpOnly/Priority/... sent to the site.
    if (current && ["secure", "httponly", "priority", "partitioned", "sameparty", "samesite"].includes(lower) && lower !== "samesite")
      throw cookieError("COOKIE_IMPORT_INVALID", "unknown-attribute", rows.length - 1)
    // An attribute before any cookie (Domain=x; a=1) is likewise not
    // a cookie: it would mint a site cookie literally named Domain.
    if (!current && (PLAIN_ATTRIBUTES.has(lower)
      || ["secure", "httponly", "priority", "partitioned", "sameparty"].includes(lower)))
      throw cookieError("COOKIE_IMPORT_INVALID", "unknown-attribute", 0)
    if (current && PLAIN_ATTRIBUTES.has(lower)) {
      // A repeated attribute is ambiguous (Set-Cookie vs Cookie-header
      // paste); never let the later value silently overwrite the first.
      if (seenAttributes.has(lower)) throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-attribute", rows.length - 1)
      seenAttributes.add(lower)
      if (lower === "domain") current.domain = value
      else if (lower === "path") current.path = value
      else if (lower === "expires") {
        if (seenAttributes.has("max-age")) throw cookieError("COOKIE_IMPORT_INVALID", "ambiguous-expiry", rows.length - 1)
        const ms = Date.parse(value)
        if (Number.isNaN(ms)) throw cookieError("COOKIE_IMPORT_INVALID", "bad-expires-date", rows.length - 1)
        current.expires = Math.floor(ms / 1000)
      } else if (lower === "max-age") {
        if (seenAttributes.has("expires")) throw cookieError("COOKIE_IMPORT_INVALID", "ambiguous-expiry", rows.length - 1)
        const secs = Number(value)
        if (!Number.isInteger(secs) || secs < 0 || secs > 10 * 365 * 86400) throw cookieError("COOKIE_IMPORT_INVALID", "bad-max-age", rows.length - 1)
        current.expires = Math.floor(now) + secs
      } else if (lower === "samesite") current.sameSite = value
      continue
    }
    current = { name: key, value, domain: host }
    seenAttributes = new Set()
    rows.push(current)
  }
  if (!rows.length) throw cookieError("COOKIE_IMPORT_INVALID", "empty-paste")
  if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
  return rows
}

// Shared row validation for both the JSON export and the plain paste: the
// same site-only, Google, expiry, shape and prefix rules apply either way.
function validateCookieRows(rows, site, host, now) {
  const seen = new Set()
  return rows.map((row, rowIndex) => {
    if (!row || typeof row !== "object" || typeof row.name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(row.name))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-name", rowIndex)
    if (typeof row.value !== "string" || !row.value || Buffer.byteLength(row.value) > 8192 || /[\x00-\x20\x7f;]/.test(row.value))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-value", rowIndex)
    // Fixed selected-site cookie domains only. Infinall additionally permits
    // its own parent domain. Google session cookies are never importable:
    // they belong to Google's domains, not the selected site, and harvesting
    // them risks the account. Reject them with their own code so callers can
    // tell a Google export apart from a merely wrong-site export.
    // Domains are case-insensitive and may carry a trailing root dot;
    // normalize before the Google/site checks so a valid paste is not
    // falsely rejected and an uppercase Google domain keeps its code.
    const domain = typeof row.domain === "string" ? row.domain.toLowerCase().replace(/\.$/, "") : row.domain
    // Google domains are rejected explicitly, with their own code, so a
    // Google-cookie file is never mistaken for a wrong-site typo — and
    // so "auto-capture the Google cookie" has no path through this
    // importer at all. No cookie name or value is ever echoed.
    if (typeof domain === "string" && (domain === "google.com" || domain.endsWith(".google.com"))) {
      throw cookieError("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED", "google-domain", rowIndex)
    }
    if (!(site.cookieDomains || [host]).some((candidate) => domain === candidate || domain === `.${candidate}`)) {
      throw cookieError("COOKIE_IMPORT_WRONG_SITE", "wrong-site", rowIndex)
    }
    const path = row.path ?? "/"
    if (typeof path !== "string" || !path.startsWith("/") || path.length > 1024 || /[\x00-\x20\x7f;]/.test(path)) throw cookieError("COOKIE_IMPORT_INVALID", "bad-path", rowIndex)
    for (const key of ["secure", "httpOnly", "session", "hostOnly"]) if (row[key] !== undefined && typeof row[key] !== "boolean") throw cookieError("COOKIE_IMPORT_INVALID", "bad-flag-type", rowIndex)
    const rawExpiry = row.expires ?? row.expirationDate
    let expires
    if (rawExpiry !== undefined && rawExpiry !== -1 && row.session !== true) {
      // Some exporters write milliseconds. A seconds expiry beyond the
      // year 5138 (1e11) cannot be a real session, so treat larger values
      // as milliseconds instead of handing the browser an absurd date.
      if (typeof rawExpiry !== "number" || !Number.isFinite(rawExpiry))
        throw cookieError("COOKIE_IMPORT_INVALID", "bad-expiry-type", rowIndex)
      const expirySeconds = rawExpiry > 1e11 ? rawExpiry / 1000 : rawExpiry
      if (expirySeconds <= now) throw cookieError("COOKIE_IMPORT_EXPIRED", "expired", rowIndex)
      if (expirySeconds > now + 10 * 365 * 86400)
        throw cookieError("COOKIE_IMPORT_INVALID", "expiry-too-far", rowIndex)
      expires = expirySeconds
    }
    const sameSites = { strict: "Strict", lax: "Lax", none: "None", no_restriction: "None", unspecified: "Lax" }
    const sameSiteKey = typeof row.sameSite === "string" ? row.sameSite.toLowerCase() : ""
    const sameSite = row.sameSite === undefined ? "Lax" : Object.hasOwn(sameSites, sameSiteKey) ? sameSites[sameSiteKey] : undefined
    if (row.partitionKey !== undefined || row.partitioned) throw cookieError("COOKIE_IMPORT_INVALID", "partitioned-cookie", rowIndex)
    if (!sameSite) throw cookieError("COOKIE_IMPORT_INVALID", "bad-samesite", rowIndex)
    const secure = row.secure ?? true
    if (sameSite === "None" && !secure || row.name.startsWith("__Secure-") && !secure
      || row.name.startsWith("__Host-") && (!secure || path !== "/" || domain.startsWith("."))) throw cookieError("COOKIE_IMPORT_INVALID", "prefix-rule", rowIndex)
    // Host-only is the safe default: a plain paste or a JSON row without
    // an explicit leading-dot domain / hostOnly:false must not be widened
    // into a domain cookie replayed to every subdomain. The URL form
    // scopes it to exactly this host.
    const hostOnly = row.hostOnly === true || (row.hostOnly === undefined && !domain.startsWith("."))
    const key = `${row.name}\0${domain.replace(/^\./, "")}\0${path}\0${hostOnly ? "host" : "domain"}`
    if (seen.has(key)) throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-cookie", rowIndex)
    seen.add(key)
    const scope = hostOnly
      ? { url: `https://${domain.replace(/^\./, "")}${path}` }
      : { domain, path }
    return { name: row.name, value: row.value, ...scope, secure, httpOnly: row.httpOnly ?? false, sameSite, ...(expires === undefined ? {} : { expires }) }
  })
}

// Import only the user's selected site's session cookies INTO its browser.
// No Google cookie import, token extraction or file writes. The paste is
// either the JSON cookie export or a plain copy from the browser
// (`name=value`, Cookie-header or Set-Cookie form); both are validated
// the same way before any browser mutation.
export const MAX_COOKIE_BYTES = 64 * 1024
export function parseSiteCookies(text, site, now = Date.now() / 1000) {
  if (typeof text !== "string") throw cookieError("COOKIE_IMPORT_INVALID", "not-text")
  if (Buffer.byteLength(text) > MAX_COOKIE_BYTES) throw cookieError("COOKIE_IMPORT_INVALID", "paste-too-large")
  const host = new URL(site.url).hostname
  let rows
  const trimmed = text.trim()
  // Screenshot-reviewed Infinall cookie name only. Recognize the three
  // opaque base64url-style segments; never decode, verify, log or infer
  // identity/expiry from their contents. No cookie names are guessed for
  // other sites. Explicit name=value and JSON always retain their names.
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)) {
    if (site.id === "infinall") {
      rows = [{ name: "refresh_token", value: trimmed, domain: host, secure: true, httpOnly: true }]
      return validateCookieRows(rows, site, host, now)
    }
    if (!site.anonymous) throw cookieError("COOKIE_IMPORT_NAME_REQUIRED", "missing-name")
    // Preserve the existing guest-site parser behavior unchanged.
  }
  try {
    const data = JSON.parse(text)
    rows = Array.isArray(data) ? data : data && Object.keys(data).length === 1 && Array.isArray(data.cookies) ? data.cookies : null
  } catch {
    rows = parsePlainCookies(text, host, now)
  }
  if (!rows) throw cookieError("COOKIE_IMPORT_INVALID", "malformed-json")
  if (!rows.length) throw cookieError("COOKIE_IMPORT_INVALID", "empty-paste")
  if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
  return validateCookieRows(rows, site, host, now)
}

// A failed browser mutation/navigation can leave cookies or site storage
// partially applied. Never combine a second file with that uncertain profile.
// Parsing failures are safe to correct because no browser mutation occurred.
export function createSiteCookieImporter(context, page, site) {
  let attempted = false
  return async (text) => {
    if (attempted) throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
    const cookies = parseSiteCookies(text, site)
    attempted = true
    try {
      await context.addCookies(cookies)
      await navigateSite(page, site)
    } catch (error) {
      const failure = new Error("COOKIE_IMPORT_RESTART_REQUIRED")
      const access = navigationFailureCode(error)
      // A safe structural reason may explain the failed navigation, but never
      // retain a raw cause/URL/cookie or permit a second mutation in this profile.
      if (access) Object.defineProperty(failure, "browserAccessCode", { value: access })
      throw failure
    }
  }
}
