import { test, expect } from "bun:test"
import { mkdtemp, readFile, writeFile, readdir, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import {
  CheckpointStore, buildCheckpoint, validateCheckpoint, verifyResume,
  checkpointIntegrity, historyHashOf
} from "../../src/browser/checkpoint.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"

// Lane 7 fixture proof: durable checkpoints carry hashes/IDs/state
// only, survive a simulated host restart, and fail closed precisely
// on corruption, expiry, stale writers and history mismatch. No
// browser, no website traffic.

const PROFILE = "11111111-2222-4333-8444-555555555555"
const keys = (texts) => messageKeys(texts.map((content, i) => ({
  role: i % 2 ? "assistant" : "user", content
})))
async function tempStore(options = {}) {
  const root = await mkdtemp(join(tmpdir(), "multiverse-checkpoint-"))
  return { root, store: new CheckpointStore({ root, ...options }) }
}
const baseInput = (overrides = {}) => ({
  siteId: "duckai", profileId: PROFILE, conversationKey: "host-session-secret-key",
  agent: "coding-agent", modelId: "ui-abc123", phase: "ready",
  messageKeys: keys(["build the database", "tool call next"]),
  planItems: [{ id: "step-1", status: "done", label: "secret plan label text" },
    { id: "step-2", status: "in-progress", label: "another private label" }],
  workspace: { headHash: "a".repeat(40), branch: "feature/x", dirtyCount: 3,
    diffText: "private diff content", guidance: "git-checkpoint-recommended" },
  ...overrides
})

test("checkpoint round-trips through disk with hashes only, never secrets or transcripts", async () => {
  const { root, store } = await tempStore()
  const created = await store.create(baseInput({
    pendingToolCall: { id: "call-secret-1", name: "edit_file", argumentsText: "{\"path\":\"private\"}" },
    phase: "awaiting-tool-result"
  }))
  const loaded = await store.load("duckai", created.checkpointId)
  expect(loaded).toEqual(created)
  const raw = await readFile(join(root, "checkpoints", "duckai", `${created.checkpointId}.json`), "utf8")
  for (const secret of [PROFILE, "host-session-secret-key", "coding-agent", "build the database",
    "secret plan label", "private diff", "call-secret-1", "edit_file".replace("edit_file", "private")])
    expect(raw).not.toContain(secret)
  expect(raw).toContain(digest("call-secret-1"))
  // Atomic write leaves no temp files behind.
  const names = await readdir(join(root, "checkpoints", "duckai"))
  expect(names).toEqual([`${created.checkpointId}.json`])
})

test("checkpoint survives a simulated host restart and verifies exact resume", async () => {
  const { root, store } = await tempStore()
  const history = keys(["task", "answer"])
  const created = await store.create(baseInput({ messageKeys: history }))
  await store.recordBoundary("duckai", created.checkpointId, {
    messageKeys: history,
    pendingToolCall: { id: "call-9", name: "run_tests", argumentsText: "{}" },
    planItems: [{ id: "step-1", status: "done", label: "x" }]
  })
  // New process: a fresh store over the same directory.
  const restarted = new CheckpointStore({ root })
  const loaded = await restarted.load("duckai", created.checkpointId)
  expect(loaded.phase).toBe("awaiting-tool-result")
  expect(loaded.pendingToolCall.name).toBe("run_tests")
  const withResult = [...history, digest(JSON.stringify(["tool", "call-9", "run_tests", "ok"]))]
  const verdict = verifyResume(loaded, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: withResult, tailRole: "tool", tailToolCallId: "call-9"
  })
  expect(verdict.ok).toBe(true)
  expect(verdict.historyState).toBe("tool-result")
  expect(verdict.resumeMode).toBe("same-profile")
  // Wrong tool-call correlation and mixed history both fail closed.
  const wrongCall = verifyResume(loaded, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: withResult, tailRole: "tool", tailToolCallId: "call-other"
  })
  expect(wrongCall.ok).toBe(false)
  expect(wrongCall.mismatches).toContain("BROWSER_CHECKPOINT_HISTORY_MISMATCH")
  const mixed = verifyResume(loaded, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: keys(["different task", "answer"])
  })
  expect(mixed.mismatches).toContain("BROWSER_CHECKPOINT_HISTORY_MISMATCH")
  const wrongProfile = verifyResume(loaded, {
    siteId: "duckai", profileId: "99999999-8888-4777-8666-555555555555",
    modelId: "ui-other", messageKeys: history
  })
  expect(wrongProfile.mismatches).toContain("BROWSER_CHECKPOINT_PROFILE_MISMATCH")
  expect(wrongProfile.mismatches).toContain("BROWSER_CHECKPOINT_MODEL_MISMATCH")
  expect(wrongProfile.resumeMode).toBe("reseed-from-host-history")
})

