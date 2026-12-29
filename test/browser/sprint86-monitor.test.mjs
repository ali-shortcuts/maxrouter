import { test, expect } from "bun:test"
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import {
  appendBugEvent, arenaCandidateBugRecord, bugMonitorPaths,
  bugMonitorSummary, exportBugMonitor, sanitizeBugEvent,
  siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { bugEnvironmentOf, collectBugBundle }
  from "../../src/browser/bug-bundle.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-s86-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const fail = (over = {}) => sanitizeBugEvent({
  site: "arena", operation: "chat", stage: "chat-turn",
  outcome: "failed", error: { code: "BROWSER_OPERATION_FAILED" },
  ...over })

test("H23-12 signed-out names login cause and sign-in step", () => {
  const event = sanitizeBugEvent({ site: "arena",
    operation: "connect", stage: "connect", outcome: "failed",
    error: { code: "BROWSER_OPERATION_FAILED",
      authState: "signed-out" } })
  expect(event.detail.cause).toBe("login-required")
  expect(event.detail.nextAction)
    .toBe("sign-in-manually-in-site-tab")
})

test("N11 bridge evidence completion names exact unblocking step", () => {
  const token = sanitizeBugEvent({ site: "arena",
    operation: "connect", stage: "connect", outcome: "failed",
    error: { code: "EXISTING_BROWSER_UNAUTHORIZED" } })
  expect(token.detail.evidence.completeWith)
    .toBe("rerun-setup-then-connect")
  const ipc = sanitizeBugEvent({ site: "arena",
    operation: "connect", stage: "connect", outcome: "failed",
    error: { code: "EXISTING_BROWSER_IPC_OCCUPIED" } })
  expect(ipc.detail.evidence.completeWith)
    .toBe("close-other-host-then-connect")
})

test("U12 observed error status wins over code-derived status", () => {
  const event = sanitizeBugEvent({ site: "duckai",
    operation: "chat", stage: "chat-turn", outcome: "failed",
    error: { code: "BROWSER_ACCESS_DENIED", httpStatus: 503 } })
  expect(event.detail.httpStatus).toBe(503)
})

test("H39-9 unknown dispatch is never manual for widened classes", () => {
  for (const code of ["BROWSER_LAUNCH_FAILED",
    "BROWSER_MAPPING_REQUIRED", "BROWSER_LAYOUT_CHANGED",
    "BROWSER_MODEL_UNAVAILABLE", "EXISTING_BROWSER_NOT_CONNECTED",
    "COOKIE_IMPORT_FAILED", "ARENA_SECTION_UNKNOWN"]) {
    const event = fail({ error: { code } })
    expect(event.retry.safety).not.toBe("manual")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  }
})

test("H23-8 arena validate named failures are fail-closed", () => {
  const record = arenaCandidateBugRecord(
    "arena-candidate-validate",
    { enabled: true, failures: ["loginAbsent"] })
  expect(record.outcome).toBe("fail-closed")
  expect(record.code).toBe("BROWSER_LOGIN_REQUIRED")
})

test("U6 runtime success does not verdict working", () => {
  const event = sanitizeBugEvent({ site: "arena",
    operation: "runtime", stage: "unknown", outcome: "succeeded" })
  expect(siteVerdictOf([event], "arena").state)
    .toBe("unknown-no-evidence")
})

test("N7 cancelled is not a failure in summary totals", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({ site: "arena", operation: "chat",
      stage: "chat-turn", outcome: "cancelled",
      error: { code: "BROWSER_CANCELLED" } }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(summary.totals.failures).toBe(0)
    expect(summary.latestFailures).toEqual([])
    expect(summary.byOutcome.cancelled).toBe(1)
  })
})

test("H39-3 unknown-site bridge failure is named in summary", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({ site: "unknown", operation: "connect",
      stage: "connect", outcome: "failed",
      error: { code: "EXISTING_BROWSER_UNAUTHORIZED" } }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(summary.unknownSite?.state).toBe("bridge-down")
    expect(formatBugReport(summary)).toContain("- unknown:")
  })
})

