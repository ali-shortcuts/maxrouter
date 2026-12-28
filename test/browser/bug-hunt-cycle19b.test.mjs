// Bug-hunt cycle 19, fixer lane B regressions:
// - Z4: queue/deadline innerStage was lost in the bug monitor
//   (producers stamp browserStage or only the code; classification
//   dropped the stage) and BROWSER_SESSION_CAPACITY was unstamped
//   and misclassified conversation-busy/wait, hiding that a full
//   safety guard never evicts unresolved turns and needs a host
//   restart. The monitor now derives/preserves the exact stage
//   through classification, dedupe and verdict, and capacity
//   names its exact cause/next step by inner stage.
// - DSH mirror residual (cycle 18 Y6): bridge.ts stripped
//   capability suffixes exact-case, so Title-Case variants hid
//   Auto / -max / router labels from tool-claim eligibility and
//   display-name projection. The mirror is now case-insensitive
//   exactly like stripCapabilitySuffix in model-identity.mjs.
// Fixture evidence only; no live site/browser claim. bridge.ts
// imports are type-only, so it loads without @deepseek-ai pkgs.
import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugRecord, BUG_CAUSES, BUG_NEXT_ACTIONS, bugMonitorPath,
  classifyBugCode, classifyBugError, sanitizeBugEvent,
  sanitizedBugRecord, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { queueTimeoutError } from "../../src/browser/turn-deadline.mjs"
import { formatCliError, nextStepForCode }
  from "../../src/browser/cli-errors.mjs"
import { modelInfosFromCatalog, toolUseDecision }
  from "../../integrations/deepseek-harness/bridge.ts"
import { classifyModelLabel }
  from "../../src/browser/model-identity.mjs"

const chatEvent = (error) => sanitizeBugEvent({
  site: "arena", operation: "chat", stage: "chat-turn", error })

