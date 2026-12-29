// Bug-hunt cycle 55 fixer lane (DSH): H54-2 + H54-7.
// H54-2: an empty/whitespace final user turn was dropped by the DSH
// bridge, leaving the previous user turn final so the runtime
// re-dispatched an already-answered turn (duplicate send).
// H54-7: unstamped post-dispatch-possible codes missing from
// UNKNOWN_DISPATCH_CODES kept plain send-a-new-message guidance.
// Fixture evidence only; no live site/browser/Windows claim. The
// bridge module is imported directly (it needs no @deepseek-ai
// packages; only the DSH entry index.ts does).
import { describe, expect, test } from "bun:test"
import {
  browserChatRequest, emptyFinalUserTurnError, failureDescriptor
} from "../../integrations/deepseek-harness/bridge.ts"

const base = {
  provider: "maxrouter-gemma",
  model: "ui2-11111111111111111111111111111111",
  sessionId: "session-c55",
}
const user = (text) => ({ role: "user", content: [{ type: "text", text }] })
const assistant = (text) => ({
  role: "assistant", content: [{ type: "text", text }]
})
const coded = (code, stamps = {}) =>
  Object.assign(new Error(code), { code, ...stamps })

describe("H54-2 empty final user turn refuses, never re-dispatches", () => {
  test("empty/whitespace final user turn after history refuses precisely", () => {
    for (const empty of ["", "   ", "\n\t ", []]) {
      const finalTurn = Array.isArray(empty)
        ? { role: "user", content: empty } : user(empty)
      let error = null
      try {
        browserChatRequest({ ...base, messages: [
          user("First question."), assistant("First answer."), finalTurn
        ] })
      } catch (caught) { error = caught }
      expect(error, JSON.stringify(empty)).not.toBeNull()
      expect(error.message).toBe("BROWSER_USER_TURN_REQUIRED")
      expect(error.code).toBe("BROWSER_USER_TURN_REQUIRED")
      expect(error.innerStage).toBe("request-user-turn")
      expect(error.dispatchAttempted).toBe(false)
      expect(error.dispatched).toBe(false)
      expect(error.notDispatched).toBe(true)
      expect(error.nextStep).toContain("non-empty user message")
      expect(error.nextStep).toContain("nothing was sent")
      expect(error.nextStep).toContain("previous user turn was not resent")
      // The DSH descriptor carries the same exact truth to the Session.
      const { code, message } = failureDescriptor(error)
      expect(code).toBe("MAXROUTER_BROWSER_USER_TURN_REQUIRED")
      expect(message).toContain("final user turn is empty")
      expect(message).toContain("Inner stage: request-user-turn.")
      expect(message).toContain(
        "Dispatch state: not-dispatched (dispatchAttempted: false)")
      expect(message).toContain("nothing was sent")
    }
  })

  test("sole empty user turn and reasoning/tool-addition-only final turn refuse", () => {
    expect(() => browserChatRequest({ ...base, messages: [user(" ")] }))
      .toThrow("BROWSER_USER_TURN_REQUIRED")
    expect(() => browserChatRequest({ ...base, messages: [
      user("First question."), assistant("First answer."),
      { role: "user", content: [{ type: "reasoning", text: "thinking" }] }
    ] })).toThrow("BROWSER_USER_TURN_REQUIRED")
    expect(() => browserChatRequest({ ...base, messages: [
      user("First question."), assistant("First answer."),
      { role: "user", content: [{ type: "tool-addition" }] }
    ] })).toThrow("BROWSER_USER_TURN_REQUIRED")
    // Trailing system/developer/assistant entries do not rescue it:
    // the empty user turn is still the final actionable turn.
    expect(() => browserChatRequest({ ...base, messages: [
      user("First question."), assistant("First answer."), user(""),
      { role: "developer", content: [{ type: "text", text: "note" }] }
    ] })).toThrow("BROWSER_USER_TURN_REQUIRED")
  })

  test("non-empty final turn, superseded empty history and tool final unchanged", () => {
    const request = browserChatRequest({ ...base, messages: [
      user("First question."), assistant("First answer."),
      user("Second question.")
    ] })
    expect(request.messages.at(-1))
      .toEqual({ role: "user", content: "Second question." })
    // An empty user turn superseded by a later real turn still drops.
    const superseded = browserChatRequest({ ...base, messages: [
      user(""), assistant("First answer."), user("Second question.")
    ] })
    expect(superseded.messages).toEqual([
      { role: "assistant", content: "First answer." },
      { role: "user", content: "Second question." }
    ])
    // A tool-result final turn (empty result included) still forwards.
    const toolFinal = browserChatRequest({ ...base, messages: [
      user("Run it."),
      { role: "assistant", content: [{
        type: "tool-call", id: "call_1", name: "read_file",
        arguments: "{}"
      }] },
      { role: "tool", toolCallId: "call_1", isError: false,
        content: [{ type: "text", text: "" }] }
    ] })
    expect(toolFinal.messages.at(-1).role).toBe("tool")
    expect(toolFinal.messages.at(-1).content).toBe("")
  })

  test("exported refusal helper is exact and self-contained", () => {
    const error = emptyFinalUserTurnError()
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe("BROWSER_USER_TURN_REQUIRED")
    expect(error.dispatchAttempted).toBe(false)
  })
})

