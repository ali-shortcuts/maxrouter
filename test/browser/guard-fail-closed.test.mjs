// WAVE5-11 guard fail-closed fixtures (H3): a guard exception or an
// unprovable deep-schema escalation must never yield a tool call to
// the host, never be silently dropped, and always surface a precise
// code. Synthetic answers only; no website traffic.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { normalizeToolRequest, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"

const READ = { type: "function", function: { name: "read_file", parameters: {
  type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }
// $ref + format: the deep validator cannot prove these keywords.
const CONFIGURE = { type: "function", function: { name: "configure", parameters: {
  type: "object",
  properties: {
    mode: { $ref: "#/$defs/mode" },
    when: { type: "string", format: "date-time" }
  },
  required: ["mode"] } } }
const envelope = (name, args) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify({ name, arguments: args })}\n${TOOL_CALL_CLOSE}`
// Raw envelope whose argument string carries a lone surrogate: JSON
// parses, the shallow layer accepts a string, canonical hashing in
// the guard throws. Exactly the adversarial shape that used to
// disable every guard check and dispatch anyway.
const LONE_SURROGATE_CALL =
  `${TOOL_CALL_OPEN}\n{"name":"read_file","arguments":{"path":"\\ud800"}}\n${TOOL_CALL_CLOSE}`

async function toolFixture(answers) {
  const runtime = new BrowserRuntime("gemma")
  const pool = runtime.pool(randomUUID())
  const page = { isClosed: () => false }
  const entry = await pool.create(page,
    { key: "guard-fixture", agent: "", model: "ui-x", keys: ["k1"] })
  entry.busy = true
  const sends = []
  runtime.sendTurn = async (_page, options) => {
    sends.push(options)
    entry.submitted = true
    const text = typeof answers === "function"
      ? answers(sends.length) : answers[sends.length - 1]
    if (text === undefined) throw new Error("fixture exhausted: unexpected extra send")
    return text
  }
  const turn = (toolPolicy, keys = ["k1"]) => runtime.completeToolTurn({
    page, pool, entry, keys, prompt: "go", toolPolicy,
    sendOptions: { timeoutMs: 10_000 } })
  return { runtime, pool, page, entry, sends, turn }
}
const policy = (...tools) => normalizeToolRequest({ tools })

test("guard exception on a tool call is a coded stop decision, never null", async () => {
  const f = await toolFixture([])
  try {
    const decision = f.runtime.observeGuardAnswer(f.entry, LONE_SURROGATE_CALL,
      policy(READ), { kind: "tool-call", toolCall: {
        id: "call_1", type: "function",
        function: { name: "read_file", arguments: "{\"path\":\"\\ud800\"}" } } })
    expect(decision).not.toBeNull()
    expect(decision.action).toBe("stop")
    expect(decision.code).toBe("BROWSER_AGENT_GUARD_INVALID_INPUT")
    expect(decision.reason).toBe("guard-error")
    expect(f.entry.guardDecision).toBe(decision)
    // The failed observation recorded no allowed/pending call.
    expect(f.entry.guardState?.calls ?? []).toEqual([])
  } finally { await f.runtime.dispose() }
})

test("completeToolTurn: guard-throwing tool call is refused, no dispatch to host", async () => {
  // Guard state corrupted mid-turn: observing the (otherwise valid)
  // tool call throws inside the guard.
  let f
  f = await toolFixture(() => {
    f.entry.guardState = { version: 99, calls: "nope", toolSteps: 0 }
    return envelope("read_file", { path: "a.txt" })
  })
  try {
    const error = await f.turn(policy(READ)).catch((e) => e)
    expect(error.message).toBe("BROWSER_AGENT_GUARD_INVALID_INPUT")
    expect(error.repairExhausted).toBe(true)
    expect(f.sends).toHaveLength(1) // the answer itself; no repair send
    expect(f.entry.assistantMessage ?? null).toBeNull() // never pool-completed
    expect(f.entry.awaitingToolCallName ?? null).toBeNull()
    expect(f.entry.repairExhaustedCode).toBe("BROWSER_AGENT_GUARD_INVALID_INPUT")
  } finally { await f.runtime.dispose() }
})

test("completeToolTurn: corrupt guard state refuses even a plain text answer", async () => {
  const f = await toolFixture(["a perfectly ordinary answer"])
  try {
    f.entry.guardState = { version: 99, calls: "nope", toolSteps: 0 }
    const error = await f.turn(policy(READ)).catch((e) => e)
    expect(error.message).toContain("BROWSER_AGENT_GUARD_INVALID_INPUT")
    expect(f.sends).toHaveLength(0) // refused before any dispatch
    expect(f.entry.assistantMessage ?? null).toBeNull()
  } finally { await f.runtime.dispose() }
})

test("observeGuardToolResult: guard exception is a coded stop; no pending stays null", async () => {
  const f = await toolFixture([envelope("read_file", { path: "a.txt" })])
  try {
    // No pending call yet: designed no-evidence case, still null.
    expect(f.runtime.observeGuardToolResult(f.entry, { content: "orphan" })).toBeNull()
    const allowed = await f.turn(policy(READ))
    expect(allowed.toolCall.function.name).toBe("read_file")
    const decision = f.runtime.observeGuardToolResult(f.entry,
      { content: "result \ud800 with a lone surrogate" })
    expect(decision).not.toBeNull()
    expect(decision.action).toBe("stop")
    expect(decision.code).toBe("BROWSER_AGENT_GUARD_INVALID_INPUT")
    expect(f.entry.guardDecision).toBe(decision)
  } finally { await f.runtime.dispose() }
})

test("deep-schema escalation is refused precise, escalations surfaced, no tool dispatch", async () => {
  const f = await toolFixture([envelope("configure", { mode: "fast", when: "tomorrow" })])
  try {
    const error = await f.turn(policy(CONFIGURE)).catch((e) => e)
    expect(error.message).toBe("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    expect(error.repairExhausted).toBe(true)
    const keywords = (error.guardEscalations ?? []).map((note) => note.keyword)
    expect(keywords).toContain("$ref")
    expect(keywords).toContain("format")
    for (const note of error.guardEscalations)
      expect(note.code).toBe("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    expect(f.entry.guardDecision.action).toBe("stop")
    expect(f.entry.guardDecision.escalations.map((note) => note.keyword))
      .toEqual(keywords)
    expect(f.sends).toHaveLength(1) // refusal, not a repair loop
    expect(f.entry.assistantMessage ?? null).toBeNull()
    expect(f.entry.awaitingToolCallName ?? null).toBeNull()
    expect(f.entry.repairExhaustedCode).toBe("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
  } finally { await f.runtime.dispose() }
})

test("landed turn: escalation and guard exception refuse before pool completion", async () => {
  const f = await toolFixture([])
  try {
    const landed = (text) => f.runtime.completeLandedTurn(f.pool, f.entry, ["k1"],
      { text, checkpoint: { history: { answerCount: 1 } } },
      policy(CONFIGURE, READ))
    const escalated = (() => { try {
      landed(envelope("configure", { mode: "fast", when: "tomorrow" })); return null
    } catch (e) { return e } })()
    expect(escalated?.message).toBe("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    expect((escalated.guardEscalations ?? []).map((n) => n.keyword)).toContain("$ref")
    // Not pool-completed: a cached exact retry cannot resurrect it.
    expect(f.entry.assistantMessage ?? null).toBeNull()
    expect(f.entry.answer ?? "").toBe("")
    f.entry.guardState = { version: 99, calls: "nope", toolSteps: 0 }
    const guardThrew = (() => {
      try { landed(envelope("read_file", { path: "a.txt" })); return null }
      catch (e) { return e } })()
    expect(guardThrew?.message).toBe("BROWSER_AGENT_GUARD_INVALID_INPUT")
    expect(f.entry.assistantMessage ?? null).toBeNull()
    f.entry.guardState = null
    // A repair-classified landed answer (prose action claim) is also
    // refused, never accepted as done and never pool-completed.
    const prose = (() => { try {
      landed("I have edited the file and run the tests; everything passes.")
      return null
    } catch (e) { return e } })()
    expect(prose?.message).toBe("BROWSER_TOOL_PROSE_ACTION_CLAIM")
    expect(f.entry.assistantMessage ?? null).toBeNull()
  } finally { await f.runtime.dispose() }
})

test("second tool call with no recorded result is a coded guard refusal", async () => {
  const f = await toolFixture([
    envelope("read_file", { path: "a.txt" }),
    envelope("read_file", { path: "b.txt" })])
  try {
    const first = await f.turn(policy(READ))
    expect(first.toolCall.function.name).toBe("read_file")
    // No observeGuardToolResult: correlation is broken, the guard
    // throws, and the second call must not dispatch.
    const error = await f.turn(policy(READ), ["k2"]).catch((e) => e)
    expect(error.message).toBe("BROWSER_AGENT_GUARD_INVALID_INPUT")
    expect(f.entry.guardDecision.action).toBe("stop")
    expect(f.entry.guardDecision.reason).toBe("guard-error")
  } finally { await f.runtime.dispose() }
})

test("valid call and schema-invalid repair still work; guard decision surfaced", async () => {
  const f = await toolFixture([
    envelope("read_file", {}), // schema-invalid: repair, not dispatch
    envelope("read_file", { path: "a.txt" })])
  try {
    const result = await f.turn(policy(READ))
    expect(result.toolCall.function.name).toBe("read_file")
    expect(f.sends).toHaveLength(2)
    expect(result.guardDecision.action).toBe("allow")
    expect(result.guardDecision.escalations).toEqual([])
    expect(result.guardEscalations).toEqual([])
  } finally { await f.runtime.dispose() }
})

// --- chatTurn end-to-end (synthetic page, durable checkpoint store) ---

const identity = createModelIdentity({ site: "gemma", value: "model-x", name: "Model X" })
const MODEL = identity.id
const AGENT = digest("guard-agent")
function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector),
        innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length : 1,
      isEditable: async () => state.composerEditable, isEnabled: async () => true,
      click: async () => {
        if (selector.includes("Start a new chat")) {
          state.answers = []; state.composerValue = ""
        }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => {
        if (selector.includes("chat-markdown"))
          return fn(state.answers.map((text) => ({ innerText: text })), arg)
        if (selector.includes("Stop"))
          return fn(state.busy
            ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }]
            : [], arg)
        return fn([], arg)
      },
      locator: () => locator("nested")
    }
    return self
  }
  return {
    url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {}, close: async () => { state.closed = true },
    keyboard: { press: async () => {} },
    context: () => ({ newPage: async () => fakePage(state), pages: () => [] }),
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? state.challenge() : null,
    locator
  }
}

async function chatFixture(script) {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-guard-"))
  const state = { url: "https://gemmaai.online/chat", answers: [],
    composerValue: "", composerEditable: true, busy: false, closed: false,
    challenge: () => false }
  const page = fakePage(state)
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.stallSleep = async () => {}
  // Preflight proves catalogue membership from the cached
  // catalogue (catalogueContaining), so the fixture caches the
  // row exactly as real discovery does; a catalogueFor stub
  // alone left membership unknown and preflight failed closed
  // BROWSER_PREFLIGHT_UNKNOWN before the guard was reached.
  // value stays null as in the original stub: selection is not
  // this fixture's subject, and a non-null value would drive
  // selectModel against the synthetic page.
  const row = { id: MODEL, name: "Model X", fullName: "Model X",
    value: null, kind: "named", orchestratorChosen: false,
    selected: true,
    scope: { site: "gemma", mode: null, modality: null, provider: null } }
  const models = new Map([[MODEL, row]])
  Object.defineProperty(models, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: null,
    scope: { site: "gemma", mode: null, modality: null, provider: null }
  }) })
  runtime.cacheCatalogue(profile, models)
  runtime.catalogueFor = async () => models
  runtime.connectedPage = async () => page
  const sends = []
  runtime.sendTurn = async (_page, options) => {
    await options.beforeSubmit?.()
    sends.push(options)
    options.onSubmit?.()
    state.composerValue = ""
    const text = await script(sends.length, options)
    if (typeof text === "string") state.answers.push(text)
    return text
  }
  const turn = (messages, extra = {}) => runtime.chatTurn(profile,
    { model: MODEL, messages, ...extra }, undefined,
    { key: "session-1", agent: AGENT })
  return { runtime, sends, turn }
}

test("chatTurn: escalated schema never reaches the host as a tool call", async () => {
  const f = await chatFixture(async () =>
    envelope("configure", { mode: "fast", when: "tomorrow" }))
  try {
    const error = await f.turn([{ role: "user", content: "configure it" }],
      { tools: [CONFIGURE], tool_choice: "auto" }).catch((e) => e)
    expect(error.message).toContain("BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED")
    expect((error.guardEscalations ?? []).map((n) => n.keyword)).toContain("$ref")
    expect(f.sends).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})

test("chatTurn: valid call surfaces guard decision; guard-throwing tool result stops the turn", async () => {
  const f = await chatFixture(async (n) =>
    n === 1 ? envelope("read_file", { path: "a.txt" }) : "final answer")
  try {
    const first = await f.turn([{ role: "user", content: "read a.txt" }],
      { tools: [READ], tool_choice: "auto" })
    expect(first.toolCall.function.name).toBe("read_file")
    expect(first.guardDecision?.action).toBe("allow")
    expect(first.guardEscalations).toEqual([])
    const history = [
      { role: "user", content: "read a.txt" },
      { role: "assistant", content: null, tool_calls: [first.toolCall] }
    ]
    // Host result the guard cannot hash: refuse precise before any
    // further dispatch instead of proceeding unguarded.
    const error = await f.turn([...history, {
      role: "tool", tool_call_id: first.toolCall.id, name: "read_file",
      content: "result \ud800 lone surrogate" }], { tools: [READ] })
      .catch((e) => e)
    // Lone-surrogate text is refused precisely before dispatch
    // (BROWSER_TEXT_ONLY supersedes the older guard-hash refusal).
    expect(error.message).toContain("BROWSER_TEXT_ONLY")
    expect(f.sends).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})
