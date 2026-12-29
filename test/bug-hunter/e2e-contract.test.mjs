// Synthetic host-shaped request contract: provider hook -> request
// validation -> conversation routing -> (browser hop stubbed at
// BrowserRuntime.chatTurn, the exact seam the real browser send sits
// behind) -> response shaping. This exercises the local plugin path, not
// a request captured from a running Magpie/OpenCode Agent. Every failure must
// surface as a precise code + status + next-step guidance; optional host
// tool catalogs are ignored, while actual/required native calls fail closed.
// Real-browser hops are proven by
// the Chromium fixture suite (npm run test:browser), not here.
import { test, expect } from "bun:test"
import { defineBrowserProvider } from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { modelIdFor } from "../../src/browser/model-identity.mjs"

const url = "https://multiverse-browser.invalid/v1/chat/completions"
// This contract stubs BrowserRuntime (the isolated-profile seam)
// and exercises L4/mapping gates, so fixtures opt into the isolated
// profile explicitly; the existing-browser default is asserted in
// the incomplete-map test below and existing-browser-default tests.
async function loaderFor(siteId = "duckai", auth = true, options = { existingBrowser: false }) {
  const hooks = await defineBrowserProvider(siteId)({}, options)
  const loader = await hooks.auth.loader(async () =>
    auth ? { type: "oauth", access: newProfileId(), refresh: `browser:${siteId}` } : null)
  return { hooks, loader }
}
const post = (loader, body, init = {}) =>
  loader.fetch(url, { method: "POST", body: JSON.stringify(body), ...init })
const okBody = { model: "current", messages: [{ role: "user", content: "hi" }] }

test("e2e-contract: synthetic chat request returns OpenAI shape, stream and non-stream", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  const originalModels = BrowserRuntime.prototype.models
  // Tool-bearing turns pass the provider capability gate only on L4
  // proof or a live owner opt-in: seed strict L4 flags for "current".
  const scoped = modelIdFor({ site: "duckai", value: "model-current" })
  const flags = { level: 4, listed: true, selectable: true, answers: true,
    continues: true, toolMarker: true, codingLoop: false,
    toolCallClaim: true, codingAgentClaim: false, repairAssisted: false,
    expiresAt: Date.now() + 3_600_000 }
  BrowserRuntime.prototype.models = async () => new Map([[scoped, {
    id: scoped, name: "Current", value: "model-current",
    tested: flags, modelTestFlags: flags,
    identity: { site: "duckai", value: "model-current" } }]])
  let seen
  BrowserRuntime.prototype.chatTurn = async (profile, request, signal, scope) => {
    seen = { profile, request, scope }
    return { text: "OK", conversationId: "conv-abc", cached: false }
  }
  const { hooks, loader } = await loaderFor()
  try {
    const response = await post(loader, {
      ...okBody, model: scoped,
      tools: [{ type: "function", function: { name: "context7", parameters: { type: "object" } } }],
      tool_choice: "auto"
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("x-maxrouter-conversation-id")).toBe("conv-abc")
    expect(response.headers.get("x-multiverse-conversation-id")).toBeNull()
    const payload = await response.json()
    expect(payload.choices[0].message.content).toBe("OK")
    expect(payload.model).toBe(scoped)
    expect(seen.request.messages[0].content).toBe("hi")
    expect(seen.request.tool_choice).toBe("auto")
    expect(seen.request.tools[0].function.name).toBe("context7")
    const streamed = await post(loader, { ...okBody, stream: true })
    expect(streamed.headers.get("content-type")).toContain("text/event-stream")
    expect(await streamed.text()).toContain("data: [DONE]")
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    BrowserRuntime.prototype.models = originalModels
    await hooks.dispose()
  }
})

test("e2e: every validation hop fails precisely before any browser dispatch", async () => {
  // Real chatTurn (no stub): validation errors must fire before a browser
  // is launched, so these run offline and dispatch nothing.
  const { hooks, loader } = await loaderFor()
  try {
    const cases = [
      [{ ...okBody, tools: [{ type: "function" }], tool_choice: "required" }, "BROWSER_TOOL_SCHEMA_UNSUPPORTED", 400],
      [{ model: "current", messages: [{ role: "assistant", content: null, tool_calls: [{ id: "fixture" }] }, { role: "tool", content: "fixture result" }, { role: "user", content: "continue" }] }, "BROWSER_TOOL_HISTORY_INVALID", 400],
      [{ model: "current", messages: [] }, "INVALID_MESSAGES", 400],
      [{ model: "current", messages: [{ role: "assistant", content: "x" }] }, "BROWSER_USER_TURN_REQUIRED", 502],
      [{ messages: okBody.messages }, "BROWSER_MODEL_REQUIRED", 502],
      [{ ...okBody, n: 2 }, "BROWSER_SINGLE_RESPONSE_ONLY", 502],
      [{ ...okBody, messages: [{ role: "user", content: [{ type: "image_url", image_url: {} }] }] }, "BROWSER_TEXT_ONLY", 400]
    ]
    for (const [body, code, status] of cases) {
      const response = await post(loader, body)
      expect(response.status).toBe(status)
      const payload = await response.json()
      expect(payload.error.code).toBe(code)
      expect(payload.error.message).toContain("No automatic retry was sent")
    }
    // Sampling parameters hosts always send are accepted-and-ignored, not
    // rejected: they reach chatTurn (here: no connected tab, precise code).
    const malformed = await loader.fetch(url, { method: "POST", body: "{not json" })
    expect(malformed.status).toBe(400)
    expect((await malformed.json()).error.code).toBe("INVALID_MESSAGES")
    const sampled = await post(loader, { ...okBody, max_tokens: 16, temperature: 0.2 })
    expect((await sampled.json()).error.code).not.toBe("BROWSER_UNSUPPORTED_PARAMETER")
  } finally { await hooks.dispose() }
  // Nine provider hops through the full loader path exceed bun's 5s
  // default on a loaded host (measured 4.2s-5.0s+ at 751ccf3b).
}, 30000)

