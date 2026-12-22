import { test, expect } from "bun:test"
import { projectModelRecords } from "../index.mjs"
import { modelsFrom } from "../opencode2.mjs"
import { modelIdFor, legacyModelId } from "../src/browser/model-identity.mjs"
import { UNTESTED_FLAGS } from "../src/browser/provider.mjs"

// WAVE7-11 M1+L3: host projection is a strict boundary, not a weaker
// re-derivation. Only testedFlagsOf-valid evidence (exact flag/level
// consistency, live expiry within the claim TTL cap) may label a model
// proven or enable tools; a scoped ui2- id on one of the eight sites
// must carry a scope that recomputes to it; invented limit/status/
// enabled claims never ride through.

const HOUR = 3_600_000
const flagsAt = (level, extra = {}) => ({
  level,
  listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false,
  expiresAt: level >= 0 ? Date.now() + HOUR : null,
  ...extra
})
const scopeFor = (value, site = "duckai") => site === "arena"
  ? { site, mode: "Chat", modality: "Text", value }
  : { site, value }
const entryFor = (value, extra = {}) => {
  const identity = scopeFor(value)
  const id = modelIdFor(identity)
  return { id, name: `Model ${value}`, identity, ...extra }
}
const listOf = (...entries) =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]))

test("M1: legacy {tier,marker} evidence proves nothing, however fresh", () => {
  const future = new Date(Date.now() + HOUR).toISOString()
  const forged = [
    entryFor("legacy-tier", { tool_call: true, tested: { tier: 4 } }),
    entryFor("legacy-fresh", { tool_call: true,
      tested: { tier: 4, marker: "proven", consecutiveMarkerFailures: 0, expiresAt: future } }),
    entryFor("legacy-observed", { tool_call: true,
      tested: { tier: 2, marker: "proven", expiresAt: future } }),
    entryFor("legacy-alias", { tool_call: true, evidence: { tier: 5, marker: "proven" } }),
    entryFor("legacy-noexpiry", { tool_call: true,
      capabilityEvidence: { level: 4, marker: "proven", expiresAt: null } })
  ]
  const models = modelsFrom(listOf(...forged), "duckai")
  expect(models).toHaveLength(forged.length)
  for (const model of models) {
    expect(model.name).not.toContain("untested")
    expect(model.capabilities.tools).toBe(false)
  }
  // The forged evidence itself does not ride through to the host face.
  for (const record of projectModelRecords(listOf(...forged), "duckai")) {
    expect(record.tested).toEqual({ ...UNTESTED_FLAGS })
    expect(record.modelTestFlags).toEqual({ ...UNTESTED_FLAGS })
    expect(record.evidence).toBeUndefined()
    expect(record.capabilityEvidence).toBeUndefined()
    expect(record.tool_call).toBe(false)
  }
})

test("M1: strict flags label and enable tools exactly at their level", () => {
  const entries = [
    entryFor("l5", { tool_call: true, tested: flagsAt(5) }),
    entryFor("l4", { tool_call: true, modelTestFlags: flagsAt(4) }),
    entryFor("l3", { tool_call: true, tested: flagsAt(3) }),
    entryFor("l2", { tool_call: false, tested: flagsAt(2) }),
    entryFor("l1", { tool_call: true, tested: flagsAt(1) }),
    entryFor("failed", { tool_call: true, tested: flagsAt(3, { failed: true }) }),
    entryFor("plain", { tool_call: true })
  ]
  const byName = Object.fromEntries(
    modelsFrom(listOf(...entries), "duckai").map((m) => [m.name.split(" · ")[0], m]))
  expect(byName["Model l5"].name).toBe("Model l5")
  expect(byName["Model l5"].capabilities.tools).toBe(true)
  expect(byName["Model l4"].name).toBe("Model l4")
  expect(byName["Model l4"].capabilities.tools).toBe(true)
  expect(byName["Model l3"].name).toBe("Model l3")
  expect(byName["Model l3"].capabilities.tools).toBe(false)
  expect(byName["Model l2"].name).toBe("Model l2")
  expect(byName["Model l2"].capabilities.tools).toBe(false)
  expect(byName["Model l1"].name).toBe("Model l1")
  expect(byName["Model l1"].capabilities.tools).toBe(false)
  expect(byName["Model failed"].name).toBe("Model failed")
  expect(byName["Model failed"].capabilities.tools).toBe(false)
  // Raw tool_call alone is not evidence.
  expect(byName["Model plain"].name).toBe("Model plain")
  expect(byName["Model plain"].capabilities.tools).toBe(false)
})

