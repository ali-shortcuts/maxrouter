// Bug hunt cycle 37a regression (src/browser/provider.mjs +
// src/browser/conversations.mjs):
// C36-3 sibling MaxRouter plugins stripped each other's scope
// headers. The host runs every registered instance's chat.headers
// hook over the same output.headers in registration order; every
// instance stripped x-maxrouter-* scope headers unconditionally
// and only the target instance re-set them, so whenever the target
// ran before a sibling the request arrived unscoped (conversation
// and agent merged into the shared namespace) and the F11
// invalid-identity sentinels were stripped too, degrading an
// invalid identity to unscoped instead of failing closed. The
// target instance now claims exactly what it set (provider id +
// both values, absence included, WeakMap-keyed by the headers
// object); a foreign sibling preserves/restores that claim for the
// request's target provider and strips everything unclaimed or
// claimed for another target exactly as before.
import { describe, expect, test } from "bun:test"
import { conversationScope, digest }
  from "../../src/browser/conversations.mjs"
import { defineBrowserProvider }
  from "../../src/browser/provider.mjs"

const CONV = "x-maxrouter-conversation-id"
const AGENT = "x-maxrouter-agent-scope"

async function withProviders(siteIds, run) {
  const hooks = {}
  try {
    for (const siteId of siteIds)
      hooks[siteId] = await defineBrowserProvider(siteId)({})
    return await run(hooks)
  } finally {
    for (const hook of Object.values(hooks)) await hook.dispose()
  }
}
const inputFor = (providerID, extra = {}) =>
  ({ model: { providerID }, sessionID: "session-one",
    agent: "planner", ...extra })

describe("C36-3 sibling hooks never strip the target's scope", () => {
  test("target first, then two siblings: scope survives intact", async () => {
    await withProviders(["duckai", "arena", "gemma"], async (hooks) => {
      const input = inputFor("duckai")
      const output = { headers: { "x-other": "kept" } }
      await hooks.duckai["chat.headers"](input, output)
      await hooks.arena["chat.headers"](input, output)
      await hooks.gemma["chat.headers"](input, output)
      expect(output.headers).toEqual({
        "x-other": "kept",
        [CONV]: "session-one",
        [AGENT]: digest("planner")
      })
      expect(conversationScope(new Headers(output.headers), {}))
        .toEqual({ key: "session-one", agent: digest("planner") })
    })
  })

  test("siblings first and last: same final scope either order", async () => {
    await withProviders(["duckai", "arena", "gemma"], async (hooks) => {
      const input = inputFor("duckai")
      const output = { headers: {
        [CONV]: "spoofed", "x-multiverse-agent-scope": "spoofed" } }
      await hooks.arena["chat.headers"](input, output)
      expect(output.headers).toEqual({})
      await hooks.duckai["chat.headers"](input, output)
      await hooks.gemma["chat.headers"](input, output)
      expect(output.headers).toEqual({
        [CONV]: "session-one", [AGENT]: digest("planner") })
    })
  })

  test("F11 invalid-identity sentinels survive sibling hooks", async () => {
    await withProviders(["duckai", "arena"], async (hooks) => {
      const badSession = inputFor("duckai",
        { sessionID: "../invalid", agent: "x".repeat(300) })
      const output = { headers: {} }
      await hooks.duckai["chat.headers"](badSession, output)
      await hooks.arena["chat.headers"](badSession, output)
      expect(output.headers).toEqual({
        [CONV]: "invalid-conversation-identity!",
        [AGENT]: "invalid-agent-identity"
      })
      expect(() => conversationScope(new Headers(output.headers), {}))
        .toThrow("BROWSER_INVALID_CONVERSATION")

      const badAgent = inputFor("duckai", { agent: "x".repeat(300) })
      const second = { headers: {} }
      await hooks.duckai["chat.headers"](badAgent, second)
      await hooks.arena["chat.headers"](badAgent, second)
      expect(second.headers).toEqual({
        [CONV]: "session-one", [AGENT]: "invalid-agent-identity" })
      expect(() => conversationScope(new Headers(second.headers), {}))
        .toThrow("BROWSER_INVALID_CONVERSATION")
    })
  })

  test("Headers instance: sibling preserves the claimed scope", async () => {
    await withProviders(["duckai", "arena"], async (hooks) => {
      const input = inputFor("duckai")
      const output = { headers: new Headers({ "x-other": "kept" }) }
      await hooks.duckai["chat.headers"](input, output)
      await hooks.arena["chat.headers"](input, output)
      expect(output.headers.get(CONV)).toBe("session-one")
      expect(output.headers.get(AGENT)).toBe(digest("planner"))
      expect(output.headers.get("x-other")).toBe("kept")
    })
  })

  test("same provider re-run reclaims the new scope", async () => {
    await withProviders(["duckai", "arena"], async (hooks) => {
      const output = { headers: {} }
      await hooks.duckai["chat.headers"](inputFor("duckai"), output)
      const next = inputFor("duckai",
        { sessionID: "session-two", agent: "coder" })
      await hooks.duckai["chat.headers"](next, output)
      await hooks.arena["chat.headers"](next, output)
      expect(output.headers).toEqual({
        [CONV]: "session-two", [AGENT]: digest("coder") })
    })
  })
})

