// Bug hunt cycle 51b (A17): queue settlement must be bounded by
// the time REMAINING to the op deadline, never re-arm the full
// timeout after queueing. The per-site queue tail (`settled` in
// runOp) previously slept command.timeoutMs + 60s from dispatch,
// so an op that queued most of its budget held the queue (and
// every op behind it) far past its deadline. Fixture evidence
// only: stub chrome in a vm, recorded timer delays, no real
// browser/site/live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground(onOp) {
  const tabs = []
  const replies = []
  const opMessages = []
  const timerDelays = []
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
        const tab = { id: tabs.length + 1, windowId: 1, url,
          title: "Site", status: "complete", active: true,
          lastAccessed: Date.now() }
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
        opMessages.push(message)
        return onOp(message, id)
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
  // Record every timer the worker arms; delegate to the real one
  // so queue/expiry behaviour stays real-time.
  const recordingSetTimeout = (fn, ms, ...args) => {
    timerDelays.push(ms)
    return setTimeout(fn, ms, ...args)
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout: recordingSetTimeout, clearTimeout })
  async function waitReply(requestId, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const reply = replies.find(
        (entry) => entry.requestId === requestId)
      if (reply) return reply
      if (Date.now() >= deadline)
        throw new Error(
          `no reply for ${requestId}: ${JSON.stringify(replies)}`)
      await sleep(15)
    }
  }
  return { send: (message) => handler(message), waitReply,
    replies, opMessages, timerDelays }
}
const chat = (requestId, prompt, timeoutMs) => ({
  type: "chat-turn", requestId, siteId: "arena",
  model: { label: "M", value: "M" }, prompt, timeoutMs })

describe("cycle 51b A17: settlement bounded by remaining time", () => {
  test("queued op's settlement cap uses remaining, not full timeout", async () => {
    const bg = loadBackground(async (message) => {
      // First op holds the per-site queue ~800ms; the second op
      // queues behind it and burns most of its 2000ms budget.
      if (message.prompt === "blocker") await sleep(800)
      return { ok: true, text: "OK", dispatched: true }
    })
    bg.send(chat("req-a17-blocker", "blocker", 10000))
    bg.send(chat("req-a17-queued", "queued", 2000))
    expect((await bg.waitReply("req-a17-blocker")).ok).toBe(true)
    expect((await bg.waitReply("req-a17-queued")).ok).toBe(true)
    // The content op itself was bounded by the remaining budget
    // (~1200ms), proving queue time counts against the deadline.
    const queuedMessage = bg.opMessages.find(
      (message) => message.prompt === "queued")
    expect(queuedMessage.timeoutMs).toBeLessThan(1600)
    expect(queuedMessage.timeoutMs).toBeGreaterThan(250)
    // Settlement cap = remaining + 60s grace (~61200ms), never
    // the full 2000 + 60000 re-armed at dispatch.
    const settlementDelays = bg.timerDelays.filter(
      (ms) => ms > 59000 && ms < 63000)
    expect(settlementDelays.length).toBe(1)
    expect(settlementDelays[0]).toBeLessThan(61600)
    expect(settlementDelays[0]).toBeGreaterThan(60000)
    // And it tracks the same remaining budget sent to the tab.
    expect(Math.abs(
      settlementDelays[0] - 60000 - queuedMessage.timeoutMs))
      .toBeLessThan(250)
  })

  test("op expiring while queued fails not-dispatched and never dispatches", async () => {
    const bg = loadBackground(async (message) => {
      if (message.prompt === "blocker") await sleep(900)
      return { ok: true, text: "OK", dispatched: true }
    })
    bg.send(chat("req-a17-blocker2", "blocker", 10000))
    // 1000ms budget, queue blocked 900ms: expires while queued
    // (deadline minus the 250ms dispatch margin).
    bg.send(chat("req-a17-expired", "expired", 1000))
    const expired = await bg.waitReply("req-a17-expired")
    expect(expired.ok).toBe(false)
    expect(expired.error).toBe("BROWSER_UI_TIMEOUT")
    expect(expired.errorStage).toBe("queue-deadline")
    expect(expired.dispatched).toBe(false)
    expect((await bg.waitReply("req-a17-blocker2")).ok).toBe(true)
    // Queue drained past the expired op's slot: it never sent.
    await sleep(300)
    expect(bg.opMessages.map((message) => message.prompt))
      .toEqual(["blocker"])
  })
})
