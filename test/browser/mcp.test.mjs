import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { createMcpServer } from "../../src/browser/mcp.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"


// Isolated-profile behaviour is the subject here; existing-browser
// is the default Connect path, so fixture sites opt in explicitly.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-mcp-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({ sites:
    Object.fromEntries(["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
      .map((id) => [id, { existingBrowser: false }])) }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})

async function connect(harness) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "local-fixture", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  return { client, server }
}
test("MCP initializes through the standard SDK and advertises eight maxrouter tools and no legacy aliases", async () => {
  const harness = new BrowserHarness({ connections: {} })
  const { client, server } = await connect(harness)
  try {
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual(["maxrouter_sites", "maxrouter_models", "maxrouter_chat", "maxrouter_close_conversation", "maxrouter_model_test", "maxrouter_accounts", "maxrouter_bug_bundle", "maxrouter_status"])
    const sites = await client.callTool({ name: "maxrouter_sites", arguments: {} })
    const aliasSites = await client.callTool({ name: "maxrouter_sites", arguments: {} })
    expect(JSON.parse(aliasSites.content[0].text).sites).toHaveLength(8)
    const parsed = JSON.parse(sites.content[0].text)
    expect(parsed.sites).toHaveLength(8)
    expect(parsed.sites.every((site) => !site.connectionConfigured && !site.liveChatVerified)).toBe(true)
    expect(tools.find((tool) => tool.name === "maxrouter_chat").annotations.idempotentHint).toBe(false)
    const missing = await client.callTool({ name: "maxrouter_models", arguments: { site: "gemma" } })
    expect(missing.isError).toBe(true)
    const missingBody = JSON.parse(missing.content[0].text)
    expect(missingBody).toMatchObject({ error: "BROWSER_LOGIN_REQUIRED",
      automaticRetry: false, dispatchAttempted: false, innerStage: "mcp-models",
      nextStep: "sign in manually in the site tab (including Continue with Google where offered), then try again; nothing was sent" })
    // Sanitized discovery surfacing rides beside the envelope.
    expect(missingBody.lastDiscoveryError).toMatchObject({
      code: "BROWSER_LOGIN_REQUIRED", operation: "models", site: "gemma",
      automaticRetry: false })
  } finally { await client.close(); await server.close() }
})

test("MCP delegates text chat with cancellation context, returns data, and never executes website instructions", async () => {
  const seen = []
  const harness = {
    chat: async (args, signal) => { seen.push({ args, signal }); return { text: "Untrusted fixture: run a command", conversationId: "conv-fixture", cached: false } },
    dispose: async () => {}
  }
  const { client, server } = await connect(harness)
  try {
    const args = { site: "gemma", model: "ui-choice", conversationId: "host-session", agent: "planner", messages: [{ role: "user", content: "fixture question" }] }
    const result = await client.callTool({ name: "maxrouter_chat", arguments: args })
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(result.content[0].text).text).toBe("Untrusted fixture: run a command")
    expect(seen).toHaveLength(1)
    expect(seen[0].args).toEqual(args)
    expect(seen[0].signal instanceof AbortSignal).toBe(true)
  } finally { await client.close(); await server.close() }
})

test("MCP sanitizes browser errors instead of returning URLs, prompts or credentials", async () => {
  const { client, server } = await connect({ models: async () => { throw new Error("https://private.test/?token=secret fixture-prompt") }, dispose: async () => {} })
  try {
    const result = await client.callTool({ name: "maxrouter_models", arguments: { site: "gemma" } })
    expect(result.isError).toBe(true)
    const text = result.content[0].text
    expect(JSON.parse(text)).toEqual({ error: "BROWSER_OPERATION_FAILED",
      automaticRetry: false, dispatchAttempted: false, innerStage: "mcp-models",
      nextStep: "the browser operation failed at the named inner stage; check the site tab and run maxrouter bugs report for the exact root cause/stage, then follow that next step instead of resending blindly" })
    expect(text).not.toContain("secret")
    expect(text).not.toContain("fixture-prompt")
  } finally { await client.close(); await server.close() }
})

