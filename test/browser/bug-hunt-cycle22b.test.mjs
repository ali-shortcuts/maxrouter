// Cycle 22 fixer B residuals:
// 1. Doctor must surface migrationDetail why/innerStage/nextStep
//    when config migration is refused (sanitized, no paths).
// 2. Slot-1 route binding is exact in index.mjs advertisedId and
//    the DSH bridge/adapter: slot 1 missing/disabled (or no
//    expected slot-1 account supplied) fails exactly, never the
//    active account.
import { test, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { runDoctor, formatReport, sanitizedMigrationDetail }
  from "../../src/doctor.mjs"
import { projectModelRecords } from "../../index.mjs"
import { modelRecords } from "../../src/browser/provider.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { createAccountModelIdentity }
  from "../../src/browser/account-routing.mjs"
import {
  addAccount, createAccountRegistry, mergeLegacyConnections,
  serializeAccountRegistry
} from "../../src/browser/accounts.mjs"
import {
  providerRoute, listedModelInfos, resolvedModelFromCatalog
} from "../../integrations/deepseek-harness/bridge.ts"

const NOW = 1_700_000_000_000
const posix = process.platform !== "win32"
const ENV_KEYS = ["HOME", "USERPROFILE", "MAXROUTER_CONFIG_DIR",
  "MULTIVERSE_CONFIG_DIR", "MAXROUTER_BROWSER_DIR",
  "MULTIVERSE_BROWSER_DIR"]
async function withHome(fn) {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-cycle22b-"))
  const saved = {}
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  try { return await fn(home) } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}
async function writeRaw(dir, name, text) {
  await mkdir(dir, { recursive: true })
  const file = join(dir, name)
  await writeFile(file, text)
  if (posix) { await chmod(dir, 0o700); await chmod(file, 0o600) }
  return file
}
function fixtureRegistry() {
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { gemma: randomUUID() }, { now: NOW })
  registry = addAccount(registry, "gemma",
    { label: "Work", profileId: randomUUID(), now: NOW }).registry
  const [first, work] = registry.sites.gemma.accounts
  return { registry, first, work }
}

test("doctor: refused config migration surfaces exact why/innerStage/nextStep", async () => {
  await withHome(async (home) => {
    const { registry } = fixtureRegistry()
    const oldText = serializeAccountRegistry(registry)
    const currentText = `${JSON.stringify(
      { version: 1, sites: {} }, null, 2)}\n`
    const oldFile = await writeRaw(
      join(home, ".config", "maxrouter"), "accounts.json", oldText)
    const currentFile = await writeRaw(
      join(home, ".local", "share", "maxrouter", "config"),
      "accounts.json", currentText)
    const report = await runDoctor({
      existingBrowserProbe: async () => ({ ok: true }),
      browserProbe: async () => ({ chrome: true, msedge: true }) })
    const check = report.checks.find((entry) => entry.id === "profile-root")
    expect(check).toBeTruthy()
    expect(check.ok).toBe(false)
    expect(check.innerStage).toBe("config-migration-accounts-conflict")
    expect(check.nextStep).toContain("accounts.json")
    expect(check.migrationDetail).toMatchObject({
      code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
      innerStage: "config-migration-accounts-conflict",
      file: "accounts.json" })
    expect(check.migrationDetail.why).toContain("differ")
    expect(check.detail).toContain("BROWSER_PROFILE_MIGRATION_CONFLICT")
    expect(check.detail)
      .toContain("inner stage config-migration-accounts-conflict")
    expect(check.detail).toContain("file accounts.json")
    expect(check.detail).toContain("differ")
    expect(check.detail).toContain("Next step:")
    expect(check.detail).not.toContain(home)
    // Structured report carries the same sanitized evidence.
    expect(report.profileRoot.code)
      .toBe("BROWSER_PROFILE_MIGRATION_CONFLICT")
    expect(report.profileRoot.innerStage)
      .toBe("config-migration-accounts-conflict")
    expect(report.profileRoot.migrationDetail.why).toContain("differ")
    expect(report.profileRoot.nextStep).toContain("run doctor again")
    // Formatted output shows it too, still without local paths.
    const text = formatReport(report)
    expect(text).toContain("config-migration-accounts-conflict")
    expect(text).not.toContain(home)
    // Refusal preserved both registries byte for byte.
    expect(await readFile(oldFile, "utf8")).toBe(oldText)
    expect(await readFile(currentFile, "utf8")).toBe(currentText)
  })
})

