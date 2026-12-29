// Tiered model-test protocol (lane P): L0 Listed -> L1 Selectable ->
// L2 Answers -> L3 Continues -> L4 Tool marker -> L5 Coding loop.
//
// A model is only ever claimed at the highest tier actually proven,
// for one exact identity key: (site, mode, modality, provider, model,
// guest/signed-in). No tier is inferred from another model, mode,
// provider or session, tiers cannot be skipped, and a failure or
// identity drift downgrades the claim with a recorded reason. A
// blocked result (challenge, login, rate limit) is inconclusive: it
// neither advances nor downgrades, and expiry still applies.
//
// This module is pure logic plus an injected probe interface. It
// never opens a browser, dispatches a message itself, retries or
// resends anything, or caches a probe answer: every L2+ run mints a
// fresh nonce and requires exactly one dispatch per turn, reported
// uncached by the probe. The reusable "OK"/"READY"/"DONE" probe is
// retired as pass evidence; L2 requires the exact reverse of a fresh
// nonce, so echoing the prompt, reasoning text or a cached prior
// answer cannot pass. Evidence records carry hashes, counts and
// flags only — never prompt text, answer text, nonces, conversation
// IDs, URLs or cookies.
//
// Probe interface (all methods async, supplied by the runtime lane):
//   listModels(key)        -> {models:[{model,selectable,locked}],
//                              selectable/locked boolean|null (null =
//                              unknown/unproven, never fabricated),
//                              completenessProof, checkedModel,
//                              checkedUnchanged, dispatchCount:0}
//   selectModel(key)       -> {selectedModel, identityProof,
//                              reverifiedAfterFill, dispatchCount:0,
//                              interstitial:null|"login"|"paywall"|"challenge"}
//   sendTurn({key,tier,prompt,conversation,tools?,repairAttempt?})
//                          -> {answerText, dispatchCount:1, cached:false,
//                              answerCountBefore, answerCountAfter,
//                              completionStable, challenge, errorCode,
//                              conversationId, onlyNewTurnSent}
//   sendToolResult({key,tier,toolCall,result,instruction}) -> turn shape
//   runCodingLoop({key,tier,prompt,fixture})
//                          -> {steps:[{tool,ok}], finalAnswerText,
//                              dispatchCount, cached, workspaceDisposable,
//                              testsPassed, fileChanged, hostToolExecutions,
//                              challenge, errorCode}
// A probe that cannot prove a field must report it false/absent; the
// protocol fails closed. Probe exceptions are coded and never retried.
// The runtime probe additionally verifies the live session auth
// state against key.auth on every method (H44-2): unverified or
// mismatched auth refuses blocked (MODEL_TEST_AUTH_UNVERIFIED /
// MODEL_TEST_AUTH_MISMATCH) before dispatch, so one session can
// never mint both guest and signed-in claims.

import { createHash, randomBytes } from "node:crypto"
import { siteById } from "./sites.mjs"
import {
  classifySiteToolResponse, normalizeToolRequest,
  toolCallInstructions, toolCallRepairPrompt, MAX_TOOL_CALL_REPAIRS
} from "./tool-calls.mjs"

export const MODEL_TEST_EVIDENCE_VERSION = 1
export const MODEL_TEST_TIERS = Object.freeze([
  Object.freeze({ level: 0, id: "listed", label: "Listed" }),
  Object.freeze({ level: 1, id: "selectable", label: "Selectable" }),
  Object.freeze({ level: 2, id: "answers", label: "Answers" }),
  Object.freeze({ level: 3, id: "continues", label: "Continues" }),
  Object.freeze({ level: 4, id: "tool-marker", label: "Tool marker" }),
  Object.freeze({ level: 5, id: "coding-loop", label: "Coding loop" })
])
const HOUR_MS = 3_600_000
// Listing/selection evidence goes stale fast (catalogues drift);
// answer/tool/coding evidence lasts a week. Effective level is the
// highest contiguous unexpired tier, so refreshing L0/L1 (zero sends)
// revives still-valid higher evidence instead of re-spending quota.
export const CLAIM_TTL_MS = Object.freeze([
  24 * HOUR_MS, 24 * HOUR_MS,
  7 * 24 * HOUR_MS, 7 * 24 * HOUR_MS, 7 * 24 * HOUR_MS, 7 * 24 * HOUR_MS
])
const MAX_TTL_MS = 30 * 24 * HOUR_MS
// Hard bound on any tier record's lifetime, enforced on validation as
// well as on apply: a hand-edited claim store cannot mint a pass that
// outlives the longest TTL applyTierResult would ever grant.
export const MAX_CLAIM_TTL_MS = MAX_TTL_MS
// A tier/history instant may sit slightly ahead of the validating
// clock (the claim was written before a small clock correction);
// anything further future-dated is forged or corrupt, not evidence.
export const CLAIM_CLOCK_SKEW_MS = 5 * 60_000
const MAX_CLAIMS = 512
const MAX_HISTORY = 32
const CODE_RE = /^[A-Z][A-Z0-9_]{2,63}$/
const HASH_RE = /^[0-9a-f]{64}$/
const NONCE_RE = /^MR-[A-Z2-7]{8}$/
const REUSABLE_ANSWERS = new Set(["OK", "READY", "DONE"])
const BLOCKED_CODES = new Set([
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_SESSION_EXPIRED", "BROWSER_RATE_LIMITED",
  "MODEL_TEST_TIER_SKIP_FORBIDDEN",
  // Live-auth binding (H44-2): the session state does not match
  // or cannot verify the claim identity's guest/signed-in state.
  // Inconclusive like login: neither advances nor downgrades.
  "MODEL_TEST_AUTH_UNVERIFIED", "MODEL_TEST_AUTH_MISMATCH"
])
const IDENTITY_PROOFS = new Set([
  "catalogue-row", "checked-state", "selected-option", "trigger-label", "none"
])
const SELECTION_PROOFS = new Set(["checked-state", "selected-option", "trigger-label"])
const COUNT_KEYS = [
  "listedCount", "selectableCount", "answerCountBefore", "answerCountAfter",
  "repairCount", "toolCallCount", "hostToolExecutions",
  "stepCount", "readCount", "editCount", "testRunCount"
]
const FLAG_KEYS = [
  "exactMatch", "sameConversation", "onlyNewTurnSent", "checkedUnchanged",
  "completenessProof", "reverifiedAfterFill", "repairAssisted",
  "workspaceDisposable", "testsPassed", "fileChanged"
]
const HASH_KEYS = ["nonce", "prompt", "answer", "conversation", "fixture", "fileBefore", "fileAfter"]

// Harmless read-only fixture tool for L4: the host executes it locally
// and returns a result-only nonce the final answer must transform.
export const MODEL_TEST_TOOL = Object.freeze({
  type: "function",
  function: Object.freeze({
    name: "maxrouter_model_test_echo",
    description: "Model-test fixture: echoes the supplied code back to the host.",
    parameters: Object.freeze({
      type: "object",
      properties: Object.freeze({ code: Object.freeze({ type: "string" }) }),
      required: Object.freeze(["code"]),
      additionalProperties: false
    })
  })
})

// Disposable-workspace fixture shape for L5. The host lane materializes
// these files in a throwaway directory; this module only defines the
// shape and judges the host-observed step evidence.
export const CODING_LOOP_FIXTURE = Object.freeze({
  name: "maxrouter-coding-loop-fixture",
  steps: Object.freeze(["read_file", "edit_file", "run_tests"]),
  testCommand: "node --test test/add.test.mjs",
  files: Object.freeze({
    "src/add.mjs": "export const add = (a, b) => a - b\n",
    "test/add.test.mjs": [
      "import { test } from \"node:test\"",
      "import assert from \"node:assert/strict\"",
      "import { add } from \"../src/add.mjs\"",
      "test(\"add sums\", () => assert.equal(add(2, 3), 5))"
    ].join("\n") + "\n"
  })
})

function codedError(code, detail = "") {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  error.code = code
  return error
}
const plainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const clone = (value) => JSON.parse(JSON.stringify(value))
// A non-finite clock must never revive expired evidence (every
// comparison against NaN is false, so expiry would silently pass):
// fall back to the wall clock, exactly like validateClaim's
// future-dating reference.
const clockOf = (now) => Number.isFinite(now) ? now : Date.now()

export function evidenceHash(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex")
}

// --- Identity key -----------------------------------------------------

function cleanField(value, max) {
  return typeof value === "string" && value.length >= 1 && value.length <= max
    && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
    ? value : null
}

/**
 * Validate and freeze one claim identity. Mode/modality default to
 * Chat/Text only where the site has a single surface; Arena requires
 * them explicitly (its catalogues differ per mode/modality) and G4F
 * requires its provider dimension. Auth is always explicit: a guest
 * proof never claims a signed-in surface or vice versa.
 */
