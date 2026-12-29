// Cycle 79 fixer lane B regressions (H78-4, H78-9).
//
// H78-4: siteGuidance's resend-invitation detector only knew
// "nothing dispatched" / "then send again" / "try again", so beside
// a proven dispatch stamp the provider still served guidance saying
// "nothing was sent. Shorten the prompt and retry"
// (BROWSER_COMPOSER_MISMATCH), bare "then retry", "send it again",
// "send a new message", "resend with a spill descriptor" and
// "nothing was clicked/edited/opened or dispatched" -- a duplicate
// -send invitation for a turn already in the site tab. A producer
// nextStep claiming the same was also appended verbatim beside the
// do-not-resend replacement. Negated safety wording and the two
// checkpoint-resume codes keep their precise guidance.
//
// H78-9: the icacls ACL fallback dropped WDAC (change permissions)
// and WO (take ownership) grants, so a broad-principal takeover
// grant classified as no write rule at all while the PowerShell
// path (ChangePermissions/TakeOwnership) flagged it. WDAC/WO/MA
// are write-class now, and an icacls rights token outside the
// closed vocabulary fails closed instead of being dropped.
// Fixture evidence only; no live site/browser/Windows claim.
import { describe, expect, test } from "bun:test"
import { siteGuidance } from "../../src/browser/provider.mjs"
import {
  classifyWindowsAcl, parseIcaclsAcl, windowsAclIssues
} from "../../src/browser/local-text.mjs"

const stamped = (code, stamps = {}) =>
  Object.assign(new Error(`${code}: failed`), stamps)

