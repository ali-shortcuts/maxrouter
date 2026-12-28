// Bug hunt cycle 42 regression (native host + monitor + popup +
// extension queue, H41-1/H41-2/H41-3):
// H41-1 the native host recorded bridge failures with
// `dispatched: reply.dispatched ?? false`, laundering unknown
// dispatch (null after forwarding, or absent) into proven
// "nothing dispatched" in the monitor/popup. Unknown now stays
// null end to end; only proven false claims nothing dispatched.
// H41-2 a duplicate requestId of an in-flight chat at the native
// host replied dispatched:false (fix-the-request), inviting a
// resend over the original. It now fails dispatch-unknown at
// op-in-flight (wait for the original / check the tab).
// H41-3 cancelled/expired queued ops in the extension background
// held per-site queue depth until every predecessor settled, so
// the next host generation was capacity-bricked behind dead work.
// Queued death frees depth immediately; capacity refusals name
// the exact live depth and bound. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { createConnection } from "node:net"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import {
  existingBrowserCommandMac, existingBrowserIpcErrorReply,
  existingBrowserIpcPath, existingBrowserPaths,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import { bridgeBugParticle }
  from "../../src/browser/extension-popup.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const popupJs = await readFile(
  new URL("../../extension/popup.js", import.meta.url), "utf8")
const hostJs = await readFile(
  new URL("../../bin/maxrouter-native-host.mjs", import.meta.url),
  "utf8")
const flush = async () => {
  for (let i = 0; i < 12; i++)
    await new Promise((resolve) => setImmediate(resolve))
}

describe("H41-1 unknown dispatch stays unknown", () => {
  test("host never launders null/absent into false", () => {
    expect(hostJs).not.toContain("reply.dispatched ?? false")
    expect(hostJs).toContain("dispatched: reply.dispatched ?? null")
  })

  test("bridge particle: null is uncertain, false is proven", () => {
    const unknown = sanitizeBugEvent(bridgeBugParticle({
      commandType: "chat-turn", siteId: "duckai",
      code: "EXISTING_BROWSER_RESPONSE_INVALID", field: "text",
      durationMs: 5, dispatched: null, innerStage: "reply-shape" }))
    expect(unknown.stage).toBe("bridge-chat-turn")
    expect(unknown.retry.dispatched).toBeNull()
    expect(unknown.detail.cause).toBe("uncertain-dispatch")
    expect(unknown.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    expect(unknown.detail.innerStage).toBe("reply-shape")

    const proven = sanitizeBugEvent(bridgeBugParticle({
      commandType: "chat-turn", siteId: "duckai",
      code: "EXISTING_BROWSER_RESPONSE_INVALID", field: "text",
      durationMs: 5, dispatched: false, innerStage: "reply-shape" }))
    expect(proven.retry.dispatched).toBe(false)
    expect(proven.detail.cause).toBe("response-invalid")
    expect(proven.detail.nextAction).toBe("reload-extension-and-retry")

    // Oversize after forwarding, staged bridge-chat-turn: same
    // uncertain verdict, never fix-the-request resend guidance.
    const oversize = sanitizeBugEvent(bridgeBugParticle({
      commandType: "chat-turn", siteId: "duckai",
      code: "EXISTING_BROWSER_MESSAGE_TOO_LARGE",
      durationMs: 5, dispatched: null, innerStage: "answer-size" }))
    expect(oversize.detail.cause).toBe("uncertain-dispatch")
    expect(oversize.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })

  test("popup wording: null is unknown, only false is nothing", () => {
    const context = { console }
    vm.runInNewContext(popupJs, context)
    const unknown = context.MaxRouterPopup.lastErrorText({
      errorCode: "EXISTING_BROWSER_TIMEOUT", site: "duckai",
      stage: "bridge-chat-turn", dispatched: null })
    expect(unknown).toContain("dispatch state unknown")
    expect(unknown).toContain("do not resend")
    expect(unknown).not.toContain("nothing was dispatched")
    const proven = context.MaxRouterPopup.lastErrorText({
      errorCode: "BROWSER_SESSION_CAPACITY", site: "duckai",
      stage: "bridge-chat-turn", dispatched: false,
      queueDepth: 32, queueCap: 32 })
    expect(proven).toContain("queue depth 32/32")
    expect(proven).toContain("nothing was dispatched")
  })

  test("IPC reply keeps three-state stamp for duplicate shape", () => {
    const duplicate = existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "chat-turn",
      code: "BROWSER_TURN_UNCERTAIN",
      error: Object.assign(new Error("BROWSER_TURN_UNCERTAIN"), {
        field: "requestId", innerStage: "op-in-flight",
        dispatched: null }) })
    expect(duplicate).toMatchObject({ ok: false,
      error: "BROWSER_TURN_UNCERTAIN", errorStage: "op-in-flight",
      field: "requestId", dispatched: null })
    expect(validateExistingBrowserResponse(
      duplicate, "request-1", "chat-turn").dispatched).toBeNull()
  })
})

