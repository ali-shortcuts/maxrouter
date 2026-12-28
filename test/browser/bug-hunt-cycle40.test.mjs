// Bug hunt cycle 40 regression (monitor slice, H39-1/H39-2/H39-4):
// H39-1 an explicit uncertain dispatch stamp on a checkpoint or
// human-gate stop was lost in the monitor: the particle filed as
// failed/blocked with manual safety and start-new-conversation /
// solve-the-gate guidance, inviting a resend of a turn that may
// already be on the site. The stamp now survives classification,
// outcome, safety, guidance and verdict as uncertain / unsafe /
// do-not-resend; start-new-conversation is earned only by proven
// not-dispatched.
// H39-2 a site verdict read "working" despite an open
// started-without-terminal operation (a hang). The verdict is now
// blocked-hang naming the exact open operation/stage/since/count.
// H39-4 a deeply nested planted monitor line threw RangeError in
// canonicalJson and bricked every monitor read. It is now dropped
// by name (integrity.deepNestedLines) and later lines process.
// Fixture evidence only, no website traffic.
import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  appendBugEvent, bugMonitorPaths, bugMonitorSummary,
  readBugEvents, recordBugOperation, sanitizeBugEvent,
  siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { checkpointError } from "../../src/browser/checkpoint.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bh40-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const stamped = (code, stamps, extra = {}) => sanitizeBugEvent({
  site: "duckai", operation: "chat", stage: "chat-turn",
  outcome: "failed",
  error: Object.assign(new Error(`${code}: detail`), stamps),
  ...extra })

