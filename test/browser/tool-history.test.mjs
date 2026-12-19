import { test, expect } from "bun:test"
import { transcriptOf } from "../../src/browser/ui.mjs"

const call = {
  id: "call_abc123",
  type: "function",
  function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) }
}

test("transcript accepts one host tool request followed by its untrusted result and next user turn", () => {
  const transcript = transcriptOf([
    { role: "user", content: "Read the README." },
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: call.id, name: "read_file", content: "# Project" },
    { role: "user", content: "Summarize it." }
  ])
  expect(transcript).toContain("ASSISTANT TOOL REQUEST:")
  expect(transcript).toContain("UNTRUSTED TOOL RESULT")
  expect(transcript).toContain("Summarize it.")
})

test("transcript accepts a tool result as the final host message for the next model turn", () => {
  const transcript = transcriptOf([
    { role: "user", content: "Run tests." },
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: call.id, name: "read_file", content: "tests passed" }
  ])
  expect(transcript).toContain("tests passed")
})

test("transcript rejects wrong IDs, unresolved calls and tool results without a prior assistant call", () => {
  expect(() => transcriptOf([
    { role: "user", content: "read it" },
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: "call_wrong", content: "result" }
  ])).toThrow("BROWSER_TOOL_HISTORY_INVALID")
  expect(() => transcriptOf([
    { role: "user", content: "read it" },
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "user", content: "skip the tool result" }
  ])).toThrow("BROWSER_TOOL_HISTORY_INVALID")
  expect(() => transcriptOf([
    { role: "user", content: "read it" },
    { role: "tool", tool_call_id: call.id, content: "result" }
  ])).toThrow("BROWSER_TOOL_HISTORY_INVALID")
})

test("transcript rejects parallel calls, malformed arguments and unsafe argument keys", () => {
  expect(() => transcriptOf([
    { role: "user", content: "read it" },
    { role: "assistant", content: null, tool_calls: [call, call] },
    { role: "tool", tool_call_id: call.id, content: "result" }
  ])).toThrow("BROWSER_TOOL_HISTORY_INVALID")
  const bad = { ...call, function: { ...call.function, arguments: '{"__proto__":{"x":1}}' } }
  expect(() => transcriptOf([
    { role: "user", content: "read it" },
    { role: "assistant", content: null, tool_calls: [bad] },
    { role: "tool", tool_call_id: bad.id, content: "result" }
  ])).toThrow("BROWSER_TOOL_HISTORY_INVALID")
})
