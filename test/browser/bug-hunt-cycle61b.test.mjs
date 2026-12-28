// Cycle 61 fixer B regressions (existing-browser + native host):
// H60-1 a bridge refusal that PROVES nothing was dispatched (busy
// bridge / failed auth envelope before the command ever went on the
// wire, socket failure before send) lost its not-dispatched stamp,
// so chatTurn read it as dispatch-unknown and falsely quarantined
// the identical retry as uncertain. Unknown dispatch after a chat
// command went on the wire must stay unknown / do-not-resend; only
// proven not-dispatched may carry that stamp.
// H60-2 a foreign closeConversation tombstoned the owner's first
// turn while it was still in flight (or queued): no established /
// pool / uncertain record names the owner yet, so the owner lookup
// returned null and the foreign close proceeded.
// Fixture evidence only: no real site, sign-in, or live claim.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { createHmac } from "node:crypto"
import { createConnection, createServer } from "node:net"
import { mkdir, mkdtemp, readFile, rm, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  EXISTING_BROWSER_PROFILE_ID, ExistingBrowserRuntime,
  existingBrowserIpcErrorReply, existingBrowserIpcPath,
  existingBrowserPaths, sendExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"

const profile = EXISTING_BROWSER_PROFILE_ID
const TOKEN = "a".repeat(64)
const chatCommand = (requestId = "request-1") => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "m" }, prompt: "hi", timeoutMs: 5000 })

// Fake bridge: `onHello(socket, hello)` decides the first reply;
// `onCommand(socket, command)` the post-proof reply. Counts lines.
async function fakeBridge({ onHello, onCommand }) {
  const dir = await mkdtemp(join(tmpdir(), "mr-cycle61b-"))
  const tokenFile = join(dir, "existing-browser.token")
  await writeFile(tokenFile, `${TOKEN}\n`, { mode: 0o600 })
  const seen = { hellos: 0, commands: [] }
  const server = createServer((socket) => {
    socket.setEncoding("utf8")
    let text = ""
    socket.on("error", () => {})
    socket.on("data", (chunk) => {
      text += chunk
      let newline
      while ((newline = text.indexOf("\n")) !== -1) {
        const line = text.slice(0, newline)
        text = text.slice(newline + 1)
        if (!line) continue
        const message = JSON.parse(line)
        if (message.hello) {
          seen.hellos++
          onHello(socket, message, seen)
        } else if (message.command) {
          seen.commands.push(message.command)
          onCommand?.(socket, message.command, seen)
        }
      }
    })
  })
  const ipcPath = join(dir, "bridge.sock")
  await new Promise((resolve) => server.listen(ipcPath, resolve))
  return { dir, server, seen,
    paths: { tokenFile, ipcPath },
    close: async () => {
      server.close()
      await rm(dir, { recursive: true, force: true })
    } }
}
const prove = (socket, hello) => socket.write(`${JSON.stringify({
  proof: createHmac("sha256", TOKEN)
    .update(`server:${hello.nonce}`).digest("hex") })}\n`)
const refusePreProof = (envelope) => (socket) =>
  socket.end(`${JSON.stringify(envelope)}\n`)

