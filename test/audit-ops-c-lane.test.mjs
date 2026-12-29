import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync }
  from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { optionsFor } from "../opencode2.mjs"
import { createMcpServer, mcpStartupFailureCode }
  from "../src/browser/mcp.mjs"

// Audit sub-lane C (hosts/config/MCP): existingBrowser doc default,
// opencode2 plugin-options shape, MCP advertised-schema enforcement,
// and the MCP startup failure code. No surface is removed: all eight
// MCP tools and every host entry stay registered.

test("config types document absent/true as the existing-browser default", () => {
  // src/config.ts is always checked. dist/ is gitignored build
  // output, absent in a fresh checkout before `bun run build`, so
  // the built declaration is checked exactly when it exists (same
  // dist-absent handling as bug-hunt-cycle2-selfupdate).
  const paths = ["../src/config.ts"]
  if (existsSync(new URL("../dist/config.d.ts", import.meta.url)))
    paths.push("../dist/config.d.ts")
  for (const path of paths) {
    const text = readFileSync(new URL(path, import.meta.url), "utf8")
    expect(text).toContain("absent or true")
    expect(text).toContain("Only an explicit")
    expect(text).not.toContain("Absent/false keeps the")
  }
})

test("optionsFor: mistyped plugin options fail coded, naming the field, never echoing the value", () => {
  const secret = "SECRET_MARKER_VALUE"
  const invalid = [
    // Top-level non-objects were silently coerced to {} (the default
    // existing-browser mode) before this fix.
    [secret, "options"],
    [[{ existingBrowser: false }], "options"],
    [false, "options"],
    // Per-site non-objects: the isolation opt-in the user meant is lost.
    [{ duckai: false }, "options.duckai"],
    [{ duckai: secret }, "options.duckai"],
    [{ gemma: [] }, "options.gemma"],
    [{ arena: null }, "options.arena"],
    // Mistyped isolation flag, flat and per-site.
    [{ existingBrowser: "false" }, "options.existingBrowser"],
    [{ existingBrowser: 0 }, "options.existingBrowser"],
    [{ duckai: { existingBrowser: "false" } },
      "options.duckai.existingBrowser"],
    [{ timeoutMs: 5000, gemma: { existingBrowser: secret } },
      "options.gemma.existingBrowser"]
  ]
  for (const [options, field] of invalid) {
    let error
    try { optionsFor("duckai", options) } catch (e) { error = e }
    expect(error).toBeDefined()
    expect(error.message).toContain("INVALID_BROWSER_OPTIONS")
    expect(error.message).toContain(`"${field}"`)
    expect(error.message).not.toContain(secret)
  }
})

test("optionsFor: valid plugin options are unchanged", () => {
  expect(optionsFor("duckai", undefined)).toEqual({})
  expect(optionsFor("duckai", null)).toEqual({})
  expect(optionsFor("duckai", {})).toEqual({})
  expect(optionsFor("duckai", { existingBrowser: false }))
    .toEqual({ existingBrowser: false })
  expect(optionsFor("duckai", { existingBrowser: true, timeoutMs: 5000 }))
    .toEqual({ existingBrowser: true, timeoutMs: 5000 })
  const mixed = { existingBrowser: false, timeoutMs: 5000,
    duckai: { timeoutMs: 9000 }, gemma: {} }
  expect(optionsFor("duckai", mixed))
    .toEqual({ existingBrowser: false, timeoutMs: 9000 })
  expect(optionsFor("gemma", mixed))
    .toEqual({ existingBrowser: false, timeoutMs: 5000 })
  expect(optionsFor("arena", mixed))
    .toEqual({ existingBrowser: false, timeoutMs: 5000 })
})

async function connectMcp(harness) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "audit-ops-c", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  return { client, server }
}

