// Lows sweep (drivers) regressions: confirmation handler faults
// cannot become unhandled rejections, unknown tool names are
// bounded before they are carried, schema truncation is explicit
// instead of silent, and a stale/duplicate conversation completion
// cannot overwrite recorded state. Synthetic surfaces only.
import { test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import {
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE, normalizeToolRequest,
  classifySiteToolResponse, toolCallInstructions,
  toolCallReminderInstructions, toolCallRepairPrompt
} from "../../src/browser/tool-calls.mjs"
import {
  ConversationPool, messageKeys
} from "../../src/browser/conversations.mjs"

const envelope = (body) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify(body)}\n${TOOL_CALL_CLOSE}`
const tool = (name, description, required = ["path"]) => ({
  type: "function",
  function: {
    name, description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        required.map((field) => [field, { type: "string" }])),
      required, additionalProperties: false
    }
  }
})

test("confirmation: a handler fault is contained, never an unhandled rejection", async () => {
  const unhandled = []
  const onUnhandled = (error) => unhandled.push(String(error?.message || error))
  process.on("unhandledRejection", onUnhandled)
  // Fault injection: rendering the access notice throws inside the
  // GET handler, outside its inner try. The request must fail
  // closed (socket destroyed / error response) and the helper must
  // stay cancellable; the throw must not escape the server handler.
  const helper = await confirmationPage({
    label: "Gemma AI",
    accessNotice: { toString() { throw new Error("render fault") } },
    validate: async () => 1
  })
  try {
    const outcome = await fetch(helper.url)
      .then(async (response) => ({ status: response.status,
        text: await response.text() }))
      .catch((error) => ({ status: 0, text: String(error?.message || error) }))
    expect(outcome.status).not.toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(unhandled).toEqual([])
  } finally {
    helper.cancel()
    await expect(helper.completion)
      .rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
    process.off("unhandledRejection", onUnhandled)
  }
}, 10_000)

test("confirmation: client abort during validation leaves the helper usable", async () => {
  const unhandled = []
  const onUnhandled = (error) => unhandled.push(String(error?.message || error))
  process.on("unhandledRejection", onUnhandled)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  const helper = await confirmationPage({
    label: "Gemma AI",
    validate: async () => {
      calls++
      if (calls === 1) { await gate; throw new Error("BROWSER_NOT_READY") }
      return 1
    }
  })
  const origin = new URL(helper.url).origin
  try {
    const controller = new AbortController()
    const first = fetch(helper.url, {
      method: "POST", headers: { origin }, signal: controller.signal
    }).catch(() => null)
    await new Promise((resolve) => setTimeout(resolve, 100))
    controller.abort()
    await first
    release()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const second = await fetch(helper.url,
      { method: "POST", headers: { origin } })
    expect(second.status).toBe(200)
    await helper.completion
    expect(unhandled).toEqual([])
  } finally {
    helper.cancel()
    process.off("unhandledRejection", onUnhandled)
  }
}, 10_000)

test("tool-calls: an unbounded unknown tool name is not carried", () => {
  const policy = normalizeToolRequest({ tools: [tool("read_file", "Read.")] })
  for (const name of ["a".repeat(100_000), "bad name\nwith controls",
    "x".repeat(65)]) {
    const classified = classifySiteToolResponse(
      envelope({ name, arguments: {} }), policy)
    expect(classified.kind).toBe("repair")
    expect(classified.reason).toBe("unknown-tool")
    expect(classified.code).toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
    // The model-supplied name is untrusted and unbounded: it must
    // not ride into repair prompts, logs or monitor records.
    expect(classified.toolName).toBeUndefined()
    const prompt = toolCallRepairPrompt(classified, policy)
    expect(prompt).not.toContain("a".repeat(100))
  }
  // A bounded typo still carries its name and earns the suggestion.
  const typo = classifySiteToolResponse(
    envelope({ name: "read_fil", arguments: {} }), policy)
  expect(typo.toolName).toBe("read_fil")
  expect(toolCallRepairPrompt(typo, policy))
    .toContain('closest listed tool is "read_file"')
})

test("tool-calls: description truncation is explicit, never silent", () => {
  const policy = normalizeToolRequest({
    tools: [tool("read_file", "d".repeat(20_000))]
  })
  const description = policy.tools[0].function.description
  expect(description.length).toBeLessThanOrEqual(16_000)
  expect(description).toContain("[description truncated by MaxRouter")
  expect(toolCallInstructions(policy))
    .toContain("[description truncated by MaxRouter")
  const short = normalizeToolRequest({ tools: [tool("read_file", "Read.")] })
  expect(short.tools[0].function.description).toBe("Read.")
})

test("tool-calls: required-field index names omitted fields explicitly", () => {
  const required = Array.from({ length: 40 }, (_, i) => `field_${i}`)
  const policy = normalizeToolRequest({
    tools: [tool("many_fields", "Many.", required)]
  })
  for (const text of [toolCallInstructions(policy),
    toolCallReminderInstructions(policy)]) {
    expect(text).toContain("field_0")
    expect(text).toContain("+8 more required fields")
  }
})

test("conversations: duplicate, stale and retired completions fail closed", async () => {
  const pool = new ConversationPool()
  const page = { isClosed: () => false, async close() {} }
  const first = [{ role: "user", content: "hello" }]
  const entry = await pool.create(page,
    { key: "session-1", agent: "", model: "model", keys: messageKeys(first) })
  pool.complete(entry, messageKeys(first), "answer")
  expect(entry.answers).toBe(1)
  // Exact duplicate completion: no double count, no overwrite.
  expect(() => pool.complete(entry, messageKeys(first), "overwrite"))
    .toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(entry.answers).toBe(1)
  expect(entry.answer).toBe("answer")
  // A busy turn completes only for its in-flight keys: a stale
  // completion for other keys cannot overwrite the live turn.
  const follow = [...first, { role: "assistant", content: "answer" },
    { role: "user", content: "next" }]
  entry.busy = true
  entry.inFlightKeys = messageKeys(follow)
  expect(() => pool.complete(entry,
    messageKeys([{ role: "user", content: "stale" }]), "stale answer"))
    .toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(entry.answer).toBe("answer")
  pool.complete(entry, messageKeys(follow), "second answer")
  entry.busy = false
  expect(entry.answers).toBe(2)
  expect(entry.answer).toBe("second answer")
  // A retired entry cannot be resurrected by a late completion.
  await pool.retire(entry, { force: true })
  expect(() => pool.complete(entry, messageKeys(follow), "zombie"))
    .toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(entry.answer).toBe("")
})

test("checkpoint unsalted-hash residual is documented where users read it", async () => {
  for (const file of ["AGENTS.md", "README.md", "SECURITY.md"]) {
    const text = await readFile(new URL(`../../${file}`, import.meta.url), "utf8")
    expect(text.toLowerCase()).toContain("unsalted")
    expect(text.toLowerCase()).toContain("dictionary")
  }
})
