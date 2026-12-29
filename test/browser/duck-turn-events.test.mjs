// Bug monitor (OMNIX-style recorder) for website turns: structured
// JSON events per step — site, step, model identity (ui2/ui3 hash
// only), timing, error class, page-state fingerprint/counts, outcome.
// Absolutely no credentials, cookies, personal data, prompt or answer
// content: the sanitizer is a whitelist and these tests prove hostile
// extra fields never reach the log.
import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  sanitizeTurnEvent, createTurnEventRecorder, TURN_EVENT_STEPS,
  appendBugEvent, bugMonitorPaths
} from "../../src/browser/bug-monitor.mjs"
import { sendChat } from "../../src/browser/ui.mjs"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"

const MODEL_ID = "ui2-fb7851cfcc04b6ed3625d7cd396a3671"

test("bug monitor: sanitizer whitelists fields and drops secrets/content", () => {
  const event = sanitizeTurnEvent({
    v: 1, at: "2026-12-20T11:16:43.000Z", site: "duckai", step: "stall-timeout",
    seq: 7, turn: "123e4567-e89b-12d3-a456-426614174000", elapsedMs: 120_412,
    modelId: MODEL_ID, outcome: "uncertain", errorClass: "BROWSER_RESPONSE_TIMEOUT",
    stallShape: "busy-no-answer", timeoutMs: 120_000, dispatchCount: 1,
    busy: true, sawBusy: true, composerCleared: true,
    counts: { ans: 0, busy: 1, err: 0, expected: 0, prompt: "SECRET" },
    buttons: ["Submit", "Tools", "Reasoning mode", "evil;rm -rf", "x".repeat(80)],
    fingerprint: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    // Hostile / accidental extras: none may survive.
    prompt: "SECRET-PROMPT", answer: "SECRET-ANSWER", cookie: "SECRET-COOKIE",
    authorization: "Bearer SECRET", url: "https://duck.ai/chat/SECRET",
    profile: "SECRET-PROFILE", modelName: "GPT-6 Luna", email: "a@example.com"
  })
  expect(event.site).toBe("duckai")
  expect(event.stage).toBe("stall-timeout")
  expect(event.model.id).toBe(MODEL_ID)
  expect(event.counts).toEqual({ ans: 0, busyCount: 1, err: 0, expected: 0, dispatchCount: 1 })
  expect(event.detail.buttons).toEqual(["Submit", "Tools", "Reasoning mode"])
  const text = JSON.stringify(event)
  for (const secret of ["SECRET", "GPT-6 Luna", "example.com", "duck.ai/chat"])
    expect(text).not.toContain(secret)
})

test("bug monitor: sanitizer rejects unknown steps/sites and non-hash model ids", () => {
  expect(sanitizeTurnEvent({ site: "duckai", step: "made-up-step" })).toBeNull()
  expect(sanitizeTurnEvent({ site: "../escape", step: "dispatch" })).toBeNull()
  expect(sanitizeTurnEvent({ site: "duckai", step: "dispatch", modelId: "GPT-6 Luna" })?.model.id)
    .toBeNull()
  expect(sanitizeTurnEvent(null)).toBeNull()
  expect(TURN_EVENT_STEPS).toContain("dispatch")
  expect(TURN_EVENT_STEPS).toContain("stall-timeout")
  expect(TURN_EVENT_STEPS).toContain("turn-outcome")
})

test("bug monitor: recorder stamps seq/elapsed/turn, bounds events, preserves sink order", async () => {
  const seen = []
  let clock = 1_000
  const recorder = createTurnEventRecorder({
    site: "duckai", modelId: MODEL_ID, now: () => clock,
    sink: async (event) => { await new Promise((r) => setTimeout(r, 1)); seen.push(event) }
  })
  recorder.record("model-selected", { outcome: "ok", prompt: "SECRET" })
  clock += 250
  recorder.record("dispatch", { outcome: "dispatched", dispatchCount: 1 })
  for (let i = 0; i < 200; i++) recorder.record("wait-heartbeat", { busy: true, counts: { ans: 0, busy: 1 } })
  recorder.record("stall-timeout", { outcome: "uncertain", errorClass: "BROWSER_RESPONSE_TIMEOUT" })
  await recorder.flush()
  expect(seen.length).toBeLessThanOrEqual(64)
  expect(seen[0].stage).toBe("model-selected")
  expect(seen[0].durationMs).toBe(0)
  expect(seen[1].durationMs).toBe(250)
  expect(seen.at(-1).stage).toBe("stall-timeout")
  expect(seen.map((e) => e.detail.seq)).toEqual(seen.map((_, i) => i))
  expect(new Set(seen.map((e) => e.detail.turnKey)).size).toBe(1)
  expect(JSON.stringify(seen)).not.toContain("SECRET")
})

