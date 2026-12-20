import { chmod, lstat, mkdir, open, rename, unlink } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { profileRoot } from "./profiles.mjs"
import { validFingerprint } from "./hardening.mjs"
import { sanitizedStateCounts } from "./diagnostics.mjs"
import { localFileTrustIssues, trustIssueRefuses } from "./local-text.mjs"
import { buildInfo } from "../core/version.mjs"

// MaxRouter bug monitor: the OMNIX-style flight recorder for the
// browser bridge. One bounded JSONL file records connect, discovery,
// chat, tool-loop and Arena-section outcomes with enough structure to
// locate the failing stage, plus a derived summary JSON for doctor /
// export. It is an allowlist serializer, never a redactor over free
// text: prompt/reply content, credentials, cookies, tokens, profile
// IDs, conversation IDs, URLs and error messages have no field to
// land in. Model identity is the canonical scoped ID (or a short hash
// of a safe label), page state is the structural fingerprint/counts
// only, and retry safety is explicit so an uncertain submitted turn
// is never described as resendable.
export const BUG_MONITOR_SCHEMA_VERSION = 1
export const BUG_MONITOR_MAX_ENTRIES = 300
export const BUG_MONITOR_MAX_BYTES = 262_144
const MAX_LINE_BYTES = 8_192
const SITES = new Set(["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "unknown"])
const OPERATIONS = new Set(["connect", "discovery", "chat", "tool-loop", "arena-section", "runtime", "doctor", "test"])
const OUTCOMES = new Set(["started", "succeeded", "failed", "blocked", "cancelled", "uncertain"])
const HOST_KINDS = new Set(["magpie", "opencode", "deepseek-harness", "cli", "test", "unknown"])
const SECTIONS = new Set(["text", "code", "side-by-side", "search", "auto", "agent", "maxrouter-label", "image", "video"])
const RETRY_SAFETY = new Set(["safe", "manual", "unsafe", "unknown", "not-applicable"])
const PAGE_COUNT_KEYS = ["composer", "send", "newChat", "modelTrigger", "assistant", "turn", "busy", "done", "error", "responseHeading", "messageActions"]
const COUNT_KEYS = ["models", "tools", "dispatchCount", "repairCount", "answerCount", "messageCount", "attempts", "ans", "busyCount", "err", "expected", "heading", "actions", "ansTextLen", "chatRequests", "chatPosts", "chatRefusals", "chatFailed", "sends", "guardRepairs", "markerRepairs", "ackRepairs", "answersBefore", "answersObserved", "expectedAnswers"]
const STAGE = /^[a-z][a-z0-9-]{0,63}$/
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/
const VERSION = /^\d+\.\d+$/
const RUNTIME_VERSION = /^\d+(?:\.\d+){0,3}(?:[-+][A-Za-z0-9.-]{1,24})?$/
const MODEL_ID = /^(?:ui2|ui3)-[a-z0-9][a-z0-9-]{0,180}$|^ui-[0-9a-f]{16,64}$/
const SECRETISH = /(?:bearer|cookie|token|password|passwd|secret|api[-_ ]?key|authorization|credential|session|prompt|reply|https?:|www\.|@|\bsk-[A-Za-z0-9]|\bghp_[A-Za-z0-9]|\bAKIA[A-Z0-9]|\bxox[baprs]-|\beyJ[A-Za-z0-9_-]{8,})/i
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const boundedInt = (value, max) => Number.isFinite(value)
  ? Math.min(max, Math.max(0, Math.round(value))) : null

function safeToken(value, max = 64) {
  if (typeof value !== "string") return null
  const trimmed = value.trim().replace(/\s+/g, " ")
  if (!trimmed || trimmed.length > max || SECRETISH.test(trimmed)) return null
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._+\-/()]*$/u.test(trimmed)) return null
  // Long opaque strings are identifiers/secrets, not labels.
  if (/^[A-Za-z0-9_-]{40,}$/.test(trimmed)) return null
  return trimmed
}
function enumValue(value, allowed, fallback = null) {
  return typeof value === "string" && allowed.has(value) ? value : fallback
}
function timestampOf(value) {
  const time = typeof value === "string" ? Date.parse(value) : NaN
  return Number.isNaN(time) ? new Date().toISOString() : new Date(time).toISOString()
}
function versionOf(value) {
  if (typeof value === "string" && VERSION.test(value)) return value
  const current = buildInfo().version
  return VERSION.test(current) ? current : "0.3"
}
function hostOf(value) {
  const source = plain(value) ? value : {}
  const info = buildInfo()
  const envKind = process.env.MAXROUTER_HOST_KIND
  return {
    kind: enumValue(source.kind, HOST_KINDS, enumValue(envKind, HOST_KINDS, "unknown")),
    runtime: ["node", "bun"].includes(source.runtime) ? source.runtime : info.runtime,
    runtimeVersion: typeof source.runtimeVersion === "string" && RUNTIME_VERSION.test(source.runtimeVersion)
      ? source.runtimeVersion : (RUNTIME_VERSION.test(info.runtimeVersion) ? info.runtimeVersion : null),
    platform: ["linux", "darwin", "win32", "freebsd", "openbsd", "aix", "sunos", "android"].includes(source.platform)
      ? source.platform : process.platform,
    arch: ["x64", "arm64", "arm", "ia32", "ppc64", "s390x", "riscv64", "loong64"].includes(source.arch)
      ? source.arch : process.arch
  }
}
function modelOf(value) {
  const source = plain(value) ? value : {}
  const id = typeof source.id === "string" && MODEL_ID.test(source.id) && !SECRETISH.test(source.id)
    ? source.id : null
  const label = safeBugModelLabel(source.label)
  const identityText = id || label
  return {
    id,
    key: identityText
      ? createHash("sha256").update(identityText).digest("hex").slice(0, 16) : null,
    label,
    auth: ["guest", "signed-in", "unknown"].includes(source.auth) ? source.auth : null,
    mode: safeToken(source.mode, 32),
    modality: safeToken(source.modality, 32),
    provider: safeToken(source.provider, 64),
    section: enumValue(source.section, SECTIONS)
  }
}
export function classifyBugError(error) {
  if (!error) return null
  const source = plain(error) || error instanceof Error ? error : {}
  const codeAllowed = (value) => typeof value === "string" && CODE.test(value)
    && /^(?:BROWSER|ARENA|INVALID|MODEL|COOKIE|ONE|MAXROUTER|MULTIVERSE)_/.test(value)
  let code = codeAllowed(source.code) ? source.code : null
  if (!code && typeof source.message === "string") {
    const head = source.message.split(":", 1)[0].trim()
    if (codeAllowed(head)) code = head
  }
  const name = typeof source.name === "string" && ERROR_NAME.test(source.name)
    ? source.name : "Error"
  if (!code && (name === "AbortError" || name === "TimeoutError")) code = "BROWSER_CANCELLED"
  code ??= "BROWSER_OPERATION_FAILED"
  let errorClass = "runtime"
  if (source.guestQuotaGate === true || source.class === "quota-login") return { class: "quota-login", code, name, retrySafety: "manual" }
  let retrySafety = "unknown"
  if (code === "BROWSER_TURN_UNCERTAIN" || code === "BROWSER_AMBIGUOUS_RESPONSE") {
    errorClass = "uncertain"; retrySafety = "unsafe"
  } else if (["BROWSER_CAPTCHA_REQUIRED", "BROWSER_LOGIN_REQUIRED", "BROWSER_SESSION_EXPIRED"].includes(code)
    || source.challengeWaiting === true) {
    errorClass = "human-required"; retrySafety = "manual"
  } else if (code === "BROWSER_RATE_LIMITED" || code === "ARENA_RATE_LIMITED") {
    errorClass = "rate-limit"; retrySafety = "manual"
  } else if (code === "BROWSER_ACCESS_DENIED") {
    errorClass = "access-denied"; retrySafety = "manual"
  } else if (code === "BROWSER_LAYOUT_CHANGED" || code.includes("MAPPING") || code.includes("CATALOGUE")) {
    errorClass = code === "BROWSER_LAYOUT_CHANGED" ? "layout" : "discovery"; retrySafety = "manual"
  } else if (code.includes("TOOL")) {
    errorClass = "tool"; retrySafety = "unknown"
  } else if (code.includes("ARENA") || code.includes("SECTION")) {
    errorClass = "arena-section"; retrySafety = "manual"
  } else if (code === "BROWSER_CANCELLED") {
    errorClass = "cancelled"; retrySafety = "unknown"
  } else if (code.includes("TIMEOUT") || code.includes("BUSY") || code.includes("CAPACITY")) {
    errorClass = "transient"; retrySafety = "unknown"
  } else if (code.startsWith("INVALID_") || code.includes("UNSUPPORTED")) {
    errorClass = "invalid-request"; retrySafety = "manual"
  }
  return { class: errorClass, code, name, retrySafety }
}
function pageOf(value, error) {
  const snapshot = plain(error?.snifferSnapshot) ? error.snifferSnapshot : {}
  const source = plain(value) ? value : {}
  const countsSource = plain(source.counts) ? source.counts : snapshot.counts
  const counts = {}
  if (plain(countsSource)) for (const key of PAGE_COUNT_KEYS) {
    const count = boundedInt(countsSource[key], 100_000)
    if (count !== null && Number.isInteger(countsSource[key])) counts[key] = count
  }
  const viewportSource = plain(source.viewport) ? source.viewport : snapshot.viewport
  const viewport = plain(viewportSource)
    && Number.isInteger(viewportSource.width) && Number.isInteger(viewportSource.height)
    && viewportSource.width >= 0 && viewportSource.height >= 0
    && viewportSource.width <= 100_000 && viewportSource.height <= 100_000
    ? { width: viewportSource.width, height: viewportSource.height } : null
  const fingerprint = validFingerprint(source.fingerprint) ? source.fingerprint
    : validFingerprint(snapshot.fingerprint) ? snapshot.fingerprint : null
  return {
    fingerprint,
    challenge: typeof source.challenge === "boolean" ? source.challenge
      : typeof snapshot.challenge === "boolean" ? snapshot.challenge
        : error?.challengeWaiting === true ? true : null,
    viewport,
    counts,
    state: sanitizedStateCounts(source.state ?? error?.snifferState)
  }
}
function countsOf(value) {
  const source = plain(value) ? value : {}
  const counts = {}
  for (const key of COUNT_KEYS) {
    if (!Number.isInteger(source[key])) continue
    const count = boundedInt(source[key], 100_000)
    if (count !== null) counts[key] = count
  }
  return counts
}