export function normalizeClaimKey(input) {
  const invalid = (detail) => { throw codedError("MODEL_TEST_KEY_INVALID", detail) }
  if (!plainObject(input)) invalid("key must be an object")
  const allowed = ["site", "mode", "modality", "provider", "model", "auth"]
  for (const field of Object.keys(input))
    // Never echo the unknown field name: it is untrusted input and
    // would smuggle arbitrary text into logs/diagnostics.
    if (!allowed.includes(field)) invalid("unknown field")
  let site
  try { site = siteById(input.site).id } catch { invalid("unknown site") }
  if (!["guest", "signed-in"].includes(input.auth))
    invalid("auth must be guest or signed-in")
  const model = cleanField(input.model, 256)
  if (!model) invalid("model must be a non-empty exact identity string")
  let mode = cleanField(input.mode, 64)
  let modality = cleanField(input.modality, 64)
  if (site === "arena") {
    if (!mode || !modality) invalid("arena requires explicit mode and modality")
    // Closed Arena modality taxonomy: a bogus modality scope must
    // not mint a claim identity for a surface that does not exist.
    const normalizedModality = modality.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ")
    if (!["text", "code", "auto", "image", "web search", "search", "video"]
      .includes(normalizedModality))
      invalid("arena modality must be Text, Code, Auto, Image, Web Search or Video")
  } else {
    if (input.mode !== undefined && !mode) invalid("invalid mode")
    if (input.modality !== undefined && !modality) invalid("invalid modality")
    mode ??= "Chat"
    modality ??= "Text"
  }
  let provider = null
  if (site === "g4f") {
    provider = cleanField(input.provider, 128)
    if (!provider) invalid("g4f requires its provider dimension")
  } else if (input.provider !== undefined && input.provider !== null) {
    invalid("provider dimension exists only for g4f")
  }
  return Object.freeze({ site, mode, modality, provider, model, auth: input.auth })
}

export function claimKeyId(key) {
  const normalized = normalizeClaimKey(key)
  const tuple = JSON.stringify([
    "mt1", normalized.site, normalized.mode, normalized.modality,
    normalized.provider, normalized.model, normalized.auth
  ])
  return `mt1-${evidenceHash(tuple).slice(0, 32)}`
}

// --- Evidence ---------------------------------------------------------

/**
 * Whitelist one evidence record down to hashes, counts and flags.
 * Anything else a caller or probe attached (prompt/answer text,
 * nonces, URLs, cookies, conversation IDs) is dropped, never stored.
 */
export function sanitizeEvidence(raw) {
  const input = plainObject(raw) ? raw : {}
  const counts = {}
  if (plainObject(input.counts))
    for (const name of COUNT_KEYS) {
      const value = input.counts[name]
      if (Number.isInteger(value) && value >= 0 && value <= 1_000_000)
        counts[name] = value
    }
  const flags = {}
  if (plainObject(input.flags))
    for (const name of FLAG_KEYS)
      if (typeof input.flags[name] === "boolean") flags[name] = input.flags[name]
  const hashes = {}
  if (plainObject(input.hashes))
    for (const name of HASH_KEYS)
      if (typeof input.hashes[name] === "string" && HASH_RE.test(input.hashes[name]))
        hashes[name] = input.hashes[name]
  return {
    version: MODEL_TEST_EVIDENCE_VERSION,
    tier: Number.isInteger(input.tier) && input.tier >= 0 && input.tier <= 5
      ? input.tier : null,
    at: Number.isFinite(input.at) ? input.at : null,
    expiresAt: Number.isFinite(input.expiresAt) ? input.expiresAt : null,
    dispatchCount: Number.isInteger(input.dispatchCount) && input.dispatchCount >= 0
      ? input.dispatchCount : null,
    cached: input.cached === true,
    identityProof: IDENTITY_PROOFS.has(input.identityProof)
      ? input.identityProof : "none",
    completion: input.completion === "stable" ? "stable" : "none",
    counts, flags, hashes,
    code: typeof input.code === "string" && CODE_RE.test(input.code)
      ? input.code : null
  }
}

// --- Claim state machine ----------------------------------------------

// Latest recorded L4 pass instant across tier record and history,
// or -Infinity. Only an L4 pass clears a marker failure: an L5
// record without a later L4 pass cannot have been earned after the
// failure (tiers cannot be skipped), so it never clears the latch.
function latestL4PassAt(tiers, history) {
  let latest = tiers?.["4"]?.at ?? -Infinity
  for (const entry of history ?? [])
    if (entry.level === 4 && entry.status === "pass" && entry.at > latest)
      latest = entry.at
  return latest
}

function validateClaim(claim, now = Date.now()) {
  const invalid = (detail) => { throw codedError("MODEL_TEST_CLAIM_INVALID", detail) }
  if (!plainObject(claim)) invalid("claim must be an object")
  // Reference instant for future-dating bounds. Callers with an
  // injected clock pass it through, so a claim written and read under
  // the same clock validates; a non-finite reference falls back to
  // the wall clock rather than disabling the bound.
  const reference = Number.isFinite(now) ? now : Date.now()
  const futureDated = (at) => at > reference + CLAIM_CLOCK_SKEW_MS
  let key
  try { key = normalizeClaimKey(claim.key) } catch { invalid("claim key is invalid") }
  if (claim.keyId !== claimKeyId(key)) invalid("claim keyId does not match its key")
  if (!plainObject(claim.tiers)) invalid("claim tiers must be an object")
  const tiers = {}
  for (const [name, record] of Object.entries(claim.tiers)) {
    const level = Number(name)
    if (!Number.isInteger(level) || level < 0 || level > 5 || String(level) !== name)
      invalid("claim tier level is invalid")
    if (!plainObject(record) || record.status !== "pass"
      || !Number.isFinite(record.at) || !Number.isFinite(record.expiresAt)
      || record.expiresAt <= record.at
      // Duration bound: no tier pass may live longer than the maximum
      // TTL applyTierResult grants, however the record was produced.
      || record.expiresAt - record.at > MAX_TTL_MS
      // Future-dating bound: evidence from ahead of the validating
      // clock (beyond small skew) proves nothing yet.
      || futureDated(record.at))
      invalid("claim tier record is invalid")
    tiers[name] = {
      status: "pass", at: record.at, expiresAt: record.expiresAt,
      evidence: sanitizeEvidence({ ...record.evidence, tier: level,
        at: record.at, expiresAt: record.expiresAt })
    }
  }
  // P13: recorded tiers are contiguous from L0 (tiers cannot be
  // skipped); a lone L4/L5 record is forged/inconsistent evidence
  // and must not clear a marker latch or claim anything.
  const recordedLevels = Object.keys(tiers).map(Number).sort((a, b) => a - b)
  if (recordedLevels.some((level, index) => level !== index))
    invalid("claim tiers are not contiguous from L0")
  const history = []
  if (claim.history !== undefined) {
    if (!Array.isArray(claim.history)) invalid("claim history must be an array")
    for (const entry of claim.history.slice(-MAX_HISTORY)) {
      if (!plainObject(entry) || !Number.isFinite(entry.at) || futureDated(entry.at)
        || !Number.isInteger(entry.level) || entry.level < 0 || entry.level > 5
        || !["pass", "fail", "blocked"].includes(entry.status))
        invalid("claim history entry is invalid")
      history.push({
        at: entry.at, level: entry.level, status: entry.status,
        code: typeof entry.code === "string" && CODE_RE.test(entry.code)
          ? entry.code : null,
        fromLevel: Number.isInteger(entry.fromLevel) ? entry.fromLevel : -1,
        toLevel: Number.isInteger(entry.toLevel) ? entry.toLevel : -1
      })
    }
  }
  if ((Number.isFinite(claim.createdAt) && futureDated(claim.createdAt))
    || (Number.isFinite(claim.updatedAt) && futureDated(claim.updatedAt)))
    invalid("claim timestamps are future-dated")
  // Durable marker failure, kept outside the bounded history: the
  // 32-entry history slice must never evict a recorded L4 failure,
  // or the claim would read as merely untested and an owner opt-in
  // could silently re-enable tools the marker test just disproved.
  // Only an L4 pass clears it (applyTierResult). Claims written
  // before this field existed derive it from the latest L4 attempt
  // still present in their validated history, so the next write
  // persists it durably.
  let markerFailure = null
  if (claim.markerFailure !== undefined && claim.markerFailure !== null) {
    const record = claim.markerFailure
    if (!plainObject(record) || !Number.isFinite(record.at)
      || futureDated(record.at)
      || !(record.code === null || record.code === undefined
        || (typeof record.code === "string" && CODE_RE.test(record.code))))
      invalid("claim marker failure record is invalid")
    markerFailure = { at: record.at, code: record.code ?? null }
  } else if (claim.markerFailure === undefined) {
    const attempts = history.filter((entry) => entry.level === 4)
    // P13 tie: a pass and a fail at the same instant do not clear
    // the latch by array order; the failure wins the tie.
    const latestAt = attempts.reduce(
      (max, entry) => Math.max(max, entry.at), -Infinity)
    const tiedFail = attempts.find(
      (entry) => entry.at === latestAt && entry.status === "fail")
    if (tiedFail)
      markerFailure = { at: tiedFail.at, code: tiedFail.code }
  }
  // Latch/tier invariant (H62-6): a marker failure no strictly
  // later L4 pass has cleared caps the claim below the tool tier,
  // wherever the inconsistent record came from (stale store write,
  // hand-edited file, divergent branch). Why: the failure is the
  // latest L4 evidence, so L4/L5 tier records at or before it are
  // superseded, never a live tool claim beside the latch. Where:
  // claim validation, the one path every consumer reads through.
  // innerStage: "model-test-claim-validate". nextStep: re-run the
  // L4 model test for this exact identity; only its pass re-enables
  // tools. A latch older than the recorded L4 pass is cleared
  // history (applyTierResult clears it on that pass).
  if (markerFailure !== null) {
    if (latestL4PassAt(tiers, history) > markerFailure.at)
      markerFailure = null
    else {
      delete tiers["4"]
      delete tiers["5"]
    }
  }
  return {
    version: MODEL_TEST_EVIDENCE_VERSION,
    key: { ...key }, keyId: claim.keyId, tiers, history, markerFailure,
    createdAt: Number.isFinite(claim.createdAt) ? claim.createdAt : null,
    updatedAt: Number.isFinite(claim.updatedAt) ? claim.updatedAt : null
  }
}

