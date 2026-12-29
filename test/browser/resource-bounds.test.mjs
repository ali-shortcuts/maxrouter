// WAVE5-6 performance/resource bounds: memory caps (catalogue,
// checkpoint, guard, history), tab-count bound, queue fairness
// (FIFO), timeout bounds and large-payload timing sanity.
//
// Fixtures/doubles only: no browser launch, no website traffic, no
// live dispatch. Timing assertions are deliberately generous
// (roughly 10-50x the locally measured cost, see the wave report)
// so they catch pathological regressions (quadratic scans, unbounded
// renders) without flaking on a slow CI machine. Size/count
// assertions pin the actual bounds.
import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  BrowserRuntime, MAX_PROFILE_QUEUE, MAX_RUNTIME_QUEUE,
  MAX_PARALLEL_PROBES, PROBE_STAGGER_MS, CAPTCHA_WAIT_MS,
  CATALOGUE_TTL_MS, MAX_CATALOGUE_CACHE_ROWS, timeoutIgnoringSignal
} from "../../src/browser/runtime.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { ConversationPool, messageKeys, digest, MAX_ANSWER_HASH_TAIL, appendAnswerHash } from "../../src/browser/conversations.mjs"
import {
  CheckpointStore, buildCheckpoint, validateCheckpoint,
  MAX_CHECKPOINT_BYTES, MAX_MESSAGE_HASHES, MAX_ANSWER_HASHES,
  MAX_PLAN_ITEMS, MAX_CHECKPOINTS_PER_SITE, MAX_CHECKPOINT_TTL_MS,
  DEFAULT_CHECKPOINT_TTL_MS
} from "../../src/browser/checkpoint.mjs"
import {
  createAgentGuardState, observeToolCall, observeToolResult,
  snapshotGuardState, canonicalToolCallHash,
  MAX_GUARD_HISTORY, DEFAULT_MAX_TOOL_STEPS
} from "../../src/browser/agent-guards.mjs"
import { accountBudget, planCompaction, MAX_MESSAGES, MAX_TRANSCRIPT_BYTES, MAX_ACCOUNTING_MESSAGES, MAX_ACCOUNTING_CONTENT_CHARS } from "../../src/browser/compaction.mjs"
import { transcriptOf, assertAnswerHistory } from "../../src/browser/ui.mjs"
import { readBridgeBody, MAX_BRIDGE_BODY_BYTES } from "../../src/browser/request-body.mjs"
import {
  normalizeToolRequest, classifySiteToolResponse,
  MAX_TOOL_COUNT, MAX_TOOL_SCHEMA_BYTES, TOOL_CALL_OPEN, TOOL_CALL_CLOSE
} from "../../src/browser/tool-calls.mjs"
import {
  planToolResultDelivery, chunkToolResult,
  MAX_CHUNKABLE_BYTES, MAX_CHUNK_PARTS, MAX_CHUNK_PROMPT_BYTES
} from "../../src/browser/tool-result-chunking.mjs"
import { assessCatalogueCompleteness } from "../../src/browser/model-identity.mjs"
import {
  pauseForChallenge, MAX_CHALLENGE_WAIT_MS, MIN_CHALLENGE_POLL_MS
} from "../../src/browser/stall.mjs"
import { pacingDecision, MAX_STALL_QUIET_MS, MIN_DISPATCH_GAP_MS } from "../../src/browser/preflight.mjs"

const timed = async (fn) => {
  const started = performance.now()
  const value = await fn()
  return [value, performance.now() - started]
}
const hashes = (count, prefix = "h") =>
  Array.from({ length: count }, (_, i) => digest(`${prefix}${i}`))