describe("C36-3 unclaimed scope still never leaks or survives", () => {
  test("spoofed headers on a foreign request are stripped", async () => {
    await withProviders(["duckai"], async (hooks) => {
      const output = { headers: {
        [CONV]: "spoofed", [AGENT]: digest("planner"),
        "x-multiverse-conversation-id": "spoofed" } }
      await hooks.duckai["chat.headers"](inputFor("arena"), output)
      expect(output.headers).toEqual({})
    })
  })

  test("a claim for one target never rides a request for another", async () => {
    await withProviders(["duckai", "arena", "gemma"], async (hooks) => {
      const output = { headers: {} }
      await hooks.duckai["chat.headers"](inputFor("duckai"), output)
      // Headers object reused for an Arena request: a foreign
      // sibling strips the Duck.ai claim instead of preserving it,
      // and the Arena target then claims its own scope.
      await hooks.gemma["chat.headers"](inputFor("arena"), output)
      expect(output.headers).toEqual({})
      await hooks.arena["chat.headers"](inputFor("arena"), output)
      await hooks.duckai["chat.headers"](inputFor("arena"), output)
      expect(output.headers).toEqual({
        [CONV]: "session-one", [AGENT]: digest("planner") })
    })
  })

  test("tampering between hooks is restored to the exact claim", async () => {
    await withProviders(["duckai", "arena"], async (hooks) => {
      const input = inputFor("duckai")
      const output = { headers: {} }
      await hooks.duckai["chat.headers"](input, output)
      output.headers[CONV] = "tampered"
      delete output.headers[AGENT]
      output.headers["X-MaxRouter-Agent-Scope"] = digest("coder")
      output.headers["x-multiverse-conversation-id"] = "tampered"
      await hooks.arena["chat.headers"](input, output)
      expect(output.headers).toEqual({
        [CONV]: "session-one", [AGENT]: digest("planner") })
    })
  })

  test("claimed absence is enforced: injected scope is removed", async () => {
    await withProviders(["duckai", "arena"], async (hooks) => {
      // No session: only the agent scope is claimed, so a
      // conversation id injected after the target hook is removed
      // while the agent scope survives.
      const agentOnly = inputFor("duckai", { sessionID: "" })
      const output = { headers: {} }
      await hooks.duckai["chat.headers"](agentOnly, output)
      output.headers[CONV] = "injected"
      await hooks.arena["chat.headers"](agentOnly, output)
      expect(output.headers).toEqual({ [AGENT]: digest("planner") })

      // No session and no agent: the empty claim removes both
      // injected scope headers instead of letting them ride.
      const unscoped = { model: { providerID: "duckai" },
        sessionID: "" }
      const second = { headers: {} }
      await hooks.duckai["chat.headers"](unscoped, second)
      second.headers[CONV] = "injected"
      second.headers[AGENT] = digest("coder")
      await hooks.arena["chat.headers"](unscoped, second)
      expect(second.headers).toEqual({})
    })
  })
})
