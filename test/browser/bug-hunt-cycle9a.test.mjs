// Bug-hunt cycle 9, findings Q2 and Q3.
//
// Q2: the opencode2 http.request hook assigned the loader fetch
// result to event.response unchecked, so a non-Response resolution
// (undefined above all) left event.response unset and the host
// would dispatch a real network request to the .invalid dummy base
// with scope headers attached; the catch also claimed "failed
// before dispatch; no browser message was sent" even when the
// loader fetch threw after the turn had been handed to it.
// Q3: sendExistingBrowserCommand checked the abort signal only
// before reading the token file and registered its abort listener
// after that read, so an abort during the token read was never
// delivered and the command still dispatched.
import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { createHmac } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setup, wrapFetch } from "../../opencode2.mjs"
import {
  EXISTING_BROWSER_EXTENSION_ID, sendExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"

// One fake provider whose loader fetch behaviour the test swaps per
// case. No account is connected, so loaderOptions calls the loader
// directly on every request.
async function hookWithLoaderFetch(behaviour) {
  const hooks = []
  const ctx = {
    options: { existingBrowser: false },
    location: { directory: tmpdir(),
      project: { id: "p1", directory: tmpdir(), canonical: tmpdir() } },
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => cb({ id, name: id }),
        method: { update: () => {}, list: () => [], remove() {} },
        list: () => [], get: () => undefined, remove() {}
      }),
      connection: { active: async () => undefined },
      reload: async () => {}
    },
    provider: {
      transform: async (fn) => fn({ add: () => {}, list: () => [],
        get: () => undefined, update() {}, remove() {},
        models: { set() {}, update() {}, remove() {} } }),
      reload: async () => {}
    },
    session: { hook: async (name, cb, opts) => {
      hooks.push({ name, cb, opts })
      return { dispose: async () => {} }
    } }
  }
  const only = async () => ({
    auth: {
      provider: "duckai",
      methods: [{ type: "oauth", label: "browser",
        authorize: async () => ({}) }],
      loader: async () => ({ fetch: (request) => behaviour.current(request) })
    },
    config: async (cfg) => {
      cfg.provider = { duckai: { name: "Duck.ai", models: {} } }
    },
    dispose() {}
  })
  only.siteId = "duckai"
  const cleanup = await setup(ctx, { Only: only })
  const hook = hooks.find(
    (h) => h.name === "http.request" && h.opts.providerID === "duckai")
  const run = async () => {
    const event = {
      sessionID: "ses_fixture1", kind: "primary",
      request: new Request(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" }),
      response: undefined
    }
    await hook.cb(event)
    return event
  }
  return { run, cleanup }
}

test("Q2: non-Response loader results never leave event.response unset", async () => {
  const behaviour = { current: async () => undefined }
  const { run, cleanup } = await hookWithLoaderFetch(behaviour)
  try {
    for (const junk of [undefined, null, "ok", 200,
      { status: 200 }, { status: 200, text: async () => "hi" }]) {
      behaviour.current = async () => junk
      const event = await run()
      expect(event.response).toBeInstanceOf(Response)
      expect(event.response.status).toBe(502)
      const error = (await event.response.json()).error
      expect(error.code).toBe("BROWSER_OPERATION_FAILED")
      // Dispatch state is unknown: never claim not-sent.
      expect(error.message).toContain("may already have been sent")
      expect(error.message).toContain("do not resend")
      expect(error.message).not.toContain("no browser message was sent")
    }
    // A real Response passes through untouched.
    const real = Response.json({ ok: true }, { status: 200 })
    behaviour.current = async () => real
    const event = await run()
    expect(event.response).toBe(real)
  } finally { await cleanup() }
})

test("Q2: loader fetch throwing after hand-off does not claim not-dispatched", async () => {
  let handedOff = false
  const behaviour = { current: async () => {
    handedOff = true
    throw new Error("bridge died after send")
  } }
  const { run, cleanup } = await hookWithLoaderFetch(behaviour)
  try {
    const event = await run()
    expect(handedOff).toBe(true)
    expect(event.response).toBeInstanceOf(Response)
    expect(event.response.status).toBe(502)
    const error = (await event.response.json()).error
    expect(error.code).toBe("BROWSER_OPERATION_FAILED")
    expect(error.message).toContain("may already have been sent")
    expect(error.message).toContain("do not resend")
    expect(error.message).not.toContain("before dispatch")
    expect(error.message).not.toContain("no browser message was sent")
    // The raw bridge error text is never echoed.
    expect(error.message).not.toContain("bridge died")
  } finally { await cleanup() }
})

