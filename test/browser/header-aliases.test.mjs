// x-maxrouter-* is the only accepted/emitted spelling. Pre-rename
// x-multiverse-* headers are never read as identity and emit paths
// strip them so a stale/spoofed value cannot ride alongside.
import { test, expect } from "bun:test"
import {
  conversationScope, digest,
  CONVERSATION_HEADER, AGENT_HEADER
} from "../../src/browser/conversations.mjs"
import { defineBrowserProvider, responseFor } from "../../src/browser/provider.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"

const AGENT = digest("planner")
const OTHER_AGENT = digest("coder")

test("canonical header constants are the maxrouter spellings only", () => {
  expect(CONVERSATION_HEADER).toBe("x-maxrouter-conversation-id")
  expect(AGENT_HEADER).toBe("x-maxrouter-agent-scope")
})

test("conversationScope accepts maxrouter identity and ignores legacy headers", () => {
  expect(conversationScope(new Headers({ "x-maxrouter-conversation-id": "s1" })))
    .toEqual({ key: "s1", agent: "" })
  // Legacy headers alone carry no identity.
  expect(conversationScope(new Headers({ "x-multiverse-conversation-id": "s1" })))
    .toEqual({ key: null, agent: "" })
  expect(conversationScope(new Headers({
    "x-maxrouter-conversation-id": "s1", "x-multiverse-conversation-id": "other",
    "x-maxrouter-agent-scope": AGENT, "x-multiverse-agent-scope": OTHER_AGENT
  }))).toEqual({ key: "s1", agent: AGENT })
  // Agreement still spans x-opencode-session and body conversation_id.
  expect(conversationScope(new Headers({
    "x-maxrouter-conversation-id": "s1", "x-opencode-session": "s1"
  }), { conversation_id: "s1" }).key).toBe("s1")
  expect(() => conversationScope(new Headers({
    "x-maxrouter-conversation-id": "s1", "x-opencode-session": "s2"
  }))).toThrow("BROWSER_INVALID_CONVERSATION")
  expect(conversationScope(new Headers({ "x-maxrouter-agent-scope": "" })))
    .toEqual({ key: null, agent: "" })
})

test("provider chat.headers emits only maxrouter spellings and strips stale aliases", async () => {
  const hooks = await defineBrowserProvider("duckai")({})
  try {
    const output = { headers: {
      "x-multiverse-conversation-id": "spoofed", "x-multiverse-agent-scope": "spoofed",
      "X-MaxRouter-Conversation-Id": "spoofed", "X-Multiverse-Agent-Scope": "spoofed"
    } }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "session-one", agent: "planner" }, output)
    expect(output.headers).toEqual({
      "x-maxrouter-conversation-id": "session-one",
      "x-maxrouter-agent-scope": AGENT
    })
    // F11 sentinels also ride only the new spelling; stale legacy gone.
    const stale = { headers: {
      "x-multiverse-conversation-id": "spoofed", "x-multiverse-agent-scope": AGENT } }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "../invalid" }, stale)
    expect(stale.headers).toEqual({ "x-maxrouter-conversation-id": "invalid-conversation-identity!" })
    expect(() => conversationScope(new Headers(stale.headers), {}))
      .toThrow("BROWSER_INVALID_CONVERSATION")
    const longAgent = { headers: { "x-multiverse-agent-scope": AGENT } }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "session-one", agent: "a".repeat(257) },
      longAgent)
    expect(longAgent.headers).toEqual({
      "x-maxrouter-conversation-id": "session-one",
      "x-maxrouter-agent-scope": "invalid-agent-identity"
    })
  } finally { await hooks.dispose() }
})

test("Magpie no-session shape (sessionID empty string) stays unscoped, never sentinel-poisoned", async () => {
  // Magpie's plugin host always sends sessionID as a string:
  // `sessionID: session ?? ""` (yetone/magpie internal/plugin/host.js),
  // so a request with no session (model test, gateway probe) arrives
  // with sessionID "" and agent "build". Empty means absent identity,
  // exactly like an absent sessionID; poisoning it with the invalid
  // sentinel refused every such chat pre-dispatch
  // (BROWSER_INVALID_CONVERSATION, owner bug monitor 2026-12-23).
  const hooks = await defineBrowserProvider("duckai")({})
  try {
    const output = { headers: {} }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "", agent: "build" }, output)
    expect(output.headers).toEqual({
      "x-maxrouter-agent-scope": digest("build")
    })
    expect(conversationScope(new Headers(output.headers), {}))
      .toEqual({ key: null, agent: digest("build") })
    // A present-but-invalid session still fails closed with the sentinel.
    const bad = { headers: {} }
    await hooks["chat.headers"](
      { model: { providerID: "duckai" }, sessionID: "../invalid", agent: "build" }, bad)
    expect(bad.headers["x-maxrouter-conversation-id"])
      .toBe("invalid-conversation-identity!")
  } finally { await hooks.dispose() }
})

test("invalid conversation error names the exact identity field, never its value", () => {
  const fieldOf = (headers, body) => {
    try { conversationScope(new Headers(headers), body) } catch (error) {
      expect(error.message).toBe("BROWSER_INVALID_CONVERSATION")
      return error.identityField
    }
    throw new Error("expected refusal")
  }
  expect(fieldOf({ "x-maxrouter-conversation-id": "bad id!" }))
    .toBe("x-maxrouter-conversation-id")
  // Legacy header names carry no identity after the purge: they are
  // ignored, so disagreement is judged on the remaining fields only.
  expect(fieldOf({ "x-maxrouter-conversation-id": "s1", "x-opencode-session": "s2" }))
    .toBe("x-opencode-session")
  expect(fieldOf({ "x-maxrouter-conversation-id": "s1" }, { conversation_id: "s2" }))
    .toBe("conversation_id")
  expect(fieldOf({ "x-maxrouter-agent-scope": "not-a-hash" }))
    .toBe("x-maxrouter-agent-scope")
  expect(conversationScope(new Headers(
    { "x-maxrouter-agent-scope": AGENT, "x-multiverse-agent-scope": OTHER_AGENT })))
    .toMatchObject({ agent: AGENT })
})

test("bug monitor detail carries the identity field name only", () => {
  let error
  try {
    conversationScope(new Headers({ "x-maxrouter-conversation-id": "s1" }),
      { conversation_id: "s2" })
  } catch (caught) { error = caught }
  const event = sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "chat-routing",
    outcome: "failed", error, detail: { phase: "pre-dispatch" }
  })
  expect(event.error.code).toBe("BROWSER_INVALID_CONVERSATION")
  expect(event.detail.identityField).toBe("conversation_id")
  expect(JSON.stringify(event)).not.toContain("s2")
  // A planted non-enum field name never lands.
  const planted = sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "chat-routing",
    outcome: "failed", error: new Error("BROWSER_INVALID_CONVERSATION"),
    detail: { identityField: "secret-value" }
  })
  expect(planted.detail.identityField).toBeUndefined()
})

test("responseFor emits only the maxrouter conversation header", async () => {
  const json = responseFor("hello", "current", false, "conv-1")
  expect(json.headers.get("x-maxrouter-conversation-id")).toBe("conv-1")
  expect(json.headers.get("x-multiverse-conversation-id")).toBeNull()
  const sse = responseFor("hello", "current", true, "conv-1")
  expect(sse.headers.get("x-maxrouter-conversation-id")).toBe("conv-1")
  expect(sse.headers.get("x-multiverse-conversation-id")).toBeNull()
  await sse.text()
})
