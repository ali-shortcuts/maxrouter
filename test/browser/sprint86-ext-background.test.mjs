// Sprint 86 ext-background lane regressions: H15, H25-7/8/10,
// H41-4/6, H63-6/10/11, H85-5/7 (background + existing-browser).
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { ExistingBrowserRuntime }
  from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({ tabs = [], onOp = null,
  contentVersion = "0.8" } = {}) {
  const replies = []
  const nativeSent = []
  const runtimeHandlers = []
  const creates = []
  let focuses = 0
  let nativeHandler = null
  let disconnectHandler = null
  const port = {
    onDisconnect: { addListener(fn) { disconnectHandler = fn } },
    onMessage: { addListener(fn) { nativeHandler = fn } },
    postMessage(value) { nativeSent.push(value) }
  }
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
      reload() {}
    },
    action: {
      setBadgeText: async () => {},
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    },
    tabs: {
      query: async () => tabs,
      create: async (options) => {
        creates.push(options)
        const tab = { id: 100 + creates.length, windowId: 1,
          url: options.url, title: "Site", status: "complete",
          active: options.active === true, lastAccessed: 1 }
        tabs.push(tab)
        return tab
      },
      update: async () => { focuses++ },
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id)
        if (!tab) throw new Error("No tab with id")
        return tab
      },
      remove: async () => {},
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready",
            extensionVersion: contentVersion }
        if (onOp) return onOp(message, id)
        return message.op === "discover-models"
          ? { ok: true, models: [{ label: "M", value: "M" }] }
          : { ok: true, text: "OK", dispatched: true }
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1, type: "normal" }),
      getAll: async () => [{ id: 1, type: "normal" }],
      update: async () => { focuses++ }
    }
  }
  // Native replies from the worker are its postMessage calls on
  // the port; host commands arrive through nativeHandler.
  port.postMessage = (value) => {
    if (value?.type?.startsWith("self-update-")
      || value?.type?.startsWith("popup-"))
      nativeSent.push(value)
    else replies.push(value)
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  const popupSender = { id: "a".repeat(32),
    url: `chrome-extension://${"a".repeat(32)}/popup.html` }
  const popupSend = (type) => new Promise((resolve) => {
    for (const handler of runtimeHandlers)
      handler({ type }, popupSender, resolve)
  })
  return {
    replies, nativeSent, creates, tabs,
    focuses: () => focuses,
    send: (message) => nativeHandler(message),
    hostReply: (request, reply) =>
      nativeHandler({ requestId: request.requestId, ...reply }),
    disconnect: (lastError) => {
      chrome.runtime.lastError = lastError
      disconnectHandler()
      chrome.runtime.lastError = null
    },
    popupSend,
    async waitReply(requestId) {
      const deadline = Date.now() + 8000
      for (;;) {
        const found = replies.find(
          (entry) => entry.requestId === requestId)
        if (found) return found
        if (Date.now() >= deadline)
          throw new Error(`no reply ${requestId}: `
            + JSON.stringify(replies))
        await sleep(5)
      }
    },
    async waitNative(type, count = 1) {
      const deadline = Date.now() + 8000
      for (;;) {
        const found = nativeSent.filter(
          (entry) => entry.type === type)
        if (found.length >= count) return found
        if (Date.now() >= deadline)
          throw new Error(`no native ${type} x${count}: `
            + JSON.stringify(nativeSent))
        await sleep(5)
      }
    }
  }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "M" }, prompt: "hi",
  timeoutMs: 60000, ...extra })

