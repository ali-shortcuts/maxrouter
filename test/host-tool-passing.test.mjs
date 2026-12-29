import { test, expect } from "bun:test"
import { modelsFrom, setup, optionsFor } from "../opencode2.mjs"
import { projectModelRecords } from "../index.mjs"
import { modelIdFor } from "../src/browser/model-identity.mjs"
import { validateOptions } from "../src/browser/options.mjs"
import { DEFAULT_MAX_TOOL_STEPS } from "../src/browser/agent-guards.mjs"
import {
  browserChatRequest, modelInfosFromCatalog, resolvedModelFromCatalog, resultChunks
} from "../integrations/deepseek-harness/bridge.ts"

// WAVE8B-3 host tool-passing verification. Scripted doubles only: no
// live site dispatch, no installed host. These fixtures prove what
// THIS package advertises and forwards; whether an installed host
// offers tools to a model whose advertised capability is false is
// host behaviour (the OpenCode acceptance double now asserts tools>=1
// and a system message reach it; installed-host behaviour on the
// owner's machine remains the live proof).
//
// Advertisement rule (AGENTS.md L0-L5): tool_call / capabilities.tools
// follows validated unexpired L4+ flags, or a live owner tool opt-in
// for the exact scoped identity (risk acceptance, labelled "tools
// untested (owner enabled)", never a tier claim; a recorded marker
// failure outranks it). No other switch flips it. The OpenCode 2.x
// adapter forwarding below is capability-blind — it hands the host
// body verbatim to the provider fetch, and the provider fetch gate
// (Magpie's gateway drops toolcall, so advertisement alone cannot
// gate) refuses tool-bearing turns for untested/marker-failed
// identities before any schema or website turn is spent; DSH has no
// capability boolean either, so its adapter gates schemas on the
// same evidence before forwarding (hosts2 lane).

const flagsAt = (level, extra = {}) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? Date.now() + 3_600_000 : null, ...extra
})
const duckEntry = (ch, extra = {}) => ({
  id: modelIdFor({ site: "duckai", value: `model-${ch}` }),
  name: `Model ${ch}`,
  identity: { site: "duckai", value: `model-${ch}` }, ...extra
})
const duckList = (...entries) =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]))

test("OpenCode/V1 advertisement: tools only on validated L4+, untested stays selectable", () => {
  const list = duckList(
    duckEntry("a"),                                            // untested
    duckEntry("b", { tool_call: true }),                       // raw claim, no evidence
    duckEntry("c", { tool_call: true, tested: flagsAt(4) }),   // L4 proven
    duckEntry("d", { tool_call: true, tested: flagsAt(3, { failed: true }) }),
    duckEntry("e", { tool_call: true, tested: flagsAt(5, { expiresAt: Date.now() - 1_000 }) })
  )
  const models = modelsFrom(list, "duckai")
  expect(models.map((m) => [m.name, m.capabilities.tools, m.enabled, m.status])).toEqual([
    ["Model a", false, true, "active"],
    ["Model b", false, true, "active"],
    ["Model c", true, true, "active"],
    ["Model d", false, true, "active"],
    ["Model e", false, true, "active"]
  ])
  // V1/Magpie records carry the identical rule, never a second claim.
  expect(projectModelRecords(list, "duckai").map((m) => m.tool_call))
    .toEqual([false, false, true, false, false])
})

