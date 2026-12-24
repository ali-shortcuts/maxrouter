import { test, expect } from "bun:test"
import {
  WindowManager, playwrightWindowHost, tabLabel,
  DEFAULT_MAX_TABS, MAX_TABS_CEILING
} from "../../src/browser/window-manager.mjs"

// Lane A (one-browser window/tab manager) fixture proof. Owner model:
// ONE browser window total; ONE tab per site (per active account);
// every model of a site switches inside that site tab, never a window
// or tab per model; conversations/subagents queue serially on the
// site tab by default and get an extra bounded, labeled tab only when
// explicitly parallel; one shared catalogue tab; hard tab cap with a
// FIFO queue; idle tabs suspend only after a checkpoint; a challenge
// brings the single window to the front; normal work runs minimized /
// in the background; a closed browser cannot drive the UI, so it is
// reopened as exactly one window and work resumes from checkpoints.
// Pure coordination logic over a fake host: no real browser, no login,
// no website traffic.

let tabSeq = 0
function fakeHost({ failLaunches = 0 } = {}) {
  const host = {
    launches: 0, windows: [], failLaunches,
    async launch() {
      host.launches++
      if (host.failLaunches > 0) { host.failLaunches--; throw new Error("boom") }
      const win = {
        id: host.launches, tabs: [], state: "normal", closed: false,
        closeListeners: [], unmanagedListeners: [], focusCount: 0,
        async newTab() {
          const tab = {
            id: ++tabSeq, title: null, closed: false, frontCount: 0,
            closeListeners: [],
            async bringToFront() { tab.frontCount++ },
            async setTitle(title) { tab.title = title },
            isClosed: () => tab.closed,
            onClose(cb) { tab.closeListeners.push(cb) },
            async close() {
              if (tab.closed) return
              tab.closed = true
              for (const cb of tab.closeListeners) cb()
            }
          }
          win.tabs.push(tab)
          return tab
        },
        onClose(cb) { win.closeListeners.push(cb) },
        onUnmanagedTab(cb) { win.unmanagedListeners.push(cb) },
        async setState(state) { win.state = state },
        async focus() { win.focusCount++; win.state = "normal" },
        async close() { host.killWindow(win) }
      }
      host.windows.push(win)
      return win
    },
    // Simulate the owner closing the whole browser window.
    killWindow(win = host.windows.at(-1)) {
      if (!win || win.closed) return
      win.closed = true
      for (const tab of win.tabs) tab.closed = true
      for (const cb of win.closeListeners) cb()
    },
    // Simulate a site popup (window.open / sign-in popup) the manager
    // did not create.
    popup(win = host.windows.at(-1)) {
      const tab = { id: ++tabSeq, closed: false, isClosed: () => tab.closed }
      win.tabs.push(tab)
      for (const cb of win.unmanagedListeners) cb(tab)
      return tab
    },
    liveWindows: () => host.windows.filter((w) => !w.closed).length,
    liveTabs: () => host.windows.filter((w) => !w.closed)
      .flatMap((w) => w.tabs).filter((t) => !t.closed).length
  }
  return host
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
function manager(host, options = {}) {
  let now = 1_000_000
  const wm = new WindowManager({ host, clock: () => now, ...options })
  wm.advance = (ms) => { now += ms }
  return wm
}
const arena = (extra = {}) => ({ siteId: "arena", accountSlot: "work", ...extra })

// --- Lazy open + single-window invariant -----------------------------------

test("lazy: nothing launches until the first tab is requested; concurrent requests share one window", async () => {
  const host = fakeHost()
  const wm = manager(host)
  expect(host.launches).toBe(0)
  expect(wm.snapshot()).toMatchObject({ windowState: "closed", windowCount: 0, tabCount: 0 })
  const [a, b, c] = await Promise.all([
    wm.acquire(arena({ modelLabel: "Model X" })),
    wm.acquire({ siteId: "duckai", accountSlot: "guest" }),
    wm.acquire({ siteId: "gemma", accountSlot: "guest" })
  ])
  expect(host.launches).toBe(1)
  expect(host.liveWindows()).toBe(1)
  expect(host.liveTabs()).toBe(3)
  expect(wm.snapshot().windowCount).toBe(1)
  await Promise.all([a.release(), b.release(), c.release()])
  // Releasing leases never closes the window or the site tabs.
  expect(host.liveWindows()).toBe(1)
  expect(host.liveTabs()).toBe(3)
})

test("one tab per site: every model switches inside the site tab, never a tab per model", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const first = await wm.acquire(arena({ modelLabel: "Model X" }))
  expect(first.label).toBe("Arena · work · Model X")
  expect(first.tab.title).toBe("Arena · work · Model X")
  // Switching model inside the held site tab: same tab, relabeled.
  await first.switchModel("Model Y")
  expect(first.label).toBe("Arena · work · Model Y")
  expect(first.tab.title).toBe("Arena · work · Model Y")
  expect(host.liveTabs()).toBe(1)
  await first.release()
  // A later request for another model reuses the same site tab.
  const second = await wm.acquire(arena({ modelLabel: "Model Z" }))
  expect(second.tab).toBe(first.tab)
  expect(second.label).toBe("Arena · work · Model Z")
  expect(host.launches).toBe(1)
  expect(host.liveTabs()).toBe(1)
  await second.release()
})

