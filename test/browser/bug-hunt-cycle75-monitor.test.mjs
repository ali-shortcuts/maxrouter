// Bug-hunt cycle 75 fixer lane A (bug monitor): H74-1, H74-4,
// H74-5, H74-6.
// H74-1: structural dispatch evidence (busy/answer/completion/
// stall stage, generating/completion/tool-loop phase, dispatched/
// landed step outcome, stall shape, post-send diagnosis, counted
// chat requests/failures/answers, sawBusy/composerCleared, page
// or observed assistant/done controls, completed tool loop,
// send-click inner stage) was ignored, so a stale dispatched:false
// filed not-dispatched plus wait-then-retry-manually guidance: a
// duplicate-send invitation. Structural evidence now wins, with
// do-not-resend guidance naming why/where/innerStage/next step.
// Repair tallies, attempts, actions and expected-answer counts are
// not send evidence and keep proven not-dispatched guidance.
// H74-4: an uncertain turn was resolved by a different turn's
// success into a working verdict. Resolution now binds to the
// same turn identity (turnKey, else flowKey).
// H74-5: a detail.code-only PROFILE_DELETE_FAILED/UNINSTALL_*
// failure was dropped and reported succeeded/working. The exact
// code now surfaces as a failure with exact cause/next step.
// H74-6: a success particle carrying contradictory blocking
// evidence (login wall, quota/challenge/Terms gate, failed step
// outcome, counted chat failure) reported working. Blocking
// evidence now wins; a cleared gate still succeeds.
// Fixture evidence only; no live site/browser/Windows claim.
import { describe, expect, test } from "bun:test"
import {
  classifyBugCode, classifyBugError, sanitizeBugEvent,
  sanitizeTurnEvent, sanitizedBugRecord, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"

const failedChat = (extra = {}) => sanitizeBugEvent({
  site: "duckai", operation: "chat", stage: "chat-turn",
  outcome: "failed", error: { code: "BROWSER_RATE_LIMITED" },
  retry: { dispatched: false }, ...extra
})
const expectDoNotResend = (event) => {
  expect(event.retry.dispatched).toBe(true)
  expect(event.retry.safety).toBe("unsafe")
  expect(event.detail.dispatchedState).toBe("dispatched")
  expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
}

describe("H74-1 structural dispatch evidence wins over stale false", () => {
  test("turn steps busy/answer/completion/stall are dispatched", () => {
    for (const step of ["busy-seen", "answer-landed", "completion",
        "stall-timeout", "dispatch-evidence"]) {
      const event = sanitizeTurnEvent({ site: "duckai", step,
        outcome: "error", errorClass: "BROWSER_RATE_LIMITED",
        dispatched: false, seq: 3, turnKey: "0123456789abcdef" })
      expectDoNotResend(event)
      expect(event.detail.innerStage).toBeTruthy()
    }
  })

  test("structural counts are dispatched; repair tallies are not", () => {
    for (const counts of [{ chatRequests: 1 }, { chatFailed: 1 },
        { chatRefusals: 1 }, { answersObserved: 1 },
        { answerCount: 1 }, { ans: 1 }, { busyCount: 1 },
        { ansTextLen: 10 }, { heading: 1 }, { messageCount: 2 }])
      expectDoNotResend(failedChat({ counts }))
    for (const counts of [{ guardRepairs: 1 }, { markerRepairs: 1 },
        { repairCount: 1 }, { attempts: 1 }, { actions: 1 },
        { expectedAnswers: 1 }, { messageCount: 1 }]) {
      const event = failedChat({ counts })
      expect(event.retry.dispatched).toBe(false)
      expect(event.detail.nextAction).toBe("wait-then-retry-manually")
    }
  })

  test("phase/stepOutcome/stall/diagnosis/flags/page/observed/toolLoop", () => {
    for (const detail of [
        { phase: "dispatch" }, { phase: "generating" },
        { phase: "completion" }, { phase: "tool-loop" },
        { stepOutcome: "dispatched" }, { stepOutcome: "landed" },
        { stepOutcome: "complete" },
        { stepOutcome: "repair-dispatched" },
        { stepOutcome: "busy" },
        { stallShape: "busy-no-answer" },
        { stallShape: "answer-landed-busy" },
        { diagnosis: "stream-no-token" },
        { diagnosis: "fake-completion" },
        { diagnosis: "answer-partial" },
        { diagnosis: "heading-only" },
        { sawBusy: true, composerCleared: true, busy: true },
        { observed: { assistant: true, done: true } },
        { toolLoop: { stage: "tool-result", outcome: "complete" } }])
      expectDoNotResend(failedChat({ detail }))
    // A send-click inner stage proves the click was attempted,
    // not that it landed: uncertain dispatch, do-not-resend,
    // never retry guidance over the stale dispatched:false.
    for (const detail of [{ innerStage: "send-click" },
        { innerStage: "deepseek-send-click" }]) {
      const event = failedChat({ detail })
      expect(event.retry.dispatched).toBeNull()
      expect(event.retry.safety).not.toBe("manual")
      expect(event.detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    }
    expectDoNotResend(failedChat({
      page: { counts: { assistant: 1, turn: 1, busy: 1, done: 1 } } }))
  })

  test("guidance names exact why/where/innerStage/next step", () => {
    const event = failedChat({ counts: { answersObserved: 1 } })
    expect(event.detail.cause).toBe("rate-limit")
    expect(event.stage).toBe("chat-turn")
    expect(event.detail.innerStage).toBe("answer-count")
    expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
    const busy = failedChat({ detail: { sawBusy: true } })
    expect(busy.detail.innerStage).toBe("busy-state")
  })

  test("read-back of a stored structural particle stays dispatched", () => {
    const stored = failedChat({ counts: { chatRequests: 1 } })
    const reread = sanitizeBugEvent(JSON.parse(JSON.stringify(stored)))
    expectDoNotResend(reread)
  })
})

describe("H74-4 uncertain turn binds to same turn identity", () => {
  const uncertain = (detail) => sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "turn-outcome",
    outcome: "uncertain", error: { code: "BROWSER_TURN_UNCERTAIN" },
    detail })
  const success = (detail) => sanitizeBugEvent({
    site: "duckai", operation: "chat", stage: "completion",
    outcome: "succeeded", retry: { dispatched: true }, detail })

  test("a different turn's success does not clear uncertain", () => {
    const verdict = siteVerdictOf([
      uncertain({ turnKey: "aaaaaaaaaaaaaaaa",
        flowKey: "1111111111111111" }),
      success({ turnKey: "bbbbbbbbbbbbbbbb",
        flowKey: "2222222222222222" })], "duckai")
    expect(verdict.state).toBe("blocked-uncertain")
    expect(verdict.nextStep).toBe("do-not-resend-check-site-tab")
    expect(verdict.failureStreak).toBe(1)
  })

  test("the same turn's success resolves uncertain", () => {
    const verdict = siteVerdictOf([
      uncertain({ turnKey: "aaaaaaaaaaaaaaaa",
        flowKey: "1111111111111111" }),
      success({ turnKey: "aaaaaaaaaaaaaaaa",
        flowKey: "1111111111111111" })], "duckai")
    expect(verdict.state).toBe("working")
    expect(verdict.nextStep).toBe("none")
  })

  test("flowKey binds when no turnKey; foreign flow does not", () => {
    const foreign = siteVerdictOf([
      uncertain({ flowKey: "1111111111111111" }),
      success({ flowKey: "2222222222222222" })], "duckai")
    expect(foreign.state).toBe("blocked-uncertain")
    const same = siteVerdictOf([
      uncertain({ flowKey: "1111111111111111" }),
      success({ flowKey: "1111111111111111" })], "duckai")
    expect(same.state).toBe("working")
  })

  test("a success with no identity cannot clear a named turn", () => {
    const verdict = siteVerdictOf([
      uncertain({ turnKey: "aaaaaaaaaaaaaaaa" }),
      success({})], "duckai")
    expect(verdict.state).toBe("blocked-uncertain")
  })
})

