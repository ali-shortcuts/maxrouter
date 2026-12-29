import { navigateSite, navigationFailureCode, recordedNavigationFailure } from "./navigation.mjs"
import { hasDuplicateJsonKeys } from "./options.mjs"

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

// ---- Per-site cookie map (owner sequencing rule 2026-12-22: map
// first, then recognise) ----
// One explicit map for all eight sites: own domain scope, primary
// session cookie name or name pattern ONLY where established by
// code/docs/owner evidence (unknown stays unknown, never invented),
// supporting cookies observed to travel with a session, and the
// site-surface driver status so cookie recognition is never
// presented as chat readiness for an unmapped site. The parser
// recognises pastes against this map; docs/COOKIES.md mirrors it.
// Evidence: Infinall refresh_token (screenshot-reviewed, shipped
// shortcut); Arena arena-auth-prod* prefix + supporting names
// (owner DevTools screenshot 2026-12-22, names only, full suffix
// not visible, two rows seen so chunked rows travel together).
// Every other primary name is unknown until owner evidence (cookie
// NAMES only, never values) or a reviewed capture establishes it.
// guestChatMapped means a reviewed guest-chat map exists (Duck.ai,
// Gemma only); it is NOT sites.mjs `anonymous` (a reachable landing
// page, true also for fail-closed G4F/AskAI/T3).
export const SITE_COOKIE_MAP = Object.freeze({
  duckai: Object.freeze({ host: "duck.ai", parentDomain: null,
    primaryCookieName: null, primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "reviewed-map", guestChatMapped: true }),
  g4f: Object.freeze({ host: "g4f.dev", parentDomain: null,
    primaryCookieName: null, primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "fail-closed", guestChatMapped: false }),
  askai: Object.freeze({ host: "askai.free", parentDomain: null,
    primaryCookieName: null, primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "fail-closed", guestChatMapped: false }),
  "t3-chat": Object.freeze({ host: "t3.chat", parentDomain: null,
    primaryCookieName: null, primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "fail-closed", guestChatMapped: false }),
  gemma: Object.freeze({ host: "gemmaai.online", parentDomain: null,
    primaryCookieName: null, primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "reviewed-map", guestChatMapped: true }),
  infinall: Object.freeze({ host: "app.infinall.ai",
    parentDomain: "infinall.ai",
    primaryCookieName: "refresh_token", primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "fail-closed", guestChatMapped: false }),
  arena: Object.freeze({ host: "arena.ai", parentDomain: null,
    primaryCookieName: null,
    primaryCookieNamePrefix: "arena-auth-prod",
    supportingCookieNames: Object.freeze([
      "arena_acq_source", "arena_device_id", "arena_visit_id"]),
    driver: "candidate-structural", guestChatMapped: false }),
  deepseek: Object.freeze({ host: "chat.deepseek.com",
    parentDomain: "deepseek.com",
    primaryCookieName: null, primaryCookieNamePrefix: null,
    supportingCookieNames: Object.freeze([]),
    driver: "structural-toggle", guestChatMapped: false })
})
export const siteCookieMap = (site) =>
  SITE_COOKIE_MAP[site?.id] ?? null
// Accepted paste shapes for every site (validated own-site only):
// name=value (one or many, ';' or newline separated), Cookie: /
// Set-Cookie: header lines, curl -b/--cookie fragments and full
// curl commands carrying them, JSON array exports (Cookie-Editor /
// EditThisCookie), {cookies:[...]} wrappers, a single {name,value}
// object, a JSON name->value object map, Netscape cookies.txt, and
// DevTools Application>Cookies tab-separated rows (name, value,
// domain, ...). Rows without a domain belong to the selected site
// host. A bare value maps only where the map names an exact
// primary cookie (Infinall refresh_token today).
export const COOKIE_PASTE_SHAPES = Object.freeze([
  "name=value", "cookie-header", "set-cookie-header", "curl-cookie",
  "json-array", "json-cookies-wrapper", "json-single-object",
  "json-object-map", "netscape", "devtools-row"
])

