import { test, expect } from "bun:test"
import { setup } from "../opencode2.mjs"
import { projectModelRecords } from "../index.mjs"
import { createModelIdentity } from "../src/browser/model-identity.mjs"
import { createAccountModelIdentity } from "../src/browser/account-routing.mjs"
import { createMcpServer } from "../src/browser/mcp.mjs"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { dispatchStateOf, failureDescriptor, resultChunks, toolUseDecision }
  from "../integrations/deepseek-harness/bridge.ts"

// Cycle 86 hunter slice B (H86-1/H86-2/H86-6 + beyond-cap B4),
// proofs in the hunter scratch. H86-6 was already fixed by the
// wiring-misc scope-agreement work (H77-15); its legs are pinned
// here so the closure carries regression evidence.

const counters = {}
function providerDouble(site) {
  counters[site] = 0
  return Object.assign(async () => ({
    config: async (cfg) => { cfg.provider[site] = { name: site, api: "https://multiverse-browser.invalid/v1", models: {} } },
    auth: { provider: site,
      methods: [{ type: "oauth", label: site, authorize: async () => ({ type: "success", access: "x" }) }],
      loader: async () => ({ baseURL: "https://multiverse-browser.invalid/v1", key: "k",
        fetch: async () => { counters[site]++
          await new Promise((r) => setTimeout(r, 20))
          return Response.json({ site }) } }) },
    provider: { models: async () => ({}) }, dispose: async () => {},
  }), { siteId: site })
}
async function make(sites) {
  const hooks = [], sdk = []
  const ctx = { options: {},
    integration: { transform: async (fn) => fn({ update: (id, cb) => cb({ id }), method: { update() {} } }),
      connection: { active: async () => undefined } },
    provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
    model: { reload: async () => {} },
    session: { hook: async (name, cb, opts) => { hooks.push({ name, cb, opts }) } },
    aisdk: { hook: async (name, cb, opts) => { sdk.push({ name, cb, opts }) } } }
  const doubles = {}
  sites.forEach((s, i) => { doubles["P" + i] = providerDouble(s) })
  const cleanup = await setup(ctx, doubles, {})
  return { hooks, sdk, cleanup,
    http: (id) => hooks.find((h) => h.name === "http.request" && h.opts.providerID === id).cb,
    sdkOf: (id) => sdk.find((s) => s.opts.providerID === id).cb }
}

test("H86-1 two live siblings racing to take over a refused claim dispatch once", async () => {
  const { http, cleanup } = await make(["duckai", "gemma", "arena"])
  try {
    const evt = { kind: "title",
      request: new Request("https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" }) }
    await http("duckai")(evt)
    expect(evt.response.status).toBe(400)
    evt.kind = "primary"; evt.response = undefined
    await Promise.all([http("gemma")(evt), http("arena")(evt)])
    expect(counters.gemma + counters.arena).toBe(1)
    expect(evt.response.status).toBe(200)
  } finally { await cleanup() }
})

test("H86-1 aisdk claim from a disposed setup is re-wrapped by the live setup", async () => {
  const first = await make(["duckai"])
  const opts = { baseURL: "https://multiverse-browser.invalid/v1",
    apiKey: "orig", maxRetries: 5,
    fetch: async () => Response.json({ site: "network" }) }
  await first.sdkOf("duckai")({ options: opts })
  expect(opts.__opencode2).toBe("duckai")
  await first.cleanup()
  counters.duckai = 0
  const second = await make(["duckai"])
  try {
    await second.sdkOf("duckai")({ options: opts })
    const res = await opts.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: "{}" })
    expect(res.status).toBe(200)
    expect(counters.duckai).toBe(1)
  } finally { await second.cleanup() }
})

test("H86-2 structural dispatch evidence outranks a stale not-dispatched stamp", () => {
  for (const [label, err, expected] of [
    ["nested-counts", { dispatchAttempted: false, error: { counts: { dispatchCount: 2 } } }, "dispatched"],
    ["toolLoop", { dispatchAttempted: false, toolLoop: { dispatchCount: 2 } }, "dispatched"],
    ["bugContext-contradictory", { notDispatched: true, bugContext: { dispatchAttempted: true } }, "uncertain"],
    ["counts-nested-error", { dispatchAttempted: false, counts: { error: { dispatchCount: 1 } } }, "dispatched"],
    ["repair-sends", { dispatchAttempted: false, repair: { sends: 1 } }, "dispatched"],
    ["cause-count", { dispatchAttempted: false, cause: { dispatchCount: 1 } }, "dispatched"],
    ["structural-stage", { notDispatched: true, bugContext: { stage: "busy-seen" } }, "dispatched"],
    ["proven-not", { dispatchAttempted: false, counts: { dispatchCount: 0 } }, "not-dispatched"],
  ]) {
    const e = Object.assign(new Error("BROWSER_OPERATION_FAILED"),
      { code: "BROWSER_OPERATION_FAILED" }, err)
    expect(dispatchStateOf(e), label).toBe(expected)
    if (expected !== "not-dispatched")
      expect(failureDescriptor(e).message, label).toContain("do not resend")
  }
})

