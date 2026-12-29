// Bug-hunt cycle 10, fixer lane B: B2 + B3.
//
// B2: the uncertain-dispatch quarantine key included the model, so
// switching model inside the same conversation (continuation path,
// no fresh-thread rollover) redispatched a possibly-sent turn.
// B3: EXISTING_BROWSER_MESSAGE_TOO_LARGE was blanket-classified
// never-sent, including oversize replies raised after dispatch, so
// retry guidance could duplicate a sent turn.
import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { createHmac } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ExistingBrowserRuntime, EXISTING_BROWSER_PROFILE_ID,
  sendExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"
import { siteGuidance } from "../../src/browser/provider.mjs"

const MODELS = [{ label: "Model X", value: "model-x" },
  { label: "Model Y", value: "model-y" }]

// chatBehaviour(cmd, chatCount) returns the chat-turn reply or throws.
function runtimeWith(chatBehaviour) {
  let chats = 0
  const sender = async (cmd) => {
    if (cmd.type === "discover-models")
      return { requestId: cmd.requestId, ok: true, siteId: "duckai",
        models: MODELS }
    if (cmd.type === "chat-turn") {
      chats++
      return chatBehaviour(cmd, chats)
    }
    return { requestId: cmd.requestId, ok: true, siteId: "duckai",
      state: "ready" }
  }
  const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
  runtime.bugMonitor = () => {}
  return { runtime, chats: () => chats }
}
const turn = (runtime, model, messages, conversationId) =>
  runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID, { model, messages },
    undefined, { conversationId })

test("B2: model switch inside a conversation cannot resend an uncertain continuation", async () => {
  const { runtime, chats } = runtimeWith((cmd, n) => n === 1
    ? { requestId: cmd.requestId, ok: true, siteId: "duckai",
        text: "answer one", dispatched: true }
    : { requestId: cmd.requestId, ok: false, siteId: "duckai",
        error: "EXISTING_BROWSER_FAILED", dispatched: null })
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const first = [{ role: "user", content: "first question" }]
  await turn(runtime, "Model X", first, "conv-b2")
  const continuation = [...first,
    { role: "assistant", content: "answer one" },
    { role: "user", content: "second question" }]
  await expect(turn(runtime, "Model X", continuation, "conv-b2"))
    .rejects.toThrow(/EXISTING_BROWSER_FAILED/)
  expect(chats()).toBe(2)
  // Same possibly-dispatched turn, different model: quarantined.
  const retry = await turn(runtime, "Model Y", continuation, "conv-b2")
    .catch((error) => error)
  expect(retry.message).toMatch(/quarantined/)
  expect(retry.innerStage).toBe("quarantine-retry")
  expect(retry.automaticRetry).toBe(false)
  expect(chats()).toBe(2)
})

test("B2: uncertain presented history stays quarantined across a model switch with no established thread", async () => {
  const { runtime, chats } = runtimeWith((cmd) =>
    ({ requestId: cmd.requestId, ok: false, siteId: "duckai",
      error: "EXISTING_BROWSER_FAILED", dispatched: null }))
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const messages = [{ role: "user", content: "earlier" },
    { role: "assistant", content: "earlier answer" },
    { role: "user", content: "uncertain question" }]
  await expect(turn(runtime, "Model X", messages, "conv-b2b"))
    .rejects.toThrow(/EXISTING_BROWSER_FAILED/)
  await expect(turn(runtime, "Model Y", messages, "conv-b2b"))
    .rejects.toThrow(/quarantined/)
  expect(chats()).toBe(1)
})

test("B2: legitimate model switches after proven turns still dispatch", async () => {
  const { runtime, chats } = runtimeWith((cmd, n) =>
    ({ requestId: cmd.requestId, ok: true, siteId: "duckai",
      text: `answer ${n}`, dispatched: true }))
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const first = [{ role: "user", content: "first question" }]
  await turn(runtime, "Model X", first, "conv-b2c")
  // Explicit switch for the continuation of a proven thread.
  const continuation = [...first,
    { role: "assistant", content: "answer 1" },
    { role: "user", content: "second question" }]
  const second = await turn(runtime, "Model Y", continuation, "conv-b2c")
  expect(second.text).toBe("answer 2")
  // Identical initial turn under another model (model-test shape)
  // still rolls onto a fresh thread and dispatches live.
  const probe = await turn(runtime, "Model Y", first, "conv-b2c")
  expect(probe.cached).toBe(false)
  expect(chats()).toBe(3)
})

test("B3: post-dispatch oversize reply is uncertain and quarantines the turn", async () => {
  const { runtime, chats } = runtimeWith((cmd) =>
    ({ requestId: cmd.requestId, ok: false, siteId: "duckai",
      error: "EXISTING_BROWSER_MESSAGE_TOO_LARGE",
      dispatched: null }))
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const messages = [{ role: "user", content: "big answer please" }]
  const error = await turn(runtime, "Model X", messages, "conv-b3")
    .catch((caught) => caught)
  expect(error.message).toMatch(/EXISTING_BROWSER_MESSAGE_TOO_LARGE/)
  expect(error.dispatchAttempted).toBe(true)
  expect(error.notDispatched).toBeUndefined()
  expect(error.innerStage).toBe("answer-size")
  expect(error.automaticRetry).toBe(false)
  // No blind retry, under either model.
  await expect(turn(runtime, "Model X", messages, "conv-b3"))
    .rejects.toThrow(/quarantined/)
  await expect(turn(runtime, "Model Y", messages, "conv-b3"))
    .rejects.toThrow(/quarantined/)
  expect(chats()).toBe(1)
  expect(siteGuidance("EXISTING_BROWSER_MESSAGE_TOO_LARGE",
    "duckai", error)).toMatch(/may already have been dispatched/)
})

