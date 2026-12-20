import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { modelRecords, UNTESTED_FLAGS } from "../../src/browser/provider.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import { optionsForSite } from "../../src/browser/config.mjs"
import { modelIdFor } from "../../src/browser/model-identity.mjs"
import {
  TOOL_OPT_IN_ACK, TOOL_OPT_IN_SUFFIX, MAX_TOOL_OPT_IN_TTL_MS,
  DEFAULT_TOOL_OPT_IN_TTL_MS, normalizeToolOptIns, activeToolOptIn,
  createToolOptIn, revokeToolOptIn, toolOptInGuidance
} from "../../src/browser/model-tests.mjs"
import { projectModelRecords } from "../../index.mjs"
import { modelsFrom } from "../../opencode2.mjs"

// WAVE8B-1: owner symptom — website models answer chat in OpenCode but
// cannot read/build the project. Root cause: tool_call is the L4 tested
// claim only, no live L4 evidence exists, so it projects false and the
// host (capabilities.tools) never offers tools. The fix is an explicit
// owner opt-in per exact scoped model identity that offers tools while
// labelling the model honestly as untested. It never upgrades a tier.

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const identity = { site: "duckai", mode: null, modality: null, provider: null, value: "model-a" }
const ID = modelIdFor(identity)
const OTHER_ID = modelIdFor({ ...identity, value: "model-b" })
const flagsAt = (level, extra = {}) => ({
  level,
  listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? NOW + HOUR : null,
  ...extra
})
const row = (extra = {}) => new Map([[ID, {
  id: ID, name: "Model A", identity, ...extra
}]])
const optIn = (extra = {}) => ({
  modelId: ID, acknowledged: TOOL_OPT_IN_ACK,
  issuedAt: NOW - HOUR, expiresAt: NOW + 7 * DAY, ...extra
})

test("root cause: without L4 evidence or opt-in, tools are never offered", () => {
  const records = modelRecords(row(), "duckai", NOW)
  expect(records[ID].tool_call).toBe(false)
  expect(records[ID].toolOptIn).toBeUndefined()
  const [projected] = projectModelRecords(records, "duckai", NOW)
  expect(projected.name).toBe("Model A · untested")
  expect(projected.tool_call).toBe(false)
  expect(modelsFrom(records, "duckai", NOW)[0].capabilities.tools).toBe(false)
})

test("active owner opt-in offers tools, labelled untested, tier unchanged", () => {
  const records = modelRecords(row(), "duckai", NOW, [optIn()])
  expect(records[ID].tool_call).toBe(true)
  expect(records[ID].tested).toEqual({ ...UNTESTED_FLAGS })
  expect(records[ID].toolOptIn).toEqual(optIn())
  const [projected] = projectModelRecords(records, "duckai", NOW)
  expect(projected.name).toBe(`Model A${TOOL_OPT_IN_SUFFIX}`)
  expect(TOOL_OPT_IN_SUFFIX).toBe(" · tools untested (owner enabled)")
  expect(projected.tool_call).toBe(true)
  expect(projected.tested).toEqual({ ...UNTESTED_FLAGS })
  expect(projected.toolOptIn).toEqual(optIn())
  const [host] = modelsFrom(records, "duckai", NOW)
  expect(host.capabilities.tools).toBe(true)
  expect(host.name).toEndWith("tools untested (owner enabled)")
  // Re-projecting a projected record is idempotent (no suffix stacking).
  const [again] = projectModelRecords({ [ID]: projected }, "duckai", NOW)
  expect(again.name).toBe(projected.name)
  expect(again.tool_call).toBe(true)
})

test("opt-in beside L2/L3 proof keeps both facts in the label", () => {
  for (const [level, label] of [[2, "answers proven (L2)"], [3, "continuation proven (L3)"]]) {
    const records = modelRecords(row({ modelTestFlags: flagsAt(level) }), "duckai", NOW, [optIn()])
    expect(records[ID].tool_call).toBe(true)
    expect(records[ID].tested.level).toBe(level)
    expect(records[ID].tested.toolCallClaim).toBe(false)
    const [projected] = projectModelRecords(records, "duckai", NOW)
    expect(projected.name).toBe(`Model A · ${label}${TOOL_OPT_IN_SUFFIX}`)
    const [again] = projectModelRecords({ [ID]: projected }, "duckai", NOW)
    expect(again.name).toBe(projected.name)
  }
})

