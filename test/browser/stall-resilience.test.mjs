import { test, expect } from "bun:test"
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import {
  classifyStall, pauseForChallenge, reconcileAfterStall,
  pauseForRelogin, resumeAfterRelogin, applyOwnerChoice
} from "../../src/browser/stall.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"

// Lane 7 fixture proof (intercepted/fake browser surface): challenge
// before send / during generation / after uncertain dispatch,
// clearance + exact resume, durable pause across host abort and
// simulated restart, explicit switch handoff, and session expiry
// mid-task. The challenge is only ever observed and surfaced to the
// human; nothing here clicks, solves or bypasses it.

const PROFILE = "11111111-2222-4333-8444-555555555555"
const PROFILE2 = "99999999-8888-4777-8666-555555555555"
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "multiverse-stall-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const history = messageKeys([
    { role: "user", content: "refactor the parser" },
    { role: "assistant", content: "tool call" }
  ])
  const checkpoint = await store.create({
    siteId: "duckai", profileId: PROFILE, conversationKey: "session-1",
    agent: "coding-agent", modelId: "ui-abc123", phase: "awaiting-tool-result",
    messageKeys: history,
    // The history already holds one assistant answer; the
    // checkpoint must record its hash/count exactly, or the
    // H75-2 count-mismatch guard rightly refuses reconcile
    // expectedAnswers=1 against a recorded answerCount of 0.
    answerHashes: [digest("tool call")],
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" },
    planItems: [{ id: "step-1", status: "in-progress", label: "refactor" }],
    workspace: { headHash: "b".repeat(40), branch: "main", dirtyCount: 2, guidance: "git-checkpoint-taken" }
  })
  const clock = () => now
  const sleep = async (ms) => { now += ms }
  return { root, store, checkpoint, history, clock, sleep, advance: (ms) => { now += ms } }
}
const fakePage = () => {
  const state = { surfaced: 0 }
  return { state, isClosed: () => false, bringToFront: async () => { state.surfaced++ } }
}

test("classifyStall names kind, phase and reconciliation need precisely", () => {
  const captcha = new Error("BROWSER_CAPTCHA_REQUIRED: solve it yourself")
  expect(classifyStall(captcha, { dispatchState: "not-dispatched" }))
    .toMatchObject({ kind: "challenge", atPhase: "before-send", requiresReconciliation: false })
  expect(classifyStall(captcha, { dispatchState: "dispatched" }).atPhase).toBe("during-generation")
  expect(classifyStall(captcha, { dispatchState: "uncertain" }))
    .toMatchObject({ atPhase: "after-dispatch-uncertain", requiresReconciliation: true, resumable: true })
  expect(classifyStall(new Error("BROWSER_SESSION_EXPIRED"), { dispatchState: "not-dispatched" }).kind)
    .toBe("login-expired")
})

test("challenge before send: pause, surface, notify once, clearance resumes exact turn", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const page = fakePage()
  const notifications = []
  let probes = 0
  const result = await pauseForChallenge({
    store, checkpoint, page,
    probeChallenge: async () => ++probes <= 3, // challenged, then clears
    notify: async (payload) => notifications.push(payload),
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched", clock, sleep
  })
  expect(result.cleared).toBe(true)
  expect(result.surfaced).toBe(true)
  expect(page.state.surfaced).toBe(1)
  expect(notifications.length).toBe(1)
  expect(notifications[0]).toMatchObject({
    type: "challenge-paused", code: "BROWSER_CAPTCHA_REQUIRED",
    action: "solve-in-browser", checkpointId: checkpoint.checkpointId
  })
  expect(JSON.stringify(notifications[0])).not.toContain("duck.ai/")
  // Exact resume: same checkpoint, pending tool call intact.
  expect(result.checkpoint.phase).toBe("awaiting-tool-result")
  expect(result.checkpoint.pendingToolCall.name).toBe("edit_file")
  expect(result.checkpoint.stall).toBeNull()
  const loaded = await store.load("duckai", checkpoint.checkpointId)
  expect(loaded.sequence).toBe(result.checkpoint.sequence)
})

test("challenge during generation pauses and resumes; one clear read is not clearance", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  const current = await store.load("duckai", checkpoint.checkpointId)
  // clear, challenged again (remount), then two clears: only the
  // final pair may resume.
  const sequence = [false, true, false, false]
  let index = 0
  const result = await pauseForChallenge({
    store, checkpoint: current, page: fakePage(),
    probeChallenge: async () => sequence[Math.min(index++, sequence.length - 1)],
    waitMs: 60_000, pollMs: 250, dispatchState: "dispatched", clock, sleep
  })
  expect(index).toBe(4)
  expect(result.resumePhase).toBe("awaiting-tool-result")
})

