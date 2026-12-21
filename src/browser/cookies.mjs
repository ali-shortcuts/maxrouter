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
// The only errors allowed to leave this parser: a fixed COOKIE_IMPORT_*
// code plus a fixed rule string. Anything else (a TypeError from a
// malformed site/row shape, a URL parse failure, ...) is converted to a
// coded rejection with no cause retained, so input text — which may be a
// live session value — can never be echoed back in an error message.
function codedCookieError(error, rule, rowIndex) {
  return error instanceof Error && /^COOKIE_IMPORT_[A-Z_]+$/.test(error.message)
    && typeof error.rule === "string"
    ? error
    : cookieError("COOKIE_IMPORT_INVALID", rule, rowIndex)
}

// Netscape cookies.txt (curl, yt-dlp, Cookie-Editor "Netscape" export):
// tab-separated domain, include-subdomains, path, secure, expiry, name,
// value; HttpOnly rows carry a `#HttpOnly_` domain prefix, other `#`
// lines are comments. Expiry 0 is a session cookie.
function looksLikeNetscape(text) {
  return text.split(/\r?\n/).some((line) => line.split("\t").length >= 7
    && /^(#HttpOnly_)?\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(line.split("\t")[0].trim()))
}
function parseNetscapeCookies(text) {
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || (trimmed.startsWith("#") && !trimmed.startsWith("#HttpOnly_"))) continue
    const fields = line.split("\t")
    if (fields.length < 7) continue
    const [rawDomain, , path, secure, expiry, name, ...rest] = fields
    const httpOnly = rawDomain.startsWith("#HttpOnly_")
    const domain = rawDomain.replace(/^#HttpOnly_/, "").trim()
    const expires = Number(expiry)
    rows.push({ name: name.trim(), value: rest.join("\t").trim(), domain,
      path: path.trim() || "/", secure: /^true$/i.test(secure.trim()), httpOnly,
      ...(Number.isFinite(expires) && expires > 0 ? { expires } : { session: true }) })
  }
  if (!rows.length) throw cookieError("COOKIE_IMPORT_INVALID", "malformed-netscape")
  if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
  return rows
}
// Copies users actually make: a DevTools `Cookie:`/`Set-Cookie:` header
// line, a curl `-b '...'` fragment, or the whole paste wrapped in quotes.
function stripPasteWrapper(text) {
  let out = text.trim()
  out = out.replace(/^(?:-b|--cookie)\s+/, "")
  if (out.length >= 2 && ((out.startsWith("'") && out.endsWith("'")) || (out.startsWith('"') && out.endsWith('"'))))
    out = out.slice(1, -1).trim()
  out = out.replace(/^(?:cookie|set-cookie)\s*:\s*/i, "")
  return out
}
const unquoteValue = (value) =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value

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
    const value = unquoteValue(segment.slice(eq + 1).trim())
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
function validateCookieRows(rows, site, host, now, { bulk = false } = {}) {
  const seen = new Map()
  const dropped = []
  const validated = []
  // Own-site scope: the site host, its subdomains, and its parent
  // domain (chat.deepseek.com sessions are commonly exported with
  // .deepseek.com cookies; rejecting those made every DeepSeek paste
  // fail). The parent is never a bare public suffix for our sites.
  const labels = host.split(".")
  const parent = labels.length > 2 ? labels.slice(1).join(".") : null
  const ownDomain = (domain) => {
    const bare = domain.replace(/^\./, "")
    return (site.cookieDomains || [host]).some((candidate) =>
      bare === candidate || bare.endsWith(`.${candidate}`))
      || (parent !== null && (bare === parent || bare.endsWith(`.${parent}`)))
  }
  rows.forEach((row, rowIndex) => {
   try { validated.push(validateCookieRow(row, rowIndex)) }
   catch (error) {
     // Bulk exports (EditThisCookie/Cookie-Editor/Netscape) routinely
     // carry expired, empty, partitioned, Google or unrelated
     // rows beside the session rows. Dropping an unusable row never
     // imports it; rejecting the whole paste made every real export
     // fail. A strict plain paste keeps precise single-cookie errors.
     const coded = codedCookieError(error, "malformed-row", rowIndex)
     if (!bulk) throw coded
     dropped.push(coded)
   }
  })
  if (!validated.length && dropped.length) {
    // Nothing usable: keep the most precise reason (Google export,
    // expired session, wrong site) instead of importing zero cookies.
    const rank = (e) => e.message === "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED" ? 0
      : e.message === "COOKIE_IMPORT_EXPIRED" ? 1
      : e.message === "COOKIE_IMPORT_WRONG_SITE" ? 2 : 3
    throw dropped.sort((a, b) => rank(a) - rank(b))[0]
  }
  return validated.filter(Boolean)
  function validateCookieRow(row, rowIndex) {
    if (!row || typeof row !== "object" || typeof row.name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(row.name))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-name", rowIndex)
    if (typeof row.value === "number") row = { ...row, value: String(row.value) }
    if (typeof row.value === "string") row = { ...row, value: unquoteValue(row.value) }
    // Space is not a cookie-octet: a value containing one is a mangled
    // paste (e.g. trailing junk after the value), and importing it would
    // silently install a wrong session cookie. Reject it coded instead.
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
    if (typeof domain !== "string" || !ownDomain(domain)) {
      // A full browser export mixes in analytics/third-party rows:
      // in bulk mode the wrapper drops this row (never importing it);
      // a single-row paste fails precisely here.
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
      const numericExpiry = typeof rawExpiry === "string"
        ? (/^\d+(\.\d+)?$/.test(rawExpiry.trim()) ? Number(rawExpiry) : Date.parse(rawExpiry) / 1000)
        : rawExpiry
      if (typeof numericExpiry !== "number" || !Number.isFinite(numericExpiry))
        throw cookieError("COOKIE_IMPORT_INVALID", "bad-expiry-type", rowIndex)
      const expirySeconds = numericExpiry > 1e11 ? numericExpiry / 1000 : numericExpiry
      // Bulk wrapper drops an expired analytics row; alone it fails precise.
      if (expirySeconds <= now) throw cookieError("COOKIE_IMPORT_EXPIRED", "expired", rowIndex)
      if (expirySeconds > now + 10 * 365 * 86400)
        throw cookieError("COOKIE_IMPORT_INVALID", "expiry-too-far", rowIndex)
      expires = expirySeconds
    }
    const sameSites = { strict: "Strict", lax: "Lax", none: "None", no_restriction: "None", unspecified: "Lax" }
    const sameSiteKey = typeof row.sameSite === "string" ? row.sameSite.toLowerCase() : ""
    const sameSite = row.sameSite === undefined ? "Lax" : Object.hasOwn(sameSites, sameSiteKey) ? sameSites[sameSiteKey] : undefined
    if (row.partitionKey !== undefined || row.partitioned) throw cookieError("COOKIE_IMPORT_INVALID", "partitioned-cookie", rowIndex)
    if (!sameSite && !bulk) throw cookieError("COOKIE_IMPORT_INVALID", "bad-samesite", rowIndex)
    const effectiveSameSite = sameSite || "Lax"
    const secure = row.secure ?? true
    if (effectiveSameSite === "None" && !secure || row.name.startsWith("__Secure-") && !secure
      || row.name.startsWith("__Host-") && (!secure || path !== "/" || domain.startsWith("."))) throw cookieError("COOKIE_IMPORT_INVALID", "prefix-rule", rowIndex)
    // Host-only is the safe default: a plain paste or a JSON row without
    // an explicit leading-dot domain / hostOnly:false must not be widened
    // into a domain cookie replayed to every subdomain. The URL form
    // scopes it to exactly this host.
    const hostOnly = row.hostOnly === true || (row.hostOnly === undefined && !domain.startsWith("."))
    const key = `${row.name}\0${domain.replace(/^\./, "")}\0${path}\0${hostOnly ? "host" : "domain"}`
    if (seen.has(key)) {
      if (!bulk) throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-cookie", rowIndex)
      const prior = seen.get(key)
      // Identical duplicate rows are common in merged exports; keep
      // the first. A conflicting bulk duplicate keeps the later row.
      if (prior.value === row.value) return null
      validated[prior.index] = null
    }
    seen.set(key, { index: validated.length, value: row.value })
    const scope = hostOnly
      ? { url: `https://${domain.replace(/^\./, "")}${path}` }
      : { domain, path }
    return { name: row.name, value: row.value, ...scope, secure, httpOnly: row.httpOnly ?? false, sameSite: effectiveSameSite, ...(expires === undefined ? {} : { expires }) }
  }
}

// Import only the user's selected site's session cookies INTO its browser.
// No Google cookie import, token extraction or file writes. The paste is
// either the JSON cookie export or a plain copy from the browser
// (`name=value`, Cookie-header or Set-Cookie form); both are validated
// the same way before any browser mutation.
export const MAX_COOKIE_BYTES = 64 * 1024
export function parseSiteCookies(text, site, now = Date.now() / 1000) {
  try {
    return parseSiteCookiesInner(text, site, now)
  } catch (error) {
    throw codedCookieError(error, "malformed-paste")
  }
}
function parseSiteCookiesInner(text, site, now) {
  if (typeof text !== "string") throw cookieError("COOKIE_IMPORT_INVALID", "not-text")
  if (Buffer.byteLength(text) > MAX_COOKIE_BYTES) throw cookieError("COOKIE_IMPORT_INVALID", "paste-too-large")
  const host = new URL(site.url).hostname
  let rows
  const trimmed = stripPasteWrapper(text)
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
  const unwrapped = trimmed
  if (looksLikeNetscape(unwrapped)) {
    const netscapeRows = parseNetscapeCookies(unwrapped)
    return validateCookieRows(netscapeRows, site, host, now, { bulk: netscapeRows.length > 1 })
  }
  let bulk = false
  try {
    const data = JSON.parse(unwrapped)
    rows = Array.isArray(data) ? data
      // Wrapper metadata (exportedAt etc.) is fine, but a full
      // storage-state export also carries web-storage `origins`;
      // never import that.
      : data && Array.isArray(data.cookies) && !("origins" in data) ? data.cookies
      : data && typeof data.name === "string" && "value" in data ? [data]
      : null
    bulk = Array.isArray(rows) && rows.length > 1
  } catch {
    rows = parsePlainCookies(unwrapped, host, now)
  }
  if (!rows) throw cookieError("COOKIE_IMPORT_INVALID", "malformed-json")
  if (!rows.length) throw cookieError("COOKIE_IMPORT_INVALID", "empty-paste")
  if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
  return validateCookieRows(rows, site, host, now, { bulk })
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
      // Explicit paste replaces this site's session in the profile:
      // remove the site's existing cookies first so two website
      // identities never hybridize, instead of refusing every import
      // into a profile that Connect already created. Other domains
      // (e.g. a manual Google sign-in in the same profile) stay.
      if (typeof context.clearCookies === "function") {
        const host = new URL(site.url).hostname
        for (const domain of new Set([host, ...(site.cookieDomains || [])]))
          await context.clearCookies({ domain }).catch(() => {})
      }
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