test("opt-in is bound to the exact scoped identity, nothing else", () => {
  // Another model, and the same value under another mode, stay off.
  expect(modelRecords(row(), "duckai", NOW, [optIn({ modelId: OTHER_ID })])[ID].tool_call).toBe(false)
  const arenaChat = modelIdFor({ site: "arena", mode: "Chat", modality: "Text", provider: null, value: "model-a" })
  expect(arenaChat).not.toBe(ID)
  expect(activeToolOptIn([optIn()], arenaChat, NOW)).toBeNull()
  // A legacy ui- id is not an exact identity and never validates.
  expect(() => normalizeToolOptIns([optIn({ modelId: `ui-${"a".repeat(32)}` })])).toThrow()
  expect(activeToolOptIn([optIn({ modelId: `ui-${"a".repeat(32)}` })], ID, NOW)).toBeNull()
})

test("expiry, future issue and revoke all fail closed to tools-off", () => {
  const inactive = [
    optIn({ issuedAt: NOW - 8 * DAY, expiresAt: NOW - 1 }),
    optIn({ expiresAt: NOW }),
    optIn({ issuedAt: NOW + HOUR, expiresAt: NOW + 8 * DAY }),
    { modelId: ID, revoked: true }
  ]
  for (const entry of inactive) {
    expect(activeToolOptIn([entry], ID, NOW)).toBeNull()
    expect(modelRecords(row(), "duckai", NOW, [entry])[ID].tool_call).toBe(false)
  }
  expect(revokeToolOptIn([optIn(), optIn({ modelId: OTHER_ID })], ID))
    .toEqual([optIn({ modelId: OTHER_ID })])
  expect(activeToolOptIn(revokeToolOptIn([optIn()], ID), ID, NOW)).toBeNull()
})

test("forged opt-in config fails closed at validation and projection", () => {
  const forged = [
    "enable tools (untested)",
    [optIn({ acknowledged: "enable tools" })],
    [optIn({ acknowledged: "Enable tools (untested)" })],
    [optIn({ acknowledged: true })],
    [optIn({ nativeTools: true })],
    [optIn({ level: 4 })],
    [optIn(), optIn()],
    [optIn(), { modelId: ID, revoked: true }],
    [optIn({ expiresAt: NOW - HOUR })],
    [optIn({ issuedAt: NOW, expiresAt: NOW + MAX_TOOL_OPT_IN_TTL_MS + 1 })],
    [optIn({ issuedAt: "now" })],
    [optIn({ expiresAt: Number.POSITIVE_INFINITY })],
    [optIn({ modelId: "model-a" })],
    Array.from({ length: 65 }, (_, i) => optIn({ modelId: modelIdFor({ ...identity, value: `m-${i}` }) })),
    [null], [[]], [42]
  ]
  for (const raw of forged) {
    expect(() => normalizeToolOptIns(raw)).toThrow()
    expect(() => validateOptions({ toolOptIns: raw })).toThrow()
    expect(activeToolOptIn(raw, ID, NOW)).toBeNull()
    expect(modelRecords(row(), "duckai", NOW, raw)[ID].tool_call).toBe(false)
  }
  // Well-formed but expired is structurally valid config: chat keeps
  // working, tools simply stay off (no bricked provider at expiry).
  const expired = [optIn({ issuedAt: NOW - 8 * DAY, expiresAt: NOW - DAY })]
  expect(() => validateOptions({ toolOptIns: expired })).not.toThrow()
  expect(normalizeToolOptIns(expired)).toEqual(expired)
})

test("host projection re-validates: forged row opt-in proves nothing", () => {
  const base = { id: ID, name: "Model A", identity, tool_call: true }
  const forgedRows = [
    { ...base, toolOptIn: optIn({ modelId: OTHER_ID }) },
    { ...base, toolOptIn: optIn({ acknowledged: "yes" }) },
    { ...base, toolOptIn: optIn({ issuedAt: NOW - 8 * DAY, expiresAt: NOW - 1 }) },
    { ...base, toolOptIn: { ...optIn(), level: 4 } },
    { ...base, tool_call: false, toolOptIn: optIn() },
    { ...base }
  ]
  for (const entry of forgedRows) {
    const [projected] = projectModelRecords({ [ID]: entry }, "duckai", NOW)
    expect(projected.tool_call).toBe(false)
    expect(projected.name).toBe("Model A · untested")
    expect(projected.toolOptIn).toBeUndefined()
    expect(projected.tested).toEqual({ ...UNTESTED_FLAGS })
  }
})

