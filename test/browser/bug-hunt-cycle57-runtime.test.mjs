// Bug hunt cycle 57 runtime regressions (H56-4, H56-1):
// H56-4: stall reconciliation served any stable +1 answer with no
// prompt-echo/thread binding, so a foreign thread switched to in
// the tab could be served as this turn's answer. Landed now
// requires dispatch-bound evidence (verified prior history,
// prompt echo, or user-turn hash) on the production path;
// unbound/conflicting evidence keeps BROWSER_TURN_UNCERTAIN with
// exact innerStage/nextStep, checkpoint untouched, never resend.
// H56-1: the announced Arena Code->Text fallback targetSection was
// ignored by preflight/select/send, dispatching into Code while
// announcing Text. The routed target now decides all three, and a
// non-candidate routed section fails closed exact at preflight.
// Synthetic stub surfaces only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { reconcileAfterStall } from "../../src/browser/stall.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { preflightError } from "../../src/browser/preflight.mjs"

const PROFILE = "11111111-2222-4333-8444-555555555555"
async function fixture(siteId = "duckai", answerHashes = []) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c57-"))
  let now = 1_700_000_000_000
  const store = new CheckpointStore({ root, clock: () => now })
  const checkpoint = await store.create({
    siteId, profileId: PROFILE, conversationKey: "session-1",
    agent: "coding-agent", modelId: "ui-abc123",
    phase: "awaiting-tool-result",
    messageKeys: messageKeys([{ role: "user", content: "fix it" }]),
    // H75-2 (cd8889d7): a landed reconcile refuses when the
    // dispatch-time count sits above the checkpoint's recorded
    // answerCount, so a fixture claiming a prior answer in its
    // entry must record that answer's hash here too.
    answerHashes,
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" },
    planItems: [],
    workspace: { headHash: "b".repeat(40), branch: "main",
      dirtyCount: 0, guidance: "git-checkpoint-taken" }
  })
  await store.transition(siteId, checkpoint.checkpointId, "dispatch-pending")
  const uncertain = await store.transition(
    siteId, checkpoint.checkpointId, "dispatched-uncertain", {
      stall: { kind: "unknown", atPhase: "after-dispatch-uncertain",
        dispatchState: "uncertain", since: now, deadline: null } })
  return { store, checkpoint: uncertain, clock: () => now,
    sleep: async (ms) => { now += ms } }
}
const landedState = (extra = {}) => ({
  answers: 1, lastAnswer: "foreign or mine", busy: false,
  challenge: false, errors: 0, composerValue: "", ...extra })
const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