// Integrated detail (Duck timeline / Gemma quota+tool-loop / Arena
// stages): still one canonical file, still allowlist-only. Every
// field is a closed enum, bounded int, bool, validated fingerprint/
// hash, or a short secret-rejecting label; free text has no field.
export const TURN_EVENT_STEPS = Object.freeze([
  "model-selected", "send-stage-start", "turn-prepare", "composer-filled",
  "send-resolved", "dispatch", "dispatch-evidence", "dispatch-uncertain",
  "busy-seen", "busy-detached", "answer-landed", "wait-heartbeat",
  "challenge-seen", "challenge-cleared", "completion", "stall-timeout",
  "turn-error", "turn-outcome"
])
export const BUG_STEPS = Object.freeze([
  "connect-open", "connect-navigation", "connect-confirm", "google-path",
  "cookie-paste", "cookie-import", "inspector-open", "inspector-view",
  "inspector-capture", "inspector-summary", "chat-routing",
  "section-switch", "model-discovery", "chat-dispatch", "unknown"
])
export const BUG_SECTIONS = Object.freeze([...SECTIONS])
export const BUG_OUTCOMES = Object.freeze([
  "blocked", "fail-closed", "not-reached", "observed", "stopped",
  "cancelled", "timeout", "succeeded", "failed"
])
const DETAIL_OUTCOMES = new Set([...BUG_OUTCOMES,
  "ok", "error", "uncertain", "dispatched", "busy", "landed", "complete",
  "refused", "challenge", "site-refused", "login-required",
  "repair-dispatched", "completed", "unknown"])
