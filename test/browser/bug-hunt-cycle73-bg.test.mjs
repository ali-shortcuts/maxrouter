// Cycle 73 lane bg regressions (H72-2): background final thread
// proof ignored pendingUrl, so a managed tab at the site root
// slowly navigating to the user's personal thread (url still
// root, pendingUrl personal, status loading) passed every proof
// and the turn dispatched into that navigation. Thread proof now
// judges the effective URL (pendingUrl wins), a tab still
// navigating is never dispatched into, and a success snapshot
// taken mid-navigation never blesses the navigation target.
// Fixture evidence only: stub chrome in a vm, no real
// browser/site claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ROOT = "https://arena.ai/"
const OURS = "https://arena.ai/chat/ours123456"
const PERSONAL = "https://arena.ai/chat/personal123"

function loadBackground({ onOp } = {}) {
  const tabs = []
  const replies = []
  const opTabs = []
  const nowRef = { value: 1_000_000 }
  let creates = 0
  let handler = null
  class FakeDate extends Date {
    static now() { return nowRef.value }
  }
  // Load-wait polls sleep(250): advance virtual time by the poll
  // interval and resolve immediately, so a tab that never finishes
  // navigating exhausts its bounded wait deterministically.
  const fakeSetTimeout = (fn, ms, ...args) => {
    if (ms === 250) {
      nowRef.value += 250
      return setTimeout(fn, 0, ...args)
    }
    return setTimeout(fn, ms, ...args)
  }
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { handler = fn } },
    postMessage(value) { replies.push(value) }
  }
  const chrome = {
    runtime: {
      id: "test-extension-id",
      connectNative: () => port,
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) => `chrome-extension://test-extension-id/${path}`,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} }
    },
    tabs: {
      query: async ({ url } = {}) => {
        const origin = typeof url === "string"
          ? url.replace(/\/\*$/, "") : ""
        return tabs.filter((tab) => !origin
          || (tab.url || "").startsWith(origin + "/")
          || tab.url === origin)
      },
      create: async ({ url }) => {
        creates++
        const tab = {
          id: Math.max(0, ...tabs.map((entry) => entry.id)) + 1,
          windowId: 1, url, title: "Site", status: "complete",
          active: true, lastAccessed: 1 }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id)
        if (!tab) throw new Error("No tab with id")
        return tab
      },
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready" }
        opTabs.push(id)
        if (onOp) return onOp(message, id, tabs)
        return message.op === "discover-models"
          ? { ok: true, models: [{ label: "M", value: "M" }] }
          : { ok: true, text: "OK", dispatched: true }
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    },
    action: {
      setBadgeText: async () => {}, setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, Date: FakeDate,
      setTimeout: fakeSetTimeout, clearTimeout })
  async function waitReply(requestId, occurrence = 1) {
    const deadline = Date.now() + 10000
    for (;;) {
      const matches = replies.filter(
        (entry) => entry.requestId === requestId)
      if (matches.length >= occurrence)
        return matches[occurrence - 1]
      if (Date.now() >= deadline)
        throw new Error(
          `no reply ${occurrence} for ${requestId}: `
          + JSON.stringify(replies))
      await sleep(5)
    }
  }
  return { send: (message) => handler(message), waitReply, replies,
    opTabs, creates: () => creates, tabs, nowRef }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "arena",
  model: { label: "M", value: "M" }, prompt: "hi",
  timeoutMs: 600000, ...extra })