describe("H74-5 detail.code-only profile/uninstall failure surfaces", () => {
  test("PROFILE_DELETE_FAILED detail code files failed, exact", () => {
    for (const outcome of [undefined, "succeeded", "failed",
        "blocked"]) {
      const event = sanitizeBugEvent({ site: "duckai",
        operation: "runtime", stage: "profile-delete", outcome,
        detail: { code: "PROFILE_DELETE_FAILED" } })
      expect(event.outcome).not.toBe("succeeded")
      expect(event.error.code).toBe("PROFILE_DELETE_FAILED")
      expect(event.detail.cause).toBe("profile-delete-failed")
      expect(event.detail.nextAction).toBe("close-browser-then-retry")
      expect(siteVerdictOf([event], "duckai").state)
        .not.toBe("working")
    }
  })

  test("UNINSTALL_* detail codes file failed, exact", () => {
    const failed = sanitizeBugEvent({ site: "duckai",
      operation: "runtime", stage: "uninstall",
      detail: { code: "UNINSTALL_FAILED" } })
    expect(failed.outcome).toBe("failed")
    expect(failed.error.code).toBe("UNINSTALL_FAILED")
    expect(failed.detail.cause).toBe("uninstall-failed")
    expect(failed.detail.nextAction).toBe("close-browser-then-retry")
    const unsafe = sanitizeBugEvent({ site: "duckai",
      operation: "runtime", stage: "uninstall",
      detail: { code: "UNINSTALL_UNSAFE" } })
    expect(unsafe.error.code).toBe("UNINSTALL_UNSAFE")
    expect(unsafe.detail.cause).toBe("uninstall-failed")
    expect(unsafe.detail.nextAction).toBe("fix-local-file-permissions")
    expect(siteVerdictOf([failed], "duckai").state).not.toBe("working")
  })

  test("classifiers keep the exact code", () => {
    expect(classifyBugError({ code: "PROFILE_DELETE_FAILED" }).code)
      .toBe("PROFILE_DELETE_FAILED")
    expect(classifyBugError({ code: "UNINSTALL_DELETE_FAILED" }).code)
      .toBe("UNINSTALL_DELETE_FAILED")
    expect(classifyBugCode("PROFILE_DELETE_FAILED").errorClass)
      .toBe("launch")
    expect(classifyBugCode("UNINSTALL_FAILED").errorClass)
      .toBe("launch")
  })

  test("stage record code surfaces the same failure", () => {
    const event = sanitizedBugRecord("duckai",
      { step: "chat-dispatch", outcome: "observed",
        code: "PROFILE_DELETE_FAILED" })
    expect(event.outcome).not.toBe("succeeded")
    expect(event.error.code).toBe("PROFILE_DELETE_FAILED")
    expect(event.detail.cause).toBe("profile-delete-failed")
  })
})

