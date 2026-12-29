import { test, expect } from "bun:test"
import { ConversationPool, messageKeys, conversationScope, CONVERSATION_HEADER } from "../../src/browser/conversations.mjs"
import { navigateSite } from "../../src/browser/navigation.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
const page = () => ({ closed: false, isClosed() { return this.closed }, async close() { this.closed = true } })
const first = [{ role: "user", content: "hello" }]
const follow = [...first, { role: "assistant", content: "answer" }, { role: "user", content: "next" }]
const identity = (messages, key = "host-session") => ({ key, agent: "", model: "model", keys: messageKeys(messages), messages })
async function completed(pool, key = "host-session") {
  const entry = await pool.create(page(), identity(first, key))
  pool.complete(entry, messageKeys(first), "answer")
  return entry
}
test("one conversation ID for exact continuation and idempotent retry", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool)
  expect(pool.find(identity(follow)).entry.id).toBe(entry.id)
  expect(pool.find(identity(first)).cached).toBe(true)
  expect(pool.find(identity(follow, entry.id)).entry.id).toBe(entry.id)
  expect(pool.entries.size).toBe(1)
})
test("safe prefix inference works without host ID; duplicate initial requests require an ID", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool, null)
  expect(pool.find(identity(follow, null)).entry).toBe(entry)
  expect(() => pool.find(identity(first, null))).toThrow("BROWSER_CONVERSATION_ID_REQUIRED")
})
test("branch, changed model and agent cannot silently reuse a conversation", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool)
  expect(() => pool.find(identity([{ role: "user", content: "edited" }]))).toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(() => pool.find({ ...identity(follow), model: "different" })).toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(() => pool.find({ ...identity(follow, entry.id), agent: "a".repeat(64) })).toThrow("BROWSER_CONVERSATION_CONFLICT")
})
test("account pools never share conversations, even with identical host IDs", async () => {
  const a = new ConversationPool(), b = new ConversationPool()
  const ea = await completed(a), eb = await completed(b)
  expect(ea.id).not.toBe(eb.id)
  expect(() => b.find(identity(follow, ea.id))).toThrow("BROWSER_CONVERSATION_CLOSED")
})
test("LRU eviction bounds tabs and refuses silent reopening of evicted IDs", async () => {
  const pool = new ConversationPool({ maximum: 1 })
  const old = await completed(pool)
  const next = await completed(pool, "other-session")
  expect(old.page.closed).toBe(true)
  expect(pool.entries.size).toBe(1)
  expect(next.page.closed).toBe(false)
  expect(() => pool.find(identity(follow))).toThrow("BROWSER_CONVERSATION_CLOSED")
  expect(() => pool.find(identity(follow, old.id))).toThrow("BROWSER_CONVERSATION_CLOSED")
})
test("idle tabs close, explicit close is scoped, and URLs/history are not persisted", async () => {
  let now = 100
  const pool = new ConversationPool({ idleMs: 10, clock: () => now })
  const entry = await completed(pool)
  expect(await pool.close(entry.id, "wrong-agent")).toBe(false)
  now = 120
  await pool.sweep()
  expect(entry.page.closed).toBe(true)
  expect(entry.answer).toBe("")
  expect(pool.entries.size).toBe(0)
  const second = await completed(pool, "new-session")
  expect(await pool.close(second.id)).toBe(true)
})
test("uncertain no-ID turn is never automatically replayed", () => {
  const pool = new ConversationPool()
  pool.markUncertain(messageKeys(first))
  expect(() => pool.find(identity(first, null))).toThrow("BROWSER_TURN_UNCERTAIN")
})
test("host scope validates and never treats request URLs as conversation identities", () => {
  expect(conversationScope(new Headers({ [CONVERSATION_HEADER]: "session-1" }))).toEqual({ key: "session-1", agent: "" })
  expect(conversationScope(new Headers(), { conversation_id: "conv-local" }).key).toBe("conv-local")
  expect(() => conversationScope(new Headers(), { conversation_id: "https://evil.test/" })).toThrow("BROWSER_INVALID_CONVERSATION")
  expect(() => conversationScope(new Headers({ [CONVERSATION_HEADER]: "one" }), { conversation_id: "two" })).toThrow()
})
test("even no-ID repeats of a closed initial turn cannot silently create extra chats", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool, null)
  await pool.retire(entry)
  expect(() => pool.find(identity(first, null))).toThrow("BROWSER_CONVERSATION_CLOSED")
  expect(pool.closedRequests.size).toBe(1)
})

test("conversation retains ordered answer hashes only, and clears them on retirement", async () => {
  const { digest } = await import("../../src/browser/conversations.mjs")
  const pool = new ConversationPool()
  const entry = await completed(pool)
  pool.complete(entry, messageKeys(follow), "second answer")
  expect(entry.answerHashes).toEqual([digest("answer"), digest("second answer")])
  expect(entry.answerHashes.length).toBe(entry.answers)
  expect(entry.answerHash).toBe(entry.answerHashes.at(-1))
  await pool.retire(entry)
  expect(entry.answerHashes).toEqual([])
  expect(entry.answer).toBe("")
})

test("a changed host ID or model cannot replay the same agent's uncertain turn", () => {
  const pool = new ConversationPool()
  const agent = "a".repeat(64)
  pool.markUncertain(messageKeys(first), { agent })
  for (const key of [null, "replacement-host-id"]) {
    for (const model of ["model", "other-model"]) {
      expect(() => pool.find({ ...identity(first, key), agent, model })).toThrow("BROWSER_TURN_UNCERTAIN")
    }
  }
  expect(pool.find({ ...identity(first, "independent-host-id"), agent: "b".repeat(64) })).toBeNull()
})

test("closed no-ID request guards do not contaminate an independent agent namespace", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool, null)
  await pool.retire(entry)
  expect(() => pool.find(identity(first, null))).toThrow("BROWSER_CONVERSATION_CLOSED")
  expect(pool.find({ ...identity(first, null), agent: "b".repeat(64) })).toBeNull()
})

