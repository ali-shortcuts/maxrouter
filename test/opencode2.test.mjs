import { test, expect } from "bun:test"
import * as plugins from "../opencode.mjs"
import { setup, pluginsOf, credentialOf, wrapFetch, modelsFrom } from "../opencode2.mjs"
import v2Plugin from "../opencode2.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { modelIdFor, legacyModelId } from "../src/browser/model-identity.mjs"
import { projectModelRecords } from "../index.mjs"
import { conversationScope } from "../src/browser/conversations.mjs"

// Strict projection (WAVE7-11 M1): a ui2- id on an eight site is listed
// only with a scope that recomputes to it, and tools only on
// testedFlagsOf-valid L4+ flags. Doubles therefore carry real scoped
// identities and strict flag shapes, never bare hashes or {tier,marker}.
const ui2 = (ch) => modelIdFor({ site: "duckai", value: `model-${ch}` })
const duckEntry = (ch, extra = {}) => ({
  id: ui2(ch), name: `Model ${ch}`,
  identity: { site: "duckai", value: `model-${ch}` }, ...extra
})
const duckList = (...entries) =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]))
const flagsAt = (level, extra = {}) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? Date.now() + 3_600_000 : null, ...extra
})

const names = ["ArenaAuthPlugin", "AskAIPlugin", "DeepSeekChatPlugin", "DuckAIPlugin", "G4FPlugin", "GemmaPlugin", "InfinallAuthPlugin", "T3ChatPlugin"]
const slotNames = ["DuckAI", "G4F", "AskAI", "T3Chat", "Gemma", "Infinall", "Arena", "DeepSeek"]
  .flatMap((prefix) => [2, 3, 4, 5].map((slot) => `${prefix}Account${slot}Plugin`))
test("1.x surface contains eight legacy providers plus 32 predeclared account slots", () => {
  expect(Object.keys(plugins).filter((k) => k !== "default").sort())
    .toEqual([...names, ...slotNames].sort())
  expect(pluginsOf(plugins)).toHaveLength(40)
  expect([...names, ...slotNames]
    .every((name) => typeof plugins[name] === "function")).toBe(true)
})
test("package root presents the OpenCode 2.x id/setup plugin contract", () => {
  expect(v2Plugin.id).toBe("maxrouter")
  expect(typeof v2Plugin.setup).toBe("function")
})

test("OpenCode model metadata advertises only the guarded host-tool capability", () => {
  const models = modelsFrom(duckList(
    duckEntry("a", { name: "Duck proven", tool_call: true, tested: flagsAt(4) }),
    duckEntry("b", { name: "Duck text only", tool_call: true })
  ), "duckai")
  expect(models.map((model) => model.id)).toEqual([ui2("a"), ui2("b")])
  expect(models[0].providerID).toBe("duckai")
  expect(models[0].capabilities.tools).toBe(true)
  // Raw tool_call without validated L4 evidence proves nothing.
  expect(models[1].capabilities.tools).toBe(false)
  expect(models.map((model) => model.name)).toEqual([
    "Duck proven", "Duck text only"
  ])
  expect(models[0].limit).toEqual({ context: 0, output: 0 })
  expect(models[0].status).toBe("active")
})

test("capability honesty: name suffix and tools follow strict tested flags only", () => {
  const entry = (ch, tested) => duckEntry(ch, { tool_call: true, ...(tested ? { tested } : {}) })
  const list = duckList(
    entry("a"),
    entry("b", flagsAt(4)),
    entry("c", flagsAt(2)),
    entry("d", flagsAt(3, { failed: true })),
    entry("e", flagsAt(5, { expiresAt: Date.now() - 3_600_000 })),
    entry("f", flagsAt(5, { expiresAt: Date.now() + 365 * 86_400_000 })),
    entry("0", { tier: 4, marker: "proven", consecutiveMarkerFailures: 0,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString() }),
    entry("1", flagsAt(3))
  )
  const models = modelsFrom(list, "duckai")
  const byId = Object.fromEntries(models.map((m) => [m.id, m]))
  expect(byId[ui2("a")].name).toBe("Model a")
  expect(byId[ui2("a")].capabilities.tools).toBe(false)
  expect(byId[ui2("b")].name).toBe("Model b")
  expect(byId[ui2("b")].capabilities.tools).toBe(true)
  expect(byId[ui2("c")].name).toBe("Model c")
  expect(byId[ui2("c")].name).not.toContain("tool")
  expect(byId[ui2("c")].capabilities.tools).toBe(false)
  // A recorded marker failure labels failed and keeps tools off while
  // plain chat stays listed and enabled.
  expect(byId[ui2("d")].name).toBe("Model d")
  expect(byId[ui2("d")].capabilities.tools).toBe(false)
  expect(byId[ui2("d")].enabled).toBe(true)
  // Expired, far-future (beyond the claim TTL cap) or legacy-shape
  // evidence proves nothing.
  expect(byId[ui2("e")].name).toBe("Model e")
  expect(byId[ui2("f")].name).toBe("Model f")
  expect(byId[ui2("0")].name).toBe("Model 0")
  expect(byId[ui2("0")].capabilities.tools).toBe(false)
  expect(byId[ui2("1")].name).toBe("Model 1")
  // Suffix is projection-only: catalogue names are never mutated and
  // re-projecting a suffixed name never stacks suffixes.
  expect(list[ui2("b")].name).toBe("Model b")
  const again = modelsFrom(duckList(
    duckEntry("b", { name: byId[ui2("b")].name, tool_call: true, tested: flagsAt(4) })
  ), "duckai")
  expect(again[0].name).toBe("Model b")
})

