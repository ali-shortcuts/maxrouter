import { test, expect } from "bun:test"
import { projectModelRecords } from "../index.mjs"
import { modelRecords } from "../src/browser/provider.mjs"
import { BrowserHarness } from "../src/browser/harness.mjs"
import { MCP_TOOLS } from "../src/browser/mcp.mjs"
import { createModelIdentity } from "../src/browser/model-identity.mjs"
import { createAccountModelIdentity } from "../src/browser/account-routing.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import {
  browserChatRequest, modelInfosFromCatalog, resolvedModelFromCatalog,
  toolUseDecision
} from "../integrations/deepseek-harness/bridge.ts"

// Overnight HOSTS/accounts audit: cross-face projection consistency.
// Scripted doubles only; no live site or installed host is claimed.

const NOW = Date.now()
const flagsAt = (level) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false, expiresAt: NOW + 3_600_000
})

test("DSH and MCP tool bounds match the shared bridge bound (128)", () => {
  const base = {
    provider: "maxrouter-duckai", model: `ui2-${"a".repeat(32)}`,
    sessionId: "audit-session",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }]
  }
  const tools = (count) => Array.from({ length: count }, (_, i) => ({
    name: `tool_${i}`, description: "", parameters: { type: "object" }
  }))
  expect(browserChatRequest({ ...base, tools: tools(128) }).tools)
    .toHaveLength(128)
  expect(() => browserChatRequest({ ...base, tools: tools(129) }))
    .toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  const chat = MCP_TOOLS.find((tool) => tool.name === "maxrouter_chat")
  expect(chat.inputSchema.properties.tools.maxItems).toBe(128)
})

test("capability suffixes from any host face are stripped everywhere; Arena Auto stays a router", async () => {
  // Index/Magpie face: a DSH-style parenthesised suffix must not hide
  // the Arena Auto router label from classification or the picker.
  const arenaIdentity = createModelIdentity({
    site: "arena", mode: "Chat", modality: "Text",
    value: "auto-ui-value", name: "Auto"
  })
  const projected = projectModelRecords({
    [arenaIdentity.id]: {
      id: arenaIdentity.id, name: "Auto (untested)", tool_call: true,
      tested: flagsAt(4),
      identity: { site: "arena", mode: "Chat", modality: "Text",
        provider: null, value: "auto-ui-value" }
    }
  }, "arena", NOW)
  expect(projected).toHaveLength(1)
  expect(projected[0].name).toBe("Auto")
  expect(projected[0].kind).toBe("router")
  expect(projected[0].tool_call).toBe(false)
  expect(projected[0].tested.level).toBeLessThanOrEqual(3)

  // Provider records (the Magpie/OpenCode source rows) strip both
  // suffix families too, so no face re-advertises the forged claim.
  const records = modelRecords(new Map([[arenaIdentity.id, {
    id: arenaIdentity.id, name: "Auto (L4 tool proven)",
    value: "auto-ui-value",
    scope: { site: "arena", mode: "Chat", modality: "Text", provider: null },
    tested: flagsAt(4)
  }]]), "arena", NOW)
  expect(records[arenaIdentity.id].name).toBe("Auto")
  expect(records[arenaIdentity.id].tool_call).toBe(false)

  // DSH face: an index-style suffix must not hide Auto either, in
  // listing or in the tool-schema gate.
  const dshEntry = {
    id: arenaIdentity.id, name: "Auto · tool marker proven (L4)",
    tool_call: true, modelTestFlags: flagsAt(4),
    identity: { site: "arena", mode: "Chat", modality: "Text",
      provider: null, value: "auto-ui-value", kind: "named" }
  }
  expect(modelInfosFromCatalog("maxrouter-arena", [dshEntry], NOW)[0].name)
    .toBe("Auto")
  expect(toolUseDecision([dshEntry], arenaIdentity.id, NOW, "arena").allowed)
    .toBe(false)
  // A trailing internal hash token beside a capability suffix (either
  // order) never survives as part of the display name on any face.
  const hashName = `Model A ${arenaIdentity.id} · untested`
  expect(modelInfosFromCatalog("maxrouter-arena",
    [{ id: arenaIdentity.id, name: hashName }], NOW)[0].name).toBe("Model A")
  expect(projectModelRecords({
    [arenaIdentity.id]: { id: arenaIdentity.id, name: hashName,
      identity: { site: "arena", mode: "Chat", modality: "Text",
        provider: null, value: "auto-ui-value" } }
  }, "arena", NOW)[0].name).toBe("Model A")

  // Harness/MCP face: clean name, and no tool claim for the router.
  const harness = new BrowserHarness({
    connections: { arena: newProfileId() },
    runtimeFactory: () => ({
      models: async () => new Map([[arenaIdentity.id, {
        id: arenaIdentity.id, name: "Auto · untested (untested)",
        value: "auto-ui-value",
        scope: { site: "arena", mode: "Chat", modality: "Text", provider: null },
        tested: flagsAt(4)
      }]]),
      dispose: async () => {}
    })
  })
  try {
    const listed = await harness.models({ site: "arena" })
    expect(listed.models).toHaveLength(1)
    expect(listed.models[0].name).toBe("Auto")
    expect(listed.models[0].tool_call).toBe(false)
    expect(listed.models[0].identity.kind).toBe("router")
  } finally { await harness.dispose() }
})

