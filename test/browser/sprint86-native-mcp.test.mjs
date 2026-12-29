// Sprint 86 native-mcp lane regression:
// H26-6 valid native message sharing a chunk with a malformed frame
// was discarded with it; H26-9 exit-settle window was not quiesced
// (IPC open, socket removed early, first exit code won, pending
// waiters got a bare close); H26-12 MCP chat result boundary let
// malformed results cross as false-green and nested fields leak;
// H73-8 oversized native reply (unbounded self-update detail) was
// silently dropped at the 1 MiB cap; H73-10 native-host busy
// refusals buffered without bound; H73-11 MCP bin transport errors
// never closed/exited and stdout EPIPE crashed past dispose.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { createConnection } from "node:net"
import { mkdir, mkdtemp, readFile, rm, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { createMcpServer } from "../../src/browser/mcp.mjs"
import {
  encodeNativeMessage, existingBrowserCommandMac,
  existingBrowserIpcPath, existingBrowserPaths
} from "../../src/browser/existing-browser.mjs"

const hostJs = await readFile(new URL(
  "../../bin/maxrouter-native-host.mjs", import.meta.url), "utf8")
const mcpBinJs = await readFile(new URL(
  "../../bin/maxrouter-mcp.mjs", import.meta.url), "utf8")

const TOKEN = "a".repeat(64)
const NONCE = "b".repeat(64)

async function startHost() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-s86-"))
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
  host.stderr.resume()
  // Collect forwarded native frames so tests wait for the exact
  // forwarding moment instead of sleeping a fixed interval.
  const stdoutChunks = []
  const stdoutWaiters = []
  host.stdout.on("data", (chunk) => {
    stdoutChunks.push(chunk)
    for (const waiter of stdoutWaiters.splice(0)) waiter()
  })
  const waitForFrame = async () => {
    const deadline = Date.now() + 5_000
    while (Buffer.concat(stdoutChunks).length < 4) {
      if (Date.now() > deadline) throw new Error("no frame forwarded")
      await new Promise((resolve) => {
        stdoutWaiters.push(resolve)
        setTimeout(resolve, 50)
      })
    }
  }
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
  return { root, host, ipcPath, waitForFrame }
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

const waitExit = (host, timeoutMs = 10_000) => Promise.race([
  new Promise((resolve) => host.once("exit", (code) => resolve(code))),
  new Promise((resolve) => setTimeout(() => resolve("timeout"), timeoutMs))
])

describe("H26-6 valid frame before malformed frame in one chunk", () => {
  test("ping reply is delivered, then host exits 1 on desync",
    async () => {
      const { root, host, ipcPath, waitForFrame } = await startHost()
      const sockets = []
      try {
        const socket = await sendCommand(ipcPath,
          { type: "ping", requestId: "req-s86-ping" })
        sockets.push(socket)
        await waitForFrame()
        const valid = encodeNativeMessage({
          requestId: "req-s86-ping", ok: true, state: "ready",
          extensionVersion: "0.8" })
        const malformedBody = Buffer.from("not-json", "utf8")
        const malformed = Buffer.alloc(4 + malformedBody.length)
        malformed.writeUInt32LE(malformedBody.length, 0)
        malformedBody.copy(malformed, 4)
        // One chunk: valid reply first, malformed frame second.
        host.stdin.write(Buffer.concat([valid, malformed]))
        const reply = await readLine(socket)
        expect(reply).toMatchObject({ requestId: "req-s86-ping",
          ok: true, state: "ready" })
        expect(reply.hostVersion).toMatch(/^\d+\.\d+$/)
        expect(await waitExit(host)).toBe(1)
      } finally {
        for (const socket of sockets) socket.destroy()
        host.kill("SIGKILL")
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)
})

describe("H26-9 exit settle is quiesced", () => {
  test("stdin end notifies pending chat dispatch-unknown, exits 0",
    async () => {
      const { root, host, ipcPath, waitForFrame } = await startHost()
      const sockets = []
      try {
        const socket = await sendCommand(ipcPath, {
          type: "chat-turn", requestId: "req-s86-chat",
          siteId: "duckai", model: { label: "M", value: "M" },
          prompt: "hello", timeoutMs: 60000 })
        sockets.push(socket)
        await waitForFrame()
        host.stdin.end()
        const reply = await readLine(socket)
        expect(reply).toMatchObject({ requestId: "req-s86-chat",
          ok: false, error: "EXISTING_BROWSER_NOT_CONNECTED",
          errorStage: "runtime-disposed", dispatched: null })
        expect(await waitExit(host)).toBe(0)
      } finally {
        for (const socket of sockets) socket.destroy()
        host.kill("SIGKILL")
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)

  test("quiesce gates and nonzero-code-wins are in the host", () => {
    expect(hostJs).toContain("if (exitRequested) {")
    expect(hostJs).toContain("pendingExitCode ||= code")
    expect(hostJs).not.toContain(
      "rmSync(ownedIpcPath, { force: true }) } catch {}\n  }\n  exitWhenUpdateSettles(0)")
  })
})

describe("H73-10 busy refusals are bounded", () => {
  test("flood past capacity gets precise busy, host stays alive",
    async () => {
      const { root, host, ipcPath } = await startHost()
      const held = []
      const flood = []
      // One flood client with its exact outcome: the envelope
      // text it received ("" when destroyed with no payload).
      // Paused clients never read, so the host's refusal socket
      // stays open and its busy-refusal slot stays occupied
      // until resumed -- that is what makes the cap bind
      // deterministically instead of by flood timing. (The old
      // 320-simultaneous-connect flood proved nothing on
      // Windows: named-pipe accept cannot service that burst,
      // clients got pipe-busy errors and zero envelopes arrived
      // even though a single queue-full client gets the precise
      // busy envelope, cycle38a. Batched connects are the shape
      // the pipe can actually accept.)
      const floodClient = (paused) => {
        const socket = createConnection(ipcPath)
        flood.push(socket)
        let text = ""
        socket.setEncoding("utf8")
        socket.on("data", (chunk) => { text += chunk })
        socket.on("error", () => {})
        if (paused) socket.pause()
        const connected = new Promise((resolve) => {
          socket.once("connect", resolve)
          socket.once("error", resolve)
          socket.once("close", resolve)
        })
        const closed = new Promise((resolve) => {
          socket.once("close", () => resolve(text))
          setTimeout(() => { socket.destroy() }, 8_000).unref?.()
        })
        return { socket, connected, closed }
      }
      try {
        for (let i = 0; i < 16; i++) held.push(await connect(ipcPath))
        await new Promise((resolve) => setTimeout(resolve, 250))
        // Fill the refusal cap exactly: 64 paused clients, in
        // batches the accept queue can service, each holding
        // one busy-refusal slot on the host.
        const refusals = []
        for (let batch = 0; batch < 4; batch++) {
          const clients = Array.from({ length: 16 },
            () => floodClient(true))
          refusals.push(...clients)
          await Promise.all(clients.map((client) => client.connected))
        }
        // Let the host accept and register every refusal before
        // the excess round; connect resolving is client-side.
        await new Promise((resolve) => setTimeout(resolve, 500))
        // Excess past the cap. The cap is concurrent: on POSIX a
        // paused refusal client holds its slot until resumed, so
        // excess is destroyed with no payload; on Windows named
        // pipes the small envelope flushes into the pipe buffer
        // and the host side closes despite the paused reader, so
        // slots free and excess legitimately receives the precise
        // busy envelope (the designed behavior under the cap).
        // Either way every excess client is accounted exactly:
        // destroyed-empty, or one precise busy envelope -- never
        // anything else, never unaccounted.
        const excess = Array.from({ length: 16 },
          () => floodClient(false))
        const excessTexts = await Promise.all(
          excess.map((client) => client.closed))
        expect(excessTexts).toHaveLength(16)
        let busyExcess = 0
        let destroyedExcess = 0
        for (const text of excessTexts) {
          if (text === "") { destroyedExcess++; continue }
          const lines = text.trim().split("\n")
          expect(lines).toHaveLength(1)
          const envelope = JSON.parse(lines[0])
          expect(envelope.ok).toBe(false)
          expect(envelope.error).toBe("EXISTING_BROWSER_BUSY")
          expect(envelope.errorStage).toBe("queue-capacity")
          expect(envelope.dispatched).toBe(false)
          expect(typeof envelope.nextStep).toBe("string")
          expect(envelope.nextStep.length).toBeGreaterThan(0)
          busyExcess++
        }
        expect(busyExcess + destroyedExcess).toBe(16)
        // The capped refusals themselves still carry the
        // precise busy envelope once read.
        for (const client of refusals) client.socket.resume()
        const refusalTexts = await Promise.all(
          refusals.map((client) => client.closed))
        expect(refusalTexts.filter((text) =>
          text.includes("EXISTING_BROWSER_BUSY"))).toHaveLength(64)
        expect(host.exitCode).toBeNull()
        expect(hostJs).toContain("MAX_BUSY_REFUSALS = 64")
      } finally {
        for (const socket of [...held, ...flood]) socket.destroy()
        host.stdin.end()
        await waitExit(host)
        await rm(root, { recursive: true, force: true })
      }
    }, 30_000)
})

describe("H77-22 decoder desync quiesces forwarding", () => {
  test("desynced stream is dead and exit gates new work", () => {
    expect(hostJs).toContain("if (nativeStreamDead) return")
    expect(hostJs).toContain("nativeStreamDead = true")
    expect(hostJs).toContain(
      "if (inFlightSelfUpdates.size > 0 || exitRequested)")
  })
})

describe("H73-8 oversized native reply is never silently dropped", () => {
  test("bounded fallback preserves code, requestId and detail", () => {
    expect(hostJs).toContain("boundedNativeFallback")
    expect(hostJs).toContain("detailTruncated: true")
    expect(hostJs).toContain(".then((reply) => sendNative(reply))")
    expect(hostJs).not.toContain(
      "try { process.stdout.write(encodeNativeMessage(reply)) }")
  })
})

describe("H73-11 MCP bin transport death closes and exits", () => {
  test("stdout/stdin error and transport error take close path", () => {
    expect(mcpBinJs).toContain('process.stdout.on("error", shutdown)')
    expect(mcpBinJs).toContain('process.stdin.on("error", shutdown)')
    expect(mcpBinJs).toContain("MCP_TRANSPORT_ERROR")
    expect(mcpBinJs).toContain("process.exitCode = 1\n    shutdown()")
  })
})

async function connectMcp(harness) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "s86-fixture", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  return { client, server }
}
const chatArgs = { site: "gemma", model: "ui-choice",
  conversationId: "host-session", agent: "planner",
  messages: [{ role: "user", content: "fixture" }] }

describe("H26-12 MCP result boundary", () => {
  test("malformed chat results fail reply-shape, dispatch unknown",
    async () => {
      for (const bad of ["answer", ["answer"], null, 42,
          { cached: false }, { text: 42 },
          { text: "ok", cached: "yes" },
          { text: "ok", dispatchCount: -1 },
          { text: "ok", compaction: { record: { secret: "x" } } },
          { text: "ok", account: "acct" },
          // H77-11 forged honesty: tier flags above the proven
          // level, tool_call without L4, native bridge claim.
          { text: "ok", capabilities: { tool_call: true,
              tested: { level: -1, toolCallClaim: true } } },
          { text: "ok", capabilities: { tool_call: true } },
          { text: "ok", toolBridge: { type: "text-marker-sequential",
              native: true, parallel: false } }]) {
        const { client, server } = await connectMcp({
          chat: async () => bad, dispose: async () => {} })
        try {
          const result = await client.callTool(
            { name: "maxrouter_chat", arguments: chatArgs })
          expect(result.isError).toBe(true)
          const parsed = JSON.parse(result.content[0].text)
          expect(parsed.error).toBe("BROWSER_RESPONSE_INVALID")
          expect(parsed.innerStage).toBe("reply-shape")
          expect(parsed.dispatchAttempted).toBeNull()
          expect(result.content[0].text).not.toContain("secret")
        } finally { await client.close(); await server.close() }
      }
    }, 30_000)

  test("nested fields are allowlisted, legit shape survives",
    async () => {
      const { client, server } = await connectMcp({
        chat: async () => ({
          text: "answer", conversationId: "conv-1", cached: false,
          dispatchCount: 1, completionStable: true,
          profileRef: "secret-profile",
          account: { accountId: "acct-1", label: "Main", slot: 1,
            active: true, email: "secret@example.test",
            profilePath: "/secret/path" },
          toolBridge: { type: "text-marker-sequential",
            kind: "text-marker", mode: "sequential", native: false,
            parallel: false, maxCallsPerTurn: 1, hostExecutes: true,
            token: "secret-token" },
          capabilities: { textOnly: true, nativeTools: false,
            nativeStreaming: false, tool_call: false,
            cookie: "secret-cookie",
            toolBridge: { type: "text-marker-sequential",
              native: false, secret: "x" },
            tested: { level: -1, listed: false, selectable: false,
              answers: false, continues: false, toolMarker: false,
              codingLoop: false, toolCallClaim: false,
              codingAgentClaim: false, repairAssisted: false,
              expiresAt: null, claimSecret: "x" } }
        }),
        dispose: async () => {} })
      try {
        const result = await client.callTool(
          { name: "maxrouter_chat", arguments: chatArgs })
        expect(result.isError).not.toBe(true)
        const text = result.content[0].text
        expect(text).not.toContain("secret")
        const parsed = JSON.parse(text)
        expect(parsed).toMatchObject({ text: "answer",
          account: { accountId: "acct-1", label: "Main", slot: 1,
            active: true },
          toolBridge: { type: "text-marker-sequential",
            native: false, maxCallsPerTurn: 1 },
          capabilities: { tool_call: false,
            tested: { level: -1, expiresAt: null } } })
      } finally { await client.close(); await server.close() }
    }, 30_000)

  test("non-object result from any tool is not false-green",
    async () => {
      const { client, server } = await connectMcp({
        status: async () => "ready", dispose: async () => {} })
      try {
        const result = await client.callTool(
          { name: "maxrouter_status", arguments: { site: "gemma" } })
        expect(result.isError).toBe(true)
        expect(JSON.parse(result.content[0].text).error)
          .toBe("BROWSER_RESPONSE_INVALID")
      } finally { await client.close(); await server.close() }
    }, 30_000)
})