test("human window expiry and host abort both fail resumable with the checkpoint durable", async () => {
  const { root, store, checkpoint, clock, sleep } = await fixture()
  const error = await pauseForChallenge({
    store, checkpoint, page: fakePage(),
    probeChallenge: async () => true,
    waitMs: 1_000, pollMs: 250, dispatchState: "not-dispatched", clock, sleep
  }).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  expect(error.resumable).toBe(true)
  expect(error.challengeWaiting).toBe(true)
  expect(error.checkpointId).toBe(checkpoint.checkpointId)
  // Simulated host restart: the paused state is on disk, exact.
  const restarted = new CheckpointStore({ root, clock })
  const paused = await restarted.load("duckai", checkpoint.checkpointId)
  expect(paused.phase).toBe("paused-challenge")
  expect(paused.stall).toMatchObject({ kind: "challenge", dispatchState: "not-dispatched" })
  expect(paused.pendingToolCall.name).toBe("edit_file")

  const controller = new AbortController()
  controller.abort(new DOMException("Aborted", "AbortError"))
  const abortError = await pauseForChallenge({
    store: restarted, checkpoint: paused, page: fakePage(),
    probeChallenge: async () => true,
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched",
    signal: controller.signal, clock, sleep
  }).catch((caught) => caught)
  expect(abortError.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  expect((await restarted.load("duckai", checkpoint.checkpointId)).phase).toBe("paused-challenge")
})

test("uncertain dispatch reconciles from evidence and is never resent", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  await store.transition("duckai", checkpoint.checkpointId, "dispatched-uncertain")
  let current = await store.load("duckai", checkpoint.checkpointId)
  // Challenge after dispatch: pause keeps uncertainty, clearance
  // returns to dispatched-uncertain, not to a resendable phase.
  let probes = 0
  const paused = await pauseForChallenge({
    store, checkpoint: current, page: fakePage(),
    probeChallenge: async () => ++probes <= 1,
    waitMs: 60_000, pollMs: 250, dispatchState: "uncertain", clock, sleep
  })
  expect(paused.resumePhase).toBe("dispatched-uncertain")
  current = paused.checkpoint
  // Landed stable answer completes the turn; text returned, hash kept.
  const landedState = { answers: 2, lastAnswer: "done refactoring", busy: false, challenge: false, errors: 0, composerValue: "" }
  const reconciled = await reconcileAfterStall({
    store, checkpoint: current, inspect: async () => landedState, expectedAnswers: 1, clock, sleep
  })
  expect(reconciled.outcome).toBe("landed")
  expect(reconciled.text).toBe("done refactoring")
  expect(reconciled.checkpoint.phase).toBe("completed")
  expect(reconciled.checkpoint.history.answerHashes).toContain(digest("done refactoring"))
})

test("reconciliation: exact draft proves not-dispatched; ambiguity keeps the refusal", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  await store.transition("duckai", checkpoint.checkpointId, "dispatched-uncertain")
  const current = await store.load("duckai", checkpoint.checkpointId)
  const draft = "tool result: tests pass"
  const ready = await reconcileAfterStall({
    store, checkpoint: current, expectedAnswers: 1, draftHash: digest(draft), clock, sleep,
    inspect: async () => ({ answers: 1, lastAnswer: "tool call", busy: false, challenge: false, errors: 0, composerValue: draft })
  })
  expect(ready.outcome).toBe("not-dispatched")
  expect(ready.checkpoint.phase).toBe("ready")

  const second = await fixture()
  await second.store.transition("duckai", second.checkpoint.checkpointId, "dispatch-pending")
  await second.store.transition("duckai", second.checkpoint.checkpointId, "dispatched-uncertain")
  const uncertain = await second.store.load("duckai", second.checkpoint.checkpointId)
  await expect(reconcileAfterStall({
    store: second.store, checkpoint: uncertain, expectedAnswers: 1, clock: second.clock,
    inspect: async () => ({ answers: 1, lastAnswer: "tool call", busy: false, challenge: false, errors: 0, composerValue: "" })
  })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect((await second.store.load("duckai", second.checkpoint.checkpointId)).phase)
    .toBe("dispatched-uncertain")
  // Site refusal is terminal evidence: fail resumable, not uncertain forever.
  const refused = await reconcileAfterStall({
    store: second.store, checkpoint: uncertain, expectedAnswers: 1, clock: second.clock, sleep: second.sleep,
    inspect: async () => ({ answers: 1, lastAnswer: "tool call", busy: false, challenge: false, errors: 1, composerValue: "" })
  })
  expect(refused.outcome).toBe("site-refused")
  expect(refused.checkpoint.phase).toBe("failed-resumable")
})