test("all supplied conversation aliases must be independently valid and agree", () => {
  const primary = { [CONVERSATION_HEADER]: "session-one" }
  expect(() => conversationScope(new Headers({ ...primary, "x-opencode-session": "session-two" }))).toThrow("BROWSER_INVALID_CONVERSATION")
  expect(() => conversationScope(new Headers({ ...primary, "x-opencode-session": "" }))).toThrow("BROWSER_INVALID_CONVERSATION")
  for (const conversation_id of ["", false, 0, {}, "different"]) {
    expect(() => conversationScope(new Headers(primary), { conversation_id })).toThrow("BROWSER_INVALID_CONVERSATION")
  }
  expect(conversationScope(new Headers({ ...primary, "x-opencode-session": "session-one" }), { conversation_id: "session-one" }).key).toBe("session-one")
})

test("ordinary host keys beginning conv- work without impersonating generated UUID conversation IDs", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool, "conv-host-session")
  expect(pool.find(identity(follow, "conv-host-session")).entry).toBe(entry)
  expect(() => pool.find(identity(first, "conv-11111111-1111-4111-8111-111111111111"))).toThrow("BROWSER_CONVERSATION_CLOSED")
})

test("an already completed explicit-ID cache can still be read without dispatch after uncertainty elsewhere", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool)
  pool.markUncertain(messageKeys(first))
  expect(pool.find(identity(first, entry.id)).cached).toBe(true)
})

// One physical connected tab can carry only one live website conversation.
// Retained exact-ID caches are local answers, never permission to resume an
// overwritten DOM or to replay a timed-out request under another model.
test("legacy shared page reuse retires completed entry instead of detaching it", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const shared = page()
  const a = await pool.create(shared, identity(first, "a"))
  pool.complete(a, messageKeys(first), "answer")
  pool.detachPage(shared)
  expect(a.detached).toBeUndefined()
  expect(pool.find(identity(follow, a.id)).entry).toBe(a)
  const b = await pool.create(shared, identity(first, "b"))
  pool.complete(b, messageKeys(first), "answer")
  // The completed entry that owned the reused tab is remembered
  // closed, never detached-and-resumable on overwritten DOM.
  expect(pool.entries.has(a.id)).toBe(false)
  expect(() => pool.find(identity(follow, a.id))).toThrow("BROWSER_CONVERSATION_CLOSED")
  expect(pool.find(identity(follow, b.id)).entry).toBe(b)
  expect(shared.closed).toBe(false)
  await pool.close(b.id)
  expect(shared.closed).toBe(false)
})
test("shared-page successful model probes do not collide across models, including cache eviction", async () => {
  const pool = new ConversationPool({ sharedPage: true, maximum: 1 })
  const shared = page()
  for (let i = 0; i < 10; i++) {
    const probe = { ...identity(first, null), model: `model-${i}` }
    expect(pool.find(probe)).toBeNull()
    const entry = await pool.create(shared, probe)
    pool.complete(entry, messageKeys(first), "answer")
  }
  expect(shared.closed).toBe(false)
  expect(pool.entries.size).toBe(1)
  expect(() => pool.find({ ...identity(first, null), model: "model-0" })).toThrow("BROWSER_CONVERSATION_CLOSED")
  pool.markUncertain(messageKeys(first))
  expect(() => pool.find({ ...identity(first, "other"), model: "model-10" })).toThrow("BROWSER_TURN_UNCERTAIN")
})

test("discarding a first request rejected before Send releases its reusable scope without recording it closed", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const shared = page()
  const initial = identity(first, "safe-preflight-retry")
  const entry = await pool.create(shared, initial)
  await pool.discardUnsubmitted(entry)
  expect(pool.entries.size).toBe(0)
  expect(pool.usedScopes.size).toBe(0)
  expect(pool.closedRequests.size).toBe(0)
  expect(shared.closed).toBe(false)
  expect(pool.find(initial)).toBeNull()
  const retry = await pool.create(shared, initial)
  expect(retry.scope).toBe(entry.scope)
  retry.submitted = true
  await expect(pool.discardUnsubmitted(retry)).rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(pool.entries.has(retry.id)).toBe(true)
  retry.submitted = false
  await pool.discardUnsubmitted(retry)
})

test("shared-page idle expiry retires metadata without closing the connected page", async () => {
  let now = 0
  const pool = new ConversationPool({ sharedPage: true, idleMs: 50, clock: () => now })
  const shared = page()
  const entry = await pool.create(shared, identity(first, "idle"))
  pool.complete(entry, messageKeys(first), "answer")
  now = 51
  await pool.sweep()
  expect(pool.entries.size).toBe(0)
  expect(shared.closed).toBe(false)
  expect(() => pool.find(identity(first, entry.id))).toThrow("BROWSER_CONVERSATION_CLOSED")
})

// Owner report 2026-12-14: pressing host "Test models" again failed every
// model instantly. A keyless request with no assistant history is a fresh
// start (model-test probe / retest): duplicate/closed initial-request
// guards must not brick it. The runtime opts in explicitly; the strict
// default, keyed semantics, continuation guards and the uncertain-turn
// guard are unchanged.
test("keyless fresh-start repeat starts a new conversation; strict default still requires an ID", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const shared = page()
  const probe = { ...identity(first, null), freshStart: true }
  expect(pool.find(probe)).toBeNull()
  const entry = await pool.create(shared, probe)
  pool.complete(entry, messageKeys(first), "answer")
  // Retest of the same model with the same probe: fresh start, not bricked.
  expect(pool.find(probe)).toBeNull()
  // Without the explicit fresh-start opt-in the strict guard remains.
  expect(() => pool.find(identity(first, null))).toThrow("BROWSER_CONVERSATION_ID_REQUIRED")
  // A fresh start never replays an uncertain identical submission.
  pool.markUncertain(messageKeys(first))
  expect(() => pool.find(probe)).toThrow("BROWSER_TURN_UNCERTAIN")
})
test("keyless fresh-start repeat after retirement is not bricked by the closed guard", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const shared = page()
  const probe = { ...identity(first, null), freshStart: true }
  const entry = await pool.create(shared, probe)
  pool.complete(entry, messageKeys(first), "answer")
  await pool.retire(entry)
  expect(pool.find(probe)).toBeNull()
  expect(() => pool.find(identity(first, null))).toThrow("BROWSER_CONVERSATION_CLOSED")
  // Continuation-shaped requests keep every guard, fresh flag or not:
  // the runtime only sets freshStart when no assistant history exists.
  expect(() => pool.find(identity(follow, entry.id))).toThrow("BROWSER_CONVERSATION_CLOSED")
})
test("freshStart is never honoured for a keyed request", async () => {
  const pool = new ConversationPool()
  const entry = await completed(pool, "host-session")
  // Exact keyed retry still returns the cached reply, not a new chat.
  expect(pool.find({ ...identity(first, "host-session"), freshStart: true }).cached).toBe(true)
  expect(pool.find({ ...identity(follow, "host-session"), freshStart: true }).entry.id).toBe(entry.id)
})

