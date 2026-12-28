// WAVE6-1: durable hash-only internal-phase. A marker/guard repair
// dispatch must be distinguishable from a host dispatch after a host
// restart, when the in-memory tool-turn state machine is gone: the
// landed repair answer fails closed (never the host final, never
// resent), while in-process resume and host landed answers keep
// working. Old checkpoints without the field stay readable.
import { test as bunTest, expect } from "bun:test"
// The restart cases run several full turns (with designed reconcile
// stability windows) across multiple runtime instances in one case,
// legitimately spanning many seconds of wall clock; the per-test
// bound must leave load headroom above that sum.
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 60_000) : bunTest(name, fn, 60_000)
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  CheckpointStore, buildCheckpoint, validateCheckpoint, verifyResume,
  checkpointIntegrity, internalPhaseFrom
} from "../../src/browser/checkpoint.mjs"
import { reconcileAfterStall, applyOwnerChoice } from "../../src/browser/stall.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"
import { randomUUID } from "node:crypto"

const PROFILE = "11111111-2222-4333-8444-555555555555"
const AGENT = digest("coding-agent")
const MODEL = "ui-model-x"
const TOOLS = [{
  type: "function",
  function: {
    name: "read_file",
    description: "Read one file.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"], additionalProperties: false
    }
  }
}]
const envelope = (args) =>
  `[[MAXROUTER_TOOL_CALL]]\n${JSON.stringify({ name: "read_file", arguments: args })}\n[[/MAXROUTER_TOOL_CALL]]`
const markerPhase = (overrides = {}) => ({
  kind: "marker-repair", markerRepairs: 1, guardRepairs: 0, ackRepairs: 0,
  sends: 2, part: null, partCount: null,
  promptHash: digest("SECRET-REPAIR-PROMPT"), ...overrides
})
const baseInput = (overrides = {}) => ({
  siteId: "duckai", profileId: PROFILE, conversationKey: "session-1",
  agent: "coding-agent", modelId: "ui-abc123", phase: "ready",
  messageKeys: messageKeys([{ role: "user", content: "task" }]),
  ...overrides
})

test("internalPhase schema: kind/counts/hash only, prose and forgery rejected", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-internal-phase-"))
  const store = new CheckpointStore({ root })
  const created = await store.create(baseInput({ internalPhase: markerPhase() }))
  expect(created.internalPhase).toEqual(markerPhase())
  const raw = await readFile(
    join(root, "checkpoints", "duckai", `${created.checkpointId}.json`), "utf8")
  expect(raw).not.toContain("SECRET-REPAIR-PROMPT")
  expect(raw).toContain(digest("SECRET-REPAIR-PROMPT"))
  const loaded = await new CheckpointStore({ root }).load("duckai", created.checkpointId)
  expect(loaded.internalPhase).toEqual(markerPhase())
  // Default is explicit null on new checkpoints.
  expect(buildCheckpoint(baseInput()).internalPhase).toBeNull()
  // Unknown kind, prose-shaped values, extra fields, impossible
  // counts and a repair kind with no repair count all fail closed.
  for (const bad of [
    markerPhase({ kind: "repair the marker please" }),
    markerPhase({ kind: "unknown-kind" }),
    markerPhase({ markerRepairs: 0 }),
    markerPhase({ guardRepairs: -1 }),
    markerPhase({ sends: 0 }),
    markerPhase({ sends: 1.5 }),
    markerPhase({ promptHash: "the repair prompt text" }),
    { ...markerPhase(), prompt: "secret prose" },
    markerPhase({ part: 3, partCount: 2 })
  ]) {
    expect(() => buildCheckpoint(baseInput({ internalPhase: bad })))
      .toThrow("BROWSER_CHECKPOINT_INVALID")
  }
  // Tampering with the kind without the integrity hash is corrupt.
  const tampered = JSON.parse(raw)
  tampered.internalPhase.kind = "host"
  await writeFile(join(root, "checkpoints", "duckai", `${created.checkpointId}.json`),
    JSON.stringify(tampered))
  await expect(store.load("duckai", created.checkpointId))
    .rejects.toThrow("BROWSER_CHECKPOINT_CORRUPT")
})

