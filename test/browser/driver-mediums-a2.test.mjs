// Driver-mediums A2 regressions: DeepSeek challenge credit and
// onChallenge balance, human-clearance probe bounds, stall reseed
// parent retirement and zero-budget boundedCall, terminal 3xx
// navigation, NaN bounds, already-aborted delay, and turn-deadline
// expiry timer cancellation. Synthetic surfaces only; no website
// traffic and no live DeepSeek claim.
import { test, expect } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  sendDeepSeekChat, selectDeepSeekMode, deepSeekObservationBounds,
  DEEPSEEK_MODES
} from "../../src/browser/deepseek-driver.mjs"
import {
  waitForHumanClearance, probeClearanceState
} from "../../src/browser/human-clearance.mjs"
import {
  navigateSite, recordedNavigationFailure
} from "../../src/browser/navigation.mjs"
import {
  pauseForChallenge, pauseForRelogin, resumeAfterRelogin
} from "../../src/browser/stall.mjs"
import { createHostTurnDeadline } from "../../src/browser/turn-deadline.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const BLUE = { color: "rgb(37, 99, 235)",
  backgroundColor: "rgba(37, 99, 235, 0.12)",
  borderColor: "rgb(37, 99, 235)" }
const NEUTRAL = { color: "rgb(55, 65, 81)",
  backgroundColor: "rgba(0, 0, 0, 0)",
  borderColor: "rgb(209, 213, 219)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }

// postSubmit(scanIndex, elapsedMs) -> partial scan overrides once the
// send click has landed. Before dispatch the surface is the reviewed
// Search-on / DeepThink-off shape with an exact draft after fill.
function deepSeekPage(postSubmit) {
  const state = { dispatched: false, dispatchedAt: 0, scans: 0,
    postScans: 0, composerValue: "", clicks: 0 }
  const scan = () => {
    state.scans++
    let over = {}
    if (state.dispatched) {
      state.postScans++
      over = postSubmit(state.postScans,
        Date.now() - state.dispatchedAt) ?? {}
    }
    const answers = over.answers ?? []
    return {
      pathname: "/", composerCount: 1, composerRect: RECT,
      composerValue: over.composerValue
        ?? (state.dispatched ? "" : state.composerValue),
      composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT },
      search: { count: 1, style: BLUE, rect: RECT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      newChatCount: 1, newChatRect: RECT,
      readAloudCount: answers.length, usageCostCount: answers.length,
      answers, answerShapeAmbiguous: false,
      busy: over.busy ?? false, animatedCount: 0,
      errorKind: over.errorKind ?? null,
      challenge: over.challenge ?? false,
      termsOverlay: false, loginWall: over.loginWall ?? false,
      freshHeading: false
    }
  }
  const page = {
    evaluate: async () => scan(),
    mouse: { click: async () => {
      state.clicks++
      state.dispatched = true
      state.dispatchedAt = Date.now()
      state.composerValue = ""
    } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => { state.composerValue = text },
        inputValue: async () => state.composerValue
      }
      return locator
    }
  }
  return { page, state }
}
const sendOptions = (extra = {}) => ({
  prompt: "hello", expectedAnswers: 0, captchaPause: true, ...extra
})

test("DeepSeek post-submit challenge draws captchaWaitMs credit past timeoutMs", async () => {
  // Challenge (3s) outlives timeoutMs (2s): only captcha credit
  // keeps observation alive. The 1s stability + confirm windows
  // after clearance must fit the remaining active budget with
  // margin, or load alone turns this into a timeout.
  const { page, state } = deepSeekPage((_index, elapsed) =>
    elapsed < 3_000 ? { challenge: true, busy: true }
      : { answers: ["OK"] })
  const events = []
  const started = Date.now()
  const text = await sendDeepSeekChat(page, siteById("deepseek"),
    sendOptions({ timeoutMs: 2_000, captchaWaitMs: 5_000,
      onChallenge: (active) => events.push(active) }))
  expect(text).toBe("OK")
  expect(state.clicks).toBe(1)
  expect(events).toEqual([true, false])
  expect(Date.now() - started).toBeLessThan(6_000)
}, 15_000)

