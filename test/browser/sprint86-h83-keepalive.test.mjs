// Sprint 86 H83-14: MV3 service-worker keepalive mitigation.
// A chat op may run 600s and a self-update apply 1800s, while
// Chrome idle-kills MV3 workers far sooner and every safety
// record (port, queues, dedupe/tombstones, tab pins) is
// worker-memory only. While accepted site work or a self-update
// request is pending, the worker must hold one bounded 20s
// interval making a no-op extension API call; idle, refused and
// settled work must hold nothing. Live-Chrome survival itself
// stays UNPROVEN here -- these tests prove the mechanism only.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({ onOp = null, platformInfo = "ok" } = {}) {
  const replies = []
  const nativeSent = []
  const runtimeHandlers = []
  const intervals = []
  const cleared = []
  let platformCalls = 0
  let nativeHandler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { nativeHandler = fn } },
    postMessage(value) {
      if (value?.type?.startsWith("self-update-")
        || value?.type?.startsWith("popup-"))
        nativeSent.push(value)
      else replies.push(value)
    }
  }
  const tabs = []
  const chrome = {
    runtime: {
      id: "a".repeat(32),
      lastError: null,
      connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { runtimeHandlers.push(fn) } },
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) =>
        `chrome-extension://${"a".repeat(32)}/${path}`,
      reload() {},
      ...(platformInfo === "missing" ? {} : {
        getPlatformInfo: async () => {
          platformCalls++
          if (platformInfo === "throws")
            throw new Error("platform probe failed")
          return { os: "win" }
        }
      })
    },
    action: {
      setBadgeText: async () => {},
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    },
    tabs: {
      query: async () => tabs,
      create: async (options) => {
        const tab = { id: 100 + tabs.length, windowId: 1,
          url: options.url, title: "Site", status: "complete",
          active: options.active === true, lastAccessed: 1 }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id)
        if (!tab) throw new Error("No tab with id")
        return tab
      },
      remove: async () => {},
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready", extensionVersion: "0.8" }
        if (onOp) return onOp(message, id)
        return { ok: true, text: "OK", dispatched: true }
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1, type: "normal" }),
      getAll: async () => [{ id: 1, type: "normal" }],
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs, {
    chrome, console, setTimeout, clearTimeout,
    setInterval: (fn, ms) => {
      const timer = { fn, ms, unref() {} }
      intervals.push(timer)
      return timer
    },
    clearInterval: (timer) => { cleared.push(timer) }
  })
  const popupSender = { id: "a".repeat(32),
    url: `chrome-extension://${"a".repeat(32)}/popup.html` }
  return {
    replies, nativeSent, intervals, cleared,
    platformCalls: () => platformCalls,
    send: (message) => nativeHandler(message),
    hostReply: (request, reply) =>
      nativeHandler({ requestId: request.requestId, ...reply }),
    popupSend: (type) => new Promise((resolve) => {
      for (const handler of runtimeHandlers)
        handler({ type }, popupSender, resolve)
    }),
    async waitReply(requestId) {
      const deadline = Date.now() + 8000
      for (;;) {
        const found = replies.find(
          (entry) => entry.requestId === requestId)
        if (found) return found
        if (Date.now() >= deadline)
          throw new Error(`no reply ${requestId}`)
        await sleep(5)
      }
    },
    async waitNative(type) {
      const deadline = Date.now() + 8000
      for (;;) {
        const found = nativeSent.find(
          (entry) => entry.type === type)
        if (found) return found
        if (Date.now() >= deadline)
          throw new Error(`no native ${type}`)
        await sleep(5)
      }
    }
  }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "M" }, prompt: "hi",
  timeoutMs: 600000, ...extra })

