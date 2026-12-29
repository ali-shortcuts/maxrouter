// Lane A integration fixtures: F1 tool round-trip through chatTurn,
// durable checkpoint/stall/preflight wiring for serial keyed agent
// turns, restart rehydration, explicit switch, pacing, cancellation
// evidence, and provider surfacing. Synthetic page only; the website
// challenge is only observed/surfaced, never solved or bypassed.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { defineBrowserProvider, safeFailure } from "../../src/browser/provider.mjs"
import { captchaError } from "../../src/browser/ui.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { randomUUID } from "node:crypto"

const PROFILE = "11111111-2222-4333-8444-555555555555"
const AGENT = digest("coding-agent")
const MODEL = "ui-model-x"
const TOOLS = [{
  type: "function",
  function: {
    name: "read_file",
    description: "Read one file. SCHEMA-DESCRIPTION-MARKER",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "SCHEMA-PROPERTY-MARKER" } },
      required: ["path"], additionalProperties: false
    }
  }
}]
const envelope = (name, args) =>
  `[[MAXROUTER_TOOL_CALL]]\n${JSON.stringify({ name, arguments: args })}\n[[/MAXROUTER_TOOL_CALL]]`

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
      filter: () => self, first: () => self, nth: (i) => locator(selector).__nth(i),
      count: async () => selector.includes("chat-markdown") ? state.answers.length : 1,
      isEditable: async () => state.composerEditable,
      isEnabled: async () => true,
      click: async () => {
        if (selector.includes("Start a new chat") && state.freshClears) {
          state.answers = []; state.userTurns = []; state.composerValue = ""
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
      locator: () => locator("nested"),
      __nth: (i) => ({
        ...locator(selector),
        innerText: async () => state.answers[i] ?? "",
        locator: () => locator("nested")
      })
    }
    return self
  }
  return {
    url: () => state.url,
    isClosed: () => state.closed,
    bringToFront: async () => { state.surfaced++ },
    close: async () => { state.closed = true; state.closeCalls++ },
    keyboard: { press: async () => {} },
    context: () => ({ newPage: async () => fakePage(state), pages: () => [] }),
    // Model the dispatched user bubble: prompt-echo counts are the
    // binding proof reconciliation requires (H56-4) when no prior
    // answer history exists; the hash leg is the restart form.
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? state.challenge()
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
}

async function fixture({ siteId = "gemma", captchaWaitMs = 5_000 } = {}) {
  // Unique profile per fixture: shared per-site pools/trackers must
  // never leak a cached conversation between tests.
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-stall-int-"))
  let now = 1_700_000_000_000
  const sleeps = []
  const store = new CheckpointStore({ root, clock: () => now })
  const state = {
    url: siteId === "gemma" ? "https://gemmaai.online/chat" : "https://duck.ai/",
    answers: [], userTurns: [], composerValue: "", composerEditable: true, busy: false,
    closed: false, closeCalls: 0, surfaced: 0, freshClears: true,
    challengeReads: 0, challengeUntilRead: -1, challengeOn: false,
    challenge() {
      this.challengeReads++
      return this.challengeOn || this.challengeReads <= this.challengeUntilRead
    }
  }
  const page = fakePage(state)
  const makeRuntime = () => {
    const runtime = new BrowserRuntime(siteId, { captchaWaitMs })
    runtime.checkpointStore = store
    runtime.stallClock = () => now
    runtime.stallSleep = async (ms) => { sleeps.push(ms); now += ms }
    runtime.catalogueFor = async () =>
      new Map([[MODEL, { id: MODEL, name: "Model X", value: null }]])
    runtime.connectedPage = async () => page
    return runtime
  }
  const runtime = makeRuntime()
  const sends = []
  // Default send double: honour beforeSubmit/onSubmit like sendChat,
  // record the prompt, land the scripted answer on the page.
  const scriptSend = (script) => {
    runtime.sendTurn = async (_page, options) => {
      await options.beforeSubmit?.()
      sends.push({ prompt: options.prompt, at: now })
      state.userTurns.push(options.prompt)
      options.onSubmit?.()
      state.composerValue = ""
      const text = await script(sends.length, options)
      if (typeof text === "string") state.answers.push(text)
      return text
    }
  }
  const turn = (messages, extra = {}) => runtime.chatTurn(profile,
    { model: MODEL, messages, ...extra }, undefined, { key: "session-1", agent: AGENT })
  const checkpointsOnDisk = async () => {
    const out = []
    for (const site of await readdir(join(root, "checkpoints")).catch(() => []))
      for (const name of await readdir(join(root, "checkpoints", site)))
        out.push(JSON.parse(await readFile(join(root, "checkpoints", site, name), "utf8")))
    return out
  }
  return {
    root, store, state, page, runtime, makeRuntime, sends, scriptSend, turn, profile,
    checkpointsOnDisk, sleeps, now: () => now, advance: (ms) => { now += ms }
  }
}