test("stale writers and illegal transitions fail closed; uncertain is never resent", async () => {
  const { store } = await tempStore()
  const created = await store.create(baseInput())
  const stale = JSON.parse(JSON.stringify(created))
  await store.transition("duckai", created.checkpointId, "dispatch-pending")
  stale.phase = "ready"
  stale.sequence = created.sequence + 1
  stale.integrity = checkpointIntegrity(stale)
  await expect(store.save(stale, { expectedSequence: created.sequence }))
    .rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  await store.transition("duckai", created.checkpointId, "dispatched-uncertain")
  await expect(store.transition("duckai", created.checkpointId, "dispatch-pending"))
    .rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  await expect(store.recordBoundary("duckai", created.checkpointId, { messageKeys: [] }))
    .rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  const loaded = await store.load("duckai", created.checkpointId)
  expect(loaded.phase).toBe("dispatched-uncertain")
})

test("corruption is precise, preserved as evidence, and never silently reset", async () => {
  const { root, store } = await tempStore()
  const created = await store.create(baseInput())
  const path = join(root, "checkpoints", "duckai", `${created.checkpointId}.json`)
  const raw = await readFile(path, "utf8")
  await writeFile(path, raw.replace('"ready"', '"completed"'))
  await expect(store.load("duckai", created.checkpointId)).rejects.toThrow("BROWSER_CHECKPOINT_CORRUPT")
  // The corrupt file is still there; housekeeping does not delete it.
  expect(await readFile(path, "utf8")).toContain('"completed"')
  expect(await store.prune("duckai")).toBe(0)
  const listed = await store.list("duckai")
  expect(listed).toEqual([{ checkpointId: created.checkpointId, corrupt: true, phase: null }])

  const second = await store.create(baseInput())
  const secondPath = join(root, "checkpoints", "duckai", `${second.checkpointId}.json`)
  await writeFile(secondPath, "{not json")
  await expect(store.load("duckai", second.checkpointId)).rejects.toThrow("BROWSER_CHECKPOINT_CORRUPT")
  await expect(store.load("duckai", "123e4567-e89b-42d3-a456-426614174000"))
    .rejects.toThrow("BROWSER_CHECKPOINT_NOT_FOUND")
})

test("unknown fields and prose-shaped values cannot be smuggled into a checkpoint", async () => {
  const built = buildCheckpoint(baseInput())
  const smuggled = { ...built, transcript: "private conversation text" }
  smuggled.integrity = checkpointIntegrity(smuggled)
  expect(() => validateCheckpoint(smuggled)).toThrow("BROWSER_CHECKPOINT_INVALID")
  expect(() => buildCheckpoint(baseInput({ modelId: "https://example.test/chat?id=private" })))
    .toThrow("BROWSER_CHECKPOINT_INVALID")
  expect(() => buildCheckpoint(baseInput({ modelId: "two words" }))).toThrow("BROWSER_CHECKPOINT_INVALID")
  expect(() => buildCheckpoint(baseInput({ siteId: "not-a-site" }))).toThrow("UNKNOWN_SITE")
  expect(historyHashOf(keys(["a"]))).toMatch(/^[a-f0-9]{64}$/)
})

test("expiry and capacity are bounded and precise", async () => {
  let now = 1_700_000_000_000
  const { store } = await tempStore({ clock: () => now, maxPerSite: 2 })
  // Awaiting-tool-result checkpoints are never evicted for capacity:
  // they carry the pending-call correlation a resume depends on.
  const awaiting = {
    phase: "awaiting-tool-result",
    pendingToolCall: { id: "call-1", name: "run_tests", argumentsText: "{}" }
  }
  const first = await store.create(baseInput({ ttlMs: 60_000, ...awaiting }))
  await store.create(baseInput(awaiting))
  await expect(store.create(baseInput())).rejects.toThrow("BROWSER_CHECKPOINT_CAPACITY")
  now += 61_000
  await expect(store.load("duckai", first.checkpointId)).rejects.toThrow("BROWSER_CHECKPOINT_EXPIRED")
  // Expired checkpoints prune; capacity frees for a new explicit task.
  const created = await store.create(baseInput())
  expect(created.phase).toBe("ready")
})