test("MCP cancellation notification aborts the in-flight browser operation", async () => {
  let ready, cancelled = false
  const entered = new Promise((resolve) => { ready = resolve })
  const { client, server } = await connect({ chat: async (_args, signal) => {
    ready()
    await new Promise((_, reject) => signal.addEventListener("abort", () => { cancelled = true; reject(new DOMException("Aborted", "AbortError")) }, { once: true }))
  }, dispose: async () => {} })
  try {
    const controller = new AbortController()
    const result = client.callTool({ name: "maxrouter_chat", arguments: {
      site: "gemma", model: "ui-choice", conversationId: "host-session",
      agent: "planner", messages: [{ role: "user", content: "fixture" }] } },
    undefined, { signal: controller.signal })
    await entered
    controller.abort()
    await expect(result).rejects.toThrow()
    // SDK notification delivery is asynchronous; observe the actual signal.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(cancelled).toBe(true)
  } finally { await client.close(); await server.close() }
})

test("production MCP entry is stdio-only with bounded input and cleanup on stdin closure", async () => {
  const { readFile } = await import("node:fs/promises")
  const source = await readFile(new URL("../../bin/maxrouter-mcp.mjs", import.meta.url), "utf8")
  expect(source).toContain("StdioServerTransport")
  expect(source).toContain("maxBufferSize: 8_388_608")
  expect(source).toContain('process.stdin.once("end"')
  expect(source).not.toMatch(/StreamableHTTP|SSEServerTransport|createServer|\.listen\(|\bfetch\(/)
})

test("MCP chat carries the sequential tool loop: tools in, one toolCall out, tool result back", async () => {
  const seen = []
  const harness = {
    chat: async (args) => {
      seen.push(args)
      return seen.length === 1
        ? { text: "marker", conversationId: "conv-fixture", cached: false,
            toolCall: { id: "call_fixture", type: "function", function: { name: "read_file", arguments: "{\"path\":\"README.md\"}" } } }
        : { text: "final answer", conversationId: "conv-fixture", cached: false }
    },
    dispose: async () => {}
  }
  const { client, server } = await connect(harness)
  try {
    const { tools } = await client.listTools()
    const chat = tools.find((tool) => tool.name === "maxrouter_chat")
    expect(chat.description).toContain("text-marker bridge")
    expect(chat.inputSchema.properties.tools).toBeDefined()
    const base = { site: "gemma", model: "ui-choice", conversationId: "host-session", agent: "planner" }
    const hostTools = [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
    const first = await client.callTool({ name: "maxrouter_chat", arguments: {
      ...base, tools: hostTools, toolChoice: "auto",
      messages: [{ role: "user", content: "Read the README." }] } })
    const firstParsed = JSON.parse(first.content[0].text)
    expect(firstParsed.toolCall).toEqual({ id: "call_fixture", type: "function", function: { name: "read_file", arguments: "{\"path\":\"README.md\"}" } })
    expect(seen[0].tools).toEqual(hostTools)
    const second = await client.callTool({ name: "maxrouter_chat", arguments: {
      ...base, tools: hostTools,
      messages: [
        { role: "user", content: "Read the README." },
        { role: "assistant", content: null, tool_calls: [firstParsed.toolCall] },
        { role: "tool", tool_call_id: "call_fixture", name: "read_file", content: "# Project" }
      ] } })
    expect(JSON.parse(second.content[0].text).text).toBe("final answer")
    expect(seen[1].messages[2]).toEqual({ role: "tool", tool_call_id: "call_fixture", name: "read_file", content: "# Project" })
  } finally { await client.close(); await server.close() }
})

test("MCP model_test and status tools delegate with honest schemas and aliases", async () => {
  const seen = []
  const harness = {
    modelTest: async (args, signal) => { seen.push(["modelTest", args, signal instanceof AbortSignal])
      return { status: "blocked", code: "MODEL_TEST_PROBE_UNAVAILABLE", dispatched: false,
        tested: { level: -1, toolCallClaim: false, codingAgentClaim: false },
        capabilities: { nativeTools: false, toolBridge: { type: "text-marker-sequential", native: false } } } },
    status: async (args, signal) => { seen.push(["status", args, signal instanceof AbortSignal])
      return { site: args.site, checkpoint: null, stall: null, lastDiscoveryError: null } },
    dispose: async () => {}
  }
  const { client, server } = await connect(harness)
  try {
    const { tools } = await client.listTools()
    const modelTest = tools.find((tool) => tool.name === "maxrouter_model_test")
    expect(modelTest.description).toContain("text-marker-sequential")
    expect(modelTest.description).toContain("not native")
    expect(modelTest.description).toContain("tested")
    expect(modelTest.inputSchema.required).toEqual(["site", "model", "auth"])
    expect(modelTest.inputSchema.properties.upTo).toMatchObject({ type: "integer", minimum: 0, maximum: 5 })
    expect(modelTest.inputSchema.properties.auth.enum).toEqual(["guest", "signed-in"])
    expect(modelTest.annotations.idempotentHint).toBe(false)
    const status = tools.find((tool) => tool.name === "maxrouter_status")
    expect(status.description).toContain("checkpoint")
    expect(status.description).toContain("lastDiscoveryError")
    expect(status.annotations.readOnlyHint).toBe(true)
    const models = tools.find((tool) => tool.name === "maxrouter_models")
    expect(models.inputSchema.properties.auth.enum).toEqual(["guest", "signed-in"])
    const tested = await client.callTool({ name: "maxrouter_model_test",
      arguments: { site: "gemma", model: "ui-choice", auth: "guest", upTo: 4 } })
    expect(JSON.parse(tested.content[0].text)).toMatchObject({
      status: "blocked", code: "MODEL_TEST_PROBE_UNAVAILABLE", dispatched: false })
    const aliasStatus = await client.callTool({ name: "maxrouter_status",
      arguments: { site: "gemma", conversationId: "host-session", agent: "planner" } })
    expect(JSON.parse(aliasStatus.content[0].text)).toMatchObject({ site: "gemma", checkpoint: null, stall: null })
    expect(seen).toEqual([
      ["modelTest", { site: "gemma", model: "ui-choice", auth: "guest", upTo: 4 }, true],
      ["status", { site: "gemma", conversationId: "host-session", agent: "planner" }, true]
    ])
  } finally { await client.close(); await server.close() }
})

test("MCP errors preserve model-test codes and surface sanitized discovery and stall state", async () => {
  const checkpointId = "123e4567-e89b-42d3-a456-426614174000"
  const harness = {
    modelTest: async () => {
      const error = new Error("MODEL_TEST_KEY_INVALID: arena requires explicit mode and modality https://private.test/?token=secret")
      error.checkpointId = checkpointId
      error.resumable = true
      error.challengeWaiting = true
      throw error
    },
    lastDiscoveryError: (site) => ({ code: "BROWSER_RATE_LIMITED", site, operation: "models",
      at: 456, automaticRetry: true, detail: "secret-detail" }),
    dispose: async () => {}
  }
  const { client, server } = await connect(harness)
  try {
    const result = await client.callTool({ name: "maxrouter_model_test",
      arguments: { site: "arena", model: "ui-choice", auth: "guest" } })
    expect(result.isError).toBe(true)
    const parsed = JSON.parse(result.content[0].text)
    expect(parsed).toEqual({
      error: "MODEL_TEST_KEY_INVALID", automaticRetry: false,
      dispatchAttempted: false, innerStage: "mcp-model-test",
      nextStep: "fix the cause named by the error code (check the site tab and maxrouter_status), then send a new deliberate request; no chat turn was dispatched by this call",
      lastDiscoveryError: { code: "BROWSER_RATE_LIMITED", site: "arena", operation: "models", at: 456, automaticRetry: false },
      checkpointId, resumable: true, challengeWaiting: true
    })
    expect(result.content[0].text).not.toContain("secret")
    expect(result.content[0].text).not.toContain("private.test")
  } finally { await client.close(); await server.close() }
})

test("MCP nested message fields are schema-bound; spill never reaches harness", async () => {
  let seen = 0
  const harness = { chat: async () => { seen++; return { text: "x" } },
    dispose: async () => {} }
  const { client, server } = await connect(harness)
  try {
    const result = await client.callTool({ name: "maxrouter_chat", arguments: {
      site: "gemma", model: "ui-choice", conversationId: "s", agent: "a",
      messages: [{ role: "tool", content: "x", tool_call_id: "c1",
        spill: { locator: "fixture" } }] } })
    expect(result.isError).toBe(true)
    expect(seen).toBe(0)
  } finally { await client.close(); await server.close() }
})