const fakePage = () => ({
  closed: false,
  isClosed() { return this.closed },
  async close() { this.closed = true }
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// ---------------------------------------------------------------------
// Catalogue memory: TTL expiry, scope/profile isolation, row bound
// ---------------------------------------------------------------------

const catalogueRows = (count, scope = { site: "arena", mode: "chat", modality: "text", provider: null }) => {
  const models = new Map(Array.from({ length: count }, (_, i) => [
    `id-${i}`, { id: `id-${i}`, name: `Model ${i}`, value: `value-${i}` }
  ]))
  if (scope) Object.defineProperty(models, "catalogue", { value: { scope } })
  return models
}

test("catalogue cache expires on TTL, separates scopes/profiles and invalidates per profile", async () => {
  const runtime = new BrowserRuntime("arena")
  try {
    let now = 1_000_000
    runtime.catalogueClock = () => now
    const base = runtime.catalogues.size
    const profile = newProfileId(), other = newProfileId()
    const chatScope = { site: "arena", mode: "chat", modality: "text", provider: null }
    const codeScope = { site: "arena", mode: "chat", modality: "code", provider: null }
    runtime.cacheCatalogue(profile, catalogueRows(3, chatScope))
    runtime.cacheCatalogue(profile, catalogueRows(5, codeScope))
    runtime.cacheCatalogue(other, catalogueRows(2, chatScope))
    // One entry per (profile, scope); re-caching a scope replaces it.
    runtime.cacheCatalogue(profile, catalogueRows(4, chatScope))
    expect(runtime.catalogues.size - base).toBe(3)
    expect(runtime.cachedCatalogue(profile, chatScope).size).toBe(4)
    expect(runtime.cachedCatalogue(profile, codeScope).size).toBe(5)
    expect(runtime.cachedCatalogue(other, chatScope).size).toBe(2)
    // Fresh at exactly the TTL, expired (and pruned) just past it.
    now += CATALOGUE_TTL_MS
    expect(runtime.cachedCatalogue(profile, chatScope)).not.toBeNull()
    now += 1
    expect(runtime.cachedCatalogue(profile, chatScope)).toBeNull()
    expect(runtime.catalogues.size - base).toBeLessThan(3)
    // Invalidation drops only that profile's entries.
    runtime.cacheCatalogue(profile, catalogueRows(1, chatScope))
    const before = runtime.catalogues.size
    runtime.invalidateCatalogues(profile)
    expect(runtime.cachedCatalogue(profile)).toBeNull()
    expect(runtime.catalogues.size).toBeLessThan(before)
  } finally { await runtime.dispose() }
})

test("catalogue row bound: 2000 rendered rows can be complete, 2001 cannot", async () => {
  const rows = (count) => Array.from({ length: count }, (_, i) =>
    ({ value: `v${i}`, name: `Model ${i}` }))
  const atBound = rows(2000)
  const [complete, completeMs] = await timed(() => assessCatalogueCompleteness({
    rawRows: atBound, parsedRows: atBound, secondReadRows: atBound
  }))
  expect(complete.complete).toBe(true)
  expect(completeMs).toBeLessThan(2_000)
  const over = rows(2001)
  const tooLarge = assessCatalogueCompleteness({
    rawRows: over, parsedRows: over, secondReadRows: over
  })
  expect(tooLarge.complete).toBe(false)
  expect(tooLarge.reasons.map((reason) => reason.code)).toContain("catalogue-too-large")
})

test("catalogue enrichment of a full 2000-row catalogue stays fast and bounded", async () => {
  const runtime = new BrowserRuntime("arena")
  try {
    const profile = newProfileId()
    const [enriched, elapsed] = await timed(() =>
      runtime.cacheCatalogue(profile, catalogueRows(2000)))
    expect(enriched.size).toBe(2000)
    // Measured ~20-80 ms locally (identity hash per row).
    expect(elapsed).toBeLessThan(2_000)
    const [hit, hitMs] = await timed(() => runtime.catalogueContaining(profile, "id-1999"))
    expect(hit).toBe(enriched)
    expect(hitMs).toBeLessThan(500)
  } finally { await runtime.dispose() }
})

// ---------------------------------------------------------------------
// Checkpoint memory: hash caps, plan cap, byte bound, per-site count
// ---------------------------------------------------------------------

const checkpointInput = (overrides = {}) => ({
  siteId: "duckai", profileId: "profile-fixture", conversationKey: "session",
  agent: "agent", modelId: "ui-fixture", phase: "ready", ...overrides
})

test("checkpoint stores at most 512 message / 128 answer hashes and stays under the byte bound", async () => {
  const [checkpoint, elapsed] = await timed(() => buildCheckpoint(checkpointInput({
    messageKeys: hashes(600, "m"),
    answerHashes: hashes(200, "a"),
    planItems: Array.from({ length: MAX_PLAN_ITEMS }, (_, i) =>
      ({ id: `step-${i}`, status: "done", label: `label ${i}` }))
  })))
  expect(checkpoint.history.messageCount).toBe(600)
  expect(checkpoint.history.messageHashes).toHaveLength(MAX_MESSAGE_HASHES)
  // The most recent hashes are kept, in order.
  expect(checkpoint.history.messageHashes.at(-1)).toBe(digest("m599"))
  expect(checkpoint.history.answerCount).toBe(200)
  expect(checkpoint.history.answerHashes).toHaveLength(MAX_ANSWER_HASHES)
  expect(checkpoint.history.answerHashes.at(-1)).toBe(digest("a199"))
  expect(Buffer.byteLength(JSON.stringify(checkpoint), "utf8"))
    .toBeLessThanOrEqual(MAX_CHECKPOINT_BYTES)
  expect(elapsed).toBeLessThan(1_000)
  // A record smuggling one hash past either cap fails validation.
  const overMessages = structuredClone(checkpoint)
  overMessages.history.messageHashes.push(digest("extra"))
  expect(() => validateCheckpoint(overMessages)).toThrow("BROWSER_CHECKPOINT_INVALID")
  const overAnswers = structuredClone(checkpoint)
  overAnswers.history.answerHashes.push(digest("extra"))
  overAnswers.history.answerCount++
  expect(() => validateCheckpoint(overAnswers)).toThrow("BROWSER_CHECKPOINT_INVALID")
  // Plan items past the cap are refused, not truncated.
  expect(() => buildCheckpoint(checkpointInput({
    planItems: Array.from({ length: MAX_PLAN_ITEMS + 1 }, (_, i) =>
      ({ id: `step-${i}`, status: "pending", label: "x" }))
  }))).toThrow("BROWSER_CHECKPOINT_INVALID")
})

test("checkpoint TTL and per-site count are hard bounds", async () => {
  expect(DEFAULT_CHECKPOINT_TTL_MS).toBeLessThanOrEqual(MAX_CHECKPOINT_TTL_MS)
  for (const ttlMs of [0, 59_999, MAX_CHECKPOINT_TTL_MS + 1, 1.5])
    expect(() => buildCheckpoint(checkpointInput({ ttlMs })))
      .toThrow("BROWSER_CHECKPOINT_INVALID")
  const atMax = buildCheckpoint(checkpointInput({ ttlMs: MAX_CHECKPOINT_TTL_MS, now: 5_000 }))
  expect(atMax.expiresAt - atMax.createdAt).toBe(MAX_CHECKPOINT_TTL_MS)
  expect(MAX_CHECKPOINTS_PER_SITE).toBe(64)
  const root = await mkdtemp(join(tmpdir(), "maxrouter-resource-"))
  try {
    const store = new CheckpointStore({ root, maxPerSite: 2 })
    const one = await store.create(checkpointInput({ conversationKey: "one" }))
    await store.create(checkpointInput({ conversationKey: "two" }))
    // Clean ready checkpoints are evictable under capacity pressure
    // (oldest first), so the bound holds without bricking new work.
    await store.create(checkpointInput({ conversationKey: "three" }))
    const listed = await store.list("duckai")
    expect(listed).toHaveLength(2)
    expect(listed.map((entry) => entry.checkpointId)).not.toContain(one.checkpointId)
  } finally { await rm(root, { recursive: true, force: true }) }
})

// ---------------------------------------------------------------------
// Guard memory: call history cap, step budget, snapshot size
// ---------------------------------------------------------------------

test("guard history stays capped at 32 calls over a long session; snapshot stays small", async () => {
  const run = () => {
    let state = createAgentGuardState({ maxToolSteps: 512 })
    for (let i = 0; i < 200; i++) {
      const observed = observeToolCall(state,
        { name: "read_file", arguments: { path: `file-${i}.txt` } })
      expect(observed.decision.action).toBe("allow")
      state = observeToolResult(observed.state, { content: `result ${i}` }).state
      expect(state.calls.length).toBeLessThanOrEqual(MAX_GUARD_HISTORY)
    }
    return state
  }
  const [state, elapsed] = await timed(run)
  expect(state.toolSteps).toBe(200)
  expect(state.calls).toHaveLength(MAX_GUARD_HISTORY)
  // Hash-only snapshot: ~7 KB measured, independent of session length.
  expect(Buffer.byteLength(JSON.stringify(snapshotGuardState(state)), "utf8"))
    .toBeLessThan(16_384)
  expect(elapsed).toBeLessThan(2_000)
  // Step budget is a hard stop, and its option range is bounded.
  expect(DEFAULT_MAX_TOOL_STEPS).toBe(256)
  for (const maxToolSteps of [0, 513, 1.5])
    expect(() => createAgentGuardState({ maxToolSteps })).toThrow()
  let budgeted = createAgentGuardState({ maxToolSteps: 2 })
  for (let i = 0; i < 2; i++) {
    budgeted = observeToolCall(budgeted,
      { name: "read_file", arguments: { path: `b${i}` } }).state
    budgeted = observeToolResult(budgeted, { content: `r${i}` }).state
  }
  const stopped = observeToolCall(budgeted,
    { name: "read_file", arguments: { path: "b2" } })
  expect(stopped.decision.action).toBe("stop")
  expect(stopped.decision.code).toBe("BROWSER_AGENT_STEP_BUDGET_EXHAUSTED")
})

test("guard hashing accepts near-bound arguments and rejects oversized ones fast", async () => {
  const [hash, hashMs] = await timed(() =>
    canonicalToolCallHash("edit_file", { content: "x".repeat(250_000) }))
  expect(hash).toMatch(/^[0-9a-f]{64}$/)
  expect(hashMs).toBeLessThan(1_000)
  const [, rejectMs] = await timed(() => {
    expect(() => canonicalToolCallHash("edit_file",
      { content: "x".repeat(1_000_000) })).toThrow("too large to hash")
  })
  expect(rejectMs).toBeLessThan(1_000)
  // K28-10 (70740eef): an oversized tool result is recorded by
  // chunked hashing, never refused -- refusing left the pending
  // call unrecordable and bricked correlation for later calls.
  // Only the hash is kept, so state stays bounded however large
  // the result was.
  let state = createAgentGuardState()
  state = observeToolCall(state, { name: "read_file", arguments: { path: "x" } }).state
  const recorded = observeToolResult(state,
    { content: "y".repeat(1_000_001) })
  expect(recorded.decision.action).toBe("accept")
  expect(recorded.state.calls[0].completed).toBe(true)
  expect(recorded.state.calls[0].resultHash).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.stringify(recorded.state).length).toBeLessThan(4_096)
})

// ---------------------------------------------------------------------
// History memory: message count, transcript bytes, bridge body, tools
// ---------------------------------------------------------------------

test("history bounds: 200 messages / 256k transcript bytes, counted in UTF-8", async () => {
  const messages = Array.from({ length: 199 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: "x".repeat(1_200)
  }))
  const [transcript, elapsed] = await timed(() => transcriptOf(messages))
  expect(Buffer.byteLength(transcript, "utf8")).toBeLessThanOrEqual(MAX_TRANSCRIPT_BYTES)
  expect(elapsed).toBeLessThan(1_000)
  // One message past the count bound, and a single oversized message.
  expect(() => transcriptOf([...messages,
    { role: "assistant", content: "a" }, { role: "user", content: "b" }]))
    .toThrow("INVALID_MESSAGES")
  expect(MAX_MESSAGES).toBe(200)
  expect(() => transcriptOf([{ role: "user", content: "x".repeat(MAX_TRANSCRIPT_BYTES) }]))
    .toThrow("BROWSER_TRANSCRIPT_TOO_LARGE")
  // Persian text: 2 UTF-8 bytes per letter, so a char-count check
  // would pass what the byte bound must refuse. Escaped literal per
  // project language policy (4 code points, 8 bytes).
  const persian = "\u0633\u0644\u0627\u0645".repeat(40_000) // 160k chars, 320k bytes
  expect(persian.length).toBeLessThan(MAX_TRANSCRIPT_BYTES)
  expect(() => transcriptOf([{ role: "user", content: persian }]))
    .toThrow("BROWSER_TRANSCRIPT_TOO_LARGE")
  // Budget accounting names the exceeded bound instead of throwing.
  const budget = accountBudget(messages)
  expect(budget.violations).toEqual([])
  const over = accountBudget([...messages,
    { role: "assistant", content: "a" }, { role: "user", content: "b" }])
  expect(over.violations.map((violation) => violation.bound)).toContain("message-count")
  const [keys, keysMs] = await timed(() => messageKeys(messages))
  expect(keys).toHaveLength(199)
  expect(keysMs).toBeLessThan(1_000)
})

