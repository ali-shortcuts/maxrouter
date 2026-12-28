// Hunter High 1-6: update integrity/liveness. Background worker
// behavior is exercised in a vm with fake timers/Date; the native
// host claim ordering is exercised with two real host processes.
// Fixture evidence only: no live browser, no network.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import {
  NativeMessageDecoder, encodeNativeMessage,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import { existingBrowserResultGuidance }
  from "../../src/browser/existing-browser-guidance.mjs"
import { siteGuidance } from "../../src/browser/provider.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const flush = async () => {
  for (let i = 0; i < 5; i++)
    await new Promise((resolve) => setImmediate(resolve))
}

function loadBackground({ tabs = [], sendMessage } = {}) {
  const ports = []
  const runtimeHandlers = []
  const timers = []
  let timerSeq = 0
  let reloads = 0
  const nowRef = { value: 1_000_000 }
  class FakeDate extends Date {
    static now() { return nowRef.value }
  }
  const fakeSetTimeout = (fn, ms) => {
    const timer = { id: ++timerSeq, fn, ms, cleared: false }
    timers.push(timer)
    return timer.id
  }
  const fakeClearTimeout = (id) => {
    const timer = timers.find((entry) => entry.id === id)
    if (timer) timer.cleared = true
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
      getManifest: () => ({ version: "0.7" }),
      getURL: (path) => `chrome-extension://${"a".repeat(32)}/${path}`,
      reload: () => { reloads++ }
    },
    action: {
      setBadgeText: async () => {},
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
    chrome, console, Date: FakeDate,
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout
  })
  const liveTimers = () => timers.filter((timer) => !timer.cleared)
  return {
    ports, tabs, nowRef, liveTimers,
    reloads: () => reloads,
    // Host -> worker native message on the newest port.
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
      const timer = liveTimers().find((entry) => entry.ms === ms)
      if (!timer) throw new Error(`no live ${ms}ms timer: ${
        JSON.stringify(liveTimers().map((entry) => entry.ms))}`)
      timer.cleared = true
      timer.fn()
    },
    fireNextTimer() {
      const timer = liveTimers()[0]
      if (!timer) throw new Error("no live timer")
      timer.cleared = true
      timer.fn()
      return timer.ms
    },
    replies: () => ports.flatMap((port) => port.sent)
  }
}
const arenaTab = (id, extra = {}) => ({
  id, windowId: 1, url: "https://arena.ai/", title: "Arena",
  status: "complete", active: id === 1, lastAccessed: id, ...extra
})
const noReceiver = async () => {
  throw new Error("Could not establish connection. "
    + "Receiving end does not exist.")
}

