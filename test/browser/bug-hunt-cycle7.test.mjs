// Bug-hunt cycle 7, findings C9, C3, C5 and C2.
//
// C9: the lossy-integer guard in scanJsonText only matched plain
// integer literals, so 9007199254740993.0 and 9.007199254740993e15
// bypassed it and dispatched a silently rounded number. The scan
// now compares the literal's exact decimal value against the
// double's shortest re-serialization, whatever notation wrote it.
// C3: safeFailure masked every precise code as CAPTCHA/CANCELLED
// whenever the ambient challengeWaiting/hostAborted flags rode the
// error. A precise known code now wins; the flags only name the
// cause for timing-only or unknown codes.
// C5: Arena routing read a challenge gate by page count, so a
// closed challenged window failed routing as a live captcha
// forever. Only a still-open gate page (or a paused challenge
// tracker) counts, matching profileActivity.
// C2: patternIsSafe deemed four competing stars safe; ^a*a*a*a*b$
// over a 256-char value takes seconds and the value cap is 4096.
// Three or more competing flexible quantifiers now escalate, while
// separator-broken and disjoint-alphabet patterns still validate.
import { test, expect } from "bun:test"
import { randomUUID } from "node:crypto"
import {
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE, normalizeToolRequest,
  parseSiteToolCall
} from "../../src/browser/tool-calls.mjs"
import { safeFailure } from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { validateToolArguments }
  from "../../src/browser/agent-guards.mjs"

const tools = [{
  type: "function",
  function: {
    name: "run_shell",
    description: "Run one shell command.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout: { type: "number" }
      },
      required: ["command"],
      additionalProperties: false
    }
  }
}]
const policy = () => normalizeToolRequest({ tools })
const envelope = (body) =>
  `${TOOL_CALL_OPEN}\n${body}\n${TOOL_CALL_CLOSE}`
const callWithTimeout = (literal) => envelope(
  `{"name":"run_shell","arguments":{"command":"id","timeout":${literal}}}`)

test("C9: .0 and exponent notation cannot bypass the lossy guard", () => {
  const p = policy()
  for (const literal of [
    "9007199254740993", // plain unsafe integer (already refused)
    "9007199254740993.0", // same integer, decimal notation
    "9.007199254740993e15", // same integer, exponent notation
    "9007199254740992.0", // beyond MAX_SAFE_INTEGER, any notation
    "1e21", "-1.0e21",
    "1.0000000000000001", // silently re-serializes as 1
    "123456789.123456789", // silently re-serializes rounded
    "-0", "-0.0", "1e-999", // sign/underflow rewrites to 0
    "1e999" // non-finite, would re-serialize as null
  ]) {
    expect(() => parseSiteToolCall(callWithTimeout(literal), p),
      literal).toThrow("BROWSER_TOOL_CALL_INVALID")
  }
  // Legit values keep dispatching exactly: round-tripping decimals
  // and safe integers in any notation.
  for (const [literal, value] of [
    ["1.0", 1], ["1e3", 1000], ["2.5e-1", 0.25], ["0.1", 0.1],
    ["1.50", 1.5], ["0", 0], ["0.0", 0], ["0e5", 0],
    ["9007199254740991", 9007199254740991],
    ["9007199254740991.0", 9007199254740991],
    ["3.141592653589793", 3.141592653589793],
    ["5e-324", 5e-324], ["-42.25", -42.25]
  ]) {
    const parsed = parseSiteToolCall(callWithTimeout(literal), p)
    expect(JSON.parse(parsed.function.arguments).timeout, literal)
      .toBe(value)
  }
})

test("C3: precise codes survive ambient challenge/abort flags", () => {
  const flagged = (code, flags) => {
    const error = new Error(`${code}: precise detail`)
    Object.assign(error, flags)
    return error
  }
  for (const code of [
    "BROWSER_LAYOUT_CHANGED", "BROWSER_LOGIN_REQUIRED",
    "BROWSER_RATE_LIMITED", "BROWSER_SITE_ERROR",
    "BROWSER_TURN_UNCERTAIN", "BROWSER_MODEL_UNAVAILABLE",
    "BROWSER_STALL_PAUSED_RESUMABLE", "BROWSER_MAPPING_REQUIRED",
    "ARENA_TERMS_HUMAN_CHOICE_REQUIRED"
  ]) {
    expect(safeFailure(flagged(code, { challengeWaiting: true })), code)
      .toBe(code)
    expect(safeFailure(flagged(code, { hostAborted: true })), code)
      .toBe(code)
    expect(safeFailure(flagged(code,
      { challengeWaiting: true, hostAborted: true })), code).toBe(code)
  }
  // Timing-only codes name no cause: the flags still name it.
  expect(safeFailure(flagged("BROWSER_UI_TIMEOUT",
    { challengeWaiting: true }))).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(safeFailure(flagged("BROWSER_HOST_TURN_TIMEOUT",
    { hostAborted: true }))).toBe("BROWSER_CANCELLED")
  // C32-8 (cycle 33): queue timeout and cancellation name their
  // own cause and inner stage, so an ambient challenge flag no
  // longer masks them as CAPTCHA.
  expect(safeFailure(flagged("BROWSER_CANCELLED",
    { challengeWaiting: true }))).toBe("BROWSER_CANCELLED")
  expect(safeFailure(flagged("BROWSER_QUEUE_TIMEOUT",
    { challengeWaiting: true }))).toBe("BROWSER_QUEUE_TIMEOUT")
  // Unknown errors: flags map exactly as before (queued behind a
  // waiting challenge is the challenge, never a bare cancellation).
  const queued = new Error("The operation was aborted due to timeout")
  queued.name = "TimeoutError"
  Object.assign(queued, { hostAborted: true, challengeWaiting: true })
  expect(safeFailure(queued)).toBe("BROWSER_CAPTCHA_REQUIRED")
  const aborted = new Error("The operation was aborted")
  aborted.name = "AbortError"
  Object.assign(aborted, { hostAborted: true })
  expect(safeFailure(aborted)).toBe("BROWSER_CANCELLED")
  expect(safeFailure(new Error("BROWSER_CAPTCHA_REQUIRED: solve it")))
    .toBe("BROWSER_CAPTCHA_REQUIRED")
})