test("all eight sites live as eight labeled tabs in the one window", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const sites = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
  const leases = []
  for (const siteId of sites)
    leases.push(await wm.acquire({ siteId, accountSlot: "guest", modelLabel: "M" }))
  expect(host.liveWindows()).toBe(1)
  expect(host.liveTabs()).toBe(8)
  const labels = wm.snapshot().tabs.map((t) => t.label)
  expect(labels).toContain("Duck.ai · guest · M")
  expect(labels).toContain("Arena · guest · M")
  expect(labels).toContain("DeepSeek Chat · guest · M")
  expect(new Set(labels).size).toBe(8)
  for (const lease of leases) await lease.release()
})

// --- Queue by default, parallel only when explicit --------------------------

test("conversations on one site queue FIFO on the site tab by default; no extra tab", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const order = []
  const first = await wm.acquire(arena({ conversationKey: "conv-a" }))
  const queued = ["conv-b", "conv-c"].map((conversationKey) =>
    wm.acquire(arena({ conversationKey })).then(async (lease) => {
      order.push(conversationKey)
      await tick()
      await lease.release()
    }))
  await tick()
  expect(host.liveTabs()).toBe(1)
  expect(wm.snapshot().queuedCount).toBe(2)
  await first.release()
  await Promise.all(queued)
  expect(order).toEqual(["conv-b", "conv-c"])
  expect(host.liveTabs()).toBe(1)
})

test("explicit parallel work gets a bounded labeled extra tab, closed on release", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const main = await wm.acquire(arena({ modelLabel: "Model X", conversationKey: "conv-a" }))
  const extra = await wm.acquire(arena({
    modelLabel: "Model Y", conversationKey: "conv-b", parallel: true
  }))
  expect(extra.tab).not.toBe(main.tab)
  expect(extra.label).toBe("Arena · work · Model Y · parallel")
  expect(host.liveTabs()).toBe(2)
  expect(host.liveWindows()).toBe(1)
  await extra.release()
  expect(host.liveTabs()).toBe(1)
  await main.release()
  expect(host.liveTabs()).toBe(1)
})

test("hard tab cap: excess tabs queue FIFO and are admitted in order as slots free", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 3 })
  const held = []
  for (const siteId of ["arena", "duckai", "gemma"])
    held.push(await wm.acquire({ siteId, accountSlot: "guest", conversationKey: `c-${siteId}` }))
  const admitted = []
  const waiting = ["g4f", "askai"].map((siteId) =>
    wm.acquire({ siteId, accountSlot: "guest" }).then(async (lease) => {
      admitted.push(siteId)
      held.push(lease)
    }))
  await tick()
  expect(host.liveTabs()).toBe(3)
  expect(wm.snapshot().queuedCount).toBe(2)
  // Freeing one slot (idle-suspend of a released site tab is covered
  // below; here an explicit close) admits exactly the FIFO head.
  await held[0].release()
  await wm.closeTab({ siteId: "arena", accountSlot: "guest" })
  await tick(); await tick()
  expect(admitted).toEqual(["g4f"])
  expect(host.liveTabs()).toBe(3)
  await held[1].release()
  await wm.closeTab({ siteId: "duckai", accountSlot: "guest" })
  await Promise.all(waiting)
  expect(admitted).toEqual(["g4f", "askai"])
  for (const lease of held.slice(2)) await lease.release()
})

