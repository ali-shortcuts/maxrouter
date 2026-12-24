import { test, expect } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import {
  accountForProvider, browserChatRequest, failureDescriptor, providerName,
  siteForProvider, toolUseDecision, validateProviderRoutes
} from "../integrations/deepseek-harness/bridge.ts"
import { createMcpServer } from "../src/browser/mcp.mjs"
import { createModelIdentity } from "../src/browser/model-identity.mjs"
import { createAccountModelIdentity } from "../src/browser/account-routing.mjs"
import {
  addAccount, createAccountRegistry, mergeLegacyConnections,
  serializeAccountRegistry
} from "../src/browser/accounts.mjs"
import plugin, { setup } from "../opencode2.mjs"

// Hosts2 lane: DSH tool-schema gate, per-account host routes/entries,
// MCP host-executed agent loop, OpenCode acceptance search/shell.
// Scripted doubles only; no live website, login, browser or resend.

const NOW = Date.now()
const HOUR = 3_600_000
const ACCOUNT = "123e4567-e89b-42d3-a456-426614174000"
const ACCOUNT2 = "123e4567-e89b-42d3-a456-426614174001"
const flagsAt = (level, extra = {}) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? NOW + HOUR : null, ...extra
})
const optInFor = (modelId, extra = {}) => ({
  modelId, acknowledged: "enable tools (untested)",
  issuedAt: NOW - 1_000, expiresAt: NOW + HOUR, ...extra
})
const duck = createModelIdentity({ site: "duckai", value: "duck-fixture", name: "Duck Fixture" })
const arena = createModelIdentity({
  site: "arena", mode: "Chat", modality: "Text", value: "arena-fixture", name: "Arena Fixture"
})

test("DSH tool gate: untested Duck denied, opt-in and Arena L4 allowed, failure outranks opt-in", () => {
  const untested = [{ id: duck.id, name: "Duck Fixture" }]
  expect(toolUseDecision(untested, duck.id, NOW)).toMatchObject({
    allowed: false, code: "BROWSER_TOOL_OPT_IN_REQUIRED", basis: null, modelId: duck.id
  })
  expect(toolUseDecision(
    [{ id: duck.id, name: "Duck Fixture", toolOptIn: optInFor(duck.id) }], duck.id, NOW))
    .toMatchObject({ allowed: true, code: null, basis: "owner-opt-in" })
  expect(toolUseDecision(
    [{ id: arena.id, name: "Arena Fixture", modelTestFlags: flagsAt(4) }], arena.id, NOW))
    .toMatchObject({ allowed: true, code: null, basis: "l4" })
  expect(toolUseDecision([{
    id: duck.id, name: "Duck Fixture",
    modelTestFlags: flagsAt(3, { failed: true }), toolOptIn: optInFor(duck.id)
  }], duck.id, NOW)).toMatchObject({
    allowed: false, code: "BROWSER_TOOL_TEST_FAILED", basis: null
  })
  // Expired, mismatched and forged evidence prove nothing.
  for (const entry of [
    { id: duck.id, name: "Duck", toolOptIn: optInFor(duck.id, { issuedAt: NOW - 2 * HOUR, expiresAt: NOW - 1 }) },
    { id: duck.id, name: "Duck", toolOptIn: optInFor(arena.id) },
    { id: duck.id, name: "Duck", modelTestFlags: flagsAt(4, { expiresAt: NOW - 1 }) },
    { id: duck.id, name: "Duck", modelTestFlags: flagsAt(3, { toolCallClaim: true }) }
  ]) expect(toolUseDecision([entry], duck.id, NOW).allowed).toBe(false)
  expect(toolUseDecision(untested, arena.id, NOW)).toMatchObject({
    allowed: false, code: "BROWSER_MODEL_UNAVAILABLE"
  })
  // Conflicting duplicates never let a forged L4 row win.
  expect(toolUseDecision([
    { id: duck.id, name: "Duck", modelTestFlags: flagsAt(4) },
    { id: duck.id, name: "Duck" }
  ], duck.id, NOW)).toMatchObject({ allowed: false, code: "BROWSER_CATALOGUE_AMBIGUOUS" })
  // Guidance is precise and says no website turn / schema was sent.
  const denied = failureDescriptor(new Error("BROWSER_TOOL_OPT_IN_REQUIRED"))
  expect(denied.code).toBe("MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED")
  expect(denied.message).toContain("no tool schemas were sent")
  expect(denied.message).toContain("enable tools (untested)")
  expect(failureDescriptor(new Error("BROWSER_TOOL_TEST_FAILED")).message)
    .toContain("does not override")
})