test("F1: chatTurn tool round-trip call -> host result -> final, schemas sent once (F5)", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => n === 1 ? envelope("read_file", { path: "a.txt" }) : "final answer")
    const first = await f.turn(
      [{ role: "user", content: "read a.txt please SECRET-PROMPT" }],
      { tools: TOOLS, tool_choice: "auto" })
    expect(first.toolCall.function.name).toBe("read_file")
    expect(f.sends[0].prompt).toContain("SCHEMA-DESCRIPTION-MARKER")
    const history = [
      { role: "user", content: "read a.txt please SECRET-PROMPT" },
      { role: "assistant", content: null, tool_calls: [first.toolCall] }
    ]
    // Wrong correlation ID refuses before any dispatch.
    const wrong = await f.turn([...history,
      { role: "tool", tool_call_id: "call_wrong", name: "read_file", content: "nope" }],
      { tools: TOOLS }).catch((e) => e)
    expect(wrong.message).toMatch(/BROWSER_TOOL_(RESULT|HISTORY)_INVALID/)
    expect(f.sends).toHaveLength(1)
    const second = await f.turn([...history,
      { role: "tool", tool_call_id: first.toolCall.id, name: "read_file", content: "FILE-CONTENT-42" }],
      { tools: TOOLS })
    expect(second.text).toBe("final answer")
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].prompt).toContain("FILE-CONTENT-42")
    // F5: full schemas only on the first turn of the conversation.
    expect(f.sends[1].prompt).not.toContain("SCHEMA-DESCRIPTION-MARKER")
    expect(f.sends[1].prompt).not.toContain("SCHEMA-PROPERTY-MARKER")
    expect(f.sends[1].prompt).toContain("read_file")
    // Durable boundary checkpoint: hashes/IDs only, no prompt/result text.
    const checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints).toHaveLength(1)
    expect(checkpoints[0].phase).toBe("ready")
    expect(checkpoints[0].history.answerCount).toBe(2)
    const raw = JSON.stringify(checkpoints[0])
    expect(raw).not.toContain("SECRET-PROMPT")
    expect(raw).not.toContain("FILE-CONTENT-42")
  } finally { await f.runtime.dispose() }
})

test("challenge before dispatch pauses in-call, surfaces, clears, exact resume once", async () => {
  const f = await fixture()
  try {
    const pauses = []
    f.runtime.stallHooks = { onPause: (e) => pauses.push(e), onResume: (e) => pauses.push(e) }
    // Challenge visible for the first reads (preflight + pause probes),
    // then the human clears it.
    f.state.challengeUntilRead = 4
    f.scriptSend(async () => "after clearance")
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("after clearance")
    expect(f.sends).toHaveLength(1)
    expect(f.state.surfaced).toBeGreaterThanOrEqual(1)
    expect(pauses.length).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(pauses)).toContain("checkpointId")
    const checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
    expect(checkpoints[0].stall).toBeNull()
  } finally { await f.runtime.dispose() }
})

test("challenge window expiry fails resumable with durable checkpoint; same turn resumes", async () => {
  const f = await fixture({ captchaWaitMs: 1_000 })
  try {
    f.state.challengeOn = true
    f.scriptSend(async () => "resumed exactly")
    const error = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
    expect(error.resumable).toBe(true)
    expect(error.challengeWaiting).toBe(true)
    expect(error.checkpointId).toMatch(/^[0-9a-f-]{36}$/)
    expect(f.sends).toHaveLength(0)
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints).toHaveLength(1)
    expect(checkpoints[0].phase).toBe("paused-challenge")
    expect(checkpoints[0].stall).toMatchObject({ kind: "challenge", dispatchState: "not-dispatched" })
    // Human clears it; the exact same host turn resumes, one dispatch.
    f.state.challengeOn = false
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("resumed exactly")
    expect(f.sends).toHaveLength(1)
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
  } finally { await f.runtime.dispose() }
})

