import { test, expect } from "bun:test"
import {
  chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugEvent, bugMonitorPaths, bugMonitorSummary,
  sanitizeBugEvent, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { writeBugBundle } from "../../src/browser/bug-bundle.mjs"
import { diagnosticsLogPath } from "../../src/browser/diagnostics.mjs"
import { bugMonitorHealthCheck } from "../../src/doctor.mjs"

delete process.env.MAXROUTER_BUG_MONITOR
const posix = process.platform !== "win32"
const mode = async (path) => (await stat(path)).mode & 0o777
const fakeDoctor = async () => ({ ok: true, checks: [], sites: [] })

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-ops-b-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("bugs bundle --out refuses canonical monitor/config/token files and the config directory", async () => {
  await withRoot(async (root) => {
    const previousConfig = process.env.MAXROUTER_CONFIG_DIR
    process.env.MAXROUTER_CONFIG_DIR = join(root, "config")
    try {
      await appendBugEvent({ site: "duckai", operation: "chat",
        stage: "chat-turn", outcome: "succeeded" }, { root })
      const paths = bugMonitorPaths({ root })
      await mkdir(join(root, "config"), { recursive: true })
      const sentinels = new Map([
        [join(root, "config", "browser.json"), "browser-config"],
        [join(root, "config", "existing-browser.token"), "token-value"],
        [join(root, "config", "other.json"), "other-config"],
        [diagnosticsLogPath("duckai", { root }), "diagnostics-log"]
      ])
      for (const [path, text] of sentinels) await writeFile(path, text)
      const timelineBefore = await readFile(paths.events, "utf8")
      const summaryBefore = await readFile(paths.summary, "utf8")
      const refused = [
        paths.events,
        paths.summary,
        join(root, "diagnostics", "..", "diagnostics",
          "maxrouter-bugs-summary.json"),
        diagnosticsLogPath("duckai", { root }),
        join(root, "config", "browser.json"),
        join(root, "config", "existing-browser.token"),
        join(root, "config", "other.json")
      ]
      for (const out of refused) {
        await expect(writeBugBundle({ root, doctor: fakeDoctor, out }))
          .rejects.toThrow(/BROWSER_BUG_MONITOR_TARGET_REFUSED/)
      }
      await expect(writeBugBundle({ root, doctor: fakeDoctor,
        out: paths.events })).rejects.toThrow(/canonical bug-monitor timeline/)
      await expect(writeBugBundle({ root, doctor: fakeDoctor,
        out: join(root, "config", "existing-browser.token") }))
        .rejects.toThrow(/existing-browser token file/)
      await expect(writeBugBundle({ root, doctor: fakeDoctor,
        out: join(root, "config", "other.json") }))
        .rejects.toThrow(/inside MaxRouter's config directory/)
      expect(await readFile(paths.events, "utf8")).toBe(timelineBefore)
      expect(await readFile(paths.summary, "utf8")).toBe(summaryBefore)
      for (const [path, text] of sentinels)
        expect(await readFile(path, "utf8")).toBe(text)
      // A normal chosen target still works.
      const chosen = join(root, "chosen-bundle.json")
      const result = await writeBugBundle(
        { root, doctor: fakeDoctor, out: chosen })
      expect(result.path).toBe(chosen)
    } finally {
      if (previousConfig === undefined)
        delete process.env.MAXROUTER_CONFIG_DIR
      else process.env.MAXROUTER_CONFIG_DIR = previousConfig
    }
  })
})

test("bug folder creation never chmods a pre-existing parent outside the MaxRouter root", async () => {
  await withRoot(async (home) => {
    if (posix) await chmod(home, 0o755)
    // Pinned browser dir directly under the home folder: the bug
    // folder lands beside it, the home folder itself is not owned.
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" },
      { root: join(home, "browser") })
    if (posix) {
      expect(await mode(join(home, "bug-monitor"))).toBe(0o700)
      expect(await mode(home)).toBe(0o755)
    }
    // The bundle writer applies the same boundary.
    await writeBugBundle(
      { root: join(home, "browser"), doctor: fakeDoctor })
    if (posix) expect(await mode(home)).toBe(0o755)
    // An explicit non-browser root that already exists is the
    // owner's folder too: only its diagnostics child is tightened.
    const store = join(home, "store")
    await mkdir(store)
    if (posix) await chmod(store, 0o755)
    await appendBugEvent({ site: "gemma", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" }, { root: store })
    if (posix) {
      expect(await mode(join(store, "diagnostics"))).toBe(0o700)
      expect(await mode(store)).toBe(0o755)
    }
    // The owned one-root folder itself is still tightened.
    const owned = join(home, "maxrouter")
    await mkdir(join(owned, "browser"), { recursive: true })
    if (posix) await chmod(owned, 0o755)
    await appendBugEvent({ site: "arena", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" },
      { root: join(owned, "browser") })
    if (posix) {
      expect(await mode(join(owned, "bug-monitor"))).toBe(0o700)
      expect(await mode(owned)).toBe(0o700)
    }
  })
})

const particle = (input) => sanitizeBugEvent({
  timestamp: "2026-12-24T00:00:00.000Z", ...input
})

test("verdict: a later sub-particle success never masks an unresolved chat failure", () => {
  const events = [
    particle({ site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed", error: { code: "BROWSER_LAYOUT_CHANGED" } }),
    particle({ site: "duckai", operation: "discovery",
      stage: "model-discovery", outcome: "succeeded" }),
    particle({ site: "duckai", operation: "connect",
      stage: "browser-launch", outcome: "succeeded" }),
    // A succeeded turn sub-particle (composer filled) is not a
    // chat-level success either.
    { site: "duckai", operation: "chat", stage: "composer-filled",
      outcome: "succeeded", timestamp: "2026-12-24T00:01:00.000Z",
      detail: { seq: 1, turnKey: "turn" } }
  ]
  const verdict = siteVerdictOf(events, "duckai")
  expect(verdict.state).toBe("blocked-layout")
  expect(verdict.failureStreak).toBe(1)
  expect(verdict.workedBefore).toBe(false)
  // A real chat-level success resolves it.
  const resolved = siteVerdictOf([...events,
    particle({ site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "succeeded" })], "duckai")
  expect(resolved.state).toBe("working")
  expect(resolved.failureStreak).toBe(0)
  expect(resolved.brokeAt).toBeNull()
  // A non-chat failure is resolved by a later success of the same
  // operation: discovery listing again after a catalogue stop.
  const catalogue = siteVerdictOf([
    particle({ site: "gemma", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      error: { code: "BROWSER_CATALOGUE_UNAVAILABLE" } }),
    particle({ site: "gemma", operation: "discovery",
      stage: "model-discovery", outcome: "succeeded" })
  ], "gemma")
  expect(catalogue.state).toBe("working")
  expect(catalogue.failureStreak).toBe(0)
})

test("verdict: user cancellation is neutral, never blocked or broke", () => {
  const cancelledOnly = siteVerdictOf([particle({
    site: "arena", operation: "chat", stage: "chat-turn",
    outcome: "cancelled", error: { code: "BROWSER_CANCELLED" },
    retry: { dispatched: false } })], "arena")
  expect(cancelledOnly.state).toBe("cancelled")
  expect(cancelledOnly.nextStep).toBe("none")
  expect(cancelledOnly.failures).toBe(0)
  expect(cancelledOnly.cancelled).toBe(1)
  expect(cancelledOnly.failureStreak).toBe(0)
  expect(cancelledOnly.brokeAt).toBeNull()
  expect(cancelledOnly.lastFailure).toBeNull()

  const afterSuccess = siteVerdictOf([
    particle({ site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "succeeded" }),
    particle({ site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "cancelled", error: { code: "BROWSER_CANCELLED" },
      retry: { dispatched: false } })
  ], "arena")
  expect(afterSuccess.state).toBe("cancelled")
  expect(afterSuccess.workedBefore).toBe(true)
  expect(afterSuccess.brokeAt).toBeNull()
  expect(afterSuccess.failureStreak).toBe(0)

  // A cancellation does not resolve an earlier real failure.
  const afterFailure = siteVerdictOf([
    particle({ site: "arena", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      error: { code: "BROWSER_LOGIN_REQUIRED" } }),
    particle({ site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "cancelled", error: { code: "BROWSER_CANCELLED" },
      retry: { dispatched: false } })
  ], "arena")
  expect(afterFailure.state).toBe("blocked-login")
  expect(afterFailure.failureStreak).toBe(1)
})

test("verdict: quota, owner-choice, launch and timeout keep their exact labels", () => {
  const cases = [
    [{ site: "gemma", operation: "chat", stage: "chat-turn",
      outcome: "blocked", error: { code: "BROWSER_LOGIN_REQUIRED" },
      detail: { quotaGate: "limit" } }, "blocked-quota"],
    [{ site: "g4f", operation: "connect", stage: "connect-open",
      outcome: "blocked",
      error: { code: "BROWSER_HUMAN_CHOICE_REQUIRED" },
      detail: { gate: "g4f-dialog" } }, "blocked-owner-choice"],
    [{ site: "duckai", operation: "connect", stage: "browser-launch",
      outcome: "failed", error: { code: "BROWSER_LAUNCH_FAILED" } },
      "blocked-launch"],
    [{ site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed", error: { code: "BROWSER_TIMEOUT" } },
      "blocked-timeout"]
  ]
  for (const [input, state] of cases)
    expect(siteVerdictOf([particle(input)], input.site).state).toBe(state)
})

test("doctor health: bounded summary read and integrity corruption warn with named reasons", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" }, { root })
    const summary = await bugMonitorSummary({ root })
    const paths = bugMonitorPaths({ root })
    const healthy = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(healthy.warning).toBe(false)
    expect(healthy.detail).toContain("summaryState=consistent")
    expect(healthy.detail).toContain("integrityIssues=none")

    for (const [key, value] of [["droppedLines", 2],
      ["duplicateGlobalSeq", 1], ["missingGlobalSeq", 3],
      ["outOfOrderGlobalSeq", 1], ["startedWithoutTerminal", 1]]) {
      const corrupt = { ...summary,
        integrity: { ...summary.integrity, [key]: value } }
      const check = await bugMonitorHealthCheck(corrupt, Date.now(), { root })
      expect(check.warning).toBe(true)
      expect(check.detail).toContain(`integrityIssues=${key}=${value}`)
    }
    const oversizedTimeline = { ...summary,
      integrity: { ...summary.integrity, oversized: true } }
    const oversizedCheck = await bugMonitorHealthCheck(
      oversizedTimeline, Date.now(), { root })
    expect(oversizedCheck.warning).toBe(true)
    expect(oversizedCheck.detail).toContain("integrityIssues=oversized=true")

    // Stale summary file: totals coincide, sequence range does not.
    const fileSummary = JSON.parse(await readFile(paths.summary, "utf8"))
    await writeFile(paths.summary, JSON.stringify({
      ...fileSummary,
      seqRange: { first: fileSummary.seqRange.first,
        last: (fileSummary.seqRange.last ?? 0) + 5 }
    }))
    let check = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(check.warning).toBe(true)
    expect(check.detail).toContain("summaryState=stale")

    // Missing summary beside a recorded timeline.
    await rm(paths.summary)
    check = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(check.warning).toBe(true)
    expect(check.detail).toContain("summaryState=missing")

    // Oversized summary file: refused by the bounded read.
    await writeFile(paths.summary, "x".repeat(1_100_000))
    check = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(check.warning).toBe(true)
    expect(check.detail).toContain("summaryState=oversized")

    // Invalid summary JSON.
    await writeFile(paths.summary, "not json")
    check = await bugMonitorHealthCheck(summary, Date.now(), { root })
    expect(check.warning).toBe(true)
    expect(check.detail).toContain("summaryState=invalid")

    // Symlinked summary: never followed, even to a valid summary.
    if (posix) {
      const victim = join(root, "victim-summary.json")
      await writeFile(victim, JSON.stringify(fileSummary))
      await rm(paths.summary)
      await symlink(victim, paths.summary)
      check = await bugMonitorHealthCheck(summary, Date.now(), { root })
      expect(check.warning).toBe(true)
      expect(check.detail).toContain("summaryState=untrusted")
      expect(await readFile(victim, "utf8"))
        .toBe(JSON.stringify(fileSummary))
    }
  })
})