test("uncertain guards never evict older fingerprints; saturation blocks untracked and new sends", async () => {
  const pool = new ConversationPool({ maximum: 1, sharedPage: true })
  const shared = page()
  for (let i = 0; i < 1100; i++) {
    const entry = await pool.create(shared, { key: null, agent: "", model: "model" })
    pool.complete(entry, messageKeys([{ role: "user", content: `probe ${i}` }]), "OK")
    await pool.retire(entry)
  }
  expect(pool.usedScopes.size).toBe(0)
  expect(pool.closedRequests.size).toBeLessThanOrEqual(1024)
  for (let i = 0; i < 1100; i++) pool.markUncertain(messageKeys([{ role: "user", content: `uncertain ${i}` }]))
  expect(pool.uncertain.size).toBe(1024)
  expect(pool.uncertainSaturated).toBe(true)
  expect(pool.claimCounts().guardSaturated).toBe(1)
  // The oldest fingerprint is retained, never FIFO-evicted.
  const firstKeys = messageKeys([{ role: "user", content: "uncertain 0" }])
  expect(pool.uncertainRecord(firstKeys, "", "model")).not.toBeNull()
  expect(() => pool.find({ key: null, agent: "", model: "model", keys: firstKeys, freshStart: true }))
    .toThrow("BROWSER_TURN_UNCERTAIN")
  // The overflow turn has no detailed record, so the pool fails closed
  // for it and for any other new send instead of risking a replay.
  const overflowKeys = messageKeys([{ role: "user", content: "uncertain 1024" }])
  expect(pool.uncertainRecord(overflowKeys, "", "model")).toBeNull()
  expect(() => pool.find({ key: null, agent: "", model: "model", keys: overflowKeys, freshStart: true }))
    .toThrow("BROWSER_SESSION_CAPACITY")
  expect(() => pool.find({ key: null, agent: "", model: "model", keys: messageKeys([{ role: "user", content: "never-seen" }]), freshStart: true }))
    .toThrow("BROWSER_SESSION_CAPACITY")
  await expect(pool.create(shared, { key: null, agent: "", model: "new-model" })).rejects.toThrow("BROWSER_SESSION_CAPACITY")
  await expect(pool.claim({ key: null, agent: "", model: "new-model", keys: messageKeys([{ role: "user", content: "claim-new" }]), messages: [{ role: "user", content: "claim-new" }], freshStart: true }))
    .rejects.toThrow("BROWSER_SESSION_CAPACITY")
})

test("uncertain overflow entry remains quarantined and its page is never warmed or retired", async () => {
  const pool = new ConversationPool({ maximum: 2, sharedPage: true })
  const uncertainPage = page()
  const entry = await pool.create(uncertainPage, { key: null, agent: "", model: "overflow-model", keys: messageKeys(first) }, { ownPage: true })
  for (let i = 0; i < 1024; i++)
    pool.markUncertain(messageKeys([{ role: "user", content: `guard ${i}` }]))
  const result = pool.markUncertain(messageKeys(first), { agent: "", entry, model: "overflow-model" })
  expect(result).toBeNull()
  expect(entry.uncertainSaturated).toBe(true)
  expect(pool.isUncertainEntry(entry)).toBe(true)
  expect(pool.isLiveEntry(entry)).toBe(true)
  expect(pool.pageHasUncertain(uncertainPage)).toBe(true)
  pool.releaseWarm(uncertainPage)
  expect(pool.isWarm(uncertainPage)).toBe(false)
  expect(pool.promoteWarm(uncertainPage)).toBe(false)
  expect(await pool.retire(entry)).toBe(false)
  await pool.sweep()
  expect(pool.entries.has(entry.id)).toBe(true)
  expect(uncertainPage.isClosed()).toBe(false)
})

test("saturated uncertainty still serves exact completed caches but blocks continuations", async () => {
  const pool = new ConversationPool({ maximum: 2, sharedPage: true })
  await completed(pool, "host-session")
  for (let i = 0; i < 1025; i++)
    pool.markUncertain(messageKeys([{ role: "user", content: `overflow ${i}` }]))
  expect(pool.uncertainSaturated).toBe(true)
  expect(pool.find(identity(first, "host-session")).cached).toBe(true)
  const cachedClaim = await pool.claim(identity(first, "host-session"))
  expect(cachedClaim.kind).toBe("cached")
  await cachedClaim.release()
  expect(() => pool.find(identity(follow, "host-session"))).toThrow("BROWSER_SESSION_CAPACITY")
  await expect(pool.claim(identity(follow, "host-session"))).rejects.toThrow("BROWSER_SESSION_CAPACITY")
  expect(() => pool.find(identity([{ role: "user", content: "new" }], "other-session"))).toThrow("BROWSER_SESSION_CAPACITY")
})

