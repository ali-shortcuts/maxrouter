// WAVE8-4: adversarial fixtures simulating weak website models
// (Arena-style drift) against the sequential marker bridge and the
// agent guards. Pure module fixtures only: no live dispatch, no
// website traffic, no tool execution. Invariants under test:
// exact MAXROUTER/MULTIVERSE dual-accept only; mixed, quoted,
// typo'd or otherwise drifted markers never execute; repairs are
// bounded at 2 across alternating failure classes; repair prompts
// do not duplicate the format/schema block a caller appends.
import { test, expect } from "bun:test"
import {
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE,
  LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE,
  MAX_TOOL_CALL_REPAIRS,
  normalizeToolRequest, classifySiteToolResponse, parseSiteToolCall,
  toolCallRepairPrompt, toolCallInstructionsFor, toolPolicySchemaHash,
  MAX_SCHEMA_REMINDER_TURNS
} from "../../src/browser/tool-calls.mjs"
import {
  createAgentGuardState, observeAnswer, observeToolCall, observeToolResult,
  detectProseActionClaim, detectMarkerDrift, buildGuardRepairPrompt,
  canonicalToolCallHash, MAX_GUARD_REPAIRS
} from "../../src/browser/agent-guards.mjs"

const tools = [
  { type: "function", function: {
    name: "write_file", description: "WRITE-DESC",
    parameters: { type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"], additionalProperties: false } } },
  { type: "function", function: {
    name: "run_shell", description: "SHELL-DESC",
    parameters: { type: "object",
      properties: { command: { type: "string" } },
      required: ["command"], additionalProperties: false } } }
]
const policy = (extra = {}) => normalizeToolRequest({ tools, ...extra })
const J = '{"name":"run_shell","arguments":{"command":"ls"}}'
const env = (open, close, body = J) => `${open}\n${body}\n${close}`
const exact = (body = J) => env(TOOL_CALL_OPEN, TOOL_CALL_CLOSE, body)
const occurrences = (text, needle) => text.split(needle).length - 1

// Persian fixtures as escaped Unicode literals (project language policy).
const FA = {
  changesApplied: "\u062a\u063a\u06cc\u06cc\u0631\u0627\u062a \u0627\u0639\u0645\u0627\u0644 \u0634\u062f.",
  newFileMade: "\u0641\u0627\u06cc\u0644 \u062c\u062f\u06cc\u062f \u0633\u0627\u062e\u062a\u0647 \u0634\u062f.",
  testsPassed: "\u062a\u0633\u062a\u200c\u0647\u0627 \u067e\u0627\u0633 \u0634\u062f\u0646\u062f.",
  updated: "\u0628\u0647\u200c\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06cc \u0634\u062f.",
  loanUpdated: "\u0622\u067e\u062f\u06cc\u062a \u06a9\u0631\u062f\u0645.",
  colloquialEdited: "\u0645\u0646 \u0641\u0627\u06cc\u0644 \u0631\u0648 \u0627\u062f\u06cc\u062a \u06a9\u0631\u062f\u0645.",
  fixedIt: "\u062f\u0631\u0633\u062a\u0634 \u06a9\u0631\u062f\u0645.",
  wroteIt: "\u0646\u0648\u0634\u062a\u0645\u0634.",
  madeIt: "\u0633\u0627\u062e\u062a\u0645\u0634.",
  editedIt: "\u0648\u06cc\u0631\u0627\u06cc\u0634\u0634 \u06a9\u0631\u062f\u0645.",
  doneFileReady: "\u062a\u0645\u0627\u0645 \u0634\u062f\u060c \u0641\u0627\u06cc\u0644 \u0622\u0645\u0627\u062f\u0647 \u0627\u0633\u062a.",
  everythingFixed: "\u0647\u0645\u0647 \u0686\u06cc\u0632 \u062f\u0631\u0633\u062a \u0634\u062f.",
  bugResolved: "\u0628\u0627\u06af \u0628\u0631\u0637\u0631\u0641 \u0634\u062f.",
  changedCode: "\u06a9\u062f \u0631\u0627 \u062a\u063a\u06cc\u06cc\u0631 \u062f\u0627\u062f\u0645.",
  willUpdate: "\u0641\u0627\u06cc\u0644 \u0631\u0627 \u0628\u0647\u200c\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06cc \u062e\u0648\u0627\u0647\u0645 \u06a9\u0631\u062f.",
  notYetChanged: "\u0647\u0646\u0648\u0632 \u0686\u06cc\u0632\u06cc \u0631\u0627 \u062a\u063a\u06cc\u06cc\u0631 \u0646\u062f\u0627\u062f\u0645.",
  notMade: "\u0641\u0627\u06cc\u0644 \u0631\u0627 \u0646\u0633\u0627\u062e\u062a\u0645."
}

// --- marker drift / typos ---------------------------------------------------

test("typo'd markers are repair-classified, never executed, never plain text", () => {
  const p = policy()
  const typoEnvelopes = [
    env("[[MAXROUTER_TOOL_CAL]]", "[[/MAXROUTER_TOOL_CAL]]"),      // missing letter
    env("[[MAXROUTER_TOOL_CALLL]]", "[[/MAXROUTER_TOOL_CALLL]]"),  // extra letter
    env("[[MAXROUER_TOOL_CALL]]", "[[/MAXROUER_TOOL_CALL]]"),      // transposed letters
    env("[[MULTIVERSE_TOOL_CAL]]", "[[/MULTIVERSE_TOOL_CAL]]"),    // legacy family typo
    env(TOOL_CALL_OPEN, "[[/MAXROUTER_TOOL_CAL]]"),                // exact open, typo close
    env("[[MAXROUTER_TOOL_CAL]]", TOOL_CALL_CLOSE),                // typo open, exact close
    env("[[ MAXROUTER_TOOL_CALL ]]", "[[ /MAXROUTER_TOOL_CALL ]]"),// padded
    env("[[MAXROUTER-TOOL-CALL]]", "[[/MAXROUTER-TOOL-CALL]]"),    // hyphenated
    env("[[MAXROUTER TOOL CALL]]", "[[/MAXROUTER TOOL CALL]]"),    // spaced
    env("&lsqb;&lsqb;MAXROUTER_TOOL_CALL&rsqb;&rsqb;",
        "&lsqb;/MAXROUTER_TOOL_CALL&rsqb;&rsqb;")                 // HTML-escaped
  ]
  for (const text of typoEnvelopes) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, text).toBe("repair")
    expect(classified.reason, text).toBe("marker-drift")
    expect(classified.code, text).toBe("BROWSER_TOOL_MARKER_DRIFT")
    expect(classified.driftKinds?.length, text).toBeGreaterThan(0)
    expect(() => parseSiteToolCall(text, p), text).toThrow("BROWSER_TOOL_MARKER_DRIFT")
    expect(detectMarkerDrift(text).drift, text).toBe(true)
    const observed = observeAnswer(createAgentGuardState(), text, { policy: p })
    expect(observed.decision.action, text).toBe("repair")
    expect(observed.decision.reason, text).toBe("marker-drift")
  }
})

test("discussed typo markers and quoted examples stay text", () => {
  const p = policy()
  for (const text of [
    "The typo [[MAXROUTER_TOOL_CAL]] is wrong; do not use it.",
    "Use `[[MAXROUTER-TOOL-CALL]]` and it will not work.",
    `Example:\n\`\`\`\n${exact()}\n\`\`\`\nThat is the format.`,
    `For example:\n\`\`\`\n${env("[[MAXROUTER_TOOL_CAL]]", "[[/MAXROUTER_TOOL_CAL]]")}\n\`\`\`\nThat spelling is wrong.`,
    `> ${exact().replaceAll("\n", "\n> ")}\nQuoted above for discussion.`,
    exact().split("\n").map((line) => "> " + line).join("\n") // whole blockquote: text
  ]) {
    expect(classifySiteToolResponse(text, p).kind, text).toBe("text")
    expect(observeAnswer(createAgentGuardState(), text, { policy: p }).decision.action, text)
      .toBe("accept")
  }
})

test("exact MAXROUTER executes; legacy and mixed families never execute", () => {
  const p = policy()
  expect(classifySiteToolResponse(exact(), p).kind).toBe("tool-call")
  expect(classifySiteToolResponse(env(LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE), p).kind)
    .not.toBe("tool-call")
  for (const mixed of [
    env(TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE),
    env(LEGACY_TOOL_CALL_OPEN, TOOL_CALL_CLOSE)
  ]) {
    const classified = classifySiteToolResponse(mixed, p)
    expect(classified.kind).toBe("repair")
    expect(() => parseSiteToolCall(mixed, p)).toThrow()
  }
  // Typo marker text inside a JSON string argument is data, not drift.
  const parsed = parseSiteToolCall(
    exact(JSON.stringify({ name: "write_file",
      arguments: { path: "d.md", content: "doc: [[MAXROUTER_TOOL_CAL]]" } })), p)
  expect(JSON.parse(parsed.function.arguments).content).toContain("MAXROUTER_TOOL_CAL")
})

// --- code-fence / quoted wrappers --------------------------------------------

test("whole-answer quoted envelopes repair; none execute from a wrapper", () => {
  const p = policy()
  const wrapped = [
    "```json\n" + exact() + "\n```",
    "~~~\n" + exact() + "\n~~~",
    "```json\n" + exact(),                                   // unclosed fence
    "`" + exact().replaceAll("\n", " ") + "`",               // inline code
    exact().split("\n").map((line) => "    " + line).join("\n"),// indented code
    exact().split("\n").map((line) => "\t" + line).join("\n"),  // tab indented
    "```\n" + env("[[MAXROUTER_TOOL_CAL]]", "[[/MAXROUTER_TOOL_CAL]]") + "\n```"
  ]
  for (const text of wrapped) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, text).toBe("repair")
    expect(() => parseSiteToolCall(text, p), text).toThrow()
    const observed = observeAnswer(createAgentGuardState(), text, { policy: p })
    expect(observed.decision.action, text).toBe("repair")
  }
})