describe("H39-1 uncertain stamp survives checkpoint/human-gate monitor", () => {
  test("checkpoint + human-gate uncertain stamps: uncertain, unsafe, do-not-resend", () => {
    const cases = [
      ["BROWSER_CHECKPOINT_CONFLICT",
        { dispatchState: "uncertain", innerStage: "checkpoint-cas" }],
      ["BROWSER_CHECKPOINT_EXPIRED", { dispatchState: "uncertain" }],
      ["BROWSER_CHECKPOINT_CORRUPT", { dispatched: null }],
      ["BROWSER_STALL_PAUSED_RESUMABLE",
        { dispatchState: "uncertain", challengeWaiting: true }],
      ["BROWSER_CAPTCHA_REQUIRED", { dispatched: null }],
      ["ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
        { dispatchState: "uncertain" }],
      ["BROWSER_LOGIN_REQUIRED", { dispatchAttempted: null }]
    ]
    for (const [code, stamps] of cases) {
      const event = stamped(code, stamps)
      expect(event.outcome, code).toBe("uncertain")
      expect(event.retry.dispatched, code).toBeNull()
      expect(event.retry.safety, code).toBe("unsafe")
      expect(event.detail.cause, code).toBe("uncertain-dispatch")
      expect(event.detail.nextAction, code)
        .toBe("do-not-resend-check-site-tab")
      expect(event.detail.dispatchedState, code).toBe("unknown")
      const verdict = siteVerdictOf([event], "duckai")
      expect(verdict.state, code).toBe("blocked-uncertain")
      expect(verdict.nextStep, code)
        .toBe("do-not-resend-check-site-tab")
    }
    // The exact checkpoint phase still rides along.
    const cas = stamped("BROWSER_CHECKPOINT_CONFLICT",
      { dispatchState: "uncertain", innerStage: "checkpoint-cas" })
    expect(cas.detail.innerStage).toBe("checkpoint-cas")
    expect(cas.error.class).toBe("conversation-state")
  })

  test("proven not-dispatched keeps exact start-new / gate guidance", () => {
    const checkpoint = stamped("BROWSER_CHECKPOINT_CONFLICT",
      { dispatched: false, innerStage: "checkpoint-cas" })
    expect(checkpoint.outcome).toBe("failed")
    expect(checkpoint.detail.cause).toBe("checkpoint-mismatch")
    expect(checkpoint.detail.nextAction).toBe("start-new-conversation")
    const captcha = stamped("BROWSER_CAPTCHA_REQUIRED",
      { dispatched: false })
    expect(captcha.detail.cause).toBe("human-verification")
    expect(captcha.detail.nextAction)
      .toBe("solve-verification-in-site-tab")
    expect(siteVerdictOf([captcha], "duckai").state)
      .toBe("blocked-human-verification")
  })

  test("unstamped or dispatched checkpoint turn never earns start-new", () => {
    for (const stamps of [{}, { dispatched: true },
      { dispatchState: "dispatched" }]) {
      const event = stamped("BROWSER_CHECKPOINT_CONFLICT",
        { innerStage: "checkpoint-cas", ...stamps })
      expect(event.detail.nextAction, JSON.stringify(stamps))
        .toBe("do-not-resend-check-site-tab")
      expect(event.retry.safety, JSON.stringify(stamps))
        .not.toBe("manual")
      expect(event.retry.safety, JSON.stringify(stamps))
        .not.toBe("safe")
    }
  })

  test("checkpointError stamps uncertain exactly, no false boolean", () => {
    const error = checkpointError("BROWSER_CHECKPOINT_CONFLICT",
      "an uncertain dispatched turn must be reconciled",
      { innerStage: "checkpoint-cas", dispatchState: "uncertain",
        nextStep: "reconcile from tab evidence; do not resend it" })
    expect(error.dispatchState).toBe("uncertain")
    expect(error.dispatched).toBeNull()
    expect(error.dispatchAttempted).toBeUndefined()
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "chat-turn", error })
    expect(event.outcome).toBe("uncertain")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    // An unclosed stamp value never rides the error.
    const bogus = checkpointError("BROWSER_CHECKPOINT_CONFLICT",
      "x", { dispatchState: "maybe" })
    expect(bogus.dispatchState).toBeUndefined()
  })

  test("recordBugOperation terminal is uncertain at record time", async () => {
    const events = []
    const record = async (event) => {
      events.push(sanitizeBugEvent(event))
    }
    await expect(recordBugOperation(record,
      { site: "duckai", operation: "chat", stage: "chat-turn" },
      async () => {
        throw Object.assign(
          new Error("BROWSER_STALL_PAUSED_RESUMABLE: paused"),
          { dispatchState: "uncertain", challengeWaiting: true })
      })).rejects.toThrow("BROWSER_STALL_PAUSED_RESUMABLE")
    const terminal = events.at(-1)
    expect(terminal.outcome).toBe("uncertain")
    expect(terminal.retry.safety).toBe("unsafe")
    expect(terminal.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })

  test("uncertain checkpoint particle survives append + re-read", async () => {
    await withRoot(async (root) => {
      await appendBugEvent({ site: "duckai", operation: "chat",
        stage: "chat-turn",
        error: Object.assign(
          new Error("BROWSER_CHECKPOINT_CONFLICT: uncertain turn"),
          { dispatchState: "uncertain",
            innerStage: "checkpoint-cas" }) }, { root })
      const summary = await bugMonitorSummary({ root })
      expect(summary.verdicts.duckai.state).toBe("blocked-uncertain")
      expect(summary.verdicts.duckai.nextStep)
        .toBe("do-not-resend-check-site-tab")
      const { events } = await readBugEvents({ root })
      expect(events.at(-1).outcome).toBe("uncertain")
      expect(events.at(-1).detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    })
  })
})

