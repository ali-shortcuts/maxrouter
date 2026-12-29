// Arena stall resilience fixtures (WAVE8-5). Detect-pause-notify-
// human-resume ONLY: nothing here solves, bypasses, clicks or hides a
// Cloudflare/CAPTCHA check, rotates a session, or retries a dispatch.
// Arena chat is still unmapped, so these fixtures prove the stall
// decision logic (preflight verdicts, checkpoint pause/resume,
// reconciliation, explicit switch) with synthetic pages/stores and
// zero live traffic. An uncertain turn is never resent.
import { test, expect } from "bun:test"
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import {
  classifyStall, pauseForChallenge, reconcileAfterStall,
  pauseForRelogin, applyOwnerChoice
} from "../../src/browser/stall.mjs"
import {
  assessPreflight, preflightError, pageObservation, pacingDecision
} from "../../src/browser/preflight.mjs"
import { navigateSite } from "../../src/browser/navigation.mjs"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
const PROFILE2 = "99999999-8888-4777-8666-555555555555"
const MODEL = "ui-arena-router-label"

async function fixture({ phase = "awaiting-tool-result" } = {}) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-arena-stall-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const history = messageKeys([
    { role: "user", content: "fix the parser" },
    { role: "assistant", content: "tool call" }
  ])
  const checkpoint = await store.create({
    siteId: "arena", profileId: PROFILE, conversationKey: "arena-session-1",
    agent: "coding-agent", modelId: MODEL, phase, messageKeys: history,
    // The pending tool call is answer 1 on the tab; the checkpoint
    // boundary records its hash (answerCount 1), so reconcile's
    // expectedAnswers=1 agrees with the recorded history (H75-2).
    answerHashes: [digest("tool call")],
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" },
    planItems: [{ id: "step-1", status: "in-progress", label: "fix parser" }],
    workspace: { headHash: "b".repeat(40), branch: "main", dirtyCount: 1, guidance: "git-checkpoint-taken" }
  })
  return {
    root, store, checkpoint, history,
    clock: () => now,
    sleep: async (ms) => { now += ms }
  }
}
const fakePage = () => {
  const state = { surfaced: 0, clicks: 0, navigations: 0 }
  return {
    state,
    isClosed: () => false,
    bringToFront: async () => { state.surfaced++ },
    click: async () => { state.clicks++ },
    goto: async () => { state.navigations++ }
  }
}
const arenaObservation = (overrides = {}) => ({
  tabOpen: true, onSite: true, mappingReady: false, challenge: false,
  loginState: "unknown", busy: false, navigationFailure: null,
  composer: {}, catalogueHasModel: null, selectedModelId: null,
  ...overrides
})
const arenaExpectation = { siteId: "arena", modelId: MODEL, auth: "required" }

test("Cloudflare 403 + visible challenge before dispatch pauses for the human, not a bare access-denied stop", async () => {
  // Recorded document 403 (navigation.mjs) plus a visible challenge
  // on the still-unmapped Arena surface: the human-actionable check
  // is the primary verdict so pause-notify-resume can run; the 403
  // and mapping failures stay recorded in checks, never hidden.
  const verdict = assessPreflight(arenaObservation({
    navigationFailure: "BROWSER_ACCESS_DENIED", challenge: true
  }), arenaExpectation)
  expect(verdict.ok).toBe(false)
  expect(verdict.code).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(verdict.challengeWaiting).toBe(true)
  expect(verdict.action).toBe("solve-in-browser")
  expect(verdict.automaticRetry).toBe(false)
  expect(verdict.dispatched).toBe(false)
  expect(verdict.resumable).toBe(true)
  expect(verdict.checks.find((c) => c.name === "navigation"))
    .toMatchObject({ status: "fail", code: "BROWSER_ACCESS_DENIED" })
  expect(verdict.checks.find((c) => c.name === "chat-map"))
    .toMatchObject({ status: "fail", code: "BROWSER_MAPPING_REQUIRED" })
  const error = preflightError(verdict)
  expect(error.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(error.challengeWaiting).toBe(true)
  expect(error.automaticRetry).toBe(false)

  // Same shape through the read-only page observation: one recorded
  // 403 navigation, then observation only — no retry navigation, no
  // click, nothing dispatched.
  const site = siteById("arena")
  let gotos = 0
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/",
    goto: async () => { gotos++; return { status: () => 403 } },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? true : false,
    locator: () => { throw new Error("unmapped Arena has no composer to read") }
  }
  await expect(navigateSite(page, site)).rejects.toThrow("BROWSER_ACCESS_DENIED")
  const observed = await pageObservation(page, site, selectorMap(site), {})
  expect(observed.navigationFailure).toBe("BROWSER_ACCESS_DENIED")
  expect(observed.challenge).toBe(true)
  expect(observed.mappingReady).toBe(false)
  expect(assessPreflight(observed, arenaExpectation).code)
    .toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(gotos).toBe(1)
})

