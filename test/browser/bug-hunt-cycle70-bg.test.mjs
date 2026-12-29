// Cycle 70 lane bg regressions (H69-1/H69-2): an uncertain
// fresh/root chat turn must never record whatever thread the tab
// landed on (possibly the user's personal thread) as continuable,
// and the uncertain-turn dedupe tombstone must not be evicted by
// unrelated op volume, or a retry duplicate-sends a turn that may
// already have landed. Fixture evidence only: stub chrome in a
// vm, no real browser/site claim.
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
    { chrome, console, Date: FakeDate, setTimeout, clearTimeout })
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
  timeoutMs: 10000, ...extra })
const discover = (requestId) => ({
  type: "discover-models", requestId, siteId: "arena",
  timeoutMs: 10000 })
const uncertain = { ok: false, error: "BROWSER_TURN_UNCERTAIN",
  dispatched: true, errorStage: "turn-deadline" }

describe("H69-1 uncertain fresh/root landing is never continuable", () => {
  test("uncertain fresh turn landing on a personal thread: next turn refuses, discovery replaces", async () => {
    let mode = "uncertain-personal"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      const tab = tabs.find((entry) => entry.id === id)
      if (mode === "uncertain-personal") {
        // The user navigated MaxRouter's tab to their personal
        // thread while the fresh turn was in flight; the turn
        // then ended uncertain (may already have landed).
        tab.url = PERSONAL
        return uncertain
      }
      return message.op === "discover-models"
        ? { ok: true, models: [{ label: "M", value: "M" }] }
        : { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-h691-1", { freshConversation: true }))
    // Truthful stamp: dispatched, do-not-resend, exact stage.
    expect(await bg.waitReply("req-h691-1")).toMatchObject(uncertain)
    mode = "ok"
    // The personal thread was not blessed as continuable: a
    // deliberate new message refuses proven-not-dispatched at
    // pinned-thread-drift instead of dispatching into it.
    bg.send(chat("req-h691-2"))
    expect(await bg.waitReply("req-h691-2")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1])
    // Discovery replaces the tab instead of picking inside the
    // personal thread.
    bg.send(discover("req-h691-3"))
    expect((await bg.waitReply("req-h691-3")).ok).toBe(true)
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([1, 2])
    expect(bg.tabs[0].url).toBe(PERSONAL)
  })

  test("uncertain root first turn landing on a personal thread refuses the same way", async () => {
    let mode = "uncertain-personal"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      if (mode === "uncertain-personal") {
        tabs.find((entry) => entry.id === id).url = PERSONAL
        return uncertain
      }
      return { ok: true, text: "OK", dispatched: true }
    } })
    // No fresh flag: dispatched at the root with no proven
    // identity, so the landed identity is equally unproven.
    bg.send(chat("req-h691-4"))
    expect(await bg.waitReply("req-h691-4")).toMatchObject(uncertain)
    mode = "ok"
    bg.send(chat("req-h691-5"))
    expect(await bg.waitReply("req-h691-5")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1])
    // A fresh conversation recovers by replacing the tab.
    bg.send(chat("req-h691-6", { freshConversation: true }))
    expect((await bg.waitReply("req-h691-6")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 2])
    expect(bg.tabs[0].url).toBe(PERSONAL)
  })

  test("uncertain continuation staying on the proven thread remains continuable", async () => {
    let mode = "establish"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      const tab = tabs.find((entry) => entry.id === id)
      if (mode === "establish") tab.url = OURS
      if (mode === "uncertain-ours") return uncertain
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-h691-7", { freshConversation: true }))
    expect((await bg.waitReply("req-h691-7")).ok).toBe(true)
    // Uncertain, but the tab still shows exactly the proven
    // thread the turn was dispatched into: that identity is
    // positively proven, so no over-refusal follows.
    mode = "uncertain-ours"
    bg.send(chat("req-h691-8"))
    expect(await bg.waitReply("req-h691-8")).toMatchObject(uncertain)
    mode = "ok"
    bg.send(chat("req-h691-9"))
    expect((await bg.waitReply("req-h691-9")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1, 1])
  })

  test("uncertain fresh turn from a proven thread never overwrites the prior record", async () => {
    let mode = "establish"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      const tab = tabs.find((entry) => entry.id === id)
      if (mode === "establish") tab.url = OURS
      if (mode === "uncertain-personal") {
        tab.url = PERSONAL
        return uncertain
      }
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-h691-10", { freshConversation: true }))
    expect((await bg.waitReply("req-h691-10")).ok).toBe(true)
    mode = "uncertain-personal"
    bg.send(chat("req-h691-11", { freshConversation: true }))
    expect(await bg.waitReply("req-h691-11")).toMatchObject(uncertain)
    mode = "ok"
    bg.send(chat("req-h691-12"))
    expect(await bg.waitReply("req-h691-12")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1, 1])
    // The prior proven record stands: navigating back resumes it.
    bg.tabs[0].url = OURS
    bg.send(chat("req-h691-13"))
    expect((await bg.waitReply("req-h691-13")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1, 1])
  })

  test("refusal stage keeps monitor cause and next step exact", () => {
    const reply = validateExistingBrowserResponse({
      requestId: "r-70", ok: false,
      error: "BROWSER_CONVERSATION_CONFLICT", dispatched: false,
      errorStage: "pinned-thread-drift" }, "r-70", "chat-turn")
    expect(reply.errorStage).toBe("pinned-thread-drift")
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(
        new Error("BROWSER_CONVERSATION_CONFLICT"),
        { innerStage: "pinned-thread-drift" }),
      retry: { dispatched: false } })
    expect(event.detail.innerStage).toBe("pinned-thread-drift")
    expect(event.detail.cause).toBe("conversation-conflict")
    expect(event.detail.nextAction).toBe("start-new-conversation")
    expect(event.detail.evidence.complete).toBe(true)
  })
})

