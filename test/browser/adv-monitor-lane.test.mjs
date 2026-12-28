import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugRecord, bugMonitorSummary, classifyBugCode, classifyBugError,
  sanitizeBugEvent, sanitizedBugRecord, withBugFlow, newBugFlowKey
} from "../../src/browser/bug-monitor.mjs"
import { evaluateArenaTurnLifecycle } from "../../src/browser/arena-production.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  ExistingBrowserRuntime, existingBrowserCliBugRecord
} from "../../src/browser/existing-browser.mjs"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "mr-adv-monitor-"))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}
const causeOf = (code, extra = {}) => sanitizeBugEvent({
  site: "duckai", operation: "chat", stage: "chat-turn", outcome: "failed",
  error: new Error(code), retry: { dispatched: false }, ...extra
})

test("arena lifecycle summary keeps dispatch truth; particle records it", async () => {
  const summary = evaluateArenaTurnLifecycle({ observation: {
    assistantBefore: 0, assistantCount: 0, dispatchState: "dispatched",
    generatingText: true, stopControl: { visible: true, enabled: true } } })
  expect(summary.dispatchState).toBe("dispatched")
  const runtime = new BrowserRuntime("arena", {})
  const events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  try {
    await runtime.recordArenaLifecycle(summary, null,
      { section: "text", modelLabel: "Some Model" })
    await runtime.flushBugRecords()
    expect(events).toHaveLength(1)
    // Generating after a real dispatch is not "nothing dispatched".
    expect(events[0].retry.dispatched).toBe(true)
    expect(events[0].counts.dispatchCount).toBe(1)
    expect(events[0].model.section).toBe("text")
    expect(events[0].model.label).toBe("Some Model")
  } finally { await runtime.dispose().catch(() => {}) }

  // b9fef186 (sprint86 R10/H22-5): a null nested stop shape is a
  // malformed flag (ambiguous/uncertain), so the generating-
  // unproven shape names the absent Stop explicitly.
  const unproven = evaluateArenaTurnLifecycle({ observation: {
    assistantBefore: 0, assistantCount: 0, dispatchState: "dispatched",
    generatingText: true,
    stopControl: { visible: false, enabled: false } } })
  const runtime2 = new BrowserRuntime("arena", {})
  const events2 = []
  runtime2.bugMonitor = async (event) => { events2.push(sanitizeBugEvent(event)) }
  try {
    await runtime2.recordArenaLifecycle(unproven)
    await runtime2.flushBugRecords()
    expect(events2[0].retry.dispatched).toBe(true)
    expect(events2[0].detail.cause).toBe("uncertain-dispatch")
    expect(events2[0].detail.nextAction).toBe("do-not-resend-check-site-tab")
  } finally { await runtime2.dispose().catch(() => {}) }
})

test("thrown request/config codes are invalid-request, not runtime/unknown", () => {
  for (const code of [
    "INVALID_ARENA_SECTION", "INVALID_ARENA_ROUTING_HINT",
    "BROWSER_ACCOUNT_INVALID", "BROWSER_BOUNDS_EXCEEDED",
    "BROWSER_CONFIG_INVALID", "BROWSER_CONFIG_UNTRUSTED",
    "BROWSER_PROVIDER_CONFIG_INVALID", "BROWSER_REQUEST_INVALID",
    "BROWSER_INVALID_CONVERSATION", "BROWSER_CONVERSATION_ID_REQUIRED",
    "BROWSER_SESSION_ID_REQUIRED", "BROWSER_SINGLE_RESPONSE_ONLY",
    "BROWSER_TEXT_ONLY", "BROWSER_TRANSCRIPT_TOO_LARGE",
    "BROWSER_USER_TURN_REQUIRED", "BROWSER_HANDOFF_INVALID",
    "BROWSER_SWITCH_NOT_EXPLICIT", "BROWSER_SWITCH_SAME_TARGET",
    "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
  ]) {
    const event = causeOf(code)
    expect([code, event.error.class, event.detail.cause, event.detail.nextAction])
      .toEqual([code, "invalid-request", "invalid-request", "fix-request-and-retry"])
    expect(classifyBugCode(code).errorClass).toBe("invalid-request")
  }
})

