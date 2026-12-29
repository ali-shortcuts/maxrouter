// Duck agent/tool dispatch-truth audit (synthetic only, no website
// traffic): an untested Duck model stays tool_call:false (no fake
// claim), a Magpie-shaped agent request that the host nevertheless
// sends (system + tools + tool_choice + parallel flag) reaches the
// sequential marker bridge, and when the website answers prose
// instead of the required marker the repair loop exhausts AFTER
// real dispatches. That failure must say so everywhere a host or
// the bug monitor reads it: error.dispatchAttempted, the provider
// fetch error body (dispatch_attempted / automatic_retry), and the
// bug-monitor turn-outcome / operation records (retry.dispatched +
// counts.dispatchCount). Claiming dispatched:false there invites a
// host retry of a turn the site already received.
import { test, expect } from "bun:test"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { defineBrowserProvider, modelRecords } from "../../src/browser/provider.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { TOOL_OPT_IN_ACK } from "../../src/browser/model-tests.mjs"
import {
  recordBugOperation, sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"

const rowFor = (value, name) => {
  const id = createModelIdentity({ site: "duckai", value, name }).id
  return [id, { id, name, fullName: name, value, kind: "named",
    selected: true, scope: { site: "duckai", mode: null, modality: null, provider: null } }]
}
const catalogueOf = (...rows) => {
  const catalogue = new Map(rows)
  Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: rows[0][1].value,
    scope: { site: "duckai", mode: null, modality: null, provider: null } }) })
  return catalogue
}
const TOOLS = [{ type: "function", function: { name: "read",
  description: "Read a file",
  parameters: { type: "object", properties: { path: { type: "string" } },
    required: ["path"] } } }]

test("untested Duck model advertises tool_call:false, never a fake claim", () => {
  const [id, row] = rowFor("gpt-6-luna", "GPT-6 Luna")
  const records = modelRecords(new Map([[id, row]]), "duckai")
  expect(records[id].tool_call).toBe(false)
  expect(records[id].tested.level).toBe(-1)
  expect(records[id].toolOptIn).toBeUndefined()
})

test("repair-exhausted Duck agent turn reports its real dispatches", async () => {
  const profile = randomUUID()
  const runtime = new BrowserRuntime("duckai",
    { timeoutMs: 10_000, captchaWaitMs: 5_000 })
  const [model, row] = rowFor("gpt-6-luna", "GPT-6 Luna")
  runtime.cacheCatalogue(profile, catalogueOf([model, row]))
  const bugEvents = []
  runtime.bugMonitor = async (event) => {
    bugEvents.push(sanitizeBugEvent(event))
  }
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => {
      const page = { url: () => "https://duck.ai/", isClosed: () => false,
        bringToFront: async () => {}, close: async () => {},
        goto: async () => ({ status: () => 200 }), context: () => context,
        evaluate: async (_fn, arg) =>
          typeof arg === "string" && /recaptcha|hcaptcha|turnstile/.test(arg)
            ? false : null,
        locator: (selector) => { const loc = {
          count: async () => selector.includes("user-prompt") ? 1 : 0,
          filter: () => loc, first: () => loc, nth: () => loc,
          isEditable: async () => true, isEnabled: async () => true,
          isVisible: async () => true, innerText: async () => "",
          inputValue: async () => "", getAttribute: async () => null,
          evaluate: async (_fn, arg) =>
            typeof arg === "string" && /recaptcha|hcaptcha|turnstile/.test(arg)
              ? false : null,
          evaluateAll: async () => [] }; return loc } }
      pages.push(page); return page
    },
    close: async () => {}
  }
  runtime.contexts.set(profile, context)
  runtime.selectOnPage = async () => {}
  if (typeof runtime.turnPreflight === "function")
    runtime.turnPreflight = async () => ({ ok: true })
  const sends = []
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.()
    sends.push(options.prompt)
    options.onSubmit?.()
    options.onEvent?.("dispatch", { outcome: "dispatched", dispatchCount: 1 })
    return "I would read that file for you."
  }
  try {
    const error = await runtime.chatTurn(profile, { model,
      messages: [
        { role: "system", content: "You are a coding agent." },
        { role: "user", content: "read a.txt" }],
      tools: TOOLS, tool_choice: "required", parallel_tool_calls: true,
      stream: true, max_tokens: 4096, temperature: 0.2
    }).then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_TOOL_CALL_REQUIRED")
    // Initial send + bounded marker repairs all reached the site.
    expect(sends.length).toBeGreaterThan(1)
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.automaticRetry).toBe(false)
    expect(error?.dispatchCount).toBe(sends.length)
    const outcome = bugEvents.filter((event) =>
      event.stage === "turn-outcome"
      && event.error?.code === "BROWSER_TOOL_CALL_REQUIRED")
    expect(outcome.length).toBeGreaterThan(0)
    expect(outcome.at(-1).retry.dispatched).toBe(true)
    expect(outcome.at(-1).retry.safety).toBe("unsafe")
    expect(outcome.at(-1).counts.dispatchCount).toBe(sends.length)
    const terminal = bugEvents.filter((event) =>
      event.operation === "chat"
      && event.error?.code === "BROWSER_TOOL_CALL_REQUIRED")
    expect(terminal.length).toBeGreaterThan(0)
    expect(terminal.at(-1).retry.dispatched).toBe(true)
    expect(terminal.at(-1).counts.dispatchCount).toBe(sends.length)
  } finally { await runtime.dispose() }
}, 25_000)