describe("H78-4 dispatched guidance never claims nothing was sent / retry", () => {
  const inviting = [
    // "nothing was sent ... and retry" (the reported shape)
    "BROWSER_COMPOSER_MISMATCH",
    // bare "then retry"
    "BROWSER_CHAT_NOT_EMPTY", "BROWSER_TRANSCRIPT_TOO_LARGE",
    "ONE_BROWSER_WINDOW_BUDGET", "ONE_BROWSER_WINDOW_CLOSE_FAILED",
    "ONE_BROWSER_TAB_BUDGET",
    // "retry with a supported model"
    "BROWSER_TOOL_CALL_REQUIRED",
    // "nothing was sent, cleared or detached"
    "BROWSER_DISCOVERY_WOULD_DISTURB",
    // "nothing was clicked or dispatched"
    "BROWSER_ARENA_WRONG_SECTION",
    "BROWSER_ARENA_SECTION_UNKNOWN",
    // "nothing was edited, cleared or dispatched ... send again"
    "BROWSER_COMPOSER_NOT_EMPTY",
    // "No browser message was sent ... send it again"
    "BROWSER_TOOL_RESULT_TOO_LARGE",
    "BROWSER_TOOL_SCHEMA_INVALID", "BROWSER_TOOL_HISTORY_INVALID",
    "BROWSER_TOOL_RESULT_INVALID",
    // "no tool schemas were sent ... send a new message"
    "BROWSER_TOOL_OPT_IN_REQUIRED", "BROWSER_TOOL_TEST_FAILED",
    // "and send again" without "then"
    "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
    // "resend with a spill descriptor"
    "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
    // "send the same turn again" outside the resume codes
    "BROWSER_SESSION_EXPIRED", "BROWSER_PREFLIGHT_OFF_SITE",
    // "nothing was opened or dispatched"
    "EXISTING_BROWSER_SITE_INVALID",
    // "Send or clear it manually ... nothing was edited or discarded"
    "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY"
  ]
  test("every inviting guidance is replaced beside a dispatch stamp", () => {
    for (const code of inviting) {
      const text = siteGuidance(code, "deepseek", stamped(code, {
        dispatchAttempted: true, innerStage: "stage-x" }))
      expect(text, code).toContain("already dispatched")
      expect(text, code).toContain("inner stage stage-x")
      expect(text, code).toContain("do not resend")
      expect(text, code).not.toContain("nothing was sent")
      expect(text, code).not.toContain("nothing was dispatched")
      expect(text, code).not.toMatch(/\b(?:then|and) retry\b/)
    }
  })

  test("uncertain stamp gets the unknown replacement, never retry", () => {
    for (const code of ["BROWSER_COMPOSER_MISMATCH",
      "BROWSER_CHAT_NOT_EMPTY", "BROWSER_TOOL_RESULT_TOO_LARGE"]) {
      const text = siteGuidance(code, "duckai", stamped(code, {
        dispatchUncertain: true, innerStage: "stage-x" }))
      expect(text, code).toContain("dispatch state of this turn is unknown")
      expect(text, code).toContain("do not resend")
      expect(text, code).not.toContain("nothing was sent")
    }
  })

  test("proven not-dispatched and unstamped guidance is unchanged", () => {
    expect(siteGuidance("BROWSER_COMPOSER_MISMATCH", "deepseek",
      stamped("BROWSER_COMPOSER_MISMATCH", { notDispatched: true })))
      .toContain("nothing was sent. Shorten the prompt and retry.")
    expect(siteGuidance("BROWSER_CHAT_NOT_EMPTY", "deepseek"))
      .toContain("then retry.")
    expect(siteGuidance("BROWSER_NETWORK_DNS_FAILED", "duckai"))
      .toContain("DNS name resolution failed")
    expect(siteGuidance("BROWSER_NETWORK_DNS_FAILED", "duckai",
      stamped("BROWSER_NETWORK_DNS_FAILED", { notDispatched: true })))
      .toContain("DNS name resolution failed")
  })

  test("network and invisible-captcha early returns yield to dispatch truth", () => {
    const network = siteGuidance("BROWSER_NETWORK_DNS_FAILED", "duckai",
      stamped("BROWSER_NETWORK_DNS_FAILED", {
        dispatchAttempted: true, innerStage: "page-load" }))
    expect(network).toContain("already dispatched")
    expect(network).toContain("inner stage page-load")
    expect(network).toContain("do not resend")
    const captcha = siteGuidance("BROWSER_CAPTCHA_REQUIRED", "duckai",
      stamped("BROWSER_CAPTCHA_REQUIRED", {
        dispatchAttempted: true, challengeKind: "invisible-token",
        innerStage: "challenge-wait" }))
    expect(captcha).toContain("already dispatched")
    expect(captcha).not.toContain("nothing was dispatched")
    // Unstamped, the precise invisible-token guidance stands.
    expect(siteGuidance("BROWSER_CAPTCHA_REQUIRED", "duckai",
      stamped("BROWSER_CAPTCHA_REQUIRED",
        { challengeKind: "invisible-token" })))
      .toContain("invisible hCaptcha token")
  })

  test("a resend-inviting producer nextStep is not appended verbatim", () => {
    for (const nextStep of ["nothing was sent, retry now",
      "then send again", "clear it and resend the turn"]) {
      const text = siteGuidance("BROWSER_TURN_UNCERTAIN", "deepseek",
        stamped("BROWSER_TURN_UNCERTAIN", {
          dispatchAttempted: true, innerStage: "stage-x", nextStep }))
      expect(text, nextStep).not.toContain(nextStep)
      expect(text, nextStep).toContain("will not be replayed")
    }
    // A precise safe nextStep still rides the replacement.
    const safe = siteGuidance("BROWSER_COMPOSER_MISMATCH", "deepseek",
      stamped("BROWSER_COMPOSER_MISMATCH", {
        dispatchAttempted: true, innerStage: "composer-check",
        nextStep: "do-not-resend: reconcile from tab evidence" }))
    expect(safe).toContain("inner stage composer-check")
    expect(safe).toContain("reconcile from tab evidence")
  })

  test("negated safety and checkpoint-resume guidance is kept", () => {
    // "do not resend ... will not retry" is precise and safe.
    expect(siteGuidance("BROWSER_RATE_LIMITED", "deepseek",
      stamped("BROWSER_RATE_LIMITED", { dispatchAttempted: true })))
      .toContain("do not resend")
    // "Nothing is bypassed or retried automatically ... will not retry"
    expect(siteGuidance("BROWSER_ACCESS_DENIED", "deepseek",
      stamped("BROWSER_ACCESS_DENIED", { dispatchAttempted: true })))
      .toContain("403")
    // "nothing was resent" is truthful beside a single dispatch.
    expect(siteGuidance("ARENA_COMPLETION_UNPROVEN", "arena",
      stamped("ARENA_COMPLETION_UNPROVEN", { dispatchAttempted: true })))
      .toContain("nothing was resent")
    // Checkpoint resume / reconcile-from-evidence protocol wording.
    for (const stamps of [{ dispatchAttempted: true },
      { dispatchUncertain: true }]) {
      expect(siteGuidance("BROWSER_STALL_PAUSED_RESUMABLE", "arena",
        stamped("BROWSER_STALL_PAUSED_RESUMABLE", stamps)))
        .toContain("durable checkpoint")
      expect(siteGuidance("BROWSER_HOST_TURN_TIMEOUT", "arena",
        stamped("BROWSER_HOST_TURN_TIMEOUT", stamps)))
        .toContain("reconcile from evidence")
    }
  })
})