test("owner opt-in flips only its exact identity, labelled untested; every other switch fails closed", () => {
  const now = Date.now()
  const optInFor = (entry, extra = {}) => ({
    modelId: entry.id, acknowledged: "enable tools (untested)",
    issuedAt: now - 1_000, expiresAt: now + 3_600_000, ...extra })
  const opted = duckEntry("a")
  const list = duckList(
    { ...opted, tool_call: true, toolOptIn: optInFor(opted) },
    // Opt-in record alone (provider did not set tool_call): no flip.
    { ...duckEntry("b"), toolOptIn: optInFor(duckEntry("b")) },
    // Expired, mis-acknowledged and identity-mismatched opt-ins: no flip.
    { ...duckEntry("c"), tool_call: true,
      toolOptIn: optInFor(duckEntry("c"), { issuedAt: now - 7_200_000, expiresAt: now - 1_000 }) },
    { ...duckEntry("d"), tool_call: true,
      toolOptIn: optInFor(duckEntry("d"), { acknowledged: "yes" }) },
    { ...duckEntry("e"), tool_call: true, toolOptIn: optInFor(opted) },
    // A recorded marker failure outranks a live opt-in.
    { ...duckEntry("f"), tool_call: true, tested: flagsAt(3, { failed: true }),
      toolOptIn: optInFor(duckEntry("f")) }
  )
  const models = modelsFrom(list, "duckai", now)
  expect(models.map((m) => [m.name, m.capabilities.tools])).toEqual([
    ["Model a", true],
    ["Model b", false],
    ["Model c", false],
    ["Model d", false],
    ["Model e", false],
    ["Model f", false]
  ])
  // V1/Magpie records carry the identical rule and label.
  const records = projectModelRecords(list, "duckai", now)
  expect(records.map((m) => m.tool_call))
    .toEqual([true, false, false, false, false, false])
  expect(records[0].name).toBe("Model a")
  expect(records[0].tested.level).toBe(-1)
  // No generic projection parameter enables tools for an untested model.
  expect(modelsFrom(duckList(duckEntry("a")), "duckai", now)[0].capabilities.tools)
    .toBe(false)
  // The supported config surface is exactly toolOptIns (validated
  // closed); an invented allowUntestedTools option is rejected.
  expect(() => validateOptions({ toolOptIns: [optInFor(opted)] })).not.toThrow()
  expect(() => validateOptions({ toolOptIns: [optInFor(opted, { acknowledged: "yes" })] }))
    .toThrow("BROWSER_TOOL_OPT_IN_INVALID")
  for (const options of [
    { allowUntestedTools: true },
    { duckai: { allowUntestedTools: true } }
  ]) {
    const narrowed = optionsFor("duckai", options)
    expect(narrowed).toEqual({ allowUntestedTools: true })
    expect(() => validateOptions(narrowed)).toThrow("unsupported option allowUntestedTools")
  }
})

// One scripted OpenCode 2.x host double: captures the provider
// inventory the host receives and every request the loader fetch sees.
async function openCodeDouble(entryExtra) {
  const entry = duckEntry("a", entryExtra)
  const seen = []
  const hooksReg = {}
  let inventory = null
  const fakePlugin = Object.assign(async () => ({
    config: async (cfg) => {
      cfg.provider = { duckai: { name: "Duck", api: "https://multiverse-browser.invalid/v1", models: {} } }
    },
    auth: {
      provider: "duckai",
      methods: [{ type: "oauth", label: "Connect",
        authorize: async () => ({ url: "", instructions: "", method: "auto",
          callback: async () => ({ type: "success", access: "prof", refresh: "browser:duckai" }) }) }],
      loader: async () => ({ fetch: async (request) => {
        seen.push(await request.clone().text())
        return Response.json({ ok: true })
      } })
    },
    provider: { models: async () => ({ [entry.id]: entry }) }
  }), { siteId: "duckai" })
  let providerTransform = null
  const ctx = {
    options: {},
    integration: {
      transform: async (fn) => fn({ update: (id, cb) => cb({ id }), method: { update() {} } }),
      connection: { active: async () => ({ type: "oauth",
        metadata: { v1: { type: "oauth", access: "prof", refresh: "browser:duckai" } } }) }
    },
    // The real host replays transforms on reload; mirror that so the
    // refreshed inventory (not the initial empty one) is observed.
    provider: {
      transform: async (fn) => { providerTransform = fn; fn({ add: (x) => { inventory = x } }) },
      reload: async () => { providerTransform?.({ add: (x) => { inventory = x } }) }
    },
    model: { reload: async () => {} },
    session: { hook: async (name, fn) => { hooksReg[name] = fn; return { dispose: async () => {} } } }
  }
  const cleanup = await setup(ctx, { DuckAIPlugin: fakePlugin })
  return { entry, seen, hooksReg, inventory: () => inventory, cleanup }
}

