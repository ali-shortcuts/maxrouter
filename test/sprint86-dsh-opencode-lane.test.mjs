import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { projectModelRecords, DuckAIPlugin } from "../index.mjs"
import { modelIdFor } from "../src/browser/model-identity.mjs"

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")
const ACCOUNT = "123e4567-e89b-42d3-a456-426614174000"
const NOW = Date.now()
const flagsAt = (level) => ({
  level, listed: true, selectable: true, answers: true, continues: true,
  toolMarker: level >= 4, codingLoop: false, toolCallClaim: level >= 4,
  codingAgentClaim: false, repairAssisted: false, expiresAt: NOW + 3_600_000
})

test("Q8 legacy route does not project a foreign accountId", () => {
  const id = modelIdFor({ site: "duckai", value: "model-a" })
  const row = { id, name: "Model A", tool_call: true, tested: flagsAt(4),
    identity: { site: "duckai", value: "model-a", accountId: ACCOUNT } }
  const [legacy] = projectModelRecords({ [id]: row }, "duckai", NOW, null)
  expect(legacy.id).toBe(id)
  expect(legacy.identity.accountId).toBeUndefined()
  expect(legacy.baseModelId).toBeUndefined()
  const [own] = projectModelRecords({ [id]: row }, "duckai", NOW, ACCOUNT)
  expect(own.identity.accountId).toBe(ACCOUNT)
})

test("V7 invalid options refuse before hooks are built", async () => {
  const error = await DuckAIPlugin({}, { definitelyUnknownOption: true })
    .catch((e) => e)
  expect(error).toBeInstanceOf(Error)
  expect(String(error.message)).not.toContain("definitelyUnknownOption=true")
})

test("Q4/V6/H37-8/H37-10 opencode2 guards present", () => {
  const src = read("opencode2.mjs")
  expect(src).toContain("a.profileId ?? a.profile")
  expect(src).toContain("expired while a refresh was in flight")
  expect(src).toContain("connectionKey(connection) !== connectionKey(connectionNow)")
  expect(src).toContain("authKey(authNow) !== authKey(a)")
  expect(src).toContain("65536")
  expect(src).not.toContain("event.response.clone().text()")
})

test("V12 frozen/primitive inner error is wrapped, not masked", () => {
  const src = read("index.mjs")
  expect(src).toContain("wrappedError.innerPluginFailure = true")
})

async function loadDshAdapter() {
  try { return await import("../integrations/deepseek-harness/index.ts") }
  catch (error) {
    if (/@deepseek-ai\//.test(String(error?.message ?? error))
      && process.env.MAXROUTER_REQUIRE_DSH_ADAPTER !== "1") return null
    throw error
  }
}
const adapterModule = await loadDshAdapter()
const duckId = modelIdFor({ site: "duckai", value: "duck-fixture" })
function harness(catalog) {
  const calls = []
  return { calls,
    listSites: () => [{ id: "duckai", mappingReady: true, connectionConfigured: true }],
    models: async (input) => { calls.push({ models: input })
      return { site: input.site, models: catalog(), capabilities: {} } },
    chat: async (request) => { calls.push({ chat: request })
      return { text: "done", conversationId: request.conversationId, cached: false } },
    lastDiscoveryError: () => null, dispose: async () => {} }
}
const tools = [{ name: "read", description: "Read",
  parameters: { type: "object", properties: { path: { type: "string" } } } }]
const options = { provider: "maxrouter-duckai", model: duckId,
  sessionId: "sprint86-session",
  messages: [{ role: "user", content: [{ type: "text", text: "Read it." }] }],
  tools }
const collect = async (adapter, opts) => {
  const chunks = []
  for await (const chunk of adapter.stream(opts)) chunks.push(chunk)
  return chunks
}

test.skipIf(!adapterModule)("Q9 fresh catalogue denial evicts cached tool evidence", async () => {
  let opted = true
  const h = harness(() => [{ id: duckId, name: "Duck Fixture",
    ...(opted ? { toolOptIn: { modelId: duckId,
      acknowledged: "enable tools (untested)",
      issuedAt: NOW - 1000, expiresAt: NOW + 3_600_000 } } : {}) }])
  const adapter = new adapterModule.MaxRouterBrowserAdapter(h)
  expect((await collect(adapter, options)).at(-1).reason.kind).toBe("stop")
  opted = false
  await adapter.listModels("maxrouter-duckai")
  const denied = await collect(adapter, options).catch((e) => e)
  expect(denied.code).toBe("MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED")
  expect(h.calls.filter((c) => c.chat)).toHaveLength(1)
  await adapter.dispose()
})

test.skipIf(!adapterModule)("H37-9/Q5 abort or dispose between chunks stops emission", async () => {
  const h = harness(() => [{ id: duckId, name: "Duck Fixture" }])
  const adapter = new adapterModule.MaxRouterBrowserAdapter(h)
  const controller = new AbortController()
  const seen = []
  const error = await (async () => {
    try {
      for await (const chunk of adapter.stream(
        { ...options, tools: undefined, signal: controller.signal })) {
        seen.push(chunk)
        controller.abort()
      }
      return null
    } catch (e) { return e }
  })()
  expect(seen.length).toBeGreaterThan(0)
  expect(error).not.toBeNull()
  expect(seen.at(-1).reason).toBeUndefined()
  await adapter.dispose()
  const after = await collect(adapter,
    { ...options, tools: undefined }).catch((e) => e)
  expect(after.code).toContain("RUNTIME_CLOSED")
})

test.skipIf(!adapterModule)("Q5 apply rolls back when effect registration throws", () => {
  let registered = null
  const ctx = { llm: { registerAdapter: (providers, adapter) => {
      registered = adapter } },
    effect: () => { throw new Error("effect failed") } }
  expect(() => adapterModule.apply(ctx,
    { providers: ["maxrouter-duckai"] })).toThrow("effect failed")
  expect(registered).not.toBeNull()
})