describe("sprint86 ext-background", () => {
  test("H85-7 op dispatch steals no focus; tab created inactive",
    async () => {
      const bg = loadBackground()
      bg.send(chat("r-focus"))
      expect(await bg.waitReply("r-focus"))
        .toMatchObject({ ok: true, text: "OK" })
      expect(bg.creates).toHaveLength(1)
      expect(bg.creates[0].active).toBe(false)
      expect(bg.focuses()).toBe(0)
    })

  test("H15 bare-origin query tab is found, no duplicate created",
    async () => {
      const bg = loadBackground({ tabs: [{ id: 7, windowId: 1,
        url: "https://duck.ai?chat=1", title: "Duck",
        status: "complete", active: true, lastAccessed: 1 }] })
      bg.send({ type: "site-state", requestId: "r-state",
        siteId: "duckai" })
      const reply = await bg.waitReply("r-state")
      expect(reply).toMatchObject({ ok: true, state: "ready",
        tabId: 7 })
      expect(bg.creates).toHaveLength(0)
    })

  test("H25-8 unknown site and unknown type name exact field",
    async () => {
      const bg = loadBackground()
      bg.send(chat("r-site", { siteId: "nope" }))
      expect(await bg.waitReply("r-site")).toMatchObject({
        ok: false, error: "BROWSER_REQUEST_INVALID",
        dispatched: false, errorStage: "request-shape",
        field: "siteId" })
      bg.send({ type: "bogus", requestId: "r-type",
        siteId: "duckai" })
      expect(await bg.waitReply("r-type")).toMatchObject({
        ok: false, errorStage: "request-shape", field: "type" })
    })

  test("H25-10 stale reply names dispatched, not text", async () => {
    const bg = loadBackground({
      onOp: async () => ({ ok: true, text: "answer" }) })
    bg.send(chat("r-stale"))
    expect(await bg.waitReply("r-stale")).toMatchObject({
      ok: false, error: "BROWSER_TURN_UNCERTAIN",
      dispatched: true, errorStage: "reply-shape",
      field: "dispatched" })
  })

  test("H41-4 stale content version refuses before dispatch",
    async () => {
      let ops = 0
      const bg = loadBackground({ contentVersion: "0.7",
        onOp: async () => { ops++; return { ok: true,
          text: "OK", dispatched: true } } })
      bg.send(chat("r-version"))
      expect(await bg.waitReply("r-version")).toMatchObject({
        ok: false, error: "BROWSER_TAB_RELOAD_REQUIRED",
        dispatched: false, errorStage: "content-script-orphaned" })
      expect(ops).toBe(0)
    })

  test("H25-7 popup last error keeps exact stage cause/next",
    async () => {
      const bg = loadBackground({ contentVersion: "0.7" })
      bg.send(chat("r-cause"))
      await bg.waitReply("r-cause")
      const statusPromise = bg.popupSend(
        "maxrouter-popup-status")
      const [probe] = await bg.waitNative("popup-status")
      bg.hostReply(probe, { type: "popup-result", ok: true,
        payload: { schema: "maxrouter-extension-popup-v1",
          hostVersion: "0.8", clientVersion: "0.8",
          monitor: null, recordingEnabled: null } })
      const status = await statusPromise
      expect(status.lastError).toMatchObject({
        errorStage: "content-script-orphaned",
        cause: "not-connected",
        nextAction: "reload-site-tab-and-retry" })
    })

  test("H63-10 popup check mid-apply answers busy apply",
    async () => {
      const bg = loadBackground()
      const apply = bg.popupSend("maxrouter-update-apply")
      await bg.waitNative("self-update-apply")
      const check = await bg.popupSend("maxrouter-update-check")
      expect(check).toEqual({ busy: true, action: "apply" })
      const [request] = await bg.waitNative("self-update-apply")
      bg.hostReply(request, { ok: true, state: "updated",
        fromVersion: "0.8", toVersion: "0.9" })
      expect(await apply).toMatchObject({ state: "updated" })
    })

  test("H63-11 apply rechecks displayed version, refuses moved",
    async () => {
      const bg = loadBackground()
      const check = bg.popupSend("maxrouter-update-check")
      const [first] = await bg.waitNative("self-update-check")
      bg.hostReply(first, { ok: true,
        state: "update-available", currentVersion: "0.8",
        latestVersion: "0.9" })
      await check
      const apply = bg.popupSend("maxrouter-update-apply")
      const checks = await bg.waitNative("self-update-check", 2)
      bg.hostReply(checks[1], { ok: true,
        state: "update-available", currentVersion: "0.8",
        latestVersion: "1.0" })
      expect(await apply).toMatchObject({
        state: "update-available", latestVersion: "1.0" })
      expect(bg.nativeSent.filter(
        (entry) => entry.type === "self-update-apply"))
        .toHaveLength(0)
    })

  test("H10/H41-6 apply disconnect is apply-timeout, not retry",
    async () => {
      const bg = loadBackground()
      const apply = bg.popupSend("maxrouter-update-apply")
      await bg.waitNative("self-update-apply")
      bg.disconnect({ message:
        "Specified native messaging host not found." })
      expect(await apply).toEqual({ ok: false,
        error: "SELF_UPDATE_APPLY_TIMEOUT" })
    })

  test("H85-5 exact-duplicate discovery rows fail ambiguous",
    async () => {
      const sender = async (command) => ({
        requestId: command.requestId, ok: true,
        siteId: "duckai",
        models: [
          { label: "GPT-5", value: "gpt-5" },
          { label: "GPT-5", value: "gpt-5" },
          { label: "Claude", value: "claude" }] })
      const runtime = new ExistingBrowserRuntime(
        "duckai", {}, sender)
      await expect(runtime.models(runtime.profileId))
        .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
    })
})