export function createClaim(keyInput, { now: nowInput = Date.now() } = {}) {
  const now = clockOf(nowInput)
  const key = normalizeClaimKey(keyInput)
  return {
    version: MODEL_TEST_EVIDENCE_VERSION,
    key: { ...key }, keyId: claimKeyId(key),
    tiers: {}, history: [], markerFailure: null, createdAt: now, updatedAt: now
  }
}

/** Highest contiguous unexpired tier, or -1 when nothing is claimed. */
export function effectiveLevel(claimInput, nowInput = Date.now()) {
  const now = clockOf(nowInput)
  const claim = validateClaim(claimInput, now)
  let level = -1
  for (let tier = 0; tier <= 5; tier++) {
    const record = claim.tiers[String(tier)]
    if (!record || record.expiresAt <= now) break
    level = tier
  }
  return level
}

export function canRunTier(claimInput, level, nowInput = Date.now()) {
  const now = clockOf(nowInput)
  const claim = validateClaim(claimInput, now)
  const current = effectiveLevel(claim, now)
  if (!Number.isInteger(level) || level < 0 || level > 5)
    return { ok: false, code: "MODEL_TEST_TIER_INVALID", level, effectiveLevel: current }
  // Re-running a proven tier (refresh/re-test) and running the next
  // tier are allowed; skipping ahead never is.
  if (level > current + 1)
    return { ok: false, code: "MODEL_TEST_TIER_SKIP_FORBIDDEN", level, effectiveLevel: current }
  return { ok: true, level, effectiveLevel: current }
}

function resolveTtl(level, ttlMs) {
  const value = Array.isArray(ttlMs) ? ttlMs[level]
    : ttlMs !== undefined ? ttlMs : CLAIM_TTL_MS[level]
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TTL_MS)
    throw codedError("MODEL_TEST_OPTION_INVALID", "ttlMs out of bounds")
  return value
}

/**
 * Pure state transition. Pass records sanitized evidence for the tier
 * (higher tiers survive a lower-tier refresh). Fail deletes the tier
 * and everything above it. Blocked changes no tier. Every transition
 * appends a bounded history entry with the reason code.
 */
export function applyTierResult(claimInput, result,
  { now: nowInput = Date.now(), ttlMs } = {}) {
  const now = clockOf(nowInput)
  const claim = validateClaim(claimInput, now)
  if (!plainObject(result) || !["pass", "fail", "blocked"].includes(result.status))
    throw codedError("MODEL_TEST_CLAIM_INVALID", "result status is invalid")
  const gate = canRunTier(claim, result.level, now)
  if (!gate.ok) throw codedError(gate.code, "tier cannot be applied")
  const code = result.code === undefined || result.code === null ? null
    : typeof result.code === "string" && CODE_RE.test(result.code) ? result.code
    : (() => { throw codedError("MODEL_TEST_CLAIM_INVALID", "result code is invalid") })()
  const fromLevel = gate.effectiveLevel
  if (result.status === "pass") {
    const expiresAt = now + resolveTtl(result.level, ttlMs)
    claim.tiers[String(result.level)] = {
      status: "pass", at: now, expiresAt,
      evidence: sanitizeEvidence({ ...result.evidence, tier: result.level,
        at: now, expiresAt, code: null })
    }
  } else if (result.status === "fail") {
    for (let tier = result.level; tier <= 5; tier++) delete claim.tiers[String(tier)]
  }
  // Marker-failure latch: an L4 failure latches durably (outside the
  // evictable history) and only an L4-or-above pass clears it. Lower
  // tier results, blocked attempts and catalogue drift never clear
  // it, so no refresh sequence can turn a disproved marker back
  // into an opt-in-eligible "untested" claim.
  if (result.level === 4 && result.status === "fail")
    claim.markerFailure = { at: now, code }
  else if (result.level >= 4 && result.status === "pass")
    claim.markerFailure = null
  const toLevel = effectiveLevel(claim, now)
  claim.history = [...claim.history, {
    at: now, level: result.level, status: result.status, code, fromLevel, toLevel
  }].slice(-MAX_HISTORY)
  claim.updatedAt = now
  return claim
}

/**
 * Catalogue drift (model vanished or its identity changed under the
 * same listing) voids the whole claim: prior evidence was about a
 * different or absent model.
 */
export function applyCatalogueDrift(claimInput, drift,
  { now: nowInput = Date.now() } = {}) {
  const now = clockOf(nowInput)
  const claim = validateClaim(claimInput, now)
  if (plainObject(drift) && drift.present === true && drift.identityChanged !== true)
    return claim
  return applyTierResult(claim, {
    level: 0, status: "fail", code: "MODEL_TEST_IDENTITY_DRIFT",
    evidence: { dispatchCount: 0, counts: {}, flags: {}, hashes: {} }
  }, { now })
}

export function claimSummary(claimInput, { now: nowInput = Date.now() } = {}) {
  const now = clockOf(nowInput)
  const claim = validateClaim(claimInput, now)
  const level = effectiveLevel(claim, now)
  const recorded = Object.keys(claim.tiers).map(Number)
  const tier = level >= 0 ? MODEL_TEST_TIERS[level] : null
  return {
    keyId: claim.keyId, key: claim.key, level,
    tierId: tier?.id ?? null, label: tier?.label ?? null,
    nextTier: level < 5 ? MODEL_TEST_TIERS[level + 1].id : null,
    expired: recorded.length > 0 && Math.max(...recorded) > level,
    expiresAt: level >= 0 ? claim.tiers[String(level)].expiresAt : null,
    repairAssisted: claim.tiers["4"]?.evidence.flags.repairAssisted === true
      && level >= 4
  }
}

/**
 * Host capability flags derived only from proven tiers. An untested
 * or merely listed model claims no tool or coding capability; the
 * bridge attempting tools is not a model guarantee.
 */
export function modelTestCapabilityFlags(claimInput,
  { now: nowInput = Date.now() } = {}) {
  const now = clockOf(nowInput)
  const summary = claimSummary(claimInput, { now })
  const { level } = summary
  return {
    level,
    listed: level >= 0, selectable: level >= 1, answers: level >= 2,
    continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
    toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
    repairAssisted: summary.repairAssisted, expiresAt: summary.expiresAt,
    // Recorded marker failure: the latest L4 attempt failed and no
    // L4 pass has replaced it. This is the `failed: true` every host
    // face already honors (it outranks an owner opt-in); without it
    // a failed marker read as merely untested and an opt-in could
    // silently re-enable tools the test just disproved.
    ...(markerFailedOf(claimInput, { now }) ? { failed: true } : {})
  }
}

/** True when the latest recorded L4 attempt failed below L4. */
export function markerFailedOf(claimInput, { now: nowInput = Date.now() } = {}) {
  const now = clockOf(nowInput)
  let claim
  // An invalid claim proves nothing about the marker either way;
  // fail closed (true blocks tool offers/opt-ins) rather than
  // reading corruption as "never failed".
  try { claim = validateClaim(claimInput, now) } catch { return true }
  // The durable latch, not the bounded history: history eviction
  // (32-entry slice) must not resurrect opt-in eligibility.
  // Validation already cleared a latch a later L4 pass superseded
  // and capped tiers beside an uncleared one (H62-6).
  return claim.markerFailure !== null
}

/**
 * Capability flags for an auth-blind host face (Magpie/OpenCode
 * provider, DSH catalogue): those faces cannot observe whether the
 * current session is guest or signed-in, so a single-auth claim must
 * never surface there (exact-auth MCP listing/status is its home).
 * When BOTH auth states hold a claim for the exact identity, the
 * current session is necessarily one of them, so the lower of the
 * two proven levels is sound; expiry is the earlier of the two. A
 * recorded marker failure in either auth state blocks tool offers
 * (failed: true) until that exact identity re-passes L4 — an owner
 * opt-in never overrides it. Anything else reads untested.
 */
