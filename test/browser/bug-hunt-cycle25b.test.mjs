// Bug hunt cycle 25, fixer B regressions (cycle 24 hunter):
// H24-8 maxContains reported valid when an unproven contains item
// could still push the match count past the upper bound: the bound
// now escalates (host must validate) unless proven matches already
// violate it (invalid) or proven+unproven cannot reach past it.
// H24-12 a large-but-valid array in the arguments (past the
// 10000-item structural bound, inside the byte bound) classified
// malformed-envelope: it now classifies too-large with the exact
// bound named in the repair prompt, never a JSON-syntax complaint.
import { describe, expect, test } from "bun:test"
import { validateToolArguments }
  from "../../src/browser/agent-guards.mjs"
import {
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE, normalizeToolRequest,
  classifySiteToolResponse, parseSiteToolCall, toolCallRepairPrompt
} from "../../src/browser/tool-calls.mjs"

// A pattern past the bounded-check length is unprovable in the
// contains subcontext (escalation there), while the schema-shape
// audit only checks that pattern is a string.
const UNPROVABLE_PATTERN = "a".repeat(300)
const containsTool = (contains, extra) => ({
  type: "function",
  function: { name: "collect", parameters: {
    type: "object",
    properties: { a: { type: "array", contains, ...extra } },
    required: ["a"] } }
})

describe("H24-8 maxContains never valid while unproven matches can exceed it", () => {
  test("one unproven item against maxContains 0 escalates, never valid", () => {
    const tool = containsTool(
      { type: "string", pattern: UNPROVABLE_PATTERN },
      { minContains: 0, maxContains: 0 })
    const result = validateToolArguments(tool, { a: ["x"] })
    expect(result.status).toBe("escalate")
    expect(result.ok).toBe(false)
    expect(result.issues).toEqual([])
    expect(result.escalations).toEqual([expect.objectContaining({
      code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
      keyword: "maxContains", path: "$.a",
      message: "maxContains could not be proven; the host must validate it"
    })])
    // Strict routes read the same unproven bound as invalid.
    expect(validateToolArguments(tool, { a: ["x"] },
      { onUnsupported: "repair" }).status).toBe("invalid")
  })

  test("proven plus unproven past the bound escalates; proven past it is invalid", () => {
    const mixed = containsTool(
      { anyOf: [{ type: "string", const: "hit" },
        { type: "string", pattern: UNPROVABLE_PATTERN }] },
      { minContains: 0, maxContains: 1 })
    const unproven = validateToolArguments(mixed, { a: ["hit", "x"] })
    expect(unproven.status).toBe("escalate")
    expect(unproven.escalations.map((note) => note.keyword))
      .toContain("maxContains")

    const proven = validateToolArguments(
      containsTool({ type: "string" }, { minContains: 0, maxContains: 1 }),
      { a: ["x", "y"] })
    expect(proven.status).toBe("invalid")
    expect(proven.issues).toEqual([expect.objectContaining({
      code: "BROWSER_TOOL_ARGUMENT_MAX_CONTAINS",
      keyword: "maxContains", path: "$.a" })])
  })

  test("unproven items that cannot exceed the bound stay valid", () => {
    const result = validateToolArguments(
      containsTool({ type: "string", pattern: UNPROVABLE_PATTERN },
        { minContains: 0, maxContains: 2 }),
      { a: ["x"] })
    expect(result).toMatchObject({ status: "valid", ok: true })
    expect(validateToolArguments(
      containsTool({ type: "string" }, { minContains: 0, maxContains: 2 }),
      { a: ["x", "y"] }).status).toBe("valid")
  })
})

const tools = [{
  type: "function",
  function: { name: "collect", parameters: {
    type: "object",
    properties: { items: { type: "array" } },
    required: ["items"] } }
}]
const policy = normalizeToolRequest({ tools })
const envelope = (body) =>
  `${TOOL_CALL_OPEN}\n${typeof body === "string" ? body : JSON.stringify(body)}\n${TOOL_CALL_CLOSE}`