test("challenge during generation: pause, clearance, landed answer reconciled, never resent", async () => {
  const f = await fixture()
  try {
    f.runtime.stallSleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20)))
    f.runtime.sendTurn = async (_page, options) => {
      f.sends.push({ prompt: options.prompt })
      f.state.userTurns.push(options.prompt)
      await options.beforeSubmit?.()
      options.onSubmit?.()
      f.state.composerValue = ""
      f.state.challengeOn = true
      options.onChallenge?.(true)
      // Human clears during the pause; the answer lands meanwhile.
      setTimeout(() => {
        f.state.challengeOn = false
        f.state.answers.push("landed during pause")
      }, 10)
      throw captchaError("post-submit")
    }
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("landed during pause")
    expect(f.sends).toHaveLength(1)
    const checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("completed")
  } finally { await f.runtime.dispose() }
})

test("uncertain after dispatch + host restart: rehydration reconciles landed answer, no resend", async () => {
  const f = await fixture()
  let runtime2
  try {
    f.runtime.sendTurn = async (_page, options) => {
      f.sends.push({ prompt: options.prompt })
      f.state.userTurns.push(options.prompt)
      await options.beforeSubmit?.()
      options.onSubmit?.()
      f.state.composerValue = ""
      throw new Error("BROWSER_RESPONSE_TIMEOUT: completion was not confirmed; no retry was sent")
    }
    const error = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.resumable).toBe(true)
    expect(error.checkpointId).toMatch(/^[0-9a-f-]{36}$/)
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("dispatched-uncertain")
    // Host restart: dispose (pool/tab state gone), new runtime, same
    // durable store and same website tab now showing the answer.
    await f.runtime.dispose()
    f.state.closed = false // website tab survives the host restart
    f.state.answers.push("answer after restart")
    runtime2 = f.makeRuntime()
    let sends2 = 0
    runtime2.sendTurn = async () => { sends2++; return "must not dispatch" }
    const result = await runtime2.chatTurn(f.profile,
      { model: MODEL, messages: [{ role: "user", content: "hello" }] },
      undefined, { key: "session-1", agent: AGENT })
    expect(result.text).toBe("answer after restart")
    expect(sends2).toBe(0)
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("completed")
  } finally {
    await runtime2?.dispose().catch(() => {})
    await f.runtime.dispose().catch(() => {})
  }
})

test("host restart at tool boundary resumes awaiting tool result from checkpoint", async () => {
  const f = await fixture()
  let runtime2
  try {
    f.scriptSend(async () => envelope("read_file", { path: "b.txt" }))
    const first = await f.turn([{ role: "user", content: "read b" }], { tools: TOOLS })
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("awaiting-tool-result")
    expect(checkpoints[0].pendingToolCall.name).toBe("read_file")
    await f.runtime.dispose()
    f.state.closed = false // website tab survives the host restart
    runtime2 = f.makeRuntime()
    const sends2 = []
    runtime2.sendTurn = async (_page, options) => {
      sends2.push(options.prompt)
      f.state.userTurns.push(options.prompt)
      await options.beforeSubmit?.()
      options.onSubmit?.()
      f.state.composerValue = ""
      f.state.answers.push("done after restart")
      return "done after restart"
    }
    const second = await runtime2.chatTurn(f.profile, {
      model: MODEL, tools: TOOLS,
      messages: [
        { role: "user", content: "read b" },
        { role: "assistant", content: null, tool_calls: [first.toolCall] },
        { role: "tool", tool_call_id: first.toolCall.id, name: "read_file", content: "B-CONTENT" }
      ]
    }, undefined, { key: "session-1", agent: AGENT })
    expect(second.text).toBe("done after restart")
    expect(sends2).toHaveLength(1)
    expect(sends2[0]).toContain("B-CONTENT")
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints).toHaveLength(1)
    expect(checkpoints[0].phase).toBe("ready")
  } finally {
    await runtime2?.dispose().catch(() => {})
    await f.runtime.dispose().catch(() => {})
  }
})

test("login expiry pauses for manual re-login with durable checkpoint, then resumes", async () => {
  const f = await fixture()
  try {
    f.state.composerEditable = false
    f.scriptSend(async () => "after relogin")
    const error = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(error.message).toContain("BROWSER_LOGIN_REQUIRED")
    expect(error.resumable).toBe(true)
    expect(error.checkpointId).toMatch(/^[0-9a-f-]{36}$/)
    expect(f.sends).toHaveLength(0)
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("paused-login")
    f.state.composerEditable = true
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("after relogin")
    expect(f.sends).toHaveLength(1)
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
  } finally { await f.runtime.dispose() }
})