test("bridge body bound rejects oversized payloads, including mid-stream", async () => {
  expect(await readBridgeBody(null, "x".repeat(MAX_BRIDGE_BODY_BYTES)))
    .toHaveLength(MAX_BRIDGE_BODY_BYTES)
  await expect(readBridgeBody(null, "x".repeat(MAX_BRIDGE_BODY_BYTES + 1)))
    .rejects.toThrow("INVALID_MESSAGES")
  // Streaming: the reader is cancelled as soon as the bound is
  // crossed, without draining the rest of the body.
  let pulled = 0
  const chunk = new Uint8Array(400_000).fill(120)
  const body = new ReadableStream({
    pull(controller) {
      pulled++
      if (pulled > 20) controller.close()
      else controller.enqueue(chunk)
    }
  })
  const [, elapsed] = await timed(async () => {
    await expect(readBridgeBody({ body }, undefined)).rejects.toThrow("INVALID_MESSAGES")
  })
  // 2MiB bound / 400k chunks: rejection by the 6th chunk, not the 21st.
  expect(pulled).toBeLessThanOrEqual(7)
  expect(elapsed).toBeLessThan(1_000)
})

test("tool policy bounds: at most 128 tools and 256k schema bytes", () => {
  const tool = (i) => ({
    type: "function",
    function: { name: `tool_${i}`, parameters: { type: "object", properties: {} } }
  })
  expect(normalizeToolRequest({
    tools: Array.from({ length: MAX_TOOL_COUNT }, (_, i) => tool(i))
  }).tools).toHaveLength(MAX_TOOL_COUNT)
  expect(() => normalizeToolRequest({
    tools: Array.from({ length: MAX_TOOL_COUNT + 1 }, (_, i) => tool(i))
  })).toThrow()
  const fatSchema = {
    type: "object",
    properties: Object.fromEntries(Array.from({ length: 200 }, (_, i) =>
      [`field_${i}`, { type: "string", description: "d".repeat(1600) }]))
  }
  expect(Buffer.byteLength(JSON.stringify(fatSchema))).toBeGreaterThan(MAX_TOOL_SCHEMA_BYTES)
  expect(() => normalizeToolRequest({
    tools: [{ type: "function", function: { name: "fat", parameters: fatSchema } }]
  })).toThrow()
})