test("bug monitor: recorder sink failure never throws into the turn", async () => {
  const recorder = createTurnEventRecorder({
    site: "duckai", modelId: MODEL_ID,
    sink: () => { throw new Error("disk full SECRET") }
  })
  expect(() => recorder.record("dispatch", {})).not.toThrow()
  await recorder.flush()
})

test("bug monitor log: bounded JSONL rotation, privacy, exact-form retention", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-bugmonitor-"))
  try {
    let path
    for (let i = 0; i < 12; i++)
      path = (await appendBugEvent(sanitizeTurnEvent({
        site: "duckai", step: "wait-heartbeat", seq: i, elapsedMs: i * 15_000,
        modelId: MODEL_ID, busy: true, counts: { ans: 0, busy: 1, err: 0 },
        prompt: "SECRET-PROMPT", cookie: "SECRET-COOKIE"
      }), { root, maxEntries: 10 })).path
    expect(path).toBe(join(root, "diagnostics", "maxrouter-bugs.jsonl"))
    expect(bugMonitorPaths({ root }).events).toBe(path)
    const text = await readFile(path, "utf8")
    const lines = text.trim().split("\n")
    expect(lines.length).toBe(10)
    const last = JSON.parse(lines.at(-1))
    expect(last.detail.seq).toBe(11)
    expect(last.model.id).toBe(MODEL_ID)
    expect(text).not.toContain("SECRET")
  } finally { await rm(root, { recursive: true, force: true }) }
})

// Mock Duck page (same shape as duck-multiturn): busy forever, no
// answer element — the live 2026-12-20 stall shape.
function mockStallDuck() {
  const SELECTORS = selectorMap(siteById("duckai"))
  const state = { composerValue: "", sent: 0 }
  // One persistent composer element (7117517f H61-6): the identity
  // stamp fails closed when it cannot be read back, and a fresh
  // object per evaluate (ignoring the stamp argument) models an
  // unprovable composer, not a stable tab.
  const composerNode = { isContentEditable: false,
    get value() { return state.sent ? "" : state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://duck.ai/", isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === SELECTORS.assistant) {
        const locator = { filter: () => locator, count: async () => 0,
          nth: () => control(), evaluateAll: async (fn, arg) => fn([], arg) }
        return locator
      }
      if (selector === SELECTORS.error) return control({ count: async () => 0 })
      if (selector.startsWith("h3[") || selector.startsWith("div[data-message"))
        return control({ count: async () => 0 })
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn(
        state.sent ? [{ matches: () => false, getAttribute: () => null,
          parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === SELECTORS.composer) return control({
        fill: async (text) => { state.composerValue = text } })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async () => { state.sent++ } })
      return control()
    }
  }
  return { page, state, SELECTORS }
}

test("bug monitor: sendChat stall emits precise busy/uncertain events, no prompt content", async () => {
  const { page, state, SELECTORS } = mockStallDuck()
  const events = []
  const recorder = createTurnEventRecorder({
    site: "duckai", modelId: MODEL_ID, sink: (event) => events.push(event)
  })
  const error = await sendChat(page, siteById("duckai"), SELECTORS, {
    prompt: "SECRET-PROMPT-TEXT", timeoutMs: 2_600, eventHeartbeatMs: 500,
    onEvent: recorder.record
  }).then(() => null, (caught) => caught)
  await recorder.flush()
  expect(error?.message).toContain("BROWSER_RESPONSE_TIMEOUT")
  // The shared host-turn budget (default: timeoutMs) expired during
  // generation observation; that fact rides on the precise stall
  // error instead of masking its shape/diagnosis as a generic
  // BROWSER_HOST_TURN_TIMEOUT.
  expect(error?.hostTurnTimeout).toBe(true)
  expect(error?.turnTimeoutMs).toBe(2_600)
  expect(error?.dispatchAttempted).toBe(true)
  expect(error?.automaticRetry).toBe(false)
  expect(error?.diagnosis).toBe("no-chat-request")
  expect(state.sent).toBe(1)
  const steps = events.map((e) => e.stage)
  expect(steps).toContain("dispatch")
  expect(steps).toContain("busy-seen")
  expect(steps).toContain("wait-heartbeat")
  expect(steps.at(-1)).toBe("stall-timeout")
  const stall = events.at(-1)
  expect(stall.outcome).toBe("uncertain")
  expect(stall.error.code).toBe("BROWSER_RESPONSE_TIMEOUT")
  expect(stall.detail.stallShape).toBe("busy-no-answer")
  expect(stall.detail.busy).toBe(true)
  expect(stall.detail.sawBusy).toBe(true)
  expect(stall.counts).toEqual({ ans: 0, busyCount: 1, err: 0, expected: 0, heading: 0, actions: 0, chatRequests: 0, chatPosts: 0, chatRefusals: 0, chatFailed: 0, ansTextLen: 0, dispatchCount: 1 })
  expect(stall.detail.diagnosis).toBe("no-chat-request")
  expect(stall.durationMs).toBeGreaterThanOrEqual(2_500)
  expect(JSON.stringify(events)).not.toContain("SECRET-PROMPT-TEXT")
})

