// Bug hunt cycle 25, fixer A regressions (cycle 24 hunter H24-1/2/4):
// H24-1 runtime checkpointTransition was non-CAS: a stale clean
// transition retry-merged over a concurrent dispatched-uncertain
// record and erased it. It now compare-and-swaps on the read
// sequence and conflicts exactly (checkpoint-cas), never resend.
// H24-2 recordCheckpointBoundary phase branch bypassed the
// reconciliation guard recordBoundary applies, and a repair
// boundary failure was swallowed into lastCheckpointError while
// the repair dispatched without its durable stamp. The phase
// branch now guards + CASes the same way, and a repair boundary
// failure surfaces exactly and fails closed before dispatch.
// H24-4 pauseRelogin discarded the exact stall message and always
// advised send-the-same-turn-again, even for an uncertain
// dispatch. It now preserves the stall message/dispatch proof;
// only provably not-dispatched turns get send-again guidance.
import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"

const NOW = 1_700_000_000_000
const MODEL = "ui-model-x"
const KEYS = messageKeys([{ role: "user", content: "task" }])
const stall = (dispatchState) => ({
  kind: "challenge",
  atPhase: dispatchState === "not-dispatched"
    ? "before-send" : "after-dispatch-uncertain",
  dispatchState, since: NOW, deadline: null
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mr-cycle25a-"))
  const store = new CheckpointStore({ root, clock: () => NOW })
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = store
  runtime.stallClock = () => NOW
  const profile = randomUUID()
  const identity = { key: "session-1", agent: "coding-agent", model: MODEL }
  const create = (overrides = {}) => store.create({
    siteId: "gemma", profileId: profile, conversationKey: identity.key,
    agent: identity.agent, modelId: MODEL, phase: "ready",
    messageKeys: KEYS, ...overrides
  })
  const entry = () => ({
    id: "entry-1", model: MODEL, answers: 1,
    answerHashes: [digest("landed answer")], expected: null,
    checkpointId: null
  })
  const cleanup = async () => {
    await runtime.dispose().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
  return { root, store, runtime, profile, identity, create, entry, cleanup }
}

describe("H24-1 checkpointTransition is CAS", () => {
  test("stale clean transition cannot erase dispatched-uncertain; fresh transition lands", async () => {
    const f = await fixture()
    try {
      const stale = await f.create()
      const pending = await f.store.transition(
        "gemma", stale.checkpointId, "dispatch-pending")
      const uncertain = await f.store.transition(
        "gemma", stale.checkpointId, "dispatched-uncertain",
        { stall: stall("uncertain"),
          lastErrorCode: "BROWSER_CAPTCHA_REQUIRED" })
      expect(pending.sequence).toBe(stale.sequence + 1)
      const error = await f.runtime.checkpointTransition(
        f.profile, f.identity, stale, "ready",
        { stall: null, lastErrorCode: null })
        .then(() => null, (caught) => caught)
      expect(error?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
      expect(error.casConflict).toBe(true)
      expect(error.innerStage).toBe("checkpoint-cas")
      expect(error.nextStep).toContain("never resend")
      const stored = await f.store.load("gemma", stale.checkpointId)
      expect(stored.phase).toBe("dispatched-uncertain")
      expect(stored.stall.dispatchState).toBe("uncertain")
      expect(stored.sequence).toBe(uncertain.sequence)
      // A transition decided from the fresh record still lands.
      const paused = await f.runtime.checkpointTransition(
        f.profile, f.identity, stored, "paused-challenge",
        { stall: stall("uncertain"),
          lastErrorCode: "BROWSER_CAPTCHA_REQUIRED" })
      expect(paused.phase).toBe("paused-challenge")
      expect(paused.stall.dispatchState).toBe("uncertain")
      expect(paused.sequence).toBe(uncertain.sequence + 1)
    } finally { await f.cleanup() }
  })
})

describe("H24-2 phase-branch boundary guard", () => {
  test("dispatched-uncertain is never overwritten, even outcome-observed", async () => {
    const f = await fixture()
    try {
      const created = await f.create({ phase: "dispatch-pending" })
      const uncertain = await f.store.transition(
        "gemma", created.checkpointId, "dispatched-uncertain",
        { stall: stall("uncertain") })
      const error = await f.runtime.recordCheckpointBoundary(
        f.profile, f.identity, f.entry(), KEYS,
        { phase: "ready", outcomeObserved: true,
          preservePendingToolCall: true })
        .then(() => null, (caught) => caught)
      expect(error?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
      expect(error.checkpointCode).toBe("BROWSER_CHECKPOINT_CONFLICT")
      expect(error.innerStage).toBe("checkpoint-cas")
      expect(error.nextStep).toContain("do not resend")
      const stored = await f.store.load("gemma", created.checkpointId)
      expect(stored.phase).toBe("dispatched-uncertain")
      expect(stored.stall.dispatchState).toBe("uncertain")
      expect(stored.sequence).toBe(uncertain.sequence)
    } finally { await f.cleanup() }
  })

  test("reconciliation proof clears only outcome-observed; preserving target allowed", async () => {
    const f = await fixture()
    try {
      const pending = await f.create({ phase: "dispatch-pending" })
      const refused = await f.runtime.recordCheckpointBoundary(
        f.profile, f.identity, f.entry(), KEYS, { phase: "ready" })
        .then(() => null, (caught) => caught)
      expect(refused?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
      expect(refused.innerStage).toBe("checkpoint-cas")
      expect(refused.nextStep).toContain("do not resend")
      expect((await f.store.load("gemma", pending.checkpointId)).phase)
        .toBe("dispatch-pending")
      // The landed outcome observed in this process may clear it.
      const cleared = await f.runtime.recordCheckpointBoundary(
        f.profile, f.identity, f.entry(), KEYS,
        { phase: "ready", outcomeObserved: true })
      expect(cleared.phase).toBe("ready")
      expect(cleared.stall).toBeNull()
    } finally { await f.cleanup() }

    const g = await fixture()
    try {
      const created = await g.create()
      await g.store.transition("gemma", created.checkpointId,
        "paused-challenge", { stall: stall("dispatched") })
      const refused = await g.runtime.recordCheckpointBoundary(
        g.profile, g.identity, g.entry(), KEYS, { phase: "ready" })
        .then(() => null, (caught) => caught)
      expect(refused?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
      // A paused target keeping the stall record preserves the
      // proof, so it is allowed without an observed outcome.
      const preserved = await g.runtime.recordCheckpointBoundary(
        g.profile, g.identity, g.entry(), KEYS, { phase: "paused-login" })
      expect(preserved.phase).toBe("paused-login")
      expect(preserved.stall.dispatchState).toBe("dispatched")
    } finally { await g.cleanup() }
  })

  test("repair boundary failure surfaces exactly and repair never dispatches", async () => {
    const root = await mkdtemp(join(tmpdir(), "mr-cycle25a-repair-"))
    const store = new CheckpointStore({ root, clock: () => NOW })
    const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
    runtime.checkpointStore = store
    runtime.stallClock = () => NOW
    runtime.stallSleep = async () => {}
    runtime.catalogueFor = async () =>
      new Map([[MODEL, { id: MODEL, name: "Model X", value: null }]])
    const state = { url: "https://gemmaai.online/chat", answers: [],
      composerValue: "", composerEditable: true, busy: false,
      closed: false, closeCalls: 0, surfaced: 0, freshClears: true,
      challenge: () => false }
    const node = () => ({
      isContentEditable: false,
      get value() { return state.composerValue },
      set value(v) { state.composerValue = v },
      get innerText() { return state.composerValue },
      set innerText(v) { state.composerValue = v },
      matches: () => false, getAttribute: () => null,
      closest: () => null, dispatchEvent: () => true,
      getBoundingClientRect: () =>
        ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
    })
    const locator = (selector) => {
      const self = {
        filter: () => self, first: () => self,
        nth: (i) => locator(selector).__nth(i),
        count: async () => selector.includes("chat-markdown")
          ? state.answers.length : 1,
        isEditable: async () => state.composerEditable,
        isEnabled: async () => true,
        click: async () => {
          if (selector.includes("Start a new chat") && state.freshClears) {
            state.answers = []; state.composerValue = ""
          }
        },
        waitFor: async () => {},
        focus: async () => {},
        fill: async (text) => { state.composerValue = text },
        getAttribute: async () => null, innerText: async () => "",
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
    const page = {
      url: () => state.url,
      isClosed: () => state.closed,
      bringToFront: async () => { state.surfaced++ },
      close: async () => { state.closed = true; state.closeCalls++ },
      keyboard: { press: async () => {} },
      context: () => ({ newPage: async () => page, pages: () => [] }),
      evaluate: async (_fn, arg) =>
        typeof arg === "string" && arg.includes("recaptcha") ? state.challenge() : null,
      locator
    }
    runtime.connectedPage = async () => page
    // Preflight page-shape proof is covered by its own fixtures;
    // this test isolates the repair-boundary failure path.
    runtime.turnPreflight = async () => ({ ok: true, code: null,
      dispatched: false, resumable: true, automaticRetry: false,
      checks: [] })
    const sends = []
    runtime.sendTurn = async (_page, options) => {
      await options.beforeSubmit?.()
      sends.push(options.prompt)
      options.onSubmit?.()
      // Concurrent writer records the dispatch as uncertain while
      // the landed answer is being processed; the repair boundary
      // must refuse exactly instead of overwriting it or
      // dispatching the repair unstamped.
      const [listed] = await store.list("gemma")
      const current = await store.load("gemma", listed.checkpointId)
      if (current.phase === "dispatch-pending")
        await store.transition("gemma", current.checkpointId,
          "dispatched-uncertain", { stall: stall("uncertain") })
      const text = "[[MAXROUTER_TOOL_CALL]]\n{bad json\n[[/MAXROUTER_TOOL_CALL]]"
      state.answers.push(text)
      return text
    }
    try {
      const error = await runtime.chatTurn(randomUUID(), {
        model: MODEL,
        messages: [{ role: "user", content: "repair task" }],
        tools: [{
          type: "function",
          function: {
            name: "read_file", description: "Read one file.",
            parameters: {
              type: "object", properties: { path: { type: "string" } },
              required: ["path"], additionalProperties: false
            }
          }
        }]
      }, undefined, { key: "session-1", agent: digest("coding-agent") })
        .then(() => null, (caught) => caught)
      expect(sends).toHaveLength(1)
      expect(error?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
      expect(error.innerStage).toBe("checkpoint-cas")
      expect(error.nextStep).toContain("do not resend")
      expect(error.resumable).toBe(true)
      expect(error.automaticRetry).toBe(false)
      expect(error.notDispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(true)
      expect(runtime.lastCheckpointError)
        .toContain("BROWSER_CHECKPOINT_CONFLICT")
      const checkpoints = []
      for (const site of await readdir(join(root, "checkpoints")))
        for (const name of await readdir(join(root, "checkpoints", site)))
          checkpoints.push(JSON.parse(
            await readFile(join(root, "checkpoints", site, name), "utf8")))
      expect(checkpoints).toHaveLength(1)
      expect(checkpoints[0].phase).toBe("dispatched-uncertain")
      expect(checkpoints[0].stall.dispatchState).toBe("uncertain")
    } finally {
      await runtime.dispose().catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe("H24-4 pauseRelogin preserves exact stall guidance", () => {
  test("uncertain dispatch: exact message, do-not-resend, no send-again", async () => {
    const f = await fixture()
    try {
      const created = await f.create({ phase: "dispatch-pending" })
      const uncertain = await f.store.transition(
        "gemma", created.checkpointId, "dispatched-uncertain",
        { stall: stall("uncertain") })
      const error = await f.runtime.pauseRelogin({
        profile: f.profile, identity: f.identity, entry: f.entry(),
        checkpoint: uncertain, kind: "login-required",
        code: "BROWSER_LOGIN_REQUIRED"
      }).then(() => null, (caught) => caught)
      expect(error?.message).toContain("BROWSER_LOGIN_REQUIRED:")
      expect(error.message).toContain(
        "The website session needs a manual sign-in. The task checkpoint is preserved, including the uncertain dispatched turn: after signing in, that turn is reconciled from tab evidence and is never resent.")
      expect(error.message).toContain("do-not-resend")
      expect(error.message).not.toContain("send the same turn again")
      expect(error.dispatchState).toBe("uncertain")
      expect(error.dispatchAttempted).toBeUndefined()
      expect(error.nextStep).toContain("do-not-resend")
      expect(error.automaticRetry).toBe(false)
      expect(error.resumable).toBe(true)
      const stored = await f.store.load("gemma", created.checkpointId)
      expect(stored.phase).toBe("paused-login")
      expect(stored.stall.dispatchState).toBe("uncertain")
    } finally { await f.cleanup() }
  })

  test("dispatched dispatch: do-not-resend; not-dispatched: send-again kept", async () => {
    const f = await fixture()
    try {
      const created = await f.create()
      const paused = await f.store.transition(
        "gemma", created.checkpointId, "paused-challenge",
        { stall: stall("dispatched") })
      const error = await f.runtime.pauseRelogin({
        profile: f.profile, identity: f.identity, entry: f.entry(),
        checkpoint: paused, kind: "login-expired",
        code: "BROWSER_SESSION_EXPIRED"
      }).then(() => null, (caught) => caught)
      expect(error?.message).toContain("BROWSER_SESSION_EXPIRED:")
      expect(error.message).toContain(
        "The website session needs a manual sign-in. The task checkpoint is preserved; after signing in and passing preflight, the agent resumes exactly where it stopped.")
      expect(error.message).toContain("do-not-resend")
      expect(error.message).not.toContain("send the same turn again")
      expect(error.dispatchState).toBe("dispatched")
      expect(error.dispatchAttempted).toBe(true)
      expect(error.nextStep).toContain("do-not-resend")
    } finally { await f.cleanup() }

    const g = await fixture()
    try {
      const created = await g.create()
      const error = await g.runtime.pauseRelogin({
        profile: g.profile, identity: g.identity, entry: g.entry(),
        checkpoint: created, kind: "login-required",
        code: "BROWSER_LOGIN_REQUIRED"
      }).then(() => null, (caught) => caught)
      expect(error?.message).toContain(
        "after signing in and passing preflight, the agent resumes exactly where it stopped")
      expect(error.message).toContain("send the same turn again")
      expect(error.dispatchState).toBe("not-dispatched")
      expect(error.dispatchAttempted).toBe(false)
      expect(error.nextStep).toContain("send the same turn again")
      const stored = await g.store.load("gemma", created.checkpointId)
      expect(stored.phase).toBe("paused-login")
      expect(stored.stall.dispatchState).toBe("not-dispatched")
    } finally { await g.cleanup() }
  })
})
