// Lane 6 adversarial hardening: crash-intermediate checkpoint
// shapes, paused-dispatched switch, dispatched challenge clearance,
// wedged preflight probes, restart checkpoint selection, a durable
// checkpoint vanishing before submit, and 403 pacing. Synthetic
// fixtures only; no website traffic, no challenge interaction.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { CheckpointStore, verifyResume } from "../../src/browser/checkpoint.mjs"
import { pauseForChallenge, applyOwnerChoice } from "../../src/browser/stall.mjs"
import { runPreflight } from "../../src/browser/preflight.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { navigateSite } from "../../src/browser/navigation.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
const PROFILE2 = "99999999-8888-4777-8666-555555555555"
const HISTORY = messageKeys([
  { role: "user", content: "refactor the parser" },
  { role: "assistant", content: "tool call" }
])

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "multiverse-stall-lane6-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const clock = () => now
  const sleep = async (ms) => { now += ms }
  const create = (overrides = {}) => store.create({
    siteId: "duckai", profileId: PROFILE, conversationKey: "session-1",
    agent: "coding-agent", modelId: "ui-abc123", phase: "ready",
    messageKeys: HISTORY, ...overrides
  })
  return { root, store, clock, sleep, create, advance: (ms) => { now += ms } }
}
const stallRecord = (dispatchState, clock, kind = "challenge") => ({
  kind, atPhase: dispatchState === "dispatched"
    ? "during-generation" : "after-dispatch-uncertain",
  dispatchState, since: clock(), deadline: null
})
const verdictFor = (checkpoint) => verifyResume(checkpoint, {
  siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
  messageKeys: HISTORY
})

test("crash-intermediate ready/awaiting + dispatched stall requires reconciliation", async () => {
  const { store, clock, create } = await fixture()
  // transitionViaLegalPath routes paused -> ready -> awaiting with
  // the stall record retained between writes; a crash in that window
  // leaves a dispatchable-looking phase carrying a dispatched turn
  // whose outcome was never recorded. It must reconcile, not resend.
  for (const phase of ["ready", "awaiting-tool-result"]) {
    const created = await create({
      phase,
      ...(phase === "awaiting-tool-result"
        ? { pendingToolCall: { id: "call-1", name: "edit_file" } } : {})
    })
    const moved = await store.update("duckai", created.checkpointId, (next) => {
      next.stall = stallRecord("dispatched", clock)
    })
    expect(verdictFor(moved).requiresReconciliation).toBe(true)
  }
  // A paused phase whose stall record was lost is unknown outcome,
  // never a clean pause that may simply dispatch again.
  const paused = await create({ phase: "paused-challenge" })
  expect(verdictFor(paused).requiresReconciliation).toBe(true)
  // Site-refused is recorded terminal evidence: no reconciliation
  // gate, an explicit host retry is a new decision, not a replay.
  const refused = await create({ phase: "failed-resumable" })
  const refusedStall = await store.update("duckai", refused.checkpointId, (next) => {
    next.stall = stallRecord("dispatched", clock, "site-error")
    next.lastErrorCode = "BROWSER_SITE_ERROR"
  })
  expect(verdictFor(refusedStall).requiresReconciliation).toBe(false)
})

