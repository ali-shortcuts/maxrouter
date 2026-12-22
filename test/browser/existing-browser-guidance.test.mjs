import { test, expect } from "bun:test"
import {
  existingBrowserSetupGuidance, existingBrowserResultGuidance,
  existingBrowserDoctorGuidance, existingBrowserFailureGuidance
} from "../../src/browser/existing-browser-guidance.mjs"
import { parseExistingBrowserSetupArgs } from "../../src/browser/existing-browser-setup.mjs"
import { formatReport } from "../../src/doctor.mjs"

// Lane E: Windows existing-browser usability. The owner reads Persian;
// every exact failure point must name the one next step in plain
// Persian and English, keep the one already-open browser, and never
// show a cookie, token, password or private URL.

test("setup guidance: full-path ping, registry Yes, full restart, one browser", () => {
  const text = existingBrowserSetupGuidance({
    browser: "edge", platform: "win32",
    registryFile: "C:\\Users\\Ali\\.config\\maxrouter\\maxrouter-existing-browser.reg",
    pingCommand: '& "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ali\\maxrouter\\bin\\maxrouter.mjs" existing-browser ping'
  })
  // Persian and English, plain steps.
  expect(text).toContain("راهنمای ساده")
  expect(text).toContain("Plain guide")
  // The exact registry file and the Yes confirmation.
  expect(text).toContain("maxrouter-existing-browser.reg")
  expect(text).toContain("Yes")
  // Full-path ping command: `maxrouter` need not be on PATH.
  expect(text).toContain("existing-browser ping")
  expect(text).toContain("maxrouter.mjs")
  // Restart means fully close and reopen the SAME browser (Edge here),
  // then keep it open; never a second browser.
  expect(text).toContain("Microsoft Edge")
  expect(text.toLowerCase()).toContain("fully close")
  expect(text.toLowerCase()).toContain("one browser")
  expect(text).toContain("یک مرورگر")
  // Moving the folder breaks the bridge: say so before it happens.
  expect(text.toLowerCase()).toContain("do not move")
})

test("setup guidance: chrome named, no registry step off Windows", () => {
  const text = existingBrowserSetupGuidance({
    browser: "chrome", platform: "linux", registryFile: null,
    pingCommand: '"/usr/bin/node" "/home/ali/maxrouter/bin/maxrouter.mjs" existing-browser ping'
  })
  expect(text).toContain("Google Chrome")
  expect(text).not.toContain(".reg")
  expect(text).toContain("existing-browser ping")
})

test("result guidance: ping ok, challenge, login, not-open, unknown", () => {
  const ping = existingBrowserResultGuidance("ping", { ok: true, state: "ready" })
  expect(ping).toContain("راهنمای ساده")
  expect(ping.toLowerCase()).toContain("connected")
  expect(ping.toLowerCase()).toContain("keep")
  const challenge = existingBrowserResultGuidance("state",
    { ok: true, siteId: "arena", state: "challenge", guidance: "manual-verification" })
  expect(challenge.toLowerCase()).toContain("yourself")
  expect(challenge.toLowerCase()).toContain("never clicks")
  const login = existingBrowserResultGuidance("state",
    { ok: true, siteId: "arena", state: "login-required", guidance: "manual-sign-in" })
  expect(login.toLowerCase()).toContain("sign in yourself")
  expect(login.toLowerCase()).toContain("no cookie")
  const notOpen = existingBrowserResultGuidance("state",
    { ok: true, siteId: "duckai", state: "not-open", guidance: "open-tab" })
  expect(notOpen).toContain("existing-browser open duckai")
  const unknown = existingBrowserResultGuidance("state",
    { ok: true, siteId: "gemma", state: "unknown" })
  expect(unknown.toLowerCase()).toContain("wait")
  // A forged site id is never echoed into guidance.
  const forged = existingBrowserResultGuidance("state",
    { ok: true, siteId: "https://evil.example/x", state: "not-open" })
  expect(forged).not.toContain("evil.example")
})

test("result guidance: version skew is named, not a generic failure", () => {
  const text = existingBrowserResultGuidance("ping",
    { ok: true, state: "ready", versionSkew: true })
  expect(text.toLowerCase()).toContain("different version")
  expect(text.toLowerCase()).toContain("same folder")
})

test("failure guidance: not-set-up / not-connected checklist, no secrets", () => {
  for (const code of ["EXISTING_BROWSER_NOT_SET_UP", "EXISTING_BROWSER_NOT_CONNECTED",
    "EXISTING_BROWSER_UNAUTHORIZED", "EXISTING_BROWSER_TIMEOUT"]) {
    const text = existingBrowserFailureGuidance(code)
    expect(text).toContain("راهنمای ساده")
    expect(text.toLowerCase()).toContain("one browser")
    expect(text).not.toMatch(/cookie value|token is|password is/i)
  }
  expect(existingBrowserFailureGuidance("SOMETHING_ELSE")).toBe("")
  expect(existingBrowserFailureGuidance(null)).toBe("")
})

test("doctor guidance names the first step only for existing-browser sites", () => {
  const text = existingBrowserDoctorGuidance(["arena", "duckai"])
  expect(text).toContain("arena")
  expect(text).toContain("راهنمای ساده")
  expect(text).toContain("existing-browser ping")
  expect(existingBrowserDoctorGuidance([])).toBe("")
  const report = formatReport({ ok: false, checks: [], bugMonitor: null,
    sites: [{ id: "arena", existingBrowser: true }] })
  expect(report).toStartWith("MaxRouter doctor:")
  expect(report).toContain("راهنمای ساده")
  const plain = formatReport({ ok: true, checks: [], bugMonitor: null, sites: [] })
  expect(plain).not.toContain("راهنمای ساده")
})

test("setup args: = form, trimmed id, duplicates refused", () => {
  expect(parseExistingBrowserSetupArgs(
    ["--extension-id=abcdefghijklmnopabcdefghijklmnop", "--browser=edge"]))
    .toEqual({ extensionId: "abcdefghijklmnopabcdefghijklmnop", browser: "edge" })
  expect(parseExistingBrowserSetupArgs(
    ["--extension-id", "  abcdefghijklmnopabcdefghijklmnop  "]))
    .toEqual({ extensionId: "abcdefghijklmnopabcdefghijklmnop", browser: "chrome" })
  // Duplicate --browser used to silently take the last value: the
  // extension could be in Chrome while setup registered Edge.
  expect(parseExistingBrowserSetupArgs(
    ["--extension-id", "abcdefghijklmnopabcdefghijklmnop",
     "--browser", "chrome", "--browser", "edge"])).toBeNull()
  expect(parseExistingBrowserSetupArgs(
    ["--extension-id", "abcdefghijklmnopabcdefghijklmnop",
     "--extension-id", "abcdefghijklmnopabcdefghijklmnop"])).toBeNull()
  // --extension-id is optional since the identity is pinned:
  // omitted parses as null (pinned), never a usage refusal.
  expect(parseExistingBrowserSetupArgs(["--browser=edge"]))
    .toEqual({ extensionId: null, browser: "edge" })
  expect(parseExistingBrowserSetupArgs([]))
    .toEqual({ extensionId: null, browser: "chrome" })
  expect(parseExistingBrowserSetupArgs(
    ["--extension-id=", "--browser", "chrome"])).toBeNull()
  expect(parseExistingBrowserSetupArgs(
    ["--extension-id", "abcdefghijklmnopabcdefghijklmnop", "--browser=opera"]))
    .toBeNull()
})
