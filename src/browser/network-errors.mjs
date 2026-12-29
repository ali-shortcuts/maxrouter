// Precise local-network failure classes for browser navigation.
//
// Chromium reports transport failures as `net::ERR_*` tokens inside
// Playwright error messages that also carry the target URL -- and,
// when a system proxy is configured, can carry proxy userinfo. The
// raw message therefore never crosses this module: only an
// allowlisted token name is read, mapped to one bounded code with
// fixed local guidance. MaxRouter has no proxy option of its own and
// never rotates proxies, ignores certificate errors or retries
// automatically; guidance points at the owner's own system/browser
// network settings and at doctor, nothing else.
//
// Evidence rules (fail closed to the generic navigation failure):
// - a token counts only as browser evidence: `net::ERR_*` at a word
//   boundary (not buried in a URL query), or an allowlisted Node
//   `error.code`, walking a bounded cause chain;
// - two different classes in one error are ambiguous and classify
//   as nothing, never as whichever came first;
// - unknown ERR_* names classify as nothing.
const GUIDANCE = Object.freeze({
  BROWSER_NETWORK_PROXY_TUNNEL_FAILED:
    "The browser could not open a proxy tunnel to the website (the system proxy refused or dropped the CONNECT tunnel). This is a local proxy/network failure, not a website sign-in failure. Check your system proxy/VPN settings and that the proxy allows this site; proxy credentials belong in your operating system/browser settings, never in MaxRouter config or a bug report. No automatic retry, proxy rotation or bypass was attempted; run maxrouter doctor, fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_PROXY_CONNECT_FAILED:
    "The browser could not connect to the configured system proxy (or the proxy rejected the connection/authentication). This is a local proxy/network failure, not a website sign-in failure. Check your system proxy/VPN settings, that the proxy is running and reachable, and its sign-in in your operating system/browser settings; never paste a proxy address or password into MaxRouter config or a bug report. No automatic retry, proxy rotation or bypass was attempted; run maxrouter doctor, fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_TLS_CERTIFICATE_FAILED:
    "The browser rejected the website's TLS certificate (untrusted, expired, revoked or wrong-name certificate, possibly from TLS-intercepting proxy/antivirus software). MaxRouter never ignores certificate errors. Check this computer's date/time, then your system proxy/antivirus TLS settings, and confirm the site loads normally in your everyday browser; do not install an unknown root certificate to make this go away. No automatic retry or bypass was attempted; fix the local trust problem, then reconnect explicitly.",
  BROWSER_NETWORK_TLS_HANDSHAKE_FAILED:
    "The TLS handshake with the website failed before any page loaded (protocol/cipher mismatch or a middlebox resetting the handshake). Check your system proxy/VPN/antivirus TLS settings and that Google Chrome/Microsoft Edge is up to date; MaxRouter never weakens TLS or ignores certificate errors. No automatic retry or bypass was attempted; fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_DNS_FAILED:
    "DNS name resolution failed in the browser, so the website address could not be resolved. This is a local network/DNS failure, not a website sign-in failure. Check your internet connection, DNS resolver and VPN/proxy settings, and confirm the site loads in your everyday browser. No automatic retry was attempted; fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_CONNECTION_REFUSED:
    "The connection was refused before any page loaded. A local proxy, firewall or security program commonly refuses connections this way; it is not a website sign-in failure. Check your system proxy/VPN/firewall settings and confirm the site loads in your everyday browser. No automatic retry or bypass was attempted; fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_CONNECTION_RESET:
    "The connection was reset or closed before a usable page loaded. A proxy, VPN, firewall or unstable network commonly causes this; it is not a website sign-in failure. Check your system proxy/VPN/firewall settings and confirm the site loads in your everyday browser. No automatic retry was attempted and nothing was resent; fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_CONNECTION_TIMEOUT:
    "The network connection timed out before a usable page loaded. Check your internet connection and system proxy/VPN settings, and confirm the site loads in your everyday browser. No automatic retry was attempted; fix the local network, then reconnect explicitly.",
  BROWSER_NETWORK_UNREACHABLE:
    "The network is unreachable or disconnected from the browser (offline, address unreachable or network changed). Check your internet connection and system proxy/VPN settings, then reconnect explicitly. No automatic retry or bypass was attempted.",
  BROWSER_NETWORK_PROTOCOL_FAILED:
    "The website connection failed at the HTTP protocol level (for example an HTTP/2 or QUIC protocol error, or an empty response) before a usable page loaded. A proxy/VPN/antivirus middlebox commonly causes this. Check those local settings and confirm the site loads in your everyday browser. No automatic retry was attempted and nothing was resent; fix the local network, then reconnect explicitly."
})
export const NETWORK_FAILURE_CODES = Object.freeze(Object.keys(GUIDANCE))
const CODE_SET = new Set(NETWORK_FAILURE_CODES)
export function isNetworkFailureCode(code) {
  return typeof code === "string" && CODE_SET.has(code)
}
export function networkFailureMessage(code) {
  return isNetworkFailureCode(code) ? `${code}: ${GUIDANCE[code]}` : null
}

