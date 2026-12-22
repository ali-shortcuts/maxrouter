import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { modelRecords } from "../src/browser/provider.mjs"
import { modelIdFor } from "../src/browser/model-identity.mjs"
import { TOOL_OPT_IN_ACK } from "../src/browser/model-tests.mjs"
import { projectModelRecords } from "../index.mjs"
import { modelsFrom } from "../opencode2.mjs"

// Magpie gateway tool_call is a HOST limitation, proven live against
// Magpie 0.1.6914 (2026-12-21): its plugin-host summary map forwards
// reasoning/image/inputs/outputs/temperature from a provider.models
// record but no toolcall field at all, so the gateway defaults every
// chat model to tool_call:true + supported_parameters
// [tools, tool_choice] whatever the plugin sends — flat tool_call,
// capabilities.toolcall/tools, supported_parameters:[], every other
// spelling, even a complete OpenCode Model object (stub-plugin
// experiment, 13 variants, all gateway-true; reasoning:true was
// honoured as the control). The plugin cannot fix the gateway flag;
// what it must do is (a) keep sending the explicit validated boolean
// in every spelling hosts read, so OpenCode and a fixed Magpie see
// the truth, and (b) never claim the Magpie gateway flag is honest.
// Docs must state the host limitation plainly.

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

// Magpie 0.1.6914 plugin-host summary of one provider.models record,
// reduced to the fields the gateway tool flag could read: reasoning
// is forwarded, toolcall/tools/tool_call are dropped entirely, and
// the gateway then defaults tool_call to true.
function magpieGatewayToolcall(m) {
  const summary = { reasoning: !!m.capabilities?.reasoning }
  return summary.toolcall ?? true
}

function expectPluginFields(records, expected) {
  const list = Array.isArray(records) ? records : Object.values(records)
  expect(list.length).toBeGreaterThan(0)
  for (const m of list) {
    expect(m.tool_call).toBe(expected)
    expect(m.capabilities?.toolcall).toBe(expected)
    expect(m.capabilities?.tools).toBe(expected)
    // Host limitation, not a plugin claim: the gateway still reads
    // true until Magpie forwards toolcall in its host summary.
    expect(magpieGatewayToolcall(m)).toBe(true)
  }
}

test("untested/L3/forged models carry explicit tool_call:false in every spelling", () => {
  for (const extra of [
    {},
    { modelTestFlags: flagsAt(3) },
    { modelTestFlags: flagsAt(3, { failed: true }) },
    { tool_call: true },
    { capabilities: { toolcall: true, tools: true } },
    { modelTestFlags: flagsAt(4, { expiresAt: NOW - 1 }) }
  ]) {
    const records = modelRecords(row(extra), "duckai", NOW)
    expectPluginFields(records, false)
    expectPluginFields(projectModelRecords(records, "duckai", NOW), false)
    // OpenCode 2.x face: same boolean in every spelling a host reads.
    const [host] = modelsFrom(records, "duckai", NOW)
    expect(host.capabilities.tools).toBe(false)
    expect(host.capabilities.toolcall).toBe(false)
    expect(host.tool_call).toBe(false)
  }
  // Forged row straight into the host projection (no provider pass).
  const [projected] = projectModelRecords(
    { [ID]: { id: ID, name: "Model A", identity, tool_call: true,
      capabilities: { toolcall: true, tools: true } } }, "duckai", NOW)
  expectPluginFields([projected], false)
})

test("L4 proof and live owner opt-in carry explicit tool_call:true, labelled", () => {
  const proven = modelRecords(row({ modelTestFlags: flagsAt(4) }), "duckai", NOW)
  expectPluginFields(proven, true)
  expectPluginFields(projectModelRecords(proven, "duckai", NOW), true)
  const [hostProven] = modelsFrom(proven, "duckai", NOW)
  expect(hostProven.capabilities.toolcall).toBe(true)
  expect(hostProven.tool_call).toBe(true)

  const opted = modelRecords(row(), "duckai", NOW, [optIn])
  expectPluginFields(opted, true)
  const [projected] = projectModelRecords(opted, "duckai", NOW)
  expectPluginFields([projected], true)
  expect(projected.toolOptIn).toEqual(optIn)
  expect(projected.tested.level).toBe(-1)
  // Re-projection stays idempotent and keeps the explicit boolean.
  expectPluginFields(projectModelRecords({ [ID]: projected }, "duckai", NOW), true)
})

test("docs state the Magpie gateway tool_call host limitation, never gateway honesty", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
  for (const path of ["README.md", "CHANGELOG.md", "docs/INSTALL-MAGPIE.md"]) {
    const text = read(path)
    // The proven host behaviour, stated where users judge the flag.
    expect(text).toContain("tool_call:true")
    expect(text.toLowerCase()).toContain("host")
    expect(text).toContain("not a MaxRouter")
    // The disproven claim that explicit capabilities fix the gateway.
    expect(text).not.toContain("must never advertise gateway tools")
    expect(text).not.toContain("never defaults untested")
  }
})