const STALL_SHAPES = new Set(["busy-no-answer", "ended-no-answer",
  "no-generation-no-answer", "answer-landed-busy", "answer-landed-unstable"])
// Turn diagnosis (Duck live stall 2026-12-20): DOM counts alone could
// not separate a site HTTP refusal of the chat POST from a 200 stream
// that never yields a token or from no chat request at all. Closed
// enum + status/counts only; no URL, query, header or body field.
const DIAGNOSES = new Set(["site-http-refusal", "stream-no-token",
  "chat-request-failed", "no-chat-request", "heading-only",
  "answer-partial", "unknown"])
const TURN_MODES = new Set(["fast", "reasoning", "thinking", "other"])
const TOOL_STAGES = new Set(["host", "tool-result", "final-confirmation",
  "guard-repair", "marker-repair", "ack-repair", "chunk-part", "chunk-final",
  "chunk-completion", "probe", "unknown"])
const AUTH_PATHS = new Set(["browser", "google", "cookies", "cookie-paste", "inspector"])
const WINDOW_STATES = new Set(["not-opened", "open-preserved", "closed", "unknown"])
const PROFILE_STATES = new Set(["not-created", "preserved", "removed", "unknown"])
const SEVERITIES = new Set(["info", "warning", "error"])
const BUTTON_TOKEN = /^[\p{L}\p{N}][\p{L}\p{N} ._+/-]{0,39}$/u
const boolOrNull = (value) => typeof value === "boolean" ? value : null
const intOrNull = (value, max) => Number.isInteger(value) && value >= 0 && value <= max ? value : null
export function safeBugModelLabel(value) {
  const label = safeToken(value, 64)
  if (!label) return null
  if (/(?<![\p{L}\p{N}_-])\+?\d(?:[ ().-]*\d){6,}(?![\p{L}\p{N}_-])/u.test(label)) return null
  for (const part of label.split(/[\s/]+/)) {
    const core = part.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9._-]+$/, "")
    if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(core)) return null
    const hex = core.replaceAll("-", "")
    if (hex.length >= 24 && /^[0-9a-fA-F]+$/.test(hex)) return null
    if (core.length >= 20 && /^[A-Za-z0-9_]+$/.test(core)
      && /[A-Za-z]/.test(core) && /[0-9]/.test(core)) return null
  }
  return label
}
export function classifyBugCode(code) {
  if (typeof code !== "string" || !CODE.test(code))
    return { errorClass: code == null ? "none" : "unknown", httpStatus: null }
  if (/(ACCESS_DENIED|HTTP_403)/.test(code)) return { errorClass: "access-denied", httpStatus: 403 }
  if (/(RATE_LIMITED|HTTP_429)/.test(code)) return { errorClass: "rate-limited", httpStatus: 429 }
  if (/(LOGIN_REQUIRED|HTTP_401|ARENA_ORIGIN_REQUIRED|SESSION_EXPIRED)/.test(code))
    return { errorClass: "login-required", httpStatus: /(HTTP_401|^BROWSER_LOGIN_REQUIRED$)/.test(code) ? 401 : null }
  if (/(CAPTCHA|CHALLENGE)/.test(code)) return { errorClass: "challenge", httpStatus: null }
  if (/MAPPING_REQUIRED/.test(code)) return { errorClass: "mapping-required", httpStatus: null }
  if (/GOOGLE_NOT_AVAILABLE/.test(code)) return { errorClass: "google-not-available", httpStatus: null }
  if (/^COOKIE_/.test(code)) return { errorClass: "cookie-import", httpStatus: null }
  if (/IDENTITY/.test(code)) return { errorClass: "identity", httpStatus: null }
  if (/(SECTION|ROUTER|SWITCH|ROUTING)/.test(code)) return { errorClass: "section", httpStatus: null }
  if (/NAVIGATION|SITE_UNAVAILABLE|HTTP_4XX|HTTP_5XX/.test(code)) return { errorClass: "navigation", httpStatus: null }
  if (/LAYOUT/.test(code)) return { errorClass: "layout", httpStatus: null }
  if (/(CATALOGUE|MODEL_)/.test(code)) return { errorClass: "catalogue", httpStatus: null }
  if (/CANCELLED/.test(code)) return { errorClass: "cancelled", httpStatus: null }
  if (/TIMEOUT/.test(code)) return { errorClass: "timeout", httpStatus: null }
  if (/(LAUNCH|PROFILE)/.test(code)) return { errorClass: "launch", httpStatus: null }
  return { errorClass: "unknown", httpStatus: null }
}
function detailOf(value, error) {
  const source = plain(value) ? value : {}
  const loop = plain(source.toolLoop) ? source.toolLoop : {}
  const observedSource = plain(source.observed) ? source.observed : null
  const observed = observedSource ? {
    composer: boolOrNull(observedSource.composer), send: boolOrNull(observedSource.send),
    newChat: boolOrNull(observedSource.newChat), picker: boolOrNull(observedSource.picker)
  } : null
  const buttons = []
  if (Array.isArray(source.buttons)) for (const label of source.buttons) {
    if (typeof label !== "string") continue
    const token = label.trim().replace(/\s+/g, " ")
    if (BUTTON_TOKEN.test(token) && !SECRETISH.test(token) && !buttons.includes(token)) buttons.push(token)
    if (buttons.length >= 12) break
  }
  const turnKey = typeof source.turnKey === "string" && /^[0-9a-f]{16}$/.test(source.turnKey)
    ? source.turnKey
    : typeof source.turn === "string" && /^[0-9a-f-]{36}$/.test(source.turn)
      ? createHash("sha256").update(source.turn).digest("hex").slice(0, 16) : null
  const code = typeof source.code === "string" && CODE.test(source.code) ? source.code : null
  const classified = classifyBugCode(code)
  const full = {
    seq: intOrNull(source.seq, 100_000),
    turnKey,
    stepOutcome: DETAIL_OUTCOMES.has(source.stepOutcome) ? source.stepOutcome
      : DETAIL_OUTCOMES.has(source.outcome) ? source.outcome : null,
    stallShape: STALL_SHAPES.has(source.stallShape) ? source.stallShape : null,
    diagnosis: DIAGNOSES.has(source.diagnosis) ? source.diagnosis : null,
    mode: TURN_MODES.has(source.mode) ? source.mode : null,
    busy: boolOrNull(source.busy),
    sawBusy: boolOrNull(source.sawBusy),
    composerCleared: boolOrNull(source.composerCleared),
    timeoutMs: intOrNull(source.timeoutMs, 86_400_000),
    buttons,
    guestQuotaGate: boolOrNull(source.guestQuotaGate ?? error?.guestQuotaGate),
    toolLoop: {
      stage: TOOL_STAGES.has(loop.stage) ? loop.stage : null,
      outcome: DETAIL_OUTCOMES.has(loop.outcome) ? loop.outcome : null
    },
    authPath: AUTH_PATHS.has(source.authPath) ? source.authPath : null,
    googleReached: boolOrNull(source.googleReached),
    windowState: WINDOW_STATES.has(source.windowState) ? source.windowState : null,
    profileState: PROFILE_STATES.has(source.profileState) ? source.profileState : null,
    severity: SEVERITIES.has(source.severity) ? source.severity : null,
    httpStatus: classified.httpStatus
      ?? (Number.isInteger(source.httpStatus) && source.httpStatus >= 100 && source.httpStatus <= 599
        ? source.httpStatus : null),
    detailRule: typeof source.detailRule === "string" && STAGE.test(source.detailRule)
      && !SECRETISH.test(source.detailRule) ? source.detailRule : null,
    observed: observed && Object.values(observed).some((entry) => entry !== null) ? observed : null,
    breadcrumbs: Array.isArray(source.breadcrumbs)
      ? source.breadcrumbs.filter((entry) => BUG_STEPS.includes(entry)).slice(-5) : [],
    dedupe: source.dedupe === true,
    repeatCount: intOrNull(source.repeatCount, 100_000) || 1,
    fingerprint: validFingerprint(source.fingerprint) ? source.fingerprint : null
  }
  const detail = {}
  for (const [key, value] of Object.entries(full)) {
    if (value === null || (key === "dedupe" && value === false)) continue
    if (key === "repeatCount" && value === 1) continue
    if (Array.isArray(value) && value.length === 0) continue
    if (key === "toolLoop" && !value.stage && !value.outcome) continue
    detail[key] = value
  }
  return detail
}