test("scoped ui2- ids only for the eight; legacy ids migrate once with verifiable scope", () => {
  const scope = { site: "arena", mode: "Side-by-Side", modality: "text", value: "model-x" }
  const scoped = modelIdFor(scope)
  const legacy = legacyModelId("model-x")
  const migrated = modelsFrom({
    [legacy]: { id: legacy, name: "Model X", tool_call: true, identity: scope }
  }, "arena")
  expect(migrated.map((m) => m.id)).toEqual([scoped])
  // Legacy + its scoped form in one list publish exactly once, and the
  // scoped entry's evidence wins over the migrated duplicate.
  const both = modelsFrom({
    [legacy]: { id: legacy, name: "Model X", tool_call: true, identity: scope },
    [scoped]: { id: scoped, name: "Model X", tool_call: true, identity: scope,
      tested: flagsAt(4) }
  }, "arena")
  expect(both).toHaveLength(1)
  expect(both[0].id).toBe(scoped)
  // Side-by-Side is not an agent candidate: even L4-shaped flags are
  // capped below the tool tier and tools stay off (Arena HOSTS lane).
  expect(both[0].name).toBe("Model X")
  expect(both[0].capabilities.tools).toBe(false)
  // Fail closed: legacy without a verifiable value, legacy/scope
  // mismatch, malformed ui2-, a scoped id with no scope at all, a
  // scoped id whose scope recomputes to a different id, another
  // site's identity, and unscoped ids under one of the eight are
  // never advertised.
  const dropped = modelsFrom({
    [legacyModelId("model-y")]: { id: legacyModelId("model-y"), name: "No scope", tool_call: true },
    [legacy]: { id: legacy, name: "Mismatch", tool_call: true,
      identity: { site: "arena", mode: "chat", value: "other" } },
    "ui2-xyz": { id: "ui2-xyz", name: "Malformed", tool_call: true },
    [`ui2-${"a".repeat(32)}`]: { id: `ui2-${"a".repeat(32)}`, name: "Scopeless",
      tool_call: true, tested: flagsAt(4) },
    [ui2("9")]: { id: ui2("9"), name: "Wrong scope", tool_call: true, identity: scope },
    [scoped]: { id: scoped, name: "Other site", tool_call: true,
      identity: { site: "duckai", value: "model-x" } },
    "plain-id": { id: "plain-id", name: "Unscoped", tool_call: true }
  }, "arena")
  expect(dropped).toEqual([])
})
test("each provider advertises valid OAuth host flow, no API/anonymous auth method", async () => {
  for (const plugin of names.map((n) => plugins[n])) {
    const hooks = await plugin({})
    try {
      expect(hooks.auth.methods).toHaveLength(2)
      expect(hooks.auth.methods.every((method) => method.type === "oauth" && typeof method.authorize === "function")).toBe(true)
      expect(hooks.auth.methods[0].type).toBe("oauth")
      expect(typeof hooks.auth.methods[0].authorize).toBe("function")
      // Default is the existing-browser tab (owner rule 2026-12-22):
      // both entries open that tab, neither pastes cookies nor
      // declares a prompt.
      expect(hooks.auth.methods.every((method) =>
        method.label.includes("existing browser") && method.prompts === undefined)).toBe(true)
      expect(hooks.auth.methods[1].label).toContain("no cookie paste")
      // Wired sites signed-out fail precisely with zero models,
      // never a fake list: login-gated Arena/DeepSeek are
      // login-required, guest-mapped Duck.ai/Gemma are simply not
      // connected (no sign-in exists to demand); the four unwired
      // sites fail closed in existing-browser mode instead of
      // falling back to an isolated profile.
      await expect(hooks.provider.models({}, {})).rejects.toThrow(
        ["deepseek-chat", "arena"].includes(hooks.auth.provider)
          ? "BROWSER_LOGIN_REQUIRED"
          : ["duckai", "gemma"].includes(hooks.auth.provider)
            ? "EXISTING_BROWSER_NOT_CONNECTED"
            : "EXISTING_BROWSER_SITE_UNSUPPORTED")
      const config = {}
      await hooks.config(config)
      expect(config.provider[hooks.auth.provider].models).toEqual({})
      expect(config.provider[hooks.auth.provider].options.maxRetries).toBe(0)
    } finally { await hooks.dispose() }
  }
})
test("2.x registers two methods per provider, routes requests locally, cleans up", async () => {
  const methods = [], providers = [], sdk = []
  // Cookie-prompt registration is isolated-profile behaviour:
  // explicit existingBrowser: false (flat options apply per site).
  const ctx = {
    options: { existingBrowser: false },
    integration: {
      transform: async (fn) => fn({ update: (id, cb) => cb({ id, name: id }), method: { update: (method) => methods.push(method) } }),
      connection: { active: async () => undefined }
    },
    provider: { transform: async (fn) => fn({ add: (provider) => providers.push(provider) }), reload: async () => {} },
    model: { reload: async () => {} },
    session: { hook: async () => ({ dispose: async () => {} }) },
    aisdk: { hook: async (_name, hook, options) => sdk.push({ hook, options }) }
  }
  const cleanup = await setup(ctx)
  try {
    expect(methods).toHaveLength(16)
    expect(providers).toHaveLength(8)
    expect(sdk).toHaveLength(8)
    // Real 2.6.4: native package + activation "enabled" is what makes a
    // listed model actually runnable; "auto" lists but run says unavailable.
    expect(providers.every(({ info }) => info.package === "@opencode/ai/providers/openai-compatible")).toBe(true)
    expect(providers.every(({ info }) => info.activation === "enabled")).toBe(true)
    expect(providers.every(({ info }) => info.settings.baseURL === "https://multiverse-browser.invalid/v1")).toBe(true)
    expect(methods.every(({ method }) => method.type === "oauth")).toBe(true)
    expect(methods.filter(({ method }) => method.id === "v1-1").every(({ method }) => method.label.includes("Paste own site cookies"))).toBe(true)
    // The masked cookie prompt must reach the 2.x host, not be dropped.
    expect(methods.filter(({ method }) => method.id === "v1-1").every(({ method }) =>
      Array.isArray(method.prompts) && method.prompts[0].key === "cookies" && method.prompts[0].type === "password")).toBe(true)
    expect(methods.filter(({ method }) => method.id === "v1-0").every(({ method }) => method.prompts === undefined)).toBe(true)
    expect(methods.every(({ method }) => !method.label.includes("Manual Google"))).toBe(true)
    expect(providers.every(({ models }) => models.length === 0)).toBe(true)
    expect(new Set(methods.map(({ integrationID }) => integrationID)).size).toBe(8)
  } finally { await cleanup() }
})
test("profile reference survives 2.x credential metadata", () => {
  const profile = newProfileId()
  const c = credentialOf("v1-0", { type: "success", access: profile, refresh: "browser:duckai", expires: 0 })
  expect(c.type).toBe("oauth")
  expect(c.metadata.v1.type).toBe("oauth")
  expect(c.metadata.v1.access).toBe(profile)
  expect(c.metadata.v1.refresh).toBe("browser:duckai")
  expect(c.metadata.v1.expires).toBeGreaterThan(Date.now())
  expect(() => credentialOf("v1-0", { type: "failed" })).toThrow()
})
test("browser credential never reads as expired to a revalidating host (round 2 / agent AUTH)", () => {
  // Owner v0.1.9: round 1 reached 2 models, round 2 zero dispatch and
  // a dsh agent turn failed "API key is invalid" (AUTH). The sign-in
  // result carried expires: 0 — epoch-expired in host oauth semantics.
  // A host that caches the loader within a round but revalidates the
  // stored credential between rounds/turns drops it as invalid, so
  // profileOf sees no credential and every later request 401s before
  // any dispatch. The browser-profile credential does not expire.
  const profile = newProfileId()
  const c = credentialOf("v1-0", { type: "success", access: profile, refresh: "browser:duckai", expires: 0 })
  const hostKeeps = (cred) => cred.expires > Date.now()
  expect(hostKeeps(c)).toBe(true)
  expect(hostKeeps(c.metadata.v1)).toBe(true)
  expect(c.expires).toBeGreaterThan(Date.now() + 365 * 24 * 3600 * 1000)
})
test("loader never falls back to network, even if incoming URL requests an API", async () => {
  const hooks = await plugins.DuckAIPlugin({})
  try {
    const loader = await hooks.auth.loader(async () => undefined)
    expect((await loader.fetch("https://api.evil.test/v1/chat/completions", { method: "POST", body: "{}" })).status).toBe(400)
    const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: "{}" })
    expect(response.status).toBe(502)
    // Duck.ai is guest-mapped: unauthenticated is not-connected,
    // never a login demand.
    expect((await response.json()).error.code)
      .toBe("EXISTING_BROWSER_NOT_CONNECTED")
  } finally { await hooks.dispose() }
})
test("loader reads current account for every request, never captures the previous profile", async () => {
  let auth
  const hooks = await plugins.DuckAIPlugin({})
  try {
    const loader = await hooks.auth.loader(async () => auth)
    auth = { type: "oauth", access: newProfileId(), refresh: "browser:arena" }
    const response = await loader.fetch(new Request("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: "{}" }))
    expect(response.status).toBe(502)
  } finally { await hooks.dispose() }
})
test("2.x fetch wrapper delegates instead of issuing a second network request", async () => {
  let calls = 0
  const wrapped = wrapFetch(() => { throw new Error("network must not be used") }, "https://multiverse-browser.invalid/v1", async () => ({
    fetch: async () => { calls++; return Response.json({ local: true }) }
  }))
  expect(await (await wrapped("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: "{}" })).json()).toEqual({ local: true })
  expect(calls).toBe(1)
})
test("2.x SDK unauthenticated requests fail locally and have retry disabled", async () => {
  const sdk = []
  const ctx = {
    integration: {
      transform: async (fn) => fn({ update: (id, cb) => cb({ id, name: id }), method: { update() {} } }),
      connection: { active: async () => undefined }
    },
    provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
    model: { reload: async () => {} },
    session: { hook: async () => ({ dispose: async () => {} }) },
    aisdk: { hook: async (_name, hook) => sdk.push(hook) }
  }
  const cleanup = await setup(ctx)
  try {
    const options = { baseURL: "https://multiverse-browser.invalid/v1", fetch: () => { throw new Error("network fallback") } }
    await sdk[0]({ options })
    expect(options.maxRetries).toBe(0)
    const response = await options.fetch("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: "{}" })
    expect(response.status).toBe(502)
  } finally { await cleanup() }
})
test("OpenCode 2.x local fetch wrapper forwards optional tool metadata to the text bridge", async () => {
  // The request body is synthetic; this verifies wrapper routing, not the
  // payload emitted by a running OpenCode Agent.
  const original = BrowserRuntime.prototype.chatTurn
  const originalModels = BrowserRuntime.prototype.models
  const profile = newProfileId()
  const calls = [], sdk = []
  let connected = false
  // The provider fetch gate admits tool schemas only on L4 proof or a
  // live owner opt-in: the catalogue double carries strict L4 flags
  // for the legacy id this request presents.
  BrowserRuntime.prototype.models = async () => new Map([[ui2("a"),
    duckEntry("a", { value: "model-a",
      tested: flagsAt(4), modelTestFlags: flagsAt(4) })]])
  const toolCall = {
    id: "call_host_fixture",
    type: "function",
    function: { name: "context7", arguments: JSON.stringify({ topic: "README" }) }
  }
  BrowserRuntime.prototype.chatTurn = async (seenProfile, request, _signal, scope) => {
    calls.push({ profile: seenProfile, request, scope })
    return { text: "", toolCall, conversationId: "conv-local-fixture", cached: false }
  }
  // L4 tool forwarding is isolated-profile behaviour.
  const ctx = {
    options: { existingBrowser: false },
    integration: {
      transform: async (fn) => fn({ update: (id, cb) => cb({ id, name: id }), method: { update() {} } }),
      connection: { active: async (id) => id === "duckai" && connected
        ? { type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } }
        : undefined }
    },
    provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
    model: { reload: async () => {} },
    session: { hook: async () => ({ dispose: async () => {} }) },
    aisdk: { hook: async (_name, hook, options) => sdk.push({ hook, options }) }
  }
  const cleanup = await setup(ctx)
  try {
    connected = true
    const duck = sdk.find((entry) => entry.options.providerID === "duckai")
    const options = { baseURL: "https://multiverse-browser.invalid/v1", fetch: () => { throw new Error("network fallback") } }
    await duck.hook({ options })
    expect(options.maxRetries).toBe(0)
    const body = {
      model: ui2("a"), messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "context7", parameters: { type: "object" } } }],
      tool_choice: "auto"
    }
    const response = await options.fetch("https://multiverse-browser.invalid/v1/chat/completions", {
      method: "POST", body: JSON.stringify(body)
    })
    expect(response.status).toBe(200)
    const payload = await response.json()
    expect(payload.choices[0].message).toEqual({ role: "assistant", content: null, tool_calls: [toolCall] })
    expect(payload.choices[0].finish_reason).toBe("tool_calls")

    const streamed = await options.fetch("https://multiverse-browser.invalid/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ ...body, stream: true })
    })
    const events = (await streamed.text()).trim().split("\n\n")
    expect(JSON.parse(events[0].slice(6)).choices[0].delta.tool_calls).toEqual([{ index: 0, ...toolCall }])
    expect(JSON.parse(events[1].slice(6)).choices[0].finish_reason).toBe("tool_calls")
    expect(events.at(-1)).toBe("data: [DONE]")

    expect(calls).toHaveLength(2)
    expect(calls.every((call) => call.profile === profile)).toBe(true)
    expect(calls[0].request.tool_choice).toBe("auto")
    expect(calls[0].request.tools[0].function.name).toBe("context7")
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    BrowserRuntime.prototype.models = originalModels
    await cleanup()
  }
})

test("host chat headers scope conversations by session, provider and agent", async () => {
  const hooks = await plugins.DuckAIPlugin({})
  try {
    const output = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "duckai" }, sessionID: "session-one", agent: "planner" }, output)
    expect(output.headers["x-maxrouter-conversation-id"]).toBe("session-one")
    expect(output.headers["x-multiverse-conversation-id"]).toBeUndefined()
    expect(output.headers["x-maxrouter-agent-scope"]).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(output)).not.toContain("planner")
    const unrelated = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "arena" }, sessionID: "session-two" }, unrelated)
    expect(unrelated.headers).toEqual({})
    // Fail closed (F11): a present-but-invalid session/agent identity is
    // forwarded as a sentinel the bridge refuses, never dropped into the
    // shared unscoped namespace where agents would merge. Stale/spoofed
    // scope headers never survive this provider's hook.
    const stale = { headers: { "x-multiverse-conversation-id": "spoofed", "x-multiverse-agent-scope": "spoofed", "x-maxrouter-conversation-id": "spoofed", "X-Multiverse-Agent-Scope": "spoofed" } }
    await hooks["chat.headers"]({ model: { providerID: "duckai" }, sessionID: "../invalid" }, stale)
    expect(stale.headers).toEqual({ "x-maxrouter-conversation-id": "invalid-conversation-identity!" })
    expect(() => conversationScope(new Headers(stale.headers), {}))
      .toThrow("BROWSER_INVALID_CONVERSATION")
    const longAgent = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "duckai" }, sessionID: "session-one", agent: "a".repeat(257) }, longAgent)
    expect(longAgent.headers).toEqual({
      "x-maxrouter-conversation-id": "session-one",
      "x-maxrouter-agent-scope": "invalid-agent-identity"
    })
    expect(() => conversationScope(new Headers(longAgent.headers), {}))
      .toThrow("BROWSER_INVALID_CONVERSATION")
  } finally { await hooks.dispose() }
})

