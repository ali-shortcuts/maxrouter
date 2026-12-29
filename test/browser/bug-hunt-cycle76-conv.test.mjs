// Bug-hunt cycle 76 fixer lane B (conversations): H75-3, H75-6.
// H75-3: complete() accepted a near-match completion (effective
// keys one longer/shorter than the uncertain turn's guard keys)
// but clearUncertain only removed exact-key guards, so the guard
// stayed in place while a continuation then claimed the entry
// with the unresolved guard still attached. A validated
// completion now clears its own entry's near-match (and
// compaction-alias) guard; other entries'/unknown/unrelated
// guards survive.
// H75-6: claim eviction (and stale retire/create eviction) awaited
// retire(), which awaited page.close() unbounded, so one hung tab
// close hung the claim forever. Every awaited page close in the
// pool is now bounded, records an exact diagnostic, and the
// already-retired entry never blocks the claim past the bound.
// Fixtures only; no browser, no website traffic, no live proof.
import { describe, expect, test as bunTest } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { ConversationPool, PAGE_CLOSE_TIMEOUT_MS, messageKeys }
  from "../../src/browser/conversations.mjs"

const page = (closeImpl) => ({
  closed: false,
  isClosed() { return this.closed },
  async close() {
    if (closeImpl) return closeImpl(this)
    this.closed = true
  }
})
const hangingPage = () => page(() => new Promise(() => {}))
const first = [{ role: "user", content: "hello" }]
const keys = messageKeys(first)
const staleKeys = messageKeys([{ role: "user", content: "stale" }])

async function entryFor(pool, { key = "session-a", model = "model-a",
  entryPage = page(), entryKeys = keys } = {}) {
  return pool.create(entryPage, { key, agent: "", model, keys: entryKeys },
    { ownPage: true })
}
// Fail fast instead of hanging the suite on the pre-fix code.
async function within(promise, ms = 2_000) {
  let timer
  const outcome = await Promise.race([
    Promise.resolve(promise).then(
      (value) => ({ settled: true, value }),
      (error) => ({ settled: true, error })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ settled: false }), ms)
    })
  ])
  clearTimeout(timer)
  expect(outcome.settled).toBe(true)
  if (outcome.error) throw outcome.error
  return outcome.value
}

describe("H75-3 near-match completion clears its own uncertain guard", () => {
  test("effective keys one longer than the guard clear it; continuation then claims cleanly", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool)
    entry.busy = true
    entry.submitted = true
    entry.inFlightKeys = [...keys]
    pool.markUncertain(keys, { agent: "", entry, model: null })
    const effective = [...keys, messageKeys([{ role: "user", content: "extra" }])[0]]
    pool.complete(entry, effective, "landed answer")
    expect(pool.uncertain.size).toBe(0)
    expect(pool.isUncertainEntry(entry)).toBe(false)
    expect(pool.pageHasUncertain(entry.page)).toBe(false)
    expect(pool.lastUncertainClearDiagnostic?.innerStage)
      .toBe("reconcile-uncertain")
    expect(pool.lastUncertainClearDiagnostic?.where).toBe("complete")
    expect(pool.lastUncertainClearDiagnostic?.nextStep.length)
      .toBeGreaterThan(0)
    entry.busy = false
    entry.submitted = false
    const follow = [...entry.expected, "next-user-key"]
    const handle = await pool.claim({ key: "session-a", agent: "",
      model: "model-a", keys: follow,
      messages: [...first, { role: "user", content: "extra" },
        { role: "assistant", content: "landed answer" },
        { role: "user", content: "next" }] })
    expect(handle.kind).toBe("entry")
    expect(pool.uncertain.size).toBe(0)
    handle.release()
  })

  test("completion keys one shorter than the guard clear it", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool)
    entry.submitted = true
    const guardKeys = [...keys, "effective-extra-key"]
    entry.inFlightKeys = [...guardKeys]
    pool.markUncertain(guardKeys, { agent: "", entry, model: null })
    pool.complete(entry, keys, "landed answer")
    expect(pool.uncertain.size).toBe(0)
    expect(pool.isUncertainEntry(entry)).toBe(false)
    expect(entry.answers).toBe(1)
  })

  test("compaction-alias completion clears the alias guard", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool)
    entry.submitted = true
    const original = ["orig-1", "orig-2", "orig-3"]
    const effective = ["compacted-1"]
    entry.compactionAlias = { originalKeys: original, effectiveKeys: effective }
    pool.markUncertain(original, { agent: "", entry, model: null })
    pool.complete(entry, effective, "landed answer")
    expect(pool.uncertain.size).toBe(0)
    expect(pool.isUncertainEntry(entry)).toBe(false)
  })

  test("other-entry, unknown and unrelated same-entry guards survive", async () => {
    const pool = new ConversationPool()
    const entry = await entryFor(pool)
    const other = await entryFor(pool, { key: "session-b" })
    entry.submitted = true
    entry.inFlightKeys = [...keys]
    pool.markUncertain(keys, { agent: "", entry, model: null })
    pool.markUncertain(keys, { agent: "", entry: other, model: null })
    pool.markUncertain(staleKeys, { agent: "", entry, model: null })
    pool.markUncertain(keys)
    pool.complete(entry, [...keys, "effective-extra-key"], "landed answer")
    // Only this entry's near-match guard cleared.
    expect(pool.uncertain.size).toBe(3)
    expect(pool.isUncertainEntry(other)).toBe(true)
    expect(pool.hasUncertainTranscript(keys, "")).toBe(true)
    expect(pool.hasUncertainTranscript(staleKeys, "")).toBe(true)
  })
})