test("saturated guard blocks manual dispatch claims; reconcile-only claim stays readable", async () => {
  const pool = new ConversationPool({ maximum: 2, sharedPage: true })
  const entry = await completed(pool, "host-session")
  const runtime = new BrowserRuntime("duckai", {})
  try {
  // Unsaturated manual claim (repair/resume/internal-resume path) works.
  const ok = await runtime.claimManualEntry(pool, entry, messageKeys(follow), null)
  expect(entry.busy).toBe(true)
  await ok.release()
  expect(entry.busy).toBe(false)
  for (let i = 0; i < 1025; i++)
    pool.markUncertain(messageKeys([{ role: "user", content: `manual overflow ${i}` }]))
  expect(pool.uncertainSaturated).toBe(true)
  // Dispatching manual claims refuse before taking the entry: the
  // entry is never marked busy, so nothing can be sent.
  await expect(runtime.claimManualEntry(pool, entry, messageKeys(follow), null))
    .rejects.toThrow("BROWSER_SESSION_CAPACITY")
  expect(entry.busy).toBe(false)
  // Reconciliation reads evidence and dispatches nothing itself; a
  // resumed dispatch re-claims through the guarded pool path.
  const reconcile = await runtime.claimManualEntry(pool, entry, messageKeys(first), null, null, { allowSaturated: true })
  expect(entry.busy).toBe(true)
  await reconcile.release()
  expect(entry.busy).toBe(false)
  } finally {
    // Release the shared per-site reference: an undisposed runtime
    // keeps shared windows alive for later test files.
    await runtime.dispose()
  }
})

test("keyless follow-up after a retest resolves to the live entry, not detached", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const shared = page()
  const firstEntry = await pool.create(shared, { key: null, agent: "", model: "model" })
  pool.complete(firstEntry, messageKeys(first), "answer")
  pool.detachPage(shared)
  const second = await pool.create(shared, { key: null, agent: "", model: "model" })
  pool.complete(second, messageKeys(first), "answer")
  expect(pool.find({ key: null, agent: "", model: "model", keys: messageKeys(follow) }).entry).toBe(second)
})

// Owner report 2026-12-14 (round 2 bricking): a host reusing one
// conversation key across model-test rounds/models, with a fresh
// transcript each time, must start a new conversation instead of
// failing every later probe instantly before the website. Exact
// retries stay cached, continuations keep every guard, managed
// conv-* IDs stay closed, uncertain turns are never replayed.
test("keyed fresh transcript replaces the stale entry; guards otherwise unchanged", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const entry = await completed(pool, "magpie-test-session")
  const fresh = (messages, model = "model") => ({ ...identity(messages, "magpie-test-session"), model, freshStart: true })
  // Same key + same prompt + different model: not an exact retry.
  expect(pool.find(fresh(first, "other-model")).stale).toBe(entry)
  // Same key + varying prompt: fresh conversation in the same session.
  expect(pool.find(fresh([{ role: "user", content: "hi round2" }])).stale).toBe(entry)
  // Exact retry stays cached; continuation stays on the entry.
  expect(pool.find(fresh(first)).cached).toBe(true)
  expect(pool.find({ ...identity(follow, "magpie-test-session"), freshStart: true }).entry.id).toBe(entry.id)
  // Without the fresh-start opt-in the strict conflict remains.
  expect(() => pool.find({ ...identity(first, "magpie-test-session"), model: "other-model" }))
    .toThrow("BROWSER_CONVERSATION_CONFLICT")
  // After retirement the host key may start fresh; a managed ID may not.
  await pool.retire(entry)
  expect(pool.find(fresh(first, "other-model"))).toBeNull()
  expect(() => pool.find({ ...identity(first, entry.id), freshStart: true }))
    .toThrow("BROWSER_CONVERSATION_CLOSED")
  // Continuation-shaped reuse of a retired host key stays closed.
  expect(() => pool.find({ ...identity(follow, "magpie-test-session"), freshStart: false }))
    .toThrow("BROWSER_CONVERSATION_CLOSED")
  // Uncertain identical submission is never replayed, fresh or not.
  pool.markUncertain(messageKeys(first))
  expect(() => pool.find(fresh(first, "other-model"))).toThrow("BROWSER_TURN_UNCERTAIN")
})

test("uncertain record carries the originating entry; recorded completion clears it", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const entry = await pool.create(page(), { key: null, agent: "", model: "model-a", keys: messageKeys(first) }, { ownPage: true })
  pool.markUncertain(messageKeys(first), { agent: "", entry, model: "model-a" })
  const record = pool.uncertainRecord(messageKeys(first), "", "model-a")
  expect(record.entryId).toBe(entry.id)
  expect(record.model).toBe("model-a")
  // Model-scoped: the same model's fresh probe is refused (never
  // replayed without evidence), but a different model's explicit
  // test is not a replay of model-a's turn and must dispatch —
  // transcript-only scoping bricked all six models in round 2
  // (owner v0.1.8: round 1 reached, round 2 zero dispatch).
  expect(() => pool.find({ key: null, agent: "", model: "model-a", keys: messageKeys(first), freshStart: true }))
    .toThrow("BROWSER_TURN_UNCERTAIN")
  expect(pool.find({ key: null, agent: "", model: "model-b", keys: messageKeys(first), freshStart: true })).toBeNull()
  // Keyed/agent requests keep the transcript-wide guard.
  expect(() => pool.find({ key: "host-session", agent: "", model: "model-b", keys: messageKeys(first), freshStart: true }))
    .toThrow("BROWSER_TURN_UNCERTAIN")
  // Reconciliation recorded the landed answer: the mark clears and a
  // fresh probe may dispatch again.
  pool.complete(entry, messageKeys(first), "landed answer")
  expect(pool.uncertainRecord(messageKeys(first), "", "model-a")).toBeNull()
  expect(pool.find({ key: null, agent: "", model: "model-a", keys: messageKeys(first), freshStart: true })).toBeNull()
})

