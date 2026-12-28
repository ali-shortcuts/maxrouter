// Bug-hunt cycle 30 regressions (Z29-5, Z29-6, Z29-7, Z29-8).
//
// Z29-6: the bridge response validator accepted incoherent
// shapes (empty catalogue success, stateless tab success, chat
// failure with no dispatch stamp). Success now requires its
// payload, failures carry no success payload, and a chat
// failure stamps dispatched true/false/null (unknown stays
// null, never invented false).
// Z29-7: open-site timeoutMs was a dead contract (background
// implemented the queued-open deadline, host exact-keys
// rejected it). It is accepted, bounded and honored end to end.
// Z29-5: native-host IPC error replies stripped the computed
// precision fields. Code/inner stage/field/auth/quota/dispatch
// stamp now survive, sanitized to closed enums, and the client
// preserves them into the thrown error.
// Z29-8: the popup 8s timeout misreported a connected bridge
// as not-connected. Timeout/host-error/not-connected are now
// exact distinct verdicts with cause/stage/next step.
// Synthetic fixtures only; no website traffic.
import { describe, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import {
  ExistingBrowserRuntime, EXISTING_BROWSER_PROFILE_ID,
  existingBrowserIpcErrorReply, existingBrowserIpcTimeoutMs,
  sendExistingBrowserCommand, validateExistingBrowserCommand,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import { bridgeResponseField }
  from "../../src/browser/extension-popup.mjs"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const fieldOf = (fn) => {
  try { fn() } catch (error) { return error.validationField }
  return null
}

describe("Z29-6 response validator is fail-closed coherent", () => {
  test("success requires its payload, non-empty where required", () => {
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, models: [] },
      "request-1", "discover-models"))).toBe("models")
    expect(validateExistingBrowserResponse(
      { requestId: "request-1", ok: true,
        models: [{ label: "M", value: "m" }] },
      "request-1", "discover-models").models).toHaveLength(1)
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, siteId: "arena" },
      "request-1", "site-state"))).toBe("state")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, state: "ready" },
      "request-1", "open-site"))).toBe("siteId")
    expect(validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, siteId: "arena",
        state: "ready", created: false, session: "browser-managed",
        guidance: "none", origin: "https://arena.ai",
        tabId: 1, windowId: 2 },
      "request-1", "site-state").state).toBe("ready")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true },
      "request-1", "ping"))).toBe("state")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, state: "loading" },
      "request-1", "ping"))).toBe("state")
    expect(validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, state: "ready" },
      "request-1", "ping").ok).toBe(true)
  })

  test("chat failure stamps dispatched true/false/null exactly", () => {
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: false,
        error: "BROWSER_UI_TIMEOUT" },
      "request-1", "chat-turn"))).toBe("dispatched")
    for (const dispatched of [true, false, null])
      expect(validateExistingBrowserResponse(
        { requestId: "request-1", ok: false,
          error: "BROWSER_UI_TIMEOUT", dispatched,
          errorStage: "op-deadline" },
        "request-1", "chat-turn").dispatched).toBe(dispatched)
    // Unknown is never a success stamp; discovery never null/true.
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, text: "hi",
        dispatched: null }, "request-1", "chat-turn")))
      .toBe("dispatched")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: false,
        error: "BROWSER_UI_TIMEOUT" },
      "request-1", "discover-models"))).toBe("dispatched")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: false,
        error: "BROWSER_UI_TIMEOUT", dispatched: null },
      "request-1", "discover-models"))).toBe("dispatched")
  })

  test("no borrowed fields, no success payload on failure", () => {
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, text: "hi",
        dispatched: true, state: "ready" },
      "request-1", "chat-turn"))).toBe("state")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true,
        models: [{ label: "M", value: "m" }], created: true },
      "request-1", "discover-models"))).toBe("created")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: false,
        error: "BROWSER_UI_TIMEOUT", dispatched: false,
        text: "partial" }, "request-1", "chat-turn"))).toBe("text")
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, state: "ready",
        siteId: "arena" }, "request-1", "ping"))).toBe("siteId")
    // Guidance must name the next step for its exact state.
    expect(fieldOf(() => validateExistingBrowserResponse(
      { requestId: "request-1", ok: true, siteId: "arena",
        state: "challenge", guidance: "none" },
      "request-1", "site-state"))).toBe("guidance")
    // The monitor field-namer agrees on the exact field.
    expect(bridgeResponseField(
      { requestId: "request-1", ok: true, models: [] },
      "discover-models")).toBe("models")
    expect(bridgeResponseField(
      { requestId: "request-1", ok: false,
        error: "BROWSER_UI_TIMEOUT" }, "chat-turn"))
      .toBe("dispatched")
    expect(bridgeResponseField(
      { requestId: "request-1", ok: true, siteId: "arena" },
      "site-state")).toBe("state")
  })

  test("runtime quarantines unknown-dispatch chat failure", async () => {
    let chats = 0
    const sender = async (command) => {
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true,
          models: [{ label: "Model X", value: "model-x" }] }
      if (command.type === "chat-turn") {
        chats++
        return { requestId: command.requestId, ok: false,
          error: "EXISTING_BROWSER_TIMEOUT", dispatched: null,
          errorStage: "op-deadline" }
      }
      return { requestId: command.requestId, ok: true,
        siteId: "duckai", state: "ready", created: false,
        session: "browser-managed", guidance: "none" }
    }
    const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
    runtime.bugMonitor = () => {}
    await runtime.models(EXISTING_BROWSER_PROFILE_ID)
    const body = { model: "Model X",
      messages: [{ role: "user", content: "first" }] }
    const error = await runtime.chatTurn(
      EXISTING_BROWSER_PROFILE_ID, body, undefined,
      { conversationId: "conv-cycle30" }).catch((e) => e)
    expect(error.message).toContain("EXISTING_BROWSER_TIMEOUT")
    expect(error.message).toContain("dispatch state is unknown")
    expect(error.innerStage).toBe("op-deadline")
    expect(error.dispatchAttempted).toBe(true)
    expect(error.notDispatched).toBeUndefined()
    // Identical retry is quarantined, never redispatched.
    await expect(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
      body, undefined, { conversationId: "conv-cycle30" }))
      .rejects.toThrow(/quarantined/)
    expect(chats).toBe(1)
    await runtime.dispose()
  })
})

