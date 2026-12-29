// Challenge pause/resume edges + stall-resilience fixtures.
// Detect-pause-human-resume only: nothing here solves, bypasses or
// evades a challenge, and an uncertain turn is never resent.
// Synthetic DOM only; no website traffic.
import { test as bunTest, expect } from "bun:test"
// Completion stability windows (burst-pause proof) exceed bun's 5 s default.
// Accept both test(name, fn) and test(name, { timeout }, fn): the
// options form must not be passed to bunTest as the test function
// (that made the whole file fail to register, running zero tests).
const test = (name, fnOrOptions, maybeFn) => typeof fnOrOptions === "function"
  ? bunTest(name, fnOrOptions, maybeFn?.timeout ?? 25_000)
  : bunTest(name, maybeFn, fnOrOptions?.timeout ?? 25_000)
import { sendChat, waitChallengeClear, inspectTurnState, preflightCheck, captchaError, hasVisibleChallenge } from "../../src/browser/ui.mjs"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", error: ".err" }
const site = siteById("gemma")

function mockPage({ challengeUntilMs = 0, challengeAfterSendMs = 0, challengePattern = null, busyMs = 300,
  composerEditable = true, url = "https://gemmaai.online/chat", answer = "OK",
  busyPattern = null, closed = false, challengeThrows = false } = {}) {
  const startedAt = Date.now()
  const state = { composerValue: "", answers: [], sent: 0, submitted: 0, sentAt: 0 }
  const challengeActive = () =>
    challengePattern ? challengePattern(state)
    : challengeUntilMs && Date.now() - startedAt < challengeUntilMs
    || challengeAfterSendMs && state.sentAt && Date.now() - state.sentAt < challengeAfterSendMs
  // One persistent composer element, as in a real page: locator
  // evaluate runs against the same node every time, so the composer
  // identity stamp (H61-6) written by sendChat reads back on the
  // same element instead of a fresh object per evaluate. Evaluate
  // also forwards its argument, like Playwright's locator.evaluate.
  const composerNode = {
    isContentEditable: false, parentElement: null,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () =>
      ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => composerEditable, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => url,
    isClosed: () => closed,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (challengeThrows && typeof arg === "string" && arg.includes("recaptcha"))
        throw new Error("Execution context was destroyed")
      return typeof arg === "string" && arg.includes("recaptcha") ? Boolean(challengeActive())
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 }
    },
    locator: (selector) => {
      if (selector === SELECTORS.assistant) {
        const locator = {
          filter: () => locator, count: async () => state.answers.length,
          nth: (index) => control({ innerText: async () => state.answers[index],
            locator: () => control({ count: async () => 0 }) }),
          evaluateAll: async (fn, arg) => fn(state.answers.map((text) => ({ innerText: text })), arg)
        }
        return locator
      }
      if (selector === SELECTORS.error) return control({ count: async () => 0 })
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn(
        (busyPattern ? busyPattern(state) : state.sentAt && Date.now() - state.sentAt < busyMs)
          ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === SELECTORS.composer) return control({
        fill: async (text) => { state.composerValue = text }
      })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => {
          state.sent++; state.sentAt = Date.now(); state.composerValue = ""
          state.answers.push(answer)
        }
      })
      return control()
    }
  }
  return { page, state }
}

