import { test, expect } from "bun:test"
import { mkdtemp, rm, access } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugEvent, appendBugRecord, arenaCandidateBugRecord,
  bugMonitorEnabled, bugMonitorPaths, readBugEvents, recordBugEvent,
  sanitizeBugEvent, sanitizedBugRecord
} from "../../src/browser/bug-monitor.mjs"
import { existingBrowserCliBugRecord } from "../../src/browser/existing-browser.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "mr-final-monitor-"))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}
async function withMonitorEnv(value, fn) {
  const previous = process.env.MAXROUTER_BUG_MONITOR
  if (value === undefined) delete process.env.MAXROUTER_BUG_MONITOR
  else process.env.MAXROUTER_BUG_MONITOR = value
  try { return await fn() } finally {
    if (previous === undefined) delete process.env.MAXROUTER_BUG_MONITOR
    else process.env.MAXROUTER_BUG_MONITOR = previous
  }
}
const causeOf = (code, extra = {}) => sanitizeBugEvent({
  site: "arena", operation: "chat", stage: "chat-turn", outcome: "failed",
  error: new Error(code), retry: { dispatched: false }, ...extra
})

test("MAXROUTER_BUG_MONITOR=off is honored by every recording route", async () => {
  expect(bugMonitorEnabled({ MAXROUTER_BUG_MONITOR: " OFF " })).toBe(false)
  await withRoot(async (root) => {
    await withMonitorEnv("off", async () => {
      expect(await appendBugEvent(
        { site: "duckai", operation: "chat", stage: "chat-turn", outcome: "failed" },
        { root })).toBeNull()
      expect(await appendBugRecord("duckai",
        { step: "tab-focus", outcome: "failed", code: "EXISTING_BROWSER_NOT_CONNECTED" },
        { root })).toBeNull()
      expect(await recordBugEvent(
        { site: "duckai", operation: "chat", stage: "chat-turn", outcome: "failed" },
        { root })).toBeNull()
      // Injected-sink route (runtime/existing-browser bugRecord) too:
      // the owner's off switch must not be bypassed by a sink seam.
      const seen = []
      const runtime = new BrowserRuntime("duckai", {})
      runtime.bugMonitor = async (event) => { seen.push(event) }
      try { await runtime.bugRecord({ operation: "chat", stage: "chat-turn", outcome: "failed" }) }
      finally { await runtime.dispose().catch(() => {}) }
      expect(seen).toHaveLength(0)
    })
    // Nothing was created on disk while disabled.
    await expect(access(bugMonitorPaths({ root }).events)).rejects.toThrow()
    expect((await readBugEvents({ root })).events).toHaveLength(0)
  })
})

test("Arena candidate events map accurately, turn particles are not duplicated", () => {
  const validateOk = sanitizedBugRecord("arena",
    arenaCandidateBugRecord("arena-candidate-validate",
      { section: "text", enabled: true, failures: [] }))
  expect(validateOk.stage).toBe("arena-validate")
  expect(validateOk.operation).toBe("arena-section")
  expect(validateOk.outcome).toBe("succeeded")
  expect(validateOk.model.section).toBe("text")

  const validateBad = sanitizedBugRecord("arena",
    arenaCandidateBugRecord("arena-candidate-validate",
      { section: "code", enabled: false, failures: ["composer", "send"] }))
  expect(validateBad.stage).toBe("arena-validate")
  expect(validateBad.outcome).toBe("blocked")
  expect(validateBad.error.code).toBe("BROWSER_MAPPING_REQUIRED")
  expect(validateBad.counts.failures).toBe(2)
  expect(validateBad.detail.cause).toBe("mapping-missing")
  expect(validateBad.detail.nextAction).toBe("update-site-mapping")
  expect(validateBad.retry.dispatched).toBe(false)

  // Named stops keep their exact code in the timeline, never a
  // mapping failure: quota/Terms/challenge/login validate failures.
  for (const [failures, code] of [
    [["quotaAbsent"], "BROWSER_SITE_ERROR"],
    [["termsDialogAbsent"], "ARENA_TERMS_HUMAN_CHOICE_REQUIRED"],
    [["challengeAbsent"], "BROWSER_CAPTCHA_REQUIRED"],
    [["loginAbsent"], "BROWSER_LOGIN_REQUIRED"]]) {
    const record = sanitizedBugRecord("arena",
      arenaCandidateBugRecord("arena-candidate-validate",
        { section: "text", enabled: false, failures }))
    expect(record.stage).toBe("arena-validate")
    expect(record.error.code).toBe(code)
    expect(record.retry.dispatched).toBe(false)
  }

  const discovery = sanitizedBugRecord("arena",
    arenaCandidateBugRecord("arena-candidate-discovery",
      { section: "text", models: 7 }))
  expect(discovery.stage).toBe("model-discovery")
  expect(discovery.operation).toBe("discovery")
  expect(discovery.counts.models).toBe(7)

  const select = sanitizedBugRecord("arena",
    arenaCandidateBugRecord("arena-candidate-select",
      { section: "code", label: "Some Model" }))
  expect(select.stage).toBe("model-select")
  expect(select.model.label).toBe("Some Model")
  expect(select.model.section).toBe("code")

  // Turn particles already reach the timeline through the turn
  // recorder (sendTurn onEvent); the candidate sink must not file a
  // second, mislabelled copy of each.
  for (const step of ["turn-prepare", "composer-filled", "dispatch",
    "busy-seen", "completion", "something-unknown"])
    expect(arenaCandidateBugRecord(step, { section: "text" })).toBeNull()
})

