// Bug-hunt cycle 14, fixer lane A regressions:
// - G1: a dispatch-pending checkpoint (stamped before submit, so
//   the submit may or may not have happened) was read as
//   not-dispatched by stall pauses; clearance then resumed to a
//   dispatchable phase and the turn could be sent twice. Pauses
//   must preserve pending/uncertain exactly, never launder it.
// - G2: sanitizedRefusalState coerced unknown dispatchAttempted
//   to false; a host reading false as "never sent" could resend a
//   refused turn. Unknown stays absent.
// Stub stores only, no website traffic.
import { test, expect } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore, requiresReconciliation }
  from "../../src/browser/checkpoint.mjs"
import { pauseForChallenge, pauseForRelogin, resumeAfterRelogin }
  from "../../src/browser/stall.mjs"
import { sanitizedRefusalState, sanitizedDispatchState }
  from "../../src/browser/provider.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bh14a-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const history = messageKeys([
    { role: "user", content: "refactor the parser" },
    { role: "assistant", content: "tool call" }
  ])
  const checkpoint = await store.create({
    siteId: "duckai", profileId: PROFILE, conversationKey: "session-1",
    agent: "coding-agent", modelId: "ui-abc123",
    phase: "awaiting-tool-result", messageKeys: history,
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" }
  })
  return { store, checkpoint, history,
    clock: () => now, sleep: async (ms) => { now += ms } }
}
const clears = () => {
  let probes = 0
  return async () => ++probes <= 1
}

test("G1: dispatch-pending + caller not-dispatched pauses uncertain, clearance reconciles, never resends", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const pending = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatch-pending")
  const notifications = []
  const result = await pauseForChallenge({
    store, checkpoint: pending, probeChallenge: clears(),
    notify: async (payload) => notifications.push(payload),
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched",
    clock, sleep
  })
  // The pending stamp wins over the caller claim, exactly.
  expect(notifications[0].dispatchState).toBe("uncertain")
  expect(notifications[0].atPhase).toBe("after-dispatch-uncertain")
  expect(result.resumePhase).toBe("dispatched-uncertain")
  expect(result.checkpoint.phase).toBe("dispatched-uncertain")
  expect(result.checkpoint.stall?.dispatchState).toBe("uncertain")
  expect(requiresReconciliation(result.checkpoint)).toBe(true)
  const loaded = await store.load("duckai", checkpoint.checkpointId)
  expect(loaded.phase).toBe("dispatched-uncertain")
  expect(loaded.stall?.dispatchState).toBe("uncertain")
})

test("G1: dispatch-pending pause expiry error carries uncertain state and do-not-resend, no false boolean", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const pending = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatch-pending")
  const error = await pauseForChallenge({
    store, checkpoint: pending, probeChallenge: async () => true,
    waitMs: 1_000, pollMs: 250, dispatchState: "not-dispatched",
    clock, sleep
  }).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  expect(error.dispatchState).toBe("uncertain")
  expect(error.dispatchAttempted).toBeUndefined()
  expect(error.nextStep).toContain("do-not-resend")
  const paused = await store.load("duckai", checkpoint.checkpointId)
  expect(paused.phase).toBe("paused-challenge")
  expect(paused.stall?.dispatchState).toBe("uncertain")
})

test("G1: proven dispatched refines dispatch-pending and stays reconciliation-gated", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const pending = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatch-pending")
  const result = await pauseForChallenge({
    store, checkpoint: pending, probeChallenge: clears(),
    waitMs: 60_000, pollMs: 250, dispatchState: "dispatched",
    clock, sleep
  })
  expect(result.resumePhase).toBe("awaiting-tool-result")
  expect(result.checkpoint.stall?.dispatchState).toBe("dispatched")
  expect(requiresReconciliation(result.checkpoint)).toBe(true)
})

test("G1: dispatch-pending re-login pause preserves uncertain; resume refuses until reconciliation", async () => {
  const { store, checkpoint, history, clock } = await fixture()
  const pending = await store.transition(
    "duckai", checkpoint.checkpointId, "dispatch-pending")
  const plan = await pauseForRelogin({ store, checkpoint: pending, clock })
  expect(plan.checkpoint.phase).toBe("paused-login")
  expect(plan.checkpoint.stall?.dispatchState).toBe("uncertain")
  expect(plan.checkpoint.stall?.atPhase).toBe("after-dispatch-uncertain")
  expect(plan.message).toContain("never resent")
  const error = await resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE,
    preflight: { ok: true }, messageKeys: history, clock
  }).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  expect(error.dispatchState).toBe("uncertain")
  expect(error.dispatchAttempted).toBeUndefined()
  expect((await store.load("duckai", checkpoint.checkpointId)).phase)
    .toBe("paused-login")
})

test("G1: paused phase with no stall record is uncertain, not not-dispatched", async () => {
  const { store, checkpoint, clock, sleep } = await fixture()
  const paused = await store.transition(
    "duckai", checkpoint.checkpointId, "paused-challenge")
  expect(paused.stall).toBeNull()
  const result = await pauseForChallenge({
    store, checkpoint: paused, probeChallenge: clears(),
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched",
    clock, sleep
  })
  expect(result.resumePhase).toBe("dispatched-uncertain")
  expect(result.checkpoint.stall?.dispatchState).toBe("uncertain")
})

test("G2: refusal unknown dispatch stays absent, proven booleans cross exactly", () => {
  const unknown = Object.assign(new Error("BROWSER_SITE_ERROR: refused"),
    { httpStatus: 418, diagnosis: "site-http-refusal" })
  const state = sanitizedRefusalState(unknown)
  expect(state).toEqual({ httpStatus: 418,
    diagnosis: "site-http-refusal", automaticRetry: false })
  expect("dispatchAttempted" in state).toBe(false)
  // Malformed dispatch claims are unknown too, never false/true.
  for (const bogus of ["yes", 1, null, {}]) {
    const forged = Object.assign(new Error("BROWSER_SITE_ERROR"),
      { httpStatus: 429, dispatchAttempted: bogus })
    expect("dispatchAttempted" in sanitizedRefusalState(forged)).toBe(false)
  }
  const proven = Object.assign(new Error("BROWSER_SITE_ERROR"),
    { httpStatus: 418, dispatchAttempted: true })
  expect(sanitizedRefusalState(proven).dispatchAttempted).toBe(true)
  const provenFalse = Object.assign(new Error("BROWSER_SITE_ERROR"),
    { quotaGate: "limit", dispatchAttempted: false })
  expect(sanitizedRefusalState(provenFalse).dispatchAttempted).toBe(false)
  // The general dispatch forwarder already agreed; keep them aligned.
  expect(sanitizedDispatchState(unknown)).toBeNull()
})