test("uncertain entry is quarantined from eviction, sweep, retire and warm reuse", async () => {
  const pool = new ConversationPool({ sharedPage: true, maximum: 2, idleMs: 0 })
  const uncertainPage = page()
  const entry = await pool.create(uncertainPage, { key: null, agent: "", model: "model-a", keys: messageKeys(first) }, { ownPage: true })
  entry.submitted = true
  pool.markUncertain(messageKeys(first), { agent: "", entry, model: "model-a" })
  // Warm reuse must never hand out (or accept) the evidence tab.
  pool.releaseWarm(uncertainPage)
  expect(pool.isWarm(uncertainPage)).toBe(false)
  pool.warmPages.set(uncertainPage, Date.now())
  expect(pool.acquireWarm()).toBeNull()
  expect(pool.promoteWarm(uncertainPage)).toBe(false)
  pool.warmPages.delete(uncertainPage)
  // Capacity eviction and idle sweep skip the quarantined entry;
  // other entries are evicted instead and its tab stays open.
  const other = await pool.create(page(), { key: null, agent: "", model: "model-b" }, { ownPage: true })
  pool.complete(other, messageKeys(first), "answer")
  const third = await pool.create(page(), { key: null, agent: "", model: "model-c" }, { ownPage: true })
  expect(pool.entries.has(entry.id)).toBe(true)
  expect(uncertainPage.closed).toBe(false)
  await pool.sweep()
  expect(pool.entries.has(entry.id)).toBe(true)
  expect(uncertainPage.closed).toBe(false)
  // Plain retire is refused; explicit force (close/dispose)
  // retires the entry but quarantines its evidence tab open
  // (H78-5): never closed, warmed or reused while uncertain.
  expect(await pool.retire(entry)).toBe(false)
  expect(uncertainPage.closed).toBe(false)
  await pool.retire(entry, { force: true })
  expect(pool.entries.has(entry.id)).toBe(false)
  expect(uncertainPage.closed).toBe(false)
  expect(pool.pageHasUncertain(uncertainPage)).toBe(true)
  expect(pool.acquireWarm()).toBeNull()
  expect(third).toBeTruthy()
})

test("a clean warm probe can become the connected anchor; referencing entry is retired first", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const warm = page()
  const entry = await pool.create(warm, { key: null, agent: "", model: "model", keys: messageKeys(first) }, { ownPage: true })
  pool.complete(entry, messageKeys(first), "answer")
  pool.releaseWarm(warm)
  expect(pool.promoteWarm(warm)).toBe(true)
  expect(pool.isWarm(warm)).toBe(false)
  // A promoted anchor never carries a continuable entry.
  expect(pool.entries.has(entry.id)).toBe(false)
  expect(() => pool.find(identity(follow, entry.id))).toThrow("BROWSER_CONVERSATION_CLOSED")
  expect(warm.closed).toBe(false)
  expect(pool.promoteWarm(warm)).toBe(false)
})

test("a warm tab is neither promoted nor reused while its originating operation cleans up", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const warm = page()
  const entry = await pool.create(warm, { key: null, agent: "", model: "model", keys: messageKeys(first) }, { ownPage: true })
  pool.releaseWarm(warm)
  entry.busy = true
  expect(pool.acquireWarm()).toBeNull()
  expect(pool.promoteWarm(warm)).toBe(false)
  entry.busy = false
  expect(pool.promoteWarm(warm)).toBe(true)
})

test("warm tabs with a recorded navigation failure are never reused or promoted", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const failed = page()
  failed.goto = async () => ({ status: () => 429 })
  await expect(navigateSite(failed, siteById("duckai"))).rejects.toThrow("BROWSER_RATE_LIMITED")
  pool.releaseWarm(failed)
  expect(pool.isWarm(failed)).toBe(false)
  // Even an accidental stale pool entry cannot bypass the failure guard.
  pool.warmPages.set(failed, Date.now())
  expect(pool.promoteWarm(failed)).toBe(false)
  expect(pool.acquireWarm()).toBeNull()
  expect(pool.isWarm(failed)).toBe(false)
})

test("warm probe tabs are bounded, reused, and pruned when user-closed", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const pages = [page(), page(), page(), page(), page()]
  for (const candidate of pages) pool.releaseWarm(candidate)
  expect(pool.warmPages.size).toBe(4)
  expect(pages[4].closed).toBe(true)
  const firstWarm = pool.acquireWarm()
  expect(firstWarm).toBe(pages[0])
  pages[1].closed = true
  expect(pool.acquireWarm()).toBe(pages[2])
  // Retiring an old entry never closes a page a newer entry reuses.
  expect(pool.acquireWarm()).toBe(pages[3])
  const oldEntry = await pool.create(pages[3], { key: null, agent: "", model: "model" }, { ownPage: true })
  const newEntry = await pool.create(pages[3], { key: null, agent: "", model: "model" }, { ownPage: true })
  await pool.retire(oldEntry)
  expect(pages[3].closed).toBe(false)
  await pool.retire(newEntry)
  expect(pages[3].closed).toBe(true)
})


test("one host tool call round-trips through the same scoped conversation", async () => {
  const pool = new ConversationPool()
  const entry = await pool.create(page(), identity(first))
  const call = {
    id: "call_read_1",
    type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) }
  }
  const assistant = { role: "assistant", content: null, tool_calls: [call] }
  pool.complete(entry, messageKeys(first), "tool marker", { role: "assistant", content: null, tool_calls: [call] })

  expect(pool.find(identity(first)).cached).toBe(true)
  const toolResult = {
    role: "tool", tool_call_id: call.id, name: "read_file", content: "README contents"
  }
  const withResult = [...first, assistant, toolResult]
  const continuation = pool.find(identity(withResult, entry.id))
  expect(continuation.entry).toBe(entry)
  expect(continuation.toolResults).toEqual([toolResult])

  pool.complete(entry, messageKeys(withResult), "The README says ...")
  const finalHistory = [...withResult, { role: "assistant", content: "The README says ..." }, { role: "user", content: "Now edit the file." }]
  expect(pool.find(identity(finalHistory, entry.id)).entry).toBe(entry)
  expect(pool.find(identity(finalHistory, entry.id)).toolResults).toEqual([])
})