const PLAIN_ATTRIBUTES = new Set(["domain", "path", "expires", "max-age", "samesite"])
// Every rejection carries a precise rule (and row index when known) so the
// owner's paste test reports exactly what to fix. Rules are fixed local
// strings; cookie names/values/domains are never echoed.
function cookieError(code, rule, rowIndex) {
  const error = new Error(code)
  Object.defineProperties(error, {
    rule: { value: rule },
    // Exact monitor precision (cycle 78 H77-5/H77-10): every
    // refusal names its inner stage and next step from the fixed
    // rule vocabulary only; no cookie name/value/domain is echoed.
    // Parsing runs before any browser mutation, so a refusal here
    // always leaves an existing session untouched.
    innerStage: { value: `cookie-import-${rule}` },
    nextStep: { value: "fix the named cookie row and paste the corrected export again; nothing was applied and any existing signed-in session was left untouched" },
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
// Internal marker: Netscape FALSE is host-only even with a
// leading dot (documented format semantics), so such rows are
// not the hostOnly/dot scope contradiction JSON rows can state.
const NETSCAPE_ROW = Symbol("netscape-row")
function parseNetscapeCookies(text) {
  const rows = []
  let dataLine = 0
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || (trimmed.startsWith("#") && !trimmed.startsWith("#HttpOnly_"))) continue
    const fields = line.split("\t")
    // Cycle 78 H77-5: a malformed/truncated data line (fewer than
    // the seven Netscape fields) must fail closed, never be
    // silently skipped. Skipping it imported the surviving rows,
    // cleared the profile's existing session first, and reported
    // success for a paste whose session row may be the truncated
    // line. Refusing here is before any browser mutation, so the
    // existing session stays untouched.
    if (fields.length < 7)
      throw cookieError("COOKIE_IMPORT_INVALID", "malformed-netscape", dataLine)
    dataLine++
    const [rawDomain, includeSubdomains, path, secure, expiry, name, ...rest] = fields
    const httpOnly = rawDomain.startsWith("#HttpOnly_")
    const domain = rawDomain.replace(/^#HttpOnly_/, "").trim()
    // TRUE is a domain cookie (subdomains included) even without a
    // leading dot; FALSE is host-only even with one. A field that is
    // neither TRUE nor FALSE, a malformed secure flag, or a non-numeric
    // / negative expiry is never guessed at (guessing session:true for
    // a junk expiry would resurrect a dead cookie): the sentinel
    // values fail shared validation, so a bulk file drops the row and
    // a single-row paste rejects coded. Expiry 0 is a session cookie.
    const flag = (field) => /^true$/i.test(field.trim()) ? true
      : /^false$/i.test(field.trim()) ? false : null
    const subdomains = flag(includeSubdomains)
    const secureFlag = flag(secure)
    const expiryText = expiry.trim()
    const expires = /^\d+(\.\d+)?$/.test(expiryText) ? Number(expiryText) : Number.NaN
    rows.push({ [NETSCAPE_ROW]: true,
      name: name.trim(), value: rest.join("\t").trim(), domain,
      path: path.trim() || "/",
      secure: secureFlag === null ? "malformed" : secureFlag, httpOnly,
      hostOnly: subdomains === null ? "malformed" : !subdomains,
      ...(expires === 0 ? { session: true } : { expires }) })
  }
  if (!rows.length) throw cookieError("COOKIE_IMPORT_INVALID", "malformed-netscape")
  if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
  return rows
}
// Copies users actually make: a DevTools `Cookie:`/`Set-Cookie:` header
// line, a curl `-b '...'` fragment, or the whole paste wrapped in quotes.
function stripPasteWrapper(text) {
  let out = text.replace(/^\uFEFF/, "").trim()
  // A whole curl command copied from DevTools "Copy as cURL": take
  // only its cookie argument (-b/--cookie or a Cookie: header);
  // the URL and other headers are never used or stored.
  if (/^curl\b/i.test(out)) {
    // Quote-aware token scan: a "-b" inside another quoted header
    // value is data, not the cookie flag, and must never be the
    // extracted argument. Only a bare -b/--cookie token (or an
    // -H "Cookie: ..." header token) names the cookie argument.
    const tokens = []
    let token = "", quote = null
    for (let i = 0; i < out.length; i++) {
      const ch = out[i]
      if (quote) {
        if (ch === quote) quote = null
        else if (ch === "\\" && quote === '"' && i + 1 < out.length)
          token += out[++i]
        else token += ch
      } else if (ch === "'" || ch === '"') quote = ch
      else if (ch === "\\" && i + 1 < out.length) token += out[++i]
      else if (/\s/.test(ch)) {
        if (token) { tokens.push(token); token = "" }
      } else token += ch
    }
    if (quote) throw cookieError("COOKIE_IMPORT_INVALID", "unmatched-quote")
    if (token) tokens.push(token)
    // Repeated -b/--cookie/Cookie: arguments all belong to the
    // paste (curl sends them together); taking only the first
    // silently dropped session rows. A -b @file argument names a
    // cookie file on disk, never cookie text: refuse precisely
    // instead of importing the filename as a bare value.
    const cookieArgs = []
    for (let i = 1; i < tokens.length; i++) {
      let arg = null
      if (tokens[i] === "-b" || tokens[i] === "--cookie")
        arg = tokens[i + 1] ?? null
      else if (tokens[i].startsWith("--cookie="))
        arg = tokens[i].slice("--cookie=".length)
      else if (/^-b\S/.test(tokens[i])) arg = tokens[i].slice(2)
      else if (tokens[i] === "-H" || tokens[i] === "--header") {
        const header = /^cookie\s*:\s*(.*)$/i.exec(tokens[i + 1] ?? "")
        if (header) arg = header[1]
      } else if (tokens[i].startsWith("--header=")) {
        const header = /^cookie\s*:\s*(.*)$/i.exec(
          tokens[i].slice("--header=".length))
        if (header) arg = header[1]
      } else if (/^-H\S/.test(tokens[i])) {
        // Attached form: -H'Cookie: ...' tokenises to one token.
        const header = /^cookie\s*:\s*(.*)$/i.exec(tokens[i].slice(2))
        if (header) arg = header[1]
      }
      if (arg !== null) {
        // Flag-shaped argument (P10): "-b --compressed" names no
        // cookie text; importing the flag as a bare value would
        // install a wrong session. A cookie pair always has "=".
        if (/^--?[A-Za-z]/.test(arg) && !arg.includes("="))
          throw cookieError("COOKIE_IMPORT_INVALID", "curl-no-cookie")
        if (arg.startsWith("@"))
          throw cookieError("COOKIE_IMPORT_INVALID", "curl-cookie-file")
        if (arg.trim()) cookieArgs.push(arg.trim())
      }
    }
    if (!cookieArgs.length)
      throw cookieError("COOKIE_IMPORT_INVALID", "curl-no-cookie")
    out = cookieArgs.join("; ")
  }
  // A curl header fragment copied alone: --header=Cookie: ...,
  // --header 'Cookie: ...' or -H 'Cookie: ...'. Only a Cookie
  // header names cookie text; any other header refuses precisely
  // instead of minting a cookie out of the header line.
  const headerArg = out.match(
    /^(?:--header=|--header\s+|-H(?=\s|['"]|cookie\s*:)\s*)([\s\S]+)$/i)
  if (headerArg) {
    let arg = headerArg[1].trim()
    if (arg.length >= 2 && ((arg.startsWith("'") && arg.endsWith("'"))
      || (arg.startsWith('"') && arg.endsWith('"'))))
      arg = arg.slice(1, -1).trim()
    else if (/^['"]/.test(arg))
      throw cookieError("COOKIE_IMPORT_INVALID", "unmatched-quote")
    const cookieHeader = arg.match(/^cookie\s*:\s*([\s\S]+)$/i)
    if (!cookieHeader)
      throw cookieError("COOKIE_IMPORT_INVALID", "curl-no-cookie")
    return { text: cookieHeader[1].trim(), kind: "cookie" }
  }
  const attached = out.match(/^(?:--cookie=|-b(?=\S)|--cookie\s+|-b\s+)([\s\S]+)$/)
  if (attached) {
    out = attached[1].trim()
    if (/^--?[A-Za-z]/.test(out) && !out.includes("="))
      throw cookieError("COOKIE_IMPORT_INVALID", "curl-no-cookie")
  }
  if (out.length >= 2 && ((out.startsWith("'") && out.endsWith("'")) || (out.startsWith('"') && out.endsWith('"'))))
    out = out.slice(1, -1).trim()
  else if (/^['"]/.test(out))
    throw cookieError("COOKIE_IMPORT_INVALID", "unmatched-quote")
  const header = out.match(/^(cookie|set-cookie)\s*:\s*/i)
  const kind = header ? header[1].toLowerCase() : null
  if (header) out = out.slice(header[0].length)
  return { text: out, kind }
}
const unquoteValue = (value) =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value

// DevTools Application > Cookies copy: tab-separated rows of
// name, value, domain, path, expires, size, HttpOnly, Secure,
// SameSite, Partition Key, Priority. Every column present is
// honoured: an expired
// Expires value must never resurrect as a session cookie, and
// HttpOnly/SameSite must never silently downgrade. A non-empty
// Partition Key column (cycle 78 H77-10) marks a partitioned
// (CHIPS) cookie: it is carried into shared validation, which
// refuses/drops it as partitioned-cookie, never imported as an
// unpartitioned cookie with widened scope. Secure is
// additionally forced by shared validation. A two-column
// name<tab>value row is the same copy trimmed down. The copied
// header row (Name/Value/Domain/...) is skipped, and a row with
// an empty value among valid rows is kept as an invalid row so
// bulk validation drops and counts it instead of nulling the
// whole paste into a generic failure.
function parseDevToolsRows(text, host) {
  const rows = []
  const flag = (field) => field === undefined || field === "" ? undefined
    : /^(?:✓|✔|true|yes)$/i.test(field) ? true
    : /^(?:false|no)$/i.test(field) ? false : "malformed"
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const fields = line.split("\t").map((field) => field.trim())
    // Trailing empty columns are copy artefacts, not an empty
    // domain column: name<tab>value<tab> is the two-column copy.
    while (fields.length > 2 && fields[fields.length - 1] === "")
      fields.pop()
    if (fields.length < 2) return null
    const [name, value, domain, path, expires, , httpOnly, secure,
      sameSite, partitionKey] = fields
    if (/^name$/i.test(name) && /^value$/i.test(value)) continue
    // A name carrying "=" is the plain name=value grammar with a
    // tab in it, not a DevTools row; leave it to that parser.
    if (name.includes("=")) return null
    const domainLike = domain !== undefined && domain !== ""
      && /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(domain)
    // Third column, when present and non-empty, must look like a
    // domain; otherwise this is not a DevTools cookie row copy.
    if (domain && !domainLike) return null
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(name) || !value) {
      // A domain-shaped row with a bad name/empty value is still a
      // DevTools row: keep it invalid for bulk drop+count (alone
      // it refuses coded) instead of discarding the whole paste.
      // Two-column copy with an empty value and no domain column:
      // keep it invalid for bulk drop+count (alone it refuses
      // bad-value) instead of voiding the whole paste.
      if (!domainLike && !(!value && domain === undefined
        && /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(name))) return null
      rows.push({ name: name || "invalid", value: value || "",
        domain: domain || host })
      continue
    }
    const row = { name, value: unquoteValue(value),
      // Exactly two columns is the trimmed name/value copy: rows
      // take the selected site host. A wider row with an empty
      // domain column stays domain-less (missing-domain drop).
      ...(domain ? { domain } : fields.length === 2 ? { domain: host } : {}),
      ...(path && path.startsWith("/") ? { path } : {}) }
    if (expires && !/^session$/i.test(expires)) {
      const ms = Date.parse(expires)
      // An unparseable expiry is never guessed as a session
      // cookie: the sentinel fails shared validation (bulk drop,
      // single-row coded refusal).
      row.expires = Number.isNaN(ms) ? Number.NaN : Math.floor(ms / 1000)
    }
    const httpOnlyFlag = flag(httpOnly)
    if (httpOnlyFlag !== undefined) row.httpOnly = httpOnlyFlag
    const secureFlag = flag(secure)
    if (secureFlag !== undefined) row.secure = secureFlag
    if (sameSite) row.sameSite = sameSite
    // H77-10: never ignore the Partition Key column. Any
    // non-empty value means this row was partitioned under a
    // top-level site; shared validation refuses it exactly
    // (partitioned-cookie) instead of widening it to an
    // unpartitioned own-site cookie. An empty column (the
    // ordinary unpartitioned copy, Priority may follow) is exact.
    if (partitionKey) row.partitionKey = partitionKey
    rows.push(row)
  }
  return rows.length ? rows : null
}
function parsePlainCookies(text, host, now, kind = null) {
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
    // A lone segment whose value is only base64 padding
    // (abc123==, abc%3Ddef==) is a bare value copied without its
    // cookie name, not a cookie named abc123 with value "=":
    // name it missing-name instead of importing a wrong session.
    if (!current && segments.length === 1 && /^=+$/.test(value))
      throw cookieError("COOKIE_IMPORT_NAME_REQUIRED", "missing-name", 0)
    const lower = key.toLowerCase()
    // Known Set-Cookie attributes in name=value form must never mint
    // extra cookies named Secure/HttpOnly/Priority/... sent to the site.
    if (current && ["secure", "httponly", "priority", "partitioned", "sameparty", "samesite"].includes(lower) && lower !== "samesite")
      throw cookieError("COOKIE_IMPORT_INVALID", "unknown-attribute", rows.length - 1)
    // An attribute before any cookie (Domain=x; a=1) is likewise not
    // a cookie: it would mint a site cookie literally named Domain.
    if (kind !== "cookie" && !current && (PLAIN_ATTRIBUTES.has(lower)
      || ["secure", "httponly", "priority", "partitioned", "sameparty"].includes(lower)))
      throw cookieError("COOKIE_IMPORT_INVALID", "unknown-attribute", 0)
    if (kind !== "cookie" && current && PLAIN_ATTRIBUTES.has(lower)) {
      // A repeated attribute is ambiguous (Set-Cookie vs Cookie-header
      // paste); never let the later value silently overwrite the first.
      if (seenAttributes.has(lower)) throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-attribute", rows.length - 1)
      seenAttributes.add(lower)
      // A Domain attribute makes a domain cookie (subdomains
      // included) whether or not it carries a leading dot, and even
      // when it names the site host itself; only a paste with no
      // Domain attribute at all is host-only.
      if (lower === "domain") { current.domain = value; current.hostOnly = false }
      else if (lower === "path") current.path = value
      else if (lower === "expires") {
        const ms = Date.parse(value)
        if (Number.isNaN(ms)) throw cookieError("COOKIE_IMPORT_INVALID", "bad-expires-date", rows.length - 1)
        // RFC 6265: Max-Age takes precedence over Expires when both
        // are present (many servers send both); never reject for it.
        if (!seenAttributes.has("max-age")) current.expires = Math.floor(ms / 1000)
      } else if (lower === "max-age") {
        const secs = /^\d+$/.test(value) ? Number(value) : Number.NaN
        if (!Number.isInteger(secs) || secs < 0) throw cookieError("COOKIE_IMPORT_INVALID", "bad-max-age", rows.length - 1)
        // Consistent with far-future Expires: a Max-Age beyond
        // ten years clamps to the browser's ~400-day cap instead
        // of rejecting an otherwise valid own-site session row.
        current.expires = secs > 10 * 365 * 86400
          ? Math.floor(now) + 400 * 86400 : Math.floor(now) + secs
      } else if (lower === "samesite") current.sameSite = value
      continue
    }
    if (kind === "set-cookie" && current)
      throw cookieError("COOKIE_IMPORT_INVALID", "unknown-attribute", rows.length - 1)
    current = { name: key, value, domain: host }
    seenAttributes = new Set()
    rows.push(current)
  }
  if (!rows.length) throw cookieError("COOKIE_IMPORT_INVALID", "empty-paste")
  if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
  return rows
}

// Own-site scope: the site host, its subdomains, and its parent
// domain exactly (chat.deepseek.com sessions are commonly exported
// with .deepseek.com cookies; rejecting those made every DeepSeek
// paste fail). A sibling subdomain (evil.infinall.ai beside
// app.infinall.ai) is a different site's cookie and is refused,
// even though the parent domain itself is allowed. The parent is
// never a bare public suffix for our sites. The same scope decides
// which existing cookies the importer clears before replacing a
// session, so import and clear can never drift apart. `domain` is
// already lowercased with any trailing root dot removed; a single
// leading dot (domain-cookie spelling) is ignored for scope.
function ownCookieDomain(domain, site, host) {
  const bare = domain.replace(/^\./, "")
  const labels = host.split(".")
  const parent = labels.length > 2 ? labels.slice(1).join(".") : null
  return bare === host || bare.endsWith(`.${host}`)
    || (parent !== null && bare === parent)
    || (site.cookieDomains || []).some((entry) => typeof entry === "string"
      && entry.toLowerCase().replace(/^\./, "").replace(/\.$/, "") === bare)
}
// LDH labels only: 1-63 chars, alphanumerics and interior hyphens,
// no empty label (so "..duck.ai" / "x..duck.ai" never pass as
// own-site), no underscore/port/wildcard/path characters, bounded
// total length. A single leading dot is the domain-cookie spelling.
function malformedDomainLabels(domain) {
  const bare = domain.replace(/^\./, "")
  if (!bare || bare.length > 253) return true
  return bare.split(".").some((label) =>
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label) || label.length > 63)
}

// Shared row validation for both the JSON export and the plain paste: the
// same site-only, Google, expiry, shape and prefix rules apply either way.
function validateCookieRows(rows, site, host, now, { bulk = false } = {}) {
  // A bulk export mixing explicit-domain rows with domain-less
  // rows is ambiguous: a domain-less row there may belong to
  // another site whose domain the exporter stripped, and
  // assigning it to the selected host would import it as
  // own-site. Such rows drop (missing-domain). When every row
  // is domain-less (object map, selected-site export) the host
  // selection is the scope, as documented.
  const hasExplicitDomain = rows.some((row) => row
    && typeof row === "object"
    && ((typeof row.domain === "string" && row.domain !== "")
      || typeof row.url === "string"))
  const seen = new Map()
  const dropped = []
  const validated = []
  // A dropped row that IS the known session row (Infinall
  // refresh_token, one Arena arena-auth-prod* chunk) is not bulk
  // noise: importing the surviving supporting rows would clear the
  // preserved profile session first and replace a live sign-in
  // with a session-less paste. Such a paste refuses precisely
  // below, before any browser mutation, unless a valid row with
  // the same name survives (an expired duplicate beside the live
  // row). A foreign-domain row merely sharing the session name is
  // another site's cookie and still just drops.
  const map = siteCookieMap(site)
  const isSessionRow = (row) => typeof row?.name === "string"
    && ((map?.primaryCookieName && row.name === map.primaryCookieName)
      || (map?.primaryCookieNamePrefix
        && row.name.startsWith(map.primaryCookieNamePrefix)))
  const droppedSessionRows = []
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
     if (isSessionRow(row)
       && !["wrong-site", "google-domain"].includes(coded.rule))
       droppedSessionRows.push({ name: row.name, error: coded })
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
  const kept = validated.filter(Boolean)
  // Refuse before the importer can clear the preserved session:
  // the exact code/row survive, and the rule names both the stage
  // (the session row itself dropped) and the inner reason, so the
  // monitor and prompt say why, where, and that nothing applied.
  const keptNames = new Set(kept.map((row) => row.name))
  const lostSession = droppedSessionRows
    .find((entry) => !keptNames.has(entry.name))
  if (lostSession)
    throw cookieError(lostSession.error.message,
      `session-row-${lostSession.error.rule}`,
      lostSession.error.rowIndex)
  Object.defineProperties(kept, {
    droppedCount: { value: dropped.length },
    droppedRules: { value: Object.freeze(dropped.map((e) => e.rule)) }
  })
  return kept
  function validateCookieRow(row, rowIndex) {
    if (!row || typeof row !== "object" || typeof row.name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(row.name))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-name", rowIndex)
    // Numeric precision (P10): an integer beyond the safe range
    // was already rounded by JSON.parse, so String(value) would
    // silently install a different session value. Refuse it;
    // the exporter must quote large numeric values as strings.
    if (typeof row.value === "number"
      && (!Number.isFinite(row.value)
        || (Number.isInteger(row.value)
          && !Number.isSafeInteger(row.value))))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-value", rowIndex)
    if (typeof row.value === "number") row = { ...row, value: String(row.value) }
    if (typeof row.value === "string") row = { ...row, value: unquoteValue(row.value) }
    // Space is not a cookie-octet: a value containing one is a mangled
    // paste (e.g. trailing junk after the value), and importing it would
    // silently install a wrong session cookie. Reject it coded instead.
    if (typeof row.value !== "string" || !row.value || /[\x00-\x20\x7f;]/.test(row.value))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-value", rowIndex)
    // Chromium stores at most 4096 bytes of name+value per cookie
    // (synthetic-Chrome proof 2026-12-22: name+value 4096 stored,
    // 4097 refused by Storage.setCookies). A larger row must refuse
    // here, before any browser mutation: accepting it cleared the
    // profile's existing own-site session, then addCookies threw
    // and the import misreported COOKIE_IMPORT_RESTART_REQUIRED
    // for a paste no restart can ever fix. In bulk the row drops
    // and counts as droppedTooLarge; alone it fails precisely.
    if (Buffer.byteLength(row.name) + Buffer.byteLength(row.value) > 4096)
      throw cookieError("COOKIE_IMPORT_INVALID", "cookie-too-large", rowIndex)
    // Fixed selected-site cookie domains only. Infinall additionally permits
    // its own parent domain. Google session cookies are never importable:
    // they belong to Google's domains, not the selected site, and harvesting
    // them risks the account. Reject them with their own code so callers can
    // tell a Google export apart from a merely wrong-site export.
    // Domains are case-insensitive and may carry a trailing root dot;
    // normalize before the Google/site checks so a valid paste is not
    // falsely rejected and an uppercase Google domain keeps its code.
    // Rows without a domain (some exporters omit it; a JSON
    // name->value map has none) belong to the site the user
    // selected in the host — that selection is the scope. A
    // Playwright-style url field names its own host the same way.
    // An explicit wrong/Google domain still refuses below.
    let rawDomain = row.domain
    let urlPath = null
    if ((rawDomain === undefined || rawDomain === null || rawDomain === "")
      && typeof row.url === "string") {
      try {
        const parsed = new URL(row.url)
        rawDomain = parsed.hostname
        // The url path is part of the cookie's scope: honour it
        // exactly instead of silently widening the row to /.
        if (parsed.pathname && parsed.pathname !== "/")
          urlPath = parsed.pathname
      } catch { rawDomain = row.url }
    }
    if (bulk && hasExplicitDomain
      && (rawDomain === undefined || rawDomain === null
        || rawDomain === ""))
      throw cookieError("COOKIE_IMPORT_INVALID", "missing-domain", rowIndex)
    const domain = rawDomain === undefined || rawDomain === null || rawDomain === ""
      ? host
      : typeof rawDomain === "string" ? rawDomain.toLowerCase().replace(/\.$/, "") : rawDomain
    // Scope contradictions are never silently resolved
    // (H20-12): an explicit domain beside a url naming another
    // host, or hostOnly:true beside a leading-dot domain
    // cookie spelling, states two scopes at once.
    if (typeof row.domain === "string" && row.domain !== ""
      && typeof row.url === "string") {
      let urlHost = null
      try { urlHost = new URL(row.url).hostname } catch { urlHost = null }
      if (!urlHost || urlHost !== domain.replace(/^\./, ""))
        throw cookieError("COOKIE_IMPORT_INVALID", "ambiguous-scope", rowIndex)
    }
    if (row.hostOnly === true && !row[NETSCAPE_ROW]
      && typeof domain === "string" && domain.startsWith("."))
      throw cookieError("COOKIE_IMPORT_INVALID", "ambiguous-scope", rowIndex)
    // Google domains are rejected explicitly, with their own code, so a
    // Google-cookie file is never mistaken for a wrong-site typo — and
    // so "auto-capture the Google cookie" has no path through this
    // importer at all. No cookie name or value is ever echoed.
    // Google ccTLDs (google.co.uk, accounts.google.de, ...) are the
    // same Google export as google.com and keep the precise code;
    // a "google" label under someone else's domain is not Google.
    const googleLabels = typeof domain === "string"
      ? domain.replace(/^\./, "").split(".") : []
    const isGoogleDomain = googleLabels.length >= 2
      && (googleLabels.at(-2) === "google"
        || (googleLabels.length >= 3 && googleLabels.at(-3) === "google"
          && ["co", "com", "org", "net", "ac"].includes(googleLabels.at(-2))))
    if (isGoogleDomain) {
      throw cookieError("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED", "google-domain", rowIndex)
    }
    if (typeof domain === "string" && domain && malformedDomainLabels(domain))
      throw cookieError("COOKIE_IMPORT_INVALID", "bad-domain", rowIndex)
    if (typeof domain !== "string" || !domain || !ownCookieDomain(domain, site, host)) {
      // A full browser export mixes in analytics/third-party rows:
      // in bulk mode the wrapper drops this row (never importing it);
      // a single-row paste fails precisely here.
      throw cookieError("COOKIE_IMPORT_WRONG_SITE", "wrong-site", rowIndex)
    }
    const path = row.path ?? urlPath ?? "/"
    if (row.path !== undefined && urlPath !== null
      && row.path !== urlPath)
      throw cookieError("COOKIE_IMPORT_INVALID", "ambiguous-path", rowIndex)
    // ? # and backslash are never cookie-path characters: in a URL
    // they would truncate or rewrite the path (\ becomes /), so the
    // imported cookie would silently land on a different path.
    if (typeof path !== "string" || !path.startsWith("/") || path.length > 1024 || /[\x00-\x20\x7f;?#\\]/.test(path)) throw cookieError("COOKIE_IMPORT_INVALID", "bad-path", rowIndex)
    for (const key of ["secure", "httpOnly", "session", "hostOnly"]) if (row[key] !== undefined && typeof row[key] !== "boolean") throw cookieError("COOKIE_IMPORT_INVALID", "bad-flag-type", rowIndex)
    // Every expiry field present is checked: a session flag, the -1
    // session sentinel in one field, or a future date in the other
    // field must never resurrect an expired cookie as a live session.
    // A real expiry beside session:true is contradictory and refuses
    // coded instead of silently picking one interpretation.
    const expiryValues = [row.expires, row.expirationDate]
      .filter((value) => value !== undefined && value !== null)
    let expires
    if (expiryValues.length) {
      const normalized = []
      for (const rawExpiry of expiryValues) {
        if (rawExpiry === -1) continue // Playwright session sentinel
        // Some exporters write milliseconds. A seconds expiry beyond
        // the year 5138 (1e11) cannot be a real session, so treat
        // larger values as milliseconds instead of handing the
        // browser an absurd date.
        const numericExpiry = typeof rawExpiry === "string"
          ? (/^\d+(\.\d+)?$/.test(rawExpiry.trim()) ? Number(rawExpiry) : Date.parse(rawExpiry) / 1000)
          : rawExpiry
        if (typeof numericExpiry !== "number" || !Number.isFinite(numericExpiry))
          throw cookieError("COOKIE_IMPORT_INVALID", "bad-expiry-type", rowIndex)
        const expirySeconds = numericExpiry > 1e11 ? numericExpiry / 1000 : numericExpiry
        // Bulk wrapper drops an expired analytics row; alone it fails precise.
        if (expirySeconds <= now) throw cookieError("COOKIE_IMPORT_EXPIRED", "expired", rowIndex)
        // Far-future expiries (some exporters write year-9999) are
        // clamped to the browser's own ~400-day cap instead of
        // rejecting an otherwise valid own-site session row;
        // absurd values beyond a century still refuse coded.
        if (expirySeconds > 1e12)
          throw cookieError("COOKIE_IMPORT_INVALID", "expiry-too-far", rowIndex)
        // Keep the raw value for the ambiguity check below:
        // clamping first collapsed two different far-future
        // expiries to the same value and hid the contradiction.
        normalized.push(expirySeconds)
      }
      if (normalized.length) {
        if (row.session === true
          || normalized.some((value) => Math.abs(value - normalized[0]) > 1))
          throw cookieError("COOKIE_IMPORT_INVALID", "ambiguous-expiry", rowIndex)
        expires = normalized[0] > now + 10 * 365 * 86400
          ? now + 400 * 86400 : normalized[0]
      }
    }
    const sameSites = { strict: "Strict", lax: "Lax", none: "None", no_restriction: "None", unspecified: "Lax" }
    const sameSiteKey = typeof row.sameSite === "string" ? row.sameSite.toLowerCase() : ""
    const sameSite = row.sameSite === undefined ? "Lax" : Object.hasOwn(sameSites, sameSiteKey) ? sameSites[sameSiteKey] : undefined
    if (row.partitionKey !== undefined || row.partitioned) throw cookieError("COOKIE_IMPORT_INVALID", "partitioned-cookie", rowIndex)
    // Firefox Total Cookie Protection exports carry firstPartyDomain:
    // a cookie partitioned under another first party must never
    // import as an unpartitioned session cookie. Only the selected
    // site's own host (its own first-party context) is the same jar.
    if (row.firstPartyDomain !== undefined && row.firstPartyDomain !== null
      && row.firstPartyDomain !== "") {
      const firstParty = typeof row.firstPartyDomain === "string"
        ? row.firstPartyDomain.toLowerCase().replace(/^\./, "").replace(/\.$/, "")
        : null
      // Firefox names the registrable first-party domain, which
      // for a subdomain site host is its parent (deepseek.com
      // for chat.deepseek.com); that is the same first-party
      // context, not a partition under another site.
      const hostLabels = host.split(".")
      const parentDomain = hostLabels.length > 2
        ? hostLabels.slice(1).join(".") : null
      if (firstParty !== host && firstParty !== parentDomain)
        throw cookieError("COOKIE_IMPORT_INVALID", "partitioned-cookie", rowIndex)
    }
    // An unrecognized SameSite is never downgraded to Lax, in bulk
    // either: the row refuses here and the bulk wrapper drops it,
    // rather than importing it under weaker cross-site rules than
    // the export stated. Only an absent SameSite defaults to Lax.
    if (!sameSite) throw cookieError("COOKIE_IMPORT_INVALID", "bad-samesite", rowIndex)
    const effectiveSameSite = sameSite
    // Every imported row is scoped to the selected site's own
    // https host (wrong-site rows refuse above), so Secure is
    // forced on: an export stating secure:false must not plant a
    // session cookie that also travels over plaintext http.
    const secure = true
    // Host-only is the safe default: a JSON row without an explicit
    // leading-dot domain / hostOnly:false must not be widened into a
    // domain cookie replayed to every subdomain. (Plain Domain= and
    // Netscape TRUE set hostOnly:false explicitly, above.)
    const bareForScope = domain.replace(/^\./, "")
    // A bare parent/declared non-host domain (infinall.ai /
    // deepseek.com) with no hostOnly flag is a domain cookie in
    // every real export (the exporter stripped the leading dot);
    // making it host-only would import successfully yet never
    // reach the site host. Explicit hostOnly:true stays exact,
    // and a bare subdomain of the host (api.chat.deepseek.com)
    // stays host-only: it is never widened to its own subdomains.
    const parentDomainDefault = row.hostOnly === undefined
      && !domain.startsWith(".") && bareForScope !== host
      && (host.endsWith(`.${bareForScope}`)
        || (site.cookieDomains || []).some((entry) =>
          typeof entry === "string"
          && entry.toLowerCase().replace(/^\./, "").replace(/\.$/, "")
            === bareForScope))
    const hostOnly = row.hostOnly === true
      || (row.hostOnly === undefined && !domain.startsWith(".")
        && !parentDomainDefault)
    // Prefix matching is case-insensitive: __secure- / __HOST- carry
    // the same rules as the canonical spellings.
    const lowerName = row.name.toLowerCase()
    if ((effectiveSameSite === "None" && !secure)
      || (lowerName.startsWith("__secure-") && !secure)
      || (lowerName.startsWith("__host-") && (!secure || path !== "/" || !hostOnly)))
      throw cookieError("COOKIE_IMPORT_INVALID", "prefix-rule", rowIndex)
    const bareDomain = domain.replace(/^\./, "")
    // One identity per name/domain/path: a host-only row and a
    // domain row for the same name/domain/path are the same live
    // session identity with two scopes, never two importable
    // identities (the site would receive whichever scope matched
    // first, silently splitting the session). Dedupe therefore
    // ignores the hostOnly split: a non-bulk duplicate refuses
    // exactly, and a bulk duplicate keeps one row only.
    const key = `${row.name}\0${bareDomain}\0${path}`
    if (seen.has(key)) {
      if (!bulk) throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-cookie", rowIndex)
      const prior = seen.get(key)
      // Identical duplicate rows are common in merged exports; keep
      // the first. A conflicting bulk duplicate (different value,
      // or the same value under the other hostOnly scope) keeps the
      // later row, so exactly one scope/value pair imports.
      if (prior.value === row.value && prior.hostOnly === hostOnly) return null
      validated[prior.index] = null
    }
    seen.set(key, { index: validated.length, value: row.value, hostOnly })
    // Playwright expresses a domain cookie only with a leading dot
    // (bare domain+path is host-only), and it truncates a url-form
    // cookie path to its directory (/chat would widen to /). So:
    // domain cookies always carry the dot, host-only root cookies
    // keep the url form, and a host-only non-root path uses bare
    // domain+path so the path stays exact.
    const scope = !hostOnly
      ? { domain: `.${bareDomain}`, path }
      : path === "/"
        ? { url: `https://${bareDomain}/` }
        : { domain: bareDomain, path }
    return { name: row.name, value: row.value, ...scope, secure, httpOnly: row.httpOnly ?? false, sameSite: effectiveSameSite, ...(expires === undefined ? {} : { expires }) }
  }
}

// Import only the user's selected site's session cookies INTO its browser.
// No Google cookie import, token extraction or file writes. The paste is
// either the JSON cookie export or a plain copy from the browser
// (`name=value`, Cookie-header or Set-Cookie form); both are validated
// the same way before any browser mutation.
// A JSON name->value object map, unless it is really an export
// envelope: metadata keys (exportedAt and friends) are not
// cookies and must never import as own-site session rows.
// Refuse precisely so the owner pastes the cookies array (or a
// {cookies:[...]} wrapper, where metadata is fine) instead.
// Monitor counts for one validated paste: kept rows, total
// dropped, and dropped rows bucketed by rule family, so the bug
// monitor names WHY rows dropped, never a cookie name/value.
// Bucket keys are allowlisted in bug-monitor COUNT_KEYS.
const DROPPED_RULE_BUCKETS = Object.freeze({
  expired: "droppedExpired",
  "wrong-site": "droppedWrongSite",
  "google-domain": "droppedGoogle",
  "partitioned-cookie": "droppedPartitioned",
  "missing-domain": "droppedMissingDomain",
  "cookie-too-large": "droppedTooLarge"
})
export function cookieMonitorCounts(rows) {
  const counts = { cookieRows: rows?.length || 0,
    failures: rows?.droppedCount || 0 }
  for (const rule of rows?.droppedRules || []) {
    const bucket = DROPPED_RULE_BUCKETS[rule] || "droppedMalformed"
    counts[bucket] = (counts[bucket] || 0) + 1
  }
  return counts
}
// Keys are compared case/underscore/hyphen-insensitively so
// spelling variants of the same envelope field cannot slip past;
// a real cookie with one of these names still imports via
// name=value or the array form.
const OBJECT_MAP_METADATA = new Set(["version", "format", "schema",
  "schemaversion", "exportedat", "exportdate", "exportedby",
  "exporter", "generator", "source", "site", "url", "origin",
  "origins", "timestamp", "createdat", "generatedat", "updatedat",
  "cookies"])
function objectMapRows(data) {
  if (Object.keys(data).some((key) => OBJECT_MAP_METADATA.has(
    key.toLowerCase().replace(/[_-]/g, ""))))
    throw cookieError("COOKIE_IMPORT_INVALID",
      "json-object-map-metadata")
  return Object.entries(data).map(([name, value]) => ({ name, value }))
}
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
  const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (rawLines.length > 1 && rawLines.every((l) => /^set-cookie\s*:/i.test(l))) {
    const rows = rawLines.flatMap((l) =>
      parsePlainCookies(l.replace(/^set-cookie\s*:\s*/i, ""), host, now, "set-cookie"))
    if (rows.length > 100) throw cookieError("COOKIE_IMPORT_INVALID", "too-many-cookies")
    return validateCookieRows(rows, site, host, now)
  }
  const { text: trimmed, kind: headerKind } = stripPasteWrapper(text)
  // Bare value (DevTools value column copied alone): recognised
  // only where the per-site cookie map names an exact primary
  // session cookie (Infinall refresh_token, screenshot-reviewed).
  // The value is never decoded, verified, logged or inferred from.
  // Every other site refuses precisely: its primary name is not
  // established (Arena's is a chunked arena-auth-prod* family, so
  // one bare value cannot name its row), and the prompt error
  // names the exact accepted forms instead.
  const bareValue = /^[\[{]/.test(trimmed) ? null
    : !trimmed.includes("=")
    || /^[A-Za-z0-9._~+/\-]{12,}={1,2}$/.test(trimmed)
    || /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+={0,2}$/.test(trimmed)
    ? trimmed : null
  if (bareValue && !/[\s;]/.test(bareValue) && !text.includes("\t")) {
    const primary = siteCookieMap(site)?.primaryCookieName
    // A bare token is a value only if it plausibly is one: a
    // cookie NAME copied alone (refresh_token itself, or any
    // short lowercase word) must never import as the session
    // value. Real refresh values are long opaque/JWT tokens.
    // Word-shape refusal is capped: a long (>=32) lowercase-
    // alphanumeric/hex opaque value is a plausible refresh value,
    // not a name. A pure-digit token never is (require a letter).
    const plausibleBareValue = bareValue.length >= 8
      && bareValue !== primary
      && /[A-Za-z]/.test(bareValue)
      && (!/^[a-z][a-z0-9_]*$/.test(bareValue)
        || (bareValue.length >= 32
          && /^(?=.*[a-z])[a-z0-9][a-z0-9_]{30,}[a-z0-9]$/.test(bareValue)))
    if (primary && plausibleBareValue) {
      rows = [{ name: primary, value: bareValue, domain: host,
        secure: true, httpOnly: true }]
      return validateCookieRows(rows, site, host, now)
    }
    throw cookieError("COOKIE_IMPORT_NAME_REQUIRED", "missing-name")
  }
  // DevTools Application > Cookies tab-separated row copy.
  if (!headerKind && trimmed.includes("\t") && !looksLikeNetscape(trimmed)) {
    const devToolsRows = parseDevToolsRows(trimmed, host)
    if (devToolsRows)
      return validateCookieRows(devToolsRows, site, host, now,
        { bulk: devToolsRows.length > 1 })
  }
  // Preserve a trailing tab (a lone empty-value row) that the
  // wrapper trim would otherwise erase into a bare name.
  const tsvText = text.replace(/^[ \r\n]+|[ \r\n]+$/g, "")
  if (!headerKind && tsvText.includes("\t") && !/^[[{'"]/.test(tsvText)
    && !looksLikeNetscape(tsvText)) {
    const twoColumnRows = parseDevToolsRows(tsvText, host)
    if (twoColumnRows)
      return validateCookieRows(twoColumnRows, site, host, now,
        { bulk: twoColumnRows.length > 1 })
  }
  const unwrapped = trimmed
  if (looksLikeNetscape(unwrapped)) {
    const netscapeRows = parseNetscapeCookies(unwrapped)
    return validateCookieRows(netscapeRows, site, host, now, { bulk: netscapeRows.length > 1 })
  }
  let bulk = false
  try {
    // Duplicate keys (H20-11): last-wins would silently pick
    // the second "value"/"domain" in a row. Refuse the paste.
    if (/^[[{]/.test(unwrapped) && hasDuplicateJsonKeys(unwrapped))
      throw cookieError("COOKIE_IMPORT_INVALID", "duplicate-json-key")
    const data = JSON.parse(unwrapped)
    rows = Array.isArray(data) ? data
      // Wrapper metadata (exportedAt etc.) is fine, but a full
      // storage-state export also carries web-storage `origins`;
      // never import that.
      : data && Array.isArray(data.cookies) && !("origins" in data) ? data.cookies
      : data && typeof data.name === "string" && "value" in data ? [data]
      // JSON name->value object map (several exporters and
      // hand-built pastes): every value must be a plain cookie
      // value; rows take the selected site host as their domain.
      : data && typeof data === "object" && !Array.isArray(data)
        && Object.keys(data).length
        && Object.values(data).every((value) =>
          typeof value === "string" || typeof value === "number")
        ? objectMapRows(data)
      : null
    bulk = Array.isArray(rows) && rows.length > 1
  } catch (error) {
    // A coded refusal from the JSON branch (object-map metadata)
    // is precise; only a JSON syntax failure falls through to
    // the plain-paste grammar.
    if (error instanceof Error
      && /^COOKIE_IMPORT_[A-Z_]+$/.test(error.message)) throw error
    const setCookieLines = unwrapped.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    if (setCookieLines.length > 1 && setCookieLines.every((l) => /^set-cookie\s*:/i.test(l)))
      rows = setCookieLines.flatMap((l) => parsePlainCookies(l.replace(/^set-cookie\s*:\s*/i, ""), host, now, "set-cookie"))
    else rows = parsePlainCookies(unwrapped, host, now, headerKind)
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
  return async (text, { signal = null } = {}) => {
    // Cancel/timeout before the import starts: no mutation, and the
    // one-attempt boundary is not consumed by a cancelled setup.
    signal?.throwIfAborted()
    if (attempted) throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
    const cookies = parseSiteCookies(text, site)
    try {
      // A recorded access stop on this tab refuses BEFORE any cookie
      // mutation: clearing/adding first would destroy the existing
      // session and only then refuse, and applying cookies must not
      // become an automatic second navigation/retry around the stop.
      // Preserve the exact recorded code; explicit reconnect after
      // normal access returns is the only way forward.
      const recorded = recordedNavigationFailure(page)
      if (recorded) throw new Error(recorded)
      signal?.throwIfAborted()
      // Explicit paste replaces this site's session in the profile:
      // remove the site's existing cookies first so two website
      // identities never hybridize, instead of refusing every import
      // into a profile that Connect already created. Other domains
      // (e.g. a manual Google sign-in in the same profile) stay.
      if (typeof context.clearCookies !== "function")
        throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
      // P12: the one-attempt boundary is consumed only here,
      // where mutation actually begins. Parse failures, a
      // recorded access stop, an abort, or a missing
      // clearCookies above mutated nothing, so a corrected
      // retry in this profile stays possible.
      attempted = true
      {
        const host = new URL(site.url).hostname
        // A failed clear must refuse before the new session is added:
        // proceeding would hybridize two website identities in one
        // profile (old parent-domain rows beside new host rows).
        // Clearing {domain: host} alone would leave ".host",
        // subdomain and ".parent" cookies behind.
        // Never enumerate/read stored cookie values. Playwright
        // clearCookies accepts a domain RegExp, so clear by domain
        // pattern only: host + its subdomains (optional leading dot),
        // plus exact parent/declared domains. Sibling subdomains of
        // a parent (auth.deepseek.com) and other sites stay.
        const labels = host.split(".")
        const parent = labels.length > 2 ? labels.slice(1).join(".") : null
        const bases = new Set([host, ...(parent ? [parent] : []),
          ...(site.cookieDomains || []).filter((entry) => typeof entry === "string")
            .map((entry) => entry.toLowerCase().replace(/^\./, "").replace(/\.$/, ""))])
        const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        for (const base of bases) {
          const pattern = base === host || base.endsWith(`.${host}`)
            ? `^\\.?(?:[^.]+\\.)*${escapeRe(base)}$`
            : `^\\.?${escapeRe(base)}$`
          await context.clearCookies({ domain: new RegExp(pattern, "i") })
        }
      }
      await context.addCookies(cookies)
      await navigateSite(page, site)
    } catch (error) {
      if (signal?.aborted) throw signal.reason
      const failure = new Error("COOKIE_IMPORT_RESTART_REQUIRED")
      const access = navigationFailureCode(error)
      // A safe structural reason may explain the failed navigation, but never
      // retain a raw cause/URL/cookie or permit a second mutation in this profile.
      if (access) Object.defineProperty(failure, "browserAccessCode", { value: access })
      throw failure
    }
  }
}