const TOKEN = "a".repeat(64)
const NONCE = "b".repeat(64)

async function startHost() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle42-"))
  const configDir = join(root, "config")
  const dataDir = join(root, "data")
  await mkdir(configDir, { recursive: true, mode: 0o700 })
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  await writeFile(join(configDir, "existing-browser.token"),
    `${TOKEN}\n`, { mode: 0o600 })
  const env = { ...process.env, MAXROUTER_CONFIG_DIR: configDir,
    MAXROUTER_BROWSER_DIR: dataDir }
  const hostPath = fileURLToPath(new URL(
    "../../bin/maxrouter-native-host.mjs", import.meta.url))
  const host = spawn(process.execPath, [hostPath],
    { env, stdio: ["pipe", "pipe", "pipe"] })
  const paths = existingBrowserPaths({ env })
  const ipcPath = existingBrowserIpcPath(paths, TOKEN)
  const deadline = Date.now() + 10_000
  for (;;) {
    const status = await readFile(
      join(configDir, "native-host-status.json"), "utf8")
      .then((text) => JSON.parse(text)).catch(() => null)
    if (status?.state === "serving") break
    if (Date.now() > deadline) throw new Error("host never served")
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return { root, host, ipcPath }
}

function connect(ipcPath) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(ipcPath)
    socket.setEncoding("utf8")
    socket.once("connect", () => resolve(socket))
    socket.once("error", reject)
  })
}

function readLine(socket, timeoutMs = 5_000) {
  return new Promise((resolve) => {
    let text = ""
    const timer = setTimeout(() => finish(null), timeoutMs)
    const finish = (value) => {
      clearTimeout(timer)
      socket.off("data", onData)
      socket.off("close", onClose)
      resolve(value)
    }
    const onData = (chunk) => {
      text += chunk
      const newline = text.indexOf("\n")
      if (newline !== -1) {
        try { finish(JSON.parse(text.slice(0, newline))) }
        catch { finish(null) }
      }
    }
    const onClose = () => finish(null)
    socket.on("data", onData)
    socket.on("close", onClose)
  })
}

async function sendCommand(ipcPath, command) {
  const socket = await connect(ipcPath)
  socket.write(`${JSON.stringify(
    { hello: "maxrouter-existing-browser", nonce: NONCE })}\n`)
  const proof = await readLine(socket)
  expect(proof?.proof).toMatch(/^[0-9a-f]{64}$/)
  socket.write(`${JSON.stringify({ command,
    mac: existingBrowserCommandMac(TOKEN, NONCE, command) })}\n`)
  return socket
}

async function monitorText(root) {
  let text = ""
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })
      .catch(() => [])) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.endsWith(".jsonl"))
        text += await readFile(path, "utf8").catch(() => "")
    }
  }
  await walk(root)
  return text
}

describe("H41-2 duplicate in-flight chat at the native host", () => {
  test("duplicate fails dispatch-unknown, monitor records null",
    async () => {
      const { root, host, ipcPath } = await startHost()
      const sockets = []
      try {
        const command = { type: "chat-turn", requestId: "req-duplicate",
          siteId: "duckai", model: { label: "M", value: "M" },
          prompt: "hello", timeoutMs: 60000 }
        // Original forwarded to the extension (no reply sent).
        sockets.push(await sendCommand(ipcPath, command))
        await new Promise((resolve) => setTimeout(resolve, 100))
        // Duplicate of the in-flight chat: never dispatched:false.
        const duplicateSocket = await sendCommand(ipcPath, command)
        sockets.push(duplicateSocket)
        const duplicate = await readLine(duplicateSocket)
        expect(duplicate).toMatchObject({ requestId: "req-duplicate",
          ok: false, error: "BROWSER_TURN_UNCERTAIN",
          errorStage: "op-in-flight", field: "requestId",
          dispatched: null })
        expect(validateExistingBrowserResponse(
          duplicate, "req-duplicate", "chat-turn").dispatched).toBeNull()
        // The bridge particle records unknown, not false, with
        // the uncertain cause and do-not-resend next step.
        let recorded = ""
        for (let i = 0; i < 40; i++) {
          recorded = await monitorText(root)
          if (recorded.includes("BROWSER_TURN_UNCERTAIN")) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        const line = recorded.split("\n")
          .find((entry) => entry.includes("BROWSER_TURN_UNCERTAIN"))
        expect(line).toBeTruthy()
        const event = JSON.parse(line)
        expect(event.retry.dispatched).toBeNull()
        expect(event.detail.cause).toBe("uncertain-dispatch")
        expect(event.detail.nextAction)
          .toBe("do-not-resend-check-site-tab")
        expect(event.detail.innerStage).toBe("op-in-flight")
      } finally {
        for (const socket of sockets) socket.destroy()
        host.stdin.end()
        await new Promise((resolve) => host.on("exit", resolve))
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)
})

// Background worker harness (mirrors cycle 34a): fake chrome,
// manual timers, hanging tab ops.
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
    disconnect() { ports.at(-1).disconnectHandler() },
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
const chat = (requestId, prompt, timeoutMs = 600000) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "M" }, prompt, timeoutMs })

