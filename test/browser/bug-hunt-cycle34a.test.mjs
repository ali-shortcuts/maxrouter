// Bug hunt cycle 34a regression (extension/background.js):
// E33-1 a fingerprint-mismatched duplicate of a running chat
// claimed dispatched:false (resendable) while the original could
// still dispatch, and no tombstone survived settlement, so a late
// exact repeat dispatched a fresh second turn. E33-3 the
// per-site queue was unbounded, a queued op's deadline was only
// enforced at the head, and the dedupe fingerprint retained the
// full prompt text. Background worker exercised in a vm with
// fake timers/Date; fixture evidence only, no website traffic.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const flush = async () => {
  for (let i = 0; i < 12; i++)
    await new Promise((resolve) => setImmediate(resolve))
}

function loadBackground() {
  const ports = []
  const timers = []
  const tabs = []
  const opMessages = []
  const hangingOps = []
  let timerSeq = 0
  const nowRef = { value: 1_000_000 }
  const control = { hangOps: false }
  class FakeDate extends Date {
    static now() { return nowRef.value }
  }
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
      onMessage: { addListener() {} },
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) => `chrome-extension://${"a".repeat(32)}/${path}`,
      reload: () => {}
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
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready", extensionVersion: "0.8" }
        opMessages.push(message)
        if (control.hangOps)
          return new Promise((resolve) => hangingOps.push(resolve))
        return message.op === "discover-models"
          ? { ok: true, models: [{ label: "M", value: "M" }] }
          : { ok: true, text: "OK", dispatched: true }
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs, {
    chrome, console, Date: FakeDate,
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
  return {
    ports, opMessages, hangingOps, nowRef, control,
    hostSend(message) { ports.at(-1).messageHandler(message) },
    fireTimer(ms) {
      const timer = timers.find((entry) => !entry.cleared
        && entry.ms === ms)
      if (!timer) throw new Error(`no live ${ms}ms timer`)
      timer.cleared = true
      timer.fn()
    },
    replies: () => ports.flatMap((port) => port.sent),
    replyFor: (requestId) => ports.flatMap((port) => port.sent)
      .filter((value) => value.requestId === requestId).at(-1)
  }
}
const chat = (requestId, prompt, timeoutMs = 60000) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "M" }, prompt, timeoutMs })
const discover = (requestId, timeoutMs = 60000) => ({
  type: "discover-models", requestId, siteId: "duckai",
  model: { label: "M", value: "M" }, timeoutMs })

describe("E33-1 duplicate verdicts never launder a running chat", () => {
  test("mismatched duplicate of a running chat is uncertain, tombstone serves the settled verdict", async () => {
    const bg = loadBackground()
    await flush()
    bg.control.hangOps = true
    bg.hostSend(chat("req-1", "prompt A"))
    await flush()
    expect(bg.opMessages).toHaveLength(1)
    // Same requestId, different prompt, original still running:
    // never dispatched:false (that invited a duplicate resend).
    bg.hostSend(chat("req-1", "prompt B"))
    await flush()
    const mismatch = bg.replyFor("req-1")
    expect(mismatch).toMatchObject({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "op-in-flight", field: "requestId" })
    expect(validateExistingBrowserResponse(mismatch, "req-1",
      "chat-turn").errorStage).toBe("op-in-flight")
    // A discovery duplicate dispatched no turn: busy/wait exact.
    bg.hostSend(discover("req-1"))
    await flush()
    expect(bg.replyFor("req-1")).toMatchObject({ ok: false,
      error: "BROWSER_CONVERSATION_BUSY", dispatched: false,
      errorStage: "op-in-flight", field: "requestId" })
    expect(bg.opMessages).toHaveLength(1)
    // Original settles with its answer.
    bg.control.hangOps = false
    bg.hangingOps.shift()({ ok: true, text: "ANSWER A",
      dispatched: true })
    await flush()
    expect(bg.replyFor("req-1")).toMatchObject(
      { ok: true, text: "ANSWER A", dispatched: true })
    // Late exact repeat: tombstone verdict, no fresh dispatch.
    bg.hostSend(chat("req-1", "prompt A"))
    await flush()
    expect(bg.replyFor("req-1")).toMatchObject(
      { ok: true, text: "ANSWER A", dispatched: true })
    expect(bg.opMessages).toHaveLength(1)
    // Late mismatched repeat of a settled dispatched chat stays
    // uncertain, never not-dispatched.
    bg.hostSend(chat("req-1", "prompt B"))
    await flush()
    expect(bg.replyFor("req-1")).toMatchObject({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
      errorStage: "op-in-flight" })
    expect(bg.opMessages).toHaveLength(1)
    // Past the tombstone TTL the requestId is forgotten: an exact
    // repeat is a new deliberate turn and dispatches once.
    bg.nowRef.value += 11 * 60 * 1000
    bg.hostSend(chat("req-1", "prompt A"))
    await flush()
    expect(bg.opMessages).toHaveLength(2)
    expect(bg.replyFor("req-1")).toMatchObject(
      { ok: true, text: "OK", dispatched: true })
  })

  test("mismatch against a proven not-dispatched original stays exact invalid", async () => {
    const bg = loadBackground()
    await flush()
    bg.hostSend(discover("req-2"))
    await flush()
    expect(bg.replyFor("req-2")).toMatchObject({ ok: true })
    // Settled discovery dispatched no turn, so a mismatched chat
    // duplicate is proven not-dispatched request-shape.
    bg.hostSend(chat("req-2", "prompt A"))
    await flush()
    expect(bg.replyFor("req-2")).toMatchObject({ ok: false,
      error: "BROWSER_REQUEST_INVALID", dispatched: false,
      errorStage: "request-shape", field: "requestId" })
    expect(bg.opMessages).toHaveLength(1)
  })
})

