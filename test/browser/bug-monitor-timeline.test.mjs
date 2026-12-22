import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugEvent, appendBugRecord, bugMonitorPaths, bugMonitorSummary,
  readBugEvents, recordBugOperation, sanitizeBugEvent, siteBugMonitorSummary
} from "../../src/browser/bug-monitor.mjs"

const SECRET = "SECRET_COOKIE_TOKEN_PROMPT_REPLY_person@example.com"
async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bugs-timeline-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("one canonical timeline: global order across sites, per-site filtered view", async () => {
  await withRoot(async (root) => {
    await appendBugRecord("arena", { step: "browser-launch", outcome: "succeeded", durationMs: 812 }, { root })
    await appendBugRecord("arena", { step: "verification-seen", outcome: "blocked",
      code: "BROWSER_ACCESS_DENIED", gate: "arena-cloudflare", dispatchCount: 0 }, { root })
    await appendBugRecord("duckai", { step: "model-discovery", outcome: "succeeded",
      counts: { models: 6 }, durationMs: 1200 }, { root })
    await appendBugRecord("duckai", { step: "cookie-validate", outcome: "failed",
      code: "COOKIE_DOMAIN_NOT_ALLOWED", counts: { cookieRows: 3 } }, { root })

    const { events } = await readBugEvents({ root })
    expect(events.map((e) => e.detail.globalSeq)).toEqual([1, 2, 3, 4])
    expect(events.map((e) => e.site)).toEqual(["arena", "arena", "duckai", "duckai"])
    // ms timing + duration + cause + next action on every particle.
    for (const event of events) {
      expect(event.timestamp).toMatch(/\.\d{3}Z$/)
      expect(typeof event.durationMs).toBe("number")
      expect(event.detail.cause).toBeTruthy()
      expect(event.detail.nextAction).toBeTruthy()
    }
    expect(events[1].detail.cause).toBe("human-verification")
    expect(events[1].detail.nextAction).toBe("solve-verification-in-site-tab")
    expect(events[3].detail.cause).toBe("cookie-rejected")
    expect(events[3].detail.nextAction).toBe("paste-own-site-cookie")
    expect(events[3].counts.cookieRows).toBe(3)

    const arenaOnly = await readBugEvents({ root, site: "arena" })
    expect(arenaOnly.events.map((e) => e.detail.globalSeq)).toEqual([1, 2])

    const summary = await bugMonitorSummary({ root })
    expect(summary.seqRange).toEqual({ first: 1, last: 4 })
    expect(summary.bySiteDetail.arena.events).toBe(2)
    expect(summary.bySiteDetail.arena.failures).toBe(1)
    expect(summary.bySiteDetail.arena.lastCause).toBe("human-verification")
    expect(summary.bySiteDetail.duckai.byStage["model-discovery"]).toBe(1)
    expect(summary.byCause["cookie-rejected"]).toBe(1)
    const view = siteBugMonitorSummary(summary, "duckai")
    expect(view.lastCause).toBe("cookie-rejected")
    expect(view.detail.events).toBe(2)
    // No per-site files: only the canonical pair exists.
    const text = await readFile(bugMonitorPaths({ root }).events, "utf8")
    expect(text.trim().split("\n")).toHaveLength(4)
    expect(text).not.toContain(SECRET)
  })
})

test("operation particles: started + terminal share one flowKey", async () => {
  const events = []
  const record = async (event) => { events.push(sanitizeBugEvent(event)) }
  await recordBugOperation(record,
    { site: "gemma", operation: "discovery", stage: "catalogue" },
    async () => ({ models: 10 }),
    { resultCounts: (r) => ({ models: r.models }) })
  expect(events.map((e) => e.outcome)).toEqual(["started", "succeeded"])
  expect(events[0].detail.flowKey).toMatch(/^[0-9a-f]{16}$/)
  expect(events[1].detail.flowKey).toBe(events[0].detail.flowKey)
  expect(events[1].detail.cause).toBe("none")

  events.length = 0
  const failure = new Error(`BROWSER_TURN_UNCERTAIN: ${SECRET}`)
  await expect(recordBugOperation(record,
    { site: "duckai", operation: "chat", stage: "chat-turn" },
    async () => { throw failure })).rejects.toBe(failure)
  expect(events.map((e) => e.outcome)).toEqual(["started", "uncertain"])
  expect(events[1].detail.cause).toBe("uncertain-dispatch")
  expect(events[1].detail.nextAction).toBe("do-not-resend-check-site-tab")
  expect(JSON.stringify(events)).not.toContain(SECRET)
})

test("legacy pre-particle lines are upgraded, planted lines still dropped", async () => {
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    await mkdir(join(root, "diagnostics"), { recursive: true })
    const current = sanitizeBugEvent({ site: "arena", operation: "connect",
      stage: "connect-confirm", outcome: "blocked",
      error: new Error("BROWSER_ACCESS_DENIED") })
    const legacy = { ...current, detail: { ...current.detail } }
    delete legacy.detail.globalSeq
    delete legacy.detail.flowKey
    delete legacy.detail.cause
    delete legacy.detail.nextAction
    await writeFile(paths.events,
      `${JSON.stringify(legacy)}\n{"site":"arena","prompt":"${SECRET}"}\n`)
    const { events, droppedLines } = await readBugEvents({ root })
    expect(events).toHaveLength(1)
    expect(events[0].detail.cause).toBe("access-denied")
    expect(droppedLines).toBe(1)
    // Next append continues global order after the upgraded line.
    const appended = await appendBugEvent({ site: "gemma", operation: "chat",
      stage: "completion", outcome: "succeeded" }, { root })
    expect(appended.event.detail.globalSeq).toBe(1)
  })
})

test("cause/next-action derivation covers the particle failure families", () => {
  const cases = [
    ["BROWSER_LOGIN_REQUIRED", "login-required", "sign-in-manually-in-site-tab"],
    ["BROWSER_RATE_LIMITED", "rate-limit", "wait-then-retry-manually"],
    ["BROWSER_MAPPING_REQUIRED", "mapping-missing", "update-site-mapping"],
    ["BROWSER_MODEL_UNAVAILABLE", "model-unavailable", "choose-another-model"],
    ["BROWSER_LAUNCH_FAILED", "launch-failed", "install-or-configure-browser"],
    ["COOKIE_IMPORT_INVALID", "cookie-rejected", "paste-own-site-cookie"]
  ]
  for (const [code, cause, nextAction] of cases) {
    const event = sanitizeBugEvent({ site: "arena", operation: "connect",
      stage: "connect-confirm", outcome: "failed", error: new Error(code) })
    expect(event.detail.cause).toBe(cause)
    expect(event.detail.nextAction).toBe(nextAction)
  }
})