describe("H78-9 icacls WDAC/WO takeover grants are write-class", () => {
  const parse = (line) => parseIcaclsAcl(line, "C:\\Temp\\target")

  test("WDAC and WO alone prove a broad write rule, both shapes", () => {
    for (const rights of ["WDAC", "WO", "MA"]) {
      for (const line of [
        `C:\\Temp\\target Everyone:(OI)(CI)(${rights})`,
        `C:\\Temp\\target Everyone:(OI)(CI)${rights}`,
        `C:\\Temp\\target BUILTIN\\Users:(OI)(CI)(RD,${rights})`
      ]) {
        const { rules } = parse(line)
        expect(rules, line).toHaveLength(1)
        expect(rules[0], line).toMatchObject({
          type: "Allow", rights: "Write", propagation: "None" })
      }
    }
    expect(parse("C:\\Temp\\target Everyone:(OI)(CI)(WDAC)")
      .rules[0].sid).toBe("S-1-1-0")
    expect(parse("C:\\Temp\\target BUILTIN\\Users:(OI)(CI)(WO)")
      .rules[0].sid).toBe("S-1-5-32-545")
  })

  test("broad WDAC/WO classifies writable-by-others end to end", () => {
    for (const rights of ["WDAC", "WO"]) {
      const entry = parse(
        `C:\\Temp\\target Everyone:(OI)(CI)(${rights})`)
      const issues = windowsAclIssues(["C:\\Temp\\target"], {
        platform: "win32", runImpl: () => [entry] })
      expect(issues.get("C:\\Temp\\target"), rights)
        .toEqual(["acl-unverified", "acl-writable-by-others"])
    }
    // Numeric MAXIMUM_ALLOWED mask is write-class on the
    // PowerShell path too; generic read/execute stay clean.
    const me = "S-1-5-21-1000-2000-3000-1001"
    const base = { ownerSid: me, currentUserSid: me }
    const allow = (rights) => [{ sid: "S-1-1-0", type: "Allow",
      rights, propagation: "None" }]
    expect(classifyWindowsAcl({ ...base, rules: allow("33554432") }))
      .toEqual(["acl-writable-by-others"])
    expect(classifyWindowsAcl({ ...base,
      rules: allow("ChangePermissions") }))
      .toEqual(["acl-writable-by-others"])
    expect(classifyWindowsAcl({ ...base,
      rules: allow("TakeOwnership") }))
      .toEqual(["acl-writable-by-others"])
  })

  test("known read-only rights stay dropped; unknown tokens fail closed", () => {
    for (const rights of ["R", "RX", "RD", "RA", "REA", "RC", "X",
      "S", "GR", "GE", "AS", "N"]) {
      expect(parse(`C:\\Temp\\target Everyone:(OI)(CI)(${rights})`)
        .rules, rights).toEqual([])
    }
    expect(parse("C:\\Temp\\target Everyone:(OI)(CI)(RD,RA,REA,RC,S)")
      .rules).toEqual([])
    expect(parse("C:\\Temp\\target Everyone:(OI)(CI)RX").rules)
      .toEqual([])
    // A token outside the closed icacls vocabulary is unproven
    // evidence, never a silently dropped ACE.
    expect(parse("C:\\Temp\\target Everyone:(OI)(CI)(ZZ)").rules)
      .toHaveLength(1)
    // Deny and inherit-only takeover grants keep their shape and
    // still grant nothing on the object itself.
    expect(parse("C:\\Temp\\target Everyone:(DENY)(WDAC)").rules)
      .toEqual([{ sid: "S-1-1-0", type: "Deny", rights: "Write",
        propagation: "None" }])
    expect(parse("C:\\Temp\\target Everyone:(OI)(CI)(IO)(WO)").rules)
      .toEqual([{ sid: "S-1-1-0", type: "Allow", rights: "Write",
        propagation: "InheritOnly" }])
  })
})