describe("H74-6 blocking evidence wins over a success claim", () => {
  test("connect success with a login wall files blocked-login", () => {
    const event = sanitizeBugEvent({ site: "deepseek",
      operation: "connect", stage: "login-state",
      outcome: "succeeded",
      detail: { authState: "login-wall", gate: "deepseek-login" } })
    expect(event.outcome).toBe("blocked")
    expect(event.error.code).toBe("BROWSER_LOGIN_REQUIRED")
    expect(event.detail.cause).toBe("login-required")
    expect(event.detail.innerStage).toBe("gate-login")
    expect(event.detail.nextAction)
      .toBe("sign-in-manually-in-site-tab")
    expect(siteVerdictOf([event], "deepseek").state)
      .toBe("blocked-login")
  })

  test("observed login-state record is not a working success", () => {
    const event = sanitizedBugRecord("duckai",
      { step: "login-state", outcome: "observed",
        authState: "login-wall" })
    expect(event.outcome).toBe("blocked")
    expect(siteVerdictOf([event], "duckai").state)
      .toBe("blocked-login")
  })

  test("chat success with failed step / counted failure files failed", () => {
    const step = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "completion", outcome: "succeeded",
      retry: { dispatched: true }, detail: { stepOutcome: "failed" } })
    expect(step.outcome).toBe("failed")
    expect(step.error.code).toBe("BROWSER_OPERATION_FAILED")
    expect(siteVerdictOf([step], "duckai").state).not.toBe("working")
    const counted = sanitizeBugEvent({ site: "duckai",
      operation: "chat", stage: "completion", outcome: "succeeded",
      retry: { dispatched: true },
      counts: { chatFailed: 1, err: 1, failures: 1 } })
    expect(counted.outcome).toBe("failed")
    expect(siteVerdictOf([counted], "duckai").state)
      .not.toBe("working")
  })

  test("challenge/quota/Terms evidence on success files blocked", () => {
    const challenge = sanitizeBugEvent({ site: "duckai",
      operation: "connect", stage: "connect-clearance",
      outcome: "succeeded", page: { challenge: true },
      detail: { challengeKind: "visible-interactive",
        gate: "duck-challenge" } })
    expect(challenge.outcome).toBe("blocked")
    expect(challenge.detail.cause).toBe("human-verification")
    expect(challenge.detail.innerStage).toBe("gate-challenge")
    const quota = sanitizeBugEvent({ site: "gemma",
      operation: "chat", stage: "completion", outcome: "succeeded",
      retry: { dispatched: true },
      detail: { authState: "guest-quota", quotaGate: "guest" } })
    expect(quota.outcome).toBe("blocked")
    expect(quota.detail.cause).toBe("quota")
    const terms = sanitizeBugEvent({ site: "arena",
      operation: "connect", stage: "terms-gate",
      outcome: "succeeded", detail: { termsGate: true } })
    expect(terms.outcome).toBe("blocked")
    expect(terms.detail.cause).toBe("terms-required")
    expect(terms.detail.innerStage).toBe("gate-terms")
  })

  test("a cleared gate / signed-in success still succeeds", () => {
    const cleared = sanitizeBugEvent({ site: "arena",
      operation: "connect", stage: "terms-gate",
      outcome: "succeeded",
      detail: { gate: "arena-terms", gateOutcome: "cleared-by-owner",
        termsOutcome: "accepted-by-owner" } })
    expect(cleared.outcome).toBe("succeeded")
    expect(cleared.error).toBeNull()
    const signedIn = sanitizeBugEvent({ site: "duckai",
      operation: "connect", stage: "login-state",
      outcome: "succeeded", detail: { authState: "signed-in" } })
    expect(signedIn.outcome).toBe("succeeded")
    expect(siteVerdictOf([signedIn], "duckai").state).toBe("working")
  })

  test("read-back of a stored contradictory success stays blocked", () => {
    const stored = sanitizeBugEvent({ site: "deepseek",
      operation: "connect", stage: "login-state",
      outcome: "succeeded", detail: { authState: "login-wall" } })
    const reread = sanitizeBugEvent(JSON.parse(JSON.stringify(stored)))
    expect(reread.outcome).toBe("blocked")
    expect(reread.error.code).toBe("BROWSER_LOGIN_REQUIRED")
  })
})
