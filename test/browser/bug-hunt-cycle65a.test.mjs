// Cycle 65 lane A regressions (H63-1/H63-2): a pinned managed tab
// the user navigated to a foreign/personal thread must never receive
// a continuation or discovery dispatch, and an off-origin pinned or
// watch tab must never brick as a permanent login gate. Fixture
// evidence only: stub chrome in a vm, no real browser/site claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"
import { nextStepForCode } from "../../src/browser/cli-errors.mjs"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const OURS = "https://arena.ai/chat/ours123456"
const PERSONAL = "https://arena.ai/chat/personal123"

function loadBackground({ onOp } = {}) {
  const tabs = []
  const replies = []
  const opTabs = []
  const focusedTabs = []
  let creates = 0
  let handler = null
  const nowRef = { value: 1_000_000 }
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
          active: true, lastAccessed: nowRef.value }
        tabs.push(tab)
        return tab
      },
      update: async (id) => { focusedTabs.push(id) },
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
  async function waitReply(requestId) {
    const deadline = Date.now() + 10000
    for (;;) {
      const reply = replies.find(
        (entry) => entry.requestId === requestId)
      if (reply) return reply
      if (Date.now() >= deadline)
        throw new Error(
          `no reply for ${requestId}: ${JSON.stringify(replies)}`)
      await sleep(10)
    }
  }
  return { send: (message) => handler(message), waitReply, replies,
    opTabs, focusedTabs, creates: () => creates, tabs, nowRef }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "arena",
  model: { label: "M", value: "M" }, prompt: "hi",
  timeoutMs: 10000, ...extra })
// First fresh chat establishes OURS as the proven thread in tab 1:
// the content op lands the tab on the new thread URL, as a site
// does when it creates the conversation.
async function establish(bg) {
  bg.send(chat("req-establish", { freshConversation: true }))
  expect((await bg.waitReply("req-establish")).ok).toBe(true)
  expect(bg.tabs[0].url).toBe(OURS)
}
const establishOp = async (message, id, tabs) => {
  if (message.op === "chat-turn" && message.freshConversation)
    tabs.find((tab) => tab.id === id).url = OURS
  return message.op === "discover-models"
    ? { ok: true, models: [{ label: "M", value: "M" }] }
    : { ok: true, text: "OK", dispatched: true }
}

describe("cycle65a H63-1 pinned tab foreign thread", () => {
  test("continuation refuses a personal thread, resumes on the proven thread", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await establish(bg)
    // The user navigates MaxRouter's tab to their own thread.
    bg.tabs[0].url = PERSONAL
    bg.send(chat("req-drift-1"))
    const refused = await bg.waitReply("req-drift-1")
    expect(refused).toMatchObject({ ok: false,
      error: "BROWSER_CONVERSATION_CONFLICT", dispatched: false,
      errorStage: "pinned-thread-drift" })
    // Nothing was dispatched into the personal thread.
    expect(bg.opTabs).toEqual([1])
    expect(bg.creates()).toBe(1)
    // Navigating back to the proven thread resumes exactly there.
    bg.tabs[0].url = OURS
    bg.send(chat("req-drift-2"))
    expect((await bg.waitReply("req-drift-2")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1])
  })

  test("discovery refuses a drifted established tab instead of disturbing it", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await establish(bg)
    bg.tabs[0].url = PERSONAL
    bg.send({ type: "discover-models", requestId: "req-drift-3",
      siteId: "arena", timeoutMs: 10000 })
    expect(await bg.waitReply("req-drift-3")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1])
  })

  test("fresh chat replaces a drifted tab, never clicks in the personal thread", async () => {
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      if (message.op === "chat-turn" && message.freshConversation)
        tabs.find((tab) => tab.id === id).url =
          id === 1 ? OURS : "https://arena.ai/chat/fresh12345"
      return { ok: true, text: "OK", dispatched: true }
    } })
    await establish(bg)
    bg.tabs[0].url = PERSONAL
    bg.send(chat("req-drift-4", { freshConversation: true }))
    expect((await bg.waitReply("req-drift-4")).ok).toBe(true)
    // A fresh managed tab carried the fresh turn; tab 1 was left
    // on the personal thread, undispatched into.
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([1, 2])
    expect(bg.tabs[0].url).toBe(PERSONAL)
    // The new thread is now the proven one for continuations.
    bg.send(chat("req-drift-5"))
    expect((await bg.waitReply("req-drift-5")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 2, 2])
  })

  test("continuation after the established tab closed refuses, no silent fresh thread", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await establish(bg)
    bg.tabs.length = 0
    bg.send(chat("req-drift-6"))
    expect(await bg.waitReply("req-drift-6")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.creates()).toBe(1)
    expect(bg.opTabs).toEqual([1])
  })
})