test("queue is bounded and abortable; timeout fails precisely and frees the place", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 1, queueMaximum: 1 })
  const held = await wm.acquire(arena())
  const controller = new AbortController()
  const aborted = wm.acquire({ siteId: "duckai", accountSlot: "guest", signal: controller.signal })
  await expect(wm.acquire({ siteId: "gemma", accountSlot: "guest" }))
    .rejects.toThrow(/BROWSER_WINDOW_TAB_CAP/)
  controller.abort()
  await expect(aborted).rejects.toThrow(/AbortError|aborted/i)
  expect(wm.snapshot().queuedCount).toBe(0)
  const timed = wm.acquire({ siteId: "duckai", accountSlot: "guest", queueTimeoutMs: 20 })
  await expect(timed).rejects.toThrow(/BROWSER_WINDOW_QUEUE_TIMEOUT/)
  expect(wm.snapshot().queuedCount).toBe(0)
  await held.release()
})

test("a queued reuse of an idle site tab is not blocked behind a queued new-tab request", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 2 })
  const arenaLease = await wm.acquire(arena())
  const duck = await wm.acquire({ siteId: "duckai", accountSlot: "guest" })
  await arenaLease.release()
  // Cap is full, so a third site queues for a slot...
  const third = wm.acquire({ siteId: "gemma", accountSlot: "guest" })
  await tick()
  // ...but reusing the idle Arena tab needs no slot and proceeds.
  const reuse = await wm.acquire(arena({ modelLabel: "Model X" }))
  expect(reuse.tab).toBe(arenaLease.tab)
  await reuse.release()
  await duck.release()
  await wm.closeTab({ siteId: "duckai", accountSlot: "guest" })
  const gemma = await third
  expect(gemma.label).toContain("Gemma")
  await gemma.release()
})

// --- Shared catalogue tab ----------------------------------------------------

test("one shared catalogue tab serves every site, relabeled, never disturbing site tabs", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const chat = await wm.acquire(arena({ modelLabel: "Model X", conversationKey: "conv-a" }))
  const cat1 = await wm.acquireCatalogue(arena())
  expect(cat1.label).toBe("Arena · work · catalogue")
  expect(cat1.tab).not.toBe(chat.tab)
  await cat1.release()
  const cat2 = await wm.acquireCatalogue({ siteId: "duckai", accountSlot: "guest" })
  expect(cat2.tab).toBe(cat1.tab)
  expect(cat2.label).toBe("Duck.ai · guest · catalogue")
  await cat2.release()
  expect(host.liveTabs()).toBe(2)
  expect(host.liveWindows()).toBe(1)
  await chat.release()
})

// --- Idle suspend only after checkpoint -------------------------------------

test("idle tabs suspend only after a successful checkpoint, then resume lazily", async () => {
  const host = fakeHost()
  const wm = manager(host, { idleMs: 60_000 })
  let checkpointCalls = 0
  let checkpointOk = false
  const lease = await wm.acquire(arena({
    conversationKey: "conv-a",
    checkpoint: async () => { checkpointCalls++; return checkpointOk ? "ckpt-1" : null }
  }))
  await lease.release()
  wm.advance(61_000)
  // Checkpoint refuses: the tab stays, nothing is discarded.
  let result = await wm.sweep()
  expect(result.suspended).toEqual([])
  expect(host.liveTabs()).toBe(1)
  expect(checkpointCalls).toBe(1)
  // Checkpoint succeeds: tab closes, a resumable descriptor remains.
  checkpointOk = true
  result = await wm.sweep()
  expect(result.suspended).toHaveLength(1)
  expect(host.liveTabs()).toBe(0)
  expect(wm.snapshot().resumableCount).toBe(1)
  // Resuming reopens exactly one tab in the same window, flagged.
  const resumed = await wm.acquire(arena({ conversationKey: "conv-a" }))
  expect(resumed.resumedFromCheckpoint).toBe("ckpt-1")
  expect(host.liveTabs()).toBe(1)
  expect(host.launches).toBe(1)
  await resumed.release()
})

