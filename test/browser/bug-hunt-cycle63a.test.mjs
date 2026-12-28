// Bug hunt cycle 63a regressions (H62-1, H62-2, H62-4, runtime
// side of H62-3): agent-only durable checkpoint identity,
// parallel-probe reconcile binding, managed conversationId repair
// guard, and unbound site-refused reconcile. Fixtures only; no
// website traffic, nothing dispatched to a real site.
import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { ConversationPool, messageKeys }
  from "../../src/browser/conversations.mjs"

const AGENT = "a".repeat(64)
const page = () => ({ isClosed: () => false, close: async () => {} })

async function checkpointFixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c63a-"))
  const runtime = new BrowserRuntime("duckai", {})
  runtime.checkpointStore = new CheckpointStore({ root })
  return { root, runtime, profile: randomUUID(),
    cleanup: async () => {
      await runtime.dispose().catch(() => {})
      await rm(root, { recursive: true, force: true })
    } }
}

test("H62-1 agent-only checkpoint is findable after restart, "
  + "never served to another model/conversation", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "first" },
      { role: "assistant", content: "ans" },
      { role: "user", content: "second" }]
    const keys = messageKeys(messages)
    const entry = { id: `conv-${randomUUID()}`, answers: 1,
      answerHashes: ["b".repeat(64)], awaitingToolCallId: null }
    const identity = { key: null, agent: AGENT, model: "model-x",
      keys, messages, freshStart: false }
    const cp = await f.runtime.ensureCheckpoint(
      f.profile, identity, entry, keys, messages)
    let cur = await f.runtime.store().transition(
      "duckai", cp.checkpointId, "ready", {},
      { expectedSequence: cp.sequence })
    cur = await f.runtime.store().transition(
      "duckai", cp.checkpointId, "dispatch-pending", {},
      { expectedSequence: cur.sequence })
    expect(cur.phase).toBe("dispatch-pending")
    // Another model / another conversation under the same agent
    // must not inherit this checkpoint (tracker collision).
    expect(await f.runtime.lookupCheckpoint(f.profile,
      { ...identity, model: "model-y" })).toBeNull()
    const otherMessages = [{ role: "user", content: "unrelated" },
      { role: "assistant", content: "other" },
      { role: "user", content: "elsewhere" }]
    expect(await f.runtime.lookupCheckpoint(f.profile,
      { ...identity, keys: messageKeys(otherMessages),
        messages: otherMessages })).toBeNull()
    expect(f.runtime.tracker(f.profile, identity))
      .not.toBe(f.runtime.tracker(f.profile,
        { ...identity, model: "model-y" }))
    // Host restart: in-memory trackers gone, checkpoint remains.
    f.runtime.stallTrackers.clear()
    const after = await f.runtime.lookupCheckpoint(f.profile, identity)
    expect(after?.checkpointId).toBe(cp.checkpointId)
    expect(after.phase).toBe("dispatch-pending")
    // Presented later under the managed conversationId, the same
    // checkpoint alias-matches by model+lineage.
    f.runtime.stallTrackers.clear()
    const managed = await f.runtime.lookupCheckpoint(f.profile,
      { ...identity, key: entry.id })
    expect(managed?.checkpointId).toBe(cp.checkpointId)
  } finally { await f.cleanup() }
})

test("H62-1 legacy checkpoint minted under the managed entry id "
  + "is found by lineage after restart", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "first" },
      { role: "assistant", content: "ans" },
      { role: "user", content: "second" }]
    const keys = messageKeys(messages)
    const legacy = await f.runtime.store().create({
      siteId: "duckai", profileId: f.profile,
      conversationKey: `conv-${randomUUID()}`, agent: AGENT,
      modelId: "model-x", phase: "dispatch-pending",
      messageKeys: keys.slice(0, -1), expectedMessageKeys: keys })
    const identity = { key: null, agent: AGENT, model: "model-x",
      keys, messages, freshStart: false }
    const found = await f.runtime.lookupCheckpoint(f.profile, identity)
    expect(found?.checkpointId).toBe(legacy.checkpointId)
    expect(await f.runtime.lookupCheckpoint(f.profile,
      { ...identity, model: "model-y" })).toBeNull()
  } finally { await f.cleanup() }
})

async function probeFixture(state) {
  const runtime = new BrowserRuntime("duckai", {})
  const profile = randomUUID()
  const pool = runtime.pool(profile)
  const messages = [{ role: "user", content: "probe prompt" }]
  const keys = messageKeys(messages)
  const entry = await pool.create(page(),
    { key: null, agent: "", model: "model-x", keys })
  entry.submitted = true
  pool.markUncertain(keys, { agent: "", entry, model: "model-x" })
  runtime.inspectOnPage = async () => state
  const identity = { keys, agent: "", model: "model-x" }
  return { runtime, profile, pool, entry, keys, identity,
    reconcile: () => runtime.reconcileUncertain(
      profile, identity, "probe prompt", null, null, null) }
}

