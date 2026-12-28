import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, readFile, writeFile, stat, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { BrowserHarness, readHarnessConnections, rememberConnection } from "../../src/browser/harness.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

const message = [{ role: "user", content: "fixture question" }]
// This file's subject is the isolated-profile harness: fixed
// profile routing, unconfigured-site login refusal, L4 claims,
// checkpoints and tool opt-ins. Pin a config dir that opts every
// site out of the existing-browser default (explicit
// existingBrowser: false) so fixtures are hermetic against the
// owner's real config; the default itself is covered by
// existing-browser-default.test.mjs. Env is restored after the file.
let isolatedConfigDir = null, previousConfigEnv = null
beforeAll(async () => {
  isolatedConfigDir = await mkdtemp(join(tmpdir(), "maxrouter-harness-isolated-"))
  previousConfigEnv = [process.env.MAXROUTER_CONFIG_DIR, process.env.MAXROUTER_CONFIG_DIR]
  process.env.MAXROUTER_CONFIG_DIR = isolatedConfigDir
  const sites = Object.fromEntries(
    ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
      .map((id) => [id, { existingBrowser: false }]))
  await writeFile(join(isolatedConfigDir, "browser.json"),
    JSON.stringify({ sites }), { mode: 0o600 })
})
afterAll(async () => {
  if (previousConfigEnv) {
    if (previousConfigEnv[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previousConfigEnv[0]
    if (previousConfigEnv[1] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previousConfigEnv[1]
  }
  if (isolatedConfigDir) await rm(isolatedConfigDir, { recursive: true, force: true })
})
test("connection references are site-scoped UUIDs, merged atomically without storing credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-connections-"))
  const file = join(root, "connections.json")
  try {
    expect(Object.keys(readHarnessConnections(file))).toEqual([])
    const a = newProfileId(), b = newProfileId()
    await rememberConnection("gemma", a, file)
    await rememberConnection("duckai", b, file)
    expect({ ...readHarnessConnections(file) }).toEqual({ gemma: a, duckai: b })
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")))).toEqual(["connections"])
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600)
    await expect(rememberConnection("gemma", "not-a-profile", file)).rejects.toThrow("BROWSER_CONNECTIONS_INVALID")
    expect(readHarnessConnections(file).gemma).toBe(a)
    await writeFile(file, JSON.stringify({ connections: { gemma: a }, cookies: "private-value" }))
    expect(() => readHarnessConnections(file)).toThrow("BROWSER_CONNECTIONS_INVALID")
    await expect(rememberConnection("duckai", b, file)).rejects.toThrow("BROWSER_CONNECTIONS_INVALID")
    expect(await readFile(file, "utf8")).toContain("private-value") // invalid existing data is not overwritten
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("unknown sites, non-UUID profiles and malformed connection files are refused", async () => {
  expect(() => new BrowserHarness({ connections: { openrouter: newProfileId() } })).toThrow("UNKNOWN_SITE")
  expect(() => new BrowserHarness({ connections: { gemma: "https://private.test/token" } })).toThrow("BROWSER_CONNECTIONS_INVALID")
  const root = await mkdtemp(join(tmpdir(), "multiverse-connections-invalid-"))
  const file = join(root, "connections.json")
  try {
    for (const text of ["broken", "[]", "null", "{}", "x".repeat(32_769)]) {
      await writeFile(file, text)
      expect(() => readHarnessConnections(file)).toThrow("BROWSER_CONNECTIONS_INVALID")
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("harness is lazy, routes fixed profiles and hashes stable agent scopes without adding a transport", async () => {
  const calls = [], created = [], disposed = []
  const profile = newProfileId()
  const harness = new BrowserHarness({ connections: { gemma: profile }, runtimeFactory: (site) => {
    created.push(site)
    return {
      models: async (p, signal) => { calls.push(["models", p, signal]); return new Map([["ui-real", { id: "ui-real", name: "Observed UI choice", value: "private-ui-value" }]]) },
      chatTurn: async (p, request, signal, scope) => { calls.push(["chat", p, request, signal, scope]); return { text: "fixture answer", conversationId: "conv-fixture", cached: false } },
      closeConversation: async (p, key, agent) => { calls.push(["close", p, key, agent]); return true },
      dispose: async () => { disposed.push(site) }
    }
  } })
  expect(created).toEqual([])
  expect(harness.listSites()).toHaveLength(8)
  expect(harness.listSites().every((site) => site.liveChatVerified === false)).toBe(true)
  const controller = new AbortController()
  const models = await harness.models({ site: "gemma" }, controller.signal)
  expect(models.models).toEqual([{ id: "ui-real", name: "Observed UI choice", tool_call: false, tested: UNTESTED, modelTestFlags: UNTESTED,
    identity: { site: "gemma", mode: null, modality: null, provider: null, kind: "named" } }])
  expect(JSON.stringify(models)).not.toContain("private-ui-value")
  const input = { site: "gemma", model: "ui-real", messages: message, conversationId: "agent-session", agent: "planner" }
  await harness.chat(input, controller.signal)
  await harness.chat({ ...input, agent: "reviewer" })
  expect(calls[1][4]).toEqual({ key: "agent-session", agent: digest("planner") })
  expect(calls[2][4].agent).not.toBe(calls[1][4].agent)
  expect(calls[1][1]).toBe(profile)
  expect(calls[1][3]).toBe(controller.signal)
  expect((await harness.closeConversation({ site: "gemma", conversationId: "conv-fixture", agent: "planner" })).closed).toBe(true)
  expect(calls.at(-1)).toEqual(["close", profile, "conv-fixture", digest("planner")])
  expect(created).toEqual(["gemma"])
  await harness.dispose()
  await harness.dispose()
  expect(disposed).toEqual(["gemma"])
  await expect(harness.models({ site: "gemma" })).rejects.toThrow("BROWSER_RUNTIME_CLOSED")
})

test("invalid agent identities, unconfigured sites, extra transport options and pre-abort never call a runtime", async () => {
  let created = 0
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => { created++; throw new Error("must-not-create") } })
  const input = { site: "gemma", model: "ui-real", messages: message, conversationId: "session", agent: "planner" }
  try {
    await expect(harness.models({ site: "duckai" })).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    for (const agent of [undefined, "", " ", "x".repeat(257)]) await expect(harness.chat({ ...input, agent })).rejects.toThrow("BROWSER_INVALID_CONVERSATION")
    await expect(harness.chat({ ...input, conversationId: "https://private.test/chat" })).rejects.toThrow("BROWSER_INVALID_CONVERSATION")
    await expect(harness.chat({ ...input, apiKey: "forbidden" })).rejects.toThrow("INVALID_MESSAGES")
    await expect(harness.models({ site: "gemma", endpoint: "forbidden" })).rejects.toThrow("INVALID_MESSAGES")
    const controller = new AbortController(); controller.abort()
    await expect(harness.chat(input, controller.signal)).rejects.toHaveProperty("name", "AbortError")
    expect(created).toBe(0)
  } finally { await harness.dispose() }
})

test("a missing saved profile is not silently recreated as a guest session", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-missing-profile-"))
  const previous = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    await expect(runtime.context(profile)).rejects.toThrow("BROWSER_PROFILE_UNAVAILABLE")
    await expect(stat(join(root, "gemma", profile))).rejects.toThrow()
  } finally {
    await runtime.dispose()
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("parallel agent calls are bounded before adding more work to profile queues", async () => {
  const { MAX_HARNESS_CALLS } = await import("../../src/browser/harness.mjs")
  let finish, calls = 0
  const gate = new Promise((resolve) => { finish = resolve })
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => ({
    chatTurn: async () => { calls++; await gate; return { text: "fixture", conversationId: "conv-fixture", cached: false } },
    dispose: async () => {}
  }) })
  const input = { site: "gemma", model: "ui-fixture", messages: message, conversationId: "bounded-session", agent: "planner" }
  const pending = Array.from({ length: MAX_HARNESS_CALLS }, () => harness.chat(input))
  try {
    await expect(harness.chat(input)).rejects.toThrow("BROWSER_SESSION_CAPACITY")
    expect(calls).toBe(MAX_HARNESS_CALLS)
    finish()
    await Promise.all(pending)
    expect((await harness.chat(input)).text).toBe("fixture")
  } finally { finish(); await Promise.allSettled(pending); await harness.dispose() }
})

test("a concurrent connection writer is rejected without overwriting another connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-connection-lock-"))
  const file = join(root, "connections.json")
  try {
    const profile = newProfileId()
    await rememberConnection("gemma", profile, file)
    await writeFile(`${file}.lock`, "fixture")
    await expect(rememberConnection("duckai", newProfileId(), file)).rejects.toThrow("BROWSER_CONNECTIONS_BUSY")
    expect({ ...readHarnessConnections(file) }).toEqual({ gemma: profile })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("all eight harness site identities route only to their configured profile", async () => {
  const sites = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
  const connections = Object.fromEntries(sites.map((site) => [site, newProfileId()]))
  const seen = []
  const harness = new BrowserHarness({ connections, runtimeFactory: (site) => ({ models: async (profile) => { seen.push([site, profile]); return new Map() }, dispose: async () => {} }) })
  try {
    // Mapped sites route to exactly their configured profile
    // (DeepSeek via its structural driver; signed-out listing still
    // fails closed inside the runtime; Arena candidate routes for
    // structural discovery only and advertises zero models until
    // locators validate); the four unmapped sites refuse before any
    // runtime is created.
    for (const site of sites) {
      if (["duckai", "gemma", "arena", "deepseek"].includes(site)) {
        const models = await harness.models({ site })
        if (site === "arena") expect(models.models ?? models).toEqual([])
      } else await expect(harness.models({ site }))
        .rejects.toThrow("BROWSER_MAPPING_REQUIRED")
    }
    expect(seen).toEqual(["duckai", "gemma", "arena", "deepseek"].map((site) => [site, connections[site]]))
    expect(new Set(seen.map(([, profile]) => profile)).size).toBe(4)
  } finally { await harness.dispose() }
})

test("simultaneous harness shutdown callers await the same cleanup instead of returning early", async () => {
  let release, calls = 0, complete = false
  const gate = new Promise((resolve) => { release = resolve })
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => ({
    models: async () => new Map(), dispose: async () => { calls++; await gate; complete = true }
  }) })
  await harness.models({ site: "gemma" })
  const first = harness.dispose()
  const second = harness.dispose()
  expect(first).toBe(second)
  expect(complete).toBe(false)
  release()
  await second
  expect(complete).toBe(true)
  expect(calls).toBe(1)
})

test("harness forwards tools and tool choice, isolates agents, and recovers after mid-loop cancellation", async () => {
  const seen = []
  let mode = "call"
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => ({
    chatTurn: async (profile, request, signal, scope) => {
      seen.push({ request, scope })
      if (mode === "hang") await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }))
      return { text: "fixture", conversationId: "conv-fixture", cached: false,
        toolCall: { id: "call_fixture", type: "function", function: { name: "read_file", arguments: "{}" } } }
    },
    dispose: async () => {}
  }) })
  const tools = [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }]
  try {
    const input = { site: "gemma", model: "ui-real", messages: message, conversationId: "shared-session", agent: "planner", tools, toolChoice: "required", parallelToolCalls: true }
    const result = await harness.chat(input)
    expect(result.toolCall.function.name).toBe("read_file")
    expect(seen[0].request.tools).toEqual(tools)
    expect(seen[0].request.tool_choice).toBe("required")
    expect(seen[0].request.parallel_tool_calls).toBe(true)
    // Same conversation key, different agent: a different scope namespace,
    // so one agent's pending tool call can never be answered by another.
    await harness.chat({ ...input, agent: "reviewer" })
    expect(seen[1].scope.key).toBe(seen[0].scope.key)
    expect(seen[1].scope.agent).not.toBe(seen[0].scope.agent)
    // Cancellation mid-loop rejects, frees the pending slot, and the next
    // call still works (no wedged harness).
    mode = "hang"
    const controller = new AbortController()
    const pending = harness.chat(input, controller.signal)
    controller.abort()
    await expect(pending).rejects.toHaveProperty("name", "AbortError")
    mode = "call"
    expect((await harness.chat(input)).toolCall.id).toBe("call_fixture")
  } finally { await harness.dispose() }
})

