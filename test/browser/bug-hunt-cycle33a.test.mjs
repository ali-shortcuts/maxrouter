// Bug hunt cycle 33a regression (C32-1): the challenge-flap stall
// persist in runtime only acted on a dispatch-pending checkpoint.
// A challenge seen before submit persisted paused-challenge with
// dispatchState not-dispatched; when the challenge cleared, the
// turn submitted, and the challenge flapped back, the second
// persist saw phase paused-challenge and did nothing, so the
// durable record still claimed not-dispatched. A crash after
// submit then resurrected a resendable turn and duplicated the
// send. The persist (and the submit hook itself) must upgrade a
// not-dispatched paused record to dispatched once submission is
// proven, while a genuinely undispatched pause stays resendable.
// Real checkpoint store on disk; no website traffic.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore, requiresReconciliation }
  from "../../src/browser/checkpoint.mjs"
import { digest } from "../../src/browser/conversations.mjs"

const MODEL = "ui-model-x"
const AGENT = "coding-agent"

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle33a-"))
  const profile = randomUUID()
  const now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = store
  runtime.stallClock = () => now
  const identity = { key: "session-1", agent: AGENT, model: MODEL }
  const seed = (phase = "dispatch-pending") => store.create({
    siteId: "gemma", profileId: profile, conversationKey: "session-1",
    agent: AGENT, modelId: MODEL, phase,
    messageKeys: [digest("presented-history")]
  })
  const persist = (entry, extra = {}) =>
    runtime.queueChallengeStallPersist(profile, identity, entry,
      { captchaWaitMs: 5_000, ...extra })
  const load = (checkpointId) => store.load("gemma", checkpointId)
  const cleanup = async () => {
    await runtime.dispose()
    await rm(root, { recursive: true, force: true })
  }
  return { root, profile, store, runtime, identity, seed, persist, load,
    cleanup }
}

test("C32-1: challenge flap after submit upgrades paused not-dispatched to dispatched", async () => {
  const f = await fixture()
  try {
    const seeded = await f.seed()
    const entry = { submitted: false }
    // Challenge before submit: durable paused not-dispatched.
    await f.persist(entry)
    let current = await f.load(seeded.checkpointId)
    expect(current.phase).toBe("paused-challenge")
    expect(current.stall).toMatchObject({
      kind: "challenge", atPhase: "before-send",
      dispatchState: "not-dispatched" })
    expect(requiresReconciliation(current)).toBe(false)
    const since = current.stall.since
    // Clearance, the one submit, then the challenge flaps back
    // during generation. This is the crash point: the durable
    // record must no longer claim not-dispatched.
    entry.submitted = true
    await f.persist(entry)
    current = await f.load(seeded.checkpointId)
    expect(current.phase).toBe("paused-challenge")
    expect(current.stall).toMatchObject({
      kind: "challenge", atPhase: "during-generation",
      dispatchState: "dispatched", since })
    expect(current.lastErrorCode).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(requiresReconciliation(current)).toBe(true)
  } finally { await f.cleanup() }
})

test("C32-1: submit upgrade alone fixes a pre-send paused record, no flap needed", async () => {
  const f = await fixture()
  try {
    const seeded = await f.seed()
    const entry = { submitted: false }
    await f.persist(entry)
    entry.submitted = true
    // The onSubmit hook queues an upgrade-only persist: crash
    // right after submit, before any further challenge signal,
    // must not resurrect a resendable not-dispatched record.
    await f.persist(entry, { upgradeOnly: true })
    const current = await f.load(seeded.checkpointId)
    expect(current.phase).toBe("paused-challenge")
    expect(current.stall).toMatchObject({
      atPhase: "during-generation", dispatchState: "dispatched" })
    expect(requiresReconciliation(current)).toBe(true)
  } finally { await f.cleanup() }
})

test("C32-1: queued pre-submit persist cannot overwrite the submit upgrade", async () => {
  const f = await fixture()
  try {
    const seeded = await f.seed()
    const entry = { submitted: false }
    // Fire the pre-submit persist without awaiting it, then submit
    // and queue the upgrade: ordering must end dispatched, never
    // back at the stale not-dispatched snapshot.
    const first = f.persist(entry)
    entry.submitted = true
    const second = f.persist(entry, { upgradeOnly: true })
    await Promise.all([first, second])
    const current = await f.load(seeded.checkpointId)
    expect(current.phase).toBe("paused-challenge")
    expect(current.stall.dispatchState).toBe("dispatched")
  } finally { await f.cleanup() }
})

test("C32-1 control: undispatched pause stays resendable; normal submit invents no pause", async () => {
  const f = await fixture()
  try {
    const seeded = await f.seed()
    const entry = { submitted: false }
    await f.persist(entry)
    // A second pre-submit challenge signal changes nothing.
    await f.persist(entry)
    let current = await f.load(seeded.checkpointId)
    expect(current.stall.dispatchState).toBe("not-dispatched")
    expect(requiresReconciliation(current)).toBe(false)
  } finally { await f.cleanup() }

  const g = await fixture()
  try {
    const seeded = await g.seed()
    const entry = { submitted: true }
    // Upgrade-only on a plain dispatch-pending stamp (the normal
    // submit path, no challenge ever seen) is a no-op: it must
    // not invent a paused-challenge record.
    await g.persist(entry, { upgradeOnly: true })
    const current = await g.load(seeded.checkpointId)
    expect(current.phase).toBe("dispatch-pending")
    expect(current.stall).toBeNull()
  } finally { await g.cleanup() }
})

test("C32-1: persist failure names why, where, innerStage and do-not-resend next step", async () => {
  const f = await fixture()
  try {
    await f.seed()
    const events = []
    f.runtime.bugMonitor = (event) => events.push(event)
    f.runtime.lookupCheckpoint = async () => {
      throw new Error("disk full while reading checkpoint")
    }
    const entry = { submitted: true }
    await f.persist(entry)
    expect(f.runtime.lastCheckpointError).toContain("gate-challenge")
    expect(f.runtime.lastCheckpointError).toContain("do not resend")
    expect(f.runtime.lastCheckpointError).toContain("disk full")
    const recorded = JSON.stringify(events)
    expect(recorded).toContain("gate-challenge")
  } finally { await f.cleanup() }
})

test("C32-1 wiring: onChallenge persists and onSubmit queues the upgrade", async () => {
  const source = await readFile(
    new URL("../../src/browser/runtime.mjs", import.meta.url), "utf8")
  expect(source).toContain("queueChallengeStallPersist(profile, identity, entry")
  expect(source).toContain("upgradeOnly: true")
})