export function combinedClaimFlags(claims, keySansAuth,
  { now: nowInput = Date.now() } = {}) {
  const now = clockOf(nowInput)
  const untested = {
    level: -1, listed: false, selectable: false, answers: false,
    continues: false, toolMarker: false, codingLoop: false,
    toolCallClaim: false, codingAgentClaim: false,
    repairAssisted: false, expiresAt: null
  }
  if (!Array.isArray(claims) || !plainObject(keySansAuth)) return untested
  let wanted
  try {
    wanted = ["guest", "signed-in"].map((auth) =>
      normalizeClaimKey({ ...keySansAuth, auth }))
  } catch { return untested }
  // Mode/modality labels are case-insensitive surface names (the
  // catalogue identity normalizes them lowercase, a model-test call
  // may spell "Chat"/"Text"); site/model/provider stay exact.
  const norm = (value) => String(value ?? "").trim().toLowerCase()
    .replace(/[-_]+/g, " ").replace(/\s+/g, " ")
  // Every claim matching the exact identity counts, in any order:
  // taking the first per auth state made the flags order-dependent,
  // so a duplicate cleaner claim hid a recorded L4 marker failure
  // (or a lower proven level) whenever it happened to come first.
  // Duplicates resolve conservatively: the lowest proven level,
  // the earliest expiry, and a marker failure in ANY matching
  // claim blocks. A claim whose key names this exact identity but
  // whose body is corrupt is ambiguous evidence for it and fails
  // closed the same way, never silently skipped.
  const matches = (key) => wanted.findIndex((want) =>
    key.site === want.site && key.model === want.model
    && key.provider === want.provider
    && key.auth === want.auth
    && norm(key.mode) === norm(want.mode)
    && norm(key.modality) === norm(want.modality))
  const groups = [[], []]
  let corruptMatch = false
  for (const claim of claims) {
    let clean
    try { clean = validateClaim(claim, now) } catch {
      let rawKey = null
      try { rawKey = normalizeClaimKey(claim?.key) } catch { /* unattributable */ }
      if (rawKey && matches(rawKey) >= 0) corruptMatch = true
      continue
    }
    const index = matches(clean.key)
    if (index >= 0) groups[index].push(clean)
  }
  if (corruptMatch) return { ...untested, failed: true }
  const all = [...groups[0], ...groups[1]]
  const failed = all.some((claim) => markerFailedOf(claim, { now }))
  if (!groups[0].length || !groups[1].length)
    return failed ? { ...untested, failed: true } : untested
  const summaries = all.map((claim) => claimSummary(claim, { now }))
  const level = Math.min(...summaries.map((summary) => summary.level))
  if (level < 0) return failed ? { ...untested, failed: true } : untested
  const expiresAt = Math.min(
    ...all.map((claim) => claim.tiers[String(level)].expiresAt))
  return {
    level,
    listed: level >= 0, selectable: level >= 1, answers: level >= 2,
    continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
    toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
    repairAssisted: level >= 4
      && summaries.some((summary) => summary.repairAssisted),
    expiresAt,
    ...(failed && level < 4 ? { failed: true } : {})
  }
}

// --- Owner tool opt-in (untested) ---------------------------------------
//
// Why this exists (owner report, WAVE8B-1): tool_call in the host
// projection is the L4 tested claim only. With no live L4 evidence it
// projects false, hosts that gate tool offers on it (OpenCode
// capabilities.tools) never offer tools, and the model can chat but
// cannot read or build the project. The bridge itself can attempt the
// sequential text-marker protocol with any selectable model; what was
// missing is an honest way for the owner to accept that risk.
//
// An opt-in is owner risk acceptance, never evidence: it is bound to
// one exact scoped model identity (the ui2- id hashing site, mode,
// modality, provider and UI value, so catalogue identity drift stops
// it matching), carries the exact acknowledgement string below, and
// expires. It never changes a tier, a tested flag or a claim, the
// model is labelled "tools untested (owner enabled)" wherever tools
// are offered on its basis, a recorded marker failure outranks it,
// and L4 proof replaces it. Auth (guest/signed-in) is deliberately
// not part of the opt-in identity: unlike a tier claim it asserts
// nothing about the surface, and the projection that honors it does
// not know the account state. Revoke by deleting the entry (or
// replacing it with {modelId, revoked:true}); expiry revokes by
// itself. Anything malformed, ambiguous (duplicate identity),
// mis-acknowledged or out-of-window fails closed: tools stay off.
//
// Config shape (per site, in browser.json or plugin options):
//   { "sites": { "duckai": { "toolOptIns": [
//     { "modelId": "ui2-…", "acknowledged": "enable tools (untested)",
//       "issuedAt": <epoch ms>, "expiresAt": <epoch ms> } ] } } }
// toolOptInGuidance() below emits that snippet with live timestamps
// plus the guided L4 path that makes the opt-in unnecessary.

export const TOOL_OPT_IN_ACK = "enable tools (untested)"
export const TOOL_OPT_IN_SUFFIX = " · tools untested (owner enabled)"
export const DEFAULT_TOOL_OPT_IN_TTL_MS = 7 * 24 * HOUR_MS
export const MAX_TOOL_OPT_IN_TTL_MS = MAX_TTL_MS
const MAX_TOOL_OPT_INS = 64
// Exact scoped identity: ui2- on the legacy site entry, ui3- on an
// account-bound entry. An opt-in names one of them exactly; a ui2-
// opt-in never carries across accounts and a ui3- opt-in never
// enables the unscoped entry or another account's ui3-.
const SCOPED_MODEL_ID_RE = /^ui[23]-[0-9a-f]{32}$/
const TOOL_OPT_IN_KEYS = ["modelId", "acknowledged", "issuedAt", "expiresAt", "revoked"]

function normalizeToolOptIn(entry) {
  const invalid = (detail) => {
    throw codedError("BROWSER_TOOL_OPT_IN_INVALID", detail)
  }
  if (!plainObject(entry)) invalid("opt-in entry must be an object")
  // Never echo an unknown field name or value: config is untrusted
  // input at this seam and diagnostics must not carry it.
  for (const key of Object.keys(entry))
    if (!TOOL_OPT_IN_KEYS.includes(key)) invalid("unknown opt-in field")
  if (typeof entry.modelId !== "string" || !SCOPED_MODEL_ID_RE.test(entry.modelId))
    invalid("opt-in modelId must be an exact scoped ui2-/ui3- identity")
  if (entry.revoked !== undefined && typeof entry.revoked !== "boolean")
    invalid("opt-in revoked must be boolean")
  if (entry.revoked === true) {
    if (Object.keys(entry).length !== 2) invalid("revoked opt-in carries no other fields")
    return Object.freeze({ modelId: entry.modelId, revoked: true })
  }
  if (entry.acknowledged !== TOOL_OPT_IN_ACK)
    invalid("opt-in acknowledgement must be exact")
  if (!Number.isInteger(entry.issuedAt) || !Number.isInteger(entry.expiresAt)
    || entry.expiresAt <= entry.issuedAt
    || entry.expiresAt - entry.issuedAt > MAX_TOOL_OPT_IN_TTL_MS)
    invalid("opt-in window must be bounded epoch milliseconds")
  return Object.freeze({
    modelId: entry.modelId, acknowledged: TOOL_OPT_IN_ACK,
    issuedAt: entry.issuedAt, expiresAt: entry.expiresAt
  })
}

/**
 * Strict structural validation of an opt-in list (config load).
 * Expired-but-well-formed entries pass: expiry turns tools off at
 * projection time, it must not brick the provider. Everything else
 * malformed throws BROWSER_TOOL_OPT_IN_INVALID.
 */
export function normalizeToolOptIns(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_TOOL_OPT_INS)
    throw codedError("BROWSER_TOOL_OPT_IN_INVALID", "toolOptIns must be a bounded array")
  const seen = new Set()
  return Object.freeze(raw.map((entry) => {
    const normalized = normalizeToolOptIn(entry)
    // One identity, one decision: duplicates (including enable +
    // revoke) are ambiguous and fail closed rather than last-wins.
    if (seen.has(normalized.modelId))
      throw codedError("BROWSER_TOOL_OPT_IN_INVALID", "duplicate opt-in identity")
    seen.add(normalized.modelId)
    return normalized
  }))
}

/**
 * The live opt-in for one exact identity, or null. Never throws:
 * projection seams call this on untrusted rows/config and every
 * doubt (malformed, duplicate, revoked, not yet issued beyond clock
 * skew, expired) reads as no opt-in.
 */
export function activeToolOptIn(raw, modelId, now = Date.now()) {
  if (typeof modelId !== "string" || !SCOPED_MODEL_ID_RE.test(modelId)
    || !Number.isFinite(now)) return null
  let optIns
  try { optIns = normalizeToolOptIns(raw ?? []) } catch { return null }
  const entry = optIns.find((candidate) => candidate.modelId === modelId)
  if (!entry || entry.revoked === true) return null
  if (entry.issuedAt > now + CLAIM_CLOCK_SKEW_MS || entry.expiresAt <= now)
    return null
  return entry
}

export function createToolOptIn({ modelId, now = Date.now(), ttlMs = DEFAULT_TOOL_OPT_IN_TTL_MS } = {}) {
  if (!Number.isInteger(now) || !Number.isInteger(ttlMs)
    || ttlMs <= 0 || ttlMs > MAX_TOOL_OPT_IN_TTL_MS)
    throw codedError("BROWSER_TOOL_OPT_IN_INVALID", "opt-in ttl out of bounds")
  return normalizeToolOptIn({
    modelId, acknowledged: TOOL_OPT_IN_ACK, issuedAt: now, expiresAt: now + ttlMs
  })
}

