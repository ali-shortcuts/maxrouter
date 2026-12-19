import { test, expect } from "bun:test"
import * as plugins from "../opencode.mjs"
import { setup, pluginsOf, credentialOf, wrapFetch, modelsFrom } from "../opencode2.mjs"
import v2Plugin from "../opencode2.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { BrowserRuntime } from "../src/browser/runtime.mjs"

const names = ["ArenaAuthPlugin", "AskAIPlugin", "DuckAIPlugin", "G4FPlugin", "GemmaPlugin", "InfinallAuthPlugin", "T3ChatPlugin"]
test("1.x surface contains exactly seven provider functions", () => {
  expect(Object.keys(plugins).sort()).toEqual(names)
  expect(pluginsOf(plugins)).toHaveLength(7)
  expect(Object.values(plugins).every((plugin) => typeof plugin === "function")).toBe(true)
})
test("package root presents the OpenCode 2.x id/setup plugin contract", () => {
  expect(v2Plugin.id).toBe("opencode-multiverse-auth")
  expect(typeof v2Plugin.setup).toBe("function")
})

test("OpenCode model metadata advertises only the guarded host-tool capability", () => {
  const models = modelsFrom({
    "duck-enabled": { id: "duck-enabled", name: "Duck enabled", tool_call: true },
    "duck-text": { id: "duck-text", name: "Duck text only" }
  }, "duckai")
  expect(models.map((model) => model.id)).toEqual(["duck-enabled", "duck-text"])
  expect(models[0].providerID).toBe("duckai")
  expect(models[0].capabilities.tools).toBe(true)
  expect(models[1].capabilities.tools).toBe(false)
})
test("each provider advertises valid OAuth host flow, no API/anonymous auth method", async () => {
  for (const plugin of Object.values(plugins)) {
    const hooks = await plugin({})
    try {
      expect(hooks.auth.methods).toHaveLength(2)
      expect(hooks.auth.methods.every((method) => method.type === "oauth" && typeof method.authorize === "function")).toBe(true)
      expect(hooks.auth.methods[0].type).toBe("oauth")
      expect(typeof hooks.auth.methods[0].authorize).toBe("function")
      expect(await hooks.provider.models({}, {})).toEqual({})
      const config = {}
      await hooks.config(config)
      expect(config.provider[hooks.auth.provider].models).toEqual({})
      expect(config.provider[hooks.auth.provider].options.maxRetries).toBe(0)
    } finally { await hooks.dispose() }
  }
})
test("2.x registers two methods per provider, routes requests locally, cleans up", async () => {
  const methods = [], providers = [], sdk = []
  const ctx = {
    integration: {
      transform: async (fn) => fn({ method: { update: (method) => methods.push(method) } }),
      connection: { active: async () => undefined }
    },
    provider: { transform: async (fn) => fn({ add: (provider) => providers.push(provider) }) },
    aisdk: { hook: async (_name, hook, options) => sdk.push({ hook, options }) }
  }
  const cleanup = await setup(ctx)
  try {
    expect(methods).toHaveLength(14)
    expect(providers).toHaveLength(7)
    expect(sdk).toHaveLength(7)
    // OpenCode V2 expects the aisdk: package scheme for npm AI SDK packages.
    expect(providers.every(({ info }) => info.package === "aisdk:@ai-sdk/openai-compatible")).toBe(true)
    expect(providers.every(({ info }) => info.settings.baseURL === "https://multiverse-browser.invalid/v1")).toBe(true)
    expect(methods.every(({ method }) => method.type === "oauth")).toBe(true)
    expect(methods.filter(({ method }) => method.id === "v1-1").every(({ method }) => method.label.includes("Paste own site cookies"))).toBe(true)
    // The masked cookie prompt must reach the 2.x host, not be dropped.
    expect(methods.filter(({ method }) => method.id === "v1-1").every(({ method }) =>
      Array.isArray(method.prompts) && method.prompts[0].key === "cookies" && method.prompts[0].type === "password")).toBe(true)
    expect(methods.filter(({ method }) => method.id === "v1-0").every(({ method }) => method.prompts === undefined)).toBe(true)
    expect(methods.every(({ method }) => !method.label.includes("Manual Google"))).toBe(true)
    expect(providers.every(({ models }) => models.length === 0)).toBe(true)
    expect(new Set(methods.map(({ integrationID }) => integrationID)).size).toBe(7)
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
    expect((await response.json()).error.code).toBe("BROWSER_LOGIN_REQUIRED")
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
      transform: async (fn) => fn({ method: { update() {} } }),
      connection: { active: async () => undefined }
    },
    provider: { transform: async (fn) => fn({ add() {} }) },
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
  const profile = newProfileId()
  const calls = [], sdk = []
  let connected = false
  const toolCall = {
    id: "call_host_fixture",
    type: "function",
    function: { name: "context7", arguments: JSON.stringify({ topic: "README" }) }
  }
  BrowserRuntime.prototype.chatTurn = async (seenProfile, request, _signal, scope) => {
    calls.push({ profile: seenProfile, request, scope })
    return { text: "", toolCall, conversationId: "conv-local-fixture", cached: false }
  }
  const ctx = {
    integration: {
      transform: async (fn) => fn({ method: { update() {} } }),
      connection: { active: async (id) => id === "duckai" && connected
        ? { type: "oauth", metadata: { v1: { type: "oauth", access: profile, refresh: "browser:duckai" } } }
        : undefined }
    },
    provider: { transform: async (fn) => fn({ add() {} }) },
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
      model: "ui-model", messages: [{ role: "user", content: "hi" }],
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
    await cleanup()
  }
})

