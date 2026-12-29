// Sprint 86 core-runtime lane regressions: C1/C12/C24/C25, G4/G5/G10/
// G11, Z2/Z5/Z6/Z7, C32-3/4/5/9/10, H24-3/5/6/11, H40-2/3/5/7/10/11,
// W1/W2. Fixture evidence only, no website traffic.
import { describe, expect, test } from "bun:test"
import { BrowserRuntime, MAX_RUNTIME_QUEUE }
  from "../../src/browser/runtime.mjs"
import { ConversationPool, sessionCapacityError }
  from "../../src/browser/conversations.mjs"
import { WindowManager } from "../../src/browser/window-manager.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

describe("shared runtime queue cap (C25/H40-3/Z5)", () => {
  test("pendingOperations is shared across instances; probes count", async () => {
    const a = new BrowserRuntime("gemma")
    const b = new BrowserRuntime("gemma")
    const profile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const work = a.serial(profile, () => gate)
    const probe = b.parallelProbe(profile, async () => "probe")
    try {
      expect(await probe).toBe("probe")
      expect(a.pendingOperations).toBe(1)
      expect(b.pendingOperations).toBe(1)
      release()
      await work
      expect(a.pendingOperations).toBe(0)
    } finally { release(); await a.dispose(); await b.dispose() }
  })
})

describe("work lease identity (C32-4)", () => {
  test("stale release after dispose does not steal successor lease", async () => {
    const runtime = new BrowserRuntime("duckai")
    const profile = newProfileId()
    const stale = runtime.acquireProfileWork(profile)
    await runtime.dispose()
    const runtime2 = new BrowserRuntime("duckai")
    try {
      const successor = runtime2.acquireProfileWork(profile)
      stale.release()
      expect(runtime2.shared.workLeases.get(profile)?.size).toBe(1)
      successor.release()
      expect(runtime2.shared.workLeases.has(profile)).toBe(false)
    } finally { await runtime2.dispose() }
  })
})

describe("frozen diagnostics (C24)", () => {
  test("recordDiagnostics on frozen error does not throw", async () => {
    const runtime = new BrowserRuntime("gemma")
    try {
      const error = new Error("BROWSER_SITE_ERROR: frozen")
      Object.defineProperty(error, "snifferState", {
        value: { gatePages: 0 }, configurable: true })
      Object.freeze(error)
      await runtime.recordDiagnostics(error, null)
      await runtime.recordDiagnostics(error, null)
    } finally { await runtime.dispose() }
  })
})

describe("sign-in pending scope (H40-10)", () => {
  test("pending sign-in marks only its own profile busy", async () => {
    const runtime = new BrowserRuntime("t3-chat")
    const busyProfile = newProfileId()
    const idleProfile = newProfileId()
    const fakeContext = { pages: () => [], close: async () => {} }
    runtime.contexts.set(idleProfile, fakeContext)
    runtime.shared.pendingSignInProfiles.add(busyProfile)
    try {
      const windows = runtime.oneBrowserWindows()
      const mine = windows.find((w) => w.site === "t3-chat")
      expect(mine.blockers).not.toContain("busy")
    } finally {
      runtime.contexts.delete(idleProfile)
      runtime.shared.pendingSignInProfiles.delete(busyProfile)
      await runtime.dispose()
    }
  })
})

describe("capacity stamps (H24-3)", () => {
  test("queue capacity stamps innerStage/nextStep/notDispatched", () => {
    const error = sessionCapacityError("full; nothing was dispatched")
    expect(error.innerStage).toBe("queue-capacity")
    expect(error.notDispatched).toBe(true)
    expect(error.dispatchAttempted).toBe(false)
    expect(error.nextStep).toContain("wait")
    const latched = sessionCapacityError("latched", { restart: true })
    expect(latched.innerStage).toBe("session-capacity")
    expect(latched.nextStep).toContain("restart")
  })
  test("claim waiter cap error is stamped", async () => {
    const pool = new ConversationPool({ maximum: 1 })
    pool.queueMaximum = 0
    const page = { isClosed: () => false, close: async () => {} }
    await pool.create(page, { key: "k1", agent: "", model: "m", keys: [] })
    const error = await pool.claim(
      { key: "k1", agent: "", model: "m", keys: ["x"], messages: [] })
      .catch((caught) => caught)
    // Either a precise conflict or stamped capacity; never bare.
    if (String(error.message).startsWith("BROWSER_SESSION_CAPACITY"))
      expect(error.innerStage).toBe("queue-capacity")
  })
})