test("2.x wrapper never falls back to SDK fetch when the local loader fetch is missing", async () => {
  let network = 0
  const wrapped = wrapFetch(async () => { network++; throw new Error("must-not-use-network") }, "https://multiverse-browser.invalid/v1", async () => ({}))
  const response = await wrapped("https://api.unrelated.test/v1/chat/completions", { method: "POST", body: "{}" })
  expect(response.status).toBe(400)
  expect((await response.json()).error.code).toBe("BROWSER_ONLY_POLICY")
  expect(network).toBe(0)
})

test("2.x wrapper forwards Request streams without reading their entire body before local validation", async () => {
  const { readBridgeBody, MAX_BRIDGE_BODY_BYTES } = await import("../src/browser/request-body.mjs")
  let cancelled = false, pulls = 0, local = 0
  const stream = new ReadableStream({ pull(controller) {
    pulls++
    // Finite safety ceiling even if the reader's overflow guard regresses.
    // Chunk size derives from the current bound (raised to 2 MiB for
    // real agent turns): five chunks cross it, sixteen would be the
    // whole stream, so cancellation must land well before that.
    if (pulls <= 16) controller.enqueue(new Uint8Array(Math.ceil(MAX_BRIDGE_BODY_BYTES / 4)))
    else controller.close()
  }, cancel() { cancelled = true } })
  const wrapped = wrapFetch(() => { throw new Error("network fallback") }, "https://multiverse-browser.invalid/v1", async () => ({ fetch: async (request) => {
    local++
    expect(request instanceof Request).toBe(true)
    await expect(readBridgeBody(request)).rejects.toThrow("INVALID_MESSAGES")
    return Response.json({ local: true }, { status: 400 })
  } }))
  const response = await wrapped(new Request("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", duplex: "half", body: stream }))
  expect(response.status).toBe(400)
  expect(local).toBe(1)
  expect(cancelled).toBe(true)
  expect(pulls).toBeLessThanOrEqual(7)
})