// ---------------------------------------------------------------------
// Tab-count bound and pool guard sets
// ---------------------------------------------------------------------

const claimIdentity = (key) => {
  const messages = [{ role: "user", content: `hello ${key}` }]
  return { key, agent: "", model: "model", keys: messageKeys(messages), messages }
}

test("tab bound: reservations count before any tab opens; excess claims queue, never overflow", async () => {
  const pool = new ConversationPool({ maximum: 3, queueMaximum: 8 })
  const handles = []
  for (let i = 0; i < 3; i++) handles.push(await pool.claim(claimIdentity(`s${i}`)))
  expect(pool.entries.size).toBe(3)
  expect(pool.claimCounts().reservations).toBe(3)
  let fourthSettled = false
  const fourth = pool.claim(claimIdentity("s3"))
    .then((handle) => { fourthSettled = true; return handle })
  await tick()
  expect(fourthSettled).toBe(false)
  expect(pool.entries.size).toBe(3)
  expect(pool.claimCounts().tabWaiters).toBe(1)
  handles[0].release() // unattached reservation rolls back, wakes head waiter
  const fourthHandle = await fourth
  expect(pool.entries.size).toBe(3)
  fourthHandle.release()
  handles[1].release(); handles[2].release()
  expect(pool.entries.size).toBe(0)
})

test("warm probe tabs are capped at 4; excess finished tabs close", async () => {
  const pool = new ConversationPool({ maximum: 8 })
  const pages = Array.from({ length: 6 }, () => fakePage())
  for (const page of pages) pool.releaseWarm(page)
  await tick()
  expect(pool.warmPages.size).toBe(4)
  expect(pages.filter((page) => page.closed)).toHaveLength(2)
  const acquired = pool.acquireWarm()
  expect(acquired).not.toBeNull()
  expect(pool.warmPages.size).toBe(3)
  await pool.dispose()
  expect(pool.warmPages.size).toBe(0)
})