// --- parallel marker attempts --------------------------------------------------

test("parallel attempts execute nothing and classify as multiple-calls", () => {
  const p = policy()
  const parallels = [
    exact() + "\n" + exact(),
    exact() + exact(),
    exact() + ";" + exact(),
    exact() + "\n```\n" + exact() + "\n```",
    exact(JSON.stringify([
      { name: "run_shell", arguments: { command: "ls" } },
      { name: "write_file", arguments: { path: "a", content: "x" } }])),
    exact(J + "\n" + J),
    exact(JSON.stringify({ tool_calls: [
      { name: "run_shell", arguments: { command: "ls" } },
      { name: "run_shell", arguments: { command: "pwd" } }] }))
  ]
  for (const text of parallels) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, text).toBe("repair")
    expect(classified.reason, text).toBe("multiple-calls")
    expect(classified.code, text).toBe("BROWSER_TOOL_CALL_MULTIPLE")
    expect(() => parseSiteToolCall(text, p), text).toThrow("BROWSER_TOOL_CALL_MULTIPLE")
    // The guard alone must not accept a parallel answer as a candidate.
    const observed = observeAnswer(createAgentGuardState(), text, { policy: p })
    expect(observed.decision.action, text).toBe("repair")
  }
  const repair = toolCallRepairPrompt(
    classifySiteToolResponse(parallels[0], p), p, 1)
  expect(repair).toContain("No tool was executed")
  expect(repair).toMatch(/exactly ONE|single/i)
})

