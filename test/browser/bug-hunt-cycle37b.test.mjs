// Bug hunt cycle 37B regressions (C36-2/C36-4, runtime):
// C36-2: modelTestProbe.sendToolResult dropped the tool
// definitions: the probe contract passes tools only on sendTurn,
// and the session retained none, so the tool-result turn reached
// chatTurn with a tool message but no tool policy — no tool
// instructions, no guard observation, and a chained marker read
// as plain text (its history then recorded as assistant text).
// The session now retains cloned definitions from sendTurn and
// re-presents them with tool_choice "auto" (never the forced
// sendTurn choice, so the model may answer from the result);
// explicit sendToolResult tools win, a mismatched result name or
// a pending call with no retained definitions refuses precise
// with zero dispatch, and a chained tool call is recorded as a
// tool call so the next result continues the same loop.
// C36-4: Arena section derivation ignored identity.modality:
// sendTurn consulted bugModel (catalogueScope default only, no
// profile) before expectedModel.scope.modality and never read
// identity, the probe selectModel read scope alone, and the
// chatTurn selectExact sites read scope before identity — a
// Code-identity model was dispatched/selected as Text whenever
// scope was absent or stale. One identity-first derivation
// (arenaSectionForModel, matching sectionForScope) now serves
// all of them; a recognised non-text/code modality keeps its own
// section so the driver refuses it precise instead of Text.
// Synthetic stub surfaces only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

const TOOLS = [{
  type: "function",
  function: { name: "echo_code", description: "echo",
    parameters: { type: "object",
      properties: { code: { type: "string" } }, required: ["code"] } }
}]
const toolCall = (id, code) => ({ id, type: "function",
  function: { name: "echo_code", arguments: JSON.stringify({ code }) } })
const turn = (extra = {}) => ({ text: "done", toolCall: null,
  conversationId: "conv-1", dispatchCount: 1, answerCountBefore: 0,
  answerCountAfter: 1, completionStable: true, onlyNewTurnSent: true,
  ...extra })

// Runtime with catalogue + chatTurn stubbed at the probe seam:
// every chatTurn request is captured verbatim for assertion.
function probeRuntime({ site = "gemma", row, replies }) {
  const runtime = new BrowserRuntime(site)
  runtime.catalogueFor = async () => new Map([[row.id, row]])
  // H44-2: live auth verification is proven in cycle45 tests;
  // here the guest session is stubbed verified at that seam.
  runtime.verifyModelTestAuth = async (profile, key) => key.auth
  runtime.resolveCatalogueModel = () => row
  const requests = []
  runtime.chatTurn = async (profile, request) => {
    requests.push(structuredClone(request))
    const reply = replies[requests.length - 1]
    if (!reply) throw new Error("unexpected extra dispatch")
    return reply
  }
  return { runtime, requests }
}
const gemmaRow = { id: "m1", name: "M1", value: "m1",
  identity: { mode: null, modality: null, provider: null } }
const gemmaKey = { site: "gemma", model: "m1", auth: "guest" }