test("identity fields are immutable in place and validation never echoes values", async () => {
  const { store } = await tempStore()
  const created = await store.create(baseInput())
  for (const mutate of [
    (next) => { next.agentHash = digest("agent-other") },
    (next) => { next.modelId = "ui-other" },
    (next) => { next.expiresAt = next.createdAt + 60_000 }
  ]) {
    await expect(store.update("duckai", created.checkpointId, mutate))
      .rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  }
  const after = await store.load("duckai", created.checkpointId)
  expect(after.agentHash).toBe(created.agentHash)
  expect(after.modelId).toBe(created.modelId)
  expect(after.expiresAt).toBe(created.expiresAt)
  for (const field of ["phase", "version"]) {
    try {
      validateCheckpoint({ ...created, [field]: "SECRET-MARKER-9f3c" })
      throw new Error("expected validation to throw")
    } catch (error) {
      expect(error.message).toMatch(/^BROWSER_CHECKPOINT_INVALID/)
      expect(error.message).not.toContain("SECRET-MARKER-9f3c")
    }
  }
})

// R8: histories past the 512 stored-hash tail must still verify the
// one-new-turn resume exactly (via the full historyHash), and only
// that tail shape.
test("verifyResume proves the one-new-turn tail past 512 messages", () => {
  for (const count of [512, 513, 600]) {
    const history = Array.from({ length: count }, (_, i) => digest(`m-${count}-${i}`))
    const ready = buildCheckpoint(baseInput({ messageKeys: history }))
    expect(ready.history.messageHashes).toHaveLength(Math.min(count, 512))
    const verdict = (messageKeys, extra = {}) => verifyResume(ready, {
      siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
      messageKeys, tailRole: "user", ...extra
    })
    expect(verdict(history).historyState).toBe("exact")
    const next = verdict([...history, digest("next-user")])
    expect(next.ok).toBe(true)
    expect(next.historyState).toBe("next-user-turn")
    // A forged message anywhere in the prefix — including before the
    // stored 512-hash tail — is a mismatch, not a silent pass.
    for (const at of [0, count - 513 < 0 ? 0 : count - 513, count - 1]) {
      const forged = [...history]
      forged[at] = digest("forged")
      expect(verdict([...forged, digest("next-user")]).mismatches)
        .toContain("BROWSER_CHECKPOINT_HISTORY_MISMATCH")
    }
    // Wrong tail role, two new turns, and a dropped message all fail.
    expect(verdict([...history, digest("x")], { tailRole: "assistant" }).ok).toBe(false)
    expect(verdict([...history, digest("x"), digest("y")]).ok).toBe(false)
    expect(verdict(history.slice(1)).ok).toBe(false)
  }
  // The tool-result tail correlates past 512 too.
  const history = Array.from({ length: 600 }, (_, i) => digest(`t-${i}`))
  const awaiting = buildCheckpoint(baseInput({
    messageKeys: history, phase: "awaiting-tool-result",
    pendingToolCall: { id: "call-600", name: "run_tests", argumentsText: "{}" }
  }))
  const withResult = [...history, digest("tool-result")]
  expect(verifyResume(awaiting, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: withResult, tailRole: "tool", tailToolCallId: "call-600"
  }).historyState).toBe("tool-result")
  expect(verifyResume(awaiting, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: withResult, tailRole: "tool", tailToolCallId: "call-other"
  }).ok).toBe(false)
  expect(verifyResume(awaiting, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: withResult, tailRole: "user"
  }).ok).toBe(false)
  // A stored message tail shorter than the bound claims is corrupt
  // shape, never trusted as a partial prefix.
  const truncated = JSON.parse(JSON.stringify(awaiting))
  truncated.history.messageHashes = truncated.history.messageHashes.slice(1)
  truncated.integrity = checkpointIntegrity(truncated)
  expect(() => validateCheckpoint(truncated)).toThrow("BROWSER_CHECKPOINT_INVALID")
})