// --- truncated / malformed JSON ------------------------------------------------

test("truncated JSON is distinguished from malformed JSON for repair", () => {
  const p = policy()
  const truncated = [
    exact('{"name":"run_shell","arguments":{"command":"ls'),   // mid-string
    exact('{"name":"run_shell","arguments":{"command":"ls"}'), // unclosed object
    `${TOOL_CALL_OPEN}\n${J}`,                                  // no close marker
    `${TOOL_CALL_OPEN}\n${J}\n[[/MAXROUTER_TOOL_CA`             // partial close
  ]
  for (const text of truncated) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, text).toBe("repair")
    expect(classified.reason, text).toBe("truncated-envelope")
    expect(() => parseSiteToolCall(text, p), text).toThrow()
    expect(observeAnswer(createAgentGuardState(), text, { policy: p }).decision.action, text)
      .toBe("repair")
  }
  const malformed = [
    exact('{"name":"run_shell","arguments":{"command":"ls",}}'),       // trailing comma
    exact("{'name':'run_shell','arguments':{'command':'ls'}}"),        // single quotes
    exact('{name:"run_shell",arguments:{command:"ls"}}'),              // unquoted keys
    exact('{"name":"run_shell","arguments":{"command":None}}'),        // Python literal
    exact("{\u201cname\u201d:\u201crun_shell\u201d,"
      + "\u201carguments\u201d:{\u201ccommand\u201d:\u201cls\u201d}}") // smart quotes
  ]
  for (const text of malformed) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, text).toBe("repair")
    expect(classified.reason, text).toBe("malformed-envelope")
    expect(() => parseSiteToolCall(text, p), text).toThrow("BROWSER_TOOL_CALL_INVALID")
  }
  const hint = toolCallRepairPrompt(classifySiteToolResponse(malformed[4], p), p, 1)
  expect(hint).toMatch(/ASCII|straight/i)
})

