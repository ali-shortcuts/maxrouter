import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  dispatchRiskOf, formatCliError, nextStepForCode
} from "../../src/browser/cli-errors.mjs"
import { queueTimeoutError } from "../../src/browser/turn-deadline.mjs"
import {
  bugMonitorPaths, bugMonitorSummary, sanitizeBugEvent,
  siteBugMonitorSummary, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { collectBugBundle } from "../../src/browser/bug-bundle.mjs"
import { siteGuidance } from "../../src/browser/provider.mjs"

// Cycle 63 lane D (precision): H62-7 proven-dispatched
// pre-dispatch-family CLI guidance, H62-8 reconcile queue
// timeout false notDispatched, H62-9 zero-send /
// dispatch-uncertain success resolving a failure to "working",
// plus latestBySite seq order and bundle doctor why/where/next.

const stamped = (code, stamps, detail = null) => Object.assign(
  new Error(detail ?? `${code}: fixed local guidance, then try again`),
  { code, ...stamps })

describe("H62-7 pre-dispatch-family code with a dispatch stamp", () => {
  test("proven dispatched: do-not-resend leads, setup step follows", () => {
    const error = stamped("EXISTING_BROWSER_NOT_SET_UP",
      { dispatched: true, counts: { sends: 1 } },
      "EXISTING_BROWSER_NOT_SET_UP: run setup first, then try again")
    expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
    const next = nextStepForCode(error.code, error)
    expect(next).toContain("do not resend this turn")
    expect(next).toContain("existing-browser setup")
    expect(next).not.toContain("then try again")
    const text = formatCliError(error,
      { fallbackCode: error.code, generic: "setup failed" })
    expect(text).toContain("do not resend this turn")
    expect(text).toContain("existing-browser setup")
    expect(text).not.toContain("then try again")
  })

  test("uncertain stamp on a config code is never safe-retry", () => {
    const error = stamped("BROWSER_CONFIG_INVALID",
      { dispatchUncertain: true })
    expect(dispatchRiskOf(error, error.code)).toBe("unknown")
    const text = formatCliError(error,
      { fallbackCode: error.code, generic: "config failed" })
    expect(text).toContain("do not resend this turn")
    expect(text).toContain("dispatch state is unknown")
    expect(text).toContain("browser.json")
    expect(text).not.toContain("then try again")
  })

  test("counted send in a nested bag defeats the family exemption", () => {
    const error = stamped("UNINSTALL_UNSAFE",
      { detail: { counts: { chatPosts: 1 } } })
    expect(dispatchRiskOf(error, error.code)).toBe("dispatched")
    expect(nextStepForCode(error.code, error))
      .toContain("do not resend this turn")
  })

  test("unstamped and proven not-dispatched keep exact guidance", () => {
    for (const stamps of [{}, { dispatched: false },
      { notDispatched: true }]) {
      const error = stamped("EXISTING_BROWSER_NOT_SET_UP", stamps,
        "EXISTING_BROWSER_NOT_SET_UP: run setup first, then try again")
      expect(dispatchRiskOf(error, error.code)).toBeNull()
      expect(nextStepForCode(error.code, error))
        .toContain("then try again")
      expect(formatCliError(error,
        { fallbackCode: error.code, generic: "setup failed" }))
        .not.toContain("do not resend")
    }
  })
})

describe("H62-8 reconcile queue timeout dispatch truth", () => {
  test("reconcile-uncertain stamps unknown, never notDispatched", () => {
    const error = queueTimeoutError("reconcile-uncertain", 5_000)
    expect(error.message).toContain("BROWSER_QUEUE_TIMEOUT")
    expect(error.message).toContain("dispatch state is unknown")
    expect(error.message).toContain("do not resend")
    expect(error.message).not.toContain("nothing was dispatched")
    expect(error.notDispatched).toBeUndefined()
    expect(error.dispatchAttempted).toBeNull()
    expect(error.dispatched).toBeNull()
    expect(error.dispatchUncertain).toBe(true)
    expect(error.dispatchState).toBe("unknown")
    expect(error.browserStage).toBe("reconcile-uncertain")
    expect(error.automaticRetry).toBe(false)
    const next = nextStepForCode("BROWSER_QUEUE_TIMEOUT", error,
      "reconcile-uncertain")
    expect(next).toContain("do not resend this turn")
    expect(next).toContain("inner stage reconcile-uncertain")
    expect(next).not.toContain("send again")
    const text = formatCliError(error,
      { fallbackCode: "BROWSER_QUEUE_TIMEOUT", generic: "queue failed" })
    expect(text).toContain("Inner stage: reconcile-uncertain")
    expect(text).toContain("do not resend this turn")
    const guidance = siteGuidance("BROWSER_QUEUE_TIMEOUT", "duckai", error)
    expect(guidance).toContain("inner stage reconcile-uncertain")
    expect(guidance).toContain("do not resend")
    expect(guidance).not.toContain("nothing was dispatched")
    expect(guidance).not.toContain("Send again when")
  })

  test("monitor particle names exact why/where/next, safety unknown", () => {
    const event = sanitizeBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: queueTimeoutError("reconcile-uncertain", 5_000) })
    expect(event.error.code).toBe("BROWSER_QUEUE_TIMEOUT")
    expect(event.detail.innerStage).toBe("reconcile-uncertain")
    expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
    expect(event.detail.dispatchedState).toBe("unknown")
    expect(event.detail.dispatchUncertain).toBe(true)
    expect(event.retry.dispatched).toBeNull()
    expect(event.retry.safety).toBe("unknown")
    expect(event.retry.automaticRetry).toBe(false)
  })

  test("genuinely pre-dispatch queues keep the proven stamp", () => {
    for (const stage of ["queued", "window-gate", "probe-lane-wait",
      "dispatch-gate", "entry-wait", "tab-wait"]) {
      const error = queueTimeoutError(stage, 5_000)
      expect(error.notDispatched, stage).toBe(true)
      expect(error.dispatchAttempted, stage).toBe(false)
      expect(error.dispatchUncertain, stage).toBeUndefined()
      expect(error.message, stage).toContain("nothing was dispatched")
      expect(nextStepForCode("BROWSER_QUEUE_TIMEOUT", error, stage),
        stage).toContain("removed before dispatch")
      expect(siteGuidance("BROWSER_QUEUE_TIMEOUT", "duckai", error),
        stage).toContain("nothing was dispatched")
    }
  })
})

