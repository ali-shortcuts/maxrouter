import { test, expect } from "bun:test"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  appendBugEvent, bugMonitorSummary, recordBugSelfTest,
  sanitizeBugEvent, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { collectBugBundle } from "../../src/browser/bug-bundle.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"
import { bugMonitorHealthCheck } from "../../src/doctor.mjs"

const execFileAsync = promisify(execFile)
const cliPath = fileURLToPath(new URL("../../bin/maxrouter.mjs", import.meta.url))

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-power-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("failure particle carries rootCause, cause chain, dispatched state and evidence", () => {
  const event = sanitizeBugEvent({
    site: "deepseek", operation: "chat", stage: "chat-dispatch",
    outcome: "failed", error: { code: "BROWSER_LAYOUT_CHANGED" },
    retry: { dispatched: false },
    detail: { innerStage: "deepseek-composer", authState: "signed-in" }
  })
  expect(event.detail.rootCause).toBe("layout-changed")
  expect(event.detail.dispatchedState).toBe("not-dispatched")
  expect(event.detail.causeChain).toMatchObject({
    rootCause: "layout-changed", stage: "chat-dispatch",
    innerStage: "deepseek-composer", authState: "signed-in",
    dispatchedState: "not-dispatched"
  })
  expect(event.detail.evidence.complete).toBe(true)
  expect(event.detail.evidence.completeWith).toBe("none")

  const thin = sanitizeBugEvent({
    site: "arena", operation: "discovery", stage: "model-discovery",
    outcome: "blocked", error: { code: "BROWSER_LOGIN_REQUIRED" }
  })
  expect(thin.detail.evidence.complete).toBe(false)
  expect(thin.detail.evidence.missing).toContain("auth-state")
  expect(thin.detail.evidence.completeWith).toBe("sign-in-then-connect")
})

test("account management codes name a precise cause, never unknown", () => {
  for (const [code, cause] of [
    ["ACCOUNT_LIMIT_REACHED", "one-browser-blocked"],
    ["ACCOUNT_CONFIRM_REQUIRED", "owner-choice-required"],
    ["ACCOUNT_REGISTRY_UNTRUSTED", "local-files-untrusted"],
    ["ACCOUNT_LABEL_INVALID", "invalid-request"],
    ["ACCOUNT_OPERATION_FAILED", "diagnostics-failed"]
  ]) {
    const event = sanitizeBugEvent({
      site: "duckai", operation: "runtime", stage: "chat-routing",
      outcome: "failed", error: { code }, retry: { dispatched: false }
    })
    expect(event.detail.cause).toBe(cause)
  }
})

test("per-site verdicts: working, blocked, bridge-down, unsupported, no-evidence, regression", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-dispatch", outcome: "succeeded" }, { root })
    await appendBugEvent({ site: "gemma", operation: "chat",
      stage: "chat-dispatch", outcome: "succeeded",
      timestamp: "2026-12-24T00:00:00.000Z" }, { root })
    await appendBugEvent({ site: "gemma", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      timestamp: "2026-12-24T01:00:00.000Z",
      error: { code: "BROWSER_CATALOGUE_UNAVAILABLE" },
      retry: { dispatched: false },
      detail: { innerStage: "picker-discover" } }, { root })
    await appendBugEvent({ site: "arena", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      error: { code: "EXISTING_BROWSER_NOT_CONNECTED" },
      detail: { extensionVersion: "0.7", hostVersion: "0.8" } }, { root })
    await appendBugEvent({ site: "g4f", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      error: { code: "EXISTING_BROWSER_SITE_UNSUPPORTED" } }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(Object.keys(summary.verdicts).sort()).toEqual(
      ["arena", "askai", "deepseek", "duckai", "g4f", "gemma",
        "infinall", "t3-chat"])
    expect(summary.verdicts.duckai.state).toBe("working")
    expect(summary.verdicts.duckai.nextStep).toBe("none")
    expect(summary.verdicts.gemma.state).toBe("blocked-catalogue")
    expect(summary.verdicts.gemma.workedBefore).toBe(true)
    expect(summary.verdicts.gemma.brokeAt).toBe("2026-12-24T01:00:00.000Z")
    expect(summary.verdicts.gemma.newCauseSinceLastSuccess).toBe(true)
    expect(summary.verdicts.gemma.failureStreak).toBe(1)
    expect(summary.verdicts.gemma.lastFailure.innerStage)
      .toBe("picker-discover")
    expect(summary.verdicts.arena.state).toBe("bridge-down")
    expect(summary.verdicts.arena.nextStep)
      .toBe("open-browser-with-extension")
    expect(summary.verdicts.g4f.state).toBe("unsupported-by-design")
    expect(summary.verdicts.deepseek.state).toBe("unknown-no-evidence")
    expect(summary.verdicts.deepseek.nextStep).toBe("run-connect-once")

    const report = formatBugReport(summary, null)
    expect(report).toContain("duckai: working")
    expect(report).toContain("gemma: blocked-catalogue")
    expect(report).toContain("rootCause=catalogue-empty")
    expect(report).toContain("workedBefore=true")
    expect(report).toContain("Top causes:")
  })
})

