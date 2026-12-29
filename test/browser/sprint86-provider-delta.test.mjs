// Delta hand-offs from core-runtime/accounts lanes: C8/C16/C17/C19/
// C21/C22/C28/C30/C31/G3/G14/H24-9/H24-10/P13 + chunking C10.
import { test, expect } from "bun:test"
import { normalizeToolRequest, classifySiteToolResponse, toolResultPrompt, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { createAgentGuardState, observeToolCall, observeToolResult, detectProseActionClaim } from "../../src/browser/agent-guards.mjs"
import { planCompaction, accountBudget } from "../../src/browser/compaction.mjs"
import { chunkToolResult, buildSpillToolResultPrompt } from "../../src/browser/tool-result-chunking.mjs"
import { createClaim, serializeClaims, markerFailedOf } from "../../src/browser/model-tests.mjs"

const policy = normalizeToolRequest({ tools: [
  { type: "function", function: { name: "read_file", description: "r",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "edit_file", description: "e",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"] } } }
] })

test("C8 intervening call does not reset identical write loop", () => {
  let state = createAgentGuardState()
  let decision
  for (let i = 0; i < 6; i++) {
    const out = observeToolCall(state,
      { name: "edit_file", arguments: { path: "x", content: "1" } }, { policy })
    decision = out.decision
    if (decision.action !== "allow") break
    state = observeToolResult(out.state, { content: "done" }).state
    const read = observeToolCall(state,
      { name: "read_file", arguments: { path: `y${i}` } }, { policy })
    state = observeToolResult(read.state, { content: `data${i}` }).state
  }
  expect(decision.action).toBe("repair")
  expect(decision.reason).toBe("repeated-identical-call")
})

test("C28 prose claim mid-answer is scanned", () => {
  const text = `${"word ".repeat(30000)}I edited the file. ${"word ".repeat(30000)}`
  expect(detectProseActionClaim(text, { policy, toolCallsCompleted: 0 }).kind)
    .toBe("repair")
})

test("H24-10 duplicate/lossy/missing guard arguments refused", () => {
  expect(() => observeToolCall(createAgentGuardState(),
    { name: "read_file", arguments: '{"path":"a","path":"b"}' }, { policy }))
    .toThrow(/duplicate JSON key/)
  expect(() => observeToolCall(createAgentGuardState(),
    { name: "read_file", arguments: '{"path":9007199254740993}' }, { policy }))
    .toThrow(/lossy integer/)
  expect(() => observeToolCall(createAgentGuardState(),
    { name: "read_file" }, { policy })).toThrow(/arguments are missing/)
})

test("C16 constructor argument/schema names usable", () => {
  const normalized = normalizeToolRequest({ tools: [{ type: "function",
    function: { name: "t", description: "", parameters: { type: "object",
      properties: { constructor: { type: "string" } }, required: ["constructor"] } } }] })
  expect(normalized.tools.length).toBe(1)
  const classified = classifySiteToolResponse(
    `${TOOL_CALL_OPEN}{"name":"read_file","arguments":{"constructor":1,"path":"x"}}${TOOL_CALL_CLOSE}`,
    policy)
  expect(classified.kind).toBe("tool-call")
})

test("H24-9 schema -0/symbol/getter refused, parameters snapshotted", () => {
  const wrap = (parameters) => () => normalizeToolRequest({ tools: [
    { type: "function", function: { name: "t", description: "", parameters } }] })
  expect(wrap({ type: "object", properties: { a: { default: -0 } } })).toThrow()
  const symbolled = { type: "object", properties: {} }
  symbolled[Symbol("s")] = 1
  expect(wrap(symbolled)).toThrow()
  const parameters = { type: "object", properties: { a: { type: "string" } } }
  const normalized = normalizeToolRequest({ tools: [
    { type: "function", function: { name: "t", description: "", parameters } }] })
  parameters.properties.a.type = "number"
  expect(normalized.tools[0].function.parameters.properties.a.type).toBe("string")
})

test("C31 marker-shaped tool call id refused", () => {
  expect(() => toolResultPrompt(
    [{ role: "tool", tool_call_id: TOOL_CALL_OPEN, content: "ok" }],
    TOOL_CALL_OPEN, "read_file")).toThrow(/BROWSER_TOOL_RESULT_INVALID/)
})

test("C21 late system message is not hoisted", () => {
  const messages = [{ role: "user", content: `u0 ${"x".repeat(300)}` },
    { role: "system", content: "late sys" },
    ...Array.from({ length: 20 }, (_, i) =>
      ({ role: "user", content: `m${i} ${"x".repeat(300)}` }))]
  const plan = planCompaction(messages,
    { summary: "s", force: true, keepRecentMessages: 2 })
  expect(plan.compactedMessages[0].role).toBe("user")
  expect(plan.compactedMessages.some((m) => m.content === "late sys")).toBe(false)
})

test("C22 truncated accounting reports UTF-8 bytes", () => {
  const accounting = accountBudget(Array.from({ length: 20000 },
    () => ({ role: "user", content: "\u00e9".repeat(300) })))
  expect(accounting.truncated).toBe(true)
  expect(accounting.contentBytes).toBe(6_000_000)
  expect(accounting.contentChars).toBe(3_000_000)
})

test("C10 oversized grapheme cluster chunks byte-exact", () => {
  const content = `a${"\u0301".repeat(5000)}`
  const result = chunkToolResult(content,
    { toolName: "read_file", callId: "c1", maxPromptBytes: 4096, maxParts: 64 })
  expect(result.parts.map((part) => part.payload).join("")).toBe(content)
})

test("G14 delivery id binds segmentation", () => {
  const content = "x".repeat(10000)
  const a = chunkToolResult(content,
    { toolName: "read_file", callId: "c1", maxPromptBytes: 4096 })
  const b = chunkToolResult(content,
    { toolName: "read_file", callId: "c1", maxPromptBytes: 8192 })
  expect(a.manifest.deliveryId).not.toBe(b.manifest.deliveryId)
})

test("C30 spill fits the small bound the planner directs to", () => {
  const prompt = buildSpillToolResultPrompt({
    content: "x".repeat(10000), toolName: "read_file", callId: "c1",
    maxPromptBytes: 1024, spill: { locator: "spill://x" } })
  expect(Buffer.byteLength(prompt, "utf8")).toBeLessThanOrEqual(1024)
  expect(prompt).toContain("spill://x")
  expect(prompt).toContain("omitted")
})

test("P13 duplicate serialize and non-contiguous tiers refused, tie keeps latch", () => {
  const claim = createClaim({ site: "duckai", model: "m", auth: "guest" }, { now: 1000 })
  expect(() => serializeClaims([claim, claim], { now: 2000 }))
    .toThrow(/duplicate claim identity/)
  const forged = createClaim({ site: "duckai", model: "m", auth: "guest" }, { now: 1000 })
  forged.tiers = { 4: { status: "pass", at: 1000, expiresAt: 1000 + 86400000, evidence: {} } }
  forged.markerFailure = { at: 500, code: "X" }
  expect(() => serializeClaims([forged], { now: 2000 }))
    .toThrow(/not contiguous/)
  expect(markerFailedOf(forged, { now: 2000 })).toBe(true)
})