test("403 or 429 without a visible challenge is a coded stop, never a challenge wait or automatic retry", () => {
  for (const [navigationFailure, code] of [
    ["BROWSER_ACCESS_DENIED", "BROWSER_ACCESS_DENIED"],
    ["BROWSER_RATE_LIMITED", "BROWSER_RATE_LIMITED"]
  ]) {
    const verdict = assessPreflight(arenaObservation({
      navigationFailure, challenge: false, mappingReady: true,
      loginState: "authenticated",
      composer: { count: 1, editable: true, empty: true },
      catalogueHasModel: true, selectedModelId: MODEL
    }), arenaExpectation)
    expect(verdict.code).toBe(code)
    expect(verdict.challengeWaiting).toBe(false)
    expect(verdict.action).toBe("stop")
    expect(verdict.automaticRetry).toBe(false)
    expect(verdict.dispatched).toBe(false)
    const error = preflightError(verdict)
    expect(error.challengeWaiting).toBeUndefined()
    expect(error.automaticRetry).toBe(false)
    expect(error.resumable).toBe(true)
  }
  // A 429 page that also shows a human check pauses for the human
  // first; re-preflight after clearance surfaces the 429 stop.
  const challenged429 = assessPreflight(arenaObservation({
    navigationFailure: "BROWSER_RATE_LIMITED", challenge: true
  }), arenaExpectation)
  expect(challenged429.code).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(challenged429.challengeWaiting).toBe(true)
})

test("classifyStall: 403-challenge waits for the human at every dispatch phase; 429/403 alone stop with no retry", () => {
  const deniedChallenge = new Error("BROWSER_ACCESS_DENIED: document 403")
  Object.defineProperty(deniedChallenge, "challengeWaiting", { value: true })
  for (const [dispatchState, atPhase, requiresReconciliation] of [
    ["not-dispatched", "before-send", false],
    ["dispatched", "during-generation", false],
    ["uncertain", "after-dispatch-uncertain", true]
  ]) {
    expect(classifyStall(deniedChallenge, { dispatchState })).toMatchObject({
      kind: "challenge", atPhase, dispatchState, requiresReconciliation,
      challengeWaiting: true, action: "solve-in-browser",
      automaticRetry: false, resumable: true
    })
  }
  for (const code of ["BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED"]) {
    expect(classifyStall(new Error(code), { dispatchState: "not-dispatched" }))
      .toMatchObject({
        kind: "site-error", code, challengeWaiting: false,
        action: "stop", automaticRetry: false, resumable: true,
        requiresReconciliation: false
      })
    // After an uncertain dispatch a 429/403 still requires evidence
    // reconciliation before anything else; it is never a resend.
    expect(classifyStall(new Error(code), { dispatchState: "uncertain" }))
      .toMatchObject({ requiresReconciliation: true, automaticRetry: false })
  }
})