test("F4: repair exhaustion refuses identical retry, new deliberate message continues", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => n <= 3
      ? "[[MAXROUTER_TOOL_CALL]] not json [[/MAXROUTER_TOOL_CALL]]"
      : "recovered answer")
    const request = [{ role: "user", content: "do the task" }]
    await expect(f.turn(request, { tools: TOOLS, tool_choice: "required" }))
      .rejects.toThrow("BROWSER_TOOL_CALL_INVALID")
    expect(f.sends).toHaveLength(3)
    // Identical host retry must not duplicate the prompt into the tab.
    const retry = await f.turn(request, { tools: TOOLS, tool_choice: "required" }).catch((e) => e)
    expect(retry.message).toContain("BROWSER_TOOL_CALL_INVALID")
    expect(retry.resumable).toBe(true)
    expect(f.sends).toHaveLength(3)
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("failed-resumable")
    // A new deliberate user message continues the same conversation.
    const next = await f.turn([...request, { role: "user", content: "try differently" }],
      { tools: TOOLS })
    expect(next.text).toBe("recovered answer")
    expect(f.sends).toHaveLength(4)
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
  } finally { await f.runtime.dispose() }
})

test("serial pacing: dispatch instants respect the pacing gap", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => `answer ${n}`)
    await f.turn([{ role: "user", content: "one" }])
    await f.turn([
      { role: "user", content: "one" },
      { role: "assistant", content: "answer 1" },
      { role: "user", content: "two" }
    ])
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].at - f.sends[0].at).toBeGreaterThanOrEqual(2_000)
  } finally { await f.runtime.dispose() }
})

test("explicit switch is the one applyOwnerChoice path; never silent, uncertain never carried", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => envelope("read_file", { path: "c.txt" }))
    await f.turn([{ role: "user", content: "read c" }], { tools: TOOLS })
    const [checkpoint] = await f.checkpointsOnDisk()
    await expect(f.runtime.siteSwitchHandoff({
      toSiteId: "duckai", checkpoint
    })).rejects.toThrow("BROWSER_SWITCH_NOT_EXPLICIT")
    const switched = await f.runtime.siteSwitchHandoff({
      toSiteId: "duckai", toModelId: "ui-duck", checkpoint, userConfirmed: true,
      targetProfileId: PROFILE, targetConnected: true,
      targetPreflight: { ok: true },
      handoffSummary: "Task: read c. read_file result outstanding. SECRET-SUMMARY"
    })
    expect(switched.action).toBe("switch")
    expect(switched.parentCheckpoint.phase).toBe("switched")
    expect(switched.checkpoint.siteId).toBe("duckai")
    expect(switched.checkpoint.parentCheckpointId).toBe(checkpoint.checkpointId)
    expect(switched.handoff.requiresToolResultFirst).toBe(true)
    const all = await f.checkpointsOnDisk()
    expect(JSON.stringify(all)).not.toContain("SECRET-SUMMARY")
  } finally { await f.runtime.dispose() }
})