test("a leased or recently used tab is never idle-suspended; catalogue needs no checkpoint", async () => {
  const host = fakeHost()
  const wm = manager(host, { idleMs: 60_000 })
  const lease = await wm.acquire(arena({ conversationKey: "conv-a" }))
  const cat = await wm.acquireCatalogue(arena())
  await cat.release()
  wm.advance(61_000)
  const result = await wm.sweep()
  expect(result.suspended.map((s) => s.kind)).toEqual(["catalogue"])
  expect(host.liveTabs()).toBe(1)
  await lease.release()
  // Just released: idle clock runs from release, not from open.
  expect((await wm.sweep()).suspended).toEqual([])
})

test("at the cap, a new tab first idle-suspends the oldest checkpointed idle tab instead of queueing", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 2, idleMs: 60_000 })
  const a = await wm.acquire({
    ...arena(), conversationKey: "conv-a", checkpoint: async () => "ckpt-a"
  })
  const b = await wm.acquire({ siteId: "duckai", accountSlot: "guest" })
  await a.release()
  wm.advance(61_000) // Arena is idle-expired; Duck.ai is still leased
  await b.release()
  const c = await wm.acquire({ siteId: "gemma", accountSlot: "guest" })
  expect(host.liveTabs()).toBe(2)
  expect(wm.snapshot().tabs.map((t) => t.siteId).sort()).toEqual(["duckai", "gemma"])
  expect(wm.snapshot().resumableCount).toBe(1)
  await c.release()
})

// --- Challenge front, minimized/background operation -------------------------

test("normal work runs minimized without surfacing; a challenge restores the one window and fronts its tab", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const lease = await wm.acquire(arena({ modelLabel: "Model X" }))
  await wm.minimize()
  expect(wm.snapshot().windowState).toBe("minimized")
  expect(host.windows[0].state).toBe("minimized")
  // Acquiring/switching models in the background never un-minimizes.
  await lease.switchModel("Model Y")
  const duck = await wm.acquire({ siteId: "duckai", accountSlot: "guest" })
  expect(host.windows[0].state).toBe("minimized")
  expect(host.windows[0].focusCount).toBe(0)
  await duck.release()
  // Challenge: restore + front the exact tab, re-assert its label.
  lease.tab.title = "site overwrote this"
  const surfaced = await wm.surfaceForChallenge(lease)
  expect(surfaced).toMatchObject({ surfaced: true, windowState: "normal" })
  expect(host.windows[0].state).toBe("normal")
  expect(lease.tab.frontCount).toBe(1)
  expect(lease.tab.title).toBe("Arena · work · Model Y")
  await lease.release()
})

// --- Closed browser: honest reopen + checkpoint resume -----------------------

test("closed browser cannot drive the UI: leases fail precisely, queued work auto-reopens exactly one window", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 1 })
  const held = await wm.acquire(arena({ conversationKey: "conv-a" }))
  const queued = wm.acquire({ siteId: "duckai", accountSlot: "guest" })
  await tick()
  host.killWindow()
  expect(held.isLive()).toBe(false)
  expect(() => held.assertLive()).toThrow(/BROWSER_WINDOW_CLOSED/)
  // The queued request reopens exactly one fresh window and proceeds.
  const duck = await queued
  expect(host.launches).toBe(2)
  expect(host.liveWindows()).toBe(1)
  expect(duck.label).toContain("Duck.ai")
  await duck.release()
  await held.release() // releasing a dead lease is a no-op, not a crash
})

test("with no pending work a closed browser stays closed until the next request (lazy, light)", async () => {
  const host = fakeHost()
  const wm = manager(host, { idleMs: 60_000 })
  const lease = await wm.acquire(arena({
    conversationKey: "conv-a", checkpoint: async () => "ckpt-9"
  }))
  await lease.release()
  wm.advance(61_000)
  await wm.sweep()
  host.killWindow()
  await tick()
  expect(host.launches).toBe(1)
  expect(wm.snapshot()).toMatchObject({ windowState: "closed", windowCount: 0, resumableCount: 1 })
  // Next request reopens one window and resumes from the checkpoint.
  const resumed = await wm.acquire(arena({ conversationKey: "conv-a" }))
  expect(host.launches).toBe(2)
  expect(host.liveWindows()).toBe(1)
  expect(resumed.resumedFromCheckpoint).toBe("ckpt-9")
  await resumed.release()
})