// --- WAVE2-6: model-tests protocol, capability honesty, status surface ---

const UNTESTED = {
  level: -1, listed: false, selectable: false, answers: false,
  continues: false, toolMarker: false, codingLoop: false,
  toolCallClaim: false, codingAgentClaim: false,
  repairAssisted: false, expiresAt: null
}
const emptyCheckpointStore = { list: async () => [], load: async () => { throw new Error("BROWSER_CHECKPOINT_NOT_FOUND") } }

test("capability flags are structured and honest: tested baseline, text-marker-sequential bridge, never native", async () => {
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, checkpointStore: emptyCheckpointStore, runtimeFactory: () => ({
    // A runtime must not be able to invent native tools or tested tiers.
    models: async () => new Map([["ui-real", { id: "ui-real", name: "Observed", nativeTools: true,
      tested: { level: 5, codingLoop: true }, capabilities: { nativeTools: true } }]]),
    chatTurn: async () => ({ text: "fixture", conversationId: "conv-fixture", cached: false,
      toolBridge: { type: "native", native: true }, capabilities: { nativeTools: true, nativeStreaming: true } }),
    dispose: async () => {}
  }) })
  try {
    const site = harness.listSites().find((entry) => entry.id === "gemma")
    expect(site.capabilities).toMatchObject({ textOnly: true, nativeTools: false, nativeStreaming: false, tested: UNTESTED })
    expect(site.capabilities.toolBridge).toMatchObject({
      type: "text-marker-sequential", kind: "text-marker", mode: "sequential",
      native: false, parallel: false, maxCallsPerTurn: 1, hostExecutes: true
    })
    expect(site.lastDiscoveryError).toBeNull()
    const listed = await harness.models({ site: "gemma" })
    expect(listed.lastDiscoveryError).toBeNull()
    expect(listed.capabilities.nativeTools).toBe(false)
    expect(listed.capabilities.tested).toEqual(UNTESTED)
    expect(listed.models).toEqual([{ id: "ui-real", name: "Observed", tool_call: false, tested: UNTESTED, modelTestFlags: UNTESTED }])
    const chat = await harness.chat({ site: "gemma", model: "ui-real", messages: message, conversationId: "s1", agent: "planner" })
    expect(chat.capabilities).toMatchObject({ nativeTools: false, nativeStreaming: false, tested: UNTESTED })
    expect(chat.toolBridge.type).toBe("text-marker-sequential")
    expect(chat.toolBridge.native).toBe(false)
  } finally { await harness.dispose() }
})

