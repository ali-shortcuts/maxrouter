// Bug hunt cycle 60 regression (monitor, H59-1 + H59-8):
// H59-1: notDispatched:true beside dispatchAttempted:true was
// laundered into proven not-dispatched plus wait-then-retry-manually
// guidance, a duplicate-send invitation. The contradictory pair now
// merges to unknown dispatch with do-not-resend guidance in every
// bag/spelling. Proven not-dispatched at a pre-dispatch stage
// keeps its exact retry guidance; at send-click only the exact
// clickNotDelivered + not-dispatched proof pair does (51a3355d),
// and a bare not-dispatched claim there stays uncertain.
// H59-8: a corrupt/out-of-order timeline verdicted "working" -- an
// earlier success filed after a later failure resolved it by file
// order, and a dropped corrupt line after a success was invisible
// to the verdict. Verdicts now order by globalSeq, and corruption
// at/after the resolving success blocks "working" with the exact
// cause/innerStage/next step in timelineIntegrity.
// Fixture evidence only, no website traffic.
import { describe, test, expect } from "bun:test"
import { appendFile, mkdir, mkdtemp, rm, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { appendBugEvent, bugMonitorPaths, bugMonitorSummary,
  classifyBugError, sanitizeBugEvent, siteVerdictOf }
  from "../../src/browser/bug-monitor.mjs"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle60-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

describe("H59-1 contradictory dispatch stamps never earn retry guidance", () => {
  const chat = (extra = {}) => sanitizeBugEvent({ site: "duckai",
    operation: "chat", stage: "chat-turn", outcome: "failed",
    error: Object.assign(new Error("BROWSER_UI_TIMEOUT"),
      { innerStage: "send-click" }), ...extra })
  const expectDoNotResend = (event, label) => {
    expect(event.retry.dispatched, label).toBeNull()
    expect(event.retry.safety, label).not.toBe("safe")
    expect(event.retry.safety, label).not.toBe("manual")
    expect(event.detail.dispatchedState, label).toBe("unknown")
    expect(event.detail.nextAction, label)
      .toBe("do-not-resend-check-site-tab")
    expect(event.detail.innerStage, label).toBe("send-click")
  }

  test("the pair on the error merges to unknown, do-not-resend", () => {
    const event = chat({ error: Object.assign(
      new Error("BROWSER_UI_TIMEOUT"),
      { innerStage: "send-click", notDispatched: true,
        dispatchAttempted: true }) })
    expectDoNotResend(event, "error pair")
    expect(event.detail.dispatchUncertain).toBe(true)
  })

  test("the pair split across bags is the same contradiction", () => {
    expectDoNotResend(chat({ detail: { notDispatched: true },
      retry: { dispatchAttempted: true } }), "detail+retry")
    expectDoNotResend(chat({ retry: { notDispatched: true,
      dispatchAttempted: true } }), "retry pair")
    expectDoNotResend(chat({ error: Object.assign(
      new Error("BROWSER_UI_TIMEOUT"), { innerStage: "send-click",
        cause: { notDispatched: true, dispatchAttempted: true } }) }),
      "cause pair")
    expectDoNotResend(chat({ notDispatched: true,
      detail: { dispatchAttempted: true } }), "top+detail")
  })

  test("quota and human-gate families file uncertain, never manual", () => {
    const quota = Object.assign(new Error("BROWSER_QUOTA_LIMIT"),
      { notDispatched: true, dispatchAttempted: true,
        innerStage: "guest-quota-gate" })
    expect(classifyBugError(quota)).toMatchObject(
      { class: "uncertain", retrySafety: "unsafe" })
    const login = chat({ error: Object.assign(
      new Error("BROWSER_LOGIN_REQUIRED"),
      { innerStage: "send-click", notDispatched: true,
        dispatchAttempted: true }) })
    expect(login.outcome).toBe("uncertain")
    expectDoNotResend(login, "login pair")
  })

  test("hard dispatch evidence still outranks the pair", () => {
    const event = chat({ error: Object.assign(
      new Error("BROWSER_UI_TIMEOUT"),
      { innerStage: "send-click", notDispatched: true,
        dispatchAttempted: true, dispatched: true }) })
    expect(event.retry.dispatched).toBe(true)
    expect(event.retry.safety).toBe("unsafe")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })

  test("proven not-dispatched without contradiction keeps retry guidance", () => {
    // Pre-dispatch stage: every proven spelling keeps retry
    // guidance with no contradiction beside it.
    for (const stamps of [{ notDispatched: true },
      { notDispatched: true, dispatchAttempted: false },
      { dispatched: false }, { dispatchAttempted: false }]) {
      const event = chat({ error: Object.assign(
        new Error("BROWSER_UI_TIMEOUT"),
        { innerStage: "picker-open" }, stamps) })
      expect(event.retry.dispatched, JSON.stringify(stamps)).toBe(false)
      expect(event.detail.dispatchedState, JSON.stringify(stamps))
        .toBe("not-dispatched")
      expect(event.detail.nextAction, JSON.stringify(stamps))
        .toBe("wait-then-retry-manually")
    }
    // At send-click the click may have fired (51a3355d): only the
    // exact clickNotDelivered + not-dispatched proof pair keeps
    // proven not-dispatched. A bare claim there, in any spelling,
    // stays uncertain with do-not-resend guidance.
    for (const stamps of [{ clickNotDelivered: true,
        notDispatched: true },
      { clickNotDelivered: true, dispatched: false }]) {
      const event = chat({ error: Object.assign(
        new Error("BROWSER_UI_TIMEOUT"),
        { innerStage: "send-click" }, stamps) })
      expect(event.retry.dispatched, JSON.stringify(stamps)).toBe(false)
      expect(event.detail.dispatchedState, JSON.stringify(stamps))
        .toBe("not-dispatched")
      expect(event.detail.nextAction, JSON.stringify(stamps))
        .toBe("wait-then-retry-manually")
    }
    for (const stamps of [{ notDispatched: true },
      { notDispatched: true, dispatchAttempted: false },
      { dispatched: false }, { dispatchAttempted: false },
      { clickNotDelivered: true }]) {
      const event = chat({ error: Object.assign(
        new Error("BROWSER_UI_TIMEOUT"),
        { innerStage: "send-click" }, stamps) })
      expectDoNotResend(event, JSON.stringify(stamps))
    }
  })

  test("read-back of the stored particle stays unknown, do-not-resend", () => {
    const stored = chat({ error: Object.assign(
      new Error("BROWSER_UI_TIMEOUT"),
      { innerStage: "send-click", notDispatched: true,
        dispatchAttempted: true }) })
    const reread = sanitizeBugEvent(stored)
    expect(reread.retry.dispatched).toBeNull()
    expect(reread.detail.dispatchedState).toBe("unknown")
    expect(reread.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })
})

describe("H59-8 corrupt/out-of-order timeline never verdicts working", () => {
  const success = (seq, site = "duckai") => sanitizeBugEvent({
    site, operation: "chat", stage: "chat-turn", outcome: "succeeded",
    counts: { dispatchCount: 1 }, detail: { globalSeq: seq } })
  const failure = (seq, site = "duckai") => sanitizeBugEvent({
    site, operation: "chat", stage: "chat-turn", outcome: "failed",
    error: new Error("BROWSER_LOGIN_REQUIRED"),
    detail: { globalSeq: seq } })

  test("later failure filed before earlier success stays blocked-login", () => {
    const verdict = siteVerdictOf([failure(2), success(1)], "duckai")
    expect(verdict.state).toBe("blocked-login")
    expect(verdict.nextStep).toBe("sign-in-manually-in-site-tab")
    expect(verdict.failureStreak).toBe(1)
    expect(verdict.timelineIntegrity).toMatchObject({
      corrupt: true, blocksWorking: true, cause: "corrupt-timeline",
      innerStage: "bug-monitor-timeline", outOfOrderGlobalSeq: 1 })
  })

  test("out-of-order success over an earlier failure is not working", () => {
    const verdict = siteVerdictOf([success(2), failure(1)], "duckai")
    expect(verdict.state).toBe("blocked-other")
    expect(verdict.nextStep).toBe("send-bug-monitor-file")
    expect(verdict.timelineIntegrity).toMatchObject({
      corrupt: true, blocksWorking: true, outOfOrderGlobalSeq: 1,
      nextStep: "send-bug-monitor-file" })
  })

  test("duplicate globalSeq on the resolving success is not working", () => {
    const verdict = siteVerdictOf([failure(2), success(2)], "duckai")
    expect(verdict.state).toBe("blocked-other")
    expect(verdict.nextStep).toBe("send-bug-monitor-file")
    expect(verdict.timelineIntegrity.duplicateGlobalSeq).toBe(1)
    expect(verdict.timelineIntegrity.blocksWorking).toBe(true)
  })

  test("clean seq order still verdicts working, integrity clean", () => {
    const verdict = siteVerdictOf([failure(1), success(2)], "duckai")
    expect(verdict.state).toBe("working")
    expect(verdict.nextStep).toBe("none")
    expect(verdict.timelineIntegrity).toMatchObject({
      corrupt: false, blocksWorking: false, cause: null,
      innerStage: null, outOfOrderGlobalSeq: 0,
      duplicateGlobalSeq: 0, missingGlobalSeq: 0,
      droppedLinesAfterSuccess: 0 })
  })

  test("corruption wholly before the resolving success is superseded", () => {
    const verdict = siteVerdictOf(
      [failure(2), failure(1), success(3)], "duckai")
    expect(verdict.state).toBe("working")
    expect(verdict.timelineIntegrity.corrupt).toBe(true)
    expect(verdict.timelineIntegrity.blocksWorking).toBe(false)
    expect(verdict.timelineIntegrity.outOfOrderGlobalSeq).toBe(1)
  })

  test("dropped corrupt line after a success blocks working in summary", async () => {
    await withRoot(async (root) => {
      await appendBugEvent({ site: "duckai", operation: "chat",
        stage: "chat-turn", outcome: "succeeded",
        counts: { dispatchCount: 1 } }, { root })
      const paths = bugMonitorPaths({ root })
      await appendFile(paths.events, '{"planted":true}\n')
      const summary = await bugMonitorSummary({ root })
      expect(summary.integrity.droppedLines).toBe(1)
      expect(summary.verdicts.duckai.state).toBe("blocked-other")
      expect(summary.verdicts.duckai.nextStep)
        .toBe("send-bug-monitor-file")
      expect(summary.verdicts.duckai.timelineIntegrity)
        .toMatchObject({ corrupt: true, blocksWorking: true,
          droppedLinesAfterSuccess: 1,
          innerStage: "bug-monitor-timeline" })
    })
  })

  test("dropped corrupt line before a later success stays working", async () => {
    await withRoot(async (root) => {
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true })
      const good = JSON.stringify(success(1))
      await writeFile(paths.events, `{"planted":true}\n${good}\n`,
        { mode: 0o600 })
      const summary = await bugMonitorSummary({ root })
      expect(summary.integrity.droppedLines).toBe(1)
      expect(summary.verdicts.duckai.state).toBe("working")
      expect(summary.verdicts.duckai.timelineIntegrity)
        .toMatchObject({ corrupt: true, blocksWorking: false,
          droppedLinesAfterSuccess: 0 })
    })
  })

  test("missing-seq hole that may follow the success blocks working", async () => {
    await withRoot(async (root) => {
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true })
      const lines = [success(1), success(3, "arena")]
        .map((event) => JSON.stringify(event))
      await writeFile(paths.events, `${lines.join("\n")}\n`,
        { mode: 0o600 })
      const summary = await bugMonitorSummary({ root })
      expect(summary.integrity.missingGlobalSeq).toBe(1)
      expect(summary.verdicts.duckai.state).toBe("blocked-other")
      expect(summary.verdicts.duckai.timelineIntegrity)
        .toMatchObject({ corrupt: true, blocksWorking: true,
          missingGlobalSeq: 1 })
      // Arena's success is the last retained seq: the hole precedes
      // it and is superseded, so arena still verdicts working.
      expect(summary.verdicts.arena.state).toBe("working")
      expect(summary.verdicts.arena.timelineIntegrity.blocksWorking)
        .toBe(false)
    })
  })
})
