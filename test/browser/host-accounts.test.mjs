// Lane B1: account registry wired into host/MCP surfaces.
// Registry -> explicit account resolution (omitted = active, resolved
// before routing), per-enabled-account provider entries, MCP optional
// `account` argument, and account-scoped ui3 model identity. Five
// unmapped sites still fail closed on every account.
import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  addAccount, createAccountRegistry, mergeLegacyConnections,
  setAccountEnabled, setActiveAccount, AccountRegistryStore, AccountLeases
} from "../../src/browser/accounts.mjs"
import {
  resolveHostAccount, hostProviderEntries, parseProviderRoute,
  accountModelIdentity, loadAccountRegistry
} from "../../src/browser/host-accounts.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { createMcpServer, MCP_TOOLS } from "../../src/browser/mcp.mjs"
import { defineBrowserProvider, modelRecords, safeFailure, UNTESTED_FLAGS } from "../../src/browser/provider.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { createAccountModelIdentity } from "../../src/browser/account-routing.mjs"
import { projectModelRecords, accountSitePlugins } from "../../index.mjs"
import { modelsFrom } from "../../opencode2.mjs"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

const NOW = 1_700_000_000_000
// Account slots belong to the isolated-profile mode. Existing-
// browser is the default Connect path, so the fixture sites opt
// into the isolated profile explicitly; without this the harness
// correctly routes the unscoped entry to the already-open tab and
// refuses explicit account selectors.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-host-accounts-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({
    sites: {
      gemma: { existingBrowser: false },
      duckai: { existingBrowser: false },
      g4f: { existingBrowser: false },
      arena: { existingBrowser: false }
    }
  }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})
// Two gemma accounts: slot 1 migrated (active), slot 2 "Work".
function fixtureRegistry() {
  const profile1 = randomUUID(), profile2 = randomUUID()
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { gemma: profile1 }, { now: NOW })
  const added = addAccount(registry, "gemma",
    { label: "Work", profileId: profile2, now: NOW })
  registry = added.registry
  const [first, work] = registry.sites.gemma.accounts
  return { registry, profile1, profile2, first, work }
}
const rowIdentity = createModelIdentity(
  { site: "gemma", value: "model-x", name: "Model X" })
const catalogueRow = () => ({
  id: rowIdentity.id, name: "Model X", value: "model-x",
  identity: { site: "gemma", mode: null, modality: null, provider: null, value: "model-x" }
})
function fakeRuntime(calls) {
  return (site) => ({
    models: async (profile) => {
      calls.push(["models", site, profile])
      return new Map([[rowIdentity.id, catalogueRow()]])
    },
    chatTurn: async (profile, request, signal, scope) => {
      calls.push(["chat", site, profile, request.model, scope])
      return { text: "fixture answer", conversationId: "conv-fixture", cached: false }
    },
    closeConversation: async (profile, key, agent) => {
      calls.push(["close", site, profile, key, agent]); return true
    },
    dispose: async () => {}
  })
}
const accountHarness = (calls, extra = {}) => {
  const fx = fixtureRegistry()
  const harness = new BrowserHarness({
    connections: { gemma: fx.profile1 },
    accountRegistry: fx.registry,
    accountConnected: () => true,
    runtimeFactory: fakeRuntime(calls),
    ...extra
  })
  return { ...fx, harness }
}

test("resolveHostAccount: omitted selector resolves to the active account explicitly", () => {
  const { registry, first, work } = fixtureRegistry()
  const omitted = resolveHostAccount(registry, "gemma")
  expect(omitted.id).toBe(first.id)
  expect(omitted.selection).toBe("active")
  expect(omitted.isActive).toBe(true)
  expect(omitted.profileId).toBeUndefined()
  const explicit = resolveHostAccount(registry, "gemma", work.id)
  expect(explicit.id).toBe(work.id)
  expect(explicit.selection).toBe("explicit")
  // Making Work active changes only the omitted-selector default.
  const switched = setActiveAccount(registry, "gemma", work.id, { now: NOW }).registry
  expect(resolveHostAccount(switched, "gemma").id).toBe(work.id)
  expect(resolveHostAccount(switched, "gemma", first.id).id).toBe(first.id)
})

