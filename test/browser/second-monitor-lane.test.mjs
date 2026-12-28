import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import {
  appendBugEvent, appendBugRecord, bugMonitorPaths, bugMonitorSummary,
  createTurnEventRecorder, readBugEvents, recordBugEvent,
  recordBugOperation, safeBugModelLabel, sanitizeBugEvent,
  sanitizedBugRecord
} from "../../src/browser/bug-monitor.mjs"
import { formatReport } from "../../src/doctor.mjs"

// Second bug-hunt lane A: monitor vs ground truth. Each test injects
// a failure shape and compares the monitor output to what actually
// happened (hang, uncertain dispatch, throwing monitor callbacks,
// non-Error throws, heartbeat/alternating spam, corrupt seq,
// lock contention, hostile arrays/counts, split-token secrets).

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-second-monitor-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const sink = () => {
  const events = []
  return { events, record: async (e) => events.push(sanitizeBugEvent(e)) }
}

test("uncertain outcome never advises retry/sign-in/fix over unsafe safety", () => {
  for (const code of ["BROWSER_SITE_ERROR", "INVALID_MESSAGES",
    "BROWSER_LOGIN_REQUIRED", "BROWSER_LAYOUT_CHANGED",
    "BROWSER_NETWORK_DNS_FAILED"]) {
    const event = sanitizeBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "uncertain", error: new Error(code),
      retry: { dispatched: null } })
    expect(event.outcome).toBe("uncertain")
    expect(event.retry.safety).toBe("unsafe")
    expect(event.detail.cause).toBe("uncertain-dispatch")
    expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
  }
  const codeless = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "uncertain", retry: { dispatched: true } })
  expect(codeless.detail.nextAction).toBe("do-not-resend-check-site-tab")
  // Proven-undispatched unproven state keeps its exact guidance.
  const unproven = sanitizeBugEvent({ site: "arena", operation: "chat",
    stage: "chat-turn", outcome: "failed",
    error: new Error("ARENA_GENERATING_UNPROVEN"),
    retry: { dispatched: false } })
  expect(unproven.outcome).toBe("uncertain")
  expect(unproven.detail.cause).toBe("generating-unproven")
  expect(unproven.detail.nextAction).toBe("check-site-tab-manually")
})

test("cancelled outcome/class coherence", () => {
  const cancelled = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "cancelled",
    error: new Error("BROWSER_SITE_ERROR"), retry: { dispatched: true } })
  expect(cancelled.detail.cause).toBe("cancelled")
  expect(cancelled.detail.nextAction).toBe("do-not-resend-check-site-tab")
  const provenUndispatched = sanitizeBugEvent({ site: "duckai",
    operation: "discovery", stage: "catalogue", outcome: "cancelled",
    error: new Error("BROWSER_SITE_ERROR"), retry: { dispatched: false } })
  expect(provenUndispatched.detail.nextAction).toBe("none")
  const blockedCancel = sanitizeBugEvent({ site: "duckai",
    operation: "chat", stage: "chat-turn", outcome: "blocked",
    error: new Error("BROWSER_CANCELLED"), retry: { dispatched: false } })
  expect(blockedCancel.outcome).toBe("cancelled")
  expect(blockedCancel.detail.cause).toBe("cancelled")
})

test("throwing resultStage/resultModel never replaces a succeeded operation", async () => {
  const { events, record } = sink()
  const result = await recordBugOperation(record,
    { site: "duckai", operation: "chat", stage: "chat-turn" },
    async () => "RESULT",
    { resultStage: () => { throw new Error("BROWSER_LAYOUT_CHANGED") },
      resultModel: () => { throw new TypeError("boom") } })
  expect(result).toBe("RESULT")
  expect(events.map((e) => e.outcome)).toEqual(["started", "succeeded"])
  expect(events[1].stage).toBe("chat-turn")
  expect(events[1].error).toBeNull()
})

test("non-Error throws keep their exact code / a code at all", async () => {
  const cases = [
    ["BROWSER_LOGIN_REQUIRED", "BROWSER_LOGIN_REQUIRED", "blocked"],
    [null, "BROWSER_OPERATION_FAILED", "failed"],
    [42, "BROWSER_OPERATION_FAILED", "failed"]
  ]
  for (const [thrown, code, outcome] of cases) {
    const { events, record } = sink()
    await expect(recordBugOperation(record,
      { site: "duckai", operation: "chat", stage: "chat-turn" },
      async () => { throw thrown })).rejects.toBe(thrown)
    expect(events.at(-1).outcome).toBe(outcome)
    expect(events.at(-1).error.code).toBe(code)
  }
})