describe("E33-3 bounded queue, waiting deadline, hash fingerprint", () => {
  test("queued op expires while waiting and never dispatches", async () => {
    const bg = loadBackground()
    await flush()
    bg.control.hangOps = true
    bg.hostSend(chat("req-head", "head prompt"))
    await flush()
    bg.hostSend(chat("req-queued", "queued prompt", 1000))
    await flush()
    expect(bg.replyFor("req-queued")).toBeUndefined()
    // Deadline enforced while queued (1000 - 250 margin), not
    // when the head eventually settles.
    bg.nowRef.value += 750
    bg.fireTimer(750)
    await flush()
    const expired = bg.replyFor("req-queued")
    expect(expired).toMatchObject({ ok: false,
      error: "BROWSER_UI_TIMEOUT", dispatched: false,
      errorStage: "queue-deadline", field: "timeoutMs" })
    expect(validateExistingBrowserResponse(expired, "req-queued",
      "chat-turn").errorStage).toBe("queue-deadline")
    // Head settles; the expired op's slot arrives and skips it.
    bg.control.hangOps = false
    bg.hangingOps.shift()({ ok: true, text: "HEAD",
      dispatched: true })
    await flush()
    expect(bg.opMessages).toHaveLength(1)
    expect(bg.replyFor("req-head")).toMatchObject(
      { ok: true, text: "HEAD" })
    // Its tombstone is proven not-dispatched: a mismatched
    // duplicate is exact invalid, not uncertain.
    bg.hostSend(chat("req-queued", "other prompt", 1000))
    await flush()
    expect(bg.replyFor("req-queued")).toMatchObject({ ok: false,
      error: "BROWSER_REQUEST_INVALID", dispatched: false,
      errorStage: "request-shape" })
    expect(bg.opMessages).toHaveLength(1)
  })

  test("33rd pending op for one site fails queue-capacity and may retry after drain", async () => {
    const bg = loadBackground()
    await flush()
    bg.control.hangOps = true
    for (let i = 0; i < 32; i++)
      bg.hostSend(chat(`req-${i}`, `prompt ${i}`, 600000))
    await flush()
    bg.hostSend(chat("req-over", "overflow prompt", 600000))
    await flush()
    const refused = bg.replyFor("req-over")
    expect(refused).toMatchObject({ ok: false,
      error: "BROWSER_SESSION_CAPACITY", dispatched: false,
      errorStage: "queue-capacity" })
    expect(validateExistingBrowserResponse(refused, "req-over",
      "chat-turn").errorStage).toBe("queue-capacity")
    // Only the head reached the tab; the rest are still queued.
    expect(bg.opMessages).toHaveLength(1)
    // Drain the queue, then the refused requestId retries cleanly
    // (no tombstone joined it to the capacity verdict).
    bg.control.hangOps = false
    for (let i = 0; i < 40 && bg.hangingOps.length; i++) {
      bg.hangingOps.shift()({ ok: true, text: "OK",
        dispatched: true })
      await flush()
    }
    expect(bg.replies().filter((reply) => reply.ok)).toHaveLength(32)
    bg.hostSend(chat("req-over", "overflow prompt", 600000))
    await flush()
    expect(bg.replyFor("req-over")).toMatchObject(
      { ok: true, text: "OK", dispatched: true })
  })

  test("dedupe fingerprint binds prompt by hash and length only", () => {
    expect(backgroundJs).toContain("fingerprintHash(command.prompt)")
    expect(backgroundJs).toContain("command.prompt.length")
    expect(backgroundJs).not.toContain("command.prompt ?? null")
  })
})
