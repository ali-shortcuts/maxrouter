// Bug-hunt cycle 10, fixer lane A regressions:
// - B1: stall transitions are compare-and-swap; a concurrent
//   uncertain-dispatch record is never erased by a stale transition
//   (that erasure allowed a duplicate send).
// - Clock ownership: checkpoint expiry and persisted stall stamps
//   use store.clock, not a caller/default real clock in another
//   time base (arena-stall fixture failure).
// - B4: page-controlled aria-setsize/aria-posinset beyond the
//   reviewed catalogue bound refuse exactly, with no allocation
//   proportional to the reported size.
// Stub stores/pages only, no website traffic.
import { test, expect } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { pauseForChallenge } from "../../src/browser/stall.mjs"
import { collectPickerRows, PICKER_COLLECT_BOUNDS } from "../../src/browser/ui.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
const FAKE_NOW = 1_700_000_000_000

async function fixture({ phase = "awaiting-tool-result" } = {}) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bh10a-"))
  let now = FAKE_NOW
  const store = new CheckpointStore({ root, clock: () => now })
  const checkpoint = await store.create({
    siteId: "arena", profileId: PROFILE, conversationKey: "arena-session-1",
    agent: "coding-agent", modelId: "ui-arena-router-label", phase,
    messageKeys: messageKeys([
      { role: "user", content: "fix the parser" },
      { role: "assistant", content: "tool call" }
    ]),
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" }
  })
  return { root, store, checkpoint, clock: () => now }
}

async function recordUncertain(store, checkpoint) {
  await store.transition("arena", checkpoint.checkpointId, "dispatch-pending")
  return store.transition("arena", checkpoint.checkpointId, "dispatched-uncertain", {
    stall: {
      kind: "challenge", atPhase: "after-dispatch-uncertain",
      dispatchState: "uncertain", since: FAKE_NOW, deadline: null
    },
    lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
  })
}