test("2.x Request forwarding preserves method/body/header overrides and rewritten URL", async () => {
  let calls = 0
  const wrapped = wrapFetch(undefined, "https://configured.invalid/v1", async () => ({ baseURL: "https://multiverse-browser.invalid/v1", headers: { "x-local-loader": "yes" }, fetch: async (request) => {
    calls++
    expect(request.url).toBe("https://multiverse-browser.invalid/v1/chat/completions")
    expect(request.method).toBe("PATCH")
    expect(request.headers.get("x-original")).toBeNull()
    expect(request.headers.get("x-override")).toBe("yes")
    expect(request.headers.get("x-local-loader")).toBe("yes")
    expect(await request.text()).toBe("replacement body")
    return new Response("local")
  } }))
  const input = new Request("https://configured.invalid/v1/chat/completions", { method: "POST", headers: { "x-original": "yes" }, body: "old body" })
  expect(await (await wrapped(input, { method: "PATCH", headers: { "x-override": "yes" }, body: "replacement body" })).text()).toBe("local")
  expect(calls).toBe(1)
})

test("2.x caller cancellation reaches a pending streamed body read in the local bridge", async () => {
  const { readBridgeBody } = await import("../src/browser/request-body.mjs")
  let entered
  const ready = new Promise((resolve) => { entered = resolve })
  let cancelled = false
  const abort = new AbortController()
  const wrapped = wrapFetch(undefined, "https://multiverse-browser.invalid/v1", async () => ({ fetch: async (request) => {
    const reading = readBridgeBody(request, undefined, request.signal)
    entered()
    await reading
    throw new Error("must-not-complete")
  } }))
  const request = new Request("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: new ReadableStream({ cancel() { cancelled = true } }), duplex: "half" })
  const result = wrapped(request, { signal: abort.signal })
  await ready
  abort.abort()
  await expect(result).rejects.toHaveProperty("name", "AbortError")
  expect(cancelled).toBe(true)
})

test("2.x partial registration failure disposes its created hooks and allows other providers to start", async () => {
  let failedDisposed = 0, healthyDisposed = 0
  const mod = {
    Broken: async () => ({ auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize() {} }] }, dispose() { failedDisposed++ } }),
    Healthy: async () => ({
      auth: { provider: "gemma", methods: [{ type: "oauth", label: "browser", authorize() {} }], loader: async () => ({}) },
      config: async (cfg) => { cfg.provider = { gemma: { name: "Gemma AI", models: {} } } },
      dispose() { healthyDisposed++ }
    })
  }
  const cleanup = await setup({
    integration: { transform: (() => { let first = true; return async (fn) => { if (first) { first = false; throw new Error("private-host-error") } fn({ update: (id, cb) => cb({ id, name: id }), method: { update() {} } }) } })(), connection: { active: async () => undefined } },
    provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
    model: { reload: async () => {} },
    session: { hook: async () => ({ dispose: async () => {} }) }
  }, mod)
  expect(failedDisposed).toBe(1)
  expect(healthyDisposed).toBe(0)
  await cleanup()
  expect(failedDisposed).toBe(1)
  expect(healthyDisposed).toBe(1)
})

test("bridge refuses conflicting identity aliases and invalid shadowed body IDs before chatTurn", async () => {
  const { BrowserRuntime } = await import("../src/browser/runtime.mjs")
  const original = BrowserRuntime.prototype.chatTurn
  let calls = 0
  BrowserRuntime.prototype.chatTurn = async () => { calls++; throw new Error("must-not-dispatch") }
  const hooks = await plugins.DuckAIPlugin({}, { existingBrowser: false })
  try {
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    for (const [headers, conversation_id] of [
      [{ "x-maxrouter-conversation-id": "one", "x-opencode-session": "two" }, undefined],
      [{ "x-maxrouter-conversation-id": "one" }, false],
      [{ "x-maxrouter-conversation-id": "one" }, 0],
      [{ "x-maxrouter-conversation-id": "one" }, ""]
    ]) {
      const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", headers, body: JSON.stringify({ model: "current", messages: [{ role: "user", content: "fixture question" }], conversation_id }) })
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe("BROWSER_INVALID_CONVERSATION")
    }
    expect(calls).toBe(0)
  } finally { BrowserRuntime.prototype.chatTurn = original; await hooks.dispose() }
})

