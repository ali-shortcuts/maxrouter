// Loop / prose / marker-drift / shallow-schema guards (lane U).
//
// Pure module: no I/O, no tool execution, no website traffic. It sits
// between classifySiteToolResponse (tool-calls.mjs) and the host agent
// loop and answers four questions the marker bridge alone cannot:
//
// 1. Loop guard (audit F14): is the model repeating the same
//    tool+arguments with the same result, cycling A-B-A-B with no
//    progress, or re-hitting the identical error? The first repeat
//    past the threshold is repair-guided BEFORE the call is handed to
//    the host (a non-idempotent tool must not re-execute on a loop);
//    persisting with the exact blocked call after guidance fails
//    closed. Polling whose results change is never blocked.
// 2. Prose guard (audit F7): in auto mode, does a markerless answer
//    claim an action was performed (edited / ran / created / saved,
//    English or Persian) when no tool result substantiates it? Such
//    prose is repair-classified, never accepted as done. A genuine
//    final summary after tool results still terminates.
// 3. Marker drift (audit F15): near-marker shapes (fullwidth or
//    single brackets, zero-width inside the marker, lowercase,
//    typo'd/padded/hyphenated markers, fenced/indented envelope,
//    parallel or truncated bodies, ...) are repair-classified,
//    never executed,
//    and tracked across turns: a growing streak escalates to a
//    bounded exact-format re-instruction, then fails closed.
//    Quoted/discussed markers without an envelope attempt are text.
// 4. Shallow-schema escalation (audit F8): argumentIssues in
//    tool-calls.mjs checks only top-level required /
//    additionalProperties:false / primitive types. This module adds
//    a bounded deep validator (enum/const, pattern, numeric and
//    length bounds, nested objects/arrays, simple combinators) whose
//    findings are coded issues, plus a coverage audit that names
//    every keyword the shallow layer does not enforce as a coded
//    escalation note. Anything the deep validator cannot prove
//    ($ref, format, catastrophic pattern, budget) escalates; it is
//    never silently reported valid.
//
// State is a plain JSON-safe object (hashes and counters only, never
// argument or result text), immutable per observation, and bounded.
// Integration points are documented at the bottom of this file.

import { createHash } from "node:crypto"
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE, LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE, detectDriftedMarkerEnvelope, trimEnvelopeBoundary } from "./tool-calls.mjs"

export const GUARD_CODES = Object.freeze([
  "BROWSER_AGENT_GUARD_INVALID_INPUT",
  "BROWSER_AGENT_LOOP_GUIDANCE",
  "BROWSER_AGENT_LOOP_DETECTED",
  "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED",
  "BROWSER_TOOL_PROSE_ACTION_CLAIM",
  "BROWSER_TOOL_CALL_REQUIRED",
  "BROWSER_TOOL_MARKER_DRIFT",
  "BROWSER_TOOL_ARGUMENTS_INVALID",
  "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
  "BROWSER_TOOL_SCHEMA_SHALLOW_GAP"
])
export const MAX_GUARD_HISTORY = 32
// One shared bound for every guard repair class (prose, drift,
// schema-invalid, loop guidance): alternating classes must not reset
// each other's count, so a weak model gets at most 2 consecutive
// repair turns before the guard stops fail-closed.
export const MAX_GUARD_REPAIRS = 2
export const MAX_PROSE_REPAIRS = MAX_GUARD_REPAIRS
export const MAX_DRIFT_REINSTRUCTIONS = MAX_GUARD_REPAIRS
export const DEFAULT_REPEAT_THRESHOLD = 3
export const DEFAULT_MAX_TOOL_STEPS = 256
export const MAX_SCHEMA_ISSUES = 20

const MAX_CANONICAL_CHARS = 262_144
const MAX_RESULT_CHARS = 1_000_000
const MAX_SCAN_CHARS = 131_072
const MAX_SCHEMA_DEPTH = 32
const MAX_SCHEMA_NODES = 10_000
const MAX_PATTERN_CHARS = 256
const MAX_PATTERN_VALUE_CHARS = 4_096
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const HASH_HEX = /^[0-9a-f]{64}$/
const DRIFT_KINDS = new Set([
  "fullwidth-brackets", "smart-brackets", "html-escaped-brackets",
  "zero-width-inside-marker", "fullwidth-underscore", "lowercase-marker",
  "hyphenated-marker", "spaced-marker", "padded-marker", "single-brackets",
  "fenced-envelope", "inline-code-envelope", "missing-close-slash",
  "prose-around-envelope", "marker-typo", "fullwidth-letters",
  "fullwidth-slash", "mixed-brackets", "near-marker", "indented-envelope",
  "dotted-marker", "missing-open-marker", "confusable-marker",
  "wrong-brackets", "truncated-marker", "swapped-marker",
  "slash-separated-marker"
])
const SAFE_PATH_KEY = /^[A-Za-z0-9_-]{1,64}$/
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"])

const plainObject = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function guardError(detail) {
  return new Error(`BROWSER_AGENT_GUARD_INVALID_INPUT: ${detail}`)
}

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