describe("H62-9 zero-send / uncertain success never resolves", () => {
  const ev = (overrides) => sanitizeBugEvent({
    site: "duckai", timestamp: new Date().toISOString(), ...overrides })
  const failure = ev({
    operation: "chat", stage: "chat-turn", outcome: "blocked",
    error: Object.assign(new Error("BROWSER_LOGIN_REQUIRED"),
      { code: "BROWSER_LOGIN_REQUIRED" }),
    retry: { dispatched: false } })
  const success = (overrides) => ev({
    operation: "chat", stage: "chat-turn", outcome: "succeeded",
    ...overrides })

  test("sends:0 / chatPosts:0 / dispatchCount:0 keep the failure", () => {
    for (const counts of [{ sends: 0 }, { chatPosts: 0 },
      { dispatchCount: 0 }, { sends: 0, chatPosts: 0 }]) {
      const verdict = siteVerdictOf(
        [failure, success({ counts })], "duckai")
      expect(verdict.state, JSON.stringify(counts))
        .toBe("blocked-login")
      expect(verdict.nextStep).toBe("sign-in-manually-in-site-tab")
      expect(verdict.failureStreak).toBe(1)
      expect(verdict.lastChatSuccessAt).toBeNull()
      expect(verdict.workedBefore).toBe(false)
    }
  })

  test("dispatch-uncertain and cached successes keep the failure", () => {
    const uncertain = success({ dispatchUncertain: true })
    expect(uncertain.detail.dispatchUncertain).toBe(true)
    const cachedToolLoop = ev({ operation: "tool-loop",
      stage: "chat-cached", outcome: "succeeded" })
    for (const particle of [uncertain, cachedToolLoop]) {
      const verdict = siteVerdictOf([failure, particle], "duckai")
      expect(verdict.state).toBe("blocked-login")
      expect(verdict.failureStreak).toBe(1)
      expect(verdict.lastChatSuccessAt).toBeNull()
    }
    expect(siteVerdictOf([failure, cachedToolLoop], "duckai")
      .cachedSuccesses).toBe(1)
    // Alone, neither proves the site working.
    for (const particle of [uncertain, cachedToolLoop,
      success({ counts: { sends: 0 } })]) {
      const verdict = siteVerdictOf([particle], "duckai")
      expect(verdict.state).not.toBe("working")
      expect(verdict.lastChatSuccessAt).toBeNull()
    }
  })

  test("real and unstamped legacy successes still resolve", () => {
    for (const particle of [
      success({ counts: { dispatchCount: 1 } }),
      success({ counts: { sends: 1 } }),
      success({})]) {
      const verdict = siteVerdictOf([failure, particle], "duckai")
      expect(verdict.state).toBe("working")
      expect(verdict.nextStep).toBe("none")
      expect(verdict.failureStreak).toBe(0)
      expect(verdict.lastChatSuccessAt).not.toBeNull()
    }
  })
})