test("M1: expired, far-future, inconsistent or extra-key flags read untested", () => {
  const bad = [
    entryFor("expired", { tool_call: true, tested: flagsAt(4, { expiresAt: Date.now() - 1 }) }),
    entryFor("far-future", { tool_call: true,
      tested: flagsAt(5, { expiresAt: Date.now() + 365 * 24 * HOUR }) }),
    entryFor("string-expiry", { tool_call: true,
      tested: flagsAt(4, { expiresAt: new Date(Date.now() + HOUR).toISOString() }) }),
    entryFor("null-expiry", { tool_call: true, tested: flagsAt(4, { expiresAt: null }) }),
    entryFor("inflated", { tool_call: true,
      tested: flagsAt(3, { toolMarker: true, toolCallClaim: true }) }),
    entryFor("extra-key", { tool_call: true, tested: flagsAt(4, { nativeTools: true }) }),
    entryFor("failed-l4", { tool_call: true, tested: flagsAt(4, { failed: true }) }),
    // A forged modelTestFlags shadows a valid tested: no picking the
    // better-looking of two disagreeing evidence objects.
    entryFor("shadowed", { tool_call: true, tested: flagsAt(4),
      modelTestFlags: flagsAt(4, { expiresAt: Date.now() - 1 }) })
  ]
  for (const model of modelsFrom(listOf(...bad), "duckai")) {
    expect(model.name).not.toContain("untested")
    expect(model.capabilities.tools).toBe(false)
  }
  // Valid L4 evidence with tool_call withheld: label stands, tools do not.
  const [withheld] = modelsFrom(listOf(
    entryFor("withheld", { tool_call: false, tested: flagsAt(4) })), "duckai")
  expect(withheld.name).toBe("Model withheld")
  expect(withheld.capabilities.tools).toBe(false)
})

test("M1: scoped ui2- id on an eight site requires a recomputing scope", () => {
  const scopeless = `ui2-${"a".repeat(32)}`
  const dropped = modelsFrom({
    [scopeless]: { id: scopeless, name: "Forged", tool_call: true, tested: flagsAt(4) }
  }, "duckai")
  expect(dropped).toEqual([])
  // Flat value scope that recomputes exactly is verifiable and kept.
  const identity = scopeFor("flat")
  const [flat] = modelsFrom({
    [modelIdFor(identity)]: { id: modelIdFor(identity), name: "Flat",
      value: "flat", tool_call: true, tested: flagsAt(4) }
  }, "duckai")
  expect(flat.id).toBe(modelIdFor(identity))
  expect(flat.capabilities.tools).toBe(true)
  // A scope for another value/site never validates the id.
  expect(modelsFrom(listOf(entryFor("other", {
    id: modelIdFor(scopeFor("mine")), tool_call: true, tested: flagsAt(4)
  })), "duckai")).toEqual([])
  expect(modelsFrom({
    [modelIdFor(scopeFor("x", "arena"))]: {
      id: modelIdFor(scopeFor("x", "arena")), name: "Arena row",
      identity: scopeFor("x", "arena"), tool_call: true, tested: flagsAt(4) }
  }, "duckai")).toEqual([])
  // Generic (non-eight) host doubles keep their ids, but capability
  // claims on them are still strict.
  const [generic] = modelsFrom({
    [scopeless]: { id: scopeless, name: "Double", tool_call: true, tested: { tier: 4 } }
  }, "some-host-double")
  expect(generic.id).toBe(scopeless)
  expect(generic.name).toBe("Double")
  expect(generic.capabilities.tools).toBe(false)
})