describe("H75-6 awaited page.close is bounded", () => {
  test("claim eviction proceeds past a hung close with exact diagnostic", async () => {
    const pool = new ConversationPool({ maximum: 1, closeTimeoutMs: 25 })
    const oldPage = hangingPage()
    const old = await entryFor(pool, { entryPage: oldPage })
    pool.complete(old, keys, "first answer")
    const handle = await within(pool.claim({ key: "session-b", agent: "",
      model: "model-a", keys: staleKeys,
      messages: [{ role: "user", content: "stale" }], freshStart: true }))
    expect(handle.kind).toBe("reservation")
    expect(pool.entries.has(old.id)).toBe(false)
    expect(pool.pageCloseTimeouts).toBe(1)
    const diagnostic = pool.lastPageCloseDiagnostic
    expect(diagnostic.innerStage).toBe("conversation-closed")
    expect(diagnostic.where).toContain("retire")
    expect(diagnostic.why).toContain("page.close")
    expect(diagnostic.why).toContain("25")
    expect(diagnostic.nextStep.length).toBeGreaterThan(0)
    expect(pool.claimCounts().pageCloseTimeouts).toBe(1)
    handle.attach(page())
    handle.release()
  })

  test("retire, discard, sweep and dispose never hang on close", async () => {
    const pool = new ConversationPool({ closeTimeoutMs: 25, idleMs: 0 })
    const retired = await entryFor(pool, { entryPage: hangingPage() })
    pool.complete(retired, keys, "answer")
    expect(await within(pool.retire(retired))).toBe(true)

    const discarded = await entryFor(pool, { key: "session-b",
      entryPage: hangingPage() })
    await within(pool.discardUnsubmitted(discarded))
    expect(pool.entries.has(discarded.id)).toBe(false)

    pool.releaseWarm(hangingPage())
    pool.releaseWarm(hangingPage())
    await within(pool.sweep())
    expect(pool.warmPages.size).toBe(0)

    pool.releaseWarm(hangingPage())
    await within(pool.dispose())
    expect(pool.warmPages.size).toBe(0)
    expect(pool.pageCloseTimeouts).toBeGreaterThanOrEqual(4)
  })

  test("rejecting, throwing and normal closes settle without a timeout", async () => {
    const pool = new ConversationPool({ closeTimeoutMs: 25 })
    const rejecting = await entryFor(pool, {
      entryPage: page(async () => { throw new Error("close failed") }) })
    pool.complete(rejecting, keys, "answer")
    expect(await within(pool.retire(rejecting))).toBe(true)
    expect(pool.lastPageCloseDiagnostic.why).toContain("page.close")
    expect(pool.pageCloseTimeouts).toBe(0)

    const normalPage = page()
    const normal = await entryFor(pool, { key: "session-b",
      entryPage: normalPage })
    pool.complete(normal, keys, "answer")
    expect(await within(pool.retire(normal))).toBe(true)
    expect(normalPage.closed).toBe(true)
    expect(pool.pageCloseTimeouts).toBe(0)
  })

  test("close bound is sanitized and capped", () => {
    expect(new ConversationPool().closeTimeoutMs).toBe(PAGE_CLOSE_TIMEOUT_MS)
    expect(new ConversationPool({ closeTimeoutMs: 0 }).closeTimeoutMs)
      .toBe(PAGE_CLOSE_TIMEOUT_MS)
    expect(new ConversationPool({ closeTimeoutMs: Number.NaN }).closeTimeoutMs)
      .toBe(PAGE_CLOSE_TIMEOUT_MS)
    expect(new ConversationPool({ closeTimeoutMs: 10 ** 9 }).closeTimeoutMs)
      .toBeLessThanOrEqual(30_000)
  })
})
