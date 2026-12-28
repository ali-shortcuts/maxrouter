// Bug-hunt cycle 2, finding D1: ConversationPool.clearUncertain was
// unscoped. It always deleted the transcript-wide fingerprint plus
// the model-scoped key, so one turn completing or reconciling
// deleted another turn's uncertain guard for the same transcript
// and permitted a duplicate send. Clearing must match the exact
// keys, agent and model scope of the owning turn only.
// Fixtures only; no browser, no website traffic.
import { test } from "node:test"
import assert from "node:assert/strict"
import { ConversationPool, messageKeys } from "../../src/browser/conversations.mjs"

const page = () => ({ closed: false, isClosed() { return this.closed }, async close() { this.closed = true } })
const first = [{ role: "user", content: "hello" }]
const keys = messageKeys(first)
const otherKeys = messageKeys([{ role: "user", content: "different" }])
const agentA = "a".repeat(64)
const agentB = "b".repeat(64)

async function entryFor(pool, { agent = "", model = "model-a", entryKeys = keys } = {}) {
  return pool.create(page(), { key: null, agent, model, keys: entryKeys }, { ownPage: true })
}

test("D1: clearing one model leaves another model's scoped guard intact", async () => {
  const pool = new ConversationPool()
  const a = await entryFor(pool, { model: "model-a" })
  const b = await entryFor(pool, { model: "model-b" })
  pool.markUncertain(keys, { agent: "", entry: a, model: "model-a" })
  pool.markUncertain(keys, { agent: "", entry: b, model: "model-b" })
  pool.clearUncertain(keys, "", "model-b")
  assert.equal(pool.uncertainRecord(keys, "", "model-b"), null)
  assert.equal(pool.uncertainRecord(keys, "", "model-a")?.entryId, a.id)
  assert.equal(pool.hasUncertainTranscript(keys, ""), true)
})

test("D1: a probe clearing its own guard does not delete a keyed turn's unscoped guard", async () => {
  const pool = new ConversationPool()
  const keyed = await entryFor(pool, { model: "model-a" })
  const probe = await entryFor(pool, { model: "model-b" })
  // Keyed/agent turn: transcript-wide guard (model null at mark).
  pool.markUncertain(keys, { agent: "", entry: keyed, model: null })
  pool.markUncertain(keys, { agent: "", entry: probe, model: "model-b" })
  // Probe reconciles/completes and clears with its concrete model.
  pool.clearUncertain(keys, "", "model-b")
  assert.equal(pool.uncertainRecord(keys, "", "model-b")?.entryId, keyed.id)
  assert.equal(pool.hasUncertainTranscript(keys, ""), true)
  // The keyed turn's own clearing (its model) removes its guard.
  pool.clearUncertain(keys, "", "model-a")
  assert.equal(pool.uncertainRecord(keys, "", "model-a"), null)
  assert.equal(pool.uncertain.size, 0)
})

test("D1: other agent and other transcript guards survive clearing", async () => {
  const pool = new ConversationPool()
  const own = await entryFor(pool, { agent: agentA, model: "model-a" })
  const otherAgent = await entryFor(pool, { agent: agentB, model: "model-a" })
  const otherTranscript = await entryFor(pool, { agent: agentA, model: "model-a", entryKeys: otherKeys })
  pool.markUncertain(keys, { agent: agentA, entry: own, model: "model-a" })
  pool.markUncertain(keys, { agent: agentB, entry: otherAgent, model: "model-a" })
  pool.markUncertain(otherKeys, { agent: agentA, entry: otherTranscript, model: "model-a" })
  pool.clearUncertain(keys, agentA, "model-a")
  assert.equal(pool.uncertainRecord(keys, agentA, "model-a"), null)
  assert.equal(pool.uncertainRecord(keys, agentB, "model-a")?.entryId, otherAgent.id)
  assert.equal(pool.uncertainRecord(otherKeys, agentA, "model-a")?.entryId, otherTranscript.id)
  assert.equal(pool.uncertain.size, 2)
})

test("D1: null model clears only the unscoped guard, never a scoped one", async () => {
  const pool = new ConversationPool()
  const keyed = await entryFor(pool, { model: "model-a" })
  const probe = await entryFor(pool, { model: "model-a" })
  pool.markUncertain(keys, { agent: "", entry: keyed, model: null })
  pool.markUncertain(keys, { agent: "", entry: probe, model: "model-a" })
  pool.clearUncertain(keys, "", null)
  assert.equal(pool.uncertainRecord(keys, "", "model-a")?.entryId, probe.id)
  assert.equal(pool.uncertain.size, 1)
})

test("D1: an unscoped guard with unknown owner model fails closed on model clearing", () => {
  const pool = new ConversationPool()
  pool.markUncertain(keys)
  pool.clearUncertain(keys, "", "model-a")
  assert.notEqual(pool.uncertainRecord(keys, "", "model-a"), null)
  // Explicit unscoped clearing still removes it.
  pool.clearUncertain(keys, "", null)
  assert.equal(pool.uncertain.size, 0)
})

test("D1: completion clears only the completing entry's guard", async () => {
  const pool = new ConversationPool()
  const uncertainEntry = await entryFor(pool, { model: "model-a" })
  const completing = await entryFor(pool, { model: "model-b" })
  pool.markUncertain(keys, { agent: "", entry: uncertainEntry, model: null })
  // A different model completing the same transcript must not
  // delete the uncertain turn's guard.
  pool.complete(completing, keys, "answer")
  assert.equal(pool.uncertainRecord(keys, "", "model-a")?.entryId, uncertainEntry.id)
  // The owning entry completing clears its own guard.
  pool.complete(uncertainEntry, keys, "landed answer")
  assert.equal(pool.uncertain.size, 0)
})

test("D1: empty keys clear only an empty-keys guard; non-array keys clear nothing", async () => {
  const pool = new ConversationPool()
  const emptyEntry = await entryFor(pool, { model: "model-a", entryKeys: [] })
  const normalEntry = await entryFor(pool, { model: "model-a" })
  pool.markUncertain([], { agent: "", entry: emptyEntry, model: "model-a" })
  pool.markUncertain(keys, { agent: "", entry: normalEntry, model: "model-a" })
  pool.clearUncertain(undefined, "", "model-a")
  pool.clearUncertain(null, "", null)
  assert.equal(pool.uncertain.size, 2)
  pool.clearUncertain([], "", "model-a")
  assert.equal(pool.uncertainRecord([], "", "model-a"), null)
  assert.equal(pool.uncertainRecord(keys, "", "model-a")?.entryId, normalEntry.id)
  assert.equal(pool.uncertain.size, 1)
})