test("doctor: migrationDetail sanitizer never echoes paths or unknown fields", () => {
  const detail = sanitizedMigrationDetail({
    code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
    migrationDetail: {
      code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
      innerStage: "config-migration-shape",
      file: "../../etc/passwd",
      why: "unknown site '/home/owner/secret' in browser.json",
      nextStep: "see C:\\Users\\owner\\secret then run doctor again" } })
  expect(detail.innerStage).toBe("config-migration-shape")
  expect(detail.file).toBeNull()
  expect(detail.why).not.toContain("/home/owner")
  expect(detail.nextStep).not.toContain("C:")
  expect(detail.nextStep).toContain("run doctor again")
  // Wrong/absent code is not migration evidence at all.
  expect(sanitizedMigrationDetail({ code: null,
    migrationDetail: { code: "BROWSER_PROFILE_MIGRATION_CONFLICT" } }))
    .toBeNull()
  expect(sanitizedMigrationDetail({ code: "X" })).toBeNull()
  expect(sanitizedMigrationDetail(null)).toBeNull()
})

const rowIdentity = createModelIdentity(
  { site: "gemma", value: "model-x", name: "Model X" })
const catalogueRows = () => new Map([[rowIdentity.id, {
  id: rowIdentity.id, name: "Model X", value: "model-x",
  identity: { site: "gemma", mode: null, modality: null,
    provider: null, value: "model-x" } }]])

test("index: slot-1 route binds slot 1 exactly, never the active account", () => {
  const { first, work } = fixtureRegistry()
  const slot1Records = modelRecords(catalogueRows(), "gemma", NOW, [], first.id)
  const workRecords = modelRecords(catalogueRows(), "gemma", NOW, [], work.id)
  for (const route of ["maxrouter-gemma", "multiverse-gemma"]) {
    // Exact slot-1 expectation: slot 1's ui3 lists.
    expect(projectModelRecords(slot1Records, route, NOW, first.id))
      .toHaveLength(1)
    // No expected account (slot 1 missing/disabled at the wrapper):
    // exact failure for every account's ui3, no active fallback.
    expect(projectModelRecords(slot1Records, route, NOW)).toEqual([])
    expect(projectModelRecords(workRecords, route, NOW)).toEqual([])
    // Another (e.g. active) account's expectation never binds slot 1,
    // and slot 1's expectation never binds the other account.
    expect(projectModelRecords(slot1Records, route, NOW, work.id))
      .toEqual([])
    expect(projectModelRecords(workRecords, route, NOW, first.id))
      .toEqual([])
  }
  // Per-account route still binds its own account with no expectation.
  expect(projectModelRecords(workRecords,
    `maxrouter-gemma--${work.id}`, NOW)).toHaveLength(1)
  // Bare site route remains the unscoped ui2 surface.
  expect(projectModelRecords(slot1Records, "gemma", NOW)).toEqual([])
})

test("DSH bridge: unsuffixed route parses as slot 1 and binds no account by default", () => {
  const { first, work } = fixtureRegistry()
  expect(providerRoute("maxrouter-gemma"))
    .toEqual({ site: "gemma", accountId: null, slot: 1, legacy: false })
  expect(providerRoute("multiverse-gemma"))
    .toEqual({ site: "gemma", accountId: null, slot: 1, legacy: true })
  const ui3 = (accountId) => {
    const identity = createAccountModelIdentity({
      accountSlot: accountId, site: "gemma", value: "model-x",
      name: "Model X" })
    return { id: identity.id, name: "Model X",
      identity: { site: "gemma", mode: null, modality: null,
        provider: null, value: "model-x", accountId } }
  }
  const catalog = [ui3(first.id), ui3(work.id)]
  // No adapter-resolved slot-1 account: no ui3 binds (exact failure,
  // never the active account's row).
  expect(() => listedModelInfos("maxrouter-gemma", catalog, NOW))
    .toThrow("BROWSER_CATALOGUE_EMPTY")
  expect(() => resolvedModelFromCatalog(
    "maxrouter-gemma", catalog[0].id, catalog, NOW))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
  // Resolved slot 1 binds only slot 1's ui3, even with Work active.
  const listed = listedModelInfos("maxrouter-gemma", catalog, NOW, first.id)
  expect(listed.map((entry) => entry.id)).toEqual([catalog[0].id])
  expect(resolvedModelFromCatalog(
    "multiverse-gemma", catalog[0].id, catalog, NOW, first.id).id)
    .toBe(catalog[0].id)
  expect(() => resolvedModelFromCatalog(
    "maxrouter-gemma", catalog[1].id, catalog, NOW, first.id))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
})