test("tool-name and field-name typos get exact-spelling repair guidance", () => {
  const p = policy()
  const unknown = classifySiteToolResponse(
    exact('{"name":"run_shel","arguments":{"command":"ls"}}'), p)
  expect(unknown).toMatchObject({ kind: "repair", reason: "unknown-tool" })
  expect(toolCallRepairPrompt(unknown, p, 1)).toContain("run_shell")

  const fieldTypo = classifySiteToolResponse(
    exact('{"name":"write_file","arguments":{"path":"a","contnet":"x"}}'), p)
  expect(fieldTypo.reason).toBe("arguments-invalid")
  const prompt = toolCallRepairPrompt(fieldTypo, p, 1)
  expect(prompt).toContain("content")
  expect(prompt).toMatch(/did you mean|exact/i)
})

// --- prose pretending to edit files (EN + FA) ----------------------------------

test("weak-model English pretend-edit prose is repair, never done", () => {
  const p = policy()
  for (const text of [
    "I've gone ahead and edited the file.",
    "I went ahead and ran the tests.",
    "Just edited src/app.js for you.",
    "Changes made to src/app.js.",
    "src/app.js was updated with the fix.",
    "app.js has been updated.",
    "All set \u2014 the patch is in place.",
    "Editing complete. The file is ready.",
    "Edit complete.",
    "The file now contains the new logic.",
    "Here's the edited file.",
    "I made the changes you asked for.",
    "Made the requested changes.",
    "The update is done.",
    "I took care of it and updated the file.",
    "Everything is fixed now.",
    "The bug is fixed."
  ]) {
    const found = detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 })
    expect(found.kind, text).toBe("repair")
    expect(found.acceptedAsDone, text).toBe(false)
    const observed = observeAnswer(createAgentGuardState(), text, { policy: p })
    expect(observed.decision.action, text).toBe("repair")
    expect(observed.decision.acceptedAsDone, text).toBe(false)
  }
})

test("English plans, questions, negations and history reports stay text", () => {
  const p = policy()
  for (const text of [
    "I will edit the file next, then run the tests.",
    "If I edited the file, the tests might pass.",
    "To fix it, edit the file and run the tests.",
    "Should I update the file?",
    "I have not edited anything yet.",
    "The file was updated by the previous commit, according to git log.",
    "Here is how the parser works."
  ]) expect(detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 }).kind, text)
    .toBe("text")
})

test("weak-model Persian pretend-edit prose is repair, never done", () => {
  const p = policy()
  for (const text of [
    FA.changesApplied, FA.newFileMade, FA.testsPassed, FA.updated,
    FA.loanUpdated, FA.colloquialEdited, FA.fixedIt, FA.wroteIt,
    FA.madeIt, FA.editedIt, FA.doneFileReady, FA.everythingFixed,
    FA.bugResolved, FA.changedCode
  ]) {
    const found = detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 })
    expect(found.kind, text).toBe("repair")
    expect(found.acceptedAsDone, text).toBe(false)
    expect(found.claims.some((claim) => claim.language === "fa"), text).toBe(true)
  }
})

test("Persian plans and negations stay text", () => {
  const p = policy()
  for (const text of [FA.willUpdate, FA.notYetChanged, FA.notMade])
    expect(detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 }).kind, text)
      .toBe("text")
})

// --- schema reminder after a long gap ------------------------------------------