// ---- Real OpenCode 2.6.4 host contract (lane 4B, verified by install) ----
// The installed host loads exports["./server"] (opencode.mjs), not
// exports["."], and requires a default {id, setup}. It dispatches native
// "@opencode/ai/providers/openai-compatible" providers through
// session.hook("http.request") where event.response substitutes the reply;
// activation:"auto" models list but are unavailable for run; the host
// retries provider failures unless the retry hook vetoes them.
function fakeCtx(overrides = {}) {
  const calls = { methods: [], providers: [], providerTransforms: [], integrations: [], hooks: [], reloads: 0, transforms: { provider: 0, integration: 0 } }
  const ctx = {
    // Host-contract fixtures present isolated-profile credentials
    // (refresh "browser:<site>"), so opt out of the
    // existing-browser default explicitly; host doubles ignore it.
    options: { existingBrowser: false },
    location: { directory: "/tmp/fixture-work", project: { id: "p1", directory: "/tmp/fixture-work", canonical: "/tmp/fixture-work" } },
    integration: {
      transform: async (fn) => { calls.transforms.integration++; fn({
        update: (id, cb) => { const draft = { id, name: id }; cb(draft); calls.integrations.push(draft) },
        method: { update: (m) => calls.methods.push(m), list: () => [], remove() {} },
        list: () => [], get: () => undefined, remove() {}
      }) },
      connection: { active: async () => undefined },
      reload: async () => {}
    },
    provider: {
      transform: async (fn) => { calls.transforms.provider++; calls.providerTransforms.push(fn); fn({ add: (p) => calls.providers.push(p), list: () => [], get: () => undefined, update() {}, remove() {}, models: { set() {}, update() {}, remove() {} } }) },
      reload: async () => { calls.reloads++; for (const fn of calls.providerTransforms) fn({ add: (p) => calls.providers.push(p), list: () => [], get: () => undefined, update() {}, remove() {}, models: { set() {}, update() {}, remove() {} } }) }
    },
    model: { reload: async () => {} },
    session: { hook: async (name, cb, opts) => { calls.hooks.push({ name, cb, opts }); return { dispose: async () => {} } } },
    aisdk: { hook: async (name, cb, opts) => { calls.hooks.push({ name: `aisdk:${name}`, cb, opts }) } },
    event: { subscribe: async function* () {} },
    ...overrides
  }
  return { ctx, calls }
}

test("V1 entry has eight functions and no default; V2 default is separate", async () => {
  // Real 2.6.4 loads ./server (opencode2.mjs) and fails without a default.
  expect(v2Plugin.id).toBe("maxrouter")
  expect(typeof v2Plugin.setup).toBe("function")
  expect(v2Plugin.server).toBeUndefined()
  // Magpie/V1 loaders treat default {id,...} as the ONLY plugin and
  // ignore named exports; that hid all eight providers live
  // ("no plugin signs in to arena"). The V1 entry must have no default.
  expect(plugins.default).toBeUndefined()
  expect(Object.keys(plugins).sort()).toEqual([...names, ...slotNames].sort())
  expect(pluginsOf(plugins)).toHaveLength(40)
})

test("2.x setup fails loudly when required host domains are missing", async () => {
  await expect(setup({})).rejects.toThrow(/missing required host domain/)
  await expect(setup(null)).rejects.toThrow(/missing required host domain/)
})

test("2.x registers enabled native providers, named integrations, retry veto and http interception", async () => {
  const { ctx, calls } = fakeCtx()
  const cleanup = await setup(ctx)
  try {
    expect(calls.providers).toHaveLength(8)
    expect(calls.providers.every(({ info }) => info.activation === "enabled")).toBe(true)
    expect(calls.providers.every(({ info }) => info.package === "@opencode/ai/providers/openai-compatible")).toBe(true)
    expect(calls.integrations).toHaveLength(8)
    expect(calls.integrations.every((i) => i.name && i.name !== i.id)).toBe(true)
    const byName = (n) => calls.hooks.filter((h) => h.name === n)
    expect(byName("http.request")).toHaveLength(8)
    expect(byName("model.request")).toHaveLength(8)
    expect(byName("retry")).toHaveLength(8)
    expect(byName("title")).toHaveLength(8)
    expect(calls.hooks.every((h) => h.opts?.providerID)).toBe(true)
    // Retry veto: a website turn must never be resent by the host.
    const evt = { decision: { retry: true, delay: 1000 } }
    await byName("retry")[0].cb(evt)
    expect(evt.decision).toEqual({ retry: false })
    // Title generation must not become a website turn.
    const title = {}
    await byName("title")[0].cb(title)
    expect(typeof title.result).toBe("string")
    expect(title.result.length).toBeGreaterThan(0)
  } finally { await cleanup() }
})

test("2.x model.request scopes conversation by session and hashed agent", async () => {
  const { ctx, calls } = fakeCtx()
  const cleanup = await setup(ctx)
  try {
    const hook = calls.hooks.find((h) => h.name === "model.request" && h.opts.providerID === "duckai")
    const evt = { sessionID: "ses_fixture1", agent: "planner", kind: "primary", headers: { "x-opencode-session": "ses_fixture1" } }
    await hook.cb(evt)
    expect(evt.headers["x-maxrouter-conversation-id"]).toBe("ses_fixture1")
    expect(evt.headers["x-multiverse-conversation-id"]).toBeUndefined()
    expect(evt.headers["x-maxrouter-agent-scope"]).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(evt.headers)).not.toContain("planner")
    // Invalid session/agent fails closed (F11): sentinel headers the
    // bridge refuses, never a dropped identity that would land in the
    // shared unscoped namespace. Stale/spoofed headers never survive.
    const bad = { sessionID: "../invalid", agent: "planner", kind: "primary",
      headers: { "x-multiverse-conversation-id": "spoofed", "x-multiverse-agent-scope": "spoofed", "x-maxrouter-agent-scope": "spoofed", "X-MaxRouter-Conversation-Id": "spoofed" } }
    await hook.cb(bad)
    expect(bad.headers).toEqual({ "x-maxrouter-conversation-id": "invalid-conversation-identity!" })
    expect(() => conversationScope(new Headers(bad.headers), {}))
      .toThrow("BROWSER_INVALID_CONVERSATION")
    for (const agent of ["a".repeat(257), "   ", 42, { name: "planner" }]) {
      const evt2 = { sessionID: "ses_fixture1", agent, kind: "primary", headers: {} }
      await hook.cb(evt2)
      expect(evt2.headers).toEqual({
        "x-maxrouter-conversation-id": "ses_fixture1",
        "x-maxrouter-agent-scope": "invalid-agent-identity"
      })
      expect(() => conversationScope(new Headers(evt2.headers), {}))
        .toThrow("BROWSER_INVALID_CONVERSATION")
    }
    // Invalid session with no agent, and invalid agent with no session,
    // each still carry their sentinel; absent identity stays absent.
    // "" is Magpie's no-session shape (its plugin host sends
    // `sessionID: session ?? ""`): absent identity, no sentinel.
    const badSession = { sessionID: "", kind: "primary", headers: {} }
    await hook.cb(badSession)
    expect(badSession.headers).toEqual({})
    const badAgentOnly = { agent: "a".repeat(257), kind: "primary", headers: {} }
    await hook.cb(badAgentOnly)
    expect(badAgentOnly.headers).toEqual({ "x-maxrouter-agent-scope": "invalid-agent-identity" })
    const absent = { kind: "primary", headers: {} }
    await hook.cb(absent)
    expect(absent.headers).toEqual({})
  } finally { await cleanup() }
})