describe("C36-2 probe sendToolResult keeps the tool policy", () => {
  test("retained sendTurn tools ride the result turn with auto choice", async () => {
    const tools = structuredClone(TOOLS)
    const { runtime, requests } = probeRuntime({ row: gemmaRow,
      replies: [turn({ text: "", toolCall: toolCall("call-1", "abc") }),
        turn({ text: "cba", answerCountBefore: 1, answerCountAfter: 2 })] })
    try {
      const probe = await runtime.modelTestProbe("profile-x")
      await probe.sendTurn({ key: gemmaKey, tier: 4, prompt: "use it",
        conversation: "fresh", tools })
      // Caller mutation after sendTurn must not rewrite the
      // retained schemas for the pending result turn.
      tools[0].function.name = "mutated_tool"
      const final = await probe.sendToolResult({ key: gemmaKey, tier: 4,
        toolCall: { name: "echo_code", arguments: { code: "abc" } },
        result: { code: "abc" }, instruction: "reply reversed" })
      expect(final.answerText).toBe("cba")
      expect(requests).toHaveLength(2)
      expect(requests[0].tool_choice).toEqual(
        { type: "function", function: { name: "echo_code" } })
      expect(requests[1].tools).toEqual(TOOLS)
      expect(requests[1].tool_choice).toBe("auto")
      expect(requests[1].tool_result_instruction).toBe("reply reversed")
      expect(requests[1].messages.at(-1)).toEqual({ role: "tool",
        tool_call_id: "call-1", name: "echo_code",
        content: JSON.stringify({ code: "abc" }) })
    } finally { await runtime.dispose() }
  })

  test("a chained tool call keeps tools and tool-call history", async () => {
    const { runtime, requests } = probeRuntime({ row: gemmaRow,
      replies: [turn({ text: "", toolCall: toolCall("call-1", "abc") }),
        turn({ text: "", toolCall: toolCall("call-2", "def"),
          answerCountBefore: 1, answerCountAfter: 2 }),
        turn({ text: "fed", answerCountBefore: 2, answerCountAfter: 3 })] })
    try {
      const probe = await runtime.modelTestProbe("profile-x")
      await probe.sendTurn({ key: gemmaKey, tier: 4, prompt: "use it",
        conversation: "fresh", tools: structuredClone(TOOLS) })
      const chained = await probe.sendToolResult({ key: gemmaKey, tier: 4,
        toolCall: { name: "echo_code" }, result: { code: "abc" } })
      expect(chained.answerText).toContain("echo_code")
      const final = await probe.sendToolResult({ key: gemmaKey, tier: 4,
        toolCall: { name: "echo_code" }, result: { code: "def" } })
      expect(final.answerText).toBe("fed")
      expect(requests).toHaveLength(3)
      expect(requests[2].tools).toEqual(TOOLS)
      expect(requests[2].tool_choice).toBe("auto")
      // The chained call is history as a tool call, never as
      // assistant text, and its result answers call-2 exactly.
      expect(requests[2].messages.at(-2)).toEqual({ role: "assistant",
        content: null, tool_calls: [toolCall("call-2", "def")] })
      expect(requests[2].messages.at(-1).tool_call_id).toBe("call-2")
    } finally { await runtime.dispose() }
  })

  test("explicit sendToolResult tools win over retained ones", async () => {
    const other = [{ type: "function",
      function: { name: "other_tool", description: "other",
        parameters: { type: "object", properties: {} } } }]
    const { runtime, requests } = probeRuntime({ row: gemmaRow,
      replies: [turn({ text: "", toolCall: toolCall("call-1", "abc") }),
        turn({ text: "cba" })] })
    try {
      const probe = await runtime.modelTestProbe("profile-x")
      await probe.sendTurn({ key: gemmaKey, tier: 4, prompt: "use it",
        conversation: "fresh", tools: structuredClone(TOOLS) })
      await probe.sendToolResult({ key: gemmaKey, tier: 4,
        toolCall: { name: "echo_code" }, result: "abc", tools: other })
      expect(requests[1].tools).toEqual(other)
      expect(requests[1].tool_choice).toBe("auto")
    } finally { await runtime.dispose() }
  })

  test("mismatched result name refuses precise, pending call survives", async () => {
    const { runtime, requests } = probeRuntime({ row: gemmaRow,
      replies: [turn({ text: "", toolCall: toolCall("call-1", "abc") }),
        turn({ text: "cba" })] })
    try {
      const probe = await runtime.modelTestProbe("profile-x")
      await probe.sendTurn({ key: gemmaKey, tier: 4, prompt: "use it",
        conversation: "fresh", tools: structuredClone(TOOLS) })
      const error = await rejects(probe.sendToolResult({ key: gemmaKey,
        tier: 4, toolCall: { name: "other_tool" }, result: "abc" }))
      expect(error.message).toContain("MODEL_TEST_PROBE_INVALID")
      expect(error.message).toContain("echo_code")
      expect(error.message).toContain("nothing was dispatched")
      expect(requests).toHaveLength(1)
      const final = await probe.sendToolResult({ key: gemmaKey, tier: 4,
        toolCall: { name: "echo_code" }, result: "abc" })
      expect(final.answerText).toBe("cba")
      expect(requests).toHaveLength(2)
    } finally { await runtime.dispose() }
  })

  test("pending call with no retained definitions refuses, zero dispatch", async () => {
    // A tool call can only be produced under a tool policy, so
    // this state is a guard: if definitions are ever absent the
    // result turn must refuse precise instead of dispatching a
    // tool message with tools silently dropped (the C36-2 bug).
    const { runtime, requests } = probeRuntime({ row: gemmaRow,
      replies: [turn({ text: "", toolCall: toolCall("call-1", "abc") })] })
    try {
      const probe = await runtime.modelTestProbe("profile-x")
      await probe.sendTurn({ key: gemmaKey, tier: 4, prompt: "plain",
        conversation: "fresh" })
      const error = await rejects(probe.sendToolResult({ key: gemmaKey,
        tier: 4, toolCall: { name: "echo_code" }, result: "abc" }))
      expect(error.message).toContain("MODEL_TEST_PROBE_INVALID")
      expect(error.message).toContain("no tool definitions retained")
      expect(error.message).toContain("nothing was dispatched")
      expect(requests).toHaveLength(1)
    } finally { await runtime.dispose() }
  })

  test("tool-less and empty-tools sendTurns carry no tool policy", async () => {
    const { runtime, requests } = probeRuntime({ row: gemmaRow,
      replies: [turn({ text: "", toolCall: toolCall("call-1", "abc") }),
        turn({ text: "plain" }), turn({ text: "empty" })] })
    try {
      const probe = await runtime.modelTestProbe("profile-x")
      await probe.sendTurn({ key: gemmaKey, tier: 4, prompt: "use it",
        conversation: "fresh", tools: structuredClone(TOOLS) })
      // A plain continuation clears the retained set: schemas
      // never leak into a tool-less turn of the same session.
      await probe.sendTurn({ key: gemmaKey, tier: 3, prompt: "plain",
        conversation: "same" })
      expect(requests[1].tools).toBeUndefined()
      expect(requests[1].tool_choice).toBeUndefined()
      // An empty tools array is no tools, not a crash on tools[0].
      await probe.sendTurn({ key: gemmaKey, tier: 3, prompt: "empty",
        conversation: "same", tools: [] })
      expect(requests[2].tools).toBeUndefined()
    } finally { await runtime.dispose() }
  })
})

