import { test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { safeFailure, responseFor, sanitizedGuardState } from "../../src/browser/provider.mjs"
import { createMcpServer, MCP_TOOLS } from "../../src/browser/mcp.mjs"
import { failureDescriptor } from "../../integrations/deepseek-harness/bridge.ts"

const CODES = [
  "BROWSER_CONFIG_UNTRUSTED",
  "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
  "BROWSER_AGENT_GUARD_INVALID_INPUT"
]
const ESCALATIONS = [
  { code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", keyword: "$ref",
    path: "$.path", message: "secret https://evil.example/?token=x" },
  { code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", keyword: "format",
    path: "$.nested[0].email", message: "secret" },
  { code: "EVIL_CODE", keyword: "https://evil.example", path: "$.x", message: "secret" },
  { code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", keyword: "pattern",
    path: "$.a b;rm", message: "secret" }
]
const DECISION = {
  action: "stop", kind: "tool-call", reason: "schema-escalated",
  code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", toolName: "read_file",
  hash: "a".repeat(64), repairPrompt: "secret prompt", claims: ["secret"],
  acceptedAsDone: false, escalations: ESCALATIONS,
  issues: [{ code: "BROWSER_TOOL_ARGUMENT_TYPE", keyword: "type", path: "$.path",
    message: "secret" }]
}
const CLEAN_ESCALATIONS = [
  { code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", keyword: "$ref", path: "$.path" },
  { code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", keyword: "format", path: "$.nested[0].email" }
]

test("provider allowlist preserves the three codes instead of collapsing them", () => {
  for (const code of CODES)
    expect(safeFailure(new Error(`${code}: private detail https://evil.example`))).toBe(code)
})

test("sanitizedGuardState keeps only allowlisted coded fields", () => {
  const clean = sanitizedGuardState({ guardDecision: DECISION, guardEscalations: ESCALATIONS })
  expect(clean.guardEscalations).toEqual(CLEAN_ESCALATIONS)
  expect(clean.guardDecision).toEqual({
    action: "stop", kind: "tool-call", reason: "schema-escalated",
    code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", toolName: "read_file",
    acceptedAsDone: false, escalations: CLEAN_ESCALATIONS,
    issues: [{ code: "BROWSER_TOOL_ARGUMENT_TYPE", keyword: "type", path: "$.path" }]
  })
  expect(JSON.stringify(clean)).not.toContain("secret")
  expect(JSON.stringify(clean)).not.toContain("evil.example")
  expect(sanitizedGuardState({ guardDecision: { action: "evil", code: "X" } })).toBeNull()
  expect(sanitizedGuardState(null)).toBeNull()
  expect(sanitizedGuardState({})).toBeNull()
})

test("provider success response forwards sanitized guard state (json + stream)", async () => {
  const extra = { guardDecision: { ...DECISION, action: "allow", reason: null, code: null, escalations: [] },
    guardEscalations: [] }
  const json = await responseFor("hi", "m", false, "conv-1", null, extra).json()
  expect(json.guardDecision.action).toBe("allow")
  expect(json.guardEscalations).toEqual([])
  expect(JSON.stringify(json)).not.toContain("secret")
  const sse = await responseFor("hi", "m", true, "conv-1", null, extra).text()
  expect(sse).toContain('"guardDecision"')
  expect(sse).not.toContain("secret")
  const bare = await responseFor("hi", "m", false, "conv-1").json()
  expect(bare.guardDecision).toBeUndefined()
})

test("DSH failureDescriptor surfaces the three codes with guidance, never collapsed", () => {
  for (const code of CODES) {
    const d = failureDescriptor(new Error(`${code}: secret https://evil.example`))
    expect(d.code).toBe(`MAXROUTER_${code}`)
    expect(d.message).toContain(code)
    expect(d.message).not.toContain("evil.example")
    expect(d.message).not.toContain("Inspect the local browser status, then send a new message")
  }
})

test("DSH failureDescriptor forwards sanitized guard decision/escalations", () => {
  const error = new Error("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
  error.guardDecision = DECISION
  error.guardEscalations = ESCALATIONS
  const d = failureDescriptor(error)
  expect(d.message).toContain("action=stop")
  expect(d.message).toContain("$ref at $.path")
  expect(d.message).toContain("format at $.nested[0].email")
  expect(d.message).not.toContain("secret")
  expect(d.message).not.toContain("evil.example")
  expect(d.message).not.toContain("a".repeat(64))
})

test("MCP status description states aggregates-only unattributed truth", () => {
  const status = MCP_TOOLS.find((tool) => tool.name === "maxrouter_status")
  expect(status.description).toContain("aggregate")
  expect(status.description).toContain("checkpoint and stall are null")
  expect(status.description).not.toContain("most recent checkpoint is reported unattributed")
})

test("harness probe comment matches the runtime probe that now exists", async () => {
  const source = await readFile(new URL("../../src/browser/harness.mjs", import.meta.url), "utf8")
  expect(source).not.toContain("Current BrowserRuntime supplies no probe")
  expect(source).toContain("runCodingLoop")
})

async function connect(harness) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "local-fixture", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  return { client, server }
}

test("MCP chat forwards sanitized guard state on success and on guard refusal", async () => {
  let calls = 0
  const harness = {
    chat: async () => {
      calls++
      if (calls === 1) return { text: "ok", conversationId: "conv-1",
        guardDecision: { ...DECISION, action: "allow", reason: null, code: null, escalations: [] },
        guardEscalations: [] }
      const error = new Error("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED: secret")
      error.guardDecision = DECISION
      error.guardEscalations = ESCALATIONS
      throw error
    },
    dispose: async () => {}
  }
  const { client, server } = await connect(harness)
  try {
    const args = { site: "gemma", model: "ui-choice", conversationId: "s", agent: "a",
      messages: [{ role: "user", content: "hi" }] }
    const ok = JSON.parse((await client.callTool({ name: "maxrouter_chat", arguments: args })).content[0].text)
    expect(ok.guardDecision.action).toBe("allow")
    expect(ok.guardEscalations).toEqual([])
    const badResult = await client.callTool({ name: "maxrouter_chat", arguments: args })
    expect(badResult.isError).toBe(true)
    const bad = JSON.parse(badResult.content[0].text)
    expect(bad.error).toBe("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    expect(bad.guardDecision.action).toBe("stop")
    expect(bad.guardEscalations).toEqual(CLEAN_ESCALATIONS)
    expect(badResult.content[0].text).not.toContain("secret")
    expect(badResult.content[0].text).not.toContain("evil.example")
  } finally { await client.close(); await server.close() }
})

test("MCP error preserves BROWSER_CONFIG_UNTRUSTED / guard-invalid codes", async () => {
  for (const code of ["BROWSER_CONFIG_UNTRUSTED", "BROWSER_AGENT_GUARD_INVALID_INPUT"]) {
    const { client, server } = await connect({
      chat: async () => { throw new Error(`${code}: /private/path secret`) },
      dispose: async () => {}
    })
    try {
      const result = await client.callTool({ name: "maxrouter_chat", arguments: {
        site: "gemma", model: "m", conversationId: "s", agent: "a",
        messages: [{ role: "user", content: "hi" }] } })
      expect(JSON.parse(result.content[0].text).error).toBe(code)
      expect(result.content[0].text).not.toContain("/private/path")
    } finally { await client.close(); await server.close() }
  }
})

test("provider fetch error carries code, guidance and sanitized guard state", async () => {
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const { BrowserRuntime } = await import("../../src/browser/runtime.mjs")
  const original = BrowserRuntime.prototype.chatTurn
  BrowserRuntime.prototype.chatTurn = async () => {
    const error = new Error("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    Object.defineProperties(error, {
      guardDecision: { value: DECISION },
      guardEscalations: { value: ESCALATIONS }
    })
    throw error
  }
  let hooks
  try {
    hooks = await defineBrowserProvider("gemma")({}, { existingBrowser: false })
    const loader = await hooks.auth.loader(async () => ({
      type: "oauth", access: "11111111-2222-4333-8444-555555555555",
      refresh: "browser:gemma"
    }))
    const response = await loader.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "ui-model-x",
          messages: [{ role: "user", content: "hi" }] })
      })
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.error.code).toBe("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    expect(body.error.message).toContain("cannot prove")
    expect(body.error.guardDecision.action).toBe("stop")
    expect(body.error.guardEscalations).toEqual(CLEAN_ESCALATIONS)
    expect(JSON.stringify(body)).not.toContain("secret")
    expect(JSON.stringify(body)).not.toContain("evil.example")
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks?.dispose()
  }
})