test("challenge errors are phase-tagged and resumable, never a bare timeout", () => {
  const error = captchaError("preflight")
  expect(error.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(error.challengeWaiting).toBe(true)
  expect(error.challengePhase).toBe("preflight")
  expect(error.resumable).toBe(true)
})

test("M3: challenge evaluate failure fails closed as challenge-present, never clear", async () => {
  // Navigation race / destroyed context / detached frame: unknown is
  // not "no challenge", matching the bounded-timeout path.
  const rejecting = { evaluate: async () => { throw new Error("Execution context was destroyed") } }
  expect(await hasVisibleChallenge(rejecting)).toBe(true)
  const syncThrow = { evaluate: () => { throw new Error("Target page closed") } }
  expect(await hasVisibleChallenge(syncThrow)).toBe(true)
  expect(await hasVisibleChallenge(null)).toBe(true)
  // A clear page still reads clear; only failure is conservative.
  expect(await hasVisibleChallenge({ evaluate: async () => false })).toBe(false)
  // The human-clear wait must not report clearance on evaluate failure.
  const events = []
  expect(await waitChallengeClear(rejecting, {
    timeoutMs: 0, onChallenge: (active) => events.push(active)
  })).toBe(false)
  expect(events).toEqual([true])
})

test("M3: challenge evaluate failure blocks preflight and dispatch, nothing sent", async () => {
  const pre = mockPage({ challengeThrows: true })
  const captcha = await preflightCheck(pre.page, site, SELECTORS).then(() => null, (e) => e)
  expect(captcha.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(captcha.challengePhase).toBe("preflight")
  expect(pre.state.sent).toBe(0)
  const { page, state } = mockPage({ challengeThrows: true })
  await expect(sendChat(page, site, SELECTORS, {
    prompt: "hello", onSubmit: () => { state.submitted++ }
  })).rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
  expect(state.sent).toBe(0)
  expect(state.submitted).toBe(0)
})

test("waitChallengeClear auto-detects human clearance and notifies pause then resume", async () => {
  const { page } = mockPage({ challengeUntilMs: 700 })
  const events = []
  const cleared = await waitChallengeClear(page, {
    timeoutMs: 5_000, onChallenge: (active) => events.push(active)
  })
  expect(cleared).toBe(true)
  expect(events).toEqual([true, false])
})

// No explicit done marker: completion now requires the long
// false-final silence window, so the test bound exceeds 5s.
test("challenge during generation pauses, human clears, same turn completes once", { timeout: 20_000 }, async () => {
  const { page, state } = mockPage({ challengeAfterSendMs: 1200, busyMs: 300 })
  const events = []
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 15_000, captchaWaitMs: 10_000,
    onChallenge: (active) => events.push(active),
    onSubmit: () => { state.submitted++ }
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
  expect(events).toEqual([true, false])
})

test("challenge flap cannot extend the deadline indefinitely", { timeout: 15_000 }, async () => {
  // Widget remounts every 400ms for 8s. One shared pause credit +
  // one active budget bound the turn at ~3.5s; each flap must not
  // mint a fresh captchaWaitMs window.
  const { page, state } = mockPage({
    busyMs: 8500,
    challengePattern: (s) => {
      if (!s.sentAt) return false
      const elapsed = Date.now() - s.sentAt
      return elapsed < 8000 && Math.floor(elapsed / 400) % 2 === 0
    }
  })
  const started = Date.now()
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "hello", timeoutMs: 2500, captchaWaitMs: 1000,
    onSubmit: () => { state.submitted++ }
  }).then(() => null, (e) => e)
  // Expiry may land in a flap-off gap: CAPTCHA only while the
  // challenge is still active; a cleared/stale challenge is the
  // dispatched stall diagnostic (cycle 39 H38-5), never CAPTCHA
  // resend guidance. Either precise code is honest, never a
  // completion and never an indefinite extension.
  expect(error.message).toMatch(
    /BROWSER_(CAPTCHA_REQUIRED|HOST_TURN_TIMEOUT|RESPONSE_TIMEOUT)/)
  expect(error.notDispatched).toBeUndefined()
  expect(Date.now() - started).toBeLessThan(6000)
  expect(state.sent).toBe(1)
})

test("preflight names login wall, challenge and busy precisely before dispatch", async () => {
  const login = mockPage({ composerEditable: false })
  await expect(preflightCheck(login.page, site, SELECTORS)).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  const offOrigin = mockPage({ url: "https://accounts.example/signin" })
  const expiry = await preflightCheck(offOrigin.page, site, SELECTORS).then(() => null, (e) => e)
  expect(expiry.message).toContain("BROWSER_LOGIN_REQUIRED")
  expect(expiry.resumable).toBe(true)
  const challenged = mockPage({ challengeUntilMs: 60_000 })
  const captcha = await preflightCheck(challenged.page, site, SELECTORS).then(() => null, (e) => e)
  expect(captcha.message).toContain("BROWSER_CAPTCHA_REQUIRED")
  expect(captcha.challengePhase).toBe("preflight")
  const ok = mockPage()
  const report = await preflightCheck(ok.page, site, SELECTORS)
  expect(report.ok).toBe(true)
  expect(report.checks.composer).toBe(true)
  expect(report.checks.challenge).toBe(false)
})