describe("H72-2 pendingUrl thread proof", () => {
  test("fresh turn, tab at root navigating to personal thread: replaces tab, never dispatches into navigation", async () => {
    const bg = loadBackground()
    bg.send({ type: "open-site", requestId: "o-73-1",
      siteId: "arena", timeoutMs: 600000 })
    await bg.waitReply("o-73-1")
    // User starts a slow navigation to their personal thread:
    // url still root, pendingUrl personal, status loading.
    Object.assign(bg.tabs[0],
      { pendingUrl: PERSONAL, status: "loading" })
    bg.send(chat("req-73-1", { freshConversation: true }))
    expect((await bg.waitReply("req-73-1")).ok).toBe(true)
    // Dispatched only into the replacement tab; the navigating
    // personal tab was never sent an op.
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([2])
    expect(bg.tabs[0].pendingUrl).toBe(PERSONAL)
  })

  test("non-fresh turn, tab navigating to personal thread: refuses pinned-thread-drift, nothing dispatched", async () => {
    const bg = loadBackground()
    bg.send({ type: "open-site", requestId: "o-73-2",
      siteId: "arena", timeoutMs: 600000 })
    await bg.waitReply("o-73-2")
    Object.assign(bg.tabs[0],
      { pendingUrl: PERSONAL, status: "loading" })
    bg.send(chat("req-73-2"))
    expect(await bg.waitReply("req-73-2")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([])
  })

  test("proven thread navigating to personal: continuation refuses, fresh replaces", async () => {
    let mode = "establish"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      if (mode === "establish")
        tabs.find((entry) => entry.id === id).url = OURS
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-73-3", { freshConversation: true }))
    expect((await bg.waitReply("req-73-3")).ok).toBe(true)
    mode = "ok"
    // Tab still shows the proven thread but is leaving it for
    // the personal thread.
    Object.assign(bg.tabs[0],
      { pendingUrl: PERSONAL, status: "loading" })
    bg.send(chat("req-73-4"))
    expect(await bg.waitReply("req-73-4")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1])
    bg.send(chat("req-73-5", { freshConversation: true }))
    expect((await bg.waitReply("req-73-5")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 2])
  })

  test("tab navigating back to the proven thread resumes once load settles", async () => {
    let mode = "establish"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      if (mode === "establish")
        tabs.find((entry) => entry.id === id).url = OURS
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-73-6", { freshConversation: true }))
    expect((await bg.waitReply("req-73-6")).ok).toBe(true)
    mode = "ok"
    // User had navigated to their personal thread and is now
    // navigating back to the proven one; the navigation settles
    // during the bounded load wait.
    Object.assign(bg.tabs[0], { url: PERSONAL,
      pendingUrl: OURS, status: "loading" })
    const settle = setTimeout(() => {
      Object.assign(bg.tabs[0], { url: OURS, status: "complete" })
      delete bg.tabs[0].pendingUrl
    }, 30)
    bg.send(chat("req-73-7"))
    expect((await bg.waitReply("req-73-7")).ok).toBe(true)
    clearTimeout(settle)
    expect(bg.opTabs).toEqual([1, 1])
  })

  test("tab still navigating to a proof-passing target after bounded wait refuses pinned-tab-navigating", async () => {
    const bg = loadBackground()
    bg.send({ type: "open-site", requestId: "o-73-3",
      siteId: "arena", timeoutMs: 600000 })
    await bg.waitReply("o-73-3")
    // Navigating to the root (no thread identity): proof passes,
    // but the navigation never settles, so dispatching would
    // click in the document being replaced.
    Object.assign(bg.tabs[0],
      { pendingUrl: ROOT, status: "loading" })
    bg.send(chat("req-73-8", { freshConversation: true }))
    expect(await bg.waitReply("req-73-8")).toMatchObject({
      ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      dispatched: false, errorStage: "pinned-tab-navigating" })
    expect(bg.opTabs).toEqual([])
  })

  test("fresh success snapshot mid-navigation to personal never blesses that thread", async () => {
    let mode = "navigate-personal"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      const tab = tabs.find((entry) => entry.id === id)
      if (mode === "navigate-personal") {
        // Turn succeeded at the root, but by the landed snapshot
        // the user is navigating the tab to their personal
        // thread: that target must not become the proven thread.
        Object.assign(tab,
          { pendingUrl: PERSONAL, status: "loading" })
      }
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-73-9", { freshConversation: true }))
    expect((await bg.waitReply("req-73-9")).ok).toBe(true)
    mode = "ok"
    // Navigation settles on the personal thread: a continuation
    // refuses instead of dispatching into it.
    Object.assign(bg.tabs[0], { url: PERSONAL, status: "complete" })
    delete bg.tabs[0].pendingUrl
    bg.send(chat("req-73-10"))
    expect(await bg.waitReply("req-73-10")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1])
  })

  test("pinned-tab-navigating keeps monitor cause and next step exact", () => {
    const reply = validateExistingBrowserResponse({
      requestId: "r-73", ok: false,
      error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
      errorStage: "pinned-tab-navigating" }, "r-73", "chat-turn")
    expect(reply.errorStage).toBe("pinned-tab-navigating")
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(
        new Error("BROWSER_TAB_UNAVAILABLE"),
        { innerStage: "pinned-tab-navigating" }),
      retry: { dispatched: false } })
    expect(event.detail.innerStage).toBe("pinned-tab-navigating")
    expect(event.detail.cause).toBe("identity-drift")
    expect(event.detail.nextAction).toBe("wait-then-retry-manually")
    expect(event.detail.evidence.complete).toBe(true)
  })
})