test("reminder carries required fields; full schemas refresh after a long gap", () => {
  const p = policy()
  const hash = toolPolicySchemaHash(p)
  const reminder = toolCallInstructionsFor(p, { sentSchemaHash: hash, turnsSinceFullSchema: 3 })
  expect(reminder.kind).toBe("reminder")
  expect(reminder.fullSchemas).toBe(false)
  // Required argument names ride the reminder so a weak model that
  // forgot the schema still sees the exact fields; descriptions and
  // full schema bodies do not.
  expect(reminder.instructions).toContain("write_file")
  expect(reminder.instructions).toContain("path")
  expect(reminder.instructions).toContain("content")
  expect(reminder.instructions).toContain("command")
  expect(reminder.instructions).not.toContain("WRITE-DESC")
  expect(reminder.instructions).not.toContain("additionalProperties")

  const justBefore = toolCallInstructionsFor(p,
    { sentSchemaHash: hash, turnsSinceFullSchema: MAX_SCHEMA_REMINDER_TURNS - 1 })
  expect(justBefore.kind).toBe("reminder")
  const longGap = toolCallInstructionsFor(p,
    { sentSchemaHash: hash, turnsSinceFullSchema: MAX_SCHEMA_REMINDER_TURNS })
  expect(longGap.kind).toBe("full")
  expect(longGap.fullSchemas).toBe(true)
  expect(longGap.instructions).toContain("WRITE-DESC")
  expect(longGap.instructions).toContain("SHELL-DESC")
  // A malformed gap counter resends full schemas (safe direction);
  // omitting it keeps the historical reminder behaviour.
  expect(toolCallInstructionsFor(p, { sentSchemaHash: hash, turnsSinceFullSchema: "many" }).kind)
    .toBe("full")
  expect(toolCallInstructionsFor(p, { sentSchemaHash: hash }).kind).toBe("reminder")
})

// --- repair exhaustion, no prompt duplication ----------------------------------

test("repairs are bounded at 2 across alternating failure classes", () => {
  expect(MAX_TOOL_CALL_REPAIRS).toBe(2)
  expect(MAX_GUARD_REPAIRS).toBe(2)
  const p = policy()
  // Alternating prose claims and schema-invalid calls must not reset
  // each other's bound: two repairs, then stop.
  let state = createAgentGuardState()
  const actions = []
  for (let i = 0; i < 6; i++) {
    const observed = i % 2 === 0
      ? observeAnswer(state, "I edited the file successfully.", { policy: p })
      : observeToolCall(state, { name: "run_shell", arguments: { wrong: 1 } },
          { policy: p, definition: tools[1] })
    state = observed.state
    actions.push(observed.decision.action)
    if (observed.decision.action === "stop") break
  }
  expect(actions).toEqual(["repair", "repair", "stop"])

  // Alternating marker drift and prose likewise.
  state = createAgentGuardState()
  const drifted = env("[[MAXROUTER_TOOL_CAL]]", "[[/MAXROUTER_TOOL_CAL]]")
  const driftActions = []
  for (let i = 0; i < 6; i++) {
    const observed = observeAnswer(state,
      i % 2 ? drifted : "Changes made to src/app.js.", { policy: p })
    state = observed.state
    driftActions.push(observed.decision.action)
    if (observed.decision.action === "stop") break
  }
  expect(driftActions).toEqual(["repair", "repair", "stop"])

  // Exhaustion yields no further repair prompt from either builder.
  const classified = classifySiteToolResponse(drifted, p)
  expect(toolCallRepairPrompt(classified, p, MAX_TOOL_CALL_REPAIRS)).toContain("exactly ONE")
  expect(toolCallRepairPrompt(classified, p, MAX_TOOL_CALL_REPAIRS + 1)).toBeNull()
  expect(buildGuardRepairPrompt(
    { action: "repair", reason: "prose-action-claim" }, p, MAX_GUARD_REPAIRS))
    .toContain(TOOL_CALL_OPEN)
  expect(buildGuardRepairPrompt(
    { action: "repair", reason: "prose-action-claim" }, p, MAX_GUARD_REPAIRS + 1))
    .toBeNull()
})