test("uncertain guard saturates at 1024 without evicting; waiter queue stays bounded", async () => {
  const pool = new ConversationPool({ maximum: 8 })
  const keysFor = (i) => [digest(`uncertain-${i}`)]
  for (let i = 0; i < 1_100; i++) pool.markUncertain(keysFor(i), { model: "m" })
  expect(pool.uncertain.size).toBe(1024)
  expect(pool.uncertainSaturated).toBe(true)
  // Oldest retained; overflow turns are untracked and the pool fails closed.
  expect(pool.uncertainRecord(keysFor(0), "", "m")).not.toBeNull()
  expect(pool.uncertainRecord(keysFor(1_099), "", "m")).toBeNull()
  // Waiter queue bound: queueMaximum caps entry+tab waiters together.
  const small = new ConversationPool({ maximum: 1, queueMaximum: 2 })
  const held = await small.claim(claimIdentity("held"))
  const waiters = [small.claim(claimIdentity("w1")), small.claim(claimIdentity("w2"))]
  await tick()
  await expect(small.claim(claimIdentity("w3"))).rejects.toThrow("BROWSER_SESSION_CAPACITY")
  held.release()
  const first = await waiters[0]
  first.release()
  const second = await waiters[1]
  second.release()
  expect(small.entries.size).toBe(0)
})

// ---------------------------------------------------------------------
// Queue fairness: FIFO within a profile/lane/pool, isolation across
// ---------------------------------------------------------------------

test("serial queue is FIFO per profile and independent across profiles", async () => {
  const runtime = new BrowserRuntime("gemma")
  try {
    const profile = newProfileId(), otherProfile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const order = []
    const work = [runtime.serial(profile, async () => { await gate; order.push(0) })]
    for (let i = 1; i <= 10; i++)
      work.push(runtime.serial(profile, async () => { order.push(i) }))
    // A different profile is not stuck behind this profile's queue.
    expect(await runtime.serial(otherProfile, async () => "independent"))
      .toBe("independent")
    expect(order).toEqual([])
    release()
    await Promise.all(work)
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(runtime.pendingOperations).toBe(0)
    expect(runtime.queueDepths.size).toBe(0)
    expect(runtime.queues.size).toBe(0)
  } finally { await runtime.dispose() }
})