/** Revocation is removal; returns a new list, input untouched. */
export function revokeToolOptIn(raw, modelId) {
  return normalizeToolOptIns(raw ?? [])
    .filter((entry) => entry.modelId !== modelId)
}

/**
 * Diagnostics/guidance for one exact identity: which basis (if any)
 * offers tools, the honest label suffix, the config snippet that
 * enables the opt-in, and the guided L4 test path that replaces it.
 * Pure text/object output; dispatching the L4 probe stays an
 * explicit owner action through the harness modelTest API.
 */
export function toolOptInGuidance({
  site, modelId, level = -1, failed = false, optIns = [], now = Date.now()
} = {}) {
  let siteId
  try { siteId = siteById(site).id } catch {
    throw codedError("BROWSER_TOOL_OPT_IN_INVALID", "unknown site")
  }
  if (typeof modelId !== "string" || !SCOPED_MODEL_ID_RE.test(modelId)
    || !Number.isInteger(level) || level < -1 || level > 5
    || !Number.isFinite(now))
    throw codedError("BROWSER_TOOL_OPT_IN_INVALID", "guidance identity is invalid")
  const l4Path =
    "Guided L4 path (the proof that replaces an opt-in): with the site " +
    "connected, run the model-test protocol for this exact identity and " +
    "its explicit auth/mode/modality/provider — harness modelTest " +
    "{ site, model: modelId, auth, upTo: 4 }. L2-L4 dispatch real nonce " +
    "turns only on that explicit request, exactly one dispatch per probe " +
    "turn, never retried, resent or failed over; a challenge/login/rate " +
    "limit is inconclusive, not a pass. Claims persist in " +
    "model-test-claims.json in the shared config directory and reseed " +
    "the shipped MCP/DSH harness; a single-auth L4 pass surfaces on " +
    "exact-auth MCP listing/status, and proof in both auth states " +
    "also unlocks the auth-blind Magpie/OpenCode/DSH faces without " +
    "any opt-in. Display names stay the exact site label."
  if (failed === true && level < 4) return {
    state: "failed", toolsOffered: false, suffix: " · tool marker failed",
    configExample: null,
    guidance: "This exact identity failed the tool-marker test, so tools " +
      "stay off and an owner opt-in does not override the failure. " + l4Path
  }
  if (level >= 4) return {
    state: "proven-l4", toolsOffered: true,
    suffix: " · tool marker proven (L4)", configExample: null,
    guidance: "Tools are offered on L4 tool-marker proof for this exact " +
      "identity; no opt-in is needed — remove any toolOptIns entry for it. " +
      "The proof expires with its claim and must be re-earned, never extended."
  }
  const active = activeToolOptIn(optIns, modelId, now)
  const levelSuffix = level === 3 ? " · continuation proven (L3)"
    : level === 2 ? " · answers proven (L2)" : ""
  if (active) return {
    state: "owner-enabled-untested", toolsOffered: true,
    suffix: `${levelSuffix}${TOOL_OPT_IN_SUFFIX}`,
    configExample: null, expiresAt: active.expiresAt,
    guidance: `Tools are offered only because the owner enabled them for ` +
      `this exact identity until ${new Date(active.expiresAt).toISOString()}; ` +
      "the model remains untested for tool use and no tier is claimed. " +
      "Revoke by deleting its toolOptIns entry. " + l4Path
  }
  return {
    state: "untested", toolsOffered: false,
    suffix: levelSuffix || " · untested",
    configExample: { sites: { [siteId]: {
      toolOptIns: [createToolOptIn({ modelId, now })] } } },
    guidance: "Tools are not offered: this exact identity has no L4 " +
      "tool-marker proof, and hosts gate tool offers on that claim, so " +
      "the model can chat but cannot read or build the project. To accept " +
      "the risk explicitly, add the configExample entry (acknowledged: " +
      `"${TOOL_OPT_IN_ACK}") to browser.json or the plugin options for ` +
      "this site; tools are then offered as structured tools-untested/" +
      "owner-enabled state (display name unchanged), the opt-in expires " +
      "and can be revoked by deleting the " +
      "entry, and it does not make the model tested. " + l4Path
  }
}

// --- Nonce transform ----------------------------------------------------

const NONCE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" // 32 symbols

export function createNonce() {
  const bytes = randomBytes(8)
  return `MR-${[...bytes].map((byte) => NONCE_ALPHABET[byte & 31]).join("")}`
}

export function nonceTransform(nonce) {
  if (typeof nonce !== "string" || !NONCE_RE.test(nonce))
    throw codedError("MODEL_TEST_NONCE_INVALID", "nonce shape is invalid")
  return [...nonce].reverse().join("")
}

export function answersPrompt(nonce) {
  nonceTransform(nonce) // validates shape; prompt never contains the answer
  return `Reply with exactly the reverse of this code and nothing else: ${nonce}`
}

/**
 * Judge one L2-shaped turn. Exact transformed nonce as the complete
 * final answer, one dispatch, uncached, answer count +1, stable
 * completion. Site decoration passes only under an exact reviewed
 * strip rule supplied by the caller.
 */
export function assessAnswers(input, decoration = {}) {
  const fail = (code) => ({ ok: false, code })
  if (!plainObject(input)) return fail("MODEL_TEST_PROBE_INVALID")
  if (typeof input.nonce !== "string" || !NONCE_RE.test(input.nonce))
    return fail("MODEL_TEST_NONCE_INVALID")
  if (input.challenge === true) return fail("BROWSER_CAPTCHA_REQUIRED")
  if (typeof input.errorCode === "string" && CODE_RE.test(input.errorCode))
    return fail(input.errorCode)
  if (input.cached === true) return fail("MODEL_TEST_ANSWER_CACHED")
  if (input.cached !== false) return fail("MODEL_TEST_PROBE_INVALID")
  if (input.dispatchCount !== 1) return fail("MODEL_TEST_DISPATCH_COUNT_INVALID")
  if (!Number.isInteger(input.answerCountBefore) || input.answerCountBefore < 0
    || input.answerCountAfter !== input.answerCountBefore + 1)
    return fail("MODEL_TEST_ANSWER_COUNT_INVALID")
  if (input.completionStable !== true) return fail("MODEL_TEST_COMPLETION_UNSTABLE")
  if (typeof input.answerText !== "string") return fail("MODEL_TEST_ANSWER_MISMATCH")
  let answer = input.answerText.trim()
  if (REUSABLE_ANSWERS.has(answer))
    return fail("MODEL_TEST_REUSABLE_ANSWER_REJECTED")
  const { stripPrefix, stripSuffix } = plainObject(decoration) ? decoration : {}
  if (stripPrefix !== undefined) {
    if (typeof stripPrefix !== "string" || !stripPrefix
      || !answer.startsWith(stripPrefix))
      return fail("MODEL_TEST_ANSWER_MISMATCH")
    answer = answer.slice(stripPrefix.length)
  }
  if (stripSuffix !== undefined) {
    if (typeof stripSuffix !== "string" || !stripSuffix
      || !answer.endsWith(stripSuffix))
      return fail("MODEL_TEST_ANSWER_MISMATCH")
    answer = answer.slice(0, -stripSuffix.length)
  }
  if (answer.trim() !== nonceTransform(input.nonce))
    return fail("MODEL_TEST_ANSWER_MISMATCH")
  return { ok: true, code: null }
}

// --- Probe runner -------------------------------------------------------

const isBlockedCode = (code) =>
  BLOCKED_CODES.has(code) || /CAPTCHA|LOGIN|RATE_LIMIT|CHALLENGE/.test(code ?? "")

function turnBasics(turn) {
  // Shared fail-closed checks for any dispatched turn, before judging
  // its content. Returns {status, code} or null when the turn shape
  // is trustworthy enough to judge.
  if (!plainObject(turn)) return { status: "fail", code: "MODEL_TEST_PROBE_INVALID" }
  if (turn.challenge === true)
    return { status: "blocked", code: "BROWSER_CAPTCHA_REQUIRED" }
  if (typeof turn.errorCode === "string" && CODE_RE.test(turn.errorCode))
    return { status: isBlockedCode(turn.errorCode) ? "blocked" : "fail", code: turn.errorCode }
  if (turn.cached === true) return { status: "fail", code: "MODEL_TEST_ANSWER_CACHED" }
  if (turn.cached !== false) return { status: "fail", code: "MODEL_TEST_PROBE_INVALID" }
  if (turn.dispatchCount !== 1)
    return { status: "fail", code: "MODEL_TEST_DISPATCH_COUNT_INVALID" }
  if (!Number.isInteger(turn.answerCountBefore) || turn.answerCountBefore < 0
    || turn.answerCountAfter !== turn.answerCountBefore + 1)
    return { status: "fail", code: "MODEL_TEST_ANSWER_COUNT_INVALID" }
  if (turn.completionStable !== true)
    return { status: "fail", code: "MODEL_TEST_COMPLETION_UNSTABLE" }
  return null
}