test("DSH per-account routes parse, validate and isolate conversation identity", () => {
  const route = `maxrouter-arena--${ACCOUNT}`
  expect(siteForProvider(route)).toBe("arena")
  expect(accountForProvider(route)).toBe(ACCOUNT)
  expect(accountForProvider("maxrouter-arena")).toBeNull()
  expect(providerName(route)).toContain("Arena")
  expect(providerName(route)).toContain(ACCOUNT.slice(0, 8))
  expect(() => validateProviderRoutes([
    "maxrouter-duckai", `maxrouter-duckai--${ACCOUNT}`, `maxrouter-duckai--${ACCOUNT2}`,
    "maxrouter-arena", route
  ])).not.toThrow()
  // Alias + canonical default route is still one duplicate registration.
  expect(() => validateProviderRoutes(["maxrouter-duckai", "multiverse-duckai"]))
    .toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  expect(() => validateProviderRoutes([route, route]))
    .toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  for (const bad of [
    "maxrouter-arena--Work", `multiverse-arena--${ACCOUNT}`,
    "maxrouter-openrouter--" + ACCOUNT, "maxrouter-arena--"
  ]) expect(() => siteForProvider(bad)).toThrow("BROWSER_PROVIDER_UNSUPPORTED")

  const base = {
    provider: route, model: `ui3-${"a".repeat(32)}`, sessionId: "same-session",
    messages: [{ role: "user", content: [{ type: "text", text: "Inspect." }] }],
    tools: [{ name: "read", description: "Read", parameters: { type: "object" } }]
  }
  const one = browserChatRequest(base)
  const two = browserChatRequest({ ...base, provider: `maxrouter-arena--${ACCOUNT2}` })
  const again = browserChatRequest(base)
  expect(one.account).toBe(ACCOUNT)
  expect(one.agent).toContain(ACCOUNT)
  expect(again.conversationId).toBe(one.conversationId)
  expect(two.conversationId).not.toBe(one.conversationId)
  // Legacy default route keeps its pre-account identity exactly.
  const legacy = browserChatRequest({ ...base, provider: "multiverse-arena" })
  const canonical = browserChatRequest({ ...base, provider: "maxrouter-arena" })
  expect(legacy.account).toBeUndefined()
  expect(legacy.conversationId).toBe(canonical.conversationId)
})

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
const adapterModule = await loadDshAdapter("../integrations/deepseek-harness/index.ts")

function dshHarness({ catalog, accounts = null, script = [{ text: "done" }] }) {
  const calls = []
  return {
    calls,
    listSites: () => ["duckai", "arena"].map((id) => ({
      id, mappingReady: true, connectionConfigured: true,
      ...(accounts?.[id] ? { accounts: accounts[id] } : {})
    })),
    models: async (input) => {
      calls.push({ models: input })
      return { site: input.site, models: catalog(input), capabilities: {} }
    },
    chat: async (request) => {
      calls.push({ chat: request })
      const step = script[calls.filter((c) => c.chat).length - 1]
      if (!step) throw new Error("FIXTURE_SCRIPT_EXHAUSTED")
      return { text: step.text ?? "", toolCall: step.toolCall, conversationId: request.conversationId, cached: false }
    },
    lastDiscoveryError: () => null,
    dispose: async () => {}
  }
}
const collect = async (adapter, options) => {
  const chunks = []
  for await (const chunk of adapter.stream(options)) chunks.push(chunk)
  return chunks
}
const dshTools = [
  { name: "read", description: "Read", parameters: { type: "object", properties: { path: { type: "string" } } } },
  { name: "grep", description: "Search", parameters: { type: "object", properties: { pattern: { type: "string" } } } },
  { name: "edit", description: "Edit", parameters: { type: "object", properties: { path: { type: "string" } } } },
  { name: "pwsh", description: "Shell", parameters: { type: "object", properties: { command: { type: "string" } } } }
]