test("H62-2 parallel reconcile never serves a surplus foreign "
  + "answer", async () => {
  const f = await probeFixture({ answers: 3,
    lastAnswer: "FOREIGN-THREAD-ANSWER", busy: false, errors: 0,
    done: true, challenge: false, composerValue: "" })
  try {
    const error = await f.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-surplus-answer")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.notDispatched).toBeUndefined()
    expect(error.dispatchAttempted).toBeUndefined()
    expect(f.entry.answers).toBe(0)
    expect(f.pool.uncertain.size).toBe(1)
  } finally { await f.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H62-2 parallel reconcile never serves an unbound exact "
  + "answer, serves a bound one", async () => {
  const unbound = await probeFixture({ answers: 1,
    lastAnswer: "FOREIGN-ANSWER", busy: false, errors: 0,
    done: true, challenge: false, composerValue: "",
    promptEcho: { exact: 0, body: 0 } })
  try {
    const error = await unbound.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-answer")
    expect(unbound.entry.answers).toBe(0)
    expect(unbound.pool.uncertain.size).toBe(1)
  } finally { await unbound.runtime.dispose().catch(() => {}) }

  const bound = await probeFixture({ answers: 1,
    lastAnswer: "bound answer", busy: false, errors: 0,
    done: true, challenge: false, composerValue: "",
    promptEcho: { exact: 1, body: 1 } })
  try {
    const out = await bound.reconcile()
    expect(out.text).toBe("bound answer")
    expect(bound.entry.answers).toBe(1)
    expect(bound.pool.uncertain.size).toBe(0)
  } finally { await bound.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H62-3 parallel foreign error banner does not clear the "
  + "uncertain guard; bound banner does", async () => {
  const foreign = await probeFixture({ answers: 0, lastAnswer: null,
    busy: false, errors: 1, done: null, challenge: false,
    composerValue: "someone elses draft",
    promptEcho: { exact: 0, body: 0 } })
  try {
    const error = await foreign.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(foreign.pool.uncertain.size).toBe(1)
    expect(foreign.pool.entries.has(foreign.entry.id)).toBe(true)
  } finally { await foreign.runtime.dispose().catch(() => {}) }

  const bound = await probeFixture({ answers: 0, lastAnswer: null,
    busy: false, errors: 1, done: null, challenge: false,
    composerValue: "", promptEcho: { exact: 1, body: 1 } })
  try {
    expect(await bound.reconcile()).toBeNull()
    expect(bound.pool.uncertain.size).toBe(0)
  } finally { await bound.runtime.dispose().catch(() => {}) }
}, 25_000)

test("H62-3 durable site-refused reconcile without binding "
  + "restores uncertainty; bound refusal stands", async () => {
  const f = await checkpointFixture()
  try {
    const messages = [{ role: "user", content: "hi" }]
    const keys = messageKeys(messages)
    const identity = { key: "session-1", agent: AGENT,
      model: "model-x", keys, messages }
    const seed = async () => {
      let cp = await f.runtime.store().create({
        siteId: "duckai", profileId: f.profile,
        conversationKey: "session-1", agent: AGENT,
        modelId: "model-x", phase: "preflight",
        messageKeys: [], expectedMessageKeys: keys })
      cp = await f.runtime.store().transition(
        "duckai", cp.checkpointId, "ready", {},
        { expectedSequence: cp.sequence })
      cp = await f.runtime.store().transition(
        "duckai", cp.checkpointId, "dispatch-pending", {},
        { expectedSequence: cp.sequence })
      return f.runtime.store().transition(
        "duckai", cp.checkpointId, "dispatched-uncertain", {},
        { expectedSequence: cp.sequence })
    }
    const entry = { answers: 0, answersAtDispatch: 0,
      answerHashes: [] }
    // Foreign thread: error banner, foreign draft, no binding.
    f.runtime.inspectOnPage = async () => ({ answers: 0,
      lastAnswer: null, busy: false, errors: 1, done: null,
      challenge: false, composerValue: "someone elses draft",
      promptEcho: { exact: 0, body: 0 } })
    const foreignCp = await seed()
    const error = await f.runtime.reconcileCheckpoint({
      profile: f.profile, identity, entry, page: page(),
      checkpoint: foreignCp, prompt: "hi" }).catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(error.dispatchState).toBe("uncertain")
    const restored = await f.runtime.store().load(
      "duckai", foreignCp.checkpointId)
    expect(restored.phase).toBe("dispatched-uncertain")
    // Bound banner (prompt echo): refusal stands, binding named.
    f.runtime.inspectOnPage = async () => ({ answers: 0,
      lastAnswer: null, busy: false, errors: 1, done: null,
      challenge: false, composerValue: "",
      promptEcho: { exact: 1, body: 1 } })
    const boundCp = await seed()
    const out = await f.runtime.reconcileCheckpoint({
      profile: f.profile, identity, entry, page: page(),
      checkpoint: boundCp, prompt: "hi" })
    expect(out.outcome).toBe("site-refused")
    expect(out.binding).toBe("prompt-echo")
    expect(out.checkpoint.phase).toBe("failed-resumable")
  } finally { await f.cleanup() }
}, 25_000)

test("H62-4 managed conversationId cannot bypass the "
  + "repair-exhaustion guard", async () => {
  const f = await checkpointFixture()
  try {
    const pool = f.runtime.pool(f.profile)
    const m1 = [{ role: "user", content: "first" }]
    const k1 = messageKeys(m1)
    const entry = await pool.create(page(),
      { key: "session-1", agent: AGENT, model: "model-x", keys: k1 })
    pool.complete(entry, k1, "answer-one")
    const m2 = [...m1, { role: "assistant", content: "answer-one" },
      { role: "user", content: "second" }]
    const k2 = messageKeys(m2)
    entry.repairExhaustedKeys = [...k2]
    entry.repairExhaustedCode = "BROWSER_TOOL_CALL_INVALID"
    let dispatched = false
    f.runtime.sendTurn = async () => {
      dispatched = true
      return "MUST NOT DISPATCH"
    }
    const error = await f.runtime.chatTurn(f.profile,
      { model: "model-x", messages: m2 }, null,
      { key: entry.id, agent: AGENT }).catch((e) => e)
    expect(error.message).toContain("repair attempts were exhausted")
    expect(error.repairExhausted).toBe(true)
    expect(dispatched).toBe(false)
    expect(entry.busy).toBe(false)
  } finally { await f.cleanup() }
}, 25_000)