describe("hunter update/liveness background", () => {
  test("orphaned content script is reload-required with reload-tab guidance", async () => {
    const bg = loadBackground({ tabs: [arenaTab(1)],
      sendMessage: noReceiver })
    bg.hostSend({ type: "site-state", requestId: "req-orphan-1",
      siteId: "arena" })
    await flush()
    expect(bg.replies().at(-1)).toMatchObject({
      requestId: "req-orphan-1", ok: true,
      state: "reload-required", guidance: "reload-tab" })
    // The host-side validator and guidance accept the new shape.
    expect(validateExistingBrowserResponse(bg.replies().at(-1),
      "req-orphan-1", "site-state").state).toBe("reload-required")
    expect(existingBrowserResultGuidance("site-state",
      { siteId: "arena", state: "reload-required",
        guidance: "reload-tab" })).toContain("Reload the arena tab")
    expect(siteGuidance("BROWSER_TAB_RELOAD_REQUIRED", "arena"))
      .toContain("Reload that one tab")
  })

  test("op to an orphaned tab is BROWSER_TAB_RELOAD_REQUIRED, not dispatched", async () => {
    const bg = loadBackground({ tabs: [arenaTab(1)],
      sendMessage: noReceiver })
    bg.hostSend({ type: "discover-models", requestId: "req-orphan-2",
      siteId: "arena", model: { label: "", value: "" },
      timeoutMs: 30000 })
    await flush()
    expect(bg.replies().at(-1)).toMatchObject({
      requestId: "req-orphan-2", ok: false,
      error: "BROWSER_TAB_RELOAD_REQUIRED", dispatched: false })
  })

  test("tabState times out on a hung renderer instead of hanging", async () => {
    const bg = loadBackground({ tabs: [arenaTab(1)],
      sendMessage: () => new Promise(() => {}) })
    bg.hostSend({ type: "site-state", requestId: "req-hung-1",
      siteId: "arena" })
    await flush()
    expect(bg.replies()).toEqual([])
    bg.fireTimer(3000)
    await flush()
    expect(bg.replies().at(-1)).toMatchObject({
      requestId: "req-hung-1", ok: true, state: "unknown",
      guidance: "none" })
  })

  test("off-origin watch drops after the grace; healthy tab is never adopted", async () => {
    const opTabs = []
    const bg = loadBackground({
      tabs: [arenaTab(1), arenaTab(2, { active: false })],
      sendMessage: async (id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready", extensionVersion: "0.7" }
        opTabs.push(id)
        return { ok: true, text: "OK", dispatched: true }
      } })
    bg.hostSend({ type: "open-site", requestId: "req-pin-1",
      siteId: "arena" })
    await flush()
    expect(bg.replies().at(-1).tabId).toBe(1)
    // Watched tab redirects to sign-in; tab 2 is healthy. (A
    // readable foreign page drops the watch at once, H63-2; the
    // grace below is the auth-shaped redirect case.)
    bg.tabs[0].url = "https://accounts.google.com/signin"
    bg.tabs[0].title = "Sign in"
    bg.hostSend({ type: "site-state", requestId: "req-pin-2",
      siteId: "arena" })
    await flush()
    // Inside the sign-in grace the watch is still waited on.
    expect(bg.replies().at(-1)).toMatchObject({
      tabId: 1, state: "login-required" })
    bg.nowRef.value += 5 * 60 * 1000 + 1
    bg.hostSend({ type: "site-state", requestId: "req-pin-3",
      siteId: "arena" })
    await flush()
    // Past the grace the watch drops and state reports the
    // healthy tab read-only; it is not pinned or adopted.
    expect(bg.replies().at(-1)).toMatchObject({
      tabId: 2, state: "ready" })
    bg.hostSend({ type: "chat-turn", requestId: "req-pin-4",
      siteId: "arena", model: { label: "M", value: "M" },
      prompt: "hi", timeoutMs: 30000 })
    await flush()
    expect(bg.replies().at(-1).ok).toBe(true)
    // Dispatch goes to a fresh managed tab (3), never tab 2's
    // pre-existing thread.
    expect(opTabs).toEqual([3])
  })

  test("disconnect reconnects with bounded backoff; reply creates no port", async () => {
    const bg = loadBackground()
    expect(bg.ports.length).toBe(1)
    const first = bg.ports[0]
    bg.disconnect(first)
    // A late host command answered after disconnect must not
    // spawn a fresh native host with no waiter.
    bg.hostSendOn(first, { type: "ping", requestId: "req-late-1" })
    await flush()
    expect(bg.ports.length).toBe(1)
    expect(first.sent).toEqual([])
    // Backoff reconnect creates the replacement port.
    expect(bg.fireNextTimer()).toBe(1000)
    expect(bg.ports.length).toBe(2)
    // Bounded: repeated instant disconnects stop after the
    // attempt budget instead of respawning forever.
    for (let i = 0; i < 12; i++) {
      bg.disconnect()
      if (!bg.liveTimers().length) break
      bg.fireNextTimer()
    }
    const settledPorts = bg.ports.length
    bg.disconnect()
    expect(bg.liveTimers()).toEqual([])
    expect(bg.ports.length).toBe(settledPorts)
  })

  test("update timeouts cover host worst case and name the operation", async () => {
    const bg = loadBackground()
    const check = bg.runtimeSend({ type: "maxrouter-update-check" })
    await flush()
    const checkTimer = bg.liveTimers().map((timer) => timer.ms)
    expect(checkTimer).toContain(210000)
    bg.fireTimer(210000)
    expect(await check).toEqual(
      { ok: false, error: "SELF_UPDATE_CHECK_TIMEOUT" })
  })

  test("late updated reply after apply timeout still reloads", async () => {
    const bg = loadBackground()
    const apply = bg.runtimeSend({ type: "maxrouter-update-apply" })
    await flush()
    expect(bg.liveTimers().map((timer) => timer.ms))
      .toContain(1800000)
    const request = bg.ports.at(-1).sent.at(-1)
    expect(request.type).toBe("self-update-apply")
    bg.fireTimer(1800000)
    expect(await apply).toEqual(
      { ok: false, error: "SELF_UPDATE_APPLY_TIMEOUT" })
    expect(bg.reloads()).toBe(0)
    // The host finishes late: files are new, so the extension
    // must reload even though the caller already saw a timeout.
    bg.hostSend({ requestId: request.requestId, ok: true,
      state: "updated", fromVersion: "0.7", toVersion: "0.8" })
    await flush()
    bg.fireTimer(1000)
    expect(bg.reloads()).toBe(1)
  })
})