test("launch failure is precise, single-flight clears, and a later request may retry", async () => {
  const host = fakeHost({ failLaunches: 1 })
  const wm = manager(host)
  await expect(wm.acquire(arena())).rejects.toThrow(/BROWSER_WINDOW_LAUNCH_FAILED/)
  expect(wm.snapshot().windowCount).toBe(0)
  const lease = await wm.acquire(arena())
  expect(host.launches).toBe(2)
  expect(host.liveWindows()).toBe(1)
  await lease.release()
})

// --- Account separation inside one window ------------------------------------

test("a second account of the same site never silently shares the first account's tab or cookie jar", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const work = await wm.acquire(arena({ modelLabel: "Model X" }))
  await work.release()
  // Same site, other account: precise refusal, no tab created, the
  // work tab is untouched. (One window = one cookie jar per origin;
  // pretending otherwise would show the wrong account.)
  await expect(wm.acquire({ siteId: "arena", accountSlot: "personal" }))
    .rejects.toThrow(/BROWSER_WINDOW_ACCOUNT_JAR_CONFLICT/)
  expect(host.liveTabs()).toBe(1)
  // A different site under another account is fine in the same window.
  const duck = await wm.acquire({ siteId: "duckai", accountSlot: "personal" })
  expect(host.liveTabs()).toBe(2)
  await duck.release()
  // Explicit account switch: checkpoint-gated close of the site's
  // tabs, then the new account may open its own labeled tab.
  await expect(wm.switchAccount("arena", "personal"))
    .rejects.toThrow(/BROWSER_WINDOW_CHECKPOINT_REQUIRED/)
  const switched = await wm.switchAccount("arena", "personal", {
    checkpoint: async () => "ckpt-switch"
  })
  expect(switched).toMatchObject({ siteId: "arena", accountSlot: "personal" })
  const personal = await wm.acquire({ siteId: "arena", accountSlot: "personal", modelLabel: "Model X" })
  expect(personal.label).toBe("Arena · personal · Model X")
  expect(personal.tab).not.toBe(work.tab)
  await personal.release()
})

// --- Labels, validation, snapshot hygiene ------------------------------------

test("labels are bounded and sanitized; invalid requests fail before any launch", async () => {
  const host = fakeHost()
  const wm = manager(host)
  expect(tabLabel({ siteId: "arena", accountSlot: "work", modelLabel: "Model X" }))
    .toBe("Arena · work · Model X")
  expect(tabLabel({ siteId: "arena", accountSlot: "work" })).toBe("Arena · work")
  expect(tabLabel({ siteId: "arena", accountSlot: "work", kind: "catalogue" }))
    .toBe("Arena · work · catalogue")
  const long = tabLabel({ siteId: "arena", accountSlot: "work", modelLabel: "x".repeat(200) })
  expect(long.length).toBeLessThanOrEqual(80)
  await expect(wm.acquire({ siteId: "nope", accountSlot: "work" })).rejects.toThrow()
  await expect(wm.acquire(arena({ accountSlot: "a@b.example" }))).rejects.toThrow(/INVALID_ACCOUNT_SLOT/)
  await expect(wm.acquire(arena({ modelLabel: "bad\nlabel" }))).rejects.toThrow(/INVALID_WINDOW_TAB_REQUEST/)
  await expect(wm.acquire(arena({ conversationKey: "has space" }))).rejects.toThrow(/INVALID_WINDOW_TAB_REQUEST/)
  expect(host.launches).toBe(0)
  expect(DEFAULT_MAX_TABS).toBeGreaterThanOrEqual(8)
  expect(() => manager(fakeHost(), { maxTabs: MAX_TABS_CEILING + 1 }))
    .toThrow(/INVALID_WINDOW_MANAGER_OPTIONS/)
  expect(() => manager(fakeHost(), { maxTabs: 0 })).toThrow(/INVALID_WINDOW_MANAGER_OPTIONS/)
})

