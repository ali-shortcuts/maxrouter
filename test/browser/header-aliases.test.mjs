// WAVE7-15 header aliases: x-maxrouter-* is the emitted spelling;
// x-multiverse-* stays accepted on read for in-flight/legacy hosts.
// When both spellings are present they must agree exactly — a stale
// or spoofed legacy value must never hide behind (or override) the
// new one, and emit paths strip both spellings before setting new.
import { test, expect } from "bun:test"
import {
  conversationScope, digest,
  CONVERSATION_HEADER, AGENT_HEADER,
  LEGACY_CONVERSATION_HEADER, LEGACY_AGENT_HEADER
} from "../../src/browser/conversations.mjs"
import { defineBrowserProvider, responseFor } from "../../src/browser/provider.mjs"

const AGENT = digest("planner")
const OTHER_AGENT = digest("coder")

test("canonical header constants are the maxrouter spellings, legacy kept for read/strip", () => {
  expect(CONVERSATION_HEADER).toBe("x-maxrouter-conversation-id")
  expect(AGENT_HEADER).toBe("x-maxrouter-agent-scope")
  expect(LEGACY_CONVERSATION_HEADER).toBe("x-multiverse-conversation-id")
  expect(LEGACY_AGENT_HEADER).toBe("x-multiverse-agent-scope")
})

test("conversationScope accepts new, legacy, agreeing pairs and cross-spelling mixes", () => {
  expect(conversationScope(new Headers({ "x-maxrouter-conversation-id": "s1" })))
    .toEqual({ key: "s1", agent: "" })
  expect(conversationScope(new Headers({ "x-multiverse-conversation-id": "s1" })))
    .toEqual({ key: "s1", agent: "" })
  expect(conversationScope(new Headers({
    "x-maxrouter-conversation-id": "s1", "x-multiverse-conversation-id": "s1",
    "x-maxrouter-agent-scope": AGENT, "x-multiverse-agent-scope": AGENT
  }))).toEqual({ key: "s1", agent: AGENT })
  // Cross-spelling: new conversation + legacy agent, and vice versa.
  expect(conversationScope(new Headers({
    "x-maxrouter-conversation-id": "s1", "x-multiverse-agent-scope": AGENT
  }))).toEqual({ key: "s1", agent: AGENT })
  expect(conversationScope(new Headers({
    "x-multiverse-conversation-id": "s1", "x-maxrouter-agent-scope": AGENT
  }))).toEqual({ key: "s1", agent: AGENT })
  // Agreement still spans x-opencode-session and body conversation_id.
  expect(conversationScope(new Headers({
    "x-multiverse-conversation-id": "s1", "x-opencode-session": "s1"
  }), { conversation_id: "s1" }).key).toBe("s1")
})

test("conversationScope refuses disagreeing or invalid-shadowed alias pairs", () => {
  const bad = [
    { "x-maxrouter-conversation-id": "s1", "x-multiverse-conversation-id": "s2" },
    { "x-maxrouter-conversation-id": "s1", "x-multiverse-conversation-id": "bad id!" },
    { "x-maxrouter-conversation-id": "bad id!", "x-multiverse-conversation-id": "s1" },
    { "x-maxrouter-conversation-id": "s1", "x-multiverse-conversation-id": "" },
    { "x-maxrouter-agent-scope": AGENT, "x-multiverse-agent-scope": OTHER_AGENT },
    { "x-maxrouter-agent-scope": AGENT, "x-multiverse-agent-scope": "invalid-agent-identity" },
    { "x-maxrouter-agent-scope": "invalid-agent-identity", "x-multiverse-agent-scope": AGENT },
    // Present-but-empty legacy agent cannot hide behind a valid new one.
    { "x-maxrouter-agent-scope": AGENT, "x-multiverse-agent-scope": "" },
    { "x-maxrouter-agent-scope": "", "x-multiverse-agent-scope": AGENT }
  ]
  for (const headers of bad)
    expect(() => conversationScope(new Headers(headers)))
      .toThrow("BROWSER_INVALID_CONVERSATION")
  // Single empty agent header keeps its legacy unscoped meaning.
  expect(conversationScope(new Headers({ "x-multiverse-agent-scope": "" })))
    .toEqual({ key: null, agent: "" })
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

test("responseFor emits only the maxrouter conversation header", async () => {
  const json = responseFor("hello", "current", false, "conv-1")
  expect(json.headers.get("x-maxrouter-conversation-id")).toBe("conv-1")
  expect(json.headers.get("x-multiverse-conversation-id")).toBeNull()
  const sse = responseFor("hello", "current", true, "conv-1")
  expect(sse.headers.get("x-maxrouter-conversation-id")).toBe("conv-1")
  expect(sse.headers.get("x-multiverse-conversation-id")).toBeNull()
  await sse.text()
})