test("2.x http.request substitutes the local bridge response and never touches network", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  const profile = newProfileId()
  let connected = false, turns = 0
  BrowserRuntime.prototype.chatTurn = async () => { turns++; return { text: "fixture answer", toolCall: null, conversationId: "ses_fixture1", cached: false } }
  const { ctx, calls } = fakeCtx()
  ctx.integration.connection.active = async (id) => id === "duckai" && connected
    ? { type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } } : undefined
  const cleanup = await setup(ctx)
  try {
    connected = true
    const hook = calls.hooks.find((h) => h.name === "http.request" && h.opts.providerID === "duckai")
    const evt = {
      sessionID: "ses_fixture1", agent: "build", kind: "primary",
      request: new Request("https://multiverse-browser.invalid/v1/chat/completions", {
        method: "POST",
        headers: { "x-multiverse-conversation-id": "ses_fixture1" },
        body: JSON.stringify({ model: "ui-model", stream: true, messages: [{ role: "user", content: "hi" }] })
      }),
      response: undefined
    }
    await hook.cb(evt)
    expect(evt.response).toBeInstanceOf(Response)
    expect(evt.response.status).toBe(200)
    expect(await evt.response.text()).toContain("fixture answer")
    expect(turns).toBe(1)
    // Auxiliary kinds never reach the website: compaction (and every
    // other non-primary kind) fails closed, host-local only. It must
    // not become a website turn or pollute the site conversation, and
    // no summary is invented or sent on the user's behalf.
    for (const kind of ["compaction", "generate", "title", "unknown-kind"]) {
      const aux = { ...evt, kind, response: undefined,
        request: new Request("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: "{}" }) }
      await hook.cb(aux)
      expect(aux.response.status).toBe(400)
      const error = (await aux.response.json()).error
      expect(error.code).toBe("BROWSER_UNSUPPORTED_PARAMETER")
      expect(error.message).toContain("no browser message was sent")
      if (kind === "compaction") expect(error.message).toContain("host-local")
    }
    expect(turns).toBe(1)
  } finally { BrowserRuntime.prototype.chatTurn = original; await cleanup() }
})

test("2.x plugin options reach the site providers; unknown options fail closed", async () => {
  const seen = []
  const only = async (_input, options) => { seen.push(options); return {
    auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize: async () => ({}) }] },
    config: async (cfg) => { cfg.provider = { duckai: { name: "Duck.ai", models: {} } } },
    dispose() {}
  } }
  only.siteId = "duckai"
  const mod = { Only: only }
  const { ctx } = fakeCtx({ options: { duckai: { timeoutMs: 12345 } } })
  const cleanup = await setup(ctx, mod)
  expect(seen).toEqual([{ timeoutMs: 12345 }])
  await cleanup()
  // A provider that registers nothing must not yield a silently empty plugin.
  const empty = { Empty: async () => ({ dispose() {} }) }
  const { ctx: ctx2 } = fakeCtx()
  await expect(setup(ctx2, empty)).rejects.toThrow(/no browser provider registered/)
})

test("2.x model refresh reuses one provider transform and reloads", async () => {
  const profile = newProfileId()
  let models = duckList(duckEntry("a", { name: "Model One", tool_call: true }))
  const mod = { Only: async () => ({
    auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize: async () => ({}) }],
      loader: async () => ({ fetch: async () => Response.json({}) }) },
    config: async (cfg) => { cfg.provider = { duckai: { name: "Duck.ai", models: {} } } },
    provider: { models: async () => models },
    dispose() {}
  }) }
  const { ctx, calls } = fakeCtx()
  ctx.integration.connection.active = async () => ({ type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } })
  const cleanup = await setup(ctx, mod)
  try {
    // Initial refresh settles asynchronously; wait for the reload.
    for (let i = 0; i < 50 && calls.reloads === 0; i++) await new Promise((r) => setTimeout(r, 10))
    expect(calls.transforms.provider).toBe(1)
    expect(calls.reloads).toBeGreaterThanOrEqual(1)
    // Replay (what the real host does on reload) sees the refreshed models.
    expect(calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("a")])
    expect(calls.providers.at(-1).sourceConnection).toBeDefined()
  } finally { await cleanup() }
})

test("2.x resolves the credential reference from connection.active before reading the profile", async () => {
  // Real 2.6.4 active() -> {type:"credential",id,label,method} only.
  const profile = newProfileId()
  let modelsAuth
  const mod = { Only: async () => ({
    auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize: async () => ({}) }],
      loader: async () => ({ fetch: async () => Response.json({}) }) },
    config: async (cfg) => { cfg.provider = { duckai: { name: "Duck.ai", models: {} } } },
    provider: { models: async (_p, { auth }) => { modelsAuth = auth; return duckList(duckEntry("c", { name: "M", tool_call: true })) } },
    dispose() {}
  }) }
  const { ctx, calls } = fakeCtx()
  ctx.integration.connection.active = async () => ({ type: "credential", id: "cred_fixture", label: "Duck.ai", method: "oauth" })
  ctx.integration.connection.resolve = async (c) => {
    expect(c.id).toBe("cred_fixture")
    return { type: "oauth", methodID: "v1-0", access: profile, refresh: "browser:duckai", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } }
  }
  const cleanup = await setup(ctx, mod)
  try {
    expect(modelsAuth.access).toBe(profile)
    expect(calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("c")])
    expect(calls.providers.at(-1).sourceConnection).toEqual({ type: "credential", id: "cred_fixture", label: "Duck.ai", method: "oauth" })
  } finally { await cleanup() }
})

test("2.x stall error surfaces a human-needed session form and the precise code, no resend", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  const profile = newProfileId()
  let turns = 0
  BrowserRuntime.prototype.chatTurn = async () => { turns++; throw new Error("BROWSER_CAPTCHA_REQUIRED") }
  const { ctx, calls } = fakeCtx()
  const forms = []
  ctx.session.form = { create: async (form) => { forms.push(form); return { id: "frm_fixture", ...form } } }
  ctx.integration.connection.active = async (id) => id === "duckai"
    ? { type: "credential", id: "cred_fixture", label: "Duck.ai", method: "oauth" } : undefined
  ctx.integration.connection.resolve = async () => ({ type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } })
  const cleanup = await setup(ctx)
  try {
    const hook = calls.hooks.find((h) => h.name === "http.request" && h.opts.providerID === "duckai")
    const evt = { sessionID: "ses_stall1", agent: "build", kind: "primary", response: undefined,
      request: new Request("https://multiverse-browser.invalid/v1/chat/completions", {
        method: "POST", headers: { "x-multiverse-conversation-id": "ses_stall1" },
        body: JSON.stringify({ model: "ui-model", stream: true, messages: [{ role: "user", content: "hi" }] })
      }) }
    await hook.cb(evt)
    expect(evt.response.status).toBe(502)
    expect((await evt.response.json()).error.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(turns).toBe(1)
    expect(forms).toHaveLength(1)
    expect(forms[0].sessionID).toBe("ses_stall1")
    expect(forms[0].fields[0].label).toContain("browser window")
  } finally { BrowserRuntime.prototype.chatTurn = original; await cleanup() }
})

