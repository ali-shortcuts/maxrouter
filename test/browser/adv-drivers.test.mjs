// Adversarial drivers/existing-browser lane: background tab
// identity (pinning, login-redirect, title shape), op-timeout queue
// settlement, host conversation-conflict release on proven
// not-dispatched, and exact busy selectors. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { ExistingBrowserRuntime } from "../../src/browser/existing-browser.mjs"
import { SITES } from "../../src/browser/sites.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({ onOp = async () => ({ ok: true, text: "OK", dispatched: true }),
  state = "ready" } = {}) {
  const tabs = []
  const replies = []
  const opTabs = []
  const stateTabs = []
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
      query: async ({ url } = {}) => {
        const origin = typeof url === "string" ? url.replace(/\/\*$/, "") : ""
        return tabs.filter((tab) => !origin
          || (tab.url || "").startsWith(origin + "/")
          || tab.url === origin)
      },
      create: async ({ url }) => {
        creates++
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true, lastAccessed: Date.now() }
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
        if (message.type === "maxrouter-state") {
          stateTabs.push(id)
          return { state }
        }
        opTabs.push(id)
        return onOp(message, id)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs, { chrome, console, setTimeout, clearTimeout })
  async function waitReply(requestId, timeoutMs = 12000) {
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
    opTabs, stateTabs, creates: () => creates, tabs }
}
const chat = (requestId, siteId = "arena", timeoutMs = 10000) => ({
  type: "chat-turn", requestId, siteId,
  model: { label: "M", value: "M" }, prompt: "hi", timeoutMs })

describe("adv background tab identity", () => {
  test("conversation title mentioning security verification is not a challenge", async () => {
    const bg = loadBackground()
    bg.tabs.push({ id: 7, windowId: 1, url: "https://arena.ai/chat/abc",
      title: "Security verification help - Arena", status: "complete",
      active: true, lastAccessed: 1 })
    bg.send({ type: "site-state", requestId: "req-title-1", siteId: "arena" })
    const reply = await bg.waitReply("req-title-1")
    expect(reply.state).toBe("ready")
    expect(bg.stateTabs).toEqual([7])
  })

  test("ops and state stay on the managed tab when focus moves", async () => {
    const bg = loadBackground()
    bg.tabs.push(
      { id: 1, windowId: 1, url: "https://arena.ai/chat/one",
        title: "Arena", status: "complete", active: true, lastAccessed: 2 },
      { id: 2, windowId: 1, url: "https://arena.ai/chat/two",
        title: "Arena", status: "complete", active: false, lastAccessed: 1 })
    // Connect focuses the user's existing tab for manual sign-in
    // (watch only); it is never adopted as the conversation.
    bg.send({ type: "open-site", requestId: "req-pin-1", siteId: "arena" })
    expect((await bg.waitReply("req-pin-1")).tabId).toBe(1)
    expect(bg.creates()).toBe(0)
    // The first op opens MaxRouter's own managed tab instead of
    // dispatching into either user thread.
    bg.send(chat("req-pin-2"))
    expect((await bg.waitReply("req-pin-2")).ok).toBe(true)
    expect(bg.creates()).toBe(1)
    expect(bg.opTabs).toEqual([3])
    // User focuses another Arena tab; the follow-up must not
    // silently continue in that different conversation.
    bg.tabs[0].active = false
    bg.tabs[1].active = true
    bg.tabs[1].lastAccessed = Date.now() + 1000
    bg.send(chat("req-pin-3"))
    expect((await bg.waitReply("req-pin-3")).ok).toBe(true)
    expect(bg.opTabs).toEqual([3, 3])
    bg.send({ type: "site-state", requestId: "req-pin-4", siteId: "arena" })
    expect((await bg.waitReply("req-pin-4")).tabId).toBe(3)
  })

  test("pinned tab on a login redirect is waited on, never duplicated", async () => {
    const bg = loadBackground()
    bg.tabs.push({ id: 3, windowId: 1, url: "https://arena.ai/",
      title: "Arena", status: "complete", active: true, lastAccessed: 1 })
    bg.send({ type: "open-site", requestId: "req-redir-1", siteId: "arena" })
    expect((await bg.waitReply("req-redir-1")).tabId).toBe(3)
    // Continue-with-Google redirect: same tab, off-origin, and the
    // extension has no host permission to read its URL/title there.
    bg.tabs[0].url = undefined
    bg.tabs[0].title = undefined
    bg.send({ type: "site-state", requestId: "req-redir-2", siteId: "arena" })
    const state = await bg.waitReply("req-redir-2")
    expect(state.state).toBe("login-required")
    expect(state.tabId).toBe(3)
    bg.send({ type: "open-site", requestId: "req-redir-3", siteId: "arena" })
    const opened = await bg.waitReply("req-redir-3")
    expect(opened.tabId).toBe(3)
    expect(opened.created).toBe(false)
    expect(bg.creates()).toBe(0)
    // Redirect back to the site: the same tab reports ready again.
    bg.tabs[0].url = "https://arena.ai/"
    bg.tabs[0].title = "Arena"
    bg.send({ type: "site-state", requestId: "req-redir-4", siteId: "arena" })
    expect((await bg.waitReply("req-redir-4")).state).toBe("ready")
  })

  test("op-timeout keeps the site queue until the tab op settles", async () => {
    const starts = []
    let calls = 0
    const bg = loadBackground({ onOp: async () => {
      calls++
      starts.push(Date.now())
      if (calls === 1) await sleep(7000)
      return { ok: true, text: `R${calls}`, dispatched: true }
    } })
    bg.tabs.push({ id: 1, windowId: 1, url: "https://duck.ai/",
      title: "Duck.ai", status: "complete", active: true, lastAccessed: 1 })
    const t0 = Date.now()
    bg.send(chat("req-settle-1", "duckai", 1500))
    bg.send(chat("req-settle-2", "duckai", 20000))
    const first = await bg.waitReply("req-settle-1")
    expect(first.ok).toBe(false)
    expect(first.error).toBe("BROWSER_TURN_UNCERTAIN")
    expect(first.dispatched).toBe(true)
    const second = await bg.waitReply("req-settle-2")
    expect(second.ok).toBe(true)
    // The second turn reaches the tab only after the first content
    // op actually settled (~7s), not when the background race
    // timed out (~5.5s) while the tab was still busy dispatching.
    expect(starts[1] - t0).toBeGreaterThanOrEqual(6800)
  }, 20000)
})

