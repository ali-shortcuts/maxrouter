// Bug hunt cycle 72 runtime regressions (H71-1, H71-4).
// H71-1: a challenge-stall persist queued by one turn whose lookup
// was delayed landed during the NEXT turn on the reused entry and
// overwrote that turn's dispatch-pending / paused not-dispatched
// checkpoint record with the stale snapshot. The persist now
// captures turn generation, checkpoint ID, presented keys and
// dispatch count at signal time and refuses stale writes as an
// exact no-op.
// H71-4: a keyless compaction rollover adopted ANY same-agent,
// same-model checkpoint (agent+model+empty-key hash is not a
// conversation identity), inheriting a foreign conversation's
// uncertainty. Rollover candidates must now prove lineage against
// the original or effective keys; foreign checkpoints are ignored
// exactly, same-conversation clean checkpoints supersede
// parent-linked, and same-conversation uncertain checkpoints
// still refuse. Synthetic fixtures only; no website traffic.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore, historyHashOf }
  from "../../src/browser/checkpoint.mjs"
import { digest } from "../../src/browser/conversations.mjs"

const MODEL = "ui-model-x"
const AGENT = "coding-agent"
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))
const keysOf = (...labels) => labels.map((label) => digest(label))
// Checkpoint history shape for a turn presenting `keys`: the stored
// history is the prefix, the expected hash is the full turn.
const historyFor = (keys) => ({
  messageCount: keys.length - 1,
  historyHash: historyHashOf(keys.slice(0, -1)),
  expectedHash: historyHashOf(keys),
  answerCount: 0,
  answerHashes: []
})

function stallFixture({ submitted, phase, stall = null }) {
  const profile = randomUUID()
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  const keys = keysOf("turn-1-user")
  const identity = { key: "session-1", agent: AGENT, model: MODEL, keys }
  const entry = {
    submitted, dispatches: submitted ? 1 : 0,
    checkpointId: "cp-turn-1", inFlightKeys: [...keys],
    stallPersistTurnGeneration: 1, stallPersistPromise: null
  }
  let current = {
    checkpointId: "cp-turn-1", phase, sequence: 5, modelId: MODEL,
    history: historyFor(keys), stall
  }
  const transitions = []
  let releaseLookup
  const lookupGate = new Promise((resolve) => { releaseLookup = resolve })
  runtime.lookupCheckpoint = async () => {
    await lookupGate
    return current
  }
  runtime.checkpointTransition = async (_p, _i, cp, nextPhase, patch) => {
    transitions.push({ from: cp.phase, phase: nextPhase, stall: patch.stall })
    current = { ...cp, phase: nextPhase, stall: patch.stall }
    return current
  }
  return {
    profile, runtime, identity, entry, keys, transitions,
    releaseLookup: () => releaseLookup(),
    setCurrent: (next) => { current = next },
    current: () => current
  }
}

test("H71-1: stale pre-submit stall persist cannot pause the next turn's dispatch-pending record", async () => {
  const f = stallFixture({ submitted: false, phase: "dispatch-pending" })
  try {
    const queued = f.runtime.queueChallengeStallPersist(
      f.profile, f.identity, f.entry, { captchaWaitMs: 5_000 })
    await tick()
    // Turn 1 succeeds (the success path never awaits the persist);
    // turn 2 claims the same entry, stamps dispatch-pending on the
    // reused checkpoint and submits.
    const nextKeys = keysOf("turn-1-user", "turn-1-answer", "turn-2-user")
    f.entry.stallPersistTurnGeneration++
    f.entry.inFlightKeys = [...nextKeys]
    f.entry.dispatches += 2
    f.entry.submitted = true
    f.setCurrent({
      checkpointId: "cp-turn-1", phase: "dispatch-pending", sequence: 9,
      modelId: MODEL, history: historyFor(nextKeys), stall: null
    })
    f.releaseLookup()
    await queued
    // No stale paused/not-dispatched write over turn 2's record.
    expect(f.transitions).toHaveLength(0)
    expect(f.current().phase).toBe("dispatch-pending")
    expect(f.current().stall).toBeNull()
    expect(f.runtime.lastStallPersistRefusal).toMatchObject({
      innerStage: "gate-challenge",
      reason: "checkpoint-history-advanced" })
    expect(f.runtime.lastStallPersistRefusal.nextStep)
      .toContain("left unchanged")
  } finally { await f.runtime.dispose() }
})