test("discovery failures surface a sanitized lastDiscoveryError and success clears it", async () => {
  let fail = true
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, checkpointStore: emptyCheckpointStore, runtimeFactory: () => ({
    models: async () => {
      if (fail) throw new Error("BROWSER_CATALOGUE_UNAVAILABLE: https://private.test/?token=secret fixture-prompt")
      return new Map([["ui-real", { id: "ui-real", name: "Observed" }]])
    },
    dispose: async () => {}
  }) })
  try {
    await expect(harness.models({ site: "gemma" })).rejects.toThrow("BROWSER_CATALOGUE_UNAVAILABLE")
    const recorded = harness.listSites().find((entry) => entry.id === "gemma").lastDiscoveryError
    expect(recorded).toMatchObject({ code: "BROWSER_CATALOGUE_UNAVAILABLE", site: "gemma", operation: "models", automaticRetry: false })
    expect(typeof recorded.at).toBe("number")
    expect(JSON.stringify(recorded)).not.toContain("secret")
    expect(JSON.stringify(recorded)).not.toContain("private.test")
    expect(harness.lastDiscoveryError("gemma")).toEqual(recorded)
    expect(harness.lastDiscoveryError("duckai")).toBeNull()
    const status = await harness.status({ site: "gemma" })
    expect(status.lastDiscoveryError).toEqual(recorded)
    expect(status.checkpoint).toBeNull()
    expect(status.stall).toBeNull()
    fail = false
    const listed = await harness.models({ site: "gemma" })
    expect(listed.lastDiscoveryError).toBeNull()
    expect(harness.listSites().find((entry) => entry.id === "gemma").lastDiscoveryError).toBeNull()
  } finally { await harness.dispose() }
})

