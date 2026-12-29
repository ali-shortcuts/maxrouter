// Audit extension lane A regressions: unmanaged-tab adoption,
// aligned timeout bound, queued open-site deadline, precise gate
// states, and popup exact-cause threading. Fixture evidence only:
// stub chrome + injected sender, no real browser/site/live claim.
// Content-script probe gates are covered in
// existing-browser-content.node.mjs (Chromium fixture).
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import {
  ExistingBrowserRuntime, validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import { projectPopupStatus }
  from "../../src/browser/extension-popup.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const popupJs = await readFile(
  new URL("../../extension/popup.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({
  onOp = async () => ({ ok: true, text: "OK", dispatched: true }),
  stateFor = () => ({ state: "ready" }),
  popupPayload = null
} = {}) {
  const tabs = []
  const replies = []
  const opTabs = []
  const opMessages = []
  const focusedTabs = []
  let creates = 0
  let handler = null
  const popupHandlers = []
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { handler = fn } },
    postMessage(value) {
      replies.push(value)
      if (value?.type === "popup-status") {
        queueMicrotask(() => handler(popupPayload
          ? { type: "popup-result", requestId: value.requestId,
              ok: true, payload: popupPayload }
          : { type: "popup-result", requestId: value.requestId,
              ok: false, error: "EXISTING_BROWSER_NOT_CONNECTED" }))
      }
    }
  }
  const chrome = {
    runtime: {
      id: "test-extension-id",
      connectNative: () => port,
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) => `chrome-extension://test-extension-id/${path}`,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { popupHandlers.push(fn) } }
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
          active: true, lastAccessed: Date.now() }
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
        if (message.type === "maxrouter-state") return stateFor(id)
        opTabs.push(id)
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
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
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
  async function popupStatus() {
    return await new Promise((resolve) => {
      for (const fn of popupHandlers) {
        const keep = fn({ type: "maxrouter-popup-status" },
          { id: "test-extension-id",
            url: "chrome-extension://test-extension-id/popup.html" },
          resolve)
        if (keep) return
      }
      resolve(null)
    })
  }
  return { send: (message) => handler(message), waitReply,
    popupStatus, replies, opTabs, opMessages, focusedTabs,
    creates: () => creates, tabs }
}
const chat = (requestId, siteId = "arena", timeoutMs = 10000) => ({
  type: "chat-turn", requestId, siteId,
  model: { label: "M", value: "M" }, prompt: "hi", timeoutMs })
const userTab = (id, url) => ({ id, windowId: 1, url, title: "Site",
  status: "complete", active: true, lastAccessed: 1 })

describe("audit ext A: unmanaged tabs are never adopted", () => {
  test("chat opens a managed tab instead of dispatching into the user's thread", async () => {
    const bg = loadBackground()
    bg.tabs.push(userTab(7, "https://arena.ai/chat/u1"))
    bg.send(chat("req-adopt-1"))
    const reply = await bg.waitReply("req-adopt-1")
    expect(reply.ok).toBe(true)
    expect(bg.creates()).toBe(1)
    expect(bg.opTabs).toEqual([8])
    // Follow-up reuses the managed tab, still never the user's.
    bg.send(chat("req-adopt-2"))
    expect((await bg.waitReply("req-adopt-2")).ok).toBe(true)
    expect(bg.opTabs).toEqual([8, 8])
    expect(bg.creates()).toBe(1)
  })

  test("discovery also opens managed; open-site only watches for sign-in", async () => {
    const bg = loadBackground({
      onOp: async () => ({ ok: true,
        models: [{ label: "M", value: "M" }] }) })
    bg.tabs.push(userTab(7, "https://arena.ai/chat/u1"))
    bg.send({ type: "open-site", requestId: "req-watch-1",
      siteId: "arena" })
    const opened = await bg.waitReply("req-watch-1")
    // Connect focuses the user's tab for manual sign-in...
    expect(opened.tabId).toBe(7)
    expect(opened.created).toBe(false)
    expect(bg.focusedTabs).toContain(7)
    expect(bg.creates()).toBe(0)
    // ...but discovery must not dispatch into that thread.
    bg.send({ type: "discover-models", requestId: "req-watch-2",
      siteId: "arena", timeoutMs: 10000 })
    expect((await bg.waitReply("req-watch-2")).ok).toBe(true)
    expect(bg.creates()).toBe(1)
    expect(bg.opTabs).toEqual([8])
    // State now reports the managed tab.
    bg.send({ type: "site-state", requestId: "req-watch-3",
      siteId: "arena" })
    expect((await bg.waitReply("req-watch-3")).tabId).toBe(8)
  })

  test("sign-in watch survives an off-origin redirect, no duplicate tab", async () => {
    const bg = loadBackground()
    bg.tabs.push(userTab(7, "https://arena.ai/"))
    bg.send({ type: "open-site", requestId: "req-redir-a",
      siteId: "arena" })
    expect((await bg.waitReply("req-redir-a")).tabId).toBe(7)
    // Continue-with-Google: same tab off-origin, URL unreadable.
    bg.tabs[0].url = undefined
    bg.tabs[0].title = undefined
    bg.send({ type: "site-state", requestId: "req-redir-b",
      siteId: "arena" })
    const state = await bg.waitReply("req-redir-b")
    expect(state.state).toBe("login-required")
    expect(state.authState).toBe("off-origin-redirect")
    expect(state.tabId).toBe(7)
    bg.send({ type: "open-site", requestId: "req-redir-c",
      siteId: "arena" })
    const opened = await bg.waitReply("req-redir-c")
    expect(opened.tabId).toBe(7)
    expect(opened.created).toBe(false)
    expect(bg.creates()).toBe(0)
  })
})