test("host chat headers scope conversations by session, provider and agent", async () => {
  const hooks = await plugins.DuckAIPlugin({})
  try {
    const output = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "duckai" }, sessionID: "session-one", agent: "planner" }, output)
    expect(output.headers["x-multiverse-conversation-id"]).toBe("session-one")
    expect(output.headers["x-multiverse-agent-scope"]).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(output)).not.toContain("planner")
    const unrelated = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "arena" }, sessionID: "session-two" }, unrelated)
    expect(unrelated.headers).toEqual({})
    // Fail closed: stale/spoofed scope headers never survive this provider's
    // hook, and an invalid agent never degrades into the shared namespace.
    const stale = { headers: { "x-multiverse-conversation-id": "spoofed", "x-multiverse-agent-scope": "spoofed" } }
    await hooks["chat.headers"]({ model: { providerID: "duckai" }, sessionID: "../invalid" }, stale)
    expect(stale.headers).toEqual({})
    const longAgent = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "duckai" }, sessionID: "session-one", agent: "a".repeat(257) }, longAgent)
    expect(longAgent.headers).toEqual({})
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
  const { readBridgeBody } = await import("../src/browser/request-body.mjs")
  let cancelled = false, pulls = 0, local = 0
  const stream = new ReadableStream({ pull(controller) {
    pulls++
    // Finite safety ceiling even if the reader's overflow guard regresses.
    if (pulls <= 16) controller.enqueue(new Uint8Array(128_000))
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
    Healthy: async () => ({ dispose() { healthyDisposed++ } })
  }
  const cleanup = await setup({ integration: { transform() { throw new Error("private-host-error") } } }, mod)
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
  const hooks = await plugins.DuckAIPlugin({})
  try {
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    for (const [headers, conversation_id] of [
      [{ "x-multiverse-conversation-id": "one", "x-opencode-session": "two" }, undefined],
      [{ "x-multiverse-conversation-id": "one" }, false],
      [{ "x-multiverse-conversation-id": "one" }, 0],
      [{ "x-multiverse-conversation-id": "one" }, ""]
    ]) {
      const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", headers, body: JSON.stringify({ model: "current", messages: [{ role: "user", content: "fixture question" }], conversation_id }) })
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe("BROWSER_INVALID_CONVERSATION")
    }
    expect(calls).toBe(0)
  } finally { BrowserRuntime.prototype.chatTurn = original; await hooks.dispose() }
})