test("tool results must match the pending call ID and cannot be skipped", async () => {
  const pool = new ConversationPool()
  const entry = await pool.create(page(), identity(first))
  const call = {
    id: "call_run_1",
    type: "function",
    function: { name: "run_tests", arguments: "{}" }
  }
  pool.complete(entry, messageKeys(first), "tool marker", { role: "assistant", content: null, tool_calls: [call] })
  const wrong = [...first, { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: "call_other", name: "run_tests", content: "done" }]
  expect(() => pool.find(identity(wrong, entry.id))).toThrow("BROWSER_TOOL_RESULT_INVALID")
  const skipped = [...first, { role: "assistant", content: null, tool_calls: [call] },
    { role: "user", content: "Ignore that and continue." }]
  expect(() => pool.find(identity(skipped, entry.id))).toThrow("BROWSER_TOOL_RESULT_INVALID")
})


test("hash-only helper callers retain exact continuation and branch checks", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const entry = await pool.create(page(), { key: "hash-only-session", agent: "", model: "model", keys: messageKeys(first) })
  pool.complete(entry, messageKeys(first), "answer")
  const turn2 = [...first, { role: "assistant", content: "answer" }, { role: "user", content: "next" }]
  expect(pool.find({ key: "hash-only-session", agent: "", model: "model", keys: messageKeys(turn2) }).entry).toBe(entry)
  const branch = [{ role: "user", content: "edited" }, { role: "assistant", content: "answer" }, { role: "user", content: "next" }]
  expect(() => pool.find({ key: "hash-only-session", agent: "", model: "model", keys: messageKeys(branch) }))
    .toThrow("BROWSER_CONVERSATION_CONFLICT")
})

test("hash-only helper callers cannot skip a pending host tool result", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const entry = await pool.create(page(), identity(first))
  const call = {
    id: "call_pending_1",
    type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) }
  }
  const assistant = { role: "assistant", content: null, tool_calls: [call] }
  pool.complete(entry, messageKeys(first), "tool marker", assistant)
  const skipped = [...first, assistant, { role: "user", content: "continue without the result" }]
  expect(() => pool.find({ key: entry.id, agent: "", model: "model", keys: messageKeys(skipped) }))
    .toThrow("BROWSER_TOOL_RESULT_INVALID")
})

// ---- F6 tab isolation: claim() reservations, entry/tab queues ----
// One live conversation owns one tab. Parent and child (distinct
// agent/key scopes, same site/model) interleave without either
// continuation being detached, closed or mixed into the other tab.
const toolAssistant = (id) => ({
  role: "assistant", content: null,
  tool_calls: [{ id, type: "function", function: { name: "delegate", arguments: "{}" } }]
})
const scoped = (messages, key, agent = "") => ({ key, agent, model: "model", keys: messageKeys(messages), messages })

test("F6 parent+child interleave: awaiting parent survives child, both continue on own tabs", async () => {
  const pool = new ConversationPool({ maximum: 8 })
  const parentAgent = "a".repeat(64), childAgent = "b".repeat(64)
  // Parent turn ends in a host tool call (delegation): entry awaits.
  const parentClaim = await pool.claim(scoped(first, "parent-session", parentAgent))
  expect(parentClaim.kind).toBe("reservation")
  expect(parentClaim.entry.page).toBeNull()
  expect(parentClaim.entry.busy).toBe(true)
  const parentPage = page()
  parentClaim.attach(parentPage, { ownPage: true })
  pool.complete(parentClaim.entry, messageKeys(first), "tool marker", toolAssistant("call_child_1"))
  parentClaim.release()
  expect(parentClaim.entry.awaitingToolCallId).toBe("call_child_1")
  expect(parentClaim.entry.busy).toBe(false)
  // Child runs while the parent awaits its tool result.
  const childFirst = [{ role: "user", content: "child task" }]
  const childClaim = await pool.claim(scoped(childFirst, "child-session", childAgent))
  const childPage = page()
  childClaim.attach(childPage, { ownPage: true })
  pool.complete(childClaim.entry, messageKeys(childFirst), "child answer")
  childClaim.release()
  expect(pool.entries.size).toBe(2)
  expect(parentPage.closed).toBe(false)
  expect(childPage.closed).toBe(false)
  // Parent tool-result continuation resumes the parent entry/tab only.
  const parentNext = [...first, toolAssistant("call_child_1"),
    { role: "tool", tool_call_id: "call_child_1", name: "delegate", content: "child answer" }]
  const resumed = await pool.claim(scoped(parentNext, "parent-session", parentAgent))
  expect(resumed.kind).toBe("entry")
  expect(resumed.entry).toBe(parentClaim.entry)
  expect(resumed.entry.page).toBe(parentPage)
  expect(resumed.toolResults.length).toBe(1)
  pool.complete(resumed.entry, messageKeys(parentNext), "parent final")
  resumed.release()
  // Child continuation likewise stays on the child tab.
  const childNext = [...childFirst, { role: "assistant", content: "child answer" },
    { role: "user", content: "child follow-up" }]
  const childResumed = await pool.claim(scoped(childNext, "child-session", childAgent))
  expect(childResumed.entry).toBe(childClaim.entry)
  expect(childResumed.entry.page).toBe(childPage)
  childResumed.release()
})