// Chromium net error token -> bounded class. Only tokens whose class
// is unambiguous are listed; anything else stays generic.
const TOKEN_CLASSES = Object.freeze({
  ERR_TUNNEL_CONNECTION_FAILED: "BROWSER_NETWORK_PROXY_TUNNEL_FAILED",
  ERR_PROXY_CONNECTION_FAILED: "BROWSER_NETWORK_PROXY_CONNECT_FAILED",
  ERR_PROXY_AUTH_UNSUPPORTED: "BROWSER_NETWORK_PROXY_CONNECT_FAILED",
  ERR_PROXY_AUTH_REQUESTED: "BROWSER_NETWORK_PROXY_CONNECT_FAILED",
  ERR_MANDATORY_PROXY_CONFIGURATION_FAILED: "BROWSER_NETWORK_PROXY_CONNECT_FAILED",
  ERR_CERT_AUTHORITY_INVALID: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_COMMON_NAME_INVALID: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_DATE_INVALID: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_REVOKED: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_INVALID: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_WEAK_SIGNATURE_ALGORITHM: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_WEAK_KEY: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_NAME_CONSTRAINT_VIOLATION: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_VALIDITY_TOO_LONG: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_NON_UNIQUE_NAME: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_PINNED_KEY_NOT_IN_CERT_CHAIN: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_SYMANTEC_LEGACY: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERTIFICATE_TRANSPARENCY_REQUIRED: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_CERT_KNOWN_INTERCEPTION_BLOCKED: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_PROXY_CERTIFICATE_INVALID: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_SSL_PROTOCOL_ERROR: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_VERSION_OR_CIPHER_MISMATCH: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_HANDSHAKE_NOT_COMPLETED: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_BAD_RECORD_MAC_ALERT: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_DECRYPT_ERROR_ALERT: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_CLIENT_AUTH_CERT_NEEDED: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_KEY_USAGE_INCOMPATIBLE: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_SSL_OBSOLETE_VERSION: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_TLS13_DOWNGRADE_DETECTED: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_BAD_SSL_CLIENT_AUTH_CERT: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  ERR_NAME_NOT_RESOLVED: "BROWSER_NETWORK_DNS_FAILED",
  ERR_NAME_RESOLUTION_FAILED: "BROWSER_NETWORK_DNS_FAILED",
  ERR_DNS_TIMED_OUT: "BROWSER_NETWORK_DNS_FAILED",
  ERR_DNS_MALFORMED_RESPONSE: "BROWSER_NETWORK_DNS_FAILED",
  ERR_DNS_SERVER_FAILED: "BROWSER_NETWORK_DNS_FAILED",
  ERR_DNS_SERVER_REQUIRES_TCP: "BROWSER_NETWORK_DNS_FAILED",
  ERR_CONNECTION_REFUSED: "BROWSER_NETWORK_CONNECTION_REFUSED",
  ERR_CONNECTION_RESET: "BROWSER_NETWORK_CONNECTION_RESET",
  ERR_CONNECTION_CLOSED: "BROWSER_NETWORK_CONNECTION_RESET",
  ERR_CONNECTION_ABORTED: "BROWSER_NETWORK_CONNECTION_RESET",
  ERR_SOCKET_NOT_CONNECTED: "BROWSER_NETWORK_CONNECTION_RESET",
  ERR_CONNECTION_TIMED_OUT: "BROWSER_NETWORK_CONNECTION_TIMEOUT",
  ERR_TIMED_OUT: "BROWSER_NETWORK_CONNECTION_TIMEOUT",
  ERR_INTERNET_DISCONNECTED: "BROWSER_NETWORK_UNREACHABLE",
  ERR_ADDRESS_UNREACHABLE: "BROWSER_NETWORK_UNREACHABLE",
  ERR_NETWORK_CHANGED: "BROWSER_NETWORK_UNREACHABLE",
  ERR_NETWORK_ACCESS_DENIED: "BROWSER_NETWORK_UNREACHABLE",
  ERR_HTTP2_PROTOCOL_ERROR: "BROWSER_NETWORK_PROTOCOL_FAILED",
  ERR_QUIC_PROTOCOL_ERROR: "BROWSER_NETWORK_PROTOCOL_FAILED",
  ERR_EMPTY_RESPONSE: "BROWSER_NETWORK_PROTOCOL_FAILED",
  ERR_RESPONSE_HEADERS_TOO_BIG: "BROWSER_NETWORK_PROTOCOL_FAILED",
  // Node-style codes (error.code), same classes.
  ECONNREFUSED: "BROWSER_NETWORK_CONNECTION_REFUSED",
  ECONNRESET: "BROWSER_NETWORK_CONNECTION_RESET",
  ECONNABORTED: "BROWSER_NETWORK_CONNECTION_RESET",
  // U10: EPIPE is a broken local pipe (browser/host process), not
  // evidence about the internet connection or system proxy, so it
  // deliberately has no network class and stays generic.
  ENOTFOUND: "BROWSER_NETWORK_DNS_FAILED",
  EAI_AGAIN: "BROWSER_NETWORK_DNS_FAILED",
  ETIMEDOUT: "BROWSER_NETWORK_CONNECTION_TIMEOUT",
  EHOSTUNREACH: "BROWSER_NETWORK_UNREACHABLE",
  ENETUNREACH: "BROWSER_NETWORK_UNREACHABLE",
  ENETDOWN: "BROWSER_NETWORK_UNREACHABLE",
  CERT_HAS_EXPIRED: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  DEPTH_ZERO_SELF_SIGNED_CERT: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  SELF_SIGNED_CERT_IN_CHAIN: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  ERR_TLS_CERT_ALTNAME_INVALID: "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  EPROTO: "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED"
})
// `net::ERR_*` only at a boundary a browser error uses (start, space,
// quote, bracket, colon-space from Playwright's prefix). A token
// after `=`, `&`, `?` or `/` is URL text, not browser evidence.
// U10: the whole message is scanned (indexOf loop, linear in a
// string already in memory, matches bounded): truncating at a
// fixed prefix hid a second conflicting class past the cut and
// classified an ambiguous error as whichever class came first.
const MAX_CAUSE_DEPTH = 3
const MAX_TOKEN_MATCHES = 64

