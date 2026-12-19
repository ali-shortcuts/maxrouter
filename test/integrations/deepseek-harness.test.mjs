import { test, expect } from "bun:test"
import { browserChatRequest, resultKind, siteForProvider } from "../../integrations/deepseek-harness/bridge.ts"

const base = {
  provider: "multiverse-gemma",
  model: "gemma-ui-observed",
  sessionId: "session-123",
  messages: [
    { role: "system", content: [{ type: "text", text: "System rules" }] },
    { role: "user", content: [{ type: "text", text: "Inspect this repository." }] },
  ],
  tools: [{
    name: "read_file",
    description: "Read a workspace file",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  }],
}

test("DSH provider routes are explicit and limited to the mapped guest sites", () => {
  expect(siteForProvider("multiverse-duckai")).toBe("duckai")
  expect(siteForProvider("multiverse-gemma")).toBe("gemma")
  expect(() => siteForProvider("deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
})

test("DSH request projects system/user messages, active schemas and stable session scope", () => {
  const request = browserChatRequest(base)
  expect(request.site).toBe("gemma")
  expect(request.model).toBe(base.model)
  expect(request.agent).toBe("deepseek-harness:multiverse-gemma")
  expect(request.conversationId).toBeTruthy()
  expect(request.conversationId).not.toBe(base.sessionId)
  expect(request.messages).toEqual([
    { role: "system", content: "System rules" },
    { role: "user", content: "Inspect this repository." },
  ])
  expect(request.tools).toEqual([{
    type: "function",
    function: { name: "read_file", description: "Read a workspace file", parameters: base.tools[0].parameters },
  }])
})

test("DSH tool-call and tool-result history remains correlated", () => {
  const request = browserChatRequest({
    ...base,
    tools: undefined,
    messages: [
      ...base.messages,
      { role: "assistant", content: [{ type: "tool-call", id: "call_previous_01", name: "read_file", arguments: '{"path":"README.md"}' }] },
      { role: "tool", toolCallId: "call_previous_01", content: [{ type: "text", text: "README contents" }], isError: false },
      { role: "user", content: [{ type: "text", text: "Summarize it." }] },
    ],
  })
  expect(request.messages[2]).toEqual({
    role: "assistant",
    content: null,
    tool_calls: [{
      id: "call_previous_01",
      type: "function",
      function: { name: "read_file", arguments: '{"path":"README.md"}' },
    }],
  })
  expect(request.messages[3]).toEqual({ role: "tool", tool_call_id: "call_previous_01", content: "README contents" })
})

test("DSH file/image attachments, parallel calls and unscoped tool turns fail closed", () => {
  expect(() => browserChatRequest({
    ...base,
    tools: undefined,
    messages: [{ role: "user", content: [{ type: "image", attachment: {} }] }],
  })).toThrow("BROWSER_TEXT_ONLY")
  expect(() => browserChatRequest({ ...base, sessionId: undefined })).toThrow("BROWSER_SESSION_ID_REQUIRED")
  expect(() => browserChatRequest({
    ...base,
    messages: [{ role: "assistant", content: [
      { type: "tool-call", id: "call_one", name: "read_file", arguments: "{}" },
      { type: "tool-call", id: "call_two", name: "read_file", arguments: "{}" },
    ] }],
  })).toThrow("BROWSER_TOOL_HISTORY_INVALID")
})

test("DSH tool schemas must be bounded function-shaped inputs", () => {
  expect(() => browserChatRequest({ ...base, tools: [{ name: "bad name", description: "", parameters: { type: "object" } }] })).toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  expect(() => browserChatRequest({ ...base, tools: [{ name: "read_file", description: "", parameters: { type: "string" } }] })).toThrow("BROWSER_TOOL_SCHEMA_INVALID")
})

test("DSH native result kind distinguishes one host tool call from final text", () => {
  expect(resultKind({ text: "", toolCall: { id: "call_123", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } } })).toBe("tool-call")
  expect(resultKind({ text: "The file explains the project." })).toBe("text")
})