test("MCP enforces the advertised input schema before the harness", async () => {
  const seen = []
  const harness = {
    listSites: () => { seen.push("sites"); return [] },
    models: async (args) => { seen.push(args); return { models: [] } },
    chat: async (args) => { seen.push(args); return { text: "ok" } },
    modelTest: async (args) => { seen.push(args); return { status: "blocked" } },
    accounts: async (args) => { seen.push(args); return { accounts: [] } },
    status: async (args) => { seen.push(args); return { site: args.site } },
    closeConversation: async (args) => { seen.push(args); return {} },
    dispose: async () => {}
  }
  const { client, server } = await connectMcp(harness)
  const chatBase = { site: "gemma", model: "ui-x", conversationId: "s1",
    agent: "planner", messages: [{ role: "user", content: "hi" }] }
  const bogus = [
    // Enum: unknown site / auth / action / role / tool type.
    ["maxrouter_models", { site: "not-a-site" }],
    ["maxrouter_models", { site: "gemma", auth: "admin" }],
    ["maxrouter_accounts", { action: "explode" }],
    ["maxrouter_chat", { ...chatBase,
      messages: [{ role: "root", content: "hi" }] }],
    // Types: numbers/booleans/null where strings belong and back.
    ["maxrouter_models", { site: 42 }],
    ["maxrouter_models", { site: null }],
    ["maxrouter_accounts", { action: "add", site: "gemma", enabled: "yes" }],
    ["maxrouter_chat", { ...chatBase, parallelToolCalls: "yes" }],
    ["maxrouter_chat", { ...chatBase,
      messages: [{ role: "user", content: 7 }] }],
    ["maxrouter_chat", { ...chatBase, toolChoice: 7 }],
    ["maxrouter_chat", { ...chatBase, tools: [{ type: "function",
      function: { name: "read", parameters: "not-an-object" } }] }],
    // Numeric bounds and integer type.
    ["maxrouter_model_test",
      { site: "gemma", model: "ui-x", auth: "guest", upTo: 6 }],
    ["maxrouter_model_test",
      { site: "gemma", model: "ui-x", auth: "guest", level: -1 }],
    ["maxrouter_model_test",
      { site: "gemma", model: "ui-x", auth: "guest", upTo: 1.5 }],
    // String lengths.
    ["maxrouter_chat", { ...chatBase, agent: "a".repeat(257) }],
    ["maxrouter_chat", { ...chatBase, model: "" }],
    ["maxrouter_accounts",
      { action: "add", site: "gemma", label: "x".repeat(41) }],
    // Array lengths, top-level and nested.
    ["maxrouter_chat", { ...chatBase, messages: [] }],
    ["maxrouter_chat", { ...chatBase,
      messages: Array.from({ length: 201 },
        () => ({ role: "user", content: "hi" })) }],
    ["maxrouter_chat", { ...chatBase,
      tools: Array.from({ length: 129 }, () => ({ type: "function",
        function: { name: "read", parameters: { type: "object" } } })) }],
    ["maxrouter_chat", { ...chatBase, messages: [{ role: "assistant",
      content: null, tool_calls: [
        { id: "c1", type: "function",
          function: { name: "read", arguments: "{}" } },
        { id: "c2", type: "function",
          function: { name: "read", arguments: "{}" } }] }] }],
    // Missing required keys, nested and top-level.
    ["maxrouter_models", {}],
    ["maxrouter_chat", { ...chatBase,
      messages: [{ content: "hi" }] }],
    ["maxrouter_chat", { ...chatBase, tools: [{ type: "function",
      function: { name: "read" } }] }]
  ]
  try {
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual([
      "maxrouter_sites", "maxrouter_models", "maxrouter_chat",
      "maxrouter_close_conversation", "maxrouter_model_test",
      "maxrouter_accounts", "maxrouter_bug_bundle", "maxrouter_status"])
    for (const [name, args] of bogus) {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError).toBe(true)
      expect(JSON.parse(result.content[0].text).error)
        .toBe("INVALID_MESSAGES")
    }
    expect(seen).toEqual([])
    // Unknown tool: a distinct precise code, not the validation code.
    const unknown = await client.callTool(
      { name: "maxrouter_nope", arguments: {} })
    expect(unknown.isError).toBe(true)
    expect(JSON.parse(unknown.content[0].text).error)
      .toBe("MCP_UNKNOWN_TOOL")
    expect(seen).toEqual([])
    // Valid calls still reach the harness unchanged.
    const ok = await client.callTool(
      { name: "maxrouter_chat", arguments: chatBase })
    expect(ok.isError).not.toBe(true)
    const okTest = await client.callTool({ name: "maxrouter_model_test",
      arguments: { site: "gemma", model: "ui-x", auth: "guest", upTo: 5 } })
    expect(okTest.isError).not.toBe(true)
    expect(seen).toHaveLength(2)
  } finally { await client.close(); await server.close() }
})

test("mcpStartupFailureCode surfaces only the coded cause", () => {
  expect(mcpStartupFailureCode(
    new Error("ACCOUNT_INVALID_REGISTRY: /home/owner/secret/path")))
    .toBe("ACCOUNT_INVALID_REGISTRY")
  const coded = new Error("raw message with SECRET_MARKER")
  coded.code = "BROWSER_CONFIG_UNTRUSTED"
  expect(mcpStartupFailureCode(coded)).toBe("BROWSER_CONFIG_UNTRUSTED")
  expect(mcpStartupFailureCode(new Error("boom SECRET_MARKER")))
    .toBe("MCP_START_FAILED")
  expect(mcpStartupFailureCode(null)).toBe("MCP_START_FAILED")
  const forged = new Error("x")
  forged.code = "not a code /home/owner"
  expect(mcpStartupFailureCode(forged)).toBe("MCP_START_FAILED")
})

test("maxrouter-mcp startup failure names its precise code, never the raw error", () => {
  const dir = mkdtempSync(join(tmpdir(), "maxrouter-mcp-start-"))
  try {
    writeFileSync(join(dir, "accounts.json"),
      "{corrupt SECRET_MARKER_VALUE")
    const bin = fileURLToPath(new URL("../bin/maxrouter-mcp.mjs",
      import.meta.url))
    const run = spawnSync(process.execPath, [bin], {
      encoding: "utf8", timeout: 30_000, input: "",
      env: { ...process.env, MAXROUTER_CONFIG_DIR: dir }
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("MCP_START_FAILED")
    expect(run.stderr).toContain("ACCOUNT_INVALID_REGISTRY")
    expect(run.stderr).not.toContain("SECRET_MARKER_VALUE")
    expect(run.stderr).not.toContain(dir)
    expect(run.stdout).toBe("")
  } finally { rmSync(dir, { recursive: true, force: true }) }
  // Spawning the real entry point can exceed the default 5s test
  // bound on a loaded machine; the spawn itself is bounded above.
}, 30_000)