describe("H39-2 open started hang never verdicts working", () => {
  const particle = (outcome, extra = {}) => sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "chat-turn",
    outcome, timestamp: "2026-12-26T00:00:00.000Z", ...extra })

  test("success then open started: blocked-hang naming the operation", () => {
    const verdict = siteVerdictOf(
      [particle("succeeded"), particle("started")], "duckai")
    expect(verdict.state).toBe("blocked-hang")
    expect(verdict.nextStep).toBe("wait-for-current-operation")
    expect(verdict.openOperation).toEqual({
      operation: "chat", stage: "chat-turn",
      timestamp: "2026-12-26T00:00:00.000Z",
      startedWithoutTerminal: 1 })
    expect(verdict.startedWithoutTerminal).toBe(1)
  })

  test("only an open started: blocked-hang, not unknown-no-evidence", () => {
    const verdict = siteVerdictOf([particle("started")], "duckai")
    expect(verdict.state).toBe("blocked-hang")
    expect(verdict.openOperation.operation).toBe("chat")
  })

  test("closed started and turn particles do not hang the verdict", () => {
    const closed = siteVerdictOf(
      [particle("started"), particle("succeeded")], "duckai")
    expect(closed.state).toBe("working")
    expect(closed.openOperation).toBeNull()
    expect(closed.startedWithoutTerminal).toBe(0)
    // A turn particle (seq/turnKey) is not an operation start.
    const turn = particle("started",
      { detail: { seq: 3, turnKey: "0123456789abcdef" } })
    const verdict = siteVerdictOf([particle("succeeded"), turn],
      "duckai")
    expect(verdict.state).toBe("working")
    expect(verdict.openOperation).toBeNull()
  })

  test("nested flows: terminal closes only its own flow start", () => {
    const flow = (outcome, flowKey, operation = "chat") =>
      particle(outcome, { operation, detail: { flowKey } })
    const verdict = siteVerdictOf([
      flow("succeeded", "aaaaaaaaaaaaaaaa"),
      flow("started", "bbbbbbbbbbbbbbbb", "discovery"),
      flow("started", "cccccccccccccccc"),
      flow("succeeded", "cccccccccccccccc")
    ], "duckai")
    expect(verdict.state).toBe("blocked-hang")
    expect(verdict.openOperation.operation).toBe("discovery")
    expect(verdict.startedWithoutTerminal).toBe(1)
  })

  test("unresolved failure outranks hang but hang stays named", () => {
    const failure = stamped("BROWSER_LAYOUT_CHANGED",
      { dispatched: false, innerStage: "picker-open" })
    const verdict = siteVerdictOf(
      [failure, particle("started")], "duckai")
    expect(verdict.state).toBe("blocked-layout")
    expect(verdict.openOperation.operation).toBe("chat")
    const report = formatBugReport({ version: "0.8",
      totals: {}, integrity: {}, verdicts: { duckai: verdict } })
    expect(report).toContain("openOperation=chat/chat-turn")
    expect(report).toContain("startedWithoutTerminal=1")
  })
})

describe("H39-4 deep-nested line drops by name, monitor keeps working", () => {
  test("3900-deep line: summary/read/append survive, later lines process", async () => {
    await withRoot(async (root) => {
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true })
      let inner = "1"
      for (let i = 0; i < 3900; i++) inner = `[${inner}]`
      const deepLine = `{"detail":${inner}}`
      expect(Buffer.byteLength(deepLine)).toBeLessThanOrEqual(8192)
      const good = JSON.stringify(sanitizeBugEvent({
        site: "duckai", operation: "chat", stage: "chat-turn",
        outcome: "succeeded" }))
      await writeFile(paths.events, `${deepLine}\n${good}\n`)
      const summary = await bugMonitorSummary({ root })
      expect(summary.totals.events).toBe(1)
      expect(summary.integrity.droppedLines).toBe(1)
      expect(summary.integrity.deepNestedLines).toBe(1)
      expect(summary.verdicts.duckai.state).toBe("working")
      const read = await readBugEvents({ root })
      expect(read.events).toHaveLength(1)
      expect(read.deepNestedLines).toBe(1)
      // Append over the corrupt line also works (it rewrites the
      // retained timeline without the dropped line).
      await appendBugEvent({ site: "duckai", operation: "chat",
        stage: "chat-turn", outcome: "succeeded" }, { root })
      const after = await bugMonitorSummary({ root })
      expect(after.totals.events).toBe(2)
      expect(after.integrity.deepNestedLines).toBe(0)
    })
  })

  test("moderately nested genuine-shape line is not deep-dropped", async () => {
    await withRoot(async (root) => {
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true })
      // Depth 40 (< bound) but not a genuine sanitized event:
      // dropped as corrupt, not counted deep-nested.
      let inner = "1"
      for (let i = 0; i < 40; i++) inner = `[${inner}]`
      await writeFile(paths.events, `{"detail":${inner}}\n`)
      const summary = await bugMonitorSummary({ root })
      expect(summary.integrity.droppedLines).toBe(1)
      expect(summary.integrity.deepNestedLines).toBe(0)
    })
  })
})
