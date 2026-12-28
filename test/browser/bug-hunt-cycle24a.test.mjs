// Bug hunt cycle 24, fixer A regressions (cycle 23 hunter H23-1..3):
// H23-1 bundle --out could overwrite checkpoint/profile files (and
// any existing non-bundle file): targets inside the MaxRouter
// root/profile/checkpoint/config trees and existing non-bundle
// files are refused untouched with code/innerStage/next step; a
// fresh path and a previous bundle file still write.
// H23-2 identity-drift with unknown dispatch advised manual
// reselect (resend guidance): only proven not-dispatched chat
// turns (or non-chat operations) get reselect; unknown/true
// dispatch gets do-not-resend/check-the-tab and non-manual safety.
// H23-3 a stale dispatched:false masked a real dispatchCount:
// counted dispatch wins in sanitize/record/verdict/summary and on
// timeline readback, never not-dispatched.
import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { writeBugBundle } from "../../src/browser/bug-bundle.mjs"
import {
  appendBugEvent, bugMonitorPaths, bugMonitorSummary,
  readBugEvents, recordBugOperation, sanitizeBugEvent,
  sanitizedBugRecord, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"

const fakeDoctor = async () => ({ ok: true, checks: [], sites: [] })
async function withBase(fn) {
  const base = await mkdtemp(join(tmpdir(), "mr-cycle24a-"))
  try { return await fn(base) }
  finally { await rm(base, { recursive: true, force: true }) }
}
const chatEvent = (code, extra = {}) => sanitizeBugEvent({
  site: "arena", operation: "chat", stage: "chat-turn",
  outcome: "failed", error: new Error(code), ...extra })

describe("H23-1 bundle --out never overwrites root/profile/checkpoint or non-bundle files", () => {
  test("protected trees and existing non-bundle files refused untouched; fresh and previous bundle write", async () => {
    await withBase(async (base) => {
      const root = join(base, "maxrouter", "browser")
      const checkpointDir = join(root, "checkpoints", "arena")
      const profileDir = join(root, "arena",
        "11111111-1111-4111-8111-111111111111", "Default")
      await mkdir(checkpointDir, { recursive: true })
      await mkdir(profileDir, { recursive: true })
      const checkpoint = join(checkpointDir, "abc.json")
      const profileFile = join(profileDir, "Preferences")
      const other = join(base, "notes.txt")
      await writeFile(checkpoint, "CHECKPOINT-SENTINEL")
      await writeFile(profileFile, "PROFILE-SENTINEL")
      await writeFile(other, "OTHER-SENTINEL")
      const refused = [
        [checkpoint, /checkpoint directory/],
        [join(checkpointDir, "fresh.json"), /checkpoint directory/],
        [profileFile, /browser profile directory \(arena\)/],
        [join(profileDir, "fresh.json"), /browser profile directory/],
        [join(root, "fresh.json"), /browser profile root/],
        [join(base, "maxrouter", "fresh.json"), /MaxRouter root directory/],
        [other, /not a genuine previous bug bundle/]
      ]
      for (const [out, label] of refused) {
        const error = await writeBugBundle(
          { root, doctor: fakeDoctor, out })
          .then(() => null, (caught) => caught)
        expect(error?.message, out)
          .toMatch(/BROWSER_BUG_MONITOR_TARGET_REFUSED/)
        expect(error?.message, out).toMatch(label)
        expect(error?.message, out).toMatch(/innerStage=bundle-out-/)
        expect(error?.message, out).toMatch(/Next step: choose a fresh --out/)
      }
      expect(await readFile(checkpoint, "utf8"))
        .toBe("CHECKPOINT-SENTINEL")
      expect(await readFile(profileFile, "utf8"))
        .toBe("PROFILE-SENTINEL")
      expect(await readFile(other, "utf8")).toBe("OTHER-SENTINEL")
      // A symlinked parent into the checkpoint tree is refused too.
      if (process.platform !== "win32") {
        const link = join(base, "checkpoint-link")
        await symlink(checkpointDir, link)
        await expect(writeBugBundle({ root, doctor: fakeDoctor,
          out: join(link, "fresh.json") }))
          .rejects.toThrow(/checkpoint directory/)
      }
      // Legit targets still write: fresh outside, a previous bundle
      // rewritten, and a fresh name in the bug-monitor folder.
      const chosen = join(base, "chosen-bundle.json")
      await writeBugBundle({ root, doctor: fakeDoctor, out: chosen })
      await writeBugBundle({ root, doctor: fakeDoctor, out: chosen })
      expect(JSON.parse(await readFile(chosen, "utf8")).schema)
        .toBe("maxrouter-bug-bundle-v1")
      const monitorDir = join(base, "maxrouter", "bug-monitor")
      await mkdir(monitorDir, { recursive: true })
      const inMonitor = join(monitorDir, "chosen-bundle.json")
      await writeBugBundle({ root, doctor: fakeDoctor, out: inMonitor })
      expect(JSON.parse(await readFile(inMonitor, "utf8")).schema)
        .toBe("maxrouter-bug-bundle-v1")
    })
  })
})

describe("H23-2 identity drift guidance follows dispatch truth", () => {
  test("unknown/true dispatch: do-not-resend; proven false or discovery: reselect", () => {
    const unknown = chatEvent("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(unknown.retry.dispatched).toBeNull()
    expect(unknown.retry.safety).toBe("unknown")
    expect(unknown.detail.cause).toBe("identity-drift")
    expect(unknown.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    const dispatched = chatEvent("BROWSER_ARENA_IDENTITY_DRIFT",
      { retry: { dispatched: true } })
    expect(dispatched.retry.safety).toBe("unsafe")
    expect(dispatched.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    const proven = chatEvent("BROWSER_ARENA_IDENTITY_DRIFT",
      { retry: { dispatched: false } })
    expect(proven.retry.safety).toBe("manual")
    expect(proven.detail.nextAction).toBe("reselect-model-manually")
    const discovery = sanitizeBugEvent({ site: "arena",
      operation: "discovery", stage: "model-discovery",
      outcome: "failed",
      error: new Error("BROWSER_ARENA_IDENTITY_DRIFT") })
    expect(discovery.detail.nextAction).toBe("reselect-model-manually")
    const unprovenUnknown = chatEvent("BROWSER_ARENA_IDENTITY_UNPROVEN")
    expect(unprovenUnknown.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    const unprovenProven = chatEvent("BROWSER_ARENA_IDENTITY_UNPROVEN",
      { retry: { dispatched: false } })
    expect(unprovenProven.detail.nextAction)
      .toBe("reselect-model-manually")
  })
})

describe("H23-3 counted dispatch wins over stale dispatched:false", () => {
  test("sanitize, stage record, verdict and summary state dispatched", async () => {
    const stale = chatEvent("BROWSER_SITE_ERROR",
      { retry: { dispatched: false }, counts: { dispatchCount: 2 } })
    expect(stale.retry.dispatched).toBe(true)
    expect(stale.retry.safety).toBe("unsafe")
    expect(stale.detail.dispatchedState).toBe("dispatched")
    expect(stale.detail.nextAction).toBe("do-not-resend-check-site-tab")
    const notDispatched = sanitizeBugEvent({ site: "arena",
      operation: "chat", stage: "chat-turn", outcome: "failed",
      error: Object.assign(new Error("BROWSER_SITE_ERROR"),
        { notDispatched: true, dispatchCount: 1 }) })
    expect(notDispatched.retry.dispatched).toBe(true)
    const record = sanitizedBugRecord("arena",
      { step: "chat-dispatch", outcome: "failed",
        code: "BROWSER_ARENA_IDENTITY_DRIFT",
        dispatched: false, dispatchCount: 1 })
    expect(record.retry.dispatched).toBe(true)
    expect(record.detail.dispatchedState).toBe("dispatched")
    expect(record.detail.nextAction).toBe("do-not-resend-check-site-tab")
    // Even a raw merged event carrying the stale stamp verdicts
    // dispatched, never not-dispatched.
    const merged = { ...stale,
      retry: { ...stale.retry, dispatched: false },
      detail: { ...stale.detail, dispatchedState: "not-dispatched" } }
    expect(siteVerdictOf([merged], "arena")
      .lastFailure.dispatchedState).toBe("dispatched")
    await withBase(async (base) => {
      const root = join(base, "store")
      await appendBugEvent({ site: "arena", operation: "chat",
        stage: "chat-turn", outcome: "failed",
        error: new Error("BROWSER_SITE_ERROR"),
        retry: { dispatched: false }, counts: { dispatchCount: 3 } },
        { root })
      const summary = await bugMonitorSummary({ root })
      expect(summary.latestBySite.arena.dispatched).toBe(true)
      expect(summary.verdicts.arena.lastFailure.dispatchedState)
        .toBe("dispatched")
    })
  })

  test("recordBugOperation terminal merge and timeline readback upgrade", async () => {
    const events = []
    const record = async (event) => { events.push(sanitizeBugEvent(event)) }
    await recordBugOperation(record,
      { site: "arena", operation: "chat", stage: "chat-turn",
        retry: { dispatched: false } },
      async () => ({}),
      { resultCounts: () => ({ dispatchCount: 2 }) })
    expect(events.at(-1).retry.dispatched).toBe(true)
    events.length = 0
    const failure = Object.assign(new Error("BROWSER_SITE_ERROR"),
      { dispatchCount: 1 })
    await expect(recordBugOperation(record,
      { site: "arena", operation: "chat", stage: "chat-turn",
        retry: { dispatched: false } },
      async () => { throw failure })).rejects.toBe(failure)
    expect(events.at(-1).retry.dispatched).toBe(true)
    expect(events.at(-1).detail.dispatchedState).toBe("dispatched")
    // A genuine pre-fix timeline line (stale false + real count)
    // upgrades on read instead of dropping as corrupt.
    await withBase(async (base) => {
      const root = join(base, "store")
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true })
      const current = chatEvent("BROWSER_SITE_ERROR",
        { counts: { dispatchCount: 2 } })
      const staleLine = { ...current,
        retry: { ...current.retry, dispatched: false, safety: "manual" },
        detail: { ...current.detail,
          dispatchedState: "not-dispatched",
          cause: "site-error", nextAction: "wait-then-retry-manually" } }
      await writeFile(paths.events, `${JSON.stringify(staleLine)}\n`)
      const read = await readBugEvents({ root })
      expect(read.droppedLines).toBe(0)
      expect(read.events).toHaveLength(1)
      expect(read.events[0].retry.dispatched).toBe(true)
      expect(read.events[0].detail.dispatchedState).toBe("dispatched")
      expect(read.events[0].detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    })
  })
})
