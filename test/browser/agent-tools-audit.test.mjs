// Tool-loop adversarial audit (lane/agent-tools): schema bounds
// (128 tools / 262144 schema bytes), marker parsing, malformed and
// partial calls, unknown tools, tool-error results, the bounded
// repair loop, uncertain-turn no-resend, long-result chunking and
// monitor tool particles vs ground truth. Synthetic answers only;
// no website traffic, nothing resent.
import { test, expect } from "bun:test"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  normalizeToolRequest, classifySiteToolResponse, toolCallInstructions,
  toolCallInstructionsFor, toolCallReminderInstructions,
  toolPolicySchemaHash, toolCallRepairPrompt, toolResultDelivery,
  MAX_TOOL_COUNT, MAX_TOOL_SCHEMA_BYTES,
  TOOL_CALL_OPEN as OPEN, TOOL_CALL_CLOSE as CLOSE
} from "../../src/browser/tool-calls.mjs"
import {
  parseToolResultChunkAck, toolResultChunkAckLine, verifyChunkReassembly,
  chunkToolResult
} from "../../src/browser/tool-result-chunking.mjs"
import { sanitizeBugEvent, recordBugOperation }
  from "../../src/browser/bug-monitor.mjs"

const tool = (name, properties = {}, required = [], description = "") => ({
  type: "function",
  function: { name, description, parameters: {
    type: "object", properties, required, additionalProperties: false } }
})
const policy = () => normalizeToolRequest({ tools: [
  tool("read_file", { path: { type: "string" } }, ["path"]),
  tool("write_file", { path: { type: "string" },
    content: { type: "string" } }, ["path", "content"])
] })
const env = (body) => `${OPEN}\n${body}\n${CLOSE}`
const call = (name, args) => env(JSON.stringify({ name, arguments: args }))
const valid = call("read_file", { path: "a.txt" })
const malformed = env('{"name":"read_file","arguments":{path}}')

test("schema bounds: 128 tools pass, 129 and >262144 schema bytes refuse precise", () => {
  const many = (n) => Array.from({ length: n }, (_, i) => tool(`t${i}`))
  expect(normalizeToolRequest({ tools: many(MAX_TOOL_COUNT) }).tools)
    .toHaveLength(128)
  let error
  try { normalizeToolRequest({ tools: many(129) }) } catch (e) { error = e }
  expect(error.code).toBe("BROWSER_TOOL_SCHEMA_INVALID")
  expect(error.boundDetail).toBe("tools:129>128")
  // Total bound: many individually-small schemas still refuse.
  error = null
  try {
    normalizeToolRequest({ tools: Array.from({ length: 128 }, (_, i) =>
      tool(`t${i}`, { x: { type: "string",
        description: "a".repeat(3000) } })) })
  } catch (e) { error = e }
  expect(error.boundDetail).toBe(`schema-bytes:total>${MAX_TOOL_SCHEMA_BYTES}`)
  // A policy assembled around normalize cannot instruct/hash/remind
  // past the same bounds, and malformed shapes fail coded, not raw.
  const huge = { enabled: true, tools: [
    tool("read_file", {}, [], "x".repeat(1_000_000))] }
  for (const fn of [toolCallInstructions, toolCallReminderInstructions,
    toolPolicySchemaHash, toolCallInstructionsFor])
    expect(() => fn(huge)).toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  const broken = { enabled: true, tools: [{ type: "function" }] }
  expect(() => toolCallInstructions(broken))
    .toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  expect(classifySiteToolResponse(valid, broken).reason).toBe("unknown-tool")
})

test("schema: description truncation never splits a surrogate pair", () => {
  const description = "a".repeat(15_999) + "\u{1F600}" + "b".repeat(100)
  const p = normalizeToolRequest({ tools: [tool("read_file", {}, [], description)] })
  const truncated = p.tools[0].function.description
  expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(truncated)).toBe(false)
  expect(toolCallInstructions(p)).not.toContain("\\ud83d")
})