test("snapshot counts windows/tabs/queue and never exposes conversation keys in plaintext", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const lease = await wm.acquire(arena({ modelLabel: "Model X", conversationKey: "conv-secret-1" }))
  const snap = wm.snapshot()
  expect(snap).toMatchObject({ windowCount: 1, tabCount: 1, queuedCount: 0, maxTabs: DEFAULT_MAX_TABS })
  expect(JSON.stringify(snap)).not.toContain("conv-secret-1")
  expect(snap.tabs[0]).toMatchObject({
    siteId: "arena", accountSlot: "work", modelLabel: "Model X",
    kind: "site", leased: true, holdsConversation: true
  })
  expect(snap.tabs[0].conversationDigest).toMatch(/^[0-9a-f]{16}$/)
  await lease.release()
})

test("unmanaged popup tabs are counted against the cap and reported, never adopted", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 2 })
  const lease = await wm.acquire(arena())
  host.popup()
  expect(wm.snapshot()).toMatchObject({ tabCount: 2, unmanagedTabCount: 1 })
  const queued = wm.acquire({ siteId: "duckai", accountSlot: "guest" })
  await tick()
  expect(wm.snapshot().queuedCount).toBe(1)
  await lease.release()
  await wm.dispose()
  await expect(queued).rejects.toThrow(/BROWSER_WINDOW_CLOSED/)
})

test("dispose closes the one window exactly once and rejects queued work", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 1 })
  const lease = await wm.acquire(arena())
  const queued = wm.acquire({ siteId: "duckai", accountSlot: "guest" })
  await tick(); await tick(); await tick()
  await wm.dispose()
  await expect(queued).rejects.toThrow(/BROWSER_WINDOW_CLOSED/)
  expect(host.liveWindows()).toBe(0)
  await wm.dispose()
  await lease.release()
  await expect(wm.acquire(arena())).rejects.toThrow(/BROWSER_WINDOW_CLOSED/)
})

test("startMinimized launches the one window minimized; explicit focus restores it", async () => {
  const host = fakeHost()
  const wm = manager(host, { startMinimized: true })
  const lease = await wm.acquire(arena())
  expect(host.windows[0].state).toBe("minimized")
  expect(wm.snapshot().windowState).toBe("minimized")
  await wm.focusWindow()
  expect(host.windows[0].state).toBe("normal")
  await lease.release()
})

test("a site tab the owner closes individually reopens in the same window on next use", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const lease = await wm.acquire(arena({ conversationKey: "conv-a" }))
  await lease.tab.close() // owner closes just this tab
  expect(lease.isLive()).toBe(false)
  expect(host.liveWindows()).toBe(1)
  const reopened = await wm.acquire(arena({ conversationKey: "conv-a" }))
  expect(reopened.tab).not.toBe(lease.tab)
  expect(host.launches).toBe(1)
  expect(host.liveTabs()).toBe(1)
  await reopened.release()
  await lease.release()
})

test("catalogue reuse works at the cap; account switch refuses while work is leased", async () => {
  const host = fakeHost()
  const wm = manager(host, { maxTabs: 2 })
  const chat = await wm.acquire(arena({ conversationKey: "conv-a" }))
  const cat = await wm.acquireCatalogue(arena())
  await cat.release()
  const catAgain = await wm.acquireCatalogue({ siteId: "duckai", accountSlot: "guest" })
  expect(catAgain.tab).toBe(cat.tab)
  await catAgain.release()
  await expect(wm.switchAccount("arena", "personal", { checkpoint: async () => "x" }))
    .rejects.toThrow(/BROWSER_WINDOW_ACCOUNT_BUSY/)
  await chat.release()
})

// --- Playwright host adapter (fake context, no real browser) -----------------