export function sanitizeBugEvent(input = {}) {
  const source = plain(input) ? input : {}
  const error = source.error ? classifyBugError(source.error) : null
  const stageCandidate = source.stage ?? source.error?.browserStage
    ?? source.error?.innerStage ?? source.error?.snifferSnapshot?.stage
  const retrySource = plain(source.retry) ? source.retry : {}
  const dispatched = typeof retrySource.dispatched === "boolean" ? retrySource.dispatched
    : typeof source.error?.dispatchAttempted === "boolean" ? source.error.dispatchAttempted : null
  let safety = enumValue(retrySource.safety, RETRY_SAFETY)
  if (!safety) safety = error ? error.retrySafety : "not-applicable"
  if (dispatched === true && safety === "safe") safety = "unsafe"
  if (error?.code === "BROWSER_TURN_UNCERTAIN") safety = "unsafe"
  return {
    schemaVersion: BUG_MONITOR_SCHEMA_VERSION,
    timestamp: timestampOf(source.timestamp),
    version: versionOf(source.version),
    site: enumValue(source.site, SITES, "unknown"),
    operation: enumValue(source.operation, OPERATIONS, "runtime"),
    stage: typeof stageCandidate === "string" && STAGE.test(stageCandidate)
      && (!SECRETISH.test(stageCandidate)
        || BUG_STEPS.includes(stageCandidate) || TURN_EVENT_STEPS.includes(stageCandidate)
        || stageCandidate.startsWith("connect-")) ? stageCandidate : "unknown",
    outcome: enumValue(source.outcome, OUTCOMES, error ? "failed" : "succeeded"),
    durationMs: boundedInt(source.durationMs, 7 * 24 * 3600_000) ?? 0,
    host: hostOf(source.host),
    model: modelOf(source.model),
    error: error ? { class: error.class, code: error.code, name: error.name } : null,
    page: pageOf(source.page, source.error),
    retry: {
      safety,
      dispatched,
      // Hard invariant: MaxRouter never auto-resends a website turn.
      automaticRetry: false,
      attempt: Number.isInteger(retrySource.attempt)
        ? boundedInt(retrySource.attempt, 100) : null
    },
    counts: countsOf(source.counts),
    detail: detailOf(source.detail, source.error)
  }
}