test.skipIf(!adapterModule)("DSH adapter gates schemas before chat and caches only positive evidence", async () => {
  let opted = false
  const harness = dshHarness({
    catalog: () => [{
      id: duck.id, name: "Duck Fixture",
      ...(opted ? { toolOptIn: optInFor(duck.id) } : {})
    }],
    script: [{ text: "tool turn accepted" }, { text: "second accepted" }, { text: "plain accepted" }]
  })
  const adapter = new adapterModule.MaxRouterBrowserAdapter(harness)
  const options = {
    provider: "maxrouter-duckai", model: duck.id, sessionId: "gate-session",
    messages: [{ role: "user", content: [{ type: "text", text: "Read it." }] }],
    tools: dshTools
  }
  const denied = await collect(adapter, options).catch((e) => e)
  expect(denied.code).toBe("MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED")
  expect(harness.calls.filter((c) => c.chat)).toHaveLength(0)
  // Denial is not cached: after the owner adds the exact opt-in, an
  // explicit new message re-checks and proceeds. No automatic resend.
  opted = true
  expect((await collect(adapter, options)).at(-1).reason.kind).toBe("stop")
  expect(harness.calls.filter((c) => c.chat)).toHaveLength(1)
  expect(harness.calls.find((c) => c.chat).chat.tools.map((t) => t.function.name))
    .toEqual(["read", "grep", "edit", "pwsh"])
  // Positive evidence is cached briefly: the next tool turn does not
  // rediscover (one-window: no catalogue tab churn between turns).
  const discoveries = harness.calls.filter((c) => c.models).length
  await collect(adapter, options)
  expect(harness.calls.filter((c) => c.models)).toHaveLength(discoveries)
  // Plain chat without schemas is never gated by tool evidence.
  opted = false
  const plain = await collect(adapter, { ...options, tools: undefined })
    .catch((e) => e)
  expect(plain.code).toBeUndefined()
  await adapter.dispose()
})

test.skipIf(!adapterModule)("DSH per-account route lists ui3, selects that account and isolates identity", async () => {
  const identity = createAccountModelIdentity({
    accountSlot: ACCOUNT, site: "arena", mode: "Chat", modality: "Text",
    value: "arena-fixture", name: "Arena Fixture"
  })
  const accounts = {
    arena: [
      { accountId: ACCOUNT2, label: "Account 1", slot: 1, enabled: true, active: true, state: "connected", providerRoute: "maxrouter-arena", displayName: "MaxRouter · Arena · Account 1" },
      { accountId: ACCOUNT, label: "Work", slot: 2, enabled: true, active: false, state: "connected", providerRoute: `maxrouter-arena--${ACCOUNT}`, displayName: "MaxRouter · Arena · Work" }
    ]
  }
  const harness = dshHarness({
    accounts,
    catalog: (input) => input.account === ACCOUNT
      ? [{ id: identity.id, name: "Arena Fixture", modelTestFlags: flagsAt(4), tool_call: true,
          identity: { site: "arena", mode: "Chat", modality: "Text", provider: null, kind: "named", value: "arena-fixture", accountId: ACCOUNT } }]
      : [],
    script: [{ text: "arena account done" }]
  })
  const adapter = new adapterModule.MaxRouterBrowserAdapter(harness)
  const route = `maxrouter-arena--${ACCOUNT}`
  expect(await adapter.listModels(route)).toEqual([{
    provider: route, id: identity.id,
    name: "Arena Fixture", inputModalities: ["text"]
  }])
  expect(harness.calls.at(-1).models).toEqual({ site: "arena", account: ACCOUNT })
  const chunks = await collect(adapter, {
    provider: route, model: identity.id, sessionId: "arena-session",
    messages: [{ role: "user", content: [{ type: "text", text: "Search then read." }] }],
    tools: dshTools
  })
  expect(chunks.at(-1).reason.kind).toBe("stop")
  const chat = harness.calls.find((c) => c.chat).chat
  expect(chat.account).toBe(ACCOUNT)
  expect(chat.agent).toContain(ACCOUNT)
  // Unknown account route fails precisely before discovery/chat.
  const missing = await adapter.resolveModel(
    `maxrouter-arena--${"123e4567-e89b-42d3-a456-426614174099"}`, identity.id)
    .catch((e) => e)
  expect(missing.code).toBe("MAXROUTER_BROWSER_ACCOUNT_NOT_FOUND")
  await adapter.dispose()
})

function hostCtx(captured) {
  return {
    options: {},
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => { const value = { id }; cb(value); captured.integrations.push(value) },
        method: { update: (method) => captured.methods.push(method) }
      }),
      connection: { active: async () => undefined }
    },
    provider: {
      transform: async (fn) => fn({ add: (entry) => captured.providers.push(entry) }),
      reload: async () => {}
    },
    model: { reload: async () => {} },
    session: {
      hook: async (name, fn, options) => {
        captured.hooks.push({ name, providerID: options.providerID })
        return { dispose: async () => {} }
      }
    },
    aisdk: { hook: async () => {} }
  }
}