test("B3: proven pre-dispatch oversize stays retry-safe", async () => {
  const { runtime, chats } = runtimeWith((cmd, n) => n === 1
    ? { requestId: cmd.requestId, ok: false, siteId: "duckai",
        error: "EXISTING_BROWSER_MESSAGE_TOO_LARGE",
        dispatched: false }
    : { requestId: cmd.requestId, ok: true, siteId: "duckai",
        text: "short answer", dispatched: true })
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const messages = [{ role: "user", content: "shorten me" }]
  const error = await turn(runtime, "Model X", messages, "conv-b3b")
    .catch((caught) => caught)
  expect(error.dispatchAttempted).toBe(false)
  expect(error.notDispatched).toBe(true)
  expect(error.innerStage).toBe("request-shape")
  expect(siteGuidance("EXISTING_BROWSER_MESSAGE_TOO_LARGE",
    "duckai", error)).toMatch(/nothing was sent/)
  // The deliberate shortened retry dispatches: no quarantine.
  const retry = await turn(runtime, "Model X", messages, "conv-b3b")
  expect(retry.text).toBe("short answer")
  expect(chats()).toBe(2)
})

test("B3: unstamped oversize thrown in chat-send quarantines instead of reading never-sent", async () => {
  const { runtime, chats } = runtimeWith(() => {
    throw new Error("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
  })
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const messages = [{ role: "user", content: "unknown provenance" }]
  await expect(turn(runtime, "Model X", messages, "conv-b3c"))
    .rejects.toThrow(/EXISTING_BROWSER_MESSAGE_TOO_LARGE/)
  await expect(turn(runtime, "Model Y", messages, "conv-b3c"))
    .rejects.toThrow(/quarantined/)
  expect(chats()).toBe(1)
  // Guidance with no dispatch stamp must not claim nothing was sent.
  const unknown = siteGuidance("EXISTING_BROWSER_MESSAGE_TOO_LARGE",
    "duckai", new Error("EXISTING_BROWSER_MESSAGE_TOO_LARGE"))
  expect(unknown).toMatch(/may already have been sent/)
  expect(unknown).not.toMatch(/nothing was (sent|dispatched)/)
})

// Real IPC bridge double: behaviour decides what follows the proof.
async function withBridge(behaviour, run) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-bh10b-"))
  const token = "c".repeat(64)
  await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
    { mode: 0o600 })
  const server = createServer((socket) => {
    socket.on("error", () => {})
    socket.setEncoding("utf8")
    let text = ""
    socket.on("data", (chunk) => {
      text += chunk
      const lines = text.split("\n").filter(Boolean)
      if (lines.length === 1) {
        const hello = JSON.parse(lines[0])
        if (behaviour === "oversize-before-proof") {
          socket.write("x".repeat(2 * 1024 * 1024 + 1))
          return
        }
        socket.write(`${JSON.stringify({ proof:
          createHmac("sha256", token)
            .update(`server:${hello.nonce}`).digest("hex") })}\n`)
      } else if (lines.length === 2) {
        if (behaviour === "oversize-after-command")
          socket.write("y".repeat(2 * 1024 * 1024 + 1))
        else if (behaviour === "host-refusal")
          socket.end(`${JSON.stringify({ requestId: "invalid",
            ok: false,
            error: "EXISTING_BROWSER_MESSAGE_TOO_LARGE" })}\n`)
      }
    })
  })
  const ipcPath = join(dir, "bridge.sock")
  await new Promise((resolve) => server.listen(ipcPath, resolve))
  try {
    await run({ tokenFile: join(dir, "existing-browser.token"),
      ipcPath })
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}
const chatCommand = { type: "chat-turn", requestId: "request-b3",
  siteId: "duckai", model: { label: "Model X", value: "model-x" },
  prompt: "hello" }

test("B3: IPC oversize after the chat command is dispatch-uncertain", async () => {
  await withBridge("oversize-after-command", async (paths) => {
    const error = await sendExistingBrowserCommand(chatCommand,
      { paths }).catch((caught) => caught)
    expect(error.message).toMatch(/EXISTING_BROWSER_MESSAGE_TOO_LARGE/)
    expect(error.dispatchAttempted).toBe(true)
    expect(error.innerStage).toBe("answer-size")
    expect(error.automaticRetry).toBe(false)
  })
})

test("B3: IPC oversize before the command and host size refusal are proven not dispatched", async () => {
  await withBridge("oversize-before-proof", async (paths) => {
    const error = await sendExistingBrowserCommand(chatCommand,
      { paths }).catch((caught) => caught)
    expect(error.message).toMatch(/EXISTING_BROWSER_MESSAGE_TOO_LARGE/)
    expect(error.dispatchAttempted).toBe(false)
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("reply-shape")
  })
  await withBridge("host-refusal", async (paths) => {
    const error = await sendExistingBrowserCommand(chatCommand,
      { paths }).catch((caught) => caught)
    expect(error.message).toMatch(/EXISTING_BROWSER_MESSAGE_TOO_LARGE/)
    expect(error.dispatchAttempted).toBe(false)
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("request-shape")
  })
})