test("explicit switch never carries a paused dispatched turn to another site", async () => {
  const { store, clock, create } = await fixture()
  const created = await create({ phase: "awaiting-tool-result",
    pendingToolCall: { id: "call-1", name: "edit_file" } })
  await store.transition("duckai", created.checkpointId, "dispatch-pending")
  const paused = await store.transition(
    "duckai", created.checkpointId, "paused-challenge", {
      stall: stallRecord("dispatched", clock),
      lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
    })
  await expect(applyOwnerChoice({
    store, checkpoint: paused, clock,
    decision: { action: "switch", explicit: true },
    target: { siteId: "gemma", modelId: "ui-xyz", profileId: PROFILE2,
      connected: true, preflight: { ok: true } },
    handoffSummary: "summary"
  })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect(await store.list("gemma")).toEqual([])
  expect((await store.load("duckai", created.checkpointId)).phase)
    .toBe("paused-challenge")
})

test("dispatched challenge clearance keeps the reconciliation gate", async () => {
  const { store, clock, sleep, create } = await fixture()
  const created = await create({ phase: "awaiting-tool-result",
    pendingToolCall: { id: "call-1", name: "edit_file" } })
  const pending = await store.transition(
    "duckai", created.checkpointId, "dispatch-pending")
  let probes = 0
  const result = await pauseForChallenge({
    store, checkpoint: pending, clock, sleep,
    probeChallenge: async () => ++probes <= 1,
    waitMs: 60_000, pollMs: 250, dispatchState: "dispatched"
  })
  expect(result.cleared).toBe(true)
  // Clearance proves the challenge is gone, not that the dispatched
  // turn landed: the checkpoint must still demand tab-evidence
  // reconciliation before any new dispatch or switch.
  expect(result.checkpoint.stall?.dispatchState).toBe("dispatched")
  expect(verdictFor(result.checkpoint).requiresReconciliation).toBe(true)
})

test("wedged preflight probe fails closed unknown; abort interrupts the wait", async () => {
  const expectation = { siteId: "duckai", modelId: "ui-abc123" }
  const started = Date.now()
  const verdict = await runPreflight({
    probe: () => new Promise(() => {}), expectation, timeoutMs: 25
  })
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(verdict.ok).toBe(false)
  expect(verdict.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  expect(verdict.dispatched).toBe(false)
  expect(verdict.automaticRetry).toBe(false)

  const controller = new AbortController()
  const pending = runPreflight({
    probe: () => new Promise(() => {}), expectation,
    signal: controller.signal, timeoutMs: 60_000
  })
  setTimeout(() => controller.abort(new Error("host cancelled")), 10)
  await expect(pending).rejects.toThrow("host cancelled")
})

test("restart lookup prefers the live switch child over its switched parent", async () => {
  const { store, clock, advance, create } = await fixture()
  const parent = await create({ phase: "ready" })
  advance(1_000)
  const child = await store.create({
    siteId: "duckai", profileId: PROFILE, modelId: "ui-xyz",
    phase: "preflight", messageKeys: HISTORY,
    parentCheckpointId: parent.checkpointId,
    identityHashes: {
      conversationKeyHash: parent.conversationKeyHash,
      agentHash: parent.agentHash
    }
  })
  // The parent is retired AFTER the child exists, so its updatedAt
  // is the newest: a naive latest-wins scan resurrects the terminal
  // parent and bricks the resumed task after a restart.
  advance(1_000)
  await store.transition("duckai", parent.checkpointId, "switched", {
    switchInfo: { toSiteId: "duckai", toModelId: "ui-xyz",
      handoffHash: digest("summary"), handoffBytes: 7, decidedAt: clock() }
  })
  const runtime = new BrowserRuntime("duckai", {})
  try {
    runtime.checkpointStore = store
    const found = await runtime.lookupCheckpoint(PROFILE, {
      key: "session-1", agent: "coding-agent", model: "ui-xyz"
    })
    expect(found.checkpointId).toBe(child.checkpointId)
  } finally { await runtime.dispose() }
})

// Minimal serial-turn fixture (mirrors stall-integration): enough
// page surface for preflight + a scripted send double.
async function runtimeFixture() {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-stall-lane6-rt-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const state = { answers: [], composerValue: "", challenge: false, gotoStatus: 200 }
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
      nth: () => ({ ...locator(selector), innerText: async () => state.answers[0] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    bringToFront: async () => {},
    close: async () => {},
    goto: async () => ({ status: () => state.gotoStatus }),
    keyboard: { press: async () => {} },
    context: () => ({ newPage: async () => page, pages: () => [] }),
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? state.challenge : null,
    locator
  }
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = store
  runtime.stallClock = () => now
  runtime.stallSleep = async (ms) => { now += ms }
  runtime.catalogueFor = async () =>
    new Map([["ui-model-x", { id: "ui-model-x", name: "Model X", value: null }]])
  runtime.connectedPage = async () => page
  const sends = []
  const turn = () => runtime.chatTurn(profile,
    { model: "ui-model-x", messages: [{ role: "user", content: "hello" }] },
    undefined, { key: "session-1", agent: digest("coding-agent") })
  return { profile, root, store, state, page, runtime, sends, turn }
}

test("durable dispatch refuses when its checkpoint vanished before submit", async () => {
  const f = await runtimeFixture()
  try {
    f.runtime.sendTurn = async (_page, options) => {
      // Capacity eviction / explicit deletion removed the clean
      // ready checkpoint while the composer was being filled. The
      // submit must not proceed uncheckpointed: a restart would
      // have no proof this turn may already have landed.
      for (const listed of await f.store.list("gemma"))
        await rm(join(f.root, "checkpoints", "gemma",
          `${listed.checkpointId}.json`), { force: true })
      await options.beforeSubmit?.()
      f.sends.push(options.prompt)
      options.onSubmit?.()
      return "must never dispatch"
    }
    const error = await f.turn().catch((caught) => caught)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.notDispatched).toBe(true)
    expect(f.sends).toEqual([])
  } finally { await f.runtime.dispose() }
})

test("403 at preflight records a pacing stall like 429", async () => {
  const f = await runtimeFixture()
  try {
    f.state.gotoStatus = 403
    await navigateSite(f.page, siteById("gemma")).catch(() => {})
    f.runtime.sendTurn = async () => { f.sends.push("x"); return "x" }
    const error = await f.turn().catch((caught) => caught)
    expect(error.message).toContain("BROWSER_ACCESS_DENIED")
    expect(error.automaticRetry).toBe(false)
    expect(f.sends).toEqual([])
    const trackers = [...f.runtime.stallTrackers.values()]
    expect(trackers.some((tracker) => tracker.consecutiveStalls >= 1
      && tracker.lastStallAt !== null)).toBe(true)
  } finally { await f.runtime.dispose() }
})

test("serial and probe dispatches share one pacing submit-instant", async () => {
  const f = await runtimeFixture()
  try {
    // A probe submitted moments ago on another tab of the same
    // profile: the serial lane must wait out the dispatch gap from
    // that instant, not only from its own tracker's last dispatch.
    const gate = f.runtime.challengeGate(f.profile)
    gate.lastDispatchAt = 1_700_000_000_000
    const decision = await f.runtime.pacingWait(f.profile,
      { key: "session-1", agent: digest("coding-agent") }, undefined)
    expect(decision.waitMs).toBeGreaterThan(0)
    expect(decision.reason).toBe("dispatch-gap")
    // And a serial submit stamps the shared gate, so the next probe
    // staggers from it instead of dispatching in the same instant.
    gate.lastDispatchAt = 0
    f.runtime.sendTurn = async (_page, options) => {
      await options.beforeSubmit?.()
      options.onSubmit?.()
      options.onDispatch?.()
      f.state.answers.push("ok")
      return "ok"
    }
    const result = await f.turn()
    expect(result.text).toBe("ok")
    expect(gate.lastDispatchAt).toBeGreaterThan(0)
  } finally { await f.runtime.dispose() }
})