test("a runtime-reported lastDiscoveryError is sanitized, never passed through raw", async () => {
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => ({
    lastDiscoveryError: { code: "BROWSER_RATE_LIMITED", site: "gemma", at: 123, automaticRetry: true, detail: "secret-detail" },
    chatTurn: async () => ({ text: "fixture", conversationId: "conv-fixture", cached: false }),
    dispose: async () => {}
  }) })
  try {
    expect(harness.listSites().find((entry) => entry.id === "gemma").lastDiscoveryError).toBeNull()
    await harness.chat({ site: "gemma", model: "ui-real", messages: message, conversationId: "s1", agent: "planner" })
    const recorded = harness.listSites().find((entry) => entry.id === "gemma").lastDiscoveryError
    expect(recorded).toEqual({ code: "BROWSER_RATE_LIMITED", site: "gemma", operation: "models", at: 123, automaticRetry: false })
    expect(JSON.stringify(recorded)).not.toContain("secret-detail")
  } finally { await harness.dispose() }
})

test("modelTest without a probe fails closed as blocked, dispatches nothing and claims nothing", async () => {
  let created = 0
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, runtimeFactory: () => {
    created++
    return { models: async () => new Map(), chatTurn: async () => { throw new Error("must-not-dispatch") }, dispose: async () => {} }
  } })
  try {
    const result = await harness.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 2 })
    expect(result.status).toBe("blocked")
    expect(result.code).toBe("MODEL_TEST_PROBE_UNAVAILABLE")
    expect(result.dispatched).toBe(false)
    expect(result.results).toEqual([])
    expect(result.missingProbeMethods).toEqual(["listModels", "selectModel", "sendTurn"])
    expect(result.tested).toEqual(UNTESTED)
    expect(result.capabilities.tested).toEqual(UNTESTED)
    expect(result.key).toEqual({ site: "gemma", mode: "Chat", modality: "Text", provider: null, model: "ui-real", auth: "guest" })
    expect(harness.exportModelTestClaims()).toEqual([])
    expect(created).toBe(1)
  } finally { await harness.dispose() }
})

