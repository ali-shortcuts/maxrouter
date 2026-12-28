// Bug hunt cycle 67 lane A regression (H66-1): an expired
// internal-resume checkpoint (completed chunk-part, ready
// marker-repair) was non-evictable evidence yet prune() deleted it
// and the restart lookup skipped it as a clean expired boundary, so
// the exact internal turn could be resent as fresh after expiry.
// Internal-resume evidence is now retained by housekeeping and the
// expired lookup fails closed precisely; clean/host/switched
// expired checkpoints still prune. Fixture evidence only.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  CheckpointStore, isInternalResumeEvidence, requiresReconciliation
} from "../../src/browser/checkpoint.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
const chunkPart = {
  kind: "chunk-part", markerRepairs: 0, guardRepairs: 0, ackRepairs: 0,
  sends: 1, part: 1, partCount: 2, promptHash: null
}
const markerRepair = {
  kind: "marker-repair", markerRepairs: 1, guardRepairs: 0, ackRepairs: 0,
  sends: 2, part: null, partCount: null, promptHash: null
}
const host = {
  kind: "host", markerRepairs: 0, guardRepairs: 0, ackRepairs: 0,
  sends: 1, part: null, partCount: null, promptHash: null
}
const input = (overrides = {}) => ({
  siteId: "gemma", profileId: PROFILE, conversationKey: "session-1",
  agent: "coding-agent", modelId: "m1", phase: "completed",
  messageKeys: [], ttlMs: 60_000, internalPhase: chunkPart, ...overrides
})

test("H66-1 expired completed chunk-part checkpoint is retained, never pruned or resent", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c67a-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const created = await store.create(input())
  expect(isInternalResumeEvidence(created)).toBe(true)
  // The recorded outcome is known, so this is not reconciliation;
  // it is internal-resume evidence all the same.
  expect(requiresReconciliation(created)).toBe(false)
  expect((await store.list("gemma"))[0]).toMatchObject({
    internalKind: "chunk-part", evictable: false,
    internalResumeEvidence: true, expired: false
  })
  now += 61_000
  expect((await store.list("gemma"))[0].expired).toBe(true)
  // Housekeeping must not erase the proof the chunk part landed.
  expect(await store.prune("gemma")).toBe(0)
  expect(await store.list("gemma")).toHaveLength(1)
  // An unrelated create (which prunes first) must not erase it either.
  await store.create(input({
    conversationKey: "session-2", phase: "ready", internalPhase: null
  }))
  const listed = await store.list("gemma")
  expect(listed.some((entry) =>
    entry.checkpointId === created.checkpointId)).toBe(true)
  // Restart lookup fails closed precisely instead of skipping the
  // expired record for a fresh dispatchable checkpoint.
  const runtime = new BrowserRuntime("gemma")
  runtime.checkpointStore = store
  runtime.stallClock = () => now
  const error = await runtime.lookupCheckpoint(PROFILE, {
    key: "session-1", agent: "coding-agent", model: "m1"
  }).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_CHECKPOINT_EXPIRED")
  expect(error.message).toContain("chunk-part")
  expect(error.innerStage).toBe("reconcile-uncertain")
  expect(error.internalKind).toBe("chunk-part")
  // Completed means the internal turn landed: dispatched, not unknown.
  expect(error.dispatchState).toBe("dispatched")
  expect(error.dispatchAttempted).toBe(true)
  expect(error.nextStep).toContain("do-not-resend")
  // Repeat lookup refuses with the same precision, not generic expiry.
  const repeat = await runtime.lookupCheckpoint(PROFILE, {
    key: "session-1", agent: "coding-agent", model: "m1"
  }).catch((caught) => caught)
  expect(repeat.message).toContain("chunk-part")
  expect(repeat.innerStage).toBe("reconcile-uncertain")
  expect(repeat.dispatchState).toBe("dispatched")
  await runtime.dispose().catch(() => {})
})

test("H66-1 expired ready marker-repair checkpoint is retained and lookup refuses", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c67a-ready-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const created = await store.create(input({
    phase: "ready", internalPhase: markerRepair
  }))
  expect(isInternalResumeEvidence(created)).toBe(true)
  now += 61_000
  expect(await store.prune("gemma")).toBe(0)
  expect(await store.list("gemma")).toHaveLength(1)
  const runtime = new BrowserRuntime("gemma")
  runtime.checkpointStore = store
  runtime.stallClock = () => now
  const error = await runtime.lookupCheckpoint(PROFILE, {
    key: "session-1", agent: "coding-agent", model: "m1"
  }).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_CHECKPOINT_EXPIRED")
  expect(error.message).toContain("marker-repair")
  expect(error.innerStage).toBe("reconcile-uncertain")
  expect(error.internalKind).toBe("marker-repair")
  // A ready internal stamp may or may not have dispatched before the
  // restart: unknown stays unknown, never a proven not-dispatched.
  expect(error.dispatchState).toBe("uncertain")
  expect(error.dispatched).toBeNull()
  expect(error.dispatchAttempted).toBeUndefined()
  expect(error.nextStep).toContain("do-not-resend")
  await runtime.dispose().catch(() => {})
})

test("H66-1 clean, host and switched expired checkpoints still prune", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c67a-clean-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  await store.create(input({
    conversationKey: "host-done", phase: "completed", internalPhase: host
  }))
  await store.create(input({
    conversationKey: "clean-ready", phase: "ready", internalPhase: null
  }))
  // A switched parent's internal phase is carried by its live child;
  // the parent itself is not the retained evidence.
  const switched = await store.create(input({
    conversationKey: "switched", phase: "switched"
  }))
  expect(isInternalResumeEvidence(switched)).toBe(false)
  expect(isInternalResumeEvidence({ phase: "completed", internalPhase: host }))
    .toBe(false)
  expect(isInternalResumeEvidence({ phase: "ready", internalPhase: null }))
    .toBe(false)
  now += 61_000
  expect(await store.prune("gemma")).toBe(3)
  expect(await store.list("gemma")).toHaveLength(0)
})
