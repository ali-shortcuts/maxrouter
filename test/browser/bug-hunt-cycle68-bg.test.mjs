// Cycle 68 lane A regressions (H67-1/H67-2): before any thread is
// proven, a managed tab showing a thread identity MaxRouter never
// dispatched into (the user's personal thread, or a site-restored
// thread) must never receive a chat or discovery dispatch; and a
// successful turn must never bless whatever foreign thread the tab
// landed on during the turn. Fixture evidence only: stub chrome in
// a vm, no real browser/site claim.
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

function loadBackground({ onOp, onFocus, onGet } = {}) {
  const tabs = []
  const replies = []
  const opTabs = []
  let creates = 0
  let handler = null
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
      update: async (id) => { if (onFocus) onFocus(id, tabs) },
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id)
        if (!tab) throw new Error("No tab with id")
        return tab
      },
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state") {
          if (onGet) onGet(id, tabs)
          return { state: "ready", version: "0.8" }
        }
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
    { chrome, console, setTimeout, clearTimeout })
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
    opTabs, creates: () => creates, tabs }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "arena",
  model: { label: "M", value: "M" }, prompt: "hi",
  timeoutMs: 10000, ...extra })
const discover = (requestId) => ({
  type: "discover-models", requestId, siteId: "arena",
  timeoutMs: 10000 })
async function openManaged(bg, requestId = "req-open") {
  bg.send({ type: "open-site", requestId, siteId: "arena" })
  expect((await bg.waitReply(requestId)).tabId).toBe(1)
  expect(bg.tabs[0].url).toBe(ROOT)
}
// First fresh chat at the root establishes OURS: the site assigns
// the new thread URL during the turn, as sites do on creation.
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

describe("cycle68 H67-1 pre-establishment foreign thread", () => {
  test("first non-fresh chat refuses a personal thread, fresh replaces it", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await openManaged(bg)
    // The user navigates MaxRouter's tab to their own thread
    // before any MaxRouter turn has proven a thread there.
    bg.tabs[0].url = PERSONAL
    bg.send(chat("req-h671-1"))
    expect(await bg.waitReply("req-h671-1")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([])
    expect(bg.creates()).toBe(1)
    // A fresh conversation replaces the tab instead of clicking
    // New Chat inside the personal thread.
    bg.send(chat("req-h671-2", { freshConversation: true }))
    expect((await bg.waitReply("req-h671-2")).ok).toBe(true)
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([2])
    expect(bg.tabs[0].url).toBe(PERSONAL)
  })

  test("discovery replaces a pre-establishment personal tab, never picks in it", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await openManaged(bg)
    bg.tabs[0].url = PERSONAL
    bg.send(discover("req-h671-3"))
    expect((await bg.waitReply("req-h671-3")).ok).toBe(true)
    expect(bg.creates()).toBe(2)
    expect(bg.opTabs).toEqual([2])
    expect(bg.tabs[0].url).toBe(PERSONAL)
  })

  test("identity appearing during focus/load-wait refuses before send, retry recovers", async () => {
    let armed = false
    const bg = loadBackground({ onOp: establishOp,
      onGet: (id, tabs) => {
        if (armed) tabs.find((tab) => tab.id === id).url = PERSONAL
      } })
    await openManaged(bg)
    armed = true
    bg.send(chat("req-h671-4", { freshConversation: true }))
    expect(await bg.waitReply("req-h671-4")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([])
    // Retry: classification now sees the unproven thread and the
    // fresh turn replaces that tab outright.
    armed = false
    bg.send(chat("req-h671-5", { freshConversation: true }))
    expect((await bg.waitReply("req-h671-5")).ok).toBe(true)
    expect(bg.opTabs).toEqual([2])
    expect(bg.tabs[0].url).toBe(PERSONAL)
  })

  test("root first turn still establishes and continues (no over-refusal)", async () => {
    const bg = loadBackground({ onOp: establishOp })
    await establish(bg)
    bg.send(chat("req-h671-6"))
    expect((await bg.waitReply("req-h671-6")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1])
  })
})