test("resolveHostAccount fails precisely: unknown, disabled, label selector, none active", () => {
  const { registry, work } = fixtureRegistry()
  expect(() => resolveHostAccount(registry, "gemma", randomUUID()))
    .toThrow("BROWSER_ACCOUNT_NOT_FOUND")
  // Labels, slots and emails are never selectors.
  for (const bad of ["Work", 2, "person@example.com", "", "  "])
    expect(() => resolveHostAccount(registry, "gemma", bad))
      .toThrow(/BROWSER_ACCOUNT_(INVALID|NOT_FOUND)/)
  const disabled = setAccountEnabled(registry, "gemma", work.id, false, { now: NOW }).registry
  expect(() => resolveHostAccount(disabled, "gemma", work.id))
    .toThrow("BROWSER_ACCOUNT_DISABLED")
  expect(resolveHostAccount(disabled, "gemma", work.id, { requireEnabled: false }).enabled)
    .toBe(false)
  expect(() => resolveHostAccount(createAccountRegistry(), "gemma"))
    .toThrow("BROWSER_ACCOUNT_NOT_CONNECTED")
  expect(() => resolveHostAccount(registry, "openrouter")).toThrow("UNKNOWN_SITE")
})

test("hostProviderEntries: one entry per enabled account, legacy route stays with slot 1", () => {
  const { registry, first, work } = fixtureRegistry()
  const entries = hostProviderEntries(registry)
  expect(entries).toHaveLength(2)
  expect(entries[0]).toMatchObject({
    siteId: "gemma", accountId: first.id, label: "Account 1", slot: 1,
    providerRoute: "maxrouter-gemma", legacyRoute: "multiverse-gemma",
    displayName: "MaxRouter · Gemma AI · Account 1", mcpAccount: null, active: true
  })
  expect(entries[1]).toMatchObject({
    siteId: "gemma", accountId: work.id, label: "Work", slot: 2,
    providerRoute: `maxrouter-gemma--${work.id}`, legacyRoute: null,
    displayName: "MaxRouter · Gemma AI · Work", mcpAccount: work.id, active: false
  })
  expect(JSON.stringify(entries)).not.toContain(registry.sites.gemma.accounts[0].profileId)
  const disabled = setAccountEnabled(registry, "gemma", work.id, false, { now: NOW }).registry
  expect(hostProviderEntries(disabled).map((e) => e.accountId)).toEqual([first.id])
})

test("parseProviderRoute recognises site, legacy and per-account routes only", () => {
  const { work } = fixtureRegistry()
  expect(parseProviderRoute("gemma")).toEqual({ siteId: "gemma", accountId: null, slot: null, legacy: false })
  expect(parseProviderRoute("maxrouter-t3-chat"))
    .toEqual({ siteId: "t3-chat", accountId: null, slot: 1, legacy: false })
  expect(parseProviderRoute("multiverse-arena"))
    .toEqual({ siteId: "arena", accountId: null, slot: 1, legacy: true })
  expect(parseProviderRoute(`maxrouter-gemma--${work.id}`))
    .toEqual({ siteId: "gemma", accountId: work.id, slot: null, legacy: false })
  for (const bad of ["maxrouter-openrouter", "maxrouter-gemma--Work",
    "maxrouter-gemma--", "gemma--x", "", null, 42])
    expect(parseProviderRoute(bad)).toBeNull()
})

