// Durable host-side checkpoints for stall resilience (lane 7).
//
// An agent mid-coding-task must never lose its place because a website
// showed a CAPTCHA, the session expired, the host restarted, or the
// owner explicitly switched site/model. This module persists ONLY
// hashes, bounded identifiers and structured state at tool-call
// boundaries (including the internal-phase kind/counts/prompt hash
// that distinguish a marker/guard repair dispatch from a host
// dispatch after a restart): never transcripts, prompts, answers,
// cookies, tokens,
// private URLs or website chat IDs (AGENTS.md). The host still owns
// the real history and plan text; on resume it re-presents them and
// this module proves they match the checkpoint exactly before any
// dispatch is allowed. A mismatch, a corrupt file, or an unknown
// field fails closed with a precise code; nothing is silently reset,
// replayed or substituted.
//
// Writes are atomic (temp file in the same private directory, fsync,
// rename) and bounded (file size, message-hash count, plan size,
// checkpoints per site, TTL). One file per checkpoint under
// <profileRoot>/checkpoints/<siteId>/<checkpointId>.json, mode 0600
// inside 0700 directories, with the same symlink refusal as profiles.
// Sequence checking is serialized per checkpoint (in-process mutex
// plus an exclusive lock file for other processes) so concurrent
// writers cannot both pass at sequence n and lose one write; a lock
// abandoned by a crashed writer is reclaimed only after a stale
// bound. Under per-site capacity pressure, create evicts terminal
// checkpoints first, then the oldest clean "ready" checkpoint (no
// pending tool call, no stall): awaiting/paused/uncertain/corrupt
// checkpoints are resume evidence and are never evicted.

import { mkdir, chmod, link, lstat, realpath, readFile, rename, rm, readdir, open } from "node:fs/promises"
import { join, resolve, dirname, basename } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { siteById } from "./sites.mjs"
import { profileRoot } from "./profiles.mjs"
import { digest } from "./conversations.mjs"
import { renameAtomic } from "./local-text.mjs"

export const CHECKPOINT_VERSION = 1
export const MAX_CHECKPOINT_BYTES = 96_000
export const MAX_MESSAGE_HASHES = 512
export const MAX_ANSWER_HASHES = 128
export const MAX_PLAN_ITEMS = 32
export const MAX_CHECKPOINTS_PER_SITE = 64
export const DEFAULT_CHECKPOINT_TTL_MS = 7 * 24 * 3600_000
export const MAX_CHECKPOINT_TTL_MS = 30 * 24 * 3600_000

export const CHECKPOINT_PHASES = Object.freeze([
  "preflight", "ready", "dispatch-pending", "dispatched-uncertain",
  "awaiting-tool-result", "paused-challenge", "paused-login", "paused-terms",
  "failed-resumable", "completed", "switched"
])
// Legal phase transitions. The load-bearing rules:
// - dispatched-uncertain can NEVER go back to dispatch-pending: an
//   uncertain turn is reconciled from evidence (landed answer ->
//   completed, exact draft still present -> ready) or it stays
//   uncertain. It is never resent.
// - completed and switched are terminal for that checkpoint; an
//   explicit switch continues on a NEW checkpoint linked by parent.
// - every stall phase can reach switched only through the explicit
//   owner-choice path in stall.mjs, never automatically.
export const CHECKPOINT_TRANSITIONS = Object.freeze({
  "preflight": ["ready", "paused-challenge", "paused-login", "paused-terms", "failed-resumable", "switched"],
  "ready": ["dispatch-pending", "awaiting-tool-result", "paused-challenge", "paused-login", "paused-terms", "failed-resumable", "completed", "switched"],
  "dispatch-pending": ["dispatched-uncertain", "paused-challenge", "paused-login", "paused-terms", "ready", "completed", "failed-resumable"],
  "dispatched-uncertain": ["completed", "ready", "paused-challenge", "paused-login", "paused-terms", "failed-resumable", "switched"],
  "awaiting-tool-result": ["dispatch-pending", "paused-challenge", "paused-login", "paused-terms", "failed-resumable", "completed", "switched"],
  "paused-challenge": ["ready", "awaiting-tool-result", "dispatched-uncertain", "paused-login", "paused-terms", "failed-resumable", "completed", "switched"],
  "paused-login": ["preflight", "ready", "awaiting-tool-result", "paused-terms", "failed-resumable", "switched"],
  // A Terms gate is a human-choice pause, never a challenge and never
  // auto-accepted. It has no edge to dispatch-pending: resume first
  // re-evaluates to ready (draft retained, nothing dispatched) or
  // dispatched-uncertain (reconcile from evidence, never resend).
  "paused-terms": ["ready", "dispatched-uncertain", "paused-challenge", "paused-login", "failed-resumable", "completed", "switched"],
  "failed-resumable": ["preflight", "ready", "awaiting-tool-result", "paused-terms", "switched"],
  "completed": [],
  "switched": []
})
const TERMINAL = new Set(["completed", "switched"])
const PLAN_STATUSES = new Set(["pending", "in-progress", "done", "blocked"])
const STALL_KINDS = new Set(["challenge", "login-expired", "login-required", "terms-gate", "session-tab-closed", "host-timeout", "site-error", "unknown"])
const STALL_AT_PHASES = new Set(["before-send", "during-generation", "after-dispatch-uncertain", "between-turns"])
const DISPATCH_STATES = new Set(["not-dispatched", "dispatched", "uncertain"])
const WORKSPACE_GUIDANCE = new Set(["git-checkpoint-recommended", "git-checkpoint-taken", "diff-snapshot-taken", "none"])
// Internal tool-turn phase stamped durably before an internal
// dispatch (and at the repair boundary that queues it): kind and
// bounded counts plus the prompt hash only, never prompt prose.
// This is what lets a restart tell a landed marker/guard repair
// answer from a host final when the in-memory state machine is
// gone. "host" is stamped at dispatch-pending for ordinary turns.
export const INTERNAL_PHASE_KINDS = Object.freeze([
  "host", "chunk-part", "chunk-final", "chunk-completion",
  "ack-repair", "marker-repair", "guard-repair"
])
// Kinds whose landed answer resumes the internal state machine
// in-process and must fail closed after a restart (never served
// as the host final, never resent).
export const INTERNAL_RESUME_KINDS = Object.freeze([
  "chunk-part", "ack-repair", "marker-repair", "guard-repair"
])
const INTERNAL_KIND_SET = new Set(INTERNAL_PHASE_KINDS)
const INTERNAL_REPAIR_COUNT = {
  "marker-repair": "markerRepairs",
  "guard-repair": "guardRepairs",
  "ack-repair": "ackRepairs"
}

const HASH = /^[a-f0-9]{64}$/
const GIT_HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const CHECKPOINT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// Bounded machine tokens only: model IDs, tool names, branch names,
// error codes. No whitespace, no prose, no URL shape can pass, so a
// transcript or private URL cannot be smuggled into a checkpoint.
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,127}$/
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/

export function checkpointError(code, detail,
  { innerStage = null, nextStep = null, dispatchState = null } = {}) {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, {
    checkpointCode: { value: code, configurable: true },
    resumable: { value: code !== "BROWSER_CHECKPOINT_CORRUPT", configurable: true },
    // Exact where/next-step for the bug monitor: which checkpoint
    // operation refused, and what the caller must do instead of
    // retrying blindly (re-read, reconcile, never resend).
    ...(innerStage ? { innerStage: { value: innerStage, configurable: true } } : {}),
    ...(nextStep ? { nextStep: { value: nextStep, configurable: true } } : {}),
    // Cycle 40 H39-1: exact dispatch proof rides the error, as on
    // stall errors. An uncertain checkpoint turn stamps
    // dispatchState "uncertain" (and no dispatchAttempted boolean:
    // unknown stays unknown, never false) so the monitor/host
    // faces preserve do-not-resend instead of guessing from the
    // message text. Only the closed stamp values survive.
    ...(["not-dispatched", "dispatched", "uncertain"]
        .includes(dispatchState)
      ? { dispatchState: { value: dispatchState, configurable: true },
          ...(dispatchState === "uncertain"
            ? { dispatched: { value: null, configurable: true } }
            : { dispatchAttempted: {
                value: dispatchState === "dispatched",
                configurable: true } }) }
      : {})
  })
  return error
}
const invalid = (detail) => checkpointError("BROWSER_CHECKPOINT_INVALID", detail)

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
function exactKeys(object, keys, label) {
  const actual = Object.keys(object).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i]))
    throw invalid(`${label} has unknown or missing fields`)
}
function hashField(value, label, { nullable = false } = {}) {
  if (value === null && nullable) return null
  if (typeof value !== "string" || !HASH.test(value)) throw invalid(`${label} must be a sha256 hash`)
  return value
}
function tokenField(value, label, { nullable = false } = {}) {
  if (value === null && nullable) return null
  if (typeof value !== "string" || !TOKEN.test(value) || value.includes("://"))
    throw invalid(`${label} must be a bounded machine token`)
  return value
}
function intField(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw invalid(`${label} must be an integer in [${min}, ${max}]`)
  return value
}
function hashList(value, label, max) {
  if (!Array.isArray(value) || value.length > max) throw invalid(`${label} must be an array of at most ${max} hashes`)
  return value.map((entry, i) => hashField(entry, `${label}[${i}]`))
}

