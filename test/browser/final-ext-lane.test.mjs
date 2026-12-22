// Final extension lane: queued-op deadline drop, open-site
// serialization (background.js under a stub chrome), and the
// existing-browser uncertain-turn quarantine (runtime). Fixture
// evidence only: no real browser, site, or live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { ExistingBrowserRuntime } from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({ onOp = async () => ({ ok: true, text: "OK", dispatched: true }),
  createDelayMs = 0 } = {}) {
  const tabs = []
  const replies = []
  const opMessages = []
  let creates = 0
  let handler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { handler = fn } },
    postMessage(value) { replies.push(value) }
  }
  const chrome = {
    runtime: {
      connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} }
    },
    tabs: {
      query: async () => [...tabs],
      create: async ({ url }) => {
        creates++
        if (createDelayMs) await sleep(createDelayMs)
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true, lastAccessed: Date.now() }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: async (_id, message) => {
        if (message.type === "maxrouter-state") return { state: "ready" }
        opMessages.push(message)
        return onOp(message)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs, { chrome, console, setTimeout, clearTimeout })
  async function waitReply(requestId, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const reply = replies.find((entry) => entry.requestId === requestId)
      if (reply) return reply
      if (Date.now() >= deadline)
        throw new Error(`no reply for ${requestId}: ${JSON.stringify(replies)}`)
      await sleep(20)
    }
  }
  return { send: (message) => handler(message), waitReply, replies,
    opMessages, creates: () => creates, tabs }
}

const chat = (requestId, timeoutMs) => ({ type: "chat-turn", requestId,
  siteId: "duckai", model: { label: "M", value: "m" },
  prompt: `prompt-${requestId}`, timeoutMs })

describe("extension background queue/open-site", () => {
  test("queued op past its deadline is dropped before dispatch", async () => {
    let calls = 0
    const bg = loadBackground({ onOp: async () => {
      calls++
      await sleep(1600)
      return { ok: true, text: "FIRST", dispatched: true }
    } })
    bg.send(chat("req-first-1", 10000))
    bg.send(chat("req-second-1", 1000))
    const first = await bg.waitReply("req-first-1")
    const second = await bg.waitReply("req-second-1")
    expect(first.ok).toBe(true)
    // The second op waited in the per-site queue past its own
    // deadline: it must never reach the tab (the host already gave
    // up; dispatching now would send a turn nobody is waiting for).
    expect(second.ok).toBe(false)
    expect(second.dispatched).toBe(false)
    expect(second.error).toBe("BROWSER_UI_TIMEOUT")
    expect(calls).toBe(1)
    expect(bg.opMessages).toHaveLength(1)
  })

  test("queued op inside its deadline still runs", async () => {
    let calls = 0
    const bg = loadBackground({ onOp: async () => {
      calls++
      await sleep(250)
      return { ok: true, text: `R${calls}`, dispatched: true }
    } })
    bg.send(chat("req-first-2", 10000))
    bg.send(chat("req-second-2", 5000))
    expect((await bg.waitReply("req-first-2")).ok).toBe(true)
    expect((await bg.waitReply("req-second-2")).ok).toBe(true)
    expect(calls).toBe(2)
  })

  test("concurrent open-site for one site creates exactly one tab", async () => {
    const bg = loadBackground({ createDelayMs: 300 })
    bg.send({ type: "open-site", requestId: "req-open-1", siteId: "arena" })
    bg.send({ type: "open-site", requestId: "req-open-2", siteId: "arena" })
    const first = await bg.waitReply("req-open-1")
    const second = await bg.waitReply("req-open-2")
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(bg.creates()).toBe(1)
    expect(second.tabId).toBe(first.tabId)
    expect([first.created, second.created].sort()).toEqual([false, true])
  })
})

describe("existing-browser uncertain-turn quarantine", () => {
  function runtimeWith(chatImpl) {
    const commands = []
    const sender = async (command) => {
      commands.push(command)
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true,
          models: [{ label: "GPT-6 Luna", value: "gpt-6-luna" }],
          dispatched: false }
      if (command.type === "chat-turn") return chatImpl(command)
      throw new Error("unexpected command")
    }
    const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
    runtime.bugMonitor = () => {}
    return { runtime, commands,
      chats: () => commands.filter((c) => c.type === "chat-turn").length }
  }
  const body = (prompt) => ({ model: "gpt-6-luna",
    messages: [{ role: "user", content: prompt }] })
  const scope = { conversationId: "conv-quarantine-1" }

  test("identical retry after dispatched-uncertain never redispatches", async () => {
    let turns = 0
    const { runtime, chats } = runtimeWith(async (command) => {
      turns++
      if (turns === 1)
        return { requestId: command.requestId, ok: false,
          error: "BROWSER_TURN_UNCERTAIN", dispatched: true }
      return { requestId: command.requestId, ok: true,
        text: "NEW ANSWER", dispatched: true }
    })
    await expect(runtime.chatTurn(runtime.profileId, body("hello"), undefined, scope))
      .rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    const retry = await runtime.chatTurn(
      runtime.profileId, body("hello"), undefined, scope)
      .then(() => null, (error) => error)
    expect(retry?.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(retry?.dispatchAttempted).toBe(true)
    expect(retry?.automaticRetry).toBe(false)
    expect(chats()).toBe(1)
    // A new deliberate message in the same conversation still runs.
    const next = await runtime.chatTurn(runtime.profileId,
      { model: "gpt-6-luna", messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "?" },
        { role: "user", content: "a different question" }] },
      undefined, scope)
    expect(next.text).toBe("NEW ANSWER")
    expect(chats()).toBe(2)
    await runtime.dispose()
  })

  test("identical retry after unknown IPC failure never redispatches", async () => {
    const { runtime, chats } = runtimeWith(async () => {
      throw new Error("EXISTING_BROWSER_TIMEOUT")
    })
    await expect(runtime.chatTurn(runtime.profileId, body("hi"), undefined, scope))
      .rejects.toThrow("EXISTING_BROWSER_TIMEOUT")
    await expect(runtime.chatTurn(runtime.profileId, body("hi"), undefined, scope))
      .rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(chats()).toBe(1)
    await runtime.dispose()
  })

  test("identical retry after proven not-dispatched failure still runs", async () => {
    let turns = 0
    const { runtime, chats } = runtimeWith(async (command) => {
      turns++
      if (turns === 1)
        return { requestId: command.requestId, ok: false,
          error: "BROWSER_LAYOUT_CHANGED", dispatched: false }
      return { requestId: command.requestId, ok: true,
        text: "OK", dispatched: true }
    })
    await expect(runtime.chatTurn(runtime.profileId, body("hi"), undefined, scope))
      .rejects.toThrow("BROWSER_LAYOUT_CHANGED")
    const retry = await runtime.chatTurn(
      runtime.profileId, body("hi"), undefined, scope)
    expect(retry.text).toBe("OK")
    expect(chats()).toBe(2)
    await runtime.dispose()
  })
})
