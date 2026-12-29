// Bug hunt cycle 38a regression (integrations/deepseek-harness/
// bridge.ts + bin/maxrouter-native-host.mjs):
// H37-4 DSH dispatch truth ignored counted dispatch evidence: an
// error carrying dispatchCount > 0 beside a stale
// dispatchAttempted:false / notDispatched stamp read as
// not-dispatched, inviting a resend of a turn the website may
// already have received. Counted evidence is hard dispatch proof
// (mirrors bug-monitor) and must win over every softer stamp.
// H37-1 IPC connection slots leaked after the reply: the native
// host released a slot only on socket close, so 16 clients that
// read their refusal/reply and then held the socket half-open
// (bad hello, bad MAC, or a completed reply) consumed every slot
// forever and the bridge silently destroyed every later client.
// The slot now frees when the reply completes and the socket is
// force-closed; a full bridge answers a precise busy envelope
// instead of a silent destroy.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { createConnection } from "node:net"
import { mkdir, mkdtemp, readFile, rm, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  abortedChatError, dispatchStateOf, failureDescriptor
} from "../../integrations/deepseek-harness/bridge.ts"
import {
  existingBrowserIpcPath, existingBrowserPaths
} from "../../src/browser/existing-browser.mjs"

describe("H37-4 counted dispatch evidence beats stale stamps", () => {
  test("dispatchCount > 0 wins over not-dispatched stamps", () => {
    expect(dispatchStateOf(
      { dispatchCount: 1, dispatchAttempted: false })).toBe("dispatched")
    expect(dispatchStateOf(
      { dispatchCount: 2, notDispatched: true,
        dispatchState: "not-dispatched" })).toBe("dispatched")
    expect(dispatchStateOf(
      { counts: { dispatchCount: 1 }, dispatched: false }))
      .toBe("dispatched")
    expect(dispatchStateOf(
      { error: { dispatchCount: 1 }, dispatchAttempted: false }))
      .toBe("dispatched")
    expect(dispatchStateOf(
      { dispatchCount: 1, dispatchState: "uncertain" }))
      .toBe("dispatched")
  })

  test("zero, forged or absent counts prove nothing new", () => {
    expect(dispatchStateOf({ dispatchCount: 0 })).toBeNull()
    expect(dispatchStateOf({ dispatchCount: "1" })).toBeNull()
    expect(dispatchStateOf({ dispatchCount: Number.NaN })).toBeNull()
    expect(dispatchStateOf(
      { dispatchCount: 0, dispatchAttempted: false }))
      .toBe("not-dispatched")
    expect(dispatchStateOf(new Error("plain"))).toBeNull()
  })

  test("descriptor and abort guidance never invite a resend", () => {
    const error = new Error("BROWSER_RESPONSE_TIMEOUT: slow")
    error.dispatchCount = 1
    error.dispatchAttempted = false
    const described = failureDescriptor(error)
    expect(described.message).toContain(
      "Dispatch state: dispatched (dispatchAttempted: true")
    expect(described.message).toContain("dispatchCount: 1")
    expect(described.message).toContain("do not resend this turn")
    expect(described.message).not.toContain("not-dispatched")
    const aborted = abortedChatError(
      { dispatchCount: 1, dispatchAttempted: false })
    expect(aborted.dispatchAttempted).toBe(true)
    expect(aborted.dispatchState).toBe("dispatched")
    expect(aborted.innerStage).toBe("host-abort-after-dispatch")
    expect(aborted.nextStep).toContain("do not resend")
  })
})

const TOKEN = "a".repeat(64)
const NONCE = "b".repeat(64)

async function startHost() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle38a-"))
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
  // Serving status is written only after the IPC claim succeeds.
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

// Read one newline-terminated JSON line; null on close/timeout.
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
    socket.once("close", onClose)
  })
}

describe("H37-1 IPC slots free after reply, busy is precise", () => {
  test("16 half-open refusals cannot kill the bridge", async () => {
    const { root, host, ipcPath } = await startHost()
    const sockets = []
    try {
      // Full bridge: 16 silent half-open sockets hold every slot;
      // the 17th client gets a precise busy envelope, not a
      // silent destroy.
      for (let i = 0; i < 16; i++) sockets.push(await connect(ipcPath))
      const busySocket = await connect(ipcPath)
      sockets.push(busySocket)
      busySocket.write(`${JSON.stringify(
        { hello: "maxrouter-existing-browser", nonce: NONCE })}\n`)
      const busy = await readLine(busySocket)
      expect(busy?.ok).toBe(false)
      expect(busy?.error).toBe("EXISTING_BROWSER_BUSY")
      expect(busy?.errorStage).toBe("queue-capacity")
      expect(busy?.nextStep).toContain("wait")
      for (const socket of sockets) socket.destroy()
      sockets.length = 0
      // Let the host observe the closes before the leak round.
      await new Promise((resolve) => setTimeout(resolve, 250))

      // Leak round: 16 unauthenticated clients read their refusal
      // and then hold the socket open. Their slots must already
      // be free, so a genuine hello still gets its proof.
      for (let i = 0; i < 16; i++) {
        const socket = await connect(ipcPath)
        sockets.push(socket)
        socket.write(`${JSON.stringify({ hello: "wrong" })}\n`)
        const refusal = await readLine(socket)
        expect(refusal?.error).toBe("EXISTING_BROWSER_UNAUTHORIZED")
        expect(refusal?.errorStage).toBe("request-shape")
        expect(refusal?.nextStep).toContain("setup")
        // Deliberately never end/destroy: half-open hold.
      }
      const genuine = await connect(ipcPath)
      sockets.push(genuine)
      genuine.write(`${JSON.stringify(
        { hello: "maxrouter-existing-browser", nonce: NONCE })}\n`)
      const proof = await readLine(genuine)
      expect(proof?.proof).toMatch(/^[0-9a-f]{64}$/)

      // Bad MAC after a genuine hello: precise auth refusal, and
      // its slot frees too even while held open.
      genuine.write(`${JSON.stringify(
        { command: { type: "ping", requestId: "request-1" },
          mac: "0".repeat(64) })}\n`)
      const authRefusal = await readLine(genuine)
      expect(authRefusal?.error).toBe("EXISTING_BROWSER_UNAUTHORIZED")
      expect(authRefusal?.errorStage).toBe("request-shape")
      const after = await connect(ipcPath)
      sockets.push(after)
      after.write(`${JSON.stringify(
        { hello: "maxrouter-existing-browser", nonce: NONCE })}\n`)
      expect((await readLine(after))?.proof).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      for (const socket of sockets) socket.destroy()
      host.stdin.end()
      await new Promise((resolve) => host.on("exit", resolve))
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