test("C5: closed challenge-gate pages are not a live Arena challenge", async () => {
  const runtime = new BrowserRuntime("arena", { selectors: {
    composer: "#composer", send: "#send", newChat: "#new",
    assistant: ".answer", busy: ".busy", modelSelect: "#model" } })
  const profile = randomUUID()
  const scope = { site: "arena", mode: "chat", modality: "text",
    provider: null }
  const id = "ui2-" + "a".repeat(32)
  const models = new Map([[id, { id, name: "model-a",
    value: "model-a", scope, identity: { ...scope, value: "model-a" } }]])
  Object.defineProperty(models, "catalogue",
    { value: { complete: true, scope } })
  const decide = () => runtime.arenaRoutingDecision(profile, {
    model: id,
    messages: [{ role: "user", content: "hello" }],
    metadata: { maxrouter: { arenaSection: "text" } }
  }, { key: null, agent: "", model: id }, null)
  try {
    runtime.cacheCatalogue(profile, models)
    expect(decide().dispatchAllowed).toBe(true)
    // The challenged window closed: stale gate evidence must not
    // fail routing as a perpetual live captcha.
    runtime.challengeGates.set(profile, {
      pages: new Set([{ isClosed: () => true }]), since: Date.now() })
    expect(decide().code).not.toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(decide().dispatchAllowed).toBe(true)
    // A page whose state cannot be read proves no live challenge.
    runtime.challengeGates.set(profile, {
      pages: new Set([{ isClosed: () => { throw new Error("gone") } }]),
      since: Date.now() })
    expect(decide().dispatchAllowed).toBe(true)
    // A still-open challenged page fails closed with the exact
    // next step.
    runtime.challengeGates.set(profile, {
      pages: new Set([{ isClosed: () => false }]), since: Date.now() })
    const blocked = decide()
    expect(blocked.dispatchAllowed).toBe(false)
    expect(blocked.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(blocked.reason).toContain("solve it yourself")
  } finally { await runtime.dispose() }
})

test("C2: competing flexible quantifiers escalate, legit patterns run", () => {
  const check = (pattern, value) => validateToolArguments(
    { type: "object",
      properties: { s: { type: "string", pattern } } },
    { s: value }).status
  for (const pattern of [
    "^a*a*a*a*b$", "^a*a*a*b$", "^a?a?a?b$", "^.*.*.*b$",
    "^a*aa*aa*b$", "^\\w*\\w*\\w*b$", "^[^b]*[^b]*[^b]*b$",
    "^a{0,100}a{0,100}a{0,100}b$", "^(?<x>a+)\\k<x>$",
    "^a*a*a*a*a*a*a*a*b$" // already escalated before this cycle
  ]) {
    expect(check(pattern, "a".repeat(64)), pattern).toBe("escalate")
  }
  for (const [pattern, value] of [
    ["^[a-z][a-z0-9-]*$", "abc-1"],
    ["^(ab)+$", "abab"],
    ["^(\\d{3}-){2}\\d{4}$", "123-456-7890"],
    ["^(?<word>ab)+$", "abab"],
    ["^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", "a@b.co"],
    ["^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$",
      "a.b@mail.example.com"],
    ["^\\d+\\.\\d+\\.\\d+$", "1.20.3"],
    ["^[a-z]*[0-9]*[a-z]*$", "abc123def"],
    ["^colou?r$", "color"],
    ["^\\d{4}-\\d{2}-\\d{2}$", "2026-12-25"],
    ["^a*a*b$", "aaab"],
    ["^\\+?[0-9 ()-]{7,20}$", "+1 (555) 010-2030"],
    ["^[\\w.+-]+@[\\w-]+\\.[\\w.]+$", "a.b+x@mail.example.com"],
    ["^x{2,4}y$", "xxxy"],
    ["^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
      "123e4567-e89b-42d3-a456-426614174000"],
    ["^(foo|bar|baz)$", "bar"]
  ]) {
    expect(check(pattern, value), pattern).toBe("valid")
  }
  // A mismatching value under a legit pattern is still invalid,
  // proving the pattern actually ran instead of escalating.
  expect(check("^[a-z][a-z0-9-]*$", "ABC")).toBe("invalid")
})