test("M1: legacy id migrates only with scope; strict flags survive migration", () => {
  const identity = scopeFor("legacy-x")
  const legacy = legacyModelId("legacy-x")
  const [migrated] = modelsFrom({
    [legacy]: { id: legacy, name: "Legacy X", identity,
      tool_call: true, tested: flagsAt(4) }
  }, "duckai")
  expect(migrated.id).toBe(modelIdFor(identity))
  expect(migrated.name).toBe("Legacy X")
  expect(migrated.capabilities.tools).toBe(true)
})

test("L3: invented limit/status/enabled never reach the OpenCode face", () => {
  const entry = entryFor("limits", {
    tool_call: true, tested: flagsAt(4),
    limit: { context: 999_999_999, output: "lots" },
    status: "deprecated", enabled: false,
    attachment: true, modalities: { input: ["text", "image"], output: ["text"] }
  })
  const [model] = modelsFrom(listOf(entry), "duckai")
  expect(model.limit).toEqual({ context: 0, output: 0 })
  expect(model.status).toBe("active")
  expect(model.enabled).toBe(true)
  expect(model.capabilities).toEqual({ tools: true, toolcall: true, input: ["text"], output: ["text"] })
  expect(model.tool_call).toBe(true)
  const [record] = projectModelRecords(listOf(entry), "duckai")
  expect(record.limit).toBeUndefined()
  expect(record.status).toBeUndefined()
  expect(record.enabled).toBeUndefined()
  expect(record.attachment).toBe(false)
  expect(record.modalities).toEqual({ input: ["text"], output: ["text"] })
  // Negative/fractional/string limits are equally unknown, never coerced.
  const [weird] = modelsFrom(listOf(entryFor("weird", {
    limit: { context: -5, output: 1.5 } })), "duckai")
  expect(weird.limit).toEqual({ context: 0, output: 0 })
})

test("M1: projection is idempotent across both host faces", () => {
  const entry = entryFor("again", { tool_call: true, tested: flagsAt(4) })
  const [once] = projectModelRecords(listOf(entry), "duckai")
  const [twice] = projectModelRecords(listOf(once), "duckai")
  expect(twice.id).toBe(once.id)
  expect(twice.name).toBe(once.name)
  expect(twice.tool_call).toBe(true)
  expect(twice.tested).toEqual(once.tested)
  expect(twice.identity).toEqual({ site: "duckai", mode: null, modality: null,
    provider: null, value: "again" })
  const [model] = modelsFrom(listOf(once), "duckai")
  expect(model.name).toBe("Model again")
  expect(model.capabilities.tools).toBe(true)
})

test("display names are the exact site label; hash stays in id only", () => {
  const duck = [
    entryFor("claude-haiku", { name: "Claude Haiku 5.5" }),
    entryFor("gpt-luna", { name: "GPT-6 Luna" }),
    entryFor("gemma-31b", { name: "Gemma 4 31B" }),
    // Raw internal-hash rows (stale host picks) are never listed.
    entryFor("raw", { name: `ui-${"a".repeat(32)}` }),
    entryFor("raw2", { name: `ui2-${"b".repeat(32)}` }),
    entryFor("noname", { name: "" }),
    entryFor("trailing", { name: `Mistral Small 4 ui2-${"c".repeat(32)}` }),
    // Any run of separators before the hash token strips the same
    // (single-\s match + trim, no polynomial \s+ backtracking).
    entryFor("trailing-spaces", { name: `Mistral Small 4${" ".repeat(2000)}ui2-${"d".repeat(32)}` }),
    entryFor("trailing-tab", { name: `Mistral Small 4\tui3-${"e".repeat(32)}` })
  ]
  const records = projectModelRecords(listOf(...duck), "duckai")
  expect(records.map((r) => r.name)).toEqual([
    "Claude Haiku 5.5", "GPT-6 Luna", "Gemma 4 31B", "Mistral Small 4",
    "Mistral Small 4", "Mistral Small 4"])
  for (const record of records) {
    expect(record.id).toMatch(/^ui2-[0-9a-f]{32}$/)
    expect(record.name).not.toContain("ui2-")
    expect(record.name).not.toContain("untested")
    expect(record.tested).toEqual({ ...UNTESTED_FLAGS })
  }
  expect(modelsFrom(listOf(...duck), "duckai").map((m) => m.name))
    .toEqual(records.map((r) => r.name))
})