test("explicit switch hands off exact state; no decision means no failover", async () => {
  const { root, store, checkpoint, clock, sleep } = await fixture()
  await expect(applyOwnerChoice({ store, checkpoint, decision: null, clock }))
    .rejects.toThrow("BROWSER_SWITCH_NOT_EXPLICIT")
  await expect(applyOwnerChoice({
    store, checkpoint, decision: { action: "switch" }, clock
  })).rejects.toThrow("BROWSER_SWITCH_NOT_EXPLICIT")
  const waiting = await applyOwnerChoice({
    store, checkpoint, decision: { action: "wait", explicit: true }, clock
  })
  expect(waiting.action).toBe("wait")
  await expect(applyOwnerChoice({
    store, checkpoint, decision: { action: "switch", explicit: true }, clock,
    target: { siteId: "gemma", modelId: "ui-xyz", profileId: PROFILE2, connected: false, preflight: { ok: true } },
    handoffSummary: "summary"
  })).rejects.toThrow("BROWSER_SWITCH_TARGET_NOT_READY")

  const summary = "Task: refactor parser. Step 1 in progress; edit_file call-1 outstanding."
  const switched = await applyOwnerChoice({
    store, checkpoint, decision: { action: "switch", explicit: true }, clock,
    target: { siteId: "gemma", modelId: "ui-xyz", profileId: PROFILE2, connected: true, preflight: { ok: true } },
    handoffSummary: summary
  })
  expect(switched.action).toBe("switch")
  expect(switched.parentCheckpoint.phase).toBe("switched")
  expect(switched.parentCheckpoint.switchInfo.toSiteId).toBe("gemma")
  expect(switched.checkpoint.siteId).toBe("gemma")
  expect(switched.checkpoint.parentCheckpointId).toBe(checkpoint.checkpointId)
  expect(switched.checkpoint.pendingToolCall.name).toBe("edit_file")
  expect(switched.checkpoint.plan.items[0].status).toBe("in-progress")
  expect(switched.handoff.requiresToolResultFirst).toBe(true)
  expect(switched.handoff.summary).toBe(summary)
  // Summary text is never persisted; only its hash is.
  for (const site of ["duckai", "gemma"]) {
    for (const name of await readdir(join(root, "checkpoints", site))) {
      const raw = await readFile(join(root, "checkpoints", site, name), "utf8")
      expect(raw).not.toContain("refactor parser")
    }
  }
  expect(sleep).toBeDefined()
})

test("session expiry mid-task: guided re-login preserves and resumes the checkpoint", async () => {
  const { store, checkpoint, history, clock } = await fixture()
  const plan = await pauseForRelogin({ store, checkpoint, kind: "login-expired", clock })
  expect(plan.action).toBe("manual-relogin")
  expect(plan.checkpoint.phase).toBe("paused-login")
  expect(plan.steps).toContain("run-preflight")
  // Preflight must pass before resume; a failed one keeps the pause.
  await expect(resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE,
    preflight: { ok: false, code: "BROWSER_SESSION_EXPIRED" }, messageKeys: history
  })).rejects.toThrow("BROWSER_STALL_PAUSED_RESUMABLE")
  const resumed = await resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE,
    preflight: { ok: true }, messageKeys: history
  })
  expect(resumed.resumeMode).toBe("same-profile")
  expect(resumed.checkpoint.phase).toBe("awaiting-tool-result")
  expect(resumed.checkpoint.pendingToolCall.name).toBe("edit_file")
})

test("re-login into a fresh profile needs explicit rebind and reseeds honestly", async () => {
  const { store, checkpoint, history, clock } = await fixture()
  const plan = await pauseForRelogin({ store, checkpoint, kind: "login-expired", clock })
  await expect(resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE2,
    preflight: { ok: true }, messageKeys: history
  })).rejects.toThrow("BROWSER_CHECKPOINT_PROFILE_MISMATCH")
  const rebound = await resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE2,
    preflight: { ok: true }, messageKeys: history,
    ownerDecision: { action: "rebind-profile", explicit: true }
  })
  expect(rebound.resumeMode).toBe("reseed-from-host-history")
  expect(rebound.parentCheckpointId).toBe(checkpoint.checkpointId)
  expect(rebound.checkpoint.checkpointId).not.toBe(checkpoint.checkpointId)
  expect(rebound.checkpoint.pendingToolCall.name).toBe("edit_file")
  expect(rebound.checkpoint.history.historyHash).toBe(plan.checkpoint.history.historyHash)
})