describe("audit ext A: aligned timeout bound", () => {
  test("600s chat/discovery reach the tab unclamped; past-bound refused naming timeoutMs", async () => {
    const bg = loadBackground({
      onOp: async (message) => message.op === "discover-models"
        ? { ok: true, models: [{ label: "M", value: "M" }] }
        : { ok: true, text: "OK", dispatched: true } })
    bg.send(chat("req-time-1", "duckai", 600000))
    expect((await bg.waitReply("req-time-1")).ok).toBe(true)
    // Remaining budget forwarded, not the old silent 300s clamp.
    expect(bg.opMessages[0].timeoutMs).toBeGreaterThan(300000)
    expect(bg.opMessages[0].timeoutMs).toBeLessThanOrEqual(600000)
    bg.send({ type: "discover-models", requestId: "req-time-2",
      siteId: "duckai", timeoutMs: 600000 })
    expect((await bg.waitReply("req-time-2")).ok).toBe(true)
    expect(bg.opMessages[1].timeoutMs).toBeGreaterThan(120000)
    for (const [requestId, timeoutMs] of [
      ["req-time-3", 600001], ["req-time-4", 999],
      ["req-time-5", 1500.5]]) {
      bg.send(chat(requestId, "duckai", timeoutMs))
      const reply = await bg.waitReply(requestId)
      expect(reply.ok).toBe(false)
      expect(reply.error).toBe("BROWSER_REQUEST_INVALID")
      expect(reply.dispatched).toBe(false)
    }
    // Nothing past-bound ever reached a tab.
    expect(bg.opMessages).toHaveLength(2)
    // The popup last error names the exact rejected field.
    const status = await bg.popupStatus()
    expect(status.lastError.errorCode).toBe("BROWSER_REQUEST_INVALID")
    expect(status.lastError.bridgeField).toBe("timeoutMs")
  })
})