test("probe lane runs at most 4 in parallel and starts waiters FIFO", async () => {
  const runtime = new BrowserRuntime("duckai")
  try {
    const profile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let active = 0, peak = 0
    const started = []
    const work = Array.from({ length: 10 }, (_, i) =>
      runtime.parallelProbe(profile, async () => {
        active++; peak = Math.max(peak, active); started.push(i)
        await gate
        active--
        return i
      }))
    await tick(); await tick()
    expect(started).toEqual([0, 1, 2, 3])
    expect(peak).toBe(MAX_PARALLEL_PROBES)
    release()
    expect(await Promise.all(work)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(peak).toBe(MAX_PARALLEL_PROBES)
    expect(runtime.probeLanes.size).toBe(0)
  } finally { await runtime.dispose() }
})

test("probe lane and serial queue reject past their capacity instead of queueing unboundedly", async () => {
  const runtime = new BrowserRuntime("duckai")
  try {
    const profile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const probes = Array.from({ length: MAX_PROFILE_QUEUE }, () =>
      runtime.parallelProbe(profile, () => gate))
    await expect(runtime.parallelProbe(profile, async () => {}))
      .rejects.toThrow("BROWSER_SESSION_CAPACITY")
    release()
    await Promise.all(probes)
    expect(MAX_PROFILE_QUEUE).toBe(32)
    expect(MAX_RUNTIME_QUEUE).toBe(64)
  } finally { await runtime.dispose() }
})

test("tab-wait queue is FIFO: a later claim cannot jump a woken head waiter", async () => {
  const pool = new ConversationPool({ maximum: 1, queueMaximum: 8 })
  const held = await pool.claim(claimIdentity("held"))
  const order = []
  const second = pool.claim(claimIdentity("second"))
    .then((handle) => { order.push("second"); return handle })
  const third = pool.claim(claimIdentity("third"))
    .then((handle) => { order.push("third"); return handle })
  await tick()
  expect(pool.claimCounts().tabWaiters).toBe(2)
  held.release()
  const secondHandle = await second
  expect(order).toEqual(["second"])
  expect(pool.entries.size).toBe(1)
  secondHandle.release()
  const thirdHandle = await third
  expect(order).toEqual(["second", "third"])
  thirdHandle.release()
  expect(pool.entries.size).toBe(0)
})

// ---------------------------------------------------------------------
// Timeout bounds
// ---------------------------------------------------------------------

test("option timeouts and capacities accept only their bounded ranges", () => {
  const ranges = [
    ["timeoutMs", 1_000, 600_000],
    ["maxConversations", 1, 16],
    ["conversationIdleMs", 60_000, 86_400_000],
    ["captchaWaitMs", 1_000, 900_000]
  ]
  for (const [key, min, max] of ranges) {
    expect(() => validateOptions({ [key]: min })).not.toThrow()
    expect(() => validateOptions({ [key]: max })).not.toThrow()
    expect(() => validateOptions({ [key]: min - 1 })).toThrow("INVALID_BROWSER_OPTIONS")
    expect(() => validateOptions({ [key]: max + 1 })).toThrow("INVALID_BROWSER_OPTIONS")
    expect(() => validateOptions({ [key]: min + 0.5 })).toThrow("INVALID_BROWSER_OPTIONS")
    expect(() => validateOptions({ [key]: Infinity })).toThrow("INVALID_BROWSER_OPTIONS")
  }
  // Runtime constants stay inside the same envelopes.
  expect(CAPTCHA_WAIT_MS).toBeLessThanOrEqual(MAX_CHALLENGE_WAIT_MS)
  expect(PROBE_STAGGER_MS).toBeGreaterThanOrEqual(MIN_DISPATCH_GAP_MS)
  expect(CATALOGUE_TTL_MS).toBe(600_000)
})

test("pacing waits are hard-clamped however hostile the inputs", () => {
  const now = 10_000_000
  for (const input of [
    { now, lastDispatchAt: now, minGapMs: Number.MAX_SAFE_INTEGER },
    { now, lastStallAt: now, consecutiveStalls: 1_000_000 },
    { now, lastDispatchAt: now + 10 ** 12, lastStallAt: now + 10 ** 12, consecutiveStalls: 50 },
    { now: NaN, lastDispatchAt: now, minGapMs: NaN }
  ]) {
    const decision = pacingDecision(input)
    expect(decision.waitMs).toBeGreaterThanOrEqual(0)
    expect(decision.waitMs).toBeLessThanOrEqual(MAX_STALL_QUIET_MS)
  }
  expect(pacingDecision({ now, lastDispatchAt: now }).waitMs).toBe(MIN_DISPATCH_GAP_MS)
  expect(pacingDecision({ now, lastDispatchAt: now - MIN_DISPATCH_GAP_MS }).waitMs).toBe(0)
})

test("challenge pause clamps an oversized wait to the 900s bound and polls no faster than 250ms", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-resource-"))
  try {
    let now = 2_000_000
    const store = new CheckpointStore({ root, clock: () => now })
    const checkpoint = await store.create(checkpointInput({ now }))
    const sleeps = []
    const sleep = async (ms) => { sleeps.push(ms); now += ms }
    await expect(pauseForChallenge({
      store, checkpoint,
      probeChallenge: async () => true, // never clears
      waitMs: 10 ** 12, // hostile/oversized caller value
      pollMs: 1, // below the poll floor
      clock: () => now, sleep
    })).rejects.toThrow("BROWSER_STALL_PAUSED_RESUMABLE")
    const totalSlept = sleeps.reduce((sum, ms) => sum + ms, 0)
    expect(totalSlept).toBeLessThanOrEqual(MAX_CHALLENGE_WAIT_MS)
    expect(Math.min(...sleeps)).toBeGreaterThanOrEqual(1)
    expect(sleeps.slice(0, -1).every((ms) => ms >= MIN_CHALLENGE_POLL_MS)).toBe(true)
    const paused = await store.load("duckai", checkpoint.checkpointId)
    expect(paused.phase).toBe("paused-challenge")
    expect(paused.stall.deadline - paused.stall.since).toBe(MAX_CHALLENGE_WAIT_MS)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("probe timeout signal: host TimeoutError is ignored, user cancel is honoured", () => {
  const timeout = new AbortController()
  const timeoutSignal = timeoutIgnoringSignal(timeout.signal)
  const timeoutError = new Error("host timeout")
  timeoutError.name = "TimeoutError"
  timeout.abort(timeoutError)
  expect(timeoutSignal.aborted).toBe(false)
  const cancel = new AbortController()
  const cancelSignal = timeoutIgnoringSignal(cancel.signal)
  cancel.abort(new Error("user cancelled"))
  expect(cancelSignal.aborted).toBe(true)
  expect(timeoutIgnoringSignal(null)).toBeNull()
})

// ---------------------------------------------------------------------
// Large-payload timing sanity (fixtures only, generous ceilings)
// ---------------------------------------------------------------------

test("classifying megabyte answers stays linear-time fast, envelope or prose", async () => {
  const policy = normalizeToolRequest({
    tools: [{
      type: "function",
      function: {
        name: "read_file",
        parameters: { type: "object", properties: { path: { type: "string" } } }
      }
    }]
  })
  const [plain, plainMs] = await timed(() =>
    classifySiteToolResponse("x".repeat(1_000_000), policy))
  expect(plain.kind).toBe("text")
  expect(plainMs).toBeLessThan(2_000) // measured ~13 ms
  const [soup, soupMs] = await timed(() =>
    classifySiteToolResponse("[[MAXROUTER ".repeat(80_000), policy))
  expect(soup.kind).toBe("text")
  expect(soupMs).toBeLessThan(2_000)
  // An envelope whose arguments exceed the 128k bound is a bounded
  // repair classification, not a parse of the whole payload as a call.
  const envelope = `${TOOL_CALL_OPEN}{"name":"read_file","arguments":{"path":"${"p".repeat(200_000)}"}}${TOOL_CALL_CLOSE}`
  const [oversized, oversizedMs] = await timed(() =>
    classifySiteToolResponse(envelope, policy))
  expect(oversized.kind).toBe("repair")
  expect(oversizedMs).toBeLessThan(2_000)
})

test("tool-result chunking bounds parts and prompt bytes at multi-megabyte sizes", async () => {
  const base = { toolName: "read", callId: "call-1" }
  const content = "x".repeat(3_000_000)
  const [chunked, elapsed] = await timed(() =>
    chunkToolResult(content, { ...base, maxParts: MAX_CHUNK_PARTS }))
  expect(chunked.parts.length).toBeLessThanOrEqual(MAX_CHUNK_PARTS)
  expect(chunked.parts.map((part) => part.payload).join("")).toBe(content)
  for (const prompt of chunked.prompts)
    expect(Buffer.byteLength(prompt, "utf8")).toBeLessThanOrEqual(MAX_CHUNK_PROMPT_BYTES)
  // Measured ~200-320 ms for 3-5 MB (per-code-point split); ceiling is a
  // regression guard, not a performance claim.
  expect(elapsed).toBeLessThan(5_000)
  // Past the chunkable ceiling the plan is spill-required, and the
  // decision itself carries no content.
  const [plan, planMs] = await timed(() =>
    planToolResultDelivery("y".repeat(MAX_CHUNKABLE_BYTES + 1), base))
  expect(plan.kind).toBe("spill-required")
  expect(JSON.stringify(plan)).not.toContain("yyyy")
  expect(planMs).toBeLessThan(5_000)
  expect(() => chunkToolResult("y".repeat(MAX_CHUNKABLE_BYTES + 1),
    { ...base, maxParts: MAX_CHUNK_PARTS }))
    .toThrow("BROWSER_TOOL_RESULT_TOO_LARGE_FOR_CHUNKING")
})

test("checkpoint build with a long history hashes once and stores only the bounded tail", async () => {
  const [checkpoint, elapsed] = await timed(() => buildCheckpoint(checkpointInput({
    messageKeys: hashes(5_000, "long-")
  })))
  expect(checkpoint.history.messageCount).toBe(5_000)
  expect(checkpoint.history.messageHashes).toHaveLength(MAX_MESSAGE_HASHES)
  expect(Buffer.byteLength(JSON.stringify(checkpoint), "utf8"))
    .toBeLessThanOrEqual(MAX_CHECKPOINT_BYTES)
  expect(elapsed).toBeLessThan(2_000)
})

// ---------------------------------------------------------------------
// WAVE5-14 fixes: G1 answer-hash tail, G3 catalogue cache cap/prune,
// G4 accountBudget early bail. Failing-first regression pins.
// ---------------------------------------------------------------------

test("G1: live answerHashes keep only the checkpoint tail; count stays exact", async () => {
  expect(MAX_ANSWER_HASH_TAIL).toBe(MAX_ANSWER_HASHES)
  const pool = new ConversationPool()
  const entry = await pool.create(fakePage(), { key: "long", model: "m", keys: [] })
  const total = MAX_ANSWER_HASH_TAIL + 172
  for (let i = 0; i < total; i++)
    pool.complete(entry, messageKeys([{ role: "user", content: `q${i}` }]), `answer-${i}`)
  expect(entry.answers).toBe(total)
  expect(entry.answerHashes).toHaveLength(MAX_ANSWER_HASH_TAIL)
  // The retained tail is the most recent hashes, in order, ending at
  // the last answer: identical to what a checkpoint stores.
  expect(entry.answerHashes[0]).toBe(digest(`answer-${total - MAX_ANSWER_HASH_TAIL}`))
  expect(entry.answerHashes.at(-1)).toBe(digest(`answer-${total - 1}`))
  expect(entry.answerHash).toBe(entry.answerHashes.at(-1))
  const checkpoint = buildCheckpoint(checkpointInput({
    answerHashes: [...entry.answerHashes], answerCount: entry.answers
  }))
  expect(checkpoint.history.answerCount).toBe(total)
  expect(checkpoint.history.answerHashes).toEqual(entry.answerHashes)
  // The shared append helper caps the same way for internal
  // (chunk-ack / repair) answers recorded outside complete().
  const internal = { answerHashes: [...entry.answerHashes] }
  appendAnswerHash(internal, digest("ack"))
  expect(internal.answerHashes).toHaveLength(MAX_ANSWER_HASH_TAIL)
  expect(internal.answerHashes.at(-1)).toBe(digest("ack"))
  expect(internal.answerHashes[0]).toBe(digest(`answer-${total - MAX_ANSWER_HASH_TAIL + 1}`))
  await pool.dispose()
})

test("G1: history proof verifies the retained tail against the exact total count", async () => {
  const total = MAX_ANSWER_HASH_TAIL + 72
  const texts = Array.from({ length: total }, (_, i) => `answer-${i}`)
  const tail = texts.slice(-MAX_ANSWER_HASH_TAIL).map((text) => digest(text))
  const pageOf = (answers) => ({
    locator: () => ({
      filter: () => ({
        count: async () => answers.length,
        nth: (index) => ({ innerText: async () => answers[index] })
      })
    })
  })
  const selectors = { assistant: ".answer" }
  // Tail + exact total: passes, comparing only the retained tail at
  // its true offset (older answers are count-proven, not re-read).
  let reads = 0
  const counting = pageOf(texts)
  const inner = counting.locator
  counting.locator = () => {
    const filtered = inner().filter()
    return { filter: () => ({
      count: filtered.count,
      nth: (index) => ({ innerText: async () => { reads++; return texts[index] } })
    }) }
  }
  await assertAnswerHistory(counting, selectors, tail, { answerCount: total })
  expect(reads).toBe(MAX_ANSWER_HASH_TAIL)
  // A changed answer inside the tail still conflicts.
  const tampered = [...texts]; tampered[total - 1] = "replaced"
  await expect(assertAnswerHistory(pageOf(tampered), selectors, tail,
    { answerCount: total })).rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  // An extra or missing answer still conflicts: the total is exact,
  // tail semantics never weaken the count proof.
  await expect(assertAnswerHistory(pageOf([...texts, "extra"]), selectors, tail,
    { answerCount: total })).rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  await expect(assertAnswerHistory(pageOf(texts.slice(1)), selectors, tail,
    { answerCount: total })).rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  // Without answerCount the legacy exact-length proof is unchanged.
  await assertAnswerHistory(pageOf(texts.slice(0, 2)), selectors,
    texts.slice(0, 2).map((text) => digest(text)))
  await expect(assertAnswerHistory(pageOf(texts), selectors, tail))
    .rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
})

test("G3: cacheCatalogue refuses over-cap rows before caching and prunes expired cross-profile", async () => {
  const runtime = new BrowserRuntime("arena")
  try {
    expect(MAX_CATALOGUE_CACHE_ROWS).toBe(2000)
    let now = 5_000_000
    runtime.catalogueClock = () => now
    const profile = newProfileId(), other = newProfileId()
    // Over-cap input is refused whole (never truncated into a
    // silently incomplete catalogue) and nothing is cached.
    expect(() => runtime.cacheCatalogue(profile,
      catalogueRows(MAX_CATALOGUE_CACHE_ROWS + 1)))
      .toThrow("BROWSER_CATALOGUE_INCOMPLETE")
    expect(runtime.cachedCatalogue(profile)).toBeNull()
    // At-cap input still caches.
    expect(runtime.cacheCatalogue(profile,
      catalogueRows(MAX_CATALOGUE_CACHE_ROWS)).size).toBe(MAX_CATALOGUE_CACHE_ROWS)
    // Expired entries for OTHER profiles are pruned opportunistically
    // on read and on write, not only for the profile being read.
    runtime.cacheCatalogue(other, catalogueRows(2))
    const withBoth = runtime.catalogues.size
    now += CATALOGUE_TTL_MS + 1
    runtime.cacheCatalogue(profile, catalogueRows(1)) // write prunes `other`
    expect(runtime.catalogues.size).toBe(withBoth - 1)
    expect(runtime.cachedCatalogue(other)).toBeNull()
    now += CATALOGUE_TTL_MS + 1
    const stale = runtime.catalogues.size
    expect(runtime.cachedCatalogue(other)).toBeNull() // read prunes profile's too
    expect(runtime.catalogues.size).toBeLessThan(stale)
  } finally { await runtime.dispose() }
})

test("G4: accountBudget bails early on huge histories without rendering them", () => {
  // Count bail: 100k messages are refused from the array length and
  // bounded prefix scan alone; content past the scan ceiling is
  // never touched (poison getter), so nothing is rendered/copied.
  let touched = false
  const many = Array.from({ length: 100_000 }, (_, i) => {
    if (i === 50_000) {
      const message = { role: "user" }
      Object.defineProperty(message, "content", {
        get() { touched = true; throw new Error("rendered") }
      })
      return message
    }
    return { role: i % 2 ? "assistant" : "user", content: "x".repeat(100) }
  })
  const budget = accountBudget(many)
  expect(touched).toBe(false)
  expect(budget.truncated).toBe(true)
  expect(budget.withinBounds).toBe(false)
  expect(budget.messageCount).toBe(100_000)
  const count = budget.violations.find((v) => v.bound === "message-count")
  expect(count.actual).toBe(100_000)
  expect(count.limit).toBe(MAX_MESSAGES)
  // Byte violations provable from lower bounds are still named.
  // (The 2MiB bridge-body bound is not provable from the bounded
  // prefix scan, so it is correctly absent here.)
  const bounds = budget.violations.map((v) => v.bound)
  expect(bounds).toContain("transcript-bytes")
  for (const violation of budget.violations)
    if (violation.bound !== "message-count")
      expect(violation.actualIsLowerBound).toBe(true)

  // Byte bail: one huge message stops the scan; the next message's
  // content is never read and no JSON body estimate is stringified.
  let touchedSecond = false
  const second = { role: "assistant" }
  Object.defineProperty(second, "content", {
    get() { touchedSecond = true; throw new Error("rendered") }
  })
  const fat = accountBudget([
    { role: "user", content: "x".repeat(MAX_ACCOUNTING_CONTENT_CHARS + 1) },
    second
  ])
  expect(touchedSecond).toBe(false)
  expect(fat.truncated).toBe(true)
  expect(fat.violations.map((v) => v.bound)).toContain("transcript-bytes")
  expect(fat.transcriptBytes).toBeGreaterThan(MAX_TRANSCRIPT_BYTES)

  // Ordinary over-bound histories keep exact, untruncated accounting.
  const over = accountBudget(Array.from({ length: 262 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: "hello"
  })))
  expect(over.truncated).toBe(false)
  expect(over.violations.find((v) => v.bound === "message-count").actual).toBe(262)
  expect(over.violations.every((v) => !v.actualIsLowerBound)).toBe(true)

  // Compaction planning still gets exact before-figures for its
  // record even past the accounting ceiling (it pays full
  // normalization/hashing anyway); the bail is accounting-only.
  const huge = Array.from({ length: MAX_ACCOUNTING_MESSAGES + 500 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: `step ${i}`
  }))
  huge.push({ role: "user", content: "continue" })
  const plan = planCompaction(huge, {
    summary: "Goal and progress summarized by the host.",
    keepRecentMessages: 4, now: 1_700_000_000_000
  })
  expect(plan.accountingBefore.truncated).toBe(false)
  expect(plan.record.before.messageCount).toBe(huge.length)
  expect(plan.record.before.transcriptBytes)
    .toBe(plan.accountingBefore.transcriptBytes)
  expect(plan.accountingAfter.withinBounds).toBe(true)
})
