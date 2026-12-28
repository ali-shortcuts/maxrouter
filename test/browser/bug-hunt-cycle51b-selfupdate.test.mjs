// Bug-hunt cycle 51b, finding A20: a forced self-update check
// (popup open / Check button, checkForUpdate(true)) joined an
// in-flight non-forced check (install/startup) in
// extension/background.js requestUpdate, so the explicit forced
// check resolved with the non-forced verdict — which the native
// host may have served from its 6-hour cache — without any fresh
// check reaching the host. The host side already bypasses the
// cache for force:true (self-update.test.mjs "automatic check
// caches 6h; forced check refetches"); the force flag was dropped
// by the in-flight join one layer up. A forced check must queue
// behind a non-forced in-flight check and then send its own
// force:true request; non-forced checks may still join, and a
// forced check may still join an in-flight forced check (already
// a fresh fetch). Stub port only; no network.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground() {
  const nativeSent = []
  const runtimeHandlers = []
  const startupHandlers = []
  let nativeHandler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { nativeHandler = fn } },
    postMessage(value) { nativeSent.push(value) }
  }
  const chrome = {
    runtime: {
      id: "a".repeat(32),
      connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener(fn) { startupHandlers.push(fn) } },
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
      query: async () => [],
      create: async () => ({}),
      update: async () => {},
      get: async () => undefined,
      sendMessage: async () => ({})
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  const popupSender = { id: "a".repeat(32),
    url: `chrome-extension://${"a".repeat(32)}/popup.html` }
  const checks = () =>
    nativeSent.filter((sent) => sent.type === "self-update-check")
  return {
    checks,
    // The startup handler runs the non-forced automatic check.
    startupCheck() { for (const fn of startupHandlers) fn() },
    // The popup channel always force-checks.
    popupCheck() {
      return new Promise((resolve) => {
        for (const handler of runtimeHandlers)
          handler({ type: "maxrouter-update-check" },
            popupSender, resolve)
      })
    },
    hostReply(request, reply) {
      nativeHandler({ requestId: request.requestId, ...reply })
    },
    async waitChecks(count, label) {
      const deadline = Date.now() + 8000
      for (;;) {
        if (checks().length >= count) return checks()
        if (Date.now() >= deadline)
          throw new Error(`no native check #${count}: ${label}`)
        await sleep(10)
      }
    }
  }
}
const upToDate = { ok: true, state: "up-to-date",
  currentVersion: "0.8", latestVersion: "0.8" }
const updateAvailable = { ok: true, state: "update-available",
  currentVersion: "0.8", latestVersion: "0.9" }

describe("A20 forced check never joins a non-forced check", () => {
  test("forced popup check queues, then sends its own force:true",
    async () => {
      const bg = loadBackground()
      bg.startupCheck()
      const [automatic] = await bg.waitChecks(1, "automatic check")
      expect(automatic.force).toBeUndefined()
      let popupSettled = false
      const popup = bg.popupCheck()
        .then((state) => { popupSettled = true; return state })
      await sleep(50)
      // Queued behind the automatic check, not joined to it and
      // not sent concurrently (the host refuses concurrent
      // self-update requests precisely).
      expect(bg.checks()).toHaveLength(1)
      expect(popupSettled).toBe(false)
      // The automatic verdict (possibly the host's 6-hour cached
      // up-to-date) must not answer the forced check.
      bg.hostReply(automatic, upToDate)
      const [, forced] = await bg.waitChecks(2, "forced check")
      expect(forced.force).toBe(true)
      expect(forced.requestId).not.toBe(automatic.requestId)
      expect(popupSettled).toBe(false)
      bg.hostReply(forced, updateAvailable)
      const result = await popup
      expect(result).toMatchObject(updateAvailable)
    })
  test("non-forced checks still join one in-flight check",
    async () => {
      const bg = loadBackground()
      bg.startupCheck()
      bg.startupCheck()
      await sleep(50)
      expect(bg.checks()).toHaveLength(1)
      bg.hostReply(bg.checks()[0], upToDate)
      await sleep(50)
      expect(bg.checks()).toHaveLength(1)
    })
  test("forced check still joins an in-flight forced check",
    async () => {
      const bg = loadBackground()
      const first = bg.popupCheck()
      const second = bg.popupCheck()
      const [forced] = await bg.waitChecks(1, "forced check")
      expect(forced.force).toBe(true)
      await sleep(50)
      expect(bg.checks()).toHaveLength(1)
      bg.hostReply(forced, updateAvailable)
      expect(await first).toMatchObject(updateAvailable)
      expect(await second).toMatchObject(updateAvailable)
    })
  test("non-forced check joins an in-flight forced check",
    async () => {
      const bg = loadBackground()
      const popup = bg.popupCheck()
      const [forced] = await bg.waitChecks(1, "forced check")
      bg.startupCheck()
      await sleep(50)
      expect(bg.checks()).toHaveLength(1)
      bg.hostReply(forced, upToDate)
      expect(await popup).toMatchObject(upToDate)
    })
})
