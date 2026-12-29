// Bug-hunt cycle 61 fixer lane C (hosts): H60-3 + H60-15 + H60-16.
// H60-3: opencode2 sibling hooks destroyed scope identity (a sibling
// model.request hook stripped the owning provider's scope headers /
// invalid-identity sentinel) and the first provider's aisdk hook
// claimed a shared options object, dispatching another site's turn
// through the wrong loader.
// H60-15: index.mjs truncated an Arena label to the 200-char display
// bound before router classification, so a long "... Router" label
// projected as a named model with tool_call open.
// H60-16: the DSH bridge dropped the exact 417-char Arena
// label-truncation nextStep at its 400-char bound, leaving generic
// guidance that advises recording the opt-in that cannot cure it.
// Fixture evidence only; no live site/browser/Windows claim. The DSH
// bridge module needs no @deepseek-ai packages (only index.ts does).
import { describe, expect, test } from "bun:test"
import { setup } from "../../opencode2.mjs"
import { projectModelRecords } from "../../index.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import {
  failureDescriptor, toolUseDecision,
} from "../../integrations/deepseek-harness/bridge.ts"

const NOW = Date.now()
const HOUR = 3_600_000
const flags = {
  level: 4, listed: true, selectable: true, answers: true,
  continues: true, toolMarker: true, codingLoop: false,
  toolCallClaim: true, codingAgentClaim: false,
  repairAssisted: false, expiresAt: NOW + HOUR,
}

// ---- H60-3 harness ---------------------------------------------------

function providerDouble(site) {
  return Object.assign(async () => ({
    config: async (cfg) => {
      cfg.provider[site] = {
        name: site, api: "https://multiverse-browser.invalid/v1", models: {},
      }
    },
    auth: {
      provider: site,
      methods: [{ type: "oauth", label: site,
        authorize: async () => ({ type: "success", access: "x" }) }],
      loader: async () => ({
        baseURL: "https://multiverse-browser.invalid/v1", key: "k",
        fetch: async () => Response.json({ site }),
      }),
    },
    provider: { models: async () => ({}) },
    dispose: async () => {},
  }), { siteId: site })
}

async function twoProviders() {
  const hooks = []
  const sdk = []
  const ctx = {
    options: {},
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => cb({ id }), method: { update() {} },
      }),
      connection: { active: async () => undefined },
    },
    provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
    model: { reload: async () => {} },
    session: {
      hook: async (name, cb, opts) => {
        hooks.push({ name, cb, opts })
        return { dispose: async () => {} }
      },
    },
    aisdk: { hook: async (name, cb, opts) => { sdk.push({ name, cb, opts }) } },
  }
  const cleanup = await setup(ctx,
    { Duck: providerDouble("duckai"), Gemma: providerDouble("gemma") }, {})
  const modelRequest = (id) =>
    hooks.find((h) => h.name === "model.request" && h.opts.providerID === id).cb
  return { hooks, sdk, cleanup, modelRequest }
}

