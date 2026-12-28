import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  NETWORK_FAILURE_CODES, classifyNetworkError, networkFailureMessage
} from "../../src/browser/network-errors.mjs"
import {
  navigateSite, navigationFailureCode, navigationFailureMessage,
  recordedNavigationFailure
} from "../../src/browser/navigation.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { safeFailure, siteGuidance } from "../../src/browser/provider.mjs"
import { assessPreflight } from "../../src/browser/preflight.mjs"
import { classifyBugCode, classifyBugError } from "../../src/browser/bug-monitor.mjs"
import { classifyFailure } from "../../src/browser/hardening.mjs"
import { bugErrorClass } from "../../src/browser/diagnostics.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import {
  runDoctor, securityWarnings, browserChannelChecks
} from "../../src/doctor.mjs"

// Lane A: a proxy/TLS/DNS failure in the local browser must surface as
// its precise class with fixed local guidance, never as a generic
// navigation failure, and never with the raw browser message (which
// can carry a proxy URL with userinfo) attached.
const SECRET = "proxy-user:proxy-pass-fixture"
const CASES = [
  ["ERR_TUNNEL_CONNECTION_FAILED", "BROWSER_NETWORK_PROXY_TUNNEL_FAILED", /proxy tunnel/i],
  ["ERR_PROXY_CONNECTION_FAILED", "BROWSER_NETWORK_PROXY_CONNECT_FAILED", /proxy/i],
  ["ERR_PROXY_AUTH_UNSUPPORTED", "BROWSER_NETWORK_PROXY_CONNECT_FAILED", /proxy/i],
  ["ERR_CERT_AUTHORITY_INVALID", "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED", /certificate/i],
  ["ERR_CERT_DATE_INVALID", "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED", /certificate/i],
  ["ERR_PROXY_CERTIFICATE_INVALID", "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED", /certificate/i],
  ["ERR_SSL_PROTOCOL_ERROR", "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED", /TLS/i],
  ["ERR_SSL_VERSION_OR_CIPHER_MISMATCH", "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED", /TLS/i],
  ["ERR_NAME_NOT_RESOLVED", "BROWSER_NETWORK_DNS_FAILED", /DNS/i],
  ["ERR_DNS_TIMED_OUT", "BROWSER_NETWORK_DNS_FAILED", /DNS/i],
  ["ERR_CONNECTION_REFUSED", "BROWSER_NETWORK_CONNECTION_REFUSED", /refused/i],
  ["ERR_CONNECTION_RESET", "BROWSER_NETWORK_CONNECTION_RESET", /reset|closed/i],
  ["ERR_CONNECTION_CLOSED", "BROWSER_NETWORK_CONNECTION_RESET", /reset|closed/i],
  ["ERR_CONNECTION_TIMED_OUT", "BROWSER_NETWORK_CONNECTION_TIMEOUT", /timed out/i],
  ["ERR_TIMED_OUT", "BROWSER_NETWORK_CONNECTION_TIMEOUT", /timed out/i],
  ["ERR_INTERNET_DISCONNECTED", "BROWSER_NETWORK_UNREACHABLE", /unreachable|offline|disconnected/i],
  ["ERR_ADDRESS_UNREACHABLE", "BROWSER_NETWORK_UNREACHABLE", /unreachable/i],
  ["ERR_HTTP2_PROTOCOL_ERROR", "BROWSER_NETWORK_PROTOCOL_FAILED", /protocol/i],
  ["ERR_EMPTY_RESPONSE", "BROWSER_NETWORK_PROTOCOL_FAILED", /protocol|empty/i]
]