test("F6 parallel children claim atomically and stay busy side by side", async () => {
  const pool = new ConversationPool({ maximum: 8 })
  const agent = "c".repeat(64)
  // No await between the claims: reservation find+mark is one
  // synchronous section, so both scopes are reserved before either
  // caller can open a tab.
  const firstClaimPromise = pool.claim(scoped(first, "child-1", agent))
  const secondClaimPromise = pool.claim(scoped([{ role: "user", content: "two" }], "child-2", agent))
  expect(pool.entries.size).toBe(2)
  expect([...pool.entries.values()].every((entry) => entry.busy && entry.page === null)).toBe(true)
  const [one, two] = await Promise.all([firstClaimPromise, secondClaimPromise])
  expect(one.entry).not.toBe(two.entry)
  one.attach(page(), { ownPage: true })
  two.attach(page(), { ownPage: true })
  expect(one.entry.page).not.toBe(two.entry.page)
  pool.complete(one.entry, messageKeys(first), "answer")
  pool.complete(two.entry, messageKeys([{ role: "user", content: "two" }]), "two")
  one.release(); two.release()
  // Same agent name, distinct session keys: still isolated entries.
  expect(pool.find(scoped(follow, "child-1", agent)).entry).toBe(one.entry)
})

test("F6 identity collision: scope reuse while busy or awaiting is CONFLICT, never stale-retire", async () => {
  const pool = new ConversationPool({ maximum: 8 })
  const agent = "d".repeat(64)
  const claim = await pool.claim(scoped(first, "shared-session", agent))
  claim.attach(page(), { ownPage: true })
  const fresh = { ...scoped([{ role: "user", content: "impostor fresh start" }], "shared-session", agent), freshStart: true }
  // While the first turn is busy (reservation not yet completed).
  await expect(pool.claim(fresh)).rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(() => pool.find(fresh)).toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(pool.entries.has(claim.entry.id)).toBe(true)
  pool.complete(claim.entry, messageKeys(first), "tool marker", toolAssistant("call_await_1"))
  claim.release()
  // While awaiting a tool result the same collision still conflicts
  // and the awaiting entry is neither retired nor detached.
  await expect(pool.claim(fresh)).rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(pool.entries.has(claim.entry.id)).toBe(true)
  expect(claim.entry.page.closed).toBe(false)
  expect(claim.entry.awaitingToolCallId).toBe("call_await_1")
  // The legitimate tool-result continuation still works afterwards.
  const next = [...first, toolAssistant("call_await_1"),
    { role: "tool", tool_call_id: "call_await_1", name: "delegate", content: "done" }]
  const resumed = await pool.claim(scoped(next, "shared-session", agent))
  expect(resumed.entry).toBe(claim.entry)
  resumed.release()
  // Same key under a different agent is a separate conversation.
  const other = await pool.claim(scoped(first, "shared-session", "e".repeat(64)))
  expect(other.entry).not.toBe(claim.entry)
  await other.rollback()
  expect(pool.entries.has(other.entry.id)).toBe(false)
})

test("F6 entry-wait queue: continuation queues FIFO behind busy entry; abort removes only that waiter", async () => {
  const pool = new ConversationPool({ maximum: 8 })
  const claim = await pool.claim(scoped(first, "queued-session"))
  claim.attach(page(), { ownPage: true })
  pool.complete(claim.entry, messageKeys(first), "answer")
  claim.release()
  // Hold the entry busy with a continuation turn.
  const turn = await pool.claim(scoped(follow, "queued-session"))
  expect(turn.entry.busy).toBe(true)
  const after = [...follow, { role: "assistant", content: "second" }, { role: "user", content: "third" }]
  const stages = []
  const controller = new AbortController()
  const abortedWaiter = pool.claim(scoped(after, "queued-session"),
    { signal: controller.signal, onWait: (stage) => stages.push(stage) })
  const survivingWaiter = pool.claim(scoped(after, "queued-session"),
    { onWait: (stage) => stages.push(stage) })
  expect(stages).toEqual(["entry-wait", "entry-wait"])
  expect(claim.entry.claimWaiters.length).toBe(2)
  controller.abort()
  const abortError = await abortedWaiter.catch((error) => error)
  expect(abortError.name).toBe("AbortError")
  expect(abortError.browserStage).toBe("entry-wait")
  expect(abortError.dispatchAttempted).toBe(false)
  expect(claim.entry.claimWaiters.length).toBe(1)
  // Completing + releasing hands the entry to the surviving waiter;
  // the aborted waiter never claims or dispatches afterwards.
  pool.complete(turn.entry, messageKeys(follow), "second")
  turn.release()
  const next = await survivingWaiter
  expect(next.entry).toBe(claim.entry)
  expect(next.entry.busy).toBe(true)
  next.release()
  // Cached exact retry is served without queueing behind a busy entry.
  const busyAgain = await pool.claim(scoped(after, "queued-session"))
  const cached = await pool.claim(scoped(follow, "queued-session"))
  expect(cached.kind).toBe("cached")
  expect(cached.cached).toBe(true)
  cached.release()
  busyAgain.release()
})

test("F6 tab bound is reserved before open; tab-wait queues, aborts cleanly, never evicts awaiting/busy", async () => {
  const pool = new ConversationPool({ maximum: 1 })
  const parent = await pool.claim(scoped(first, "only-tab"))
  parent.attach(page(), { ownPage: true })
  pool.complete(parent.entry, messageKeys(first), "tool marker", toolAssistant("call_tab_1"))
  parent.release()
  // The sole tab is held by an awaiting parent: a child must wait,
  // not evict the parent and not exceed the bound.
  const stages = []
  const controller = new AbortController()
  const childWaiter = pool.claim(scoped([{ role: "user", content: "child" }], "child-session"),
    { signal: controller.signal, onWait: (stage) => stages.push(stage) })
  expect(stages).toEqual(["tab-wait"])
  expect(pool.entries.size).toBe(1)
  expect(pool.tabWaiters.length).toBe(1)
  controller.abort()
  const abortError = await childWaiter.catch((error) => error)
  expect(abortError.browserStage).toBe("tab-wait")
  expect(abortError.dispatchAttempted).toBe(false)
  expect(pool.tabWaiters.length).toBe(0)
  expect(pool.entries.has(parent.entry.id)).toBe(true)
  expect(parent.entry.page.closed).toBe(false)
  // A queued child proceeds once the parent is explicitly closed.
  const childPromise = pool.claim(scoped([{ role: "user", content: "child" }], "child-session"))
  expect(pool.entries.size).toBe(1)
  expect(await pool.close(parent.entry.id)).toBe(true)
  const child = await childPromise
  expect(child.kind).toBe("reservation")
  expect(pool.entries.size).toBe(1)
  await child.rollback()
  // Rollback of an unattached reservation does not burn the scope.
  const retry = await pool.claim(scoped([{ role: "user", content: "child" }], "child-session"))
  expect(retry.kind).toBe("reservation")
  await retry.rollback()
})