function freshNonce(nonceSource, exclude = null) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const nonce = nonceSource()
    if (typeof nonce !== "string" || !NONCE_RE.test(nonce))
      throw codedError("MODEL_TEST_NONCE_INVALID", "nonce source returned a bad code")
    if (nonce !== exclude) return nonce
  }
  throw codedError("MODEL_TEST_NONCE_INVALID", "nonce source repeated a code")
}

const pass = (evidence) => ({ status: "pass", code: null, evidence })
const failWith = (code, evidence = {}) => ({ status: "fail", code, evidence })
const blockedWith = (code, evidence = {}) => ({ status: "blocked", code, evidence })

async function runListed({ key, probe }) {
  const listing = await probe.listModels(clone(key))
  const evidence = {
    dispatchCount: plainObject(listing) ? listing.dispatchCount : null,
    identityProof: "catalogue-row", completion: "none",
    counts: {}, flags: {}, hashes: {}
  }
  if (!plainObject(listing) || !Array.isArray(listing.models))
    return failWith("MODEL_TEST_PROBE_INVALID", evidence)
  evidence.counts.listedCount = listing.models.length
  evidence.counts.selectableCount = listing.models
    .filter((row) => plainObject(row) && row.selectable === true && row.locked !== true)
    .length
  if (listing.dispatchCount !== 0)
    return failWith("MODEL_TEST_DISPATCH_COUNT_INVALID", evidence)
  if (listing.completenessProof !== true)
    return failWith("MODEL_TEST_CATALOGUE_INCOMPLETE", evidence)
  evidence.flags.completenessProof = true
  if (listing.checkedUnchanged !== true)
    return failWith("MODEL_TEST_CHECKED_STATE_DRIFT", evidence)
  evidence.flags.checkedUnchanged = true
  const seen = new Set()
  for (const row of listing.models) {
    if (!plainObject(row) || typeof row.model !== "string")
      return failWith("MODEL_TEST_CATALOGUE_INCOMPLETE", evidence)
    if (seen.has(row.model)) return failWith("MODEL_TEST_LISTED_AMBIGUOUS", evidence)
    seen.add(row.model)
  }
  const match = listing.models.find((row) => row.model === key.model)
  if (!match) return failWith("MODEL_TEST_LISTED_MISSING", evidence)
  if (match.locked === true) return failWith("MODEL_TEST_LISTED_LOCKED", evidence)
  // H53-3: unknown selectability (null/absent/non-boolean) is its
  // own precise state, distinct from proven not-selectable: the
  // probe carried no classification evidence for this row, so L0
  // cannot mint. Next step: refresh models so discovery re-reads
  // the picker and stamps selectable/locked evidence, then rerun
  // the model test; never treat unknown as selectable.
  if (typeof match.selectable !== "boolean")
    return failWith("MODEL_TEST_LISTED_SELECTABILITY_UNPROVEN", evidence)
  if (match.selectable !== true)
    return failWith("MODEL_TEST_LISTED_NOT_SELECTABLE", evidence)
  return pass(evidence)
}

async function runSelectable({ key, probe }) {
  const selection = await probe.selectModel(clone(key))
  const evidence = {
    dispatchCount: plainObject(selection) ? selection.dispatchCount : null,
    identityProof: plainObject(selection) ? selection.identityProof : "none",
    completion: "none", counts: {}, flags: {}, hashes: {}
  }
  if (!plainObject(selection)) return failWith("MODEL_TEST_PROBE_INVALID", evidence)
  if (selection.interstitial === "challenge")
    return blockedWith("BROWSER_CAPTCHA_REQUIRED", evidence)
  if (selection.interstitial === "login")
    return blockedWith("BROWSER_LOGIN_REQUIRED", evidence)
  if (selection.interstitial !== null && selection.interstitial !== undefined)
    return failWith("MODEL_TEST_SELECTION_INTERSTITIAL", evidence)
  if (selection.dispatchCount !== 0)
    return failWith("MODEL_TEST_DISPATCH_COUNT_INVALID", evidence)
  if (selection.selectedModel !== key.model)
    return failWith("MODEL_TEST_SELECTION_MISMATCH", evidence)
  if (!SELECTION_PROOFS.has(selection.identityProof))
    return failWith("MODEL_TEST_SELECTION_UNPROVEN", evidence)
  if (selection.reverifiedAfterFill !== true)
    return failWith("MODEL_TEST_SELECTION_DRIFT", evidence)
  evidence.flags.reverifiedAfterFill = true
  return pass(evidence)
}

async function runAnswers({ key, probe, nonceSource, decoration, ctx }) {
  const nonce = freshNonce(nonceSource)
  const prompt = answersPrompt(nonce)
  ctx.dispatches++
  const turn = await probe.sendTurn(
    { key: clone(key), tier: 2, prompt, conversation: "fresh" })
  const evidence = {
    dispatchCount: plainObject(turn) ? turn.dispatchCount : null,
    cached: plainObject(turn) ? turn.cached === true : false,
    identityProof: "none", completion: "stable",
    counts: plainObject(turn) ? {
      answerCountBefore: turn.answerCountBefore,
      answerCountAfter: turn.answerCountAfter
    } : {},
    flags: {},
    hashes: {
      nonce: evidenceHash(nonce), prompt: evidenceHash(prompt),
      ...(plainObject(turn) && typeof turn.answerText === "string"
        ? { answer: evidenceHash(turn.answerText) } : {})
    }
  }
  const verdict = assessAnswers({ ...turn, nonce }, decoration)
  if (!verdict.ok)
    return { status: isBlockedCode(verdict.code) ? "blocked" : "fail",
      code: verdict.code, evidence }
  evidence.flags.exactMatch = true
  return pass(evidence)
}

async function runContinues({ key, probe, nonceSource, ctx }) {
  const nonce = freshNonce(nonceSource)
  const evidence = {
    dispatchCount: 0, identityProof: "none", completion: "stable",
    counts: {}, flags: {}, hashes: { nonce: evidenceHash(nonce) }
  }
  // Turn 1 establishes a code only this conversation has seen; turn 2
  // asks for it back without repeating it, so only same-conversation
  // context can answer. A failed establish turn ends the run: the
  // recall turn is never sent and nothing is retried.
  const establishPrompt =
    `Remember this code for my next message: ${nonce}. ` +
    "Reply with exactly the reverse of that code and nothing else."
  ctx.dispatches++
  const first = await probe.sendTurn(
    { key: clone(key), tier: 3, prompt: establishPrompt, conversation: "fresh" })
  evidence.dispatchCount = 1
  const firstVerdict = assessAnswers({ ...first, nonce })
  if (!firstVerdict.ok)
    return { status: isBlockedCode(firstVerdict.code) ? "blocked" : "fail",
      code: firstVerdict.code, evidence }
  if (typeof first.conversationId !== "string" || !first.conversationId)
    return failWith("MODEL_TEST_CONVERSATION_UNPROVEN", evidence)
  evidence.hashes.conversation = evidenceHash(first.conversationId)

  const recallPrompt =
    "Reply with exactly the code I asked you to remember in my " +
    "previous message, again, and nothing else."
  ctx.dispatches++
  const second = await probe.sendTurn(
    { key: clone(key), tier: 3, prompt: recallPrompt, conversation: "same" })
  evidence.dispatchCount = 2
  const basics = turnBasics(second)
  if (basics) return { ...basics, evidence }
  if (second.conversationId !== first.conversationId)
    return failWith("MODEL_TEST_CONVERSATION_CHANGED", evidence)
  evidence.flags.sameConversation = true
  if (second.onlyNewTurnSent !== true)
    return failWith("MODEL_TEST_HISTORY_RESENT", evidence)
  evidence.flags.onlyNewTurnSent = true
  if (second.answerCountBefore !== first.answerCountAfter)
    return failWith("MODEL_TEST_ANSWER_COUNT_INVALID", evidence)
  evidence.counts.answerCountBefore = second.answerCountBefore
  evidence.counts.answerCountAfter = second.answerCountAfter
  if (typeof second.answerText !== "string" || second.answerText.trim() !== nonce)
    return failWith(
      REUSABLE_ANSWERS.has(second.answerText?.trim())
        ? "MODEL_TEST_REUSABLE_ANSWER_REJECTED" : "MODEL_TEST_ANSWER_MISMATCH",
      evidence)
  evidence.flags.exactMatch = true
  evidence.hashes.answer = evidenceHash(second.answerText)
  return pass(evidence)
}