test("playwright adapter: one persistent context, CDP window state, title labels, popup tracking", async () => {
  const calls = []
  const pages = []
  const listeners = {}
  const makePage = () => {
    const page = {
      closed: false, title: null,
      isClosed: () => page.closed,
      async bringToFront() { calls.push("bringToFront") },
      async evaluate(fn, arg) { page.title = arg; calls.push(["title", arg]) },
      async close() { page.closed = true; for (const cb of listeners.pageClose ?? []) cb() },
      on(event, cb) { (listeners[event] ??= []).push(cb) }
    }
    pages.push(page)
    return page
  }
  const first = makePage()
  const context = {
    pages: () => pages.filter((p) => !p.closed),
    async newPage() { const p = makePage(); for (const cb of listeners.page ?? []) cb(p); return p },
    on(event, cb) { (listeners[event] ??= []).push(cb) },
    async newCDPSession() {
      return {
        async send(method, params) {
          calls.push([method, params])
          if (method === "Browser.getWindowForTarget")
            return { windowId: 42, bounds: { windowState: "normal" } }
          return {}
        },
        async detach() {}
      }
    },
    async close() { for (const cb of listeners.close ?? []) cb() }
  }
  let launches = 0
  const host = playwrightWindowHost({
    launchPersistentContext: async (dir, options) => {
      launches++
      expect(dir).toBe("/tmp/profile")
      expect(options.headless).toBe(false)
      return context
    },
    profileDir: "/tmp/profile"
  })
  const wm = manager(host)
  const lease = await wm.acquire(arena({ modelLabel: "Model X" }))
  // The context's initial page is reused as the first tab.
  expect(launches).toBe(1)
  expect(pages).toHaveLength(1)
  expect(first.title).toBe("Arena · work · Model X")
  await wm.minimize()
  expect(calls).toContainEqual(["Browser.setWindowBounds",
    { windowId: 42, bounds: { windowState: "minimized" } }])
  await wm.surfaceForChallenge(lease)
  expect(calls).toContainEqual(["Browser.setWindowBounds",
    { windowId: 42, bounds: { windowState: "normal" } }])
  expect(calls).toContain("bringToFront")
  // A popup page the manager did not create is reported unmanaged.
  const popup = makePage()
  for (const cb of listeners.page ?? []) cb(popup)
  expect(wm.snapshot().unmanagedTabCount).toBe(1)
  await lease.release()
  await wm.dispose()
})

// --- Hunter High 7/8 regressions -------------------------------------------

test("catalogue reuse records the cookie-jar owner for the relabeled site", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const cat1 = await wm.acquireCatalogue({ siteId: "duckai", accountSlot: "guest" })
  await cat1.release()
  const cat2 = await wm.acquireCatalogue(arena()) // reuse, relabel arena/work
  expect(cat2.tab).toBe(cat1.tab)
  await cat2.release()
  await expect(wm.acquire({ siteId: "arena", accountSlot: "personal" }))
    .rejects.toThrow(/BROWSER_WINDOW_ACCOUNT_JAR_CONFLICT/)
})

test("account switch closes the catalogue tab bound to the old account", async () => {
  const host = fakeHost()
  const wm = manager(host)
  const chat = await wm.acquire(arena({ conversationKey: "conv-a" }))
  const cat = await wm.acquireCatalogue(arena())
  await chat.release(); await cat.release()
  await wm.switchAccount("arena", "personal", { checkpoint: async () => "cp-1" })
  expect(cat.tab.closed).toBe(true)
  const cat2 = await wm.acquireCatalogue({ siteId: "arena", accountSlot: "personal" })
  expect(cat2.tab).not.toBe(cat.tab)
  await cat2.release()
})

test("dispose during in-flight launch closes the late window and rejects the waiter", async () => {
  let resolveLaunch
  const win = {
    tabs: [], closed: false,
    async newTab() { throw new Error("must not open a tab after dispose") },
    onClose() {}, onUnmanagedTab() {},
    async setState() {}, async focus() {},
    async close() { win.closed = true }
  }
  const host = { launch: () => new Promise((r) => { resolveLaunch = () => r(win) }) }
  const wm = manager(host)
  const pending = wm.acquire(arena())
  let rejection = null
  pending.catch((error) => { rejection = error })
  for (let i = 0; i < 100 && !resolveLaunch; i++) await tick()
  await wm.dispose()
  resolveLaunch()
  for (let i = 0; i < 100 && (!rejection || !win.closed); i++) await tick()
  expect(rejection?.message).toMatch(/BROWSER_WINDOW_CLOSED/)
  expect(win.closed).toBe(true)
  expect(wm.snapshot().windowCount).toBe(0)
}, 30_000)