test("old checkpoints without internalPhase load, verify and update (backward compatible)", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-internal-old-"))
  const store = new CheckpointStore({ root })
  const created = await store.create(baseInput())
  // Simulate a pre-WAVE6 checkpoint file: no field at all.
  const old = JSON.parse(JSON.stringify(created))
  delete old.internalPhase
  old.integrity = checkpointIntegrity(old)
  expect(validateCheckpoint(old).internalPhase).toBeUndefined()
  await writeFile(join(root, "checkpoints", "duckai", `${created.checkpointId}.json`),
    JSON.stringify(old))
  const loaded = await new CheckpointStore({ root }).load("duckai", created.checkpointId)
  expect(loaded.internalPhase ?? null).toBeNull()
  const verdict = verifyResume(loaded, {
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    messageKeys: loaded.history.messageHashes
  })
  expect(verdict.ok).toBe(true)
  expect(verdict.internalPhase).toBeNull()
  // A boundary write migrates the record and clears the phase.
  const boundary = await store.recordBoundary("duckai", created.checkpointId, {
    messageKeys: loaded.history.messageHashes
  })
  expect(boundary.internalPhase).toBeNull()
  expect(boundary.phase).toBe("ready")
  // Ready + internal repair evidence is never capacity-evicted.
  const stamped = await store.update("duckai", created.checkpointId, (next) => {
    next.internalPhase = markerPhase()
  })
  expect(stamped.internalPhase.kind).toBe("marker-repair")
  const listed = await store.list("duckai")
  expect(listed[0]).toMatchObject({ internalKind: "marker-repair", evictable: false })
  // Completed landed-repair evidence is likewise never evicted.
  await store.transition("duckai", created.checkpointId, "completed")
  expect((await store.list("duckai"))[0].evictable).toBe(false)
})

test("stall reconcile/switch preserve internalPhase; draft proof uses promptHash", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-internal-stall-"))
  const store = new CheckpointStore({ root })
  const created = await store.create(baseInput({
    phase: "dispatch-pending", internalPhase: markerPhase()
  }))
  await store.transition("duckai", created.checkpointId, "dispatched-uncertain")
  const uncertain = await store.load("duckai", created.checkpointId)
  // Landed: completed checkpoint still distinguishes the repair.
  const landed = await reconcileAfterStall({
    store, checkpoint: uncertain, expectedAnswers: 0,
    inspect: async () => ({
      answers: 1, lastAnswer: envelope({ path: "x.txt" }),
      busy: false, challenge: false, errors: 0, composerValue: ""
    })
  })
  expect(landed.outcome).toBe("landed")
  expect(landed.checkpoint.phase).toBe("completed")
  expect(landed.checkpoint.internalPhase).toEqual(markerPhase())
  expect(landed.internalPhase).toEqual(markerPhase())

  // Not-dispatched: exact draft proven by the stored prompt hash
  // alone (restart has no prompt text), phase retained for resume.
  const second = await store.create(baseInput({
    conversationKey: "session-2", phase: "dispatch-pending",
    internalPhase: markerPhase({ kind: "guard-repair", markerRepairs: 0, guardRepairs: 1 })
  }))
  await store.transition("duckai", second.checkpointId, "dispatched-uncertain")
  const draft = await reconcileAfterStall({
    store, checkpoint: await store.load("duckai", second.checkpointId),
    expectedAnswers: 1,
    inspect: async () => ({
      answers: 1, lastAnswer: "prose claim", busy: false,
      challenge: false, errors: 0, composerValue: "SECRET-REPAIR-PROMPT"
    })
  })
  expect(draft.outcome).toBe("not-dispatched")
  expect(draft.checkpoint.phase).toBe("ready")
  expect(draft.checkpoint.internalPhase.kind).toBe("guard-repair")

  // Explicit switch carries the internal phase to the child; it is
  // never laundered into a host turn on the target site.
  const switched = await applyOwnerChoice({
    store, checkpoint: draft.checkpoint,
    decision: { action: "switch", explicit: true },
    target: {
      siteId: "gemma", modelId: "ui-other", profileId: PROFILE,
      connected: true, preflight: { ok: true }
    },
    handoffSummary: "handoff"
  })
  expect(switched.checkpoint.internalPhase.kind).toBe("guard-repair")
  expect(switched.checkpoint.internalPhase.guardRepairs).toBe(1)
})