export function bugMonitorPaths({ root = profileRoot() } = {}) {
  const dir = join(root, "diagnostics")
  return {
    events: join(dir, "maxrouter-bugs.jsonl"),
    summary: join(dir, "maxrouter-bugs-summary.json")
  }
}
const unsafe = () => new Error("BROWSER_BUG_MONITOR_UNSAFE: bug monitor directory or file is a symlink, not owned by this user, or world-writable; it was not read or written")
async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()
    || localFileTrustIssues({ dir: stat }).some(trustIssueRefuses)) throw unsafe()
  if (process.platform !== "win32" && (stat.mode & 0o7777) !== 0o700) {
    try { await chmod(path, 0o700) } catch { throw unsafe() }
    const tightened = await lstat(path)
    if (!tightened.isDirectory() || tightened.isSymbolicLink()
      || (tightened.mode & 0o7777) !== 0o700) throw unsafe()
  }
}
async function checkedFile(path, { required = false } = {}) {
  let stat
  try { stat = await lstat(path) }
  catch (error) {
    if (error?.code === "ENOENT" && !required) return null
    throw unsafe()
  }
  if (!stat.isFile() || stat.isSymbolicLink()
    || localFileTrustIssues({ file: stat }).some(trustIssueRefuses)) throw unsafe()
  return stat
}
async function atomicWrite(path, text) {
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try {
      await handle.writeFile(text)
    } finally { await handle.close() }
    await rename(temporary, path)
  } catch (error) {
    try { await unlink(temporary) } catch { /* already gone */ }
    throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE") ? error : unsafe()
  }
}
const queues = new Map()
function serialized(path, operation) {
  const previous = queues.get(path) || Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  queues.set(path, current)
  current.then(() => { if (queues.get(path) === current) queues.delete(path) },
    () => { if (queues.get(path) === current) queues.delete(path) })
  return current
}
async function withFileLock(dir, operation) {
  const lockPath = join(dir, ".maxrouter-bugs.lock")
  const token = randomUUID()
  const deadline = Date.now() + 5_000
  for (;;) {
    try {
      const handle = await open(lockPath, "wx", 0o600)
      try { await handle.writeFile(`${token}\n${Date.now()}\n`) }
      finally { await handle.close() }
      break
    } catch (error) {
      if (error?.code !== "EEXIST") throw unsafe()
      let stale = false
      try {
        const stat = await lstat(lockPath)
        if (stat.isSymbolicLink() || !stat.isFile()) throw unsafe()
        stale = Date.now() - stat.mtimeMs > 30_000
      } catch (lockError) {
        if (lockError?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE")) throw lockError
      }
      if (stale) {
        try { await unlink(lockPath); continue } catch { /* raced */ }
      }
      if (Date.now() >= deadline) throw unsafe()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  try { return await operation() }
  finally {
    try {
      const current = await readBoundedNoFollow(lockPath, 256)
      if (current.startsWith(token)) await unlink(lockPath)
    } catch { /* lock already gone/replaced */ }
  }
}
async function readBoundedNoFollow(path, maxBytes) {
  const handle = await open(path,
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0)).catch(() => { throw unsafe() })
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes
      || localFileTrustIssues({ file: stat }).some(trustIssueRefuses)) throw unsafe()
    const buffer = Buffer.alloc(maxBytes + 1)
    let bytes = 0
    while (bytes < buffer.length) {
      const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes)
      if (!bytesRead) break
      bytes += bytesRead
    }
    if (bytes > maxBytes) throw unsafe()
    return buffer.toString("utf8", 0, bytes)
  } finally { await handle.close().catch(() => {}) }
}
async function readEvents(paths) {
  const stat = await checkedFile(paths.events)
  if (!stat || stat.size > BUG_MONITOR_MAX_BYTES) return []
  const text = await readBoundedNoFollow(paths.events, BUG_MONITOR_MAX_BYTES)
  const events = []
  for (const line of text.split("\n")) {
    if (!line || Buffer.byteLength(line) > MAX_LINE_BYTES) continue
    let parsed
    try { parsed = JSON.parse(line) } catch { continue }
    if (!plain(parsed)) continue
    const sanitized = sanitizeBugEvent(parsed)
    // Retain only lines already in exact sanitized form. A planted,
    // legacy or hand-edited line is dropped, never carried into a
    // support export.
    if (JSON.stringify(sanitized) === line) events.push(sanitized)
  }
  return events.slice(-BUG_MONITOR_MAX_ENTRIES)
}
function tally(events, pick) {
  const counts = {}
  for (const event of events) {
    const key = pick(event)
    if (typeof key === "string" && key) counts[key] = (counts[key] || 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}
function summaryOf(events, paths) {
  // Summary JSON is a support file: it names the files relative to
  // the profile root, never an absolute home path (username). The
  // local CLI/doctor export surface prints the absolute path.
  const displayPaths = { events: "diagnostics/maxrouter-bugs.jsonl",
    summary: "diagnostics/maxrouter-bugs-summary.json" }
  const failures = events.filter((event) => event.outcome !== "succeeded" && event.outcome !== "started")
  return {
    schemaVersion: BUG_MONITOR_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    version: versionOf(),
    paths: displayPaths,
    totals: {
      events: events.length,
      failures: failures.length,
      successes: events.filter((event) => event.outcome === "succeeded").length
    },
    firstAt: events[0]?.timestamp ?? null,
    lastAt: events.at(-1)?.timestamp ?? null,
    bySite: tally(events, (event) => event.site),
    byOperation: tally(events, (event) => event.operation),
    byOutcome: tally(events, (event) => event.outcome),
    byStage: tally(events, (event) => event.stage),
    byErrorCode: tally(events, (event) => event.error?.code),
    byErrorClass: tally(events, (event) => event.error?.class),
    bySection: tally(events, (event) => event.model?.section),
    byToolLoopStage: tally(events, (event) => event.detail?.toolLoop?.stage),
    latest: events.slice(-10),
    latestFailures: failures.slice(-10),
    privacy: "Allowlisted structure only: no prompt/reply content, credentials, cookies, tokens, profile/conversation IDs, URLs or error messages."
  }
}
export async function bugMonitorSummary({ root } = {}) {
  const paths = bugMonitorPaths(root ? { root } : {})
  // Read-only: doctor must not create profile/diagnostic directories.
  // An absent directory is an empty monitor; an unsafe one is named
  // by the caller through the thrown code, never silently trusted.
  try {
    const dirStat = await lstat(dirname(paths.events))
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()
      || localFileTrustIssues({ dir: dirStat }).some(trustIssueRefuses)) throw unsafe()
  } catch (error) {
    if (error?.code === "ENOENT") return summaryOf([], paths)
    throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE") ? error : unsafe()
  }
  return summaryOf(await readEvents(paths), paths)
}
export async function appendBugEvent(input, { root, maxEntries = BUG_MONITOR_MAX_ENTRIES } = {}) {
  const paths = bugMonitorPaths(root ? { root } : {})
  const limit = Number.isInteger(maxEntries)
    ? Math.min(BUG_MONITOR_MAX_ENTRIES, Math.max(1, maxEntries))
    : BUG_MONITOR_MAX_ENTRIES
  const event = sanitizeBugEvent(input)
  const line = JSON.stringify(event)
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw unsafe()
  return serialized(paths.events, async () => {
    await privateDir(dirname(dirname(paths.events)))
    await privateDir(dirname(paths.events))
    return withFileLock(dirname(paths.events), async () => {
      await checkedFile(paths.events)
      await checkedFile(paths.summary)
      let prior = await readEvents(paths)
      let stored = event
      if (event.detail.dedupe && event.detail.fingerprint
        && prior.at(-1)?.detail?.fingerprint === event.detail.fingerprint
        && prior.at(-1)?.site === event.site) {
        stored = { ...event, detail: { ...event.detail,
          repeatCount: Math.min(100_000, (prior.at(-1).detail.repeatCount || 1) + 1) } }
        prior = prior.slice(0, -1)
      }
      // Amortized rotation: at the bound, rewrite once to limit-100
      // so steady-state appends stay O(1) instead of rewriting the
      // whole file for every timeline event.
      let events = prior.length >= limit
        ? [...prior, stored].slice(-(limit > 100 ? limit - 100 : limit))
        : [...prior, stored]
      // Fast path: a plain append under the lock when nothing rotates
      // and the existing file is already exact-form. Rewriting the
      // whole bounded file per timeline event made chat turns (and
      // the test suite) crawl; rotation/dedupe/planted lines still
      // take the atomic-replacement path below.
      const priorText = prior.length
        ? `${prior.map((entry) => JSON.stringify(entry)).join("\n")}\n` : ""
      const stat = await checkedFile(paths.events)
      if (stored === event && events.length === prior.length + 1
        && (stat?.size ?? 0) === Buffer.byteLength(priorText)
        && Buffer.byteLength(priorText) + Buffer.byteLength(line) + 1 <= BUG_MONITOR_MAX_BYTES) {
        const handle = await open(paths.events, "a", 0o600)
        try { await handle.writeFile(`${line}\n`) } finally { await handle.close() }
      } else {
        let text = `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`
        while (Buffer.byteLength(text) > BUG_MONITOR_MAX_BYTES && events.length > 1) {
          events = events.slice(1)
          text = `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`
        }
        await atomicWrite(paths.events, text)
      }
      const summary = summaryOf(events, paths)
      await atomicWrite(paths.summary, `${JSON.stringify(summary, null, 2)}\n`)
      return { path: paths.events, summaryPath: paths.summary, event: stored, summary }
    })
  })
}
export async function exportBugMonitor({ root } = {}) {
  const paths = bugMonitorPaths(root ? { root } : {})
  return serialized(paths.events, async () => {
    await privateDir(dirname(dirname(paths.events)))
    await privateDir(dirname(paths.events))
    return withFileLock(dirname(paths.events), async () => {
      await checkedFile(paths.events)
      await checkedFile(paths.summary)
      const events = await readEvents(paths)
      // Compact on export too, so the JSONL the owner sends contains
      // only exact sanitized lines even if it was planted/corrupted.
      await atomicWrite(paths.events,
        events.length ? `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n` : "")
      const summary = summaryOf(events, paths)
      await atomicWrite(paths.summary, `${JSON.stringify(summary, null, 2)}\n`)
      return { path: paths.summary, eventsPath: paths.events, summary }
    })
  })
}
export function bugMonitorEnabled(env = process.env) {
  return !["0", "off", "false", "no"].includes(String(env.MAXROUTER_BUG_MONITOR || "").toLowerCase())
}
export async function recordBugEvent(input, options = {}) {
  if (!bugMonitorEnabled()) return null
  return appendBugEvent(input, options)
}
function outcomeForError(error) {
  const classified = classifyBugError(error)
  if (classified?.class === "cancelled") return "cancelled"
  if (classified?.class === "uncertain") return "uncertain"
  if (["human-required", "rate-limit", "access-denied"].includes(classified?.class)) return "blocked"
  return "failed"
}
export async function recordBugOperation(record, base, operation, {
  resultCounts = null, resultModel = null, resultStage = null
} = {}) {
  const started = performance.now()
  const emit = async (event) => {
    try { await record(event) } catch { /* monitor never replaces work */ }
  }
  try {
    const result = await operation()
    await emit({
      ...base,
      stage: resultStage?.(result) ?? base.stage,
      model: resultModel?.(result) ?? base.model,
      outcome: "succeeded",
      durationMs: performance.now() - started,
      counts: { ...(base.counts || {}), ...(resultCounts?.(result) || {}) },
      retry: { ...(base.retry || {}), safety: base.retry?.safety ?? "not-applicable" }
    })
    return result
  } catch (error) {
    await emit({
      ...base,
      outcome: outcomeForError(error),
      durationMs: performance.now() - started,
      error,
      retry: {
        ...(base.retry || {}),
        dispatched: typeof error?.dispatchAttempted === "boolean"
          ? error.dispatchAttempted : base.retry?.dispatched ?? null
      }
    })
    throw error
  }
}


// Duck per-turn timeline, adapted into the canonical event shape:
// stage = turn step, operation = chat, detail carries seq/turnKey/
// stall shape/busy flags/buttons. Returns null without valid
// site/step identity, exactly like the original whitelist.
export const TURN_EVENT_MAX_PER_TURN = 64
const TURN_OUTCOME_MAP = { ok: "succeeded", landed: "succeeded", complete: "succeeded",
  dispatched: "started", busy: "started", challenge: "blocked", refused: "blocked",
  uncertain: "uncertain", cancelled: "cancelled", error: "failed" }
export function sanitizeTurnEvent(input) {
  if (!plain(input)) return null
  if (!SITES.has(input.site) || input.site === "unknown"
    || !TURN_EVENT_STEPS.includes(input.step)) return null
  const counts = {}
  if (plain(input.counts)) {
    const rename = { busy: "busyCount" }
    for (const [key, value] of Object.entries(input.counts)) {
      const target = rename[key] || key
      if (COUNT_KEYS.includes(target) && Number.isInteger(value)) counts[target] = value
    }
  }
  if (Number.isInteger(input.dispatchCount)) counts.dispatchCount = input.dispatchCount
  const error = typeof input.errorClass === "string" && CODE.test(input.errorClass)
    ? new Error(input.errorClass) : null
  return sanitizeBugEvent({
    timestamp: input.at, site: input.site, operation: "chat", stage: input.step,
    outcome: TURN_OUTCOME_MAP[input.outcome] ?? "started",
    durationMs: Number.isInteger(input.elapsedMs) ? input.elapsedMs : 0,
    model: { id: typeof input.modelId === "string" ? input.modelId : null },
    error,
    page: { fingerprint: input.fingerprint ?? null },
    retry: { dispatched: ["dispatch", "dispatch-evidence", "dispatch-uncertain"].includes(input.step)
      ? true : null },
    counts,
    detail: { seq: input.seq, turn: input.turn, turnKey: input.turnKey,
      stepOutcome: input.outcome, stallShape: input.stallShape,
      diagnosis: input.diagnosis, mode: input.mode,
      httpStatus: input.httpStatus,
      busy: input.busy, sawBusy: input.sawBusy,
      composerCleared: input.composerCleared, timeoutMs: input.timeoutMs,
      buttons: input.buttons }
  })
}
export function createTurnEventRecorder({ site, modelId = null, sink, now = Date.now } = {}) {
  const turn = randomUUID()
  const startedAt = now()
  let seq = 0
  let recorded = 0
  let chain = Promise.resolve()
  const terminal = new Set(["completion", "stall-timeout", "turn-error", "turn-outcome"])
  const record = (step, fields = {}) => {
    try {
      if (!TURN_EVENT_STEPS.includes(step)) return null
      if (recorded >= TURN_EVENT_MAX_PER_TURN - 2 && !terminal.has(step)) return null
      if (recorded >= TURN_EVENT_MAX_PER_TURN) return null
      const event = sanitizeTurnEvent({
        ...fields, site, step, seq, turn,
        at: new Date(now()).toISOString(),
        elapsedMs: Math.max(0, Math.round(now() - startedAt)),
        modelId
      })
      if (!event) return null
      seq++
      recorded++
      if (typeof sink === "function")
        chain = chain.then(() => sink(event)).catch(() => {})
      return event
    } catch { return null }
  }
  return Object.freeze({ record, turn, flush: () => chain })
}

// Arena stage records, adapted into the canonical file (no separate
// maxrouter-bugs.jsonl): operation from the step family, stage = Arena
// step, detail carries auth/window/profile/http/breadcrumbs, and
// consecutive repeats dedupe with a repeat count like the original.
export const BUG_MONITOR_MAX_EVENTS = BUG_MONITOR_MAX_ENTRIES
export function bugMonitorPath(siteId, { root } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(siteId || ""))) throw new Error("INVALID_DIAGNOSTICS_SITE")
  return bugMonitorPaths(root ? { root } : {}).events
}
export function sanitizedBugRecord(siteId, record, at) {
  const source = plain(record) ? record : {}
  const step = BUG_STEPS.includes(source.step) ? source.step : "unknown"
  const operation = step.startsWith("connect") || ["google-path", "cookie-paste", "cookie-import"].includes(step)
    ? "connect"
    : step.startsWith("inspector") ? "runtime"
    : step === "model-discovery" ? "discovery"
    : step === "chat-dispatch" ? "chat" : "arena-section"
  const outcome = { succeeded: "succeeded", observed: "succeeded", blocked: "blocked",
    "fail-closed": "blocked", "not-reached": "blocked", stopped: "blocked",
    cancelled: "cancelled", timeout: "failed", failed: "failed" }[source.outcome] ?? "failed"
  const code = typeof source.code === "string" && CODE.test(source.code) ? source.code : null
  const section = BUG_SECTIONS.includes(source.section) ? source.section : null
  const modelLabel = safeBugModelLabel(source.modelLabel)
  const pageFingerprint = validFingerprint(source.pageFingerprint) ? source.pageFingerprint
    : validFingerprint(source.fingerprint) && source.step === undefined ? source.fingerprint
    : createHash("sha256").update(JSON.stringify(
        { counts: source.counts ?? {}, viewport: source.viewport ?? null,
          challenge: source.challenge ?? null, observed: source.observed ?? null })).digest("hex")
  const fingerprint = createHash("sha256").update(JSON.stringify([
    siteId, step, section, modelLabel, source.authPath ?? null,
    source.outcome ?? null, code, pageFingerprint])).digest("hex")
  const counts = {}
  if (plain(source.counts)) for (const key of PAGE_COUNT_KEYS)
    if (Number.isInteger(source.counts[key])) counts[key] = source.counts[key]
  if (Number.isFinite(source.dispatchCount)) counts.dispatchCount = Math.round(source.dispatchCount)
  return sanitizeBugEvent({
    timestamp: at ?? source.at, site: SITES.has(siteId) ? siteId : "unknown",
    operation, stage: step, outcome,
    durationMs: Number.isFinite(source.durationMs) ? source.durationMs : 0,
    model: { label: modelLabel, section },
    error: code ? new Error(code) : null,
    page: { fingerprint: pageFingerprint, challenge: source.challenge,
      viewport: source.viewport, counts },
    retry: { dispatched: step === "chat-dispatch" ? true : false },
    counts: Number.isFinite(source.dispatchCount)
      ? { dispatchCount: Math.round(source.dispatchCount) } : {},
    detail: { stepOutcome: source.outcome, authPath: source.authPath,
      googleReached: source.googleReached, windowState: source.windowState,
      profileState: source.profileState, severity: source.severity
        ?? (["succeeded", "observed"].includes(source.outcome) ? "info"
          : ["cancelled", "timeout", "not-reached"].includes(source.outcome) ? "warning" : "error"),
      httpStatus: source.httpStatus, code, detailRule: source.detailRule,
      observed: source.observed, breadcrumbs: source.breadcrumbs,
      dedupe: true, repeatCount: source.repeatCount, fingerprint }
  })
}
export async function appendBugRecord(siteId, record, { root, maxEvents } = {}) {
  const event = sanitizedBugRecord(siteId, record)
  const result = await appendBugEvent(event,
    { ...(root ? { root } : {}), maxEntries: maxEvents })
  return { path: result.path, event: result.event }
}
export async function readBugMonitorSummary(siteId, { root } = {}) {
  const summary = await bugMonitorSummary(root ? { root } : {})
  const events = summary.latest.filter((event) => event.site === siteId)
  const last = events.at(-1) ?? null
  return { file: "maxrouter-bugs.jsonl", exists: summary.totals.events > 0,
    corrupt: false, eventCount: summary.bySite[siteId] ?? 0,
    lastStep: last?.stage ?? null, lastCode: last?.error?.code ?? null,
    lastOutcome: last?.detail?.stepOutcome ?? last?.outcome ?? null,
    lastHttpStatus: last?.detail?.httpStatus ?? null,
    lastAt: last?.timestamp ?? null }
}
