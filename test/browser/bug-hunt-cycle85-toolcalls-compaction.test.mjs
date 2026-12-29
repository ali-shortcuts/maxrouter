// Cycle 85 lane C: H84-6 nested/array repair placeholders must not
// dispatch, H84-7 tool-result content parts concatenate exactly
// (no invented newline), H84-8 a compaction record whose partition,
// bounds, transcript floors or date are internally impossible is
// corrupt even with recomputed integrity.
import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import {
  normalizeToolRequest, classifySiteToolResponse, toolCallRepairPrompt,
  toolResultDelivery, TOOL_CALL_OPEN, TOOL_CALL_CLOSE
} from "../../src/browser/tool-calls.mjs"
import {
  validateCompactionRecord, compactionRecordIntegrity, historyHashOfKeys,
  planCompaction
} from "../../src/browser/compaction.mjs"

const env = (args) => `${TOOL_CALL_OPEN}\n${JSON.stringify(
  { name: "write_file", arguments: args })}\n${TOOL_CALL_CLOSE}`
const policy = normalizeToolRequest({ tools: [{
  type: "function",
  function: { name: "write_file", parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
      config: { type: "object", properties: {
        path: { type: "string" }, count: { type: "integer" }
      }, required: ["path", "count"] },
      items: { type: "array" }
    },
    required: ["path"]
  } }
}] })

test("H84-6: nested and array placeholders repair, never dispatch", () => {
  const nested = classifySiteToolResponse(env({
    path: "real.txt", config: { path: "<path>", count: "<count:integer>" }
  }), policy)
  expect(nested.kind).toBe("repair")
  expect(nested.issues).toEqual([
    "placeholder:config.path", "placeholder:config.count"])
  const prompt = toolCallRepairPrompt(nested, policy, 1)
  expect(prompt).toContain('field "config.path" still contains its placeholder')
  expect(prompt).toContain("No tool was executed")

  const inArray = classifySiteToolResponse(env({
    path: "real.txt", items: ["<path>"]
  }), policy)
  expect(inArray.kind).toBe("repair")
  expect(inArray.issues).toEqual(["placeholder:items[0]"])

  const deep = classifySiteToolResponse(env({
    path: "real.txt", config: { nested: [{ count: "<count:integer>" }] }
  }), policy)
  expect(deep.kind).toBe("repair")
  expect(deep.issues).toEqual(["placeholder:config.nested[0].count"])

  // Own-key sentinel below the top level refuses even when the
  // schema does not declare that nested field.
  const undeclared = classifySiteToolResponse(env({
    path: "real.txt", config: { target: "<target>" }
  }), policy)
  expect(undeclared.kind).toBe("repair")
  expect(undeclared.issues).toEqual(["placeholder:config.target"])
})

test("H84-6: genuine nested/array data still dispatches", () => {
  const real = classifySiteToolResponse(env({
    path: "real.txt",
    content: "<path:integer>",
    config: { path: "nested.txt", count: 2, note: "<div>" },
    items: ["<b>", "plain", { label: "<span>" }]
  }), policy)
  expect(real.kind).toBe("tool-call")
})

test("H84-7: tool-result parts concatenate byte-exactly", () => {
  const split = toolResultDelivery([{
    role: "tool", tool_call_id: "c1", name: "read",
    content: [{ type: "text", text: "{\"a\":" },
      { type: "output_text", text: "1}" }]
  }], "c1", "read")
  expect(split.prompt).toContain("{\"a\":1}")
  expect(split.prompt).not.toContain("{\"a\":\n1}")
  expect(split.totalBytes).toBe(7)
  expect(split.sha256).toBe(
    createHash("sha256").update("{\"a\":1}").digest("hex"))

  const trailing = toolResultDelivery([{
    role: "tool", tool_call_id: "c1", name: "read",
    content: [{ type: "text", text: "a\n" }, { type: "text", text: "b" }]
  }], "c1", "read")
  expect(trailing.totalBytes).toBe(3)
  expect(trailing.prompt).toContain("a\nb")
  expect(trailing.prompt).not.toContain("a\n\nb")
})

const H = "a".repeat(64)
function hunterRecord() {
  const keys = Array.from({ length: 6 }, (_, i) => String(i).repeat(64))
  const record = {
    version: 1,
    compactionId: "123e4567-e89b-42d3-a456-426614174000",
    checkpointId: null, previousRecordHash: null,
    createdAt: 9999999999999,
    bounds: { maxMessages: 200, maxTranscriptBytes: 256000,
      maxBridgeBodyBytes: 1048576 },
    before: { messageCount: 10, transcriptBytes: 1000, historyHash: H },
    summarized: { count: 5, firstIndex: 0, lastIndex: 4, keysHash: H },
    kept: { systemIndices: [0], recentFromIndex: 9, recentCount: 4 },
    summary: { hash: H, bytes: 10 },
    after: { messageCount: 6, transcriptBytes: 999999,
      historyHash: historyHashOfKeys(keys), messageKeys: keys },
    pendingToolCall: null, integrity: ""
  }
  record.integrity = compactionRecordIntegrity(record)
  return record
}
const reseal = (record) => {
  record.integrity = compactionRecordIntegrity(record)
  return record
}
function corruptError(record) {
  try { validateCompactionRecord(record) } catch (error) { return error }
  throw new Error("record unexpectedly validated")
}

test("H84-8: hunter's inconsistent record is corrupt, precisely named", () => {
  const error = corruptError(hunterRecord())
  expect(error.code).toBe("BROWSER_COMPACTION_RECORD_CORRUPT")
  expect(error.innerStage).toBe("compaction-record-validate")
  expect(error.nextStep).toContain("re-plan compaction")
})

test("H84-8: each inconsistency alone refuses; a planned record validates", () => {
  const messages = [{ role: "system", content: "sys" }]
  for (let i = 0; i < 30; i++)
    messages.push({ role: i % 2 ? "assistant" : "user",
      content: `turn ${i} with some text to summarize away` })
  const plan = planCompaction(messages, {
    summary: "summary of the middle turns", keepRecentMessages: 4,
    force: true, now: 1_700_000_000_000
  })
  expect(validateCompactionRecord(plan.record)).toBe(plan.record)

  const future = reseal(structuredClone(plan.record))
  future.createdAt = Date.now() + 86_400_000
  expect(corruptError(reseal(future)).message).toContain("in the future")

  const overlap = structuredClone(plan.record)
  overlap.summarized.firstIndex = overlap.kept.systemIndices[0]
  expect(corruptError(reseal(overlap)).message)
    .toContain("does not match the partition")

  const recent = structuredClone(plan.record)
  recent.kept.recentFromIndex = recent.before.messageCount - 1
  expect(corruptError(reseal(recent)).message)
    .toContain("does not match")

  const overBounds = structuredClone(plan.record)
  overBounds.after.transcriptBytes =
    overBounds.bounds.maxTranscriptBytes + 1
  expect(corruptError(reseal(overBounds)).message)
    .toContain("exceeds the record bounds")

  const belowFloor = structuredClone(plan.record)
  belowFloor.after.transcriptBytes = 1
  expect(corruptError(reseal(belowFloor)).message)
    .toContain("below the framing floors")
})
