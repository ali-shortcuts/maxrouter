import { test, expect } from "bun:test"
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugEvent, appendBugRecord, bugMonitorPath, bugMonitorSummary,
  recordBugEvent, recordBugOperation, sanitizedBugRecord
} from "../../src/browser/bug-monitor.mjs"

// Bug hunt cycle 5, findings N1 + N3 (bug monitor):
// N1: "blocked" was missing from the terminal set that closes a
// started operation, so every login/quota/human stop read as
// startedWithoutTerminal and doctor integrity went falsely WARN.
// N3: the dedupe fingerprint and merge predicate omitted quotaGate,
// guestQuotaGate, dispatched and modelId, so distinct failures
// merged into one entry and hid the exact why/where.
async function tempRoot() {
  return realpath(await mkdtemp(join(tmpdir(), "bug-hunt-cycle5-monitor-")))
}
async function readEvents(root) {
  const text = await readFile(bugMonitorPath("duckai", { root }), "utf8")
  return text.trim() ? text.trim().split("\n").map((line) => JSON.parse(line)) : []
}

test("N1: a blocked operation closes its start; a real hang still counts", async () => {
  const root = await tempRoot()
  try {
    await expect(recordBugOperation(
      (event) => recordBugEvent(event, { root }),
      { site: "duckai", operation: "chat", stage: "chat-turn" },
      async () => { throw new Error("BROWSER_LOGIN_REQUIRED") }))
      .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    let summary = await bugMonitorSummary({ root })
    expect(summary.byOutcome).toEqual({ started: 1, blocked: 1 })
    expect(summary.integrity.startedWithoutTerminal).toBe(0)
    // Control: a start with no terminal at all is still a hang.
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "started",
      detail: { flowKey: "0123456789abcdef" } }, { root })
    summary = await bugMonitorSummary({ root })
    expect(summary.integrity.startedWithoutTerminal).toBe(1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("N1: blocked closes the innermost nested start only", async () => {
  const root = await tempRoot()
  try {
    const flowKey = "0123456789abcdef"
    for (const outcome of ["started", "started", "blocked"])
      await appendBugEvent({ site: "duckai", operation: "chat",
        stage: "chat-turn", outcome, detail: { flowKey } }, { root })
    let summary = await bugMonitorSummary({ root })
    expect(summary.integrity.startedWithoutTerminal).toBe(1)
    await appendBugEvent({ site: "duckai", operation: "chat",
      stage: "chat-turn", outcome: "blocked", detail: { flowKey } }, { root })
    summary = await bugMonitorSummary({ root })
    expect(summary.integrity.startedWithoutTerminal).toBe(0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

const base = {
  step: "chat-dispatch", outcome: "failed", code: "BROWSER_UI_TIMEOUT",
  authPath: "browser", dispatchCount: 0
}
const fingerprintOf = (record) =>
  sanitizedBugRecord("duckai", record).detail.fingerprint
const modelA = `ui2-${"a".repeat(32)}`
const modelB = `ui2-${"b".repeat(32)}`

test("N3: fingerprint separates quota gate, guest gate, dispatched, model", () => {
  const guest = { ...base, quotaGate: "guest" }
  const limit = { ...base, quotaGate: "limit" }
  expect(fingerprintOf(guest)).not.toBe(fingerprintOf(limit))
  expect(fingerprintOf(guest)).not.toBe(fingerprintOf(base))
  // The guest flag alone names the same stored guest gate as the
  // explicit spelling, so those two dedupe together...
  expect(fingerprintOf({ ...base, guestQuotaGate: true }))
    .toBe(fingerprintOf({ ...base, quotaGate: "guest", guestQuotaGate: true }))
  // ...but a guest gate recorded without the flag is a different
  // stored diagnosis from one recorded with it.
  expect(fingerprintOf({ ...base, guestQuotaGate: true }))
    .not.toBe(fingerprintOf(guest))
  expect(fingerprintOf({ ...base, guestQuotaGate: false }))
    .toBe(fingerprintOf(base))
  const dispatched = { ...base, dispatched: true }
  const undispatched = { ...base, dispatched: false }
  expect(fingerprintOf(dispatched)).not.toBe(fingerprintOf(undispatched))
  expect(fingerprintOf(dispatched)).not.toBe(fingerprintOf(base))
  expect(fingerprintOf({ ...base, modelId: modelA }))
    .not.toBe(fingerprintOf({ ...base, modelId: modelB }))
  expect(fingerprintOf({ ...base, modelId: modelA }))
    .not.toBe(fingerprintOf(base))
  // A route-prefixed id is the same stored model identity as the
  // bare id; an invalid id is dropped, never hashed raw.
  expect(fingerprintOf({ ...base, modelId: `duckai/${modelA}` }))
    .toBe(fingerprintOf({ ...base, modelId: modelA }))
  expect(fingerprintOf({ ...base, modelId: "SECRET-MODEL-12345" }))
    .toBe(fingerprintOf(base))
  expect(JSON.stringify(sanitizedBugRecord("duckai",
    { ...base, modelId: "SECRET-MODEL-12345", quotaGate: "SECRET-GATE" })))
    .not.toContain("SECRET-")
})

test("N3: distinct quota/dispatched/model failures stay separate entries", async () => {
  const root = await tempRoot()
  try {
    const records = [
      { ...base, quotaGate: "guest" },
      { ...base, quotaGate: "limit" },
      { ...base, dispatched: true },
      { ...base, dispatched: false },
      { ...base, modelId: modelA },
      { ...base, modelId: modelB }
    ]
    for (const record of records) {
      const appended = await appendBugRecord("duckai", record, { root })
      expect(appended.event.detail.repeatCount ?? 1).toBe(1)
    }
    let events = await readEvents(root)
    expect(events).toHaveLength(records.length)
    // A true repeat of one of them still dedupes onto that entry.
    const repeat = await appendBugRecord("duckai", records[0], { root })
    expect(repeat.event.detail.repeatCount).toBe(2)
    expect(repeat.event.detail.quotaGate).toBe("guest")
    events = await readEvents(root)
    expect(events).toHaveLength(records.length)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("N3: merge predicate separates direct appends sharing a caller fingerprint", async () => {
  const root = await tempRoot()
  try {
    const fingerprint = "c".repeat(64)
    const direct = (overrides) => appendBugEvent({
      site: "duckai", operation: "chat", stage: "chat-dispatch",
      outcome: "failed", error: new Error("BROWSER_UI_TIMEOUT"),
      detail: { dedupe: true, fingerprint,
        flowKey: "0123456789abcdef" },
      ...overrides
    }, { root })
    const variants = [
      { detail: { dedupe: true, fingerprint, flowKey: "0123456789abcdef",
          quotaGate: "guest" } },
      { detail: { dedupe: true, fingerprint, flowKey: "0123456789abcdef",
          quotaGate: "limit" } },
      { detail: { dedupe: true, fingerprint, flowKey: "0123456789abcdef",
          quotaGate: "guest", guestQuotaGate: true } },
      { retry: { dispatched: true } },
      { retry: { dispatched: false } },
      { model: { id: modelA } },
      { model: { id: modelB } }
    ]
    for (const variant of variants) {
      const appended = await direct(variant)
      expect(appended.event.detail.repeatCount ?? 1).toBe(1)
    }
    let events = await readEvents(root)
    expect(events).toHaveLength(variants.length)
    const repeat = await direct(variants[0])
    expect(repeat.event.detail.repeatCount).toBe(2)
    events = await readEvents(root)
    expect(events).toHaveLength(variants.length)
  } finally { await rm(root, { recursive: true, force: true }) }
})
