// Sprint 86 doctor/CLI residuals regression: H77-12, H81-8/9/11/12/13,
// N10, M30-7/10/11/12, M34-5/8/9/10, H23-4/5/6/7, H39-5/7/11/12,
// H43-4/6/9/11, U9-doctor-root, U10.
import { test, expect } from "bun:test"
import { execFile } from "node:child_process"
import { getEventListeners } from "node:events"
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { appendDiagnosticsLog, diagnosticsLogPath, sanitizedBugRecord }
  from "../../src/browser/diagnostics.mjs"
import {
  accountsReadiness, bridgeFailureGuidance, bugMonitorHealthCheck,
  bugMonitorRootCheck, modelReadiness, runDoctor,
  sanitizedMigrationDetail
} from "../../src/doctor.mjs"
import { appendBugEvent, bugMonitorPaths, bugMonitorSummary }
  from "../../src/browser/bug-monitor.mjs"
import { assessPreflight, preflightError, runPreflight }
  from "../../src/browser/preflight.mjs"
import { formatCliError, nextStepForCode }
  from "../../src/browser/cli-errors.mjs"
import { classifyNetworkError }
  from "../../src/browser/network-errors.mjs"

const exec = promisify(execFile)
const withTmp = async (fn) => {
  const root = await mkdtemp(join(tmpdir(), "s86-docres-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const entryWith = (root, snapshot) => appendDiagnosticsLog(
  "duckai", snapshot, { root })
  .then(async (path) => JSON.parse(
    (await readFile(path, "utf8")).trim().split("\n").at(-1)))

test("H77-12/M30-10 chunked phone/card/opaque never persist in token fields", async () => {
  await withTmp(async (root) => {
    for (const secret of ["a1b2 c3d4 e5f6", "abcd-efgh-1234",
      "abc1.def2.ghi3", "+1 555 010 2233", "4111 1111 1111 1111",
      "x9k2_m4p7_q8r1"]) {
      const entry = await entryWith(root, {
        stage: "send", code: "BROWSER_LAYOUT_CHANGED",
        composer: { tag: secret, name: secret },
        buttons: [{ role: secret, label: secret, type: secret,
          testid: secret, pos: secret, w: 1, h: 1 }] })
      const text = JSON.stringify(entry)
      expect(text).not.toContain(secret)
      expect(entry.buttons[0].label).toBeNull()
      expect(entry.buttons[0].role).toBeNull()
      expect(entry.composer.name).toBeNull()
    }
    expect(sanitizedBugRecord("duckai",
      { model: "a1b2 c3d4 e5f6" }).model).toBeNull()
    const legit = await entryWith(root, {
      stage: "send", buttons: [{ role: "button", label: "Send message",
        type: "button", testid: "send-button", pos: "right" }] })
    expect(legit.buttons[0].label).toBe("Send message")
  })
})

test("H39-11/M34-10 oversized diagnostics log preserved, never purged", async () => {
  await withTmp(async (root) => {
    const path = diagnosticsLogPath("duckai", { root })
    await mkdir(join(root, "diagnostics"), { recursive: true, mode: 0o700 })
    const evidence = `${"x".repeat(300_000)}\n`
    await writeFile(path, evidence, { mode: 0o600 })
    await expect(appendDiagnosticsLog("duckai",
      { stage: "send" }, { root }))
      .rejects.toThrow(/BROWSER_DIAGNOSTICS_OVERSIZED/)
    expect(await readFile(path, "utf8")).toBe(evidence)
    expect((await stat(path)).size).toBe(evidence.length)
  })
})

test("H81-9/H23-7 migration why/nextStep email and opaque never cross doctor", () => {
  const detail = sanitizedMigrationDetail({
    code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
    migrationDetail: {
      code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
      innerStage: "config-migration-shape", file: "browser.json",
      why: "unknown site key for alice@example.com merged",
      nextStep: "use key a1b2c3d4e5f6g7h8 then retry" } })
  expect(detail.why).not.toContain("alice@example.com")
  expect(detail.nextStep).not.toContain("a1b2c3d4e5f6g7h8")
  expect(detail.innerStage).toBe("config-migration-shape")
})

test("M34-8 candidate driver plus opt-in never advertises tool_call", () => {
  const readiness = modelReadiness({
    site: "arena", model: `ui2-${"a".repeat(32)}`, auth: "signed-in",
    mapping: { chatReady: false, pickerReady: false,
      candidateDriver: true, missing: [] },
    toolOptIn: true })
  expect(readiness.toolCall.advertised).toBe(false)
  expect(readiness.toolCall.reason).toBe("candidate-driver-unreviewed")
})

test("H39-5 invalid account selector fails closed in modelReadiness", () => {
  const readiness = modelReadiness({
    site: "duckai", accountId: "bad id!",
    model: `ui2-${"a".repeat(32)}`, auth: "guest",
    mapping: { chatReady: true, pickerReady: true, missing: [] } })
  expect(readiness.toolCall.reason).toBe("account-id-invalid")
  expect(readiness.nextAction.command).toBeNull()
})

test("H43-9 shared accountId never overrides per-account selector", () => {
  const accounts = accountsReadiness({
    site: "duckai", accountId: "acct-shared",
    mapping: { chatReady: true, pickerReady: true, missing: [] },
    accounts: [
      { accountId: "acct-1", index: 1, active: false,
        model: `ui2-${"a".repeat(32)}`, auth: "guest" },
      { accountId: "acct-2", index: 2, active: true,
        model: `ui2-${"b".repeat(32)}`, auth: "guest" }] })
  expect(accounts[0].nextAction.command).toContain('"account":"acct-1"')
  expect(accounts[1].nextAction.command).not.toContain("acct-shared")
  expect(accounts[1].nextAction.command).not.toContain('"account"')
})

test("H81-13/M34-9 tampered verdict/tally is stale; H23-4 severe fails", async () => {
  await withTmp(async (root) => {
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" }, { root })
    const summary = await bugMonitorSummary({ root })
    const paths = bugMonitorPaths({ root })
    const file = JSON.parse(await readFile(paths.summary, "utf8"))
    const healthy = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(healthy.ok).toBe(true)
    expect(healthy.detail).toContain("summaryState=consistent")
    for (const tampered of [
      { ...file, verdicts: { duckai: { site: "duckai", state: "working" } } },
      { ...file, bySite: { duckai: 99 } },
      { ...file, byErrorCode: { FAKE_CODE: 3 } }]) {
      await writeFile(paths.summary, JSON.stringify(tampered))
      const check = await bugMonitorHealthCheck(summary, Date.now(), { root })
      expect(check.ok).toBe(false)
      expect(check.warning).toBe(true)
      expect(check.detail).toContain("summaryState=stale")
    }
    // H81-12: exact compaction summary (quarantine counters named,
    // generatedAt before a retained event time) is consistent.
    await writeFile(paths.summary, JSON.stringify({
      ...file, generatedAt: "2000-01-01T00:00:00.000Z",
      integrity: { ...file.integrity, quarantinedLines: 3,
        quarantinedOversized: true,
        quarantinedFile: "maxrouter-bugs.quarantine-x.jsonl" } }))
    const compacted = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(compacted.detail).toContain("summaryState=consistent")
    // Integrity corruption in the derived summary fails the check.
    const corrupt = { ...summary,
      integrity: { ...summary.integrity, droppedLines: 2 } }
    const severe = await bugMonitorHealthCheck(corrupt, Date.now(), { root })
    expect(severe.ok).toBe(false)
    expect(severe.detail).toContain("integrityIssues=droppedLines=2")
  })
})

test("U9 doctor root: legacy evidence beside blocked migration is named", async () => {
  await withTmp(async (root) => {
    const legacyRoot = join(root, "legacy", "browser")
    await mkdir(join(legacyRoot, "diagnostics"), { recursive: true })
    await writeFile(join(legacyRoot, "diagnostics",
      "maxrouter-bugs.jsonl"), "{}\n")
    const check = await bugMonitorRootCheck(
      { root: legacyRoot, code: "BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING" },
      { paths: { events: join(root, "bug-monitor", "maxrouter-bugs.jsonl") } })
    expect(check.id).toBe("bug-monitor-root")
    expect(check.warning).toBe(true)
    expect(check.detail).toContain("legacy")
    expect(await bugMonitorRootCheck(
      { root: legacyRoot, code: null },
      { paths: { events: join(root, "x.jsonl") } })).toBeNull()
  })
})

test("H81-8/M34-5/H43-4 stale isolated config warns; M30-7/M30-11 bridge", async () => {
  await withTmp(async (root) => {
    const cfg = join(root, "config"), brow = join(root, "browser")
    await mkdir(cfg, { recursive: true, mode: 0o700 })
    await mkdir(brow, { recursive: true, mode: 0o700 })
    await writeFile(join(cfg, "browser.json"), JSON.stringify({ sites: {
      duckai: { channel: "edge", executablePath: "relative/chrome",
        selectors: "bad" },
      gemma: { existingBrowser: true, channel: "msedge",
        executablePath: "/nonexistent/chrome" } } }), { mode: 0o600 })
    await chmod(join(cfg, "browser.json"), 0o600)
    const saved = { ...process.env }
    process.env.MAXROUTER_CONFIG_DIR = cfg
    process.env.MAXROUTER_BROWSER_DIR = brow
    process.env.HOME = root
    try {
      const proven = async () => ({ ok: true, requestId: "doctor-ping-1",
        state: "ready", versionSkew: false,
        extensionVersion: "0.7", hostVersion: "0.7" })
      let report = await runDoctor({ existingBrowserProbe: proven,
        browserProbe: async () => ({ chrome: true, msedge: true }) })
      const duckai = report.sites.find((site) => site.id === "duckai")
      expect(duckai.existingBrowser).toBe(true)
      expect(duckai.optionsValid).toBe(true)
      expect(duckai.mapping.chatReady).toBe(true)
      const duckCheck = report.checks.find((check) => check.id === "duckai")
      expect(duckCheck.ok).toBe(true)
      expect(duckCheck.warning).toBe(true)
      expect(duckCheck.detail).toContain("stale isolated-browser")
      const gemma = report.sites.find((site) => site.id === "gemma")
      expect(gemma.executableFound).toBeNull()
      expect(report.checks.find((check) => check.id === "gemma").ok)
        .toBe(true)
      expect(report.existingBrowserBridge.versionPairing).toBe("proven")
      // Missing versions: reachable but pairing unproven, not clean.
      report = await runDoctor({
        existingBrowserProbe: async () => ({ ok: true,
          requestId: "doctor-ping-1", state: "ready", versionSkew: false }),
        browserProbe: async () => ({ chrome: true, msedge: true }) })
      let bridge = report.checks
        .find((check) => check.id === "existing-browser-bridge")
      expect(bridge.warning).toBe(true)
      expect(bridge.detail).toContain("pairing is unproven")
      // Skew boolean lying beside differing versions: named skew.
      report = await runDoctor({
        existingBrowserProbe: async () => ({ ok: true,
          requestId: "doctor-ping-1", state: "ready", versionSkew: false,
          extensionVersion: "0.6", hostVersion: "0.7" }),
        browserProbe: async () => ({ chrome: true, msedge: true }) })
      bridge = report.checks
        .find((check) => check.id === "existing-browser-bridge")
      expect(bridge.detail).toContain("skew")
      expect(bridge.detail).toContain("versionSkew=false")
      // Thrown codes keep their exact cause, never setup-missing.
      for (const [code, needle] of [
        ["EXISTING_BROWSER_TIMEOUT", "did not answer"],
        ["EXISTING_BROWSER_UNAUTHORIZED", "unauthorized"],
        ["EXISTING_BROWSER_IPC_OCCUPIED", "already owns"],
        ["BROWSER_CANCELLED", "cancelled"]]) {
        report = await runDoctor({
          existingBrowserProbe: async () => { throw new Error(`${code}: x`) },
          browserProbe: async () => ({ chrome: true, msedge: true }) })
        bridge = report.checks
          .find((check) => check.id === "existing-browser-bridge")
        expect(bridge.ok).toBe(false)
        expect(bridge.detail).toContain(needle)
        expect(bridge.detail).not.toContain("setup still missing")
      }
    } finally {
      for (const key of ["MAXROUTER_CONFIG_DIR", "MAXROUTER_BROWSER_DIR",
        "HOME"]) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
  })
  expect(bridgeFailureGuidance("EXISTING_BROWSER_NOT_CONNECTED", ["duckai"]))
    .toContain("setup still missing")
})

const healthyObs = { tabOpen: true, onSite: true, mappingReady: true,
  challenge: false, loginState: "guest", busy: false,
  navigationFailure: null,
  composer: { count: 1, editable: true, empty: true } }

test("M30-12 403/429 outrank tab-closed/off-site; H39-7/H43-6 unknowns", () => {
  const denied = assessPreflight({ ...healthyObs, tabOpen: false,
    onSite: false, navigationFailure: "BROWSER_ACCESS_DENIED" },
    { siteId: "duckai" })
  expect(denied.code).toBe("BROWSER_ACCESS_DENIED")
  expect(denied.action).toBe("stop")
  expect(denied.checks.find((c) => c.name === "tab-open").status)
    .toBe("fail")
  const limited = assessPreflight({ ...healthyObs, onSite: false,
    navigationFailure: "BROWSER_RATE_LIMITED" }, { siteId: "duckai" })
  expect(limited.code).toBe("BROWSER_RATE_LIMITED")
  expect(limited.guidance).not.toContain("Finish signing in")
  const noNav = { ...healthyObs }
  delete noNav.navigationFailure
  const unknownNav = assessPreflight(noNav, { siteId: "duckai" })
  expect(unknownNav.ok).toBe(false)
  expect(unknownNav.unknownFields).toContain("navigation")
  const unknownChallenge = assessPreflight(
    { ...healthyObs, challenge: null }, { siteId: "duckai" })
  expect(unknownChallenge.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  expect(unknownChallenge.challengeWaiting).toBe(false)
  const ok = assessPreflight(healthyObs, { siteId: "duckai" })
  expect(ok.ok).toBe(true)
  expect(ok.modelChecked).toBe(false)
  expect(ok.navigationChecked).toBe(true)
})

test("H23-5/H23-6 probe timeout/error cause named, listener cleaned", async () => {
  const controller = new AbortController()
  const timed = await runPreflight({
    probe: () => new Promise(() => {}),
    expectation: { siteId: "duckai" },
    signal: controller.signal, timeoutMs: 20 })
  expect(timed.ok).toBe(false)
  expect(timed.probeFailure).toBe("timeout")
  expect(timed.innerStage).toBe("preflight-probe-timeout")
  expect(timed.guidance).toContain("20ms")
  expect(getEventListeners(controller.signal, "abort").length).toBe(0)
  const failed = await runPreflight({
    probe: async () => { throw new Error("boom https://example.invalid/x") },
    expectation: { siteId: "duckai" } })
  expect(failed.probeFailure).toBe("error")
  expect(failed.guidance).not.toContain("example.invalid")
  const error = preflightError(failed)
  expect(error.innerStage).toBe("preflight-probe-error")
  expect(error.message).not.toContain("example.invalid")
})

test("N10 uninstall detail/next step self-contained; H39-12 common codes", () => {
  const line = formatCliError(
    new Error("UNINSTALL_UNSAFE: a target is a symlink; nothing was deleted"),
    { fallbackCode: "UNINSTALL_FAILED", generic: "close browsers" })
  expect(line).toContain("a target is a symlink")
  expect(line).not.toContain("named target")
  expect(line).toContain("dry run")
  for (const code of ["BROWSER_CAPTCHA_REQUIRED", "BROWSER_MAPPING_REQUIRED",
    "BROWSER_ACCESS_DENIED", "BROWSER_MODEL_UNAVAILABLE",
    "BROWSER_LAYOUT_CHANGED", "BROWSER_SESSION_EXPIRED",
    "BROWSER_CATALOGUE_UNAVAILABLE", "BROWSER_RUNTIME_CLOSED",
    "BROWSER_CANCELLED", "BROWSER_OPERATION_FAILED",
    "BROWSER_NAVIGATION_FAILED", "BROWSER_TERMS_REQUIRED",
    "EXISTING_BROWSER_SITE_UNSUPPORTED", "BROWSER_ACCOUNT_INVALID",
    "INVALID_SELECTORS", "BROWSER_LAUNCH_FAILED"])
    expect(nextStepForCode(code)).toBeTruthy()
  // Unstamped post-dispatch-possible: do-not-resend wording.
  expect(nextStepForCode("BROWSER_CAPTCHA_REQUIRED"))
    .toContain("do not resend blindly")
  // Proven not-dispatched keeps the exact manual step.
  expect(nextStepForCode("BROWSER_CAPTCHA_REQUIRED",
    { notDispatched: true })).toContain("solve it yourself")
})

test("ACCOUNT_DISABLED precise detail and exact next step reach CLI", () => {
  const error = new Error("ACCOUNT_DISABLED: account Work was disabled "
    + "on duckai during Connect at innerStage bound-revalidate; "
    + "nothing was saved")
  error.code = "ACCOUNT_DISABLED"
  const line = formatCliError(error, {
    fallbackCode: "BROWSER_CONNECT_FAILED",
    generic: "Connection setup did not finish" })
  expect(line).toStartWith("ACCOUNT_DISABLED:")
  expect(line).toContain("bound-revalidate")
  expect(line).toContain("nothing was saved")
  expect(line).toContain("enable this account first")
  expect(line).not.toContain("BROWSER_CONNECT_FAILED")
  expect(nextStepForCode("ACCOUNT_DISABLED"))
    .toContain("select another enabled account")
})

test("U10 EPIPE not internet; truncation ambiguity; late token found", () => {
  expect(classifyNetworkError({ code: "EPIPE" })).toBeNull()
  expect(classifyNetworkError(new Error(
    `net::ERR_CONNECTION_REFUSED ${"x ".repeat(3000)}`
    + " net::ERR_NAME_NOT_RESOLVED"))).toBeNull()
  expect(classifyNetworkError(new Error(
    `${"x ".repeat(3000)} net::ERR_NAME_NOT_RESOLVED`)))
    .toBe("BROWSER_NETWORK_DNS_FAILED")
  expect(classifyNetworkError(new Error(
    "goto https://example.invalid/?e=net::ERR_NAME_NOT_RESOLVED failed")))
    .toBeNull()
})

test("H81-11 bugs report/self-test --site refused with exact usage", async () => {
  await withTmp(async (root) => {
    const env = { ...process.env, HOME: root,
      MAXROUTER_CONFIG_DIR: join(root, "config"),
      MAXROUTER_BROWSER_DIR: join(root, "browser") }
    for (const args of [["bugs", "report", "--site", "duckai"],
      ["bugs", "self-test", "--site", "duckai"]]) {
      const result = await exec(process.execPath,
        [join(process.cwd(), "bin", "maxrouter.mjs"), ...args],
        { env }).catch((error) => error)
      expect(result.code).toBe(1)
      expect(`${result.stdout}\n${result.stderr}`)
        .toContain("USAGE_ERROR")
      expect(`${result.stdout}\n${result.stderr}`)
        .toContain("report [--json]")
    }
  })
  // Two real CLI processes; node startup alone measured
  // 0.9-2.4s per spawn at load ~5 (validate-sbom), so lane
  // load ~20-27 exceeds the 5s default. Assertions unchanged.
}, 30000)