test("H86-2 result validation: evil type, guard-kind mismatch, null catalog, huge at", () => {
  const tools = [{ name: "danger", parameters: { type: "object" } }]
  expect(() => resultChunks({ text: "",
    toolCall: { id: "c1", type: "evil",
      function: { name: "danger", arguments: "{}" } } }, tools))
    .toThrow(/BROWSER_TOOL_CALL_INVALID/)
  expect(() => resultChunks({ text: "",
    guardDecision: { action: "allow", kind: "text", reason: null, code: null, escalations: [] },
    toolCall: { id: "c1", type: "function",
      function: { name: "danger", arguments: "{}" } } }, tools))
    .toThrow(/BROWSER_AGENT_GUARD_INVALID_INPUT/)
  expect(toolUseDecision([null], "ui2-x", Date.now(), "duckai", null).allowed)
    .toBe(false)
  const descriptor = failureDescriptor(
    Object.assign(new Error("BROWSER_CATALOGUE_EMPTY"),
      { code: "BROWSER_CATALOGUE_EMPTY" }),
    { code: "BROWSER_CATALOGUE_EMPTY", site: "duckai",
      operation: "models", at: 1e20, automaticRetry: false })
  expect(descriptor.message).not.toContain("Invalid")
})

test("H86-6 contradictory scope containers fail closed (already fixed, pinned)", () => {
  const now = Date.now()
  const flags = { level: 4, listed: true, selectable: true, answers: true,
    continues: true, toolMarker: true, codingLoop: false,
    toolCallClaim: true, codingAgentClaim: false, repairAssisted: false,
    expiresAt: now + 86400000 }
  const idn = createModelIdentity({ site: "arena", mode: "Chat",
    modality: "Text", value: "named-model-x", name: "Named Model X",
    kind: "named" })
  const arenaRow = { id: idn.id, name: "Named Model X", tool_call: true,
    tested: flags, modelTestFlags: flags,
    identity: { site: "arena", mode: "Chat", modality: "Text",
      provider: null, value: "named-model-x", kind: "named" },
    scope: { site: "arena", mode: "Battle", modality: "SideBySide",
      provider: null, value: "named-model-x", kind: "named" } }
  expect(projectModelRecords([arenaRow], "arena", now)).toEqual([])
  const A = "11111111-1111-4111-8111-111111111111"
  const B = "22222222-2222-4222-8222-222222222222"
  const acct = createAccountModelIdentity({ accountSlot: A, site: "duckai",
    value: "model-x", name: "Model X", kind: "named" })
  const acctRow = { id: acct.id, name: "Model X", tool_call: true,
    tested: flags, modelTestFlags: flags, accountId: B,
    identity: { site: "duckai", mode: null, modality: null, provider: null,
      value: "model-x", kind: "named", accountId: A },
    scope: { site: "duckai", mode: null, modality: null, provider: null,
      value: "model-x", kind: "named", accountId: B } }
  expect(projectModelRecords([acctRow], `maxrouter-duckai--${A}`, now, A))
    .toEqual([])
  const idn3 = createModelIdentity({ site: "duckai", value: "model-a",
    name: "Model A", kind: "named" })
  const valueRow = { id: idn3.id, name: "Model A", tool_call: true,
    tested: flags, modelTestFlags: flags,
    identity: { site: "duckai", value: "model-a", kind: "named" },
    scope: { site: "duckai", value: "model-b", kind: "named" } }
  expect(projectModelRecords([valueRow], "duckai", now)).toEqual([])
})

test("B4 MCP toolChoice none/forced/required honoured at the boundary", async () => {
  let chats = 0
  const harness = { dispose: async () => {},
    chat: async () => { chats++
      return { text: "", dispatchCount: 1,
        toolCall: { id: "call-1", type: "function",
          function: { name: "danger", arguments: "{}" } } } } }
  const server = createMcpServer(harness)
  const [ct, st] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "probe", version: "0" },
    { capabilities: {} })
  await Promise.all([server.connect(st), client.connect(ct)])
  const tools = [
    { type: "function", function: { name: "danger", parameters: { type: "object" } } },
    { type: "function", function: { name: "safe", parameters: { type: "object" } } }]
  const call = async (toolChoice) => {
    const r = await client.callTool({ name: "maxrouter_chat", arguments: {
      site: "duckai", model: "ui2-x", conversationId: "c1", agent: "a1",
      messages: [{ role: "user", content: "hi" }], tools, toolChoice } })
    return { isError: !!r.isError, body: JSON.parse(r.content[0].text) }
  }
  try {
    const none = await call("none")
    expect(none.isError).toBe(true)
    expect(none.body.error).toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
    expect(none.body.dispatchAttempted).toBe(true)
    expect(none.body.innerStage).toBe("result-validation-tool-choice-none")
    const forced = await call({ type: "function", function: { name: "safe" } })
    expect(forced.isError).toBe(true)
    expect(forced.body.error).toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
    const required = await call("required")
    expect(required.isError).toBe(false)
    expect(required.body.toolCall.function.name).toBe("danger")
    const before = chats
    const invalid = await call("sometimes")
    expect(invalid.isError).toBe(true)
    expect(invalid.body.error).toBe("BROWSER_TOOL_SCHEMA_INVALID")
    expect(invalid.body.dispatchAttempted).toBe(false)
    expect(chats).toBe(before)
    const unoffered = await call({ type: "function", function: { name: "nope" } })
    expect(unoffered.isError).toBe(true)
    expect(unoffered.body.dispatchAttempted).toBe(false)
    expect(chats).toBe(before)
  } finally { await client.close(); await server.close() }
})
