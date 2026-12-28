// Bug-hunt cycle 58 fixer lane B (DSH): H57-4 + H57-2.
// H57-4: resultChunks emitted text/tool calls despite a guard
// stop/repair, an Arena no-dispatch routing record (checked only
// beside tool calls), or a forced toolChoice the landed result did
// not satisfy (index.ts never passed the choice through).
// H57-2: an Arena label at the 200-char display bound may have had
// a trailing Router/Auto tail truncated away upstream, yet the
// visible prefix could still open the L4/opt-in tool gate.
// Fixture evidence only; no live site/browser/Windows claim. The
// bridge module is imported directly (it needs no @deepseek-ai
// packages; only the DSH entry index.ts does).
import { describe, expect, test } from "bun:test"
import {
  failureDescriptor, resultChunks, toolUseDecision,
} from "../../integrations/deepseek-harness/bridge.ts"

const NOW = Date.now()
const HOUR = 3_600_000
const MODEL_ID = `ui2-${"b".repeat(32)}`
const tools = [{ name: "read_file", parameters: { type: "object" } },
  { name: "edit_file", parameters: { type: "object" } }]
const call = (name = "read_file") => ({
  id: "call_1", type: "function",
  function: { name, arguments: "{}" },
})
const guard = (action, code = null) => ({
  action, kind: "text", reason: action === "allow" ? null : "prose-action-claim",
  code, escalations: [],
})
const routing = (overrides = {}) => ({
  action: "stay", code: null, targetSection: "text",
  dispatchAllowed: true, substitution: "none", announcement: null,
  ...overrides,
})

function thrown(fn) {
  try { fn() } catch (error) { return error }
  throw new Error("expected a throw")
}
function expectRefusal(error, code, innerStage) {
  expect(error.code).toBe(code)
  expect(error.innerStage).toBe(innerStage)
  expect(error.dispatchAttempted).toBe(true)
  expect(error.dispatchState).toBe("dispatched")
  expect(error.nextStep).toContain("do not resend")
  const described = failureDescriptor(error)
  expect(described.code).toBe(`MAXROUTER_${code}`)
  expect(described.message).toContain(`Inner stage: ${innerStage}`)
  expect(described.message).toContain("dispatchAttempted: true")
  expect(described.message).toContain("do not resend this turn")
  return described
}