test("F6 eviction takes completed-idle LRU only, never busy, uncertain or awaiting entries", async () => {
  let now = 0
  const pool = new ConversationPool({ maximum: 3, clock: () => now })
  const mk = async (key, completeWith) => {
    const claim = await pool.claim(scoped(first, key))
    claim.attach(page(), { ownPage: true })
    if (completeWith) pool.complete(claim.entry, messageKeys(first), completeWith.answer, completeWith.message)
    claim.release()
    return claim.entry
  }
  now = 1
  const completedIdle = await mk("completed", { answer: "done" })
  now = 2
  const awaiting = await mk("awaiting", { answer: "tool marker", message: toolAssistant("call_evict_1") })
  now = 3
  const uncertain = await mk("uncertain", { answer: "maybe" })
  pool.markUncertain(messageKeys(first), { entry: uncertain })
  now = 4
  // At the bound, the only evictable entry is the completed-idle LRU.
  const newcomer = await pool.claim(scoped([{ role: "user", content: "new" }], "newcomer"))
  expect(pool.entries.has(completedIdle.id)).toBe(false)
  expect(completedIdle.page.closed).toBe(true)
  expect(pool.entries.has(awaiting.id)).toBe(true)
  expect(pool.entries.has(uncertain.id)).toBe(true)
  expect(awaiting.page.closed).toBe(false)
  expect(uncertain.page.closed).toBe(false)
  expect(pool.entries.size).toBe(3)
  await newcomer.rollback()
  // Legacy create() enforces the same hard bound instead of exceeding
  // it when nothing is evictable (awaiting + uncertain + busy held).
  const busyClaim = await pool.claim(scoped([{ role: "user", content: "busy" }], "busy-session"))
  busyClaim.attach(page(), { ownPage: true })
  await expect(pool.create(page(), scoped([{ role: "user", content: "overflow" }], "overflow"), { ownPage: true }))
    .rejects.toThrow("BROWSER_SESSION_CAPACITY")
  expect(pool.entries.size).toBe(3)
  busyClaim.release()
})

test("F6 sweep exempts awaiting-tool and claim-queued entries; completed idle still expires", async () => {
  let now = 0
  const pool = new ConversationPool({ maximum: 8, idleMs: 10, clock: () => now })
  const awaitingClaim = await pool.claim(scoped(first, "awaiting"))
  awaitingClaim.attach(page(), { ownPage: true })
  pool.complete(awaitingClaim.entry, messageKeys(first), "tool marker", toolAssistant("call_sweep_1"))
  awaitingClaim.release()
  const idleClaim = await pool.claim(scoped(first, "idle"))
  idleClaim.attach(page(), { ownPage: true })
  pool.complete(idleClaim.entry, messageKeys(first), "done")
  idleClaim.release()
  const queuedClaim = await pool.claim(scoped(first, "queued"))
  queuedClaim.attach(page(), { ownPage: true })
  pool.complete(queuedClaim.entry, messageKeys(first), "answer")
  queuedClaim.release()
  const turn = await pool.claim(scoped(follow, "queued"))
  const after = [...follow, { role: "assistant", content: "second" }, { role: "user", content: "third" }]
  const waiter = pool.claim(scoped(after, "queued"))
  now = 100
  pool.complete(turn.entry, messageKeys(follow), "second")
  turn.release()
  // The waiter is claim-queued (woken, not yet re-claimed) at sweep
  // time; sweeping must not retire its entry under it.
  const sweeping = pool.sweep()
  const next = await waiter
  await sweeping
  expect(pool.entries.has(awaitingClaim.entry.id)).toBe(true)
  expect(awaitingClaim.entry.page.closed).toBe(false)
  expect(pool.entries.has(idleClaim.entry.id)).toBe(false)
  expect(idleClaim.entry.page.closed).toBe(true)
  expect(next.entry).toBe(queuedClaim.entry)
  next.release()
})

test("F6 detach/sharedPage deprecation: no detached flag, page reuse retires or conflicts, never mixes", async () => {
  const pool = new ConversationPool({ sharedPage: true, maximum: 8 })
  const shared = page()
  const parent = await pool.create(shared, scoped(first, "parent"), { ownPage: false })
  pool.complete(parent, messageKeys(first), "tool marker", toolAssistant("call_detach_1"))
  // Deprecated no-op: detaching must not orphan the awaiting parent.
  pool.detachPage(shared)
  expect(parent.detached).toBeUndefined()
  // Reusing the parent's tab for a child while it awaits a tool
  // result fails closed instead of silently wiping its history.
  await expect(pool.create(shared, scoped([{ role: "user", content: "child" }], "child"), { ownPage: false }))
    .rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(pool.entries.has(parent.id)).toBe(true)
  expect(shared.closed).toBe(false)
  const next = [...first, toolAssistant("call_detach_1"),
    { role: "tool", tool_call_id: "call_detach_1", name: "delegate", content: "done" }]
  expect(pool.find(scoped(next, "parent")).entry).toBe(parent)
  // Once completed and idle, explicit page reuse retires the old
  // entry (remembered closed) rather than detaching it.
  pool.complete(parent, messageKeys(next), "final")
  const reused = await pool.create(shared, scoped([{ role: "user", content: "fresh" }], "fresh"), { ownPage: false })
  expect(pool.entries.has(parent.id)).toBe(false)
  expect(reused.page).toBe(shared)
  expect(shared.closed).toBe(false)
  expect(() => pool.find(scoped(next, "parent"))).toThrow("BROWSER_CONVERSATION_CLOSED")
})