describe("sprint86 H83-14 worker keepalive", () => {
  test("idle worker and ping hold no keepalive interval",
    async () => {
      const bg = loadBackground()
      expect(bg.intervals).toHaveLength(0)
      bg.send({ type: "ping", requestId: "r-ping" })
      expect(await bg.waitReply("r-ping"))
        .toMatchObject({ ok: true, state: "ready" })
      expect(bg.intervals).toHaveLength(0)
    })

  test("pending chat holds one 20s API-probe interval, "
    + "cleared at settlement", async () => {
    let finishOp
    const bg = loadBackground({
      onOp: () => new Promise((resolve) => { finishOp = resolve })
    })
    bg.send(chat("r-long"))
    // Wait until the op is dispatched into the tab.
    for (let i = 0; i < 200 && !finishOp; i++) await sleep(5)
    expect(finishOp).toBeFunction()
    expect(bg.intervals).toHaveLength(1)
    expect(bg.intervals[0].ms).toBe(20000)
    expect(bg.cleared).toHaveLength(0)
    bg.intervals[0].fn()
    bg.intervals[0].fn()
    await sleep(0)
    expect(bg.platformCalls()).toBe(2)
    finishOp({ ok: true, text: "done", dispatched: true })
    expect(await bg.waitReply("r-long"))
      .toMatchObject({ ok: true, text: "done" })
    await sleep(10)
    expect(bg.cleared).toEqual([bg.intervals[0]])
  })

  test("queued second op shares the interval; both settling "
    + "clears it exactly once", async () => {
    const finishers = []
    const bg = loadBackground({
      onOp: () => new Promise((resolve) => finishers.push(resolve))
    })
    bg.send(chat("r-one"))
    bg.send(chat("r-two"))
    for (let i = 0; i < 200 && finishers.length < 1; i++)
      await sleep(5)
    expect(bg.intervals).toHaveLength(1)
    finishers[0]({ ok: true, text: "one", dispatched: true })
    expect(await bg.waitReply("r-one"))
      .toMatchObject({ ok: true, text: "one" })
    // Second op now running: interval still held, not cleared.
    for (let i = 0; i < 200 && finishers.length < 2; i++)
      await sleep(5)
    expect(bg.cleared).toHaveLength(0)
    finishers[1]({ ok: true, text: "two", dispatched: true })
    expect(await bg.waitReply("r-two"))
      .toMatchObject({ ok: true, text: "two" })
    await sleep(10)
    expect(bg.intervals).toHaveLength(1)
    expect(bg.cleared).toEqual([bg.intervals[0]])
  })

  test("refused work holds no keepalive", async () => {
    const bg = loadBackground()
    bg.send(chat("r-unsupported", { siteId: "g4f" }))
    expect(await bg.waitReply("r-unsupported"))
      .toMatchObject({ ok: false, dispatched: false })
    expect(bg.intervals).toHaveLength(0)
  })

  test("pending self-update apply holds the interval until "
    + "the host answers", async () => {
    const bg = loadBackground()
    const apply = bg.popupSend("maxrouter-update-apply")
    const request = await bg.waitNative("self-update-apply")
    expect(bg.intervals).toHaveLength(1)
    expect(bg.intervals[0].ms).toBe(20000)
    bg.hostReply(request, { ok: true, state: "updated",
      fromVersion: "0.8", toVersion: "0.9" })
    expect(await apply).toMatchObject({ state: "updated" })
    expect(bg.cleared).toEqual([bg.intervals[0]])
  })

  test("missing or throwing platform probe never breaks "
    + "the op or the tick", async () => {
    for (const platformInfo of ["missing", "throws"]) {
      let finishOp
      const bg = loadBackground({ platformInfo,
        onOp: () => new Promise((resolve) => {
          finishOp = resolve
        }) })
      bg.send(chat(`r-${platformInfo}`))
      for (let i = 0; i < 200 && !finishOp; i++) await sleep(5)
      expect(bg.intervals).toHaveLength(1)
      expect(() => bg.intervals[0].fn()).not.toThrow()
      finishOp({ ok: true, text: "ok", dispatched: true })
      expect(await bg.waitReply(`r-${platformInfo}`))
        .toMatchObject({ ok: true, text: "ok" })
      await sleep(10)
      expect(bg.cleared).toEqual([bg.intervals[0]])
    }
  })
})