test("Q2: wrapFetch converts a non-Response loader result to a coded failure", async () => {
  const wrapped = wrapFetch(undefined,
    "https://multiverse-browser.invalid/v1",
    async () => ({ fetch: async () => undefined }))
  const result = await wrapped(
    "https://multiverse-browser.invalid/v1/chat/completions",
    { method: "POST", body: "{}" })
  expect(result).toBeInstanceOf(Response)
  expect(result.status).toBe(502)
  const error = (await result.json()).error
  expect(error.code).toBe("BROWSER_OPERATION_FAILED")
  expect(error.message).toContain("may already have been sent")
})

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cycle9a-"))
  try { return await fn(dir) } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// A genuine bridge double: proves token knowledge, answers ping.
function bridgeDouble(token, received, { holdProof = null } = {}) {
  return createServer((socket) => {
    // The client destroys its side on abort; a late proof write
    // then EPIPEs on this double, which is not a product failure.
    socket.on("error", () => {})
    socket.setEncoding("utf8")
    let text = ""
    socket.on("data", (chunk) => {
      text += chunk
      const lines = text.split("\n").filter(Boolean)
      received.lines = lines
      if (lines.length === 1) {
        const hello = JSON.parse(lines[0])
        const proof = () => {
          if (socket.destroyed) return
          socket.write(`${JSON.stringify({ proof: createHmac("sha256", token)
            .update(`server:${hello.nonce}`).digest("hex") })}\n`)
        }
        if (holdProof) holdProof.then(proof)
        else proof()
      } else if (lines.length === 2) {
        const body = JSON.parse(lines[1])
        socket.end(`${JSON.stringify({ requestId: body.command.requestId,
          ok: true, state: "ready",
          extensionId: EXISTING_BROWSER_EXTENSION_ID })}\n`)
      }
    })
  })
}

test("Q3: abort during the token read never connects or dispatches", async () => {
  await withTemp(async (dir) => {
    const token = "a".repeat(64)
    await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
      { mode: 0o600 })
    const received = { lines: [] }
    let connections = 0
    const server = bridgeDouble(token, received)
    server.on("connection", () => { connections++ })
    const ipcPath = join(dir, "bridge.sock")
    await new Promise((resolve) => server.listen(ipcPath, resolve))
    try {
      const controller = new AbortController()
      const pending = sendExistingBrowserCommand(
        { type: "ping", requestId: "request-1" },
        { paths: { tokenFile: join(dir, "existing-browser.token"),
            ipcPath },
          signal: controller.signal })
      // Same tick: the function is suspended in the token read and
      // no abort listener exists yet. This abort must still win.
      controller.abort()
      await expect(pending).rejects.toThrow()
      expect(connections).toBe(0)
      expect(received.lines).toEqual([])
    } finally { server.close() }
  })
})

test("Q3: abort while awaiting proof never sends the command", async () => {
  await withTemp(async (dir) => {
    const token = "b".repeat(64)
    await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
      { mode: 0o600 })
    const received = { lines: [] }
    let releaseProof
    const holdProof = new Promise((resolve) => { releaseProof = resolve })
    const server = bridgeDouble(token, received, { holdProof })
    const ipcPath = join(dir, "bridge.sock")
    await new Promise((resolve) => server.listen(ipcPath, resolve))
    try {
      const controller = new AbortController()
      const pending = sendExistingBrowserCommand(
        { type: "ping", requestId: "request-1" },
        { paths: { tokenFile: join(dir, "existing-browser.token"),
            ipcPath },
          signal: controller.signal })
      // Wait until the hello landed, then abort before the proof.
      for (let i = 0; i < 200 && received.lines.length < 1; i++)
        await new Promise((resolve) => setTimeout(resolve, 5))
      expect(received.lines).toHaveLength(1)
      controller.abort()
      await expect(pending).rejects.toThrow()
      releaseProof()
      await new Promise((resolve) => setTimeout(resolve, 50))
      // Only the hello ever reached the bridge; no command line.
      expect(received.lines).toHaveLength(1)
      expect(received.lines[0]).not.toContain("command")
    } finally { server.close() }
  })
})