function classesOf(error, depth, found) {
  if (!error || typeof error !== "object" || depth > MAX_CAUSE_DEPTH) return
  if (typeof error.code === "string"
    && Object.hasOwn(TOKEN_CLASSES, error.code))
    found.add(TOKEN_CLASSES[error.code])
  if (typeof error.message === "string") {
    const message = error.message
    let index = 0, matches = 0
    while (matches < MAX_TOKEN_MATCHES) {
      const at = message.indexOf("net::ERR_", index)
      if (at < 0) break
      index = at + 5
      const before = at === 0 ? "" : message[at - 1]
      if (before && !/[\s"'([{]/.test(before)) continue
      const name = /^ERR_[A-Z0-9_]+/.exec(message.slice(at + 5, at + 69))?.[0]
      if (!name) continue
      matches++
      if (Object.hasOwn(TOKEN_CLASSES, name))
        found.add(TOKEN_CLASSES[name])
      if (found.size > 1) return
    }
    // More token-shaped evidence than the bounded scan examined:
    // ambiguity cannot be ruled out, so classify as nothing.
    if (matches >= MAX_TOKEN_MATCHES
      && message.indexOf("net::ERR_", index) >= 0)
      found.add("BROWSER_NETWORK_AMBIGUOUS")
  }
  if (error.cause && error.cause !== error)
    classesOf(error.cause, depth + 1, found)
}
/**
 * One bounded network failure code for a browser/Node transport
 * error, or null when the evidence is absent, unknown or ambiguous.
 * Never returns or echoes any part of the raw error.
 */
export function classifyNetworkError(error) {
  const found = new Set()
  try { classesOf(error, 0, found) } catch { return null }
  const only = found.size === 1 ? [...found][0] : null
  return only && only !== "BROWSER_NETWORK_AMBIGUOUS" ? only : null
}