// Adapter behaviour needs the pinned @deepseek-ai packages (CI DSH
// job); only that exact absence skips, like the DSH contract tests.
async function loadDshAdapter() {
  try {
    return await import("../../integrations/deepseek-harness/index.ts")
  } catch (error) {
    const missing = /@deepseek-ai\//.test(String(error?.message ?? error))
      && (error?.code === "ERR_MODULE_NOT_FOUND"
        || /Cannot find (package|module)/.test(String(error?.message ?? "")))
    if (missing
      && process.env.MAXROUTER_REQUIRE_DSH_ADAPTER !== "1") return null
    throw error
  }
}
const adapterModule = await loadDshAdapter()

test.skipIf(!adapterModule)(
  "DSH adapter: slot-1 route resolves slot 1, missing/disabled fails exactly", async () => {
    const { first, work } = fixtureRegistry()
    const entry = (account, extra) => ({
      accountId: account.id, slot: account.slot, enabled: true,
      active: false, state: "connected", ...extra })
    const harnessFor = (accounts, calls) => ({
      listSites: () => [{ id: "gemma", mappingReady: true,
        connectionConfigured: true, accounts }],
      models: async (request) => {
        calls.push(request)
        const identity = createAccountModelIdentity({
          accountSlot: request.account, site: "gemma",
          value: "model-x", name: "Model X" })
        return { site: "gemma", models: [{ id: identity.id,
          name: "Model X",
          identity: { site: "gemma", mode: null, modality: null,
            provider: null, value: "model-x",
            accountId: request.account } }] }
      },
      chat: async () => ({ text: "hi" }),
      lastDiscoveryError: () => null,
      dispose: async () => {} })
    // Work (slot 2) is active; the slot-1 route still reads slot 1.
    const calls = []
    const adapter = new adapterModule.MaxRouterBrowserAdapter(
      harnessFor([entry(first), entry(work, { active: true })], calls))
    const listed = await adapter.listModels("maxrouter-gemma")
    expect(listed).toHaveLength(1)
    expect(calls).toEqual([{ site: "gemma", account: first.id }])
    // Slot 1 absent: exact gate, zero discovery, no active fallback.
    const absentCalls = []
    const absent = new adapterModule.MaxRouterBrowserAdapter(
      harnessFor([entry(work, { active: true })], absentCalls))
    expect(await absent.listModels("maxrouter-gemma")).toEqual([])
    const absentError = await absent
      .resolveModel("multiverse-gemma", "ui3-x").catch((e) => e)
    expect(absentError.code).toBe("MAXROUTER_BROWSER_ACCOUNT_NOT_FOUND")
    expect(absentCalls).toEqual([])
    // Slot 1 disabled: exact disabled gate, zero discovery.
    const disabledCalls = []
    const disabled = new adapterModule.MaxRouterBrowserAdapter(
      harnessFor([entry(first, { enabled: false }),
        entry(work, { active: true })], disabledCalls))
    expect(await disabled.listModels("maxrouter-gemma")).toEqual([])
    const disabledError = await disabled
      .resolveModel("maxrouter-gemma", "ui3-x").catch((e) => e)
    expect(disabledError.code).toBe("MAXROUTER_BROWSER_ACCOUNT_DISABLED")
    expect(disabledCalls).toEqual([])
  })
