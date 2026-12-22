import { test, expect } from "bun:test"
import { defineBrowserProvider, modelRecords } from "../src/browser/provider.mjs"
import { modelIdFor, createModelIdentity } from "../src/browser/model-identity.mjs"
import { normalizeToolRequest } from "../src/browser/tool-calls.mjs"
import { digest } from "../src/browser/conversations.mjs"
import { browserChatRequest } from "../integrations/deepseek-harness/bridge.ts"

// Adversarial hosts/request/tool lane: mutation-style probes over the
// Magpie/OpenCode/DSH request shapes. Each test pins a narrow edge
// where a mutated host shape silently merged identities, dropped a
// row/call, or produced malformed text instead of failing closed or
// using the exact identity the host presented.

test("chat.headers: empty agent name does not shadow a valid agent id", async () => {
  const hooks = await defineBrowserProvider("duckai")({}, {})
  try {
    const output = { headers: {} }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "s1",
        agent: { name: "", id: "build" } }, output)
    // The presented agent is "build": its scope must ride the request,
    // never degrade into the shared unscoped namespace.
    expect(output.headers["x-maxrouter-agent-scope"]).toBe(digest("build"))
    // An agent object with no usable label at all stays a sentinel.
    const empty = { headers: {} }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "s1",
        agent: { name: "", id: "" } }, empty)
    expect(empty.headers["x-maxrouter-agent-scope"])
      .toBe("invalid-agent-identity")
  } finally { await hooks.dispose() }
})

test("modelRecords: control/bidi/overlong website names keep the row, clean", () => {
  const id = modelIdFor({ site: "duckai", value: "model-x" })
  const row = (name) => new Map([[id, {
    id, name, value: "model-x",
    identity: { site: "duckai", value: "model-x" } }]])
  for (const [name, clean] of [
    ["Model X\nEvil Line", "Model X Evil Line"],
    ["Model\u202eX", "Model X"],
    ["x".repeat(1500), "x".repeat(200)]
  ]) {
    const records = modelRecords(row(name), "duckai")
    expect(records[id]?.name).toBe(clean)
  }
  // Identity minting itself sanitizes the display name (it never
  // enters the hash), so every face agrees instead of one dropping.
  const identity = createModelIdentity(
    { site: "duckai", value: "model-x", name: "Model X\nEvil" })
  expect(identity.id).toBe(id)
  expect(identity.name).toBe("Model X Evil")
})

test("display/description truncation never splits a surrogate pair", () => {
  const id = modelIdFor({ site: "duckai", value: "model-x" })
  const name = `${"a".repeat(199)}\u{1F600}tail`
  const records = modelRecords(new Map([[id, {
    id, name, value: "model-x",
    identity: { site: "duckai", value: "model-x" } }]]), "duckai")
  const shown = records[id].name
  expect(shown.length).toBeLessThanOrEqual(200)
  expect(/[\uD800-\uDBFF]$/.test(shown)).toBe(false)

  const policy = normalizeToolRequest({ tools: [{ type: "function",
    function: { name: "read",
      description: `${"a".repeat(15_999)}\u{1F600}tail`,
      parameters: { type: "object", properties: {} } } }] })
  const description = policy.tools[0].function.description
  expect(description.length).toBeLessThanOrEqual(16_000)
  expect(/[\uD800-\uDBFF]$/.test(description)).toBe(false)
})

const dshBase = {
  provider: "maxrouter-duckai",
  model: `ui2-${"a".repeat(32)}`,
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [{ name: "read", description: "d",
    parameters: { type: "object", properties: {} } }]
}

test("DSH: non-string session identity never merges distinct sessions", () => {
  // String({}) coercion made every object sessionId one conversation.
  for (const sessionId of [{ id: "a" }, { id: "b" }, 42, true])
    expect(() => browserChatRequest({ ...dshBase, sessionId }))
      .toThrow("BROWSER_SESSION_ID_REQUIRED")
  const one = browserChatRequest({ ...dshBase, sessionId: "s1" })
  const two = browserChatRequest({ ...dshBase, sessionId: "s2" })
  expect(one.conversationId).not.toBe(two.conversationId)
})

test("DSH: toolChoice is forwarded, never silently dropped", () => {
  for (const toolChoice of ["none", "required", "auto",
      { type: "function", function: { name: "read" } }]) {
    const request = browserChatRequest(
      { ...dshBase, sessionId: "s1", toolChoice })
    expect(request.toolChoice).toEqual(toolChoice)
  }
  for (const toolChoice of ["sometimes", 42, { type: "function" },
      { type: "function", function: { name: "nope" } }])
    expect(() => browserChatRequest(
      { ...dshBase, sessionId: "s1", toolChoice }))
      .toThrow("BROWSER_TOOL_SCHEMA_INVALID")
})

test("DSH: malformed tool history fails in the adapter, precisely", () => {
  const call = { role: "assistant", content: [
    { type: "tool-call", id: "c1", name: "read", arguments: "{}" }] }
  // Missing toolCallId must not become the literal id "undefined".
  expect(() => browserChatRequest({ ...dshBase, sessionId: "s1",
    messages: [call,
      { role: "tool", content: [{ type: "text", text: "ok" }] }] }))
    .toThrow("BROWSER_TOOL_HISTORY_INVALID")
  // Non-string arguments / id / name are not the host contract shape.
  for (const block of [
    { type: "tool-call", id: "c1", name: "read", arguments: { x: 1 } },
    { type: "tool-call", id: 42, name: "read", arguments: "{}" },
    { type: "tool-call", id: "c1", name: "", arguments: "{}" }
  ])
    expect(() => browserChatRequest({ ...dshBase, sessionId: "s1",
      messages: [{ role: "assistant", content: [block] },
        { role: "tool", toolCallId: "c1",
          content: [{ type: "text", text: "ok" }] }] }))
      .toThrow("BROWSER_TOOL_HISTORY_INVALID")
})