// Validate/normalize an internal-phase stamp. Exact keys, bounded
// counts, hash-or-null prompt proof: no prose can ride this field.
// part/partCount are chunk coordinates (null outside chunking);
// sends is the 1-based ordinal of the stamped dispatch within the
// host turn; repair kinds must carry their repair count.
export function internalPhaseFrom(value) {
  if (value === undefined || value === null) return null
  if (!isPlainObject(value)) throw invalid("internalPhase must be an object or null")
  exactKeys(value, ["kind", "markerRepairs", "guardRepairs", "ackRepairs",
    "sends", "part", "partCount", "promptHash"], "internalPhase")
  if (!INTERNAL_KIND_SET.has(value.kind)) throw invalid("internalPhase.kind is unknown")
  intField(value.markerRepairs, "internalPhase.markerRepairs", 0, 64)
  intField(value.guardRepairs, "internalPhase.guardRepairs", 0, 64)
  intField(value.ackRepairs, "internalPhase.ackRepairs", 0, 64)
  intField(value.sends, "internalPhase.sends", 1, 1024)
  if (value.part !== null) intField(value.part, "internalPhase.part", 1, 1024)
  if (value.partCount !== null) intField(value.partCount, "internalPhase.partCount", 1, 1024)
  if (value.part !== null && (value.partCount === null || value.part > value.partCount))
    throw invalid("internalPhase.part exceeds internalPhase.partCount")
  if (["chunk-part", "chunk-final", "ack-repair"].includes(value.kind) && value.part === null)
    throw invalid("internalPhase chunk kinds require a part")
  if (["chunk-part", "chunk-final", "ack-repair"].includes(value.kind)
    && value.partCount === null)
    throw invalid("internalPhase chunk kinds require a partCount")
  // Coordinates must agree with the kind: a chunk-final stamp before
  // the last part would let a landed partial-delivery answer be
  // served as the host final after a restart, and a chunk-part stamp
  // on the last part mislabels the final the other way.
  if (value.kind === "chunk-final" && value.part !== value.partCount)
    throw invalid("internalPhase chunk-final requires part === partCount")
  if (value.kind === "chunk-part" && value.part >= value.partCount)
    throw invalid("internalPhase chunk-part requires part < partCount")
  if (value.kind === "chunk-completion" && value.partCount === null)
    throw invalid("internalPhase chunk-completion requires a partCount")
  if (["host", "marker-repair", "guard-repair", "chunk-completion"].includes(value.kind)
    && value.part !== null)
    throw invalid("internalPhase.part must be null for this kind")
  const repairCount = INTERNAL_REPAIR_COUNT[value.kind]
  if (repairCount && value[repairCount] < 1)
    throw invalid("internalPhase repair kind requires its repair count")
  hashField(value.promptHash, "internalPhase.promptHash", { nullable: true })
  return {
    kind: value.kind, markerRepairs: value.markerRepairs,
    guardRepairs: value.guardRepairs, ackRepairs: value.ackRepairs,
    sends: value.sends, part: value.part, partCount: value.partCount,
    promptHash: value.promptHash
  }
}