test("DeepSeek challenge credit is one capped pool across flaps", async () => {
  const { page } = deepSeekPage((_index, elapsed) =>
    elapsed < 500 || elapsed >= 700
      ? { challenge: true, busy: true } : { busy: true })
  const events = []
  const started = Date.now()
  const error = await sendDeepSeekChat(page, siteById("deepseek"),
    sendOptions({ timeoutMs: 400, captchaWaitMs: 600,
      onChallenge: (active) => events.push(active) }))
    .then(() => null, (caught) => caught)
  expect(error.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(error.dispatched).toBe(true)
  // timeout 400 + one 600 credit pool; a fresh window per flap would
  // run well past this bound.
  expect(Date.now() - started).toBeLessThan(1_700)
  expect(events).toEqual([true, false, true])
}, 15_000)

test("DeepSeek onChallenge(false) is not leaked when clearance races the bound", async () => {
  // First post-submit scan sees the challenge with no credit left;
  // by the exit re-probe the human has cleared it, so the pause
  // notification must balance instead of leaking true forever.
  // The host deadline is passed separately, mirroring the runtime:
  // since 73e43caa (H46-8) a direct caller without one gets a
  // pre-click deadline synthesized from timeoutMs, so timeoutMs: 10
  // alone makes synthetic prep duration race the verdict and the
  // turn can expire as BROWSER_HOST_TURN_TIMEOUT before dispatch,
  // with no challenge ever observed to name. That expiry is the
  // intentional total-budget verdict (prep burns the same budget,
  // the click never dispatches after it); this test's subject is
  // the post-submit observation bound, so only that bound is 10ms.
  const { page, state } = deepSeekPage((index) =>
    index === 1 ? { challenge: true, busy: true } : { busy: true })
  const events = []
  const error = await sendDeepSeekChat(page, siteById("deepseek"),
    sendOptions({ timeoutMs: 10, captchaWaitMs: 0,
      deadline: createHostTurnDeadline(
        { timeoutMs: 5_000, captchaWaitMs: 0 }),
      onChallenge: (active) => events.push(active) }))
    .then(() => null, (caught) => caught)
  expect(error.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(error.dispatched).toBe(true)
  expect(state.clicks).toBe(1)
  expect(events).toEqual([true, false])
}, 15_000)

test("DeepSeek still-challenged exit keeps the gate (no false clearance)", async () => {
  const { page } = deepSeekPage(() => ({ challenge: true, busy: true }))
  const events = []
  const error = await sendDeepSeekChat(page, siteById("deepseek"),
    sendOptions({ timeoutMs: 200, captchaWaitMs: 200,
      onChallenge: (active) => events.push(active) }))
    .then(() => null, (caught) => caught)
  expect(error.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(events).toEqual([true])
}, 15_000)

test("DeepSeek observation bounds sanitize NaN and cap every window", () => {
  expect(deepSeekObservationBounds({
    timeoutMs: NaN, captchaWaitMs: NaN, abortObserveMs: NaN
  })).toEqual({ timeoutMs: 120_000, captchaWaitMs: 300_000,
    abortObserveMs: 15_000 })
  expect(deepSeekObservationBounds({
    timeoutMs: Infinity, captchaWaitMs: Infinity,
    abortObserveMs: -5
  })).toEqual({ timeoutMs: 120_000, captchaWaitMs: 300_000,
    abortObserveMs: 0 })
  expect(deepSeekObservationBounds({
    timeoutMs: 10_000_000, captchaWaitMs: 10_000_000,
    abortObserveMs: 10_000_000
  })).toEqual({ timeoutMs: 600_000, captchaWaitMs: 900_000,
    abortObserveMs: 600_000 })
  expect(deepSeekObservationBounds({
    timeoutMs: 500, captchaWaitMs: 0, abortObserveMs: 0
  })).toEqual({ timeoutMs: 500, captchaWaitMs: 0, abortObserveMs: 0 })
})

test("DeepSeek delay rejects an already-aborted signal instead of resolving", async () => {
  // Abort lands during the toggle click; the settle delay that
  // follows must reject at once, not resolve after its full wait
  // and continue as if nothing was cancelled.
  const controller = new AbortController()
  const { page, state } = deepSeekPage(() => ({}))
  page.mouse.click = async () => {
    state.clicks++
    controller.abort(new Error("host cancelled"))
  }
  const started = Date.now()
  const error = await selectDeepSeekMode(page,
    DEEPSEEK_MODES.find((mode) => mode.search && mode.deepThink),
    { signal: controller.signal }).then(() => null, (caught) => caught)
  expect(error.message).toContain("host cancelled")
  expect(Date.now() - started).toBeLessThan(300)
}, 15_000)

test("human clearance: a hung probe cannot outlive the wait bound", async () => {
  const started = Date.now()
  const result = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 250, pollMs: 20, probeTimeoutMs: 50,
    probe: () => new Promise(() => {})
  })
  expect(result.cleared).toBe(false)
  expect(result.state).toBe("challenge")
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)

test("human clearance: abort during a hung probe returns promptly", async () => {
  const controller = new AbortController()
  const started = Date.now()
  const pending = waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 60_000, pollMs: 20, signal: controller.signal,
    probe: () => new Promise(() => {})
  })
  setTimeout(() => controller.abort(), 50)
  const result = await pending
  expect(result.cleared).toBe(false)
  expect(result.aborted).toBe(true)
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)

test("human clearance probe: hung title is unknown and never evaluates", async () => {
  let evaluates = 0
  const page = { url: () => "https://arena.ai/",
    title: () => new Promise(() => {}),
    evaluate: async () => { evaluates++; return false } }
  const started = Date.now()
  const result = await probeClearanceState(page, siteById("arena"),
    { timeoutMs: 60 })
  expect(result.state).toBe("challenge")
  expect(result.challenge).toBeNull()
  expect(evaluates).toBe(0)
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)

test("human clearance probe: title failure fails closed without evaluating", async () => {
  let evaluates = 0
  const page = { url: () => "https://arena.ai/",
    title: async () => { throw new Error("context destroyed") },
    evaluate: async () => { evaluates++; return false } }
  const result = await probeClearanceState(page, siteById("arena"),
    { timeoutMs: 1_000 })
  expect(result.state).toBe("challenge")
  expect(evaluates).toBe(0)
}, 10_000)

test("human clearance probe: hung observe/login reads stay bounded drift", async () => {
  const page = {
    url: () => "https://arena.ai/",
    title: async () => "Arena",
    // challenge read (selector string) proves no challenge; the
    // observe read (no argument) and login read (label array) hang.
    evaluate: (_fn, arg) => typeof arg === "string"
      ? Promise.resolve(false) : new Promise(() => {})
  }
  const started = Date.now()
  const result = await probeClearanceState(page, siteById("arena"),
    { timeoutMs: 80 })
  expect(result.state).toBe("unknown-drift")
  expect(result.challenge).toBe(false)
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)

const PROFILE = "11111111-2222-4333-8444-555555555555"
const PROFILE2 = "99999999-8888-4777-8666-555555555555"
async function stallFixture() {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-a2-stall-"))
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
    pendingToolCall: { id: "call-1", name: "edit_file",
      argumentsText: "{}" },
    planItems: [{ id: "step-1", status: "in-progress",
      label: "refactor" }],
    workspace: { headHash: "b".repeat(40), branch: "main",
      dirtyCount: 2, guidance: "git-checkpoint-taken" }
  })
  return { store, checkpoint, history, clock: () => now }
}

test("stall reseed retires the parent; a repeat mints no duplicate child", async () => {
  const { store, checkpoint, history, clock } = await stallFixture()
  const plan = await pauseForRelogin({ store, checkpoint, clock })
  const rebound = await resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE2,
    preflight: { ok: true }, messageKeys: history, clock,
    ownerDecision: { action: "rebind-profile", explicit: true }
  })
  expect(rebound.resumeMode).toBe("reseed-from-host-history")
  const parent = await store.load("duckai", checkpoint.checkpointId,
    { allowExpired: true })
  expect(parent.phase).toBe("switched")
  expect(rebound.parentCheckpoint.phase).toBe("switched")
  // Repeating the exact resume against the retired parent fails
  // closed instead of minting a second live child.
  await expect(resumeAfterRelogin({
    store, checkpoint: plan.checkpoint, profileId: PROFILE2,
    preflight: { ok: true }, messageKeys: history, clock,
    ownerDecision: { action: "rebind-profile", explicit: true }
  })).rejects.toThrow("BROWSER_CHECKPOINT_CONFLICT")
  const entries = await store.list("duckai")
  const children = entries.filter(
    (entry) => entry.parentCheckpointId === checkpoint.checkpointId)
  expect(children.length).toBe(1)
  expect(children[0].checkpointId).toBe(rebound.checkpoint.checkpointId)
}, 15_000)

