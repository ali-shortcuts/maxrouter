// Bug-hunt cycle 31, fixer B: cycle 30 hunter findings M30-3/M30-4
// in the bug monitor.
//
// M30-3: an event merely claiming detail.selfTest:true (wrong or
// missing self-test shape, real chat failure fields) was excluded
// from failures and verdicts. Only the module's own well-formed
// self-test particle (unknown site, doctor operation,
// bug-monitor-self-test stage, succeeded, no error code/cause) is
// excluded now; anything else counts as the real event it is.
// M30-4: a proven-undispatched chat success (dispatched === false,
// e.g. a cache/short-circuit that never reached the site) resolved
// prior unresolved failures and proved the verdict "working". It
// no longer resolves or proves working; a dispatched (or legacy
// unknown-dispatch) chat success still does, and non-chat success
// handling is unchanged.
import { test, expect } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  appendBugEvent, bugMonitorPaths, bugMonitorSummary,
  recordBugSelfTest, sanitizeBugEvent, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"

delete process.env.MAXROUTER_BUG_MONITOR

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle31b-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

const particle = (input) => sanitizeBugEvent({
  timestamp: "2026-12-26T00:00:00.000Z", ...input
})
const chatFailure = (extra = {}) => particle({
  site: "duckai", operation: "chat", stage: "chat-turn",
  outcome: "failed", error: { code: "BROWSER_LAYOUT_CHANGED" },
  retry: { dispatched: true }, ...extra
})

test("M30-3 a malformed selfTest claim on a chat failure counts as a real failure", () => {
  const malformed = chatFailure({ detail: { selfTest: true } })
  // Sanitize strips the incoherent marker; the failure stands.
  expect(malformed.detail.selfTest).toBeUndefined()
  expect(malformed.outcome).toBe("failed")
  expect(malformed.error.code).toBe("BROWSER_LAYOUT_CHANGED")
  const verdict = siteVerdictOf([malformed], "duckai")
  expect(verdict.state).toBe("blocked-layout")
  expect(verdict.events).toBe(1)
  expect(verdict.failures).toBe(1)
  expect(verdict.failureStreak).toBe(1)
  expect(verdict.lastFailure.errorCode).toBe("BROWSER_LAYOUT_CHANGED")
})

test("M30-3 every incoherent selfTest shape counts; only the exact shape is excluded", () => {
  const incoherent = [
    // Right stage/operation, but a real failure outcome + code.
    { site: "unknown", operation: "doctor",
      stage: "bug-monitor-self-test", outcome: "failed",
      error: { code: "BROWSER_LAYOUT_CHANGED" },
      detail: { selfTest: true } },
    // Right identity, succeeded, but carrying a real error code.
    { site: "unknown", operation: "doctor",
      stage: "bug-monitor-self-test", outcome: "succeeded",
      error: { code: "BROWSER_LAYOUT_CHANGED" },
      detail: { selfTest: true } },
    // Wrong stage.
    { site: "unknown", operation: "doctor", stage: "doctor-check",
      outcome: "succeeded", detail: { selfTest: true } },
    // Wrong operation.
    { site: "unknown", operation: "runtime",
      stage: "bug-monitor-self-test", outcome: "succeeded",
      detail: { selfTest: true } },
    // A real site's chat success claiming the marker.
    { site: "duckai", operation: "chat", stage: "chat-complete",
      outcome: "succeeded", retry: { dispatched: true },
      detail: { selfTest: true } }
  ]
  for (const input of incoherent) {
    const event = particle(input)
    expect(event.detail.selfTest).toBeUndefined()
    // Counted in its own site's verdict, never excluded.
    expect(siteVerdictOf([event], event.site).events).toBe(1)
  }
  // Hand-built (unsanitized) malformed claims are counted too: the
  // verdict predicate itself fails closed, not only sanitize.
  const handBuilt = { site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "failed",
    timestamp: "2026-12-26T00:00:00.000Z",
    error: { class: "layout", code: "BROWSER_LAYOUT_CHANGED" },
    detail: { selfTest: true, cause: "layout-changed" } }
  const verdict = siteVerdictOf([handBuilt], "duckai")
  expect(verdict.state).toBe("blocked-layout")
  expect(verdict.failures).toBe(1)
})

test("M30-3 the genuine self-test stays excluded from verdicts and tallies", async () => {
  const genuine = particle({ site: "unknown", operation: "doctor",
    stage: "bug-monitor-self-test", outcome: "succeeded",
    detail: { selfTest: true } })
  expect(genuine.detail.selfTest).toBe(true)
  expect(siteVerdictOf([genuine], "unknown").events).toBe(0)
  await withRoot(async (root) => {
    const result = await recordBugSelfTest({ root })
    expect(result.ok).toBe(true)
    const summary = await bugMonitorSummary({ root })
    expect(summary.selfTest.count).toBe(1)
    expect(summary.totals).toMatchObject(
      { events: 0, failures: 0, successes: 0 })
  })
})