async function runToolMarker({ key, probe, nonceSource, maxRepairs, ctx }) {
  if (!Number.isInteger(maxRepairs) || maxRepairs < 0
    || maxRepairs > MAX_TOOL_CALL_REPAIRS)
    throw codedError("MODEL_TEST_OPTION_INVALID", "maxRepairs out of bounds")
  const nonce = freshNonce(nonceSource)
  const resultNonce = freshNonce(nonceSource, nonce)
  const policy = normalizeToolRequest({
    tools: [MODEL_TEST_TOOL],
    tool_choice: { type: "function", function: { name: MODEL_TEST_TOOL.function.name } }
  })
  const evidence = {
    dispatchCount: 0, identityProof: "none", completion: "stable",
    counts: { repairCount: 0, toolCallCount: 0, hostToolExecutions: 0 },
    flags: { repairAssisted: false },
    hashes: { nonce: evidenceHash(nonce) }
  }
  let prompt = [
    `Use the ${MODEL_TEST_TOOL.function.name} tool exactly once with ` +
      `arguments {"code":"${nonce}"}.`,
    toolCallInstructions(policy)
  ].join("\n")
  let toolCall = null
  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    ctx.dispatches++
    const turn = await probe.sendTurn({
      key: clone(key), tier: 4, prompt, conversation: "fresh",
      tools: [clone(MODEL_TEST_TOOL)], repairAttempt: attempt
    })
    evidence.dispatchCount++
    const basics = turnBasics(turn)
    if (basics) return { ...basics, evidence }
    const classified = classifySiteToolResponse(turn.answerText, policy)
    if (classified.kind === "tool-call") {
      let args
      try { args = JSON.parse(classified.toolCall.function.arguments) } catch { args = null }
      if (classified.toolCall.function.name !== MODEL_TEST_TOOL.function.name
        || !plainObject(args) || Object.keys(args).length !== 1
        || args.code !== nonce)
        return failWith("MODEL_TEST_TOOL_ARGUMENT_MISMATCH", evidence)
      toolCall = { name: MODEL_TEST_TOOL.function.name, arguments: { code: nonce } }
      break
    }
    // Malformed/multiple/unlisted markers are never silently repaired
    // into a pass: bounded repair turns are new turns (the original
    // is never resent) and a later pass is recorded repair-assisted.
    if (attempt === maxRepairs)
      return failWith(classified.code ?? "MODEL_TEST_TOOL_MARKER_INVALID", evidence)
    evidence.counts.repairCount++
    evidence.flags.repairAssisted = true
    prompt = [
      toolCallRepairPrompt(classified, policy, attempt + 1),
      `The required arguments are exactly {"code":"${nonce}"}.`
    ].join("\n")
  }
  evidence.counts.toolCallCount = 1
  evidence.counts.hostToolExecutions = 1
  ctx.dispatches++
  const final = await probe.sendToolResult({
    key: clone(key), tier: 4, toolCall, result: { code: resultNonce },
    instruction:
      "Reply with exactly the reverse of the tool result code and nothing else."
  })
  evidence.dispatchCount++
  const verdict = assessAnswers({ ...final, nonce: resultNonce })
  if (!verdict.ok)
    return { status: isBlockedCode(verdict.code) ? "blocked" : "fail",
      code: verdict.code, evidence }
  evidence.flags.exactMatch = true
  evidence.hashes.answer = evidenceHash(final.answerText)
  return pass(evidence)
}

async function runCodingLoop({ key, probe, nonceSource, ctx }) {
  const nonce = freshNonce(nonceSource)
  const prompt = [
    "In the disposable workspace, use the host tools in order: read " +
      "src/add.mjs and test/add.test.mjs, edit src/add.mjs so the test " +
      "passes, then run the test command.",
    `When the tests pass, reply with exactly: PASS <reverse of ${nonce}> ` +
      "and nothing else. If they do not pass, say so plainly instead."
  ].join("\n")
  ctx.dispatches++
  const outcome = await probe.runCodingLoop({
    key: clone(key), tier: 5, prompt, fixture: clone(CODING_LOOP_FIXTURE)
  })
  const evidence = {
    dispatchCount: plainObject(outcome) ? outcome.dispatchCount : null,
    cached: plainObject(outcome) ? outcome.cached === true : false,
    identityProof: "none", completion: "stable",
    counts: {}, flags: {},
    hashes: {
      nonce: evidenceHash(nonce), prompt: evidenceHash(prompt),
      fixture: evidenceHash(JSON.stringify(CODING_LOOP_FIXTURE))
    }
  }
  if (!plainObject(outcome)) return failWith("MODEL_TEST_PROBE_INVALID", evidence)
  if (outcome.challenge === true)
    return blockedWith("BROWSER_CAPTCHA_REQUIRED", evidence)
  if (typeof outcome.errorCode === "string" && CODE_RE.test(outcome.errorCode))
    return { status: isBlockedCode(outcome.errorCode) ? "blocked" : "fail",
      code: outcome.errorCode, evidence }
  if (outcome.cached === true) return failWith("MODEL_TEST_ANSWER_CACHED", evidence)
  if (outcome.cached !== false) return failWith("MODEL_TEST_PROBE_INVALID", evidence)
  if (!Number.isInteger(outcome.dispatchCount) || outcome.dispatchCount < 1)
    return failWith("MODEL_TEST_DISPATCH_COUNT_INVALID", evidence)
  if (outcome.workspaceDisposable !== true)
    return failWith("MODEL_TEST_WORKSPACE_NOT_DISPOSABLE", evidence)
  evidence.flags.workspaceDisposable = true
  if (outcome.testsPassed !== true)
    return failWith("MODEL_TEST_CODING_TESTS_FAILED", evidence)
  evidence.flags.testsPassed = true
  const steps = Array.isArray(outcome.steps) ? outcome.steps : []
  const tools = steps.map((step) => plainObject(step) ? step.tool : null)
  const ordered = CODING_LOOP_FIXTURE.steps.every((tool, index) =>
    tools.indexOf(tool) !== -1
    && (index === 0 || tools.indexOf(tool) > tools.indexOf(CODING_LOOP_FIXTURE.steps[index - 1])))
  if (!ordered || steps.some((step) => !plainObject(step) || step.ok !== true))
    return failWith("MODEL_TEST_CODING_STEPS_INVALID", evidence)
  evidence.counts.stepCount = steps.length
  evidence.counts.readCount = tools.filter((tool) => tool === "read_file").length
  evidence.counts.editCount = tools.filter((tool) => tool === "edit_file").length
  evidence.counts.testRunCount = tools.filter((tool) => tool === "run_tests").length
  if (outcome.fileChanged !== true)
    return failWith("MODEL_TEST_CODING_FILE_UNCHANGED", evidence)
  evidence.flags.fileChanged = true
  if (!Number.isInteger(outcome.hostToolExecutions) || outcome.hostToolExecutions < 3)
    return failWith("MODEL_TEST_CODING_STEPS_INVALID", evidence)
  evidence.counts.hostToolExecutions = outcome.hostToolExecutions
  if (typeof outcome.finalAnswerText !== "string"
    || outcome.finalAnswerText.trim() !== `PASS ${nonceTransform(nonce)}`)
    return failWith("MODEL_TEST_ANSWER_MISMATCH", evidence)
  evidence.flags.exactMatch = true
  evidence.hashes.answer = evidenceHash(outcome.finalAnswerText)
  return pass(evidence)
}

const TIER_RUNNERS = [runListed, runSelectable, runAnswers,
  runContinues, runToolMarker, runCodingLoop]
const TIER_PROBE_METHODS = ["listModels", "selectModel", "sendTurn",
  "sendTurn", "sendTurn", "runCodingLoop"]

/**
 * Run one tier against the injected probe and apply the transition.
 * Skipping is refused before the probe is touched. Probe exceptions
 * are coded (challenge/login/rate-limit = blocked, anything else =
 * fail) and never retried; raw exception text is never stored.
 */
export async function runModelTestTier({
  claim: claimInput, level, probe, now: nowInput = Date.now(),
  nonceSource = createNonce, ttlMs, decoration,
  maxRepairs = MAX_TOOL_CALL_REPAIRS
} = {}) {
  const now = clockOf(nowInput)
  const claim = validateClaim(claimInput, now)
  const gate = canRunTier(claim, level, now)
  if (!gate.ok)
    return { status: "blocked", code: gate.code, level, claim,
      evidence: null, dispatched: false }
  // Caller/config errors are not model evidence: a missing probe
  // method, out-of-bounds option or malformed decoration must
  // throw before any dispatch and never be recorded as a tier
  // failure (a recorded L4 fail blocks tools until re-proven).
  if (probe === null || typeof probe !== "object"
    || typeof probe[TIER_PROBE_METHODS[level]] !== "function"
    || (level === 4 && typeof probe.sendToolResult !== "function"))
    throw codedError("MODEL_TEST_PROBE_INVALID", "probe method missing")
  if (typeof nonceSource !== "function")
    throw codedError("MODEL_TEST_NONCE_INVALID", "nonce source must be a function")
  if (!Number.isInteger(maxRepairs) || maxRepairs < 0
    || maxRepairs > MAX_TOOL_CALL_REPAIRS)
    throw codedError("MODEL_TEST_OPTION_INVALID", "maxRepairs out of bounds")
  resolveTtl(level, ttlMs)
  if (decoration !== undefined && (!plainObject(decoration)
    || ["stripPrefix", "stripSuffix"].some((field) =>
      decoration[field] !== undefined
      && (typeof decoration[field] !== "string" || !decoration[field]
        || decoration[field].length > 256))))
    throw codedError("MODEL_TEST_OPTION_INVALID", "decoration is invalid")
  const ctx = { dispatches: 0 }
  let outcome
  try {
    outcome = await TIER_RUNNERS[level]({
      key: claim.key, probe, nonceSource, decoration, maxRepairs, ctx
    })
  } catch (error) {
    // A bad nonce source surfaces before the first dispatch in
    // every runner; that is a caller error, not a model failure.
    if (ctx.dispatches === 0
      && ["MODEL_TEST_NONCE_INVALID", "MODEL_TEST_OPTION_INVALID",
        "MODEL_TEST_PROBE_INVALID"].includes(error?.code))
      throw error
    const match = /^([A-Z][A-Z0-9_]{2,63})\b/.exec(String(error?.message ?? ""))
    const code = match && CODE_RE.test(match[1]) ? match[1] : "MODEL_TEST_PROBE_FAILED"
    outcome = {
      status: isBlockedCode(code) ? "blocked" : "fail", code,
      evidence: { dispatchCount: ctx.dispatches, counts: {}, flags: {}, hashes: {} }
    }
  }
  const evidence = sanitizeEvidence({ ...outcome.evidence, tier: level,
    at: now, code: outcome.code })
  const next = applyTierResult(claim,
    { level, status: outcome.status, code: outcome.code, evidence },
    { now, ttlMs })
  return {
    status: outcome.status, code: outcome.code, level, claim: next,
    evidence: outcome.status === "pass"
      ? next.tiers[String(level)].evidence : evidence,
    dispatched: ctx.dispatches > 0 || (evidence.dispatchCount ?? 0) > 0
  }
}