test("recorded marker failure outranks opt-in; L4 proof outranks both", () => {
  const failed = modelRecords(
    row({ modelTestFlags: flagsAt(3, { failed: true }) }), "duckai", NOW, [optIn()])
  expect(failed[ID].tool_call).toBe(false)
  expect(failed[ID].toolOptIn).toBeUndefined()
  const [failedProjected] = projectModelRecords(failed, "duckai", NOW)
  expect(failedProjected.name).toBe("Model A · tool marker failed")
  expect(failedProjected.tool_call).toBe(false)

  const proven = modelRecords(
    row({ modelTestFlags: flagsAt(4) }), "duckai", NOW,
    [optIn({ issuedAt: NOW - 8 * DAY, expiresAt: NOW - 1 })])
  expect(proven[ID].tool_call).toBe(true)
  expect(proven[ID].toolOptIn).toBeUndefined()
  const [provenProjected] = projectModelRecords(proven, "duckai", NOW)
  expect(provenProjected.name).toBe("Model A · tool marker proven (L4)")
  expect(provenProjected.tool_call).toBe(true)
})

test("createToolOptIn mints the exact acknowledgement with bounded expiry", () => {
  const entry = createToolOptIn({ modelId: ID, now: NOW })
  expect(entry).toEqual({
    modelId: ID, acknowledged: "enable tools (untested)",
    issuedAt: NOW, expiresAt: NOW + DEFAULT_TOOL_OPT_IN_TTL_MS
  })
  expect(DEFAULT_TOOL_OPT_IN_TTL_MS).toBe(7 * DAY)
  expect(MAX_TOOL_OPT_IN_TTL_MS).toBe(30 * DAY)
  expect(() => createToolOptIn({ modelId: ID, now: NOW, ttlMs: MAX_TOOL_OPT_IN_TTL_MS + 1 })).toThrow()
  expect(() => createToolOptIn({ modelId: "model-a", now: NOW })).toThrow()
})

test("config file opt-ins flow through optionsForSite; overrides replace", async () => {
  const previous = [process.env.MAXROUTER_CONFIG_DIR, process.env.MULTIVERSE_CONFIG_DIR]
  const root = await mkdtemp(join(tmpdir(), "maxrouter-tool-opt-in-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  delete process.env.MULTIVERSE_CONFIG_DIR
  try {
    await writeFile(join(root, "browser.json"), JSON.stringify({
      sites: { duckai: { toolOptIns: [optIn()] } }
    }))
    expect(optionsForSite("duckai").toolOptIns).toEqual([optIn()])
    expect(optionsForSite("duckai", { toolOptIns: [] }).toolOptIns).toEqual([])
    await writeFile(join(root, "browser.json"), JSON.stringify({
      sites: { duckai: { toolOptIns: [optIn({ acknowledged: "yes" })] } }
    }))
    expect(() => optionsForSite("duckai")).toThrow()
  } finally {
    ;[process.env.MAXROUTER_CONFIG_DIR, process.env.MULTIVERSE_CONFIG_DIR] = previous
    if (previous[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    if (previous[1] === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    await rm(root, { recursive: true, force: true })
  }
})

test("guidance names the state, the opt-in snippet and the guided L4 path", () => {
  const untested = toolOptInGuidance({ site: "duckai", modelId: ID, level: -1, now: NOW })
  expect(untested.state).toBe("untested")
  expect(untested.toolsOffered).toBe(false)
  expect(untested.suffix).toBe(" · untested")
  expect(untested.configExample).toEqual({
    sites: { duckai: { toolOptIns: [createToolOptIn({ modelId: ID, now: NOW })] } }
  })
  expect(untested.guidance).toContain("enable tools (untested)")
  expect(untested.guidance).toContain("L4")
  expect(untested.guidance).toContain("upTo: 4")
  expect(untested.guidance).toContain("never retried")
  expect(untested.guidance).toContain("does not make the model tested")

  const enabled = toolOptInGuidance({
    site: "duckai", modelId: ID, level: 2, optIns: [optIn()], now: NOW })
  expect(enabled.state).toBe("owner-enabled-untested")
  expect(enabled.toolsOffered).toBe(true)
  expect(enabled.suffix).toContain("tools untested (owner enabled)")

  const proven = toolOptInGuidance({ site: "duckai", modelId: ID, level: 4, now: NOW })
  expect(proven.state).toBe("proven-l4")
  expect(proven.toolsOffered).toBe(true)
  expect(proven.guidance).toContain("remove")

  const failed = toolOptInGuidance({
    site: "duckai", modelId: ID, level: 3, failed: true, optIns: [optIn()], now: NOW })
  expect(failed.state).toBe("failed")
  expect(failed.toolsOffered).toBe(false)
  expect(() => toolOptInGuidance({ site: "nope", modelId: ID, level: -1, now: NOW })).toThrow()
  expect(() => toolOptInGuidance({ site: "duckai", modelId: "model-a", level: -1, now: NOW })).toThrow()
})