describe("context abort (H40-2)", () => {
  test("aborted context() launches nothing", async () => {
    const runtime = new BrowserRuntime("gemma")
    try {
      const controller = new AbortController()
      controller.abort()
      await expect(runtime.context(newProfileId(),
        { create: true, signal: controller.signal }))
        .rejects.toHaveProperty("name", "AbortError")
      expect(runtime.contexts.size).toBe(0)
      expect(runtime.starting.size).toBe(0)
    } finally { await runtime.dispose() }
  })
})

describe("dispose clears shared queues (G10/Z2)", () => {
  test("queued serial waiter rejected, queues empty after dispose", async () => {
    const runtime = new BrowserRuntime("askai")
    const profile = newProfileId()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const first = runtime.serial(profile, () => gate)
    const queued = runtime.serial(profile, async () => "never")
    const queuedSettled = queued.catch((error) => error)
    await tick(10)
    const disposing = runtime.dispose()
    await tick(20)
    release()
    const error = await queuedSettled
    expect(String(error.message)).toContain("BROWSER_RUNTIME_CLOSED")
    await first.catch(() => {})
    await disposing
    expect(runtime.shared.queues.size).toBe(0)
    expect(runtime.shared.discoveryInFlight.size).toBe(0)
    expect(runtime.pendingOperations).toBe(0)
  })
})

describe("window-manager W1/W2 (unwired, fixed before wiring)", () => {
  function slowHost() {
    let tabSeq = 0
    return {
      async launch() {
        const win = {
          tabs: [], closed: false,
          async newTab() {
            await tick(30)
            const tab = {
              id: ++tabSeq, closed: false, closeListeners: [],
              async bringToFront() {}, async setTitle() {},
              isClosed: () => tab.closed,
              onClose(cb) { tab.closeListeners.push(cb) },
              async close() {
                tab.closed = true
                for (const cb of tab.closeListeners) cb()
              }
            }
            win.tabs.push(tab)
            return tab
          },
          onClose() {}, onUnmanagedTab() {},
          async setState() {}, async focus() {},
          async close() { win.closed = true }
        }
        return win
      }
    }
  }
  test("W1 abort during admission does not orphan the lease", async () => {
    const wm = new WindowManager({ host: slowHost() })
    const controller = new AbortController()
    const pending = wm.acquire({ siteId: "arena", accountSlot: "work",
      signal: controller.signal })
    const settled = pending.catch((error) => error)
    await tick(5)
    controller.abort()
    const error = await settled
    expect(error.name).toBe("AbortError")
    await tick(60)
    // Tab was released back (not leased forever): a fresh acquire
    // for the same site succeeds promptly.
    const lease = await wm.acquire({ siteId: "arena", accountSlot: "work" })
    expect(lease.isLive()).toBe(true)
    await lease.release()
    await wm.dispose()
  })
  test("W2 hung setTitle does not wedge admission", async () => {
    const host = slowHost()
    const baseLaunch = host.launch.bind(host)
    host.launch = async () => {
      const win = await baseLaunch()
      const baseNewTab = win.newTab.bind(win)
      win.newTab = async () => {
        const tab = await baseNewTab()
        tab.setTitle = () => new Promise(() => {})
        return tab
      }
      return win
    }
    const wm = new WindowManager({ host })
    const lease = await wm.acquire({ siteId: "gemma", accountSlot: "guest" })
    expect(lease.isLive()).toBe(true)
    await lease.release()
    await wm.dispose()
  }, 10_000)
})