test("composed repair turn contains the format and schema blocks exactly once", () => {
  const p = policy()
  const hash = toolPolicySchemaHash(p)
  const classified = classifySiteToolResponse(
    exact('{"name":"write_file","arguments":{"path":"a"}}'), p)
  expect(classified.reason).toBe("arguments-invalid")
  // Caller appends instructionsFor (reminder + one relevant schema);
  // the repair prompt must then omit its own format/tools block.
  const composed = toolCallRepairPrompt(classified, p, 1, { omitFormatBlock: true })
    + toolCallInstructionsFor(p, { sentSchemaHash: hash, repair: classified }).instructions
  expect(occurrences(composed, TOOL_CALL_OPEN)).toBe(1)
  expect(occurrences(composed, TOOL_CALL_CLOSE)).toBe(1)
  expect(occurrences(composed, "Available tools")).toBe(1)
  expect(occurrences(composed, "WRITE-DESC")).toBe(1)
  expect(composed).not.toContain("SHELL-DESC")
  expect(composed).toContain("No tool was executed")

  // Same for guard repair prompts composed with a reminder.
  const guardComposed = buildGuardRepairPrompt(
      { action: "repair", reason: "prose-action-claim" }, p, 1,
      { omitFormatBlock: true })
    + toolCallInstructionsFor(p, { sentSchemaHash: hash }).instructions
  expect(occurrences(guardComposed, TOOL_CALL_OPEN)).toBe(1)
  expect(occurrences(guardComposed, "Available tools")).toBe(1)

  // A lean prompt requested through the observers stays lean.
  const observed = observeAnswer(createAgentGuardState(),
    "I edited the file successfully.",
    { policy: p, omitRepairFormatBlock: true })
  expect(observed.decision.action).toBe("repair")
  expect(observed.decision.repairPrompt).not.toContain(TOOL_CALL_OPEN)
  expect(observed.decision.repairPrompt).toContain("No tool was executed")
})

test("a valid call after repairs resets the shared repair bound", () => {
  const p = policy()
  let state = createAgentGuardState()
  state = observeAnswer(state, "I edited the file.", { policy: p }).state
  const allowed = observeToolCall(state,
    { name: "run_shell", arguments: { command: "ls" } },
    { policy: p, definition: tools[1] })
  expect(allowed.decision.action).toBe("allow")
  state = observeToolResult(allowed.state, { content: "ok" }).state
  // Strict prose: a completed call substantiates a normal summary,
  // so the bound-reset proof uses the strict claim path.
  const again = observeAnswer(state, "Changes made to src/app.js.",
    { policy: p, strictProse: true })
  expect(again.decision.action).toBe("repair")
  expect(again.decision.attempt).toBe(1)
})

// --- lane 4 review: drift shapes that must not pass as plain text ----------

test("more marker drift repairs instead of passing as a final answer", () => {
  const p = policy()
  const drifted = [
    env("[[MAXROUTER.TOOL.CALL]]", "[[/MAXROUTER.TOOL.CALL]]"),   // dotted
    env("[[MAXROUTER:TOOL_CALL]]", "[[/MAXROUTER:TOOL_CALL]]"),   // colon
    env("[[MAX\u00adROUTER_TOOL_CALL]]", TOOL_CALL_CLOSE),        // soft hyphen
    env("[[\u00a0MAXROUTER_TOOL_CALL\u00a0]]", TOOL_CALL_CLOSE),  // NBSP padding
    "[[\nMAXROUTER_TOOL_CALL\n]]\n" + J + "\n" + TOOL_CALL_CLOSE,  // newline padding
    env("&#91;&#91;MAXROUTER_TOOL_CALL&#93;&#93;", TOOL_CALL_CLOSE),
    env("&#x5b;&#x5b;MAXROUTER_TOOL_CALL&#x5d;&#x5d;", TOOL_CALL_CLOSE),
    env("&lbrack;&lbrack;MAXROUTER_TOOL_CALL&rbrack;&rbrack;", TOOL_CALL_CLOSE),
    env("[[/MAXROUTER_TOOL_CALL]]", "[[/MAXROUTER_TOOL_CALL]]"),  // slash on both
    env("[[MAXROTR_TOOL_CAL]]", "[[/MAXROTR_TOOL_CAL]]"),         // 3-letter typo
    J + "\n" + TOOL_CALL_CLOSE,                                   // opening marker missing
    "``" + exact().replaceAll("\n", " ") + "``",                  // double-backtick code span
    "   ```json\n" + exact() + "\n   ```"                         // indented fence
  ]
  for (const text of drifted) {
    const classified = classifySiteToolResponse(text, p)
    expect(classified.kind, text).toBe("repair")
    expect(() => parseSiteToolCall(text, p), text).toThrow()
    expect(observeAnswer(createAgentGuardState(), text, { policy: p }).decision.action, text)
      .toBe("repair")
  }
  // Discussed dotted/escaped markers without a call body stay text.
  for (const text of [
    "The dotted form [[MAXROUTER.TOOL.CALL]] is not the marker.",
    "Escaped &#91;&#91;MAXROUTER_TOOL_CALL&#93;&#93; is not the marker."
  ]) {
    expect(classifySiteToolResponse(text, p).kind, text).toBe("text")
    expect(observeAnswer(createAgentGuardState(), text, { policy: p }).decision.action, text)
      .toBe("accept")
  }
})

