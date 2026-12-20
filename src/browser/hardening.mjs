// Proven-pattern adoptions (docs/HARDENING-PATTERNS.md):
//
// 1. Structural fingerprint + diff — the observe-before-act /
//    snapshot-identity idea from Playwright MCP accessibility
//    snapshots and Stagehand observe(), reduced to what MaxRouter
//    may safely keep: a hash over the ALREADY-sanitized structural
//    snapshot (control counts, composer shape, near-composer button
//    role/label/testid/type/disabled/position-bucket). Two failures
//    with the same fingerprint are the same layout shape; a changed
//    fingerprint with a bounded diff names what drifted, without
//    storing page text, prompts, URLs or chat IDs. The fingerprint
//    is diagnostic identity only — it never selects a control, never
//    heals a selector, and never authorizes a click.
//
// 2. Failure taxonomy — the deterministic-vs-probabilistic split
//    used by browser-agent error handling (Skyvern-style guides,
//    reliable tool-calling practice): a deterministic failure
//    (layout changed, schema invalid, access denied) reproduces
//    exactly and must not be retried unchanged; a transient failure
//    (UI timeout before dispatch, busy, rate limit) may succeed on
//    an explicit later attempt; a human-required failure (CAPTCHA,
//    login) waits for the person; an uncertain dispatch is never
//    retried at all and must reconcile from evidence. This module
//    only CLASSIFIES. automaticRetry is always false here: a
//    submitted website turn is a side effect with no idempotency
//    key the site honours, so MaxRouter never resends it.

import { createHash } from "node:crypto"

const COUNT_KEYS = Object.freeze([
  "composer", "send", "newChat", "modelTrigger",
  "assistant", "turn", "busy", "done", "error"
])
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9 ._\-]{0,63}$/
const token = (value) =>
  typeof value === "string" && TOKEN.test(value.trim()) ? value.trim() : null
const count = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 100_000 ? value : null
// Size is bucketed to 16px so a 1px reflow does not mint a new
// layout identity, while a control that halves/doubles does.
const sizeBucket = (value) =>
  Number.isFinite(value) && value > 0 ? Math.round(value / 16) : null

function canonicalButton(button) {
  if (!button || typeof button !== "object") return null
  return [
    token(button.role), token(button.label), token(button.type),
    token(button.testid), button.disabled === true,
    sizeBucket(button.w), sizeBucket(button.h), token(button.pos)
  ]
}

function canonicalSnapshot(snapshot) {
  const counts = {}
  for (const key of COUNT_KEYS) {
    const value = count(snapshot?.counts?.[key])
    if (value !== null) counts[key] = value
  }
  const composer = snapshot?.composer && typeof snapshot.composer === "object"
    ? {
        tag: token(snapshot.composer.tag),
        name: token(snapshot.composer.name),
        placeholderPresent: snapshot.composer.placeholderPresent === true,
        editable: snapshot.composer.editable === true
      }
    : null
  const buttons = (Array.isArray(snapshot?.buttons) ? snapshot.buttons : [])
    .slice(0, 16).map(canonicalButton).filter(Boolean)
    // Multiset identity: button ORDER near the composer is geometry,
    // not layout identity, so sort before hashing/diffing.
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return { counts, composer, buttons, challenge: snapshot?.challenge === true }
}

export function structuralFingerprint(snapshot) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalSnapshot(snapshot))).digest("hex")
}

export const FINGERPRINT_HEX = /^[0-9a-f]{64}$/
export function validFingerprint(value) {
  return typeof value === "string" && FINGERPRINT_HEX.test(value)
}

// Bounded, token-only diff between two sanitized snapshots. Labels
// ride only when they already passed the snapshot token allowlist;
// anything else is dropped, never echoed.
export function diffStructuralSnapshots(before, after) {
  const a = canonicalSnapshot(before)
  const b = canonicalSnapshot(after)
  const countsChanged = COUNT_KEYS.filter(
    (key) => (a.counts[key] ?? null) !== (b.counts[key] ?? null))
  const keyOf = (button) => JSON.stringify(button)
  const tally = (buttons) => {
    const map = new Map()
    for (const button of buttons) map.set(keyOf(button), (map.get(keyOf(button)) || 0) + 1)
    return map
  }
  const aTally = tally(a.buttons)
  const bTally = tally(b.buttons)
  const labels = (from, against) => {
    const out = []
    for (const [key, n] of from) {
      const extra = n - (against.get(key) || 0)
      if (extra <= 0) continue
      const label = JSON.parse(key)[1]
      if (label && !out.includes(label)) out.push(label)
      if (out.length >= 6) break
    }
    return out
  }
  const composerChanged = JSON.stringify(a.composer) !== JSON.stringify(b.composer)
  const challengeChanged = a.challenge !== b.challenge
  const fingerprintBefore = structuralFingerprint(before)
  const fingerprintAfter = structuralFingerprint(after)
  return {
    changed: fingerprintBefore !== fingerprintAfter,
    fingerprintBefore,
    fingerprintAfter,
    countsChanged,
    composerChanged,
    challengeChanged,
    buttonsAdded: labels(bTally, aTally),
    buttonsRemoved: labels(aTally, bTally)
  }
}

