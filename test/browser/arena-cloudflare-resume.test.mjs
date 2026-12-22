// Arena Cloudflare resume: existing signed-in tab primary, human
// verifies once in the same tab, plugin waits (read-only state
// polls only) and resumes discovery/chat automatically. Fixture
// sender evidence only; no live site claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { ExistingBrowserRuntime } from "../../src/browser/existing-browser.mjs"

const MODELS = [{ label: "gemini-3.8-flash-high", value: "gemini-3.8-flash-high" },
  { label: "Max Router", value: "Max Router" }]

function runtimeWith(handler, options = {}) {
  const commands = []
  const sender = async (command) => {
    commands.push(command.type)
    return handler(command, commands)
  }
  const runtime = new ExistingBrowserRuntime("arena",
    { captchaWaitMs: 2_000, ...options }, sender)
  const records = []
  runtime.bugMonitor = (event) => { records.push(event) }
  return { runtime, commands, records }
}
const ok = (command, extra) => ({ requestId: command.requestId,
  ok: true, siteId: "arena", ...extra })

describe("arena cloudflare resume (existing tab)", () => {
  test("authorize waits challenge->login->ready in same tab, then discovers", async () => {
    const states = ["login-required", "ready"]
    const { runtime, commands, records } = runtimeWith((command) => {
      if (command.type === "open-site")
        return ok(command, { state: "challenge", created: false,
          guidance: "manual-verification", session: "browser-managed" })
      if (command.type === "site-state")
        return ok(command, { state: states.shift() ?? "ready",
          created: false, session: "browser-managed" })
      if (command.type === "discover-models")
        return ok(command, { models: MODELS })
      throw new Error(`unexpected ${command.type}`)
    })
    const auth = await runtime.authorize("browser")
    expect(auth.method).toBe("auto")
    expect(commands).toEqual(["open-site", "site-state", "site-state",
      "discover-models"])
    const stages = records.map((r) => r.stage)
    expect(stages).toContain("verification-seen")
    expect(stages).toContain("verification-cleared")
    expect(records.every((r) => (r.counts?.dispatchCount ?? 0) === 0))
      .toBe(true)
  })

  test("discovery gate stop waits and resumes discovery once", async () => {
    let discovers = 0
    const { runtime, commands } = runtimeWith((command) => {
      if (command.type === "discover-models") {
        discovers++
        return discovers === 1
          ? { requestId: command.requestId, ok: false,
              error: "BROWSER_CAPTCHA_REQUIRED", dispatched: false }
          : ok(command, { models: MODELS })
      }
      if (command.type === "site-state")
        return ok(command, { state: "ready", created: false,
          session: "browser-managed" })
      throw new Error(`unexpected ${command.type}`)
    })
    const models = await runtime.models(runtime.profileId, undefined,
      { forceRefresh: true })
    expect(models.size).toBe(2)
    expect(commands).toEqual(["discover-models", "site-state",
      "discover-models"])
  })

  test("chat proven not-dispatched gate resumes same turn exactly once", async () => {
    let chats = 0
    const { runtime, commands } = runtimeWith((command) => {
      if (command.type === "discover-models")
        return ok(command, { models: MODELS })
      if (command.type === "site-state")
        return ok(command, { state: "ready", created: false,
          session: "browser-managed" })
      if (command.type === "chat-turn") {
        chats++
        return chats === 1
          ? { requestId: command.requestId, ok: false,
              error: "BROWSER_CAPTCHA_REQUIRED", dispatched: false }
          : ok(command, { text: "ARENA-RESUMED", dispatched: true })
      }
      throw new Error(`unexpected ${command.type}`)
    })
    const body = { model: "gemini-3.8-flash-high",
      messages: [{ role: "user", content: "hi" }] }
    const result = await runtime.chatTurn(runtime.profileId, body,
      undefined, { conversationId: "conv-resume-1" })
    expect(result.text).toBe("ARENA-RESUMED")
    expect(chats).toBe(2)
    expect(commands.filter((c) => c === "chat-turn")).toHaveLength(2)
  })

  test("uncertain chat is never resent after a gate", async () => {
    let chats = 0
    const { runtime } = runtimeWith((command) => {
      if (command.type === "discover-models")
        return ok(command, { models: MODELS })
      if (command.type === "chat-turn") {
        chats++
        return { requestId: command.requestId, ok: false,
          error: "BROWSER_CAPTCHA_REQUIRED", dispatched: true }
      }
      throw new Error(`unexpected ${command.type}`)
    })
    const body = { model: "gemini-3.8-flash-high",
      messages: [{ role: "user", content: "hi" }] }
    await expect(runtime.chatTurn(runtime.profileId, body, undefined,
      { conversationId: "conv-resume-2" }))
      .rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
    expect(chats).toBe(1)
  })

  test("wait timeout reports exact gate, zero dispatch, resumable", async () => {
    const { runtime, commands } = runtimeWith((command) => {
      if (command.type === "open-site")
        return ok(command, { state: "challenge", created: false,
          guidance: "manual-verification", session: "browser-managed" })
      if (command.type === "site-state")
        return ok(command, { state: "challenge", created: false,
          guidance: "manual-verification", session: "browser-managed" })
      throw new Error(`unexpected ${command.type}`)
    }, { captchaWaitMs: 1_000 })
    const error = await runtime.authorize("browser").catch((e) => e)
    expect(error.message).toContain("BROWSER_CAPTCHA_REQUIRED")
    expect(error.dispatchAttempted).toBe(false)
    expect(error.challengeWaiting).toBe(true)
    expect(error.resumable).toBe(true)
    expect(commands).not.toContain("discover-models")
    expect(commands).not.toContain("chat-turn")
  })
})

describe("extension background challenge title", () => {
  test("Just a moment title is challenge without poking content script", async () => {
    const backgroundJs = await readFile(
      new URL("../../extension/background.js", import.meta.url), "utf8")
    const replies = []
    let handler = null
    let poked = 0
    const tab = { id: 1, windowId: 1, url: "https://arena.ai/",
      title: "Just a moment...", status: "complete", active: true,
      lastAccessed: Date.now() }
    const port = { onDisconnect: { addListener() {} },
      onMessage: { addListener(fn) { handler = fn } },
      postMessage: (v) => replies.push(v) }
    const chrome = {
      runtime: { connectNative: () => port,
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} } },
      tabs: { query: async () => [tab], create: async () => tab,
        update: async () => {}, get: async () => tab,
        sendMessage: async () => { poked++; return { state: "ready" } } },
      windows: { getLastFocused: async () => ({ id: 1 }),
        update: async () => {} }
    }
    vm.runInNewContext(backgroundJs,
      { chrome, console, setTimeout, clearTimeout })
    handler({ type: "site-state", requestId: "r1", siteId: "arena" })
    await new Promise((r) => setTimeout(r, 50))
    expect(replies[0].state).toBe("challenge")
    expect(replies[0].guidance).toBe("manual-verification")
    expect(poked).toBe(0)
  })
})