test("accountModelIdentity mints ui3 bound to the account; unscoped rows mint nothing", () => {
  const { first, work } = fixtureRegistry()
  const a = accountModelIdentity(first.id, catalogueRow(), "gemma")
  const b = accountModelIdentity(work.id, catalogueRow(), "gemma")
  expect(a.id).toMatch(/^ui3-[0-9a-f]{32}$/)
  expect(b.id).toMatch(/^ui3-[0-9a-f]{32}$/)
  expect(a.id).not.toBe(b.id)
  expect(a.baseModelId).toBe(rowIdentity.id)
  expect(a.id).toBe(createAccountModelIdentity({
    accountSlot: first.id, site: "gemma", value: "model-x", name: "Model X" }).id)
  expect(accountModelIdentity(first.id, { id: "ui-real", name: "X" }, "gemma")).toBeNull()
  expect(accountModelIdentity(first.id,
    { ...catalogueRow(), id: `ui2-${"0".repeat(32)}` }, "gemma")).toBeNull()
})

test("harness account mode: omitted account uses active profile and advertises ui3", async () => {
  const calls = []
  const { harness, first, work, profile1, profile2 } = accountHarness(calls)
  try {
    const listed = await harness.models({ site: "gemma" })
    expect(calls).toEqual([["models", "gemma", profile1]])
    expect(listed.account).toMatchObject({ accountId: first.id, label: "Account 1", slot: 1, active: true })
    expect(listed.models).toHaveLength(1)
    expect(listed.models[0].id).toMatch(/^ui3-/)
    expect(listed.models[0].baseModelId).toBe(rowIdentity.id)
    expect(JSON.stringify(listed)).not.toContain(profile1)

    const workListed = await harness.models({ site: "gemma", account: work.id })
    expect(calls.at(-1)).toEqual(["models", "gemma", profile2])
    expect(workListed.account).toMatchObject({ accountId: work.id, label: "Work" })
    expect(workListed.models[0].id).not.toBe(listed.models[0].id)
    expect(workListed.models[0].baseModelId).toBe(rowIdentity.id)
  } finally { await harness.dispose() }
})

test("harness chat: ui3 translates to the base id on the selected account only", async () => {
  const calls = []
  const { harness, work, profile2 } = accountHarness(calls)
  try {
    const { models } = await harness.models({ site: "gemma", account: work.id })
    const result = await harness.chat({
      site: "gemma", account: work.id, model: models[0].id,
      messages: [{ role: "user", content: "hi" }],
      conversationId: "session-1", agent: "planner"
    })
    expect(result.text).toBe("fixture answer")
    expect(result.account).toMatchObject({ accountId: work.id, label: "Work" })
    const chat = calls.find(([kind]) => kind === "chat")
    expect(chat[2]).toBe(profile2)
    expect(chat[3]).toBe(rowIdentity.id) // runtime still selects by ui2 base
  } finally { await harness.dispose() }
})

test("harness chat refuses ui2 selection and another account's ui3 without dispatch", async () => {
  const calls = []
  const { harness, first, work } = accountHarness(calls)
  try {
    const mine = await harness.models({ site: "gemma" })
    const theirs = await harness.models({ site: "gemma", account: work.id })
    const base = {
      site: "gemma", messages: [{ role: "user", content: "hi" }],
      conversationId: "session-1", agent: "planner"
    }
    await expect(harness.chat({ ...base, model: rowIdentity.id }))
      .rejects.toThrow("BROWSER_ACCOUNT_IDENTITY_REQUIRED")
    await expect(harness.chat({ ...base, account: work.id, model: mine.models[0].id }))
      .rejects.toThrow("BROWSER_ACCOUNT_MODEL_MISMATCH")
    await expect(harness.chat({ ...base, model: theirs.models[0].id }))
      .rejects.toThrow("BROWSER_ACCOUNT_MODEL_MISMATCH")
    await expect(harness.chat({ ...base, model: `ui3-${"0".repeat(32)}` }))
      .rejects.toThrow("BROWSER_MODEL_UNAVAILABLE")
    expect(calls.some(([kind]) => kind === "chat")).toBe(false)
    expect(first.id).not.toBe(work.id)
  } finally { await harness.dispose() }
})

