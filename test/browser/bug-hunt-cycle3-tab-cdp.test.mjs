// Bug hunt cycle 3, fixer lane A regressions:
// E2: a tab still loading/redirecting has no content script yet,
// so "no receiver" there is transient loading (wait, then retry),
// never BROWSER_TAB_RELOAD_REQUIRED; only a finished-loading
// on-site tab with no receiver is the orphaned-script case.
// E3: CDP attach requires DevToolsActivePort profile proof exact-
// matching the answering endpoint; a forged version reply from a
// process that won the reserved port is never attached to.
// Fixture evidence only: stub chrome / fake child, no live claim.
import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import vm from "node:vm"
import { launchIsolatedBrowser }
  from "../../src/browser/cdp-launch.mjs"
import {
  ExistingBrowserRuntime, validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const NO_RECEIVER = new Error(
  "Could not establish connection. Receiving end does not exist.")

function loadBackground({ tabs = [], onOp, onState } = {}) {
  const replies = []
  const opMessages = []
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
      query: async () => [...tabs],
      create: async ({ url }) => {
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
      sendMessage: async (_id, message) => {
        if (message.type === "maxrouter-state")
          return onState ? onState() : { state: "ready" }
        opMessages.push(message)
        return onOp(message)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  async function waitReply(requestId, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const reply = replies.find((entry) => entry.requestId === requestId)
      if (reply) return reply
      if (Date.now() >= deadline)
        throw new Error(`no reply for ${requestId}: ${JSON.stringify(replies)}`)
      await sleep(20)
    }
  }
  return { send: (message) => handler(message), waitReply,
    opMessages, tabs }
}

const chat = (requestId, timeoutMs = 10000) => ({ type: "chat-turn",
  requestId, siteId: "duckai", model: { label: "M", value: "m" },
  prompt: `prompt-${requestId}`, timeoutMs })

describe("E2 op no-receiver classification", () => {
  test("redirect after complete: waits for load, retries once, succeeds", async () => {
    let sends = 0
    const bg = loadBackground({ onOp: async () => {
      sends++
      if (sends === 1) {
        // Tab reported complete, then started an on-site redirect
        // before the op message landed: no receiver yet.
        const tab = bg.tabs[0]
        tab.status = "loading"
        tab.pendingUrl = "https://duck.ai/chat"
        setTimeout(() => {
          tab.status = "complete"
          tab.url = "https://duck.ai/chat"
          delete tab.pendingUrl
        }, 300)
        throw NO_RECEIVER
      }
      return { ok: true, text: "OK", dispatched: true }
    } })
    bg.send(chat("req-e2-redirect"))
    const reply = await bg.waitReply("req-e2-redirect")
    expect(reply.ok).toBe(true)
    expect(reply.text).toBe("OK")
    // First send provably reached no listener, so exactly one
    // real dispatch happened.
    expect(sends).toBe(2)
  })

  test("still loading at deadline: UI timeout, never reload-required", async () => {
    const bg = loadBackground({ onOp: async () => {
      const tab = bg.tabs[0]
      tab.status = "loading"
      tab.pendingUrl = "https://duck.ai/chat"
      throw NO_RECEIVER
    } })
    bg.send(chat("req-e2-loading", 1500))
    const reply = await bg.waitReply("req-e2-loading")
    expect(reply.ok).toBe(false)
    expect(reply.error).toBe("BROWSER_UI_TIMEOUT")
    expect(reply.errorStage).toBe("tab-message")
    expect(reply.dispatched).toBe(false)
  })

  test("finished-loading on-site no receiver stays orphan reload-required", async () => {
    let sends = 0
    const bg = loadBackground({ onOp: async () => {
      sends++
      throw NO_RECEIVER
    } })
    bg.send(chat("req-e2-orphan"))
    const reply = await bg.waitReply("req-e2-orphan")
    expect(reply.ok).toBe(false)
    expect(reply.error).toBe("BROWSER_TAB_RELOAD_REQUIRED")
    expect(reply.errorStage).toBe("content-script-orphaned")
    expect(reply.dispatched).toBe(false)
    expect(sends).toBe(1)
  })

  test("off-origin redirect is the login gate, not reload-required", async () => {
    const bg = loadBackground({ onOp: async () => {
      const tab = bg.tabs[0]
      tab.status = "loading"
      tab.pendingUrl = "https://accounts.google.com/signin"
      throw NO_RECEIVER
    } })
    bg.send(chat("req-e2-offsite"))
    const reply = await bg.waitReply("req-e2-offsite")
    expect(reply.ok).toBe(false)
    expect(reply.error).toBe("BROWSER_LOGIN_REQUIRED")
    expect(reply.errorStage).toBe("gate-login")
    expect(reply.authState).toBe("off-origin-redirect")
    expect(reply.dispatched).toBe(false)
  })
})

describe("E2 site-state no-receiver classification", () => {
  const siteTab = () => ({ id: 7, windowId: 1,
    url: "https://duck.ai/", status: "complete", active: true,
    lastAccessed: Date.now() })

  test("fresh snapshot loading reports loading, not reload-required", async () => {
    const tab = siteTab()
    const bg = loadBackground({ tabs: [tab], onState: () => {
      tab.status = "loading"
      tab.pendingUrl = "https://duck.ai/chat"
      throw NO_RECEIVER
    } })
    bg.send({ type: "site-state", requestId: "req-e2-state-load",
      siteId: "duckai" })
    const reply = await bg.waitReply("req-e2-state-load")
    expect(reply.ok).toBe(true)
    expect(reply.state).toBe("loading")
    expect(reply.guidance).not.toBe("reload-tab")
  })

  test("fresh snapshot complete reports reload-required", async () => {
    const tab = siteTab()
    tab.status = "loading"
    const bg = loadBackground({ tabs: [tab], onState: () => {
      // Load finished during the probe; still no receiver.
      tab.status = "complete"
      throw NO_RECEIVER
    } })
    bg.send({ type: "site-state", requestId: "req-e2-state-orphan",
      siteId: "duckai" })
    const reply = await bg.waitReply("req-e2-state-orphan")
    expect(reply.state).toBe("reload-required")
    expect(reply.guidance).toBe("reload-tab")
  })

  test("fresh snapshot off-origin redirect reports login-required", async () => {
    const tab = siteTab()
    const bg = loadBackground({ tabs: [tab], onState: () => {
      tab.status = "loading"
      tab.pendingUrl = "https://accounts.google.com/signin"
      throw NO_RECEIVER
    } })
    bg.send({ type: "site-state", requestId: "req-e2-state-offsite",
      siteId: "duckai" })
    const reply = await bg.waitReply("req-e2-state-offsite")
    expect(reply.state).toBe("login-required")
    expect(reply.authState).toBe("off-origin-redirect")
  })
})

describe("E2 host-side stage and next step", () => {
  test("loading verdict validates and names wait-then-retry", async () => {
    const validated = validateExistingBrowserResponse(
      { requestId: "r1", ok: false, error: "BROWSER_UI_TIMEOUT",
        dispatched: false, errorStage: "tab-message" }, "r1",
      "discover-models")
    expect(validated.errorStage).toBe("tab-message")

    const sender = async (command) => ({
      requestId: command.requestId, ok: false,
      error: "BROWSER_UI_TIMEOUT", dispatched: false,
      errorStage: "tab-message" })
    const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
    runtime.bugMonitor = () => {}
    const error = await runtime.chatTurn(runtime.profileId,
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      undefined, { conversationId: "conv-e2-loading" })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("tab-message")
    expect(error?.message).toContain("still loading or redirecting")
    expect(error?.message).toContain("wait for that tab to finish loading")
    expect(error?.innerStage).toBe("tab-message")
    expect(error?.dispatchAttempted).toBe(false)
    await runtime.dispose()
  })
})

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.kill = () => {
    child.exitCode = 0
    queueMicrotask(() => child.emit("exit", 0, null))
    return true
  }
  return child
}
function fakeBrowser(child) {
  return {
    contexts: () => [{ pages: () => [] }],
    newBrowserCDPSession: async () => ({
      send: async (method) => {
        if (method === "Browser.close")
          queueMicrotask(() => { child.exitCode = 0
            child.emit("exit", 0, null) })
      }
    })
  }
}
const versionFor = (port) => ({
  Browser: "Chrome/159.0.0.0",
  webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test-id`
})

describe("E3 CDP profile proof", () => {
  test("forged version reply with no profile proof is never attached", async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-e3-"))
    try {
      const children = []
      const ports = [49152, 49153, 49154]
      await expect(launchIsolatedBrowser({
        profileDir: dir, channel: "chrome", timeoutMs: 2_000,
        activePortProofTimeoutMs: 100,
        fileExists: async () => true,
        reservePortImpl: async () => ports.shift(),
        spawnImpl: () => {
          const child = fakeChild()
          children.push(child)
          return child
        },
        // A port-race winner forging a perfect version reply
        // while the spawned child stays alive.
        versionImpl: async (port) => versionFor(port),
        connectImpl: async () => { throw new Error("must not connect") }
      })).rejects.toThrow("no DevToolsActivePort profile proof")
      expect(children).toHaveLength(3)
      for (const child of children) expect(child.exitCode).toBe(0)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  test("absent proof heals on a fresh port once proof is exact", async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-e3-"))
    try {
      const children = []
      const ports = [49152, 49153]
      let versionCalls = 0
      const endpoints = []
      const context = await launchIsolatedBrowser({
        profileDir: dir, channel: "chrome", timeoutMs: 2_000,
        activePortProofTimeoutMs: 100,
        fileExists: async () => true,
        reservePortImpl: async () => ports.shift(),
        spawnImpl: () => {
          const child = fakeChild()
          children.push(child)
          return child
        },
        versionImpl: async (port) => {
          versionCalls++
          if (versionCalls === 2)
            await writeFile(join(dir, "DevToolsActivePort"),
              `${port}\n/devtools/browser/test-id\n`)
          return versionFor(port)
        },
        connectImpl: async (endpoint) => {
          endpoints.push(endpoint)
          return fakeBrowser(children[1])
        }
      })
      expect(children).toHaveLength(2)
      expect(children[0].exitCode).toBe(0)
      expect(endpoints).toEqual(["http://127.0.0.1:49153"])
      await context.close()
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  test("incomplete proof completing inside the grace attaches", async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-e3-"))
    try {
      const child = fakeChild()
      let spawns = 0
      const context = await launchIsolatedBrowser({
        profileDir: dir, channel: "chrome", timeoutMs: 2_000,
        activePortProofTimeoutMs: 1_000,
        fileExists: async () => true,
        reservePortImpl: async () => 49152,
        spawnImpl: () => { spawns++; return child },
        versionImpl: async (port) => {
          await writeFile(join(dir, "DevToolsActivePort"), `${port}\n`)
          setTimeout(() => {
            writeFile(join(dir, "DevToolsActivePort"),
              `${port}\n/devtools/browser/test-id\n`).catch(() => {})
          }, 120)
          return versionFor(port)
        },
        connectImpl: async () => fakeBrowser(child)
      })
      expect(spawns).toBe(1)
      await context.close()
      expect(child.exitCode).toBe(0)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})