// R8: a text-turn boundary leaves phase "ready"; 64 such sessions
// must not brick every new durable conversation. Under capacity
// pressure the store evicts terminal checkpoints first, then the
// oldest clean ready one — never awaiting/paused/uncertain/corrupt
// evidence, and never a ready checkpoint carrying a pending call or
// uncertain stall.
test("capacity evicts terminal then oldest clean ready, never resume evidence", async () => {
  let now = 1_700_000_000_000
  const { store } = await tempStore({ clock: () => now, maxPerSite: 3 })
  const tick = () => { now += 1_000 }
  const readyOld = await store.create(baseInput({ conversationKey: "ready-old" })); tick()
  const awaiting = await store.create(baseInput({
    conversationKey: "awaiting", phase: "awaiting-tool-result",
    pendingToolCall: { id: "call-2", name: "run_tests", argumentsText: "{}" }
  })); tick()
  const uncertain = await store.create(baseInput({ conversationKey: "uncertain" })); tick()
  await store.transition("duckai", uncertain.checkpointId, "dispatch-pending")
  await store.transition("duckai", uncertain.checkpointId, "dispatched-uncertain")
  // Housekeeping alone deletes nothing unexpired.
  expect(await store.prune("duckai")).toBe(0)
  expect(await store.list("duckai")).toHaveLength(3)
  // Capacity pressure evicts the clean ready checkpoint only.
  const fresh = await store.create(baseInput({ conversationKey: "fresh" }))
  const ids = (await store.list("duckai")).map((entry) => entry.checkpointId)
  expect(ids).toHaveLength(3)
  expect(ids).not.toContain(readyOld.checkpointId)
  expect(ids).toContain(awaiting.checkpointId)
  expect(ids).toContain(uncertain.checkpointId)
  expect(ids).toContain(fresh.checkpointId)
  // Terminal checkpoints are evicted before any ready one, even a
  // newer terminal over an older ready.
  const { store: store2 } = await tempStore({ clock: () => now, maxPerSite: 2 })
  const readyKept = await store2.create(baseInput({ conversationKey: "ready-kept" })); tick()
  const done = await store2.create(baseInput({ conversationKey: "done" })); tick()
  await store2.transition("duckai", done.checkpointId, "completed")
  await store2.create(baseInput({ conversationKey: "fresh-2" }))
  const ids2 = (await store2.list("duckai")).map((entry) => entry.checkpointId)
  expect(ids2).toContain(readyKept.checkpointId)
  expect(ids2).not.toContain(done.checkpointId)
  // Ready checkpoints carrying a pending call or an uncertain stall
  // are evidence, not evictable; with nothing evictable the bound
  // fails precisely and deletes nothing.
  const { store: store3 } = await tempStore({ clock: () => now, maxPerSite: 2 })
  const readyPending = await store3.create(baseInput({
    conversationKey: "ready-pending",
    pendingToolCall: { id: "call-3", name: "run_tests", argumentsText: "{}" }
  }))
  const readyStalled = await store3.create(baseInput({ conversationKey: "ready-stalled" }))
  await store3.update("duckai", readyStalled.checkpointId, (next) => {
    next.stall = {
      kind: "challenge", atPhase: "after-dispatch-uncertain",
      dispatchState: "uncertain", since: now, deadline: null
    }
  })
  await expect(store3.create(baseInput({ conversationKey: "fresh-3" })))
    .rejects.toThrow("BROWSER_CHECKPOINT_CAPACITY")
  const ids3 = (await store3.list("duckai")).map((entry) => entry.checkpointId)
  expect(ids3).toContain(readyPending.checkpointId)
  expect(ids3).toContain(readyStalled.checkpointId)
})

