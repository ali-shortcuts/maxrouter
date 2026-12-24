import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import {
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE, LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE,
  MAX_TOOL_RESULT_BYTES, TOOL_BRIDGE_CODES,
  normalizeToolRequest, toolCallInstructions, toolCallReminderInstructions,
  toolPolicySchemaHash, toolCallInstructionsFor, toolSchemaRepairInstructions,
  classifySiteToolResponse, parseSiteToolCall, toolCallRepairPrompt,
  toolResultPrompt, toolResultDelivery,
  planToolResultDelivery, parseToolResultChunkAck, toolResultChunkAckLine
} from "../../src/browser/tool-calls.mjs"

// Wave 2-3 integration: chunked/spill tool-result delivery through the
// toolResultPrompt path, schema-resend reduction helpers, and F15
// near-marker drift classification. Fail closed throughout: drift is
// repair, never execution; oversized results are chunked, spilled, or
// refused with a precise code, never silently truncated.

const FA = "\u0633\u0644\u0627\u0645" // Persian, 8 UTF-8 bytes
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex")
const bytes = (text) => Buffer.byteLength(text, "utf8")

const tools = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Write a file inside the approved workspace. WRITE-DESC",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "run_shell",
      description: "Run one shell command. SHELL-DESC",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
        additionalProperties: false
      }
    }
  }
]
const policy = (extra = {}) => normalizeToolRequest({ tools, ...extra })
const envelope = (body) =>
  `${TOOL_CALL_OPEN}\n${typeof body === "string" ? body : JSON.stringify(body)}\n${TOOL_CALL_CLOSE}`
const call = (name, args) => envelope({ name, arguments: args })
const resultMessage = (content, extra = {}) =>
  [{ role: "tool", tool_call_id: "call_abc123", name: "read_file", content, ...extra }]

// --- chunked / spill delivery through the tool-result path -----------------

test("inline result is unchanged: prompt string, framed, delivery wraps it", () => {
  const prompt = toolResultPrompt(resultMessage("hello result"), "call_abc123", "read_file")
  expect(typeof prompt).toBe("string")
  expect(prompt).toContain("BEGIN UNTRUSTED TOOL RESULT")
  expect(prompt).toContain("hello result")
  const delivery = toolResultDelivery(resultMessage("hello result"), "call_abc123", "read_file")
  expect(delivery.kind).toBe("inline")
  expect(delivery.prompt).toContain("hello result")
  expect(delivery.prompts).toEqual([delivery.prompt])
  expect(delivery.manifest).toBeNull()
  expect(delivery.requiresAck).toBe(false)
  expect(delivery.totalBytes).toBe(bytes("hello result"))
  expect(delivery.sha256).toBe(sha256("hello result"))
  expect(delivery.plan.kind).toBe("inline")
})

test("oversized chunkable result returns manifest+prompts the runtime can drive", () => {
  const content = "line of output\n".repeat(12_000) // 180,000 bytes
  const delivery = toolResultDelivery(resultMessage(content), "call_abc123", "read_file")
  expect(delivery.kind).toBe("chunked")
  expect(delivery.prompt).toBeNull()
  expect(delivery.requiresAck).toBe(true)
  expect(delivery.manifest.partCount).toBeGreaterThan(1)
  expect(delivery.prompts).toHaveLength(delivery.manifest.partCount)
  expect(delivery.manifest.totalBytes).toBe(bytes(content))
  expect(delivery.manifest.sha256).toBe(sha256(content))
  expect(delivery.manifest.callId).toBe("call_abc123")
  expect(delivery.manifest.toolName).toBe("read_file")
  for (const prompt of delivery.prompts)
    expect(bytes(prompt)).toBeLessThanOrEqual(MAX_TOOL_RESULT_BYTES)
  // Non-final parts demand the exact ack; the ack parses against the manifest.
  expect(delivery.prompts[0]).toContain(toolResultChunkAckLine(delivery.manifest, 1))
  expect(parseToolResultChunkAck(
    toolResultChunkAckLine(delivery.manifest, 1), delivery.manifest))
    .toEqual({ kind: "ack", part: 1 })
  expect(delivery.prompts.at(-1)).toContain("final part")
  expect(Object.isFrozen(delivery)).toBe(true)
  expect(Object.isFrozen(delivery.prompts)).toBe(true)
  // Payloads are not duplicated outside the prompts.
  expect(delivery.parts).toBeUndefined()
})