test("stall boundedCall with zero budget invokes no side effect", async () => {
  const { store, checkpoint, clock } = await stallFixture()
  let surfaced = 0, notified = 0, probes = 0
  const page = { isClosed: () => false,
    bringToFront: async () => { surfaced++ } }
  const error = await pauseForChallenge({
    store, checkpoint, page,
    probeChallenge: async () => { probes++; return true },
    notify: async () => { notified++ },
    waitMs: 0, pollMs: 250, dispatchState: "not-dispatched",
    clock, sleep: async () => {}
  }).then(() => null, (caught) => caught)
  expect(error.message).toContain("BROWSER_STALL_PAUSED_RESUMABLE")
  expect(surfaced).toBe(0)
  expect(notified).toBe(0)
  expect(probes).toBe(0)
  const paused = await store.load("duckai", checkpoint.checkpointId)
  expect(paused.phase).toBe("paused-challenge")
}, 15_000)

for (const status of [300, 301, 302, 304, 307, 308]) {
  test(`terminal document ${status} is not a successful navigation`, async () => {
    const page = { goto: async () => ({ status: () => status }) }
    await expect(navigateSite(page, siteById("gemma")))
      .rejects.toThrow("BROWSER_NAVIGATION_FAILED")
    expect(recordedNavigationFailure(page))
      .toBe("BROWSER_NAVIGATION_FAILED")
  })
}