describe("C36-4 Arena section derives from identity first", () => {
  const sendSection = async (options, runtimeOptions = {}) => {
    const runtime = new BrowserRuntime("arena", runtimeOptions)
    try {
      let seen = null
      runtime.arenaCandidateDriver = {
        sendTurn: async (page, opts) => { seen = opts; return { ok: true } } }
      await runtime.sendTurn({}, options)
      return seen.section
    } finally { await runtime.dispose() }
  }

  test("Code identity dispatches as code, scope absent or stale", async () => {
    expect(await sendSection({ expectedModel: { id: "m1",
      identity: { mode: "Chat", modality: "Code" } } })).toBe("code")
    expect(await sendSection({ expectedModel: { id: "m1",
      identity: { mode: "Chat", modality: "Code" },
      scope: { mode: "Chat", modality: "Text" } } })).toBe("code")
    // A Text catalogueScope default never overrides the model.
    expect(await sendSection({ expectedModel: { id: "m1",
      identity: { mode: "Chat", modality: "Code" } } },
      { catalogueScope: { mode: "Chat", modality: "Text" } })).toBe("code")
  })

  test("Text identity wins over a stale Code scope; legacy scope still reads", async () => {
    expect(await sendSection({ expectedModel: { id: "m1",
      identity: { mode: "Chat", modality: "Text" },
      scope: { mode: "Chat", modality: "Code" } } })).toBe("text")
    expect(await sendSection({ expectedModel: { id: "m1",
      scope: { mode: "Chat", modality: "Code" } } })).toBe("code")
  })

  test("fallbacks preserved: explicit section, catalogueScope, then text", async () => {
    expect(await sendSection({ section: "code",
      expectedModel: { id: "m1",
        identity: { mode: "Chat", modality: "Text" } } })).toBe("code")
    expect(await sendSection({ expectedModel: { id: "m1" } },
      { catalogueScope: { mode: "Chat", modality: "Code" } })).toBe("code")
    expect(await sendSection({ expectedModel: { id: "m1" } })).toBe("text")
    expect(await sendSection({})).toBe("text")
  })

  test("recognised non-text/code modality keeps its own section", async () => {
    // The driver refuses search/image/video/auto precise
    // (explicit-owner-choice only); collapsing them to Text
    // would dispatch in the wrong section instead.
    expect(await sendSection({ expectedModel: { id: "m1",
      identity: { mode: "Chat", modality: "Web Search" } } })).toBe("search")
    expect(await sendSection({ expectedModel: { id: "m1",
      identity: { mode: "Chat", modality: "Image" } } })).toBe("image")
  })

  test("arenaSectionForModel normalises spelling, unknown is null", async () => {
    const runtime = new BrowserRuntime("arena")
    try {
      expect(runtime.arenaSectionForModel(
        { identity: { modality: " CODE " } })).toBe("code")
      expect(runtime.arenaSectionForModel(
        { identity: { modality: "web-search" } })).toBe("search")
      expect(runtime.arenaSectionForModel(
        { identity: { modality: "Banana" } })).toBeNull()
      expect(runtime.arenaSectionForModel(null)).toBeNull()
      expect(runtime.arenaSectionForModel({})).toBeNull()
    } finally { await runtime.dispose() }
  })

  test("probe selectModel selects a Code identity in the code section", async () => {
    const row = { id: "m1", name: "M1", value: "m1",
      identity: { mode: "Chat", modality: "Code", provider: null },
      scope: { mode: "Chat", modality: "Text", provider: null } }
    const { runtime } = probeRuntime({ site: "arena", row, replies: [] })
    try {
      const page = { goto: async () => ({ status: () => 200 }),
        close: async () => {} }
      runtime.openConversationPage = async () => page
      const seen = []
      runtime.arenaCandidateDriver = {
        freshChat: async (p, sectionId) => seen.push(["fresh", sectionId]),
        selectExact: async (p, label, sectionId) =>
          seen.push(["select", label, sectionId]) }
      const probe = await runtime.modelTestProbe("profile-x")
      const selected = await probe.selectModel(
        { site: "arena", model: "m1", mode: "Chat", modality: "Code", auth: "signed-in" })
      expect(selected.selectedModel).toBe("m1")
      expect(seen).toEqual([["fresh", "code"], ["select", "M1", "code"]])
    } finally { await runtime.dispose() }
  })
})