describe("Z4 queue/deadline innerStage survives the monitor", () => {
  test("queue timeout: classification, event and verdict keep queue-deadline", () => {
    // Real producer shape: browserStage only, no innerStage stamp.
    const error = queueTimeoutError("window-gate", 5_000)
    expect(error.innerStage).toBeUndefined()
    expect(classifyBugError(error)).toMatchObject({
      class: "transient", code: "BROWSER_QUEUE_TIMEOUT",
      retrySafety: "manual", innerStage: "queue-deadline" })
    const event = chatEvent(error)
    expect(event.detail.innerStage).toBe("queue-deadline")
    expect(event.detail.cause).toBe("timeout")
    expect(event.detail.nextAction).toBe("wait-then-retry-manually")
    expect(event.detail.evidence.complete).toBe(true)
    const verdict = siteVerdictOf([event], "arena")
    expect(verdict.lastFailure.innerStage).toBe("queue-deadline")
    expect(verdict.nextStep).toBe("wait-then-retry-manually")
  })

  test("host-turn deadline derives turn-deadline; dispatch truth kept", () => {
    const undispatched = Object.assign(
      new Error("BROWSER_HOST_TURN_TIMEOUT: budget"),
      { browserStage: "queued", notDispatched: true })
    expect(classifyBugError(undispatched)).toMatchObject({
      retrySafety: "manual", innerStage: "turn-deadline" })
    const event = chatEvent(undispatched)
    expect(event.detail.innerStage).toBe("turn-deadline")
    expect(event.detail.nextAction).toBe("wait-then-retry-manually")
    // Unknown dispatch: stage still exact, never a resend step.
    const unknown = new Error("BROWSER_HOST_TURN_TIMEOUT: budget")
    const unknownEvent = chatEvent(unknown)
    expect(unknownEvent.detail.innerStage).toBe("turn-deadline")
    expect(unknownEvent.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(classifyBugError(unknown).retrySafety).toBe("unknown")
  })

  test("explicit stamp wins over code derivation; dedupe separates stages", async () => {
    const stamped = Object.assign(new Error("BROWSER_QUEUE_TIMEOUT"),
      { innerStage: "op-deadline", notDispatched: true })
    expect(chatEvent(stamped).detail.innerStage).toBe("op-deadline")
    const record = { step: "chat-dispatch", outcome: "timeout",
      code: "BROWSER_QUEUE_TIMEOUT", dispatchCount: 0 }
    // Stage-record path derives the same stage and fingerprint.
    expect(sanitizedBugRecord("arena", record).detail.innerStage)
      .toBe("queue-deadline")
    expect(sanitizedBugRecord("arena", record).detail.fingerprint)
      .not.toBe(sanitizedBugRecord("arena",
        { ...record, innerStage: "op-deadline" }).detail.fingerprint)
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "bug-hunt-cycle19b-")))
    try {
      await appendBugRecord("arena", record, { root })
      const second = await appendBugRecord("arena",
        { ...record, innerStage: "op-deadline" }, { root })
      expect(second.event.detail.repeatCount ?? 1).toBe(1)
      const repeat = await appendBugRecord("arena", record, { root })
      expect(repeat.event.detail.repeatCount).toBe(2)
      const text = await readFile(bugMonitorPath("arena", { root }), "utf8")
      const events = text.trim().split("\n").map((line) => JSON.parse(line))
      expect(events).toHaveLength(2)
      expect(events.map((event) => event.detail.innerStage).sort())
        .toEqual(["op-deadline", "queue-deadline"])
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("Z4 SESSION_CAPACITY exact cause and next step", () => {
  test("unstamped capacity is session-capacity/restart, never busy/wait", () => {
    const error = new Error("BROWSER_SESSION_CAPACITY")
    expect(classifyBugError(error)).toMatchObject({
      class: "transient", code: "BROWSER_SESSION_CAPACITY",
      retrySafety: "manual" })
    expect(classifyBugError(error).innerStage).toBeUndefined()
    expect(classifyBugCode("BROWSER_SESSION_CAPACITY").errorClass)
      .toBe("transient")
    const event = chatEvent(error)
    expect(event.detail.cause).toBe("session-capacity")
    expect(event.detail.nextAction).toBe("restart-host-then-retry")
    expect(BUG_CAUSES).toContain(event.detail.cause)
    expect(BUG_NEXT_ACTIONS).toContain(event.detail.nextAction)
    // No invented stage: evidence honestly names it missing.
    expect(event.detail.innerStage).toBeUndefined()
    expect(event.detail.evidence.missing).toContain("inner-stage")
    const verdict = siteVerdictOf([event], "arena")
    expect(verdict.state).toBe("blocked-conversation")
    expect(verdict.nextStep).toBe("restart-host-then-retry")
    expect(verdict.lastFailure.cause).toBe("session-capacity")
  })

  test("stamped queue-capacity keeps busy/wait with exact stage", () => {
    const error = Object.assign(new Error("BROWSER_SESSION_CAPACITY"),
      { innerStage: "queue-capacity", notDispatched: true })
    const event = chatEvent(error)
    expect(event.detail.cause).toBe("conversation-busy")
    expect(event.detail.nextAction).toBe("wait-for-current-operation")
    expect(event.detail.innerStage).toBe("queue-capacity")
    expect(event.detail.evidence.complete).toBe(true)
    expect(siteVerdictOf([event], "arena").lastFailure.innerStage)
      .toBe("queue-capacity")
  })

  test("cli-errors names stage and exact next step", () => {
    expect(nextStepForCode("BROWSER_SESSION_CAPACITY"))
      .toContain("restart the host/plugin")
    expect(nextStepForCode("BROWSER_QUEUE_TIMEOUT"))
      .toContain("removed before dispatch")
    const queue = formatCliError(queueTimeoutError("window-gate", 5_000),
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic: "failed" })
    expect(queue).toContain("Inner stage: window-gate")
    expect(queue).toContain("Next:")
    const bare = formatCliError(new Error("BROWSER_QUEUE_TIMEOUT"),
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic: "failed" })
    expect(bare).toContain("Inner stage: queue-deadline")
    const capacity = formatCliError(new Error("BROWSER_SESSION_CAPACITY"),
      { fallbackCode: "BROWSER_OPERATION_FAILED", generic: "failed" })
    expect(capacity).toContain("restart the host/plugin")
  })
})

describe("DSH capability-suffix mirror is case-insensitive (Y6 residual)", () => {
  const NOW = 1_800_000_000_000
  const flagsAt = (level) => ({
    level, listed: level >= 0, selectable: level >= 1,
    answers: level >= 2, continues: level >= 3,
    toolMarker: level >= 4, codingLoop: level >= 5,
    toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
    repairAssisted: false, expiresAt: NOW + 3_600_000 })
  const arenaEntry = (name, value = "opaque-value") => ({
    id: `ui2-${"a".repeat(32)}`, name,
    modelTestFlags: flagsAt(4),
    identity: { site: "arena", mode: "Chat", modality: "Text",
      provider: null, value, kind: "named" } })

  test("Title-Case suffix cannot hide Auto / -max / router from tool gate", () => {
    for (const name of ["Auto · Untested", "Auto (UNTESTED)",
        "Kimi Max (UNTESTED)", "Kimi Max · Tools Untested (Owner Enabled)",
        "GPT-5 Router · Untested", "GPT-5 Router (Untested)",
        "Auto · Untested · Tool Marker Proven (L4)"]) {
      // Same semantics as the one classifier in model-identity.
      expect(classifyModelLabel({ name, site: "arena" }).kind, name)
        .toBe("router")
      const entry = arenaEntry(name)
      expect(toolUseDecision([entry], entry.id, NOW, "arena").allowed, name)
        .toBe(false)
    }
  })

  test("display name strips Title-Case suffix, keeps named model exact", () => {
    const infos = modelInfosFromCatalog("maxrouter-arena",
      [arenaEntry("GPT-5 Mini · Untested")], NOW)
    expect(infos).toHaveLength(1)
    expect(infos[0].name).toBe("GPT-5 Mini")
    const named = arenaEntry("GPT-5 Mini · Untested")
    expect(toolUseDecision([named], named.id, NOW, "arena").allowed)
      .toBe(true)
    // Bare Title-Case suffix as the whole name is unnamed, unlisted.
    expect(modelInfosFromCatalog("maxrouter-arena",
      [arenaEntry("· Untested")], NOW)).toEqual([])
  })

  test("router suffix forms match model-identity (digit/acronym)", () => {
    for (const name of ["GPTRouter", "FooRouter2", "MaxRouter2"]) {
      expect(classifyModelLabel({ name, site: "arena" }).kind, name)
        .toBe("router")
      const entry = arenaEntry(name)
      expect(toolUseDecision([entry], entry.id, NOW, "arena").allowed, name)
        .toBe(false)
    }
  })
})