test("hang: started-without-terminal is named in summary and doctor WARN", async () => {
  await withRoot(async (root) => {
    const hanging = recordBugOperation(
      (event) => recordBugEvent(event, { root }),
      { site: "duckai", operation: "chat", stage: "chat-turn" },
      () => new Promise(() => {}))
    hanging.catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 300))
    const summary = await bugMonitorSummary({ root })
    expect(summary.totals.failures).toBe(0)
    expect(summary.integrity.startedWithoutTerminal).toBe(1)
    expect(summary.integrity.duplicateGlobalSeq).toBe(0)
    const line = formatReport({ bugMonitor: summary, sites: [], checks: [] })
    expect(line).toContain("WARN bug-monitor")
    expect(line).toContain("startedWithoutTerminal=1")
  })
})

test("completed nested flow has no started-without-terminal", async () => {
  await withRoot(async (root) => {
    await recordBugOperation(
      (event) => recordBugEvent(event, { root }),
      { site: "duckai", operation: "connect", stage: "connect-open" },
      async () => recordBugOperation(
        (event) => recordBugEvent(event, { root }),
        { site: "duckai", operation: "discovery", stage: "catalogue" },
        async () => "ok"))
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.startedWithoutTerminal).toBe(0)
  })
})

test("duplicate/out-of-order globalSeq is named; seqRange is min/max", async () => {
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    await mkdir(dirname(paths.events), { recursive: true, mode: 0o700 })
    const line = (seq, attempts) => JSON.stringify(sanitizeBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed", error: new Error("BROWSER_SITE_ERROR"),
      counts: { attempts },
      detail: { globalSeq: seq, flowKey: "0123456789abcdef" } }))
    await writeFile(paths.events,
      `${[line(5, 1), line(5, 2), line(3, 3)].join("\n")}\n`, { mode: 0o600 })
    const summary = await bugMonitorSummary({ root })
    expect(summary.seqRange).toEqual({ first: 3, last: 5 })
    expect(summary.integrity.duplicateGlobalSeq).toBe(1)
  })
})

test("alternating A/B spam dedupes within the recent window", async () => {
  await withRoot(async (root) => {
    for (let i = 0; i < 10; i++)
      await appendBugRecord("arena",
        { step: i % 2 ? "section-switch" : "chat-routing",
          outcome: "failed", code: "BROWSER_SITE_ERROR",
          dispatchCount: 0 }, { root })
    const { events } = await readBugEvents({ root })
    expect(events).toHaveLength(2)
    expect(events.map((e) => e.detail.repeatCount).sort()).toEqual([5, 5])
  })
})

test("heartbeat spam cannot evict answer-landed; drops are named", async () => {
  const seen = []
  const recorder = createTurnEventRecorder({
    site: "duckai", sink: (event) => seen.push(event) })
  for (let i = 0; i < 200; i++)
    recorder.record("wait-heartbeat", { outcome: "busy", busy: true })
  recorder.record("answer-landed", { outcome: "landed" })
  recorder.record("completion", { outcome: "complete" })
  await recorder.flush()
  expect(seen.filter((e) => e.stage === "wait-heartbeat")).toHaveLength(16)
  const landed = seen.find((e) => e.stage === "answer-landed")
  expect(landed).toBeDefined()
  expect(landed.counts.droppedParticles).toBe(184)
  expect(seen.at(-1).stage).toBe("completion")
})

test("lock contention is LOCK_TIMEOUT, not UNSAFE", async () => {
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" }, { root })
    await writeFile(join(dirname(paths.events), ".maxrouter-bugs.lock"),
      `othertoken\n${Date.now()}\n`, { mode: 0o600 })
    await expect(recordBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "succeeded" }, { root }))
      .rejects.toThrow("BROWSER_BUG_MONITOR_LOCK_TIMEOUT")
  })
})

test("hostile huge arrays do not stall sanitize; circular counts do not throw", () => {
  const started = Date.now()
  const event = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "failed",
    detail: { buttons: Array(200_000).fill("!!!"),
      breadcrumbs: Array(200_000).fill("nope"),
      missingControls: Array(200_000).fill("nope"),
      guard: { reason: "marker-drift",
        claims: Array(200_000).fill({ language: "en", category: "action" }),
        driftKinds: Array(200_000).fill("near-marker") } } })
  expect(Date.now() - started).toBeLessThan(1000)
  expect(event.detail.buttons).toBeUndefined()
  const circular = {}
  circular.self = circular
  const record = sanitizedBugRecord("arena",
    { step: "section-switch", outcome: "failed", counts: circular,
      route: circular, phase: circular, viewport: circular,
      observed: circular })
  expect(record.stage).toBe("section-switch")
})

test("split-token secret shapes have no label field to leak through", () => {
  for (const label of ["sk abc123def456ghi7", "ghp abcdefghijklmnop",
    "hf abcdefghijklmnop", "auth abcdefghijklmnop",
    "xai abcdefghijklmnop"])
    expect(safeBugModelLabel(label)).toBeNull()
  expect(safeBugModelLabel("GPT Example")).toBe("GPT Example")
})

test("future timestamp is clamped, not recorded as ground truth", () => {
  const event = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "succeeded",
    timestamp: "2999-01-01T00:00:00.000Z" })
  expect(Date.parse(event.timestamp)).toBeLessThanOrEqual(Date.now() + 1000)
})