describe("cycle65a H63-2 off-origin pinned/watch tab", () => {
  test("foreign off-origin with no established thread recovers, never login", async () => {
    const bg = loadBackground()
    bg.send({ type: "open-site", requestId: "req-off-1",
      siteId: "arena" })
    expect((await bg.waitReply("req-off-1")).tabId).toBe(1)
    bg.tabs[0].url = "https://example.com/news"
    bg.send({ type: "site-state", requestId: "req-off-2",
      siteId: "arena" })
    const state = await bg.waitReply("req-off-2")
    expect(state.state).toBe("not-open")
    expect(state.guidance).toBe("open-tab")
    expect(state.authState).toBeUndefined()
    bg.send(chat("req-off-3"))
    expect((await bg.waitReply("req-off-3")).ok).toBe(true)
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([2])
  })

  test("auth redirect waits in grace, then drops with no other tab (no brick)", async () => {
    const bg = loadBackground()
    bg.send({ type: "open-site", requestId: "req-off-4",
      siteId: "arena" })
    await bg.waitReply("req-off-4")
    bg.tabs[0].url =
      "https://accounts.google.com/signin/oauth/consent"
    bg.send(chat("req-off-5"))
    expect(await bg.waitReply("req-off-5")).toMatchObject({
      ok: false, error: "BROWSER_LOGIN_REQUIRED",
      dispatched: false, authState: "off-origin-redirect",
      errorStage: "gate-login" })
    expect(bg.creates()).toBe(1)
    // Past the grace with NO other on-origin tab the old code
    // returned the pinned tab forever (permanent login brick).
    bg.nowRef.value += 5 * 60 * 1000 + 1
    bg.send(chat("req-off-6", { freshConversation: true }))
    expect((await bg.waitReply("req-off-6")).ok).toBe(true)
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([2])
  })

  test("established thread navigated foreign: precise conflict, not login, resumes back", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await establish(bg)
    bg.tabs[0].url = "https://example.com/news"
    bg.send(chat("req-off-7"))
    expect(await bg.waitReply("req-off-7")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-tab-off-origin" })
    expect(bg.opTabs).toEqual([1])
    expect(bg.creates()).toBe(1)
    bg.tabs[0].url = OURS
    bg.send(chat("req-off-8"))
    expect((await bg.waitReply("req-off-8")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1])
  })

  test("established auth redirect past grace: continuation refuses, fresh recovers", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await establish(bg)
    bg.tabs[0].url =
      "https://accounts.google.com/signin/oauth/consent"
    bg.send(chat("req-off-9"))
    expect(await bg.waitReply("req-off-9")).toMatchObject({
      ok: false, error: "BROWSER_LOGIN_REQUIRED",
      dispatched: false, errorStage: "gate-login" })
    bg.nowRef.value += 5 * 60 * 1000 + 1
    // The proven thread is gone from the tab: a continuation must
    // not silently land its only-new-turn in a fresh empty thread.
    bg.send(chat("req-off-10"))
    expect(await bg.waitReply("req-off-10")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-tab-off-origin" })
    expect(bg.creates()).toBe(1)
    expect(bg.opTabs).toEqual([1])
    // A fresh conversation recovers in a fresh managed tab.
    bg.send(chat("req-off-11", { freshConversation: true }))
    expect((await bg.waitReply("req-off-11")).ok).toBe(true)
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([1, 2])
  })

  test("watch tab navigated foreign is dropped, Connect opens a site tab", async () => {
    const bg = loadBackground()
    bg.tabs.push({ id: 7, windowId: 1, url: "https://arena.ai/",
      title: "Arena", status: "complete", active: true,
      lastAccessed: 1 })
    bg.send({ type: "open-site", requestId: "req-off-12",
      siteId: "arena" })
    expect((await bg.waitReply("req-off-12")).tabId).toBe(7)
    bg.tabs[0].url = "https://example.com/news"
    bg.send({ type: "site-state", requestId: "req-off-13",
      siteId: "arena" })
    const state = await bg.waitReply("req-off-13")
    expect(state.state).toBe("not-open")
    expect(state.authState).toBeUndefined()
    bg.send({ type: "open-site", requestId: "req-off-14",
      siteId: "arena" })
    const opened = await bg.waitReply("req-off-14")
    expect(opened.created).toBe(true)
    expect(opened.tabId).not.toBe(7)
    expect(opened.state).toBe("ready")
  })
})

describe("cycle65a monitor precision for the new stages", () => {
  test("stages are in the closed enum and survive host validation", () => {
    for (const errorStage of ["pinned-thread-drift",
      "pinned-tab-off-origin"]) {
      expect(BUG_INNER_STAGES).toContain(errorStage)
      const reply = validateExistingBrowserResponse({
        requestId: "r-65", ok: false,
        error: "BROWSER_CONVERSATION_CONFLICT", dispatched: false,
        errorStage }, "r-65", "chat-turn")
      expect(reply.errorStage).toBe(errorStage)
      const event = sanitizeBugEvent({
        site: "arena", operation: "chat", stage: "chat-turn",
        outcome: "failed",
        error: Object.assign(
          new Error("BROWSER_CONVERSATION_CONFLICT"),
          { innerStage: errorStage }),
        retry: { dispatched: false } })
      expect(event.detail.innerStage).toBe(errorStage)
      expect(event.detail.cause).toBe("conversation-conflict")
      expect(event.detail.nextAction)
        .toBe("start-new-conversation")
      expect(event.detail.evidence.complete).toBe(true)
    }
    expect(nextStepForCode("BROWSER_CONVERSATION_CONFLICT", null,
      "pinned-thread-drift")).toContain("pinned-thread-drift")
  })
})