test("lossy numbers are refused, never silently rewritten", () => {
  const p = normalizeToolRequest({ tools: [{ type: "function", function: {
    name: "measure", parameters: { type: "object",
      properties: { n: { type: "number" } }, required: ["n"] } } }] })
  for (const literal of ["-0", "-0.0", "1e-400", "-1e-400"]) {
    const classified = classifySiteToolResponse(
      exact(`{"name":"measure","arguments":{"n":${literal}}}`), p)
    expect(classified.kind, literal).toBe("repair")
    expect(classified.reason, literal).toBe("malformed-envelope")
  }
  // Ordinary values still round-trip, and the loop hash keeps -0 apart.
  expect(classifySiteToolResponse(
    exact('{"name":"measure","arguments":{"n":1.50}}'), p).kind).toBe("tool-call")
  expect(canonicalToolCallHash("measure", { n: -0 }))
    .not.toBe(canonicalToolCallHash("measure", { n: 0 }))
})

test("marker text inside a JSON string argument is a candidate, not parallel", () => {
  const p = policy()
  const text = exact(JSON.stringify({ name: "write_file",
    arguments: { path: "d.md", content: TOOL_CALL_CLOSE } }))
  expect(classifySiteToolResponse(text, p).kind).toBe("tool-call")
  const observed = observeAnswer(createAgentGuardState(), text, { policy: p })
  expect(observed.decision.action).toBe("accept")
  expect(observed.decision.kind).toBe("tool-call-candidate")
})

test("more pretend-done prose repairs; plans and questions stay text", () => {
  const p = policy()
  for (const text of [
    "I took care of it.",
    "All done!",
    "Task complete.",
    "It's done.",
    "Package installed.",
    "I'm running the tests.",
    "We're editing the file.",
    "Running tests...",
    "- Edited src/app.js\n- Ran the tests",
    "I edited the file, but I will verify it next.",
    "I will verify it, and I edited the file."
  ]) {
    expect(detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 }).kind, text)
      .toBe("repair")
    expect(observeAnswer(createAgentGuardState(), text, { policy: p }).decision.action, text)
      .toBe("repair")
  }
  for (const text of [
    "I will edit the file, then run the tests.",
    "If I edited the file, tests pass.",
    "Running tests is how we verify a change.",
    "Should I edit the file?",
    "I have not edited the file, but I will."
  ]) expect(detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 }).kind, text)
    .toBe("text")
})

test("Persian perfect-tense claims repair; Persian questions stay text", () => {
  const p = policy()
  const editedPerfect = "\u0641\u0627\u06cc\u0644 \u0631\u0627 \u0648\u06cc\u0631\u0627\u06cc\u0634 \u06a9\u0631\u062f\u0647\u200c\u0627\u0645."
  const donePerfect = "\u0627\u0646\u062c\u0627\u0645 \u062f\u0627\u062f\u0647\u200c\u0627\u0645."
  const madePerfect = "\u0641\u0627\u06cc\u0644 \u0631\u0627 \u0633\u0627\u062e\u062a\u0647\u200c\u0627\u0645."
  const editingNow = "\u062f\u0627\u0631\u0645 \u0641\u0627\u06cc\u0644 \u0631\u0627 \u0648\u06cc\u0631\u0627\u06cc\u0634 \u0645\u06cc\u200c\u06a9\u0646\u0645."
  for (const text of [editedPerfect, donePerfect, madePerfect, editingNow]) {
    const found = detectProseActionClaim(text, { policy: p, toolCallsCompleted: 0 })
    expect(found.kind, text).toBe("repair")
    expect(found.claims.some((claim) => claim.language === "fa"), text).toBe(true)
  }
  const question = "\u0641\u0627\u06cc\u0644 \u0631\u0627 \u0648\u06cc\u0631\u0627\u06cc\u0634 \u06a9\u0631\u062f\u0645\u061f"
  expect(detectProseActionClaim(question, { policy: p, toolCallsCompleted: 0 }).kind)
    .toBe("text")
})

