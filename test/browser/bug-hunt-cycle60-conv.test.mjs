// Bug hunt cycle 60 regression (conversations):
// H59-2: a second uncertain turn with the same transcript/agent/
// model scope overwrote the first turn's replay guard in
// markUncertain, erasing its quarantine; the second turn's
// completion then cleared the only guard while the first turn was
// still unresolved (duplicate send). Guards now accumulate per
// turn/entry and clearing resolves one turn only.
// H59-3: pool.complete() cleared the uncertain guard before
// validating the result, so an empty/null/malformed answer or
// stale/empty keys erased the guard (and half-recorded the
// entry) with no valid landed answer. Completion now validates
// keys, answer, assistant message and turn identity first; a
// refused completion mutates nothing and keeps the guard.
// Fixtures only; no browser, no website traffic.
import { describe, expect, test as bunTest } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { ConversationPool, messageKeys }
  from "../../src/browser/conversations.mjs"

const page = () => ({ closed: false, isClosed() { return this.closed },
  async close() { this.closed = true } })
const first = [{ role: "user", content: "hello" }]
const keys = messageKeys(first)
const staleKeys = messageKeys([{ role: "user", content: "stale" }])

async function entryFor(pool, { key = null, model = "model-a",
  entryKeys = keys } = {}) {
  return pool.create(page(), { key, agent: "", model, keys: entryKeys },
    { ownPage: true })
}
const throws = (fn) => {
  let error = null
  try { fn() } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

describe("H59-2 uncertain guards accumulate per turn", () => {
  test("second same-scope uncertain turn does not erase the first guard", async () => {
    const pool = new ConversationPool()
    const a = await entryFor(pool, { key: "session-a" })
    const b = await entryFor(pool, { key: "session-b" })
    pool.markUncertain(keys, { agent: "", entry: a, model: null })
    pool.markUncertain(keys, { agent: "", entry: b, model: null })
    expect(pool.uncertain.size).toBe(2)
    expect(pool.isUncertainEntry(a)).toBe(true)
    expect(pool.isUncertainEntry(b)).toBe(true)
    expect(pool.pageHasUncertain(a.page)).toBe(true)
    // Earliest unresolved turn reconciles first.
    expect(pool.uncertainRecord(keys, "", "model-a")?.entryId).toBe(a.id)
    // The second turn completing clears only its own guard; the
    // first turn still blocks replay of the transcript.
    pool.complete(b, keys, "answer for b")
    expect(pool.uncertain.size).toBe(1)
    expect(pool.isUncertainEntry(a)).toBe(true)
    expect(pool.hasUncertainTranscript(keys, "")).toBe(true)
    expect(() => pool.find({ key: "session-c", agent: "",
      model: "model-a", keys, freshStart: true }))
      .toThrow("BROWSER_TURN_UNCERTAIN")
    // The first turn's own landed completion finally clears it.
    pool.complete(a, keys, "answer for a")
    expect(pool.uncertain.size).toBe(0)
  })

  test("model-scoped probe guards accumulate and clear one turn at a time", async () => {
    const pool = new ConversationPool()
    const a = await entryFor(pool)
    const b = await entryFor(pool)
    pool.markUncertain(keys, { agent: "", entry: a, model: "model-a" })
    pool.markUncertain(keys, { agent: "", entry: b, model: "model-a" })
    expect(pool.uncertain.size).toBe(2)
    expect(pool.uncertainRecord(keys, "", "model-a")?.entryId).toBe(a.id)
    // Scope-only clear (runtime reconciliation) resolves one turn.
    pool.clearUncertain(keys, "", "model-a")
    expect(pool.uncertain.size).toBe(1)
    expect(pool.uncertainRecord(keys, "", "model-a")?.entryId).toBe(b.id)
    expect(pool.isUncertainEntry(b)).toBe(true)
    pool.clearUncertain(keys, "", "model-a")
    expect(pool.uncertain.size).toBe(0)
  })

  test("re-marking the same entry in the same scope replaces only its own record", async () => {
    const pool = new ConversationPool()
    const a = await entryFor(pool, { key: "session-a" })
    const b = await entryFor(pool, { key: "session-b" })
    pool.markUncertain(keys, { agent: "", entry: a, model: null })
    pool.markUncertain(keys, { agent: "", entry: b, model: null })
    pool.markUncertain(keys, { agent: "", entry: a, model: null })
    expect(pool.uncertain.size).toBe(2)
    expect(pool.isUncertainEntry(a)).toBe(true)
    expect(pool.isUncertainEntry(b)).toBe(true)
  })

  test("unknown-turn guards accumulate and survive another entry's completion", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool, { key: "session-a" })
    pool.markUncertain(keys)
    pool.markUncertain(keys)
    expect(pool.uncertain.size).toBe(2)
    pool.complete(entry, keys, "landed answer")
    // The completing entry owns neither unknown guard.
    expect(pool.uncertain.size).toBe(2)
    expect(pool.hasUncertainTranscript(keys, "")).toBe(true)
  })
})