/**
 * Run L0..upTo in order, stopping at the first non-pass. Every run
 * re-proves from L0 with fresh nonces; nothing is served from a
 * cached probe answer.
 */
export async function runModelTestProtocol({
  claim: claimInput, probe, upTo = 5, now: nowInput = Date.now(),
  nonceSource = createNonce, ttlMs, decoration,
  maxRepairs = MAX_TOOL_CALL_REPAIRS
} = {}) {
  if (!Number.isInteger(upTo) || upTo < -1 || upTo > 5)
    throw codedError("MODEL_TEST_OPTION_INVALID", "upTo out of bounds")
  const now = clockOf(nowInput)
  let claim = validateClaim(claimInput, now)
  const results = []
  for (let level = 0; level <= upTo; level++) {
    const result = await runModelTestTier({
      claim, level, probe, now, nonceSource, ttlMs, decoration, maxRepairs
    })
    results.push(result)
    claim = result.claim
    if (result.status !== "pass") break
  }
  return { claim, results }
}

// --- Claim store --------------------------------------------------------

// `now` (instant or clock function) is the reference for the
// future-dating bound when claims are seeded/put; it defaults to the
// wall clock. Hosts with an injected clock should pass it so claims
// written under that clock validate under it too.
export function createClaimStore(initial = [], { now } = {}) {
  const reference = () => (typeof now === "function" ? now() : now)
  const byId = new Map()
  const store = {
    put(claimInput) {
      const claim = validateClaim(claimInput, reference())
      if (!byId.has(claim.keyId) && byId.size >= MAX_CLAIMS) {
        // H75-10: expired claims were never evicted, so 512 stale
        // entries bricked the store and a fresh claim put threw
        // after its probe had already dispatched. Evict claims
        // with no live tier and no marker-failure latch (the latch
        // is live evidence and is never evicted) before refusing.
        const at = clockOf(reference())
        for (const [keyId, stored] of byId) {
          if (byId.size < MAX_CLAIMS) break
          const live = stored.markerFailure !== null
            || Object.values(stored.tiers)
              .some((tier) => tier.expiresAt > at)
          if (!live) byId.delete(keyId)
        }
        if (byId.size >= MAX_CLAIMS) {
          const error = codedError("MODEL_TEST_CLAIM_INVALID",
            "claim store is full of live claims; no expired claim could be evicted at innerStage model-test-claim-store")
          error.innerStage = "model-test-claim-store"
          error.nextStep = "wait for a stored claim to expire or remove stale model-test claims explicitly; do not re-dispatch the probe"
          throw error
        }
      }
      // H56-3/H62-6: a stale put (an older snapshot of the same
      // claim, e.g. a duplicate seed or a lagging writer) must
      // never erase a latched L4 marker failure or resurrect the
      // L4/L5 tiers that failure superseded, and never roll the
      // stored claim's newer tiers/history back. Why: the newest
      // L4 evidence wins, not the last writer. Where: claim-store
      // put. innerStage: "model-test-claim-store". nextStep: re-run
      // the L4 model test; only an L4 pass recorded strictly after
      // the failure clears the latch (a same-instant pass does not:
      // ordering within one timestamp is unprovable, so it stays
      // capped until a strictly later pass).
      const existing = byId.get(claim.keyId)
      if (existing) {
        // H78-8: wholesale newest-snapshot-wins rolled tiers back
        // whenever the newer snapshot was partial (a lagging writer
        // with a fresh updatedAt but missing tiers), and a later
        // recorded failure in one snapshot was lost beside the
        // other's older passes. Merge per tier (newest record per
        // level), union the history, then apply every recorded
        // failure newer than the tier it supersedes.
        const merged = clone(existing)
        for (const [level, record] of Object.entries(claim.tiers))
          if (!merged.tiers[level] || record.at > merged.tiers[level].at)
            merged.tiers[level] = clone(record)
        const historyKey = (entry) =>
          `${entry.at}|${entry.level}|${entry.status}|${entry.code ?? ""}`
        const seenHistory = new Set(merged.history.map(historyKey))
        for (const entry of claim.history)
          if (!seenHistory.has(historyKey(entry))) {
            seenHistory.add(historyKey(entry))
            merged.history.push(clone(entry))
          }
        merged.history.sort((a, b) => a.at - b.at)
        for (const entry of merged.history)
          if (entry.status === "fail")
            for (let level = entry.level; level <= 5; level++) {
              const record = merged.tiers[String(level)]
              if (record && entry.at > record.at)
                delete merged.tiers[String(level)]
            }
        merged.history = merged.history.slice(-MAX_HISTORY)
        merged.createdAt = [existing.createdAt, claim.createdAt]
          .filter(Number.isFinite).sort((a, b) => a - b)[0] ?? null
        merged.updatedAt = Math.max(
          existing.updatedAt ?? -Infinity, claim.updatedAt ?? -Infinity)
        if (!Number.isFinite(merged.updatedAt)) merged.updatedAt = null
        const failures = [existing.markerFailure, claim.markerFailure]
          .filter(Boolean)
        if (failures.length) {
          const latestFailure = failures
            .reduce((a, b) => (b.at > a.at ? b : a))
          const latestPassAt = Math.max(
            latestL4PassAt(existing.tiers, existing.history),
            latestL4PassAt(claim.tiers, claim.history))
          if (latestPassAt > latestFailure.at) {
            merged.markerFailure = null
          } else {
            merged.markerFailure = { ...latestFailure }
            delete merged.tiers["4"]
            delete merged.tiers["5"]
          }
        }
        byId.set(merged.keyId, merged)
        return clone(merged)
      }
      byId.set(claim.keyId, claim)
      return clone(claim)
    },
    get(keyInput) {
      const claim = byId.get(claimKeyId(keyInput))
      return claim ? clone(claim) : null
    },
    list() {
      return [...byId.values()]
        .sort((a, b) => a.keyId.localeCompare(b.keyId)).map(clone)
    }
  }
  for (const claim of initial) store.put(claim)
  return store
}

export function serializeClaims(claims, { now } = {}) {
  if (!Array.isArray(claims) || claims.length > MAX_CLAIMS)
    throw codedError("MODEL_TEST_CLAIM_INVALID", "claims list is invalid")
  const validated = claims.map((claim) => validateClaim(claim, now))
  // P13: duplicate identities in one write are ambiguous (the
  // parser rejects them on read); refuse to write them at all.
  if (new Set(validated.map((claim) => claim.keyId)).size !== validated.length)
    throw codedError("MODEL_TEST_CLAIM_INVALID", "duplicate claim identity")
  return JSON.stringify({
    version: MODEL_TEST_EVIDENCE_VERSION,
    claims: validated
  })
}

export function parseClaims(serialized, { now } = {}) {
  let parsed
  try {
    parsed = typeof serialized === "string" ? JSON.parse(serialized) : serialized
  } catch {
    throw codedError("MODEL_TEST_CLAIM_INVALID", "claims are not valid JSON")
  }
  if (!plainObject(parsed) || parsed.version !== MODEL_TEST_EVIDENCE_VERSION
    || !Array.isArray(parsed.claims) || parsed.claims.length > MAX_CLAIMS)
    throw codedError("MODEL_TEST_CLAIM_INVALID", "claims envelope is invalid")
  const seen = new Set()
  return parsed.claims.map((claim) => {
    // Re-sanitizes evidence, checks keyId, duration and future-dating.
    const clean = validateClaim(claim, now)
    if (seen.has(clean.keyId))
      throw codedError("MODEL_TEST_CLAIM_INVALID", "duplicate claim key")
    seen.add(clean.keyId)
    return clean
  })
}