describe("H56-4 reconcile serve requires dispatch binding", () => {
  test("stable unbound +1 answer is not served, checkpoint stays uncertain", async () => {
    const { store, checkpoint, clock, sleep } = await fixture()
    const error = await rejects(reconcileAfterStall({
      store, checkpoint, expectedAnswers: 0, requireBinding: true,
      clock, sleep, inspect: async () => landedState() }))
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.message).toContain("not bound to the dispatched")
    expect(error.innerStage).toBe("reconcile-unbound-answer")
    expect(error.nextStep).toContain("do-not-resend")
    expect(error.dispatchState).toBe("uncertain")
    expect(error.dispatchAttempted).toBeUndefined()
    expect(error.automaticRetry).toBe(false)
    expect(error.reconcileEvidence.binding).toBe("unbound")
    expect((await store.load("duckai", checkpoint.checkpointId)).phase)
      .toBe("dispatched-uncertain")
  })

  test("zero prompt echo does not bind; exact echo does", async () => {
    const zero = await fixture()
    const error = await rejects(reconcileAfterStall({
      store: zero.store, checkpoint: zero.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      clock: zero.clock, sleep: zero.sleep,
      inspect: async () => landedState(
        { promptEcho: { exact: 0, body: 0 } }) }))
    expect(error.innerStage).toBe("reconcile-unbound-answer")

    const bound = await fixture()
    const reconciled = await reconcileAfterStall({
      store: bound.store, checkpoint: bound.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      clock: bound.clock, sleep: bound.sleep,
      inspect: async () => landedState(
        { promptEcho: { exact: 1, body: 1 } }) })
    expect(reconciled.outcome).toBe("landed")
    expect(reconciled.binding).toBe("prompt-echo")
    expect(reconciled.checkpoint.phase).toBe("completed")
  })

  test("history conflict is never outvoted by an echo", async () => {
    const { store, checkpoint, clock, sleep } = await fixture()
    const error = await rejects(reconcileAfterStall({
      store, checkpoint, expectedAnswers: 0, requireBinding: true,
      clock, sleep,
      inspect: async () => landedState({
        binding: { kind: "conflict" },
        promptEcho: { exact: 1, body: 1 } }) }))
    expect(error.innerStage).toBe("reconcile-unbound-answer")
    expect(error.reconcileEvidence.binding).toBe("conflict")
    expect((await store.load("duckai", checkpoint.checkpointId)).phase)
      .toBe("dispatched-uncertain")
  })

  test("thread-history and user-turn hash bindings serve", async () => {
    const history = await fixture()
    const byHistory = await reconcileAfterStall({
      store: history.store, checkpoint: history.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      clock: history.clock, sleep: history.sleep,
      inspect: async () => landedState(
        { binding: { kind: "thread-history", bound: true } }) })
    expect(byHistory.binding).toBe("thread-history")

    const turn = await fixture()
    const byTurn = await reconcileAfterStall({
      store: turn.store, checkpoint: turn.checkpoint,
      expectedAnswers: 0, requireBinding: true,
      promptHash: digest("fix it"),
      clock: turn.clock, sleep: turn.sleep,
      inspect: async () => landedState(
        { lastUserHash: digest("fix it") }) })
    expect(byTurn.binding).toBe("user-turn")
  })

  test("runtime reconcileCheckpoint enforces binding end to end", async () => {
    const { store, checkpoint } = await fixture()
    const runtime = new BrowserRuntime("duckai")
    try {
      runtime.checkpointStore = store
      runtime.inspectOnPage = async () => landedState()
      const entry = { answersAtDispatch: 0, answerHashes: [] }
      const error = await rejects(runtime.reconcileCheckpoint({
        profile: PROFILE, identity: { model: "ui-abc123" },
        entry, page: {}, checkpoint, prompt: "fix it" }))
      expect(error.innerStage).toBe("reconcile-unbound-answer")
      expect(error.nextStep).toContain("do-not-resend")
      runtime.inspectOnPage = async () => landedState(
        { promptEcho: { exact: 1, body: 0 } })
      const reconciled = await runtime.reconcileCheckpoint({
        profile: PROFILE, identity: { model: "ui-abc123" },
        entry, page: {}, checkpoint, prompt: "fix it" })
      expect(reconciled.outcome).toBe("landed")
    } finally { await runtime.dispose() }
  })

  test("runtime Arena reconcile: wrong section conflicts, routed section binds history", async () => {
    const { store, checkpoint } = await fixture("arena", [digest("prior")])
    const runtime = new BrowserRuntime("arena")
    try {
      runtime.checkpointStore = store
      const entry = { answersAtDispatch: 1,
        answerHashes: [digest("prior")], arenaSection: "text" }
      runtime.arenaCandidateDriver.inspectTurnState = async () => ({
        answers: 2, lastAnswer: "code answer", busy: false,
        challenge: false, errors: 0, composerValue: "",
        promptEcho: { exact: 1, body: 1 }, arenaSection: "code" })
      const error = await rejects(runtime.reconcileCheckpoint({
        profile: PROFILE, identity: { model: "ui-abc123" },
        entry, page: {}, checkpoint, prompt: "fix it" }))
      expect(error.innerStage).toBe("reconcile-unbound-answer")
      expect(error.reconcileEvidence.binding).toBe("conflict")

      const seen = []
      runtime.arenaCandidateDriver.inspectTurnState = async () => ({
        answers: 2, lastAnswer: "text answer", busy: false,
        challenge: false, errors: 0, composerValue: "",
        promptEcho: null, arenaSection: "text" })
      runtime.arenaCandidateDriver.assertContinuation =
        async (page, options) => seen.push(options)
      const reconciled = await runtime.reconcileCheckpoint({
        profile: PROFILE, identity: { model: "ui-abc123" },
        entry, page: {}, checkpoint, prompt: "fix it" })
      expect(reconciled.outcome).toBe("landed")
      expect(reconciled.binding).toBe("thread-history")
      expect(seen[0].sectionId).toBe("text")
    } finally { await runtime.dispose() }
  })
})