describe("H59-3 complete validates before clearing the guard", () => {
  test("empty, null and malformed answers keep the guard and record nothing", async () => {
    for (const bad of ["", "   ", null, undefined, 42, {}]) {
      const pool = new ConversationPool()
      const entry = await entryFor(pool, { key: "session-a" })
      pool.markUncertain(keys, { agent: "", entry, model: null })
      const error = throws(() => pool.complete(entry, keys, bad))
      expect(error.message).toStartWith("BROWSER_CONVERSATION_CONFLICT")
      expect(error.innerStage).toBe("conflict-completion-state")
      expect(error.dispatchAttempted).toBe(false)
      expect(typeof error.nextStep).toBe("string")
      expect(error.nextStep.length).toBeGreaterThan(0)
      expect(pool.uncertain.size).toBe(1)
      expect(pool.isUncertainEntry(entry)).toBe(true)
      expect(entry.answers).toBe(0)
      expect(entry.answer).toBe("")
      expect(entry.request).toEqual([])
      expect(entry.expected).toEqual([])
    }
  })

  test("empty and malformed keys keep the guard and record nothing", async () => {
    for (const badKeys of [[], null, undefined, "keys", [""], [null], [42]]) {
      const pool = new ConversationPool()
      const entry = await entryFor(pool, { key: "session-a" })
      pool.markUncertain(keys, { agent: "", entry, model: null })
      const error = throws(() => pool.complete(entry, badKeys, "answer"))
      expect(error.innerStage).toBe("conflict-completion-state")
      expect(pool.uncertain.size).toBe(1)
      expect(entry.answers).toBe(0)
      expect(entry.request).toEqual([])
    }
  })

  test("malformed assistant message keeps the guard and record nothing", async () => {
    for (const bad of [null, {}, { role: "user", content: "x" },
      { role: "assistant", content: "" },
      { role: "assistant", content: null },
      { role: "assistant", content: 42 }]) {
      const pool = new ConversationPool()
      const entry = await entryFor(pool, { key: "session-a" })
      pool.markUncertain(keys, { agent: "", entry, model: null })
      const error = throws(() => pool.complete(entry, keys, "answer", bad))
      expect(error.innerStage).toBe("conflict-completion-state")
      expect(pool.uncertain.size).toBe(1)
      expect(entry.answers).toBe(0)
      expect(entry.request).toEqual([])
    }
  })

  test("stale keys on an idle uncertain entry keep the guard", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool, { key: "session-a" })
    entry.submitted = true
    pool.markUncertain(keys, { agent: "", entry, model: null })
    const error = throws(() => pool.complete(entry, staleKeys, "stale answer"))
    expect(error.message).toStartWith("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-completion-state")
    expect(error.nextStep).toContain("nothing was recorded, cleared or dispatched")
    expect(pool.uncertain.size).toBe(1)
    expect(entry.answers).toBe(0)
    expect(entry.answer).toBe("")
    // The real turn's landed answer still completes and clears.
    pool.complete(entry, keys, "landed answer")
    expect(pool.uncertain.size).toBe(0)
    expect(entry.answers).toBe(1)
    expect(entry.answer).toBe("landed answer")
  })

  test("stale branch after a completed turn keeps history and guard", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool, { key: "session-a" })
    pool.complete(entry, keys, "first answer")
    const branch = messageKeys([...first,
      { role: "assistant", content: "different answer" },
      { role: "user", content: "next" }])
    const follow = messageKeys([...first,
      { role: "assistant", content: "first answer" },
      { role: "user", content: "next" }])
    // The expected continuation is the uncertain turn; a stale
    // branch completion must not record over it or clear its guard.
    pool.markUncertain(follow, { agent: "", entry, model: null })
    const error = throws(() => pool.complete(entry, branch, "branch answer"))
    expect(error.innerStage).toBe("conflict-completion-state")
    expect(pool.uncertain.size).toBe(1)
    expect(entry.answers).toBe(1)
    expect(entry.answer).toBe("first answer")
    // The exact expected continuation still completes and clears.
    pool.complete(entry, follow, "second answer")
    expect(pool.uncertain.size).toBe(0)
    expect(entry.answers).toBe(2)
    expect(entry.answer).toBe("second answer")
  })

  test("tool-call assistant message with null content still completes", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool, { key: "session-a" })
    pool.markUncertain(keys, { agent: "", entry, model: null })
    const call = { id: "call_1", type: "function",
      function: { name: "read_file", arguments: "{}" } }
    pool.complete(entry, keys, "tool marker",
      { role: "assistant", content: null, tool_calls: [call] })
    expect(pool.uncertain.size).toBe(0)
    expect(entry.awaitingToolCallId).toBe("call_1")
    expect(entry.answers).toBe(1)
  })
})