test("repeat collapsing counts in verdict streak and repeat fields", () => {
  const events = [0, 1, 2].map((index) => sanitizeBugEvent({
    site: "arena", operation: "discovery", stage: "model-discovery",
    outcome: "blocked",
    timestamp: `2026-12-24T0${index}:00:00.000Z`,
    error: { code: "BROWSER_LOGIN_REQUIRED" },
    detail: { authState: "signed-out" }
  }))
  const verdict = siteVerdictOf(events, "arena")
  expect(verdict.state).toBe("blocked-login")
  expect(verdict.failureStreak).toBe(3)
  expect(verdict.latestFailureCount).toBe(3)
  expect(verdict.latestFailureIsRepeat).toBe(true)
  expect(verdict.latestFailureFirstSeenAt).toBe("2026-12-24T00:00:00.000Z")
})

test("self-test proves recording and stays out of verdicts and stats", async () => {
  await withRoot(async (root) => {
    const result = await recordBugSelfTest({ root })
    expect(result.ok).toBe(true)
    const summary = await bugMonitorSummary({ root })
    expect(summary.selfTest.count).toBe(1)
    expect(summary.totals).toMatchObject(
      { events: 0, failures: 0, successes: 0 })
    expect(summary.verdicts.duckai.state).toBe("unknown-no-evidence")
    const health = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(health.id).toBe("bug-monitor-health")
    expect(health.detail).toContain("folder=writable")
    expect(health.detail).toContain("summaryConsistent=true")
    expect(health.detail).toContain("selfTests=1")
  })
})

test("bundle carries environment fingerprint, verdicts and report", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({ site: "arena", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      error: { code: "EXISTING_BROWSER_NOT_CONNECTED" },
      detail: { extensionVersion: "0.7", hostVersion: "0.8" } }, { root })
    const bundle = await collectBugBundle({ root,
      doctor: async () => ({ ok: false, checks: [], sites: [],
        profileRoot: { state: "current", rootKind: "current" } }) })
    expect(bundle.environment).toMatchObject({
      extensionVersion: "0.7", hostVersion: "0.8",
      versionSkew: "extension-older", rootKind: "current",
      bugMonitorFolderState: "writable", recordingEnabled: true
    })
    expect(bundle.environment.platform).toBe(process.platform)
    expect(bundle.monitor.summary.verdicts.arena.state).toBe("bridge-down")
    expect(bundle.report).toContain("arena: bridge-down")
    expect(bundle.report).toContain("skew=extension-older")
    expect(JSON.stringify(bundle)).not.toContain(root)
  })
})

test("CLI bugs report and bugs self-test run against an isolated root", async () => {
  await withRoot(async (root) => {
    const env = { ...process.env, MAXROUTER_BROWSER_DIR: join(root, "browser") }
    const selfTest = await execFileAsync(process.execPath,
      [cliPath, "bugs", "self-test"], { env })
    expect(selfTest.stdout).toContain("self-test OK")
    const report = await execFileAsync(process.execPath,
      [cliPath, "bugs", "report"], { env })
    expect(report.stdout).toContain("MaxRouter bug report")
    expect(report.stdout).toContain("duckai: unknown-no-evidence")
    expect(report.stdout).toContain("next=run-connect-once")
  })
  // Two real CLI processes, same shape as the budgeted
  // bug-monitor CLI test (30000); node startup alone measured
  // 0.9-2.4s per spawn at load ~5 (validate-sbom).
}, 30000)