// Canonical JSON (sorted keys) so the integrity hash is stable
// regardless of property insertion order.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (isPlainObject(value))
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`
  return JSON.stringify(value)
}
export function checkpointIntegrity(checkpoint) {
  const { integrity, ...rest } = checkpoint
  return createHash("sha256").update(canonical(rest)).digest("hex")
}
// The one profile-binding hash: checkpoints store only this, and
// the runtime's durable-activity merge matches an open profile to
// its checkpoints through it without ever persisting the profile ID.
export function profileHashOf(siteId, profileId) {
  return digest(`profile\0${siteId}\0${profileId}`)
}
export function historyHashOf(messageKeys) {
  if (!Array.isArray(messageKeys)) throw invalid("messageKeys must be an array of hashes")
  return digest(JSON.stringify(messageKeys.map((key, i) => hashField(key, `messageKeys[${i}]`))))
}

// Validate and normalize a checkpoint object. Used for both freshly
// built checkpoints and files read back from disk; anything outside
// the strict schema is refused, never repaired or guessed at.
export function validateCheckpoint(value) {
  if (!isPlainObject(value)) throw invalid("checkpoint must be an object")
  // Backward compatible: pre-internalPhase checkpoints have no
  // internalPhase key at all and stay readable/valid exactly as
  // written (their integrity covers the old shape); new checkpoints
  // always carry the field (null outside an internal dispatch).
  const checkpointKeys = ["version", "checkpointId", "siteId", "profileHash", "conversationKeyHash",
    "agentHash", "modelId", "phase", "sequence", "createdAt", "updatedAt", "expiresAt",
    "history", "pendingToolCall", "plan", "workspace", "stall", "parentCheckpointId",
    "switchInfo", "lastErrorCode", "integrity"]
  exactKeys(value, "internalPhase" in value
    ? [...checkpointKeys, "internalPhase"] : checkpointKeys, "checkpoint")
  if ("internalPhase" in value) internalPhaseFrom(value.internalPhase)
  // Never echo the untrusted value: a corrupt/hostile record must not
  // smuggle arbitrary text into logs or owner-facing diagnostics.
  if (value.version !== CHECKPOINT_VERSION) throw invalid("unsupported checkpoint version")
  if (typeof value.checkpointId !== "string" || !CHECKPOINT_ID.test(value.checkpointId))
    throw invalid("checkpointId must be a generated UUID")
  siteById(value.siteId) // throws UNKNOWN_SITE outside the eight
  hashField(value.profileHash, "profileHash")
  hashField(value.conversationKeyHash, "conversationKeyHash")
  hashField(value.agentHash, "agentHash")
  tokenField(value.modelId, "modelId")
  if (!CHECKPOINT_PHASES.includes(value.phase)) throw invalid("unknown phase")
  intField(value.sequence, "sequence", 0, 1_000_000)
  for (const field of ["createdAt", "updatedAt", "expiresAt"])
    intField(value[field], field, 0, 8_640_000_000_000_000)
  if (value.expiresAt <= value.createdAt || value.expiresAt - value.createdAt > MAX_CHECKPOINT_TTL_MS)
    throw invalid("checkpoint expiry is outside the bounded TTL")
  if (value.updatedAt < value.createdAt) throw invalid("updatedAt precedes createdAt")

  const history = value.history
  if (!isPlainObject(history)) throw invalid("history must be an object")
  exactKeys(history, ["messageCount", "messageHashes", "historyHash", "expectedHash", "answerCount", "answerHashes"], "history")
  intField(history.messageCount, "history.messageCount", 0, 100_000)
  hashList(history.messageHashes, "history.messageHashes", MAX_MESSAGE_HASHES)
  // The stored tail is exactly the most recent hashes: every writer
  // keeps min(messageCount, MAX_MESSAGE_HASHES). A shorter tail is a
  // truncated record, never a partial prefix to trust.
  if (history.messageHashes.length !== Math.min(history.messageCount, MAX_MESSAGE_HASHES))
    throw invalid("history.messageHashes is not the bounded tail of history.messageCount")
  // When every message hash is stored, the history hash must agree
  // with them; a disagreement is corruption, not a variant to accept.
  if (history.messageHashes.length === history.messageCount
    && historyHashOf(history.messageHashes) !== history.historyHash)
    throw invalid("history.historyHash does not match history.messageHashes")
  hashField(history.historyHash, "history.historyHash")
  hashField(history.expectedHash, "history.expectedHash", { nullable: true })
  intField(history.answerCount, "history.answerCount", 0, 100_000)
  hashList(history.answerHashes, "history.answerHashes", MAX_ANSWER_HASHES)
  // Same exact-tail rule as messageHashes (cycle 60 H59-11): the
  // stored tail is exactly min(answerCount, MAX_ANSWER_HASHES).
  // A truncated or absent tail (answerCount 200, no hashes) was
  // accepted, so resume/reconcile offset proofs ran against a
  // tail that never proved the answers it claimed to cover.
  if (history.answerHashes.length
      !== Math.min(history.answerCount, MAX_ANSWER_HASHES))
    throw checkpointError("BROWSER_CHECKPOINT_INVALID",
      `history.answerHashes is not the bounded tail of history.answerCount (answerCount=${history.answerCount}, stored=${history.answerHashes.length}, expected=${Math.min(history.answerCount, MAX_ANSWER_HASHES)}); the truncated answer tail is refused, never trusted as a partial proof`,
      { innerStage: "checkpoint-validate-answer-tail",
        nextStep: "do not resume or dispatch from this checkpoint; rebuild it from exact tab/host evidence with the full bounded answer-hash tail, or start a new conversation" })

  if (value.pendingToolCall !== null) {
    const pending = value.pendingToolCall
    if (!isPlainObject(pending)) throw invalid("pendingToolCall must be an object or null")
    exactKeys(pending, ["idHash", "name", "argumentsHash"], "pendingToolCall")
    hashField(pending.idHash, "pendingToolCall.idHash")
    tokenField(pending.name, "pendingToolCall.name")
    hashField(pending.argumentsHash, "pendingToolCall.argumentsHash", { nullable: true })
  }
  if (value.phase === "awaiting-tool-result" && !value.pendingToolCall)
    throw invalid("awaiting-tool-result requires a pending tool call")

  const plan = value.plan
  if (!isPlainObject(plan)) throw invalid("plan must be an object")
  exactKeys(plan, ["items"], "plan")
  if (!Array.isArray(plan.items) || plan.items.length > MAX_PLAN_ITEMS)
    throw invalid(`plan.items must be an array of at most ${MAX_PLAN_ITEMS}`)
  const planIds = new Set()
  for (const [i, item] of plan.items.entries()) {
    if (!isPlainObject(item)) throw invalid(`plan.items[${i}] must be an object`)
    exactKeys(item, ["id", "status", "labelHash"], `plan.items[${i}]`)
    tokenField(item.id, `plan.items[${i}].id`)
    if (planIds.has(item.id)) throw invalid("plan item ids must be unique")
    planIds.add(item.id)
    if (!PLAN_STATUSES.has(item.status)) throw invalid(`plan.items[${i}].status is unknown`)
    hashField(item.labelHash, `plan.items[${i}].labelHash`)
  }

  if (value.workspace !== null) {
    const workspace = value.workspace
    if (!isPlainObject(workspace)) throw invalid("workspace must be an object or null")
    exactKeys(workspace, ["headHash", "branch", "dirtyCount", "diffHash", "guidance"], "workspace")
    if (workspace.headHash !== null && !GIT_HASH.test(workspace.headHash ?? ""))
      throw invalid("workspace.headHash must be a git object hash or null")
    tokenField(workspace.branch, "workspace.branch", { nullable: true })
    intField(workspace.dirtyCount, "workspace.dirtyCount", 0, 1_000_000)
    hashField(workspace.diffHash, "workspace.diffHash", { nullable: true })
    if (!WORKSPACE_GUIDANCE.has(workspace.guidance)) throw invalid("workspace.guidance is unknown")
  }

  if (value.stall !== null) {
    const stall = value.stall
    if (!isPlainObject(stall)) throw invalid("stall must be an object or null")
    exactKeys(stall, ["kind", "atPhase", "dispatchState", "since", "deadline"], "stall")
    if (!STALL_KINDS.has(stall.kind)) throw invalid("stall.kind is unknown")
    if (!STALL_AT_PHASES.has(stall.atPhase)) throw invalid("stall.atPhase is unknown")
    if (!DISPATCH_STATES.has(stall.dispatchState)) throw invalid("stall.dispatchState is unknown")
    intField(stall.since, "stall.since", 0, 8_640_000_000_000_000)
    if (stall.deadline !== null) intField(stall.deadline, "stall.deadline", 0, 8_640_000_000_000_000)
  }

  if (value.parentCheckpointId !== null
    && (typeof value.parentCheckpointId !== "string" || !CHECKPOINT_ID.test(value.parentCheckpointId)))
    throw invalid("parentCheckpointId must be a generated UUID or null")
  if (value.switchInfo !== null) {
    const info = value.switchInfo
    if (!isPlainObject(info)) throw invalid("switchInfo must be an object or null")
    exactKeys(info, ["toSiteId", "toModelId", "handoffHash", "handoffBytes", "decidedAt"], "switchInfo")
    siteById(info.toSiteId)
    tokenField(info.toModelId, "switchInfo.toModelId")
    hashField(info.handoffHash, "switchInfo.handoffHash")
    intField(info.handoffBytes, "switchInfo.handoffBytes", 0, 1_000_000)
    intField(info.decidedAt, "switchInfo.decidedAt", 0, 8_640_000_000_000_000)
  }
  if (value.lastErrorCode !== null
    && (typeof value.lastErrorCode !== "string" || !CODE.test(value.lastErrorCode)))
    throw invalid("lastErrorCode must be a bounded error code or null")
  hashField(value.integrity, "integrity")
  if (checkpointIntegrity(value) !== value.integrity)
    throw checkpointError("BROWSER_CHECKPOINT_CORRUPT", "integrity hash mismatch; the checkpoint was not modified or trusted")
  return value
}

function planFrom(items = []) {
  if (!Array.isArray(items)) throw invalid("plan items must be an array")
  return {
    items: items.map((item) => {
      if (!isPlainObject(item)) throw invalid("plan item must be an object")
      // The host owns plan label text; only its hash is persisted.
      const labelHash = item.labelHash ?? (typeof item.label === "string" ? digest(item.label) : null)
      return { id: item.id, status: item.status, labelHash }
    })
  }
}
function workspaceFrom(workspace) {
  if (workspace === undefined || workspace === null) return null
  if (!isPlainObject(workspace)) throw invalid("workspace must be an object or null")
  return {
    headHash: workspace.headHash ?? null,
    branch: workspace.branch ?? null,
    dirtyCount: workspace.dirtyCount ?? 0,
    diffHash: workspace.diffHash ?? (typeof workspace.diffText === "string" ? digest(workspace.diffText) : null),
    guidance: workspace.guidance ?? "git-checkpoint-recommended"
  }
}
function pendingFrom(pending) {
  if (pending === undefined || pending === null) return null
  if (!isPlainObject(pending)) throw invalid("pendingToolCall must be an object or null")
  return {
    idHash: pending.idHash ?? (typeof pending.id === "string" && pending.id ? digest(pending.id) : null),
    name: pending.name,
    argumentsHash: pending.argumentsHash
      ?? (typeof pending.argumentsText === "string" ? digest(pending.argumentsText) : null)
  }
}
function historyFrom({ messageKeys = [], expectedMessageKeys = null, answerHashes = [], answerCount = null } = {}) {
  const keys = hashList(messageKeys, "messageKeys", 100_000)
  return {
    messageCount: keys.length,
    // Keep the most recent hashes when the history outgrows the
    // bound; historyHash still covers every message exactly.
    messageHashes: keys.slice(-MAX_MESSAGE_HASHES),
    historyHash: historyHashOf(keys),
    expectedHash: expectedMessageKeys ? historyHashOf(expectedMessageKeys) : null,
    answerCount: answerCount ?? answerHashes.length,
    answerHashes: hashList(answerHashes, "answerHashes", 100_000).slice(-MAX_ANSWER_HASHES)
  }
}

// Build (but do not persist) a checkpoint from live identity inputs.
// Sensitive inputs (profile ID, conversation key, agent label, tool
// call ID, plan labels, diff text) are hashed here and never stored.
export function buildCheckpoint({
  siteId, profileId, conversationKey = "", agent = "", modelId,
  phase = "preflight", messageKeys = [], expectedMessageKeys = null,
  answerHashes = [], answerCount = null, pendingToolCall = null,
  planItems = [], workspace = null, parentCheckpointId = null,
  internalPhase = null,
  identityHashes = null,
  ttlMs = DEFAULT_CHECKPOINT_TTL_MS, now = Date.now(), checkpointId = randomUUID()
} = {}) {
  siteById(siteId)
  if (typeof profileId !== "string" || !profileId) throw invalid("profileId is required to bind the checkpoint to one isolated profile")
  if (!Number.isInteger(ttlMs) || ttlMs < 60_000 || ttlMs > MAX_CHECKPOINT_TTL_MS)
    throw invalid("ttlMs is outside the bounded checkpoint lifetime")
  const checkpoint = {
    version: CHECKPOINT_VERSION,
    checkpointId,
    siteId,
    profileHash: profileHashOf(siteId, profileId),
    // identityHashes carries an existing checkpoint's identity into a
    // linked child (explicit switch / profile rebind) without ever
    // re-presenting the raw conversation key or agent label.
    conversationKeyHash: identityHashes?.conversationKeyHash ?? digest(`conversation\0${agent}\0${conversationKey}`),
    agentHash: identityHashes?.agentHash ?? digest(`agent\0${agent}`),
    modelId,
    phase,
    sequence: 0,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + ttlMs,
    history: historyFrom({ messageKeys, expectedMessageKeys, answerHashes, answerCount }),
    pendingToolCall: pendingFrom(pendingToolCall),
    plan: planFrom(planItems),
    workspace: workspaceFrom(workspace),
    stall: null,
    internalPhase: internalPhaseFrom(internalPhase),
    parentCheckpointId,
    switchInfo: null,
    lastErrorCode: null,
    integrity: ""
  }
  checkpoint.integrity = checkpointIntegrity(checkpoint)
  return validateCheckpoint(checkpoint)
}

// Verify one checkpoint directory component, creating it first when
// asked. Pre-existing directories are never trusted as found: on
// Unix they must be owned by this user and are tightened to exactly
// 0700, or the operation fails precisely. Symlinks/non-directories
// are refused on read paths too, so a planted link cannot redirect
// checkpoint reads, writes or deletes outside the profile root. On
// Windows POSIX modes do not describe ACLs: nothing is set or
// verified there; the owner must apply user-only ACLs (SECURITY.md).
export async function privateDirectory(path, { create = true } = {}) {
  // Fast path: an existing directory needs no recursive mkdir walk
  // (the lstat/realpath verification below still runs every time a
  // directory is verified; only the redundant create is skipped).
  // On Windows each mkdir/realpath is an antivirus-scanned syscall,
  // and checkpoint operations verify three components, so the
  // redundant walks were a measurable share of unit-test IO time.
  const unsafe = (detail) => checkpointError("BROWSER_CHECKPOINT_UNSAFE_DIRECTORY", detail)
  let stat
  try { stat = await lstat(path) } catch (error) {
    if (!create || error?.code !== "ENOENT") throw error
    await mkdir(path, { recursive: true, mode: 0o700 })
    stat = await lstat(path)
  }
  // Windows realpath expands 8.3 short names / drive casing, so a
  // literal compare against resolve() false-positives on ordinary
  // temp/profile paths. Canonicalise the parent the same way and
  // compare case-insensitively; a junction/symlink component itself
  // is still refused by isSymbolicLink above and by the parent-
  // canonical mismatch (its realpath leaves the parent).
  const canonical = await realpath(path)
  const expected = process.platform === "win32"
    ? join(await realpath(dirname(resolve(path))), basename(resolve(path)))
    : resolve(path)
  const samePath = process.platform === "win32"
    ? canonical.toLowerCase() === expected.toLowerCase()
    : canonical === expected
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath)
    throw unsafe("checkpoint directory is a symlink or not a directory")
  if (process.platform === "win32") return
  if (typeof process.getuid === "function" && stat.uid !== process.getuid())
    throw unsafe("checkpoint directory is owned by another user; point MAXROUTER_BROWSER_DIR at a directory only you own")
  if ((stat.mode & 0o7777) !== 0o700) {
    try { await chmod(path, 0o700) }
    catch { throw unsafe("checkpoint directory permissions could not be tightened to 0700; fix them locally") }
    stat = await lstat(path)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o7777) !== 0o700)
      throw unsafe("checkpoint directory permissions are not 0700 after tightening; fix them locally")
  }
}

// Internal-resume evidence (H66-1): a checkpoint stamped with a
// chunk-part/ack/marker/guard repair kind proves an internal turn
// was queued or landed whose state machine a restart cannot resume,
// so the exact request must never be resent as fresh. That holds in
// every phase except "switched", whose internal phase is carried by
// its live child checkpoint. This is distinct from
// requiresReconciliation below: a completed internal turn's outcome
// is recorded and a ready internal stamp may be provably
// undispatched, yet both are evidence housekeeping must retain and
// expiry must fail closed on, never silently skip or prune.
export function isInternalResumeEvidence(checkpoint) {
  return checkpoint?.phase !== "switched"
    && INTERNAL_RESUME_KINDS.includes(checkpoint?.internalPhase?.kind)
}
// Capacity eviction eligibility: terminal checkpoints have no
// resume value, and a clean ready checkpoint (turn boundary, no
// pending tool call, no stall) is the least valuable live state.
// Anything carrying uncertainty, a pending call, a pause, or
// corruption is evidence and is never evicted.
function isEvictable(checkpoint) {
  // A ready checkpoint carrying a non-host internal phase is resume
  // evidence (the repair/chunk state a restart must fail closed
  // on), never evictable like a clean ready boundary.
  return (TERMINAL.has(checkpoint.phase)
      && !isInternalResumeEvidence(checkpoint))
    || (checkpoint.phase === "ready" && !checkpoint.pendingToolCall && !checkpoint.stall
      && (!checkpoint.internalPhase || checkpoint.internalPhase.kind === "host"))
}
// A turn whose dispatch outcome is unrecorded must be reconciled
// from tab evidence before any new dispatch, and its checkpoint is
// evidence housekeeping must never erase: dispatch-pending is
// stamped before submit (the submit may or may not have happened
// after a restart), and a confirmed dispatch carried in a stall
// record has no recorded outcome yet, whatever phase a crash or a
// legal-path intermediate write left it in.
export function requiresReconciliation(checkpoint) {
  return checkpoint.phase === "dispatched-uncertain"
    || checkpoint.phase === "dispatch-pending"
    || checkpoint.stall?.dispatchState === "uncertain"
    // A dispatched stall record in ANY live phase is an outcome
    // that was never recorded: legal-path routing retains the stall
    // across intermediate phases (paused -> ready -> awaiting), so
    // a crash between those writes must still reconcile instead of
    // resending from a dispatchable-looking phase. The exceptions
    // are recorded terminal evidence: failed-resumable site refusal
    // and the terminal phases.
    || (checkpoint.stall?.dispatchState === "dispatched"
      && !["failed-resumable", "completed", "switched"].includes(checkpoint.phase))
    // A paused phase with no stall record has lost its dispatch
    // proof entirely; unknown outcome reconciles, never dispatches.
    || (["paused-challenge", "paused-login", "paused-terms"].includes(checkpoint.phase)
      && !checkpoint.stall)
}
function sequenceConflict(detail) {
  const error = checkpointError("BROWSER_CHECKPOINT_CONFLICT", detail)
  Object.defineProperty(error, "sequenceConflict", { value: true })
  return error
}
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
// In-process mutexes keyed by lock-file path, shared across store
// instances (one runtime per site/host in the same process).
const inProcessLocks = new Map()
async function withInProcessLock(key, fn) {
  const prior = inProcessLocks.get(key) ?? Promise.resolve()
  let release
  const gate = new Promise((resolveGate) => { release = resolveGate })
  const chain = prior.then(() => gate)
  inProcessLocks.set(key, chain)
  await prior
  try { return await fn() } finally {
    release()
    if (inProcessLocks.get(key) === chain) inProcessLocks.delete(key)
  }
}
// Detects a mutator re-entering update() for the same checkpoint,
// which would otherwise retry against its own write until the
// attempt bound instead of failing precisely.
const updateContext = new AsyncLocalStorage()
// Directory verification is deduplicated within one top-level store
// operation: create() alone verified root/checkpoints/site four
// times (lock, prune/list, list, writeAtomic), each verification
// being mkdir+lstat+realpath per component — on Windows under
// parallel unit load that redundant IO pushed the 60-case marker
// fuzz past bun's 5s default test timeout. Re-verifying inside the
// same operation adds no protection against a pre-planted symlink
// (the first verification refuses it) and cannot close the
// swap-after-verify race either (a swap after the last verify is
// equally invisible), so one verification per operation preserves
// the security property. The set is cleared when a lock is
// acquired (the wait may have been long; the first use inside the
// critical section re-verifies) and between update retries.
const verifyContext = new AsyncLocalStorage()

export class CheckpointStore {
  constructor({
    root = profileRoot(), clock = Date.now, maxPerSite = MAX_CHECKPOINTS_PER_SITE,
    lockWaitMs = 5_000, lockStaleMs = 30_000
  } = {}) {
    if (!Number.isInteger(lockWaitMs) || lockWaitMs < 0
      || !Number.isInteger(lockStaleMs) || lockStaleMs < 0)
      throw invalid("checkpoint lock bounds must be non-negative integers")
    if (!Number.isInteger(maxPerSite) || maxPerSite < 1 || maxPerSite > 10_000)
      throw invalid("maxPerSite must be a positive bounded integer")
    this.root = resolve(root)
    this.clock = clock
    this.maxPerSite = maxPerSite
    this.lockWaitMs = lockWaitMs
    this.lockStaleMs = lockStaleMs
  }
  directory(siteId) {
    siteById(siteId)
    return join(this.root, "checkpoints", siteId)
  }
  pathFor(siteId, checkpointId) {
    if (typeof checkpointId !== "string" || !CHECKPOINT_ID.test(checkpointId))
      throw invalid("checkpointId must be a generated UUID")
    return join(this.directory(siteId), `${checkpointId}.json`)
  }
  // Run one top-level operation with a fresh verified-directory
  // set; nested store calls (list -> load, create -> prune) reuse
  // the outer operation's set.
  #scoped(operation) {
    if (verifyContext.getStore()) return operation()
    return verifyContext.run(new Set(), operation)
  }
  // Root, checkpoints/ and the per-site directory are all verified
  // (and tightened on Unix) before any read, write, list or delete.
  async #verifyDirectories(siteId, { create = false } = {}) {
    const verified = verifyContext.getStore()
    const key = `${this.root}\0${siteId}`
    if (verified?.has(key)) return
    await privateDirectory(this.root, { create })
    await privateDirectory(join(this.root, "checkpoints"), { create })
    await privateDirectory(this.directory(siteId), { create })
    verified?.add(key)
  }
  // Serialize one short critical section per checkpoint (or per site
  // for create) across store instances and processes: an in-process
  // mutex first, then an exclusive lock file in the verified private
  // directory. Critical sections contain only local file operations
  // (never caller mutators), so a held lock means a live writer or a
  // crashed one; the latter is reclaimed only past the stale bound,
  // and contention past the wait bound fails closed as a conflict
  // instead of overwriting. Stale reclaim is quarantine-verified
  // (inode-checked) so two breakers cannot delete each other's
  // fresh lock; the sequence check inside still rejects stale
  // writes if a holder was merely stalled past the stale bound.
  async #withLock(siteId, lockName, fn) {
    const lockPath = join(this.directory(siteId), lockName)
    return withInProcessLock(lockPath, async () => {
      await this.#verifyDirectories(siteId, { create: true })
      const token = randomUUID()
      const deadline = Date.now() + this.lockWaitMs
      for (;;) {
        try {
          const handle = await open(lockPath, "wx", 0o600)
          try {
            // No fsync: lock durability across a crash is moot (the
            // stale bound reclaims it); visibility is what matters.
            await handle.writeFile(`${process.pid} ${token}\n`, "utf8")
          } finally { await handle.close() }
          break
        } catch (error) {
          if (error?.code !== "EEXIST") throw error
          let stat
          try { stat = await lstat(lockPath) }
          catch (statError) {
            if (statError?.code === "ENOENT") continue
            throw statError
          }
          if (!stat.isFile() || stat.isSymbolicLink())
            throw checkpointError("BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
              "checkpoint lock is a symlink or not a regular file; it was not followed")
          if (Date.now() - stat.mtimeMs > this.lockStaleMs) {
            // Quarantine-verify before unlink: two processes
            // reclaiming the same stale lock must not delete the
            // fresh lock the other breaker just created.
            const quarantine = `${lockPath}.${randomUUID()}.stale`
            let reclaimed = false
            try {
              await rename(lockPath, quarantine)
              const moved = await lstat(quarantine)
              if (moved.isFile() && !moved.isSymbolicLink()
                && moved.dev === stat.dev && moved.ino === stat.ino
                && Date.now() - moved.mtimeMs > this.lockStaleMs) {
                await rm(quarantine, { force: true })
                reclaimed = true
              } else {
                // Someone else's fresh lock: restore without
                // overwriting any newer lock.
                await link(quarantine, lockPath)
                await rm(quarantine, { force: true })
              }
            } catch { /* raced reclaim; loop re-evaluates */ }
            if (reclaimed) continue
            if (Date.now() >= deadline)
              throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
                "checkpoint is being written by another process; retry after it finishes, nothing was overwritten")
            await sleep(Math.min(25, Math.max(1, deadline - Date.now())))
            continue
          }
          if (Date.now() >= deadline)
            throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
              "checkpoint is being written by another process; retry after it finishes, nothing was overwritten")
          await sleep(Math.min(25, Math.max(1, deadline - Date.now())))
        }
      }
      // The lock wait may have outlasted the pre-lock verification;
      // force the first directory use inside the critical section
      // to re-verify instead of trusting the pre-wait result.
      verifyContext.getStore()?.delete(`${this.root}\0${siteId}`)
      try { return await fn() } finally {
        // Remove only our own lock; if it was reclaimed as stale,
        // the file now belongs to another writer. Bounded read: a
        // planted oversized lock file must not be read whole.
        try {
          const stat = await lstat(lockPath)
          if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096
            && (await readFile(lockPath, "utf8")).includes(token))
            await rm(lockPath, { force: true })
        } catch { /* lock already gone */ }
      }
    })
  }
  #withCheckpointLock(siteId, checkpointId, fn) {
    // pathFor validates the ID shape before it reaches a filename.
    this.pathFor(siteId, checkpointId)
    return this.#withLock(siteId, `.${checkpointId}.lock`, fn)
  }
  async #writeAtomic(checkpoint) {
    validateCheckpoint(checkpoint)
    const text = JSON.stringify(checkpoint)
    if (Buffer.byteLength(text, "utf8") > MAX_CHECKPOINT_BYTES)
      throw invalid(`checkpoint exceeds the ${MAX_CHECKPOINT_BYTES}-byte bound`)
    const directory = this.directory(checkpoint.siteId)
    await this.#verifyDirectories(checkpoint.siteId, { create: true })
    const target = this.pathFor(checkpoint.siteId, checkpoint.checkpointId)
    const temp = join(directory, `.${checkpoint.checkpointId}.${process.pid}.${randomUUID()}.tmp`)
    try {
      const handle = await open(temp, "wx", 0o600)
      try {
        await handle.writeFile(text, "utf8")
        await handle.sync()
      } finally { await handle.close() }
      await renameAtomic(temp, target, { renameImpl: rename })
      // Best-effort directory fsync so the rename itself is durable;
      // some platforms (Windows) refuse directory handles.
      try {
        const dirHandle = await open(directory, "r")
        try { await dirHandle.sync() } finally { await dirHandle.close() }
      } catch { /* rename already succeeded */ }
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
    return checkpoint
  }
  async create(input) {
    return this.#scoped(() => this.#create(input))
  }
  async #create(input) {
    const checkpoint = buildCheckpoint({ now: this.clock(), ...input })
    // The capacity check, any eviction, and the write are one
    // per-site critical section: concurrent creates cannot each see
    // room and together exceed the bound.
    return this.#withLock(checkpoint.siteId, ".site.lock", async () => {
      await this.prune(checkpoint.siteId)
      let existing = await this.list(checkpoint.siteId)
      // Create is exclusive: reusing a live checkpoint's ID must
      // never overwrite it (resetting sequence/phase would launder
      // an uncertain turn into a fresh dispatchable checkpoint).
      if (existing.some((entry) => entry.checkpointId === checkpoint.checkpointId))
        throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
          "a checkpoint with this ID already exists; it was not overwritten")
      // A text-turn boundary leaves phase "ready", so ready
      // checkpoints accumulate for the whole TTL; without eviction
      // the bound bricks every new durable conversation. Evict just
      // enough to fit: terminal first, then oldest clean ready.
      const attemptLimit = existing.length + 128
      for (let attempts = 0; existing.length >= this.maxPerSite; attempts++) {
        const candidates = existing
          .filter((entry) => !entry.corrupt && entry.evictable)
          .sort((a, b) =>
            (TERMINAL.has(a.phase) ? 0 : 1) - (TERMINAL.has(b.phase) ? 0 : 1)
            || a.updatedAt - b.updatedAt
            || (a.checkpointId < b.checkpointId ? -1 : 1))
        if (!candidates.length || attempts > attemptLimit)
          throw checkpointError("BROWSER_CHECKPOINT_CAPACITY",
            `${existing.length} checkpoints already stored for this site and none is terminal or clean-ready evictable; finish or explicitly delete one before starting another long task`)
        await this.#removeIfEvictable(checkpoint.siteId, candidates[0])
        existing = await this.list(checkpoint.siteId)
      }
      return this.#writeAtomic(checkpoint)
    })
  }
  // Delete one eviction candidate only if it is still exactly the
  // checkpoint that was listed (same sequence, still evictable)
  // under its own lock; a checkpoint that moved since listing —
  // e.g. a ready session that just dispatched — is kept.
  async #removeIfEvictable(siteId, candidate) {
    return this.#withCheckpointLock(siteId, candidate.checkpointId, async () => {
      let current
      try { current = await this.load(siteId, candidate.checkpointId, { allowExpired: true }) }
      catch (error) {
        if (error?.checkpointCode === "BROWSER_CHECKPOINT_NOT_FOUND") return true
        if (error?.checkpointCode === "BROWSER_CHECKPOINT_CORRUPT") return false
        throw error
      }
      if (current.sequence !== candidate.sequence || !isEvictable(current)) return false
      await rm(this.pathFor(siteId, candidate.checkpointId), { force: true })
      return true
    })
  }
  // Load one checkpoint. Missing, expired and corrupt are three
  // distinct precise outcomes; a corrupt file is left untouched as
  // evidence and never silently replaced with a fresh checkpoint.
  async load(siteId, checkpointId, options = {}) {
    return this.#scoped(() => this.#load(siteId, checkpointId, options))
  }
  async #load(siteId, checkpointId, { allowExpired = false } = {}) {
    const path = this.pathFor(siteId, checkpointId)
    const notFound = () => checkpointError("BROWSER_CHECKPOINT_NOT_FOUND",
      "no durable checkpoint exists for this task; nothing was resumed or replayed")
    try { await this.#verifyDirectories(siteId) }
    catch (error) { if (error?.code === "ENOENT") throw notFound(); throw error }
    // The file itself is verified too: a symlinked or non-regular
    // checkpoint is never followed, and a pre-existing loose file is
    // tightened to 0600 on Unix before it is read.
    let fileStat
    try { fileStat = await lstat(path) }
    catch (error) { if (error?.code === "ENOENT") throw notFound(); throw error }
    if (!fileStat.isFile() || fileStat.isSymbolicLink())
      throw checkpointError("BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
        "checkpoint file is a symlink or not a regular file; it was not read or trusted")
    if (process.platform !== "win32") {
      if (typeof process.getuid === "function" && fileStat.uid !== process.getuid())
        throw checkpointError("BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
          "checkpoint file is owned by another user; it was not read or trusted")
      if ((fileStat.mode & 0o7777) !== 0o600) {
        try { await chmod(path, 0o600) }
        catch {
          throw checkpointError("BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
            "checkpoint file permissions could not be tightened to 0600; fix them locally")
        }
        fileStat = await lstat(path)
        if (!fileStat.isFile() || fileStat.isSymbolicLink() || (fileStat.mode & 0o7777) !== 0o600)
          throw checkpointError("BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
            "checkpoint file permissions are not 0600 after tightening; fix them locally")
      }
    }
    // Size is refused from the stat before any bytes are buffered:
    // a planted oversized file must not be read whole to learn it
    // exceeds the bound. The post-read check below still applies.
    if (fileStat.size > MAX_CHECKPOINT_BYTES)
      throw checkpointError("BROWSER_CHECKPOINT_CORRUPT", "checkpoint file exceeds the size bound; it was not trusted")
    let text
    try { text = await readFile(path, "utf8") }
    catch (error) {
      if (error?.code === "ENOENT") throw notFound()
      throw error
    }
    if (Buffer.byteLength(text, "utf8") > MAX_CHECKPOINT_BYTES)
      throw checkpointError("BROWSER_CHECKPOINT_CORRUPT", "checkpoint file exceeds the size bound; it was not trusted")
    let parsed
    try { parsed = JSON.parse(text) }
    catch { throw checkpointError("BROWSER_CHECKPOINT_CORRUPT", "checkpoint file is not valid JSON; it was not trusted or deleted") }
    let checkpoint
    try { checkpoint = validateCheckpoint(parsed) }
    catch (error) {
      if (error?.checkpointCode === "BROWSER_CHECKPOINT_CORRUPT") throw error
      throw checkpointError("BROWSER_CHECKPOINT_CORRUPT",
        `checkpoint file failed schema validation (${String(error?.message || "").split(":")[0]}); it was not trusted or deleted`)
    }
    if (checkpoint.siteId !== siteId || checkpoint.checkpointId !== checkpointId)
      throw checkpointError("BROWSER_CHECKPOINT_CORRUPT", "checkpoint identity does not match its file location; it was not trusted")
    if (!allowExpired && this.clock() >= checkpoint.expiresAt)
      throw checkpointError("BROWSER_CHECKPOINT_EXPIRED", "the checkpoint lifetime elapsed; start a new task explicitly instead of resuming stale state")
    return checkpoint
  }
  // Persist an updated checkpoint with sequence checking inside the
  // per-checkpoint lock: the load-check-rename is one critical
  // section, so a stale writer (another host instance, a
  // pre-restart process, fire-and-forget stall persistence racing
  // boundary recording) can never pass the same sequence check and
  // overwrite newer resume state.
  async save(checkpoint, options = {}) {
    return this.#scoped(() => this.#save(checkpoint, options))
  }
  async #save(checkpoint, { expectedSequence } = {}) {
    validateCheckpoint(checkpoint)
    try { await this.#verifyDirectories(checkpoint.siteId) }
    catch (error) {
      if (error?.code === "ENOENT")
        throw checkpointError("BROWSER_CHECKPOINT_NOT_FOUND",
          "no durable checkpoint exists for this task; nothing was resumed or replayed")
      throw error
    }
    return this.#withCheckpointLock(checkpoint.siteId, checkpoint.checkpointId,
      () => this.#saveLocked(checkpoint, expectedSequence))
  }
  async #saveLocked(checkpoint, expectedSequence) {
    const current = await this.load(checkpoint.siteId, checkpoint.checkpointId, { allowExpired: true })
    const expected = expectedSequence ?? checkpoint.sequence - 1
    if (current.sequence !== expected)
      throw sequenceConflict(
        `checkpoint sequence moved from ${expected} to ${current.sequence}; re-read it before writing`)
    if (checkpoint.sequence !== current.sequence + 1)
      throw checkpointError("BROWSER_CHECKPOINT_CONFLICT", "checkpoint sequence must advance by exactly one",
        { innerStage: "checkpoint-cas",
          nextStep: "re-read the checkpoint and re-decide from the stored sequence; never force a stale write over newer resume state" })
    // Identity is immutable in place: re-binding to another agent,
    // model, profile, conversation or lifetime requires a new linked
    // checkpoint (explicit switch / rebind), never a mutator rewrite.
    if (checkpoint.version !== current.version
      || checkpoint.checkpointId !== current.checkpointId
      || checkpoint.siteId !== current.siteId
      || checkpoint.createdAt !== current.createdAt
      || checkpoint.expiresAt !== current.expiresAt
      || checkpoint.profileHash !== current.profileHash
      || checkpoint.conversationKeyHash !== current.conversationKeyHash
      || checkpoint.agentHash !== current.agentHash
      || checkpoint.modelId !== current.modelId
      || checkpoint.parentCheckpointId !== current.parentCheckpointId)
      throw checkpointError("BROWSER_CHECKPOINT_CONFLICT", "checkpoint identity fields are immutable",
        { innerStage: "checkpoint-cas",
          nextStep: "create a new linked checkpoint for the new agent/model/lifetime; never rewrite identity in place" })
    if (checkpoint.phase !== current.phase
      && !CHECKPOINT_TRANSITIONS[current.phase].includes(checkpoint.phase))
      throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
        `phase transition ${current.phase} -> ${checkpoint.phase} is not allowed; an uncertain turn is reconciled, never resent`,
        { innerStage: "checkpoint-cas",
          nextStep: "reconcile the stored phase from tab evidence before any new dispatch; never move an uncertain turn back to a dispatchable phase" })
    return this.#writeAtomic(checkpoint)
  }
  // Read-modify-write one checkpoint. The mutator receives a deep
  // copy and returns the fields to change (or mutates in place);
  // sequence, updatedAt and integrity are maintained here. If a
  // concurrent writer lands first, the mutator is re-run against
  // the fresh checkpoint instead of losing either write — so the
  // mutator must be a pure function of the draft (all internal
  // mutators are field assignments) and must not itself update the
  // same checkpoint. Non-sequence conflicts (terminal, illegal
  // transition, identity rewrite) are never retried.
  //
  // Compare-and-swap form: with { expectedSequence }, the write
  // lands only on exactly the checkpoint version the caller based
  // its decision on. The retry-merge above is unsafe for stall
  // transitions: re-applying a stale patch (phase + stall record
  // decided before a concurrent writer recorded an uncertain
  // dispatch) over the fresh checkpoint erases that uncertainty
  // through a legal transition edge (dispatched-uncertain -> ready
  // / paused-challenge), and the turn can then be resent. A CAS
  // mismatch fails closed instead, on the first read and on every
  // retry draft, so the caller re-reads and re-decides from the
  // stored state (uncertainty intact) rather than overwriting it.
  async update(siteId, checkpointId, mutator, { expectedSequence = null } = {}) {
    if (expectedSequence !== null
      && (!Number.isInteger(expectedSequence) || expectedSequence < 0))
      throw invalid("expectedSequence must be a non-negative integer or null")
    const key = `${this.root}\0${siteId}\0${checkpointId}`
    if (updateContext.getStore()?.has(key))
      throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
        "checkpoint update mutator re-entered update for the same checkpoint")
    return updateContext.run(new Set([...(updateContext.getStore() ?? []), key]),
      () => this.#scoped(() =>
        this.#updateWithRetry(siteId, checkpointId, mutator, expectedSequence)))
  }
  async #updateWithRetry(siteId, checkpointId, mutator, expectedSequence = null) {
    for (let attempt = 0; ; attempt++) {
      const current = await this.load(siteId, checkpointId, { allowExpired: true })
      if (expectedSequence !== null && current.sequence !== expectedSequence) {
        const error = checkpointError("BROWSER_CHECKPOINT_CONFLICT",
          `checkpoint changed since it was read (sequence ${expectedSequence} -> ${current.sequence}, now ${current.phase}); the stale write was not applied and nothing was resent`,
          { innerStage: "checkpoint-cas",
            nextStep: "re-read the checkpoint and re-decide from the stored state; reconcile an uncertain turn from tab evidence, never resend it" })
        Object.defineProperty(error, "casConflict", { value: true, configurable: true })
        throw error
      }
      if (TERMINAL.has(current.phase))
        throw checkpointError("BROWSER_CHECKPOINT_CONFLICT", `checkpoint is ${current.phase} and terminal; it cannot be mutated`,
          { innerStage: "checkpoint-cas",
            nextStep: "start a new checkpoint for new work; a terminal checkpoint is evidence, never a reusable dispatch slot" })
      const next = JSON.parse(JSON.stringify(current))
      const patch = await mutator(next)
      if (isPlainObject(patch)) Object.assign(next, patch)
      next.sequence = current.sequence + 1
      next.updatedAt = Math.max(this.clock(), current.updatedAt)
      next.integrity = checkpointIntegrity(next)
      validateCheckpoint(next)
      try {
        return await this.save(next, { expectedSequence: current.sequence })
      } catch (error) {
        if (!error?.sequenceConflict || attempt >= 128) throw error
        // A retry re-reads after a concurrent write and a sleep;
        // do not trust directory verification from before it.
        verifyContext.getStore()?.clear()
        // Wide jitter desynchronizes contending writers so retries
        // stop colliding in lockstep.
        await sleep(1 + Math.floor(Math.random() * Math.min(128, 32 * (attempt + 1))))
      }
    }
  }
  async transition(siteId, checkpointId, phase, patch = {}, options = {}) {
    return this.update(siteId, checkpointId,
      (next) => { next.phase = phase; Object.assign(next, patch) }, options)
  }
  // Record a tool-call boundary: the host presents the exact history
  // (message hashes), the pending tool call awaiting its result, the
  // plan state and the workspace state. This is the resume point a
  // challenge, crash or host restart returns to.
  async recordBoundary(siteId, checkpointId, {
    messageKeys, expectedMessageKeys = null, answerHashes = [], answerCount = null,
    pendingToolCall = null, planItems = null, workspace = undefined,
    internalPhase = null, outcomeObserved = false
  } = {}) {
    return this.update(siteId, checkpointId, (next) => {
      // Checked on the draft inside update so a concurrent move to
      // dispatched-uncertain is re-proven on every retry, not just
      // against a stale pre-read.
      if (next.phase === "dispatched-uncertain")
        throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
          "an uncertain dispatched turn must be reconciled from tab evidence before a new boundary is recorded; it is never overwritten or resent")
      // Any other reconciliation evidence (dispatch-pending, a
      // dispatched/uncertain stall record, a paused phase) may only
      // be cleared by a caller that observed the landed outcome in
      // this process. Without that assertion — e.g. after a crash
      // and restart — recording a boundary would erase the proof
      // that a turn may have landed and allow a resend.
      if (!outcomeObserved && requiresReconciliation(next))
        throw checkpointError("BROWSER_CHECKPOINT_CONFLICT",
          "this checkpoint still requires reconciliation from tab evidence; a new boundary was not recorded over it")
      next.history = historyFrom({ messageKeys, expectedMessageKeys, answerHashes, answerCount })
      next.pendingToolCall = pendingFrom(pendingToolCall)
      if (planItems !== null) next.plan = planFrom(planItems)
      if (workspace !== undefined) next.workspace = workspaceFrom(workspace)
      next.phase = pendingToolCall ? "awaiting-tool-result" : "ready"
      next.stall = null
      // A host turn boundary clears the internal phase by default:
      // the next dispatch is a host dispatch until stamped again.
      next.internalPhase = internalPhaseFrom(internalPhase)
      next.lastErrorCode = null
    })
  }
  async remove(siteId, checkpointId) {
    return this.#scoped(() => this.#remove(siteId, checkpointId))
  }
  async #remove(siteId, checkpointId) {
    // Explicit owner/host deletion only; never called implicitly for
    // corrupt or uncertain checkpoints. Directories are verified
    // first so a planted symlink cannot redirect the delete, and
    // the delete is serialized with saves so a concurrent writer
    // cannot resurrect the checkpoint after it.
    const path = this.pathFor(siteId, checkpointId)
    try { await this.#verifyDirectories(siteId) }
    catch (error) { if (error?.code === "ENOENT") return; throw error }
    return this.#withCheckpointLock(siteId, checkpointId, async () => {
      // Re-verify inside the lock (the lock wait invalidated the
      // pre-lock verification) so a directory swapped while waiting
      // cannot redirect the delete.
      await this.#verifyDirectories(siteId)
      await rm(path, { force: true })
    })
  }
  async list(siteId) {
    return this.#scoped(() => this.#list(siteId))
  }
  async #list(siteId) {
    const directory = this.directory(siteId)
    try { await this.#verifyDirectories(siteId) }
    catch (error) { if (error?.code === "ENOENT") return []; throw error }
    let names
    try { names = await readdir(directory) }
    catch (error) { if (error?.code === "ENOENT") return []; throw error }
    // Bounded listing: a planted flood of files must not turn every
    // list/create/prune into unbounded reads. Fail closed instead.
    if (names.filter((name) => name.endsWith(".json")).length > 1024)
      throw checkpointError("BROWSER_CHECKPOINT_CAPACITY",
        "too many checkpoint files are stored for this site; nothing was read or deleted")
    const entries = []
    for (const name of names.sort()) {
      if (!name.endsWith(".json")) continue
      const checkpointId = name.slice(0, -".json".length)
      if (!CHECKPOINT_ID.test(checkpointId)) {
        entries.push({ checkpointId: null, corrupt: true, phase: null })
        continue
      }
      try {
        const checkpoint = await this.load(siteId, checkpointId, { allowExpired: true })
        entries.push({
          checkpointId, corrupt: false, phase: checkpoint.phase, modelId: checkpoint.modelId,
          sequence: checkpoint.sequence, updatedAt: checkpoint.updatedAt,
          expiresAt: checkpoint.expiresAt, expired: this.clock() >= checkpoint.expiresAt,
          parentCheckpointId: checkpoint.parentCheckpointId,
          profileHash: checkpoint.profileHash,
          hasPendingToolCall: !!checkpoint.pendingToolCall,
          internalKind: checkpoint.internalPhase?.kind ?? null,
          internalResumeEvidence: isInternalResumeEvidence(checkpoint),
          requiresReconciliation: requiresReconciliation(checkpoint),
          evictable: isEvictable(checkpoint)
        })
      } catch (error) {
        // Deleted between readdir and load: simply absent.
        if (error?.checkpointCode === "BROWSER_CHECKPOINT_NOT_FOUND") continue
        // Corrupt or unsafe (symlink/non-regular) files are evidence:
        // reported corrupt, never followed, never deleted here.
        if (error?.checkpointCode === "BROWSER_CHECKPOINT_CORRUPT"
          || error?.checkpointCode === "BROWSER_CHECKPOINT_UNSAFE_DIRECTORY")
          entries.push({ checkpointId, corrupt: true, phase: null })
        else throw error
      }
    }
    return entries
  }
  // Prune only expired checkpoints. Corrupt files, checkpoints
  // whose turn still requires reconciliation, and internal-resume
  // evidence (H66-1: a completed chunk-part or ready repair stamp)
  // are evidence and are never deleted by housekeeping, even after
  // expiry (expiry refuses resume; it does not erase the proof a
  // turn may have landed — explicit deletion only). Terminal/
  // clean-ready eviction happens only under capacity pressure in
  // create.
  async prune(siteId) {
    return this.#scoped(() => this.#prune(siteId))
  }
  async #prune(siteId) {
    let removed = 0
    for (const entry of await this.list(siteId)) {
      if (entry.corrupt || !entry.expired || entry.requiresReconciliation
        || entry.internalResumeEvidence) continue
      // Re-prove under the per-checkpoint lock, like eviction: a
      // checkpoint that moved since listing (e.g. an expired ready
      // checkpoint a writer just took to dispatched-uncertain) is
      // reconciliation evidence now and must not be deleted on the
      // stale snapshot.
      const deleted = await this.#withCheckpointLock(siteId,
        entry.checkpointId, async () => {
          let current
          try { current = await this.load(siteId, entry.checkpointId, { allowExpired: true }) }
          catch (error) {
            if (error?.checkpointCode === "BROWSER_CHECKPOINT_NOT_FOUND") return false
            if (error?.checkpointCode === "BROWSER_CHECKPOINT_CORRUPT"
              || error?.checkpointCode === "BROWSER_CHECKPOINT_UNSAFE_DIRECTORY") return false
            throw error
          }
          if (current.sequence !== entry.sequence
            || this.clock() < current.expiresAt
            || requiresReconciliation(current)
            || isInternalResumeEvidence(current)) return false
          await rm(this.pathFor(siteId, entry.checkpointId), { force: true })
          return true
        })
      if (deleted) removed++
    }
    return removed
  }
}

// Prove that a host re-presenting work after a stall/restart holds
// exactly the checkpointed conversation before anything is
// dispatched. Returns mismatches as precise codes instead of
// throwing, so the caller can offer wait / re-login / explicit
// switch choices with full information.
export function verifyResume(checkpoint, {
  siteId, profileId, modelId, messageKeys = [],
  tailRole = null, tailToolCallId = null, allowProfileRebind = false,
  now = Date.now()
} = {}) {
  validateCheckpoint(checkpoint)
  const mismatches = []
  // Expiry refuses resume exactly like a corrupt/mismatched record:
  // an expired checkpoint is evidence, never a dispatchable resume.
  // A non-finite clock proves nothing about expiry, so it fails
  // closed the same way.
  if (!Number.isFinite(now) || now >= checkpoint.expiresAt)
    mismatches.push("BROWSER_CHECKPOINT_EXPIRED")
  if (siteId !== checkpoint.siteId) mismatches.push("BROWSER_CHECKPOINT_SITE_MISMATCH")
  const profileMatches = typeof profileId === "string" && profileId
    && profileHashOf(checkpoint.siteId, profileId) === checkpoint.profileHash
  if (!profileMatches && !allowProfileRebind) mismatches.push("BROWSER_CHECKPOINT_PROFILE_MISMATCH")
  if (modelId !== checkpoint.modelId) mismatches.push("BROWSER_CHECKPOINT_MODEL_MISMATCH")

  const keys = Array.isArray(messageKeys) ? messageKeys : []
  const stored = checkpoint.history
  // Hashing the presented keys validates every one of them (a
  // malformed tail key fails coded, never verifies). The prefix
  // proof uses the full historyHash, not the stored messageHashes
  // tail: past MAX_MESSAGE_HASHES messages the tail no longer
  // covers the whole history, but historyHash still does, so the
  // one-new-turn resume verifies exactly at any length.
  const presentedHash = historyHashOf(keys)
  let historyState = "mismatch"
  if (keys.length === stored.messageCount && presentedHash === stored.historyHash)
    historyState = "exact"
  else if (stored.expectedHash && presentedHash === stored.expectedHash)
    historyState = "expected"
  else if (keys.length === stored.messageCount + 1
    && historyHashOf(keys.slice(0, -1)) === stored.historyHash) {
    // Exactly one new turn on top of the checkpointed history.
    if (checkpoint.pendingToolCall) {
      historyState = tailRole === "tool" && typeof tailToolCallId === "string"
        && digest(tailToolCallId) === checkpoint.pendingToolCall.idHash
        ? "tool-result" : "mismatch"
    } else historyState = tailRole === "user" ? "next-user-turn" : "mismatch"
  }
  if (historyState === "mismatch") mismatches.push("BROWSER_CHECKPOINT_HISTORY_MISMATCH")
  if (TERMINAL.has(checkpoint.phase)) mismatches.push("BROWSER_CHECKPOINT_TERMINAL")

  return {
    ok: mismatches.length === 0,
    mismatches,
    historyState,
    phase: checkpoint.phase,
    // Same profile: the isolated browser session (and possibly the
    // exact tab) can continue. Rebound profile (guided re-login into
    // a fresh profile): the website tab is gone, so the host must
    // reseed a new conversation from its own history; the checkpoint
    // proves that history is the right one. Never pretend otherwise.
    resumeMode: profileMatches ? "same-profile" : "reseed-from-host-history",
    // Durable internal phase (null for old checkpoints and host
    // boundaries): lets the caller distinguish a landed repair
    // answer from a host final after a restart.
    internalPhase: checkpoint.internalPhase
      ? { ...checkpoint.internalPhase } : null,
    // Exact history alone never proves a resend safe while the
    // previous dispatch outcome is unrecorded (see
    // requiresReconciliation above).
    requiresReconciliation: requiresReconciliation(checkpoint),
    // Internal-resume evidence (H66-1) blocks an exact resend even
    // when the outcome is recorded (completed) or the stamp is
    // ready: the internal state machine cannot resume after restart.
    internalResumeEvidence: isInternalResumeEvidence(checkpoint)
  }
}
