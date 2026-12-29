import { test, expect } from "bun:test"
import { readFileSync, mkdtempSync, writeFileSync, readFileSync as readFs } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { browserChatRequest, createDiscoveryCoalescer, failureDescriptor, listedModelInfos, modelGateError, modelInfosFromCatalog, providerName, resultChunks, resultKind, resolvedModelFromCatalog, siteForProvider, unsupportedControls, unsupportedControlsMessage, validateProviderRoutes } from "../../integrations/deepseek-harness/bridge.ts"

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n")

const base = {
  provider: "multiverse-gemma",
  model: "ui2-11111111111111111111111111111111",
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

test("DSH registers exactly the eight approved site routes with human-readable provider labels", () => {
  const routes = [
    ["multiverse-duckai", "duckai", "MaxRouter · Duck.ai"],
    ["multiverse-g4f", "g4f", "MaxRouter · G4F Chat"],
    ["multiverse-askai", "askai", "MaxRouter · AskAI.free"],
    ["multiverse-t3-chat", "t3-chat", "MaxRouter · T3 Chat"],
    ["multiverse-gemma", "gemma", "MaxRouter · Gemma AI"],
    ["multiverse-infinall", "infinall", "MaxRouter · Infinall"],
    ["multiverse-arena", "arena", "MaxRouter · Arena"],
    // DeepSeek Chat postdates the rename: primary route only.
    ["maxrouter-deepseek", "deepseek", "MaxRouter · DeepSeek Chat"],
  ]
  for (const [provider, site, label] of routes) {
    expect(siteForProvider(provider)).toBe(site)
    expect(providerName(provider)).toBe(label)
  }
  expect(() => siteForProvider("deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
  expect(() => providerName("deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
  expect(() => siteForProvider("multiverse-deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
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
  expect(example).toContain("C:/absolute/path/to/project/node_modules/maxrouter/integrations/deepseek-harness/index.ts")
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
  expect(guide).toContain("same `MAXROUTER_CONFIG_DIR`")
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
    { id: "ui2-22222222222222222222222222222222", name: "Gemma Fast" },
    { id: "ui2-33333333333333333333333333333333", name: "Gemma Pro" },
  ]
  expect(resolvedModelFromCatalog("multiverse-gemma", "ui2-22222222222222222222222222222222", catalog)).toEqual({
    provider: "multiverse-gemma",
    id: "ui2-22222222222222222222222222222222",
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


test("DSH provider configuration accepts all eight unique allowlisted routes", () => {
  const all = [
    "multiverse-duckai", "multiverse-g4f", "multiverse-askai", "multiverse-t3-chat",
    "multiverse-gemma", "multiverse-infinall", "multiverse-arena", "maxrouter-deepseek",
  ]
  expect(() => validateProviderRoutes(all)).not.toThrow()
  expect(() => validateProviderRoutes(["multiverse-duckai", "multiverse-gemma"])).not.toThrow()
  expect(() => validateProviderRoutes(["multiverse-duckai"])).not.toThrow()
  expect(() => validateProviderRoutes([])).toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  expect(() => validateProviderRoutes(["multiverse-gemma", "multiverse-gemma"])).toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  expect(() => validateProviderRoutes([...all, "deepseek"])).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
})

test("DSH coding composition is a profile patch overlay, not a duplicate tool composition", () => {
  // Verified against the official @deepseek-ai/dsh-base 0.3.0-rc.4 bundle:
  // the base profile already mounts working-directory, sandbox, approval,
  // fs-sandbox, tool-fs, tool-fs-search, spill, pwsh, jobs, todo and
  // subagent rows under canonical ids. Re-adding them under new ids would
  // duplicate service/tool registrations, so the example must insert only
  // the MaxRouter provider and override canonical rows by id (a patch
  // replaces the whole config of the row it names).
  const example = read("examples/deepseek-harness-coding.cordis.yml")
  expect(example).toContain("cordis.patch.yml")
  expect(example).toContain("- insert:")
  expect(example).toContain("maxrouter-browser-provider")
  for (const route of [
    "maxrouter-duckai", "maxrouter-g4f", "maxrouter-askai", "maxrouter-t3-chat",
    "maxrouter-gemma", "maxrouter-infinall", "maxrouter-arena",
  ]) expect(example).toContain(route)
  // Canonical base row ids overridden by the patch.
  for (const id of [
    "- id: sandbox-policy",
    "- id: approval",
    "- id: fs-sandbox",
    "- id: fs-observation-policy",
    "- id: tool-fs",
    "- id: tool-fs-search",
    "- id: spill-policy",
    "- id: jobs",
    "- id: tool-pwsh",
    "- id: tool-jobs",
    "- id: tool-todo",
    "- id: tool-subagent-control",
    "- id: tool-subagent\n",
  ]) expect(example).toContain(id)
  // No duplicate mounts of base-owned plugins under invented ids.
  expect(example).not.toContain("maxrouter-tool-fs")
  expect(example).not.toContain("maxrouter-sandbox")
  expect(example).not.toContain("name: '@deepseek-ai/dsh-tool-fs'")
  expect(example).not.toContain("name: '@deepseek-ai/dsh-subagent-spawn-in-process'")
  // Acceptance-bar settings restated in full because patch config replaces.
  expect(example).toContain("mode: workspace-write")
  expect(example).toContain("policy: ask")
  expect(example).toContain("readImage: false")
  expect(example).toContain("sampleOverCapGlobResults: true")
  expect(example).toContain("maxInlineTokens: 12500")
  expect(example).toContain("enableRunInBackground: true")
  expect(example).toContain("promoteOnTimeout: true")
  expect(example).toContain("completionDelivery: wakeup")
  expect(example).toContain("maxConsecutiveWakes: 2")
  expect(example).toContain("allowParallelInProgress: true")
  expect(example).toContain("modelDiscovery: true")
  expect(example).toContain("modelSelection: true")
  expect(example).toContain("maxDepth: 2")
  expect(example).toContain("interrupt: true")
  expect(example).toContain("MAXROUTER_CONFIG_DIR")
  expect(example).toContain("Choose the actual project folder as the DSH Session's initial working")
  expect(example).not.toContain("defaultDirectory:")
  expect(example).not.toContain("danger-full-access")
  // Web/Desktop presets own the agent-plane tools; the patch must say so
  // instead of pretending the root rows govern the Web surface.
  expect(example).toContain("preset")
  expect(example).toContain("workflowEngine: true")
  expect(example).toContain("dsh-spill-local")
})

test("DSH provider and MCP examples use insert patch rows for the profile patch layer", () => {
  const provider = read("examples/deepseek-harness-provider.cordis.yml")
  expect(provider).toContain("- insert:")
  expect(provider).toContain("cordis.patch.yml")
  const mcp = read("examples/deepseek-harness-mcp.cordis.yml")
  expect(mcp).toContain("- insert:")
  expect(mcp).toContain("cordis.patch.yml")
  // A lost MCP connection must never silently resend a website chat turn.
  expect(mcp).toContain("reconnect:")
  expect(mcp).toContain("enabled: false")
})

test("DSH conversation identity is stable per provider+session and distinct across providers and sessions", () => {
  const first = browserChatRequest(base)
  const again = browserChatRequest({ ...base, messages: [...base.messages, { role: "user", content: [{ type: "text", text: "Next." }] }] })
  expect(again.conversationId).toBe(first.conversationId)
  // Two agents on the same site never share a website conversation.
  const otherSession = browserChatRequest({ ...base, sessionId: "session-456" })
  expect(otherSession.conversationId).not.toBe(first.conversationId)
  // Switching provider inside one DSH session must not reuse the other
  // site's conversation identity.
  const otherProvider = browserChatRequest({ ...base, provider: "multiverse-duckai" })
  expect(otherProvider.conversationId).not.toBe(first.conversationId)
  expect(otherProvider.agent).toBe("deepseek-harness:multiverse-duckai")
})

test("DSH empty system/developer/tool-update and reasoning-only messages never reach the website", () => {
  const request = browserChatRequest({
    ...base,
    system: "   ",
    messages: [
      { role: "system", content: [] },
      { role: "developer", content: [{ type: "tool-addition", toolName: "read_file" }] },
      { role: "user", content: [{ type: "text", text: "Inspect." }] },
      { role: "assistant", content: [{ type: "reasoning", text: "hidden" }] },
      { role: "developer", content: [{ type: "tool-removal", toolName: "read_file" }] },
      { role: "user", content: [{ type: "text", text: "Continue." }] },
    ],
  })
  expect(request.messages).toEqual([
    { role: "user", content: "Inspect." },
    { role: "user", content: "Continue." },
  ])
  // A request with no actionable user/tool turn fails closed.
  expect(() => browserChatRequest({
    ...base, tools: undefined, system: "Only rules",
    messages: [{ role: "system", content: [{ type: "text", text: "Rules" }] }],
  })).toThrow("INVALID_MESSAGES")
  expect(() => browserChatRequest({ ...base, tools: undefined, messages: [] })).toThrow("INVALID_MESSAGES")
})

test("DSH tool results carry is_error and tool turns declare sequential calls", () => {
  const request = browserChatRequest({
    ...base,
    messages: [
      ...base.messages,
      { role: "assistant", content: [{ type: "tool-call", id: "call_err", name: "read_file", arguments: '{"path":"missing.txt"}' }] },
      { role: "tool", toolCallId: "call_err", content: [{ type: "text", text: "ENOENT: missing.txt" }], isError: true },
    ],
  })
  expect(request.messages.at(-1)).toEqual({
    role: "tool", tool_call_id: "call_err", content: "ENOENT: missing.txt", is_error: true,
  })
  expect(request.parallelToolCalls).toBe(false)
  const noTools = browserChatRequest({ ...base, tools: undefined })
  expect(noTools.parallelToolCalls).toBeUndefined()
})

test("DSH result chunks validate the tool call against the active schemas before emitting", () => {
  const tools = base.tools
  expect(resultChunks({ text: "Done." }, tools)).toEqual([
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text: "Done." },
    { type: "block-end", index: 0, block: { type: "text", text: "Done." } },
    { type: "finish", reason: { kind: "stop" } },
  ])
  const call = { id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }
  expect(resultChunks({ text: "envelope", toolCall: call }, tools)).toEqual([
    { type: "block-start", index: 0, blockType: "tool-call" },
    { type: "tool-call-delta", index: 0, id: "call_1", name: "read_file", argumentsDelta: '{"path":"a.txt"}' },
    { type: "block-end", index: 0, block: { type: "tool-call", id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}' } },
    { type: "finish", reason: { kind: "tool-calls" } },
  ])
  // Unknown tool, malformed arguments, missing schemas and empty text fail
  // closed instead of emitting a block the host would choke on or execute.
  expect(() => resultChunks({ text: "", toolCall: { ...call, function: { name: "shell", arguments: "{}" } } }, tools))
    .toThrow("BROWSER_TOOL_CALL_NOT_ALLOWED")
  expect(() => resultChunks({ text: "", toolCall: { ...call, function: { name: "read_file", arguments: "not json" } } }, tools))
    .toThrow("BROWSER_TOOL_CALL_INVALID")
  expect(() => resultChunks({ text: "", toolCall: { ...call, function: { name: "read_file", arguments: "[1]" } } }, tools))
    .toThrow("BROWSER_TOOL_CALL_INVALID")
  expect(() => resultChunks({ text: "", toolCall: call }, undefined)).toThrow("BROWSER_TOOL_CALL_NOT_ALLOWED")
  expect(() => resultChunks({ text: "  " }, tools)).toThrow("EMPTY_RESPONSE")
  // Large-file edits: a 100 KB arguments object stays valid end to end.
  const big = JSON.stringify({ path: "big.txt", content: "x".repeat(100_000) })
  const chunks = resultChunks({ text: "", toolCall: { id: "call_big", type: "function", function: { name: "read_file", arguments: big } } }, tools)
  expect(chunks[1].argumentsDelta).toBe(big)
})

test("DSH model gate and catalogue projection fail closed on conflicting duplicate identities", () => {
  expect(modelGateError({ mappingReady: true, connectionConfigured: true })).toBeNull()
  expect(modelGateError({ mappingReady: false, connectionConfigured: true })).toBe("BROWSER_MAPPING_REQUIRED")
  expect(modelGateError({ mappingReady: true, connectionConfigured: false })).toBe("BROWSER_LOGIN_REQUIRED")
  expect(modelGateError(undefined)).toBe("BROWSER_MAPPING_REQUIRED")
  const infos = modelInfosFromCatalog("multiverse-gemma", [
    { id: "ui2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Gemma A" },
    { id: "ui2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Gemma A duplicate label" },
    { id: "ui2-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Gemma A" },
    { id: "", name: "broken" },
    { id: "ui2-cccccccccccccccccccccccccccccccc", name: "" },
  ])
  // One id with two different labels is an ambiguous catalogue:
  // the id fails closed whole instead of first-wins.
  expect(infos).toEqual([
    { provider: "multiverse-gemma", id: "ui2-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Gemma A", inputModalities: ["text"] },
  ])
})

// ── Fixture end-to-end tool loop ──────────────────────────────────────────
// Site-model double -> bridge/adapter -> DSH-native tool-call block -> host
// tools execute real file read/edit/command in a temp workspace ->
// correlated result -> same-session continuation -> final text. The adapter
// half runs only when the pinned @deepseek-ai packages resolve (CI's
// DSH job installs them and runs these files with
// MAXROUTER_REQUIRE_DSH_ADAPTER=1; the unit job does not install
// them). Only that exact package absence skips; every other import
// failure is red, and the DSH contract is never faked with stubs.
// Fail loud on any adapter import failure except the one expected
// absence: the pinned @deepseek-ai packages are installed only by
// CI's DSH job (which sets MAXROUTER_REQUIRE_DSH_ADAPTER=1 and runs
// these files), not by the unit matrix. A syntax error, a broken
// bridge import or a Bun TS regression must turn these contract
// tests red, never silently skip them (audit 2026-12-24).
async function loadDshAdapter(specifier) {
  try { return await import(specifier) } catch (error) {
    const missingDshPackage =
      /@deepseek-ai\//.test(String(error?.message ?? error))
      && (error?.code === "ERR_MODULE_NOT_FOUND"
        || /Cannot find (package|module)/.test(String(error?.message ?? "")))
    if (missingDshPackage
      && process.env.MAXROUTER_REQUIRE_DSH_ADAPTER !== "1") return null
    throw error
  }
}
const adapterModule = await loadDshAdapter("../../integrations/deepseek-harness/index.ts")

function siteDouble(script) {
  const calls = []
  return {
    calls,
    listSites: () => [
      { id: "duckai", mappingReady: true, connectionConfigured: true },
      { id: "g4f", mappingReady: false, connectionConfigured: true },
      { id: "askai", mappingReady: false, connectionConfigured: false },
      { id: "t3-chat", mappingReady: false, connectionConfigured: true },
      { id: "gemma", mappingReady: true, connectionConfigured: true },
      { id: "infinall", mappingReady: false, connectionConfigured: true },
      { id: "arena", mappingReady: false, connectionConfigured: true },
    ],
    models: async ({ site }) => {
      calls.push({ models: site })
      // Owner-enabled untested identity: the DSH tool-schema gate
      // admits schemas only on L4 proof or this exact live opt-in.
      return { site, models: [{
        id: "ui2-11111111111111111111111111111111", name: "Gemma UI",
        toolOptIn: {
          modelId: "ui2-11111111111111111111111111111111",
          acknowledged: "enable tools (untested)",
          issuedAt: Date.now() - 1_000, expiresAt: Date.now() + 3_600_000
        }
      }], capabilities: { textOnly: true, nativeTools: false, nativeStreaming: false } }
    },
    chat: async (request) => {
      calls.push({ chat: request })
      const step = script[calls.filter((c) => c.chat).length - 1]
      if (!step) throw new Error("FIXTURE_SCRIPT_EXHAUSTED")
      if (step.throw) throw new Error(step.throw)
      return { text: step.text ?? "", toolCall: step.toolCall, conversationId: request.conversationId, cached: false }
    },
    dispose: async () => {},
  }
}

const hostTools = [
  { name: "read", description: "Read a workspace file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "edit", description: "Replace exact text in a workspace file", parameters: { type: "object", properties: { path: { type: "string" }, old: { type: "string" }, next: { type: "string" } }, required: ["path", "old", "next"] } },
  { name: "pwsh", description: "Run an approved command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
]

function executeHostTool(workspace, observed, name, argsText) {
  const args = JSON.parse(argsText)
  if (name === "read") {
    const text = readFs(join(workspace, args.path), "utf8")
    observed.add(args.path)
    return { text, isError: false }
  }
  if (name === "edit") {
    if (!observed.has(args.path)) return { text: "read-before-mutation: read the file first", isError: true }
    const before = readFs(join(workspace, args.path), "utf8")
    if (!before.includes(args.old)) return { text: "old text not found", isError: true }
    writeFileSync(join(workspace, args.path), before.replace(args.old, args.next))
    return { text: "edited", isError: false }
  }
  if (name === "pwsh") {
    // Fixture host approval: only this exact verification command is approved.
    if (args.command !== "node verify.mjs") return { text: "approval denied", isError: true }
    return { text: execFileSync("node", ["verify.mjs"], { cwd: workspace, encoding: "utf8" }), isError: false }
  }
  return { text: `unknown tool ${name}`, isError: true }
}

test.skipIf(!adapterModule)("DSH fixture loop: read, approved edit, command, correlated continuation, final text", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "dsh-fixture-"))
  writeFileSync(join(workspace, "note.txt"), "status: draft\n")
  writeFileSync(join(workspace, "verify.mjs"), "import { readFileSync } from 'node:fs'; console.log(readFileSync('note.txt', 'utf8').trim())\n")
  const script = [
    { toolCall: { id: "call_read", type: "function", function: { name: "read", arguments: '{"path":"note.txt"}' } } },
    { toolCall: { id: "call_edit", type: "function", function: { name: "edit", arguments: '{"path":"note.txt","old":"draft","next":"final"}' } } },
    { toolCall: { id: "call_cmd", type: "function", function: { name: "pwsh", arguments: '{"command":"node verify.mjs"}' } } },
    { text: "Updated note.txt to final and verified it." },
  ]
  const harness = siteDouble(script)
  const adapter = new adapterModule.MaxRouterBrowserAdapter(harness)
  expect(adapterModule.MultiverseBrowserAdapter).toBe(adapterModule.MaxRouterBrowserAdapter)
  expect(adapter.providerRetryPolicy("multiverse-gemma").maxRetries).toBe(0)
  expect(adapter.providerInfo("multiverse-gemma")).toEqual({ id: "multiverse-gemma", name: "MaxRouter · Gemma AI" })

  // Provider discovery: five incomplete sites expose no models and never
  // reach catalogue discovery; exact resolution fails closed for them.
  for (const provider of ["multiverse-g4f", "multiverse-askai", "multiverse-t3-chat", "multiverse-infinall", "multiverse-arena"]) {
    expect(await adapter.listModels(provider)).toEqual([])
    const gateError = await adapter.resolveModel(provider, "anything").catch((e) => e)
    expect(gateError.code).toMatch(/^MAXROUTER_BROWSER_(MAPPING_REQUIRED|LOGIN_REQUIRED)$/)
  }
  expect(harness.calls.filter((c) => c.models)).toHaveLength(0)
  expect(await adapter.listModels("multiverse-gemma")).toEqual([
    { provider: "multiverse-gemma", id: "ui2-11111111111111111111111111111111", name: "Gemma UI", inputModalities: ["text"] },
  ])
  expect((await adapter.resolveModel("multiverse-gemma", "ui2-11111111111111111111111111111111")).id).toBe("ui2-11111111111111111111111111111111")
  // Model drift: a removed model id no longer resolves.
  expect((await adapter.resolveModel("multiverse-gemma", "removed-model").catch((e) => e)).code)
    .toBe("MAXROUTER_BROWSER_MODEL_UNAVAILABLE")

  const messages = [{ role: "user", content: [{ type: "text", text: "Mark note.txt final and verify." }] }]
  const observed = new Set()
  let finalText = ""
  for (let step = 0; step < 6; step++) {
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: "multiverse-gemma", model: "ui2-11111111111111111111111111111111", sessionId: "fixture-session",
      messages, tools: hostTools,
    })) chunks.push(chunk)
    const finish = chunks.at(-1)
    if (finish.reason.kind === "stop") {
      finalText = chunks.find((c) => c.type === "text-delta").text
      break
    }
    expect(finish.reason.kind).toBe("tool-calls")
    const block = chunks.find((c) => c.type === "block-end").block
    const result = executeHostTool(workspace, observed, block.name, block.arguments)
    messages.push(
      { role: "assistant", content: [{ type: "tool-call", id: block.id, name: block.name, arguments: block.arguments }] },
      { role: "tool", toolCallId: block.id, content: [{ type: "text", text: result.text }], isError: result.isError },
    )
  }
  expect(finalText).toContain("verified")
  expect(readFs(join(workspace, "note.txt"), "utf8")).toBe("status: final\n")
  const chats = harness.calls.filter((c) => c.chat).map((c) => c.chat)
  expect(chats).toHaveLength(4)
  // Same-session continuation identity is stable across every turn.
  expect(new Set(chats.map((c) => c.conversationId)).size).toBe(1)
  expect(chats.every((c) => c.parallelToolCalls === false)).toBe(true)
  // Correlated results, including the command output, reach the site model.
  const lastHistory = chats.at(-1).messages
  expect(lastHistory.filter((m) => m.role === "tool").map((m) => m.tool_call_id))
    .toEqual(["call_read", "call_edit", "call_cmd"])
  expect(lastHistory.at(-1).content).toContain("status: final")
  await adapter.dispose()
  // The approved host command spawns one real node process
  // (node verify.mjs); single-spawn precedent is 30000
  // (validate-sbom), lane load ~20-27 exceeds the 5s
  // default. Assertions unchanged.
}, 30000)

test("DSH disposed refusal keeps its exact code and restart guidance", () => {
  const described = failureDescriptor(new Error("BROWSER_RUNTIME_CLOSED"))
  expect(described.code).toBe("MAXROUTER_BROWSER_RUNTIME_CLOSED")
  expect(described.message).toContain("was disposed")
  expect(described.message).toContain("restart or re-register")
  expect(described.message).toContain("nothing was sent")
})

test.skipIf(!adapterModule)("DSH adapter dispose is terminal and idempotent: later calls refuse exactly, harness never resurrects", async () => {
  const harness = siteDouble([{ text: "unused" }])
  let disposeCount = 0
  harness.dispose = async () => { disposeCount++ }
  const adapter = new adapterModule.MaxRouterBrowserAdapter(harness)
  expect(await adapter.listModels("multiverse-gemma")).toHaveLength(1)
  const callsBefore = harness.calls.length
  await adapter.dispose()
  await adapter.dispose()
  await Promise.all([adapter.dispose(), adapter.dispose()])
  expect(disposeCount).toBe(1)
  const listError = await adapter.listModels("multiverse-gemma").catch((e) => e)
  expect(listError.code).toBe("MAXROUTER_BROWSER_RUNTIME_CLOSED")
  expect(listError.message).toContain("was disposed")
  const resolveError = await adapter
    .resolveModel("multiverse-gemma", "ui2-11111111111111111111111111111111")
    .catch((e) => e)
  expect(resolveError.code).toBe("MAXROUTER_BROWSER_RUNTIME_CLOSED")
  let streamError = null
  try {
    for await (const chunk of adapter.stream({
      provider: "multiverse-gemma",
      model: "ui2-11111111111111111111111111111111",
      sessionId: "disposed-session",
      messages: [{ role: "user", content: [{ type: "text", text: "Read it." }] }],
    })) void chunk
  } catch (error) { streamError = error }
  expect(streamError?.code).toBe("MAXROUTER_BROWSER_RUNTIME_CLOSED")
  let infoError = null
  try { adapter.providerInfo("multiverse-gemma") } catch (error) { infoError = error }
  expect(infoError?.code).toBe("MAXROUTER_BROWSER_RUNTIME_CLOSED")
  // No discovery or chat reached the torn-down harness after dispose.
  expect(harness.calls).toHaveLength(callsBefore)
  // Disposed before first use: still terminal, and the harness is
  // never constructed/loaded just to refuse.
  const unusedHarness = siteDouble([])
  const unused = new adapterModule.MaxRouterBrowserAdapter(unusedHarness)
  await unused.dispose()
  await unused.dispose()
  const unusedError = await unused.listModels("multiverse-gemma").catch((e) => e)
  expect(unusedError.code).toBe("MAXROUTER_BROWSER_RUNTIME_CLOSED")
  expect(unusedHarness.calls).toHaveLength(0)
})

test.skipIf(!adapterModule)("DSH fixture failures: missing session, unsupported controls, tool error, CAPTCHA, cancellation", async () => {
  const collect = async (adapter, options) => {
    const chunks = []
    for await (const chunk of adapter.stream(options)) chunks.push(chunk)
    return chunks
  }
  const options = {
    provider: "multiverse-gemma", model: "ui2-11111111111111111111111111111111", sessionId: "fixture-session",
    messages: [{ role: "user", content: [{ type: "text", text: "Read it." }] }], tools: hostTools,
  }
  // Tool flow without a session identity fails before any website turn.
  let harness = siteDouble([{ text: "unused" }])
  let adapter = new adapterModule.MultiverseBrowserAdapter(harness)
  expect((await collect(adapter, { ...options, sessionId: undefined }).catch((e) => e)).code)
    .toBe("MAXROUTER_BROWSER_SESSION_ID_REQUIRED")
  expect(harness.calls).toHaveLength(0)
  // Unsupported sampling controls fail explicitly, never silently dropped.
  const unsupportedError = await collect(adapter, { ...options, temperature: 0.2, maxTokens: 16 }).catch((e) => e)
  expect(unsupportedError.code).toBe("UNSUPPORTED_OPTION")
  expect(unsupportedError.message).toContain("compaction")
  expect(unsupportedError.message).toContain("no website turn is spent")
  expect(harness.calls).toHaveLength(0)
  // CAPTCHA: pause with a diagnostic, exactly one attempt, no resend/retry.
  harness = siteDouble([{ throw: "BROWSER_CAPTCHA_REQUIRED" }])
  adapter = new adapterModule.MultiverseBrowserAdapter(harness)
  const captcha = await collect(adapter, options).catch((e) => e)
  expect(captcha.code).toBe("MAXROUTER_BROWSER_CAPTCHA_REQUIRED")
  expect(captcha.message).toContain("Solve the challenge yourself in the already-open browser window")
  expect(captcha.message).toContain("not resent")
  expect(harness.calls.filter((c) => c.chat)).toHaveLength(1)
  // Cancellation propagates the abort reason and does not retry.
  const controller = new AbortController()
  harness = siteDouble([{ throw: "BROWSER_CANCELLED" }])
  adapter = new adapterModule.MultiverseBrowserAdapter(harness)
  controller.abort(new Error("user cancelled secret-token"))
  const abortError = await collect(adapter, { ...options, signal: controller.signal }).catch((e) => e)
  expect(abortError.name).toBe("AbortError")
  expect(abortError.message).not.toContain("secret-token")
  // Pre-aborted: the tool gate stops before any website turn is spent.
  expect(harness.calls.filter((c) => c.chat)).toHaveLength(0)
  // Tool error result is correlated and flagged, then the model recovers.
  harness = siteDouble([
    { toolCall: { id: "call_bad", type: "function", function: { name: "read", arguments: '{"path":"missing.txt"}' } } },
    { text: "That file does not exist; stopping." },
  ])
  adapter = new adapterModule.MultiverseBrowserAdapter(harness)
  const first = await collect(adapter, options)
  const block = first.find((c) => c.type === "block-end").block
  const workspace = mkdtempSync(join(tmpdir(), "dsh-fixture-err-"))
  let result
  try { result = executeHostTool(workspace, new Set(), block.name, block.arguments) }
  catch (error) { result = { text: String(error.code ?? error.message), isError: true } }
  expect(result.isError).toBe(true)
  const second = await collect(adapter, {
    ...options,
    messages: [
      ...options.messages,
      { role: "assistant", content: [{ type: "tool-call", id: block.id, name: block.name, arguments: block.arguments }] },
      { role: "tool", toolCallId: block.id, content: [{ type: "text", text: result.text }], isError: true },
    ],
  })
  expect(second.at(-1).reason.kind).toBe("stop")
  const sent = harness.calls.filter((c) => c.chat).at(-1).chat.messages.at(-1)
  expect(sent).toEqual({ role: "tool", tool_call_id: "call_bad", content: result.text, is_error: true })
  // Weak-model drift: a quoted marker is ordinary text, never a tool call.
  harness = siteDouble([{ text: 'Example only: {"name":"read","arguments":{}}' }])
  adapter = new adapterModule.MultiverseBrowserAdapter(harness)
  const quoted = await collect(adapter, options)
  expect(quoted.at(-1).reason.kind).toBe("stop")
  expect(quoted.some((c) => c.blockType === "tool-call")).toBe(false)
})

test.skipIf(!adapterModule)("DSH stall resilience: coded pause, human resume in same session, no automatic retry or switch", async () => {
  const collect = async (adapter, options) => {
    const chunks = []
    for await (const chunk of adapter.stream(options)) chunks.push(chunk)
    return chunks
  }
  const options = {
    provider: "multiverse-gemma", model: "ui2-11111111111111111111111111111111", sessionId: "stall-session",
    messages: [{ role: "user", content: [{ type: "text", text: "Continue the task." }] }], tools: hostTools,
  }
  // Retry policy: zero retries and an empty retryable-code list, so the
  // host retry plugin can never replay an uncertain website turn (the DSH
  // default list would otherwise include EMPTY_RESPONSE/TIMEOUT).
  const policyAdapter = new adapterModule.MultiverseBrowserAdapter(siteDouble([]))
  const policy = policyAdapter.providerRetryPolicy("multiverse-gemma")
  expect(policy.maxRetries).toBe(0)
  expect(policy.retryableCodes).toEqual(["MAXROUTER_NEVER_RETRY"])

  for (const [code, guidance] of [
    ["BROWSER_CAPTCHA_REQUIRED", "Solve the challenge yourself"],
    ["BROWSER_TURN_UNCERTAIN", "do not replay the uncertain turn"],
    ["BROWSER_LOGIN_REQUIRED", "reconnect the site manually"],
    ["BROWSER_MODEL_UNAVAILABLE", "no model was substituted"],
    ["BROWSER_MAPPING_REQUIRED", "no reviewed chat map"],
  ]) {
    const harness = siteDouble([{ throw: code }, { text: "Resumed and done." }])
    const adapter = new adapterModule.MultiverseBrowserAdapter(harness)
    const failure = await collect(adapter, options).catch((e) => e)
    expect(failure.code).toBe(`MAXROUTER_${code}`)
    expect(failure.message).toContain(guidance)
    expect(harness.calls.filter((c) => c.chat)).toHaveLength(1)
    // Explicit human resume: a new message in the same Session continues
    // the same provider-scoped conversation identity.
    const resumed = await collect(adapter, options)
    expect(resumed.at(-1).reason.kind).toBe("stop")
    const chats = harness.calls.filter((c) => c.chat).map((c) => c.chat)
    expect(chats).toHaveLength(2)
    expect(chats[1].conversationId).toBe(chats[0].conversationId)
    expect(chats[1].site).toBe(chats[0].site)
    expect(chats[1].model).toBe(chats[0].model)
  }

  // Slow generation is buffered honestly: no chunk is emitted until the
  // website response completes, then the full sequence arrives in order.
  const slowHarness = siteDouble([{ text: "Slow answer." }])
  const originalChat = slowHarness.chat
  slowHarness.chat = async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 60))
    return originalChat(request)
  }
  const slowAdapter = new adapterModule.MultiverseBrowserAdapter(slowHarness)
  const started = Date.now()
  const chunks = await collect(slowAdapter, options)
  expect(Date.now() - started).toBeGreaterThanOrEqual(55)
  expect(chunks.map((c) => c.type)).toEqual(["block-start", "text-delta", "block-end", "finish"])
})

// ── WAVE2 DSH wiring ──────────────────────────────────────────────────────
// Catalogue entries may additionally carry `legacyId` (pre-v2 ui- id for
// the same scoped row) and `modelTestFlags` in the exact shape of
// modelTestCapabilityFlags() in src/browser/model-tests.mjs (plus an
// optional `failed: true` marker, which that shape cannot encode).
// The harness strips entries to {id, name} today, so absent flags must
// read as untested, never as a capability claim.
const flagsAt = (level, extra = {}) => ({
  level,
  listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? Date.now() + 3_600_000 : null,
  ...extra,
})
const UI2 = `ui2-${"a".repeat(32)}`
const UI2_B = `ui2-${"b".repeat(32)}`
const LEGACY = `ui-${"c".repeat(32)}`

test("DSH scoped ui2- identity is listed/resolved exactly and legacy ui- selections migrate only via a catalogue legacyId", () => {
  const catalog = [
    { id: UI2, name: "Scoped Model", legacyId: LEGACY },
    { id: UI2_B, name: "Other Scoped" },
  ]
  expect(modelInfosFromCatalog("maxrouter-arena", catalog).map((m) => m.id)).toEqual([UI2, UI2_B])
  expect(resolvedModelFromCatalog("maxrouter-arena", UI2, catalog).id).toBe(UI2)
  // Legacy stored selection migrates to the scoped id of the same row;
  // the resolved id is ui2-, never the legacy id echoed back.
  const migrated = resolvedModelFromCatalog("maxrouter-arena", LEGACY, catalog)
  expect(migrated.id).toBe(UI2)
  expect(Object.keys(migrated).sort()).toEqual(["id", "inputModalities", "name", "provider"])
  // Without a catalogue legacyId the hash cannot be reversed: fail closed.
  expect(() => resolvedModelFromCatalog("maxrouter-arena", LEGACY, [{ id: UI2, name: "Scoped" }]))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
  // Ambiguous legacy mapping (two scoped rows claim one legacy id) fails closed.
  expect(() => resolvedModelFromCatalog("maxrouter-arena", LEGACY, [
    { id: UI2, name: "One", legacyId: LEGACY },
    { id: UI2_B, name: "Two", legacyId: LEGACY },
  ])).toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
  // A catalogue still emitting legacy ids (pre-migration runtime) resolves exactly.
  expect(resolvedModelFromCatalog("maxrouter-gemma", LEGACY, [{ id: LEGACY, name: "Legacy Row" }]).id).toBe(LEGACY)
  // Malformed scoped/legacy identities are dropped from listing, never repaired.
  expect(modelInfosFromCatalog("maxrouter-gemma", [
    { id: "ui2-nothex", name: "Broken" },
    { id: `ui-${"a".repeat(31)}`, name: "Short" },
    { id: UI2, name: "Good" },
  ]).map((m) => m.id)).toEqual([UI2])
  // A malformed legacyId on an otherwise good row does not migrate anything.
  expect(() => resolvedModelFromCatalog("maxrouter-gemma", "ui-nope", [
    { id: UI2, name: "Good", legacyId: "ui-nope" },
  ])).toThrow("BROWSER_MODEL_UNAVAILABLE")
})

test("DSH capability honesty: name suffix from model-test flags only, no invented model fields", () => {
  const catalog = [
    { id: "ui2-00000000000000000000000000000000", name: "No Flags" },
    { id: "ui2-11111111111111111111111111111111", name: "Empty Claim", modelTestFlags: flagsAt(-1) },
    { id: "ui2-22222222222222222222222222222222", name: "Answers Only", modelTestFlags: flagsAt(2) },
    { id: "ui2-44444444444444444444444444444444", name: "Tool Proven", modelTestFlags: flagsAt(4) },
    { id: "ui2-55555555555555555555555555555555", name: "Repair Proven", modelTestFlags: flagsAt(4, { repairAssisted: true }) },
    { id: "ui2-66666666666666666666666666666666", name: "Coding Proven", modelTestFlags: flagsAt(5) },
    { id: "ui2-77777777777777777777777777777777", name: "Tool Failed", modelTestFlags: flagsAt(3, { failed: true }) },
    { id: "ui2-88888888888888888888888888888888", name: "Stale Proof", modelTestFlags: flagsAt(4, { expiresAt: Date.now() - 1 }) },
    // Inconsistent flags (claim without the level) never upgrade the label.
    { id: "ui2-99999999999999999999999999999999", name: "Inflated", modelTestFlags: flagsAt(1, { toolCallClaim: true, toolMarker: true }) },
    { id: "ui2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Junk Flags", modelTestFlags: { level: "4", toolCallClaim: true } },
  ]
  const infos = modelInfosFromCatalog("maxrouter-gemma", catalog)
  expect(infos.map((m) => m.name)).toEqual([
    "No Flags",
    "Empty Claim",
    "Answers Only",
    "Tool Proven",
    "Repair Proven",
    "Coding Proven",
    "Tool Failed",
    "Stale Proof",
    "Inflated",
    "Junk Flags",
  ])
  // Exactly the DSH fields already in use: no context/pricing/tool fields invented.
  for (const info of infos)
    expect(Object.keys(info).sort()).toEqual(["id", "inputModalities", "name", "provider"])
  // Resolution carries the same honest suffix as listing.
  expect(resolvedModelFromCatalog("maxrouter-gemma", "ui2-44444444444444444444444444444444", catalog).name).toBe("Tool Proven")
})

test("DSH stall/checkpoint failures surface MAXROUTER_ codes, checkpoint id and resumable guidance", () => {
  const checkpointId = "11111111-1111-4111-8111-111111111111"
  const paused = Object.assign(new Error("BROWSER_STALL_PAUSED_RESUMABLE: paused"), {
    checkpointId, resumable: true, challengeWaiting: true,
  })
  const descriptor = failureDescriptor(paused)
  expect(descriptor.code).toBe("MAXROUTER_BROWSER_STALL_PAUSED_RESUMABLE")
  expect(descriptor.message).toContain(checkpointId)
  expect(descriptor.message).toContain("Solve the website check yourself")
  expect(descriptor.message).toContain("send a new message in this Session to resume")
  expect(descriptor.message).toContain("Nothing was resent")
  for (const [code, guidance] of [
    ["BROWSER_SWITCH_NOT_EXPLICIT", "explicit owner decision"],
    ["BROWSER_SWITCH_TARGET_NOT_READY", "already be connected"],
    ["BROWSER_SWITCH_SAME_TARGET", "nothing to switch to"],
    ["BROWSER_HANDOFF_INVALID", "handoff summary"],
    ["BROWSER_SESSION_EXPIRED", "Sign in again manually"],
    ["BROWSER_CHECKPOINT_HISTORY_MISMATCH", "does not match the durable checkpoint"],
    ["BROWSER_CHECKPOINT_MODEL_MISMATCH", "No model was substituted"],
    ["BROWSER_CHECKPOINT_CORRUPT", "not trusted"],
    ["BROWSER_PREFLIGHT_MODEL_MISMATCH", "nothing was dispatched"],
    ["BROWSER_CAPTCHA_REQUIRED", "Solve the challenge yourself"],
    ["BROWSER_TURN_UNCERTAIN", "do not replay the uncertain turn"],
  ]) {
    const d = failureDescriptor(new Error(code))
    expect(d.code).toBe(`MAXROUTER_${code}`)
    expect(d.message).toContain(guidance)
  }
  // A non-UUID checkpoint id or a non-resumable error never surfaces an id.
  const forged = Object.assign(new Error("BROWSER_STALL_PAUSED_RESUMABLE"), {
    checkpointId: "https://evil.example/x", resumable: true,
  })
  expect(failureDescriptor(forged).message).not.toContain("evil.example")
  const notResumable = Object.assign(new Error("BROWSER_STALL_PAUSED_RESUMABLE"), { checkpointId })
  expect(failureDescriptor(notResumable).message).not.toContain(checkpointId)
  // Unknown/raw codes collapse to the generic coded failure; no raw text leaks.
  const unknown = failureDescriptor(new Error("SOME_PAGE_TEXT secret-selector"))
  expect(unknown.code).toBe("MAXROUTER_BROWSER_OPERATION_FAILED")
  expect(unknown.message).not.toContain("secret-selector")
  expect(failureDescriptor(new Error("MAXROUTER_BROWSER_CAPTCHA_REQUIRED")).code)
    .toBe("MAXROUTER_BROWSER_CAPTCHA_REQUIRED")
  expect(failureDescriptor("not an error").code).toBe("MAXROUTER_BROWSER_OPERATION_FAILED")
})

test("DSH maxTokens rejection precisely covers title/compaction auxiliary calls, fail-closed", () => {
  const message = unsupportedControlsMessage({ ...base, maxTokens: 512 })
  expect(message).toContain("maxTokens")
  expect(message).toContain("title")
  expect(message).toContain("compaction")
  expect(message).toContain("no website turn is spent")
  expect(message).toContain("never invented")
  const plain = unsupportedControlsMessage({ ...base, temperature: 0.2 })
  expect(plain).toContain("temperature")
  expect(plain).not.toContain("compaction")
})

test("DSH compaction summary supplied in history/system is forwarded verbatim, never generated", () => {
  const summary = "[Host compaction summary of 40 earlier messages. Goal: fix parser. Next: run tests.]"
  const request = browserChatRequest({
    ...base,
    system: "System rules",
    messages: [
      { role: "developer", content: [{ type: "text", text: summary }] },
      { role: "user", content: [{ type: "text", text: "Continue from the summary." }] },
    ],
  })
  expect(request.messages).toEqual([
    { role: "system", content: "System rules" },
    { role: "developer", content: summary },
    { role: "user", content: "Continue from the summary." },
  ])
  const inSystem = browserChatRequest({
    ...base, tools: undefined, system: summary,
    messages: [{ role: "user", content: [{ type: "text", text: "Continue." }] }],
  })
  expect(inSystem.messages[0]).toEqual({ role: "system", content: summary })
})

test("DSH tool-result spill locator text passes through verbatim; non-text spill blocks fail closed", () => {
  const spillText = [
    "Result too large; full output spilled.",
    "Spilled result locator: spill://session-abc/result-42",
    "Complete result: total 250000 bytes, SHA-256 " + "d".repeat(64) + ".",
    "Read bounded slices with the read tool using offset/limit against the locator.",
  ].join("\n")
  const request = browserChatRequest({
    ...base,
    messages: [
      ...base.messages,
      { role: "assistant", content: [{ type: "tool-call", id: "call_spill", name: "read_file", arguments: '{"path":"big.log"}' }] },
      { role: "tool", toolCallId: "call_spill", isError: false, content: [
        { type: "text", text: spillText },
        { type: "text", text: "Head excerpt: first line" },
      ] },
    ],
  })
  expect(request.messages.at(-1)).toEqual({
    role: "tool", tool_call_id: "call_spill",
    content: `${spillText}\nHead excerpt: first line`,
  })
  expect(() => browserChatRequest({
    ...base,
    messages: [
      { role: "user", content: [{ type: "text", text: "Read it." }] },
      { role: "tool", toolCallId: "call_spill", content: [{ type: "image", attachment: {} }] },
    ],
  })).toThrow("BROWSER_TEXT_ONLY")
})

test("DSH subagent sessionIds are isolated: parent, child and siblings never share a conversation", () => {
  const parent = browserChatRequest({ ...base, sessionId: "parent-session" })
  const child = browserChatRequest({ ...base, sessionId: "child-session-1" })
  const sibling = browserChatRequest({ ...base, sessionId: "child-session-2" })
  const childAgain = browserChatRequest({
    ...base, sessionId: "child-session-1",
    messages: [...base.messages, { role: "user", content: [{ type: "text", text: "Child next turn." }] }],
  })
  expect(new Set([parent.conversationId, child.conversationId, sibling.conversationId]).size).toBe(3)
  expect(childAgain.conversationId).toBe(child.conversationId)
  // Same provider/agent label: isolation comes from the session identity alone.
  expect(child.agent).toBe(parent.agent)
  expect(child.site).toBe(parent.site)
  // Blank session identity is no identity: tool turns fail closed.
  expect(() => browserChatRequest({ ...base, sessionId: "   " })).toThrow("BROWSER_SESSION_ID_REQUIRED")
  expect(() => browserChatRequest({ ...base, sessionId: "" })).toThrow("BROWSER_SESSION_ID_REQUIRED")
})

test("DSH adapter wires the pure failure/unsupported descriptors and README documents the supply paths", () => {
  const adapter = read("integrations/deepseek-harness/index.ts")
  expect(adapter).toContain("failureDescriptor(error, lastDiscoveryError)")
  expect(adapter).toContain("unsupportedControlsMessage(options)")
  const readme = read("integrations/deepseek-harness/README.md")
  for (const phrase of [
    "ui2-", "legacyId", "clean exact site label", "never a name suffix",
    "model-test-claims.json", "both guest and signed-in",
    "MAXROUTER_BROWSER_STALL_PAUSED_RESUMABLE", "checkpoint id",
    "compaction summary presented as system/developer/user text",
    "spill locator", "passes that text through verbatim",
    "subagent child",
  ]) expect(readme).toContain(phrase)
})

// ---- WAVE4-1: coded discovery errors in list/resolve refresh ----
test("DSH discovery failure codes surface precisely, never collapsed or retried", () => {
  for (const code of [
    "BROWSER_DISCOVERY_WOULD_DISTURB", "BROWSER_CATALOGUE_EMPTY",
    "BROWSER_CATALOGUE_INCOMPLETE", "BROWSER_CATALOGUE_UNAVAILABLE",
    "BROWSER_CANCELLED", "BROWSER_SIGN_IN_IN_PROGRESS",
    "BROWSER_LAYOUT_CHANGED", "BROWSER_LOGIN_REQUIRED",
  ]) {
    const d = failureDescriptor(new Error(`${code}: secret-selector https://evil.example`))
    expect(d.code).toBe(`MAXROUTER_${code}`)
    expect(d.message).toContain(code)
    expect(d.message).not.toContain("secret-selector")
    expect(d.message).not.toContain("evil.example")
  }
  const disturb = failureDescriptor(new Error("BROWSER_DISCOVERY_WOULD_DISTURB"))
  expect(disturb.message).toContain("conversation")
  expect(disturb.message).toContain("not retried automatically")
})

test("DSH discovery failure shows the sanitized lastDiscoveryError; forged shapes never echo", () => {
  const record = { code: "BROWSER_CATALOGUE_EMPTY", site: "gemma", operation: "models", at: 1234567890, automaticRetry: false }
  const d = failureDescriptor(new Error("BROWSER_CATALOGUE_EMPTY"), record)
  expect(d.code).toBe("MAXROUTER_BROWSER_CATALOGUE_EMPTY")
  expect(d.message).toContain("lastDiscoveryError")
  expect(d.message).toContain("site: gemma")
  expect(d.message).toContain("operation: models")
  expect(d.message).toContain(new Date(1234567890).toISOString())
  expect(d.message).toContain("automaticRetry: false")
  expect(d.message).toContain("not retried automatically")
  expect(d.message).toContain("inventory was not replaced")
  // Forged / malformed records are dropped whole, never partially echoed.
  for (const forged of [
    { ...record, site: "https://evil.example" },
    { ...record, site: "openrouter" },
    { ...record, operation: "chat" },
    { ...record, automaticRetry: true },
    { ...record, code: "evil code https://evil.example" },
    { ...record, at: "yesterday" },
    "BROWSER_CATALOGUE_EMPTY", null, undefined,
  ]) {
    const f = failureDescriptor(new Error("BROWSER_CATALOGUE_EMPTY"), forged)
    expect(f.message).not.toContain("evil.example")
    expect(f.message).not.toContain("lastDiscoveryError")
  }
})

test("DSH empty or all-dropped catalogue is a coded error, not a silent empty list", () => {
  expect(() => listedModelInfos("maxrouter-gemma", [])).toThrow("BROWSER_CATALOGUE_EMPTY")
  expect(() => listedModelInfos("maxrouter-gemma", [{ id: "ui-nothex", name: "Broken" }]))
    .toThrow("BROWSER_CATALOGUE_EMPTY")
  expect(listedModelInfos("maxrouter-gemma", [{ id: "ui2-11111111111111111111111111111111", name: "Gemma UI" }]))
    .toEqual([{ provider: "maxrouter-gemma", id: "ui2-11111111111111111111111111111111", name: "Gemma UI", inputModalities: ["text"] }])
})

test("DSH concurrent list/resolve discovery coalesces; failures are neither retried nor cached", async () => {
  const coalesce = createDiscoveryCoalescer()
  let calls = 0
  let release
  const run = () => coalesce("gemma", async () => {
    calls++
    await new Promise((r) => { release = r })
    return ["model"]
  })
  const pending = [run(), run(), run(), run(), run()]
  await new Promise((r) => setTimeout(r, 10))
  expect(calls).toBe(1) // one browser discovery for the whole burst
  release()
  expect(await Promise.all(pending)).toEqual([["model"], ["model"], ["model"], ["model"], ["model"]])
  // Success is not cached: the next explicit list discovers afresh.
  const again = run()
  await new Promise((r) => setTimeout(r, 10))
  expect(calls).toBe(2)
  release()
  await again
  // A different site never shares another site's discovery.
  let other = 0
  await coalesce("duckai", async () => { other++; return [] })
  expect(other).toBe(1)
  // Failure: shared once by concurrent callers, not retried, not cached.
  let failures = 0
  const fail = () => coalesce("gemma", async () => { failures++; throw new Error("BROWSER_CATALOGUE_EMPTY") })
  const settled = await Promise.allSettled([fail(), fail(), fail()])
  expect(failures).toBe(1)
  expect(settled.every((s) => s.status === "rejected" && s.reason.message === "BROWSER_CATALOGUE_EMPTY")).toBe(true)
  await expect(fail()).rejects.toThrow("BROWSER_CATALOGUE_EMPTY")
  expect(failures).toBe(2) // only the next explicit call discovers again
})

test("DSH adapter wires coded discovery diagnostics into list/resolve (source contract)", () => {
  const adapter = read("integrations/deepseek-harness/index.ts")
  // Coded throw with the recorded lastDiscoveryError, coalesced discovery,
  // empty-catalogue coded error, and a deduped gate diagnostic instead of
  // a silently empty list for unmapped/unconnected sites.
  expect(adapter).toContain("createDiscoveryCoalescer")
  expect(adapter).toContain("listedModelInfos")
  expect(adapter).toContain("lastDiscoveryError(harness, context.site, context.accountId)")
  expect(adapter).toContain("gateDiagnostics")
  expect(adapter).toContain("model discovery unavailable")
  expect(adapter).toContain("no automatic retry was sent")
  const readme = read("integrations/deepseek-harness/README.md")
  expect(readme).toContain("lastDiscoveryError")
  expect(readme).toContain("coalesced")
})

// ---- WAVE7-12 M2/L1: DSH bridge boundary hardening ----
test("DSH capability expiry is capped at the claim TTL plus clock skew (M2)", () => {
  const now = 1_800_000_000_000
  const cap = now + 30 * 24 * 3_600_000 + 5 * 60_000
  const at = (level, expiresAt) => flagsAt(level, { expiresAt })
  const catalog = [
    { id: `ui2-${"1".repeat(32)}`, name: "At Cap", modelTestFlags: at(5, cap) },
    { id: `ui2-${"2".repeat(32)}`, name: "Past Cap", modelTestFlags: at(5, cap + 1) },
    { id: `ui2-${"3".repeat(32)}`, name: "Year 9999", modelTestFlags: at(5, Date.UTC(9999, 0, 1)) },
    { id: `ui2-${"4".repeat(32)}`, name: "L4 At Cap", modelTestFlags: at(4, cap) },
    { id: `ui2-${"5".repeat(32)}`, name: "L4 Past Cap", modelTestFlags: at(4, cap + 1) },
  ]
  expect(modelInfosFromCatalog("maxrouter-gemma", catalog, now).map((m) => m.name)).toEqual([
    "At Cap",
    "Past Cap",
    "Year 9999",
    "L4 At Cap",
    "L4 Past Cap",
  ])
  // Resolution applies the same cap as listing.
  expect(resolvedModelFromCatalog("maxrouter-gemma", catalog[2].id, catalog, now).name)
    .toBe("Year 9999")
  // A non-finite clock cannot validate any expiry.
  expect(modelInfosFromCatalog("maxrouter-gemma", [catalog[0]], Number.NaN)[0].name)
    .toBe("At Cap")
})

test("DSH catalogue rows require a scoped ui2- or legacy ui- identity shape (M2)", () => {
  const good = `ui2-${"a".repeat(32)}`
  const legacy = `ui-${"b".repeat(32)}`
  const catalog = [
    { id: "gemma-fast-ui", name: "Arbitrary" },
    { id: "https://evil.example/model", name: "URL Shaped" },
    { id: `ui2-${"A".repeat(32)}`, name: "Uppercase Hex" },
    { id: `ui2-${"a".repeat(33)}`, name: "Too Long" },
    { id: ` ui2-${"c".repeat(32)}`, name: "Padded" },
    { id: good, name: "Scoped" },
    { id: legacy, name: "Legacy" },
  ]
  expect(modelInfosFromCatalog("maxrouter-gemma", catalog).map((m) => m.id)).toEqual([good, legacy])
  // An arbitrary id never resolves exactly, even when a row carries it.
  expect(() => resolvedModelFromCatalog("maxrouter-gemma", "gemma-fast-ui", catalog))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
  expect(resolvedModelFromCatalog("maxrouter-gemma", good, catalog).id).toBe(good)
  expect(resolvedModelFromCatalog("maxrouter-gemma", legacy, catalog).id).toBe(legacy)
  // A legacy selection cannot migrate onto a non-identity row.
  expect(() => resolvedModelFromCatalog("maxrouter-gemma", legacy, [
    { id: "arbitrary-row", name: "Arbitrary", legacyId: legacy },
  ])).toThrow("BROWSER_MODEL_UNAVAILABLE")
  // A catalogue of only arbitrary ids is the coded empty error, not a list.
  expect(() => listedModelInfos("maxrouter-gemma", [{ id: "gemma-fast-ui", name: "Arbitrary" }]))
    .toThrow("BROWSER_CATALOGUE_EMPTY")
})

test("DSH failure cause and abort reason are coded stubs, never the raw error (L1)", async () => {
  const bridge = await import("../../integrations/deepseek-harness/bridge.ts")
  expect(typeof bridge.sanitizedFailureCause).toBe("function")
  expect(typeof bridge.sanitizedAbortReason).toBe("function")
  const raw = Object.assign(
    new Error("BROWSER_CAPTCHA_REQUIRED https://evil.example /home/user/profile secret-selector"),
    { cause: new Error("nested secret-token") },
  )
  const cause = bridge.sanitizedFailureCause(raw)
  expect(cause).toBeInstanceOf(Error)
  expect(cause.code).toBe("MAXROUTER_BROWSER_CAPTCHA_REQUIRED")
  expect(cause.message).toBe("MAXROUTER_BROWSER_CAPTCHA_REQUIRED")
  expect(cause.cause).toBeUndefined()
  for (const text of [String(cause), cause.stack ?? "", JSON.stringify(cause)])
    expect(text).not.toMatch(/evil\.example|secret-selector|secret-token|\/home\/user/)
  const unknown = bridge.sanitizedFailureCause(new Error("raw page text secret-selector"))
  expect(unknown.code).toBe("MAXROUTER_BROWSER_OPERATION_FAILED")
  expect(unknown.message).not.toContain("secret-selector")
  const abort = bridge.sanitizedAbortReason(new Error("user cancelled secret-token"))
  expect(abort).toBeInstanceOf(Error)
  expect(abort.name).toBe("AbortError")
  expect(abort.message).not.toContain("secret-token")
  expect(abort.cause).toBeUndefined()
  // The adapter wires the stubs: no raw cause, no raw signal.reason rethrow.
  const adapter = read("integrations/deepseek-harness/index.ts")
  expect(adapter).toContain("sanitizedFailureCause")
  expect(adapter).toContain("sanitizedAbortReason")
  expect(adapter).not.toContain("{ cause: error }")
  expect(adapter).not.toContain("throw signal.reason")
  expect(adapter).not.toContain("options.signal.reason")
})

// ---- WAVE7-18: canonical DSH conversation/agent identity (review R2) ----
// Identity must be a function of the canonical site id only, never of the
// raw provider spelling: switching a DSH config between the multiverse-<site>
// alias and the maxrouter-<site> route (the documented rename migration)
// must keep the same conversationId + agent, so the durable checkpoint
// lookup, tab pool entry, guard state and chunk dedupe all still hit and an
// in-flight/uncertain turn is reconciled instead of re-seeded and resent.
// The canonical spelling is the legacy multiverse-<site> form — the only
// form any shipped build derived — so checkpoints/tabs written before the
// rename match bit-for-bit and no dual-lookup migration is needed.
test("DSH alias switch keeps one canonical conversation/agent identity per site", () => {
  for (const site of ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena"]) {
    const legacy = browserChatRequest({ ...base, provider: `multiverse-${site}` })
    const renamed = browserChatRequest({ ...base, provider: `maxrouter-${site}` })
    expect(renamed.site).toBe(site)
    expect(renamed.conversationId).toBe(legacy.conversationId)
    expect(renamed.agent).toBe(legacy.agent)
    // Pinned to the shipped pre-rename derivation: existing checkpoints
    // (conversation/agent hashes) and live tabs survive the switch.
    expect(legacy.agent).toBe(`deepseek-harness:multiverse-${site}`)
    expect(legacy.conversationId).toBe(
      createHash("sha256").update(`multiverse-${site}\0${base.sessionId}`).digest("hex"))
  }
})

test("DSH mid-conversation alias switch continues the same checkpoint/tab identity", () => {
  const history = [
    ...base.messages,
    { role: "assistant", content: [{ type: "tool-call", id: "call_alias_01", name: "read_file", arguments: '{"path":"README.md"}' }] },
    { role: "tool", toolCallId: "call_alias_01", content: [{ type: "text", text: "README contents" }], isError: false },
  ]
  // Turn dispatched under the old name, tool result presented after the
  // config switched to the new name (and vice versa): one identity.
  const before = browserChatRequest(base)
  const afterSwitch = browserChatRequest({ ...base, provider: "maxrouter-gemma", messages: history })
  expect(afterSwitch.conversationId).toBe(before.conversationId)
  expect(afterSwitch.agent).toBe(before.agent)
  const renamedFirst = browserChatRequest({ ...base, provider: "maxrouter-gemma" })
  const backToLegacy = browserChatRequest({ ...base, messages: history })
  expect(backToLegacy.conversationId).toBe(renamedFirst.conversationId)
  expect(backToLegacy.agent).toBe(renamedFirst.agent)
  // Canonicalization must not collapse distinct scopes: another site or
  // another session under either spelling is a different conversation.
  const otherSite = browserChatRequest({ ...base, provider: "maxrouter-duckai" })
  expect(otherSite.conversationId).not.toBe(before.conversationId)
  expect(otherSite.agent).not.toBe(before.agent)
  const otherSession = browserChatRequest({ ...base, provider: "maxrouter-gemma", sessionId: "session-456" })
  expect(otherSession.conversationId).not.toBe(before.conversationId)
  expect(otherSession.agent).toBe(before.agent)
})

test("DSH acceptance script agrees with shipped overlay timeout and Arena candidate gate", () => {
  // Regression (hosts/accounts verify lane): the acceptance script
  // demanded toolCallTimeoutMs 360000 while the shipped example and
  // install docs set 480000 (120s turn + 300s CAPTCHA pause +
  // cleanup), and it gated Arena as BROWSER_MAPPING_REQUIRED even
  // though the candidate structural driver intentionally gates on
  // sign-in then fails closed in discovery. The script must not
  // FAIL a correct tree.
  const script = read("scripts/dsh-acceptance.mjs")
  const example = read("examples/deepseek-harness-mcp.cordis.yml")
  expect(example).toContain("toolCallTimeoutMs: 480000")
  expect(script).toContain("config.toolCallTimeoutMs !== 480000")
  expect(script).not.toContain("toolCallTimeoutMs !== 360000")
  expect(script).toContain("site.candidateDriver")
  expect(modelGateError({ mappingReady: false, connectionConfigured: false, candidateDriver: "arena" }))
    .toBe("BROWSER_LOGIN_REQUIRED")
  expect(modelGateError({ mappingReady: false, connectionConfigured: true, candidateDriver: "arena" }))
    .toBeNull()
  expect(modelGateError({ mappingReady: false, connectionConfigured: true }))
    .toBe("BROWSER_MAPPING_REQUIRED")
})

test.skipIf(!adapterModule)("DSH existing-browser DeepSeek default route is unscoped despite registry accounts", async () => {
  const calls = []
  const accountId = "11111111-2222-4333-8444-555555555555"
  const harness = {
    listSites: () => [{ id: "deepseek", mappingReady: true,
      connectionConfigured: true, existingBrowser: true,
      accounts: [{ accountId, enabled: true, active: true,
        state: "connected" }] }],
    models: async (request) => { calls.push(request); return {
      site: "deepseek", models: [{
        id: "ui2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        name: "DeepSeek Chat (Search on)", tool_call: false }] } },
    chat: async () => ({ text: "hi" }),
    lastDiscoveryError: () => null,
    dispose: async () => {},
  }
  const adapter = new adapterModule.MaxRouterBrowserAdapter(harness)
  expect(await adapter.listModels("maxrouter-deepseek")).toEqual([{
    provider: "maxrouter-deepseek",
    id: "ui2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    name: "DeepSeek Chat (Search on)", inputModalities: ["text"] }])
  expect(calls).toEqual([{ site: "deepseek" }])
  // Per-account route never substitutes the tab session: listing
  // returns no selectable models (the listModels gate contract)
  // and explicit resolution throws the precise coded gate, both
  // with zero further discovery calls.
  expect(await adapter.listModels(`maxrouter-deepseek--${accountId}`))
    .toEqual([])
  const gated = await adapter
    .resolveModel(`maxrouter-deepseek--${accountId}`,
      "ui2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").catch((e) => e)
  expect(gated.code).toBe("MAXROUTER_EXISTING_BROWSER_ACCOUNT_UNSUPPORTED")
  expect(calls).toHaveLength(1)
})