test("provider fetch surfaces dispatch state for non-refusal errors too", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  const [modelId] = rowFor("gpt-6-luna", "GPT-6 Luna")
  const now = Date.now()
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false, toolOptIns: [{
    modelId, acknowledged: TOOL_OPT_IN_ACK,
    issuedAt: now - 1000, expiresAt: now + 3600000 }] })
  try {
    const loader = await hooks.auth.loader(async () => ({
      type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    const post = (body) => loader.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: JSON.stringify(body) })
    const agentBody = { model: modelId, stream: true,
      messages: [{ role: "system", content: "agent" },
        { role: "user", content: "read a.txt" }],
      tools: TOOLS, tool_choice: "auto", parallel_tool_calls: true }
    // Dispatched, then the model failed the marker contract: the
    // host must see dispatch_attempted:true + automatic_retry:false,
    // not a bare 400 it may treat as never-sent.
    BrowserRuntime.prototype.chatTurn = async () => {
      const error = new Error("BROWSER_TOOL_CALL_REQUIRED")
      Object.defineProperties(error, {
        dispatchAttempted: { value: true, configurable: true },
        dispatchCount: { value: 3, configurable: true },
        automaticRetry: { value: false, configurable: true } })
      throw error
    }
    const dispatched = await post(agentBody)
    expect(dispatched.status).toBe(400)
    const dispatchedBody = await dispatched.json()
    expect(dispatchedBody.error.code).toBe("BROWSER_TOOL_CALL_REQUIRED")
    expect(dispatchedBody.error.dispatch_attempted).toBe(true)
    expect(dispatchedBody.error.automatic_retry).toBe(false)
    // Proven pre-dispatch refusal says the opposite, just as plainly.
    BrowserRuntime.prototype.chatTurn = async () => {
      const error = new Error("BROWSER_TOOL_SCHEMA_INVALID")
      Object.defineProperties(error, {
        dispatchAttempted: { value: false, configurable: true },
        notDispatched: { value: true, configurable: true } })
      throw error
    }
    const refused = await post(agentBody)
    expect(refused.status).toBe(400)
    const refusedBody = await refused.json()
    expect(refusedBody.error.dispatch_attempted).toBe(false)
    expect(refusedBody.error.automatic_retry).toBe(false)
    // Unknown dispatch state is never invented as false.
    BrowserRuntime.prototype.chatTurn = async () => {
      throw new Error("BROWSER_UI_TIMEOUT")
    }
    const unknown = await post(agentBody)
    const unknownBody = await unknown.json()
    expect(unknownBody.error.dispatch_attempted).toBeUndefined()
    // Policy refusals carry the same error shape on every path.
    const malformed = await loader.fetch("::not a url",
      { method: "POST", body: "{}" })
    expect(malformed.status).toBe(400)
    const malformedBody = await malformed.json()
    expect(malformedBody.error.code).toBe("BROWSER_ONLY_POLICY")
    expect(malformedBody.error.type).toBe("browser_bridge_error")
    expect(malformedBody.error.message).toContain("No remote API fallback")
    expect(malformedBody.error.dispatch_attempted).toBe(false)
    expect(malformedBody.error.automatic_retry).toBe(false)
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks.dispose()
  }
})

test("bug operation records derive dispatched/counts from the outcome", async () => {
  const events = []
  const record = async (event) => events.push(sanitizeBugEvent(event))
  const ok = await recordBugOperation(record,
    { site: "duckai", operation: "chat", stage: "chat-turn",
      counts: { tools: 1 }, retry: { dispatched: null } },
    async () => ({ dispatchCount: 2 }),
    { resultCounts: (result) => ({ dispatchCount: result.dispatchCount }) })
  expect(ok.dispatchCount).toBe(2)
  expect(events.at(-1).retry.dispatched).toBe(true)
  expect(events.at(-1).counts.dispatchCount).toBe(2)

  const failure = new Error("BROWSER_TOOL_CALL_REQUIRED")
  Object.defineProperties(failure, {
    dispatchAttempted: { value: true, configurable: true },
    dispatchCount: { value: 3, configurable: true } })
  await expect(recordBugOperation(record,
    { site: "duckai", operation: "chat", stage: "chat-turn",
      counts: { tools: 1 }, retry: { dispatched: null } },
    async () => { throw failure })).rejects.toBe(failure)
  expect(events.at(-1).retry.dispatched).toBe(true)
  expect(events.at(-1).retry.safety).toBe("unsafe")
  expect(events.at(-1).counts.dispatchCount).toBe(3)

  // 8bbc5be2 (cycle 60 H59-1): dispatchAttempted:true beside
  // notDispatched:true is a contradictory stamp pair, not bounded
  // proof of non-delivery -- no stamp proves which is stale, so
  // the pair merges to unknown dispatch with do-not-resend
  // guidance, never proven not-dispatched retry guidance.
  const undelivered = new Error("BROWSER_CAPTCHA_REQUIRED")
  Object.defineProperties(undelivered, {
    dispatchAttempted: { value: true, configurable: true },
    notDispatched: { value: true, configurable: true } })
  await expect(recordBugOperation(record,
    { site: "duckai", operation: "chat", stage: "chat-turn",
      retry: { dispatched: null } },
    async () => { throw undelivered })).rejects.toBe(undelivered)
  expect(events.at(-1).retry.dispatched).toBeNull()
  expect(events.at(-1).retry.safety).toBe("unsafe")
  expect(events.at(-1).detail.cause).toBe("uncertain-dispatch")
  expect(events.at(-1).detail.nextAction)
    .toBe("do-not-resend-check-site-tab")
})
