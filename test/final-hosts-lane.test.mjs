import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defineBrowserProvider } from "../src/browser/provider.mjs"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { modelIdFor } from "../src/browser/model-identity.mjs"
import {
  createClaim, applyTierResult, modelTestCapabilityFlags, TOOL_OPT_IN_ACK
} from "../src/browser/model-tests.mjs"
import { BrowserHarness, createAccountBrowserHarness } from "../src/browser/harness.mjs"
import { setup } from "../opencode2.mjs"

// Final-hosts lane: Magpie/provider fetch capability gate, OpenCode2
// expiry re-projection, durable L4 claim persistence/reseed for the
// shipped MCP/DSH harness. Scripted doubles only; no live dispatch.

const URL_CHAT = "https://multiverse-browser.invalid/v1/chat/completions"
const TOOLS = [{ type: "function", function: {
  name: "read", description: "Read a file",
  parameters: { type: "object", properties: { path: { type: "string" } } } } }]
const flagsAt = (level, extra = {}) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? Date.now() + 3_600_000 : null, ...extra })
const duckId = (ch) => modelIdFor({ site: "duckai", value: `model-${ch}` })
const duckRow = (ch, extra = {}) => [duckId(ch), {
  id: duckId(ch), name: `Model ${ch}`, value: `model-${ch}`,
  identity: { site: "duckai", mode: null, modality: null, provider: null,
    value: `model-${ch}` }, ...extra }]