test("login wall mid-flow: nothing dispatched, precise code", async () => {
  const { page, state } = mockPage({ composerEditable: false })
  await expect(sendChat(page, site, SELECTORS, {
    prompt: "hello", onSubmit: () => { state.submitted++ }
  })).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  expect(state.sent).toBe(0)
  expect(state.submitted).toBe(0)
})

test("closed tab inspects as null state, never as a landed answer", async () => {
  const { page } = mockPage({ closed: true })
  expect(await inspectTurnState(page, SELECTORS)).toBeNull()
})

// No explicit done marker: completion now requires the long
// false-final silence window, so the test bound exceeds 5s.
test("stop detach/reattach race: completion waits for final detach + stability", { timeout: 20_000 }, async () => {
  // Busy 0-300ms, detached 300-700ms (answer already landed), busy
  // again 700-1100ms, then detached for good.
  const { page, state } = mockPage({
    busyPattern: (s) => {
      if (!s.sentAt) return false
      const elapsed = Date.now() - s.sentAt
      return elapsed < 300 || (elapsed >= 700 && elapsed < 1100)
    }
  })
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 15_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

// No explicit done marker: completion now requires the long
// false-final silence window, so the test bound exceeds 5s.
test("slow generation completes without resend", { timeout: 20_000 }, async () => {
  const { page, state } = mockPage({ busyMs: 2500 })
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 15_000 })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
})

test("runtime checkpoint hook fires at tool-call boundary with hashes only", async () => {
  const runtime = new BrowserRuntime("gemma")
  try {
    const checkpoints = []
    runtime.stallHooks = { onCheckpoint: (snapshot) => checkpoints.push(snapshot) }
    const pool = runtime.pool("22222222-4222-4222-8222-222222222222")
    const entry = await pool.create({ isClosed: () => false },
      { key: "ckpt", agent: "", model: "ui-x", keys: ["k1"] })
    runtime.emitCheckpoint("tool-call-boundary", entry, { awaitingToolCallId: "call_1", awaitingToolCallName: "read_file" })
    expect(checkpoints).toHaveLength(1)
    expect(checkpoints[0].event).toBe("tool-call-boundary")
    expect(checkpoints[0].site).toBe("gemma")
    expect(checkpoints[0].conversationId).toBe(entry.id)
    expect(checkpoints[0].awaitingToolCallId).toBe("call_1")
    expect(JSON.stringify(checkpoints[0])).not.toContain("answer text")
    // A throwing hook never breaks the turn; the failure is recorded.
    runtime.stallHooks = { onCheckpoint: () => { throw new Error("disk full") } }
    runtime.emitCheckpoint("tool-call-boundary", entry, {})
    expect(runtime.lastCheckpointError).toContain("disk full")
  } finally { await runtime.dispose() }
})