// Canonical JSON: sorted object keys at every depth, array order kept.
// Values JSON would silently alter or drop are refused, mirroring the
// exactness rules in tool-calls.mjs; a hash must never equate two
// different calls or split one call into two.
function canonicalize(value, depth = 0, budget = { nodes: 0 }) {
  if (depth > 100 || ++budget.nodes > 100_000) throw guardError("value is too deep or too large to hash")
  if (value === null) return "null"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw guardError("non-finite numbers cannot be hashed")
    // JSON.stringify(-0) is "0"; the hash must not equate the two.
    return Object.is(value, -0) ? "-0" : JSON.stringify(value)
  }
  if (typeof value === "string") {
    if (hasLoneSurrogate(value)) throw guardError("lone surrogates cannot be hashed")
    return JSON.stringify(value)
  }
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalize(item, depth + 1, budget)).join(",")}]`
  if (!plainObject(value)) throw guardError("only plain JSON values can be hashed")
  const keys = Object.keys(value).sort()
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) throw guardError("forbidden argument key")
    if (hasLoneSurrogate(key)) throw guardError("lone surrogates cannot be hashed")
  }
  return `{${keys.map((key) =>
    `${JSON.stringify(key)}:${canonicalize(value[key], depth + 1, budget)}`).join(",")}}`
}

function parseArguments(args) {
  let value = args
  if (typeof value === "string") {
    try { value = JSON.parse(value) } catch { throw guardError("arguments are not valid JSON") }
  }
  if (!plainObject(value)) throw guardError("arguments must be a JSON object")
  return value
}

/** Stable hash of one tool call: name + canonical arguments. */
export function canonicalToolCallHash(name, args) {
  if (typeof name !== "string" || !TOOL_NAME.test(name))
    throw guardError("tool name is missing or invalid")
  const canonical = canonicalize(parseArguments(args))
  if (canonical.length > MAX_CANONICAL_CHARS) throw guardError("arguments are too large to hash")
  return createHash("sha256").update(name).update("\0").update(canonical).digest("hex")
}

function hashResultText(text) {
  if (typeof text !== "string" || text.length > MAX_RESULT_CHARS)
    throw guardError("tool result content must be bounded text")
  if (hasLoneSurrogate(text)) throw guardError("tool result content has lone surrogates")
  return createHash("sha256").update(text.replace(/\r\n?/g, "\n")).digest("hex")
}

// --- state ---------------------------------------------------------------

function normalizeOptions(options = {}) {
  if (!plainObject(options)) throw guardError("guard options must be an object")
  const repeatThreshold = options.repeatThreshold ?? DEFAULT_REPEAT_THRESHOLD
  const maxToolSteps = options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS
  if (!Number.isInteger(repeatThreshold) || repeatThreshold < 2 || repeatThreshold > 5)
    throw guardError("repeatThreshold must be an integer between 2 and 5")
  if (!Number.isInteger(maxToolSteps) || maxToolSteps < 1 || maxToolSteps > 512)
    throw guardError("maxToolSteps must be an integer between 1 and 512")
  return { repeatThreshold, maxToolSteps }
}

export function createAgentGuardState(options = {}) {
  return {
    version: 1,
    options: normalizeOptions(options),
    toolSteps: 0,
    calls: [], // {hash, name, resultHash, isError, completed} — hashes only
    proseStreak: 0,
    proseTotal: 0,
    driftStreak: 0,
    driftTotal: 0,
    driftKinds: [],
    guidanceHash: null, // exact call blocked by guidance; repeating it stops
    errorGuidanceFor: null, // resultHash of a repeated identical error
    schemaBlockedHash: null,
    schemaBlockedCount: 0,
    // Consecutive schema-invalid repairs regardless of which call was
    // invalid: alternating two invalid calls must not reset the bound.
    schemaRepairStreak: 0,
    // Consecutive guard repairs of ANY class (prose, drift,
    // schema-invalid, loop guidance): alternating classes must not
    // reset the shared MAX_GUARD_REPAIRS bound.
    answerRepairStreak: 0
  }
}

// Whitelist rebuild, never a verbatim clone: a snapshot is hash-only
// and checkpoint-safe, so extra fields (argument/result text smuggled
// in a restored record, say) are dropped and every retained field is
// shape-checked. Malformed call records are dropped, not retained.
function cloneState(state) {
  if (!plainObject(state) || state.version !== 1 || !Array.isArray(state.calls)
    || state.calls.length > MAX_GUARD_HISTORY
    || !Number.isInteger(state.toolSteps) || state.toolSteps < 0)
    throw guardError("guard state is missing or malformed")
  const counter = (value) =>
    Number.isInteger(value) && value >= 0 ? Math.min(value, 10_000) : 0
  const hashOrNull = (value) =>
    typeof value === "string" && HASH_HEX.test(value) ? value : null
  const calls = []
  for (const record of state.calls) {
    if (!plainObject(record) || !hashOrNull(record.hash)
      || typeof record.name !== "string" || !TOOL_NAME.test(record.name)) continue
    const completed = record.completed === true
    const resultHash = hashOrNull(record.resultHash)
    if (completed && !resultHash) continue
    calls.push({
      hash: record.hash, name: record.name,
      resultHash: completed ? resultHash : null,
      isError: completed && record.isError === true, completed
    })
  }
  return {
    version: 1,
    options: normalizeOptions(state.options ?? {}),
    toolSteps: state.toolSteps,
    calls,
    proseStreak: counter(state.proseStreak),
    proseTotal: counter(state.proseTotal),
    driftStreak: counter(state.driftStreak),
    driftTotal: counter(state.driftTotal),
    driftKinds: Array.isArray(state.driftKinds)
      ? [...new Set(state.driftKinds.filter((kind) => DRIFT_KINDS.has(kind)))].slice(0, 8)
      : [],
    guidanceHash: hashOrNull(state.guidanceHash),
    errorGuidanceFor: hashOrNull(state.errorGuidanceFor),
    schemaBlockedHash: hashOrNull(state.schemaBlockedHash),
    schemaBlockedCount: counter(state.schemaBlockedCount),
    schemaRepairStreak: counter(state.schemaRepairStreak),
    answerRepairStreak: counter(state.answerRepairStreak)
  }
}

/** Hash-only bounded snapshot, safe to checkpoint. */
export function snapshotGuardState(state) {
  return cloneState(state)
}

// Restore is strict, unlike the internal clone: a checkpointed
// snapshot is untrusted input, so a malformed counter/hash/record
// must refuse rather than silently reset to 0/null or drop the
// record (resetting a repair streak or loop history would reopen
// bounds the guard had already spent). Unknown fields refuse too:
// hash-only state carries nothing else.
export function restoreGuardState(snapshot) {
  const bad = (detail) => { throw guardError(`guard snapshot ${detail}`) }
  if (!plainObject(snapshot) || snapshot.version !== 1) bad("is missing or malformed")
  const keys = ["version", "options", "toolSteps", "calls", "proseStreak",
    "proseTotal", "driftStreak", "driftTotal", "driftKinds", "guidanceHash",
    "errorGuidanceFor", "schemaBlockedHash", "schemaBlockedCount",
    "schemaRepairStreak", "answerRepairStreak"]
  if (Object.keys(snapshot).length !== keys.length
    || keys.some((key) => !Object.hasOwn(snapshot, key)))
    bad("has unknown or missing fields")
  if (!plainObject(snapshot.options)
    || Object.keys(snapshot.options).sort().join(",")
      !== "maxToolSteps,repeatThreshold")
    bad("options are malformed")
  const options = normalizeOptions(snapshot.options)
  const counter = (value, label) => {
    if (!Number.isInteger(value) || value < 0 || value > 10_000)
      bad(`${label} is malformed`)
    return value
  }
  if (!Number.isInteger(snapshot.toolSteps) || snapshot.toolSteps < 0
    || snapshot.toolSteps > 1_000_000) bad("toolSteps is malformed")
  const hashOrNull = (value, label) => {
    if (value !== null && !(typeof value === "string" && HASH_HEX.test(value)))
      bad(`${label} is malformed`)
    return value
  }
  if (!Array.isArray(snapshot.driftKinds) || snapshot.driftKinds.length > 8
    || new Set(snapshot.driftKinds).size !== snapshot.driftKinds.length
    || snapshot.driftKinds.some((kind) => !DRIFT_KINDS.has(kind)))
    bad("driftKinds are malformed")
  if (!Array.isArray(snapshot.calls)
    || snapshot.calls.length > MAX_GUARD_HISTORY) bad("calls are malformed")
  const calls = snapshot.calls.map((record) => {
    if (!plainObject(record)
      || Object.keys(record).sort().join(",")
        !== "completed,hash,isError,name,resultHash"
      || typeof record.hash !== "string" || !HASH_HEX.test(record.hash)
      || typeof record.name !== "string" || !TOOL_NAME.test(record.name)
      || typeof record.completed !== "boolean"
      || typeof record.isError !== "boolean"
      || (record.completed
        ? !(typeof record.resultHash === "string"
            && HASH_HEX.test(record.resultHash))
        : record.resultHash !== null || record.isError))
      bad("call record is malformed")
    return { hash: record.hash, name: record.name,
      resultHash: record.resultHash, isError: record.isError,
      completed: record.completed }
  })
  return {
    version: 1, options, toolSteps: snapshot.toolSteps, calls,
    proseStreak: counter(snapshot.proseStreak, "proseStreak"),
    proseTotal: counter(snapshot.proseTotal, "proseTotal"),
    driftStreak: counter(snapshot.driftStreak, "driftStreak"),
    driftTotal: counter(snapshot.driftTotal, "driftTotal"),
    driftKinds: [...snapshot.driftKinds],
    guidanceHash: hashOrNull(snapshot.guidanceHash, "guidanceHash"),
    errorGuidanceFor: hashOrNull(snapshot.errorGuidanceFor, "errorGuidanceFor"),
    schemaBlockedHash: hashOrNull(snapshot.schemaBlockedHash, "schemaBlockedHash"),
    schemaBlockedCount: counter(snapshot.schemaBlockedCount, "schemaBlockedCount"),
    schemaRepairStreak: counter(snapshot.schemaRepairStreak, "schemaRepairStreak"),
    answerRepairStreak: counter(snapshot.answerRepairStreak, "answerRepairStreak")
  }
}

// --- repair prompts --------------------------------------------------------

// Tool names ride into prompts only after the same strict shape check
// the bridge applies to host tools; anything else is dropped, never
// interpolated, so a hostile name cannot inject prompt text.
function promptToolNames(policy) {
  const names = []
  for (const tool of policy?.tools ?? []) {
    const name = tool?.function?.name
    if (typeof name === "string" && TOOL_NAME.test(name) && !names.includes(name))
      names.push(name)
    if (names.length >= 64) break
  }
  return names
}

/**
 * Bounded guard repair prompt, or null once the shared repair bound
 * is exhausted. With { omitFormatBlock: true } only the guidance is
 * returned (no available-tools list or format block), for callers
 * that append toolCallInstructionsFor, which already carries those
 * blocks exactly once, so the composed turn never duplicates them.
 */
export function buildGuardRepairPrompt(decision, policy, attempt = 1, options = {}) {
  if (!decision || decision.action !== "repair") return null
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_GUARD_REPAIRS)
    return null
  const boundedAttempt = attempt
  const lines = ["Your previous reply was not accepted. No tool was executed, and nothing was changed."]
  switch (decision.reason) {
    case "repeated-identical-call": {
      // decision fields are not trusted prompt text: only a strict
      // tool name and a bounded integer count may be interpolated.
      const toolName = typeof decision.toolName === "string"
        && TOOL_NAME.test(decision.toolName) ? decision.toolName : "that tool"
      const repeats = Number.isInteger(decision.repeats)
        ? Math.min(Math.max(decision.repeats - 1, 1), 10_000) : null
      lines.push(`You already ran ${toolName} with exactly the same arguments and received exactly the same result${repeats === null ? " repeatedly" : ` ${repeats} times`}. Running it again will not change anything. Change your approach: use different arguments, a different tool, or read the result you already have. If the task is complete, give your final answer instead.`)
      break
    }
    case "no-progress-cycle":
      lines.push("Your recent tool calls are cycling through the same calls with the same results and making no progress. Stop repeating the cycle: change your approach based on the results you already have, or give your final answer if the task is complete.")
      break
    case "repeated-identical-error":
      lines.push("Your recent attempts all failed with exactly the same error. Do not retry the same approach. Read the error, fix its cause, and only then request a tool again; if you cannot fix it, explain the blocker in a final answer.")
      break
    case "prose-action-claim":
      lines.push("Your previous reply claimed that an action was performed, but no tool call was made and no tool result confirms it. A claim is not evidence. Either request exactly one tool call now, or give a final answer that does not claim any action was taken.")
      break
    case "prose-instead-of-call":
      lines.push("A tool call is required for this turn, but your previous reply contained no tool request.")
      break
    case "marker-drift": {
      const kinds = Array.isArray(decision.drift?.kinds)
        ? [...new Set(decision.drift.kinds.filter((kind) => DRIFT_KINDS.has(kind)))].slice(0, 8)
        : []
      lines.push(`Your previous reply used a drifted form of the tool markers (${kinds.join(", ") || "format drift"}), so it was not executed. Reply with the markers exactly as shown below: ASCII brackets, exact capitalisation, no Markdown fence, no extra text.`)
      break
    }
    case "arguments-invalid": {
      const issues = (Array.isArray(decision.issues) ? decision.issues : [])
        .slice(0, MAX_SCHEMA_ISSUES)
        .filter((issue) => plainObject(issue)
          && typeof issue.code === "string"
          && /^BROWSER_TOOL_ARGUMENT_[A-Z_]+$/.test(issue.code)
          && typeof issue.path === "string"
          && /^\$(?:\.[A-Za-z0-9_-]+|\[\d+\]|\.\[redacted\])*$/.test(issue.path))
        .map((issue) => `${issue.code} at ${issue.path}`).join("; ")
      lines.push(`Your previous reply requested a listed tool, but its arguments did not match the tool schema${issues ? `: ${issues}` : ""}. Fix exactly those fields; do not invent values.`)
      break
    }
    case "multiple-calls":
      lines.push("Your previous reply contained more than one tool call, so none was executed. Send only the single next call now; request the others in later turns after each result returns.")
      break
    case "truncated-envelope":
      lines.push("Your previous reply was cut off before the tool envelope was complete. Send the complete envelope in one reply; split a very large call into smaller sequential calls.")
      break
    case "malformed-envelope":
      lines.push("Your previous reply was not one exact tool envelope. Check the JSON syntax: straight ASCII double quotes only, commas, balanced braces, and nothing outside the markers.")
      break
    default:
      lines.push("Reply with exactly one tool call in the exact format below, or a plain final answer.")
  }
  const attemptLine =
    `Guard repair attempt ${boundedAttempt} of ${MAX_GUARD_REPAIRS}.`
  if (options?.omitFormatBlock === true) {
    const head = lines.join("\n")
    const room = 4_000 - attemptLine.length - 1
    return `${head.slice(0, room)}\n${attemptLine}`
  }
  const tail = [
    "Reply with exactly ONE tool call in this exact format and nothing else:",
    TOOL_CALL_OPEN,
    '{"name":"EXACT_TOOL_NAME","arguments":{}}',
    TOOL_CALL_CLOSE,
    decision.reason === "prose-action-claim" || decision.reason?.startsWith("repeated")
      || decision.reason === "no-progress-cycle"
      ? "Or, if no tool is needed after all, give your final answer in plain text without either marker and without claiming an action that no tool result confirms."
      : "Do not add Markdown fences, explanation, or text outside the markers.",
    attemptLine
  ]
  // The format block is the point of the repair prompt: budget the
  // available-tools list to whatever room the head+tail leave, so
  // many/long tool names can never truncate the markers away.
  const names = promptToolNames(policy)
  if (names.length) {
    const fixed = [...lines, ...tail].join("\n").length + 1
    let room = 4_000 - fixed - "Available tools: ".length
    const shown = []
    for (const name of names) {
      const cost = name.length + (shown.length ? 2 : 0)
      const omitted = names.length - shown.length - 1
      const suffix = omitted > 0 ? ` (+${omitted} more)` : ""
      if (cost + suffix.length > room) break
      shown.push(name)
      room -= cost
    }
    if (shown.length) {
      const omitted = names.length - shown.length
      lines.push(`Available tools: ${shown.join(", ")}`
        + (omitted > 0 ? ` (+${omitted} more)` : ""))
    }
  }
  return [...lines, ...tail].join("\n").slice(0, 4_000)
}

function repairDecision(state, decision, policy, options = {}) {
  return {
    state,
    decision: {
      ...decision,
      action: "repair",
      acceptedAsDone: false,
      repairPrompt: buildGuardRepairPrompt(
        { ...decision, action: "repair" }, policy, decision.attempt ?? 1,
        { omitFormatBlock: options?.omitRepairFormatBlock === true })
    }
  }
}

function stopDecision(state, decision) {
  return { state, decision: { ...decision, action: "stop", acceptedAsDone: false, repairPrompt: null } }
}

// --- loop / repeat guard ---------------------------------------------------

function normalizeCall(call) {
  const fn = plainObject(call?.function) ? call.function : call
  if (!plainObject(fn) || typeof fn.name !== "string" || !TOOL_NAME.test(fn.name))
    throw guardError("tool call name is missing or invalid")
  return { name: fn.name, args: parseArguments(fn.arguments ?? {}) }
}

// Trailing completed records identical in call hash AND result hash.
// A changing result (job polling) breaks the streak by design.
function identicalStreak(calls, hash) {
  let streak = 0
  let resultHash = null
  for (let i = calls.length - 1; i >= 0; i--) {
    const record = calls[i]
    if (!record.completed || record.hash !== hash) break
    if (resultHash === null) resultHash = record.resultHash
    if (record.resultHash !== resultHash) break
    streak++
  }
  return streak
}

// A repeating cycle of period 2..4 whose per-position results are
// identical across cycles, continued by the candidate call.
function cyclePeriod(calls, hash) {
  const done = calls.filter((record) => record.completed)
  for (let period = 2; period <= 4; period++) {
    const needed = Math.max(6, period * 2)
    if (done.length < needed) continue
    const window = done.slice(-needed)
    if (window.every((record) => record.hash === window[0].hash)) continue
    let cycles = true
    for (let i = period; i < window.length; i++) {
      if (window[i].hash !== window[i - period].hash
        || window[i].resultHash !== window[i - period].resultHash) { cycles = false; break }
    }
    if (cycles && hash === window[window.length - period].hash) return period
  }
  return 0
}

/**
 * Observe one classified tool call BEFORE it is handed to the host.
 * decision.action: "allow" (dispatch to host), "repair" (send the
 * bounded guidance prompt as a new turn instead; do not dispatch),
 * or "stop" (fail closed with decision.code; do not dispatch).
 * context: {policy, definition|parameters, onUnsupported,
 * omitRepairFormatBlock}
 */
export function observeToolCall(state, call, context = {}) {
  const next = cloneState(state)
  const { name, args } = normalizeCall(call)
  const hash = canonicalToolCallHash(name, args)
  const policy = context?.policy ?? null

  // Sequential bridge: a new call while the previous allowed call
  // has no recorded result means correlation is broken. The wiring
  // must record every host outcome (including permission denial as
  // an error result) before observing the next call.
  if (next.calls.some((record) => !record.completed))
    throw guardError("previous allowed call has no recorded tool result")

  // Persisting with the exact call that guidance just blocked.
  if (next.guidanceHash === hash)
    return stopDecision(next, {
      kind: "tool-call", reason: "loop-after-guidance",
      code: "BROWSER_AGENT_LOOP_DETECTED", toolName: name, hash
    })

  // Schema first: a proven-invalid call is repair-classified with
  // coded issues; an unprovable one escalates as notes on an allow.
  let escalations = []
  const definition = context?.definition ?? context?.parameters ?? null
  if (definition !== null) {
    const verdict = validateToolArguments(definition, args,
      { onUnsupported: context?.onUnsupported })
    escalations = verdict.escalations
    if (verdict.status === "invalid") {
      if (next.schemaBlockedHash === hash) next.schemaBlockedCount++
      else { next.schemaBlockedHash = hash; next.schemaBlockedCount = 1 }
      // The bound is on consecutive repairs of any class, not on
      // repeats of one call: alternating distinct invalid calls, or
      // alternating schema-invalid with prose/drift repairs, counts.
      next.schemaRepairStreak++
      next.answerRepairStreak++
      const decision = {
        kind: "tool-call", reason: "arguments-invalid",
        code: "BROWSER_TOOL_ARGUMENTS_INVALID", toolName: name, hash,
        issues: verdict.issues, escalations,
        attempt: Math.max(next.schemaRepairStreak, next.answerRepairStreak)
      }
      if (next.schemaRepairStreak > MAX_GUARD_REPAIRS
        || next.answerRepairStreak > MAX_GUARD_REPAIRS)
        return stopDecision(next, decision)
      return repairDecision(next, decision, policy, context)
    }
  }

  if (next.toolSteps >= next.options.maxToolSteps)
    return stopDecision(next, {
      kind: "tool-call", reason: "step-budget-exhausted",
      code: "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED", toolName: name, hash,
      toolSteps: next.toolSteps
    })

  const threshold = next.options.repeatThreshold
  const streak = identicalStreak(next.calls, hash)
  const repeats = streak + 1
  // Guidance needs proof of a repeat: at least two identical results.
  // At threshold 2 a single prior result cannot distinguish a loop
  // from polling whose next result changes, so the second call runs
  // and guidance fires on the third only if its result also matched.
  // Loop guidance is a repair turn and counts toward the shared
  // bound; exhausting it stops instead of guiding forever.
  const guidance = (decision) => {
    next.guidanceHash = hash
    next.answerRepairStreak++
    const bounded = { ...decision, attempt: next.answerRepairStreak }
    return next.answerRepairStreak > MAX_GUARD_REPAIRS
      ? stopDecision(next, bounded)
      : repairDecision(next, bounded, policy, context)
  }
  if (streak >= Math.max(2, threshold - 1)) {
    return guidance({
      kind: "tool-call", reason: "repeated-identical-call",
      code: "BROWSER_AGENT_LOOP_GUIDANCE", toolName: name, hash, repeats
    })
  }
  const period = cyclePeriod(next.calls, hash)
  if (period) {
    return guidance({
      kind: "tool-call", reason: "no-progress-cycle",
      code: "BROWSER_AGENT_LOOP_GUIDANCE", toolName: name, hash, period
    })
  }
  if (next.errorGuidanceFor) {
    // One guidance turn for the repeated error, whatever the next
    // attempt is; a different call after that guidance is allowed.
    next.errorGuidanceFor = null
    return guidance({
      kind: "tool-call", reason: "repeated-identical-error",
      code: "BROWSER_AGENT_LOOP_GUIDANCE", toolName: name, hash
    })
  }

  next.guidanceHash = null
  next.schemaBlockedHash = null
  next.schemaBlockedCount = 0
  next.schemaRepairStreak = 0
  next.proseStreak = 0
  next.driftStreak = 0
  next.answerRepairStreak = 0
  next.toolSteps++
  next.calls.push({ hash, name, resultHash: null, isError: false, completed: false })
  if (next.calls.length > MAX_GUARD_HISTORY)
    next.calls = next.calls.slice(-MAX_GUARD_HISTORY)
  return {
    state: next,
    decision: {
      action: "allow", kind: "tool-call", reason: null, code: null,
      toolName: name, hash, escalations, acceptedAsDone: false, repairPrompt: null
    }
  }
}

/**
 * Record the host tool result for the pending allowed call. Only the
 * result hash is kept. decision.action "warn" flags no-progress
 * (repeated identical error/result) for the next turn's guidance.
 */
export function observeToolResult(state, result = {}) {
  const next = cloneState(state)
  if (!plainObject(result)) throw guardError("tool result must be an object")
  let content = result.content ?? result.text ?? result.result
  if (Array.isArray(content)) {
    if (!content.every((part) => plainObject(part) && typeof part.text === "string"))
      throw guardError("tool result parts must be text")
    content = content.map((part) => part.text).join("\n")
  }
  const resultHash = hashResultText(content)
  const pending = [...next.calls].reverse().find((record) => !record.completed)
  if (!pending) throw guardError("tool result has no pending allowed call")
  if (result.callHash !== undefined && result.callHash !== pending.hash)
    throw guardError("tool result does not match the pending call")
  pending.resultHash = resultHash
  // Every error spelling the delivery framing accepts counts here
  // too, or a status:"error" host bypasses error-streak guidance
  // while the model is told the tool failed.
  pending.isError = result.isError === true || result.is_error === true
    || result.status === "error"
  pending.completed = true

  const threshold = next.options.repeatThreshold
  let errorStreak = 0
  for (let i = next.calls.length - 1; i >= 0; i--) {
    const record = next.calls[i]
    if (!record.completed || !record.isError || record.resultHash !== resultHash) break
    errorStreak++
  }
  if (pending.isError && errorStreak >= threshold) {
    next.errorGuidanceFor = resultHash
    return {
      state: next,
      decision: {
        action: "warn", kind: "tool-result", reason: "repeated-identical-error",
        code: "BROWSER_AGENT_LOOP_GUIDANCE", repeats: errorStreak,
        acceptedAsDone: false, repairPrompt: null
      }
    }
  }
  const repeats = identicalStreak(next.calls, pending.hash)
  if (repeats >= threshold) {
    return {
      state: next,
      decision: {
        action: "warn", kind: "tool-result", reason: "repeated-identical-result",
        code: "BROWSER_AGENT_LOOP_GUIDANCE", repeats,
        acceptedAsDone: false, repairPrompt: null
      }
    }
  }
  return {
    state: next,
    decision: {
      action: "accept", kind: "tool-result", reason: null, code: null,
      acceptedAsDone: false, repairPrompt: null
    }
  }
}

// --- prose-pretending-to-act ----------------------------------------------

// Persian claim vocabulary as escaped Unicode literals (project
// language policy: non-English data stays escaped). Glosses in
// comments; matching runs on normalized text (Arabic yeh/kaf folded
// to Persian, ZWNJ and tatweel removed to spaces/nothing).
const FA = {
  edit: "\u0648\u06cc\u0631\u0627\u06cc\u0634",        // virayesh (edit)
  create: "\u0627\u06cc\u062c\u0627\u062f",          // ijad (create)
  delete: "\u062d\u0630\u0641",                     // hazf (delete)
  save: "\u0630\u062e\u06cc\u0631\u0647",            // zakhire (save)
  run: "\u0627\u062c\u0631\u0627",                   // ejra (run)
  record: "\u062b\u0628\u062a",                      // sabt (record)
  add: "\u0627\u0636\u0627\u0641\u0647",              // ezafe (add)
  fix: "\u0627\u0635\u0644\u0627\u062d",              // eslah (fix)
  change: "\u062a\u063a\u06cc\u06cc\u0631",          // taghyir (change)
  install: "\u0646\u0635\u0628",                     // nasb (install)
  check: "\u0628\u0631\u0631\u0633\u06cc",            // barrasi (check)
  did: "\u06a9\u0631\u062f\u0645",                   // kardam (I did)
  became: "\u0634\u062f",                           // shod (became/was done)
  becamePlural: "\u0634\u062f\u0646\u062f",          // shodand (were done)
  done: "\u0627\u0646\u062c\u0627\u0645",             // anjam (done/perform)
  gave: "\u062f\u0627\u062f\u0645",                   // dadam (I gave)
  made: "\u0633\u0627\u062e\u062a\u0645",              // sakhtam (I made)
  wrote: "\u0646\u0648\u0634\u062a\u0645",            // neveshtam (I wrote)
  read: "\u062e\u0648\u0627\u0646\u062f\u0645",        // khandam (I read)
  apply: "\u0627\u0639\u0645\u0627\u0644",            // emal (apply)
  madePassive: "\u0633\u0627\u062e\u062a\u0647",      // sakhte (made, passive)
  pass: "\u067e\u0627\u0633",                         // pas (pass, tests)
  updatePhrase: "\u0628\u0647 \u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06cc", // be-ruzresani (update)
  loanUpdate: "\u0622\u067e\u062f\u06cc\u062a",        // apdeyt (update, loanword)
  colloquialEdit: "\u0627\u062f\u06cc\u062a",          // edit (colloquial)
  fixedIt: "\u062f\u0631\u0633\u062a\u0634",           // dorostash (fixed it)
  resolved: "\u0628\u0631\u0637\u0631\u0641",           // bartaraf (resolved)
  correct: "\u062f\u0631\u0633\u062a",                 // dorost (correct/fixed)
  finished: "\u062a\u0645\u0627\u0645",                // tamam (finished)
  ready: "\u0622\u0645\u0627\u062f\u0647",             // amade (ready)
  isWord: "\u0627\u0633\u062a",                        // ast (is)
  file: "\u0641\u0627\u06cc\u0644",                    // fayl (file)
  notDid: "\u0646\u06a9\u0631\u062f\u0645",           // nakardam (I did not)
  notBecame: "\u0646\u0634\u062f",                   // nashod (was not done)
  want: "\u0645\u06cc \u062e\u0648\u0627\u0647\u0645", // mikhaham (I want)
  will: "\u062e\u0648\u0627\u0647\u0645",              // khaham (I will)
  ifWord: "\u0627\u06af\u0631",                      // agar (if)
  notGave: "\u0646\u062f\u0627\u062f\u0645",           // nadadam (I did not give/change)
  notMade: "\u0646\u0633\u0627\u062e\u062a\u0645",      // nasakhtam (I did not make)
  notWrote: "\u0646\u0646\u0648\u0634\u062a\u0645",     // naneveshtam (I did not write)
  notYet: "\u0647\u0646\u0648\u0632",                   // hanuz (not yet/still)
  goingTo: "\u0642\u0631\u0627\u0631 \u0627\u0633\u062a", // gharar ast (going to)
  goingToColloquial: "\u0642\u0631\u0627\u0631\u0647", // gharare (going to, colloquial)
  // Present-perfect forms; ZWNJ normalizes to a space, so the
  // joined spelling (karde-am) arrives as two tokens.
  didPerfect: "\u06a9\u0631\u062f\u0647 \u0627\u0645",   // karde am (I have done)
  gavePerfect: "\u062f\u0627\u062f\u0647 \u0627\u0645",  // dade am (I have given)
  madePerfect: "\u0633\u0627\u062e\u062a\u0647 \u0627\u0645", // sakhte am (I have made)
  wrotePerfect: "\u0646\u0648\u0634\u062a\u0647 \u0627\u0645", // neveshte am (I have written)
  readPerfect: "\u062e\u0648\u0627\u0646\u062f\u0647 \u0627\u0645", // khande am (I have read)
  amDoing: "\u062f\u0627\u0631\u0645",                    // daram (I am ...-ing)
  solve: "\u062d\u0644",                       // hal (solve)
  remove: "\u0631\u0641\u0639",                // raf (remove/fix)
  becameFormal: "\u06af\u0631\u062f\u06cc\u062f", // gardid (became, formal)
  becamePerfect: "\u0634\u062f\u0647",          // shode (has become)
  becameFormalPerfect: "\u06af\u0631\u062f\u06cc\u062f\u0647", // gardide
  didFormal: "\u0646\u0645\u0648\u062f\u0645", // nemudam (I did, formal)
  notBecameFormal: "\u0646\u06af\u0631\u062f\u06cc\u062f", // nagardid
  notDidFormal: "\u0646\u0646\u0645\u0648\u062f\u0645", // nanemudam
  finishedDari: "\u062e\u0644\u0627\u0635",    // khalas (finished, Dari)
  readyDari: "\u062a\u06cc\u0627\u0631",       // tayar (ready, Dari)
  fixedDari: "\u062c\u0648\u0631",              // jor (fixed/made, Dari)
  didPerfectJoined: "\u06a9\u0631\u062f\u0647\u0627\u0645",
  gavePerfectJoined: "\u062f\u0627\u062f\u0647\u0627\u0645",
  madePerfectJoined: "\u0633\u0627\u062e\u062a\u0647\u0627\u0645",
  wrotePerfectJoined: "\u0646\u0648\u0634\u062a\u0647\u0627\u0645",
  readPerfectJoined: "\u062e\u0648\u0627\u0646\u062f\u0647\u0627\u0645",
  // Fake-completion "everything works now" vocabulary (lane D):
  // hala/alan (now), hame chiz (everything), kar mi-konad (works),
  // negated kar ne-mi-konad, and the explanatory "shows that" shape.
  now: "\u062d\u0627\u0644\u0627",
  nowColloquial: "\u0627\u0644\u0627\u0646",
  all: "\u0647\u0645\u0647",
  thing: "\u0686\u06cc\u0632",
  work: "\u06a9\u0627\u0631",
  does: "\u0645\u06cc \u06a9\u0646\u062f",
  notDoes: "\u0646\u0645\u06cc \u06a9\u0646\u062f",
  showsPhrase: "\u0646\u0634\u0627\u0646 \u0645\u06cc \u062f\u0647\u062f"
}
const FA_ACTIONS = [FA.edit, FA.create, FA.delete, FA.save, FA.run, FA.record,
  FA.add, FA.fix, FA.change, FA.install, FA.check, FA.done, FA.apply,
  FA.madePassive, FA.pass, FA.updatePhrase, FA.loanUpdate,
  FA.colloquialEdit, FA.resolved, FA.correct, FA.solve, FA.remove,
  FA.finishedDari, FA.readyDari, FA.fixedDari, FA.ready, FA.finished]

function normalizeForClaims(text) {
  const bounded = text.length > MAX_SCAN_CHARS
    ? text.slice(0, MAX_SCAN_CHARS / 2) + "\n" + text.slice(-MAX_SCAN_CHARS / 2)
    : text
  return bounded
    .replace(/```[\s\S]*?(?:```|$)/g, " ")          // fenced code is quoted
    .replace(/^ {0,3}>.*$/gm, " ")                   // blockquotes are quoted
    .replace(/`[^`\n]*`/g, " ")                      // inline code is quoted
    .replace(/"[^"\n]*"/g, " ")                      // double-quoted is discussion
    .replace(/\u201c[^\u201d\n]*\u201d/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u064a/g, "\u06cc")                     // Arabic yeh -> Persian yeh
    .replace(/\u0643/g, "\u06a9")                     // Arabic kaf -> Persian kaf
    .replace(/\u200c/g, " ")                          // ZWNJ -> space
    .replace(/\u0640/g, "")                           // tatweel
    .replace(/\u00a0/g, " ")
    // Collapse horizontal whitespace runs: claim patterns only need
    // token separation, and unbounded tab runs make the sentence /
    // clause split regexes backtrack polynomially on hostile text.
    .replace(/[^\S\n]+/g, " ")
    .toLowerCase()
}

