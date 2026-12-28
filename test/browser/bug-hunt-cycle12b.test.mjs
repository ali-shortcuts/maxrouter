// Bug hunt cycle 12 lane B: X2 native-port disconnect cancels
// queued site work (never dispatched, never replayed on
// reconnect), in-flight work fails by dispatch state, and X5
// expired open/op creates/focuses/pins nothing. Background worker
// exercised in a vm with fake timers/Date; fixture evidence only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { validateExistingBrowserResponse }
  from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const flush = async () => {
  for (let i = 0; i < 10; i++)
    await new Promise((resolve) => setImmediate(resolve))
}

function loadBackground() {
  const ports = []
  const runtimeHandlers = []
  const timers = []
  const tabs = []
  const opMessages = []
  const hangingOps = []
  const hangingGets = []
  let timerSeq = 0
  let creates = 0
  let focuses = 0
  const nowRef = { value: 1_000_000 }
  const control = { hangOps: false, hangGets: false }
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
      onMessage: { addListener(fn) { runtimeHandlers.push(fn) } },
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
        creates++
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true, lastAccessed: 1 }
        tabs.push(tab)
        return tab
      },
      update: async () => { focuses++ },
      get: async (id) => {
        if (control.hangGets)
          return new Promise((resolve) => hangingGets.push(resolve))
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
      update: async () => { focuses++ }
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
    ports, tabs, opMessages, hangingOps, hangingGets, nowRef,
    control,
    creates: () => creates,
    focuses: () => focuses,
    hostSend(message) { ports.at(-1).messageHandler(message) },
    hostSendOn(port, message) { port.messageHandler(message) },
    disconnect(port = ports.at(-1)) { port.disconnectHandler() },
    runtimeSend(message) {
      return new Promise((resolve) => {
        for (const handler of runtimeHandlers)
          handler(message, { id: chrome.runtime.id,
            url: chrome.runtime.getURL("popup.html") }, resolve)
      })
    },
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
const chat = (requestId, prompt = "hi", timeoutMs = 30000) => ({
  type: "chat-turn", requestId, siteId: "arena",
  model: { label: "M", value: "M" }, prompt, timeoutMs
})

describe("cycle12 X2 host disconnect cancels queued work", () => {
  test("queued chat never dispatches after host death or reconnect; in-flight chat is dispatch-unknown", async () => {
    const bg = loadBackground()
    bg.control.hangOps = true
    bg.hostSend(chat("req-flight-1", "first"))
    await flush()
    expect(bg.opMessages.length).toBe(1)
    bg.hostSend(chat("req-queued-1", "second"))
    await flush()
    expect(bg.opMessages.length).toBe(1)
    const deadPort = bg.ports[0]
    bg.disconnect(deadPort)
    await flush()
    // Replies for the dead host are dropped, never posted anywhere.
    expect(bg.replies()).toEqual([])
    // Bounded reconnect creates the replacement host port.
    bg.fireTimer(1000)
    expect(bg.ports.length).toBe(2)
    // Repeating either requestId joins the original verdict and
    // dispatches nothing: queued = proven not dispatched,
    // in-flight = dispatch-unknown, never not-dispatched.
    bg.hostSend(chat("req-queued-1", "second"))
    bg.hostSend(chat("req-flight-1", "first"))
    await flush()
    expect(bg.replyFor("req-queued-1")).toMatchObject({
      ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      dispatched: false, errorStage: "runtime-disposed" })
    expect(bg.replyFor("req-flight-1")).toMatchObject({
      ok: false, error: "BROWSER_TURN_UNCERTAIN",
      dispatched: true, errorStage: "runtime-disposed" })
    expect(bg.opMessages.length).toBe(1)
    // The tab op finally answers; the cancelled queued op is
    // skipped (no replay), and a fresh command on the new host
    // dispatches exactly once.
    bg.control.hangOps = false
    bg.hangingOps[0]({ ok: true, text: "late", dispatched: true })
    await flush()
    expect(bg.opMessages.length).toBe(1)
    bg.hostSend(chat("req-fresh-1", "third"))
    await flush()
    expect(bg.opMessages.length).toBe(2)
    expect(bg.replyFor("req-fresh-1")).toMatchObject({
      ok: true, text: "OK", dispatched: true })
  })

  test("popup last-error names host-disconnected cause and reconnect next step", async () => {
    const bg = loadBackground()
    bg.control.hangOps = true
    bg.hostSend(chat("req-flight-2", "first"))
    await flush()
    bg.hostSend(chat("req-queued-2", "second"))
    await flush()
    bg.disconnect()
    await flush()
    const statusPromise = bg.runtimeSend(
      { type: "maxrouter-popup-status" })
    await flush()
    bg.fireTimer(8000)
    const status = await statusPromise
    expect(status.lastError).toMatchObject({
      errorCode: "BROWSER_TAB_UNAVAILABLE",
      errorStage: "runtime-disposed", dispatched: false,
      cause: "host-disconnected",
      nextAction: "reconnect-host-then-retry" })
    bg.control.hangOps = false
    bg.hangingOps[0]({ ok: true, text: "late", dispatched: true })
    await flush()
    expect(bg.opMessages.length).toBe(1)
  })

  test("pre-dispatch in-flight op and stale-port op never dispatch", async () => {
    const bg = loadBackground()
    // Establish a managed tab with one successful turn.
    bg.hostSend(chat("req-setup-3"))
    await flush()
    expect(bg.opMessages.length).toBe(1)
    const createsBefore = bg.creates()
    const focusesBefore = bg.focuses()
    // Next op starts but hangs in the managed-tab lookup, before
    // any create/focus/dispatch; the host dies there.
    bg.control.hangGets = true
    bg.hostSend(chat("req-predispatch-3", "second"))
    await flush()
    const deadPort = bg.ports[0]
    bg.disconnect(deadPort)
    await flush()
    bg.control.hangGets = false
    for (const resolve of bg.hangingGets.splice(0))
      resolve(bg.tabs[0])
    await flush()
    expect(bg.opMessages.length).toBe(1)
    expect(bg.creates()).toBe(createsBefore)
    expect(bg.focuses()).toBe(focusesBefore)
    bg.fireTimer(1000)
    bg.hostSend(chat("req-predispatch-3", "second"))
    await flush()
    // Dedupe may already have cleared after settlement; either the
    // joined not-dispatched verdict, or a fresh dispatch on the
    // new host (safe: proven not dispatched). It must never be
    // dispatch-unknown.
    const verdict = bg.replyFor("req-predispatch-3")
    expect(verdict.errorStage).not.toBe("op-deadline")
    if (verdict.ok === false)
      expect(verdict).toMatchObject({ dispatched: false,
        errorStage: "runtime-disposed" })
    // A command arriving on the stale dead port after reconnect
    // is cancelled at enqueue: no dispatch, no reply into the
    // replacement host.
    const opsBefore = bg.opMessages.length
    bg.hostSendOn(deadPort, chat("req-stale-3", "stale"))
    await flush()
    expect(bg.opMessages.length).toBe(opsBefore)
    expect(bg.replyFor("req-stale-3")).toBeUndefined()
  })

  test("in-flight discovery fails not-dispatched; queued open creates/focuses nothing after death", async () => {
    const bg = loadBackground()
    bg.control.hangOps = true
    bg.hostSend({ type: "discover-models", requestId: "req-disc-4",
      siteId: "arena", model: { label: "", value: "" },
      timeoutMs: 30000 })
    await flush()
    expect(bg.opMessages.length).toBe(1)
    bg.hostSend({ type: "open-site", requestId: "req-open-4",
      siteId: "arena" })
    await flush()
    const createsBefore = bg.creates()
    const focusesBefore = bg.focuses()
    bg.disconnect()
    await flush()
    bg.fireTimer(1000)
    bg.hostSend({ type: "discover-models", requestId: "req-disc-4",
      siteId: "arena", model: { label: "", value: "" },
      timeoutMs: 30000 })
    await flush()
    expect(bg.replyFor("req-disc-4")).toMatchObject({
      ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      dispatched: false, errorStage: "runtime-disposed" })
    bg.control.hangOps = false
    bg.hangingOps[0]({ ok: true, models: [{ label: "M", value: "M" }] })
    await flush()
    // Queued open was cancelled: no tab created or focused for
    // the dead host once the queue advanced.
    expect(bg.creates()).toBe(createsBefore)
    expect(bg.focuses()).toBe(focusesBefore)
    expect(bg.opMessages.length).toBe(1)
  })
})

describe("cycle12 X5 expiry before create/focus/pin", () => {
  test("op expiring during tab lookup focuses and dispatches nothing", async () => {
    const bg = loadBackground()
    bg.hostSend(chat("req-setup-5"))
    await flush()
    const createsBefore = bg.creates()
    const focusesBefore = bg.focuses()
    bg.control.hangGets = true
    bg.hostSend(chat("req-expired-op-5", "second", 1000))
    await flush()
    bg.nowRef.value += 2000
    bg.control.hangGets = false
    for (const resolve of bg.hangingGets.splice(0))
      resolve(bg.tabs[0])
    await flush()
    expect(bg.replyFor("req-expired-op-5")).toMatchObject({
      ok: false, error: "BROWSER_UI_TIMEOUT", dispatched: false,
      errorStage: "queue-deadline" })
    expect(bg.creates()).toBe(createsBefore)
    expect(bg.focuses()).toBe(focusesBefore)
    expect(bg.opMessages.length).toBe(1)
  })

  test("open expiring during tab lookup focuses nothing and replies in host shape", async () => {
    const bg = loadBackground()
    bg.hostSend(chat("req-setup-6"))
    await flush()
    const createsBefore = bg.creates()
    const focusesBefore = bg.focuses()
    bg.control.hangGets = true
    bg.hostSend({ type: "open-site", requestId: "req-expired-open-6",
      siteId: "arena", timeoutMs: 1000 })
    await flush()
    bg.nowRef.value += 2000
    bg.control.hangGets = false
    for (const resolve of bg.hangingGets.splice(0))
      resolve(bg.tabs[0])
    await flush()
    const reply = bg.replyFor("req-expired-open-6")
    expect(reply).toMatchObject({
      ok: false, error: "BROWSER_UI_TIMEOUT",
      errorStage: "queue-deadline" })
    // Open-site shape carries no dispatched field; the host
    // validator accepts the expired-open verdict as-is.
    expect(reply).not.toHaveProperty("dispatched")
    expect(validateExistingBrowserResponse(reply,
      "req-expired-open-6", "open-site").ok).toBe(false)
    expect(bg.creates()).toBe(createsBefore)
    expect(bg.focuses()).toBe(focusesBefore)
  })
})
