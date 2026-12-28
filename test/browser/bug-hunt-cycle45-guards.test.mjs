import { test, expect } from "bun:test"
import {
  applyTierResult, createClaim, markerFailedOf,
  modelTestCapabilityFlags, parseClaims, serializeClaims
} from "../../src/browser/model-tests.mjs"
import { classifySiteToolResponse }
  from "../../src/browser/tool-calls.mjs"
import { detectProseActionClaim }
  from "../../src/browser/agent-guards.mjs"

// Cycle 45 fixer A (cycle 44 hunter H44-1, H44-4, H44-5, H44-6):
// H44-1 a recorded L4 marker failure lived only in the bounded
// 32-entry claim history, so enough lower-tier refreshes evicted
// it and the claim read as merely untested — an owner opt-in
// could silently re-enable tools the marker test just disproved.
// H44-4 the bracketed-token regex partitioned long space runs
// among adjacent whitespace quantifiers ("[[" + 16k spaces + a
// marker name took ~4.7s on untrusted site text).
// H44-5 the prose-claim scan recompiled dozens of Persian token
// RegExp objects for every sentence.
// H44-6 marker/range scans were quadratic (linear quoted-range
// search per occurrence, nested occurrence dedupe), so a few
// hundred KB of marker-dense answer took seconds to classify.

const NOW = 1_800_000_000_000
const KEY = { site: "duckai", model: "model-a", auth: "guest" }

function claimThroughL3() {
  let claim = createClaim(KEY, { now: NOW })
  for (let level = 0; level <= 3; level++)
    claim = applyTierResult(claim,
      { level, status: "pass", evidence: {} }, { now: NOW })
  return claim
}

test("H44-1: L4 marker failure survives history eviction by refreshes", () => {
  let claim = applyTierResult(claimThroughL3(),
    { level: 4, status: "fail", code: "MODEL_TEST_MARKER_FAILED" },
    { now: NOW })
  expect(markerFailedOf(claim, { now: NOW })).toBe(true)
  // Far more than the 32-entry history bound of lower-tier refreshes.
  for (let i = 0; i < 80; i++)
    claim = applyTierResult(claim,
      { level: 0, status: "pass", evidence: {} }, { now: NOW })
  expect(claim.history.length).toBe(32)
  expect(claim.history.some(
    (entry) => entry.level === 4 && entry.status === "fail")).toBe(false)
  // The failure is latched outside the evictable history: opt-in
  // eligibility (failed: true) must not come back.
  expect(markerFailedOf(claim, { now: NOW })).toBe(true)
  expect(modelTestCapabilityFlags(claim, { now: NOW }).failed).toBe(true)
  // And it persists through the durable claim store round-trip.
  const restored = parseClaims(serializeClaims([claim], { now: NOW }),
    { now: NOW })[0]
  expect(markerFailedOf(restored, { now: NOW })).toBe(true)
})

test("H44-1: only an L4 pass clears the marker failure latch", () => {
  let claim = applyTierResult(claimThroughL3(),
    { level: 4, status: "fail", code: "MODEL_TEST_MARKER_FAILED" },
    { now: NOW })
  // A blocked (inconclusive) retest does not erase the disproof.
  claim = applyTierResult(claim,
    { level: 4, status: "blocked", code: "BROWSER_RATE_LIMITED" },
    { now: NOW })
  expect(markerFailedOf(claim, { now: NOW })).toBe(true)
  claim = applyTierResult(claim,
    { level: 4, status: "pass", evidence: {} }, { now: NOW })
  expect(markerFailedOf(claim, { now: NOW })).toBe(false)
  expect(modelTestCapabilityFlags(claim, { now: NOW }).failed)
    .toBeUndefined()
})

test("H44-1: legacy claim without the latch derives it from history", () => {
  const claim = applyTierResult(claimThroughL3(),
    { level: 4, status: "fail", code: "MODEL_TEST_MARKER_FAILED" },
    { now: NOW })
  const legacy = { ...claim }
  delete legacy.markerFailure
  expect(markerFailedOf(legacy, { now: NOW })).toBe(true)
  // The next write persists the derived latch durably.
  let migrated = legacy
  for (let i = 0; i < 40; i++)
    migrated = applyTierResult(migrated,
      { level: 0, status: "pass", evidence: {} }, { now: NOW })
  expect(markerFailedOf(migrated, { now: NOW })).toBe(true)
  // A corrupt latch record fails closed, never reads as untested.
  expect(markerFailedOf(
    { ...claim, markerFailure: { at: "soon" } }, { now: NOW })).toBe(true)
})

