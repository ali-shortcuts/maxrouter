import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { modelRecords, testedFlagsOf, UNTESTED_FLAGS } from "../../src/browser/provider.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { modelIdFor } from "../../src/browser/model-identity.mjs"

// WAVE5-12 (H4/M1): tested/tool capability honesty must not be
// forgeable at the harness or provider seam, and unattributed status
// must not leak another namespace's checkpoint detail.


// Isolated-profile behaviour is the subject here; existing-browser
// is the default Connect path, so fixture sites opt in explicitly.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-honesty-"))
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

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const flagsAt = (level, extra = {}) => ({
  level,
  listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? NOW + HOUR : null,
  ...extra
})
const UNTESTED = { ...UNTESTED_FLAGS }

// Every forged/inconsistent variant must read as untested, never as a
// partial or upgraded claim.
const FORGED = [
  ["level above L5", flagsAt(5, { level: 6 })],
  ["level far above L5", flagsAt(5, { level: 99 })],
  ["level below -1", flagsAt(-1, { level: -2 })],
  ["non-integer level", flagsAt(4, { level: 4.5 })],
  ["string level", flagsAt(4, { level: "4" })],
  ["L5 without codingLoop", flagsAt(5, { codingLoop: false })],
  ["L5 without codingAgentClaim", flagsAt(5, { codingAgentClaim: false })],
  ["L4 claiming codingLoop", flagsAt(4, { codingLoop: true })],
  ["L4 claiming codingAgentClaim", flagsAt(4, { codingAgentClaim: true })],
  ["L3 claiming toolCallClaim", flagsAt(3, { toolCallClaim: true })],
  ["L3 claiming toolMarker", flagsAt(3, { toolMarker: true })],
  ["L2 claiming continues", flagsAt(2, { continues: true })],
  ["L2 without answers", flagsAt(2, { answers: false })],
  ["L1 claiming answers", flagsAt(1, { answers: true })],
  ["L0 claiming selectable", flagsAt(0, { selectable: true })],
  ["untested claiming listed", flagsAt(-1, { listed: true })],
  ["expired L4", flagsAt(4, { expiresAt: NOW - 1 })],
  ["expiry exactly now", flagsAt(4, { expiresAt: NOW })],
  ["far-future expiry beyond any claim TTL", flagsAt(5, { expiresAt: NOW + 10 * 365 * 24 * HOUR })],
  ["string expiry", flagsAt(4, { expiresAt: String(NOW + HOUR) })],
  ["null expiry at L4", flagsAt(4, { expiresAt: null })],
  ["expiry on untested", flagsAt(-1, { expiresAt: NOW + HOUR })],
  ["repairAssisted below L4", flagsAt(2, { repairAssisted: true })],
  ["repairAssisted non-boolean", flagsAt(4, { repairAssisted: "yes" })],
  ["failed coexisting with L5 claim", flagsAt(5, { failed: true })],
  ["failed coexisting with L4 claim", flagsAt(4, { failed: true })],
  ["failed non-boolean", flagsAt(3, { failed: "yes" })],
  ["unknown extra key", flagsAt(4, { nativeTools: true })],
  ["missing flag key", (() => { const f = flagsAt(4); delete f.codingLoop; return f })()],
  ["truthy non-boolean flag", flagsAt(4, { toolCallClaim: 1 })]
]

test("provider testedFlagsOf: forged/inconsistent flags read untested, valid flags pass", () => {
  for (const [label, flags] of FORGED)
    expect(testedFlagsOf({ modelTestFlags: flags }, NOW), label).toEqual(UNTESTED)
  expect(testedFlagsOf({ modelTestFlags: flagsAt(-1) }, NOW)).toEqual(flagsAt(-1))
  expect(testedFlagsOf({ modelTestFlags: flagsAt(3, { failed: true }) }, NOW))
    .toEqual(flagsAt(3, { failed: true }))
  expect(testedFlagsOf({ modelTestFlags: flagsAt(4, { repairAssisted: true }) }, NOW))
    .toEqual(flagsAt(4, { repairAssisted: true }))
  expect(testedFlagsOf({ modelTestFlags: flagsAt(5) }, NOW)).toEqual(flagsAt(5))
  expect(testedFlagsOf({}, NOW)).toEqual(UNTESTED)
  expect(testedFlagsOf({ modelTestFlags: null }, NOW)).toEqual(UNTESTED)
})

test("harness models(): runtime-row flags are fully validated, forged reads untested", async () => {
  const rows = new Map()
  FORGED.forEach(([label, flags], index) =>
    rows.set(`forged-${index}`, { id: `forged-${index}`, name: label, modelTestFlags: flags }))
  rows.set("valid-l4", { id: "valid-l4", name: "Valid L4", modelTestFlags: flagsAt(4) })
  rows.set("valid-l5", { id: "valid-l5", name: "Valid L5", tested: flagsAt(5) })
  rows.set("no-flags", { id: "no-flags", name: "No Flags" })
  const harness = new BrowserHarness({
    connections: { gemma: newProfileId() }, now: () => NOW,
    runtimeFactory: () => ({ models: async () => rows, dispose: async () => {} })
  })
  try {
    const listed = await harness.models({ site: "gemma" })
    const byId = Object.fromEntries(listed.models.map((model) => [model.id, model]))
    FORGED.forEach(([label], index) => {
      expect(byId[`forged-${index}`].tested, label).toEqual(UNTESTED)
      expect(byId[`forged-${index}`].modelTestFlags, label).toEqual(UNTESTED)
    })
    expect(byId["valid-l4"].tested).toEqual(flagsAt(4))
    expect(byId["valid-l5"].tested).toEqual(flagsAt(5))
    expect(byId["no-flags"].tested).toEqual(UNTESTED)
  } finally { await harness.dispose() }
})