describe("H69-2 uncertain tombstone survives unrelated op volume", () => {
  test("exact repeat after >64 unrelated ops and past ordinary TTL never redispatches; expiry is time-only", async () => {
    let mode = "uncertain"
    const bg = loadBackground({ onOp: async (message) => {
      if (message.op === "discover-models")
        return { ok: true, models: [{ label: "M", value: "M" }] }
      return mode === "uncertain" ? uncertain
        : { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-h692-1", { freshConversation: true }))
    expect(await bg.waitReply("req-h692-1")).toMatchObject(uncertain)
    expect(bg.opTabs).toEqual([1])
    // 80 unrelated settled ops: past the ordinary 64-count
    // tombstone bound that used to evict the uncertain record.
    for (let i = 0; i < 80; i++) {
      bg.send(discover(`req-h692-disc-${i}`))
      expect((await bg.waitReply(`req-h692-disc-${i}`)).ok).toBe(true)
    }
    // Past the ordinary 10-minute TTL too: an uncertain record
    // expires only on its own generous time window.
    bg.nowRef.value += 11 * 60 * 1000
    const opsBefore = bg.opTabs.length
    // Exact repeat: the settled uncertain verdict itself, never a
    // fresh second dispatch of a possibly-landed turn.
    bg.send(chat("req-h692-1", { freshConversation: true }))
    expect(await bg.waitReply("req-h692-1", 2))
      .toMatchObject(uncertain)
    expect(bg.opTabs).toHaveLength(opsBefore)
    // Mismatched repeat of the same requestId stays uncertain
    // do-not-resend, never not-dispatched.
    bg.send(chat("req-h692-1", { prompt: "different" }))
    expect(await bg.waitReply("req-h692-1", 3)).toMatchObject({
      ok: false, error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "op-in-flight", field: "requestId" })
    expect(bg.opTabs).toHaveLength(opsBefore)
    // Only time forgets it: past the generous uncertain window
    // the requestId is a new deliberate turn and dispatches once.
    bg.nowRef.value += 24 * 60 * 60 * 1000
    mode = "ok"
    bg.send(chat("req-h692-1", { freshConversation: true }))
    expect((await bg.waitReply("req-h692-1", 4)).ok).toBe(true)
    expect(bg.opTabs).toHaveLength(opsBefore + 1)
  })
})