test("OpenCode setup registers slot-2 account entries beside enabled slot-1 legacy entries", async () => {
  const profile1 = "11111111-1111-4111-8111-111111111111"
  const profile2 = "22222222-2222-4222-8222-222222222222"
  const profile3 = "33333333-3333-4333-8333-333333333333"
  const profile4 = "44444444-4444-4444-8444-444444444444"
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { duckai: profile1, arena: profile3 }, { now: NOW })
  registry = addAccount(registry, "duckai",
    { label: "Work", profileId: profile2, now: NOW }).registry
  registry = addAccount(registry, "arena",
    { label: "Research", profileId: profile4, now: NOW }).registry
  const duckWork = registry.sites.duckai.accounts[1]
  const arenaWork = registry.sites.arena.accounts[1]

  const root = mkdtempSync(join(tmpdir(), "maxrouter-hosts2-opencode-"))
  const previous = process.env.MAXROUTER_CONFIG_DIR
  process.env.MAXROUTER_CONFIG_DIR = root
  try {
    writeFileSync(join(root, "accounts.json"), serializeAccountRegistry(registry))
    // Isolated-profile account gating is the subject; the
    // existing-browser default entries are not account-gated.
    writeFileSync(join(root, "browser.json"), JSON.stringify({ sites:
      Object.fromEntries(["duckai", "g4f", "askai", "t3-chat", "gemma",
        "infinall", "arena", "deepseek"]
        .map((id) => [id, { existingBrowser: false }])) }))
    const captured = { integrations: [], methods: [], providers: [], hooks: [] }
    const cleanup = await plugin.setup(hostCtx(captured))
    try {
      const ids = captured.providers.map((entry) => entry.info.id)
      // Only duckai/arena hold an enabled slot 1 in this registry;
      // the other sites' legacy entries register nothing once a
      // registry exists without their slot 1.
      for (const site of ["duckai", "arena"])
        expect(ids).toContain(site)
      for (const site of ["g4f", "askai", "t3-chat", "gemma", "infinall", "deepseek-chat"])
        expect(ids).not.toContain(site)
      expect(ids).toContain(`maxrouter-duckai--${duckWork.id}`)
      expect(ids).toContain(`maxrouter-arena--${arenaWork.id}`)
      expect(captured.providers.find(
        (entry) => entry.info.id === `maxrouter-duckai--${duckWork.id}`).info.name)
        .toBe("MaxRouter · Duck.ai · Work")
      expect(captured.hooks.some((hook) =>
        hook.name === "http.request" && hook.providerID === `maxrouter-arena--${arenaWork.id}`))
        .toBe(true)
      // No profile reference is advertised in provider inventory.
      expect(JSON.stringify(captured.providers)).not.toContain(profile2)
      expect(JSON.stringify(captured.providers)).not.toContain(profile4)
    } finally { await cleanup() }
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
  }
  expect(typeof setup).toBe("function")
})

async function connectMcp(harness) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "hosts2-fixture", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  return { client, server }
}

