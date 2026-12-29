import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { cliErrorCode, formatCliError } from "../../src/browser/cli-errors.mjs"
import { EXISTING_BROWSER_SETUP_GUIDANCE }
  from "../../src/browser/existing-browser.mjs"

const cli = fileURLToPath(new URL("../../bin/maxrouter.mjs", import.meta.url))
const generic = "command did not finish."

test("precise existing-browser guidance is surfaced, not flattened", () => {
  const text = formatCliError(
    new Error("EXISTING_BROWSER_NOT_SET_UP: run maxrouter existing-browser setup first"),
    { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
  expect(text).toStartWith("EXISTING_BROWSER_NOT_SET_UP: run maxrouter existing-browser setup first.")
  // The real one-time setup guidance (440 chars) must survive the
  // precise-detail screen whole, not flatten to the generic line.
  const real = formatCliError(
    new Error(`EXISTING_BROWSER_NOT_SET_UP: ${EXISTING_BROWSER_SETUP_GUIDANCE}`),
    { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
  expect(real).toContain("Load unpacked")
  expect(real).toContain("setup-windows.ps1")
  expect(real).toContain("One-time setup is not done")
  expect(real).toContain("OpenJS.NodeJS.LTS")
  expect(real).not.toContain("command did not finish")
})

test("bare known codes gain a human next step", () => {
  for (const [code, needle] of [
    ["EXISTING_BROWSER_NOT_CONNECTED", "same Chrome/Edge"],
    ["EXISTING_BROWSER_UNAUTHORIZED", "re-run maxrouter existing-browser setup"],
    // M34-2: a bare/unstamped bridge timeout must not claim
    // nothing was resent; dispatch is unknown, check the tab.
    ["EXISTING_BROWSER_TIMEOUT", "do not resend blindly"],
    ["EXISTING_BROWSER_SITE_INVALID", "eight site IDs"],
    ["EXISTING_BROWSER_EXTENSION_ID_INVALID", "chrome://extensions"],
    ["EXISTING_BROWSER_EXTENSION_ID_MISMATCH", "old or wrong extension copy"],
    ["BROWSER_CONFIG_INVALID_JSON", "browser.json"],
    ["INVALID_BROWSER_CHANNEL", "\"msedge\""],
    ["INVALID_DIAGNOSTICS_SITE", "eight site IDs"]
  ]) {
    const text = formatCliError(new Error(code),
      { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
    expect(text).toStartWith(`${code}:`)
    expect(text).toContain("Next:")
    expect(text).toContain(needle)
  }
})

test("config and account-binding detail is preserved verbatim", () => {
  expect(formatCliError(new Error(
    "INVALID_BROWSER_OPTIONS: existingBrowser must be exactly true or false (true uses a tab in your already-open Chrome/Edge with no cookie paste; false or absent keeps the isolated browser profile). The configured value is not shown"),
  { fallbackCode: "BROWSER_CONNECT_FAILED", generic }))
    .toContain("existingBrowser must be exactly true or false")
  expect(formatCliError(new Error(
    "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser mode uses your already-open browser tab and its own session; per-account entries belong to the isolated-profile mode"),
  { fallbackCode: "BROWSER_CONNECT_FAILED", generic }))
    .toContain("per-account entries belong to the isolated-profile mode")
})

test("raw browser/site detail never leaks through the CLI formatter", () => {
  for (const message of [
    "BROWSER_GOOGLE_NOT_AVAILABLE: private-account-url-cookie",
    "BROWSER_SIGN_IN_CANCELLED: private-detail",
    // Even an allowlisted code loses its detail when it stops looking
    // like a fixed local guidance string.
    "EXISTING_BROWSER_NOT_SET_UP: see https://example.invalid/private",
    "BROWSER_CONFIG_INVALID: token abcdefghijklmnopqrstuvwxyz0123456789ABCD",
    "INVALID_BROWSER_PROFILE: 11111111-1111-4111-8111-111111111111",
    "EXISTING_BROWSER_TAB_FAILED: /home/owner/private/profile"
  ]) {
    const text = formatCliError(new Error(message),
      { fallbackCode: "BROWSER_CONNECT_FAILED", generic })
    expect(text).not.toContain("private")
    expect(text).not.toContain("example.invalid")
    expect(text).not.toContain("11111111")
    expect(text).not.toContain("/home/")
  }
})

test("unknown errors keep the caller fallback code and generic line", () => {
  expect(cliErrorCode(new Error("boom"), "EXISTING_BROWSER_FAILED"))
    .toBe("EXISTING_BROWSER_FAILED")
  expect(formatCliError(new Error("boom"),
    { fallbackCode: "EXISTING_BROWSER_FAILED", generic }))
    .toBe("EXISTING_BROWSER_FAILED: command did not finish.")
  const coded = new Error("boom"); coded.code = "ACCOUNT_NOT_FOUND"
  expect(cliErrorCode(coded, "ACCOUNT_OPERATION_FAILED")).toBe("ACCOUNT_NOT_FOUND")
})

function runCli(args, env = {}) {
  const root = mkdtempSync(join(tmpdir(), "maxrouter-cli-errors-"))
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8", timeout: 30_000,
    env: { ...process.env, HOME: root, USERPROFILE: root,
      MAXROUTER_CONFIG_DIR: join(root, "config"),
      MAXROUTER_BROWSER_DIR: join(root, "browser"), ...env }
  })
  return { status: result.status, out: result.stdout || "",
    err: result.stderr || "", root }
}

test("CLI ping before setup names the setup step and exits 1", () => {
  const r = runCli(["existing-browser", "ping"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("EXISTING_BROWSER_NOT_SET_UP:")
  expect(r.err).toContain("Load unpacked")
  expect(r.err).toContain("setup-windows.ps1")
  expect(r.err).toContain("OpenJS.NodeJS.LTS")
  expect(r.err).not.toContain("command did not finish")
}, 30_000)

test("CLI existing-browser open with a bad site lists the site IDs", () => {
  const r = runCli(["existing-browser", "open", "nope"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("EXISTING_BROWSER_SITE_INVALID:")
  expect(r.err).toContain("duckai, g4f, askai, t3-chat, gemma, infinall, arena, deepseek")
}, 30_000)

test("CLI setup with a bad extension ID names where to copy it from", () => {
  const r = runCli(["existing-browser", "setup",
    "--extension-id", "BAD", "--browser", "chrome"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("EXISTING_BROWSER_EXTENSION_ID_INVALID:")
  expect(r.err).toContain("chrome://extensions")
}, 30_000)

test("CLI setup with a non-pinned extension ID names the old-copy fix", () => {
  const r = runCli(["existing-browser", "setup",
    "--extension-id", "a".repeat(32), "--browser", "chrome"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("EXISTING_BROWSER_EXTENSION_ID_MISMATCH:")
  expect(r.err).toContain("old or wrong extension copy")
  expect(r.err).toContain("chrome://extensions")
  expect(r.err).not.toContain("setup did not finish. No token")
}, 30_000)

test("CLI setup without --extension-id uses the pinned identity", () => {
  const r = runCli(["existing-browser", "setup", "--browser", "chrome"])
  expect(r.status).toBe(0)
  expect(r.out).toContain(
    "Extension ID (pinned): ibpmmkagcnggbcpcfpabebjlmcnlfebj")
}, 30_000)

test("CLI setup usage shows --extension-id as optional", () => {
  const r = runCli(["existing-browser", "setup", "--bogus"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("[--extension-id <id>]")
  expect(r.err).not.toContain("requires --extension-id")
}, 30_000)

test("CLI setup with a wrong browser names chrome or edge", () => {
  const r = runCli(["existing-browser", "setup",
    "--extension-id", "abcdefghijklmnopabcdefghijklmnop",
    "--browser", "firefox"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("--browser must be chrome or edge")
}, 30_000)

test("CLI forget with a bad profile ID keeps the precise refusal", () => {
  const r = runCli(["forget", "arena", "not-a-uuid", "--confirm"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("INVALID_BROWSER_PROFILE: reconnect through the browser.")
  expect(r.err).toContain("Next:")
}, 30_000)

test("CLI malformed connect flags name the accepted shape", () => {
  const r = runCli(["connect", "arena", "--google", "--cookies"])
  expect(r.status).toBe(1)
  expect(r.err).toContain("USAGE_ERROR: connect accepts only")
}, 30_000)

test("CLI doctor with invalid browser.json reports the config code", () => {
  const root = mkdtempSync(join(tmpdir(), "maxrouter-cli-errors-"))
  const configDir = join(root, "config")
  spawnSync("mkdir", ["-p", configDir])
  writeFileSync(join(configDir, "browser.json"), "{bad json")
  const r = runCli(["doctor"], { MAXROUTER_CONFIG_DIR: configDir })
  expect(r.status).toBe(1)
  expect(r.out + r.err).toContain("BROWSER_CONFIG_INVALID_JSON")
}, 30_000)

test("a detail already naming its inner stage is not repeated", () => {
  // Same duplication pattern as the doctor warnings: a fail-closed
  // descriptor message ends with "Inner stage: <stage>.", so the CLI
  // formatter must not append the clause a second time.
  const error = new Error("EXISTING_BROWSER_SITE_UNSUPPORTED: G4F Chat "
    + "discovery is unsupported by design in existing-browser mode. "
    + "Next step: collect the reviewed evidence, then wire a driver. "
    + "Inner stage: g4f-unsupported-discovery.")
  error.code = "EXISTING_BROWSER_SITE_UNSUPPORTED"
  error.innerStage = "g4f-unsupported-discovery"
  const text = formatCliError(error,
    { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
  expect(text.match(/Inner stage:/g)).toHaveLength(1)
  expect(text).toContain("Inner stage: g4f-unsupported-discovery.")
  expect(text).toContain("Next step: collect the reviewed evidence")
})

test("CLI entry statically imports only light text modules", () => {
  // Regression guard for the pinned-setup timeout: the CLI entry
  // used to statically import every command module, so even a
  // usage error parsed the doctor/runtime/drivers/UI first and
  // the successful pinned setup exceeded the 30s spawn budget
  // under CPU contention. Command modules must load lazily inside
  // their branch; only pure-text modules may stay static.
  const source = readFileSync(cli, "utf8")
  const staticImports = [...source.matchAll(
    /^import\s+(?:[^"']*?\sfrom\s+)?["']([^"']+)["']/gm)]
    .map((match) => match[1])
  expect(staticImports.sort()).toEqual([
    "../src/browser/accounts-cli-usage.mjs",
    "../src/browser/bug-bundle-args.mjs",
    "../src/browser/cli-errors.mjs",
    "../src/browser/connection-args.mjs",
    "../src/browser/existing-browser-guidance.mjs",
    "node:crypto",
    "node:process"
  ])
})