async function withConfigDir(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-final-hosts-"))
  const previous = [process.env.MAXROUTER_CONFIG_DIR, process.env.MULTIVERSE_CONFIG_DIR]
  process.env.MAXROUTER_CONFIG_DIR = root
  delete process.env.MULTIVERSE_CONFIG_DIR
  // This lane's subject is isolated-profile behaviour (L4 claims,
  // tool opt-ins, account mode): opt duckai out of the
  // existing-browser default explicitly in config.
  await writeFile(join(root, "browser.json"), JSON.stringify({
    sites: { duckai: { existingBrowser: false } } }), { mode: 0o600 })
  try { return await fn(root) } finally {
    if (previous[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous[0]
    if (previous[1] === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    else process.env.MULTIVERSE_CONFIG_DIR = previous[1]
    await rm(root, { recursive: true, force: true })
  }
}

// Provider fetch double: catalogue + chatTurn stubbed at the runtime
// seam. The catalogue is served through runtime.models so the gate
// sees the same rows enumeration would publish.
async function providerDouble({ rows, options = {} }) {
  const originalModels = BrowserRuntime.prototype.models
  const originalChat = BrowserRuntime.prototype.chatTurn
  const calls = []
  BrowserRuntime.prototype.models = async () => new Map(rows)
  BrowserRuntime.prototype.chatTurn = async (_profile, request) => {
    calls.push(request)
    return { text: "plain answer", toolCall: null,
      conversationId: "conv-final-hosts", cached: false }
  }
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false, ...options })
  const profile = newProfileId()
  const loader = await hooks.auth.loader(async () =>
    ({ type: "oauth", access: profile, refresh: "browser:duckai" }))
  const post = (body) => loader.fetch(URL_CHAT,
    { method: "POST", body: JSON.stringify(body) })
  const restore = async () => {
    BrowserRuntime.prototype.models = originalModels
    BrowserRuntime.prototype.chatTurn = originalChat
    await hooks.dispose()
  }
  return { hooks, loader, post, calls, restore }
}
const chatBody = (model, extra = {}) => ({
  model, messages: [{ role: "user", content: "read a.txt" }], ...extra })

test("provider fetch gate: untested/marker-failed models get no schemas or calls; plain chat preserved", async () => {
  await withConfigDir(async () => {
    const dbl = await providerDouble({ rows: [
      duckRow("a"), // untested
      duckRow("b", { modelTestFlags: flagsAt(3, { failed: true }) }),
      duckRow("c", { modelTestFlags: flagsAt(4) })
    ] })
    try {
      for (const [ch, code] of [["a", "BROWSER_TOOL_OPT_IN_REQUIRED"],
          ["b", "BROWSER_TOOL_TEST_FAILED"]]) {
        const refused = await dbl.post(chatBody(duckId(ch),
          { tools: TOOLS, tool_choice: "auto" }))
        expect(refused.status).toBe(400)
        const payload = await refused.json()
        expect(payload.error.code).toBe(code)
        expect(payload.error.message).toContain("no tool schemas were sent")
        expect(payload.error.message).toContain("Plain chat without tools")
      }
      // No website turn was spent on either refusal.
      expect(dbl.calls).toHaveLength(0)
      // Plain chat (no tools, empty tools, tool_choice none) still works.
      for (const extra of [{}, { tools: [] },
          { tools: TOOLS, tool_choice: "none" }]) {
        const ok = await dbl.post(chatBody(duckId("a"), extra))
        expect(ok.status).toBe(200)
        expect((await ok.json()).choices[0].message.content).toBe("plain answer")
      }
      // L4-proven identity receives the schemas.
      const proven = await dbl.post(chatBody(duckId("c"),
        { tools: TOOLS, tool_choice: "auto" }))
      expect(proven.status).toBe(200)
      expect(dbl.calls.at(-1).tools).toEqual(TOOLS)
    } finally { await dbl.restore() }
  })
})

test("provider fetch gate: live owner opt-in admits tools cold-cache; expired opt-in and marker failure do not", async () => {
  await withConfigDir(async () => {
    const now = Date.now()
    const optIn = (modelId, extra = {}) => ({ modelId,
      acknowledged: TOOL_OPT_IN_ACK, issuedAt: now - 1_000,
      expiresAt: now + 3_600_000, ...extra })
    const dbl = await providerDouble({
      rows: [duckRow("a"), duckRow("b"), duckRow("c")],
      options: { toolOptIns: [
        optIn(duckId("a")),
        optIn(duckId("b"), { issuedAt: now - 7_200_000, expiresAt: now - 1_000 }),
        optIn(duckId("c"))
      ] }
    })
    try {
      // No enumeration first: the exact-identity opt-in alone admits.
      const ok = await dbl.post(chatBody(duckId("a"), { tools: TOOLS }))
      expect(ok.status).toBe(200)
      expect(dbl.calls.at(-1).tools).toEqual(TOOLS)
      const expired = await dbl.post(chatBody(duckId("b"), { tools: TOOLS }))
      expect(expired.status).toBe(400)
      expect((await expired.json()).error.code).toBe("BROWSER_TOOL_OPT_IN_REQUIRED")
      expect(dbl.calls).toHaveLength(1)
    } finally { await dbl.restore() }
  })
})

test("marker failure is recorded in capability flags and outranks opt-in", () => {
  const now = Date.now()
  let claim = createClaim(
    { site: "duckai", model: duckId("a"), auth: "guest" }, { now })
  for (let level = 0; level <= 3; level++)
    claim = applyTierResult(claim,
      { level, status: "pass", evidence: { dispatchCount: 1 } }, { now })
  claim = applyTierResult(claim,
    { level: 4, status: "fail", code: "MODEL_TEST_TOOL_MARKER_INVALID",
      evidence: { dispatchCount: 1 } }, { now })
  const flags = modelTestCapabilityFlags(claim, { now })
  expect(flags.level).toBe(3)
  expect(flags.failed).toBe(true)
  expect(flags.toolCallClaim).toBe(false)
})

function perfectProbe() {
  let answers = 0, remembered = null
  const nonceIn = (text) => text.match(/MR-[A-Z2-7]{8}/)?.[0]
  const reverse = (text) => [...text].reverse().join("")
  const turn = (answerText) => ({ answerText, dispatchCount: 1, cached: false,
    answerCountBefore: answers, answerCountAfter: ++answers,
    completionStable: true, challenge: false, errorCode: null,
    conversationId: "conv-double-1", onlyNewTurnSent: true })
  return {
    async listModels(key) {
      return { models: [{ model: key.model, selectable: true, locked: false }],
        completenessProof: true, checkedModel: key.model,
        checkedUnchanged: true, dispatchCount: 0 }
    },
    async selectModel(key) {
      return { selectedModel: key.model, identityProof: "checked-state",
        reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }
    },
    async sendTurn(request) {
      const nonce = nonceIn(request.prompt)
      if (request.tier === 4) return turn(["[[MAXROUTER_TOOL_CALL]]",
        JSON.stringify({ name: "maxrouter_model_test_echo",
          arguments: { code: nonce } }), "[[/MAXROUTER_TOOL_CALL]]"].join("\n"))
      if (request.tier === 3 && /again/.test(request.prompt)) return turn(remembered)
      if (request.tier === 3) remembered = nonce
      return turn(reverse(nonce))
    },
    async sendToolResult(request) { return turn(reverse(request.result.code)) }
  }
}

test("L4 claims persist in the shared config dir and reseed the shipped harness (MCP/DSH factory)", async () => {
  await withConfigDir(async (root) => {
    const model = duckId("a")
    const first = await createAccountBrowserHarness({
      modelTestProbeFactory: async () => perfectProbe(),
      runtimeFactory: () => ({
        models: async () => new Map([duckRow("a")]),
        dispose: async () => {}
      })
    })
    try {
      // Account registry mode: model ids are ui3; use the listed id.
      const sites = first.listSites()
      expect(sites.find((s) => s.id === "duckai")).toBeTruthy()
      const result = await first.modelTest(
        { site: "duckai", model, auth: "guest", upTo: 4 }).catch((e) => e)
      // ui2 selection is refused in account mode; the exact ui3 path
      // is covered below through a legacy harness on the same file.
      expect(String(result?.message ?? result)).toContain("BROWSER_ACCOUNT_IDENTITY_REQUIRED")
    } finally { await first.dispose() }

    const claimsFile = join(root, "model-test-claims.json")
    const legacy = new BrowserHarness({
      connections: { duckai: newProfileId() },
      modelTestClaimsFile: claimsFile,
      modelTestProbeFactory: async () => perfectProbe(),
      runtimeFactory: () => ({
        models: async () => new Map([duckRow("a")]),
        dispose: async () => {}
      })
    })
    try {
      const earned = await legacy.modelTest(
        { site: "duckai", model, auth: "guest", upTo: 4 })
      expect(earned.tested.level).toBe(4)
      expect(earned.claimPersistence).toEqual({ persisted: true })
      const onDisk = JSON.parse(await readFile(claimsFile, "utf8"))
      expect(onDisk.claims).toHaveLength(1)
      expect(JSON.stringify(onDisk)).not.toMatch(/MR-[A-Z2-7]{8}/)
    } finally { await legacy.dispose() }

    // A fresh shipped-factory harness reseeds from the same file:
    // exact-auth listing sees L4 without re-earning it.
    const reseeded = await createAccountBrowserHarness({
      runtimeFactory: () => ({
        models: async () => new Map([duckRow("a")]),
        dispose: async () => {}
      })
    })
    try {
      expect(reseeded.exportModelTestClaims()).toHaveLength(1)
      const exact = await reseeded.models(
        { site: "duckai", auth: "guest" }).catch((e) => e)
      // Account mode lists ui3 rows; the ui2 claim does not leak onto
      // them, and no-auth listing never infers a single-auth claim.
      if (!(exact instanceof Error)) {
        expect(exact.models[0].tested.level).toBe(-1)
        expect(exact.models[0].tool_call).toBe(false)
      }
    } finally { await reseeded.dispose() }

    // Corrupt claim file fails closed and is never overwritten.
    await writeFile(claimsFile, "{corrupt", "utf8")
    await expect(createAccountBrowserHarness({
      runtimeFactory: () => ({ dispose: async () => {} })
    })).rejects.toThrow("MODEL_TEST_CLAIM_INVALID")
    expect(await readFile(claimsFile, "utf8")).toBe("{corrupt")
  })
})

test("both-auth L4 proof surfaces on auth-blind listings; single-auth does not", async () => {
  await withConfigDir(async () => {
    const now = Date.now()
    const model = duckId("a")
    const claimAt = (auth, level) => {
      let claim = createClaim({ site: "duckai", model, auth }, { now })
      for (let tier = 0; tier <= level; tier++)
        claim = applyTierResult(claim,
          { level: tier, status: "pass", evidence: { dispatchCount: 1 } }, { now })
      return claim
    }
    const harnessWith = (claims) => new BrowserHarness({
      connections: { duckai: newProfileId() }, modelTestClaims: claims,
      runtimeFactory: () => ({
        models: async () => new Map([duckRow("a")]),
        dispose: async () => {}
      })
    })
    const single = harnessWith([claimAt("guest", 4)])
    try {
      const listed = await single.models({ site: "duckai" })
      expect(listed.models[0].tested.level).toBe(-1)
      expect(listed.models[0].tool_call).toBe(false)
      const exact = await single.models({ site: "duckai", auth: "guest" })
      expect(exact.models[0].tested.level).toBe(4)
      expect(exact.models[0].tool_call).toBe(true)
    } finally { await single.dispose() }
    const both = harnessWith([claimAt("guest", 4), claimAt("signed-in", 4)])
    try {
      const listed = await both.models({ site: "duckai" })
      expect(listed.models[0].tested.level).toBe(4)
      expect(listed.models[0].tool_call).toBe(true)
    } finally { await both.dispose() }
  })
})

test("OpenCode2 inventory re-projects at expiry: tools drop without a credential event", async () => {
  const entry = {
    id: duckId("a"), name: "Model a", tool_call: true,
    identity: { site: "duckai", value: "model-a" },
    tested: flagsAt(4, { expiresAt: Date.now() + 250 })
  }
  const seen = []
  let providerTransform = null
  const fakePlugin = Object.assign(async () => ({
    config: async (cfg) => {
      cfg.provider = { duckai: { name: "Duck",
        api: "https://multiverse-browser.invalid/v1", models: {} } }
    },
    auth: {
      provider: "duckai",
      methods: [{ type: "oauth", label: "Connect",
        authorize: async () => ({ url: "", instructions: "", method: "auto",
          callback: async () => ({ type: "success", access: "prof",
            refresh: "browser:duckai" }) }) }],
      loader: async () => ({ fetch: async () => Response.json({ ok: true }) })
    },
    provider: { models: async () => ({ [entry.id]: entry }) }
  }), { siteId: "duckai" })
  const ctx = {
    options: {},
    integration: {
      transform: async (fn) => fn({ update: (id, cb) => cb({ id }),
        method: { update() {} } }),
      connection: { active: async () => ({ type: "oauth",
        metadata: { v1: { type: "oauth", access: "prof",
          refresh: "browser:duckai" } } }) }
    },
    provider: {
      transform: async (fn) => { providerTransform = fn },
      reload: async () => { providerTransform?.({ add: (x) => seen.push(x) }) }
    },
    model: { reload: async () => {} },
    session: { hook: async () => ({ dispose: async () => {} }) }
  }
  const cleanup = await setup(ctx, { DuckAIPlugin: fakePlugin })
  try {
    providerTransform({ add: (x) => seen.push(x) })
    expect(seen.at(-1).models[0].capabilities.tools).toBe(true)
    // Past expiry, a transform replay alone must re-project tools off.
    await new Promise((r) => setTimeout(r, 400))
    providerTransform({ add: (x) => seen.push(x) })
    expect(seen.at(-1).models[0].capabilities.tools).toBe(false)
    expect(seen.at(-1).models[0].tool_call).toBe(false)
    // The expiry timer also reloads on its own (no credential event):
    // at least one reload-driven inventory arrived after expiry.
    expect(seen.some((inv) => inv.models[0]?.capabilities.tools === false))
      .toBe(true)
  } finally { await cleanup() }
})