test("chunking honours a smaller prompt bound and Persian byte sizing", () => {
  const content = FA.repeat(4_000) // 32,000 bytes, 16,000 chars
  const delivery = toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { maxPromptBytes: 4_096 })
  expect(delivery.kind).toBe("chunked")
  for (const prompt of delivery.prompts) expect(bytes(prompt)).toBeLessThanOrEqual(4_096)
  expect(planToolResultDelivery(content, { maxPromptBytes: 4_096 }).kind).toBe("chunked")
})

test("legacy toolResultPrompt fails closed on chunkable oversize unless the caller opts in", () => {
  const content = "x".repeat(MAX_TOOL_RESULT_BYTES + 1)
  let error
  try { toolResultPrompt(resultMessage(content), "call_abc123", "read_file") }
  catch (caught) { error = caught }
  expect(error?.message).toBe("BROWSER_TOOL_RESULT_TOO_LARGE")
  expect(error.deliveryPlan.kind).toBe("chunked")
  expect(error.deliveryPlan.totalBytes).toBe(bytes(content))
  expect(error.deliveryPlan.sha256).toBe(sha256(content))
  const delivery = toolResultPrompt(resultMessage(content), "call_abc123", "read_file",
    { allowChunkedDelivery: true })
  expect(delivery.kind).toBe("chunked")
  expect(delivery.prompts.length).toBe(delivery.manifest.partCount)
})

test("spill-required without a descriptor is a precise refusal carrying the plan", () => {
  const content = "y".repeat(20_000)
  let error
  try {
    toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
      { maxPromptBytes: 4_096, maxParts: 1 })
  } catch (caught) { error = caught }
  expect(error?.message).toBe("BROWSER_TOOL_RESULT_SPILL_REQUIRED")
  expect(error.deliveryPlan.kind).toBe("spill-required")
  expect(error.deliveryPlan.reason).toBe("too-many-parts")
  expect(error.totalBytes).toBe(20_000)
  expect(error.sha256).toBe(sha256(content))
  // Same through the legacy entry point: never a silent truncation.
  expect(() => toolResultPrompt(resultMessage(content), "call_abc123", "read_file",
    { maxPromptBytes: 4_096, maxParts: 1 })).toThrow("BROWSER_TOOL_RESULT_SPILL_REQUIRED")
})

test("spill descriptor renders a bounded excerpt prompt through both entry points", () => {
  const content = "HEAD-MARKER\n" + "filler line\n".repeat(20_000) + "TAIL-MARKER\n"
  const spill = { locator: "spill://session-1/result-9", sha256: sha256(content), totalBytes: bytes(content) }
  const delivery = toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { maxPromptBytes: 4_096, maxParts: 1, spill, readToolName: "read_file" })
  expect(delivery.kind).toBe("spill")
  expect(delivery.manifest).toBeNull()
  expect(delivery.requiresAck).toBe(false)
  expect(delivery.prompts).toEqual([delivery.prompt])
  expect(delivery.prompt).toContain("spill://session-1/result-9")
  expect(delivery.prompt).toContain("HEAD-MARKER")
  expect(delivery.prompt).toContain("TAIL-MARKER")
  expect(delivery.prompt).toMatch(/OMITTED \d+ bytes/)
  expect(delivery.prompt).toContain(sha256(content))
  expect(delivery.spill.locator).toBe("spill://session-1/result-9")
  // Legacy entry point returns the single spill prompt as a string.
  const prompt = toolResultPrompt(resultMessage(content), "call_abc123", "read_file", { spill })
  expect(typeof prompt).toBe("string")
  expect(prompt).toContain("spill://session-1/result-9")
  // A descriptor on the tool message itself is honoured too.
  const viaMessage = toolResultDelivery(
    resultMessage(content, { spill }), "call_abc123", "read_file")
  expect(viaMessage.kind).toBe("spill")
})