test("modelTest validates the exact identity key and tier options before touching a runtime", async () => {
  let created = 0
  const harness = new BrowserHarness({ connections: { gemma: newProfileId(), arena: newProfileId(), g4f: newProfileId() },
    runtimeFactory: () => { created++; throw new Error("must-not-create") } })
  try {
    await expect(harness.modelTest({ site: "arena", model: "m", auth: "guest" })).rejects.toThrow("MODEL_TEST_KEY_INVALID")
    // Fail-closed sites headline unsupported-by-design even when the
    // claim identity is malformed; it never masks as a key error.
    await expect(harness.modelTest({ site: "g4f", model: "m", auth: "guest" })).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
    await expect(harness.modelTest({ site: "g4f", model: "m", auth: "guest" })).rejects.toThrow("g4f-unsupported-discovery")
    await expect(harness.modelTest({ site: "gemma", model: "m" })).rejects.toThrow("MODEL_TEST_KEY_INVALID")
    await expect(harness.modelTest({ site: "gemma", model: "m", auth: "guest", upTo: 6 })).rejects.toThrow("MODEL_TEST_OPTION_INVALID")
    await expect(harness.modelTest({ site: "gemma", model: "m", auth: "guest", upTo: 1, level: 1 })).rejects.toThrow("MODEL_TEST_OPTION_INVALID")
    await expect(harness.modelTest({ site: "gemma", model: "m", auth: "guest", endpoint: "forbidden" })).rejects.toThrow("INVALID_MESSAGES")
    await expect(harness.models({ site: "gemma", mode: "Chat" })).rejects.toThrow("MODEL_TEST_KEY_INVALID")
    expect(created).toBe(0)
  } finally { await harness.dispose() }
})

function perfectProbe(calls) {
  let answers = 0, remembered = null
  const nonceIn = (text) => text.match(/MR-[A-Z2-7]{8}/)?.[0]
  const reverse = (text) => [...text].reverse().join("")
  const turn = (answerText) => ({
    answerText, dispatchCount: 1, cached: false,
    answerCountBefore: answers, answerCountAfter: ++answers,
    completionStable: true, challenge: false, errorCode: null,
    conversationId: "conv-double-1", onlyNewTurnSent: true
  })
  return {
    async listModels(key) {
      calls.push("listModels")
      return { models: [{ model: key.model, selectable: true, locked: false }],
        completenessProof: true, checkedModel: key.model, checkedUnchanged: true, dispatchCount: 0 }
    },
    async selectModel(key) {
      calls.push("selectModel")
      return { selectedModel: key.model, identityProof: "checked-state",
        reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }
    },
    async sendTurn(request) {
      calls.push(`sendTurn:${request.tier}`)
      const nonce = nonceIn(request.prompt)
      if (request.tier === 4) return turn(["[[MAXROUTER_TOOL_CALL]]",
        JSON.stringify({ name: "maxrouter_model_test_echo", arguments: { code: nonce } }),
        "[[/MAXROUTER_TOOL_CALL]]"].join("\n"))
      if (request.tier === 3 && /again/.test(request.prompt)) return turn(remembered)
      if (request.tier === 3) remembered = nonce
      return turn(reverse(nonce))
    },
    async sendToolResult(request) {
      calls.push("sendToolResult")
      return turn(reverse(request.result.code))
    }
  }
}

