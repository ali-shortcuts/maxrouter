// Lane B host blockers: gateway enumeration after authorize,
// explicit tool_call on every host projection, DSH contradiction
// fail-closed. Fixtures only; no browser, no website traffic.
import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { BrowserHarness } from "../src/browser/harness.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { createModelIdentity } from "../src/browser/model-identity.mjs"
import { toolUseDecision, modelInfosFromCatalog } from "../integrations/deepseek-harness/bridge.ts"


// Isolated-profile behaviour is the subject here; existing-browser
// is the default Connect path, so fixture sites opt in explicitly.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-hosts-fix-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({ sites:
    Object.fromEntries(["gemma"]
      .map((id) => [id, { existingBrowser: false }])) }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})

const rows = (site, count = 2) => new Map(
  Array.from({ length: count }, (_, i) => {
    const scope = site === "arena" ? { mode: "Chat", modality: "Text" } : {}
    const identity = createModelIdentity({ site, ...scope, value: `v-${i}`, name: `Model ${i}` })
    return [identity.id, { id: identity.id, name: `Model ${i}`, value: `v-${i}`,
      identity: { site, mode: identity.mode, modality: identity.modality,
        provider: null, value: `v-${i}` } }]
  }))

test("enumeration serves the authorize-time catalogue; explicit refresh rediscovers", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    runtime.cacheCatalogue(profile, rows("gemma", 23))
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      return runtime.cacheCatalogue(profile, rows("gemma", 3))
    }
    // Gateway enumeration right after connect: no second discovery.
    expect((await runtime.models(profile)).size).toBe(23)
    expect(discoveries).toBe(0)
    // Explicit refresh always rediscovers.
    expect((await runtime.models(profile, undefined, { forceRefresh: true })).size).toBe(3)
    expect(discoveries).toBe(1)
    // Another profile never sees this catalogue.
    const other = newProfileId()
    runtime.readModels = async () => { throw new Error("BROWSER_LOGIN_REQUIRED") }
    await expect(runtime.models(other)).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  } finally { await runtime.dispose() }
})

test("gateway enumeration on a fresh plugin instance serves the shared authorize-time catalogue", async () => {
  // Magpie may instantiate the plugin again for its gateway model
  // list after Connect ran on another instance. Catalogues are
  // shared per site in-process, so that fresh instance must serve
  // the authorize-time discovery within its TTL without a second
  // live discovery; if the host never re-pulls provider.models
  // after connect, its cached inventory stays stale host-side
  // (the plugin API is pull-only, no push/invalidation signal).
  const authorizeInstance = new BrowserRuntime("gemma")
  const profile = newProfileId()
  let gatewayInstance
  try {
    authorizeInstance.cacheCatalogue(profile, rows("gemma", 10))
    gatewayInstance = new BrowserRuntime("gemma")
    let discoveries = 0
    gatewayInstance.readModels = async () => {
      discoveries++
      throw new Error("BROWSER_CATALOGUE_UNAVAILABLE")
    }
    expect((await gatewayInstance.models(profile)).size).toBe(10)
    expect(discoveries).toBe(0)
  } finally {
    await gatewayInstance?.dispose()
    await authorizeInstance.dispose()
  }
})

test("a discovery error after caching, or a missing map, never serves the cache", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    runtime.cacheCatalogue(profile, rows("gemma"))
    runtime.noteDiscoveryError(new Error("BROWSER_LOGIN_REQUIRED"))
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      throw new Error("BROWSER_LOGIN_REQUIRED")
    }
    await expect(runtime.models(profile)).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    expect(discoveries).toBe(1)
  } finally { await runtime.dispose() }

  // Custom incomplete map = legacy unmapped Arena (no candidate
  // driver): a seeded cache must never resurrect it.
  const unmapped = new BrowserRuntime("arena",
    { selectors: { composer: "textarea" } })
  try {
    const arenaProfile = newProfileId()
    unmapped.cacheCatalogue(arenaProfile, rows("arena"))
    await expect(unmapped.models(arenaProfile)).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  } finally { await unmapped.dispose() }
})

const flagsAt = (level) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false, expiresAt: Date.now() + 3_600_000
})