test("429 pacing backoff grows, is capped, and never retries by itself", () => {
  const now = 1_700_000_000_000
  const waits = [1, 2, 3, 4, 5, 6, 99].map((consecutiveStalls) =>
    pacingDecision({ now, lastStallAt: now, consecutiveStalls }).waitMs)
  expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 120_000, 120_000])
  const decision = pacingDecision({ now, lastStallAt: now - 1_000, consecutiveStalls: 3 })
  expect(decision).toMatchObject({
    waitMs: 19_000, reason: "stall-quiet-period", automaticRetry: false
  })
  // Restored/garbage counters fail closed to no invented quiet
  // period beyond the dispatch gap; they never shrink a real one.
  for (const consecutiveStalls of [0.5, -2, Number.NaN, "3", null]) {
    expect(pacingDecision({ now, lastStallAt: now, consecutiveStalls }).waitMs)
      .toBe(0)
  }
  expect(pacingDecision({ now, lastDispatchAt: now }).automaticRetry).toBe(false)
})

test("challenge before send: only literal clear reads count as clearance; exact turn resumes", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const page = fakePage()
  const notifications = []
  // Unreadable/non-boolean probe results (null, undefined, 0) are
  // not clearance; a remount (true) resets the clear streak.
  const sequence = [true, null, undefined, 0, false, true, false, false]
  let probes = 0
  const result = await pauseForChallenge({
    store, checkpoint, page,
    probeChallenge: async () => sequence[Math.min(probes++, sequence.length - 1)],
    notify: async (payload) => notifications.push(payload),
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched", clock, sleep
  })
  expect(probes).toBe(sequence.length)
  expect(result.cleared).toBe(true)
  expect(page.state).toEqual({ surfaced: 1, clicks: 0, navigations: 0 })
  expect(notifications).toHaveLength(1)
  expect(notifications[0]).toMatchObject({
    type: "challenge-paused", siteId: "arena", modelId: MODEL,
    checkpointId: checkpoint.checkpointId, code: "BROWSER_CAPTCHA_REQUIRED",
    atPhase: "before-send", dispatchState: "not-dispatched",
    action: "solve-in-browser", automaticRetry: false
  })
  expect(JSON.stringify(notifications[0])).not.toContain("arena.ai/")
  // Exact resume: same checkpoint, pending tool call and history.
  expect(result.resumePhase).toBe("awaiting-tool-result")
  expect(result.checkpoint.pendingToolCall).toEqual(checkpoint.pendingToolCall)
  expect(result.checkpoint.history.historyHash)
    .toBe(checkpoint.history.historyHash)
  expect(result.checkpoint.stall).toBeNull()
})

test("challenge during generation pauses and resumes the same turn once", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const pending = await store.transition("arena", checkpoint.checkpointId, "dispatch-pending")
  const sequence = [true, false, false]
  let probes = 0
  const result = await pauseForChallenge({
    store, checkpoint: pending, page: fakePage(),
    probeChallenge: async () => sequence[Math.min(probes++, sequence.length - 1)],
    waitMs: 60_000, pollMs: 250, dispatchState: "dispatched", clock, sleep
  })
  expect(result.cleared).toBe(true)
  expect(result.checkpoint.pendingToolCall).toEqual(checkpoint.pendingToolCall)
  // Clearance does not prove the dispatched turn landed: the
  // dispatched stall record stays as the reconciliation gate.
  expect(result.checkpoint.stall?.dispatchState).toBe("dispatched")
})