test("modelTest runs the tiered protocol through an injected probe and tested flags stay identity-exact", async () => {
  const calls = []
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() }, checkpointStore: emptyCheckpointStore,
    modelTestProbeFactory: async () => perfectProbe(calls),
    runtimeFactory: () => ({
      models: async () => new Map([["ui-real", { id: "ui-real", name: "Observed" }]]),
      dispose: async () => {}
    }) })
  try {
    // Default run is dispatch-free: L0 Listed + L1 Selectable only.
    const listedOnly = await harness.modelTest({ site: "gemma", model: "ui-real", auth: "guest" })
    expect(listedOnly.status).toBe("pass")
    expect(listedOnly.results.map((entry) => [entry.level, entry.tierId, entry.status]))
      .toEqual([[0, "listed", "pass"], [1, "selectable", "pass"]])
    expect(listedOnly.dispatched).toBe(false)
    expect(listedOnly.tested).toMatchObject({ level: 1, listed: true, selectable: true, answers: false, toolCallClaim: false })
    // Explicit opt-in dispatches nonce turns up to L4 Tool marker.
    const full = await harness.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 4 })
    expect(full.status).toBe("pass")
    expect(full.code).toBeNull()
    expect(full.dispatched).toBe(true)
    expect(full.results.map((entry) => entry.level)).toEqual([0, 1, 2, 3, 4])
    expect(full.tested).toMatchObject({ level: 4, answers: true, continues: true, toolMarker: true,
      codingLoop: false, toolCallClaim: true, codingAgentClaim: false })
    expect(full.claim).toMatchObject({ level: 4, tierId: "tool-marker", nextTier: "coding-loop" })
    expect(JSON.stringify(full)).not.toMatch(/MR-[A-Z2-7]{8}/)
    expect(calls).toContain("sendToolResult")
    // Exact identity sees the claim; no-auth and wrong-auth listings do not.
    const exact = await harness.models({ site: "gemma", auth: "guest" })
    expect(exact.models[0].tested.level).toBe(4)
    expect((await harness.models({ site: "gemma" })).models[0].tested).toEqual(UNTESTED)
    expect((await harness.models({ site: "gemma", auth: "signed-in" })).models[0].tested).toEqual(UNTESTED)
    const status = await harness.status({ site: "gemma", model: "ui-real", auth: "guest" })
    expect(status.tested.level).toBe(4)
    expect((await harness.status({ site: "gemma" })).tested).toEqual(UNTESTED)
    expect(harness.exportModelTestClaims()).toHaveLength(1)
  } finally { await harness.dispose() }
})

test("modelTest single-tier runs cannot skip and never touch the probe when gated", async () => {
  let probeBuilt = 0
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() },
    modelTestProbeFactory: async () => { probeBuilt++; return perfectProbe([]) },
    runtimeFactory: () => ({ dispose: async () => {} }) })
  try {
    const skipped = await harness.modelTest({ site: "gemma", model: "ui-real", auth: "guest", level: 2 })
    expect(skipped.status).toBe("blocked")
    expect(skipped.code).toBe("MODEL_TEST_TIER_SKIP_FORBIDDEN")
    expect(skipped.dispatched).toBe(false)
    expect(skipped.tested).toEqual(UNTESTED)
    expect(probeBuilt).toBe(0)
  } finally { await harness.dispose() }
})

