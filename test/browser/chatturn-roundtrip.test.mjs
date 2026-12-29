// WAVE5-16 chatTurn-level round-trip tests. Synthetic pages only; no
// website traffic, no uncertain resend. Covers, through the public
// BrowserRuntime.chatTurn entry point (not completeToolTurn alone):
// - tool round-trip: envelope -> host result -> final answer, cached
//   tool-call retry, sequential rounds, wrong correlation refusal;
// - R1 uncertain reconcile retry: an identical host retry after a
//   possibly-dispatched turn must reconcile from tab evidence
//   (landed answer served, exact draft redispatches once, no
//   evidence keeps BROWSER_TURN_UNCERTAIN and never resends);
// - R2 claim leak exit matrix: every chatTurn exit (success, cached,
//   bounds, catalogue, pre-submit, repair-exhausted, abort, queued
//   abort, lane-queue abort) must release/roll back its pool claim
//   so the scope stays reusable and no waiter is stranded;
// - R3 internal chunk ack uncertain: a chunked tool-result part
//   whose acknowledgement turn is uncertain must never be resent,
//   and a landed acknowledgement must resume the remaining parts,
//   never surface to the host as the final answer.
// WAVE5-17: the former test.failing "BUG R<n>:" cases are promoted
// to regular tests now that R1-R5 are fixed in runtime.mjs.
import { test as bunTest, expect } from "bun:test"
// Several cases intentionally hold turns open or run multi-send
// chunk/repair sequences with designed reconcile stability windows,
// so one case legitimately spans many seconds of wall clock; the
// per-test bound must leave load headroom above that sum instead of
// expiring mid-sequence and contaminating later cases with the
// still-settling background turn.
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 60_000) : bunTest(name, fn, 60_000)
test.failing = (name, fn) => bunTest.failing(name, fn, 60_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { digest } from "../../src/browser/conversations.mjs"

const AGENT = digest("parent-agent")
const TOOLS = [{ type: "function", function: { name: "read_file", parameters: {
  type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
const envelope = (args) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify({ name: "read_file", arguments: args })}\n${TOOL_CALL_CLOSE}`
const ackOf = (prompt) => prompt.match(/\[\[MAXROUTER_TOOL_RESULT_ACK\]\][^\n]*/)[0]
const isAckTurn = (prompt) => prompt.includes("MAXROUTER_TOOL_RESULT_ACK")
  && !prompt.includes("This is the final part")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(condition, label) {
  for (let i = 0; i < 6000 && !condition(); i++) await sleep(10)
  if (!condition()) throw new Error(`fixture timeout waiting for ${label}`)
}

function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue }, set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue }, set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector), innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length
        : selector.includes("menuitem") ? 0 : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        state.clicks.push(selector)
        if (selector.includes("Start a new chat")) {
          state.answers = []; state.userTurns = []; state.composerValue = ""
        }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => selector.includes("aria-haspopup") ? "Model X" : "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  const page = {
    state,
    url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {},
    close: async () => { state.closed = true },
    goto: async (url) => { state.navigations.push(url); state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    // Model the dispatched user bubble: prompt-echo counts are the
    // binding proof reconciliation requires (H56-4) when no prior
    // answer history exists; the hash leg is the restart form.
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
      : arg && typeof arg === "object" && arg.maxrouterPromptEcho
        ? { exact: (state.userTurns ?? []).filter((text) =>
            text.replace(/\s+/g, " ").trim()
              === String(arg.prompt).replace(/\s+/g, " ").trim()).length,
            body: 0 }
      : arg && typeof arg === "object" && arg.maxrouterPromptEchoHash
        ? { exact: (state.userTurns ?? []).filter((text) =>
            digest(text.replace(/\r\n?/g, "\n").replace(/\s+$/, ""))
              === arg.promptHash).length,
            body: 0 }
      : null,
    locator
  }
  state.page = page
  return page
}

// Keyed/durable turns run on gemma; keyless parallel probes run on
// duckai with simple selector overrides so the gemma hydration settle
// does not tax every probe dispatch. sendTurn is the only stubbed
// seam: claim, reconcile, chunking, guards and checkpoints are real.
async function fixture({ parallel = false } = {}) {
  const site = parallel ? "duckai" : "gemma"
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-roundtrip-"))
  // timeoutMs bounds one observation; turnTimeoutMs is the total
  // host-turn budget (queue + prep + every repair/chunk send). The
  // fixture must not shrink the total to the observation bound:
  // chunked/repair turns and intentionally gated lane turns exceed
  // 10s of wall clock under load and then fail with
  // BROWSER_HOST_TURN_TIMEOUT instead of the behaviour under test.
  // Keep the product-default total budget.
  const runtime = new BrowserRuntime(site, { captchaWaitMs: 5_000, timeoutMs: 10_000, turnTimeoutMs: 120_000 })
  if (parallel) runtime.selectors = {
    composer: "textarea", send: "button[aria-label=\"Send\"]",
    newChat: "button[aria-label=\"Start a new chat\"]",
    assistant: ".chat-markdown.bg-transparent.text-foreground",
    busy: "button[aria-label^=\"Stop\"]",
    // A picker-less map is not chat-ready (cycle 28): the trigger
    // already displays Model X, so text-identity selection proof
    // stands without opening a menu on the fake page.
    modelTrigger: "button[aria-haspopup=\"menu\"]",
    modelOptions: "[role=\"menuitem\"]", modelIdAttribute: "text"
  }
  runtime.checkpointStore = new CheckpointStore({ root })
  // Isolate the diagnostics sink: without this every turn appends
  // to the real shared bug-monitor timeline under its cross-process
  // lock, so parallel lanes/hosts stall these synthetic turns past
  // their budgets (measured 3x slower under load). Monitor
  // recording itself is covered by the bug-monitor tests.
  runtime.bugMonitor = () => {}
  runtime.stallSleep = async () => {}
  const model = createModelIdentity({ site, value: "model-x", name: "Model X" }).id
  const row = {
    id: model, name: "Model X", fullName: "Model X", value: "model-x",
    kind: "named", orchestratorChosen: false, selected: true,
    scope: { site, mode: null, modality: null, provider: null }
  }
  const catalogue = new Map([[model, row]])
  Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: "model-x", scope: { site, mode: null, modality: null, provider: null }
  }) })
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => {
      const p = fakePage({ url: runtime.site.url, answers: [], userTurns: [], composerValue: "",
        closed: false, clicks: [], navigations: [], context })
      pages.push(p); return p
    },
    close: async () => {}
  }
  const anchor = fakePage({ url: runtime.site.url, answers: [], userTurns: [], composerValue: "",
    closed: false, clicks: [], navigations: [], context })
  pages.push(anchor)
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.cacheCatalogue(profile, catalogue)
  const sends = []
  let script = async () => "answer"
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.()
    sends.push({ page, prompt: options.prompt })
    page.state.userTurns.push(options.prompt)
    options.onSubmit?.()
    page.state.composerValue = ""
    const text = await script(sends.length, options, page)
    if (typeof text === "string") page.state.answers.push(text)
    return text
  }
  const turn = (messages, extra = {}, scope = { key: "session-1", agent: AGENT }, signal) =>
    runtime.chatTurn(profile, { model, messages, ...extra }, signal, scope)
  const probe = (messages, signal) =>
    runtime.chatTurn(profile, { model, messages }, signal)
  const pool = () => runtime.pool(profile)
  const entries = () => [...pool().entries.values()]
  // R2 invariant: no entry left busy/reserved, no stranded waiter.
  const expectNoClaimLeak = () => {
    for (const entry of entries()) {
      expect(entry.busy).toBe(false)
      expect(entry.reservation).toBe(false)
      expect(entry.claimWaiters?.length || 0).toBe(0)
    }
    expect(pool().tabWaiters.length).toBe(0)
  }
  return { runtime, profile, model, anchor, pages, sends, turn, probe,
    pool, entries, expectNoClaimLeak, scriptSend: (fn) => { script = fn } }
}

// --- chatTurn tool round-trip ------------------------------------------------

test("tool round-trip: envelope, host result, final answer, cached retries dispatch nothing", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => n === 1 ? envelope({ path: "a.txt" }) : "final: file says hello")
    const m1 = [{ role: "user", content: "read a.txt" }]
    const r1 = await f.turn(m1, { tools: TOOLS })
    expect(r1.toolCall.function.name).toBe("read_file")
    expect(JSON.parse(r1.toolCall.function.arguments)).toEqual({ path: "a.txt" })
    expect(r1.cached).toBe(false)
    expect(r1.dispatchCount).toBe(1)
    // Identical host retry of the tool-call turn: same call id, no dispatch.
    const retryCall = await f.turn(m1, { tools: TOOLS })
    expect(retryCall.cached).toBe(true)
    expect(retryCall.toolCall.id).toBe(r1.toolCall.id)
    expect(f.sends).toHaveLength(1)
    const m2 = [...m1,
      { role: "assistant", content: null, tool_calls: [r1.toolCall] },
      { role: "tool", tool_call_id: r1.toolCall.id, name: "read_file", content: "hello-from-file" }]
    const r2 = await f.turn(m2, { tools: TOOLS })
    expect(r2.text).toBe("final: file says hello")
    expect(r2.toolCall).toBeNull()
    expect(r2.onlyNewTurnSent).toBe(true)
    expect(r2.conversationId).toBe(r1.conversationId)
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].prompt).toContain("hello-from-file")
    expect(f.sends[1].prompt).not.toContain("read a.txt")
    const retryFinal = await f.turn(m2, { tools: TOOLS })
    expect(retryFinal).toMatchObject({ text: "final: file says hello", cached: true, dispatchCount: 0 })
    expect(f.sends).toHaveLength(2)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("sequential tool rounds; wrong correlation refuses with no dispatch and no leak", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => n === 1 ? envelope({ path: "a.txt" })
      : n === 2 ? envelope({ path: "b.txt" }) : "both read")
    const m1 = [{ role: "user", content: "read a then b" }]
    const r1 = await f.turn(m1, { tools: TOOLS })
    const wrong = [...m1,
      { role: "assistant", content: null, tool_calls: [r1.toolCall] },
      { role: "tool", tool_call_id: "call_wrong", name: "read_file", content: "x" }]
    await expect(f.turn(wrong, { tools: TOOLS })).rejects.toThrow("BROWSER_TOOL_HISTORY_INVALID")
    expect(f.sends).toHaveLength(1)
    f.expectNoClaimLeak()
    const m2 = [...m1,
      { role: "assistant", content: null, tool_calls: [r1.toolCall] },
      { role: "tool", tool_call_id: r1.toolCall.id, name: "read_file", content: "AAA" }]
    const r2 = await f.turn(m2, { tools: TOOLS })
    expect(JSON.parse(r2.toolCall.function.arguments).path).toBe("b.txt")
    expect(f.sends[1].prompt).toContain("AAA")
    const m3 = [...m2,
      { role: "assistant", content: null, tool_calls: [r2.toolCall] },
      { role: "tool", tool_call_id: r2.toolCall.id, name: "read_file",
        content: "permission denied", is_error: true }]
    const r3 = await f.turn(m3, { tools: TOOLS })
    expect(r3.text).toBe("both read")
    expect(f.sends[2].prompt).toContain("Tool status: ERROR")
    expect(f.sends).toHaveLength(3)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

// --- R1 uncertain reconcile retry ---------------------------------------------

test("R1 parallel probe: no-evidence retry refuses without resend, landed retry serves cached", async () => {
  const f = await fixture({ parallel: true })
  try {
    f.scriptSend(async () => { throw new Error("BROWSER_RESPONSE_TIMEOUT") })
    const messages = [{ role: "user", content: "probe uncertain q" }]
    await expect(f.probe(messages)).rejects.toThrow("BROWSER_RESPONSE_TIMEOUT")
    expect(f.sends).toHaveLength(1)
    expect(f.pool().uncertain.size).toBe(1)
    f.expectNoClaimLeak()
    // Composer empty, no answer: no evidence either way. The retry
    // must refuse precisely and dispatch nothing.
    f.scriptSend(async () => "MUST NOT DISPATCH")
    await expect(f.probe(messages)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(1)
    f.expectNoClaimLeak()
    // The answer lands on the originating tab; the next identical
    // retry reconciles and serves it with zero new dispatch.
    f.entries()[0].page.state.answers.push("late landed probe answer")
    const landed = await f.probe(messages)
    expect(landed).toMatchObject({ text: "late landed probe answer", cached: true, dispatchCount: 0 })
    expect(f.sends).toHaveLength(1)
    expect(f.pool().uncertain.size).toBe(0)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R1 keyed continuation: no-evidence retry refuses without resend and releases the claim", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => {
      if (n === 1) return "first answer"
      throw new Error("BROWSER_RESPONSE_TIMEOUT")
    })
    const m1 = [{ role: "user", content: "q1" }]
    await f.turn(m1)
    const m2 = [...m1, { role: "assistant", content: "first answer" },
      { role: "user", content: "q2" }]
    await expect(f.turn(m2)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(2)
    f.scriptSend(async () => "MUST NOT DISPATCH")
    await expect(f.turn(m2)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(2)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R1: keyed continuation landed retry serves the landed answer, no resend", async () => {
  // Observed: ReferenceError "effectiveKeys is not defined" from the
  // non-parallel reconcile branch in chatTurn (runtime.mjs claim
  // catch), so a landed keyed answer can never be served on retry.
  const f = await fixture()
  try {
    f.scriptSend(async (n) => {
      if (n === 1) return "first answer"
      throw new Error("BROWSER_RESPONSE_TIMEOUT")
    })
    const m1 = [{ role: "user", content: "q1" }]
    await f.turn(m1)
    const m2 = [...m1, { role: "assistant", content: "first answer" },
      { role: "user", content: "q2" }]
    await expect(f.turn(m2)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    f.entries()[0].page.state.answers.push("q2 landed answer")
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const landed = await f.turn(m2)
    expect(landed.text).toBe("q2 landed answer")
    expect(landed.dispatchCount).toBe(0)
    expect(f.sends).toHaveLength(2)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R1: keyed first-turn uncertain landed retry reconciles instead of CONFLICT", async () => {
  // Observed: BROWSER_CONVERSATION_CONFLICT "conversation identity is
  // already in use by a live conversation" on every identical retry.
  // find() takes the stale-entry branch (request still empty) and its
  // live-entry guard fires before the uncertain-turn guard, so the
  // reconcile path in chatTurn is unreachable for a first turn.
  const f = await fixture()
  try {
    f.scriptSend(async () => { throw new Error("BROWSER_RESPONSE_TIMEOUT") })
    const messages = [{ role: "user", content: "keyed first uncertain q" }]
    await expect(f.turn(messages)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(1)
    f.entries()[0].page.state.answers.push("late landed keyed answer")
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const landed = await f.turn(messages)
    expect(landed.text).toBe("late landed keyed answer")
    expect(landed.dispatchCount).toBe(0)
    expect(f.sends).toHaveLength(1)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R1: keyed uncertain retry with closed tab stays TURN_UNCERTAIN, never CONFLICT", async () => {
  // Live Duck.ai/Magpie evidence (2026-12-21): one dispatch, busy
  // seen, no answer landed, turn uncertain; the host's identical
  // retry surfaced BROWSER_CONVERSATION_CONFLICT because find()'s
  // live-entry guard fired and the tab was already closed, so
  // reconciliation could not run. The true state is uncertain.
  const f = await fixture()
  try {
    f.scriptSend(async () => { throw new Error("BROWSER_RESPONSE_TIMEOUT") })
    const messages = [{ role: "user", content: "keyed uncertain closed tab q" }]
    await expect(f.turn(messages)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(1)
    await f.entries()[0].page.close()
    f.scriptSend(async () => "MUST NOT DISPATCH")
    await expect(f.turn(messages)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(1)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R1: parallel draft-evidence retry dispatches fresh in that same retry", async () => {
  // Observed: reconcile proves not-dispatched (exact draft in the
  // composer), deletes the entry and keeps the tab warm, then the
  // fresh dispatch on that warm tab fails
  // BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY because the draft is still
  // there; only a third identical call succeeds. The keyed path has
  // resumeDraft for this; the parallel path does not.
  const f = await fixture({ parallel: true })
  try {
    f.scriptSend(async (n, options, page) => {
      if (n === 1) {
        page.state.composerValue = options.prompt
        throw new Error("BROWSER_TURN_UNCERTAIN")
      }
      return "fresh probe answer"
    })
    const messages = [{ role: "user", content: "probe draft q" }]
    await expect(f.probe(messages)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    const retried = await f.probe(messages)
    expect(retried.text).toBe("fresh probe answer")
    expect(retried.cached).toBe(false)
    expect(f.sends).toHaveLength(2)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

// --- R2 claim leak exit matrix -------------------------------------------------

test("R2 exits: bounds and catalogue failures roll back the reservation, scope reusable", async () => {
  const f = await fixture()
  try {
    await expect(f.turn([{ role: "user", content: "x".repeat(600_000) }]))
      .rejects.toThrow("BROWSER_BOUNDS_EXCEEDED")
    expect(f.sends).toHaveLength(0)
    expect(f.entries()).toHaveLength(0)
    f.expectNoClaimLeak()
    const other = createModelIdentity({ site: "gemma", value: "model-y", name: "Model Y" }).id
    await expect(f.runtime.chatTurn(f.profile,
      { model: other, messages: [{ role: "user", content: "hi" }] },
      undefined, { key: "session-1", agent: AGENT }))
      .rejects.toThrow(/BROWSER_(MODEL_UNAVAILABLE|CATALOGUE_EMPTY|CATALOGUE_INCOMPLETE)/)
    expect(f.sends).toHaveLength(0)
    f.expectNoClaimLeak()
    f.scriptSend(async () => "scope still works")
    expect((await f.turn([{ role: "user", content: "hi" }])).text).toBe("scope still works")
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R2 exits: pre-submit failure and repair exhaustion release the claim", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => {
      const error = new Error("BROWSER_PREFLIGHT_BLOCKED")
      error.notDispatched = true
      throw error
    })
    await expect(f.turn([{ role: "user", content: "preflight q" }]))
      .rejects.toThrow("BROWSER_PREFLIGHT_BLOCKED")
    f.expectNoClaimLeak()
    f.scriptSend(async () => "recovered")
    expect((await f.turn([{ role: "user", content: "preflight q" }])).text).toBe("recovered")
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }

  const g = await fixture()
  try {
    g.scriptSend(async () => `${TOOL_CALL_OPEN}\n{bad json\n${TOOL_CALL_CLOSE}`)
    const messages = [{ role: "user", content: "repair q" }]
    await expect(g.turn(messages, { tools: TOOLS })).rejects.toThrow("BROWSER_TOOL_CALL_INVALID")
    const sendsAfterExhaustion = g.sends.length
    g.expectNoClaimLeak()
    // Identical retry refuses without dispatch; a new deliberate
    // message continues the same conversation.
    await expect(g.turn(messages, { tools: TOOLS })).rejects.toThrow("BROWSER_TOOL_CALL_INVALID")
    expect(g.sends).toHaveLength(sendsAfterExhaustion)
    g.scriptSend(async () => "new message answer")
    const continued = await g.turn(
      [...messages, { role: "user", content: "try differently" }], { tools: TOOLS })
    expect(continued.text).toBe("new message answer")
    g.expectNoClaimLeak()
  } finally { await g.runtime.dispose() }
})

test("R2 exits: abort during send settles in background, then claim is released and retry cached", async () => {
  const f = await fixture()
  try {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    f.scriptSend(async () => { await gate; return "background answer" })
    const controller = new AbortController()
    const messages = [{ role: "user", content: "abort q" }]
    const pending = f.turn(messages, {}, { key: "session-1", agent: AGENT }, controller.signal)
    await until(() => f.sends.length === 1, "dispatch")
    controller.abort(new Error("host cancelled"))
    await expect(pending).rejects.toThrow("host cancelled")
    // Background observation still owns the claim until it settles.
    expect(f.entries()[0].busy).toBe(true)
    release()
    await until(() => f.entries()[0].busy === false, "background settle")
    f.expectNoClaimLeak()
    const retry = await f.turn(messages)
    expect(retry).toMatchObject({ text: "background answer", cached: true, dispatchCount: 0 })
    expect(f.sends).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})

test("R2 exits: abort while entry-waiting removes the waiter, continuation still works", async () => {
  const f = await fixture()
  try {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    f.scriptSend(async (n) => {
      if (n === 1) { await gate; return "first" }
      return "second"
    })
    const m1 = [{ role: "user", content: "q1" }]
    const first = f.turn(m1)
    await until(() => f.sends.length === 1, "first dispatch")
    const controller = new AbortController()
    const m2 = [...m1, { role: "assistant", content: "first" },
      { role: "user", content: "q2" }]
    const queued = f.turn(m2, {}, { key: "session-1", agent: AGENT }, controller.signal)
    await until(() => (f.entries()[0].claimWaiters?.length || 0) === 1, "entry waiter")
    controller.abort(new Error("cancel queued"))
    await expect(queued).rejects.toThrow("cancel queued")
    expect(f.entries()[0].claimWaiters?.length || 0).toBe(0)
    release()
    expect((await first).text).toBe("first")
    expect((await f.turn(m2)).text).toBe("second")
    expect(f.sends).toHaveLength(2)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R2: abort while lane-queued releases the claim, scope reusable", async () => {
  // Observed: chatTurn claims the conversation before parallelProbe;
  // when the lane queue waiter aborts, the operation never runs, so
  // trackedOperation's release/rollback never runs either. The
  // reservation stays busy forever and an identical retry queues
  // entry-wait behind it indefinitely (scope wedged, tab slot held).
  const f = await fixture()
  try {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    f.scriptSend(async (n, options) => {
      if (options.prompt.includes("GATED")) await gate
      return `ans ${n}`
    })
    const gated = [1, 2, 3, 4].map((i) =>
      f.turn([{ role: "user", content: `GATED ${i}` }], {},
        { key: `gated-${i}`, agent: AGENT }))
    await until(() => f.sends.length === 4, "lane full")
    const controller = new AbortController()
    const fifth = f.turn([{ role: "user", content: "fifth task" }], {},
      { key: "fifth", agent: AGENT }, controller.signal)
    await until(() => f.entries().some((e) => e.scope.endsWith("\0fifth")), "fifth claim")
    controller.abort(new Error("user cancelled"))
    await expect(fifth).rejects.toThrow("user cancelled")
    release()
    await Promise.all(gated)
    f.expectNoClaimLeak()
    const retry = await f.turn([{ role: "user", content: "fifth task" }], {},
      { key: "fifth", agent: AGENT }, AbortSignal.timeout(30_000))
    expect(retry.text).toContain("ans")
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R2: disposed runtime claim settles, next instance can use the scope", async () => {
  // Same root as the lane-queue leak: chatTurn claims before
  // parallelProbe's disposed check, the operation never runs, and
  // the reservation is never rolled back. Pools are shared per site
  // across runtime instances, so the next instance inherits the wedge.
  const f = await fixture()
  const messages = [{ role: "user", content: "disposed q" }]
  await f.runtime.dispose()
  await expect(f.turn(messages)).rejects.toThrow("BROWSER_RUNTIME_CLOSED")
  f.expectNoClaimLeak()
  const next = new BrowserRuntime("gemma", { captchaWaitMs: 5_000, timeoutMs: 10_000, turnTimeoutMs: 120_000 })
  try {
    next.checkpointStore = f.runtime.checkpointStore
    next.bugMonitor = () => {}
    next.stallSleep = async () => {}
    // Dispose cleared shared context/catalogue state; reattach the
    // surviving fake tab/catalogue like a host restart would.
    f.anchor.state.closed = false
    next.contexts.set(f.profile, f.anchor.state.context)
    next.connectedPages.set(f.profile, f.anchor)
    const row = {
      id: f.model, name: "Model X", fullName: "Model X", value: "model-x",
      kind: "named", orchestratorChosen: false, selected: true,
      scope: { site: "gemma", mode: null, modality: null, provider: null }
    }
    const catalogue = new Map([[f.model, row]])
    Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
      complete: true, status: "complete", counts: {}, filterPresent: false,
      checkedValue: "model-x",
      scope: { site: "gemma", mode: null, modality: null, provider: null }
    }) })
    next.cacheCatalogue(f.profile, catalogue)
    next.sendTurn = async (page, options) => {
      await options.beforeSubmit?.()
      page.state.userTurns.push(options.prompt)
      options.onSubmit?.()
      page.state.composerValue = ""
      page.state.answers.push("after restart")
      return "after restart"
    }
    const retry = await next.chatTurn(f.profile,
      { model: f.model, messages }, AbortSignal.timeout(30_000),
      { key: "session-1", agent: AGENT })
    expect(retry.text).toBe("after restart")
  } finally { await next.dispose() }
})

// --- R3 internal chunk ack uncertain -------------------------------------------

async function chunkFixture() {
  const f = await fixture()
  const content = "z".repeat(200_000)
  const m1 = [{ role: "user", content: "read big" }]
  return { f, content, m1,
    m2For: (r1) => [...m1,
      { role: "assistant", content: null, tool_calls: [r1.toolCall] },
      { role: "tool", tool_call_id: r1.toolCall.id, name: "read_file", content }] }
}

test("R3 chunked delivery at chatTurn level: acks internal, final completes, dispatch counted", async () => {
  const { f, m1, m2For } = await chunkFixture()
  try {
    f.scriptSend(async (n, options) => n === 1 ? envelope({ path: "big.txt" })
      : isAckTurn(options.prompt) ? ackOf(options.prompt) : "chunk final answer")
    const r1 = await f.turn(m1, { tools: TOOLS })
    const r2 = await f.turn(m2For(r1), { tools: TOOLS })
    expect(r2.text).toBe("chunk final answer")
    const parts = f.sends.length - 1
    expect(parts).toBeGreaterThan(1)
    expect(r2.dispatchCount).toBe(parts)
    const chunk = [...f.entries()[0].chunkDeliveries.values()][0]
    expect(chunk.completed).toBe(true)
    expect(chunk.acked.size).toBe(chunk.manifest.partCount)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R3 chunk ack uncertain with no evidence: retry refuses, part never resent", async () => {
  const { f, m1, m2For } = await chunkFixture()
  try {
    f.scriptSend(async (n) => {
      if (n === 1) return envelope({ path: "big.txt" })
      throw new Error("BROWSER_RESPONSE_TIMEOUT")
    })
    const r1 = await f.turn(m1, { tools: TOOLS })
    const m2 = m2For(r1)
    await expect(f.turn(m2, { tools: TOOLS })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(2) // seed + part 1 only
    f.scriptSend(async () => "MUST NOT DISPATCH")
    await expect(f.turn(m2, { tools: TOOLS })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(2)
    const chunk = [...f.entries()[0].chunkDeliveries.values()][0]
    expect(chunk.completed).toBe(false)
    expect(chunk.acked.size).toBe(0)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R3: landed chunk acknowledgement resumes remaining parts, never served as answer", async () => {
  // Observed: the identical retry dies with ReferenceError
  // "effectiveKeys is not defined" (R1 branch). Even with that
  // fixed, completeLandedTurn would serve the internal ack line as
  // the host answer: chunk state stays acked=[] completed=false and
  // parts 2..n are never sent, so the model never receives the
  // tool result while the host is told the turn completed.
  const { f, m1, m2For } = await chunkFixture()
  try {
    f.scriptSend(async (n) => {
      if (n === 1) return envelope({ path: "big.txt" })
      throw new Error("BROWSER_RESPONSE_TIMEOUT")
    })
    const r1 = await f.turn(m1, { tools: TOOLS })
    const m2 = m2For(r1)
    await expect(f.turn(m2, { tools: TOOLS })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(2)
    // The part-1 acknowledgement lands on the tab after the failure.
    f.entries()[0].page.state.answers.push(ackOf(f.sends[1].prompt))
    f.scriptSend(async (n, options) =>
      isAckTurn(options.prompt) ? ackOf(options.prompt) : "chunk final answer")
    const retried = await f.turn(m2, { tools: TOOLS })
    expect(retried.text).toBe("chunk final answer")
    expect(retried.text).not.toContain("MAXROUTER_TOOL_RESULT_ACK")
    expect(retried.text).not.toContain("MULTIVERSE_TOOL_RESULT_ACK")
    // Part 1 was dispatched exactly once; remaining parts followed.
    const part1Sends = f.sends.filter((s) => s.prompt.includes("part 1 of"))
    expect(part1Sends).toHaveLength(1)
    expect(f.sends.length).toBeGreaterThan(2)
    const chunk = [...f.entries()[0].chunkDeliveries.values()][0]
    expect(chunk.completed).toBe(true)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R3: chunk final part landed via in-call reconcile counts dispatches and completes delivery", async () => {
  // Observed: text is served correctly, but dispatchCount reports 1
  // for a turn that dispatched every part, and chunk state stays
  // completed=false with the final part unacked, so the delivery
  // dedupe guard would not recognise this delivery as completed.
  const { f, m1, m2For } = await chunkFixture()
  try {
    f.scriptSend(async (n, options, page) => {
      if (n === 1) return envelope({ path: "big.txt" })
      if (isAckTurn(options.prompt)) return ackOf(options.prompt)
      page.state.answers.push("chunk final landed")
      throw new Error("BROWSER_RESPONSE_TIMEOUT")
    })
    const r1 = await f.turn(m1, { tools: TOOLS })
    const r2 = await f.turn(m2For(r1), { tools: TOOLS })
    expect(r2.text).toBe("chunk final landed")
    expect(r2.dispatchCount).toBe(f.sends.length - 1)
    const chunk = [...f.entries()[0].chunkDeliveries.values()][0]
    expect(chunk.completed).toBe(true)
    expect(chunk.acked.has(chunk.manifest.partCount)).toBe(true)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

// --- R4/R5/R3 resume and concurrency -------------------------------------------

test("R4 marker repair challenge-blocked pre-submit resumes repair prompt, never original", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n, options, page) => {
      if (n === 1) return `${TOOL_CALL_OPEN}\n{bad json\n${TOOL_CALL_CLOSE}`
      if (n === 2) {
        // Challenge blocks the repair send before submit: draft
        // stays in the composer, nothing dispatched.
        f.entries()[0].submitted = false
        page.state.composerValue = options.prompt
        const error = new Error("BROWSER_CAPTCHA_REQUIRED")
        error.challengeWaiting = true
        error.notDispatched = true
        throw error
      }
      return envelope({ path: "repaired.txt" })
    })
    const result = await f.turn([{ role: "user", content: "ORIGINAL TASK read repaired" }],
      { tools: TOOLS })
    expect(result.toolCall.function.name).toBe("read_file")
    expect(JSON.parse(result.toolCall.function.arguments).path).toBe("repaired.txt")
    const originalSends = f.sends.filter((s) => s.prompt.includes("ORIGINAL TASK"))
    expect(originalSends).toHaveLength(1)
    expect(f.sends).toHaveLength(3)
    expect(f.sends[2].prompt).toBe(f.sends[1].prompt)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R3 marker repair uncertain landed resumes state machine, no resend", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => {
      if (n === 1) return `${TOOL_CALL_OPEN}\n{bad json\n${TOOL_CALL_CLOSE}`
      throw new Error("BROWSER_RESPONSE_TIMEOUT")
    })
    const messages = [{ role: "user", content: "repair uncertain task" }]
    await expect(f.turn(messages, { tools: TOOLS })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(2)
    // The repair answer lands after the failure.
    f.entries()[0].page.state.answers.push(envelope({ path: "landed.txt" }))
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const retried = await f.turn(messages, { tools: TOOLS })
    expect(retried.toolCall.function.name).toBe("read_file")
    expect(JSON.parse(retried.toolCall.function.arguments).path).toBe("landed.txt")
    expect(f.sends).toHaveLength(2)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R3 landed internal ack without state machine fails closed, never final", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => envelope({ path: "big.txt" }))
    const m1 = [{ role: "user", content: "read big" }]
    const r1 = await f.turn(m1, { tools: TOOLS })
    const entry = f.entries()[0]
    const ack = "[[MAXROUTER_TOOL_RESULT_ACK]] delivery=0123456789abcdef part=1/3 bytes=0-10 check=0123456789ab"
    expect(() => f.runtime.completeLandedTurn(f.pool(), entry, ["k-ack"], {
      text: ack, checkpoint: { checkpointId: "cp-1", history: { answerCount: 2 } }
    }, { enabled: true, tools: TOOLS })).toThrow("BROWSER_TURN_UNCERTAIN")
    expect(entry.repairExhaustedKeys).toEqual(["k-ack"])
    expect(entry.answer).not.toBe(ack)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R5 duplicate retry while original in flight waits, never reconciles or redispatches", async () => {
  const f = await fixture()
  try {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    f.scriptSend(async () => { await gate; return "in flight answer" })
    const messages = [{ role: "user", content: "concurrent q" }]
    const first = f.turn(messages)
    await until(() => f.sends.length === 1, "first dispatch")
    const duplicate = f.turn(messages)
    await sleep(300)
    expect(f.sends).toHaveLength(1)
    release()
    expect((await first).text).toBe("in flight answer")
    const dup = await duplicate
    expect(dup).toMatchObject({ text: "in flight answer", cached: true, dispatchCount: 0 })
    expect(f.sends).toHaveLength(1)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})

test("R5 repair continuation queues behind claim waiters instead of stealing the entry", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => `${TOOL_CALL_OPEN}\n{bad json\n${TOOL_CALL_CLOSE}`)
    const messages = [{ role: "user", content: "repair fairness q" }]
    await expect(f.turn(messages, { tools: TOOLS })).rejects.toThrow("BROWSER_TOOL_CALL_INVALID")
    const entry = f.entries()[0]
    const sendsBefore = f.sends.length
    // A queued claim waiter owns FIFO priority on the idle entry.
    const waiter = f.pool()._enqueueWaiter(entry.claimWaiters, "entry-wait", {})
    f.scriptSend(async () => "continuation answer")
    const continued = f.turn(
      [...messages, { role: "user", content: "try differently" }], { tools: TOOLS })
    await sleep(300)
    expect(f.sends).toHaveLength(sendsBefore)
    // The waiter settles without taking the entry; the manual
    // claim must wake/be woken through the pool queue.
    f.pool()._removeWaiter(entry.claimWaiters, waiter)
    f.pool()._wakeEntryWaiter(entry)
    expect((await continued).text).toBe("continuation answer")
    expect(f.sends).toHaveLength(sendsBefore + 1)
    f.expectNoClaimLeak()
  } finally { await f.runtime.dispose() }
})