// ---- runtime integration fixture (synthetic page, as stall-integration) ----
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
    close: async () => { state.closed = true },
    keyboard: { press: async () => {} },
    context: () => ({ newPage: async () => fakePage(state), pages: () => [] }),
    // Model the dispatched user bubble: prompt-echo counts are the
    // binding proof reconciliation requires (H56-4) when no prior
    // answer history exists; the hash leg is the restart form.
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? state.challengeOn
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
async function fixture() {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-internal-int-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const state = {
    url: "https://gemmaai.online/chat", answers: [], userTurns: [], composerValue: "",
    composerEditable: true, busy: false, closed: false, surfaced: 0,
    freshClears: true, challengeOn: false
  }
  const page = fakePage(state)
  const makeRuntime = () => {
    const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
    runtime.checkpointStore = store
    // Isolate the diagnostics sink (see chatturn-roundtrip): the
    // real shared bug-monitor timeline lock otherwise stalls these
    // synthetic restart turns under parallel load.
    runtime.bugMonitor = () => {}
    runtime.stallClock = () => now
    runtime.stallSleep = async (ms) => { now += ms }
    runtime.catalogueFor = async () =>
      new Map([[MODEL, { id: MODEL, name: "Model X", value: null }]])
    runtime.connectedPage = async () => page
    return runtime
  }
  const runtime = makeRuntime()
  const sends = []
  const scriptSend = (script, target = runtime, sink = sends) => {
    target.sendTurn = async (_page, options) => {
      await options.beforeSubmit?.()
      sink.push({ prompt: options.prompt })
      state.userTurns.push(options.prompt)
      options.onSubmit?.()
      state.composerValue = ""
      const text = await script(sink.length, options)
      if (typeof text === "string") state.answers.push(text)
      return text
    }
  }
  const turn = (messages, extra = {}, target = runtime) => target.chatTurn(profile,
    { model: MODEL, messages, ...extra }, undefined, { key: "session-1", agent: AGENT })
  const checkpointsOnDisk = async () => {
    const out = []
    for (const site of await readdir(join(root, "checkpoints")).catch(() => []))
      for (const name of await readdir(join(root, "checkpoints", site)))
        out.push(JSON.parse(await readFile(join(root, "checkpoints", site, name), "utf8")))
    return out
  }
  return { root, store, state, page, runtime, makeRuntime, sends, scriptSend, turn, profile, checkpointsOnDisk }
}
// First answer triggers a repair; the repair dispatch goes uncertain.
async function repairUncertain(f, firstAnswer) {
  f.scriptSend(async (n) => {
    if (n === 1) return firstAnswer
    throw new Error("BROWSER_RESPONSE_TIMEOUT")
  })
  const messages = [{ role: "user", content: "repair task SECRET-TASK" }]
  const error = await f.turn(messages, { tools: TOOLS }).catch((e) => e)
  expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(f.sends).toHaveLength(2)
  const checkpoints = await f.checkpointsOnDisk()
  expect(checkpoints).toHaveLength(1)
  expect(checkpoints[0].phase).toBe("dispatched-uncertain")
  expect(JSON.stringify(checkpoints[0])).not.toContain("SECRET-TASK")
  return { messages, checkpoint: checkpoints[0] }
}

