// Bug-hunt cycle 27 fixer B regressions (cycle 26 hunter H26-2/H26-3):
// H26-3: DSH result validation runs after the website turn was
// dispatched, but its failures were bare unstamped errors, so a host
// could read them as "never sent" and resend a landed turn. Every
// post-dispatch result failure now carries dispatchAttempted:true,
// an exact innerStage and do-not-resend/check-the-thread guidance.
// H26-2: the DSH tool gate's duplicate-row signature collapsed an
// explicit tool_call:false with an absent tool_call, so contradictory
// duplicate catalogue rows resolved by row order. Explicit false now
// differs from absent/true in the signature and duplicates fail
// closed deterministically in either order, with the exact why,
// where and next step in the refusal.
// Pure bridge fixtures only; no live site/browser claim.
import { describe, expect, test } from "bun:test"
import {
  failureDescriptor, modelInfosFromCatalog, resolvedModelFromCatalog,
  resultChunks, toolUseDecision,
} from "../../integrations/deepseek-harness/bridge.ts"

const NOW = Date.now()
const HOUR = 3_600_000
const MODEL_ID = `ui2-${"a".repeat(32)}`
const flagsAt = (level) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false, expiresAt: NOW + HOUR,
})
const tools = [{ name: "read_file", parameters: { type: "object" } }]
const call = (overrides = {}) => ({
  id: "call_1", type: "function",
  function: { name: "read_file", arguments: "{}" }, ...overrides,
})

function thrown(fn) {
  try { fn() } catch (error) { return error }
  throw new Error("expected a throw")
}

describe("H26-3 post-dispatch result validation is stamped dispatched", () => {
  const cases = [
    ["empty text", { text: "  " }, "EMPTY_RESPONSE",
      "result-validation-empty-response"],
    ["unknown tool",
      { text: "", toolCall: call({ function: { name: "shell", arguments: "{}" } }) },
      "BROWSER_TOOL_CALL_NOT_ALLOWED", "result-validation-tool-not-allowed"],
    ["tool call with no schemas offered", { text: "", toolCall: call() },
      "BROWSER_TOOL_CALL_NOT_ALLOWED", "result-validation-tool-not-allowed",
      undefined],
    ["malformed arguments",
      { text: "", toolCall: call({ function: { name: "read_file", arguments: "not json" } }) },
      "BROWSER_TOOL_CALL_INVALID", "result-validation-tool-call-invalid"],
    ["non-object arguments",
      { text: "", toolCall: call({ function: { name: "read_file", arguments: "[1]" } }) },
      "BROWSER_TOOL_CALL_INVALID", "result-validation-tool-call-invalid"],
    ["blank tool-call id", { text: "", toolCall: call({ id: " " }) },
      "BROWSER_TOOL_CALL_INVALID", "result-validation-tool-call-invalid"],
    ["malformed result shape", null,
      "BROWSER_TOOL_CALL_INVALID", "result-validation-malformed-result"],
    ["malformed tool-call shape", { text: "", toolCall: { id: "call_1" } },
      "BROWSER_TOOL_CALL_INVALID", "result-validation-malformed-result"],
    ["non-string arguments",
      { text: "", toolCall: call({ function: { name: "read_file", arguments: 42 } }) },
      "BROWSER_TOOL_CALL_INVALID", "result-validation-tool-call-invalid"],
  ]
  for (const [name, result, code, innerStage, offered] of cases) {
    const offeredTools = offered === undefined && name !== "tool call with no schemas offered"
      ? tools : offered
    test(name, () => {
      const error = thrown(() => resultChunks(result, offeredTools))
      expect(error.message).toContain(code)
      expect(error.code).toBe(code)
      // Never false, never absent: the website turn already landed.
      expect(error.dispatchAttempted).toBe(true)
      expect(error.dispatchState).toBe("dispatched")
      expect(error.innerStage).toBe(innerStage)
      expect(error.nextStep).toContain("do not resend")
      expect(error.nextStep).toContain("website tab")
      const described = failureDescriptor(error)
      expect(described.code).toBe(`MAXROUTER_${code}`)
      expect(described.message).toContain(`Inner stage: ${innerStage}`)
      expect(described.message).toContain("dispatchAttempted: true")
      expect(described.message).toContain("do not resend this turn")
      expect(described.message).not.toContain("dispatchAttempted: false")
    })
  }

  test("forged Arena no-dispatch tool claim is stamped too", () => {
    const error = thrown(() => resultChunks({
      text: "", toolCall: call(),
      arenaRouting: {
        action: "fail-closed", code: "ARENA_SECTION_UNMAPPED",
        targetSection: null, dispatchAllowed: false, substitution: "none",
        announcement: null,
      },
    }, tools))
    expect(error.code).toBe("ARENA_SECTION_UNMAPPED")
    expect(error.dispatchAttempted).toBe(true)
    expect(error.innerStage).toBe("result-validation-arena-routing")
    expect(error.nextStep).toContain("do not resend")
  })

  test("a valid result still chunks exactly as before", () => {
    expect(resultChunks({ text: "Done." }, tools).at(-1))
      .toEqual({ type: "finish", reason: { kind: "stop" } })
    expect(resultChunks({ text: "", toolCall: call() }, tools).at(-1))
      .toEqual({ type: "finish", reason: { kind: "tool-calls" } })
  })

  test("descriptor guidance for stamped result codes never invites resend", () => {
    for (const code of ["EMPTY_RESPONSE", "BROWSER_TOOL_CALL_INVALID",
      "BROWSER_TOOL_CALL_NOT_ALLOWED"]) {
      const error = new Error(code)
      error.dispatchAttempted = true
      error.innerStage = "result-validation-tool-call-invalid"
      const { message } = failureDescriptor(error)
      expect(message, code).toContain("already dispatched")
      expect(message, code).toContain("do not resend this turn")
      expect(message, code).not.toContain("send a new message in this Session to resume")
    }
  })
})