test("H71-1: stale submitted upgrade cannot overwrite the next turn's paused not-dispatched record", async () => {
  const f = stallFixture({ submitted: true, phase: "paused-challenge",
    stall: { kind: "challenge", atPhase: "before-send",
      dispatchState: "not-dispatched", since: 1, deadline: 2 } })
  try {
    const queued = f.runtime.queueChallengeStallPersist(
      f.profile, f.identity, f.entry,
      { captchaWaitMs: 5_000, upgradeOnly: true })
    await tick()
    // Turn 1 completes; turn 2 pauses pre-submit, provably
    // not-dispatched, on the reused checkpoint.
    const nextKeys = keysOf("turn-1-user", "turn-1-answer", "turn-2-user")
    const nextStall = { kind: "challenge", atPhase: "before-send",
      dispatchState: "not-dispatched", since: 10, deadline: 20 }
    f.entry.stallPersistTurnGeneration++
    f.entry.inFlightKeys = [...nextKeys]
    f.entry.submitted = false
    f.setCurrent({
      checkpointId: "cp-turn-1", phase: "paused-challenge", sequence: 9,
      modelId: MODEL, history: historyFor(nextKeys), stall: nextStall
    })
    f.releaseLookup()
    await queued
    expect(f.transitions).toHaveLength(0)
    expect(f.current().stall).toEqual(nextStall)
    expect(f.runtime.lastStallPersistRefusal.innerStage)
      .toBe("gate-challenge")
  } finally { await f.runtime.dispose() }
})