test("e2e: routing, auth and policy hops surface precise codes", async () => {
  const { hooks, loader } = await loaderFor("duckai", false)
  try {
    const noAuth = await post(loader, okBody)
    expect(noAuth.status).toBe(502)
    // Duck.ai is guest-mapped: unauthenticated is not-connected
    // (502, never 401 API-key masking), not a login demand.
    expect((await noAuth.json()).error.code)
      .toBe("BROWSER_ACCOUNT_NOT_CONNECTED")
    const wrongPath = await loader.fetch("https://multiverse-browser.invalid/v1/models", { method: "POST", body: "{}" })
    expect(wrongPath.status).toBe(400)
    expect((await wrongPath.json()).error.code).toBe("BROWSER_ONLY_POLICY")
    const wrongMethod = await loader.fetch(url, { method: "GET" })
    expect((await wrongMethod.json()).error.code).toBe("BROWSER_ONLY_POLICY")
    const remote = await loader.fetch("https://api.example.com/v1/chat/completions", { method: "POST", body: "{}" })
    expect((await remote.json()).error.code).toBe("BROWSER_ONLY_POLICY")
    // Auth precedes body parsing: malformed + unauthenticated is not-connected (502, never 401 API-key masking).
    const malformed = await loader.fetch(url, { method: "POST", body: "{not json" })
    expect(malformed.status).toBe(502)
  } finally { await hooks.dispose() }
})

test("e2e: browser-hop failures map to status + guidance, never raw text", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  const { hooks, loader } = await loaderFor()
  try {
    const cases = [
      ["BROWSER_CONVERSATION_BUSY", 409, "already running"],
      ["BROWSER_SESSION_TAB_CLOSED", 502, "Reopen the connection"],
      ["BROWSER_ACCESS_DENIED", 502, "403"],
      ["BROWSER_RATE_LIMITED", 502, "429"],
      ["BROWSER_MAPPING_REQUIRED", 502, "chat map is not reviewed"],
      ["BROWSER_MODEL_UNAVAILABLE", 502, "refresh models"],
      ["totally raw browser failure with /private/path", 502, null]
    ]
    for (const [thrown, statusOrCode, guidance] of cases) {
      BrowserRuntime.prototype.chatTurn = async () => { throw new Error(thrown) }
      const response = await post(loader, okBody)
      const payload = await response.json()
      expect(response.status).toBe(statusOrCode)
      if (thrown.startsWith("totally")) expect(payload.error.code).toBe("BROWSER_OPERATION_FAILED")
      if (guidance) expect(payload.error.message).toContain(guidance)
      expect(payload.error.message).not.toContain("/private/path")
    }
  } finally { BrowserRuntime.prototype.chatTurn = original; await hooks.dispose() }
})

test("e2e: incomplete-map sites refuse chat precisely at the provider hop", async () => {
  // Default existing-browser mode: the four unwired sites fail
  // closed before any dispatch, never falling back to isolated.
  for (const siteId of ["g4f", "askai", "t3-chat", "infinall"]) {
    const { hooks, loader } = await loaderFor(siteId, true, {})
    try {
      const response = await post(loader, okBody)
      const payload = await response.json()
      expect(payload.error.code).toBe("EXISTING_BROWSER_SITE_UNSUPPORTED")
      expect(payload.error.message).toContain("no automatic retry was sent")
    } finally { await hooks.dispose() }
  }
  // Explicit isolated opt-in: the missing chat map refuses precisely.
  for (const siteId of ["g4f", "askai", "t3-chat", "infinall", "arena"]) {
    const { hooks, loader } = await loaderFor(siteId)
    try {
      const response = await post(loader, okBody)
      const payload = await response.json()
      expect(payload.error.code).toBe("BROWSER_MAPPING_REQUIRED")
      // Per-site guidance casing differs ("Also, no ..." vs "No ...");
      // the exact no-retry phrase must be present either way.
      expect(payload.error.message).toMatch(/[Nn]o automatic retry was sent/)
    } finally { await hooks.dispose() }
  }
  // Nine loader constructions (4 existing-browser + 5 isolated) exceed
  // bun's 5s default on a loaded host (measured timeout at 751ccf3b).
}, 30000)