// R8: sequence checking must be atomic enough that concurrent
// writers (stall persistence vs boundary recording, two store
// instances, another process) cannot both pass at sequence n and
// silently lose one write.
test("concurrent updates serialize without lost writes", async () => {
  const { root, store } = await tempStore()
  const other = new CheckpointStore({ root })
  const created = await store.create(baseInput())
  const writers = Array.from({ length: 16 }, (_, i) =>
    (i % 2 ? other : store).update("duckai", created.checkpointId, (next) => {
      next.workspace.dirtyCount += 1
    }))
  const results = await Promise.all(writers)
  expect(new Set(results.map((entry) => entry.sequence)).size).toBe(16)
  const loaded = await store.load("duckai", created.checkpointId)
  expect(loaded.sequence).toBe(created.sequence + 16)
  expect(loaded.workspace.dirtyCount).toBe(created.workspace.dirtyCount + 16)
  // Two explicit saves at the same sequence: exactly one wins.
  const a = JSON.parse(JSON.stringify(loaded))
  const b = JSON.parse(JSON.stringify(loaded))
  for (const copy of [a, b]) {
    copy.sequence = loaded.sequence + 1
    copy.integrity = checkpointIntegrity(copy)
  }
  const settled = await Promise.allSettled([
    store.save(a, { expectedSequence: loaded.sequence }),
    other.save(b, { expectedSequence: loaded.sequence })
  ])
  expect(settled.filter((entry) => entry.status === "fulfilled")).toHaveLength(1)
  expect(settled.filter((entry) => entry.status === "rejected")).toHaveLength(1)
  expect((await store.load("duckai", created.checkpointId)).sequence)
    .toBe(loaded.sequence + 1)
})

test("concurrent creates never exceed the per-site bound", async () => {
  const { store } = await tempStore({ maxPerSite: 3 })
  await Promise.all(Array.from({ length: 6 }, (_, i) =>
    store.create(baseInput({ conversationKey: `session-${i}` }))))
  expect(await store.list("duckai")).toHaveLength(3)
})

test("a held cross-process lock fails closed; a stale lock is reclaimed", async () => {
  const { root, store } = await tempStore({ lockWaitMs: 150, lockStaleMs: 60_000 })
  const created = await store.create(baseInput())
  const lockPath = join(root, "checkpoints", "duckai", `.${created.checkpointId}.lock`)
  await writeFile(lockPath, "999999 held-by-another-process\n", { mode: 0o600 })
  await expect(store.transition("duckai", created.checkpointId, "dispatch-pending"))
    .rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  // Nothing was written under the other writer's lock.
  expect((await store.load("duckai", created.checkpointId)).phase).toBe("ready")
  // A lock abandoned by a crashed writer is reclaimed after the
  // stale bound instead of bricking the checkpoint forever.
  const past = new Date(Date.now() - 120_000)
  await utimes(lockPath, past, past)
  const moved = await store.transition("duckai", created.checkpointId, "dispatch-pending")
  expect(moved.phase).toBe("dispatch-pending")
  const names = await readdir(join(root, "checkpoints", "duckai"))
  expect(names.filter((name) => name.endsWith(".lock"))).toEqual([])
})

test("two processes updating one checkpoint lose no writes", async () => {
  const { root, store } = await tempStore()
  const created = await store.create(baseInput())
  const modulePath = pathToFileURL(fileURLToPath(new URL("../../src/browser/checkpoint.mjs", import.meta.url))).href
  const script = join(root, "writer.mjs")
  await writeFile(script, `
    import { CheckpointStore } from ${JSON.stringify(modulePath)}
    const store = new CheckpointStore({ root: process.argv[2] })
    for (let i = 0; i < 8; i++)
      await store.update("duckai", process.argv[3], (next) => { next.workspace.dirtyCount += 1 })
  `)
  const { execFile } = await import("node:child_process")
  const run = () => new Promise((resolveRun, rejectRun) => {
    execFile(process.execPath, [script, root, created.checkpointId],
      (error, stdout, stderr) => error ? rejectRun(new Error(stderr || error.message)) : resolveRun(stdout))
  })
  await Promise.all([run(), run()])
  const loaded = await store.load("duckai", created.checkpointId)
  expect(loaded.sequence).toBe(created.sequence + 16)
  expect(loaded.workspace.dirtyCount).toBe(created.workspace.dirtyCount + 16)
  // Two real writer processes x 8 locked updates: measured
  // timeout at 5091ms even at load ~3, past the 5s default.
}, 30000)

test("create cannot overwrite an existing checkpoint by reusing its id", async () => {
  const { store } = await tempStore()
  const created = await store.create(baseInput())
  await store.transition("duckai", created.checkpointId, "dispatch-pending")
  const uncertain = await store.transition(
    "duckai", created.checkpointId, "dispatched-uncertain")
  // A second create naming the same id must not reset sequence/phase
  // and launder the uncertain turn into a fresh ready checkpoint.
  await expect(store.create(baseInput({ checkpointId: created.checkpointId })))
    .rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  const loaded = await store.load("duckai", created.checkpointId)
  expect(loaded.phase).toBe("dispatched-uncertain")
  expect(loaded.sequence).toBe(uncertain.sequence)
})