describe("Z29-7 open-site timeoutMs honored end to end", () => {
  test("host accepts bounded, refuses out-of-bound and site-state", () => {
    const command = validateExistingBrowserCommand(
      { type: "open-site", requestId: "request-1",
        siteId: "arena", timeoutMs: 5000 })
    expect(command.timeoutMs).toBe(5000)
    // IPC wait derives from the named deadline plus margin.
    expect(existingBrowserIpcTimeoutMs(command)).toBe(10000)
    expect(existingBrowserIpcTimeoutMs(
      validateExistingBrowserCommand({ type: "open-site",
        requestId: "request-1", siteId: "arena" }))).toBe(15000)
    for (const timeoutMs of [999, 600001, 1500.5, "5000", null])
      expect(() => validateExistingBrowserCommand(
        { type: "open-site", requestId: "request-1",
          siteId: "arena", timeoutMs })).toThrow()
    // site-state has no worker deadline: still refused, no
    // second dead contract.
    expect(() => validateExistingBrowserCommand(
      { type: "site-state", requestId: "request-1",
        siteId: "arena", timeoutMs: 5000 })).toThrow()
  })
})

describe("Z29-5 IPC error replies preserve precision fields", () => {
  test("timeout/response-invalid/unsupported keep stage+field+stamp", () => {
    const timeout = existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "chat-turn",
      code: "EXISTING_BROWSER_TIMEOUT", forwarded: true })
    expect(timeout).toMatchObject({ requestId: "request-1",
      ok: false, error: "EXISTING_BROWSER_TIMEOUT",
      errorStage: "op-deadline", dispatched: null })
    // The reply validates as that command's coherent failure.
    expect(validateExistingBrowserResponse(
      timeout, "request-1", "chat-turn").dispatched).toBeNull()

    const invalid = existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "chat-turn",
      code: "EXISTING_BROWSER_RESPONSE_INVALID",
      error: Object.assign(new Error("secret prompt text"),
        { field: "models" }), forwarded: true })
    expect(invalid).toMatchObject({ errorStage: "reply-shape",
      field: "models", dispatched: null })
    expect(JSON.stringify(invalid)).not.toContain("secret")

    const unsupported = existingBrowserIpcErrorReply({
      commandType: "chat-turn",
      code: "EXISTING_BROWSER_SITE_UNSUPPORTED",
      error: { innerStage: "g4f-unsupported-chat", siteId: "g4f",
        authState: "bogus", field: "not-a-field" } })
    expect(unsupported).toMatchObject({ requestId: "invalid",
      errorStage: "g4f-unsupported-chat", siteId: "g4f",
      dispatched: false })
    expect(unsupported.field).toBeUndefined()
    expect(unsupported.authState).toBeUndefined()

    const duplicate = existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "discover-models",
      code: "EXISTING_BROWSER_COMMAND_INVALID",
      error: { field: "requestId" } })
    expect(duplicate).toMatchObject({ errorStage: "request-shape",
      field: "requestId", dispatched: false })
    // Tab replies carry no dispatched field.
    expect(existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "open-site",
      code: "EXISTING_BROWSER_TIMEOUT", forwarded: true })
      .dispatched).toBeUndefined()
  })

  test("client preserves envelope precision into thrown error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mr-cycle30-"))
    const token = "a".repeat(64)
    await writeFile(join(dir, "existing-browser.token"),
      `${token}\n`, { mode: 0o600 })
    const server = createServer((socket) => {
      socket.setEncoding("utf8")
      let text = ""
      socket.on("data", (chunk) => {
        text += chunk
        const lines = text.split("\n").filter(Boolean)
        if (lines.length === 1) {
          const hello = JSON.parse(lines[0])
          socket.write(`${JSON.stringify({ proof: createHmac(
            "sha256", token).update(`server:${hello.nonce}`)
            .digest("hex") })}\n`)
        } else if (lines.length === 2) {
          socket.end(`${JSON.stringify(
            existingBrowserIpcErrorReply({
              commandType: "chat-turn",
              code: "EXISTING_BROWSER_SITE_UNSUPPORTED",
              error: { innerStage: "g4f-unsupported-chat",
                siteId: "g4f" } }))}\n`)
        }
      })
    })
    const ipcPath = join(dir, "bridge.sock")
    await new Promise((resolve) => server.listen(ipcPath, resolve))
    try {
      const error = await sendExistingBrowserCommand(
        { type: "chat-turn", requestId: "request-1", siteId: "duckai",
          model: { label: "M", value: "m" }, prompt: "hi",
          timeoutMs: 5000 },
        { paths: { tokenFile: join(dir, "existing-browser.token"),
            ipcPath } }).catch((e) => e)
      expect(error.message)
        .toContain("EXISTING_BROWSER_SITE_UNSUPPORTED")
      expect(error.innerStage).toBe("g4f-unsupported-chat")
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// Background worker harness with manual timers so the popup 8s
// deadline can fire deterministically.
function loadBackground(popupMode) {
  const replies = []
  const timers = new Map()
  let timerSeq = 0
  let handler = null
  let disconnectHandler = null
  const popupHandlers = []
  const port = {
    onDisconnect: { addListener(fn) { disconnectHandler = fn } },
    onMessage: { addListener(fn) { handler = fn } },
    postMessage(value) {
      replies.push(value)
      if (value?.type !== "popup-status"
        && value?.type !== "popup-export") return
      if (popupMode === "busy")
        queueMicrotask(() => handler({ type: "popup-result",
          requestId: value.requestId, ok: false,
          error: "EXISTING_BROWSER_POPUP_BUSY",
          errorStage: "op-in-flight" }))
      else if (popupMode === "schema")
        queueMicrotask(() => handler({ type: "popup-result",
          requestId: value.requestId, ok: true,
          payload: { schema: "wrong" } }))
      else if (popupMode === "disconnect")
        queueMicrotask(() => disconnectHandler())
      // "silent": host never answers; the 8s timer decides.
    }
  }
  const chrome = {
    runtime: {
      id: "test-extension-id",
      connectNative: () => port,
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) =>
        `chrome-extension://test-extension-id/${path}`,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { popupHandlers.push(fn) } }
    },
    tabs: {
      query: async () => [],
      create: async ({ url }) => ({ id: 1, windowId: 1, url,
        title: "Site", status: "complete", active: true }),
      update: async () => {},
      get: async () => { throw new Error("No tab") },
      sendMessage: async () => ({ state: "ready" })
    },
    windows: { getLastFocused: async () => ({ id: 1 }),
      update: async () => {} },
    action: { setBadgeText: async () => {},
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {} }
  }
  const fakeSetTimeout = (fn, delay) => {
    const id = ++timerSeq
    timers.set(id, { fn, delay })
    return { id, unref() {} }
  }
  const fakeClearTimeout = (timer) => {
    if (timer && typeof timer === "object") timers.delete(timer.id)
    else timers.delete(timer)
  }
  vm.runInNewContext(backgroundJs, { chrome, console,
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout })
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  async function popupStatus() {
    const result = new Promise((resolve) => {
      for (const fn of popupHandlers) {
        const keep = fn({ type: "maxrouter-popup-status" },
          { id: "test-extension-id",
            url: "chrome-extension://test-extension-id/popup.html" },
          resolve)
        if (keep) return
      }
      resolve(null)
    })
    await flush()
    // Fire the popup 8s deadline if it is still pending.
    for (const [id, timer] of [...timers]) {
      if (timer.delay === 8000) { timers.delete(id); timer.fn() }
    }
    await flush()
    return result
  }
  return { popupStatus, replies,
    send: (message) => handler(message), flush }
}