describe("H54-7 unstamped post-dispatch codes read dispatch-unknown", () => {
  const postDispatch = [
    "EMPTY_RESPONSE", "INVALID_MODEL_IDENTITY",
    "BROWSER_SITE_UNAVAILABLE", "BROWSER_RATE_LIMITED",
    "ARENA_RATE_LIMITED", "BROWSER_ACCESS_DENIED", "ARENA_ACCESS_DENIED",
    "BROWSER_NAVIGATION_TIMEOUT", "BROWSER_NAVIGATION_FAILED",
    "BROWSER_LAYOUT_CHANGED", "BROWSER_CONTROL_OBSTRUCTED",
    "BROWSER_COMPOSER_MISMATCH", "BROWSER_CONVERSATION_CONFLICT",
    "BROWSER_CONVERSATION_CLOSED", "BROWSER_INVALID_CONVERSATION",
    "BROWSER_RESPONSE_INVALID", "BROWSER_RESPONSE_TOO_LARGE",
    "EXISTING_BROWSER_MESSAGE_TOO_LARGE",
    "BROWSER_TOOL_CALL_REQUIRED", "BROWSER_TOOL_CALL_INVALID",
    "BROWSER_TOOL_CALL_NOT_ALLOWED", "BROWSER_TOOL_CALL_MULTIPLE",
    "BROWSER_TOOL_CALL_TOO_LARGE", "BROWSER_TOOL_ARGUMENTS_INVALID",
    "BROWSER_TOOL_RESULT_INVALID", "BROWSER_TOOL_RESULT_TOO_LARGE",
    "BROWSER_TOOL_RESULT_CHUNK_INVALID",
    "BROWSER_TOOL_RESULT_SPILL_INVALID",
    "BROWSER_TOOL_RESULT_CHUNK_DUPLICATE",
    "BROWSER_TOOL_RESULT_MISSING_PARTS",
    "BROWSER_TOOL_RESULT_REASSEMBLY_MISMATCH",
    "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
    "BROWSER_TOOL_RESULT_TOO_LARGE_FOR_CHUNKING",
    "BROWSER_TOOL_RESULT_ACK_INVALID",
    "BROWSER_AGENT_LOOP_GUIDANCE", "BROWSER_AGENT_LOOP_DETECTED",
    "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED",
    "BROWSER_TOOL_PROSE_ACTION_CLAIM", "BROWSER_TOOL_MARKER_DRIFT",
    "BROWSER_AGENT_GUARD_INVALID_INPUT",
    "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED",
    "ARENA_MODEL_LOCKED", "ARENA_SWITCH_MID_TURN",
    "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
    "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
    "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
    "BROWSER_ARENA_IDENTITY_UNPROVEN",
    "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
    "BROWSER_ARENA_SWITCH_CONFLICT",
    "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
    "BROWSER_ARENA_DRIVER_INVALID", "BROWSER_ARENA_OBSERVATION_INVALID",
    "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED"
  ]

  test("every added code: uncertain, do-not-resend, exact code/stage", () => {
    for (const code of postDispatch) {
      const { code: surfaced, message } = failureDescriptor(coded(code))
      expect(surfaced, code).toBe(`MAXROUTER_${code}`)
      expect(message, code).toContain("dispatch state of this turn is unknown")
      expect(message, code).toContain("dispatchAttempted: null")
      expect(message, code).toContain("do not resend this turn")
      expect(message, code).toContain("Inner stage: chat-dispatch-unknown.")
      expect(message, code).not.toContain("nothing was sent")
      expect(message, code).not.toContain("nothing was dispatched")
      expect(message, code)
        .not.toContain("send a new message in this Session to resume")
    }
    // A producer inner stage is preserved beside the unknown truth.
    const staged = failureDescriptor(coded("BROWSER_RATE_LIMITED",
      { innerStage: "guest-quota-gate" })).message
    expect(staged).toContain("Inner stage: guest-quota-gate.")
    expect(staged).toContain("do not resend this turn")
  })

  test("proven not-dispatched stamp keeps the code's precise guidance", () => {
    const unsent = failureDescriptor(coded("BROWSER_TOOL_CALL_INVALID",
      { notDispatched: true, innerStage: "result-validation-tool-call" }))
    expect(unsent.message).toContain(
      "Dispatch state: not-dispatched (dispatchAttempted: false)")
    expect(unsent.message).not.toContain("dispatchAttempted: null")
  })

  test("proven pre-dispatch codes keep exact guidance unstamped", () => {
    const precise = [
      ["EXISTING_BROWSER_NOT_SET_UP", "not set up yet"],
      ["BROWSER_CATALOGUE_EMPTY", "no selectable models"],
      ["BROWSER_QUEUE_TIMEOUT", "send a new message"],
      ["BROWSER_SESSION_ID_REQUIRED", "no website turn was sent"],
      ["BROWSER_TOOL_OPT_IN_REQUIRED", "no website turn was spent"],
      ["BROWSER_CAPTCHA_REQUIRED", "Solve the challenge yourself"],
      ["BROWSER_LOGIN_REQUIRED", "reconnect the site manually"],
      ["BROWSER_RUNTIME_CLOSED", "nothing was sent or substituted"],
      ["BROWSER_PREFLIGHT_MODEL_MISMATCH", "nothing was dispatched"],
      ["BROWSER_CHECKPOINT_HISTORY_MISMATCH", "nothing was dispatched"]
    ]
    for (const [code, guidance] of precise) {
      const { message } = failureDescriptor(coded(code))
      expect(message, code).toContain(guidance)
      expect(message, code).not.toContain("dispatchAttempted: null")
      expect(message, code).not.toContain("do not resend this turn")
    }
  })
})