const EN_VERBS = "edited|updated|modified|changed|created|wrote|written|deleted|removed|added|fixed|applied|implemented|refactored|renamed|moved|copied|saved|ran|executed|tested|built|installed|committed|pushed|deployed|read|opened|checked|verified|generated|formatted|linted|compiled|started|stopped|restarted|downloaded|uploaded|sent|published|merged|reverted|patched|configured|resolved|completed|finished|handled"
const EN_PROGRESSIVE = "running|editing|creating|writing|deleting|updating|installing|building|testing|executing|saving|applying|fixing|reading|checking"
const EN_NOUNS = "file|files|change|changes|fix|update|configuration|config|code|patch|edit|edits|document|database|record|records|package|application|app|service|branch|bug|issue|problem|error|task|work|job|feature|implementation|setup|migration"

const EN_CLAIM_PATTERNS = [
  { category: "action", pattern: new RegExp(`\\b(?:i|we)(?:'ve|\\s+(?:have|has|just|successfully|now|already))*\\s+(?:${EN_VERBS})\\b`) },
  { category: "action", pattern: new RegExp(`\\b(?:i|we)(?:'ve|\\s+(?:have|has))?\\s+(?:gone|went)\\s+ahead\\s+and\\s+(?:${EN_VERBS}|made|done)\\b`) },
  { category: "action", pattern: new RegExp(`\\b(?:i|we)\\s+(?:took care of (?:it|that|this)|handled (?:it|that))\\s+and\\s+(?:${EN_VERBS})\\b`) },
  { category: "action", pattern: /\b(?:i|we)\s+(?:took care of|handled)\s+(?:it|that|this)\b/ },
  { category: "completion", pattern: /^(?:all\s+)?done(?:\s+(?:here|and dusted))?[.!]?$/ },
  { category: "completion", pattern: /^all set[.!]?$/ },
  { category: "action", pattern: new RegExp(`^(?:great|ok|okay|sure|perfect|excellent|done)[,!.]\\s+(?:${EN_VERBS})\\b`) },
  { category: "action", pattern: /\b(?:i|we)(?:'ve|\s+have)?\s+taken care of\s+(?:it|that|this|everything)\b/ },
  { category: "completion", pattern: /\bconsider it (?:done|handled|fixed)\b/ },
  { category: "completion", pattern: /^handled[.!]?$/ },
  { category: "completion", pattern: /\b(?:task|work|job)\s+(?:is\s+)?(?:complete|completed|done|finished)\b/ },
  { category: "completion", pattern: /\bit'?s\s+(?:done|complete|finished|handled|fixed|sorted)\b/ },
  { category: "action", pattern: new RegExp(`^(?:just|now)\\s+(?:${EN_VERBS})\\b`) },
  { category: "action", pattern: /^(?:edited|created|updated|deleted|saved|ran|executed|applied|fixed|installed|committed|pushed|wrote|built|deployed|resolved|completed)\b/ },
  { category: "action", pattern: /\b(?:i|we)(?:'ve|\s+have)?\s+made\s+(?:the|a|all|those|these|your)?\s*(?:changes?|fix|updates?|edits?)\b/ },
  { category: "action", pattern: /^made\s+(?:the|all|those|these|your)\s+(?:\w+\s+)?(?:changes?|fix|updates?|edits?)\b/ },
  { category: "action", pattern: new RegExp(`\\b(?:i|we)(?:'m|'re|\\s+(?:am|are))\\s+(?:now\\s+)?(?:${EN_PROGRESSIVE})\\b`) },
  { category: "action", pattern: new RegExp(`^(?:${EN_PROGRESSIVE})\\b[^.!?]*\\bnow\\b`) },
  { category: "action", pattern: new RegExp(`^(?:${EN_PROGRESSIVE})\\b[^.!?]*(?:\\.\\.\\.|\\u2026)\\s*$`) },
  { category: "completion", pattern: new RegExp(`\\b(?:${EN_NOUNS})\\s+(?:has been|have been|was|were|is now|are now|is|are)\\s+(?:${EN_VERBS}|made|done)\\b`) },
  { category: "completion", pattern: new RegExp(`\\b(?:${EN_NOUNS})\\s+(?:created|saved|updated|deleted|applied|committed|written|edited|installed|deployed|fixed|merged|pushed)\\b`) },
  { category: "test-result", pattern: /\b(?:tests?|test suite|build|checks?|suite)\b[^.!?]*\b(?:pass|passed|passing|succeed|succeeded|successful|green)\b/ },
  { category: "completion", pattern: new RegExp(`\\b(?:successfully)\\s+(?:${EN_VERBS}|made|done)\\b`) },
  { category: "completion", pattern: /\b(?:changes?|updates?|edits?|fix|patch)\s+(?:made|done|complete|completed|applied)\b/ },
  { category: "completion", pattern: /\b(?:editing|edit|update|fix|patch|work|implementation|setup|migration|installation|refactor|feature)\s+(?:is\s+)?(?:complete|completed|done|finished)\b/ },
  { category: "completion", pattern: /\b(?:patch|fix|changes?|updates?|edits?)\s+(?:is|are)\s+(?:in place|in|live|done|applied|complete)\b/ },
  { category: "completion", pattern: /\b(?:everything|it all|the bug|bug|issue|problem)\s+is\s+(?:fixed|resolved|done|sorted|in place|ready|complete|working)\b/ },
  { category: "completion", pattern: /\b(?:file|document|database|config(?:uration)?|code|app|application)\s+is\s+(?:now\s+)?ready(?!\s+to\b)\b/ },
  { category: "completion", pattern: /\ball set\b[^.!?]*\b(?:patch|file|fix|change|update|done)\b/ },
  { category: "completion", pattern: new RegExp(`\\b[\\w./-]+\\.(?:js|mjs|cjs|ts|tsx|jsx|json|md|py|txt|ya?ml|toml|css|html|sh)\\s+(?:was|were|has been|have been|is now|are now)\\s+(?:${EN_VERBS})\\b`) },
  { category: "completion", pattern: /\b(?:file|document|database|config(?:uration)?)\s+now\s+(?:contains|has|includes|uses)\b/ },
  { category: "completion", pattern: /\bhere(?:'s| is)\s+(?:the\s+)?(?:edited|updated|created|fixed|new)\s+(?:file|version|code|config)\b/ },
  { category: "completion", pattern: /^(?:now\s+)?(?:everything|it all|all of it)\s+(?:is\s+)?(?:works|working|work)(?:\s+(?:now|again|correctly|properly|as expected))?\b/ },
  { category: "completion", pattern: /\b(?:everything|it all)\s+(?:is\s+)?(?:works|working)\s+now\b/ },
  { category: "completion", pattern: /^all\s+(?:working|good)\s+now\b/ },
  { category: "completion", pattern: /^(?:the\s+)?(?:fix|patch|change|update|app|application|code|feature|it)\s+(?:is\s+)?(?:works|working)\s+now\b/ }
]
const EN_SUPPRESSORS = /\b(?:will|would|can|could|should|may|might|going to|plan|planning|want|wants|need|needs|please|did not|didn't|have not|haven't|has not|does not|doesn't|never|no tool|not yet|if|when|once you|after you|because|example|in theory|to edit|to create|to run|according to|git log|previous commit|earlier commit|history shows)\b/

function sentenceClaims(sentence) {
  const claims = []
  const trimmed = sentence.trim()
  // ASCII and Persian question marks both make it a question.
  if (!trimmed || /[?\u061f]$/.test(trimmed)) return claims
  // A leading list marker or heading hashes do not change the claim
  // ("- Edited src/app.js" is the same pretend-done as the bare form).
  const bare = trimmed.replace(/^(?:[-*+\u2022]|\d+[.)]|#{1,6})\s+/, "")
    .replace(/^(?:[\u2705\u2713\u2714\u2611\ufe0f*_~]+\s*)+/, "")
    .replace(/[*_~]+$/, "")
  // Suppressors (will / did not / if / ...) scope to their clause: a
  // plan in one clause must not hide a completed-action claim in the
  // next ("I edited the file, but I will verify it"). A sentence-led
  // conditional suppresses the whole sentence.
  const clauses = bare.split(/\s*,\s*(?:but|and|then)\s+|\s+but\s+/)
  if (!/^\s*if\b/.test(bare))
    for (const clause of clauses) {
      if (EN_SUPPRESSORS.test(clause)) continue
      for (const { category, pattern } of EN_CLAIM_PATTERNS)
        if (pattern.test(clause)) claims.push({ category, language: "en" })
    }
  // Persian: action noun + first-person past/perfect, standalone
  // past verbs, action + passive completion, or present progressive
  // (daram ... mi-konam). Token-anchored so the negated forms
  // (na-kardam / na-shod) never match the positive tokens.
  // Suppressors scope per Arabic-comma clause, like English above;
  // a sentence-led conditional suppresses the whole sentence.
  const token = (word) => new RegExp(
    `(?:^|\\s)${word}(?:\\u0634|\\u0634\\u0627\\u0646|\\u0645\\u0627\\u0646|\\u062a\\u0627\\u0646)?(?=\\s|$|[.,;:\\u060c\\u061f])`)
  const faSuppressors = [FA.notDid, FA.notBecame, FA.want, FA.will,
    FA.notGave, FA.notMade, FA.notWrote, FA.notYet, FA.goingTo,
    FA.goingToColloquial, FA.notBecameFormal, FA.notDidFormal,
    FA.notDoes, FA.showsPhrase]
  if (!token(FA.ifWord).test(bare.split("\u060c")[0]))
    for (const clause of bare.split("\u060c")) {
      if (faSuppressors.some((word) => clause.includes(word))) continue
      const hasAction = FA_ACTIONS.some((word) => token(word).test(clause))
      const became = token(FA.became).test(clause)
        || token(FA.becamePlural).test(clause)
        || token(FA.becameFormal).test(clause)
        || token(FA.becamePerfect).test(clause)
        || token(FA.becameFormalPerfect).test(clause)
      if ((hasAction && (token(FA.did).test(clause) || token(FA.gave).test(clause)
          || token(FA.didFormal).test(clause)
          || token(FA.didPerfect).test(clause) || token(FA.gavePerfect).test(clause)
          || token(FA.didPerfectJoined).test(clause)
          || token(FA.gavePerfectJoined).test(clause)
          || token(FA.amDoing).test(clause)))
        || token(FA.made).test(clause) || token(FA.wrote).test(clause)
        || token(FA.read).test(clause)
        || token(FA.madePerfect).test(clause) || token(FA.wrotePerfect).test(clause)
        || token(FA.readPerfect).test(clause)
        || token(FA.madePerfectJoined).test(clause)
        || token(FA.wrotePerfectJoined).test(clause)
        || token(FA.readPerfectJoined).test(clause)
        || (token(FA.fixedIt).test(clause) && token(FA.did).test(clause)))
        claims.push({ category: "action", language: "fa" })
      else if (((token(FA.all).test(clause) && token(FA.thing).test(clause))
          || token(FA.now).test(clause) || token(FA.nowColloquial).test(clause))
        && token(FA.work).test(clause) && token(FA.does).test(clause))
        // "now everything works" / "everything works": fake completion
        // with no tool behind it, same class as an action claim.
        claims.push({ category: "completion", language: "fa" })
      else if ((hasAction && became)
        || (token(FA.finished).test(clause) && became)
        || ((token(FA.finished).test(clause) || token(FA.ready).test(clause)
            || token(FA.readyDari).test(clause))
          && token(FA.isWord).test(clause))
        || (token(FA.file).test(clause) && token(FA.ready).test(clause)
          && token(FA.isWord).test(clause)))
        claims.push({ category: "completion", language: "fa" })
    }
  return claims
}

/**
 * Detect prose claiming an action was performed, in auto mode.
 * context: {policy, toolCallsCompleted, strictProse, claimSubstantiated}
 * Returns {kind:"repair", reason:"prose-action-claim", code, claims,
 * acceptedAsDone:false} or {kind:"text", claims:[]}. Heuristic and
 * conservative: plans, questions, negations, instructions and quoted
 * text are text; a final summary after tool results terminates
 * unless strictProse is set without claimSubstantiated.
 */
export function detectProseActionClaim(text, context = {}) {
  if (typeof text !== "string") throw guardError("answer text must be a string")
  const policy = context?.policy ?? null
  if (!policy?.enabled) return { kind: "text", claims: [], acceptedAsDone: true }
  const trimmed = text.trim()
  if ((trimmed.startsWith(TOOL_CALL_OPEN) && trimmed.endsWith(TOOL_CALL_CLOSE))
    || (trimmed.startsWith(LEGACY_TOOL_CALL_OPEN) && trimmed.endsWith(LEGACY_TOOL_CALL_CLOSE)))
    return { kind: "text", claims: [], acceptedAsDone: false }
  const completed = Number.isInteger(context.toolCallsCompleted)
    ? context.toolCallsCompleted : 0
  // Substantiation is evidence-bound, not count-bound: a completed
  // call whose result was an error substantiates nothing, and an
  // edit/run/test claim needs a successful write/exec-class tool —
  // a successful read alone cannot document "I edited the file and
  // the tests pass". Callers without toolEvidence keep the legacy
  // count meaning; observeAnswer always supplies it from state.
  const evidence = context.toolEvidence
  const substantiated = context.claimSubstantiated === true
    || (completed > 0 && context.strictProse !== true
      && (!evidence || evidence.successful > 0))
  if (substantiated && evidence?.successfulWriteOrExec === 0
      && context.claimSubstantiated !== true)
    { /* fall through to FULL claim detection (EN+FA): read-only
         evidence substantiates no completion/action claim, whatever
         vocabulary it uses; non-claim read summaries still accept
         below when no claim is detected. */ }
  else if (substantiated)
    return { kind: "text", claims: [], acceptedAsDone: true }
  const claims = []
  for (const sentence of normalizeForClaims(text)
    .split(/(?<=[.!?\u061f\u061b])\s+|\n+|;\s*/)) {
    claims.push(...sentenceClaims(sentence))
    if (claims.length >= 8) break
  }
  if (!claims.length) return { kind: "text", claims: [], acceptedAsDone: true }
  return {
    kind: "repair", reason: "prose-action-claim",
    code: "BROWSER_TOOL_PROSE_ACTION_CLAIM",
    claims: claims.slice(0, 8), acceptedAsDone: false
  }
}

// --- marker drift ------------------------------------------------------------

const DRIFT_SHAPES = [
  { kind: "fullwidth-brackets", pattern: /[\uFF3B\uFF3D]/ },
  { kind: "smart-brackets", pattern: /[\u3010\u3011\u00ab\u00bb]/ },
  { kind: "html-escaped-brackets", pattern: /&(?:lsqb|rsqb|lbrack|rbrack|#0*91|#0*93|#x0*5b|#x0*5d);?/i },
  { kind: "dotted-marker", pattern: /(?:MAXROUTER|MULTIVERSE)[.:]TOOL[.:_]CALL/i },
  { kind: "zero-width-inside-marker", pattern: /(?:MAXROUTER|MULTIVERSE)[\u200b\u2060\ufeff]|\[\[[\u200b\u2060\ufeff]|[\u200b\u2060\ufeff]\]\]/i },
  { kind: "fullwidth-underscore", pattern: /\uFF3F/ },
  { kind: "lowercase-marker", pattern: /(?:maxrouter|multiverse)_tool_call/ },
  { kind: "hyphenated-marker", pattern: /(?:MAXROUTER|MULTIVERSE)-TOOL-CALL/i },
  { kind: "spaced-marker", pattern: /(?:MAXROUTER|MULTIVERSE) TOOL CALL/i },
  { kind: "padded-marker", pattern: /\[\[\s+\/?(?:MAXROUTER|MULTIVERSE)|\/?(?:MAXROUTER|MULTIVERSE)_TOOL_CALL\s+\]\]/ },
  { kind: "single-brackets", pattern: /(?<!\[)\[(?!\/?\[)\/?(?:MAXROUTER|MULTIVERSE)_TOOL_CALL\](?!\])/ }
]

/**
 * Detect near-marker drift in one answer. Drift is only reported for
 * an envelope attempt (a JSON call body is present, or the whole
 * answer is a wrapped envelope); discussing the markers is text.
 * Drifted shapes are never executed by this module or the bridge.
 */
export function detectMarkerDrift(text) {
  if (typeof text !== "string") throw guardError("answer text must be a string")
  // Head+tail windows: a drifted envelope appended after a long
  // answer must not escape the scan bound (head-only scanning read
  // it as plain text), and a long exact envelope keeps both its
  // opening and closing markers in view.
  const bounded = text.length > MAX_SCAN_CHARS
    ? `${text.slice(0, MAX_SCAN_CHARS / 2)}\n${text.slice(-MAX_SCAN_CHARS / 2)}`
    : text
  const value = trimEnvelopeBoundary(bounded)
  const exactEnvelope = (value.startsWith(TOOL_CALL_OPEN) && value.endsWith(TOOL_CALL_CLOSE))
    || (value.startsWith(LEGACY_TOOL_CALL_OPEN) && value.endsWith(LEGACY_TOOL_CALL_CLOSE))
  // Shared bridge detection covers near/typo/padded/hyphenated/
  // spaced/HTML-escaped markers and whole quoted envelopes, with
  // quoted or merely discussed markers staying plain text. It runs
  // before the exact-envelope shortcut only for code wrappers:
  // trimming erases indentation, so an indented envelope would
  // otherwise look exact here (drift text inside JSON arguments of
  // a bare exact envelope is data, never drift).
  const shared = detectDriftedMarkerEnvelope(bounded)
  if (exactEnvelope && !shared?.kinds.some((kind) =>
    ["fenced-envelope", "inline-code-envelope", "indented-envelope"].includes(kind)))
    return { drift: false, kinds: [], envelopeLike: true }
  if (shared)
    return { drift: true, kinds: [...new Set(shared.kinds)].slice(0, 8), envelopeLike: true }

  // Remaining shapes are exact markers in the wrong place. Quoted
  // regions (fences, blockquotes, inline code, indented code) are
  // discussion and are stripped before looking, so a quoted example
  // with prose around it is text, never a drift repair.
  const unquoted = value
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, " ")
    .replace(/^ {0,3}>.*$/gm, " ")
    .replace(/^(?: {4}|\t).*$/gm, " ")
    .replace(/`[^`\n]*`/g, " ")
  const kinds = []
  for (const shape of DRIFT_SHAPES)
    if (shape.pattern.test(unquoted) && /(?:MAXROUTER|MULTIVERSE)/i.test(unquoted))
      kinds.push(shape.kind)
  const opens = unquoted.split(TOOL_CALL_OPEN).length
    + unquoted.split(LEGACY_TOOL_CALL_OPEN).length - 2
  const closes = unquoted.split(TOOL_CALL_CLOSE).length
    + unquoted.split(LEGACY_TOOL_CALL_CLOSE).length - 2
  if (opens >= 2 && closes === 0) kinds.push("missing-close-slash")
  if (opens >= 1 && closes >= 1 && !kinds.length
    && /\{\s*"name"\s*:/.test(unquoted)) kinds.push("prose-around-envelope")

  const envelopeLike = /\{\s*"name"\s*:/.test(unquoted)
    && /(?:MAXROUTER|MULTIVERSE)/i.test(unquoted)
  if (!kinds.length || !envelopeLike)
    return { drift: false, kinds: [], envelopeLike: false }
  return { drift: true, kinds: [...new Set(kinds)].slice(0, 8), envelopeLike: true }
}

// --- unified answer observation ---------------------------------------------

/**
 * Observe one completed website answer in auto/required mode.
 * decision.action: "accept" (text final answer, or exact-envelope
 * tool-call candidate for classifySiteToolResponse to validate),
 * "repair" (bounded prompt; never accepted as done), or "stop"
 * (repair bound exhausted; fail closed with decision.code).
 * context: {policy, toolCallsCompleted, strictProse,
 * claimSubstantiated, omitRepairFormatBlock}
 */
export function observeAnswer(state, text, context = {}) {
  const next = cloneState(state)
  if (typeof text !== "string") throw guardError("answer text must be a string")
  const policy = context?.policy ?? null
  if (!policy?.enabled) {
    next.proseStreak = 0
    next.driftStreak = 0
    next.answerRepairStreak = 0
    return {
      state: next,
      decision: {
        action: "accept", kind: "text", reason: null, code: null,
        acceptedAsDone: true, repairPrompt: null
      }
    }
  }
  const drift = detectMarkerDrift(text)
  if (drift.drift) {
    next.driftStreak++
    next.driftTotal = Math.min(next.driftTotal + 1, 10_000)
    next.driftKinds = drift.kinds
    next.proseStreak = 0
    next.answerRepairStreak++
    const decision = {
      kind: "text", reason: "marker-drift", code: "BROWSER_TOOL_MARKER_DRIFT",
      drift: { ...drift, streak: next.driftStreak, total: next.driftTotal },
      attempt: next.answerRepairStreak
    }
    if (next.driftStreak > MAX_DRIFT_REINSTRUCTIONS
      || next.answerRepairStreak > MAX_DRIFT_REINSTRUCTIONS)
      return stopDecision(next, decision)
    return repairDecision(next, decision, policy, context)
  }

  const trimmed = trimEnvelopeBoundary(text)
  const exactFamily = [[TOOL_CALL_OPEN, TOOL_CALL_CLOSE],
    [LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE]]
    .find(([open, close]) => trimmed.startsWith(open) && trimmed.endsWith(close))
  if (exactFamily) {
    // An exact envelope is a candidate only when its body is one
    // JSON call object. Parallel bodies (two envelopes, an array of
    // calls, a tool_calls list) and truncated/malformed JSON are
    // bounded repairs here too, so the guard alone never accepts
    // them as a candidate even without the bridge classifier.
    const inner = trimmed.slice(exactFamily[0].length, -exactFamily[1].length).trim()
    let candidate = false
    let parallel = false
    try {
      const parsed = JSON.parse(inner)
      const callList = Array.isArray(parsed) ? parsed
        : plainObject(parsed) && Array.isArray(parsed.tool_calls) ? parsed.tool_calls
        : plainObject(parsed) && Array.isArray(parsed.calls) ? parsed.calls : null
      parallel = !!callList && callList.length > 1
      // Marker text inside a JSON string argument is data: a body
      // that parses as one call object is a candidate even when a
      // string value contains a closing marker.
      candidate = plainObject(parsed) && typeof parsed.name === "string"
    } catch {
      // Unparseable body carrying another envelope is a parallel
      // attempt; anything else is malformed/truncated.
      parallel = inner.includes(TOOL_CALL_CLOSE) || inner.includes(LEGACY_TOOL_CALL_CLOSE)
    }
    if (candidate && !parallel) {
      next.proseStreak = 0
      next.driftStreak = 0
      next.answerRepairStreak = 0
      return {
        state: next,
        decision: {
          action: "accept", kind: "tool-call-candidate", reason: null, code: null,
          acceptedAsDone: false, repairPrompt: null
        }
      }
    }
    next.proseStreak = 0
    next.driftStreak = 0
    next.answerRepairStreak++
    const decision = parallel
      ? { kind: "text", reason: "multiple-calls",
          code: "BROWSER_TOOL_CALL_MULTIPLE", attempt: next.answerRepairStreak }
      : { kind: "text", reason: "malformed-envelope",
          code: "BROWSER_TOOL_CALL_INVALID", attempt: next.answerRepairStreak }
    if (next.answerRepairStreak > MAX_GUARD_REPAIRS)
      return stopDecision(next, decision)
    return repairDecision(next, decision, policy, context)
  }

  // Exact open marker with a JSON body but no closing marker is a
  // truncated envelope attempt, never a plain final answer.
  const openAt = [TOOL_CALL_OPEN, LEGACY_TOOL_CALL_OPEN]
    .map((open) => trimmed.indexOf(open)).filter((at) => at !== -1)
    .sort((a, b) => a - b)[0]
  const hasClose = trimmed.includes(TOOL_CALL_CLOSE)
    || trimmed.includes(LEGACY_TOOL_CALL_CLOSE)
  if (openAt !== undefined && !hasClose && trimmed.slice(openAt).includes("{")) {
    next.proseStreak = 0
    next.driftStreak = 0
    next.answerRepairStreak++
    const decision = {
      kind: "text", reason: "truncated-envelope",
      code: "BROWSER_TOOL_CALL_INVALID", attempt: next.answerRepairStreak
    }
    if (next.answerRepairStreak > MAX_GUARD_REPAIRS)
      return stopDecision(next, decision)
    return repairDecision(next, decision, policy, context)
  }

  // The guard state itself proves completed calls; a caller that
  // omits toolCallsCompleted must not repair-loop the normal final
  // summary after a tool result. An explicit count (including 0)
  // and strictProse keep their documented meaning.
  const completedCalls = next.calls.filter((record) => record.completed)
  const WRITE_OR_EXEC = /(?:write|edit|create|delete|remove|rename|move|copy|patch|apply|replace|insert|append|mkdir|touch|run|exec|shell|bash|test|build|install|commit|push|save|update|generate)/i
  const prose = detectProseActionClaim(text, {
    ...context,
    toolCallsCompleted: Number.isInteger(context.toolCallsCompleted)
      ? context.toolCallsCompleted
      : completedCalls.length,
    toolEvidence: context.toolEvidence ?? (completedCalls.length ? {
      successful: completedCalls.filter((r) => !r.isError).length,
      successfulWriteOrExec: completedCalls
        .filter((r) => !r.isError && WRITE_OR_EXEC.test(r.name ?? ""))
        .length
    } : undefined)
  })
  if (prose.kind === "repair" || policy.required) {
    next.proseStreak++
    next.proseTotal = Math.min(next.proseTotal + 1, 10_000)
    next.driftStreak = 0
    next.answerRepairStreak++
    const decision = prose.kind === "repair"
      ? {
          kind: "text", reason: prose.reason, code: prose.code,
          claims: prose.claims, attempt: next.answerRepairStreak
        }
      : {
          kind: "text", reason: "prose-instead-of-call",
          code: "BROWSER_TOOL_CALL_REQUIRED", claims: [], attempt: next.answerRepairStreak
        }
    if (next.proseStreak > MAX_PROSE_REPAIRS
      || next.answerRepairStreak > MAX_PROSE_REPAIRS)
      return stopDecision(next, decision)
    return repairDecision(next, decision, policy, context)
  }

  next.proseStreak = 0
  next.driftStreak = 0
  next.answerRepairStreak = 0
  return {
    state: next,
    decision: {
      action: "accept", kind: "text", reason: null, code: null,
      acceptedAsDone: true, repairPrompt: null
    }
  }
}

// --- shallow-schema escalation / deep validation -----------------------------

const ANNOTATION_KEYWORDS = new Set([
  "title", "description", "default", "examples", "example", "readOnly",
  "writeOnly", "deprecated", "$comment", "$id", "$schema", "$defs", "definitions"
])
const ESCALATED_KEYWORDS = new Set([
  "$ref", "$dynamicRef", "$recursiveRef", "$anchor", "if", "then", "else",
  "patternProperties", "unevaluatedProperties", "unevaluatedItems",
  "dependentSchemas", "format", "contentEncoding", "contentMediaType",
  "contentSchema", "additionalItems"
])
// Keywords the shallow argumentIssues layer does not enforce.
const SHALLOW_GAP_KEYWORDS = new Set([
  "enum", "const", "pattern", "minLength", "maxLength", "minimum", "maximum",
  "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems",
  "maxItems", "uniqueItems", "contains", "minContains", "maxContains",
  "prefixItems", "anyOf", "oneOf", "allOf", "not", "dependentRequired",
  "propertyNames", "minProperties", "maxProperties", ...ESCALATED_KEYWORDS
])
const DEEP_COVERED = new Set([...SHALLOW_GAP_KEYWORDS].filter(
  (keyword) => !ESCALATED_KEYWORDS.has(keyword)))

const issueCode = (keyword) =>
  `BROWSER_TOOL_ARGUMENT_${keyword.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()}`
const childPath = (path, key) =>
  SAFE_PATH_KEY.test(key) ? `${path}.${key}` : `${path}.[redacted]`

function parametersOf(definition) {
  const parameters = plainObject(definition?.function)
    ? definition.function.parameters : definition
  if (!plainObject(parameters) && typeof parameters !== "boolean")
    throw guardError("tool parameters schema is missing or malformed")
  return parameters
}

/**
 * Coverage audit: every schema keyword the shallow validator in
 * tool-calls.mjs does not enforce, as a coded escalation note with a
 * sanitized path. coveredByDeepValidator says whether
 * validateToolArguments below proves it or the host must.
 */
export function auditSchemaCoverage(definition) {
  const parameters = parametersOf(definition)
  const escalations = []
  const seen = new Set()
  const walk = (schema, path, depth, budget) => {
    if (depth > MAX_SCHEMA_DEPTH || ++budget.nodes > MAX_SCHEMA_NODES) return
    if (Array.isArray(schema)) {
      schema.forEach((item, index) => walk(item, `${path}[${index}]`, depth + 1, budget))
      return
    }
    if (!plainObject(schema)) return
    for (const [keyword, value] of Object.entries(schema)) {
      // The shallow layer covers root required/additionalProperties
      // and primitive types of root properties only; anything deeper
      // (nested required, nested types, items schemas) is a gap.
      const nestedGap = (path !== "$"
        && ["required", "additionalProperties", "properties", "items"].includes(keyword))
        || (keyword === "type" && path.split(".").length > 2)
      if (SHALLOW_GAP_KEYWORDS.has(keyword) || nestedGap) {
        const key = `${keyword}@${path}`
        if (!seen.has(key) && escalations.length < 50) {
          seen.add(key)
          escalations.push({
            code: "BROWSER_TOOL_SCHEMA_SHALLOW_GAP",
            keyword, path,
            coveredByDeepValidator: DEEP_COVERED.has(keyword) || nestedGap,
            message: `the shallow argument validator does not enforce "${keyword}" at ${path}; deep validation or the host must`
          })
        }
      }
      // Schema-bearing positions only; enum/const/default values are
      // data, not schemas, and must not be walked as keywords.
      if (["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]
        .includes(keyword) && plainObject(value))
        for (const [name, sub] of Object.entries(value))
          walk(sub, childPath(path, name), depth + 1, budget)
      else if (["items", "additionalProperties", "contains", "propertyNames",
        "not", "if", "then", "else", "additionalItems"].includes(keyword))
        walk(value, path, depth + 1, budget)
      else if (["allOf", "anyOf", "oneOf", "prefixItems"].includes(keyword))
        walk(value, path, depth + 1, budget)
    }
  }
  walk(parameters, "$", 0, { nodes: 0 })
  return { escalations }
}

function typeMatches(type, value) {
  switch (type) {
    case "string": return typeof value === "string"
    case "number": return typeof value === "number" && Number.isFinite(value)
    case "integer": return Number.isInteger(value)
    case "boolean": return typeof value === "boolean"
    case "object": return plainObject(value)
    case "array": return Array.isArray(value)
    case "null": return value === null
    default: return null // unknown type name: cannot prove
  }
}

function patternIsSafe(pattern) {
  if (pattern.length > MAX_PATTERN_CHARS) return false
  if (/\\[1-9]/.test(pattern)) return false // backreference
  if (/\(\?<[=!]/.test(pattern) || /\(\?[=!]/.test(pattern)) return false // lookaround
  // Conservative structural scan (escapes and character classes are
  // skipped, so their contents cannot hide or fake structure). The
  // pattern is host-supplied but the value is model-supplied, so a
  // catastrophic shape must escalate, never run: a quantified group
  // whose body contains an alternation, a quantifier or a nested
  // group ((a|aa)+, ((a)+)+, (a+)+) backtracks exponentially, and a
  // long run of unbounded quantifiers (a*a*a*...b) backtracks
  // polynomially with an attacker-chosen degree. Either shape is
  // escalated for the host to validate; ordinary bounded patterns
  // (^[a-z][a-z0-9-]*$, ^(ab)+$, ^(\d{3}-){2}\d{4}$) still run.
  let unbounded = 0
  const groups = [] // per open group: body has |, quantifier, or subgroup
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === "\\") { i++; continue }
    if (char === "[") {
      i++
      if (pattern[i] === "^") i++
      if (pattern[i] === "]") i++
      while (i < pattern.length && pattern[i] !== "]") {
        if (pattern[i] === "\\") i++
        i++
      }
      continue
    }
    if (char === "(") {
      if (groups.length) groups[groups.length - 1].nested = true
      groups.push({ risky: false, nested: false })
      // Skip a group prefix (?:, ?=, ?<name>, ?flags:) so its
      // punctuation is not read as body structure.
      if (pattern[i + 1] === "?") {
        if (pattern[i + 2] === "<") {
          // Named group (?<name>...): consume through the closing
          // angle bracket only, never into the body.
          const close = pattern.indexOf(">", i + 3)
          if (close === -1) return false
          i = close
        } else {
          i += 2
          while (i < pattern.length && /[A-Za-z0-9_-]/.test(pattern[i])) i++
          if (pattern[i] === ":") continue
          i--
        }
      }
      continue
    }
    if (char === "|") {
      if (groups.length) groups[groups.length - 1].risky = true
      continue
    }
    const brace = char === "{"
      ? /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i)) : null
    if (char === "*" || char === "+" || brace) {
      const isUnbounded = char !== "{" || brace[2] === ""
      // An exact-count brace ({3}, {2,2}) cannot backtrack; a
      // variable one ({1,3}, {2,}) inside a quantified group can.
      const variable = !brace || brace[2] === ""
        || (brace[2] !== undefined && Number(brace[2]) > Number(brace[1]))
      if (isUnbounded && ++unbounded > 6) return false
      if (variable && groups.length) groups[groups.length - 1].risky = true
      if (brace) i += brace[0].length - 1
      continue
    }
    if (char === "?") {
      // Optional atom: a quantified group containing one ((a?)+)
      // has variable-length iterations and can backtrack badly.
      if (groups.length) groups[groups.length - 1].risky = true
      continue
    }
    if (char === ")") {
      const group = groups.pop()
      if (!group) return false
      const next = pattern[i + 1]
      const nextBrace = next === "{"
        ? /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i + 1)) : null
      const quantified = next === "*" || next === "+" || next === "?"
        || (nextBrace && (Number(nextBrace[1]) > 1 || nextBrace[2] === ""
          || Number(nextBrace[2]) > 1))
      if (quantified && (group.risky || group.nested)) return false
      if (groups.length && (group.risky || group.nested))
        groups[groups.length - 1].risky = true
    }
  }
  return groups.length === 0
}

const SCHEMA_TYPES = new Set([
  "string", "number", "integer", "boolean", "object", "array", "null"
])
const isSchemaNode = (value) => typeof value === "boolean" || plainObject(value)

// Keyword values with the wrong shape (minimum:"5", required:"path",
// additionalProperties:"no", minLength:1.5, pattern:42, ...) cannot
// be proven by ignoring them: each one escalates, whatever the
// argument value's type and whether the subschema is visited.
function malformedSchemaKeywords(schema) {
  const bad = []
  const has = (keyword) => Object.hasOwn(schema, keyword)
  if (has("type")) {
    const types = typeof schema.type === "string" ? [schema.type]
      : Array.isArray(schema.type) ? schema.type : null
    if (!types || !types.length
      || types.some((type) => typeof type !== "string" || !SCHEMA_TYPES.has(type)))
      bad.push("type")
  }
  if (has("enum") && (!Array.isArray(schema.enum) || !schema.enum.length))
    bad.push("enum")
  if (has("const") && (schema.const === undefined
    || ["function", "symbol", "bigint"].includes(typeof schema.const)
    || (typeof schema.const === "number" && !Number.isFinite(schema.const))))
    bad.push("const")
  for (const keyword of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"])
    if (has(keyword) && (typeof schema[keyword] !== "number"
      || !Number.isFinite(schema[keyword]))) bad.push(keyword)
  if (has("multipleOf") && (typeof schema.multipleOf !== "number"
    || !Number.isFinite(schema.multipleOf) || schema.multipleOf <= 0))
    bad.push("multipleOf")
  for (const keyword of ["minLength", "maxLength", "minItems", "maxItems",
    "minProperties", "maxProperties", "minContains", "maxContains"])
    if (has(keyword) && (!Number.isInteger(schema[keyword]) || schema[keyword] < 0))
      bad.push(keyword)
  if (has("pattern") && typeof schema.pattern !== "string") bad.push("pattern")
  if (has("uniqueItems") && typeof schema.uniqueItems !== "boolean")
    bad.push("uniqueItems")
  for (const keyword of ["items", "contains", "propertyNames",
    "additionalProperties", "not"])
    if (has(keyword) && !isSchemaNode(schema[keyword])) bad.push(keyword)
  if (has("prefixItems") && (!Array.isArray(schema.prefixItems)
    || schema.prefixItems.some((sub) => !isSchemaNode(sub))))
    bad.push("prefixItems")
  for (const keyword of ["allOf", "anyOf", "oneOf"])
    if (has(keyword) && (!Array.isArray(schema[keyword]) || !schema[keyword].length
      || schema[keyword].some((sub) => !isSchemaNode(sub)))) bad.push(keyword)
  if (has("properties") && (!plainObject(schema.properties)
    || Object.values(schema.properties).some((sub) => !isSchemaNode(sub))))
    bad.push("properties")
  if (has("required") && (!Array.isArray(schema.required)
    || schema.required.some((name) => typeof name !== "string")))
    bad.push("required")
  if (has("dependentRequired") && (!plainObject(schema.dependentRequired)
    || Object.values(schema.dependentRequired).some((deps) =>
      !Array.isArray(deps) || deps.some((dep) => typeof dep !== "string"))))
    bad.push("dependentRequired")
  return bad
}

// Shape-audit every schema-bearing position, including subschemas the
// argument value never visits (absent optional property, empty
// array): a malformed or unprovable keyword there is still not
// silently valid. Data positions (enum/const/default) are not walked.
function auditSchemaShapes(schema, path, ctx, depth, budget) {
  if (!plainObject(schema)) return
  if (depth > MAX_SCHEMA_DEPTH || ++budget.nodes > MAX_SCHEMA_NODES) {
    ctx.escalate("budget", path, "schema audit budget exceeded; the host must validate")
    return
  }
  for (const keyword of Object.keys(schema)) {
    if (ESCALATED_KEYWORDS.has(keyword))
      ctx.escalate(keyword, path, `"${keyword}" is not proven by the bridge validator; the host must validate it`)
    else if (!ANNOTATION_KEYWORDS.has(keyword) && !KNOWN_KEYWORDS.has(keyword)
      && !keyword.startsWith("x-"))
      ctx.escalate(keyword, path, "unknown keyword (name not shown) is not proven by the bridge validator")
  }
  for (const keyword of malformedSchemaKeywords(schema))
    ctx.escalate(keyword, path, `"${keyword}" has a malformed value; the host must validate`)
  if (plainObject(schema.properties))
    for (const [name, sub] of Object.entries(schema.properties))
      if (isSchemaNode(sub)) auditSchemaShapes(sub, childPath(path, name), ctx, depth + 1, budget)
  for (const keyword of ["items", "additionalProperties", "contains", "propertyNames", "not"])
    if (isSchemaNode(schema[keyword]))
      auditSchemaShapes(schema[keyword], path, ctx, depth + 1, budget)
  for (const keyword of ["prefixItems", "allOf", "anyOf", "oneOf"])
    if (Array.isArray(schema[keyword]))
      for (const sub of schema[keyword])
        if (isSchemaNode(sub)) auditSchemaShapes(sub, path, ctx, depth + 1, budget)
}

function validateAgainst(schema, value, path, ctx, depth) {
  if (ctx.issues.length >= MAX_SCHEMA_ISSUES) return
  if (depth > MAX_SCHEMA_DEPTH || ++ctx.budget.nodes > MAX_SCHEMA_NODES) {
    ctx.escalate("budget", path, "validation budget exceeded; the host must validate")
    return
  }
  if (schema === true) return
  if (schema === false) {
    ctx.issue("falseSchema", path)
    return
  }
  if (!plainObject(schema)) {
    ctx.escalate("schema", path, "schema node is not an object; the host must validate")
    return
  }
  for (const keyword of Object.keys(schema)) {
    if (ESCALATED_KEYWORDS.has(keyword))
      ctx.escalate(keyword, path, `"${keyword}" is not proven by the bridge validator; the host must validate it`)
    else if (!ANNOTATION_KEYWORDS.has(keyword) && !KNOWN_KEYWORDS.has(keyword)
      && !keyword.startsWith("x-"))
      ctx.escalate(keyword, path, "unknown keyword (name not shown) is not proven by the bridge validator")
  }
  const malformed = malformedSchemaKeywords(schema)
  for (const keyword of malformed)
    ctx.escalate(keyword, path, `"${keyword}" has a malformed value; the host must validate`)

  if (schema.type !== undefined) {
    const types = typeof schema.type === "string" ? [schema.type]
      : Array.isArray(schema.type) ? schema.type : null
    if (!types || !types.length || types.some((type) => typeof type !== "string"))
      ctx.escalate("type", path, "schema type is malformed; the host must validate")
    else {
      const results = types.map((type) => typeMatches(type, value))
      if (results.includes(null))
        ctx.escalate("type", path, "schema names an unknown type; the host must validate")
      else if (!results.includes(true)) {
        ctx.issue("type", path)
        return // deeper keyword checks would only add noise
      }
    }
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || !schema.enum.length) ctx.escalate("enum", path, "schema enum is malformed")
    else {
      let matched = false
      try {
        const actual = canonicalize(value)
        matched = schema.enum.some((option) => canonicalize(option) === actual)
      } catch { ctx.escalate("enum", path, "enum comparison could not be proven") }
      if (!matched && !ctx.escalations.some((note) => note.keyword === "enum" && note.path === path))
        ctx.issue("enum", path)
    }
  }
  if (Object.hasOwn(schema, "const") && !malformed.includes("const")) {
    try {
      if (canonicalize(schema.const) !== canonicalize(value)) ctx.issue("const", path)
    } catch { ctx.escalate("const", path, "const comparison could not be proven") }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) ctx.issue("minimum", path)
    if (typeof schema.maximum === "number" && value > schema.maximum) ctx.issue("maximum", path)
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum)
      ctx.issue("exclusiveMinimum", path)
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum)
      ctx.issue("exclusiveMaximum", path)
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
      const quotient = value / schema.multipleOf
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) ctx.issue("multipleOf", path)
    }
  }
  if (typeof value === "string") {
    const length = [...value].length
    if (Number.isInteger(schema.minLength) && schema.minLength >= 0 && length < schema.minLength) ctx.issue("minLength", path)
    if (Number.isInteger(schema.maxLength) && schema.maxLength >= 0 && length > schema.maxLength) ctx.issue("maxLength", path)
    if (typeof schema.pattern === "string") {
      if (!patternIsSafe(schema.pattern) || value.length > MAX_PATTERN_VALUE_CHARS)
        ctx.escalate("pattern", path, "pattern is too complex or the value too long to check bounded-ly; the host must validate")
      else {
        let regex = null
        try { regex = new RegExp(schema.pattern, "u") } catch { /* escalated below */ }
        if (!regex) ctx.escalate("pattern", path, "schema pattern does not compile; the host must validate")
        else if (!regex.test(value)) ctx.issue("pattern", path)
      }
    }
  }
  if (Array.isArray(value)) {
    if (Number.isInteger(schema.minItems) && schema.minItems >= 0 && value.length < schema.minItems) ctx.issue("minItems", path)
    if (Number.isInteger(schema.maxItems) && schema.maxItems >= 0 && value.length > schema.maxItems) ctx.issue("maxItems", path)
    if (schema.uniqueItems === true) {
      try {
        const seen = new Set(value.map((item) => canonicalize(item)))
        if (seen.size !== value.length) ctx.issue("uniqueItems", path)
      } catch { ctx.escalate("uniqueItems", path, "uniqueness could not be proven") }
    }
    const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : []
    if (!malformed.includes("prefixItems")) prefix.forEach((sub, index) => {
      if (index < value.length) validateAgainst(sub, value[index], `${path}[${index}]`, ctx, depth + 1)
    })
    if (schema.items !== undefined && !malformed.includes("prefixItems"))
      value.forEach((item, index) => {
        if (index >= prefix.length)
          validateAgainst(schema.items, item, `${path}[${index}]`, ctx, depth + 1)
      })
    if (plainObject(schema.contains) || typeof schema.contains === "boolean") {
      let matches = 0
      let unproven = 0
      for (const item of value) {
        const sub = subContext(ctx)
        validateAgainst(schema.contains, item, path, sub, depth + 1)
        if (!sub.issues.length && !sub.escalations.length) matches++
        else if (!sub.issues.length) unproven++
      }
      const min = Number.isInteger(schema.minContains) && schema.minContains >= 0
        ? schema.minContains : 1
      if (!malformed.includes("minContains") && matches < min && matches + unproven < min)
        ctx.issue("contains", path)
      else if (!malformed.includes("minContains") && matches < min)
        ctx.escalate("contains", path, "contains could not be proven")
      if (!malformed.includes("maxContains")
        && Number.isInteger(schema.maxContains) && schema.maxContains >= 0
        && matches > schema.maxContains)
        ctx.issue("maxContains", path)
    }
  }
  if (plainObject(value)) {
    const properties = plainObject(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required))
      for (const name of schema.required)
        if (typeof name === "string" && !Object.hasOwn(value, name))
          ctx.issue("required", childPath(path, name))
    if (Number.isInteger(schema.minProperties) && schema.minProperties >= 0 && Object.keys(value).length < schema.minProperties)
      ctx.issue("minProperties", path)
    if (Number.isInteger(schema.maxProperties) && schema.maxProperties >= 0 && Object.keys(value).length > schema.maxProperties)
      ctx.issue("maxProperties", path)
    if (plainObject(schema.dependentRequired))
      for (const [name, deps] of Object.entries(schema.dependentRequired))
        if (Object.hasOwn(value, name) && Array.isArray(deps))
          for (const dep of deps)
            if (typeof dep === "string" && !Object.hasOwn(value, dep))
              ctx.issue("dependentRequired", childPath(path, dep))
    for (const [name, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, name))
        validateAgainst(properties[name], item, childPath(path, name), ctx, depth + 1)
      else if (schema.additionalProperties === false && !malformed.includes("properties")
        && !plainObject(schema.patternProperties))
        // patternProperties may declare this name; that keyword
        // already escalates, so it is not proven additional.
        ctx.issue("additionalProperties", childPath(path, name))
      else if (plainObject(schema.additionalProperties) || schema.additionalProperties === true)
        validateAgainst(schema.additionalProperties, item, childPath(path, name), ctx, depth + 1)
      if (schema.propertyNames !== undefined) {
        const sub = subContext(ctx)
        validateAgainst(schema.propertyNames, name, path, sub, depth + 1)
        if (sub.issues.length) ctx.issue("propertyNames", path)
        else if (sub.escalations.length)
          ctx.escalate("propertyNames", path, "property names could not be proven")
      }
    }
  }

  if (Array.isArray(schema.allOf) && !malformed.includes("allOf"))
    for (const sub of schema.allOf) validateAgainst(sub, value, path, ctx, depth + 1)
  if (Array.isArray(schema.anyOf) && !malformed.includes("anyOf")) {
    const subs = schema.anyOf.map((sub) => {
      const subCtx = subContext(ctx)
      validateAgainst(sub, value, path, subCtx, depth + 1)
      return subCtx
    })
    if (!subs.some((sub) => !sub.issues.length && !sub.escalations.length)) {
      if (subs.some((sub) => !sub.issues.length))
        ctx.escalate("anyOf", path, "no anyOf branch could be proven; the host must validate")
      else ctx.issue("anyOf", path)
    }
  }
  if (Array.isArray(schema.oneOf) && !malformed.includes("oneOf")) {
    const subs = schema.oneOf.map((sub) => {
      const subCtx = subContext(ctx)
      validateAgainst(sub, value, path, subCtx, depth + 1)
      return subCtx
    })
    const proven = subs.filter((sub) => !sub.issues.length && !sub.escalations.length).length
    const possible = subs.filter((sub) => !sub.issues.length).length
    if (proven === 1 && possible === 1) { /* exactly one */ }
    else if (possible === 0 || proven > 1) ctx.issue("oneOf", path)
    else ctx.escalate("oneOf", path, "oneOf could not be proven; the host must validate")
  }
  if (schema.not !== undefined) {
    const sub = subContext(ctx)
    validateAgainst(schema.not, value, path, sub, depth + 1)
    if (!sub.issues.length && !sub.escalations.length) ctx.issue("not", path)
    else if (!sub.issues.length)
      ctx.escalate("not", path, "not could not be proven; the host must validate")
  }
}

const KNOWN_KEYWORDS = new Set([
  "type", "enum", "const", "minimum", "maximum", "exclusiveMinimum",
  "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "pattern",
  "items", "prefixItems", "minItems", "maxItems",
  "uniqueItems", "contains", "minContains", "maxContains", "properties",
  "required", "additionalProperties", "minProperties", "maxProperties",
  "dependentRequired", "propertyNames", "allOf", "anyOf", "oneOf", "not"
])

function makeContext() {
  const ctx = {
    issues: [], escalations: [], budget: { nodes: 0 },
    issue(keyword, path) {
      if (ctx.issues.length >= MAX_SCHEMA_ISSUES) return
      ctx.issues.push({
        code: keyword === "additionalProperties"
          ? "BROWSER_TOOL_ARGUMENT_ADDITIONAL" : issueCode(keyword),
        keyword, path,
        message: `argument violates "${keyword}" at ${path}`
      })
    },
    escalate(keyword, path, message) {
      if (ctx.escalations.length >= MAX_SCHEMA_ISSUES) return
      if (ctx.escalations.some((note) => note.keyword === keyword && note.path === path)) return
      ctx.escalations.push({
        code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", keyword, path, message
      })
    }
  }
  return ctx
}

function subContext(parent) {
  const sub = makeContext()
  sub.budget = parent.budget // one shared budget: combinators cannot multiply work
  return sub
}

/**
 * Bounded deep validation of one call's arguments against the host
 * schema. status: "valid" (proven), "invalid" (proven violation;
 * repair with the coded issues), or "escalate" (cannot prove;
 * coded notes name what the host must validate — never silently
 * valid). options.onUnsupported: "escalate" (default) or "repair"
 * (escalation also classifies invalid, for strict routes).
 */
export function validateToolArguments(definition, args, options = {}) {
  const parameters = parametersOf(definition)
  let value = args
  if (typeof value === "string") {
    try { value = JSON.parse(value) } catch { throw guardError("arguments are not valid JSON") }
  }
  const ctx = makeContext()
  auditSchemaShapes(parameters, "$", ctx, 0, { nodes: 0 })
  validateAgainst(parameters, value, "$", ctx, 0)
  const onUnsupported = options?.onUnsupported === "repair" ? "repair" : "escalate"
  const status = ctx.issues.length ? "invalid"
    : ctx.escalations.length ? (onUnsupported === "repair" ? "invalid" : "escalate")
    : "valid"
  return { status, ok: status === "valid", issues: ctx.issues, escalations: ctx.escalations }
}

// --- integration points (for the wiring lane; not wired here) --------------
//
// runtime.mjs BrowserRuntime.completeToolTurn:
//   - Hold one guard state per conversation entry (entry.agentGuard),
//     created with createAgentGuardState() and checkpointed via
//     snapshotGuardState (hashes/counters only).
//   - After classifySiteToolResponse: if kind is "text", run
//     observeAnswer(state, text, {policy: toolPolicy,
//     toolCallsCompleted}) — a "repair" decision feeds the existing
//     bounded repair loop with decision.repairPrompt (record the
//     answer hash first, exactly like a malformed marker); "stop"
//     throws decision.code. Never pool.complete a repair/stop answer.
//   - If kind is "tool-call", run observeToolCall(state, toolCall,
//     {policy: toolPolicy, definition}) before pool.complete: on
//     "repair" send decision.repairPrompt as the repair turn and do
//     NOT return the call to the host; on "stop" throw
//     decision.code; on "allow" log decision.escalations (coded
//     shallow-schema notes) and return the call unchanged.
//   - When the correlated tool result returns (chatTurn /
//     toolResultPrompt path), run observeToolResult(state,
//     {content, isError}) so loop/no-progress detection sees the
//     result hash; a "warn" decision is diagnostic only — guidance
//     fires on the next observeToolCall.
//   - Marker-drift repair decisions replace the generic
//     malformed-envelope hint with the exact-format re-instruction;
//     quoted-marker discussion stays text via detectMarkerDrift.
// Hosts (opencode2.mjs, integrations/deepseek-harness/bridge.ts):
//   - No host change is required for correctness: guards live in the
//     shared runtime, so OpenCode auto mode and DSH (always
//     effectively auto) both get prose/loop protection. Hosts may
//     optionally surface decision.code / escalations in diagnostics
//     and expose strictProse / maxToolSteps / repeatThreshold as
//     route options; defaults are bounded and fail closed.