test("chat refusal terminal: parked Stop/partial never veto, silence always required", async () => {
  const { chatRefusalTerminal } = await import("../../src/browser/ui.mjs")
  const net = { refusals: 5, ok: 0, lastRefusalAt: 10_000 }
  // Five refusals never skip the silence window. After it, a parked
  // Stop (busy) does not veto repeated-refusal terminal: nothing is
  // in flight and no success landed, so no answer can still come.
  expect(chatRefusalTerminal(net, { busy: true, now: 11_999 })).toBe(false)
  expect(chatRefusalTerminal(net, { busy: true, now: 99_000 })).toBe(true)
  expect(chatRefusalTerminal(net, { busy: false, now: 11_999 })).toBe(false)
  expect(chatRefusalTerminal(net, { busy: false, now: 12_000 })).toBe(true)
  // Few refusals: terminal idle after the longer silence (no
  // token-refresh retry coming). While busy it may still recover,
  // but only inside the bounded 20 s recovery window: past it, with
  // no answer landed and nothing in flight, the known refusal is
  // terminal precise instead of an uncertain bound-length timeout.
  expect(chatRefusalTerminal({ ...net, refusals: 1 },
    { busy: false, now: 15_999 })).toBe(false)
  expect(chatRefusalTerminal({ ...net, refusals: 1 },
    { busy: false, now: 16_000 })).toBe(true)
  expect(chatRefusalTerminal({ ...net, refusals: 1 },
    { busy: true, answerCount: 0, expectedAnswers: 0, now: 29_999 }))
    .toBe(false)
  expect(chatRefusalTerminal({ ...net, refusals: 1 },
    { busy: true, answerCount: 0, expectedAnswers: 0, now: 30_000 }))
    .toBe(true)
  expect(chatRefusalTerminal({ ...net, refusals: 2 },
    { busy: true, answerCount: 1, expectedAnswers: 1, now: 99_000 }))
    .toBe(true)
  // A landed partial beside a busy single refusal still waits, and
  // an unknown answer count never proves the no-answer shape.
  expect(chatRefusalTerminal({ ...net, refusals: 1 },
    { busy: true, answerCount: 1, expectedAnswers: 0, now: 99_000 }))
    .toBe(false)
  expect(chatRefusalTerminal({ ...net, refusals: 1 },
    { busy: true, now: 99_000 })).toBe(false)
  expect(chatRefusalTerminal({ ...net, ok: 1 },
    { busy: false, now: 99_000 })).toBe(false)
  // A partial answer element beside refusals is not a final.
  expect(chatRefusalTerminal(net,
    { busy: false, answerCount: 1, expectedAnswers: 0, now: 99_000 })).toBe(true)
  // A retry still in flight may yet land: never terminal over it.
  expect(chatRefusalTerminal(
    { ...net, requests: 4, posts: 3, failed: 0 },
    { busy: false, now: 99_000 })).toBe(false)
  expect(chatRefusalTerminal(
    { ...net, requests: 4, posts: 3, failed: 1 },
    { busy: false, now: 99_000 })).toBe(true)
  // Silence runs from the last request too, not only last refusal.
  expect(chatRefusalTerminal(
    { ...net, requests: 3, posts: 3, failed: 0, lastRequestAt: 11_000 },
    { busy: false, now: 12_999 })).toBe(false)
})
