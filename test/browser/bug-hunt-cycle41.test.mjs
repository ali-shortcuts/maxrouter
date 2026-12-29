// Bug hunt cycle 41 regression (core dispatch/queue slice,
// H40-1/H40-9/H40-12):
// H40-1 dead serial waiters (queue-expired or aborted while queued
// behind a long operation) kept their queue-depth slot until every
// predecessor settled, so new work failed BROWSER_SESSION_CAPACITY
// behind only-expired work. The serial queue is now an explicit
// FIFO: dead waiters are removed and their slot frees at once,
// without letting dead chain nodes accumulate without bound.
// H40-9 complete() aliased the caller's keys array as
// entry.request; later caller mutation rewrote recorded history.
// H40-12 find() refreshed lastUsed before busy/uncertain/history/
// tool validation, so refused probes kept idle entries young.
// Fixture evidence only, no website traffic.
import { describe, expect, test } from "bun:test"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import { ConversationPool, messageKeys }
  from "../../src/browser/conversations.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { BrowserRuntime, MAX_PROFILE_QUEUE }
  from "../../src/browser/runtime.mjs"

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

describe("H40-1 dead serial waiters free their queue slot", () => {
  test("expired waiters: new work admitted behind one live operation", async () => {
    const runtime = new BrowserRuntime("gemma")
    const profile = newProfileId()
    let release, expiredRan = 0
    const gate = new Promise((resolve) => { release = resolve })
    const first = runtime.serial(profile, () => gate)
    try {
      // Two full rounds of fill-and-expire: dead waiters must not
      // accumulate against capacity (or as retained chain nodes).
      for (let round = 0; round < 2; round++) {
        const dead = []
        for (let i = 1; i < MAX_PROFILE_QUEUE; i++)
          dead.push(runtime.serial(profile,
            async () => { expiredRan++ }, null, { queueTimeoutMs: 20 }))
        const settled = await Promise.allSettled(dead)
        expect(settled.every((item) => item.status === "rejected"
          && /BROWSER_QUEUE_TIMEOUT/.test(item.reason.message))).toBe(true)
        // Only the live first operation still counts.
        expect(runtime.queueDepths.get(profile)).toBe(1)
        expect(runtime.pendingOperations).toBe(1)
      }
      // New work is admitted (queued behind the live operation),
      // not refused CAPACITY behind only-expired work.
      let admittedRan = false
      const admitted = runtime.serial(profile,
        async () => { admittedRan = true; return "admitted" })
      expect(runtime.queueDepths.get(profile)).toBe(2)
      release()
      await first
      expect(await admitted).toBe("admitted")
      expect(admittedRan).toBe(true)
      expect(expiredRan).toBe(0)
      expect(runtime.pendingOperations).toBe(0)
      expect(runtime.queueDepths.size).toBe(0)
      expect(runtime.queues.size).toBe(0)
    } finally { release(); await runtime.dispose() }
  })

  test("aborted waiters free slots; FIFO order of live work holds", async () => {
    const runtime = new BrowserRuntime("gemma")
    const profile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const order = []
    const first = runtime.serial(profile, async () => {
      await gate; order.push("first")
    })
    try {
      const liveA = runtime.serial(profile,
        async () => { order.push("a") })
      for (let i = 0; i < MAX_PROFILE_QUEUE; i++) {
        const controller = new AbortController()
        const pending = runtime.serial(profile,
          async () => { order.push("dead") }, controller.signal)
        controller.abort()
        await expect(pending).rejects.toHaveProperty("name", "AbortError")
      }
      const liveB = runtime.serial(profile,
        async () => { order.push("b"); return "b" })
      release()
      await first
      await liveA
      expect(await liveB).toBe("b")
      expect(order).toEqual(["first", "a", "b"])
      expect(runtime.pendingOperations).toBe(0)
      expect(runtime.queues.size).toBe(0)
    } finally { release(); await runtime.dispose() }
  })

  test("live-full capacity error names bound, counts, stage, next step", async () => {
    const runtime = new BrowserRuntime("gemma")
    const profile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const work = [runtime.serial(profile, () => gate)]
    try {
      for (let i = 1; i < MAX_PROFILE_QUEUE; i++)
        work.push(runtime.serial(profile, async () => {}))
      const error = await runtime.serial(profile, async () => {})
        .catch((caught) => caught)
      expect(error.message).toContain("BROWSER_SESSION_CAPACITY")
      expect(error.message).toContain("profile queue is full")
      expect(error.message)
        .toContain(`profile depth ${MAX_PROFILE_QUEUE}/${MAX_PROFILE_QUEUE}`)
      expect(error.message).toContain("nothing was dispatched")
      expect(error.message).toContain("then retry")
      expect(error.innerStage).toBe("queue-capacity")
      expect(error.notDispatched).toBe(true)
      expect(error.dispatchAttempted).toBe(false)
      // Monitor precision: queue-capacity is busy/wait, never the
      // safety-guard restart-host diagnosis.
      const event = sanitizeBugEvent({ site: "gemma",
        operation: "chat", stage: "chat-turn", error })
      expect(event.detail.cause).toBe("conversation-busy")
      expect(event.detail.nextAction).toBe("wait-for-current-operation")
      expect(event.detail.innerStage).toBe("queue-capacity")
    } finally {
      release()
      await Promise.allSettled(work)
      await runtime.dispose()
    }
  })

  test("abort after start stops caller, slot frees on completion", async () => {
    const runtime = new BrowserRuntime("gemma")
    const profile = newProfileId()
    let release, started = false
    const gate = new Promise((resolve) => { release = resolve })
    const controller = new AbortController()
    const work = runtime.serial(profile, async () => {
      started = true
      await gate
      return "done"
    }, controller.signal)
    try {
      await tick(10)
      expect(started).toBe(true)
      controller.abort()
      await expect(work).rejects.toHaveProperty("name", "AbortError")
      // Started work still owns its slot until it completes.
      expect(runtime.queueDepths.get(profile)).toBe(1)
      release()
      await tick(10)
      expect(runtime.pendingOperations).toBe(0)
      expect(runtime.queueDepths.size).toBe(0)
      expect(runtime.queues.size).toBe(0)
    } finally { release(); await runtime.dispose() }
  })
})