test("status surfaces checkpoint and stall state sanitized, identity-exact, without creating a runtime", async () => {
  const profile = newProfileId()
  const checkpointId = "123e4567-e89b-42d3-a456-426614174000"
  const agentHash = digest("planner")
  const checkpoint = {
    checkpointId, siteId: "gemma", modelId: "ui-real", phase: "paused-challenge",
    sequence: 7, createdAt: 1000, updatedAt: 2000, expiresAt: 9_999_999_999_999,
    profileHash: digest(`profile\0gemma\0${profile}`),
    conversationKeyHash: digest(`conversation\0${agentHash}\0session-1`),
    agentHash: digest(`agent\0${agentHash}`),
    history: { messageCount: 5, answerCount: 2, messageHashes: ["a".repeat(64)], answerHashes: [] },
    pendingToolCall: { idHash: "b".repeat(64), name: "read_file", argumentsHash: "c".repeat(64) },
    plan: { items: [{ id: "step-1", status: "blocked", labelHash: "d".repeat(64) }] },
    workspace: { headHash: "e".repeat(40), branch: "main", dirtyCount: 1, diffHash: "f".repeat(64), guidance: "none" },
    stall: { kind: "challenge", atPhase: "during-generation", dispatchState: "uncertain", since: 1900, deadline: 301900 },
    parentCheckpointId: null, switchInfo: null, lastErrorCode: "BROWSER_CAPTCHA_REQUIRED",
    integrity: "0".repeat(64)
  }
  const store = {
    list: async () => [
      { checkpointId, corrupt: false, phase: "paused-challenge", modelId: "ui-real", sequence: 7, updatedAt: 2000, expiresAt: checkpoint.expiresAt, expired: false, parentCheckpointId: null },
      { checkpointId: null, corrupt: true, phase: null },
      { checkpointId: "123e4567-e89b-42d3-a456-426614174001", corrupt: false, phase: "completed", modelId: "ui-real", sequence: 3, updatedAt: 500, expiresAt: 600, expired: true, parentCheckpointId: null }
    ],
    load: async (site, id) => {
      if (id !== checkpointId) throw new Error("BROWSER_CHECKPOINT_NOT_FOUND")
      return checkpoint
    }
  }
  let created = 0
  const harness = new BrowserHarness({ connections: { gemma: profile }, checkpointStore: store,
    runtimeFactory: () => { created++; throw new Error("must-not-create") } })
  try {
    const exact = await harness.status({ site: "gemma", conversationId: "session-1", agent: "planner" })
    expect(created).toBe(0)
    expect(exact.attributed).toBe(true)
    expect(exact.checkpoint).toMatchObject({
      checkpointId, site: "gemma", modelId: "ui-real", phase: "paused-challenge",
      sequence: 7, resumable: true, expired: false, lastErrorCode: "BROWSER_CAPTCHA_REQUIRED",
      pendingToolCall: { name: "read_file" }, history: { messageCount: 5, answerCount: 2 }
    })
    expect(exact.stall).toMatchObject({
      kind: "challenge", atPhase: "during-generation", dispatchState: "uncertain",
      since: 1900, deadline: 301900, challengeWaiting: true, paused: true,
      resumable: true, checkpointId, phase: "paused-challenge"
    })
    expect(exact.checkpoints).toEqual({ total: 3, corrupt: 1, expired: 1, byPhase: { "paused-challenge": 1, completed: 1 } })
    const serialized = JSON.stringify(exact)
    for (const leaked of ["a".repeat(64), "b".repeat(64), "profileHash", "conversationKeyHash", "agentHash", "labelHash", "integrity"])
      expect(serialized).not.toContain(leaked)
    const wrongAgent = await harness.status({ site: "gemma", conversationId: "session-1", agent: "reviewer" })
    expect(wrongAgent.checkpoint).toBeNull()
    expect(wrongAgent.stall).toBeNull()
    const aggregate = await harness.status({ site: "gemma" })
    expect(aggregate.attributed).toBe(false)
    // Unattributed status is aggregates only: no checkpoint/stall
    // detail from another agent namespace leaks to the caller.
    expect(aggregate.checkpoint).toBeNull()
    expect(aggregate.stall).toBeNull()
    expect(aggregate.checkpoints).toEqual({ total: 3, corrupt: 1, expired: 1, byPhase: { "paused-challenge": 1, completed: 1 } })
    expect(JSON.stringify(aggregate)).not.toContain(checkpointId)
    expect(JSON.stringify(aggregate)).not.toContain("read_file")
    await expect(harness.status({ site: "gemma", conversationId: "session-1" })).rejects.toThrow("BROWSER_INVALID_CONVERSATION")
    await expect(harness.status({ site: "duckai" })).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  } finally { await harness.dispose() }
})

test("model-test claims survive export/seed, concurrent runs are refused, probe factory failure is blocked", async () => {
  const first = new BrowserHarness({ connections: { gemma: newProfileId() },
    modelTestProbeFactory: async () => perfectProbe([]),
    runtimeFactory: () => ({ dispose: async () => {} }) })
  try {
    await first.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 1 })
    const seeded = new BrowserHarness({ connections: { gemma: newProfileId() },
      modelTestClaims: first.exportModelTestClaims(),
      runtimeFactory: () => ({
        models: async () => new Map([["ui-real", { id: "ui-real", name: "Observed" }]]),
        dispose: async () => {}
      }) })
    try {
      expect((await seeded.models({ site: "gemma", auth: "guest" })).models[0].tested.level).toBe(1)
    } finally { await seeded.dispose() }
  } finally { await first.dispose() }

  let releaseProbe
  const gate = new Promise((resolve) => { releaseProbe = resolve })
  const slow = new BrowserHarness({ connections: { gemma: newProfileId() },
    modelTestProbeFactory: async () => { await gate; return perfectProbe([]) },
    runtimeFactory: () => ({ dispose: async () => {} }) })
  try {
    const pending = slow.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 1 })
    await expect(slow.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 1 }))
      .rejects.toThrow("MODEL_TEST_IN_PROGRESS")
    releaseProbe()
    expect((await pending).status).toBe("pass")
  } finally { releaseProbe(); await slow.dispose() }

  const failing = new BrowserHarness({ connections: { gemma: newProfileId() },
    modelTestProbeFactory: async () => { throw new Error("BROWSER_LOGIN_REQUIRED: https://private.test/?token=secret") },
    runtimeFactory: () => ({ dispose: async () => {} }) })
  try {
    const result = await failing.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 1 })
    expect(result).toMatchObject({ status: "blocked", code: "MODEL_TEST_PROBE_UNAVAILABLE",
      causeCode: "BROWSER_LOGIN_REQUIRED", dispatched: false, tested: UNTESTED })
    expect(JSON.stringify(result)).not.toContain("secret")
    expect(failing.exportModelTestClaims()).toEqual([])
  } finally { await failing.dispose() }
})