test("conversation/tab state stops name the tab check, not send-the-file", () => {
  for (const code of [
    "BROWSER_CONVERSATION_CLOSED", "BROWSER_CONVERSATION_CONFLICT",
    "BROWSER_CHAT_NOT_EMPTY", "BROWSER_COMPOSER_NOT_EMPTY",
    "BROWSER_COMPOSER_MISMATCH", "BROWSER_SEND_DISABLED",
    "BROWSER_CONTROL_OBSTRUCTED", "BROWSER_PREFLIGHT_TAB_CLOSED",
    "BROWSER_PREFLIGHT_OFF_SITE", "BROWSER_DISCOVERY_WOULD_DISTURB",
    "BROWSER_SWITCH_TARGET_NOT_READY"
  ]) {
    const event = causeOf(code)
    const precise = {
      BROWSER_CONVERSATION_CLOSED: ["conversation-closed", "start-new-conversation"],
      BROWSER_CHAT_NOT_EMPTY: ["composer-draft-present", "clear-composer-draft-manually"],
      BROWSER_COMPOSER_NOT_EMPTY: ["composer-draft-present", "clear-composer-draft-manually"],
      BROWSER_DISCOVERY_WOULD_DISTURB: ["state-unproven", "finish-or-close-tab-manually"],
      BROWSER_CONVERSATION_CONFLICT: ["conversation-conflict", "start-new-conversation"],
      BROWSER_COMPOSER_MISMATCH: ["composer-draft-present", "clear-composer-draft-manually"],
      BROWSER_SEND_DISABLED: ["send-disabled", "check-site-tab-manually"],
      BROWSER_CONTROL_OBSTRUCTED: ["control-obstructed", "resolve-overlay-in-site-tab"],
      BROWSER_PREFLIGHT_TAB_CLOSED: ["not-connected", "reopen-site-tab"],
      BROWSER_PREFLIGHT_OFF_SITE: ["not-connected", "reopen-site-tab"],
      BROWSER_SWITCH_TARGET_NOT_READY: ["owner-choice-required", "choose-section-or-model-manually"]
    }[code] || ["state-unproven", "check-site-tab-manually"]
    expect([code, event.detail.cause, event.detail.nextAction])
      .toEqual([code, ...precise])
    expect(event.error.class).not.toBe("runtime")
  }
  const signIn = causeOf("BROWSER_SIGN_IN_IN_PROGRESS")
  expect(signIn.detail.nextAction).toBe("wait-then-retry-manually")
  const closed = causeOf("BROWSER_RUNTIME_CLOSED")
  expect([closed.detail.cause, closed.detail.nextAction])
    .toEqual(["not-connected", "reconnect-website"])
})