for (const [raw, code, guidance] of CASES) {
  test(`net::${raw} classifies as ${code} with redacted guidance`, async () => {
    const error = new Error(
      `page.goto: net::${raw} at https://${SECRET}@proxy.invalid:8080/path?token=fixture`)
    expect(classifyNetworkError(error)).toBe(code)
    expect(NETWORK_FAILURE_CODES).toContain(code)
    const message = networkFailureMessage(code)
    expect(message).toStartWith(`${code}:`)
    expect(message).toMatch(guidance)
    expect(message).not.toContain(SECRET)
    expect(message).not.toContain("proxy.invalid")
    expect(message.toLowerCase()).not.toContain("rotate")
    // Navigation records and throws only the bounded code.
    const page = { goto: async () => { throw error } }
    await expect(navigateSite(page, siteById("arena"))).rejects.toThrow(code)
    expect(recordedNavigationFailure(page)).toBe(code)
    expect(navigationFailureCode(new Error(code))).toBe(code)
    expect(navigationFailureMessage(code)).toBe(message)
    expect(safeFailure(new Error(`${code}: ${SECRET}`))).toBe(code)
    expect(siteGuidance(code, "arena")).toMatch(guidance)
    expect(siteGuidance(code, "arena")).not.toContain(SECRET)
    expect(classifyBugCode(code)).toEqual({ errorClass: "network", httpStatus: null })
    expect(classifyBugError(new Error(code))).toMatchObject({
      class: "network", code, retrySafety: "manual" })
    expect(bugErrorClass(code)).toBe("network")
    // Transient only with proof nothing was dispatched.
    expect(classifyFailure(code, { dispatchState: "not-dispatched" }))
      .toMatchObject({ failureClass: "transient",
        retryGuidance: "explicit-later-attempt-only", automaticRetry: false })
    expect(classifyFailure(code, { dispatchState: "uncertain" }).failureClass)
      .toBe("uncertain-dispatch")
    // Preflight surfaces the recorded network failure as itself.
    const verdict = assessPreflight({
      tabOpen: true, onSite: true, navigationFailure: code,
      mappingReady: true, challenge: false, loginState: "authenticated",
      composer: { count: 1, editable: true, empty: true }, busy: false
    }, { siteId: "arena", auth: "guest-ok" })
    expect(verdict.code).toBe(code)
    expect(verdict.guidance).toMatch(guidance)
    expect(verdict.automaticRetry).toBe(false)
  })
}

test("Node-style error codes and bounded cause chains classify; conflicts fail generic", () => {
  const refused = new Error("connect failed"); refused.code = "ECONNREFUSED"
  expect(classifyNetworkError(refused)).toBe("BROWSER_NETWORK_CONNECTION_REFUSED")
  const dns = new Error("lookup failed"); dns.code = "ENOTFOUND"
  expect(classifyNetworkError(dns)).toBe("BROWSER_NETWORK_DNS_FAILED")
  const wrapped = new Error("navigation failed", {
    cause: new Error(`net::ERR_TUNNEL_CONNECTION_FAILED via https://${SECRET}@proxy.invalid`) })
  expect(classifyNetworkError(wrapped)).toBe("BROWSER_NETWORK_PROXY_TUNNEL_FAILED")
  // Two different classes in one message are ambiguous evidence.
  expect(classifyNetworkError(new Error(
    "net::ERR_NAME_NOT_RESOLVED then net::ERR_CONNECTION_REFUSED"))).toBeNull()
  const conflict = new Error("net::ERR_NAME_NOT_RESOLVED")
  conflict.code = "ECONNREFUSED"
  expect(classifyNetworkError(conflict)).toBeNull()
  // A token buried in a URL query is page/URL text, not browser evidence.
  expect(classifyNetworkError(new Error(
    `failed https://example.invalid/?q=net::ERR_TUNNEL_CONNECTION_FAILED&x=${SECRET}`))).toBeNull()
  expect(classifyNetworkError(new Error("net::ERR_SOMETHING_NEW"))).toBeNull()
  expect(classifyNetworkError(new Error("plain failure"))).toBeNull()
  expect(classifyNetworkError(null)).toBeNull()
  expect(networkFailureMessage("BROWSER_NETWORK_NOPE")).toBeNull()
  expect(networkFailureMessage("__proto__")).toBeNull()
})

test("ambiguous network evidence stays BROWSER_NAVIGATION_FAILED, unretried", async () => {
  let calls = 0
  const page = { goto: async () => {
    calls++
    throw new Error(`net::ERR_NAME_NOT_RESOLVED net::ERR_CONNECTION_REFUSED ${SECRET}`)
  } }
  await expect(navigateSite(page, siteById("duckai")))
    .rejects.toThrow("BROWSER_NAVIGATION_FAILED")
  expect(calls).toBe(1)
  expect(recordedNavigationFailure(page)).toBe("BROWSER_NAVIGATION_FAILED")
})

test("doctor warns on Linux root sandbox without weakening any default", async () => {
  const linuxRoot = securityWarnings({ platform: "linux", uid: 0 })
  const warning = linuxRoot.find((check) => check.id === "linux-root-sandbox")
  expect(warning).toBeDefined()
  expect(warning.ok).toBe(true)
  expect(warning.warning).toBe(true)
  expect(warning.detail).toMatch(/root/i)
  expect(warning.detail).toMatch(/sandbox/i)
  expect(warning.detail).toContain("--no-sandbox")
  expect(warning.detail).toMatch(/will not|does not/i)
  expect(warning.detail).toMatch(/non-root/i)
  // Windows and non-root Linux get no such warning; nothing changes there.
  expect(securityWarnings({ platform: "win32", uid: 0 })
    .some((check) => check.id === "linux-root-sandbox")).toBe(false)
  expect(securityWarnings({ platform: "linux", uid: 1000 })
    .some((check) => check.id === "linux-root-sandbox")).toBe(false)
  expect(securityWarnings({ platform: "linux" })
    .some((check) => check.id === "linux-root-sandbox")).toBe(false)
  // Launch keeps the sandbox on every platform; no auto --no-sandbox.
  const runtime = await readFile(
    new URL("../../src/browser/runtime.mjs", import.meta.url), "utf8")
  expect(runtime).toContain("chromiumSandbox: true")
  expect(runtime).not.toContain("--no-sandbox")
})

