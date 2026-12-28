// Bug hunt cycle 54 regression (monitor, H53-1): the dispatch
// merge read only the error's own dispatched/dispatchState stamps,
// so hard/uncertain evidence in any other spelling or bag --
// detail.dispatchedState, retry state spellings, a counts bag, a
// contradictory second state spelling, source-level stamps -- was
// laundered by a stale dispatched:false into not-dispatched plus
// wait-then-retry-manually guidance (a duplicate-send invitation).
// Every bag/spelling now merges most-severe-wins in sanitize, the
// operation terminal, both adapters and read-back; proven
// not-dispatched alone keeps retry guidance.
// Fixture evidence only, no website traffic.
import { describe, test, expect } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sanitizeBugEvent, sanitizeTurnEvent, sanitizedBugRecord,
  recordBugOperation, classifyBugError, bugMonitorPaths,
  readBugEvents, siteVerdictOf }
  from "../../src/browser/bug-monitor.mjs"

const err = (stamps = {}) =>
  Object.assign(new Error("BROWSER_RATE_LIMITED"),
    { innerStage: "guest-quota-gate" }, stamps)
const chat = (extra = {}) => sanitizeBugEvent({ site: "arena",
  operation: "chat", stage: "chat-turn", outcome: "failed",
  error: err(), retry: { dispatched: false }, ...extra })

const expectDispatched = (event, label) => {
  expect(event.retry.dispatched, label).toBe(true)
  expect(event.retry.safety, label).toBe("unsafe")
  expect(event.detail.dispatchedState, label).toBe("dispatched")
  expect(event.detail.nextAction, label)
    .toBe("do-not-resend-check-site-tab")
  expect(event.detail.innerStage, label).toBe("guest-quota-gate")
}
const expectUnknown = (event, label) => {
  expect(event.retry.dispatched, label).toBeNull()
  expect(event.retry.safety, label).not.toBe("manual")
  expect(event.retry.safety, label).not.toBe("safe")
  expect(event.detail.dispatchedState, label).toBe("unknown")
  expect(event.detail.nextAction, label)
    .toBe("do-not-resend-check-site-tab")
  expect(event.detail.innerStage, label).toBe("guest-quota-gate")
}
const expectProvenNot = (event, label) => {
  expect(event.retry.dispatched, label).toBe(false)
  expect(event.detail.dispatchedState, label).toBe("not-dispatched")
  expect(event.detail.nextAction, label)
    .toBe("wait-then-retry-manually")
}