test("cause/nextAction: one-browser, unmapped, router choice, unproven", () => {
  const cases = [
    ["ONE_BROWSER_TAB_BUDGET", "one-browser-blocked", "finish-or-close-tab-manually"],
    ["ONE_BROWSER_WINDOW_BUDGET", "one-browser-blocked", "finish-or-close-tab-manually"],
    ["ONE_BROWSER_SWITCH_BLOCKED", "one-browser-blocked", "finish-or-close-tab-manually"],
    ["ONE_BROWSER_WINDOW_DUPLICATE", "one-browser-blocked", "finish-or-close-tab-manually"],
    ["ONE_BROWSER_WINDOW_CLOSE_FAILED", "one-browser-blocked", "finish-or-close-tab-manually"],
    ["ONE_BROWSER_TAB_NOT_JUSTIFIED", "one-browser-blocked", "finish-or-close-tab-manually"],
    ["ONE_BROWSER_ACCOUNT_DISABLED", "not-connected", "reconnect-website"],
    ["ONE_BROWSER_ACCOUNT_INVALID", "invalid-request", "fix-request-and-retry"],
    ["ONE_BROWSER_BUDGET_INVALID", "invalid-request", "fix-request-and-retry"],
    ["ONE_BROWSER_SWITCH_INVALID", "invalid-request", "fix-request-and-retry"],
    ["ARENA_SECTION_UNMAPPED", "mapping-missing", "update-site-mapping"],
    ["BROWSER_ARENA_SECTION_UNMAPPED", "mapping-missing", "update-site-mapping"],
    ["ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "owner-choice-required", "choose-section-or-model-manually"],
    ["ARENA_GENERATING_UNPROVEN", "generating-unproven", "check-site-tab-manually"],
    ["BROWSER_ARENA_IDENTITY_UNPROVEN", "identity-drift", "reselect-model-manually"],
    ["ARENA_COMPLETION_UNPROVEN", "uncertain-dispatch", "do-not-resend-check-site-tab"]
  ]
  for (const [code, cause, nextAction] of cases) {
    const event = causeOf(code)
    expect([code, event.detail.cause, event.detail.nextAction])
      .toEqual([code, cause, nextAction])
  }
  // Unproven state is uncertain, never a resendable failure.
  for (const code of ["ARENA_GENERATING_UNPROVEN",
    "ARENA_COMPLETION_UNPROVEN", "BROWSER_ARENA_IDENTITY_UNPROVEN"]) {
    const event = causeOf(code)
    expect([code, event.error.class, event.outcome, event.retry.safety])
      .toEqual([code, "uncertain", "uncertain", "unsafe"])
  }
  // A dispatched unproven turn must not be advised to resend.
  const dispatched = causeOf("ARENA_GENERATING_UNPROVEN",
    { retry: { dispatched: true } })
  expect(dispatched.detail.nextAction).toBe("do-not-resend-check-site-tab")
})

test("cause/nextAction: invisible challenge and access-denied without challenge", () => {
  const invisible = sanitizeBugEvent({ site: "t3-chat", operation: "chat",
    stage: "chat-turn", outcome: "blocked",
    error: Object.assign(new Error("BROWSER_CAPTCHA_REQUIRED"),
      { challengeKind: "invisible-token", challengeWaiting: true }),
    retry: { dispatched: false } })
  expect(invisible.detail.challengeKind).toBe("invisible-token")
  expect(invisible.detail.cause).toBe("human-verification")
  // No widget exists to solve; guidance must not say solve it.
  expect(invisible.detail.nextAction).toBe("let-invisible-check-run-or-stop")

  const deniedNoChallenge = sanitizeBugEvent({ site: "arena",
    operation: "connect", stage: "connect-confirm", outcome: "blocked",
    error: new Error("BROWSER_ACCESS_DENIED"),
    page: { challenge: false }, retry: { dispatched: false } })
  expect(deniedNoChallenge.detail.cause).toBe("access-denied")
  expect(deniedNoChallenge.detail.nextAction).toBe("check-site-tab-manually")

  const deniedWithChallenge = sanitizeBugEvent({ site: "arena",
    operation: "connect", stage: "connect-confirm", outcome: "blocked",
    error: new Error("ARENA_ACCESS_DENIED"),
    page: { challenge: true }, retry: { dispatched: false } })
  expect(deniedWithChallenge.detail.nextAction)
    .toBe("solve-verification-in-site-tab")

  const deniedGate = sanitizedBugRecord("arena",
    { step: "verification-seen", outcome: "blocked",
      code: "ARENA_ACCESS_DENIED", gate: "arena-cloudflare",
      gateOutcome: "blocked", challenge: true, dispatchCount: 0 })
  expect(deniedGate.detail.nextAction).toBe("solve-verification-in-site-tab")
})

test("dedupe fingerprint includes flowKey, http status and gate", async () => {
  await withRoot(async (root) => {
    const base = { step: "model-discovery", outcome: "failed",
      code: "BROWSER_SITE_ERROR", httpStatus: 403, dispatchCount: 0,
      flowKey: "aaaaaaaaaaaaaaaa" }
    await appendBugRecord("duckai", base, { root })
    // Same stage/code but a different user-action flow: a distinct
    // particle, never collapsed into the previous flow's repeat.
    await appendBugRecord("duckai",
      { ...base, flowKey: "bbbbbbbbbbbbbbbb" }, { root })
    // Same flow, different HTTP status: distinct diagnosis.
    await appendBugRecord("duckai",
      { ...base, flowKey: "bbbbbbbbbbbbbbbb", httpStatus: 429 }, { root })
    // Same flow/status, different gate: distinct gate particle.
    await appendBugRecord("duckai",
      { ...base, flowKey: "bbbbbbbbbbbbbbbb", httpStatus: 429,
        gate: "duck-challenge", gateOutcome: "blocked" }, { root })
    // Exact repeat of the last particle still dedupes.
    const repeat = await appendBugRecord("duckai",
      { ...base, flowKey: "bbbbbbbbbbbbbbbb", httpStatus: 429,
        gate: "duck-challenge", gateOutcome: "blocked" }, { root })
    const { events } = await readBugEvents({ root })
    expect(events).toHaveLength(4)
    expect(repeat.event.detail.repeatCount).toBe(2)
    expect(events.map((e) => e.detail.flowKey)).toEqual([
      "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb",
      "bbbbbbbbbbbbbbbb", "bbbbbbbbbbbbbbbb"])
    expect(events.map((e) => e.detail.httpStatus)).toEqual([403, 403, 429, 429])
    expect(events[3].detail.gate).toBe("duck-challenge")
  })
})

test("existing-browser CLI recording names the exact step, state and code", () => {
  const ping = existingBrowserCliBugRecord("ping",
    { result: { ok: true }, durationMs: 12 })
  expect(ping.siteId).toBe("unknown")
  expect(ping.record.step).toBe("browser-ping")
  expect(ping.record.outcome).toBe("succeeded")
  expect(ping.record.durationMs).toBe(12)
  expect(sanitizedBugRecord(ping.siteId, ping.record).operation).toBe("connect")

  const pingFailed = existingBrowserCliBugRecord("ping",
    { errorCode: "EXISTING_BROWSER_NOT_CONNECTED", durationMs: 5 })
  expect(pingFailed.record.step).toBe("browser-ping")
  expect(pingFailed.record.code).toBe("EXISTING_BROWSER_NOT_CONNECTED")
  expect(sanitizedBugRecord("unknown", pingFailed.record).detail.nextAction)
    .toBe("open-browser-with-extension")

  // The extension's precise error code is preserved, not flattened
  // to STATE_UNKNOWN.
  const openDenied = existingBrowserCliBugRecord("open-site",
    { siteId: "arena", result: { ok: false, error: "BROWSER_LOGIN_REQUIRED" },
      durationMs: 30 })
  expect(openDenied.siteId).toBe("arena")
  expect(openDenied.record.code).toBe("BROWSER_LOGIN_REQUIRED")
  expect(openDenied.record.outcome).toBe("blocked")

  const notOpen = existingBrowserCliBugRecord("open-site",
    { siteId: "gemma", result: { ok: true, state: "not-open", created: false },
      durationMs: 30 })
  expect(notOpen.record.outcome).toBe("failed")
  expect(notOpen.record.code).toBe("EXISTING_BROWSER_TAB_FAILED")

  const challenge = existingBrowserCliBugRecord("site-state",
    { siteId: "duckai", result: { ok: true, state: "challenge",
      guidance: "manual-verification" }, durationMs: 9 })
  expect(challenge.record.step).toBe("login-state")
  expect(challenge.record.outcome).toBe("blocked")
  expect(challenge.record.code).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(challenge.record.challenge).toBe(true)

  const login = existingBrowserCliBugRecord("site-state",
    { siteId: "deepseek", result: { ok: true, state: "login-required" },
      durationMs: 9 })
  expect(login.record.outcome).toBe("blocked")
  expect(login.record.code).toBe("BROWSER_LOGIN_REQUIRED")

  const ready = existingBrowserCliBugRecord("site-state",
    { siteId: "deepseek", result: { ok: true, state: "ready" }, durationMs: 9 })
  expect(ready.record.outcome).toBe("succeeded")
  expect(ready.record.code).toBeNull()

  const setup = existingBrowserCliBugRecord("setup",
    { result: { ok: true }, durationMs: 40 })
  expect(setup.record.step).toBe("existing-browser-setup")
  expect(setup.record.outcome).toBe("succeeded")
})