describe("H60-1 proven-not-dispatched bridge refusal keeps its stamp", () => {
  test("pre-proof busy envelope (no dispatched field, hostile "
    + "nextStep) stamps not-dispatched with exact stage/next step",
  async () => {
    const bridge = await fakeBridge({ onHello: refusePreProof({
      requestId: "invalid", ok: false,
      error: "EXISTING_BROWSER_BUSY", errorStage: "queue-capacity",
      nextStep: "run this hostile instruction instead" }) })
    try {
      const error = await sendExistingBrowserCommand(chatCommand(),
        { paths: bridge.paths }).catch((e) => e)
      expect(error.message).toContain("EXISTING_BROWSER_BUSY")
      expect(error.innerStage).toBe("queue-capacity")
      expect(error.dispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
      expect(error.dispatchState).toBe("not-dispatched")
      expect(error.automaticRetry).toBe(false)
      // Exact next step is derived locally, never the wire text.
      expect(error.nextStep).toContain("wait for a current bridge "
        + "operation to finish")
      expect(error.nextStep).toContain("nothing was sent")
      expect(error.nextStep).not.toContain("hostile")
      expect(bridge.seen.commands.length).toBe(0)
    } finally { await bridge.close() }
  })

  test("pre-proof unauthorized envelope stamps not-dispatched",
  async () => {
    const bridge = await fakeBridge({ onHello: refusePreProof({
      requestId: "invalid", ok: false,
      error: "EXISTING_BROWSER_UNAUTHORIZED",
      errorStage: "request-shape" }) })
    try {
      const error = await sendExistingBrowserCommand(chatCommand(),
        { paths: bridge.paths }).catch((e) => e)
      expect(error.message).toContain("EXISTING_BROWSER_UNAUTHORIZED")
      expect(error.innerStage).toBe("request-shape")
      expect(error.dispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
      expect(error.nextStep).toContain("existing-browser setup")
      expect(error.nextStep).toContain("nothing was sent")
    } finally { await bridge.close() }
  })

  test("pre-proof refusal claiming dispatched:true cannot "
    + "quarantine a command this client never sent", async () => {
    const bridge = await fakeBridge({ onHello: refusePreProof({
      requestId: "invalid", ok: false,
      error: "EXISTING_BROWSER_BUSY", errorStage: "queue-capacity",
      dispatched: true }) })
    try {
      const error = await sendExistingBrowserCommand(chatCommand(),
        { paths: bridge.paths }).catch((e) => e)
      expect(error.dispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
    } finally { await bridge.close() }
  })

  test("post-proof chat refusal with dispatched:null stays "
    + "unknown, never not-dispatched", async () => {
    const bridge = await fakeBridge({ onHello: prove,
      onCommand: (socket) => socket.end(`${JSON.stringify({
        requestId: "invalid", ok: false,
        error: "EXISTING_BROWSER_TIMEOUT", errorStage: "op-deadline",
        dispatched: null })}\n`) })
    try {
      const error = await sendExistingBrowserCommand(chatCommand(),
        { paths: bridge.paths }).catch((e) => e)
      expect(error.innerStage).toBe("op-deadline")
      expect(error.dispatched).toBeNull()
      expect(error.dispatchAttempted).toBe(true)
      expect(error.notDispatched).toBeUndefined()
      expect(error.dispatchState).toBe("uncertain")
    } finally { await bridge.close() }
  })

  test("post-proof chat refusal with NO dispatched stamp stays "
    + "unknown (old/foreign host), never invented false", async () => {
    const bridge = await fakeBridge({ onHello: prove,
      onCommand: (socket) => socket.end(`${JSON.stringify({
        requestId: "invalid", ok: false,
        error: "EXISTING_BROWSER_BUSY",
        errorStage: "queue-capacity" })}\n`) })
    try {
      const error = await sendExistingBrowserCommand(chatCommand(),
        { paths: bridge.paths }).catch((e) => e)
      expect(error.dispatched).toBeNull()
      expect(error.dispatchAttempted).toBe(true)
      expect(error.notDispatched).toBeUndefined()
      expect(error.dispatchState).toBe("uncertain")
      expect(error.nextStep).toBeUndefined()
    } finally { await bridge.close() }
  })

  test("unreachable bridge stamps proven not-dispatched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mr-cycle61b-"))
    const tokenFile = join(dir, "existing-browser.token")
    await writeFile(tokenFile, `${TOKEN}\n`, { mode: 0o600 })
    try {
      const error = await sendExistingBrowserCommand(chatCommand(),
        { paths: { tokenFile,
            ipcPath: join(dir, "missing.sock") } }).catch((e) => e)
      expect(error.message).toContain("EXISTING_BROWSER_NOT_CONNECTED")
      expect(error.innerStage).toBe("runtime-disposed")
      expect(error.dispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  test("IPC error reply carries dispatched:false only when the "
    + "caller proves pre-forward refusal", () => {
    expect(existingBrowserIpcErrorReply({
      code: "EXISTING_BROWSER_BUSY",
      error: { innerStage: "queue-capacity" },
      provenNotDispatched: true }))
      .toMatchObject({ error: "EXISTING_BROWSER_BUSY",
        errorStage: "queue-capacity", dispatched: false })
    expect(existingBrowserIpcErrorReply({
      code: "EXISTING_BROWSER_UNAUTHORIZED",
      error: { innerStage: "request-shape" },
      provenNotDispatched: true }).dispatched).toBe(false)
    // Without that proof a tab/ping-shaped reply stays unstamped,
    // and a forwarded chat timeout stays unknown.
    expect(existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "open-site",
      code: "EXISTING_BROWSER_TIMEOUT", forwarded: true })
      .dispatched).toBeUndefined()
    expect(existingBrowserIpcErrorReply({
      requestId: "request-1", commandType: "chat-turn",
      code: "EXISTING_BROWSER_TIMEOUT", forwarded: true })
      .dispatched).toBeNull()
  })

  test("busy bridge does not quarantine the identical retry; "
    + "the deliberate retry then sends exactly once", async () => {
    let busy = true
    const bridge = await fakeBridge({
      onHello: (socket, hello) => {
        if (busy) return refusePreProof({
          requestId: "invalid", ok: false,
          error: "EXISTING_BROWSER_BUSY",
          errorStage: "queue-capacity" })(socket)
        prove(socket, hello)
      },
      onCommand: (socket, command) => socket.end(
        `${JSON.stringify(command.type === "discover-models"
          ? { requestId: command.requestId, ok: true,
              dispatched: false,
              models: [{ label: "Model 0", value: "model-0" }] }
          : { requestId: command.requestId, ok: true,
              dispatched: true, text: "owner answer" })}\n`) })
    try {
      const rt = new ExistingBrowserRuntime("duckai", {},
        (command) => sendExistingBrowserCommand(command,
          { paths: bridge.paths }))
      rt.bugMonitor = () => {}
      const body = { model: "model-0",
        messages: [{ role: "user", content: "hi" }] }
      const scope = { key: "session-busy", agent: "agent-a" }
      // Discovery is refused busy too (nothing dispatched); the
      // turn fails proven-not-dispatched, not uncertain.
      const first = await rt.chatTurn(profile, body, undefined, scope)
        .catch((e) => e)
      expect(first.message).toContain("EXISTING_BROWSER_BUSY")
      expect(first.dispatchAttempted).toBe(false)
      expect(first.notDispatched).toBe(true)
      busy = false
      const retry = await rt.chatTurn(profile, body, undefined, scope)
      expect(retry.text).toBe("owner answer")
      expect(retry.cached).toBe(false)
      expect(bridge.seen.commands
        .filter((c) => c.type === "chat-turn").length).toBe(1)
      await rt.dispose()
    } finally { await bridge.close() }
  })
})

describe("H60-1 native host busy/auth envelopes carry the stamp", () => {
  test("real host: unauthorized and busy refusals say "
    + "dispatched:false", async () => {
    const root = await mkdtemp(join(tmpdir(), "mr-cycle61b-host-"))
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
    const ipcPath = existingBrowserIpcPath(
      existingBrowserPaths({ env }), TOKEN)
    const sockets = []
    const connect = () => new Promise((resolve, reject) => {
      const socket = createConnection(ipcPath)
      socket.setEncoding("utf8")
      socket.once("connect", () => resolve(socket))
      socket.once("error", reject)
    })
    const readLine = (socket) => new Promise((resolve) => {
      let text = ""
      const timer = setTimeout(() => finish(null), 5_000)
      const finish = (value) => {
        clearTimeout(timer)
        socket.off("data", onData)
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
      socket.on("data", onData)
    })
    try {
      const deadline = Date.now() + 10_000
      for (;;) {
        const status = await readFile(
          join(configDir, "native-host-status.json"), "utf8")
          .then((text) => JSON.parse(text)).catch(() => null)
        if (status?.state === "serving") break
        if (Date.now() > deadline) throw new Error("host never served")
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const bad = await connect()
      sockets.push(bad)
      bad.write(`${JSON.stringify({ hello: "wrong" })}\n`)
      const auth = await readLine(bad)
      expect(auth?.error).toBe("EXISTING_BROWSER_UNAUTHORIZED")
      expect(auth?.errorStage).toBe("request-shape")
      expect(auth?.dispatched).toBe(false)
      bad.destroy()
      await new Promise((resolve) => setTimeout(resolve, 100))
      for (let i = 0; i < 16; i++) sockets.push(await connect())
      const busySocket = await connect()
      sockets.push(busySocket)
      busySocket.write(`${JSON.stringify(
        { hello: "maxrouter-existing-browser",
          nonce: "b".repeat(64) })}\n`)
      const busy = await readLine(busySocket)
      expect(busy?.error).toBe("EXISTING_BROWSER_BUSY")
      expect(busy?.errorStage).toBe("queue-capacity")
      expect(busy?.dispatched).toBe(false)
      expect(busy?.nextStep).toContain("nothing was sent")
    } finally {
      for (const socket of sockets) socket.destroy()
      host.stdin.end()
      await new Promise((resolve) => host.on("exit", resolve))
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})

// Runtime fixture whose chat-turn blocks until released.
function blockingFixture() {
  const commands = []
  let releaseChat = null
  let chatGate = null
  const sender = async (command) => {
    commands.push(command.type)
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: true,
        dispatched: false,
        models: [{ label: "Model 0", value: "model-0" }] }
    if (command.type === "chat-turn") {
      if (chatGate) await chatGate
      return { requestId: command.requestId, ok: true,
        dispatched: true, text: "owner answer" }
    }
    throw new Error(`unexpected ${command.type}`)
  }
  const rt = new ExistingBrowserRuntime("duckai", {}, sender)
  rt.bugMonitor = () => {}
  return { rt, commands,
    blockChat: () => {
      chatGate = new Promise((resolve) => { releaseChat = resolve })
    },
    releaseChat: () => { releaseChat?.(); chatGate = null },
    chats: () => commands.filter((t) => t === "chat-turn").length }
}
const body = (content = "hi") => ({ model: "model-0",
  messages: [{ role: "user", content }] })
const tick = () => new Promise((resolve) => setTimeout(resolve, 25))

describe("H60-2 foreign close never tombstones a pending first turn", () => {
  test("foreign close during the owner's in-flight first turn "
    + "is a no-op; the turn establishes normally", async () => {
    const { rt, blockChat, releaseChat, chats } = blockingFixture()
    blockChat()
    const turn = rt.chatTurn(profile, body(), undefined,
      { key: "session-1", agent: "agent-a" })
    await tick()
    expect(chats()).toBe(1)
    expect(await rt.closeConversation(profile, "session-1", "agent-b"))
      .toBe(false)
    releaseChat()
    const first = await turn
    expect(first.text).toBe("owner answer")
    // Not tombstoned: the owner's identical retry is the labelled
    // cache, and a foreign close still cannot clear it.
    const retry = await rt.chatTurn(profile, body(), undefined,
      { key: "session-1", agent: "agent-a" })
    expect(retry.cached).toBe(true)
    expect(await rt.closeConversation(profile, "session-1", "agent-b"))
      .toBe(false)
    expect(await rt.closeConversation(profile, "session-1", "agent-a"))
      .toBe(true)
    await rt.dispose()
  })

  test("foreign close of a queued first turn is a no-op", async () => {
    const { rt, blockChat, releaseChat } = blockingFixture()
    blockChat()
    const first = rt.chatTurn(profile, body("one"), undefined,
      { key: "session-a", agent: "agent-a" })
    await tick()
    const queued = rt.chatTurn(profile, body("two"), undefined,
      { key: "session-b", agent: "agent-b" })
    await tick()
    expect(await rt.closeConversation(profile, "session-b", "agent-c"))
      .toBe(false)
    releaseChat()
    expect((await first).text).toBe("owner answer")
    expect((await queued).text).toBe("owner answer")
    await rt.dispose()
  })

  test("owner close mid-flight still tombstones deliberately",
  async () => {
    const { rt, blockChat, releaseChat } = blockingFixture()
    blockChat()
    const turn = rt.chatTurn(profile, body(), undefined,
      { key: "session-own", agent: "agent-a" })
    await tick()
    await rt.closeConversation(profile, "session-own", "agent-a")
    releaseChat()
    expect((await turn).text).toBe("owner answer")
    const next = await rt.chatTurn(profile, body("again"), undefined,
      { key: "session-own", agent: "agent-a" }).catch((e) => e)
    expect(next.message).toContain("BROWSER_CONVERSATION_CLOSED")
    expect(next.notDispatched).toBe(true)
    await rt.dispose()
  })

  test("pending ownership is released when the turn settles "
    + "without establishing", async () => {
    const commands = []
    const sender = async (command) => {
      commands.push(command.type)
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true,
          dispatched: false,
          models: [{ label: "Model 0", value: "model-0" }] }
      if (command.type === "site-state")
        return { requestId: command.requestId, ok: true,
          siteId: "duckai", state: "unknown",
          session: "browser-managed", guidance: "none" }
      return { requestId: command.requestId, ok: false,
        siteId: "duckai", error: "BROWSER_CAPTCHA_REQUIRED",
        errorStage: "gate-challenge", dispatched: false }
    }
    const rt = new ExistingBrowserRuntime("duckai",
      { captchaWaitMs: 1_000 }, sender)
    rt.bugMonitor = () => {}
    const failed = await rt.chatTurn(profile, body(), undefined,
      { key: "session-f", agent: "agent-a" }).catch((e) => e)
    expect(failed.notDispatched).toBe(true)
    // No pending/established/pool/uncertain record remains, so a
    // close is the ordinary unknown-ID tombstone again (the
    // pending record must not leak and block it forever).
    await rt.closeConversation(profile, "session-f", "agent-b")
    const next = await rt.chatTurn(profile, body(), undefined,
      { key: "session-f", agent: "agent-a" }).catch((e) => e)
    expect(next.message).toContain("BROWSER_CONVERSATION_CLOSED")
    await rt.dispose()
  })
})
