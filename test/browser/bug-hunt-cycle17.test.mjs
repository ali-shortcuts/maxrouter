// Bug-hunt cycle 17 regression (hosts): dispatch state is never
// laundered at a host boundary.
// V2: DSH abort after dispatch/completion read as a plain
// cancellation, hiding that the turn was sent (duplicate-send risk).
// V3: MCP error envelope carried no dispatchAttempted/innerStage/
// nextStep, so a host could not tell sent from never-sent.
// V4: opencode2 wrapFetch let a post-loader throw escape raw, where
// a host could retry it as a network error (duplicate send).
// V10: opencode2 credentialOf turned an empty access/key "success"
// into a stored credential with a ten-year expiry.
// Fixture evidence only; no live site/browser claim.
import { describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { abortedChatError, dispatchStateOf, failureDescriptor }
  from "../../integrations/deepseek-harness/bridge.ts"
import { createMcpServer } from "../../src/browser/mcp.mjs"
import { credentialOf, wrapFetch } from "../../opencode2.mjs"

describe("V2 DSH abort keeps the sent state exact", () => {
  test("unknown dispatch stays uncertain with do-not-resend step", () => {
    const error = abortedChatError(new Error("socket died"))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.dispatchAttempted).toBeNull()
    expect(error.innerStage).toBe("host-abort-dispatch-unknown")
    expect(error.nextStep).toContain("do not resend")
    const described = failureDescriptor(error)
    expect(described.code).toBe("MAXROUTER_BROWSER_TURN_UNCERTAIN")
    expect(described.message).toContain("Inner stage: host-abort-dispatch-unknown")
    expect(described.message).toContain("dispatchAttempted: null")
    expect(described.message).toContain("do not resend")
  })

  test("dispatched and not-dispatched stamps survive exactly", () => {
    const sent = abortedChatError({ dispatchAttempted: true })
    expect(sent.dispatchState).toBe("dispatched")
    expect(sent.dispatchAttempted).toBe(true)
    expect(sent.innerStage).toBe("host-abort-after-dispatch")
    const unsent = abortedChatError({ notDispatched: true })
    expect(unsent.dispatchState).toBe("not-dispatched")
    expect(unsent.dispatchAttempted).toBe(false)
    expect(unsent.innerStage).toBe("host-abort-before-dispatch")
  })

  test("abort after completion names the landed answer", () => {
    const error = abortedChatError({ dispatchAttempted: true }, true)
    expect(error.innerStage).toBe("host-abort-after-completion")
    expect(error.dispatchAttempted).toBe(true)
    const described = failureDescriptor(error)
    expect(described.message).toContain("website turn completed")
    expect(described.message).toContain("Do not resend this turn")
    expect(described.message).toContain("dispatchAttempted: true")
  })

  test("hard uncertainty wins over a not-dispatched stamp", () => {
    // 0faa77c5 (sprint86 H86-2): notDispatched beside
    // dispatchAttempted is a contradictory pair, so it reads
    // uncertain (still do-not-resend), never proven dispatched
    // or proven not-dispatched on that stamp alone.
    expect(dispatchStateOf(
      { notDispatched: true, dispatchAttempted: true })).toBe("uncertain")
    expect(dispatchStateOf(
      { dispatchAttempted: false, dispatchState: "uncertain" }))
      .toBe("uncertain")
    expect(dispatchStateOf(new Error("plain"))).toBeNull()
  })

  test("descriptor forwards stage and dispatch for coded failures", () => {
    const error = new Error("BROWSER_LAYOUT_CHANGED: private detail")
    error.innerStage = "send-click"
    error.dispatchAttempted = true
    const described = failureDescriptor(error)
    expect(described.message).toContain("Inner stage: send-click")
    expect(described.message).toContain("dispatchAttempted: true")
    expect(described.message).not.toContain("private detail")
  })
})

async function mcpCall(harness, name, args) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "local-fixture", version: "1.0.0" })
  await server.connect(a)
  await client.connect(b)
  try {
    const result = await client.callTool({ name, arguments: args })
    return { isError: result.isError,
      parsed: JSON.parse(result.content[0].text),
      text: result.content[0].text }
  } finally { await client.close(); await server.close() }
}
const CHAT_ARGS = { site: "gemma", model: "ui-choice",
  conversationId: "host-session", agent: "planner",
  messages: [{ role: "user", content: "fixture" }] }