const hostBody = (model) => ({
  model,
  messages: [
    { role: "system", content: "SYS: host system prompt" },
    { role: "user", content: "read a.txt" },
    { role: "assistant", content: null, tool_calls: [
      { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] },
    { role: "tool", tool_call_id: "call_1", name: "read", content: "FILE-CONTENT" }
  ],
  tools: [{ type: "function", function: { name: "read", description: "Read a file",
    parameters: { type: "object", properties: { path: { type: "string" } } } } }],
  tool_choice: "auto",
  parallel_tool_calls: true
})
const hostEvent = (kind, body) => ({
  kind, sessionID: "session-1",
  request: new Request("https://multiverse-browser.invalid/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  })
})

test("OpenCode adapter forwarding is capability-blind to the provider fetch (which gates): untested and L4 bodies verbatim", async () => {
  for (const [label, extra, advertised] of [
    ["untested", {}, false],
    ["L4", { tool_call: true, tested: flagsAt(4) }, true]
  ]) {
    const host = await openCodeDouble(extra)
    try {
      expect(host.inventory().models[0].capabilities.tools).toBe(advertised)
      const body = hostBody(host.entry.id)
      const primary = hostEvent("primary", body)
      await host.hooksReg["http.request"](primary)
      expect(primary.response.status).toBe(200)
      // Byte-identical forwarding: system prompt, tool schemas,
      // tool_choice, parallel flag and the correlated tool result all
      // reach the provider fetch exactly as the host sent them,
      // regardless of the advertised capability. Sequentializing
      // parallel calls is the bridge layer's job, not stripping here.
      expect(host.seen).toEqual([JSON.stringify(body)])
      // Auxiliary kinds never become website turns and never see tools.
      // A missing kind cannot prove a primary turn either (H57-5), so
      // it fails closed the same way instead of dispatching.
      for (const kind of ["compaction", "title", "generate", undefined]) {
        const event = hostEvent(kind, body)
        await host.hooksReg["http.request"](event)
        expect(event.response.status).toBe(400)
        const error = (await event.response.json()).error
        expect(error.code).toBe("BROWSER_UNSUPPORTED_PARAMETER")
        expect(error.dispatch_attempted).toBe(false)
      }
      expect(host.seen).toHaveLength(1)
      // No adapter step limit and no host retry: many sequential
      // primary turns forward, every retry is vetoed. Step budgets
      // belong to the host agent config and the runtime guard
      // (DEFAULT_MAX_TOOL_STEPS), not this adapter.
      for (let step = 0; step < 30; step++) {
        const event = hostEvent("primary", body)
        await host.hooksReg["http.request"](event)
        expect(event.response.status).toBe(200)
        const retry = {}
        await host.hooksReg["retry"](retry)
        expect(retry.decision).toEqual({ retry: false })
      }
      expect(host.seen).toHaveLength(31)
    } finally { await host.cleanup() }
  }
  expect(DEFAULT_MAX_TOOL_STEPS).toBe(256)
})

// ---- DeepSeek Harness -------------------------------------------------

const dshBase = {
  provider: "maxrouter-gemma",
  model: `ui2-${"1".repeat(32)}`,
  sessionId: "session-123",
  system: "SYS: host system prompt",
  messages: [{ role: "user", content: [{ type: "text", text: "read a.txt" }] }],
  tools: [{ name: "read", description: "Read a file",
    parameters: { type: "object", properties: { path: { type: "string" } } } }]
}

test("DSH advertisement carries no tool-capability field at any tier", () => {
  const catalog = [
    // A bare "Untested" name is capability-suffix text and is
    // stripped to unnamed (anti-forgery), so the fixture label is
    // a plain site label; tier state rides the structured fields.
    { id: `ui2-${"a".repeat(32)}`, name: "Plain Model" },
    { id: `ui2-${"b".repeat(32)}`, name: "Proven Model", modelTestFlags: flagsAt(4) }
  ]
  const infos = modelInfosFromCatalog("maxrouter-gemma", catalog)
  expect(infos.map((m) => m.name)).toEqual(["Plain Model", "Proven Model"])
  // No tools/tool_call/context field is invented for either tier, so
  // DSH tool offering cannot be gated by this adapter's claim; the
  // active ToolSchema[] in each request is the only tool signal.
  for (const info of infos)
    expect(Object.keys(info).sort()).toEqual(["id", "inputModalities", "name", "provider"])
  expect(Object.keys(resolvedModelFromCatalog("maxrouter-gemma", catalog[0].id, catalog)).sort())
    .toEqual(["id", "inputModalities", "name", "provider"])
})

test("DSH forwards system+tools whenever the host sends them; omits tools cleanly when it does not", () => {
  const full = browserChatRequest(dshBase)
  expect(full.messages[0]).toEqual({ role: "system", content: "SYS: host system prompt" })
  expect(full.tools).toEqual([{ type: "function", function: {
    name: "read", description: "Read a file", parameters: dshBase.tools[0].parameters } }])
  expect(full.parallelToolCalls).toBe(false)
  // System/developer history text is forwarded too, in order, after
  // options.system; empty projections carry no website turn.
  const withHistory = browserChatRequest({ ...dshBase, messages: [
    { role: "developer", content: [{ type: "text", text: "DEV rules" }] },
    { role: "system", content: [] },
    ...dshBase.messages
  ] })
  expect(withHistory.messages.slice(0, 3)).toEqual([
    { role: "system", content: "SYS: host system prompt" },
    { role: "developer", content: "DEV rules" },
    { role: "user", content: "read a.txt" }
  ])
  for (const tools of [undefined, []]) {
    const bare = browserChatRequest({ ...dshBase, tools })
    expect("tools" in bare).toBe(false)
    expect("parallelToolCalls" in bare).toBe(false)
    expect(bare.messages[0]).toEqual({ role: "system", content: "SYS: host system prompt" })
  }
  // No adapter step limit: the 30th sequential tool turn still
  // carries system+tools (host loop and runtime guard own budgets).
  let request
  for (let step = 0; step < 30; step++) request = browserChatRequest(dshBase)
  expect(request.tools).toHaveLength(1)
  expect(request.messages[0].role).toBe("system")
})

test("DSH tool schemas align with the runtime contract (omitted type, duplicates, count bound)", () => {
  // The shared bridge layer accepts an omitted parameters.type as the
  // redundant "object" (normalizeToolRequest); the DSH face must not
  // reject a schema the runtime would bridge, and must not mutate the
  // host's schema object while normalizing it.
  const parameters = { properties: { path: { type: "string" } } }
  const request = browserChatRequest({ ...dshBase,
    tools: [{ name: "read", description: "Read", parameters }] })
  expect(request.tools[0].function.parameters)
    .toEqual({ type: "object", properties: { path: { type: "string" } } })
  expect(parameters).toEqual({ properties: { path: { type: "string" } } })
  // Malformed schemas fail closed in the adapter, before any harness
  // or browser work: non-object parameters, a non-object type,
  // duplicate names (ambiguous call target), a non-string description
  // and more tools than the bridge bound (MAX_TOOL_COUNT = 128, the
  // shared bound every host face mirrors).
  const bad = [
    [{ name: "read", description: "", parameters: [] }],
    [{ name: "read", description: "", parameters: null }],
    [{ name: "read", description: "", parameters: { type: "string" } }],
    [{ name: "read", description: 42, parameters: { type: "object" } }],
    [dshBase.tools[0], dshBase.tools[0]],
    Array.from({ length: 129 }, (_, i) =>
      ({ name: `tool_${i}`, description: "", parameters: { type: "object" } }))
  ]
  for (const tools of bad)
    expect(() => browserChatRequest({ ...dshBase, tools })).toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  const atBound = browserChatRequest({ ...dshBase, tools: Array.from({ length: 128 }, (_, i) =>
    ({ name: `tool_${i}`, description: "", parameters: { type: "object" } })) })
  expect(atBound.tools).toHaveLength(128)
})

test("DSH tool-result framing: exact content, correlation id and is_error reach the bridge", () => {
  const turn = (toolMessage) => browserChatRequest({ ...dshBase, messages: [
    ...dshBase.messages,
    { role: "assistant", content: [
      { type: "tool-call", id: "call_1", name: "read", arguments: '{"path":"a.txt"}' }] },
    toolMessage
  ] }).messages
  const ok = turn({ role: "tool", toolCallId: "call_1", isError: false,
    content: [{ type: "text", text: "FILE-CONTENT" }] })
  expect(ok.at(-2)).toEqual({ role: "assistant", content: null, tool_calls: [
    { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] })
  // No name field: the runtime recovers the pending call's name for
  // its untrusted-result framing; content is the host's exact text.
  expect(ok.at(-1)).toEqual({ role: "tool", tool_call_id: "call_1", content: "FILE-CONTENT" })
  const failed = turn({ role: "tool", toolCallId: "call_1", isError: true,
    content: [{ type: "text", text: "ENOENT" }, { type: "text", text: "a.txt" }] })
  expect(failed.at(-1)).toEqual({ role: "tool", tool_call_id: "call_1",
    content: "ENOENT\na.txt", is_error: true })
  const empty = turn({ role: "tool", toolCallId: "call_1", isError: false, content: [] })
  expect(empty.at(-1)).toEqual({ role: "tool", tool_call_id: "call_1", content: "" })
  // One sequential call per turn back to the host, validated against
  // the active schemas; an unlisted tool never becomes a DSH block.
  const chunks = resultChunks({ text: "", toolCall: { id: "call_2", type: "function",
    function: { name: "read", arguments: '{"path":"b.txt"}' } } }, dshBase.tools)
  expect(chunks.filter((c) => c.type === "block-end")).toHaveLength(1)
  expect(chunks.at(-1)).toEqual({ type: "finish", reason: { kind: "tool-calls" } })
  expect(() => resultChunks({ text: "", toolCall: { id: "call_3", type: "function",
    function: { name: "shell", arguments: "{}" } } }, dshBase.tools))
    .toThrow("BROWSER_TOOL_CALL_NOT_ALLOWED")
})

test("DSH owner opt-in is labelled tools-untested; forged/expired/mismatched opt-ins prove nothing", () => {
  const now = Date.now()
  const id = (ch) => `ui2-${ch.repeat(32)}`
  const optInFor = (modelId, extra = {}) => ({
    modelId, acknowledged: "enable tools (untested)",
    issuedAt: now - 1_000, expiresAt: now + 3_600_000, ...extra })
  const catalog = [
    { id: id("a"), name: "Opted", toolOptIn: optInFor(id("a")) },
    { id: id("b"), name: "Opted L3", modelTestFlags: flagsAt(3), toolOptIn: optInFor(id("b")) },
    { id: id("c"), name: "Expired", toolOptIn: optInFor(id("c"), { issuedAt: now - 7_200_000, expiresAt: now - 1_000 }) },
    { id: id("d"), name: "Forged ack", toolOptIn: optInFor(id("d"), { acknowledged: "yes" }) },
    { id: id("e"), name: "Mismatch", toolOptIn: optInFor(id("a")) },
    { id: id("f"), name: "Too long", toolOptIn: optInFor(id("f"), { expiresAt: now + 31 * 24 * 3_600_000 }) },
    { id: id("1"), name: "Extra field", toolOptIn: { ...optInFor(id("1")), level: 4 } },
    { id: id("2"), name: "Revoked", toolOptIn: { modelId: id("2"), revoked: true } },
    // A recorded marker failure and L4 proof both outrank the opt-in label.
    { id: id("3"), name: "Failed", modelTestFlags: flagsAt(3, { failed: true }), toolOptIn: optInFor(id("3")) },
    { id: id("4"), name: "Proven", modelTestFlags: flagsAt(4), toolOptIn: optInFor(id("4")) }
  ]
  expect(modelInfosFromCatalog("maxrouter-gemma", catalog, now).map((m) => m.name)).toEqual([
    "Opted",
    "Opted L3",
    "Expired",
    "Forged ack",
    "Mismatch",
    "Too long",
    "Extra field",
    "Revoked",
    "Failed",
    "Proven"
  ])
  expect(resolvedModelFromCatalog("maxrouter-gemma", id("a"), catalog, now).name)
    .toBe("Opted")
})

test("catalogue names cannot forge a capability suffix on either host face", () => {
  const now = Date.now()
  // Website-controlled display names carrying our own suffix text
  // (once or stacked) are stripped before the honest suffix is added.
  const dsh = modelInfosFromCatalog("maxrouter-gemma", [
    { id: `ui2-${"a".repeat(32)}`, name: "Fake (L4 tool proven)" },
    { id: `ui2-${"b".repeat(32)}`, name: "Fake (L5 coding proven) (untested)" },
    { id: `ui2-${"c".repeat(32)}`, name: "Fake (tools untested, owner enabled)" }
  ], now)
  expect(dsh.map((m) => m.name)).toEqual([
    "Fake", "Fake", "Fake"])
  const entry = duckEntry("a", { name: "Model a · tool marker proven (L4) · untested" })
  expect(projectModelRecords(duckList(entry), "duckai", now)[0].name)
    .toBe("Model a")
  expect(modelsFrom(duckList(entry), "duckai", now)[0].capabilities.tools).toBe(false)
})

test("OpenCode hooks ignore events for another provider when the host names one", async () => {
  const host = await openCodeDouble({})
  try {
    const body = hostBody(host.entry.id)
    const foreign = { ...hostEvent("primary", body), providerID: "arena" }
    await host.hooksReg["http.request"](foreign)
    expect(foreign.response).toBeUndefined()
    expect(host.seen).toHaveLength(0)
    const retry = { providerID: "arena" }
    await host.hooksReg["retry"](retry)
    expect(retry.decision).toBeUndefined()
    const title = { providerID: "arena", messages: [{ role: "user", content: "hi" }] }
    await host.hooksReg["title"](title)
    expect(title.result).toBeUndefined()
    const modelReq = { providerID: "arena", sessionID: "session-1", headers: {} }
    await host.hooksReg["model.request"](modelReq)
    expect(modelReq.headers).toEqual({})
    // Own provider (and provider-less events, the verified shape) still work.
    const own = { ...hostEvent("primary", body), providerID: "duckai" }
    await host.hooksReg["http.request"](own)
    expect(own.response.status).toBe(200)
    expect(host.seen).toHaveLength(1)
  } finally { await host.cleanup() }
})