test("explicit msedge/chrome channel checks name presence and the exact fix", () => {
  const missing = browserChannelChecks({
    chrome: false, msedge: false,
    chromeSiteIds: ["duckai"], msedgeSiteIds: ["gemma"] })
  const edge = missing.find((check) => check.id === "browser-msedge")
  // An explicit channel that is missing fails doctor (never
  // substituted); it is not a warning beside a green report.
  expect(edge.ok).toBe(false)
  expect(edge.warning).toBeFalsy()
  expect(edge.detail).toContain("gemma")
  expect(edge.detail).toContain('"channel": "msedge"')
  expect(edge.detail).toMatch(/Microsoft Edge was not found/)
  expect(edge.detail).toContain("executablePath")
  const chrome = missing.find((check) => check.id === "browser-chrome")
  expect(chrome.ok).toBe(false)
  expect(chrome.warning).toBeFalsy()
  expect(chrome.detail).toContain('"channel": "msedge"')
  const found = browserChannelChecks({
    chrome: true, msedge: true, msedgeSiteIds: ["gemma"] })
  expect(found).toHaveLength(1)
  expect(found[0].warning).toBeFalsy()
  expect(found[0].detail).toMatch(/Microsoft Edge was found/)
  const unknown = browserChannelChecks({
    chrome: null, msedge: null, msedgeSiteIds: ["gemma"] })
  expect(unknown[0].warning).toBe(true)
  expect(unknown[0].detail).toMatch(/could not be checked/)
  expect(browserChannelChecks({ chrome: false, msedge: false })).toEqual([])
})

async function doctorWithSites(sites, options) {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "maxrouter-lane-a-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  try {
    await writeFile(join(root, "browser.json"), JSON.stringify({ sites }))
    return await runDoctor(options)
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}

test("doctor probes an explicit msedge channel and warns when Edge is missing", async () => {
  let probes = 0
  const sites = Object.fromEntries(
    ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
      .map((id) => [id, { existingBrowser: false, channel: "msedge" }]))
  const report = await doctorWithSites(sites, {
    browserProbe: async () => { probes++; return { chrome: true, msedge: false } }
  })
  expect(probes).toBe(1)
  const edge = report.checks.find((check) => check.id === "browser-msedge")
  expect(edge).toBeDefined()
  expect(edge.ok).toBe(false)
  expect(edge.warning).toBeFalsy()
  expect(edge.detail).toContain('"channel": "msedge"')
  expect(report.checks.find((check) => check.id === "browser")).toBeUndefined()
})

test("doctor executable-not-found detail gives the channel alternative", async () => {
  const report = await doctorWithSites(
    { gemma: { existingBrowser: false, executablePath: "/nonexistent-fixture/msedge" } },
    { browserProbe: async () => ({ chrome: true, msedge: true }) })
  const gemma = report.checks.find((check) => check.id === "gemma")
  expect(gemma.ok).toBe(false)
  expect(gemma.detail).toContain("executablePath")
  expect(gemma.detail).toContain('"channel": "msedge"')
  expect(gemma.detail).not.toContain("/nonexistent-fixture")
})

test("channel/executable config errors teach msedge without echoing values", () => {
  let channelError
  try { validateOptions({ channel: "edge-secret-fixture" }) }
  catch (error) { channelError = error }
  expect(channelError.message).toStartWith("INVALID_BROWSER_CHANNEL:")
  expect(channelError.message).toContain('"msedge"')
  expect(channelError.message).toMatch(/Microsoft Edge/)
  expect(channelError.message).toContain("executablePath")
  expect(channelError.message).not.toContain("edge-secret-fixture")
  let executableError
  try { validateOptions({ executablePath: 42 }) }
  catch (error) { executableError = error }
  expect(executableError.message).toStartWith("INVALID_BROWSER_EXECUTABLE:")
  expect(executableError.message).toMatch(/absolute/)
  expect(executableError.message).toContain('"channel": "msedge"')
})