test("restart landed marker-repair fails closed, never final/tool call, exact retry refused, new message continues", async () => {
  const f = await fixture()
  let runtime2, runtime3
  try {
    const { messages, checkpoint } = await repairUncertain(f,
      "[[MAXROUTER_TOOL_CALL]]\n{bad json\n[[/MAXROUTER_TOOL_CALL]]")
    expect(checkpoint.internalPhase).toMatchObject({
      kind: "marker-repair", markerRepairs: 1, guardRepairs: 0, sends: 2
    })
    expect(checkpoint.internalPhase.promptHash).toMatch(/^[a-f0-9]{64}$/)
    await f.runtime.dispose()
    f.state.closed = false
    f.state.answers.push(envelope({ path: "landed.txt" }))
    runtime2 = f.makeRuntime()
    const sends2 = []
    f.scriptSend(async () => "MUST NOT DISPATCH", runtime2, sends2)
    const error = await f.turn(messages, { tools: TOOLS }, runtime2).catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.message).toContain("marker-repair")
    expect(error.repairExhausted).toBe(true)
    expect(error.resumable).toBe(true)
    expect(error.internalKind).toBe("marker-repair")
    expect(sends2).toHaveLength(0)
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("completed")
    expect(checkpoints[0].internalPhase.kind).toBe("marker-repair")
    // Another restart: the exact request is still refused from the
    // durable record alone; nothing is resent.
    await runtime2.dispose()
    f.state.closed = false
    runtime3 = f.makeRuntime()
    const sends3 = []
    f.scriptSend(async () => "continued answer", runtime3, sends3)
    const exact = await f.turn(messages, { tools: TOOLS }, runtime3).catch((e) => e)
    expect(exact.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(sends3).toHaveLength(0)
    // A new deliberate message continues the conversation.
    const continued = await f.turn(
      [...messages, { role: "user", content: "try differently" }],
      { tools: TOOLS }, runtime3)
    expect(continued.text).toBe("continued answer")
    expect(sends3).toHaveLength(1)
    checkpoints = await f.checkpointsOnDisk()
    const live = checkpoints.find((entry) => entry.phase === "ready")
    expect(live.internalPhase).toBeNull()
  } finally {
    await runtime3?.dispose().catch(() => {})
    await runtime2?.dispose().catch(() => {})
    await f.runtime.dispose().catch(() => {})
  }
})

test("restart landed guard-repair ordinary text fails closed, never host final", async () => {
  const f = await fixture()
  let runtime2
  try {
    const { messages, checkpoint } = await repairUncertain(f,
      "I have edited the file and run the tests; everything passes.")
    expect(checkpoint.internalPhase).toMatchObject({
      kind: "guard-repair", guardRepairs: 1, markerRepairs: 0, sends: 2
    })
    await f.runtime.dispose()
    f.state.closed = false
    f.state.answers.push("ordinary final answer")
    runtime2 = f.makeRuntime()
    const sends2 = []
    f.scriptSend(async () => "MUST NOT DISPATCH", runtime2, sends2)
    const error = await f.turn(messages, { tools: TOOLS }, runtime2).catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.message).toContain("guard-repair")
    expect(error.internalKind).toBe("guard-repair")
    expect(sends2).toHaveLength(0)
    const checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].internalPhase.kind).toBe("guard-repair")
  } finally {
    await runtime2?.dispose().catch(() => {})
    await f.runtime.dispose().catch(() => {})
  }
})

