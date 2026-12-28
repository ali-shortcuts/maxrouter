// Cycle 51 fixer B (provider): H50-2 foreign-site model identity,
// H50-4 contradictory dispatch/accepted flags in the provider
// sanitizers, H50-3 empty model projection false-green.
import { test, expect } from "bun:test"
import { randomUUID } from "node:crypto"
import {
  defineBrowserProvider, modelRecords,
  sanitizedArenaRouting, sanitizedGuardState
} from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { createAccountModelIdentity }
  from "../../src/browser/account-routing.mjs"
import { createToolOptIn } from "../../src/browser/model-tests.mjs"

const NOW = Date.now()
const L4 = {
  level: 4, listed: true, selectable: true, answers: true,
  continues: true, toolMarker: true, codingLoop: false,
  toolCallClaim: true, codingAgentClaim: false,
  repairAssisted: false, expiresAt: NOW + 3_600_000
}
const rowFor = (site, value = "model-x", name = "Model X", extra = {}) => {
  const identity = createModelIdentity({ site, value, name })
  return [identity, {
    id: identity.id, name, value,
    identity: { site, mode: null, modality: null, provider: null, value },
    ...extra
  }]
}

test("H50-2: foreign-site row is never advertised, tool-claimed or account-translated", () => {
  const [foreign, foreignRow] = rowFor("gemma", "model-x", "Model X",
    { tested: { ...L4 } })
  const optIn = createToolOptIn({ modelId: foreign.id, now: NOW - 1000 })
  const accountId = randomUUID()
  // Advertised on duckai (plain and account-bound): dropped whole,
  // so no tool_call claim and no ui3 translation onto the account.
  expect(modelRecords(new Map([[foreign.id, foreignRow]]),
    "duckai", NOW, [optIn])).toEqual({})
  expect(modelRecords(new Map([[foreign.id, foreignRow]]),
    "duckai", NOW, [optIn], accountId)).toEqual({})
  // Mixed catalogue: only the own-site row survives.
  const [own, ownRow] = rowFor("duckai", "model-y", "Model Y")
  const mixed = modelRecords(new Map([
    [foreign.id, foreignRow], [own.id, ownRow]]), "duckai", NOW, [optIn])
  expect(Object.keys(mixed)).toEqual([own.id])
  expect(mixed[own.id].tool_call).toBe(false)
  // Control: the same row on its own site advertises with its claim.
  const home = modelRecords(new Map([[foreign.id, foreignRow]]),
    "gemma", NOW, [])
  expect(home[foreign.id].tool_call).toBe(true)
  expect(home[foreign.id].identity.site).toBe("gemma")
})

test("H50-2: account chat never translates a foreign-site ui3 to a base model", async () => {
  const accountId = randomUUID(), profileId = randomUUID()
  const [foreign, foreignRow] = rowFor("duckai")
  const foreignUi3 = createAccountModelIdentity({
    accountSlot: accountId, site: "duckai", value: "model-x",
    name: "Model X" }).id
  const originalModels = BrowserRuntime.prototype.models
  const originalChat = BrowserRuntime.prototype.chatTurn
  let dispatched = 0
  BrowserRuntime.prototype.models = async () =>
    new Map([[foreign.id, foreignRow]])
  BrowserRuntime.prototype.chatTurn = async () => {
    dispatched++
    return { text: "hi", conversationId: null, toolCall: null }
  }
  const hooks = await defineBrowserProvider("gemma", {
    accountId, label: "Work", slot: 1, active: true, profileId
  })({})
  try {
    const loader = await hooks.auth.loader(async () => ({
      type: "oauth", access: profileId,
      refresh: `browser:gemma:account:${accountId}`, accountId }))
    const response = await loader.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: foreignUi3,
          messages: [{ role: "user", content: "hi" }] })
      })
    const body = await response.json()
    expect(body.error.code).toBe("BROWSER_MODEL_UNAVAILABLE")
    expect(dispatched).toBe(0)
  } finally {
    BrowserRuntime.prototype.models = originalModels
    BrowserRuntime.prototype.chatTurn = originalChat
    await hooks.dispose()
  }
})