describe("H57-4 guard/Arena refusals are never emitted", () => {
  test("guard stop/repair refuses text and tool-call results", () => {
    expectRefusal(thrown(() => resultChunks(
      { text: "Done.", guardDecision: guard("stop", "BROWSER_TOOL_PROSE_ACTION_CLAIM") },
      tools)), "BROWSER_TOOL_PROSE_ACTION_CLAIM", "result-validation-guard-refusal")
    expectRefusal(thrown(() => resultChunks(
      { text: "", toolCall: call(), guardDecision: guard("repair", "BROWSER_TOOL_MARKER_DRIFT") },
      tools)), "BROWSER_TOOL_MARKER_DRIFT", "result-validation-guard-refusal")
    const described = expectRefusal(thrown(() => resultChunks(
      { text: "Done.", guardDecision: guard("stop", "BROWSER_AGENT_LOOP_DETECTED") },
      tools)), "BROWSER_AGENT_LOOP_DETECTED", "result-validation-guard-refusal")
    expect(described.message).toContain("Guard: action=stop")
    expect(described.message).toContain("code=BROWSER_AGENT_LOOP_DETECTED")
  })

  test("malformed guard state fails closed; allow/accept/warn emit", () => {
    expectRefusal(thrown(() => resultChunks(
      { text: "Done.", guardDecision: { action: "stop" } }, tools)),
      "BROWSER_AGENT_GUARD_INVALID_INPUT", "result-validation-guard-malformed")
    for (const action of ["allow", "accept", "warn"])
      expect(resultChunks(
        { text: "Done.", guardDecision: guard(action) }, tools).at(-1))
        .toEqual({ type: "finish", reason: { kind: "stop" } })
    expect(resultChunks({ text: "Done.", guardDecision: null }, tools).at(-1))
      .toEqual({ type: "finish", reason: { kind: "stop" } })
  })

  test("Arena no-dispatch/fail-closed/fixture refuses text too", () => {
    const described = expectRefusal(thrown(() => resultChunks(
      { text: "Done.", arenaRouting: routing({
        action: "fail-closed", code: "ARENA_ROUTER_REQUIRES_OWNER_CHOICE",
        dispatchAllowed: false }) }, tools)),
      "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "result-validation-arena-routing")
    expect(described.message).toContain("Arena: action=fail-closed")
    expect(described.message).toContain("dispatchAllowed=false")
    expectRefusal(thrown(() => resultChunks(
      { text: "Done.", arenaRouting: routing({
        sectionSwitch: { state: "switched", from: "auto", to: "text",
          announced: true, fixture: true },
        announcement: "Arena section switch: auto -> text." }) }, tools)),
      "ARENA_SECTION_UNMAPPED", "result-validation-arena-routing")
    expectRefusal(thrown(() => resultChunks(
      { text: "Done.", arenaRouting: { action: "stay" } }, tools)),
      "ARENA_SECTION_UNMAPPED", "result-validation-arena-routing")
    expect(resultChunks(
      { text: "Done.", arenaRouting: routing() }, tools).at(-1))
      .toEqual({ type: "finish", reason: { kind: "stop" } })
  })
})

describe("H57-4 forced toolChoice is honoured on the landed result", () => {
  test("required/named with no call, named with wrong call, none with call", () => {
    expectRefusal(thrown(() => resultChunks(
      { text: "Done." }, tools, "required")),
      "BROWSER_TOOL_CALL_REQUIRED", "result-validation-tool-choice-required")
    expectRefusal(thrown(() => resultChunks(
      { text: "Done." }, tools,
      { type: "function", function: { name: "read_file" } })),
      "BROWSER_TOOL_CALL_REQUIRED", "result-validation-tool-choice-forced-name")
    expectRefusal(thrown(() => resultChunks(
      { text: "", toolCall: call("edit_file") }, tools,
      { type: "function", function: { name: "read_file" } })),
      "BROWSER_TOOL_CALL_NOT_ALLOWED", "result-validation-tool-choice-forced-name")
    expectRefusal(thrown(() => resultChunks(
      { text: "", toolCall: call() }, undefined, "none")),
      "BROWSER_TOOL_CALL_NOT_ALLOWED", "result-validation-tool-choice-none")
    expectRefusal(thrown(() => resultChunks(
      { text: "Done." }, tools, "sometimes")),
      "BROWSER_TOOL_SCHEMA_INVALID", "result-validation-tool-choice-invalid")
  })

  test("satisfied choices emit exactly as before", () => {
    expect(resultChunks({ text: "Done." }, tools, "auto").at(-1))
      .toEqual({ type: "finish", reason: { kind: "stop" } })
    expect(resultChunks({ text: "Done." }, undefined, "none").at(-1))
      .toEqual({ type: "finish", reason: { kind: "stop" } })
    expect(resultChunks(
      { text: "", toolCall: call() }, tools, "required").at(-1))
      .toEqual({ type: "finish", reason: { kind: "tool-calls" } })
    expect(resultChunks({ text: "", toolCall: call() }, tools,
      { type: "function", function: { name: "read_file" } }).at(-1))
      .toEqual({ type: "finish", reason: { kind: "tool-calls" } })
  })
})

describe("H57-2 Arena label at the display bound cannot claim tools", () => {
  const flagsAt = (level) => ({
    level, listed: level >= 0, selectable: level >= 1,
    answers: level >= 2, continues: level >= 3,
    toolMarker: level >= 4, codingLoop: level >= 5,
    toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
    repairAssisted: false, expiresAt: NOW + HOUR,
  })
  const arenaRow = (name, overrides = {}) => ({
    id: MODEL_ID, name,
    identity: { site: "arena", mode: "chat", modality: "text",
      provider: "arena", value: "named-model", kind: "named" },
    modelTestFlags: flagsAt(4),
    ...overrides,
  })

  test("200-char (truncation-suspect) label denies despite L4 and opt-in", () => {
    // Prefix that fills the bound; a " Router"/" Auto" tail beyond
    // it would already have been truncated away before this face.
    const atBound = `Named Model ${"x".repeat(188)}`
    expect(atBound.length).toBe(200)
    for (const row of [
      arenaRow(atBound),
      arenaRow(`${atBound} Router`),
      arenaRow("Named Model", { identity: { site: "arena", mode: "chat",
        modality: "text", provider: "arena",
        value: "v".repeat(200), kind: "named" } }),
      arenaRow(atBound, { modelTestFlags: flagsAt(2),
        toolOptIn: { modelId: MODEL_ID,
          acknowledged: "enable tools (untested)",
          issuedAt: NOW - 1000, expiresAt: NOW + HOUR } }),
    ]) {
      const decision = toolUseDecision([row], MODEL_ID, NOW, "arena")
      expect(decision.allowed).toBe(false)
      expect(decision.code).toBe("BROWSER_TOOL_OPT_IN_REQUIRED")
      expect(decision.innerStage).toBe("tool-gate-arena-label-truncation")
      expect(decision.nextStep).toContain("200-character display bound")
      expect(decision.nextStep).toContain("no tool schemas were sent")
    }
  })

  test("below-bound named Arena label and non-Arena rows unchanged", () => {
    const below = `Named Model ${"x".repeat(187)}`
    expect(below.length).toBe(199)
    expect(toolUseDecision([arenaRow(below)], MODEL_ID, NOW, "arena"))
      .toMatchObject({ allowed: true, basis: "l4" })
    const duck = { id: MODEL_ID, name: "d".repeat(200),
      identity: { site: "duckai", mode: "chat", modality: "text",
        provider: "duckai", value: "named-model" },
      modelTestFlags: flagsAt(4) }
    expect(toolUseDecision([duck], MODEL_ID, NOW, "duckai"))
      .toMatchObject({ allowed: true, basis: "l4" })
    // Visible Router/Auto labels still deny as before.
    expect(toolUseDecision([arenaRow("Some Router")], MODEL_ID, NOW, "arena")
      .allowed).toBe(false)
    expect(toolUseDecision([arenaRow("Auto")], MODEL_ID, NOW, "arena")
      .allowed).toBe(false)
  })
})