test("harness account mode: disabled, unknown and not-connected accounts fail precisely", async () => {
  const calls = []
  const fx = fixtureRegistry()
  const disabledRegistry = setAccountEnabled(
    fx.registry, "gemma", fx.work.id, false, { now: NOW }).registry
  const harness = new BrowserHarness({
    connections: { gemma: fx.profile1 }, accountRegistry: disabledRegistry,
    accountConnected: (site, account) => account.id === fx.first.id,
    runtimeFactory: fakeRuntime(calls)
  })
  try {
    await expect(harness.models({ site: "gemma", account: fx.work.id }))
      .rejects.toThrow("BROWSER_ACCOUNT_DISABLED")
    await expect(harness.models({ site: "gemma", account: randomUUID() }))
      .rejects.toThrow("BROWSER_ACCOUNT_NOT_FOUND")
    await expect(harness.models({ site: "duckai" }))
      .rejects.toThrow("BROWSER_ACCOUNT_NOT_CONNECTED")
    expect(calls).toEqual([])
  } finally { await harness.dispose() }

  const notConnected = new BrowserHarness({
    connections: {}, accountRegistry: fx.registry,
    accountConnected: () => false, runtimeFactory: fakeRuntime(calls)
  })
  try {
    await expect(notConnected.models({ site: "gemma" }))
      .rejects.toThrow("BROWSER_ACCOUNT_NOT_CONNECTED")
    expect(calls).toEqual([])
  } finally { await notConnected.dispose() }
})

test("harness listSites/status expose accounts with readiness and no profile ids", async () => {
  const calls = []
  const { harness, first, work, profile1, profile2 } = accountHarness(calls)
  try {
    const gemma = harness.listSites().find((site) => site.id === "gemma")
    expect(gemma.connectionConfigured).toBe(true)
    expect(gemma.accounts.map((a) => [a.accountId, a.label, a.slot, a.active, a.state]))
      .toEqual([[first.id, "Account 1", 1, true, "connected"],
        [work.id, "Work", 2, false, "connected"]])
    expect(gemma.accounts[1].providerRoute).toBe(`maxrouter-gemma--${work.id}`)
    expect(gemma.accounts[1].readiness.account.label).toBe("Work")
    expect(gemma.accounts[1].readiness.nextAction.command)
      .toContain(`"account":"${work.id}"`)
    const duck = harness.listSites().find((site) => site.id === "duckai")
    expect(duck.accounts).toEqual([])
    expect(duck.connectionConfigured).toBe(false)

    const status = await harness.status({ site: "gemma", account: work.id })
    expect(status.account).toMatchObject({ accountId: work.id, label: "Work" })
    expect(status.accounts).toHaveLength(2)
    expect(status.readiness.account.label).toBe("Work")
    expect(JSON.stringify({ gemma, status })).not.toContain(profile1)
    expect(JSON.stringify({ gemma, status })).not.toContain(profile2)
  } finally { await harness.dispose() }
})

test("harness closeConversation and leases are per selected account", async () => {
  const calls = []
  const leases = new AccountLeases()
  const { harness, work, profile2 } = accountHarness(calls, { accountLeases: leases })
  try {
    const closed = await harness.closeConversation({
      site: "gemma", account: work.id, conversationId: "conv-1", agent: "planner" })
    expect(closed.closed).toBe(true)
    expect(calls.at(-1)[2]).toBe(profile2)
    expect(leases.isInUse("gemma", work.id)).toBe(false) // released after the call
  } finally { await harness.dispose() }
})