test("M30-3 malformed selfTest counts in summary tallies, incl. a legacy written line", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "failed",
      error: { code: "BROWSER_LAYOUT_CHANGED" },
      detail: { selfTest: true } }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(summary.selfTest.count).toBe(0)
    expect(summary.totals).toMatchObject(
      { events: 1, failures: 1, successes: 0 })
    expect(summary.verdicts.duckai.state).toBe("blocked-layout")
  })
  // A line written before the fix, marker riding a real failure,
  // upgrades on read to that real failure instead of staying
  // hidden or dropping as corrupt.
  await withRoot(async (root) => {
    const legacy = chatFailure()
    legacy.detail = { ...legacy.detail, selfTest: true }
    const paths = bugMonitorPaths({ root })
    await mkdir(dirname(paths.events), { recursive: true })
    await writeFile(paths.events, `${JSON.stringify(legacy)}\n`)
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.droppedLines).toBe(0)
    expect(summary.selfTest.count).toBe(0)
    expect(summary.totals).toMatchObject(
      { events: 1, failures: 1, successes: 0 })
    expect(summary.verdicts.duckai.state).toBe("blocked-layout")
  })
})

test("M30-4 a proven-undispatched chat success neither resolves nor proves working", () => {
  const undispatched = [
    // Explicit dispatched === false under a live-looking stage.
    particle({ site: "duckai", operation: "chat",
      stage: "chat-complete", outcome: "succeeded",
      retry: { dispatched: false } }),
    // Counted exactly zero dispatches, no dispatched claim.
    particle({ site: "duckai", operation: "chat",
      stage: "chat-complete", outcome: "succeeded",
      counts: { dispatchCount: 0 } }),
    // Hand-built not-dispatched stamp.
    { site: "duckai", operation: "chat", stage: "chat-complete",
      outcome: "succeeded", timestamp: "2026-12-26T00:01:00.000Z",
      retry: { dispatched: null },
      detail: { dispatchedState: "not-dispatched" } },
    // Tool-loop shape of the same flaw.
    particle({ site: "duckai", operation: "tool-loop",
      stage: "tool-final", outcome: "succeeded",
      retry: { dispatched: false } })
  ]
  for (const success of undispatched) {
    const verdict = siteVerdictOf([chatFailure(), success], "duckai")
    expect(verdict.state).toBe("blocked-layout")
    expect(verdict.failureStreak).toBe(1)
    expect(verdict.workedBefore).toBe(false)
    expect(verdict.lastChatSuccessAt).toBeNull()
    // Alone, it does not prove the site works either.
    const alone = siteVerdictOf([success], "duckai")
    expect(alone.state).toBe("unknown-no-evidence")
    expect(alone.workedBefore).toBe(false)
  }
})

test("M30-4 a dispatched chat success still resolves; counted dispatch beats a stale stamp", () => {
  const dispatched = particle({ site: "duckai", operation: "chat",
    stage: "chat-complete", outcome: "succeeded",
    retry: { dispatched: true } })
  const resolved = siteVerdictOf([chatFailure(), dispatched], "duckai")
  expect(resolved.state).toBe("working")
  expect(resolved.failureStreak).toBe(0)
  expect(resolved.workedBefore).toBe(true)
  // dispatchCount > 0 is ground truth over a stale dispatched:false
  // (H23-3): that success really reached the site and resolves.
  const counted = particle({ site: "duckai", operation: "chat",
    stage: "chat-complete", outcome: "succeeded",
    retry: { dispatched: false }, counts: { dispatchCount: 1 } })
  expect(siteVerdictOf([chatFailure(), counted], "duckai").state)
    .toBe("working")
  // Legacy unknown-dispatch success keeps its prior reading: only
  // proven-undispatched is excluded.
  const unknown = particle({ site: "duckai", operation: "chat",
    stage: "chat-complete", outcome: "succeeded" })
  expect(siteVerdictOf([chatFailure(), unknown], "duckai").state)
    .toBe("working")
})

test("M30-4 non-chat success handling is unchanged", () => {
  // Discovery dispatches no turn: its dispatched:false success
  // still resolves a discovery failure and proves working.
  const verdict = siteVerdictOf([
    particle({ site: "gemma", operation: "discovery",
      stage: "model-discovery", outcome: "blocked",
      error: { code: "BROWSER_CATALOGUE_UNAVAILABLE" },
      retry: { dispatched: false } }),
    particle({ site: "gemma", operation: "discovery",
      stage: "model-discovery", outcome: "succeeded",
      retry: { dispatched: false } })
  ], "gemma")
  expect(verdict.state).toBe("working")
  expect(verdict.failureStreak).toBe(0)
})