test("H23-11 mid-turn particle does not close operation start",
  async () => {
    await withRoot(async (root) => {
      await appendBugEvent({ site: "arena", operation: "chat",
        stage: "chat-turn", outcome: "started",
        detail: { flowKey: "0123456789abcdef" } }, { root })
      await appendBugEvent({ site: "arena", operation: "chat",
        stage: "completion", outcome: "succeeded",
        detail: { flowKey: "0123456789abcdef", seq: 3 } }, { root })
      const summary = await bugMonitorSummary({ root })
      expect(summary.integrity.startedWithoutTerminal).toBe(1)
    })
  })

test("U5/M34-7 export quarantines corrupt timeline, clean summary",
  async () => {
    await withRoot(async (root) => {
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true })
      await writeFile(paths.events, "not json at all\n")
      const exported = await exportBugMonitor({ root })
      expect(exported.summary.integrity.droppedLines).toBe(0)
      expect(exported.summary.integrity.quarantinedLines).toBe(1)
      const names = await readdir(dirname(paths.events))
      const quarantine = names.find((name) =>
        name.includes(".quarantine-"))
      expect(quarantine).toBeTruthy()
      expect(await readFile(
        join(dirname(paths.events), quarantine), "utf8"))
        .toBe("not json at all\n")
    })
  })

test("H39-10 dedupe merge preserves first-seen time", async () => {
  await withRoot(async (root) => {
    const record = (timestamp) => appendBugEvent({
      timestamp, site: "arena", operation: "discovery",
      stage: "model-discovery", outcome: "failed",
      error: { code: "BROWSER_MAPPING_REQUIRED" },
      detail: { dedupe: true, fingerprint: "a".repeat(64),
        flowKey: "0123456789abcdef" } }, { root })
    await record("2026-12-20T10:00:00.000Z")
    const second = await record("2026-12-20T11:00:00.000Z")
    expect(second.event.detail.repeatCount).toBe(2)
    expect(second.event.detail.firstSeenAt)
      .toBe("2026-12-20T10:00:00.000Z")
    const summary = await bugMonitorSummary({ root })
    expect(summary.verdicts.arena.latestFailureFirstSeenAt)
      .toBe("2026-12-20T10:00:00.000Z")
  })
})

test("M30-5 dedupe does not merge across extension versions",
  async () => {
    await withRoot(async (root) => {
      const record = (extensionVersion) => appendBugEvent({
        site: "arena", operation: "connect", stage: "connect",
        outcome: "failed",
        error: { code: "EXISTING_BROWSER_NOT_CONNECTED" },
        detail: { dedupe: true, fingerprint: "b".repeat(64),
          flowKey: "0123456789abcdef", extensionVersion } },
        { root })
      await record("0.7")
      const second = await record("0.8")
      expect(second.event.detail.repeatCount ?? 1).toBe(1)
      const summary = await bugMonitorSummary({ root })
      expect(summary.totals.events).toBe(2)
    })
  })

test("N8/U9 skew pairs only same-event versions, stale unknown wins",
  async () => {
    const cross = await bugEnvironmentOf({ events: [
      { detail: { extensionVersion: "0.7" } },
      { detail: { hostVersion: "0.8" } }] })
    expect(cross.versionSkew).toBe("unknown")
    const stale = await bugEnvironmentOf({ events: [
      { detail: { extensionVersion: "0.7", hostVersion: "0.7" } },
      { detail: { extensionVersion: "unknown" } }] })
    expect(stale.extensionVersion).toBeNull()
    expect(stale.versionSkew).toBe("unknown")
    const paired = await bugEnvironmentOf({ events: [
      { detail: { extensionVersion: "0.7", hostVersion: "0.8" } }] })
    expect(paired.versionSkew).toBe("extension-older")
  })