describe("latestBySite follows globalSeq, not file order", () => {
  test("later failure filed before earlier success stays latest", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c63d-"))
    try {
      const ev = (overrides) => sanitizeBugEvent({
        site: "duckai", ...overrides })
      const now = Date.now()
      const laterFailure = ev({
        operation: "chat", stage: "chat-turn", outcome: "blocked",
        timestamp: new Date(now).toISOString(),
        error: Object.assign(new Error("BROWSER_LOGIN_REQUIRED"),
          { code: "BROWSER_LOGIN_REQUIRED" }),
        retry: { dispatched: false }, detail: { globalSeq: 2 } })
      const earlierSuccess = ev({
        operation: "chat", stage: "chat-turn", outcome: "succeeded",
        timestamp: new Date(now - 60_000).toISOString(),
        counts: { dispatchCount: 1 }, detail: { globalSeq: 1 } })
      const paths = bugMonitorPaths({ root })
      await mkdir(dirname(paths.events), { recursive: true, mode: 0o700 })
      await writeFile(paths.events,
        [laterFailure, earlierSuccess]
          .map((event) => JSON.stringify(event)).join("\n") + "\n",
        { mode: 0o600 })
      const summary = await bugMonitorSummary({ root })
      expect(summary.verdicts.duckai.state).toBe("blocked-login")
      expect(summary.latestBySite.duckai.outcome).toBe("blocked")
      expect(summary.latestBySite.duckai.errorCode)
        .toBe("BROWSER_LOGIN_REQUIRED")
      expect(summary.latestBySite.duckai.globalSeq).toBe(2)
      expect(summary.bySiteDetail.duckai.lastOutcome).toBe("blocked")
      expect(summary.bySiteDetail.duckai.lastErrorCode)
        .toBe("BROWSER_LOGIN_REQUIRED")
      expect(summary.bySiteDetail.duckai.lastGlobalSeq).toBe(2)
      const view = siteBugMonitorSummary(summary, "duckai")
      expect(view.lastCode).toBe("BROWSER_LOGIN_REQUIRED")
      expect(view.lastOutcome).toBe("blocked")
      expect(view.lastGlobalSeq).toBe(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe("bug bundle keeps doctor why/where/nextStep", () => {
  test("migration check guidance crosses, raw detail does not", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c63d-"))
    try {
      const doctor = async () => ({
        ok: false, sites: [],
        profileRoot: { state: "both-exist", rootKind: "current" },
        checks: [
          { id: "profile-root", ok: false, warning: true,
            innerStage: "config-migration-shape",
            nextStep: "compare the old and current config files",
            migrationDetail: {
              code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
              innerStage: "config-migration-shape",
              file: "browser.json", why: "accounts conflict",
              nextStep: "compare files" },
            detail: "BROWSER_PROFILE_MIGRATION_CONFLICT at inner "
              + "stage config-migration-shape: accounts conflict" },
          { id: "planted", ok: false,
            why: "leak SECRET_COOKIE_TOKEN_PROMPT_REPLY "
              + "person@example.com /home/someone/browser.json",
            nextStep: "open https://example.invalid/secret",
            detail: "raw detail must not cross" },
          { id: "config", ok: true }
        ] })
      const bundle = await collectBugBundle({ root, doctor })
      // C1 (bc375903): the exact code named in the check detail
      // crosses with the guidance; raw detail text still does not.
      expect(bundle.doctor.checks[0]).toEqual({
        id: "profile-root", ok: false, warning: true,
        code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
        innerStage: "config-migration-shape",
        why: "accounts conflict",
        nextStep: "compare the old and current config files",
        migrationDetail: {
          code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
          innerStage: "config-migration-shape",
          file: "browser.json", why: "accounts conflict",
          nextStep: "compare files" } })
      expect(bundle.doctor.checks[1]).toEqual({
        id: "planted", ok: false, warning: false })
      expect(bundle.doctor.checks[2]).toEqual({
        id: "config", ok: true, warning: false })
      const text = JSON.stringify(bundle)
      expect(text).not.toContain("SECRET_COOKIE")
      expect(text).not.toContain("person@example.com")
      expect(text).not.toContain("example.invalid")
      expect(text).not.toContain("raw detail must not cross")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