test("challenge after uncertain dispatch: clearance reconciles from evidence, never resends", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  await store.transition("arena", checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await store.transition("arena", checkpoint.checkpointId, "dispatched-uncertain", {
    stall: {
      kind: "challenge", atPhase: "after-dispatch-uncertain",
      dispatchState: "uncertain", since: clock(), deadline: null
    },
    lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
  })
  let probes = 0
  const paused = await pauseForChallenge({
    store, checkpoint: uncertain, page: fakePage(),
    probeChallenge: async () => ++probes <= 1,
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched", clock, sleep
  })
  // Caller under-claiming dispatch cannot downgrade uncertainty.
  expect(paused.resumePhase).toBe("dispatched-uncertain")
  // Ambiguous evidence keeps the precise refusal, checkpoint intact.
  await expect(reconcileAfterStall({
    store, checkpoint: paused.checkpoint, expectedAnswers: 1, clock,
    inspect: async () => ({
      answers: 1, lastAnswer: "tool call", busy: false,
      challenge: false, errors: 0, composerValue: ""
    })
  })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect((await store.load("arena", checkpoint.checkpointId)).phase)
    .toBe("dispatched-uncertain")
  // A landed stable answer completes exactly that turn.
  const landed = {
    answers: 2, lastAnswer: "parser fixed", busy: false,
    challenge: false, errors: 0, composerValue: ""
  }
  const reconciled = await reconcileAfterStall({
    store, checkpoint: paused.checkpoint, expectedAnswers: 1, clock,
    inspect: async () => landed
  })
  expect(reconciled.outcome).toBe("landed")
  expect(reconciled.checkpoint.phase).toBe("completed")
  expect(reconciled.checkpoint.history.answerHashes)
    .toContain(digest("parser fixed"))
})

test("restart rehydration with a pending tool call: expired human window, then clearance resumes exactly", async () => {
  const { root, store, checkpoint, clock, sleep } = await fixture()
  const error = await pauseForChallenge({
    store, checkpoint, page: fakePage(),
    probeChallenge: async () => true,
    waitMs: 1_000, pollMs: 250, dispatchState: "not-dispatched", clock, sleep
  }).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  expect(error.resumable).toBe(true)
  expect(error.challengeWaiting).toBe(true)
  expect(error.automaticRetry).toBe(false)
  expect(error.checkpointId).toBe(checkpoint.checkpointId)
  // Simulated host restart: fresh store over the same root.
  const restarted = new CheckpointStore({ root, clock })
  const paused = await restarted.load("arena", checkpoint.checkpointId)
  expect(paused.phase).toBe("paused-challenge")
  expect(paused.pendingToolCall).toEqual(checkpoint.pendingToolCall)
  const notifications = []
  let probes = 0
  const result = await pauseForChallenge({
    store: restarted, checkpoint: paused, page: fakePage(),
    probeChallenge: async () => ++probes <= 1,
    notify: async (payload) => notifications.push(payload),
    waitMs: 60_000, pollMs: 250, clock, sleep
  })
  expect(notifications).toHaveLength(1)
  expect(result.resumePhase).toBe("awaiting-tool-result")
  expect(result.checkpoint.pendingToolCall).toEqual(checkpoint.pendingToolCall)
  expect(result.checkpoint.history.historyHash)
    .toBe(checkpoint.history.historyHash)
})

test("challenge after a 429 stop or a re-login pause still pauses-notifies-resumes", async () => {
  // 429 coded stop leaves failed-resumable; the next explicit attempt
  // meets a Cloudflare challenge before dispatch.
  const stopped = await fixture()
  const failed = await stopped.store.transition(
    "arena", stopped.checkpoint.checkpointId, "failed-resumable", {
      stall: {
        kind: "site-error", atPhase: "before-send",
        dispatchState: "not-dispatched", since: stopped.clock(), deadline: null
      },
      lastErrorCode: "BROWSER_RATE_LIMITED"
    })
  let probes = 0
  const resumed = await pauseForChallenge({
    store: stopped.store, checkpoint: failed, page: fakePage(),
    probeChallenge: async () => ++probes <= 1,
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched",
    clock: stopped.clock, sleep: stopped.sleep
  })
  expect(resumed.resumePhase).toBe("awaiting-tool-result")
  expect(resumed.checkpoint.pendingToolCall)
    .toEqual(stopped.checkpoint.pendingToolCall)

  // Uncertain turn + session expiry, then a challenge after manual
  // re-login: uncertainty survives every hop and clearance returns
  // to reconciliation, never to a dispatchable phase.
  const relogin = await fixture()
  await relogin.store.transition("arena", relogin.checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await relogin.store.transition(
    "arena", relogin.checkpoint.checkpointId, "dispatched-uncertain", {
      stall: {
        kind: "unknown", atPhase: "after-dispatch-uncertain",
        dispatchState: "uncertain", since: relogin.clock(), deadline: null
      }
    })
  const plan = await pauseForRelogin({
    store: relogin.store, checkpoint: uncertain, clock: relogin.clock
  })
  expect(plan.checkpoint.phase).toBe("paused-login")
  expect(plan.checkpoint.stall.dispatchState).toBe("uncertain")
  let reloginProbes = 0
  const cleared = await pauseForChallenge({
    store: relogin.store, checkpoint: plan.checkpoint, page: fakePage(),
    probeChallenge: async () => ++reloginProbes <= 1,
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched",
    clock: relogin.clock, sleep: relogin.sleep
  })
  expect(cleared.resumePhase).toBe("dispatched-uncertain")
  expect(cleared.checkpoint.pendingToolCall)
    .toEqual(relogin.checkpoint.pendingToolCall)
  // Landed evidence then completes the turn from the paused state.
  const landed = {
    answers: 2, lastAnswer: "parser fixed", busy: false,
    challenge: false, errors: 0, composerValue: ""
  }
  const reconciled = await reconcileAfterStall({
    store: relogin.store, checkpoint: cleared.checkpoint,
    expectedAnswers: 1, clock: relogin.clock, inspect: async () => landed
  })
  expect(reconciled.outcome).toBe("landed")
})

test("reconcile exact draft with a pending tool call resumes ready, correlation intact", async () => {
  const { store, checkpoint, clock } = await fixture()
  await store.transition("arena", checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await store.transition(
    "arena", checkpoint.checkpointId, "dispatched-uncertain", {
      stall: {
        kind: "challenge", atPhase: "after-dispatch-uncertain",
        dispatchState: "uncertain", since: clock(), deadline: null
      }
    })
  const draft = "tool result: tests pass"
  const ready = await reconcileAfterStall({
    store, checkpoint: uncertain, expectedAnswers: 1,
    draftHash: digest(draft), clock,
    inspect: async () => ({
      answers: 1, lastAnswer: "tool call", busy: false,
      challenge: false, errors: 0, composerValue: draft
    })
  })
  expect(ready.outcome).toBe("not-dispatched")
  expect(ready.checkpoint.phase).toBe("ready")
  expect(ready.checkpoint.pendingToolCall).toEqual(checkpoint.pendingToolCall)
})

test("explicit switch handoff only: uncertain or in-flight turns are never carried to another site", async () => {
  const target = {
    siteId: "gemma", modelId: "ui-gemma-1", profileId: PROFILE2,
    connected: true, preflight: { ok: true }
  }
  // No explicit owner decision: no failover, no child checkpoint.
  const plain = await fixture()
  for (const decision of [null, { action: "switch" },
    { action: "switch", explicit: false }, { action: "failover", explicit: true }]) {
    await expect(applyOwnerChoice({
      store: plain.store, checkpoint: plain.checkpoint, decision,
      target, handoffSummary: "summary", clock: plain.clock
    })).rejects.toThrow("BROWSER_SWITCH_NOT_EXPLICIT")
  }
  expect(await plain.store.list("gemma")).toEqual([])
  // Target under a 429 stop is not ready; nothing is created.
  await expect(applyOwnerChoice({
    store: plain.store, checkpoint: plain.checkpoint,
    decision: { action: "switch", explicit: true },
    target: { ...target, preflight: { ok: false, code: "BROWSER_RATE_LIMITED" } },
    handoffSummary: "summary", clock: plain.clock
  })).rejects.toThrow("BROWSER_SWITCH_TARGET_NOT_READY")
  expect(await plain.store.list("gemma")).toEqual([])

  // Uncertain dispatch: even an explicit switch must reconcile
  // first, so the turn cannot be replayed on the target site.
  const uncertainFixture = await fixture()
  await uncertainFixture.store.transition(
    "arena", uncertainFixture.checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await uncertainFixture.store.transition(
    "arena", uncertainFixture.checkpoint.checkpointId, "dispatched-uncertain", {
      stall: {
        kind: "challenge", atPhase: "after-dispatch-uncertain",
        dispatchState: "uncertain", since: uncertainFixture.clock(), deadline: null
      }
    })
  await expect(applyOwnerChoice({
    store: uncertainFixture.store, checkpoint: uncertain,
    decision: { action: "switch", explicit: true },
    target, handoffSummary: "summary", clock: uncertainFixture.clock
  })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect(await uncertainFixture.store.list("gemma")).toEqual([])
  expect((await uncertainFixture.store.load(
    "arena", uncertainFixture.checkpoint.checkpointId)).phase)
    .toBe("dispatched-uncertain")

  // In-flight dispatch-pending is likewise never carried over.
  const inflight = await fixture()
  const pending = await inflight.store.transition(
    "arena", inflight.checkpoint.checkpointId, "dispatch-pending")
  await expect(applyOwnerChoice({
    store: inflight.store, checkpoint: pending,
    decision: { action: "switch", explicit: true },
    target, handoffSummary: "summary", clock: inflight.clock
  })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect(await inflight.store.list("gemma")).toEqual([])
})

test("explicit wait returns the stored checkpoint; explicit switch hands off exact state, summary hash-only", async () => {
  const { root, store, checkpoint, clock, sleep } = await fixture()
  const error = await pauseForChallenge({
    store, checkpoint, page: fakePage(),
    probeChallenge: async () => true,
    waitMs: 500, pollMs: 250, dispatchState: "not-dispatched", clock, sleep
  }).catch((caught) => caught)
  expect(error.challengeWaiting).toBe(true)
  // Caller still holds the stale pre-pause copy; wait must report
  // the durable paused state, not the stale one.
  const waiting = await applyOwnerChoice({
    store, checkpoint, decision: { action: "wait", explicit: true }, clock
  })
  expect(waiting.action).toBe("wait")
  expect(waiting.checkpoint.phase).toBe("paused-challenge")
  expect(waiting.checkpoint.pendingToolCall).toEqual(checkpoint.pendingToolCall)

  const summary = "Task: fix parser. edit_file call-1 outstanding; Arena challenge paused the turn."
  const switched = await applyOwnerChoice({
    store, checkpoint: waiting.checkpoint,
    decision: { action: "switch", explicit: true }, clock,
    target: {
      siteId: "gemma", modelId: "ui-gemma-1", profileId: PROFILE2,
      connected: true, preflight: { ok: true }
    },
    handoffSummary: summary
  })
  expect(switched.action).toBe("switch")
  expect(switched.parentCheckpoint.phase).toBe("switched")
  expect(switched.parentCheckpoint.switchInfo).toMatchObject({
    toSiteId: "gemma", toModelId: "ui-gemma-1",
    handoffHash: digest(summary)
  })
  expect(switched.checkpoint.siteId).toBe("gemma")
  expect(switched.checkpoint.parentCheckpointId).toBe(checkpoint.checkpointId)
  expect(switched.checkpoint.pendingToolCall).toEqual(checkpoint.pendingToolCall)
  expect(switched.handoff).toMatchObject({
    summary, fromSiteId: "arena", toSiteId: "gemma",
    requiresToolResultFirst: true
  })
  for (const site of ["arena", "gemma"]) {
    for (const name of await readdir(join(root, "checkpoints", site))) {
      const raw = await readFile(join(root, "checkpoints", site, name), "utf8")
      expect(raw).not.toContain("fix parser. edit_file")
    }
  }
})

test("pauseForChallenge: NaN wait/poll and wedged probe/notify/bringToFront terminate resumable", async () => {
  const wedged = () => new Promise(() => {})
  const cases = [
    { probeChallenge: async () => true, waitMs: NaN, pollMs: NaN, sleep: async () => {} },
    { probeChallenge: wedged, waitMs: 300, pollMs: 250 },
    { probeChallenge: async () => true, notify: wedged, waitMs: 300, pollMs: 250 },
    { probeChallenge: async () => true, waitMs: 300, pollMs: 250,
      page: { isClosed: () => false, bringToFront: wedged } },
    { probeChallenge: async () => true, waitMs: Infinity, pollMs: Infinity, sleep: async () => {} }
  ]
  for (const options of cases) {
    const { store, checkpoint } = await fixture()
    const error = await pauseForChallenge({ store, checkpoint, ...options })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
    expect(error.resumable).toBe(true)
    expect(error.checkpointId).toBe(checkpoint.checkpointId)
    const stored = await store.load("arena", checkpoint.checkpointId, { allowExpired: true })
    expect(stored.phase).toBe("paused-challenge")
    expect(Number.isFinite(stored.stall.deadline)).toBe(true)
  }
})