describe("hunter native host claim ordering", () => {
  test("stdin handling is registered only after the IPC claim", async () => {
    const source = await readFile(new URL(
      "../../bin/maxrouter-native-host.mjs", import.meta.url), "utf8")
    const claim = source.indexOf("if (!claimed) {")
    const stdin = source.indexOf('process.stdin.on("data"')
    expect(claim).toBeGreaterThan(-1)
    expect(stdin).toBeGreaterThan(claim)
    // Every post-claim exit path defers to in-flight applies.
    expect(source).toContain("exitWhenUpdateSettles(0)")
    expect(source).toContain("exitWhenUpdateSettles(1)")
    // Claim lost is a distinct coded exit (4), never silent exit 1.
    expect(source).toContain('exitNativeHostFailure("ipc-claim"')
    expect(source).not.toContain(
      'process.stdin.on("end", () => {\n  if (ownedIpcPath) {\n'
      + "    try { rmSync(ownedIpcPath, { force: true }) } catch {}\n"
      + "  }\n  process.exit(0)")
  })

  test("second host exits without answering a self-update request", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-hunter-host-"))
    const configDir = join(root, "config")
    const dataDir = join(root, "data")
    await mkdir(configDir, { recursive: true, mode: 0o700 })
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    await writeFile(join(configDir, "existing-browser.token"),
      `${"a".repeat(64)}\n`, { mode: 0o600 })
    const hostPath = fileURLToPath(new URL(
      "../../bin/maxrouter-native-host.mjs", import.meta.url))
    const env = { ...process.env, MAXROUTER_CONFIG_DIR: configDir,
      MAXROUTER_BROWSER_DIR: dataDir }
    const spawnHost = () => spawn(process.execPath, [hostPath],
      { env, stdio: ["pipe", "pipe", "pipe"] })
    const first = spawnHost()
    try {
      // A popup-status reply proves the first host claimed the IPC
      // endpoint and is processing stdin.
      const firstReply = new Promise((resolve, reject) => {
        const decoder = new NativeMessageDecoder()
        const timer = setTimeout(
          () => reject(new Error("first host reply timeout")), 10000)
        first.stdout.on("data", (chunk) => {
          const messages = decoder.push(chunk)
          if (messages.length) {
            clearTimeout(timer)
            resolve(messages[0])
          }
        })
        first.on("exit", (code) => {
          clearTimeout(timer)
          reject(new Error(`first host exited ${code}`))
        })
      })
      first.stdin.write(encodeNativeMessage(
        { type: "popup-status", requestId: "popup-hunter-1" }))
      expect((await firstReply).type).toBe("popup-result")
      // The second host loses the claim: it must exit without
      // starting (or answering) the self-update request buffered
      // in its stdin pipe.
      const second = spawnHost()
      let secondStdout = Buffer.alloc(0)
      second.stdout.on("data", (chunk) => {
        secondStdout = Buffer.concat([secondStdout, chunk])
      })
      const secondExit = new Promise((resolve) =>
        second.on("exit", resolve))
      second.stdin.write(encodeNativeMessage({
        type: "self-update-apply", requestId: "upd-hunter-01" }))
      // Distinct claim-lost exit code (audit C), still no reply.
      expect(await secondExit).toBe(4)
      expect(secondStdout.length).toBe(0)
    } finally {
      first.stdin.end()
      await new Promise((resolve) => first.on("exit", resolve))
    }
  }, 20000)
})