test("modelTest claims are per account: ui3 key, base id at the probe, no inheritance", async () => {
  const calls = []
  const probeKeys = []
  const { harness, first, work } = accountHarness(calls, {
    modelTestProbeFactory: async () => ({
      listModels: async (key) => {
        probeKeys.push(["list", key.model])
        return { models: [{ model: rowIdentity.id, selectable: true, locked: false }],
          completenessProof: true, checkedUnchanged: true, dispatchCount: 0 }
      },
      selectModel: async (key) => {
        probeKeys.push(["select", key.model])
        return { selectedModel: rowIdentity.id, identityProof: "checked-state",
          reverifiedAfterFill: true, dispatchCount: 0 }
      }
    })
  })
  try {
    const { models } = await harness.models({ site: "gemma", account: work.id })
    const result = await harness.modelTest({
      site: "gemma", account: work.id, model: models[0].id, auth: "guest", upTo: 1 })
    expect(result.status).toBe("pass")
    expect(result.key.model).toBe(models[0].id)
    expect(result.account).toMatchObject({ accountId: work.id })
    expect(probeKeys).toEqual([["list", rowIdentity.id], ["select", rowIdentity.id]])
    // The other account has no claim for its own ui3 identity.
    const other = await harness.models({ site: "gemma", account: first.id, auth: "guest" })
    expect(other.models[0].tested.level).toBe(-1)
    const mine = await harness.models({ site: "gemma", account: work.id, auth: "guest" })
    expect(mine.models[0].tested.level).toBe(1)
    await expect(harness.modelTest({
      site: "gemma", account: work.id, model: rowIdentity.id, auth: "guest", upTo: 1 }))
      .rejects.toThrow("BROWSER_ACCOUNT_IDENTITY_REQUIRED")
  } finally { await harness.dispose() }
})

test("legacy harness without a registry is unchanged and refuses an account selector", async () => {
  const calls = []
  const profile = randomUUID()
  const harness = new BrowserHarness({
    connections: { gemma: profile }, runtimeFactory: fakeRuntime(calls) })
  try {
    const listed = await harness.models({ site: "gemma" })
    expect(listed.models[0].id).toBe(rowIdentity.id)
    expect(listed.account).toBeUndefined()
    expect(harness.listSites().find((s) => s.id === "gemma").accounts).toBeUndefined()
    await expect(harness.models({ site: "gemma", account: randomUUID() }))
      .rejects.toThrow("BROWSER_ACCOUNT_NOT_FOUND")
  } finally { await harness.dispose() }
})

test("account mode does not bypass the reviewed-map gate on unmapped sites", async () => {
  const profile = randomUUID()
  const { registry } = mergeLegacyConnections(createAccountRegistry(),
    { arena: profile, g4f: randomUUID() }, { now: NOW })
  const harness = new BrowserHarness({
    connections: { arena: profile }, accountRegistry: registry,
    accountConnected: () => true
    // default runtimeFactory: real BrowserRuntime, mapping gate first
  })
  try {
    // Truly unmapped site: account mode never bypasses the gate.
    await expect(harness.models({ site: "g4f" }))
      .rejects.toThrow("BROWSER_MAPPING_REQUIRED")
    // Candidate Arena: not mapping-ready, candidate driver named,
    // no tool_call advertised, live proof still pending.
    const arena = harness.listSites().find((site) => site.id === "arena")
    expect(arena.mappingReady).toBe(false)
    expect(arena.candidateDriver).toBe("candidate-structural")
    expect(arena.liveChatVerified).toBe(false)
    expect(arena.accounts).toHaveLength(1)
    expect(arena.accounts[0].readiness.toolCall.advertised).toBe(false)
  } finally { await harness.dispose() }
})