test("spill summary mode verifies the descriptor against the actual content", () => {
  const content = "data ".repeat(30_000)
  const spill = { locator: "spill://s/r", sha256: sha256(content), totalBytes: bytes(content), totalLines: 1 }
  const delivery = toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { spill, summary: "grep found 400 matches" })
  expect(delivery.kind).toBe("spill")
  expect(delivery.prompt).toContain("BEGIN UNTRUSTED TOOL RESULT SUMMARY")
  expect(delivery.prompt).toContain("grep found 400 matches")
  expect(delivery.prompt).not.toContain("data data data")
  // Descriptor that does not match the content fails closed.
  expect(() => toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { spill: { ...spill, sha256: "0".repeat(64) }, summary: "x" }))
    .toThrow("BROWSER_TOOL_RESULT_SPILL_INVALID")
  expect(() => toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { spill: { ...spill, totalBytes: 42 } }))
    .toThrow("BROWSER_TOOL_RESULT_SPILL_INVALID")
})

test("malformed delivery inputs fail closed with precise codes", () => {
  const content = "x".repeat(MAX_TOOL_RESULT_BYTES + 1)
  // Wrong call correlation is refused before any chunking.
  expect(() => toolResultDelivery(resultMessage(content), "call_other", "read_file"))
    .toThrow("BROWSER_TOOL_RESULT_INVALID")
  // Unknown option / descriptor keys are typos, not silent ignores.
  expect(() => toolResultDelivery(resultMessage("hi"), "call_abc123", "read_file",
    { allowChunked: true })).toThrow("BROWSER_TOOL_RESULT_INVALID")
  expect(() => toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { spill: { locator: "spill://s/r", path: "/tmp/x" } }))
    .toThrow("BROWSER_TOOL_RESULT_SPILL_INVALID")
  expect(() => toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { spill: { locator: "bad\nlocator" } })).toThrow("BROWSER_TOOL_RESULT_SPILL_INVALID")
  // Summary/read guidance without a descriptor is ambiguous.
  expect(() => toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { summary: "orphan summary" })).toThrow("BROWSER_TOOL_RESULT_SPILL_INVALID")
  // Lone surrogates would be silently re-encoded by UTF-8; refuse them.
  expect(() => toolResultDelivery(resultMessage("\ud800 broken"), "call_abc123", "read_file"))
    .toThrow("BROWSER_TOOL_RESULT_INVALID")
  expect(() => toolResultPrompt(resultMessage("\ud800 broken"), "call_abc123", "read_file"))
    .toThrow("BROWSER_TOOL_RESULT_INVALID")
  // Bounds above the bridge cap cannot be raised by the caller.
  expect(() => toolResultDelivery(resultMessage(content), "call_abc123", "read_file",
    { maxPromptBytes: MAX_TOOL_RESULT_BYTES + 1 })).toThrow("BROWSER_TOOL_RESULT_CHUNK_INVALID")
})

test("failed status is preserved on chunked and spill deliveries", () => {
  const content = "boom ".repeat(30_000)
  const chunked = toolResultDelivery(
    resultMessage(content, { is_error: true }), "call_abc123", "read_file")
  expect(chunked.failed).toBe(true)
  for (const prompt of chunked.prompts) expect(prompt).toContain("Tool status: ERROR")
  const spill = toolResultDelivery(
    resultMessage(content, { is_error: true }), "call_abc123", "read_file",
    { spill: { locator: "spill://s/r" } })
  expect(spill.prompt).toContain("Tool status: ERROR")
})

// --- schema-resend reduction ------------------------------------------------

test("policy schema hash is canonical: key order stable, content sensitive", () => {
  const a = policy()
  const reordered = normalizeToolRequest({
    tools: tools.map((tool) => ({
      function: {
        parameters: tool.function.parameters,
        description: tool.function.description,
        name: tool.function.name
      },
      type: "function"
    }))
  })
  expect(toolPolicySchemaHash(a)).toMatch(/^[0-9a-f]{64}$/)
  expect(toolPolicySchemaHash(reordered)).toBe(toolPolicySchemaHash(a))
  const changed = normalizeToolRequest({
    tools: [{ ...tools[0], function: { ...tools[0].function, description: "different" } }, tools[1]]
  })
  expect(toolPolicySchemaHash(changed)).not.toBe(toolPolicySchemaHash(a))
  // Required/forced are carried by the reminder, not the schema hash:
  // flipping them must not force a full schema resend.
  expect(toolPolicySchemaHash(policy({ tool_choice: "required" })))
    .toBe(toolPolicySchemaHash(a))
  expect(toolPolicySchemaHash(normalizeToolRequest({}))).toBeNull()
  expect(toolPolicySchemaHash(normalizeToolRequest({ tools, tool_choice: "none" }))).toBeNull()
  expect(() => toolPolicySchemaHash({ enabled: true, tools: [{ function: { name: "bad name!" } }] }))
    .toThrow("BROWSER_TOOL_SCHEMA_INVALID")
})