test("harness/MCP rows carry explicit tool_call: false untested/forged, true only L4+", async () => {
  const profile = newProfileId()
  const catalogue = rows("gemma", 3)
  const [a, b, c] = [...catalogue.values()]
  a.tool_call = true // forged runtime claim, no evidence
  b.tested = flagsAt(3); b.modelTestFlags = flagsAt(3); b.tool_call = true
  c.tested = flagsAt(4); c.modelTestFlags = flagsAt(4)
  const harness = new BrowserHarness({
    connections: { gemma: profile },
    runtimeFactory: () => ({
      models: async () => catalogue,
      dispose: async () => {}
    })
  })
  try {
    const listed = await harness.models({ site: "gemma" })
    expect(listed.models.map((m) => m.tool_call)).toEqual([false, false, true])
    expect(listed.capabilities.tool_call).toBe(false)
    expect(harness.listSites().every((s) => s.capabilities.tool_call === false)).toBe(true)
  } finally { await harness.dispose() }
})

test("DSH explicit tool_call:false outranks L4 flags and opt-in claims", () => {
  const identity = createModelIdentity({ site: "gemma", value: "v-0", name: "Model 0" })
  const entry = { id: identity.id, name: "Model 0", tool_call: false,
    modelTestFlags: flagsAt(4),
    identity: { site: "gemma", mode: null, modality: null, provider: null, kind: "named" } }
  const decision = toolUseDecision([entry], identity.id)
  expect(decision.allowed).toBe(false)
  expect(decision.code).toBe("BROWSER_TOOL_OPT_IN_REQUIRED")
  expect(modelInfosFromCatalog("maxrouter-gemma", [entry])[0].name)
    .toBe("Model 0")
  // Same row without the explicit false: validated L4 opens the gate.
  const { tool_call: _drop, ...legacy } = entry
  expect(toolUseDecision([legacy], identity.id).allowed).toBe(true)
})

test("opencode acceptance expects 4 driver listing, 4 mapping-required zero dispatch", async () => {
  const script = await Bun.file(new URL("../scripts/opencode-acceptance.mjs", import.meta.url)).text()
  expect(script).toContain('const MAPPED_SITE_IDS = ["duckai", "gemma", "arena", "deepseek"]')
  expect(script).toContain('deepseek: "deepseek-chat"')
  expect(script).toContain("MAPPING_REQUIRED_ZERO_DISPATCH")
  expect(script).not.toContain('["arena", [0, 1, 2, 3, 4, 5]]')
  expect(script).toContain('["gemma", [0, 1, 2, 3, 4, 5]]')
})

test("deepseek-chat projection is site-bound; Arena candidate listing reaches login gate", async () => {
  const { projectModelRecords, ArenaAuthPlugin } = await import("../index.mjs")
  const duck = createModelIdentity({ site: "duckai", value: "v-0", name: "Model 0" })
  const forged = [{ id: duck.id, name: "Model 0", value: "v-0", tool_call: true,
    tested: flagsAt(4), modelTestFlags: flagsAt(4),
    identity: { site: "duckai", mode: null, modality: null, provider: null, value: "v-0" } },
    { id: "plain-id", name: "Plain", tool_call: true,
      tested: flagsAt(4), modelTestFlags: flagsAt(4) }]
  expect(projectModelRecords(forged, "deepseek-chat")).toEqual([])
  const hooks = await ArenaAuthPlugin({})
  try {
    await expect(hooks.provider.models({}, {})).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  } finally { await hooks.dispose() }
  // DSH Arena route: missing/foreign identity never opens tool gate.
  const arenaRow = { id: duck.id, name: "Model 0", tool_call: true,
    tested: flagsAt(4), modelTestFlags: flagsAt(4) }
  expect(toolUseDecision([arenaRow], duck.id, Date.now(), "arena").allowed).toBe(false)
  expect(toolUseDecision([{ ...arenaRow,
    identity: { site: "gemma", mode: "Chat", modality: "Text", provider: null, kind: "named", value: "v-0" } }],
    duck.id, Date.now(), "arena").allowed).toBe(false)
})