test("schema: unsatisfiable required+additionalProperties:false repairs as schema-conflict", () => {
  // required "extra" is also forbidden by additionalProperties:false:
  // no call can satisfy it, but the schema stays accepted (a prose
  // final can complete the turn) and the repair names the conflict
  // instead of alternating missing/unexpected blame on the model.
  const p = normalizeToolRequest({ tools: [
    tool("read_file", { path: { type: "string" } }, ["path", "extra"])] })
  const classified = classifySiteToolResponse(
    call("read_file", { path: "a", extra: 1 }), p)
  expect(classified).toMatchObject({ kind: "repair",
    reason: "arguments-invalid" })
  expect(classified.issues).toContain("schema-conflict:extra")
  expect(toolCallRepairPrompt(classified, p, 1))
    .toContain("schema conflict in the tool definition")
  const patterned = tool("read_file", { path: { type: "string" } },
    ["path", "extra"])
  patterned.function.parameters.patternProperties = { "^extra$": {} }
  const pp = normalizeToolRequest({ tools: [patterned] })
  expect(classifySiteToolResponse(
    call("read_file", { path: "a", extra: 1 }), pp).kind).toBe("tool-call")
})

test("marker parsing: exact envelope only; drift/partial/parallel repair, quoted text stays text", () => {
  const p = policy()
  const kind = (text) => classifySiteToolResponse(text, p)
  expect(kind(valid).kind).toBe("tool-call")
  // Marker text inside a JSON string argument is data.
  expect(kind(call("write_file", { path: "a",
    content: `${OPEN} x ${CLOSE}` })).kind).toBe("tool-call")
  expect(kind(`Here:\n${valid}`)).toMatchObject(
    { kind: "repair", reason: "malformed-envelope" })
  expect(kind(`${valid}\nDone`)).toMatchObject(
    { kind: "repair", reason: "malformed-envelope" })
  expect(kind(`${valid}\nand\n${valid}`)).toMatchObject(
    { kind: "repair", reason: "multiple-calls" })
  expect(kind(env('{"name":"read_file","arguments":{"path":"a"')))
    .toMatchObject({ kind: "repair", reason: "truncated-envelope" })
  expect(kind(`${OPEN}\n{"name":"read_file","arguments":{"path":"a.txt"}}`))
    .toMatchObject({ kind: "repair", reason: "truncated-envelope" })
  expect(kind(env('{"name":"read_file","name":"write_file","arguments":{}}')))
    .toMatchObject({ kind: "repair", reason: "malformed-envelope" })
  expect(kind("```\n" + valid + "\n```")).toMatchObject(
    { kind: "repair", reason: "fenced-call" })
  expect(kind(`The marker ${OPEN} starts a call.`).kind).toBe("text")
  expect(kind(`[[MULTIVERSE_TOOL_CALL]]\n{"name":"read_file","arguments":{"path":"a"}}\n[[/MULTIVERSE_TOOL_CALL]]`).kind)
    .not.toBe("tool-call")
  expect(kind(`${OPEN}\n{"name":"read_file","arguments":{"path":"a"}}\n[[/MULTIVERSE_TOOL_CALL]]`))
    .toMatchObject({ kind: "repair" })
})

test("unknown and too-large calls repair with the listed name/schema, never execute", () => {
  const p = policy()
  const unknown = classifySiteToolResponse(
    call("reed_file", { path: "a" }), p)
  expect(unknown).toMatchObject({ kind: "repair", reason: "unknown-tool",
    code: "BROWSER_TOOL_CALL_NOT_ALLOWED" })
  expect(toolCallRepairPrompt(unknown, p, 1))
    .toContain('The closest listed tool is "read_file"')
  // Oversize listed call keeps its name so the repair resends that
  // one schema and a filled template; oversize unknown stays nameless
  // (model text is never interpolated into the repair prompt).
  const big = classifySiteToolResponse(
    call("write_file", { path: "a", content: "x".repeat(129_000) }), p)
  expect(big).toMatchObject({ kind: "repair", reason: "too-large",
    toolName: "write_file" })
  const repair = toolCallRepairPrompt(big, p, 1, { includeToolSchema: true })
  expect(repair).toContain("Schema for write_file")
  expect(repair).toContain('"name":"write_file"')
  const bigUnknown = classifySiteToolResponse(
    call("nope_tool", { content: "x".repeat(129_000) }), p)
  expect(bigUnknown.reason).toBe("too-large")
  expect(bigUnknown.toolName).toBeUndefined()
})

test("tool-error results frame as ERROR for is_error, isError and status spellings", () => {
  for (const extra of [{ is_error: true }, { isError: true },
    { status: "error" }]) {
    const delivery = toolResultDelivery(
      [{ role: "tool", tool_call_id: "call_1", name: "read_file",
        content: "disk full", ...extra }], "call_1", "read_file")
    expect(delivery.failed).toBe(true)
    expect(delivery.prompt).toContain("Tool status: ERROR")
  }
  const ok = toolResultDelivery(
    [{ role: "tool", tool_call_id: "call_1", name: "read_file",
      content: "fine" }], "call_1", "read_file")
  expect(ok.failed).toBe(false)
  expect(ok.prompt).not.toContain("Tool status: ERROR")
})