describe("audit ext A: queued open-site deadline", () => {
  test("open queued past its deadline is dropped, no late create/focus", async () => {
    const bg = loadBackground({ onOp: async () => {
      await sleep(1600)
      return { ok: true, text: "FIRST", dispatched: true }
    } })
    bg.send(chat("req-openq-1", "duckai", 10000))
    bg.send({ type: "open-site", requestId: "req-openq-2",
      siteId: "duckai", timeoutMs: 1000 })
    expect((await bg.waitReply("req-openq-1")).ok).toBe(true)
    const opened = await bg.waitReply("req-openq-2")
    expect(opened.ok).toBe(false)
    expect(opened.error).toBe("BROWSER_UI_TIMEOUT")
    // Open-site reply shape carries no dispatched field; the host
    // validator rejects one on tab replies.
    expect(opened).not.toHaveProperty("dispatched")
    // Only the chat's managed tab was created; the expired open
    // added no side effect after the host would have timed out.
    // Sprint 86 (007241e4, H85-7): a chat op never steals focus,
    // so nothing was focused at all.
    expect(bg.creates()).toBe(1)
    expect(bg.focusedTabs).toEqual([])
  })

  test("open inside its deadline still runs after a queued op", async () => {
    const bg = loadBackground({ onOp: async () => {
      await sleep(250)
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-openq-3", "duckai", 10000))
    bg.send({ type: "open-site", requestId: "req-openq-4",
      siteId: "duckai", timeoutMs: 5000 })
    expect((await bg.waitReply("req-openq-3")).ok).toBe(true)
    const opened = await bg.waitReply("req-openq-4")
    expect(opened.ok).toBe(true)
    expect(opened.created).toBe(false)
    expect(bg.creates()).toBe(1)
  })
})

describe("audit ext A: popup exact cause threading", () => {
  test("op errorStage/authState/quotaGate reach wire and popup last error", async () => {
    const bg = loadBackground({ onOp: async () => ({
      ok: false, error: "BROWSER_RATE_LIMITED", dispatched: false,
      errorStage: "composer", authState: "quota-limit",
      quotaGate: "limit" }) })
    bg.send(chat("req-cause-1", "gemma"))
    const reply = await bg.waitReply("req-cause-1")
    expect(reply.errorStage).toBe("composer")
    expect(reply.authState).toBe("quota-limit")
    expect(reply.quotaGate).toBe("limit")
    const status = await bg.popupStatus()
    expect(status.lastError).toMatchObject({
      errorCode: "BROWSER_RATE_LIMITED", errorStage: "composer",
      authState: "quota-limit", quotaGate: "limit",
      dispatched: false })
  })

  test("host monitor cause and per-site gate cause survive popup projection", async () => {
    const event = {
      timestamp: "2026-12-24T00:00:00.000Z", site: "gemma",
      operation: "chat", stage: "bridge-chat-turn",
      outcome: "failed", errorCode: "BROWSER_RATE_LIMITED",
      bridgeCommand: "chat-turn", bridgeField: null,
      errorStage: "composer", authState: "quota-limit",
      quotaGate: "limit", cause: "quota",
      nextAction: "wait-for-quota-reset", dispatched: false }
    const hostile = { ...event, errorStage: "secret-stage",
      authState: "secret-auth", quotaGate: "secret-gate" }
    const bg = loadBackground({
      stateFor: () => ({ state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit",
        extensionVersion: "0.8" }),
      popupPayload: {
        schema: "maxrouter-extension-popup-v1",
        hostVersion: "0.8", clientVersion: "0.8",
        clientSeenAt: null, recordingEnabled: true,
        monitor: { totals: { events: 2, failures: 2, successes: 0 },
          lastAt: event.timestamp, lastError: event,
          recent: [hostile, event] } } })
    bg.tabs.push(userTab(3, "https://gemmaai.online/chat"))
    const status = await bg.popupStatus()
    expect(status.lastError).toMatchObject({
      errorStage: "composer", authState: "quota-limit",
      quotaGate: "limit" })
    expect(status.monitor.recent[0].errorStage).toBeNull()
    expect(status.monitor.recent[0].authState).toBeNull()
    expect(status.monitor.recent[0].quotaGate).toBeNull()
    const gemma = status.sites.find((site) => site.siteId === "gemma")
    expect(gemma).toMatchObject({ state: "rate-limited",
      guidance: "quota-reset", authState: "quota-limit",
      quotaGate: "limit" })
    expect(JSON.stringify(status)).not.toContain("secret-")
  })

  test("host popup projection keeps innerStage/authState/quotaGate", () => {
    const event = {
      timestamp: "2026-12-24T00:00:00.000Z", site: "gemma",
      operation: "chat", stage: "bridge-chat-turn",
      outcome: "failed", durationMs: 5,
      error: { class: "rate-limit", code: "BROWSER_RATE_LIMITED" },
      retry: { dispatched: false },
      detail: { innerStage: "composer", authState: "quota-limit",
        quotaGate: "limit", cause: "quota",
        nextAction: "wait-for-quota-reset" } }
    const status = projectPopupStatus({
      summary: { totals: { events: 1, failures: 1, successes: 0 },
        lastAt: event.timestamp, latestFailures: [event] },
      events: [event], hostVersion: "0.8",
      clientVersion: "0.8", clientSeenAt: null,
      recordingEnabled: true })
    expect(status.monitor.lastError).toMatchObject({
      errorStage: "composer", authState: "quota-limit",
      quotaGate: "limit" })
  })

  test("popup renders the exact cause, hostile values dropped", () => {
    const context = { console }
    vm.runInNewContext(popupJs, context)
    const text = context.MaxRouterPopup.lastErrorText({
      errorCode: "BROWSER_RATE_LIMITED", site: "gemma",
      stage: "bridge-chat-turn", errorStage: "composer",
      authState: "quota-limit", quotaGate: "limit",
      dispatched: false })
    expect(text).toContain("error stage: composer")
    expect(text).toContain("auth: quota-limit")
    expect(text).toContain("quota gate: limit")
    const hostile = context.MaxRouterPopup.lastErrorText({
      errorCode: "BROWSER_RATE_LIMITED",
      errorStage: "x", authState: "y", quotaGate: "z" })
    expect(hostile).toBe("BROWSER_RATE_LIMITED")
  })
})

describe("audit ext A: precise gate states end to end", () => {
  test("host validator accepts gate states, rejects quota on ready", () => {
    expect(validateExistingBrowserResponse({
      requestId: "r-1", ok: true, siteId: "gemma",
      origin: "https://gemmaai.online", state: "rate-limited",
      authState: "quota-limit", quotaGate: "limit",
      session: "browser-managed", guidance: "quota-reset" },
      "r-1").state).toBe("rate-limited")
    expect(validateExistingBrowserResponse({
      requestId: "r-2", ok: true, siteId: "arena",
      origin: "https://arena.ai", state: "terms-required",
      session: "browser-managed", guidance: "manual-terms" },
      "r-2").state).toBe("terms-required")
    expect(() => validateExistingBrowserResponse({
      requestId: "r-3", ok: true, siteId: "gemma",
      origin: "https://gemmaai.online", state: "ready",
      quotaGate: "limit", session: "browser-managed",
      guidance: "none" }, "r-3")).toThrow(/quotaGate/)
  })

  test("authorize stops precisely on rate-limited, zero discovery", async () => {
    const commands = []
    const runtime = new ExistingBrowserRuntime("gemma",
      { captchaWaitMs: 1000 }, async (command) => {
        commands.push(command.type)
        return { requestId: command.requestId, ok: true,
          siteId: "gemma", state: "rate-limited", created: false,
          authState: "quota-limit", quotaGate: "limit",
          guidance: "quota-reset", session: "browser-managed" }
      })
    runtime.bugMonitor = () => {}
    const error = await runtime.authorize("browser")
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_RATE_LIMITED")
    expect(error?.authState).toBe("quota-limit")
    expect(error?.quotaGate).toBe("limit")
    expect(error?.dispatchAttempted).toBe(false)
    expect(commands).toEqual(["open-site"])
    await runtime.dispose()
  })

  test("authorize waits terms-required in same tab, then discovers", async () => {
    const commands = []
    const runtime = new ExistingBrowserRuntime("arena",
      { captchaWaitMs: 2000 }, async (command) => {
        commands.push(command.type)
        if (command.type === "open-site")
          return { requestId: command.requestId, ok: true,
            siteId: "arena", state: "terms-required",
            created: false, guidance: "manual-terms",
            session: "browser-managed" }
        if (command.type === "site-state")
          return { requestId: command.requestId, ok: true,
            siteId: "arena", state: "ready", created: false,
            guidance: "none", session: "browser-managed" }
        return { requestId: command.requestId, ok: true,
          siteId: "arena",
          models: [{ label: "M", value: "M" }] }
      })
    const records = []
    runtime.bugMonitor = (event) => { records.push(event) }
    const auth = await runtime.authorize("browser")
    expect(auth.method).toBe("auto")
    expect(commands).toEqual(
      ["open-site", "site-state", "discover-models"])
    expect(records.map((record) => record.stage))
      .toContain("terms-seen")
    await runtime.dispose()
  })
})