test("an intermediate redirect response does not deny the final document", async () => {
  const listeners = new Map()
  const mainFrame = {}
  const page = {
    mainFrame: () => mainFrame,
    on: (event, fn) => listeners.set(event, fn),
    off: (event, fn) => {
      if (listeners.get(event) === fn) listeners.delete(event)
    },
    goto: () => new Promise((resolve) =>
      setTimeout(() => resolve({ status: () => 200 }), 20))
  }
  const pending = navigateSite(page, siteById("arena"))
  listeners.get("response")({
    status: () => 302, frame: () => mainFrame,
    request: () => ({ isNavigationRequest: () => true })
  })
  expect((await pending).status()).toBe(200)
  expect(recordedNavigationFailure(page)).toBeNull()
})

test("turn-deadline expiryPromise timer can be cancelled and stays silent", async () => {
  let now = 0
  const deadline = createHostTurnDeadline({
    timeoutMs: 60_000, captchaWaitMs: 0, now: () => now })
  const expiry = deadline.expiryPromise("host-turn")
  expect(typeof expiry.cancel).toBe("function")
  expiry.cancel()
  expiry.cancel()
  now += 120_000
  const outcome = await Promise.race([
    expiry.then(() => "resolved", () => "rejected"),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 400))
  ])
  expect(outcome).toBe("pending")
}, 10_000)

test("turn-deadline expiryPromise still rejects at expiry when not cancelled", async () => {
  let now = 0
  const deadline = createHostTurnDeadline({
    timeoutMs: 60_000, captchaWaitMs: 0, now: () => now })
  const expiry = deadline.expiryPromise("host-turn")
  now += 61_000
  await expect(expiry).rejects.toThrow("BROWSER_HOST_TURN_TIMEOUT")
}, 10_000)

test("turn-deadline names a sub-second budget in ms, never floored to 0s", () => {
  const deadline = createHostTurnDeadline({
    timeoutMs: 10, captchaWaitMs: 500 })
  const error = deadline.timeoutError("composer-fill",
    { dispatched: false })
  expect(error.message).toContain("total 10ms active budget")
  expect(error.message).toContain("plus up to 500ms of shared")
  expect(error.message).not.toContain("0s active budget")
  expect(error.notDispatched).toBe(true)
  // Whole-second budgets keep their exact seconds naming.
  const whole = createHostTurnDeadline({
    timeoutMs: 120_000, captchaWaitMs: 300_000 })
  expect(whole.timeoutError("host-turn").message)
    .toContain("total 120s active budget plus up to 300s of shared")
})