test("re-login never erases uncertainty; bogus classification fails closed; no switch orphan", async () => {
  const { store, checkpoint, history, clock } = await fixture()
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatched-uncertain", {
      stall: {
        kind: "unknown", atPhase: "after-dispatch-uncertain",
        dispatchState: "uncertain", since: clock(), deadline: null
      }
    })
  const plan = await pauseForRelogin({ store, checkpoint: uncertain, clock })
  expect(plan.checkpoint.phase).toBe("paused-login")
  expect(plan.checkpoint.stall.dispatchState).toBe("uncertain")
  await expect(resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE,
    preflight: { ok: true }, messageKeys: history
  })).rejects.toThrow("BROWSER_STALL_PAUSED_RESUMABLE")
  const after = await store.load("duckai", checkpoint.checkpointId)
  expect(after.phase).toBe("paused-login")
  expect(after.stall.dispatchState).toBe("uncertain")

  const leaked = classifyStall(new Error("SECRET-MARKER-9f3c: boom"))
  expect(leaked.code).toBe("BROWSER_OPERATION_FAILED")
  const bogus = classifyStall(
    new Error("BROWSER_SITE_ERROR"), { dispatchState: "uncertain-typo" })
  expect(bogus).toMatchObject({
    dispatchState: "uncertain", requiresReconciliation: true
  })

  const root = await mkdtemp(join(tmpdir(), "multiverse-switch-orphan-"))
  const switchStore = new CheckpointStore({ root, clock })
  const created = await switchStore.create({
    siteId: "duckai", profileId: PROFILE, modelId: "ui-abc123",
    phase: "ready", messageKeys: history
  })
  const completed = await switchStore.transition(
    "duckai", created.checkpointId, "completed")
  await expect(applyOwnerChoice({
    store: switchStore, checkpoint: completed,
    decision: { action: "switch", explicit: true },
    target: {
      siteId: "gemma", modelId: "ui-xyz", profileId: PROFILE2,
      connected: true, preflight: { ok: true }
    },
    handoffSummary: "summary", clock
  })).rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  expect(await switchStore.list("gemma")).toEqual([])
})

test("uncertainty recorded during the challenge wait is never laundered by clearance", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  let probes = 0
  const result = await pauseForChallenge({
    store, checkpoint, clock, sleep,
    probeChallenge: async () => {
      probes++
      if (probes === 1) {
        // Another writer proves mid-wait that the turn may already
        // have been dispatched; clearance must route to evidence
        // reconciliation, never back to a dispatchable phase.
        await store.transition("duckai", checkpoint.checkpointId,
          "dispatched-uncertain", {
            stall: {
              kind: "challenge", atPhase: "after-dispatch-uncertain",
              dispatchState: "uncertain", since: clock(), deadline: null
            },
            lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
          })
        return true
      }
      return false
    },
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched"
  })
  expect(result.resumePhase).toBe("dispatched-uncertain")
  expect(result.checkpoint.phase).toBe("dispatched-uncertain")
  expect((await store.load("duckai", checkpoint.checkpointId)).phase)
    .toBe("dispatched-uncertain")
})

test("non-finite wait/poll values still pause durably inside a bounded window", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  let probes = 0
  const notifications = []
  const result = await pauseForChallenge({
    store, checkpoint, clock, sleep,
    probeChallenge: async () => ++probes <= 1,
    notify: async (payload) => notifications.push(payload),
    waitMs: Number.NaN, pollMs: Number.NaN, dispatchState: "not-dispatched"
  })
  expect(result.cleared).toBe(true)
  expect(Number.isFinite(notifications[0].deadline)).toBe(true)
  expect(notifications[0].deadline).toBeGreaterThan(clock())
})

test("expired checkpoint does not resume after re-login (hunter High 13)", async () => {
  const { store, checkpoint, history, clock, advance } = await fixture()
  const plan = await pauseForRelogin({
    store, checkpoint, kind: "login-expired", clock })
  // Move past the checkpoint lifetime while paused for re-login.
  advance(checkpoint.expiresAt - clock() + 1)
  await expect(resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE,
    preflight: { ok: true }, messageKeys: history, clock
  })).rejects.toThrow("BROWSER_CHECKPOINT_EXPIRED")
  // Still paused evidence, never transitioned to a dispatchable phase.
  const after = await store.load("duckai", checkpoint.checkpointId,
    { allowExpired: true })
  expect(after.phase).toBe("paused-login")
})