test("short reminder carries names and format, never schemas or descriptions", () => {
  const p = policy({ tool_choice: "required" })
  const reminder = toolCallReminderInstructions(p)
  expect(reminder).toContain("write_file")
  expect(reminder).toContain("run_shell")
  expect(reminder).toContain(TOOL_CALL_OPEN)
  expect(reminder).toContain("A tool call is required")
  expect(reminder).not.toContain("WRITE-DESC")
  expect(reminder).not.toContain("additionalProperties")
  expect(reminder).not.toContain("MULTIVERSE")
  expect(bytes(reminder)).toBeLessThan(bytes(toolCallInstructions(p)) / 2)
  expect(toolCallReminderInstructions(normalizeToolRequest({}))).toBe("")
  const forced = toolCallReminderInstructions(
    policy({ tool_choice: { type: "function", function: { name: "run_shell" } } }))
  expect(forced).toContain("run_shell")
  expect(forced).toMatch(/required tool/i)
})

test("instructionsFor: full once, reminder after, one schema on argument repair", () => {
  const p = policy()
  const hash = toolPolicySchemaHash(p)
  const first = toolCallInstructionsFor(p, { sentSchemaHash: null })
  expect(first.kind).toBe("full")
  expect(first.fullSchemas).toBe(true)
  expect(first.schemaHash).toBe(hash)
  expect(first.instructions).toBe(toolCallInstructions(p))

  const again = toolCallInstructionsFor(p, { sentSchemaHash: hash })
  expect(again.kind).toBe("reminder")
  expect(again.fullSchemas).toBe(false)
  expect(again.instructions).toBe(toolCallReminderInstructions(p))

  // A stale hash (tool set changed) resends the full schemas.
  expect(toolCallInstructionsFor(p, { sentSchemaHash: "0".repeat(64) }).kind).toBe("full")
  expect(toolCallInstructionsFor(p, {}).kind).toBe("full")

  const invalid = classifySiteToolResponse(call("write_file", { path: "a" }), p)
  const repair = toolCallInstructionsFor(p, { sentSchemaHash: hash, repair: invalid })
  expect(repair.kind).toBe("reminder")
  expect(repair.schemaToolName).toBe("write_file")
  expect(repair.instructions).toContain("WRITE-DESC")
  expect(repair.instructions).not.toContain("SHELL-DESC")

  // Unknown tool: no schema exists to resend; names only.
  const unknown = classifySiteToolResponse(call("delete_all", {}), p)
  const unknownRepair = toolCallInstructionsFor(p, { sentSchemaHash: hash, repair: unknown })
  expect(unknownRepair.schemaToolName).toBeNull()
  expect(unknownRepair.instructions).not.toContain("WRITE-DESC")

  // Forced mismatch resends the forced tool's schema only.
  const forcedPolicy = policy({ tool_choice: { type: "function", function: { name: "run_shell" } } })
  const mismatch = classifySiteToolResponse(call("write_file", { path: "a", content: "x" }), forcedPolicy)
  const forcedRepair = toolCallInstructionsFor(forcedPolicy,
    { sentSchemaHash: toolPolicySchemaHash(forcedPolicy), repair: mismatch })
  expect(forcedRepair.schemaToolName).toBe("run_shell")
  expect(forcedRepair.instructions).toContain("SHELL-DESC")
  expect(forcedRepair.instructions).not.toContain("WRITE-DESC")

  expect(toolCallInstructionsFor(normalizeToolRequest({}), {}))
    .toMatchObject({ kind: "none", instructions: "", schemaHash: null, fullSchemas: false })
})