describe("V3 MCP error envelope is exact", () => {
  test("dispatched chat failure: true, stage, do-not-resend", async () => {
    const harness = { dispose: async () => {}, chat: async () => {
      const error = new Error("BROWSER_TURN_UNCERTAIN: https://private.test/?token=secret")
      error.dispatchAttempted = true
      error.innerStage = "send-click"
      error.nextStep = "open https://private.test/?token=secret"
      throw error
    } }
    const { isError, parsed, text } =
      await mcpCall(harness, "maxrouter_chat", CHAT_ARGS)
    expect(isError).toBe(true)
    expect(parsed.error).toBe("BROWSER_TURN_UNCERTAIN")
    expect(parsed.dispatchAttempted).toBe(true)
    expect(parsed.innerStage).toBe("send-click")
    expect(parsed.nextStep).toContain("do not resend")
    expect(parsed.automaticRetry).toBe(false)
    expect(text).not.toContain("secret")
    expect(text).not.toContain("private.test")
  })

  test("unstamped chat failure: unknown is null, never false", async () => {
    const harness = { dispose: async () => {},
      chat: async () => { throw new Error("bridge died") } }
    const { parsed } = await mcpCall(harness, "maxrouter_chat", CHAT_ARGS)
    expect(parsed.dispatchAttempted).toBeNull()
    expect(parsed.innerStage).toBe("mcp-chat")
    expect(parsed.nextStep).toContain("dispatch state is unknown")
    expect(parsed.nextStep).toContain("do not resend")
  })

  test("validation and unknown tool are proven not-dispatched", async () => {
    const harness = { dispose: async () => {},
      chat: async () => ({ text: "must not run" }) }
    const invalid = await mcpCall(harness, "maxrouter_chat",
      { ...CHAT_ARGS, bogus: true })
    expect(invalid.parsed.error).toBe("INVALID_MESSAGES")
    expect(invalid.parsed.dispatchAttempted).toBe(false)
    expect(invalid.parsed.innerStage).toBe("argument-validation")
    expect(invalid.parsed.nextStep).toContain("nothing was dispatched")
    const unknown = await mcpCall(harness, "maxrouter_nope", {})
    expect(unknown.parsed.error).toBe("MCP_UNKNOWN_TOOL")
    expect(unknown.parsed.dispatchAttempted).toBe(false)
    expect(unknown.parsed.innerStage).toBe("tool-selection")
    expect(unknown.parsed.nextStep).toContain("maxrouter_*")
  })

  test("dispatch-free model test and stamped refusal stay exact", async () => {
    const harness = { dispose: async () => {},
      modelTest: async () => { throw new Error("MODEL_TEST_KEY_INVALID") },
      models: async () => {
        const error = new Error("BROWSER_LOGIN_REQUIRED")
        error.notDispatched = true
        error.innerStage = "login-gate"
        throw error
      } }
    const probe = await mcpCall(harness, "maxrouter_model_test",
      { site: "gemma", model: "ui-choice", auth: "guest" })
    expect(probe.parsed.dispatchAttempted).toBe(false)
    expect(probe.parsed.innerStage).toBe("mcp-model-test")
    const models = await mcpCall(harness, "maxrouter_models",
      { site: "gemma" })
    expect(models.parsed.dispatchAttempted).toBe(false)
    expect(models.parsed.innerStage).toBe("login-gate")
    expect(models.parsed.nextStep).toContain("sign in manually")
  })
})

describe("V4 wrapFetch post-loader throw is 502 dispatch-unknown", () => {
  const base = "https://multiverse-browser.invalid/v1"
  test("loader fetch throw (string and Request input)", async () => {
    for (const input of [`${base}/chat/completions`,
      new Request(`${base}/chat/completions`,
        { method: "POST", body: "{}" })]) {
      const wrapped = wrapFetch(undefined, base, async () => ({
        fetch: async () => { throw new Error("bridge died secret") } }))
      const result = await wrapped(input,
        { method: "POST", body: "{}" })
      expect(result).toBeInstanceOf(Response)
      expect(result.status).toBe(502)
      const error = (await result.json()).error
      expect(error.code).toBe("BROWSER_OPERATION_FAILED")
      expect(error.dispatch_attempted).toBeNull()
      expect(error.dispatch_state).toBe("uncertain")
      expect(error.automatic_retry).toBe(false)
      expect(error.inner_stage).toBe("loader-fetch")
      expect(error.next_step).toContain("do not resend")
      expect(error.message).toContain("may already have been sent")
      expect(error.message).not.toContain("secret")
    }
  })

  test("non-Response result carries the same unknown envelope", async () => {
    const wrapped = wrapFetch(undefined, base,
      async () => ({ fetch: async () => undefined }))
    const result = await wrapped(`${base}/chat/completions`,
      { method: "POST", body: "{}" })
    expect(result.status).toBe(502)
    const error = (await result.json()).error
    expect(error.dispatch_attempted).toBeNull()
    expect(error.inner_stage).toBe("loader-fetch")
  })

  test("caller abort still rejects as an abort", async () => {
    const controller = new AbortController()
    const wrapped = wrapFetch(undefined, base, async () => ({
      fetch: async () => {
        controller.abort()
        throw new DOMException("Aborted", "AbortError")
      } }))
    await expect(wrapped(`${base}/chat/completions`,
      { method: "POST", body: "{}", signal: controller.signal }))
      .rejects.toHaveProperty("name", "AbortError")
  })
})

describe("V10 empty credential never becomes a stored success", () => {
  test("empty access/key/whitespace/non-string all fail sign-in", () => {
    for (const result of [
      { type: "success", access: "", refresh: "browser:gemma" },
      { type: "success", access: "   ", refresh: "browser:gemma" },
      { type: "success", refresh: "browser:gemma" },
      { type: "success", access: 42 },
      { type: "success", key: "" },
      { type: "success", key: "  " },
      { type: "success", key: null },
    ]) expect(() => credentialOf("v1-0", result))
      .toThrow("empty credential")
  })

  test("a real credential still converts with far-future expiry", () => {
    const profile = "11111111-1111-4111-8111-111111111111"
    const c = credentialOf("v1-0",
      { type: "success", access: profile, refresh: "browser:gemma",
        expires: 0 })
    expect(c.access).toBe(profile)
    expect(c.expires).toBeGreaterThan(Date.now())
    const keyed = credentialOf("v1-1",
      { type: "success", key: "profile-reference", expires: 0 })
    expect(keyed.access).toBe("profile-reference")
  })
})