test("verifyResume requires reconciliation for dispatch-pending and paused dispatched turns", async () => {
  const { store } = await tempStore()
  const history = keys(["task", "answer"])
  const verdictFor = (checkpoint) => verifyResume(checkpoint, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: history
  })
  const created = await store.create(baseInput({ messageKeys: history }))
  expect(verdictFor(created).requiresReconciliation).toBe(false)
  // Stamped before submit: after a restart the submit may or may not
  // have happened, so exact history alone never proves a resend safe.
  const pending = await store.transition("duckai", created.checkpointId, "dispatch-pending")
  expect(verdictFor(pending).requiresReconciliation).toBe(true)
  // Submitted, then paused: the outcome is unrecorded until tab
  // evidence reconciles it, in either pause flavour.
  const pausedChallenge = await store.transition(
    "duckai", created.checkpointId, "paused-challenge", {
      stall: {
        kind: "challenge", atPhase: "during-generation",
        dispatchState: "dispatched", since: created.createdAt, deadline: null
      },
      lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
    })
  expect(verdictFor(pausedChallenge).requiresReconciliation).toBe(true)
  const pausedLogin = await store.transition(
    "duckai", created.checkpointId, "paused-login", {
      stall: {
        kind: "login-expired", atPhase: "during-generation",
        dispatchState: "dispatched", since: created.createdAt, deadline: null
      },
      lastErrorCode: "BROWSER_SESSION_EXPIRED"
    })
  expect(verdictFor(pausedLogin).requiresReconciliation).toBe(true)
})

test("prune never deletes expired uncertain evidence", async () => {
  let now = 1_700_000_000_000
  const { store } = await tempStore({ clock: () => now })
  const created = await store.create(baseInput({ ttlMs: 60_000 }))
  await store.transition("duckai", created.checkpointId, "dispatch-pending")
  await store.transition("duckai", created.checkpointId, "dispatched-uncertain")
  now += 61_000
  // Expiry refuses resume, but housekeeping must not silently erase
  // the only proof the turn may have landed; explicit deletion only.
  expect(await store.prune("duckai")).toBe(0)
  const loaded = await store.load("duckai", created.checkpointId, { allowExpired: true })
  expect(loaded.phase).toBe("dispatched-uncertain")
})

test("recordBoundary never clears reconciliation evidence without an observed outcome", async () => {
  const { store } = await tempStore()
  const created = await store.create(baseInput())
  await store.transition("duckai", created.checkpointId, "dispatch-pending")
  // Crash/restart shape: no caller observed the outcome, so the
  // boundary must not erase the dispatch proof.
  await expect(store.recordBoundary("duckai", created.checkpointId,
    { messageKeys: [] })).rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  expect((await store.load("duckai", created.checkpointId)).phase)
    .toBe("dispatch-pending")
  // The in-process landed-answer path asserts the observation.
  const boundary = await store.recordBoundary("duckai",
    created.checkpointId, { messageKeys: [], outcomeObserved: true })
  expect(boundary.phase).toBe("ready")
  expect(boundary.stall).toBeNull()
})

test("verifyResume refuses an expired checkpoint (hunter High 13)", async () => {
  let now = 1_700_000_000_000
  const { store } = await tempStore({ clock: () => now })
  const history = keys(["task", "answer"])
  const created = await store.create(baseInput({
    messageKeys: history, ttlMs: 60_000 }))
  const verdictAt = (at) => verifyResume(created, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: history, now: at
  })
  expect(verdictAt(now).ok).toBe(true)
  expect(verdictAt(created.expiresAt - 1).ok).toBe(true)
  for (const at of [created.expiresAt, created.expiresAt + 1]) {
    const verdict = verdictAt(at)
    expect(verdict.ok).toBe(false)
    expect(verdict.mismatches).toContain("BROWSER_CHECKPOINT_EXPIRED")
  }
  // A non-finite clock proves nothing about expiry: fail closed.
  expect(verdictAt(Number.NaN).mismatches)
    .toContain("BROWSER_CHECKPOINT_EXPIRED")
  now += 61_000
  expect(verdictAt(now).ok).toBe(false)
})