describe("H53-1 hard dispatch evidence in any bag/spelling wins", () => {
  test("sanitize merge: counts bags, both state spellings, retry/detail/source stamps", () => {
    const cases = [
      ["error counts bag", { error: err({ counts: { dispatchCount: 2 } }) }],
      ["error counts bag beside dispatched:false",
        { error: err({ dispatched: false, counts: { dispatchCount: 1 } }) }],
      ["contradictory second spelling dispatched",
        { error: err({ dispatchState: "not-dispatched",
            dispatchedState: "dispatched" }) }],
      ["detail.dispatchedState dispatched",
        { error: err({ dispatched: false }),
          detail: { dispatchedState: "dispatched" } }],
      ["detail.dispatchState dispatched",
        { detail: { dispatchState: "dispatched" } }],
      ["detail.dispatched true", { detail: { dispatched: true } }],
      ["detail counts bag",
        { detail: { counts: { dispatchCount: 1 } } }],
      ["detail code-only particle with dispatchedState",
        { error: undefined,
          detail: { code: "BROWSER_RATE_LIMITED",
            innerStage: "guest-quota-gate",
            dispatchedState: "dispatched" } }],
      ["retry.dispatchedState dispatched",
        { retry: { dispatched: false, dispatchedState: "dispatched" } }],
      ["retry.dispatchState dispatched",
        { retry: { dispatched: false, dispatchState: "dispatched" } }],
      ["retry.dispatchAttempted beside error dispatched:false",
        { error: err({ dispatched: false }),
          retry: { dispatched: false, dispatchAttempted: true } }],
      ["retry.notDispatched false",
        { retry: { dispatched: false, notDispatched: false } }],
      ["retry counts bag",
        { retry: { dispatched: false, counts: { dispatchCount: 1 } } }],
      ["source dispatched true", { dispatched: true }],
      ["source dispatchState dispatched",
        { dispatchState: "dispatched" }],
      ["source dispatchAttempted beside error dispatched:false",
        { error: err({ dispatched: false }), dispatchAttempted: true }],
      ["source notDispatched false", { notDispatched: false }],
      ["error nested retry dispatched",
        { error: err({ retry: { dispatched: true } }) }],
      ["error nested detail dispatchedState",
        { error: err({ detail: { dispatchedState: "dispatched" } }) }]
    ]
    for (const [label, extra] of cases)
      expectDispatched(chat(extra), label)
    // A counted dispatch found in any bag is persisted canonically.
    expect(chat({ error: err({ counts: { dispatchCount: 2 } }) })
      .counts.dispatchCount).toBe(2)
  })

  test("sanitize merge: uncertain stamps merge to unknown, never retry guidance", () => {
    const cases = [
      ["contradictory second spelling unknown",
        { error: err({ dispatchState: "not-dispatched",
            dispatchedState: "unknown" }) }],
      ["detail.dispatchedState unknown beside dispatched:false",
        { error: err({ dispatched: false }),
          detail: { dispatchedState: "unknown" } }],
      ["detail.dispatchState uncertain",
        { detail: { dispatchState: "uncertain" } }],
      ["detail code-only particle with unknown state",
        { error: undefined,
          detail: { code: "BROWSER_RATE_LIMITED",
            innerStage: "guest-quota-gate",
            dispatchedState: "unknown" } }],
      ["retry.dispatchState unknown",
        { retry: { dispatched: false, dispatchState: "unknown" } }],
      ["retry.dispatchAttempted null beside error dispatched:false",
        { error: err({ dispatched: false }),
          retry: { dispatched: false, dispatchAttempted: null } }],
      ["retry safety unsafe beside dispatched:false",
        { error: err({ dispatched: false }),
          retry: { dispatched: false, safety: "unsafe" } }],
      ["source dispatchedState unknown beside dispatched:false",
        { error: err({ dispatched: false }),
          dispatchedState: "unknown" }],
      ["source dispatchUncertain beside dispatched:false",
        { error: err({ dispatched: false }),
          dispatchUncertain: true }],
      ["source dispatched null beside retry false",
        { dispatched: null }],
      ["error nested retry dispatchState unknown",
        { error: err({ dispatched: false,
            retry: { dispatched: false, dispatchState: "unknown" } }) }]
    ]
    for (const [label, extra] of cases)
      expectUnknown(chat(extra), label)
  })

  test("proven not-dispatched alone keeps retry guidance exactly", () => {
    const cases = [
      ["error dispatched false", { error: err({ dispatched: false }) }],
      ["error notDispatched true", { error: err({ notDispatched: true }) }],
      // Cycle 60 H59-1: dispatchAttempted:true beside
      // notDispatched:true is contradictory, not bounded proof; it
      // merges to unknown/do-not-resend (bug-hunt-cycle60-monitor).
      ["error dispatchState not-dispatched",
        { error: err({ dispatchState: "not-dispatched" }) }],
      ["detail dispatchedState not-dispatched only",
        { detail: { dispatchedState: "not-dispatched" } }],
      ["retry dispatched false only", {}],
      ["counted zero with proven false",
        { error: err({ dispatched: false }),
          counts: { dispatchCount: 0 } }]
    ]
    for (const [label, extra] of cases)
      expectProvenNot(chat(extra), label)
  })

  test("quota classification reads nested uncertain stamps", () => {
    for (const stamps of [
      { quotaGate: "limit", detail: { dispatchedState: "unknown" } },
      { quotaGate: "limit", retry: { dispatchState: "unknown" } },
      { quotaGate: "limit", counts: { dispatchCount: 0 },
        dispatchedState: "uncertain" }]) {
      const classified = classifyBugError(err(stamps))
      expect(classified.class, JSON.stringify(stamps))
        .toBe("uncertain")
      expect(classified.retrySafety).toBe("unsafe")
    }
    // Proven post-submit quota refusal keeps its exact class.
    expect(classifyBugError(err({ quotaGate: "limit",
      dispatched: true })).class).toBe("rate-limit")
  })
})

