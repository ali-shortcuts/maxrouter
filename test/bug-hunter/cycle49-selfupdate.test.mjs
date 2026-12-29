// Cycle 49 E5: a self-update apply/reload must never kill an
// in-flight operation. Before the fix, applyUpdate (and the late
// apply reply) scheduled chrome.runtime.reload() unconditionally
// 1s later: a chat turn already dispatched to the tab lost its
// worker, its native port and its verdict, and could be reported
// as not-dispatched/retryable -- an invitation to resend a turn
// that may already have landed. The reload is now deferred until
// pending site work drains, and new site work arriving while the
// reload is pending is refused proven-not-dispatched at inner
// stage update-reload (wait for the reload, then retry; nothing
// was sent). Fixture evidence only: no live Chrome.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const flush = async () => {
  for (let i = 0; i < 8; i++)
    await new Promise((resolve) => setImmediate(resolve))
}

function loadBackground({ tabs = [], sendMessage } = {}) {
  const ports = []
  const runtimeHandlers = []
  const timers = []
  let timerSeq = 0
  let reloads = 0
  const chrome = {
    runtime: {
      id: "a".repeat(32),
      connectNative: () => {
        const port = {
          sent: [],
          messageHandler: null,
          disconnectHandler: null,
          onMessage: { addListener(fn) { port.messageHandler = fn } },
          onDisconnect: {
            addListener(fn) { port.disconnectHandler = fn }
          },
          postMessage(value) { port.sent.push(value) }
        }
        ports.push(port)
        return port
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { runtimeHandlers.push(fn) } },
      getManifest: () => ({ version: "0.7" }),
      getURL: (path) =>
        `chrome-extension://${"a".repeat(32)}/${path}`,
      reload: () => { reloads++ }
    },
    action: {
      setBadgeText: async () => {},
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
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
          status: "complete", active: true, lastAccessed: 1 }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id)
        if (!tab) throw new Error("No tab with id")
        return tab
      },
      sendMessage: sendMessage
        ?? (async () => ({ state: "ready", extensionVersion: "0.7" }))
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs, {
    chrome, console,
    setTimeout: (fn, ms) => {
      const timer = { id: ++timerSeq, fn, ms, cleared: false }
      timers.push(timer)
      return timer.id
    },
    clearTimeout: (id) => {
      const timer = timers.find((entry) => entry.id === id)
      if (timer) timer.cleared = true
    }
  })
  const liveTimers = () => timers.filter((timer) => !timer.cleared)
  return {
    ports, tabs, liveTimers,
    reloads: () => reloads,
    hostSend(message) { ports.at(-1).messageHandler(message) },
    runtimeSend(message) {
      return new Promise((resolve) => {
        for (const handler of runtimeHandlers)
          handler(message, { id: chrome.runtime.id,
            url: chrome.runtime.getURL("popup.html") }, resolve)
      })
    },
    fireTimer(ms) {
      const timer = liveTimers().find((entry) => entry.ms === ms)
      if (!timer) return false
      timer.cleared = true
      timer.fn()
      return true
    },
    replies: () => ports.flatMap((port) => port.sent)
  }
}

// A managed arena tab whose chat op stays in flight until the
// test resolves it; state probes answer ready at once.
function pendingChat() {
  let resolveOp = null
  const dispatched = []
  const sendMessage = async (id, message) => {
    if (message.type === "maxrouter-state")
      return { state: "ready", extensionVersion: "0.7" }
    dispatched.push(message)
    return new Promise((resolve) => { resolveOp = resolve })
  }
  return { sendMessage, dispatched,
    settle: (value) => resolveOp(value) }
}
const arenaTab = { id: 1, windowId: 1, url: "https://arena.ai/",
  title: "Arena", status: "complete", active: true, lastAccessed: 1 }
const chatTurn = (requestId) => ({ type: "chat-turn", requestId,
  siteId: "arena", model: { label: "M", value: "M" },
  prompt: "hi", timeoutMs: 30000 })
const updatedReply = (bg) => {
  const request = bg.replies().find((entry) =>
    entry.type === "self-update-apply")
  expect(request).toBeDefined()
  bg.hostSend({ requestId: request.requestId, ok: true,
    state: "updated", fromVersion: "0.7", toVersion: "0.8" })
}

