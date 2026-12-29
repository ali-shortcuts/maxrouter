// Bug hunt cycle 85a regressions (H84-1, H84-2, H84-3):
// checkpoint selection must never hide a completed successor or a
// dispatched-uncertain record behind a stale/newer dispatchable
// one, a negative lookup must not be cached forever, and capacity
// pressure must not delete every terminal guard site-wide.
// Fixtures only; no website traffic.
import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"

const AGENT = "a".repeat(64)
const messages = [{ role: "user", content: "first" }]
const keys = messageKeys(messages)
const identity = { key: "session-1", agent: AGENT,
  model: "model-x", keys, messages }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c85a-"))
  let now = 1_700_000_000_000
  const runtime = new BrowserRuntime("duckai", {})
  runtime.checkpointStore = new CheckpointStore(
    { root, clock: () => now })
  return { root, runtime, profile: randomUUID(),
    advance: (ms) => { now += ms },
    cleanup: async () => {
      await runtime.dispose().catch(() => {})
      await rm(root, { recursive: true, force: true })
    } }
}

async function seed(f, phase, parentCheckpointId = null) {
  const store = f.runtime.store()
  let cp = await store.create({
    siteId: "duckai", profileId: f.profile,
    conversationKey: "session-1", agent: AGENT,
    modelId: "model-x", phase: "preflight",
    messageKeys: [], expectedMessageKeys: keys,
    answerHashes: phase === "completed" ? ["b".repeat(64)] : [],
    answerCount: phase === "completed" ? 1 : 0,
    parentCheckpointId })
  const step = async (next) => {
    cp = await store.transition("duckai", cp.checkpointId, next, {},
      { expectedSequence: cp.sequence })
  }
  if (phase !== "preflight") await step("ready")
  if (["dispatch-pending", "dispatched-uncertain", "completed"]
    .includes(phase)) await step("dispatch-pending")
  if (phase === "dispatched-uncertain" || phase === "completed")
    await step(phase)
  return cp
}

test("H84-1 completed child outranks its stale ready parent",
  async () => {
    const f = await fixture()
    try {
      const parent = await seed(f, "ready")
      f.advance(1000)
      const child = await seed(f, "completed", parent.checkpointId)
      f.runtime.stallTrackers.clear()
      const found = await f.runtime.lookupCheckpoint(
        f.profile, identity)
      expect(found?.checkpointId).toBe(child.checkpointId)
      expect(found.phase).toBe("completed")
      expect(f.runtime.lastCheckpointLookupSelection?.innerStage)
        .toBe("checkpoint-selection")
      expect(f.runtime.lastCheckpointLookupSelection?.checkpointId)
        .toBe(child.checkpointId)
    } finally { await f.cleanup() }
  })

test("H84-1 dispatched-uncertain outranks a newer ready record",
  async () => {
    const f = await fixture()
    try {
      const uncertain = await seed(f, "dispatched-uncertain")
      f.advance(1000)
      await seed(f, "ready")
      f.runtime.stallTrackers.clear()
      const found = await f.runtime.lookupCheckpoint(
        f.profile, identity)
      expect(found?.checkpointId).toBe(uncertain.checkpointId)
      expect(found.phase).toBe("dispatched-uncertain")
    } finally { await f.cleanup() }
  })

test("H84-1 live child still outranks its completed parent",
  async () => {
    const f = await fixture()
    try {
      const parent = await seed(f, "completed")
      f.advance(1000)
      const child = await seed(f, "ready", parent.checkpointId)
      f.runtime.stallTrackers.clear()
      const found = await f.runtime.lookupCheckpoint(
        f.profile, identity)
      expect(found?.checkpointId).toBe(child.checkpointId)
      expect(found.phase).toBe("ready")
    } finally { await f.cleanup() }
  })

test("H84-2 negative lookup is re-scanned, never cached forever",
  async () => {
    const f = await fixture()
    try {
      expect(await f.runtime.lookupCheckpoint(f.profile, identity))
        .toBeNull()
      // Another process/host sharing the store records an
      // uncertain dispatch after the negative verdict.
      const external = await seed(f, "dispatched-uncertain")
      const found = await f.runtime.lookupCheckpoint(
        f.profile, identity)
      expect(found?.checkpointId).toBe(external.checkpointId)
      expect(found.phase).toBe("dispatched-uncertain")
      // ensureCheckpoint must refuse over it, never mint fresh.
      const ensured = await f.runtime.ensureCheckpoint(
        f.profile, identity,
        { answerHashes: [], answers: 0 }, keys, messages)
        .catch((error) => error)
      expect(ensured?.checkpointId ?? ensured?.phase)
        .not.toBe("preflight")
    } finally { await f.cleanup() }
  })

test("H84-3 capacity prune removes one oldest terminal guard, "
  + "never all of them site-wide", async () => {
  const runtime = new BrowserRuntime("duckai", {})
  const profile = randomUUID()
  const removed = []
  let creates = 0
  const listed = [
    { checkpointId: "done-newer", phase: "completed",
      corrupt: false, expired: false, updatedAt: 300,
      internalResumeEvidence: false },
    { checkpointId: "done-oldest", phase: "completed",
      corrupt: false, expired: false, updatedAt: 100,
      internalResumeEvidence: false },
    { checkpointId: "switched-other", phase: "switched",
      corrupt: false, expired: false, updatedAt: 200,
      internalResumeEvidence: false },
    { checkpointId: "done-internal", phase: "completed",
      corrupt: false, expired: true, updatedAt: 50,
      internalResumeEvidence: true }
  ]
  runtime.checkpointStore = {
    list: async () => listed.filter(
      (entry) => !removed.includes(entry.checkpointId)),
    load: async () => {
      throw Object.assign(new Error("nf"),
        { checkpointCode: "BROWSER_CHECKPOINT_NOT_FOUND" })
    },
    remove: async (site, id) => { removed.push(id) },
    create: async (input) => {
      if (++creates === 1)
        throw Object.assign(new Error("cap"),
          { checkpointCode: "BROWSER_CHECKPOINT_CAPACITY" })
      return { checkpointId: "minted", phase: "preflight",
        parentCheckpointId: input.parentCheckpointId }
    }
  }
  try {
    const ensured = await runtime.ensureCheckpoint(
      profile, identity, { answerHashes: [], answers: 0 },
      keys, messages)
    expect(ensured.checkpointId).toBe("minted")
    expect(removed).toEqual(["done-oldest"])
    expect(runtime.lastCheckpointCapacityPrune?.innerStage)
      .toBe("checkpoint-capacity-prune")
    expect(runtime.lastCheckpointCapacityPrune?.checkpointId)
      .toBe("done-oldest")
  } finally { await runtime.dispose().catch(() => {}) }
})