describe("Z29-8 popup bridge verdicts are exact", () => {
  test("8s timeout on open port is connected reply-timeout", async () => {
    const status = await loadBackground("silent").popupStatus()
    expect(status.bridge.connected).toBe(true)
    expect(status.bridge.state).toBe("reply-timeout")
    expect(status.bridge.error)
      .toBe("EXISTING_BROWSER_POPUP_TIMEOUT")
    expect(status.bridge.errorStage).toBe("op-deadline")
    expect(status.bridge.cause).toBe("bridge-reply-timeout")
    expect(status.bridge.nextAction)
      .toBe("refresh-popup-then-restart-browser")
  })

  test("host-answered busy is connected host-error", async () => {
    const status = await loadBackground("busy").popupStatus()
    expect(status.bridge.connected).toBe(true)
    expect(status.bridge.state).toBe("host-error")
    expect(status.bridge.error).toBe("EXISTING_BROWSER_POPUP_BUSY")
    expect(status.bridge.errorStage).toBe("op-in-flight")
  })

  test("schema mismatch is connected response-invalid", async () => {
    const status = await loadBackground("schema").popupStatus()
    expect(status.bridge.connected).toBe(true)
    expect(status.bridge.state).toBe("response-invalid")
    expect(status.bridge.error)
      .toBe("EXISTING_BROWSER_RESPONSE_INVALID")
    expect(status.bridge.errorStage).toBe("reply-shape")
  })

  test("disconnect is the not-connected verdict", async () => {
    const status = await loadBackground("disconnect").popupStatus()
    expect(status.bridge.connected).toBe(false)
    expect(status.bridge.state).toBe("not-connected")
    expect(status.bridge.error)
      .toBe("EXISTING_BROWSER_NOT_CONNECTED")
    expect(status.bridge.errorStage).toBe("runtime-disposed")
    expect(status.bridge.cause).toBe("host-disconnected")
  })

  test("background honors open-site timeoutMs, refuses bad", async () => {
    const bg = loadBackground("silent")
    bg.send({ type: "open-site", requestId: "req-open-bad",
      siteId: "arena", timeoutMs: 5 })
    await bg.flush()
    const refused = bg.replies.find(
      (entry) => entry.requestId === "req-open-bad")
    expect(refused.ok).toBe(false)
    expect(refused.error).toBe("BROWSER_REQUEST_INVALID")
    expect(refused.field).toBe("timeoutMs")
    bg.send({ type: "open-site", requestId: "req-open-ok",
      siteId: "arena", timeoutMs: 5000 })
    for (let i = 0; i < 10; i++) await bg.flush()
    const opened = bg.replies.find(
      (entry) => entry.requestId === "req-open-ok")
    expect(opened.ok).toBe(true)
    expect(opened.state).toBe("ready")
    expect(validateExistingBrowserResponse(
      opened, "req-open-ok", "open-site").ok).toBe(true)
  })
})