describe("cycle49 E5 self-update reload vs in-flight ops", () => {
  test("dispatched chat settles before reload; new work refused not-dispatched meanwhile", async () => {
    const chat = pendingChat()
    const bg = loadBackground({ tabs: [{ ...arenaTab }],
      sendMessage: chat.sendMessage })
    bg.hostSend(chatTurn("req-chat-1"))
    await flush()
    expect(chat.dispatched.length).toBe(1)

    const applied = bg.runtimeSend(
      { type: "maxrouter-update-apply" })
    await flush()
    updatedReply(bg)
    expect(await applied).toMatchObject(
      { ok: true, state: "updated" })
    await flush()
    // The old code reloaded 1s after apply, killing the turn.
    bg.fireTimer(1000)
    await flush()
    expect(bg.reloads()).toBe(0)

    // New work while the reload is pending: refused before any
    // dispatch, proven not-dispatched, exact stage. It must
    // never be queued behind the reload or sent to the tab.
    bg.hostSend(chatTurn("req-chat-2"))
    bg.hostSend({ type: "open-site", requestId: "req-open-1",
      siteId: "arena" })
    await flush()
    const refusedChat = bg.replies().find((entry) =>
      entry.requestId === "req-chat-2")
    expect(refusedChat).toMatchObject({ ok: false,
      error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
      errorStage: "update-reload" })
    expect(validateExistingBrowserResponse(refusedChat,
      "req-chat-2", "chat-turn").errorStage).toBe("update-reload")
    const refusedOpen = bg.replies().find((entry) =>
      entry.requestId === "req-open-1")
    expect(refusedOpen).toMatchObject({ ok: false,
      error: "BROWSER_TAB_UNAVAILABLE",
      errorStage: "update-reload" })
    expect(refusedOpen.dispatched).toBeUndefined()
    expect(chat.dispatched.length).toBe(1)
    expect(bg.reloads()).toBe(0)

    // The dispatched turn settles with its real verdict first;
    // only then does the deferred reload run.
    chat.settle({ ok: true, text: "answer", dispatched: true })
    await flush()
    expect(bg.replies().find((entry) =>
      entry.requestId === "req-chat-1")).toMatchObject(
      { ok: true, text: "answer", dispatched: true })
    expect(bg.reloads()).toBe(0)
    expect(bg.fireTimer(1000)).toBe(true)
    expect(bg.reloads()).toBe(1)
  })

  test("idle apply still reloads after 1s, and an op in that window is refused not killed", async () => {
    const chat = pendingChat()
    const bg = loadBackground({ tabs: [{ ...arenaTab }],
      sendMessage: chat.sendMessage })
    const applied = bg.runtimeSend(
      { type: "maxrouter-update-apply" })
    await flush()
    updatedReply(bg)
    expect(await applied).toMatchObject({ ok: true })
    await flush()
    bg.hostSend(chatTurn("req-chat-3"))
    await flush()
    expect(bg.replies().find((entry) =>
      entry.requestId === "req-chat-3")).toMatchObject(
      { ok: false, dispatched: false,
        errorStage: "update-reload" })
    expect(chat.dispatched.length).toBe(0)
    expect(bg.fireTimer(1000)).toBe(true)
    expect(bg.reloads()).toBe(1)
  })

  test("late updated reply after apply timeout also defers reload behind a dispatched chat", async () => {
    const chat = pendingChat()
    const bg = loadBackground({ tabs: [{ ...arenaTab }],
      sendMessage: chat.sendMessage })
    bg.hostSend(chatTurn("req-chat-4"))
    await flush()
    expect(chat.dispatched.length).toBe(1)
    const applied = bg.runtimeSend(
      { type: "maxrouter-update-apply" })
    await flush()
    expect(bg.fireTimer(1800000)).toBe(true)
    expect(await applied).toMatchObject({ ok: false,
      error: "SELF_UPDATE_APPLY_TIMEOUT" })
    updatedReply(bg)
    await flush()
    bg.fireTimer(1000)
    await flush()
    expect(bg.reloads()).toBe(0)
    chat.settle({ ok: true, text: "late answer",
      dispatched: true })
    await flush()
    expect(bg.replies().find((entry) =>
      entry.requestId === "req-chat-4")).toMatchObject(
      { ok: true, text: "late answer" })
    expect(bg.fireTimer(1000)).toBe(true)
    expect(bg.reloads()).toBe(1)
  })

  test("update-reload stage is in the closed enum and the monitor names wait, never resend-unsafe", () => {
    expect(BUG_INNER_STAGES).toContain("update-reload")
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(
        new Error("BROWSER_TAB_UNAVAILABLE"),
        { innerStage: "update-reload" }),
      retry: { dispatched: false } })
    expect(event.detail.innerStage).toBe("update-reload")
    expect(event.detail.cause).toBe("conversation-busy")
    expect(event.detail.nextAction)
      .toBe("wait-for-current-operation")
  })
})
