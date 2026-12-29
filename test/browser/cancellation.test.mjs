import { test, expect } from "bun:test"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

test("a cancelled queued close never closes a tab after the queue resumes", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  let closed = false, release
  const page = { isClosed: () => closed, close: async () => { closed = true } }
  const entry = await runtime.pool(profile).create(page, { model: "ui-fixture", key: "session" })
  const gate = new Promise((resolve) => { release = resolve })
  const blocked = runtime.serial(profile, () => gate)
  const abort = new AbortController()
  const closing = runtime.closeConversation(profile, entry.id, "", abort.signal)
  abort.abort()
  release()
  try {
    await blocked
    await expect(closing).rejects.toHaveProperty("name", "AbortError")
    await runtime.serial(profile, async () => {}) // drain the cancelled operation
    expect(closed).toBe(false)
    expect(runtime.pool(profile).entries.has(entry.id)).toBe(true)
  } finally { release(); await runtime.dispose() }
})

test("harness close forwards cancellation through to the runtime queue", async () => {
  let seen
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => ({
    closeConversation: async (_profile, _key, _agent, signal) => { seen = signal; return false }, dispose: async () => {}
  }) })
  const abort = new AbortController()
  try {
    await harness.closeConversation({ site: "gemma", conversationId: "session", agent: "planner" }, abort.signal)
    expect(seen).toBe(abort.signal)
  } finally { await harness.dispose() }
})

test("cancelled waiting calls free queue slots at once and do not execute later", async () => {
  const { MAX_PROFILE_QUEUE } = await import("../../src/browser/runtime.mjs")
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  let release, executed = 0
  const gate = new Promise((resolve) => { release = resolve })
  const first = runtime.serial(profile, () => gate)
  try {
    for (let i = 1; i < MAX_PROFILE_QUEUE; i++) {
      const controller = new AbortController()
      const pending = runtime.serial(profile, async () => { executed++ }, controller.signal)
      controller.abort()
      await expect(pending).rejects.toHaveProperty("name", "AbortError")
    }
    // Cycle 41 H40-1: dead waiters no longer hold slots, so new
    // work behind the one live operation is admitted, not refused
    // CAPACITY behind only-cancelled work.
    expect(runtime.queueDepths.get(profile)).toBe(1)
    const admitted = runtime.serial(profile, async () => "admitted")
    expect(await runtime.serial(newProfileId(), async () => "independent-profile")).toBe("independent-profile")
    release()
    await first
    expect(await admitted).toBe("admitted")
    expect(executed).toBe(0)
    expect(runtime.pendingOperations).toBe(0)
    expect(runtime.queueDepths.size).toBe(0)
    expect(await runtime.serial(profile, async () => "after-drain")).toBe("after-drain")
  } finally { release(); await runtime.dispose() }
})

test("runtime total queue capacity bounds many account profiles and recovers after drain", async () => {
  const { MAX_PROFILE_QUEUE, MAX_RUNTIME_QUEUE } = await import("../../src/browser/runtime.mjs")
  const runtime = new BrowserRuntime("gemma")
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const profiles = Array.from({ length: Math.ceil(MAX_RUNTIME_QUEUE / MAX_PROFILE_QUEUE) }, () => newProfileId())
  const work = Array.from({ length: MAX_RUNTIME_QUEUE }, (_, i) => runtime.serial(profiles[Math.floor(i / MAX_PROFILE_QUEUE)], () => gate))
  try {
    await expect(runtime.serial(newProfileId(), async () => {})).rejects.toThrow("BROWSER_SESSION_CAPACITY")
    release()
    await Promise.all(work)
    expect(runtime.pendingOperations).toBe(0)
    expect(runtime.queues.size).toBe(0)
    expect(await runtime.serial(newProfileId(), async () => "recovered")).toBe("recovered")
  } finally { release(); await Promise.allSettled(work); await runtime.dispose() }
})