test("MCP schemas carry the optional account argument; sites/status return accounts", async () => {
  for (const name of ["maxrouter_models", "maxrouter_chat",
    "maxrouter_close_conversation", "maxrouter_model_test", "maxrouter_status"]) {
    const tool = MCP_TOOLS.find((entry) => entry.name === name)
    expect(tool.inputSchema.properties.account).toMatchObject({ type: "string" })
    expect(tool.inputSchema.required).not.toContain("account")
  }
  const calls = []
  const { harness, work } = accountHarness(calls)
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "local-fixture", version: "1.0.0" })
  await server.connect(a); await client.connect(b)
  try {
    const sites = JSON.parse((await client.callTool(
      { name: "maxrouter_sites", arguments: {} })).content[0].text)
    expect(sites.sites.find((s) => s.id === "gemma").accounts).toHaveLength(2)
    const models = JSON.parse((await client.callTool(
      { name: "maxrouter_models", arguments: { site: "gemma", account: work.id } })
    ).content[0].text)
    expect(models.account.accountId).toBe(work.id)
    expect(models.models[0].id).toMatch(/^ui3-/)
    const refused = await client.callTool({ name: "maxrouter_chat", arguments: {
      site: "gemma", account: work.id, model: rowIdentity.id,
      conversationId: "session-1", agent: "planner",
      messages: [{ role: "user", content: "hi" }] } })
    expect(refused.isError).toBe(true)
    expect(JSON.parse(refused.content[0].text).error)
      .toBe("BROWSER_ACCOUNT_IDENTITY_REQUIRED")
    const unknown = await client.callTool({ name: "maxrouter_models",
      arguments: { site: "gemma", account: randomUUID() } })
    expect(JSON.parse(unknown.content[0].text).error).toBe("BROWSER_ACCOUNT_NOT_FOUND")
  } finally { await client.close(); await server.close() }
})

test("loadAccountRegistry migrates legacy connections in place and refuses corrupt files", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-b1-registry-"))
  const profile = randomUUID()
  try {
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const { registry, leases } = await loadAccountRegistry({
      connections: { gemma: profile }, store })
    expect(registry.sites.gemma.accounts).toHaveLength(1)
    expect(registry.sites.gemma.accounts[0].profileId).toBe(profile)
    expect(registry.sites.gemma.accounts[0].label).toBe("Account 1")
    expect(leases).toBeInstanceOf(AccountLeases)
    // Idempotent: a second load migrates nothing new.
    const again = await loadAccountRegistry({ connections: { gemma: profile }, store })
    expect(again.registry.sites.gemma.accounts).toHaveLength(1)
    expect(again.registry.sites.gemma.accounts[0].id)
      .toBe(registry.sites.gemma.accounts[0].id)

    await writeFile(join(root, "accounts.json"), "{corrupt")
    await expect(loadAccountRegistry({ connections: {}, store }))
      .rejects.toThrow(/ACCOUNT_INVALID_REGISTRY/)
    expect(await readFile(join(root, "accounts.json"), "utf8")).toBe("{corrupt")
  } finally { await rm(root, { recursive: true, force: true }) }
  // Explicit budget: filesystem migration under parallel suite load
  // exceeded bun's 5s default once (isolated run: ~0.3s).
}, 30_000)

test("modelRecords mints ui3 only with an account binding; legacy records unchanged", () => {
  const { first } = fixtureRegistry()
  const rows = new Map([[rowIdentity.id, catalogueRow()]])
  const legacy = modelRecords(rows, "gemma", NOW, [])
  expect(Object.keys(legacy)).toEqual([rowIdentity.id])
  expect(legacy[rowIdentity.id].baseModelId).toBeUndefined()
  const bound = modelRecords(rows, "gemma", NOW, [], first.id)
  const [record] = Object.values(bound)
  expect(record.id).toMatch(/^ui3-/)
  expect(record.baseModelId).toBe(rowIdentity.id)
  expect(record.identity).toMatchObject({ site: "gemma", accountId: first.id, value: "model-x" })
  expect(record.tool_call).toBe(false)
})