test("H71-1 control: same-turn flap still upgrades, and exact-retry generation keeps dispatched truth", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle72-"))
  const profile = randomUUID()
  const now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = store
  runtime.stallClock = () => now
  try {
    const keys = keysOf("only-user")
    const identity = { key: "session-1", agent: AGENT, model: MODEL, keys }
    const seeded = await store.create({
      siteId: "gemma", profileId: profile, conversationKey: "session-1",
      agent: AGENT, modelId: MODEL, phase: "dispatch-pending",
      messageKeys: [], expectedMessageKeys: keys
    })
    const entry = {
      submitted: false, dispatches: 0, checkpointId: seeded.checkpointId,
      inFlightKeys: [...keys], stallPersistTurnGeneration: 1,
      stallPersistPromise: null
    }
    const persist = (extra = {}) => runtime.queueChallengeStallPersist(
      profile, identity, entry, { captchaWaitMs: 5_000, ...extra })
    await persist()
    let current = await store.load("gemma", seeded.checkpointId)
    expect(current.stall.dispatchState).toBe("not-dispatched")
    // Submit, then an exact-retry operation generation begins
    // before the upgrade persist runs: same keys, same checkpoint
    // lineage, so the dispatched upgrade is still exact truth.
    entry.submitted = true
    entry.dispatches++
    const queued = persist({ upgradeOnly: true })
    entry.stallPersistTurnGeneration++
    await queued
    current = await store.load("gemma", seeded.checkpointId)
    expect(current.phase).toBe("paused-challenge")
    expect(current.stall.dispatchState).toBe("dispatched")
    expect(runtime.lastStallPersistRefusal).toBeUndefined()
  } finally {
    await runtime.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

function rolloverCandidate(profile, historyKeys, phase = "dispatched-uncertain") {
  return {
    checkpointId: "cp-candidate", phase, parentCheckpointId: null,
    updatedAt: 2, createdAt: 1, modelId: MODEL, internalPhase: null,
    agentHash: digest(`agent\0${AGENT}`),
    profileHash: digest(`profile\0duckai\0${profile}`),
    conversationKeyHash: digest(`conversation\0${AGENT}\0`),
    history: {
      messageCount: historyKeys.length,
      historyHash: historyHashOf(historyKeys),
      expectedHash: null, answerCount: 1, answerHashes: []
    }
  }
}

test("H71-4: rollover lookup ignores a foreign conversation checkpoint, adopts same lineage only", async () => {
  const profile = randomUUID()
  const runtime = new BrowserRuntime("duckai")
  try {
    const originalKeys = keysOf("a1", "a2", "a3")
    const effectiveKeys = keysOf("summary", "a3")
    const foreignKeys = keysOf("b1", "b2")
    const identity = {
      key: null, agent: AGENT, model: MODEL, keys: effectiveKeys,
      compactionRollover: true, compactionOriginalKeys: originalKeys
    }
    const foreign = rolloverCandidate(profile, foreignKeys)
    expect(runtime.checkpointBelongsTo(foreign, profile, identity))
      .toBe(false)
    runtime.checkpointStore = {
      list: async () => [{ checkpointId: foreign.checkpointId,
        corrupt: false, expired: false }],
      load: async () => foreign
    }
    expect(await runtime.lookupCheckpoint(profile, identity)).toBeNull()

    // Same conversation, checkpoint history is the original
    // transcript the host presented for compaction.
    const sameOriginal = rolloverCandidate(profile, originalKeys)
    expect(runtime.checkpointBelongsTo(sameOriginal, profile, identity))
      .toBe(true)
    // Same conversation already minted for the compacted seed.
    const sameEffective = rolloverCandidate(profile, effectiveKeys)
    expect(runtime.checkpointBelongsTo(sameEffective, profile, identity))
      .toBe(true)
    // A rollover identity without original keys proves nothing
    // about a checkpoint whose history is neither lineage.
    const noOriginal = { ...identity, compactionOriginalKeys: undefined }
    expect(runtime.checkpointBelongsTo(sameOriginal, profile, noOriginal))
      .toBe(false)
    expect(runtime.checkpointBelongsTo(sameEffective, profile, noOriginal))
      .toBe(true)
  } finally { await runtime.dispose() }
})

test("H71-4: expired foreign uncertain checkpoint does not block rollover; expired same-conversation does", async () => {
  const profile = randomUUID()
  const originalKeys = keysOf("a1", "a2", "a3")
  const identity = {
    key: null, agent: AGENT, model: MODEL, keys: keysOf("summary", "a3"),
    compactionRollover: true, compactionOriginalKeys: originalKeys
  }
  const foreignRuntime = new BrowserRuntime("duckai")
  try {
    const foreign = rolloverCandidate(profile, keysOf("b1", "b2"))
    foreignRuntime.checkpointStore = {
      list: async () => [{ checkpointId: foreign.checkpointId,
        corrupt: false, expired: true }],
      load: async () => foreign
    }
    expect(await foreignRuntime.lookupCheckpoint(profile, identity))
      .toBeNull()
  } finally { await foreignRuntime.dispose() }

  const sameRuntime = new BrowserRuntime("duckai")
  try {
    const same = rolloverCandidate(profile, originalKeys)
    sameRuntime.checkpointStore = {
      list: async () => [{ checkpointId: same.checkpointId,
        corrupt: false, expired: true }],
      load: async () => same
    }
    await expect(sameRuntime.lookupCheckpoint(profile, identity))
      .rejects.toThrow("BROWSER_CHECKPOINT_EXPIRED")
  } finally { await sameRuntime.dispose() }
})

async function ensureFixture(phase) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle72-ensure-"))
  const profile = randomUUID()
  const store = new CheckpointStore({ root })
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = store
  const originalKeys = keysOf("a1", "a2", "a3")
  const effectiveKeys = keysOf("summary", "a3")
  const seeded = await store.create({
    siteId: "gemma", profileId: profile, conversationKey: "",
    agent: AGENT, modelId: MODEL, phase,
    messageKeys: originalKeys.slice(0, -1),
    expectedMessageKeys: originalKeys
  })
  const identity = {
    key: null, agent: AGENT, model: MODEL, keys: effectiveKeys,
    freshStart: false, compactionRollover: true,
    compactionOriginalKeys: originalKeys
  }
  const messages = [
    { role: "system", content: "summary" },
    { role: "user", content: "continue" }
  ]
  return { root, profile, store, runtime, seeded, identity,
    effectiveKeys, messages,
    cleanup: async () => {
      await runtime.dispose()
      await rm(root, { recursive: true, force: true })
    } }
}

test("H71-4: clean same-conversation checkpoint supersedes parent-linked on rollover", async () => {
  const f = await ensureFixture("ready")
  try {
    const checkpoint = await f.runtime.ensureCheckpoint(
      f.profile, f.identity, {}, f.effectiveKeys, f.messages)
    expect(checkpoint.checkpointId).not.toBe(f.seeded.checkpointId)
    expect(checkpoint.parentCheckpointId).toBe(f.seeded.checkpointId)
    expect(checkpoint.history.expectedHash)
      .toBe(historyHashOf(f.effectiveKeys))
  } finally { await f.cleanup() }
})

test("H71-4: uncertain same-conversation checkpoint still refuses rollover, nothing minted", async () => {
  const f = await ensureFixture("dispatched-uncertain")
  try {
    await expect(f.runtime.ensureCheckpoint(
      f.profile, f.identity, {}, f.effectiveKeys, f.messages))
      .rejects.toThrow(/BROWSER_CHECKPOINT_HISTORY_MISMATCH/)
    expect(await f.store.list("gemma")).toHaveLength(1)
  } finally { await f.cleanup() }
})