test("provider surfaces stall/checkpoint/preflight codes, checkpointId and resumable with 409", async () => {
  for (const code of [
    "BROWSER_STALL_PAUSED_RESUMABLE", "BROWSER_SWITCH_NOT_EXPLICIT",
    "BROWSER_SWITCH_TARGET_NOT_READY", "BROWSER_SWITCH_SAME_TARGET",
    "BROWSER_HANDOFF_INVALID", "BROWSER_SESSION_EXPIRED",
    "BROWSER_PREFLIGHT_TAB_CLOSED", "BROWSER_PREFLIGHT_OFF_SITE",
    "BROWSER_PREFLIGHT_MODEL_MISMATCH", "BROWSER_PREFLIGHT_COMPOSER_NOT_READY",
    "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY", "BROWSER_PREFLIGHT_UNKNOWN",
    "BROWSER_CHECKPOINT_CONFLICT", "BROWSER_CHECKPOINT_CORRUPT",
    "BROWSER_CHECKPOINT_NOT_FOUND", "BROWSER_CHECKPOINT_EXPIRED",
    "BROWSER_CHECKPOINT_HISTORY_MISMATCH", "BROWSER_CHECKPOINT_PROFILE_MISMATCH",
    "BROWSER_CHECKPOINT_MODEL_MISMATCH", "BROWSER_CHECKPOINT_SITE_MISMATCH",
    "BROWSER_CHECKPOINT_TERMINAL", "BROWSER_CHECKPOINT_CAPACITY",
    "BROWSER_CHECKPOINT_INVALID", "BROWSER_CHECKPOINT_UNSAFE_DIRECTORY"
  ]) expect(safeFailure(new Error(`${code}: private detail`))).toBe(code)

  const checkpointId = "123e4567-e89b-42d3-a456-426614174000"
  const original = BrowserRuntime.prototype.chatTurn
  BrowserRuntime.prototype.chatTurn = async () => {
    const error = new Error("BROWSER_STALL_PAUSED_RESUMABLE: paused")
    Object.defineProperties(error, {
      resumable: { value: true }, checkpointId: { value: checkpointId },
      challengeWaiting: { value: true }, hostAborted: { value: true }
    })
    throw error
  }
  let hooks
  try {
    hooks = await defineBrowserProvider("gemma")({}, { existingBrowser: false })
    const loader = await hooks.auth.loader(async () => ({
      type: "oauth", access: PROFILE, refresh: "browser:gemma"
    }))
    const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hi" }] })
    })
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.error.code).toBe("BROWSER_STALL_PAUSED_RESUMABLE")
    expect(body.error.checkpoint_id).toBe(checkpointId)
    expect(body.error.resumable).toBe(true)
    expect(body.error.message).toContain("checkpoint")
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks?.dispose()
  }
})

test("provider identity degradation fails closed instead of shared scope", async () => {
  const hooks = await defineBrowserProvider("gemma")({})
  try {
    const output = { headers: {} }
    await hooks["chat.headers"](
      { model: { providerID: "gemma" }, sessionID: "session-9", agent: "x".repeat(300) }, output)
    // Invalid agent identity must reach the bridge as an invalid scope
    // (refused there), never silently dropped into the shared namespace.
    expect(output.headers["x-maxrouter-agent-scope"]).toBeDefined()
    expect(output.headers["x-multiverse-agent-scope"]).toBeUndefined()
    expect(output.headers["x-maxrouter-agent-scope"]).not.toMatch(/^[a-f0-9]{64}$/)
    const output2 = { headers: {} }
    await hooks["chat.headers"](
      { model: { providerID: "gemma" }, sessionID: "bad session!", agent: "coder" }, output2)
    expect(output2.headers["x-maxrouter-conversation-id"]).toBeDefined()
    expect(output2.headers["x-multiverse-conversation-id"]).toBeUndefined()
  } finally { await hooks.dispose() }
})

test("cancellation after dispatch preserves tab evidence and records completion", async () => {
  const f = await fixture()
  try {
    let release
    f.runtime.sendTurn = async (_page, options) => {
      f.sends.push({ prompt: options.prompt })
      f.state.userTurns.push(options.prompt)
      await options.beforeSubmit?.()
      options.onSubmit?.()
      f.state.composerValue = ""
      await new Promise((resolve) => { release = resolve })
      f.state.answers.push("landed after cancel")
      return "landed after cancel"
    }
    const controller = new AbortController()
    const pending = f.runtime.chatTurn(f.profile,
      { model: MODEL, messages: [{ role: "user", content: "hello" }] },
      controller.signal, { key: "session-1", agent: AGENT })
    // Wait until dispatched, then cancel like a host watchdog.
    for (let i = 0; i < 1000 && typeof release !== "function"; i++)
      await new Promise((resolve) => setTimeout(resolve, 10))
    expect(f.sends).toHaveLength(1)
    controller.abort(new DOMException("Aborted", "AbortError"))
    await expect(pending).rejects.toThrow()
    expect(f.state.closed).toBe(false)
    release()
    // Background observation records the landed turn; exact retry is
    // served from the recorded completion, never resent.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const retry = await f.turn([{ role: "user", content: "hello" }])
    expect(retry.text).toBe("landed after cancel")
    expect(f.sends).toHaveLength(1)
    expect(f.state.closed).toBe(false)
  } finally { await f.runtime.dispose() }
})

