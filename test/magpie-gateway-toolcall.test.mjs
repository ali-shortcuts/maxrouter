import { test, expect } from "bun:test"
import { modelRecords } from "../src/browser/provider.mjs"
import { modelIdFor } from "../src/browser/model-identity.mjs"
import { TOOL_OPT_IN_ACK } from "../src/browser/model-tests.mjs"
import { projectModelRecords } from "../index.mjs"
import { modelsFrom } from "../opencode2.mjs"

// Magpie gateway honesty: the host's plugin-models normalization
// (hooked() in Magpie's plugin host) copies reasoning/attachment/
// modalities into capabilities but NOT the flat tool_call field, and
// the gateway defaults a missing capabilities.toolcall to true
// (toolcall: m.tool_call ?? true on the models.dev/config paths).
// A record carrying only flat tool_call:false therefore still
// advertises tool_call:true in the gateway for an untested model.
// Every Magpie-facing record must carry explicit
// capabilities.toolcall (and tools) mirroring the validated
// boolean: false unless validated L4+ proof or a live labelled
// owner opt-in for that exact identity.

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const identity = { site: "duckai", mode: null, modality: null, provider: null, value: "model-a" }
const ID = modelIdFor(identity)
const flagsAt = (level, extra = {}) => ({
  level,
  listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? NOW + HOUR : null,
  ...extra
})
const row = (extra = {}) => new Map([[ID, { id: ID, name: "Model A", identity, ...extra }]])
const optIn = {
  modelId: ID, acknowledged: TOOL_OPT_IN_ACK,
  issuedAt: NOW - HOUR, expiresAt: NOW + 7 * DAY
}

// Magpie host normalization for a provider.models hook entry, then
// the gateway default: missing toolcall reads as true.
function gatewayToolcall(m) {
  const caps = m.capabilities && typeof m.capabilities === "object" ? m.capabilities : {}
  const more = {}
  if (caps.reasoning === undefined && typeof m.reasoning === "boolean") more.reasoning = m.reasoning
  if (caps.attachment === undefined && typeof m.attachment === "boolean") more.attachment = m.attachment
  const merged = { ...caps, ...more }
  return merged.toolcall ?? merged.tools ?? true
}

function expectGateway(records, expected) {
  const list = Array.isArray(records) ? records : Object.values(records)
  expect(list.length).toBeGreaterThan(0)
  for (const m of list) {
    expect(m.tool_call).toBe(expected)
    expect(m.capabilities?.toolcall).toBe(expected)
    expect(m.capabilities?.tools).toBe(expected)
    expect(gatewayToolcall(m)).toBe(expected)
  }
}

test("untested/L3/forged models never advertise gateway tool_call", () => {
  for (const extra of [
    {},
    { modelTestFlags: flagsAt(3) },
    { modelTestFlags: flagsAt(3, { failed: true }) },
    { tool_call: true },
    { capabilities: { toolcall: true, tools: true } },
    { modelTestFlags: flagsAt(4, { expiresAt: NOW - 1 }) }
  ]) {
    const records = modelRecords(row(extra), "duckai", NOW)
    expectGateway(records, false)
    expectGateway(projectModelRecords(records, "duckai", NOW), false)
    // OpenCode 2.x face: same boolean in every spelling a host reads.
    const [host] = modelsFrom(records, "duckai", NOW)
    expect(host.capabilities.tools).toBe(false)
    expect(host.capabilities.toolcall).toBe(false)
    expect(host.tool_call).toBe(false)
    expect(gatewayToolcall(host)).toBe(false)
  }
  // Forged row straight into the host projection (no provider pass).
  const [projected] = projectModelRecords(
    { [ID]: { id: ID, name: "Model A", identity, tool_call: true,
      capabilities: { toolcall: true, tools: true } } }, "duckai", NOW)
  expectGateway([projected], false)
})

test("L4 proof and live owner opt-in advertise gateway tool_call, labelled", () => {
  const proven = modelRecords(row({ modelTestFlags: flagsAt(4) }), "duckai", NOW)
  expectGateway(proven, true)
  expectGateway(projectModelRecords(proven, "duckai", NOW), true)
  const [hostProven] = modelsFrom(proven, "duckai", NOW)
  expect(hostProven.capabilities.toolcall).toBe(true)
  expect(hostProven.tool_call).toBe(true)

  const opted = modelRecords(row(), "duckai", NOW, [optIn])
  expectGateway(opted, true)
  const [projected] = projectModelRecords(opted, "duckai", NOW)
  expectGateway([projected], true)
  expect(projected.toolOptIn).toEqual(optIn)
  expect(projected.tested.level).toBe(-1)
  // Re-projection stays idempotent and keeps the explicit boolean.
  expectGateway(projectModelRecords({ [ID]: projected }, "duckai", NOW), true)
})