const call = (name, args) => envelope({ name, arguments: args })

describe("H24-12 large-but-valid array classifies too-large, not malformed", () => {
  test("10001 items inside the byte bound: exact bound, code and next step", () => {
    const answer = call("collect", { items: Array(10_001).fill(0) })
    const classified = classifySiteToolResponse(answer, policy)
    expect(classified).toEqual({
      kind: "repair", reason: "too-large",
      code: "BROWSER_TOOL_CALL_TOO_LARGE",
      shapeHint: "array-items-too-large", toolName: "collect" })
    expect(() => parseSiteToolCall(answer, policy))
      .toThrow("BROWSER_TOOL_CALL_TOO_LARGE")
    const prompt = toolCallRepairPrompt(classified, policy, 1)
    expect(prompt).toContain("valid JSON")
    expect(prompt).toContain("more than 10000 items")
    expect(prompt).toContain("at most 10000 items")
    expect(prompt).not.toContain("straight ASCII double quotes")
  })

  test("boundary and nesting: 10000 items dispatch, nested oversize is too-large", () => {
    const atBound = classifySiteToolResponse(
      call("collect", { items: Array(10_000).fill(0) }), policy)
    expect(atBound.kind).toBe("tool-call")
    expect(JSON.parse(atBound.toolCall.function.arguments).items)
      .toHaveLength(10_000)
    const nested = classifySiteToolResponse(call("collect",
      { items: [{ batch: Array(10_001).fill(0) }] }), policy)
    expect(nested).toMatchObject({ kind: "repair", reason: "too-large",
      shapeHint: "array-items-too-large", toolName: "collect" })
    // Double-encoded arguments take the same exact classification.
    const encoded = classifySiteToolResponse(envelope({
      name: "collect",
      arguments: JSON.stringify({ items: Array(10_001).fill(0) }) }), policy)
    expect(encoded).toMatchObject({ reason: "too-large",
      shapeHint: "array-items-too-large" })
  })

  test("unknown tool carries no name; a malformed part still wins", () => {
    const unknown = classifySiteToolResponse(
      call("nope", { items: Array(10_001).fill(0) }), policy)
    expect(unknown).toEqual({
      kind: "repair", reason: "too-large",
      code: "BROWSER_TOOL_CALL_TOO_LARGE",
      shapeHint: "array-items-too-large" })
    const malformed = classifySiteToolResponse(envelope(
      `{"name":"collect","arguments":{"items":${
        JSON.stringify(Array(10_001).fill(0))},"__proto__":1}}`), policy)
    expect(malformed).toEqual({
      kind: "repair", reason: "malformed-envelope",
      code: "BROWSER_TOOL_CALL_INVALID" })
  })

  test("same mechanism: oversize object and over-deep nesting name their bound", () => {
    const wide = {}
    for (let i = 0; i < 5_001; i++) wide[`k${i}`] = 0
    const object = classifySiteToolResponse(
      call("collect", { items: [wide] }), policy)
    expect(object).toMatchObject({ reason: "too-large",
      shapeHint: "object-entries-too-large" })
    expect(toolCallRepairPrompt(object, policy, 1))
      .toContain("more than 5000 fields")
    let deep = []
    for (let i = 0; i < 105; i++) deep = [deep]
    const nested = classifySiteToolResponse(
      call("collect", { items: deep }), policy)
    expect(nested).toMatchObject({ reason: "too-large",
      shapeHint: "depth-too-large" })
    expect(toolCallRepairPrompt(nested, policy, 1))
      .toContain("more than 100 levels deep")
  })

  test("host schema past a structural bound is still refused, not accepted", () => {
    expect(() => normalizeToolRequest({ tools: [{
      type: "function",
      function: { name: "collect", parameters: {
        type: "object",
        properties: { items: { type: "array",
          enum: Array(10_001).fill(0) } } } } }] }))
      .toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  })
})