test("provider modelRecords: tool_call follows the validated tested state, never hardcoded", () => {
  // Scoped identities only: a scopeless row has no exact identity,
  // so its flags can never tool-claim it (C17 in provider.mjs).
  const row = (value, name, extra = {}) => {
    const identity = { site: "gemma", value }
    const id = modelIdFor(identity)
    return [id, { id, name, identity, ...extra }]
  }
  const rows = [
    row("plain", "Plain Model"),
    row("l3", "Continues", { modelTestFlags: flagsAt(3) }),
    row("l4", "Tool Proven", { modelTestFlags: flagsAt(4) }),
    row("l5", "Coding Proven", { modelTestFlags: flagsAt(5) }),
    row("forged-l5", "Forged", { modelTestFlags: flagsAt(5, { expiresAt: NOW - 1 }) }),
    row("inflated-l1", "Inflated", { modelTestFlags: flagsAt(1, { toolCallClaim: true, toolMarker: true }) })
  ]
  const records = modelRecords(new Map(rows), "gemma", NOW)
  const byValue = Object.fromEntries(rows.map(([id, entry]) =>
    [entry.identity.value, records[id]]))
  expect(byValue.plain.tool_call).toBe(false)
  expect(byValue.plain.tested).toEqual(UNTESTED)
  expect(byValue.l3.tool_call).toBe(false)
  expect(byValue.l4.tool_call).toBe(true)
  expect(byValue.l5.tool_call).toBe(true)
  expect(byValue["forged-l5"].tool_call).toBe(false)
  expect(byValue["forged-l5"].tested).toEqual(UNTESTED)
  expect(byValue["inflated-l1"].tool_call).toBe(false)
  expect(byValue["inflated-l1"].tested).toEqual(UNTESTED)
})

test("status unattributed: aggregates only, no other namespace checkpoint detail", async () => {
  const profile = newProfileId()
  const checkpointId = "123e4567-e89b-42d3-a456-426614174000"
  const agentHash = digest("planner")
  const checkpoint = {
    checkpointId, siteId: "gemma", modelId: "ui-secret-model", phase: "paused-challenge",
    sequence: 7, createdAt: NOW - 2000, updatedAt: NOW - 1000, expiresAt: NOW + HOUR,
    profileHash: digest(`profile\0gemma\0${profile}`),
    conversationKeyHash: digest(`conversation\0${agentHash}\0session-1`),
    agentHash: digest(`agent\0${agentHash}`),
    history: { messageCount: 5, answerCount: 2 },
    pendingToolCall: { name: "read_secret_file" },
    parentCheckpointId: null, lastErrorCode: "BROWSER_CAPTCHA_REQUIRED",
    stall: { kind: "challenge", atPhase: "during-generation", dispatchState: "uncertain", since: NOW - 900, deadline: NOW + HOUR }
  }
  let loads = 0
  const store = {
    list: async () => [
      { checkpointId, corrupt: false, phase: "paused-challenge", modelId: checkpoint.modelId, sequence: 7, updatedAt: checkpoint.updatedAt, expiresAt: checkpoint.expiresAt, expired: false, parentCheckpointId: null },
      { checkpointId: null, corrupt: true, phase: null }
    ],
    load: async () => { loads++; return checkpoint }
  }
  const harness = new BrowserHarness({
    connections: { gemma: profile }, checkpointStore: store, now: () => NOW,
    runtimeFactory: () => ({ dispose: async () => {} })
  })
  try {
    const aggregate = await harness.status({ site: "gemma" })
    expect(aggregate.attributed).toBe(false)
    expect(aggregate.checkpoint).toBeNull()
    expect(aggregate.stall).toBeNull()
    expect(aggregate.checkpoints).toEqual({
      total: 2, corrupt: 1, expired: 0, byPhase: { "paused-challenge": 1 }
    })
    // No checkpoint detail is even loaded for an unattributed caller.
    expect(loads).toBe(0)
    const serialized = JSON.stringify(aggregate)
    for (const leaked of [checkpointId, "ui-secret-model", "read_secret_file"])
      expect(serialized).not.toContain(leaked)
    // The attributed owner still sees the exact checkpoint and stall.
    const exact = await harness.status({ site: "gemma", conversationId: "session-1", agent: "planner" })
    expect(exact.checkpoint.checkpointId).toBe(checkpointId)
    expect(exact.checkpoint.pendingToolCall).toEqual({ name: "read_secret_file" })
    expect(exact.stall).toMatchObject({ kind: "challenge", checkpointId })
  } finally { await harness.dispose() }
})