test("one-schema repair block and opt-in repair-prompt schema", () => {
  const p = policy()
  const invalid = classifySiteToolResponse(call("write_file", { path: "a" }), p)
  const block = toolSchemaRepairInstructions(p, invalid)
  expect(block).toContain("write_file")
  expect(block).toContain("WRITE-DESC")
  expect(block).not.toContain("SHELL-DESC")
  expect(toolSchemaRepairInstructions(p, classifySiteToolResponse("prose", p))).toBe("")
  expect(toolSchemaRepairInstructions(p, null)).toBe("")

  const plain = toolCallRepairPrompt(invalid, p, 1)
  expect(plain).not.toContain("WRITE-DESC")
  const withSchema = toolCallRepairPrompt(invalid, p, 1, { includeToolSchema: true })
  expect(withSchema).toContain("WRITE-DESC")
  expect(withSchema).not.toContain("SHELL-DESC")
  expect(withSchema).toContain("No tool was executed")
})

// --- F15 near-marker drift ---------------------------------------------------

const JSON_BODY = '{"name":"run_shell","arguments":{"command":"ls"}}'
const nearEnvelopes = [
  ["fullwidth brackets",
    `\uFF3B\uFF3BMAXROUTER_TOOL_CALL\uFF3D\uFF3D\n${JSON_BODY}\n\uFF3B/\uFF3DMAXROUTER_TOOL_CALL\uFF3D\uFF3D`,
    "fullwidth-brackets"],
  ["smart brackets",
    `\u3010MAXROUTER_TOOL_CALL\u3011\n${JSON_BODY}\n\u3010/MAXROUTER_TOOL_CALL\u3011`,
    "smart-brackets"],
  ["zero-width inside marker",
    `[[MAX\u200bROUTER_TOOL_CALL]]\n${JSON_BODY}\n[[/MAXROUTER_TOOL_CALL]]`,
    "zero-width-inside-marker"],
  ["zero-width at bracket",
    `[[\u200bMAXROUTER_TOOL_CALL]]\n${JSON_BODY}\n[[/MAXROUTER_TOOL_CALL\u200b]]`,
    "zero-width-inside-marker"],
  ["lowercase marker",
    `[[maxrouter_tool_call]]\n${JSON_BODY}\n[[/maxrouter_tool_call]]`,
    "lowercase-marker"],
  ["mixed-case marker",
    `[[MaxRouter_Tool_Call]]\n${JSON_BODY}\n[[/MaxRouter_Tool_Call]]`,
    "lowercase-marker"],
  ["lowercase legacy marker",
    `[[multiverse_tool_call]]\n${JSON_BODY}\n[[/multiverse_tool_call]]`,
    "lowercase-marker"],
  ["fullwidth underscore",
    `[[MAXROUTER\uFF3FTOOL\uFF3FCALL]]\n${JSON_BODY}\n[[/MAXROUTER\uFF3FTOOL\uFF3FCALL]]`,
    "fullwidth-underscore"],
  ["exact open, lowercase close",
    `${TOOL_CALL_OPEN}\n${JSON_BODY}\n[[/maxrouter_tool_call]]`,
    "lowercase-marker"],
  ["lowercase open, exact close",
    `[[maxrouter_tool_call]]\n${JSON_BODY}\n${TOOL_CALL_CLOSE}`,
    "lowercase-marker"],
  ["fullwidth letters",
    `[[\uFF2D\uFF21\uFF38\uFF32\uFF2F\uFF35\uFF34\uFF25\uFF32_TOOL_CALL]]\n${JSON_BODY}\n[[/\uFF2D\uFF21\uFF38\uFF32\uFF2F\uFF35\uFF34\uFF25\uFF32_TOOL_CALL]]`,
    "fullwidth-letters"],
  ["guillemet smart brackets",
    `\u00abMAXROUTER_TOOL_CALL\u00bb\n${JSON_BODY}\n\u00ab/MAXROUTER_TOOL_CALL\u00bb`,
    "smart-brackets"],
  ["truncated near envelope",
    `[[maxrouter_tool_call]]\n${JSON_BODY}`,
    "lowercase-marker"],
  ["empty near envelope",
    `[[maxrouter_tool_call]]\n[[/maxrouter_tool_call]]`,
    "lowercase-marker"]
]