describe("H60-3 sibling hooks preserve scope identity and aisdk ownership", () => {
  test("sibling model.request hook leaves owner headers and sentinel intact", async () => {
    const { cleanup, modelRequest } = await twoProviders()
    try {
      // Owner first, sibling second (host fires every hook).
      const evt = { providerID: "duckai", sessionID: "ses_1",
        agent: "planner", headers: {} }
      modelRequest("duckai")(evt)
      const scoped = { ...evt.headers }
      expect(scoped["x-maxrouter-conversation-id"]).toBe("ses_1")
      expect(scoped["x-maxrouter-agent-scope"]).toBeTruthy()
      modelRequest("gemma")(evt)
      expect(evt.headers).toEqual(scoped)

      // Invalid-agent sentinel survives the sibling too: stripping it
      // would merge the agent into the unscoped namespace.
      const bad = { providerID: "duckai", sessionID: "ses_1",
        agent: "x".repeat(300), headers: {} }
      modelRequest("duckai")(bad)
      expect(bad.headers["x-maxrouter-agent-scope"])
        .toBe("invalid-agent-identity")
      modelRequest("gemma")(bad)
      expect(bad.headers["x-maxrouter-agent-scope"])
        .toBe("invalid-agent-identity")
      expect(bad.headers["x-maxrouter-conversation-id"]).toBe("ses_1")

      // Sibling first (spoofed/stale headers), owner second: the
      // owner still strips and re-sets its exact identity.
      const stale = { providerID: "duckai", sessionID: "ses_2",
        agent: "planner",
        headers: { "x-maxrouter-conversation-id": "spoofed" } }
      modelRequest("gemma")(stale)
      modelRequest("duckai")(stale)
      expect(stale.headers["x-maxrouter-conversation-id"]).toBe("ses_2")
    } finally { await cleanup() }
  })

  test("foreign event strips scope headers; conflicting ownership fails closed", async () => {
    const { cleanup, modelRequest } = await twoProviders()
    try {
      const foreign = { providerID: "some-other-provider",
        sessionID: "ses_1", agent: "planner",
        headers: { "x-maxrouter-conversation-id": "ses_1",
          "x-maxrouter-agent-scope": "abc" } }
      modelRequest("duckai")(foreign)
      modelRequest("gemma")(foreign)
      expect(foreign.headers).toEqual({})

      // Names this provider beside a sibling: ownership unprovable,
      // so the bridge-refused invalid sentinel replaces any identity.
      const conflict = { providerID: "duckai",
        model: { providerID: "gemma" }, sessionID: "ses_1",
        agent: "planner", headers: {} }
      modelRequest("duckai")(conflict)
      expect(conflict.headers["x-maxrouter-conversation-id"])
        .toBe("invalid-conversation-identity!")
    } finally { await cleanup() }
  })

  test("disposed provider strips only its own named event, never a sibling's", async () => {
    const { cleanup, modelRequest } = await twoProviders()
    await cleanup()
    const unnamed = { sessionID: "ses_1", agent: "planner",
      headers: { "x-maxrouter-conversation-id": "ses_1" } }
    modelRequest("duckai")(unnamed)
    modelRequest("gemma")(unnamed)
    expect(unnamed.headers["x-maxrouter-conversation-id"]).toBe("ses_1")
    const own = { providerID: "duckai", sessionID: "ses_1",
      headers: { "x-maxrouter-conversation-id": "ses_1" } }
    modelRequest("duckai")(own)
    expect(own.headers).toEqual({})
  })

  test("aisdk shared options dispatch through the named provider in either order", async () => {
    const { cleanup, sdk } = await twoProviders()
    try {
      for (const order of [sdk, [...sdk].reverse()]) {
        const opts = { baseURL: "https://multiverse-browser.invalid/v1",
          fetch: async () => { throw new Error("network") } }
        for (const s of order) await s.cb({ options: opts, providerID: "gemma" })
        const resp = await opts.fetch(
          "https://multiverse-browser.invalid/v1/chat/completions",
          { method: "POST", body: "{}" })
        expect(await resp.json()).toEqual({ site: "gemma" })
        expect(opts.__opencode2).toBe("gemma")
        expect(opts.maxRetries).toBe(0)
      }
      // A foreign-named event is never claimed or wrapped.
      const foreignFetch = async () => { throw new Error("network") }
      const foreign = { baseURL: "https://example.invalid/v1",
        fetch: foreignFetch }
      for (const s of sdk)
        await s.cb({ options: foreign, providerID: "some-other-provider" })
      expect(foreign.fetch).toBe(foreignFetch)
      expect(foreign.__opencode2).toBeUndefined()
      // An unnamed event keeps the first claim (ownership unprovable).
      const unnamed = { baseURL: "https://multiverse-browser.invalid/v1",
        fetch: async () => { throw new Error("network") } }
      for (const s of sdk) await s.cb({ options: unnamed })
      expect(unnamed.__opencode2).toBe("duckai")
    } finally { await cleanup() }
  })

  test("disposed provider claims unnamed aisdk options closed, refusing exactly", async () => {
    const { cleanup, sdk } = await twoProviders()
    await cleanup()
    const opts = { baseURL: "https://multiverse-browser.invalid/v1",
      fetch: async () => { throw new Error("network") } }
    for (const s of sdk) await s.cb({ options: opts })
    expect(opts.__opencode2).toBe("duckai:closed")
    const resp = await opts.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: "{}" })
    expect(resp.status).toBe(502)
    expect((await resp.json()).error.code).toBe("BROWSER_RUNTIME_CLOSED")
  })
})

// ---- H60-15 ----------------------------------------------------------

describe("H60-15 Arena label classified before display truncation", () => {
  const ident = createModelIdentity({ site: "arena", mode: "Chat",
    modality: "Text", value: "opaque-1", name: "Named" })
  const arenaRow = (name, overrides = {}) => ({
    id: ident.id, name, tool_call: true,
    tested: flags, modelTestFlags: flags,
    identity: { site: "arena", mode: "Chat", modality: "Text",
      provider: null, value: "opaque-1" },
    ...overrides,
  })

  test("long Router/Auto tails project as router with tools closed", () => {
    for (const name of [`${"A".repeat(210)} Router`,
        `${"a".repeat(210)}-max`, `${"A".repeat(1100)} Router`]) {
      const [row] = projectModelRecords([arenaRow(name)], "arena", NOW)
      expect(row.kind).toBe("router")
      expect(row.orchestratorChosen).toBe(true)
      expect(row.tool_call).toBe(false)
      expect(row.name.length).toBe(200)
      // Re-projecting the bounded record stays router (kind carried).
      const [again] = projectModelRecords([row], "arena", NOW)
      expect(again.kind).toBe("router")
      expect(again.tool_call).toBe(false)
    }
  })

  test("forged kind named on a long Router label fails closed", () => {
    expect(projectModelRecords(
      [arenaRow(`${"A".repeat(210)} Router`, { kind: "named" })],
      "arena", NOW)).toEqual([])
  })

  test("router evidence beside a short named label reaches classification", () => {
    const [byFullName] = projectModelRecords([arenaRow("Named Model", {
      identity: { site: "arena", mode: "Chat", modality: "Text",
        provider: null, value: "opaque-1",
        fullName: `${"A".repeat(210)} Router` },
    })], "arena", NOW)
    expect(byFullName.kind).toBe("router")
    expect(byFullName.tool_call).toBe(false)
    const [byFlag] = projectModelRecords(
      [arenaRow("Named Model", { orchestratorChosen: true })], "arena", NOW)
    expect(byFlag.kind).toBe("router")
    expect(byFlag.tool_call).toBe(false)
  })

  test("long genuinely named Arena label keeps its L4 tool claim", () => {
    const [row] = projectModelRecords(
      [arenaRow(`${"Named Model ".repeat(30)}`.trim())], "arena", NOW)
    expect(row.kind).toBe("named")
    expect(row.tool_call).toBe(true)
    expect(row.name.length).toBeLessThanOrEqual(200)
  })
})