describe("H41-3 dead queued ops free per-site depth", () => {
  test("capacity names exact depth/bound and validates", async () => {
    const bg = loadBackground()
    await flush()
    bg.control.hangOps = true
    for (let i = 0; i < 32; i++)
      bg.hostSend(chat(`req-${i}`, `prompt ${i}`))
    await flush()
    bg.hostSend(chat("req-over", "overflow prompt"))
    await flush()
    const refused = bg.replyFor("req-over")
    expect(refused).toMatchObject({ ok: false,
      error: "BROWSER_SESSION_CAPACITY", dispatched: false,
      errorStage: "queue-capacity", queueDepth: 32, queueCap: 32 })
    expect(validateExistingBrowserResponse(refused, "req-over",
      "chat-turn").queueDepth).toBe(32)
    // Queue counts ride only on the capacity failure they name.
    expect(() => validateExistingBrowserResponse(
      { ...refused, error: "BROWSER_UI_TIMEOUT" },
      "req-over", "chat-turn")).toThrow()
    expect(() => validateExistingBrowserResponse(
      { requestId: "req-x", ok: true, text: "OK",
        dispatched: true, queueDepth: 1, queueCap: 32 },
      "req-x", "chat-turn")).toThrow()
  })

  test("host death: cancelled queued work frees depth for the "
    + "next generation, FIFO of live work holds", async () => {
    const bg = loadBackground()
    await flush()
    bg.control.hangOps = true
    for (let i = 0; i < 32; i++)
      bg.hostSend(chat(`old-${i}`, `old prompt ${i}`))
    await flush()
    expect(bg.opMessages).toHaveLength(1)
    // Host dies: the started head holds its slot (dispatch may
    // be running), the 31 queued ops free depth at once.
    bg.disconnect()
    await flush()
    bg.fireTimer(1000)
    await flush()
    // 31 new ops are admitted behind the live head; the 32nd
    // new op hits the exact bound again.
    for (let i = 0; i < 31; i++)
      bg.hostSend(chat(`new-${i}`, `new prompt ${i}`))
    await flush()
    for (let i = 0; i < 31; i++)
      expect(bg.replyFor(`new-${i}`)).toBeUndefined()
    bg.hostSend(chat("new-over", "overflow prompt"))
    await flush()
    expect(bg.replyFor("new-over")).toMatchObject({ ok: false,
      error: "BROWSER_SESSION_CAPACITY", dispatched: false,
      errorStage: "queue-capacity", queueDepth: 32, queueCap: 32 })
    // Head settles; dead queued ops skip, live new ops run FIFO.
    bg.control.hangOps = false
    for (let i = 0; i < 40 && bg.hangingOps.length; i++) {
      bg.hangingOps.shift()({ ok: true, text: "OK",
        dispatched: true })
      await flush()
    }
    expect(bg.opMessages.map((message) => message.prompt))
      .toEqual(["old prompt 0",
        ...Array.from({ length: 31 },
          (_, i) => `new prompt ${i}`)])
    for (let i = 0; i < 31; i++)
      expect(bg.replyFor(`new-${i}`)).toMatchObject({ ok: true })
  })

  test("queue-deadline expiry frees depth immediately", async () => {
    const bg = loadBackground()
    await flush()
    bg.control.hangOps = true
    bg.hostSend(chat("req-head", "head prompt"))
    await flush()
    for (let i = 0; i < 31; i++)
      bg.hostSend(chat(`exp-${i}`, `expiring prompt ${i}`, 1000))
    await flush()
    bg.hostSend(chat("req-over", "overflow prompt"))
    await flush()
    expect(bg.replyFor("req-over")).toMatchObject({
      error: "BROWSER_SESSION_CAPACITY", queueDepth: 32 })
    // Every queued op expires while waiting (1000 - 250 margin).
    bg.nowRef.value += 750
    for (let i = 0; i < 31; i++) bg.fireTimer(750)
    await flush()
    for (let i = 0; i < 31; i++)
      expect(bg.replyFor(`exp-${i}`)).toMatchObject({ ok: false,
        error: "BROWSER_UI_TIMEOUT", dispatched: false,
        errorStage: "queue-deadline" })
    // Depth freed: 31 fresh ops admitted behind the live head.
    for (let i = 0; i < 31; i++)
      bg.hostSend(chat(`fresh-${i}`, `fresh prompt ${i}`))
    await flush()
    for (let i = 0; i < 31; i++)
      expect(bg.replyFor(`fresh-${i}`)).toBeUndefined()
    bg.hostSend(chat("fresh-over", "overflow prompt"))
    await flush()
    expect(bg.replyFor("fresh-over")).toMatchObject({
      error: "BROWSER_SESSION_CAPACITY", queueDepth: 32,
      queueCap: 32 })
    expect(bg.opMessages).toHaveLength(1)
  })
})