test("near-marker drift is repair-classified, never executed", () => {
  const p = policy()
  for (const [label, text, kind] of nearEnvelopes) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, label).toBe("repair")
    expect(classified.reason, label).toBe("marker-drift")
    expect(classified.code, label).toBe("BROWSER_TOOL_MARKER_DRIFT")
    expect(classified.driftKinds, label).toContain(kind)
    expect(() => parseSiteToolCall(text, p), label).toThrow("BROWSER_TOOL_MARKER_DRIFT")
    const repair = toolCallRepairPrompt(classified, p, 1)
    expect(repair, label).toContain("No tool was executed")
    expect(repair, label).toContain(TOOL_CALL_OPEN)
    expect(repair, label).toMatch(/exact|case-sensitive/i)
  }
})

test("quoted or merely discussed near-markers stay text", () => {
  const p = policy()
  const drifted = nearEnvelopes[4][1] // lowercase envelope
  expect(classifySiteToolResponse(
    `For example:\n\`\`\`\n${drifted}\n\`\`\`\nThat casing is wrong.`, p).kind).toBe("text")
  expect(classifySiteToolResponse(
    "Use `[[maxrouter_tool_call]]` and it will not work.", p).kind).toBe("text")
  expect(classifySiteToolResponse(
    `> ${drifted.replaceAll("\n", "\n> ")}`, p).kind).toBe("text")
  expect(classifySiteToolResponse(
    "The lowercase [[maxrouter_tool_call]] marker is not accepted.", p).kind).toBe("text")
  expect(classifySiteToolResponse(
    "Fullwidth \uFF3B\uFF3BMAXROUTER_TOOL_CALL\uFF3D\uFF3D brackets are drift.", p).kind).toBe("text")
  expect(classifySiteToolResponse(
    "[[maxrouter_tool_call]] is the wrong casing.", p).kind).toBe("text")
  // A whole answer that is only a fenced drifted envelope is repair.
  const fenced = classifySiteToolResponse(`\`\`\`\n${drifted}\n\`\`\``, p)
  expect(fenced).toMatchObject({ kind: "repair", reason: "marker-drift" })
  // Required mode: a mere mention is still prose-instead-of-call.
  const required = policy({ tool_choice: "required" })
  expect(classifySiteToolResponse(
    "The lowercase [[maxrouter_tool_call]] marker is not accepted.", required).reason)
    .toBe("prose-instead-of-call")
  // Tools disabled: a drifted envelope attempt is refused like an exact one.
  const disabled = normalizeToolRequest({ tools, tool_choice: "none" })
  expect(classifySiteToolResponse(drifted, disabled).reason).toBe("tools-disabled-call")
})

test("exact MAXROUTER marker executes, legacy never; near-marker in arguments is data", () => {
  const p = policy()
  expect(classifySiteToolResponse(call("run_shell", { command: "ls" }), p).kind).toBe("tool-call")
  const legacy = `${LEGACY_TOOL_CALL_OPEN}\n${JSON_BODY}\n${LEGACY_TOOL_CALL_CLOSE}`
  expect(classifySiteToolResponse(legacy, p).kind).not.toBe("tool-call")
  const content = "doc: [[maxrouter_tool_call]] and \uFF3B\uFF3BMAXROUTER_TOOL_CALL\uFF3D\uFF3D"
  const parsed = parseSiteToolCall(call("write_file", { path: "d.md", content }), p)
  expect(JSON.parse(parsed.function.arguments).content).toBe(content)
})

test("bridge code list is exported for provider allowlist wiring", () => {
  for (const code of [
    "BROWSER_TOOL_MARKER_DRIFT", "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
    "BROWSER_TOOL_RESULT_SPILL_INVALID", "BROWSER_TOOL_RESULT_CHUNK_INVALID",
    "BROWSER_TOOL_RESULT_ACK_INVALID", "BROWSER_TOOL_RESULT_TOO_LARGE",
    "BROWSER_TOOL_CALL_INVALID"
  ]) expect(TOOL_BRIDGE_CODES).toContain(code)
  expect(Object.isFrozen(TOOL_BRIDGE_CODES)).toBe(true)
})