test("B1: stale CAS transition cannot erase a concurrent uncertain dispatch", async () => {
  const { store, checkpoint } = await fixture()
  const staleSequence = checkpoint.sequence
  const uncertain = await recordUncertain(store, checkpoint)
  // The stale writer decided "paused-challenge, not-dispatched"
  // from the pre-dispatch read. dispatched-uncertain ->
  // paused-challenge is a legal edge, so without CAS this patch
  // would erase the uncertainty and clearance would allow a resend.
  const error = await store.transition(
    "arena", checkpoint.checkpointId, "paused-challenge", {
      stall: {
        kind: "challenge", atPhase: "before-send",
        dispatchState: "not-dispatched", since: FAKE_NOW, deadline: null
      },
      lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
    }, { expectedSequence: staleSequence }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
  expect(error.casConflict).toBe(true)
  expect(error.innerStage).toBe("checkpoint-cas")
  expect(error.nextStep).toContain("never resend")
  const stored = await store.load("arena", checkpoint.checkpointId)
  expect(stored.phase).toBe("dispatched-uncertain")
  expect(stored.stall.dispatchState).toBe("uncertain")
  expect(stored.sequence).toBe(uncertain.sequence)
})

test("B1: two CAS writers on one sequence - exactly one lands", async () => {
  const { store, checkpoint } = await fixture({ phase: "ready" })
  const attempt = (phase) => store.transition(
    "arena", checkpoint.checkpointId, phase, {},
    { expectedSequence: checkpoint.sequence })
  const results = await Promise.allSettled([
    attempt("dispatch-pending"), attempt("paused-challenge")
  ])
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
  const rejected = results.find((result) => result.status === "rejected")
  expect(rejected.reason.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
  const stored = await store.load("arena", checkpoint.checkpointId)
  expect(stored.sequence).toBe(checkpoint.sequence + 1)
})

test("B1: pauseForChallenge racing an uncertain record fails closed, uncertainty intact", async () => {
  const { store, checkpoint, clock } = await fixture()
  let raced = false
  // Delegating wrapper: the first stall write first records the
  // concurrent uncertain dispatch on the real store, then forwards
  // the stale stall transition exactly as pauseForChallenge issued
  // it. CAS must refuse it instead of overwriting the uncertainty.
  const racingStore = {
    clock,
    load: (...args) => store.load(...args),
    update: async (...args) => {
      if (!raced) { raced = true; await recordUncertain(store, checkpoint) }
      return store.update(...args)
    },
    transition: async (...args) => {
      if (!raced) { raced = true; await recordUncertain(store, checkpoint) }
      return store.transition(...args)
    }
  }
  const error = await pauseForChallenge({
    store: racingStore, checkpoint,
    probeChallenge: async () => false,
    waitMs: 60_000, pollMs: 250, dispatchState: "not-dispatched",
    clock, sleep: async () => {}
  }).then(() => null, (caught) => caught)
  expect(raced).toBe(true)
  expect(error?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
  expect(error.casConflict).toBe(true)
  const stored = await store.load("arena", checkpoint.checkpointId)
  expect(stored.phase).toBe("dispatched-uncertain")
  expect(stored.stall.dispatchState).toBe("uncertain")
})

test("clock: store clock owns expiry and stall stamps when caller clock is real time", async () => {
  // No caller clock at all (defaults to real Date.now, years past
  // the fixture store clock): this was the arena-stall failure -
  // BROWSER_CHECKPOINT_EXPIRED instead of a durable pause.
  const first = await fixture()
  const error = await pauseForChallenge({
    store: first.store, checkpoint: first.checkpoint,
    probeChallenge: async () => true, waitMs: 300, pollMs: 250
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  const paused = await first.store.load("arena", first.checkpoint.checkpointId)
  expect(paused.phase).toBe("paused-challenge")
  expect(paused.stall.since).toBe(FAKE_NOW)
  expect(paused.stall.deadline).toBe(FAKE_NOW + 300)

  // An explicit caller clock in another time base likewise cannot
  // expire the checkpoint or restamp its stall record; it only
  // bounds the wait (fake sleep advances it past the deadline).
  const second = await fixture()
  let callerNow = Date.now()
  const error2 = await pauseForChallenge({
    store: second.store, checkpoint: second.checkpoint,
    probeChallenge: async () => true, waitMs: 1_000, pollMs: 250,
    clock: () => callerNow, sleep: async (ms) => { callerNow += ms }
  }).then(() => null, (caught) => caught)
  expect(error2?.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  const paused2 = await second.store.load("arena", second.checkpoint.checkpointId)
  expect(paused2.phase).toBe("paused-challenge")
  expect(paused2.stall.since).toBe(FAKE_NOW)
  expect(paused2.stall.deadline).toBe(FAKE_NOW + 1_000)
})

// Minimal picker page: collectPickerRows only needs the options
// locator's evaluateAll to return rows + probe (readPickerWindow).
function pickerPage({ rows, probe }) {
  const locator = {
    filter: () => locator,
    evaluateAll: async () => ({ rows, probe })
  }
  return { locator: () => locator }
}
const pickerRow = (value, posinset, setsize) => ({
  value, name: `Model ${value}`, badges: [], disabled: false,
  upgrade: false, locked: false, checked: false, posinset, setsize
})
const pickerProbe = (overrides = {}) => ({
  rendered: 2, setSize: null, setSizes: [], hasPosinset: true,
  maxPosinset: 2, posinsets: [1, 2], scrollable: false,
  scrollTop: null, scrollHeight: null, clientHeight: null,
  atBottom: true, canScrollDown: false, clipped: false,
  spacer: false, transformed: false, bottomGap: false,
  windowSignals: [], checkedValues: [], scrolled: false,
  filter: {
    present: false, count: 0, prefilled: false,
    composerInsideMenu: false, filterIsComposer: false,
    chips: { present: false, labels: [], activeLabels: [] }
  },
  ...overrides
})
const SELECTORS = {
  composer: "#composer", send: "#send", modelTrigger: "#trigger",
  modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid"
}

test("B4: aria-setsize 80M refuses exactly at the reviewed bound, fast", async () => {
  const rows = [pickerRow("a", 1, 80_000_000), pickerRow("b", 2, 80_000_000)]
  const page = pickerPage({
    rows,
    probe: pickerProbe({ setSize: 80_000_000, setSizes: [80_000_000] })
  })
  const startedAt = Date.now()
  const error = await collectPickerRows(page, SELECTORS, { settleMs: 1, stabilityMs: 1 })
    .then(() => null, (caught) => caught)
  // The unbounded Array.from({ length: setSize }) scan took ~12.8s
  // (and far more memory) for this input; the bound refuses on the
  // first read.
  expect(Date.now() - startedAt).toBeLessThan(5_000)
  expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
  expect(error.message).toContain(String(PICKER_COLLECT_BOUNDS.maxRows))
  expect(error.innerStage).toBe("picker-discover")
  expect(error.nextStep).toContain("reviewed catalogue bound")
})

test("B4: aria-posinset beyond the bound without setsize refuses the same way", async () => {
  const rows = [pickerRow("a", 80_000_000, null), pickerRow("b", 80_000_001, null)]
  const page = pickerPage({
    rows,
    probe: pickerProbe({ maxPosinset: 80_000_001, posinsets: [80_000_000, 80_000_001] })
  })
  const error = await collectPickerRows(page, SELECTORS, { settleMs: 1, stabilityMs: 1 })
    .then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
  expect(error.innerStage).toBe("picker-discover")
})

test("B4: in-bound setsize/posinset catalogue still collects complete", async () => {
  const rows = [pickerRow("a", 1, 2), pickerRow("b", 2, 2)]
  const page = pickerPage({
    rows,
    probe: pickerProbe({ setSize: 2, setSizes: [2] })
  })
  const collected = await collectPickerRows(page, SELECTORS, { settleMs: 1, stabilityMs: 1 })
  expect(collected.complete).toBe(true)
  expect(collected.setSize).toBe(2)
  expect(collected.rawRows.map((row) => row.value)).toEqual(["a", "b"])
})
