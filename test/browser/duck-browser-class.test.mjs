import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { effectiveBrowser } from "../../src/browser/options.mjs"
import { sanitizeBugEvent, classifyBugError } from "../../src/browser/bug-monitor.mjs"
import { siteGuidance } from "../../src/browser/provider.mjs"
import { runDoctor, formatReport } from "../../src/doctor.mjs"

test("effective browser: default/explicit/bundled/override classes, no path leak", () => {
  expect(effectiveBrowser({})).toMatchObject({
    browserClass: "chrome", effectiveChannel: "chrome",
    configuredChannel: null, channelOverridden: false,
    bundledChromium: false, fallbackChannel: "msedge" })
  expect(effectiveBrowser({ channel: "msedge" })).toMatchObject({
    browserClass: "msedge", effectiveChannel: "msedge",
    configuredChannel: "msedge", bundledChromium: false })
  expect(effectiveBrowser({ channel: "chromium" })).toMatchObject({
    browserClass: "bundled-chromium", effectiveChannel: "chromium",
    configuredChannel: "chromium", bundledChromium: true })
  const bundledPath =
    "/home/secret-owner/.cache/ms-playwright/chromium-1234/chrome-linux/chrome"
  const overridden = effectiveBrowser(
    { channel: "chrome", executablePath: bundledPath })
  expect(overridden).toMatchObject({
    browserClass: "bundled-chromium", effectiveChannel: null,
    configuredChannel: "chrome", channelOverridden: true,
    bundledChromium: true })
  expect(JSON.stringify(overridden)).not.toContain("secret-owner")
  expect(JSON.stringify(overridden)).not.toContain(bundledPath)
  expect(effectiveBrowser({ executablePath: "/usr/bin/google-chrome" }))
    .toMatchObject({ browserClass: "custom-executable",
      effectiveChannel: null, channelOverridden: false,
      bundledChromium: false })
  // Channel + matching wrapper executable: that browser's class,
  // channel still overridden for launch, no path leak.
  for (const executablePath of ["/usr/bin/microsoft-edge",
    "/opt/microsoft/msedge/msedge",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/home/secret-owner/bin/msedge-wrapper.sh"])
    expect(effectiveBrowser({ channel: "msedge", executablePath }))
      .toMatchObject({ browserClass: "msedge", effectiveChannel: null,
        configuredChannel: "msedge", channelOverridden: true,
        bundledChromium: false })
  expect(effectiveBrowser({ channel: "chrome",
    executablePath: "/usr/bin/google-chrome-stable" }))
    .toMatchObject({ browserClass: "chrome", effectiveChannel: null,
      channelOverridden: true })
  // Mismatched/unknown wrappers stay custom; bundled path wins.
  expect(effectiveBrowser({ channel: "msedge",
    executablePath: "/usr/bin/google-chrome" }).browserClass)
    .toBe("custom-executable")
  expect(effectiveBrowser({ channel: "msedge",
    executablePath: "/usr/local/bin/my-browser" }).browserClass)
    .toBe("custom-executable")
})

test("doctor: bundled Chromium + channel override warn by class, never by path", async () => {
  const old = process.env.MAXROUTER_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-browser-class-"))
  process.env.MAXROUTER_CONFIG_DIR = dir
  const secretPath =
    "/home/secret-owner/.cache/ms-playwright/chromium-1234/chrome-linux/chrome"
  try {
    await writeFile(join(dir, "browser.json"), JSON.stringify({ sites: {
      duckai: { existingBrowser: false, channel: "chromium" },
      gemma: { existingBrowser: false, channel: "msedge", executablePath: secretPath }
    } }))
    const report = await runDoctor()
    const duck = report.sites.find((site) => site.id === "duckai")
    expect(duck.browser).toMatchObject({ browserClass: "bundled-chromium",
      effectiveChannel: "chromium", bundledChromium: true })
    expect(duck.channel).toBe("chromium")
    const gemma = report.sites.find((site) => site.id === "gemma")
    expect(gemma.browser).toMatchObject({ browserClass: "bundled-chromium",
      effectiveChannel: null, configuredChannel: "msedge",
      channelOverridden: true })
    const warnings = report.checks.filter((check) => check.warning)
    expect(warnings.some((check) =>
      /bundled Chromium/.test(check.detail) && /418/.test(check.detail)
      && /duckai/.test(check.detail))).toBe(true)
    expect(warnings.some((check) =>
      /executablePath overrides/.test(check.detail)
      && /gemma/.test(check.detail))).toBe(true)
    const text = formatReport(report)
    expect(text).toContain("bundled Chromium")
    expect(JSON.stringify(report)).not.toContain("secret-owner")
    expect(text).not.toContain(secretPath)
  } finally {
    if (old === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})

test("bug monitor: browser class enums only; guestQuotaGate false is not recorded", () => {
  const event = sanitizeBugEvent({ site: "duckai", operation: "chat",
    outcome: "blocked", error: new Error("BROWSER_SITE_ERROR"),
    detail: { httpStatus: 418, diagnosis: "site-http-refusal",
      browserClass: "bundled-chromium", effectiveChannel: "chromium",
      guestQuotaGate: false } })
  expect(event.detail.browserClass).toBe("bundled-chromium")
  expect(event.detail.effectiveChannel).toBe("chromium")
  expect(event.detail.guestQuotaGate).toBeUndefined()
  const forged = sanitizeBugEvent({ site: "duckai", operation: "chat",
    outcome: "failed", error: new Error("BROWSER_SITE_ERROR"),
    detail: { browserClass: "/home/secret-owner/chrome",
      effectiveChannel: "secret-channel" } })
  expect(forged.detail.browserClass).toBeUndefined()
  expect(forged.detail.effectiveChannel).toBeUndefined()
  expect(JSON.stringify(forged)).not.toContain("secret")
  // Gemma limit kind: guestQuotaGate=false on the error must not hide
  // the quota diagnosis; limit is rate-limit, guest is quota-login.
  const limit = Object.assign(new Error("BROWSER_SITE_ERROR"),
    { guestQuotaGate: false, quotaGate: "limit" })
  expect(classifyBugError(limit)).toMatchObject(
    { class: "rate-limit", retrySafety: "manual" })
  const limitEvent = sanitizeBugEvent({ site: "gemma", operation: "chat",
    outcome: "blocked", error: limit,
    detail: { guestQuotaGate: false, quotaGate: "limit" } })
  expect(limitEvent.error.class).toBe("rate-limit")
  expect(limitEvent.detail.guestQuotaGate).toBeUndefined()
  expect(limitEvent.detail.quotaGate).toBe("limit")
  const guest = Object.assign(new Error("BROWSER_LOGIN_REQUIRED"),
    { guestQuotaGate: true, quotaGate: "guest" })
  expect(classifyBugError(guest).class).toBe("quota-login")
})

test("418 guidance: names browser class check, doctor, and no resend", () => {
  const error = Object.assign(
    new Error("BROWSER_SITE_ERROR: chat request HTTP 418"),
    { httpStatus: 418, diagnosis: "site-http-refusal" })
  const guidance = siteGuidance("BROWSER_SITE_ERROR", "duckai", error)
  expect(guidance).toContain("418")
  expect(guidance).toContain("bundled Chromium")
  expect(guidance).toContain("doctor")
  expect(guidance).toMatch(/not.*resent|never.*resend|no.*replay/i)
})

test("non-418 refusal guidance never claims bundled Chromium", () => {
  for (const [status, pattern] of [[429, /rate limit/i],
    [403, /access refusal/i], [500, /server error/i]]) {
    const error = Object.assign(new Error("BROWSER_SITE_ERROR"),
      { httpStatus: status, diagnosis: "site-http-refusal" })
    const guidance = siteGuidance("BROWSER_SITE_ERROR", "duckai", error)
    expect(guidance).toContain(String(status))
    expect(guidance).toMatch(pattern)
    expect(guidance).not.toContain("bundled Chromium")
  }
})