test("2.x model list change on credential update reuses the one transform", async () => {
  const profile = newProfileId()
  let models = duckList(duckEntry("a", { name: "Same Label", tool_call: true }))
  const mod = { Only: async () => ({
    auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize: async () => ({}) }],
      loader: async () => ({ fetch: async () => Response.json({}) }) },
    config: async (cfg) => { cfg.provider = { duckai: { name: "Duck.ai", models: {} } } },
    provider: { models: async () => models },
    dispose() {}
  }) }
  const { ctx, calls } = fakeCtx()
  ctx.integration.connection.active = async () => ({ type: "credential", id: "cred_fixture", label: "Duck.ai", method: "oauth" })
  ctx.integration.connection.resolve = async () => ({ type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } })
  let emit
  ctx.event = { subscribe: () => (async function* () {
    yield await new Promise((r) => { emit = r })
  })() }
  const cleanup = await setup(ctx, mod)
  try {
    expect(calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("a")])
    // Duplicate labels stay distinct by id; the list can change live.
    models = duckList(
      duckEntry("b", { name: "Same Label", tool_call: true }),
      duckEntry("c", { name: "Same Label", tool_call: true }))
    emit({ type: "credential.updated", data: { integrationID: "duckai" } })
    for (let i = 0; i < 50 && calls.providers.at(-1).models.length !== 2; i++)
      await new Promise((r) => setTimeout(r, 10))
    expect(calls.transforms.provider).toBe(1)
    expect(calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("b"), ui2("c")])
    expect(calls.providers.at(-1).models.every((m) => m.name === "Same Label")).toBe(true)
  } finally { await cleanup() }
})

test("2.x stall-paused error surfaces checkpointId in the human-needed form, no resend", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  const profile = newProfileId()
  const checkpointId = "123e4567-e89b-42d3-a456-426614174000"
  let turns = 0
  BrowserRuntime.prototype.chatTurn = async () => {
    turns++
    const error = new Error("BROWSER_STALL_PAUSED_RESUMABLE")
    error.checkpointId = checkpointId
    error.resumable = true
    error.challengeWaiting = true
    throw error
  }
  const { ctx, calls } = fakeCtx()
  const forms = []
  ctx.session.form = { create: async (form) => { forms.push(form); return { id: "frm_fixture", ...form } } }
  ctx.integration.connection.active = async (id) => id === "duckai"
    ? { type: "credential", id: "cred_fixture", label: "Duck.ai", method: "oauth" } : undefined
  ctx.integration.connection.resolve = async () => ({ type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } })
  const cleanup = await setup(ctx)
  try {
    const hook = calls.hooks.find((h) => h.name === "http.request" && h.opts.providerID === "duckai")
    const evt = { sessionID: "ses_stall2", agent: "build", kind: "primary", response: undefined,
      request: new Request("https://multiverse-browser.invalid/v1/chat/completions", {
        method: "POST", headers: { "x-multiverse-conversation-id": "ses_stall2" },
        body: JSON.stringify({ model: ui2("a"), messages: [{ role: "user", content: "hi" }] })
      }) }
    await hook.cb(evt)
    const error = (await evt.response.json()).error
    expect(error.code).toBe("BROWSER_STALL_PAUSED_RESUMABLE")
    expect(error.checkpoint_id).toBe(checkpointId)
    expect(error.resumable).toBe(true)
    expect(turns).toBe(1)
    expect(forms).toHaveLength(1)
    expect(forms[0].sessionID).toBe("ses_stall2")
    expect(JSON.stringify(forms[0])).toContain(checkpointId)
    expect(forms[0].fields[0].label).toContain("browser window")
  } finally { BrowserRuntime.prototype.chatTurn = original; await cleanup() }
})

test("2.x form notify never echoes an unvalidated checkpoint id or masks the error", async () => {
  const profile = newProfileId()
  const mod = { Only: async () => ({
    auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize: async () => ({}) }],
      loader: async () => ({ fetch: async () => Response.json(
        { error: { code: "BROWSER_STALL_PAUSED_RESUMABLE", checkpoint_id: "evil-not-a-uuid", resumable: true } },
        { status: 409 }) }) },
    config: async (cfg) => { cfg.provider = { duckai: { name: "Duck.ai", models: {} } } },
    dispose() {}
  }) }
  const { ctx, calls } = fakeCtx()
  const forms = []
  ctx.session.form = { create: async (form) => { forms.push(form); throw new Error("form unavailable") } }
  ctx.integration.connection.active = async () => ({ type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } })
  const cleanup = await setup(ctx, mod)
  try {
    const hook = calls.hooks.find((h) => h.name === "http.request" && h.opts.providerID === "duckai")
    const evt = { sessionID: "ses_stall3", agent: "build", kind: "primary", response: undefined,
      request: new Request("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: "{}" }) }
    await hook.cb(evt)
    // Form failure never masks or replaces the precise bridge error.
    expect(evt.response.status).toBe(409)
    expect((await evt.response.json()).error.code).toBe("BROWSER_STALL_PAUSED_RESUMABLE")
    expect(forms).toHaveLength(1)
    expect(JSON.stringify(forms[0])).not.toContain("evil-not-a-uuid")
  } finally { await cleanup() }
})

test("Magpie/V1 records get the same strict suffix, tools rule and scoped migration", async () => {
  const scope = { site: "duckai", value: "model-x" }
  const scoped = modelIdFor(scope)
  const legacy = legacyModelId("model-x")
  // Shared projection: one implementation for both host faces.
  const projected = projectModelRecords({
    [legacy]: { id: legacy, name: "Model X", tool_call: true, identity: scope,
      tested: flagsAt(3, { failed: true }) },
    "plain-id": { id: "plain-id", name: "Unscoped", tool_call: true }
  }, "duckai")
  expect(projected).toHaveLength(1)
  expect(projected[0].id).toBe(scoped)
  expect(projected[0].name).toBe("Model X")
  expect(projected[0].tool_call).toBe(false)
  expect(projected[0].tested.failed).toBe(true)

  // Through the actual Magpie plugin surface (provider.models and the
  // refresh-models auth action), with live discovery stubbed. The
  // provider lane forwards identity/tested in its records, so a
  // legacy record verifies against its scope and migrates to the
  // scoped ui2- id instead of being dropped or advertised unscoped.
  const original = BrowserRuntime.prototype.models
  BrowserRuntime.prototype.models = async () => new Map([[legacy, {
    id: legacy, name: "Model X", value: "model-x", identity: scope
  }]])
  const hooks = await plugins.DuckAIPlugin({}, { existingBrowser: false })
  try {
    const auth = { type: "oauth", access: newProfileId(), refresh: "browser:duckai" }
    const records = await hooks.provider.models({}, { auth })
    expect(Object.keys(records)).toEqual([scoped])
    expect(records[scoped].name).toContain("Model X")
    const refreshed = await hooks.auth.action("refresh-models", async () => auth)
    expect(refreshed.ok).toBe(true)
    expect(Object.keys(refreshed.models)).toEqual([scoped])
  } finally {
    BrowserRuntime.prototype.models = original
    await hooks.dispose()
  }
})