const POLICY = { enabled: true, required: false, tools: [] }
const timed = (fn) => {
  const start = performance.now()
  const result = fn()
  return { result, ms: performance.now() - start }
}

test("H44-4: bracketed-token scan is linear in long space runs", () => {
  // Was ~4.7s at 16k spaces (quadratic partitioning); 32k spaces
  // would have been ~19s. Generous bound, still catches the class.
  const { result, ms } = timed(() => classifySiteToolResponse(
    "[[" + " ".repeat(32_000) + "MAXROUTER_TOOL_CALL", POLICY))
  expect(result.kind).toBe("text")
  expect(ms).toBeLessThan(2_000)
  const padded = timed(() => classifySiteToolResponse(
    "[[MAXROUTER_TOOL_CALL" + " ".repeat(32_000) + "]]"
    + ' {"name":"x"}', POLICY))
  expect(padded.result.kind).toBe("repair")
  expect(padded.ms).toBeLessThan(2_000)
})

test("H44-4: bracketed drift shapes still classify exactly", () => {
  for (const text of [
    "[[MAXROUTER-TOOL-CALL]] {\"name\":\"x\"}",
    "[[ MAXROUTER_TOOL_CALL ]] {\"name\":\"x\"}",
    "&lsqb;&lsqb;MAXROUTER_TOOL_CALL&rsqb;&rsqb; {\"name\":\"x\"}",
    "((MAXROUTER_TOOL_CALL)) {\"name\":\"x\"}",
    "[MAXROUTER_TOOL_CALL] {\"name\":\"x\"}",
    "[[MAXROUTER_TOOL_CALL]] {\"name\":\"x\"} [[/MAXROUTER-TOOL-CALL]]",
    "[[MAXROUTER_TOOL_CALL]] {\"name\":\"x\"} [[/MAXROUTER_TOOL_CALL]]"
  ]) {
    const classified = classifySiteToolResponse(text, POLICY)
    expect(classified.kind).toBe("repair")
  }
  // Merely discussing a generic token stays plain text.
  expect(classifySiteToolResponse(
    "the [[TOOL_CALL]] shape is documented here", POLICY).kind)
    .toBe("text")
})

test("H44-6: marker-dense answers classify in near-linear time", () => {
  // 16k quoted markers (~416k chars): the quadratic range scan
  // extrapolated to ~11s; near-linear stays well under the bound.
  const quoted = timed(() => classifySiteToolResponse(
    "> [[MAXROUTER_TOOL_CALL]]\n".repeat(16_000), POLICY))
  expect(quoted.result.kind).toBe("text")
  expect(quoted.ms).toBeLessThan(4_000)
  const near = timed(() => classifySiteToolResponse(
    "[maxrouter_tool_call] {\"name\":\"x\"}\n".repeat(16_000), POLICY))
  expect(near.result.kind).toBe("repair")
  expect(near.ms).toBeLessThan(4_000)
})

test("H44-5: prose-claim scan reuses compiled patterns, claims intact", () => {
  const { result, ms } = timed(() => detectProseActionClaim(
    "Hi there friend. ".repeat(4_800), { policy: { enabled: true } }))
  expect(result.kind).toBe("text")
  expect(ms).toBeLessThan(2_500)
  // English and Persian claims are still detected exactly.
  expect(detectProseActionClaim("I edited the file and the tests pass.",
    { policy: { enabled: true } }).kind).toBe("repair")
  expect(detectProseActionClaim(
    "\u0641\u0627\u06cc\u0644 \u0631\u0627 \u0648\u06cc\u0631\u0627\u06cc\u0634 \u06a9\u0631\u062f\u0645.",
    { policy: { enabled: true } }).kind).toBe("repair")
  expect(detectProseActionClaim("I will edit the file next.",
    { policy: { enabled: true } }).kind).toBe("text")
})