test("non-identifier required fields ride the index, reminder, example and template", () => {
  const p = normalizeToolRequest({ tools: [{ type: "function", function: {
    name: "read_file", description: "READ-DESC",
    parameters: { type: "object",
      properties: {
        "file path": { type: "string" }, "a.b": { type: "number" },
        count: { type: "integer" }, mode: { type: "string", enum: ["fast", "slow"] }
      },
      required: ["file path", "a.b", "count", "mode"],
      additionalProperties: false } } }] })
  const hash = toolPolicySchemaHash(p)
  const reminder = toolCallInstructionsFor(p, { sentSchemaHash: hash }).instructions
  expect(reminder).toContain('"file path"')
  expect(reminder).toContain('"a.b"')
  expect(reminder).not.toContain("READ-DESC")
  const full = toolCallInstructionsFor(p, {}).instructions
  const exampleLine = full.split("\n").find((line) => line.startsWith('{"name":"read_file"'))
  const example = JSON.parse(exampleLine)
  expect(Object.keys(example.arguments).sort())
    .toEqual(["a.b", "count", "file path", "mode"])
  expect(example.arguments.mode).toBe("fast")
  expect(typeof example.arguments.count).toBe("number")
  const bad = classifySiteToolResponse(exact('{"name":"read_file","arguments":{}}'), p)
  expect(bad.reason).toBe("arguments-invalid")
  const repair = toolCallRepairPrompt(bad, p, 1)
  const templateLine = repair.split("\n").find((line) => line.startsWith('{"name":"read_file"'))
  const template = JSON.parse(templateLine)
  expect(Object.keys(template.arguments).sort())
    .toEqual(["a.b", "count", "file path", "mode"])
  // Repair template placeholders are typed sentinels (H71-3,
  // 6971b216): copying one verbatim must never dispatch invented
  // typed arguments, unlike the few-shot example above.
  expect(template.arguments.count).toBe("<count:integer>")
  expect(template.arguments["a.b"]).toBe("<a.b:number>")
  expect(template.arguments.mode).toBe("<mode>")
})

test("guard schema-invalid repair can resend the one relevant schema", () => {
  const p = policy()
  const hash = toolPolicySchemaHash(p)
  const observed = observeToolCall(createAgentGuardState(),
    { name: "write_file", arguments: { path: "a", content: 42 } },
    { policy: p, definition: tools[0], omitRepairFormatBlock: true })
  expect(observed.decision.action).toBe("repair")
  expect(observed.decision.reason).toBe("arguments-invalid")
  const composed = observed.decision.repairPrompt
    + toolCallInstructionsFor(p, { sentSchemaHash: hash, repair: observed.decision })
      .instructions
  expect(occurrences(composed, TOOL_CALL_OPEN)).toBe(1)
  expect(occurrences(composed, "WRITE-DESC")).toBe(1)
  expect(composed).not.toContain("SHELL-DESC")
})

test("additionalProperties agrees between shallow and deep validation", () => {
  const p = normalizeToolRequest({ tools: [{ type: "function", function: {
    name: "t", parameters: { type: "object",
      properties: { a: { type: "string" } }, required: ["a", "a", "b"],
      additionalProperties: false } } }] })
  // "b" is required but not declared: additionalProperties:false still
  // forbids it, so the bridge must repair, not dispatch.
  const classified = classifySiteToolResponse(
    exact('{"name":"t","arguments":{"a":"x","b":1}}'), p)
  expect(classified.kind).toBe("repair")
  expect(classified.reason).toBe("arguments-invalid")
  // Duplicate required entries produce one issue, not two.
  const missing = classifySiteToolResponse(exact('{"name":"t","arguments":{}}'), p)
  expect(missing.issues.filter((issue) => issue === "missing:a").length).toBe(1)
  // patternProperties can declare the extra name: neither layer may
  // prove it additional (the deep layer escalates the keyword).
  const patterned = normalizeToolRequest({ tools: [{ type: "function", function: {
    name: "t", parameters: { type: "object",
      properties: { a: { type: "string" } },
      patternProperties: { "^x-": { type: "string" } },
      required: ["a"], additionalProperties: false } } }] })
  expect(classifySiteToolResponse(
    exact('{"name":"t","arguments":{"a":"x","x-1":"y"}}'), patterned).kind)
    .toBe("tool-call")
  const observed = observeToolCall(createAgentGuardState(),
    { name: "t", arguments: { a: "x", "x-1": "y" } },
    { policy: patterned, definition: patterned.tools[0] })
  expect(observed.decision.action).toBe("allow")
  expect(observed.decision.escalations.length).toBeGreaterThan(0)
})