test("H50-4: guard acceptedAsDone only survives an accept/text stamp", () => {
  for (const decision of [
    { action: "stop", kind: "text", reason: "loop",
      code: "BROWSER_AGENT_LOOP_DETECTED", acceptedAsDone: true },
    { action: "repair", kind: "text", reason: "prose",
      code: "BROWSER_TOOL_CALL_REQUIRED", acceptedAsDone: true },
    { action: "allow", kind: "tool-call", reason: null, code: null,
      acceptedAsDone: true },
    { action: "accept", kind: "tool-call-candidate", reason: null,
      code: null, acceptedAsDone: true },
    { action: "accept", kind: "text", reason: "loop",
      code: "BROWSER_AGENT_LOOP_DETECTED", acceptedAsDone: true }
  ]) {
    const clean = sanitizedGuardState({ guardDecision: decision })
    // Exact action/kind/code stamps preserved, done claim resolved
    // fail-closed: never a false success beside a stop/repair.
    expect(clean.guardDecision.action).toBe(decision.action)
    expect(clean.guardDecision.code).toBe(decision.code)
    expect(clean.guardDecision.acceptedAsDone).toBe(false)
  }
  const done = sanitizedGuardState({ guardDecision: {
    action: "accept", kind: "text", reason: null, code: null,
    acceptedAsDone: true } })
  expect(done.guardDecision.acceptedAsDone).toBe(true)
})

test("H50-4: arena dispatchAllowed only survives a dispatchable stamp", () => {
  const base = { action: "stay", code: null, targetSection: "text",
    dispatchAllowed: true, substitution: "none", announcement: null }
  for (const routing of [
    { ...base, action: "fail-closed", code: "ARENA_SECTION_LOCKED" },
    { ...base, code: "ARENA_SECTION_LOCKED" },
    { ...base, targetSection: "search" },
    { ...base, targetSection: null },
    { ...base, action: "switch", targetSection: "code" },
    { ...base, substitution: "announced-fallback" },
    { ...base, sectionSwitch: { state: "refused", from: "code",
      to: "text", announced: false, fixture: false } }
  ]) {
    const clean = sanitizedArenaRouting({ arenaRouting: routing })
    expect(clean.arenaRouting.action).toBe(routing.action)
    expect(clean.arenaRouting.code).toBe(routing.code)
    expect(clean.arenaRouting.dispatchAllowed).toBe(false)
  }
  // Controls: genuinely dispatchable stamps keep the flag.
  expect(sanitizedArenaRouting({ arenaRouting: base })
    .arenaRouting.dispatchAllowed).toBe(true)
  expect(sanitizedArenaRouting({ arenaRouting: {
    ...base, action: "switch", targetSection: "code",
    announcement: "Arena section switch: text -> code between turns."
  } }).arenaRouting.dispatchAllowed).toBe(true)
})

test("H50-3: empty projection is explicit catalogue-empty, never green", async () => {
  const original = BrowserRuntime.prototype.models
  const [foreign, foreignRow] = rowFor("gemma")
  const hooks = await defineBrowserProvider("duckai")({},
    { existingBrowser: false })
  const auth = { type: "oauth", access: randomUUID(),
    refresh: "browser:duckai" }
  try {
    for (const rows of [new Map(),
      new Map([[foreign.id, foreignRow]])]) {
      BrowserRuntime.prototype.models = async () => rows
      await expect(hooks.provider.models({}, { auth }))
        .rejects.toThrow("BROWSER_CATALOGUE_EMPTY")
      const refreshed = await hooks.auth.action(
        "refresh-models", async () => auth)
      expect(refreshed.ok).toBe(false)
      expect(refreshed.message).toBe("BROWSER_CATALOGUE_EMPTY")
      expect(refreshed.models).toEqual({})
      expect(refreshed.innerStage).toBe("catalogue-validate")
      expect(refreshed.nextStep).toContain("refresh")
      expect(refreshed.lastDiscoveryError.code)
        .toBe("BROWSER_CATALOGUE_EMPTY")
    }
    // Control: a non-empty own-site projection still refreshes green.
    const [own, ownRow] = rowFor("duckai", "model-y", "Model Y")
    BrowserRuntime.prototype.models = async () =>
      new Map([[own.id, ownRow]])
    const refreshed = await hooks.auth.action(
      "refresh-models", async () => auth)
    expect(refreshed.ok).toBe(true)
    expect(Object.keys(refreshed.models)).toEqual([own.id])
  } finally {
    BrowserRuntime.prototype.models = original
    await hooks.dispose()
  }
})
