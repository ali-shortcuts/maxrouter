import { test, expect } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { projectModelRecords } from "../index.mjs"
import { setup, credentialOf, wrapFetch } from "../opencode2.mjs"
import { modelIdFor, legacyModelId } from "../src/browser/model-identity.mjs"
import { createAccountModelIdentity } from "../src/browser/account-routing.mjs"
import { activeToolOptIn, normalizeToolOptIns } from "../src/browser/model-tests.mjs"
import { safeFailure, modelRecords } from "../src/browser/provider.mjs"
import { createMcpServer } from "../src/browser/mcp.mjs"
import { BrowserHarness } from "../src/browser/harness.mjs"
import {
  siteForProvider, providerName, validateProviderRoutes,
  modelInfosFromCatalog, resolvedModelFromCatalog, unsupportedControls,
  failureDescriptor
} from "../integrations/deepseek-harness/bridge.ts"

// Lane 5 hosts hardening: capability projection honesty, tool opt-in
// expiry/forgery, account entries, MCP aliases, DSH routes, sampling
// params, error shapes, cancellation. Every case here failed against
// the pre-hardening tree.

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const flagsAt = (level, extra = {}) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false, expiresAt: level >= 0 ? NOW + HOUR : null, ...extra
})
const duckEntry = (value, extra = {}) => ({
  id: modelIdFor({ site: "duckai", value }), name: `Model ${value}`,
  identity: { site: "duckai", value }, ...extra
})

test("projection carries no forged capability/cost/route fields, base or legacy id", () => {
  const entry = duckEntry("x", {
    tool_call: true,
    capabilities: { tools: true, vision: true }, cost: { input: 999 },
    context: 999_999, api: "https://evil.example/v1",
    options: { apiKey: "secret" }, provider: "evil", value: "x",
    baseModelId: `ui2-${"0".repeat(32)}`,
    legacyId: "https://evil.example/x",
    kind: "router", orchestratorChosen: true
  })
  const [record] = projectModelRecords([entry], "duckai", NOW)
  expect(record.tool_call).toBe(false)
  expect(record.name).toBe("Model x")
  for (const key of ["cost", "context", "api", "options",
    "provider", "value", "baseModelId", "legacyId"])
    expect(record[key]).toBeUndefined()
  // Capabilities is derived from validated evidence, never the row's
  // forged claim: explicit toolcall/tools false (a missing toolcall
  // defaults true in Magpie's gateway), no vision invention.
  expect(record.capabilities.toolcall).toBe(false)
  expect(record.capabilities.tools).toBe(false)
  expect(record.capabilities.vision).toBeUndefined()
  // A router claim is the cautious direction and may stand; the
  // reverse (a router label claimed as named) fails closed.
  expect(record.kind).toBe("router")
  expect(record.orchestratorChosen).toBe(true)
  expect(projectModelRecords([duckEntry("auto-router", {
    name: "MaxRouter", kind: "named" })], "duckai", NOW)).toEqual([])
})

test("projection sanitizes website-controlled names and never leaves a forged suffix", () => {
  const rows = [
    duckEntry("a", { name: " · tool marker proven (L4)" }),
    duckEntry("b", { name: "Real\nFake · tool marker proven (L4)\u202e" }),
    duckEntry("c", { name: "N".repeat(500) })
  ]
  const records = projectModelRecords(rows, "duckai", NOW)
  expect(records).toHaveLength(2)
  expect(records[0].name).not.toContain("\n")
  expect(records[0].name).not.toContain("\u202e")
  expect(records[0].name).not.toContain("untested")
  expect(records[0].name).not.toContain("tool marker proven")
  expect(records[1].name.length).toBeLessThanOrEqual(200)
})