test("DSH catalogue rows bind to the route site and account", () => {
  const account = "123e4567-e89b-42d3-a456-426614174000"
  const other = "123e4567-e89b-42d3-a456-426614174001"
  const route = `maxrouter-duckai--${account}`
  const mine = createAccountModelIdentity({
    accountSlot: account, site: "duckai", value: "model-a", name: "Model A"
  })
  const foreignAccount = createAccountModelIdentity({
    accountSlot: other, site: "duckai", value: "model-a", name: "Model A"
  })
  const unscoped = createModelIdentity({
    site: "duckai", value: "model-a", name: "Model A"
  })
  const row = (identity, accountId) => ({
    id: identity.id, name: "Model A", tool_call: true,
    modelTestFlags: flagsAt(4),
    identity: { site: "duckai", mode: null, modality: null, provider: null,
      value: "model-a", kind: "named",
      ...(accountId ? { accountId } : {}) }
  })
  // Per-account route: only this account's ui3 row lists/resolves;
  // another account's ui3 and the unscoped ui2 base never do.
  const catalog = [row(mine, account), row(foreignAccount, other),
    row(unscoped, null)]
  expect(modelInfosFromCatalog(route, catalog, NOW).map((m) => m.id))
    .toEqual([mine.id])
  expect(resolvedModelFromCatalog(route, mine.id, catalog, NOW).id)
    .toBe(mine.id)
  expect(() => resolvedModelFromCatalog(route, foreignAccount.id, catalog, NOW))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
  expect(() => resolvedModelFromCatalog(route, unscoped.id, catalog, NOW))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
  // Tool gate with the adapter-resolved account: same binding.
  expect(toolUseDecision(catalog, mine.id, NOW, "duckai", account).allowed)
    .toBe(true)
  expect(toolUseDecision(catalog, foreignAccount.id, NOW, "duckai", account)
    .allowed).toBe(false)
  expect(toolUseDecision(catalog, unscoped.id, NOW, "duckai", account)
    .allowed).toBe(false)
  // Legacy default route (adapter-resolved account null): ui3 rows
  // from a registry catalogue never list on the unscoped entry.
  expect(modelInfosFromCatalog("maxrouter-duckai", catalog, NOW, null)
    .map((m) => m.id)).toEqual([unscoped.id])
  // A row whose verified identity names another site never lists,
  // resolves or opens the tool gate on this route.
  const foreignSite = { ...row(unscoped, null),
    identity: { site: "gemma", mode: null, modality: null, provider: null,
      value: "model-a", kind: "named" } }
  expect(modelInfosFromCatalog("maxrouter-duckai", [foreignSite], NOW))
    .toEqual([])
  expect(() => resolvedModelFromCatalog(
    "maxrouter-duckai", unscoped.id, [foreignSite], NOW))
    .toThrow("BROWSER_MODEL_UNAVAILABLE")
  expect(toolUseDecision([foreignSite], unscoped.id, NOW, "duckai").allowed)
    .toBe(false)
})