// --- Failure taxonomy -------------------------------------------------
// Closed code sets. An unknown code is deterministic-stop, never
// transient: guessing "retryable" for an unrecognized failure is how
// a submitted turn gets resent.
const HUMAN_REQUIRED = new Set([
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_SESSION_EXPIRED", "BROWSER_CONTROL_OBSTRUCTED"
])
const TRANSIENT = new Set([
  "BROWSER_UI_TIMEOUT", "BROWSER_CONVERSATION_BUSY",
  "BROWSER_RATE_LIMITED", "BROWSER_SITE_ERROR",
  "BROWSER_SESSION_TAB_CLOSED", "BROWSER_PREFLIGHT_TAB_CLOSED",
  "BROWSER_CANCELLED", "BROWSER_RESPONSE_TIMEOUT"
])
const DETERMINISTIC = new Set([
  "BROWSER_LAYOUT_CHANGED", "BROWSER_ACCESS_DENIED",
  "BROWSER_MODEL_UNAVAILABLE", "BROWSER_CATALOGUE_UNAVAILABLE",
  "BROWSER_CATALOGUE_AMBIGUOUS", "BROWSER_CATALOGUE_INCOMPLETE",
  "BROWSER_CATALOGUE_EMPTY", "BROWSER_SEND_DISABLED",
  "BROWSER_CHAT_NOT_EMPTY", "BROWSER_CONVERSATION_CONFLICT",
  "BROWSER_AMBIGUOUS_RESPONSE", "BROWSER_TOOL_CALL_INVALID",
  "BROWSER_TOOL_CALL_NOT_ALLOWED", "BROWSER_TOOL_CALL_MULTIPLE",
  "BROWSER_TOOL_CALL_TOO_LARGE", "BROWSER_TOOL_ARGUMENTS_INVALID",
  "BROWSER_TOOL_MARKER_DRIFT", "BROWSER_TOOL_SCHEMA_INVALID",
  "BROWSER_TOOL_SCHEMA_UNSUPPORTED"
])

export const FAILURE_CLASSES = Object.freeze([
  "deterministic", "transient", "human-required", "uncertain-dispatch"
])
export const RETRY_GUIDANCE = Object.freeze([
  "never-retry-unchanged", "explicit-later-attempt-only",
  "wait-for-human", "reconcile-from-evidence"
])

function codeOf(errorOrCode) {
  const text = typeof errorOrCode === "string"
    ? errorOrCode : String(errorOrCode?.message || "")
  const head = text.match(/^(BROWSER_[A-Z0-9_]{2,60})(?::|\s|$)/)
  return head ? head[1] : "BROWSER_OPERATION_FAILED"
}

// dispatchState is the caller's proof about the send, exactly as in
// stall.classifyStall: anything unrecognized fails closed as
// uncertain. Uncertainty outranks every other class — even a
// CAPTCHA seen after an uncertain dispatch reconciles first.
export function classifyFailure(errorOrCode, { dispatchState = "uncertain" } = {}) {
  const code = codeOf(errorOrCode)
  const state = ["not-dispatched", "dispatched", "uncertain"].includes(dispatchState)
    ? dispatchState : "uncertain"
  let failureClass
  let retryGuidance
  if (state === "uncertain" || code === "BROWSER_TURN_UNCERTAIN") {
    failureClass = "uncertain-dispatch"
    retryGuidance = "reconcile-from-evidence"
  } else if (HUMAN_REQUIRED.has(code) || errorOrCode?.challengeWaiting === true) {
    failureClass = "human-required"
    retryGuidance = "wait-for-human"
  } else if (TRANSIENT.has(code) && state === "not-dispatched") {
    // Transient only proves a later explicit attempt MAY work when
    // nothing was submitted. After a confirmed dispatch the same
    // code describes a live/landed turn, not a resendable one.
    failureClass = "transient"
    retryGuidance = "explicit-later-attempt-only"
  } else {
    failureClass = "deterministic"
    retryGuidance = "never-retry-unchanged"
  }
  return {
    code, failureClass, retryGuidance,
    dispatchState: state,
    // Hard invariant, not a policy knob: no class auto-retries a
    // website turn. See docs/HARDENING-PATTERNS.md (idempotency).
    automaticRetry: false,
    requiresReconciliation: failureClass === "uncertain-dispatch"
  }
}

export { DETERMINISTIC as DETERMINISTIC_FAILURE_CODES }