// ---- WAVE4-1: provider.models() throws coded discovery errors ----
// Refresh must surface the precise code + lastDiscoveryError, keep the
// previous inventory, and never retry/coalesce-storm discovery.
function refreshFixture(modelsImpl, { action } = {}) {
  const profile = newProfileId()
  const mod = { Only: async () => ({
    auth: { provider: "duckai", methods: [{ type: "oauth", label: "browser", authorize: async () => ({}) }],
      loader: async () => ({ fetch: async () => Response.json({}) }),
      ...(action ? { action } : {}) },
    config: async (cfg) => { cfg.provider = { duckai: { name: "Duck.ai", models: {} } } },
    provider: { models: modelsImpl },
    dispose() {}
  }) }
  const { ctx, calls } = fakeCtx()
  let connected = true
  ctx.integration.connection.active = async () => connected
    ? { type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } }
    : undefined
  const queue = []
  let waiter = null
  ctx.event = { subscribe: () => (async function* () {
    for (;;) yield queue.length ? queue.shift()
      : await new Promise((r) => { waiter = r })
  })() }
  const emit = (type = "credential.updated") => {
    const event = { type, data: { integrationID: "duckai" } }
    if (waiter) { const wake = waiter; waiter = null; wake(event) }
    else queue.push(event)
  }
  return { mod, ctx, calls, emit, setConnected: (v) => { connected = v } }
}
const waitFor = async (pred, label) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 5))
  if (!pred()) throw new Error(`timed out waiting for ${label}`)
}
function captureConsoleError() {
  const lines = []
  const original = console.error
  console.error = (...args) => lines.push(args.join(" "))
  return { lines, restore: () => { console.error = original } }
}

test("2.x coded discovery failure surfaces code + lastDiscoveryError, no retry, no silent empty", async () => {
  let calls = 0
  const recorded = { code: "BROWSER_CATALOGUE_EMPTY", site: "duckai", operation: "models", at: 1234567890, automaticRetry: false }
  const fx = refreshFixture(
    async () => { calls++; throw new Error("BROWSER_CATALOGUE_EMPTY: secret-selector https://evil.example") },
    { action: async (name) => name === "discovery-status" ? { ok: true, lastDiscoveryError: recorded } : { ok: false } })
  const log = captureConsoleError()
  let cleanup
  try {
    cleanup = await setup(fx.ctx, fx.mod)
    await waitFor(() => log.lines.length > 0, "discovery diagnostic")
    expect(calls).toBe(1) // exactly one discovery attempt; no automatic retry
    const provider = fx.calls.providers.at(-1)
    expect(provider.models).toEqual([])
    expect(provider.info.name).toContain("BROWSER_CATALOGUE_EMPTY")
    const text = log.lines.join("\n")
    expect(text).toContain("BROWSER_CATALOGUE_EMPTY")
    expect(text).toContain("lastDiscoveryError")
    expect(text).toContain('"site":"duckai"')
    expect(text).toContain('"operation":"models"')
    expect(text).toContain('"automaticRetry":false')
    expect(text).toContain("1234567890") // the provider-recorded shape, not a fabrication
    expect(text).not.toContain("secret-selector")
    expect(text).not.toContain("evil.example")
  } finally { log.restore(); await cleanup?.() }
})

test("2.x discovery failure after success keeps inventory; next success clears the diagnostic", async () => {
  let mode = "ok-a"
  const fx = refreshFixture(async () => {
    if (mode === "fail") throw new Error("BROWSER_LAYOUT_CHANGED: detail")
    return duckList(duckEntry(mode === "ok-a" ? "a" : "b", { tool_call: true }))
  })
  const log = captureConsoleError()
  let cleanup
  try {
    cleanup = await setup(fx.ctx, fx.mod)
    await waitFor(() => fx.calls.providers.at(-1).models.length === 1, "initial models")
    mode = "fail"
    fx.emit()
    await waitFor(() => fx.calls.providers.at(-1).info.name.includes("BROWSER_LAYOUT_CHANGED"), "failure name")
    // Inventory is the previous live list, not silently emptied.
    expect(fx.calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("a")])
    expect(log.lines.join("\n")).toContain("lastDiscoveryError")
    mode = "ok-b"
    fx.emit()
    await waitFor(() => fx.calls.providers.at(-1).models[0]?.id === ui2("b"), "recovered models")
    expect(fx.calls.providers.at(-1).info.name).toBe("Duck.ai")
  } finally { log.restore(); await cleanup?.() }
})

test("2.x empty or invalid discovery result never silently empties the inventory", async () => {
  let result = duckList(duckEntry("a", { tool_call: true }))
  const fx = refreshFixture(async () => result)
  const log = captureConsoleError()
  let cleanup
  try {
    cleanup = await setup(fx.ctx, fx.mod)
    await waitFor(() => fx.calls.providers.at(-1).models.length === 1, "initial models")
    result = {} // the old silent-{} contract: now a coded diagnostic
    fx.emit()
    await waitFor(() => fx.calls.providers.at(-1).info.name.includes("BROWSER_CATALOGUE_EMPTY"), "empty diagnostic")
    expect(fx.calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("a")])
    result = null
    fx.emit()
    await waitFor(() => fx.calls.providers.at(-1).info.name.includes("BROWSER_CATALOGUE_UNAVAILABLE"), "invalid diagnostic")
    expect(fx.calls.providers.at(-1).models.map((m) => m.id)).toEqual([ui2("a")])
    expect(log.lines.join("\n")).toContain("lastDiscoveryError")
  } finally { log.restore(); await cleanup?.() }
})

test("2.x disconnect empties the inventory only with a BROWSER_LOGIN_REQUIRED diagnostic", async () => {
  const fx = refreshFixture(async () => duckList(duckEntry("a", { tool_call: true })))
  const log = captureConsoleError()
  let cleanup
  try {
    cleanup = await setup(fx.ctx, fx.mod)
    await waitFor(() => fx.calls.providers.at(-1).models.length === 1, "initial models")
    fx.setConnected(false)
    fx.emit("credential.switched")
    await waitFor(() => fx.calls.providers.at(-1).models.length === 0, "emptied inventory")
    expect(fx.calls.providers.at(-1).info.name).toContain("BROWSER_LOGIN_REQUIRED")
    expect(fx.calls.providers.at(-1).sourceConnection).toBeUndefined()
    expect(log.lines.join("\n")).toContain("BROWSER_LOGIN_REQUIRED")
    expect(log.lines.join("\n")).toContain("lastDiscoveryError")
  } finally { log.restore(); await cleanup?.() }
})

test("2.x credential-event burst coalesces discovery instead of a retry storm", async () => {
  let calls = 0
  let release = null
  const fx = refreshFixture(async () => {
    calls++
    if (calls > 1 && release === null)
      await new Promise((r) => { release = r })
    return duckList(duckEntry(calls >= 3 ? "c" : "a", { tool_call: true }))
  })
  const log = captureConsoleError()
  let cleanup
  try {
    cleanup = await setup(fx.ctx, fx.mod)
    await waitFor(() => fx.calls.providers.at(-1).models.length === 1, "initial models")
    expect(calls).toBe(1)
    fx.emit()
    await waitFor(() => release !== null, "blocked discovery")
    for (let i = 0; i < 4; i++) fx.emit() // burst during the in-flight discovery
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toBe(2) // one in flight; the burst did not launch four more
    release()
    await waitFor(() => fx.calls.providers.at(-1).models[0]?.id === ui2("c"), "trailing refresh")
    expect(calls).toBe(3) // at most one coalesced trailing discovery
  } finally { log.restore(); await cleanup?.() }
})