test("explicit site-switch handoff: one applyOwnerChoice path, never silent, uncertain never carried", async () => {
  const { CheckpointStore } = await import("../../src/browser/checkpoint.mjs")
  const { mkdtemp } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const runtime = new BrowserRuntime("gemma")
  try {
    runtime.checkpointStore = new CheckpointStore({
      root: await mkdtemp(join(tmpdir(), "multiverse-switch-"))
    })
    const profile = "22222222-4222-4222-8222-222222222222"
    const checkpoint = await runtime.checkpointStore.create({
      siteId: "gemma", profileId: profile, conversationKey: "conv-x",
      agent: "agent-x", modelId: "ui-x", phase: "ready", messageKeys: []
    })
    await expect(runtime.siteSwitchHandoff({ toSiteId: "duckai", checkpoint }))
      .rejects.toThrow("BROWSER_SWITCH_NOT_EXPLICIT")
    await expect(runtime.siteSwitchHandoff({
      toSiteId: "duckai", toModelId: "ui-y", userConfirmed: true,
      checkpoint: { ...checkpoint, phase: "dispatched-uncertain" },
      targetProfileId: profile, targetConnected: true,
      targetPreflight: { ok: true }, handoffSummary: "summary"
    })).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
    await expect(runtime.siteSwitchHandoff({
      toSiteId: "gemma", toModelId: "ui-x", checkpoint, userConfirmed: true,
      targetProfileId: profile, targetConnected: true,
      targetPreflight: { ok: true }, handoffSummary: "summary"
    })).rejects.toThrow("BROWSER_SWITCH_SAME_TARGET")
    const switched = await runtime.siteSwitchHandoff({
      toSiteId: "duckai", toModelId: "ui-y", checkpoint, userConfirmed: true,
      targetProfileId: profile, targetConnected: true,
      targetPreflight: { ok: true }, handoffSummary: "summary"
    })
    expect(switched.action).toBe("switch")
    expect(switched.parentCheckpoint.phase).toBe("switched")
    expect(switched.checkpoint.siteId).toBe("duckai")
    expect(switched.handoff.fromSiteId).toBe("gemma")
    expect(switched.handoff.toSiteId).toBe("duckai")
  } finally { await runtime.dispose() }
})

test("two agents on the same site keep isolated entries and hashes", async () => {
  const runtime = new BrowserRuntime("gemma")
  try {
    const pool = runtime.pool("33333333-4333-4333-8333-333333333333")
    const agentA = "a".repeat(64), agentB = "b".repeat(64)
    const entryA = await pool.create({ isClosed: () => false }, { key: "k", agent: agentA, model: "ui-x", keys: ["k1"] })
    const entryB = await pool.create({ isClosed: () => false }, { key: "k", agent: agentB, model: "ui-x", keys: ["k1"] })
    expect(entryA.id).not.toBe(entryB.id)
    pool.complete(entryA, ["k1"], "answer for A")
    expect(entryA.answerHashes).toHaveLength(1)
    expect(entryB.answerHashes).toHaveLength(0)
    expect(entryB.answers).toBe(0)
  } finally { await runtime.dispose() }
})

// No explicit done marker: completion now requires the long
// false-final silence window, so the test bound exceeds 5s.
test("re-render during read resets stability; final text wins, one send", { timeout: 20_000 }, async () => {
  const { page, state } = mockPage({ busyMs: 200 })
  const base = page.locator
  page.locator = (selector) => {
    if (selector !== SELECTORS.assistant) return base(selector)
    const locator = {
      filter: () => locator, count: async () => state.answers.length,
      nth: () => ({
        innerText: async () => state.sentAt && Date.now() - state.sentAt < 900 ? "partial" : "final answer",
        locator: () => ({ filter: () => ({ count: async () => 0 }) })
      }),
      evaluateAll: async (fn, arg) => fn([{
        innerText: state.sentAt && Date.now() - state.sentAt < 900 ? "partial" : "final answer"
      }], arg)
    }
    return locator
  }
  const text = await sendChat(page, site, SELECTORS, { prompt: "hello", timeoutMs: 15_000 })
  expect(text).toBe("final answer")
  expect(state.sent).toBe(1)
})

test("model drift mid-session refuses selection instead of substituting", async () => {
  const { selectModel } = await import("../../src/browser/ui.mjs")
  const selectors = selectorMap(siteById("gemma"))
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, first: () => ({ waitFor: async () => {} }),
      count: async () => 1, isEnabled: async () => true, click: async () => {},
      getAttribute: async () => null, innerText: async () => "Other Model",
      evaluate: async () => true, ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    keyboard: { press: async () => {} },
    locator: (selector) => selector === selectors.modelOptions
      ? control({ count: async () => 1, nth: () => control({ innerText: async () => "Other Model" }),
          and: () => ({ count: async () => 0 }) })
      : control({ getAttribute: async (name) => name === "aria-expanded" ? "true" : null })
  }
  await expect(selectModel(page, selectors, { value: "Vanished Model", name: "Vanished Model" }))
    .rejects.toThrow("BROWSER_MODEL_UNAVAILABLE")
})