test("long results chunk within byte bounds; ack is exact; spill beyond chunking", () => {
  const delivery = toolResultDelivery(
    [{ role: "tool", tool_call_id: "call_1", name: "read_file",
      content: "x".repeat(200_000), is_error: true }], "call_1", "read_file")
  expect(delivery.kind).toBe("chunked")
  expect(delivery.manifest.partCount).toBe(3)
  for (const prompt of delivery.prompts) {
    expect(Buffer.byteLength(prompt, "utf8")).toBeLessThanOrEqual(96_000)
    expect(prompt).toContain("Tool status: ERROR")
  }
  const ack = toolResultChunkAckLine(delivery.manifest, 1)
  expect(parseToolResultChunkAck(ack, delivery.manifest))
    .toEqual({ kind: "ack", part: 1 })
  expect(() => parseToolResultChunkAck(
    ack.replace("MAXROUTER", "MULTIVERSE"), delivery.manifest))
    .toThrow("BROWSER_TOOL_RESULT_ACK_INVALID")
  expect(() => parseToolResultChunkAck(`${ack} thanks`, delivery.manifest))
    .toThrow("BROWSER_TOOL_RESULT_ACK_INVALID")
  expect(() => parseToolResultChunkAck(
    ack.replace("part=1", "part=01"), delivery.manifest))
    .toThrow("BROWSER_TOOL_RESULT_ACK_INVALID")
  // Persian text sizes in UTF-8 bytes and reassembles exactly.
  const persian = "\u0633\u0644\u0627\u0645 ".repeat(30_000)
  const chunked = chunkToolResult(persian,
    { toolName: "read_file", callId: "call_1", failed: false })
  expect(verifyChunkReassembly(chunked.manifest,
    chunked.parts.map((part) => part.payload))).toBe(persian)
  let error
  try {
    toolResultDelivery([{ role: "tool", tool_call_id: "call_1",
      name: "read_file", content: "x".repeat(8_000_001) }],
      "call_1", "read_file")
  } catch (e) { error = e }
  expect(error.code).toBe("BROWSER_TOOL_RESULT_SPILL_REQUIRED")
})

// --- runtime loop fixtures (synthetic sendTurn, monitor sink) ---
let fixtureSeq = 0
async function fixture(answers) {
  const runtime = new BrowserRuntime("gemma")
  const pool = runtime.pool("11111111-4111-4111-8111-111111111111")
  const page = { isClosed: () => false }
  const entry = await pool.create(page, {
    key: `agent-tools-${++fixtureSeq}`, agent: "", model: "ui-x",
    keys: ["k1"] })
  entry.busy = true
  const sends = [], events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  runtime.sendTurn = async (_page, options) => {
    sends.push(options)
    const answer = answers[sends.length - 1]
    if (answer instanceof Error) {
      entry.submitted = answer.notDispatched !== true
      throw answer
    }
    entry.submitted = true
    if (answer === undefined) throw new Error("fixture exhausted")
    return answer
  }
  const run = (extra = {}) => runtime.completeToolTurn({
    page, pool, entry, keys: ["k1"], prompt: "read a.txt",
    toolPolicy: policy(),
    sendOptions: { timeoutMs: 10_000, expectedModel: null }, ...extra })
  const toolEvents = () => events.filter((e) => e.operation === "tool-loop")
  return { runtime, pool, page, entry, sends, events, run, toolEvents }
}

test("repair loop: unknown -> valid in one repair; monitor particle matches ground truth", async () => {
  const fx = await fixture([call("reed_file", { path: "a" }), valid])
  try {
    const result = await fx.run()
    expect(result.toolCall.function.name).toBe("read_file")
    expect(fx.sends).toHaveLength(2)
    expect(fx.sends[1].prompt).toContain("No tool was executed")
    const terminal = fx.toolEvents().at(-1)
    expect(terminal).toMatchObject({ stage: "tool-call",
      outcome: "succeeded",
      counts: { tools: 2, dispatchCount: 2, sends: 2, repairCount: 1,
        markerRepairs: 1, guardRepairs: 0, ackRepairs: 0 },
      detail: { toolLoop: { stage: "marker-repair", outcome: "succeeded" } } })
  } finally { await fx.runtime.dispose() }
})

