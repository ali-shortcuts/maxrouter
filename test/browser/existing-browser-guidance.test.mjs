import { test, expect } from "bun:test"
import {
  existingBrowserSetupGuidance, existingBrowserResultGuidance,
  existingBrowserDoctorGuidance, existingBrowserFailureGuidance
} from "../../src/browser/existing-browser-guidance.mjs"
import { parseExistingBrowserSetupArgs } from "../../src/browser/existing-browser-setup.mjs"
import { formatReport } from "../../src/doctor.mjs"

// Windows existing-browser usability: every exact failure point
// names the one next step in plain English (repo is English-only,
// owner rule 2026-12-23), keeps the one already-open browser, and
// never shows a cookie, token, password or private URL.

test("setup guidance: full-path ping, registry Yes, full restart, one browser", () => {
  const text = existingBrowserSetupGuidance({
    browser: "edge", platform: "win32",
    registryFile: "C:\\Users\\Ali\\.config\\maxrouter\\maxrouter-existing-browser.reg",
    pingCommand: '& "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ali\\maxrouter\\bin\\maxrouter.mjs" existing-browser ping'
  })
  expect(text).not.toMatch(/[\u0600-\u06ff]/u)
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
  expect(ping).toContain("Plain guide")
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
    expect(text).toContain("Plain guide")
    expect(text.toLowerCase()).toContain("one browser")
    expect(text).not.toMatch(/cookie value|token is|password is/i)
  }
  expect(existingBrowserFailureGuidance("SOMETHING_ELSE")).toBe("")
  expect(existingBrowserFailureGuidance(null)).toBe("")
})

test("doctor guidance names the first step only for existing-browser sites", () => {
  const text = existingBrowserDoctorGuidance(["arena", "duckai"])
  expect(text).toContain("arena")
  expect(text).toContain("Plain guide")
  expect(text).toContain("existing-browser ping")
  expect(existingBrowserDoctorGuidance([])).toBe("")
  const report = formatReport({ ok: false, checks: [], bugMonitor: null,
    sites: [{ id: "arena", existingBrowser: true }] })
  expect(report).toStartWith("MaxRouter doctor:")
  expect(report).toContain("Plain guide")
  const plain = formatReport({ ok: true, checks: [], bugMonitor: null, sites: [] })
  expect(plain).not.toContain("Plain guide")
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

test("not-set-up guidance: plain English, exact folder, one helper command", async () => {
  const { existingBrowserNotSetUpGuidance } =
    await import("../../src/browser/existing-browser-guidance.mjs")
  const text = existingBrowserNotSetUpGuidance({
    extensionFolder: "C:\\Users\\Ali\\maxrouter-0.6\\package\\extension",
    helperScript: "C:\\Users\\Ali\\maxrouter-0.6\\package\\scripts\\setup-windows.ps1"
  })
  expect(text).toContain("One-time setup is not done")
  expect(text).not.toMatch(/[\u0600-\u06ff]/u)
  expect(text).toContain("C:\\Users\\Ali\\maxrouter-0.6\\package\\extension")
  expect(text).toContain("setup-windows.ps1")
  expect(text).toContain("-Browser chrome")
  expect(text.toLowerCase()).toContain("load unpacked")
  expect(text.toLowerCase()).toContain("cannot install")
  // Short: the owner was stuck on a long English paragraph.
  expect(text).toContain("OpenJS.NodeJS.LTS")
  expect(text.length).toBeLessThan(1200)
})

test("windows helper ships in tarball and guides manual load-unpacked", async () => {
  const { readFileSync, existsSync } = await import("node:fs")
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
  expect(pkg.files).toContain("scripts/setup-windows.ps1")
  const scriptUrl = new URL("../../scripts/setup-windows.ps1", import.meta.url)
  expect(existsSync(scriptUrl)).toBe(true)
  const script = readFileSync(scriptUrl, "utf8")
  for (const needle of ["Load unpacked", "chrome://extensions", "edge://extensions",
    "setup-existing-browser.mjs", "existing-browser ping", "Set-Clipboard",
    "Developer mode", ".reg", "OpenJS.NodeJS.LTS", "winget install", "npm.cmd", "system tray", "NEW PowerShell"])
    expect(script).toContain(needle)
  expect(script.toLowerCase()).not.toContain("silently install")
})