describe("H26-2 contradictory duplicate rows fail closed in any order", () => {
  const l4 = (extra = {}) => ({
    id: MODEL_ID, name: "Fixture Model", modelTestFlags: flagsAt(4), ...extra,
  })

  test("explicit tool_call:false vs absent twin is ambiguous both ways", () => {
    for (const rows of [
      [l4({ tool_call: false }), l4()],
      [l4(), l4({ tool_call: false })],
    ]) {
      const decision = toolUseDecision(rows, MODEL_ID, NOW, "duckai")
      expect(decision.allowed).toBe(false)
      expect(decision.code).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
      expect(decision.innerStage).toBe("tool-gate-duplicate-catalogue-rows")
      expect(decision.nextStep).toContain("tool_call:false")
      expect(decision.nextStep).toContain("refresh the model list")
      expect(decision.nextStep).toContain("no tool schemas were sent")
    }
  })

  test("explicit false vs true twin is ambiguous both ways", () => {
    for (const rows of [
      [l4({ tool_call: false }), l4({ tool_call: true })],
      [l4({ tool_call: true }), l4({ tool_call: false })],
    ]) {
      const decision = toolUseDecision(rows, MODEL_ID, NOW, "duckai")
      expect(decision.allowed).toBe(false)
      expect(decision.code).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
    }
  })

  test("absent vs true twin is contradictory evidence, not order luck", () => {
    for (const rows of [[l4(), l4({ tool_call: true })],
      [l4({ tool_call: true }), l4()]]) {
      const decision = toolUseDecision(rows, MODEL_ID, NOW, "duckai")
      expect(decision.allowed).toBe(false)
      expect(decision.code).toBe("BROWSER_CATALOGUE_AMBIGUOUS")
    }
  })

  test("identical duplicates still agree; single rows keep prior verdicts", () => {
    expect(toolUseDecision([l4(), l4()], MODEL_ID, NOW, "duckai").allowed)
      .toBe(true)
    expect(toolUseDecision(
      [l4({ tool_call: true }), l4({ tool_call: true })],
      MODEL_ID, NOW, "duckai").allowed).toBe(true)
    const denied = toolUseDecision(
      [l4({ tool_call: false }), l4({ tool_call: false })],
      MODEL_ID, NOW, "duckai")
    expect(denied.allowed).toBe(false)
    expect(denied.code).toBe("BROWSER_TOOL_OPT_IN_REQUIRED")
    expect(toolUseDecision([l4()], MODEL_ID, NOW, "duckai").allowed).toBe(true)
    expect(toolUseDecision([l4({ tool_call: false })], MODEL_ID, NOW, "duckai"))
      .toMatchObject({ allowed: false, code: "BROWSER_TOOL_OPT_IN_REQUIRED" })
  })

  test("listing and resolution treat false-vs-absent duplicates as ambiguous", () => {
    const rows = [l4({ tool_call: false }), l4()]
    expect(modelInfosFromCatalog("maxrouter-duckai", rows, NOW, null))
      .toEqual([])
    expect(modelInfosFromCatalog("maxrouter-duckai", [...rows].reverse(), NOW, null))
      .toEqual([])
    expect(() => resolvedModelFromCatalog(
      "maxrouter-duckai", MODEL_ID, rows, NOW, null))
      .toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
    expect(() => resolvedModelFromCatalog(
      "maxrouter-duckai", MODEL_ID, [...rows].reverse(), NOW, null))
      .toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
  })

  test("refusal descriptor carries why, where and next step", () => {
    const decision = toolUseDecision(
      [l4(), l4({ tool_call: false })], MODEL_ID, NOW, "duckai")
    const error = new Error(decision.code)
    error.innerStage = decision.innerStage
    error.nextStep = decision.nextStep
    error.dispatchAttempted = false
    const { code, message } = failureDescriptor(error)
    expect(code).toBe("MAXROUTER_BROWSER_CATALOGUE_AMBIGUOUS")
    expect(message).toContain("Inner stage: tool-gate-duplicate-catalogue-rows")
    expect(message).toContain("dispatchAttempted: false")
    expect(message).toContain("Next step:")
    expect(message).toContain("tool_call:false")
  })

  test("a forged nextStep with a URL never reaches the descriptor", () => {
    const error = new Error("BROWSER_CATALOGUE_AMBIGUOUS")
    error.nextStep = "open https://private.test/?token=secret"
    expect(failureDescriptor(error).message).not.toContain("private.test")
  })
})
