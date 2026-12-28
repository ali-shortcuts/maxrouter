// Bug-hunt cycle 33 fixer B regressions (C32-2, C32-6, C32-8).
//
// C32-2: patternIsSafe ignored inline modifier groups, so (?i:a*)
// read as disjoint from A* and (?s:.*) read a newline as a chain
// separator; three competing flexible quantifiers ran on a
// model-supplied value and backtracked catastrophically. Scoped
// i/s flags now fold atom signatures where they apply.
// C32-6: sanitizedDispatchState dropped a proven dispatch when
// dispatchCount > 0 was the only stamp, forwarding no dispatch
// state for a turn that had already reached the site.
// C32-8: BROWSER_QUEUE_TIMEOUT / BROWSER_CANCELLED were masked as
// BROWSER_CAPTCHA_REQUIRED by an ambient challengeWaiting flag,
// although both codes name their own cause and next step.
// Synthetic fixtures only; no website traffic.
import { describe, expect, test } from "bun:test"
import { validateToolArguments }
  from "../../src/browser/agent-guards.mjs"
import { safeFailure, sanitizedDispatchState, siteGuidance }
  from "../../src/browser/provider.mjs"

const check = (pattern, value) => validateToolArguments(
  { type: "object",
    properties: { s: { type: "string", pattern } } },
  { s: value }).status

describe("C32-2 inline regex flags cannot bypass pattern safety", () => {
  test("case-insensitive competing quantifiers escalate", () => {
    for (const pattern of [
      "^(?i:a*)A*a*b$",
      "^(?i:[a-z]*)[A-Z]*[a-z]*b$",
      "^A*(?i:a*)a*b$",
      "^(?i:a*A*a*)$",
      "^(?i:\\x61*)A*a*b$",
      "^(?ims:a*)A*a*b$",
      "^a*(a*a*)b$" // merged group chain over two, no tail quantifier
    ]) {
      expect(check(pattern, "a".repeat(64)), pattern).toBe("escalate")
    }
  })

  test("dotAll competing quantifiers escalate", () => {
    for (const pattern of [
      "^(?s:.*)\\n.*\\n.*b$",
      "^(?s:.*\\n.*\\n.*b)$",
      "^.*(?s:.*)\\n.*b$",
      "^(?s:.*\\n.*)\\n.*b$"
    ]) {
      expect(check(pattern, "a".repeat(64)), pattern).toBe("escalate")
    }
  })

  test("scoped flags end with their group and benign patterns run", () => {
    // i applies inside the group only: A* outside stays disjoint
    // from a* inside only in spelling, so use disjoint letters.
    for (const [pattern, value] of [
      ["^(?i:abc)$", "AbC"],
      ["^(?i:[a-z]+)$", "AbC"],
      ["^(?i:a*b*)$", "AaBb"],
      ["^(?i:[a-z]*[0-9]*)$", "aB12"],
      ["^(?s:a.b)$", "a\nb"],
      ["^(?s:.*)$", "a\nb"],
      ["^a*A*a*b$", "aaAAab"],
      ["^.*\\n.*\\n.*b$", "a\nb\nb"],
      ["^(?i:a)(?-i:a)$", "Aa"],
      ["^(?-i:a)$", "a"]
    ]) {
      expect(check(pattern, value), pattern).toBe("valid")
    }
    // The pattern really ran: a mismatch is invalid, not escalate,
    // and (?-i:...) / group exit restore case sensitivity.
    expect(check("^(?i:abc)$", "abd")).toBe("invalid")
    expect(check("^(?i:a)A$", "aa")).toBe("invalid")
    expect(check("^(?i:a)A$", "aA")).toBe("valid")
    expect(check("^(?s:a.b)c.d$", "a\nbc\nd")).toBe("invalid")
  })

  test("unmodelled group prefixes escalate instead of guessing", () => {
    for (const pattern of ["^(?x:a)$", "^(?i)a$", "^(?ii:a)$",
      "^(?i-i:a)$", "^(?P<x>a)$"]) {
      expect(check(pattern, "a"), pattern).toBe("escalate")
    }
  })
})

describe("C32-6 counted dispatch alone forwards as dispatched", () => {
  test("dispatchCount > 0 with no other stamp", () => {
    for (const dispatchCount of [1, 2, 17]) {
      expect(sanitizedDispatchState({ dispatchCount }))
        .toEqual({ dispatchAttempted: true, automaticRetry: false })
    }
    // Contradictory stamps still resolve to dispatched.
    expect(sanitizedDispatchState(
      { dispatchCount: 1, dispatchAttempted: false }))
      .toEqual({ dispatchAttempted: true, automaticRetry: false })
    expect(sanitizedDispatchState(
      { dispatchCount: 1, notDispatched: true }))
      .toEqual({ dispatchAttempted: true, automaticRetry: false })
  })

  test("no proven dispatch keeps its exact prior state", () => {
    expect(sanitizedDispatchState({ dispatchCount: 0 })).toBeNull()
    expect(sanitizedDispatchState({})).toBeNull()
    expect(sanitizedDispatchState(
      { dispatchCount: 0, notDispatched: true }))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
    expect(sanitizedDispatchState({ dispatchAttempted: false }))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
    expect(sanitizedDispatchState({ dispatchCount: 1.5 })).toBeNull()
    expect(sanitizedDispatchState({ dispatchCount: "1" })).toBeNull()
  })
})

describe("C32-8 queue/cancelled keep their code over ambient challenge", () => {
  const flagged = (code, flags) =>
    Object.assign(new Error(`${code}: precise detail`), flags)

  test("exact code wins with challengeWaiting and/or hostAborted", () => {
    for (const code of ["BROWSER_QUEUE_TIMEOUT", "BROWSER_CANCELLED"]) {
      expect(safeFailure(flagged(code, { challengeWaiting: true })), code)
        .toBe(code)
      expect(safeFailure(flagged(code,
        { challengeWaiting: true, hostAborted: true })), code).toBe(code)
      expect(safeFailure(flagged(code, { hostAborted: true })), code)
        .toBe(code)
    }
    // Guidance for the preserved codes names the real next step,
    // not a challenge to solve.
    expect(siteGuidance("BROWSER_QUEUE_TIMEOUT", "duckai"))
      .toContain("nothing was dispatched")
    expect(siteGuidance("BROWSER_CANCELLED", "duckai"))
      .toContain("never replayed")
  })

  test("timing-only and unknown codes still name the challenge", () => {
    for (const code of ["BROWSER_UI_TIMEOUT",
      "BROWSER_HOST_TURN_TIMEOUT"]) {
      expect(safeFailure(flagged(code, { challengeWaiting: true })), code)
        .toBe("BROWSER_CAPTCHA_REQUIRED")
    }
    const queued = new Error("The operation was aborted due to timeout")
    queued.name = "TimeoutError"
    Object.assign(queued, { hostAborted: true, challengeWaiting: true })
    expect(safeFailure(queued)).toBe("BROWSER_CAPTCHA_REQUIRED")
  })
})