test("repair exhaustion: bounded sends, terminal particle names repairs and stage", async () => {
  const fx = await fixture([malformed, malformed, malformed])
  try {
    await expect(fx.run()).rejects.toThrow("BROWSER_TOOL_CALL_INVALID")
    expect(fx.sends).toHaveLength(3)
    const terminal = fx.toolEvents().at(-1)
    expect(terminal).toMatchObject({ outcome: "failed",
      error: { code: "BROWSER_TOOL_CALL_INVALID" },
      retry: { dispatched: true, safety: "unsafe", automaticRetry: false },
      counts: { dispatchCount: 3, sends: 3, repairCount: 2,
        markerRepairs: 2, guardRepairs: 0, ackRepairs: 0 },
      detail: { toolLoop: { stage: "marker-repair", outcome: "failed" } } })
  } finally { await fx.runtime.dispose() }
})

test("uncertain turn is never resent on re-entry; particle says uncertain/do-not-resend", async () => {
  const uncertain = new Error("BROWSER_TURN_UNCERTAIN")
  uncertain.dispatchAttempted = true
  const fx = await fixture([uncertain, valid])
  try {
    await expect(fx.run()).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    await expect(fx.run()).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(fx.sends).toHaveLength(1)
    const terminal = fx.toolEvents().at(-1)
    expect(terminal).toMatchObject({ outcome: "uncertain",
      retry: { dispatched: true, safety: "unsafe", automaticRetry: false },
      counts: { dispatchCount: 1, sends: 1, repairCount: 0 },
      detail: { cause: "uncertain-dispatch",
        nextAction: "do-not-resend-check-site-tab",
        toolLoop: { stage: "host", outcome: "uncertain" } } })
  } finally { await fx.runtime.dispose() }
})

test("proven not-dispatched repair resumes the repair item, not the host prompt", async () => {
  const blocked = new Error("BROWSER_CAPTCHA_REQUIRED")
  blocked.notDispatched = true
  const fx = await fixture([malformed, blocked, valid])
  try {
    await expect(fx.run()).rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
    const result = await fx.run()
    expect(result.toolCall.function.name).toBe("read_file")
    expect(fx.sends).toHaveLength(3)
    expect(fx.sends[2].prompt).toContain("No tool was executed")
    expect(fx.sends[2].prompt).not.toBe("read a.txt")
  } finally { await fx.runtime.dispose() }
})

test("chunked error result: ack repair wording, ack counts and stage in monitor", async () => {
  const content = "disk full\n" + "x".repeat(200_000)
  const delivery = toolResultDelivery(
    [{ role: "tool", tool_call_id: "call_1", name: "read_file",
      content, isError: true }], "call_1", "read_file")
  expect(delivery.failed).toBe(true)
  const ack = (part) => toolResultChunkAckLine(delivery.manifest, part)
  const fx = await fixture(["not an ack", ack(1), ack(2), valid])
  try {
    const result = await fx.run({ prompt: delivery.prompts[0],
      toolResultDelivery: delivery, toolResultContent: content,
      instructions: "INSTR" })
    expect(result.toolCall.function.name).toBe("read_file")
    expect(fx.sends).toHaveLength(4)
    // The tool DID execute; the ack repair must not claim otherwise.
    expect(fx.sends[1].prompt).toContain("delivery is not complete yet")
    expect(fx.sends[1].prompt).not.toContain("No tool was executed")
    const terminal = fx.toolEvents().at(-1)
    expect(terminal).toMatchObject({ outcome: "succeeded",
      counts: { dispatchCount: 4, sends: 4, repairCount: 1,
        markerRepairs: 0, guardRepairs: 0, ackRepairs: 1 },
      detail: { toolLoop: { stage: "chunk-final", outcome: "succeeded" } } })
  } finally { await fx.runtime.dispose() }
})

test("recordBugOperation dynamic callbacks cannot replace the outcome", async () => {
  const events = []
  const record = async (event) => { events.push(sanitizeBugEvent(event)) }
  const boom = () => { throw new Error("callback boom") }
  await expect(recordBugOperation(record,
    { site: "gemma", operation: "tool-loop", stage: "tool-turn" },
    async () => { throw new Error("BROWSER_TOOL_CALL_INVALID") },
    { errorCounts: boom, errorDetail: boom }))
    .rejects.toThrow("BROWSER_TOOL_CALL_INVALID")
  expect(events.at(-1)).toMatchObject({ outcome: "failed",
    error: { code: "BROWSER_TOOL_CALL_INVALID" } })
})