describe("H40-9/H40-12 conversation history integrity", () => {
  const page = () => ({ isClosed: () => false, close: async () => {} })
  const first = [{ role: "user", content: "hello" }]
  const follow = [...first, { role: "assistant", content: "answer" },
    { role: "user", content: "next" }]
  const identity = (messages, key = "host-session") => ({
    key, agent: "", model: "model",
    keys: messageKeys(messages), messages })

  test("complete() copies caller keys; mutation cannot rewrite history", async () => {
    const pool = new ConversationPool()
    const entry = await pool.create(page(), identity(first))
    const keys = messageKeys(first)
    pool.complete(entry, keys, "answer")
    const recorded = [...entry.request]
    const expected = [...entry.expected]
    keys[0] = "mutated"
    keys.push("extra")
    expect(entry.request).toEqual(recorded)
    expect(entry.request).not.toBe(keys)
    expect(entry.expected).toEqual(expected)
    // Cached retry and continuation still validate against the
    // history that was actually sent.
    expect(pool.find(identity(first)).cached).toBe(true)
    expect(pool.find(identity(follow)).entry).toBe(entry)
  })

  test("find() refreshes lastUsed only on a validated hit", async () => {
    let now = 1_000
    const pool = new ConversationPool({ clock: () => now })
    const entry = await pool.create(page(), identity(first))
    pool.complete(entry, messageKeys(first), "answer")
    expect(entry.lastUsed).toBe(1_000)
    // History-mismatch refusal does not refresh.
    now = 2_000
    expect(() => pool.find(identity(
      [{ role: "user", content: "edited" }])))
      .toThrow("BROWSER_CONVERSATION_CONFLICT")
    expect(entry.lastUsed).toBe(1_000)
    // Busy refusal does not refresh.
    entry.busy = true
    expect(() => pool.find(identity(follow)))
      .toThrow("BROWSER_CONVERSATION_BUSY")
    expect(entry.lastUsed).toBe(1_000)
    entry.busy = false
    // Validated continuation refreshes.
    expect(pool.find(identity(follow)).entry).toBe(entry)
    expect(entry.lastUsed).toBe(2_000)
    // Cached exact retry refreshes.
    now = 3_000
    expect(pool.find(identity(first)).cached).toBe(true)
    expect(entry.lastUsed).toBe(3_000)
  })
})