test("MCP is a host-executed agent loop for Duck and Arena identities, not advice-only", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "maxrouter-hosts2-mcp-"))
  writeFileSync(join(workspace, "note.txt"), "status: draft\nneedle: hosts2\n")
  const plans = {
    duckai: ["read", "grep", "edit", "bash"],
    arena: ["grep", "read", "bash", "edit", "bash"]
  }
  const seen = []
  const harness = {
    chat: async (args) => {
      seen.push(args)
      const toolResults = args.messages.filter((m) => m.role === "tool")
      const plan = plans[args.site]
      const step = plan[toolResults.length]
      if (!step) return { text: `${args.site} done`, conversationId: args.conversationId, cached: false }
      const argsByTool = {
        read: { path: "note.txt" },
        grep: { pattern: "needle" },
        edit: { path: "note.txt", old: "draft", next: "final" },
        bash: { command: "node -e \"console.log(require('fs').readFileSync('note.txt','utf8').trim())\"" }
      }
      return {
        text: "", conversationId: args.conversationId, cached: false,
        toolCall: {
          id: `call_${args.site}_${toolResults.length}`, type: "function",
          function: { name: step, arguments: JSON.stringify(argsByTool[step]) }
        }
      }
    },
    dispose: async () => {}
  }
  const execute = (name, args) => {
    if (name === "read") return readFileSync(join(workspace, args.path), "utf8")
    if (name === "grep") {
      const text = readFileSync(join(workspace, "note.txt"), "utf8")
      return text.split("\n").filter((line) => line.includes(args.pattern)).join("\n")
    }
    if (name === "edit") {
      const before = readFileSync(join(workspace, args.path), "utf8")
      writeFileSync(join(workspace, args.path), before.replace(args.old, args.next))
      return "edited"
    }
    if (name === "bash") {
      // Host approval fixture: only this exact verification command runs.
      if (!args.command.startsWith("node -e ")) throw new Error("approval denied")
      return execFileSync("node", ["-e",
        "console.log(require('fs').readFileSync('note.txt','utf8').trim())"],
        { cwd: workspace, encoding: "utf8" })
    }
    throw new Error(`unknown tool ${name}`)
  }
  const hostTools = ["read", "grep", "edit", "bash"].map((name) => ({
    type: "function",
    function: { name, description: name, parameters: { type: "object" } }
  }))
  const { client, server } = await connectMcp(harness)
  try {
    for (const [site, model] of [["duckai", duck.id], ["arena", arena.id]]) {
      if (site === "arena")
        writeFileSync(join(workspace, "note.txt"), "status: draft\nneedle: hosts2\n")
      const messages = [{ role: "user", content: `Fix note.txt via ${site}.` }]
      let final = ""
      for (let turn = 0; turn < 8; turn++) {
        const result = await client.callTool({ name: "maxrouter_chat", arguments: {
          site, account: ACCOUNT, model, conversationId: `${site}-session`,
          agent: "hosts2-agent", messages, tools: hostTools, toolChoice: "auto"
        } })
        expect(result.isError).not.toBe(true)
        const parsed = JSON.parse(result.content[0].text)
        if (!parsed.toolCall) { final = parsed.text; break }
        const call = parsed.toolCall
        const output = execute(call.function.name, JSON.parse(call.function.arguments))
        messages.push(
          { role: "assistant", content: null, tool_calls: [call] },
          { role: "tool", tool_call_id: call.id, name: call.function.name, content: output }
        )
      }
      expect(final).toBe(`${site} done`)
      expect(readFileSync(join(workspace, "note.txt"), "utf8")).toContain("status: final")
    }
    expect(seen.every((args) => args.account === ACCOUNT)).toBe(true)
    expect(seen.filter((args) => args.site === "duckai").map((args) => args.model))
      .toEqual(Array(5).fill(duck.id))
    expect(seen.filter((args) => args.site === "arena").map((args) => args.model))
      .toEqual(Array(6).fill(arena.id))
  } finally { await client.close(); await server.close() }
}, 30000)

test("MCP refuses an unlisted or malformed toolCall instead of handing it to the host", async () => {
  let mode = "unlisted"
  const harness = {
    chat: async () => ({
      text: "", conversationId: "conv", cached: false,
      toolCall: mode === "unlisted"
        ? { id: "call_bad", type: "function", function: { name: "bash", arguments: "{\"command\":\"id\"}" } }
        : { id: "call_bad", type: "function", function: { name: "read", arguments: "not-json" } }
    }),
    dispose: async () => {}
  }
  const { client, server } = await connectMcp(harness)
  const base = {
    site: "duckai", model: duck.id, conversationId: "s1", agent: "agent",
    messages: [{ role: "user", content: "Read." }],
    tools: [{ type: "function", function: { name: "read", parameters: { type: "object" } } }]
  }
  try {
    const unlisted = await client.callTool({ name: "maxrouter_chat", arguments: base })
    expect(unlisted.isError).toBe(true)
    expect(JSON.parse(unlisted.content[0].text).error).toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
    mode = "malformed"
    const malformed = await client.callTool({ name: "maxrouter_chat", arguments: base })
    expect(malformed.isError).toBe(true)
    expect(JSON.parse(malformed.content[0].text).error).toBe("BROWSER_TOOL_CALL_INVALID")
  } finally { await client.close(); await server.close() }
})

test("OpenCode acceptance double covers read/search/edit/shell for Duck and Arena", () => {
  const script = readFileSync(new URL("../scripts/opencode-acceptance.mjs", import.meta.url), "utf8")
  for (const phrase of [
    "ACCEPTANCE:agent-loop", "grep", "bash", "ACCEPTANCE_SHELL_OK",
    "duckai", "arena", "toolNames="
  ]) expect(script).toContain(phrase)
  const guide = readFileSync(new URL("../docs/INSTALL-OPENCODE.md", import.meta.url), "utf8")
  expect(guide).toContain("search")
  expect(guide).toContain("shell")
})