describe("adv host conversation identity", () => {
  function runtimeWith(chatImpl) {
    const commands = []
    const sender = async (command) => {
      commands.push(command)
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true,
          models: [{ label: "M", value: "m" }], dispatched: false }
      if (command.type === "chat-turn") return chatImpl(command)
      throw new Error("unexpected command")
    }
    const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
    runtime.bugMonitor = () => {}
    return { runtime,
      chats: () => commands.filter((c) => c.type === "chat-turn").length }
  }
  const body = { model: "m", messages: [{ role: "user", content: "hi" }] }

  test("proven not-dispatched turn does not lock the tab conversation", async () => {
    let turns = 0
    const { runtime, chats } = runtimeWith(async (command) => {
      turns++
      return turns === 1
        ? { requestId: command.requestId, ok: false,
            error: "BROWSER_LAYOUT_CHANGED", dispatched: false }
        : { requestId: command.requestId, ok: true,
            text: "OK", dispatched: true }
    })
    await expect(runtime.chatTurn(runtime.profileId, body, undefined,
      { conversationId: "conv-adv-a" })).rejects.toThrow("BROWSER_LAYOUT_CHANGED")
    const next = await runtime.chatTurn(runtime.profileId, body, undefined,
      { conversationId: "conv-adv-b" })
    expect(next.text).toBe("OK")
    expect(chats()).toBe(2)
    // A dispatched turn establishes the thread, but a fresh scope
    // no longer conflicts with it (lane 3): it rolls the tab onto
    // a fresh thread and dispatches live.
    const rolled = await runtime.chatTurn(runtime.profileId, body,
      undefined, { conversationId: "conv-adv-c" })
    expect(rolled.text).toBe("OK")
    expect(rolled.cached).toBe(false)
    expect(chats()).toBe(3)
    await runtime.dispose()
  })
})

describe("adv exact busy selectors", () => {
  test("gemma busy is exact Stop labels, never a Stop prefix", () => {
    const gemma = SITES.find((site) => site.id === "gemma")
    expect(gemma.selectors.busy).not.toContain("^=")
    expect(gemma.selectors.busy).toContain('aria-label="Stop generating"')
  })
})