test("restart exact retry at ready internal phase refuses; host landed still completes; success clears phase", async () => {
  const f = await fixture()
  let runtime2
  try {
    // Repair provably not dispatched: checkpoint returns to ready
    // carrying the marker-repair stamp.
    let calls = 0
    f.runtime.sendTurn = async (_page, options) => {
      calls++
      await options.beforeSubmit?.()
      f.sends.push({ prompt: options.prompt })
      if (calls === 1) {
        f.state.userTurns.push(options.prompt)
        options.onSubmit?.()
        const text = "[[MAXROUTER_TOOL_CALL]]\n{bad json\n[[/MAXROUTER_TOOL_CALL]]"
        f.state.answers.push(text)
        return text
      }
      const error = new Error("BROWSER_PREFLIGHT_BLOCKED")
      error.notDispatched = true
      throw error
    }
    const messages = [{ role: "user", content: "ready repair task" }]
    await expect(f.turn(messages, { tools: TOOLS })).rejects.toThrow("BROWSER_PREFLIGHT_BLOCKED")
    let checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("ready")
    expect(checkpoints[0].internalPhase.kind).toBe("marker-repair")
    await f.runtime.dispose()
    f.state.closed = false
    runtime2 = f.makeRuntime()
    const sends2 = []
    f.scriptSend(async () => "continued answer", runtime2, sends2)
    const exact = await f.turn(messages, { tools: TOOLS }, runtime2).catch((e) => e)
    expect(exact.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(sends2).toHaveLength(0)
    const continued = await f.turn(
      [...messages, { role: "user", content: "try differently" }],
      { tools: TOOLS }, runtime2)
    expect(continued.text).toBe("continued answer")
    checkpoints = await f.checkpointsOnDisk()
    expect(checkpoints[0].internalPhase).toBeNull()
  } finally {
    await runtime2?.dispose().catch(() => {})
    await f.runtime.dispose().catch(() => {})
  }

  // Host dispatch stamps kind=host; its landed answer after restart
  // is still the host final, and a normal repair success clears.
  const g = await fixture()
  let g2
  try {
    g.scriptSend(async () => { throw new Error("BROWSER_RESPONSE_TIMEOUT") })
    const messages = [{ role: "user", content: "hello" }]
    await expect(g.turn(messages)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    let checkpoints = await g.checkpointsOnDisk()
    expect(checkpoints[0].internalPhase).toMatchObject({ kind: "host", sends: 1 })
    await g.runtime.dispose()
    g.state.closed = false
    g.state.answers.push("host landed answer")
    g2 = g.makeRuntime()
    const sends2 = []
    g.scriptSend(async () => "MUST NOT DISPATCH", g2, sends2)
    const result = await g.turn(messages, {}, g2)
    expect(result.text).toBe("host landed answer")
    expect(sends2).toHaveLength(0)
    checkpoints = await g.checkpointsOnDisk()
    expect(checkpoints[0].internalPhase.kind).toBe("host")
  } finally {
    await g2?.dispose().catch(() => {})
    await g.runtime.dispose().catch(() => {})
  }

  const h = await fixture()
  try {
    h.scriptSend(async (n) => n === 1
      ? "[[MAXROUTER_TOOL_CALL]]\n{bad json\n[[/MAXROUTER_TOOL_CALL]]"
      : envelope({ path: "repaired.txt" }))
    const result = await h.turn([{ role: "user", content: "repair me" }], { tools: TOOLS })
    expect(result.toolCall.function.name).toBe("read_file")
    const checkpoints = await h.checkpointsOnDisk()
    expect(checkpoints[0].phase).toBe("awaiting-tool-result")
    expect(checkpoints[0].internalPhase).toBeNull()
  } finally { await h.runtime.dispose() }
})

test("internalPhase chunk coordinates must agree with the chunk kind", () => {
  const stamp = (overrides) => ({
    kind: "chunk-part", markerRepairs: 0, guardRepairs: 0, ackRepairs: 0,
    sends: 1, part: 1, partCount: 3, promptHash: null, ...overrides
  })
  // A chunk-final stamp before the last part would let a landed
  // partial-delivery answer be served as the host final; a chunk-part
  // stamp on the last part mislabels the final the other way.
  expect(() => internalPhaseFrom(stamp({ kind: "chunk-final", part: 1 })))
    .toThrow("BROWSER_CHECKPOINT_INVALID")
  expect(() => internalPhaseFrom(stamp({ part: 3 })))
    .toThrow("BROWSER_CHECKPOINT_INVALID")
  expect(() => internalPhaseFrom(stamp({ partCount: null })))
    .toThrow("BROWSER_CHECKPOINT_INVALID")
  expect(internalPhaseFrom(stamp({ kind: "chunk-final", part: 3 })).kind)
    .toBe("chunk-final")
  expect(internalPhaseFrom(stamp({})).kind).toBe("chunk-part")
  expect(internalPhaseFrom(stamp({
    kind: "chunk-final", part: 1, partCount: 1
  })).kind).toBe("chunk-final")
})