test("deduped repeats are not reported as evicted before the window", async () => {
  await withRoot(async (root) => {
    for (let i = 0; i < 5; i++)
      await appendBugRecord("duckai",
        { step: "connect-open", outcome: "blocked",
          code: "BROWSER_CAPTCHA_REQUIRED", challenge: true }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(summary.totals.events).toBe(1)
    expect(summary.latest[0].detail.repeatCount).toBe(5)
    expect(summary.totals.evictedBeforeWindow).toBe(0)
    expect(summary.integrity.evictedBeforeWindow).toBe(0)
  })
})

test("stage records keep host kind; CLI existing-browser records are cli", () => {
  const staged = sanitizedBugRecord("duckai",
    { step: "tab-focus", outcome: "failed", host: { kind: "cli" },
      code: "EXISTING_BROWSER_NOT_CONNECTED", dispatchCount: 0 })
  expect(staged.host.kind).toBe("cli")
  const cli = existingBrowserCliBugRecord("ping",
    { errorCode: "EXISTING_BROWSER_NOT_CONNECTED" })
  const event = sanitizedBugRecord(cli.siteId, cli.record)
  expect(event.host.kind).toBe("cli")
})

test("crafted code/stage/detailRule cannot carry a phone or long identity run", () => {
  const coded = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "failed",
    error: Object.assign(new Error("x"),
      { code: "BROWSER_ALI_HEKMATI_0701234567" }) })
  expect(coded.error.code).toBe("BROWSER_OPERATION_FAILED")
  const long = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "chat-turn", outcome: "failed",
    error: Object.assign(new Error("x"),
      { code: `BROWSER_${"A".repeat(50)}` }) })
  expect(long.error.code).toBe("BROWSER_OPERATION_FAILED")
  // Real longest codes still survive.
  expect(classifyBugError(new Error(
    "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")).code)
    .toBe("BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
  const staged = sanitizeBugEvent({ site: "duckai", operation: "chat",
    stage: "call-0701234567-now", outcome: "failed" })
  expect(staged.stage).toBe("unknown")
  const ruled = sanitizeBugEvent({ site: "duckai", operation: "connect",
    stage: "cookie-validate", outcome: "failed",
    detail: { detailRule: "call-0701234567" } })
  expect(ruled.detail.detailRule).toBeUndefined()
  const realRule = sanitizeBugEvent({ site: "duckai", operation: "connect",
    stage: "cookie-validate", outcome: "failed",
    detail: { detailRule: "empty-paste" } })
  expect(realRule.detail.detailRule).toBe("empty-paste")
})

test("existing-browser chat-send unknown outcome is uncertain, never resendable", async () => {
  const sender = async (command) => {
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: true, dispatched: false,
        models: [{ label: "Gemma 4 26B", value: "Gemma 4 26B" }] }
    if (command.type === "chat-turn")
      throw new Error("EXISTING_BROWSER_RESPONSE_INVALID")
    throw new Error("unexpected command")
  }
  const runtime = new ExistingBrowserRuntime("gemma", {}, sender)
  const events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  try {
    const models = await runtime.models(runtime.profileId)
    events.length = 0
    await expect(runtime.chatTurn(runtime.profileId,
      { model: [...models.keys()][0],
        messages: [{ role: "user", content: "hi" }] }))
      .rejects.toThrow("EXISTING_BROWSER_RESPONSE_INVALID")
    await runtime.flushBugRecords()
    const terminal = events.at(-1)
    expect(terminal.outcome).toBe("uncertain")
    expect(terminal.retry.safety).toBe("unsafe")
    expect(terminal.retry.dispatched).toBeNull()
    expect(terminal.detail.cause).toBe("uncertain-dispatch")
    expect(terminal.detail.nextAction).toBe("do-not-resend-check-site-tab")
  } finally { await runtime.dispose().catch(() => {}) }
})

test("concurrent connect flows: another flow's stage failure never suppresses terminal", async () => {
  const runtime = new BrowserRuntime("duckai", {})
  const events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  try {
    // Flow A records a stage failure for code X.
    await withBugFlow(newBugFlowKey(), () => runtime.recordBug(
      { step: "connect-confirm", outcome: "blocked",
        code: "INVALID_BROWSER_AUTH_MODE", dispatchCount: 0 }))
    await runtime.flushBugRecords()
    events.length = 0
    // Flow A recorded while flow B was already in flight (concurrent
    // accounts): its timestamp falls inside B's authorize window.
    runtime.lastBugStageFailure.at = Date.now() + 60_000
    // Flow B (a separate authorize) fails with the same code but
    // recorded no inner stage: its terminal particle must still land.
    await expect(runtime.authorize("bogus-mode"))
      .rejects.toThrow("INVALID_BROWSER_AUTH_MODE")
    await runtime.flushBugRecords()
    expect(events.some((event) => event.operation === "connect"
      && event.error?.code === "INVALID_BROWSER_AUTH_MODE")).toBe(true)
  } finally { await runtime.dispose().catch(() => {}) }
})