test("checkpoint capacity prunes terminal checkpoints; explicit close removes its checkpoint", async () => {
  const f = await fixture()
  try {
    const small = new CheckpointStore({ root: f.root, clock: f.now, maxPerSite: 1 })
    f.runtime.checkpointStore = small
    const done = await small.create({
      siteId: "gemma", profileId: f.profile, conversationKey: "old-task",
      agent: AGENT, modelId: MODEL, phase: "ready", messageKeys: []
    })
    await small.transition("gemma", done.checkpointId, "completed")
    f.scriptSend(async () => "capacity ok")
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("capacity ok")
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints).toHaveLength(1)
    expect(checkpoints[0].phase).toBe("ready")
    expect(await f.runtime.closeConversation(f.profile, "session-1", AGENT)).toBe(true)
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints).toHaveLength(0)
  } finally { await f.runtime.dispose() }
})

test("reconcile chain queue timeout releases its slot; next reconcile succeeds", async () => {
  const f = await fixture()
  try {
    f.runtime.sendTurn = async (_page, options) => {
      f.sends.push({ prompt: options.prompt })
      f.state.userTurns.push(options.prompt)
      await options.beforeSubmit?.()
      options.onSubmit?.()
      f.state.composerValue = ""
      throw new Error("BROWSER_RESPONSE_TIMEOUT: completion was not confirmed; no retry was sent")
    }
    const first = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(first.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(f.sends).toHaveLength(1)
    f.state.answers.push("landed after queue timeout")
    // Hold the scope reconcile chain so the retry queues behind it
    // and its queue cap (the host-turn deadline) expires first.
    let releaseBlocker
    const blocker = new Promise((resolve) => { releaseBlocker = resolve })
    const chainKey = `${f.profile}\0${AGENT}\0session-1`
    f.runtime.reconcileChains.set(chainKey, blocker)
    f.runtime.options = Object.freeze({ ...f.runtime.options, timeoutMs: 1_500 })
    const timedOut = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(timedOut.message).toContain("BROWSER_QUEUE_TIMEOUT")
    expect(timedOut.browserStage).toBe("reconcile-uncertain")
    expect(f.sends).toHaveLength(1)
    // The timed-out waiter must have released/advanced its chain
    // slot: once the holder settles, the next reconciler proceeds
    // and records the landed answer instead of queueing forever
    // behind the dead slot. Nothing is resent either way.
    releaseBlocker()
    f.runtime.options = Object.freeze({ ...f.runtime.options, timeoutMs: 10_000 })
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("landed after queue timeout")
    expect(f.sends).toHaveLength(1)
    const checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("completed")
  } finally { await f.runtime.dispose() }
})

test("challenge pause expiry leaves tracker unpaused; checkpoint stays resumable", async () => {
  const f = await fixture({ captchaWaitMs: 1_000 })
  try {
    const tracker = () =>
      f.runtime.tracker(f.profile, { agent: AGENT, key: "session-1" })
    f.state.challengeOn = true
    f.scriptSend(async () => "resumed after expiry")
    const error = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
    expect(error.resumable).toBe(true)
    // The in-call pause has ended (expiry throw): the live tracker
    // must not stay paused, or the profile reads busy/challenge
    // forever. Resumability lives in the durable checkpoint.
    expect(tracker().paused).toBeNull()
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("paused-challenge")
    f.state.challengeOn = false
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("resumed after expiry")
    expect(f.sends).toHaveLength(1)
    expect(tracker().paused).toBeNull()
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
  } finally { await f.runtime.dispose() }
})

test("re-login pause throw leaves tracker unpaused; checkpoint stays resumable", async () => {
  const f = await fixture()
  try {
    const tracker = () =>
      f.runtime.tracker(f.profile, { agent: AGENT, key: "session-1" })
    f.state.composerEditable = false
    f.scriptSend(async () => "resumed after relogin")
    const error = await f.turn([{ role: "user", content: "hello" }]).catch((e) => e)
    expect(error.message).toContain("BROWSER_LOGIN_REQUIRED")
    expect(error.resumable).toBe(true)
    // pauseRelogin always throws its resumable error; the live
    // tracker must not stay paused="login" (profile busy forever)
    // while nobody is paused in-call. The durable paused-login
    // checkpoint carries the resume state.
    expect(tracker().paused).toBeNull()
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("paused-login")
    f.state.composerEditable = true
    const result = await f.turn([{ role: "user", content: "hello" }])
    expect(result.text).toBe("resumed after relogin")
    expect(f.sends).toHaveLength(1)
    expect(tracker().paused).toBeNull()
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
  } finally { await f.runtime.dispose() }
})
