// Bug hunt cycle 60 runtime fixes (H59-4, H59-5, H59-6):
// - H59-4: a cached/replayed answer re-checks the CURRENT tool
//   policy before serving; a call disabled, unlisted,
//   forced-mismatched or schema-invalid under the new policy is
//   refused precise, never executed under the stale policy.
// - H59-5: a landed parallel/keyless answer runs the same
//   classification and guards as the primary path before pool
//   completion; repair/guard refusals never complete as final.
// - H59-6: repair-classified landed envelopes never complete as
//   final text and never reach the durable turn-complete persist.
// Synthetic answers only; no website traffic.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object"
  ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import {
  normalizeToolRequest, TOOL_CALL_OPEN, TOOL_CALL_CLOSE
} from "../../src/browser/tool-calls.mjs"
import { freshChat } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const READ = { type: "function", function: { name: "read_file",
  parameters: { type: "object",
    properties: { path: { type: "string" } }, required: ["path"] } } }
const WRITE = { type: "function", function: { name: "write_file",
  parameters: { type: "object",
    properties: { path: { type: "string" } }, required: ["path"] } } }
const envelope = (name, args) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify({ name, arguments: args })}\n${TOOL_CALL_CLOSE}`
const policy = (...tools) => normalizeToolRequest({ tools })

async function entryFixture() {
  const runtime = new BrowserRuntime("gemma")
  const pool = runtime.pool(randomUUID())
  const page = { isClosed: () => false }
  const entry = await pool.create(page,
    { key: "c60-fixture", agent: "", model: "ui-x", keys: ["k1"] })
  return { runtime, pool, page, entry }
}
const landed = (f, text, toolPolicy) =>
  f.runtime.completeLandedTurn(f.pool, f.entry, ["k1"],
    { text, checkpoint: { checkpointId: "cp-1",
      history: { answerCount: 1 } } }, toolPolicy)
const parallel = (f, text, toolPolicy, model = "ui-x") =>
  f.runtime.landedParallel(f.pool, f.entry,
    { keys: ["k1"], model: "ui-x" },
    { keys: ["k1"], model }, text, 1, toolPolicy)
const thrown = (fn) => { try { fn(); return null } catch (e) { return e } }

// --- H59-6: repair envelopes never finalize in completeLandedTurn ---

test("H59-6 landed repair envelopes refuse, never pool-complete or persist final", async () => {
  const cases = [
    // Unknown tool under the current policy.
    [envelope("delete_everything", {}), policy(READ),
      "BROWSER_TOOL_CALL_NOT_ALLOWED"],
    // Schema-invalid arguments.
    [envelope("read_file", {}), policy(READ),
      "BROWSER_TOOL_ARGUMENTS_INVALID"],
    // Envelope while tools are disabled.
    [envelope("read_file", { path: "a.txt" }),
      normalizeToolRequest({}), "BROWSER_TOOL_CALL_INVALID"],
    // Prose where a call is required.
    ["here is the answer", normalizeToolRequest(
      { tools: [READ], tool_choice: "required" }),
      "BROWSER_TOOL_CALL_REQUIRED"],
    // Malformed envelope drift.
    [`${TOOL_CALL_OPEN}\n{"name":"read_file",\n${TOOL_CALL_CLOSE}`,
      policy(READ), "BROWSER_TOOL_CALL_INVALID"]
  ]
  for (const [text, toolPolicy, code] of cases) {
    const f = await entryFixture()
    try {
      const checkpoints = []
      f.runtime.emitCheckpoint = (event) => checkpoints.push(event)
      const error = thrown(() => landed(f, text, toolPolicy))
      expect(error?.message).toBe(code)
      expect(error.innerStage).toBe("landed-turn")
      expect(error.nextStep).toContain("will not be resent")
      expect(error.repairExhausted).toBe(true)
      // Not completed as final text: no answer/message recorded
      // for a cached retry to resurrect, no turn-complete persist.
      expect(f.entry.assistantMessage ?? null).toBeNull()
      expect(f.entry.answer ?? "").toBe("")
      expect(f.entry.repairExhaustedCode).toBe(code)
      expect(f.entry.answers).toBe(1) // landed answer recorded once
      expect(f.entry.answerHashes).toHaveLength(1)
      expect(checkpoints).not.toContain("turn-complete")
      expect(checkpoints).not.toContain("tool-call-boundary")
    } finally { await f.runtime.dispose() }
  }
})

test("H59-6 landed valid call and plain text still complete", async () => {
  const f = await entryFixture()
  try {
    const call = landed(f, envelope("read_file", { path: "a.txt" }),
      policy(READ))
    expect(call.toolCall.function.name).toBe("read_file")
    expect(call.guardDecision.action).toBe("allow")
    expect(f.entry.assistantMessage.tool_calls[0].function.name)
      .toBe("read_file")
  } finally { await f.runtime.dispose() }
  const g = await entryFixture()
  try {
    const text = landed(g, "a plain landed answer", policy(READ))
    expect(text.toolCall).toBeNull()
    expect(text.text).toBe("a plain landed answer")
    expect(g.entry.answer).toBe("a plain landed answer")
  } finally { await g.runtime.dispose() }
})

// --- H59-5: landedParallel classification + guard ---

test("H59-5 landed parallel repair/guard answers refuse before completion", async () => {
  const cases = [
    [envelope("delete_everything", {}), policy(READ),
      "BROWSER_TOOL_CALL_NOT_ALLOWED"],
    [envelope("read_file", {}), policy(READ),
      "BROWSER_TOOL_ARGUMENTS_INVALID"],
    [envelope("read_file", { path: "a.txt" }),
      normalizeToolRequest({}), "BROWSER_TOOL_CALL_INVALID"],
    // Guard repair: prose action claim while tools are offered.
    ["I have edited the file and run the tests; everything passes.",
      policy(READ), "BROWSER_TOOL_PROSE_ACTION_CLAIM"]
  ]
  for (const [text, toolPolicy, code] of cases) {
    const f = await entryFixture()
    try {
      f.pool.markUncertain(["k1"], { agent: "", entry: f.entry,
        model: "ui-x" })
      const error = thrown(() => parallel(f, text, toolPolicy))
      expect(error?.message).toBe(code)
      expect(error.innerStage).toBe("landed-parallel")
      expect(error.nextStep).toContain("will not be resent")
      expect(f.entry.assistantMessage ?? null).toBeNull()
      expect(f.entry.answer ?? "").toBe("")
      expect(f.entry.repairExhaustedCode).toBe(code)
      expect(f.entry.answers).toBe(1)
      // Uncertain mark cleared: the refused turn is never resent.
      expect(f.pool.uncertainRecord(["k1"], "", "ui-x")).toBeNull()
    } finally { await f.runtime.dispose() }
  }
})

test("H59-5 landed parallel valid call completes as a guarded tool call", async () => {
  const f = await entryFixture()
  try {
    const result = parallel(f, envelope("read_file", { path: "a.txt" }),
      policy(READ))
    expect(result.cached).toBe(true)
    expect(result.toolCall.function.name).toBe("read_file")
    expect(result.guardDecision.action).toBe("allow")
    expect(f.entry.assistantMessage.tool_calls[0].id)
      .toBe(result.toolCall.id)
    expect(f.entry.awaitingToolCallName).toBe("read_file")
  } finally { await f.runtime.dispose() }
  const g = await entryFixture()
  try {
    const result = parallel(g, "plain landed probe answer",
      normalizeToolRequest({}))
    expect(result).toMatchObject({ text: "plain landed probe answer",
      toolCall: null, cached: true })
    expect(g.entry.answer).toBe("plain landed probe answer")
  } finally { await g.runtime.dispose() }
})

test("H59-5 refused landed answer does not fail a different-model probe", async () => {
  const f = await entryFixture()
  try {
    const result = parallel(f, envelope("delete_everything", {}),
      policy(READ), "ui-other")
    expect(result).toBeNull()
    expect(f.entry.assistantMessage ?? null).toBeNull()
    expect(f.entry.repairExhaustedCode)
      .toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
  } finally { await f.runtime.dispose() }
})

// --- H59-4: cached answers re-check the current tool policy ---

function cachedEntry(text, toolCall = null) {
  return { answer: text,
    assistantMessage: toolCall
      ? { role: "assistant", content: null, tool_calls: [toolCall] }
      : { role: "assistant", content: text } }
}
const cachedCall = { id: "call_cached", type: "function",
  function: { name: "read_file",
    arguments: JSON.stringify({ path: "a.txt" }) } }

test("H59-4 cached tool call refuses under a changed current policy", async () => {
  const f = await entryFixture()
  try {
    const entry = cachedEntry(
      envelope("read_file", { path: "a.txt" }), cachedCall)
    const cases = [
      // Tools removed entirely.
      [normalizeToolRequest({}), "BROWSER_TOOL_CALL_INVALID"],
      // tool_choice none disables the recorded call.
      [normalizeToolRequest({ tools: [READ], tool_choice: "none" }),
        "BROWSER_TOOL_CALL_INVALID"],
      // The recorded tool is no longer listed.
      [policy(WRITE), "BROWSER_TOOL_CALL_NOT_ALLOWED"],
      // A different tool is now forced.
      [normalizeToolRequest({ tools: [READ, WRITE],
        tool_choice: { type: "function",
          function: { name: "write_file" } } }),
        "BROWSER_TOOL_CALL_NOT_ALLOWED"],
      // The schema tightened: path must now be an integer.
      [policy({ type: "function", function: { name: "read_file",
        parameters: { type: "object",
          properties: { path: { type: "integer" } },
          required: ["path"] } } }),
        "BROWSER_TOOL_ARGUMENTS_INVALID"]
    ]
    for (const [toolPolicy, code] of cases) {
      const error = thrown(() =>
        f.runtime.assertCachedToolPolicy(entry, toolPolicy))
      expect(error?.message).toBe(code)
      expect(error.innerStage).toBe("cached-retry")
      expect(error.nextStep).toContain("not served or executed")
    }
    // The cached entry is untouched: the producing policy still
    // serves it, original call id preserved by the caller.
    expect(entry.assistantMessage.tool_calls[0].id).toBe("call_cached")
    expect(thrown(() =>
      f.runtime.assertCachedToolPolicy(entry, policy(READ)))).toBeNull()
  } finally { await f.runtime.dispose() }
})

test("H59-4 cached text refuses when current policy now requires a call", async () => {
  const f = await entryFixture()
  try {
    const entry = cachedEntry("a plain cached answer")
    const required = normalizeToolRequest(
      { tools: [READ], tool_choice: "required" })
    const error = thrown(() =>
      f.runtime.assertCachedToolPolicy(entry, required))
    expect(error?.message).toBe("BROWSER_TOOL_CALL_REQUIRED")
    expect(error.innerStage).toBe("cached-retry")
    // Same text under an auto policy still serves.
    expect(thrown(() =>
      f.runtime.assertCachedToolPolicy(entry, policy(READ)))).toBeNull()
    // An envelope recorded as text (tools were off) is not served
    // as final text once tools are on, nor executed unguarded.
    const envelopeText = cachedEntry(
      envelope("read_file", { path: "a.txt" }))
    const drift = thrown(() =>
      f.runtime.assertCachedToolPolicy(envelopeText, policy(READ)))
    expect(drift?.message).toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
    expect(drift.refusalReason).toBe("cached-text-now-tool-call")
  } finally { await f.runtime.dispose() }
})

// --- H59-4 end to end through chatTurn's cached claim ---

const AGENT = digest("c60-agent")
function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null,
    closest: () => null, dispatchEvent: () => true,
    getBoundingClientRect: () =>
      ({ width: 400, height: 40, left: 0, top: 0, right: 400,
        bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector),
        innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown")
        ? state.answers.length
        : selector.includes("menuitem") ? 0 : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        if (selector.includes("Start a new chat")) {
          state.answers = []; state.composerValue = ""
        }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () =>
        selector.includes("aria-haspopup") ? "Model X" : "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  const page = {
    state, url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {},
    close: async () => { state.closed = true },
    goto: async (url) => { state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false : null,
    locator
  }
  state.page = page
  return page
}

// Explicit 30s budget: five chatTurns through freshChat/preflight
// stability windows measured 4883.79ms isolated (6105.65ms on
// re-measure) and grow under batch load; assertions unchanged.
test("H59-4 chatTurn cached retry refuses when tools are withdrawn", { timeout: 30_000 }, async () => {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c60-"))
  const runtime = new BrowserRuntime("gemma",
    { captchaWaitMs: 5_000, timeoutMs: 10_000 })
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.stallSleep = async () => {}
  const model = createModelIdentity(
    { site: "gemma", value: "model-x", name: "Model X" }).id
  const row = { id: model, name: "Model X", fullName: "Model X",
    value: "model-x", kind: "named", orchestratorChosen: false,
    selected: true,
    scope: { site: "gemma", mode: null, modality: null,
      provider: null } }
  const catalogue = new Map([[model, row]])
  Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {},
    filterPresent: false, checkedValue: "model-x",
    scope: { site: "gemma", mode: null, modality: null,
      provider: null } }) })
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => {
      const p = fakePage({ url: runtime.site.url, answers: [],
        composerValue: "", closed: false, context })
      pages.push(p); return p
    },
    close: async () => {}
  }
  const anchor = fakePage({ url: runtime.site.url, answers: [],
    composerValue: "", closed: false, context })
  pages.push(anchor)
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.cacheCatalogue(profile, catalogue)
  const sends = []
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.()
    sends.push(options.prompt)
    options.onSubmit?.()
    page.state.composerValue = ""
    const text = envelope("read_file", { path: "a.txt" })
    page.state.answers.push(text)
    return text
  }
  const messages = [{ role: "user", content: "read a.txt" }]
  const scope = { key: "session-c60", agent: AGENT }
  const turn = (extra) =>
    runtime.chatTurn(profile, { model, messages, ...extra }, undefined, scope)
  try {
    const first = await turn({ tools: [READ] })
    expect(first.toolCall.function.name).toBe("read_file")
    expect(sends).toHaveLength(1)
    // Identical retry, same policy: cached, same call id.
    const retry = await turn({ tools: [READ] })
    expect(retry.cached).toBe(true)
    expect(retry.toolCall.id).toBe(first.toolCall.id)
    expect(sends).toHaveLength(1)
    // Identical retry with tools withdrawn: the recorded call
    // must not be served under the stale policy, and nothing
    // is dispatched by the refusal.
    const refused = await turn({}).catch((e) => e)
    expect(refused.message).toBe("BROWSER_TOOL_CALL_INVALID")
    expect(refused.innerStage).toBe("cached-retry")
    expect(refused.nextStep).toContain("not served or executed")
    expect(sends).toHaveLength(1)
    // Identical retry listing a different tool: also refused.
    const unlisted = await turn({ tools: [WRITE] }).catch((e) => e)
    expect(unlisted.message).toBe("BROWSER_TOOL_CALL_NOT_ALLOWED")
    expect(sends).toHaveLength(1)
    // Producing policy again: still serves from cache.
    const again = await turn({ tools: [READ] })
    expect(again.cached).toBe(true)
    expect(again.toolCall.id).toBe(first.toolCall.id)
    expect(sends).toHaveLength(1)
  } finally { await runtime.dispose() }
})

// Regression (sprint86 cycle60-budget): freshChat's draft guard
// resolved the composer with a 600ms settle whose expiry is a
// terminal BROWSER_PREFLIGHT_UNKNOWN, unlike the New Chat button's
// 600ms (navigation fallback) and every other composer resolution
// (2s). A healthy composer whose first read crosses 600ms under
// host load bricked freshChat; it must resolve within the same 2s
// bound as assertReady/waitEmptyChat, still fail-closed past it.
test("freshChat draft guard tolerates a slow first composer read", async () => {
  const site = siteById("gemma")
  const state = { url: site.url, answers: ["old"], composerValue: "",
    closed: false, context: null }
  const page = fakePage(state)
  let delayed = false
  const locator = page.locator
  page.locator = (selector) => {
    const target = locator(selector)
    if (selector === site.selectors.composer) {
      const evaluate = target.evaluate
      target.evaluate = async (fn, arg) => {
        if (!delayed) {
          delayed = true
          await new Promise((resolve) => setTimeout(resolve, 900))
        }
        return evaluate(fn, arg)
      }
    }
    return target
  }
  await freshChat(page, site, site.selectors)
  expect(delayed).toBe(true)
  expect(state.answers).toEqual([])
  expect(state.composerValue).toBe("")
})
