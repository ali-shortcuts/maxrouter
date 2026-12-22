import { describe, test, expect } from "bun:test"
import {
  chatRefusalTerminal, chatRefusalVetoesCompletion, diagnoseTurn
} from "../../src/browser/ui.mjs"
import {
  CANDIDATE_MAPS, CANDIDATE_EVIDENCE_KEYS, evaluateCandidateMapping
} from "../../src/browser/sites.mjs"

// Overnight sites/drivers audit (fixture-only, no live dispatch).
describe("Duck refusal ordering: an earlier ok never silences a later refusal", () => {
  // Shape: an auxiliary chat-shaped POST answers 200 after dispatch,
  // then the real chat POST is refused once (418) and the client
  // never retries. refusalsSinceOk/lastOkAt are the observer's own
  // ordering facts; the refusal is current, so it must fail precise
  // (busy+no-answer after the recovery window, idle after silence),
  // veto a partial final, and diagnose as site-http-refusal.
  const auxOkThenRefusal = {
    requests: 2, posts: 2, ok: 1, refusals: 1, refusalsSinceOk: 1,
    failed: 0, lastOkAt: 1_000, lastRefusalAt: 2_000,
    lastRequestAt: 2_000, lastRefusalStatus: 418, lastStatus: 418
  }
  test("busy parked Stop + no answer: terminal after recovery window", () => {
    expect(chatRefusalTerminal(auxOkThenRefusal,
      { busy: true, answerCount: 0, expectedAnswers: 0, now: 21_999 }))
      .toBe(false)
    expect(chatRefusalTerminal(auxOkThenRefusal,
      { busy: true, answerCount: 0, expectedAnswers: 0, now: 22_000 }))
      .toBe(true)
  })
  test("idle + no answer: terminal after silence, partial never final", () => {
    expect(chatRefusalTerminal(auxOkThenRefusal,
      { busy: false, answerCount: 0, expectedAnswers: 0, now: 8_000 }))
      .toBe(true)
    expect(chatRefusalVetoesCompletion(auxOkThenRefusal)).toBe(true)
    expect(diagnoseTurn({ net: auxOkThenRefusal, ans: 0, expected: 0 }))
      .toBe("site-http-refusal")
  })
  test("a success AFTER the refusal still cancels (token-refresh recovery)", () => {
    const recovered = { ...auxOkThenRefusal, ok: 1, refusalsSinceOk: 0,
      lastOkAt: 3_000, lastStatus: 200 }
    expect(chatRefusalTerminal(recovered,
      { busy: false, answerCount: 0, expectedAnswers: 0, now: 99_000 }))
      .toBe(false)
    expect(chatRefusalVetoesCompletion(recovered)).toBe(false)
  })
})

describe("candidate catalogue arithmetic must be internally consistent", () => {
  const bundle = (catalogue) => ({
    evidenceSource: "owner-machine-isolated-browser",
    evidence: Object.fromEntries(
      CANDIDATE_EVIDENCE_KEYS.g4f.map((key) => [key, true])),
    selectors: { ...CANDIDATE_MAPS.g4f.selectors },
    locators: CANDIDATE_MAPS.g4f.locators.map(
      ({ slot, role, label, scope, uniqueness }) =>
        ({ slot, role, label, scope, uniqueness })),
    catalogue,
    challenge: { kind: "ai-dialog", state: "human-cleared",
      driverAction: "human-wait", dispatchedTurnResent: false },
    gates: { "ai-dialog": "human-cleared" }
  })
  const base = { entries: 122, selectable: 100, duplicateExact: 22,
    duplicateConflicting: 0,
    duplicateHandling: "dedupe-exact-fail-conflicting",
    disabledSemanticsProven: true, checkedSemanticsProven: true }
  test("consistent counts stay ready-for-review only", () => {
    const verdict = evaluateCandidateMapping("g4f", bundle(base))
    expect(verdict.readyForReviewedMapChange).toBe(true)
    expect(verdict.dispatch).toBe("fail-closed")
  })
  test("duplicateExact beyond entries can never be ready", () => {
    const verdict = evaluateCandidateMapping("g4f",
      bundle({ ...base, duplicateExact: 500 }))
    expect(verdict.readyForReviewedMapChange).toBe(false)
    expect(verdict.rejected.join(" ")).toContain("duplicate")
  })
  test("selectable + exact duplicates beyond entries can never be ready", () => {
    const verdict = evaluateCandidateMapping("g4f",
      bundle({ ...base, selectable: 110, duplicateExact: 22 }))
    expect(verdict.readyForReviewedMapChange).toBe(false)
    expect(verdict.rejected.join(" ")).toContain("duplicate")
  })
})