test("account-bound provider entry: route, display name, credential binding, bound connect", async () => {
  const profile = randomUUID(), otherProfile = randomUUID()
  const { registry } = mergeLegacyConnections(createAccountRegistry(),
    { arena: profile }, { now: NOW })
  const added = addAccount(registry, "arena",
    { label: "Work", profileId: otherProfile, now: NOW })
  const work = added.registry.sites.arena.accounts[1]
  const hooks = await defineBrowserProvider("arena", {
    accountId: work.id, label: "Work", slot: 2, active: false, profileId: otherProfile
  })({})
  try {
    const cfg = { provider: {} }
    await hooks.config(cfg)
    expect(Object.keys(cfg.provider)).toEqual([`maxrouter-arena--${work.id}`])
    expect(cfg.provider[`maxrouter-arena--${work.id}`].name)
      .toBe("MaxRouter · Arena · Work")
    expect(hooks.auth.provider).toBe(`maxrouter-arena--${work.id}`)
    expect(hooks.provider.id).toBe(`maxrouter-arena--${work.id}`)
    // Another account's credential never serves this entry.
    await expect(hooks.provider.models({}, { auth: {
      type: "oauth", access: profile, refresh: "browser:arena" } }))
      .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    // Candidate Arena (no custom map) is not mapping-required: the
    // connect method must not claim a missing chat map. Structural
    // validation on the signed-in page decides, fail-closed.
    expect(hooks.auth.methods[0].label).not.toContain("chat map missing")
    // Own credential with a custom incomplete map (legacy path, no
    // candidate driver) still fails closed on the map.
    const legacy = await defineBrowserProvider("arena", {
      accountId: work.id, label: "Work", slot: 2, active: false, profileId: otherProfile
    })({}, { selectors: { composer: "textarea" } })
    try {
      await expect(legacy.provider.models({}, { auth: {
        type: "oauth", access: otherProfile, refresh: "browser:arena" } }))
        .rejects.toThrow("BROWSER_MAPPING_REQUIRED")
    } finally { await legacy.dispose() }
    // Bound authorize is wired (accounts-activation.test.mjs proves
    // both methods on a fixture): the methods name the account.
    expect(hooks.auth.methods[0].label).toContain("Work")
    expect(hooks.auth.methods[1].label).toContain("Work")
    expect(safeFailure(new Error("BROWSER_ACCOUNT_DISABLED: x")))
      .toBe("BROWSER_ACCOUNT_DISABLED")
  } finally { await hooks.dispose() }
})

test("host projection accepts ui3 only on its account route; accountSitePlugins enumerates entries", () => {
  const { registry, first, work, profile1, profile2 } = fixtureRegistry()
  const rows = new Map([[rowIdentity.id, catalogueRow()]])
  const bound = modelRecords(rows, "gemma", NOW, [], work.id)
  const route = `maxrouter-gemma--${work.id}`
  const projected = projectModelRecords(bound, route)
  expect(projected).toHaveLength(1)
  expect(projected[0].id).toMatch(/^ui3-/)
  // Clean display name is the exact site label; untested state rides
  // in the structured capability fields, never a name suffix.
  expect(projected[0].name).toBe("Model X")
  expect(projected[0].tool_call).toBe(false)
  expect(projected[0].tested).toEqual({ ...UNTESTED_FLAGS })
  expect(projected[0].modelTestFlags).toEqual({ ...UNTESTED_FLAGS })
  expect(projected[0].identity).toMatchObject({ accountId: work.id })
  expect(modelsFrom(bound, route)[0].providerID).toBe(route)
  // Same record on the legacy/site route or another account's route drops.
  expect(projectModelRecords(bound, "gemma")).toEqual([])
  expect(projectModelRecords(bound, `maxrouter-gemma--${first.id}`)).toEqual([])
  // A ui2 record never selects on an account route.
  expect(projectModelRecords(modelRecords(rows, "gemma", NOW, []), route)).toEqual([])

  const plugins = accountSitePlugins(registry)
  expect(plugins.map((plugin) => [plugin.siteId, plugin.providerRoute, plugin.accountId]))
    .toEqual([["gemma", "maxrouter-gemma", first.id],
      ["gemma", route, work.id]])
  expect(JSON.stringify(plugins.map((p) => p.providerRoute)))
    .not.toContain(profile1)
  expect(profile2).not.toBe(profile1)
})