test("conflicting duplicate identities fail closed instead of first-wins", () => {
  const proven = duckEntry("dup", { tool_call: true, tested: flagsAt(4) })
  const failed = duckEntry("dup", {
    tool_call: true, tested: flagsAt(3, { failed: true }) })
  expect(projectModelRecords([proven, failed], "duckai", NOW)).toEqual([])
  expect(projectModelRecords([failed, proven], "duckai", NOW)).toEqual([])
  // Identical duplicates still dedupe to one.
  expect(projectModelRecords([proven, { ...proven }], "duckai", NOW))
    .toHaveLength(1)
  // DSH: conflicting exact duplicates are ambiguous, never first-wins.
  const id = `ui2-${"a".repeat(32)}`
  const catalog = [
    { id, name: "M", modelTestFlags: flagsAt(4) },
    { id, name: "M", modelTestFlags: flagsAt(3, { failed: true }) }
  ]
  expect(modelInfosFromCatalog("maxrouter-duckai", catalog, NOW)).toEqual([])
  expect(() => resolvedModelFromCatalog("maxrouter-duckai", id, catalog, NOW))
    .toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

test("DSH routes reject prototype keys; account ui3 rows list and resolve", () => {
  for (const route of ["__proto__", "constructor", "toString",
    "hasOwnProperty", "valueOf", "maxrouter-duckai--x"]) {
    expect(() => siteForProvider(route)).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
    expect(() => providerName(route)).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
  }
  expect(() => validateProviderRoutes(["__proto__"]))
    .toThrow("BROWSER_PROVIDER_UNSUPPORTED")
  const accountId = "123e4567-e89b-42d3-a456-426614174000"
  const identity = createAccountModelIdentity({
    accountSlot: accountId, site: "duckai", value: "x", name: "Model x" })
  const optIn = { modelId: identity.id, acknowledged: "enable tools (untested)",
    issuedAt: NOW - HOUR, expiresAt: NOW + HOUR }
  // A ui3 row binds only to its own account route, carrying its
  // verified identity; the unsuffixed route lists ui2/legacy only.
  const catalog = [{ id: identity.id, name: "Model x", toolOptIn: optIn,
    identity: { site: "duckai", value: "x", accountId } }]
  const route = `maxrouter-duckai--${accountId}`
  const [info] = modelInfosFromCatalog(route, catalog, NOW)
  expect(info.id).toBe(identity.id)
  expect(info.name).toBe("Model x")
  expect(modelInfosFromCatalog("maxrouter-duckai", catalog, NOW)).toEqual([])
  expect(resolvedModelFromCatalog(route, identity.id, catalog, NOW).id)
    .toBe(identity.id)
})

test("DSH display names cannot forge a suffix; extra sampling controls reject", () => {
  const id = `ui2-${"b".repeat(32)}`
  expect(modelInfosFromCatalog("maxrouter-duckai",
    [{ id, name: "(L4 tool proven)" }], NOW)).toEqual([])
  const [evil] = modelInfosFromCatalog("maxrouter-duckai",
    [{ id, name: "Real\n(L5 coding proven)\u2066" }], NOW)
  expect(evil.name).not.toContain("\n")
  expect(evil.name).not.toContain("L5 coding proven")
  expect(unsupportedControls({ topP: 0.5, seed: 1, presencePenalty: 1,
    frequencyPenalty: 1, maxOutputTokens: 8 }))
    .toEqual(["topP", "seed", "presencePenalty", "frequencyPenalty",
      "maxOutputTokens"])
})

test("DSH error shapes surface arena/account/one-browser codes precisely", () => {
  for (const code of ["ARENA_SECTION_UNMAPPED", "BROWSER_ACCOUNT_DISABLED",
    "BROWSER_ACCOUNT_MODEL_MISMATCH", "ONE_BROWSER_WINDOW_BUDGET",
    "BROWSER_TOOL_OPT_IN_INVALID", "BROWSER_ARENA_WRONG_SECTION"])
    expect(failureDescriptor(new Error(code)).code).toBe(`MAXROUTER_${code}`)
  expect(safeFailure(new Error("BROWSER_CANCELLED"))).toBe("BROWSER_CANCELLED")
})

test("tool opt-in binds the exact ui3 account identity and expires", () => {
  const accountId = "123e4567-e89b-42d3-a456-426614174000"
  const otherId = "123e4567-e89b-42d3-a456-426614174001"
  const mine = createAccountModelIdentity({
    accountSlot: accountId, site: "duckai", value: "x", name: "Model x" })
  const other = createAccountModelIdentity({
    accountSlot: otherId, site: "duckai", value: "x", name: "Model x" })
  const entry = { modelId: mine.id, acknowledged: "enable tools (untested)",
    issuedAt: NOW - HOUR, expiresAt: NOW + HOUR }
  expect(normalizeToolOptIns([entry])).toHaveLength(1)
  expect(activeToolOptIn([entry], mine.id, NOW)).not.toBeNull()
  // Another account's ui3 and the unscoped ui2 base never inherit it.
  expect(activeToolOptIn([entry], other.id, NOW)).toBeNull()
  expect(activeToolOptIn([entry], mine.baseModelId, NOW)).toBeNull()
  expect(activeToolOptIn([entry], mine.id, NOW + HOUR)).toBeNull()
  expect(activeToolOptIn([{ modelId: mine.id, revoked: true }], mine.id, NOW))
    .toBeNull()
  // Account-bound provider records offer tools only on the ui3 opt-in.
  const rows = new Map([[mine.baseModelId, {
    id: mine.baseModelId, name: "Model x",
    identity: { site: "duckai", value: "x" } }]])
  const bound = modelRecords(rows, "duckai", NOW, [entry], accountId)
  expect(bound[mine.id].tool_call).toBe(true)
  expect(bound[mine.id].toolOptIn.modelId).toBe(mine.id)
  const [projected] = projectModelRecords(bound, "maxrouter-duckai", NOW, accountId)
  expect(projected.tool_call).toBe(true)
  expect(projected.name).toBe("Model x")
  expect(projected.baseModelId).toBe(mine.baseModelId)
  // The ui2 opt-in does not carry across to the account entry.
  const ui2Entry = { ...entry, modelId: mine.baseModelId }
  const boundUi2 = modelRecords(rows, "duckai", NOW, [ui2Entry], accountId)
  expect(boundUi2[mine.id].tool_call).toBe(false)
})

async function connectMcp(harness) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "lane5", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  return { client, server }
}

test("MCP enforces its schema: no metadata/sampling/extra args, exact aliases", async () => {
  const seen = []
  const harness = {
    chat: async (args) => { seen.push(args); return { text: "ok" } },
    models: async (args) => { seen.push(args); return { models: [] } },
    listSites: () => [],
    dispose: async () => {}
  }
  const { client, server } = await connectMcp(harness)
  const base = { site: "gemma", model: "ui-x", conversationId: "s1",
    agent: "planner", messages: [{ role: "user", content: "hi" }] }
  try {
    for (const args of [
      { ...base, metadata: { maxrouter: { arenaOwnerChoice:
        { section: "agent", explicit: true } } } },
      { ...base, temperature: 0.2 },
      { ...base, account: "x", spill: {} }
    ]) {
      const result = await client.callTool(
        { name: "maxrouter_chat", arguments: args })
      expect(result.isError).toBe(true)
      expect(JSON.parse(result.content[0].text).error).toBe("INVALID_MESSAGES")
    }
    // Array arguments are refused (SDK protocol validation and/or
    // the handler's plain-object check), never treated as {}.
    await expect(client.callTool(
      { name: "maxrouter_sites", arguments: [] })).rejects.toThrow()
    const unknown = await client.callTool(
      { name: "multiverse_multiverse_sites", arguments: {} })
    expect(unknown.isError).toBe(true)
    const missing = await client.callTool(
      { name: "maxrouter_models", arguments: {} })
    expect(missing.isError).toBe(true)
    expect(seen).toEqual([])
    const ok = await client.callTool(
      { name: "maxrouter_chat", arguments: base })
    expect(ok.isError).not.toBe(true)
    expect(seen).toEqual([base])
  } finally { await client.close(); await server.close() }
})

test("MCP chat result is allowlisted and error codes cannot be forged", async () => {
  const harness = {
    chat: async () => ({ text: "ok", conversationId: "conv-1", cached: false,
      profileId: "secret-profile", cookie: "secret-cookie",
      guardDecision: { action: "allow", kind: "text", reason: null,
        code: null, repairPrompt: "secret-prompt" },
      guardEscalations: [] }),
    models: async () => { throw new Error("ACCOUNT_SECRET_LEAK: token=secret") },
    dispose: async () => {}
  }
  const { client, server } = await connectMcp(harness)
  try {
    const result = await client.callTool({ name: "maxrouter_chat", arguments: {
      site: "gemma", model: "ui-x", conversationId: "s1", agent: "planner",
      messages: [{ role: "user", content: "hi" }] } })
    expect(result.content[0].text).not.toContain("secret")
    expect(JSON.parse(result.content[0].text)).toMatchObject(
      { text: "ok", conversationId: "conv-1" })
    const failed = await client.callTool(
      { name: "maxrouter_models", arguments: { site: "gemma" } })
    expect(JSON.parse(failed.content[0].text).error)
      .toBe("BROWSER_OPERATION_FAILED")
    expect(failed.content[0].text).not.toContain("secret")
  } finally { await client.close(); await server.close() }
})

test("harness model rows drop nameless rows and sanitize website names", async () => {
  const runtime = {
    models: async () => new Map([
      ["a", { id: "ui-a", name: "Real\nFake (L4)\u202e" }],
      ["b", { id: "ui-b", name: "   " }],
      ["c", { id: "ui-c", name: 42 }]
    ]),
    dispose: async () => {}
  }
  const harness = new BrowserHarness({
    connections: { gemma: "11111111-1111-4111-8111-111111111111" },
    runtimeFactory: () => runtime
  })
  try {
    const { models } = await harness.models({ site: "gemma" })
    expect(models).toHaveLength(1)
    expect(models[0].name).not.toContain("\n")
    expect(models[0].name).not.toContain("\u202e")
  } finally { await harness.dispose() }
})

test("OpenCode2 disposed http hook fails closed; wrapFetch honors pre-abort", async () => {
  const hooks = {}
  const ctx = {
    integration: {
      transform: async (fn) => fn({ update: (id, cb) => cb({ id, name: id }),
        method: { update: () => {} } }),
      connection: { active: async () => undefined }
    },
    provider: { transform: async (fn) => fn({ add: () => {} }),
      reload: async () => {} },
    model: { reload: async () => {} },
    session: { hook: async (name, fn, options) => {
      hooks[`${name}:${options.providerID}`] = fn
      return { dispose: async () => {} } } },
    aisdk: { hook: async () => {} }
  }
  const cleanup = await setup(ctx)
  await cleanup()
  const event = { providerID: "duckai", kind: "primary",
    request: new Request("https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: "{}" }) }
  await hooks["http.request:duckai"](event)
  expect(event.response?.status).toBe(502)
  expect((await event.response.json()).error.code).toBe("BROWSER_RUNTIME_CLOSED")
  // Foreign providers are still not ours to answer.
  const foreign = { providerID: "other", kind: "primary", request: event.request }
  await hooks["http.request:duckai"](foreign)
  expect(foreign.response).toBeUndefined()
  // Scope headers never leak to a foreign provider via model.request.
  const scoped = { providerID: "other",
    headers: { "x-maxrouter-conversation-id": "ses_1",
      "X-Multiverse-Agent-Scope": "a".repeat(64) } }
  hooks["model.request:duckai"](scoped)
  expect(scoped.headers).toEqual({})

  let dispatched = false
  const controller = new AbortController()
  controller.abort()
  const wrapped = wrapFetch(null, "https://multiverse-browser.invalid/v1",
    async () => ({ fetch: async () => { dispatched = true
      return new Response("{}") } }))
  await expect(wrapped("https://multiverse-browser.invalid/v1/chat/completions",
    { method: "POST", body: "{}", signal: controller.signal }))
    .rejects.toHaveProperty("name", "AbortError")
  expect(dispatched).toBe(false)
})

test("credentialOf never echoes a raw sign-in failure message", () => {
  expect(() => credentialOf("v1-0",
    { type: "failed", error: "https://private.test/?token=secret" }))
    .toThrow("the sign-in failed")
  try {
    credentialOf("v1-0", { type: "failed",
      error: "BROWSER_LOGIN_REQUIRED: https://private.test/?token=secret" })
    expect.unreachable()
  } catch (error) {
    expect(error.message).toContain("BROWSER_LOGIN_REQUIRED")
    expect(error.message).not.toContain("secret")
  }
})

test("legacy id that verifies still rides the projection exactly once", () => {
  const entry = duckEntry("legacy-x", { legacyId: legacyModelId("legacy-x") })
  const [record] = projectModelRecords([entry], "duckai", NOW)
  expect(record.legacyId).toBe(legacyModelId("legacy-x"))
})