test("harness models forwards only the live exact-identity owner opt-in from config", async () => {
  const previous = [process.env.MAXROUTER_CONFIG_DIR, process.env.MAXROUTER_CONFIG_DIR]
  const root = await mkdtemp(join(tmpdir(), "maxrouter-harness-opt-in-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  const now = Date.now()
  const optedId = `ui2-${"a".repeat(32)}`
  const failedId = `ui2-${"b".repeat(32)}`
  const optInFor = (modelId) => ({ modelId, acknowledged: "enable tools (untested)",
    issuedAt: now - 1_000, expiresAt: now + 3_600_000 })
  const failedFlags = { level: 3, listed: true, selectable: true, answers: true,
    continues: true, toolMarker: false, codingLoop: false, toolCallClaim: false,
    codingAgentClaim: false, repairAssisted: false, expiresAt: now + 3_600_000, failed: true }
  const harness = new BrowserHarness({
    connections: { duckai: newProfileId() }, now: () => now,
    runtimeFactory: () => ({
      models: async () => new Map([
        [optedId, { id: optedId, name: "Opted" }],
        [failedId, { id: failedId, name: "Failed", modelTestFlags: failedFlags }],
        // A row-supplied opt-in is never forwarded: only config counts.
        [`ui2-${"c".repeat(32)}`, { id: `ui2-${"c".repeat(32)}`, name: "Row forged",
          toolOptIn: optInFor(`ui2-${"c".repeat(32)}`) }]
      ]),
      dispose: async () => {}
    })
  })
  try {
    await writeFile(join(root, "browser.json"), JSON.stringify({
      sites: { duckai: { existingBrowser: false, toolOptIns: [optInFor(optedId), optInFor(failedId)] } }
    }))
    const listed = await harness.models({ site: "duckai" })
    expect(listed.models[0].toolOptIn).toEqual(optInFor(optedId))
    // Marker failure outranks the opt-in; row-forged opt-ins are dropped.
    expect(listed.models[1].toolOptIn).toBeUndefined()
    expect(listed.models[2].toolOptIn).toBeUndefined()
    expect(listed.models[0].tested.level).toBe(-1)
  } finally {
    await harness.dispose()
    ;[process.env.MAXROUTER_CONFIG_DIR, process.env.MAXROUTER_CONFIG_DIR] = previous
    if (previous[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    if (previous[1] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    await rm(root, { recursive: true, force: true })
  }
})

test("H75-7 harness face strips guard repair prompt, hash and free text", async () => {
  const rawDecision = { action: "allow", kind: "tool-call",
    reason: null, code: null, toolName: "read_file",
    repairPrompt: "secret repair prompt", callHash: "deadbeef",
    notes: ["free text"],
    escalations: [{ code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
      keyword: "$ref", path: "$.mode", message: "free text" }] }
  let mode = "result"
  const harness = new BrowserHarness({
    connections: { gemma: newProfileId() },
    runtimeFactory: () => ({
      chatTurn: async () => {
        if (mode === "result") return { text: "ok",
          guardDecision: rawDecision,
          guardEscalations: rawDecision.escalations }
        const error = new Error("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
        error.guardDecision = { ...rawDecision, action: "stop",
          code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED" }
        error.guardEscalations = rawDecision.escalations
        throw error
      },
      dispose: async () => {}
    })
  })
  const input = { site: "gemma", model: "ui-real", messages: message,
    conversationId: "guard-session", agent: "planner" }
  try {
    const result = await harness.chat(input)
    expect(result.guardDecision.action).toBe("allow")
    expect(result.guardDecision.repairPrompt).toBeUndefined()
    expect(result.guardDecision.callHash).toBeUndefined()
    expect(result.guardDecision.notes).toBeUndefined()
    expect(result.guardEscalations).toEqual([
      { code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
        keyword: "$ref", path: "$.mode" }])
    expect(JSON.stringify(result)).not.toContain("secret repair prompt")
    mode = "error"
    const error = await harness.chat(input).catch((caught) => caught)
    expect(error.guardDecision.action).toBe("stop")
    expect(error.guardDecision.repairPrompt).toBeUndefined()
    expect(error.guardDecision.callHash).toBeUndefined()
    expect(error.guardEscalations[0].message).toBeUndefined()
  } finally { await harness.dispose() }
})