describe("H53-1 terminal and adapter merges read every spelling", () => {
  test("recordBugOperation failure: base detail stamp and error counts bag win", async () => {
    for (const [label, base, failure] of [
      ["base detail dispatchedState",
        { site: "arena", operation: "chat", stage: "chat-turn",
          retry: { dispatched: false },
          detail: { dispatchedState: "dispatched" } },
        err({ dispatched: false })],
      ["error counts bag",
        { site: "arena", operation: "chat", stage: "chat-turn",
          retry: { dispatched: false } },
        err({ counts: { dispatchCount: 1 } })],
      ["base retry dispatchState unknown",
        { site: "arena", operation: "chat", stage: "chat-turn",
          retry: { dispatched: false, dispatchState: "unknown" } },
        err({ dispatched: false })]]) {
      const events = []
      await expect(recordBugOperation(
        async (event) => events.push(sanitizeBugEvent(event)),
        base, async () => { throw failure })).rejects.toBe(failure)
      const terminal = events.at(-1)
      if (label.includes("unknown")) expectUnknown(terminal, label)
      else expectDispatched(terminal, label)
    }
  })

  test("recordBugOperation success: hard stamp beats counted zero and stale false", async () => {
    const events = []
    const result = await recordBugOperation(
      async (event) => events.push(sanitizeBugEvent(event)),
      { site: "arena", operation: "chat", stage: "chat-turn",
        retry: { dispatched: false },
        detail: { dispatchedState: "dispatched" },
        counts: { dispatchCount: 0 } },
      async () => "answer")
    expect(result).toBe("answer")
    expect(events.at(-1).outcome).toBe("succeeded")
    expect(events.at(-1).retry.dispatched).toBe(true)
    expect(events.at(-1).counts.dispatchCount).toBe(0)
  })

  test("stage-record and turn adapters keep every spelling", () => {
    const record = (extra) => sanitizedBugRecord("arena",
      { step: "chat-turn", outcome: "failed",
        code: "BROWSER_RATE_LIMITED", dispatched: false,
        innerStage: "guest-quota-gate", ...extra })
    expectDispatched(record({ dispatchState: "dispatched" }),
      "record dispatchState")
    expectUnknown(record({ dispatchedState: "unknown" }),
      "record dispatchedState unknown")
    expectDispatched(record({ detail: { dispatchedState: "dispatched" } }),
      "record detail dispatchedState")
    expectUnknown(record({ retry: { dispatchState: "unknown" } }),
      "record retry dispatchState unknown")
    expectProvenNot(record({}), "record proven false")

    const turn = (extra) => sanitizeTurnEvent({ site: "arena",
      step: "turn-error", outcome: "error",
      errorClass: "BROWSER_RATE_LIMITED", dispatched: false,
      innerStage: "guest-quota-gate", ...extra })
    expectDispatched(turn({ dispatchState: "dispatched" }),
      "turn dispatchState")
    expectUnknown(turn({ detail: { dispatchedState: "unknown" } }),
      "turn detail dispatchedState unknown")
    expectDispatched(turn({ counts: { dispatchCount: 1 } }),
      "turn counts bag")
    expectProvenNot(turn({}), "turn proven false")
  })

  test("read-back upgrades a laundered line; verdict reads dispatched", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c54-"))
    try {
      const paths = bugMonitorPaths({ root })
      await mkdir(join(root, "diagnostics"), { recursive: true })
      const genuine = chat({ detail: { dispatchedState: "dispatched" } })
      // Legacy laundered shape: hard detail stamp beside a stale
      // retry false, manual safety and retry guidance.
      const laundered = { ...genuine,
        retry: { ...genuine.retry, dispatched: false,
          safety: "manual" },
        detail: { ...genuine.detail, cause: "rate-limit",
          rootCause: "rate-limit",
          nextAction: "wait-then-retry-manually" } }
      await writeFile(paths.events, `${JSON.stringify(laundered)}\n`)
      const { events, droppedLines } = await readBugEvents({ root })
      expect(droppedLines).toBe(0)
      expect(events).toHaveLength(1)
      expectDispatched(events[0], "read-back laundered line")
      const verdict = siteVerdictOf(events, "arena")
      expect(verdict.lastFailure.dispatchedState).toBe("dispatched")
      expect(verdict.lastFailure.nextAction)
        .toBe("do-not-resend-check-site-tab")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