// ---- H60-16 ----------------------------------------------------------

describe("H60-16 exact DSH nextStep crosses; generic guidance never contradicts it", () => {
  const MODEL_ID = `ui2-${"b".repeat(32)}`
  const arenaRow = (name, overrides = {}) => ({
    id: MODEL_ID, name,
    identity: { site: "arena", mode: "chat", modality: "text",
      provider: "arena", value: "named-model", kind: "named" },
    modelTestFlags: flags, tool_call: true,
    ...overrides,
  })
  const describeRefusal = (decision) => {
    const refusal = new Error(decision.code)
    refusal.innerStage = decision.innerStage
    refusal.nextStep = decision.nextStep
    refusal.dispatchAttempted = false
    refusal.dispatchState = "not-dispatched"
    return failureDescriptor(refusal)
  }

  test("Arena label-truncation refusal carries its exact 417-char next step", () => {
    const decision = toolUseDecision(
      [arenaRow("A".repeat(200))], MODEL_ID, NOW, "arena")
    expect(decision.innerStage).toBe("tool-gate-arena-label-truncation")
    expect(decision.nextStep.length).toBeGreaterThan(400)
    const { code, message } = describeRefusal(decision)
    expect(code).toBe("MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED")
    expect(message).toContain(`Next step: ${decision.nextStep}.`)
    expect(message).toContain("Inner stage: tool-gate-arena-label-truncation")
    // The generic opt-in guidance must not contradict the exact stage.
    expect(message).not.toContain("Explicitly accept untested tool use")
    expect(message).toContain("neither L4 proof nor an owner opt-in overrides")
  })

  test("explicit tool_call:false refusal carries exact guidance only", () => {
    const decision = toolUseDecision(
      [arenaRow("Named Model", { tool_call: false })], MODEL_ID, NOW, "arena")
    expect(decision.innerStage).toBe("tool-gate-explicit-tool-call-false")
    const { message } = describeRefusal(decision)
    expect(message).toContain(`Next step: ${decision.nextStep}.`)
    expect(message).not.toContain("Explicitly accept untested tool use")
  })

  test("every tool-gate denial next step crosses verbatim within the bound", () => {
    const failed = { ...flags, level: 3, toolMarker: false,
      toolCallClaim: false, failed: true }
    const decisions = [
      toolUseDecision([], MODEL_ID, NOW, "arena"),
      toolUseDecision([arenaRow("Named Model"),
        arenaRow("Other Model")], MODEL_ID, NOW, "arena"),
      toolUseDecision([arenaRow("Named Model",
        { modelTestFlags: failed, tool_call: false })], MODEL_ID, NOW, "arena"),
      toolUseDecision([arenaRow("Named Model", { tool_call: false })],
        MODEL_ID, NOW, "arena"),
      toolUseDecision([arenaRow("A".repeat(200))], MODEL_ID, NOW, "arena"),
      toolUseDecision([arenaRow("Named Model",
        { modelTestFlags: { ...flags, level: 2, toolMarker: false,
          toolCallClaim: false }, tool_call: false })], MODEL_ID, NOW, "arena"),
    ]
    for (const decision of decisions) {
      expect(decision.allowed).toBe(false)
      expect(decision.nextStep.length).toBeLessThanOrEqual(512)
      expect(describeRefusal(decision).message)
        .toContain(`Next step: ${decision.nextStep}.`)
    }
  })

  test("forged overlong or URL-bearing next steps still never cross", () => {
    for (const nextStep of ["x".repeat(513),
        "visit https://example.invalid now"]) {
      const refusal = new Error("BROWSER_TOOL_OPT_IN_REQUIRED")
      refusal.nextStep = nextStep
      refusal.dispatchAttempted = false
      refusal.dispatchState = "not-dispatched"
      expect(failureDescriptor(refusal).message).not.toContain(nextStep)
    }
  })
})
