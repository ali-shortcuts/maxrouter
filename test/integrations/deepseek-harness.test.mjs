import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { browserChatRequest, providerName, resultKind, resolvedModelFromCatalog, siteForProvider, unsupportedControls, validateProviderRoutes } from "../../integrations/deepseek-harness/bridge.ts"

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")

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

test("DSH registers exactly the seven approved site routes with human-readable provider labels", () => {
  const routes = [
    ["multiverse-duckai", "duckai", "Multiverse · Duck.ai"],
    ["multiverse-g4f", "g4f", "Multiverse · G4F Chat"],
    ["multiverse-askai", "askai", "Multiverse · AskAI.free"],
    ["multiverse-t3-chat", "t3-chat", "Multiverse · T3 Chat"],
    ["multiverse-gemma", "gemma", "Multiverse · Gemma AI"],
    ["multiverse-infinall", "infinall", "Multiverse · Infinall"],
    ["multiverse-arena", "arena", "Multiverse · Arena"],
  ]
  for (const [provider, site, label] of routes) {
    expect(siteForProvider(provider)).toBe(site)
    expect(providerName(provider)).toBe(label)
  }
  expect(() => siteForProvider("deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
  expect(() => providerName("deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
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


test("BrowserHarness forwards validated host tools to the runtime and returns tool-call state", async () => {
  const calls = []
  const runtime = {
    models: async () => new Map([["gemma-ui-id", { id: "gemma-ui-id", name: "Gemma UI label" }]]),
    chatTurn: async (_profile, request, _signal, scope) => {
      calls.push({ request, scope })
      return {
        text: "",
        toolCall: { id: "call_fixture", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } },
        conversationId: "conv-fixture",
        cached: false,
      }
    },
    closeConversation: async () => true,
    dispose: async () => {},
  }
  const harness = new (await import("../../src/browser/harness.mjs")).BrowserHarness({
    connections: { gemma: "11111111-1111-4111-8111-111111111111" },
    runtimeFactory: () => runtime,
  })
  const tools = [{
    type: "function",
    function: { name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } },
  }]
  try {
    const result = await harness.chat({
      site: "gemma", model: "gemma-ui-id", agent: "dsh-adapter",
      conversationId: "stable-session", messages: [{ role: "user", content: "Read README" }], tools,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].request.tools).toEqual(tools)
    expect(calls[0].scope.key).toBe("stable-session")
    expect(result.toolCall.function.name).toBe("read_file")
    expect(result.conversationId).toBe("conv-fixture")
  } finally {
    await harness.dispose()
  }
})


test("DSH provider plugin example uses an absolute TypeScript plugin path", () => {
  const example = read("examples/deepseek-harness-provider.cordis.yml")
  expect(example).toContain("C:/absolute/path/to/project/node_modules/opencode-multiverse-auth/integrations/deepseek-harness/index.ts")
  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("requires an absolute file path")
  expect(guide).not.toContain("not claimed by this MCP integration")
})

test("DSH message projection never interprets ordinary assistant text as a tool call", () => {
  const content = '{"__multiverseToolCall":{"id":"fake","name":"read_file","arguments":"{}"}}'
  const request = browserChatRequest({
    ...base,
    tools: undefined,
    messages: [
      ...base.messages,
      { role: "assistant", content: [{ type: "text", text: content }] },
    ],
  })
  expect(request.messages.at(-1)).toEqual({ role: "assistant", content })
})


test("DSH provider instructions require the DSH process to share the saved connection directory", () => {
  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("same `MULTIVERSE_CONFIG_DIR`")
  expect(guide).toContain("reads this file in the DSH process itself")
  expect(guide).toContain("The application that creates the Agent supplies a stable DSH `SessionId`")
  expect(guide).toContain("Setting the variable only for the one-time connection command is not enough")
})


test("DSH sampling and reasoning controls are explicitly identified as unsupported", () => {
  expect(unsupportedControls(base)).toEqual([])
  expect(unsupportedControls({ ...base, temperature: 0.2 })).toEqual(["temperature"])
  expect(unsupportedControls({ ...base, maxTokens: 512 })).toEqual(["maxTokens"])
  expect(unsupportedControls({ ...base, stop: ["END"] })).toEqual(["stop"])
  expect(unsupportedControls({ ...base, reasoningEffort: "high" })).toEqual(["reasoningEffort"])
  expect(unsupportedControls({
    ...base, temperature: 0.2, maxTokens: 512, stop: ["END"], reasoningEffort: "high",
  })).toEqual(["temperature", "maxTokens", "stop", "reasoningEffort"])
})


test("DSH exact model resolution validates the live catalogue and preserves the UI display name", () => {
  const catalog = [
    { id: "gemma-fast-ui", name: "Gemma Fast" },
    { id: "gemma-pro-ui", name: "Gemma Pro" },
  ]
  expect(resolvedModelFromCatalog("multiverse-gemma", "gemma-fast-ui", catalog)).toEqual({
    provider: "multiverse-gemma",
    id: "gemma-fast-ui",
    name: "Gemma Fast",
    inputModalities: ["text"],
  })
  expect(() => resolvedModelFromCatalog("multiverse-gemma", "removed-model", catalog)).toThrow("BROWSER_MODEL_UNAVAILABLE")
  expect(() => resolvedModelFromCatalog("deepseek", "model", catalog)).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
})


test("DSH preserves a valid empty tool result with its original call ID", () => {
  const request = browserChatRequest({
    ...base,
    tools: undefined,
    messages: [
      ...base.messages,
      { role: "assistant", content: [{ type: "tool-call", id: "call_empty_result", name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: "call_empty_result", content: [], isError: false },
    ],
  })
  expect(request.messages.at(-1)).toEqual({
    role: "tool",
    tool_call_id: "call_empty_result",
    content: "",
  })
})


test("DSH provider configuration accepts all seven unique allowlisted routes", () => {
  const all = [
    "multiverse-duckai", "multiverse-g4f", "multiverse-askai", "multiverse-t3-chat",
    "multiverse-gemma", "multiverse-infinall", "multiverse-arena",
  ]
  expect(() => validateProviderRoutes(all)).not.toThrow()
  expect(() => validateProviderRoutes(["multiverse-duckai", "multiverse-gemma"])).not.toThrow()
  expect(() => validateProviderRoutes(["multiverse-duckai"])).not.toThrow()
  expect(() => validateProviderRoutes([])).toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  expect(() => validateProviderRoutes(["multiverse-gemma", "multiverse-gemma"])).toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  expect(() => validateProviderRoutes([...all, "deepseek"])).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
})

test("DSH coding composition exposes local file, search, PowerShell, background jobs, todos and subagents", () => {
  const example = read("examples/deepseek-harness-coding.cordis.yml")
  for (const packageName of [
    "@deepseek-ai/dsh-sandbox-local",
    "@deepseek-ai/dsh-sandbox-policy",
    "@deepseek-ai/dsh-user-approval",
    "@deepseek-ai/dsh-fs-sandbox",
    "@deepseek-ai/dsh-fs-observation-policy",
    "@deepseek-ai/dsh-working-directory",
    "@deepseek-ai/dsh-working-directory-context",
    "@deepseek-ai/dsh-subprocess-local",
    "@deepseek-ai/dsh-pwsh-sandbox",
    "@deepseek-ai/dsh-jobs-local",
    "@deepseek-ai/dsh-tool-fs",
    "@deepseek-ai/dsh-tool-fs-search",
    "@deepseek-ai/dsh-spill-local",
    "@deepseek-ai/dsh-spill-policy",
    "@deepseek-ai/dsh-tool-pwsh",
    "@deepseek-ai/dsh-tool-jobs",
    "@deepseek-ai/dsh-tool-todo",
    "@deepseek-ai/dsh-session-projection",
    "@deepseek-ai/dsh-subagent",
    "@deepseek-ai/dsh-subagent-spawn-in-process",
    "@deepseek-ai/dsh-tool-subagent",
    "@deepseek-ai/dsh-tool-subagent-control",
  ]) expect(example).toContain(packageName)
  expect(example).toContain("maxInlineTokens: 12500")
  expect(example).toContain("enableRunInBackground: true")
  expect(example).toContain("allowParallelInProgress: true")
  expect(example).toContain("maxConsecutiveWakes: 2")
  expect(example).toContain("completionDelivery: wakeup")
  expect(example).toContain("modelDiscovery: true")
  expect(example).toContain("modelSelection: true")
  expect(example).toContain("maxDepth: 2")
  expect(example).toContain("interrupt: true")
  const delegationGroup = example.split("- id: multiverse-delegation")[1].split("# Security boundary:")[0]
  expect(delegationGroup).toContain("name: cordis:group")
  expect(delegationGroup).toContain("workflowEngine: true")
  expect(delegationGroup).toContain("@deepseek-ai/dsh-tool-subagent")
  expect(delegationGroup).toContain("@deepseek-ai/dsh-tool-subagent-control")
  expect(example).toContain("MULTIVERSE_CONFIG_DIR")
  expect(example).toContain("multiverse-arena")
  expect(example).toContain("Choose the actual project folder as the DSH Session's initial working")
  expect(example).not.toContain("defaultDirectory:")
  expect(example).not.toContain("@deepseek-ai/dsh-fs-local")
  expect(example).not.toContain("@deepseek-ai/dsh-pwsh-local")
  expect(example).not.toContain("mode: danger-full-access")
  expect(example).not.toContain("mode: 'danger-full-access'")
})