test("M30-9 report normalizes timestamps, bounds http, recording",
  () => {
    const report = formatBugReport({ version: "0.8", totals: {},
      verdicts: { arena: { site: "arena", state: "blocked-other",
        nextStep: "none",
        lastSuccessAt: "2026-01-01 (SECRET parenthetical)",
        lastFailure: { timestamp: "2026-01-02 (token-x)",
          httpStatus: -999, errorCode: "X" } } },
      integrity: {} }, { recordingEnabled: undefined })
    expect(report).not.toContain("SECRET")
    expect(report).not.toContain("token-x")
    expect(report).not.toContain("http=-999")
    expect(report).toContain("recording=unknown")
  })

test("H43-10 bundle does not fabricate doctor/site status",
  async () => {
    await withRoot(async (root) => {
      const bundle = await collectBugBundle({ root,
        doctor: async () => { throw new Error("BROWSER_DOCTOR_FAILED") } })
      expect(bundle.doctor.ok).toBeNull()
      expect(bundle.siteStatus[0].existingBrowser).toBeNull()
      expect(bundle.siteStatus[0].liveChatVerified).toBeNull()
      expect(bundle.diagnostics.sites.arena.truncatedEntries).toBe(0)
    })
  })

test("H66-4 inner terminal does not close outer operation start",
  async () => {
    await withRoot(async (root) => {
      await appendBugEvent({ site: "arena", operation: "chat",
        stage: "chat-turn", outcome: "started",
        detail: { flowKey: "0123456789abcdef" } }, { root })
      await appendBugEvent({ site: "arena", operation: "discovery",
        stage: "model-discovery", outcome: "succeeded",
        detail: { flowKey: "0123456789abcdef" } }, { root })
      const summary = await bugMonitorSummary({ root })
      expect(summary.integrity.startedWithoutTerminal).toBe(1)
      expect(summary.verdicts.arena.state).toBe("blocked-hang")
    })
  })

test("H66-8 later chat success supersedes old open start verdict",
  () => {
    const started = sanitizeBugEvent({ site: "arena",
      operation: "chat", stage: "chat-turn", outcome: "started",
      detail: { flowKey: "0123456789abcdef" } })
    const success = sanitizeBugEvent({ site: "arena",
      operation: "chat", stage: "chat-turn", outcome: "succeeded",
      detail: { flowKey: "fedcba9876543210" },
      counts: { dispatchCount: 1 } })
    const verdict = siteVerdictOf([started, success], "arena")
    expect(verdict.state).toBe("working")
    expect(verdict.openOperation).toBeTruthy()
  })

test("H70-9 unrelated-stage connect success does not verdict working",
  () => {
    const event = sanitizeBugEvent({ site: "arena",
      operation: "connect", stage: "tab-close",
      outcome: "succeeded" })
    expect(siteVerdictOf([event], "arena").state)
      .toBe("unknown-no-evidence")
  })

test("H74-8 dedupe does not merge distinct gate diagnoses",
  async () => {
    await withRoot(async (root) => {
      const record = (gateSignal) => appendBugEvent({
        site: "arena", operation: "connect", stage: "connect",
        outcome: "blocked",
        error: { code: "BROWSER_CAPTCHA_REQUIRED" },
        detail: { dedupe: true, fingerprint: "c".repeat(64),
          flowKey: "0123456789abcdef", gateSignal } }, { root })
      await record("cloudflare-challenge")
      const second = await record("consent-dialog")
      expect(second.event.detail.repeatCount ?? 1).toBe(1)
    })
  })

test("H81-10 label sanitizer refuses paths and non-ASCII phones", () => {
  for (const value of ["home/ali", "ali/documents",
    "\u06f0\u06f7\u06f0\u06f0\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7"])
    expect(sanitizeBugEvent({ site: "arena", operation: "chat",
      stage: "chat-turn", outcome: "failed",
      model: { label: value },
      error: { code: "BROWSER_OPERATION_FAILED" } })
      .model.label).toBeNull()
})

test("H77-16 success claim with HTTP error detail files blocked", () => {
  const event = sanitizeBugEvent({ site: "arena",
    operation: "chat", stage: "chat-turn", outcome: "succeeded",
    detail: { httpStatus: 403 } })
  expect(event.outcome).toBe("blocked")
  expect(event.detail.cause).toBe("access-denied")
})