describe("cycle68 H67-2 landed foreign thread is never blessed", () => {
  test("continuation landing on a personal thread is uncertain, not blessed", async () => {
    let navForeign = false
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      if (message.op === "chat-turn" && message.freshConversation)
        tabs.find((tab) => tab.id === id).url = OURS
      else if (navForeign)
        tabs.find((tab) => tab.id === id).url = PERSONAL
      return { ok: true, text: "OK", dispatched: true }
    } })
    await establish(bg)
    navForeign = true
    bg.send(chat("req-h672-1"))
    const reply = await bg.waitReply("req-h672-1")
    // The tab landed on a foreign thread during the turn, so the
    // answer attribution is unproven: uncertain, do-not-resend,
    // and the foreign text is never served as this turn's reply.
    expect(reply).toMatchObject({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "pinned-thread-drift" })
    expect(reply.text).toBeUndefined()
    navForeign = false
    // The personal thread was not blessed as proven: the next
    // continuation refuses there instead of dispatching into it.
    bg.send(chat("req-h672-2"))
    expect(await bg.waitReply("req-h672-2")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1, 1])
    // Navigating back to the proven thread resumes it.
    bg.tabs[0].url = OURS
    bg.send(chat("req-h672-3"))
    expect((await bg.waitReply("req-h672-3")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1, 1])
  })

  test("landing on the root keeps the proven record for resume", async () => {
    let navRoot = false
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      if (message.op === "chat-turn" && message.freshConversation)
        tabs.find((tab) => tab.id === id).url = OURS
      else if (navRoot)
        tabs.find((tab) => tab.id === id).url = ROOT
      return { ok: true, text: "OK", dispatched: true }
    } })
    await establish(bg)
    navRoot = true
    bg.send(chat("req-h672-4"))
    expect((await bg.waitReply("req-h672-4")).ok).toBe(true)
    navRoot = false
    // The proven identity was not overwritten with null: back on
    // the proven thread the continuation still dispatches there.
    bg.tabs[0].url = OURS
    bg.send(chat("req-h672-5"))
    expect((await bg.waitReply("req-h672-5")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 1, 1])
  })

  test("uncertain first turn does not bless its landed thread, foreign landing does not", async () => {
    let mode = "uncertain-ours"
    const bg = loadBackground({ onOp: async (message, id, tabs) => {
      const tab = tabs.find((entry) => entry.id === id)
      if (mode === "uncertain-ours") {
        tab.url = OURS
        return { ok: false, error: "BROWSER_TURN_UNCERTAIN",
          dispatched: true, errorStage: "turn-deadline" }
      }
      if (mode === "uncertain-foreign") {
        tab.url = PERSONAL
        return { ok: false, error: "BROWSER_TURN_UNCERTAIN",
          dispatched: true, errorStage: "turn-deadline" }
      }
      if (message.freshConversation) tab.url = OURS
      return { ok: true, text: "OK", dispatched: true }
    } })
    // Uncertain dispatched first turn (H69-1): the thread it
    // landed on is indistinguishable from a personal thread the
    // user navigated to mid-turn, so it is never recorded as
    // continuable; the next non-fresh chat refuses there
    // proven-not-dispatched instead of dispatching into it.
    bg.send(chat("req-h672-6", { freshConversation: true }))
    expect(await bg.waitReply("req-h672-6")).toMatchObject({
      ok: false, error: "BROWSER_TURN_UNCERTAIN", dispatched: true })
    mode = "ok"
    bg.send(chat("req-h672-7"))
    expect(await bg.waitReply("req-h672-7")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1])
    // A fresh conversation replaces that tab and establishes a
    // proven thread in MaxRouter's own new tab.
    bg.send(chat("req-h672-7b", { freshConversation: true }))
    expect((await bg.waitReply("req-h672-7b")).ok).toBe(true)
    expect(bg.opTabs).toEqual([1, 2])
    // An uncertain continuation that landed on a foreign thread
    // must not bless it either.
    mode = "uncertain-foreign"
    bg.send(chat("req-h672-8"))
    expect((await bg.waitReply("req-h672-8")).ok).toBe(false)
    mode = "ok"
    bg.send(chat("req-h672-9"))
    expect(await bg.waitReply("req-h672-9")).toMatchObject({
      ok: false, error: "BROWSER_CONVERSATION_CONFLICT",
      dispatched: false, errorStage: "pinned-thread-drift" })
    expect(bg.opTabs).toEqual([1, 2, 2])
    bg.tabs[1].url = OURS
    bg.send(chat("req-h672-10"))
    expect((await bg.waitReply("req-h672-10")).ok).toBe(true)
  })
})

describe("cycle68 monitor precision for the foreign-landing verdict", () => {
  test("uncertain pinned-thread-drift keeps stage, cause and next step exact", () => {
    const reply = validateExistingBrowserResponse({
      requestId: "r-68", ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "pinned-thread-drift" }, "r-68", "chat-turn")
    expect(reply.errorStage).toBe("pinned-thread-drift")
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(new Error("BROWSER_TURN_UNCERTAIN"),
        { innerStage: "pinned-thread-drift" }),
      retry: { dispatched: true } })
    expect(event.detail.innerStage).toBe("pinned-thread-drift")
    expect(event.detail.cause).toBe("uncertain-dispatch")
    expect(event.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(event.detail.evidence.complete).toBe(true)
  })
})