describe("H56-1 announced fallback targetSection honoured", () => {
  test("preflight validates the routed section, not the row section", async () => {
    const runtime = new BrowserRuntime("arena",
      { catalogueScope: { mode: "Chat", modality: "Code" } })
    try {
      const seen = []
      runtime.arenaCandidateDriver.bindProfile = () => {}
      runtime.arenaCandidateDriver.snapshot = async () => ({
        challenge: false, loginCount: 0, composer: { value: "" } })
      runtime.arenaCandidateDriver.validate = async (page, options) => {
        seen.push(options.section)
        return { enabled: true, failures: [] }
      }
      const verdict = await runtime.turnPreflight(
        {}, PROFILE, { model: "ui-code-row" }, null,
        { expectedDrafts: [], section: "text" })
      expect(verdict.ok).toBe(true)
      expect(seen).toEqual(["text"])
    } finally { await runtime.dispose() }
  })

  test("non-candidate routed section fails closed exact at preflight", async () => {
    const runtime = new BrowserRuntime("arena")
    try {
      let validated = false
      runtime.arenaCandidateDriver.bindProfile = () => {}
      runtime.arenaCandidateDriver.snapshot = async () => ({
        challenge: false, loginCount: 0, composer: { value: "" } })
      runtime.arenaCandidateDriver.validate = async () => {
        validated = true
        return { enabled: true, failures: [] }
      }
      const verdict = await runtime.turnPreflight(
        {}, PROFILE, { model: "ui-abc123" }, null,
        { expectedDrafts: [], section: "search" })
      expect(verdict.ok).toBe(false)
      expect(verdict.code).toBe("BROWSER_ARENA_WRONG_SECTION")
      expect(verdict.innerStage).toBe("arena-preflight-section")
      expect(verdict.dispatched).toBe(false)
      expect(validated).toBe(false)
      const error = preflightError(verdict)
      expect(error.message).toContain("BROWSER_ARENA_WRONG_SECTION")
      expect(error.innerStage).toBe("arena-preflight-section")
      expect(error.nextStep).toContain("nothing was dispatched")
      expect(error.dispatchAttempted).toBe(false)
    } finally { await runtime.dispose() }
  })

  test("sendTurn dispatch section is the routed target over a Code row", async () => {
    const runtime = new BrowserRuntime("arena")
    try {
      let seen = null
      runtime.arenaCandidateDriver.sendTurn = async (page, options) => {
        seen = options.section
        return "sent"
      }
      await runtime.sendTurn({}, { section: "text",
        expectedModel: { id: "m1",
          identity: { mode: "Chat", modality: "Code" } } })
      expect(seen).toBe("text")
    } finally { await runtime.dispose() }
  })

  test("chatTurn wiring passes targetSection to select and send", async () => {
    // Wiring guard: the two selectExact sites and the sendOptions
    // section must read the routed decision, not the row scope.
    const source = await readFile(
      new URL("../../src/browser/runtime.mjs", import.meta.url), "utf8")
    expect(source.match(
      /selectExact\(page,\s*\n\s*model\.name, arenaRouting\?\.targetSection/g))
      .toHaveLength(2)
    expect(source).toContain(
      "section: arenaRouting.targetSection } : {})")
    expect(source.match(
      /section: arenaRouting\?\.targetSection \?\? null/g))
      .toHaveLength(3)
  })
})
