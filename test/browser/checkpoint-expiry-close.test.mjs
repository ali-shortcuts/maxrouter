// Audit regressions: an expired reconciliation-bound checkpoint must
// fail closed after a host restart (never be skipped so the exact
// turn can be resent as fresh), a checkpoint load failure during the
// restart scan must not be cached as "absent", and explicit close
// must retain a dispatch-pending checkpoint like a
// dispatched-uncertain one. Fixtures only; no live site, no dispatch.
import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { digest } from "../../src/browser/conversations.mjs"

const MODEL = "ui-model-x"
const AGENT = "coding-agent"
const TTL_MS = 60_000

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-ckpt-expiry-"))
  const profile = randomUUID()
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const makeRuntime = () => {
    const runtime = new BrowserRuntime("gemma", {})
    runtime.checkpointStore = store
    runtime.stallClock = () => now
    return runtime
  }
  const seed = (phase, key = "session-1") => store.create({
    siteId: "gemma", profileId: profile, conversationKey: key,
    agent: AGENT, modelId: MODEL, phase, ttlMs: TTL_MS,
    messageKeys: [digest("presented-history")]
  })
  const identity = (key = "session-1") => ({ key, agent: AGENT, model: MODEL })
  return {
    root, profile, store, makeRuntime, seed, identity,
    advance: (ms) => { now += ms },
    cleanup: async (...runtimes) => {
      for (const runtime of runtimes) await runtime.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }
}

for (const phase of ["dispatch-pending", "dispatched-uncertain"]) {
  test(`expired ${phase} checkpoint fails closed after restart, never resent as fresh`, async () => {
    const f = await fixture()
    const runtime = f.makeRuntime()
    try {
      const seeded = await f.seed(phase)
      f.advance(TTL_MS + 1)
      // Fresh runtime/tracker (host restart): the expired uncertain
      // checkpoint on disk is the only evidence the turn may have
      // landed, so lookup must refuse precisely instead of skipping
      // it and letting ensureCheckpoint mint a fresh dispatchable one.
      const error = await runtime.lookupCheckpoint(f.profile, f.identity())
        .catch((e) => e)
      expect(error.message).toContain("BROWSER_CHECKPOINT_EXPIRED")
      expect(error.checkpointId).toBe(seeded.checkpointId)
      // Not negative-cached: a repeat lookup refuses the same way.
      await expect(runtime.lookupCheckpoint(f.profile, f.identity()))
        .rejects.toThrow("BROWSER_CHECKPOINT_EXPIRED")
      await expect(runtime.ensureCheckpoint(f.profile, f.identity(), null,
        [digest("presented-history")],
        [{ role: "user", content: "hello" }]))
        .rejects.toThrow("BROWSER_CHECKPOINT_EXPIRED")
      // No fresh checkpoint was created over the evidence.
      const listed = await f.store.list("gemma")
      expect(listed).toHaveLength(1)
      expect(listed[0].checkpointId).toBe(seeded.checkpointId)
      expect(listed[0].phase).toBe(phase)
    } finally { await f.cleanup(runtime) }
  })
}

test("expired clean checkpoint still allows a fresh start; other identity unaffected", async () => {
  const f = await fixture()
  const runtime = f.makeRuntime()
  try {
    await f.seed("ready")
    await f.seed("dispatched-uncertain", "other-session")
    f.advance(TTL_MS + 1)
    // Expired clean boundary: prune-able, lookup reports absent.
    expect(await runtime.lookupCheckpoint(f.profile, f.identity())).toBeNull()
    // The expired uncertain checkpoint belongs to another identity:
    // it must not brick this one (already proven above), and its own
    // identity still fails closed.
    await expect(runtime.lookupCheckpoint(f.profile, f.identity("other-session")))
      .rejects.toThrow("BROWSER_CHECKPOINT_EXPIRED")
  } finally { await f.cleanup(runtime) }
})

test("checkpoint load failure in restart scan fails closed and is not cached as absent", async () => {
  const f = await fixture()
  const runtime = f.makeRuntime()
  try {
    const seeded = await f.seed("dispatch-pending")
    // One transient load failure during the scan (the file listed
    // fine): lookup must surface it, not swallow it into a permanent
    // "no checkpoint" verdict that would allow a resend.
    let failuresLeft = 1
    runtime.checkpointStore = {
      list: (siteId) => f.store.list(siteId),
      load: async (siteId, checkpointId, options) => {
        if (failuresLeft-- > 0) {
          const error = new Error(
            "BROWSER_CHECKPOINT_CORRUPT: checkpoint file is not valid JSON; it was not trusted or deleted")
          error.checkpointCode = "BROWSER_CHECKPOINT_CORRUPT"
          throw error
        }
        return f.store.load(siteId, checkpointId, options)
      }
    }
    await expect(runtime.lookupCheckpoint(f.profile, f.identity()))
      .rejects.toThrow("BROWSER_CHECKPOINT_CORRUPT")
    expect(runtime.tracker(f.profile, f.identity()).lookupDone).toBe(false)
    // Retry re-scans and finds the reconciliation-bound checkpoint.
    const found = await runtime.lookupCheckpoint(f.profile, f.identity())
    expect(found.checkpointId).toBe(seeded.checkpointId)
    expect(found.phase).toBe("dispatch-pending")
  } finally { await f.cleanup(runtime) }
})

test("explicit close retains a dispatch-pending checkpoint like dispatched-uncertain", async () => {
  const f = await fixture()
  const runtime = f.makeRuntime()
  try {
    const seeded = await f.seed("dispatch-pending")
    const pool = runtime.pool(f.profile)
    pool.entries.set("session-1", {
      id: "session-1", agent: AGENT, scope: `${AGENT}\0session-1`,
      model: MODEL, request: [], answers: 0, lastUsed: Date.now(),
      checkpointId: seeded.checkpointId, ownPage: true, claimWaiters: [],
      page: { isClosed: () => false, close: async () => {} }
    })
    expect(await runtime.closeConversation(f.profile, "session-1", AGENT)).toBe(true)
    // The tab is closed, but the dispatch outcome is unrecorded:
    // the checkpoint is reconciliation evidence and survives close.
    const listed = await f.store.list("gemma")
    expect(listed).toHaveLength(1)
    expect(listed[0].checkpointId).toBe(seeded.checkpointId)
    expect(listed[0].phase).toBe("dispatch-pending")
    const found = await runtime.lookupCheckpoint(f.profile, f.identity())
    expect(found.checkpointId).toBe(seeded.checkpointId)
  } finally { await f.cleanup(runtime) }
})
