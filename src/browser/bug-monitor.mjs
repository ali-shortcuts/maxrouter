import { link, lstat, mkdir, open, rename, unlink } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { basename, dirname, join } from "node:path"
import { ensureProfileRootMigrated, bugDirectoryForRoot, activeBugDirectory } from "./profiles.mjs"
import { validFingerprint } from "./hardening.mjs"
import { sanitizedStateCounts } from "./diagnostics.mjs"
import { localFileTrustIssues, trustIssueRefuses, renameAtomic, isHardlinked } from "./local-text.mjs"
import { buildInfo } from "../core/version.mjs"
import { NETWORK_FAILURE_CODES } from "./network-errors.mjs"

const NETWORK_CODES = new Set(NETWORK_FAILURE_CODES)

// One flowKey per user action, linking its connect -> discovery ->
// chat particles. The ambient context carries the key through every
// nested operation/stage/turn particle of that action (tool-loop
// inside chat, discovery inside connect, stage records inside any
// wrapper), so no route has to thread it by hand and no inner
// particle mints a competing key. Hash-only: derived from a random
// UUID, never from profile/conversation/account identity.
const FLOW_KEY = /^[0-9a-f]{16}$/
const bugFlowContext = new AsyncLocalStorage()
export function validBugFlowKey(value) {
  return typeof value === "string" && FLOW_KEY.test(value) ? value : null
}
export function newBugFlowKey() {
  return createHash("sha256").update(randomUUID()).digest("hex").slice(0, 16)
}
export function currentBugFlowKey() {
  return validBugFlowKey(bugFlowContext.getStore())
}
// Run fn as one user action: an explicit/ambient key is reused
// (nested wrappers share the outer flow), otherwise a fresh key is
// minted. Deferred callbacks that fire outside the originating
// async context (helper-page validate/import) re-enter with the
// captured key so their terminal particles join the same flow.
export function withBugFlow(flowKey, fn) {
  return bugFlowContext.run(
    validBugFlowKey(flowKey) ?? currentBugFlowKey() ?? newBugFlowKey(), fn)
}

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
// Hot-path recording (recordBugEvent, awaited inside connect/chat/
// discovery) must never stall the operation it observes: when another
// process holds the diagnostics lock, the record is dropped after this
// short wait instead of queueing for the full lock deadline. Several
// awaited records per operation at the old 5s deadline stacked into
// 15s+ stalls (and test timeouts) whenever hosts/lanes ran in
// parallel. Direct appendBugEvent/export callers keep the full wait:
// they explicitly asked for the write and must not lose it.
const BUG_RECORD_LOCK_WAIT_MS = 250
const BUG_LOCK_WAIT_MS = 5_000
const SITES = new Set(["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek", "unknown"])
const OPERATIONS = new Set(["connect", "discovery", "chat", "tool-loop", "arena-section", "runtime", "doctor", "test"])
const OUTCOMES = new Set(["started", "succeeded", "failed", "blocked", "cancelled", "uncertain"])
const HOST_KINDS = new Set(["magpie", "opencode", "deepseek-harness", "cli", "test", "unknown"])
const SECTIONS = new Set(["text", "code", "side-by-side", "search", "auto", "agent", "maxrouter-label", "image", "video"])
const RETRY_SAFETY = new Set(["safe", "manual", "unsafe", "unknown", "not-applicable"])
const PAGE_COUNT_KEYS = ["composer", "send", "newChat", "modelTrigger", "modelOptions", "modelSelect", "assistant", "turn", "busy", "done", "error", "responseHeading", "messageActions", "stop", "termsDialog", "followUp", "dialog", "toast"]
const COUNT_KEYS = ["models", "tools", "dispatchCount", "repairCount", "answerCount", "messageCount", "attempts", "ans", "busyCount", "err", "expected", "heading", "actions", "ansTextLen", "chatRequests", "chatPosts", "chatRefusals", "chatFailed", "sends", "guardRepairs", "markerRepairs", "ackRepairs", "answersBefore", "answersObserved", "expectedAnswers", "modelOptions", "termsDialog", "followUp", "stopCount",
  // Arena inspector capture counts (structure only, never labels/ids).
  "menus", "modeOptions", "modalityOptions", "modelPickers",
  "triggers", "filters", "composerControls", "sendControls", "stopControls",
  "newChatControls", "answerActions", "generatingMarkers", "termsDialogs",
  "selectedModels", "captures", "tabs", "windows", "cookieRows", "cookieRow", "failures",
  // Cookie rows dropped by rule family (counts only, never names).
  "droppedExpired", "droppedWrongSite", "droppedGoogle",
  "droppedPartitioned", "droppedMissingDomain", "droppedMalformed",
  "droppedTooLarge",
  // Turn particles dropped by the per-turn cap/heartbeat sub-cap,
  // named on the next recorded particle instead of vanishing.
  "droppedParticles"]
const STAGE = /^[a-z][a-z0-9-]{0,63}$/
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/
// A code/stage/detail-rule is a closed-vocabulary token, not a
// carrier: real codes are <=47 chars with short segments and no
// long digit run, real stages/rules carry no phone-shaped digit
// run. A crafted BROWSER_<name>_<phone> or call-<phone> stage has
// no field to leak through in a support export.
const codeShapeOk = (value) => typeof value === "string" && CODE.test(value)
  && value.length <= 48 && !/\d{7,}/.test(value)
  && value.split("_").every((segment) => segment.length <= 20)
const stageShapeOk = (value) => typeof value === "string" && STAGE.test(value)
  && !/\d{4,}/.test(value)
// Request/config validation and conversation/tab-state families:
// thrown pre-dispatch stops whose exact owner step is fixing the
// request or checking the tab, never a generic runtime failure.
const REQUEST_INVALID_CODE = /^(?:INVALID_(?!BROWSER_(?:EXECUTABLE|CHANNEL|ENV_PATH|OPTIONS|PROFILE)(?:_|$)|CATALOGUE)|BROWSER_(?:ACCOUNT_INVALID|BOUNDS_EXCEEDED|CONFIG_|PROVIDER_CONFIG_INVALID|CONNECTIONS_INVALID|HANDOFF_INVALID|INVALID_CONVERSATION|CONVERSATION_ID_REQUIRED|SESSION_ID_REQUIRED|SINGLE_RESPONSE_ONLY|TEXT_ONLY|TRANSCRIPT_TOO_LARGE|USER_TURN_REQUIRED|SWITCH_NOT_EXPLICIT|SWITCH_SAME_TARGET|REQUEST_INVALID)|EXISTING_BROWSER_MESSAGE_TOO_LARGE)/
const STATE_CODE = /^BROWSER_(?:CONVERSATION_CLOSED|CONVERSATION_CONFLICT|CHAT_NOT_EMPTY|COMPOSER_NOT_EMPTY|COMPOSER_MISMATCH|SEND_DISABLED|CONTROL_OBSTRUCTED|PREFLIGHT_|DISCOVERY_WOULD_DISTURB|SWITCH_TARGET_NOT_READY)/
// Success markers recorded on succeeded stage particles (cookie
// validate/import). They are not errors: classifying them as
// cookie-import failures flipped every successful paste on every
// site to failed/cookie-rejected in the timeline.
const SUCCESS_CODES = new Set(["COOKIE_VALIDATE_OK", "COOKIE_IMPORT_OK"])
// Account/session/tab stops whose exact owner step is reconnecting,
// and model stops whose exact step is choosing another model. Both
// classifiers share these families so a code-only stage particle
// and an error particle name the same class/cause; neither may
// collapse into runtime/unknown.
const NOT_CONNECTED_CODE = /^(?:BROWSER_(?:ACCOUNT_(?:NOT_CONNECTED|NOT_FOUND|DISABLED|IDENTITY_REQUIRED)|NOT_READY|CONNECT_FAILED|SIGN_IN_FAILED|SESSION_TAB_CLOSED|TAB_UNAVAILABLE|TAB_RELOAD_REQUIRED|WINDOW_CLOSED|ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED)|EXISTING_BROWSER_(?:NOT_CONNECTED|CLIENT_GONE|NOT_SET_UP|TAB_FAILED|UNAUTHORIZED|IPC_))/
const MODEL_UNAVAILABLE_CODE = /^(?:BROWSER_(?:ACCOUNT_MODEL_MISMATCH|MODEL_(?:REQUIRED|UNAVAILABLE))|MODEL_(?:SELECTION_REQUIRED|NOT_IN_ACCOUNT_CATALOGUE))$/
const EXISTING_INVALID_CODE = /^EXISTING_BROWSER_(?:ACCOUNT_UNSUPPORTED|COOKIE_PASTE_NOT_USED|GOOGLE_NOT_AUTOMATED|COMMAND_INVALID|SITE_INVALID|EXTENSION_ID_INVALID|HOST_PATH_INVALID)$/
// Durable-state and local-store families: a checkpoint stop is
// conversation state (start/resume explicitly, never replay), a
// compaction stop is a host request to fix, an unreadable/untrusted
// connections store is a reconnect after fixing local permissions,
// and a window tab cap is the one-browser budget. A stall paused
// resumable at a checkpoint waits on the human website check.
const CHECKPOINT_CODE = /^BROWSER_CHECKPOINT_/
const COMPACTION_CODE = /^BROWSER_COMPACTION_/
const CONNECTIONS_CODE = /^BROWSER_CONNECTIONS_(?:UNAVAILABLE|UNREADABLE|UNTRUSTED|CLEANUP_PENDING)$/
// Coverage audit (2026-12-23): no known code may classify unknown.
// Every family below names its class/cause/next action in both
// classifiers and causeNextOf; the coverage test scans the source
// tree for error-code literals and fails on any unnamed code.
const RESPONSE_INVALID_CODE = /^(?:EXISTING_BROWSER_RESPONSE_INVALID|BROWSER_RESPONSE_(?:INVALID|TOO_LARGE))$/
const BRIDGE_CODE = /^EXISTING_BROWSER_(?:FAILED|POPUP_(?:FAILED|EXPORT_FAILED|REQUEST_INVALID))$/
const MONITOR_UNSAFE_CODE = /^(?:BROWSER_(?:BUG_MONITOR_UNSAFE|BUG_MONITOR_LOCK_TIMEOUT|DIAGNOSTICS_UNSAFE)|ARENA_STOP_CAPTURE_FAILED)$/
const OPERATION_FAILED_CODE = /^BROWSER_OPERATION_FAILED$/
const LAUNCH_ENV_CODE = /^BROWSER_(?:DISPLAY_UNAVAILABLE|EXECUTABLE_MISSING|SANDBOX_UNAVAILABLE)$/
const INSPECTOR_CODE = /^BROWSER_(?:FLOW_(?:FAILED|NOT_EMPTY_IDLE)|RESEARCH_(?:GATE_STOP|NOT_EMPTY_IDLE|NO_DISPATCH)|REVIEW_(?:FAILED|STARTUP_FAILED)|INSPECTION_FAILED|PUBLIC_ACCESS_STOP|SITE_ALERT_STOP|UNEXPECTED_RESEARCH_REPLY)$/
const STATE_UNPROVEN_CODE = /^BROWSER_(?:ARENA_(?:COMPOSER_SIDE_BY_SIDE|ROUTE_REFUSED)|WINDOW_(?:ACCOUNT_JAR_CONFLICT|CHECKPOINT_REQUIRED))$/
const ARENA_INVALID_CODE = /^BROWSER_ARENA_(?:DRIVER|OBSERVATION|SNAPSHOT)_INVALID$/
// Error names are an allowlist, not a shape: an arbitrary
// alphanumeric name (a person, project or workspace concatenated
// into a custom error class) has no field to leak through in a
// support export. Standard JS/DOM/Playwright names plus the two
// internal names callers actually raise survive; the rest is Error.
const ERROR_NAMES = new Set(["Error", "EvalError", "RangeError",
  "ReferenceError", "SyntaxError", "TypeError", "URIError",
  "AggregateError", "AbortError", "TimeoutError", "DOMException",
  "NotAllowedError", "NotFoundError", "InvalidStateError",
  "SecurityError", "NetworkError", "AccountError", "LayoutError",
  // Exact site-raised challenge error name (T3 hCaptcha render
  // timeout); a closed enum entry, never free text.
  "HcaptchaRenderTimeoutError"])
// Mode/modality are taxonomy values, not free text: only the known
// surfaces survive, canonicalized. Provider/model label stay
// picker names by design (safeBugModelLabel/safeToken bounds).
const MODEL_MODES = new Map([["chat", "Chat"], ["agent", "Agent"],
  ["side by side", "Side-by-Side"], ["search", "Search"],
  // Legacy callers recorded the Arena section as "mode" (Web Search
  // etc.); keep those exact taxonomy values instead of dropping.
  ["web search", "Web Search"], ["text", "Text"], ["code", "Code"],
  ["image", "Image"], ["video", "Video"], ["auto", "Auto"],
  ["fast", "Fast"], ["reasoning", "Reasoning"], ["thinking", "Thinking"]])
const MODEL_MODALITIES = new Map([["text", "Text"], ["code", "Code"],
  ["web search", "Web Search"], ["search", "Search"],
  ["image", "Image"], ["video", "Video"], ["auto", "Auto"],
  ["side by side", "Side-by-Side"]])
const taxonomyValue = (value, allowed) => typeof value === "string"
  && value.length <= 32
  ? allowed.get(value.trim().toLowerCase().replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")) ?? null : null
const VERSION = /^\d+\.\d+$/
const RUNTIME_VERSION = /^\d+(?:\.\d+){0,3}(?:[-+][A-Za-z0-9.-]{1,24})?$/
const MODEL_ID = /^ui[23]-[0-9a-f]{32}$|^ui-[0-9a-f]{16,64}$/
// Split in two: the word pattern is case-insensitive, the secret
// prefix pattern is case-SENSITIVE (lowercase sk_live_/whsec_/npm_
// and uppercase SK_LIVE shapes are secrets; an uppercase error code
// that merely contains those letters, e.g. a *_CONNECT_FAILED code,
// is not). Inline flag modifier groups are ES2025 syntax that
// Node 20/22 reject at load, so the distinction lives in two regexes.
const SECRETISH_WORDS = /(?:bearer|cookie|token|password|passwd|secret|api[-_ ]?key|authorization|credential|session|prompt|reply|https?:|www\.|@|\bsk-[A-Za-z0-9]|\bghp_[A-Za-z0-9]|\bgithub_pat_|\bglpat-|\bAIza[0-9A-Za-z_-]{10,}|\bxai-[A-Za-z0-9]{8,}|\bhf_[A-Za-z0-9]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{12,}|\bxox[baprs]-|\beyJ[A-Za-z0-9_-]{8,}|\b(?:sk|hf|ghp|glpat|xai|auth)[- ][A-Za-z0-9][A-Za-z0-9_-]{7,})/i
const SECRETISH_PREFIX = /(?:(?:sk|rk|pk|whsec|npm|pypi|dapi)[_-][A-Za-z0-9]|(?:SK|RK|WHSEC)_(?:LIVE|TEST))/
const SECRETISH = { test: (value) => SECRETISH_WORDS.test(value) || SECRETISH_PREFIX.test(value) }
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const boundedInt = (value, max) => Number.isFinite(value)
  ? Math.min(max, Math.max(0, Math.round(value))) : null

function safeToken(value, max = 64) {
  if (typeof value !== "string" || value.length > 256) return null
  const trimmed = value.trim().replace(/\s+/g, " ")
  if (!trimmed || trimmed.length > max || SECRETISH.test(trimmed)) return null
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._+\-/()]*$/u.test(trimmed)) return null
  // Long opaque strings are identifiers/secrets, not labels. The
  // strict label rules apply to EVERY free-text field (model label,
  // provider, mode, modality, button labels): a phone/card digit
  // run, a domain/path shape, a JWT shape, a long hex run or a long
  // mixed alphanumeric run is never a UI label, whichever field a
  // caller (or a planted line) tries to ride it in through.
  if (/^[A-Za-z0-9_-]{40,}$/.test(trimmed)) return null
  // A path shape (Users/ali/Documents, home/ali/secret) is a local
  // filesystem location, never a UI label, whichever field it rides.
  if (/^[A-Za-z][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+){2,}$/.test(trimmed)) return null
  if (/(?<![\p{L}\p{N}_-])\+?\d(?:[ ().-]*\d){6,}(?![\p{L}\p{N}_-])/u.test(trimmed)) return null
  // A letter spliced into a digit run ("4111 1111Z1111 1111",
  // "4111-1111-1111-1111a") is the same card/phone shape with the
  // boundary lookarounds defeated: judge the digit skeleton too.
  // Short model numerals ("405B", "3.1") stay well under the bound.
  if (/\+?\d(?:[ ().-]*\d){6,}/.test(trimmed.replace(/[A-Za-z]/g, "")))
    return null
  if (/[A-Za-z0-9-]+\.[a-z]{2,}(?:\s|\/|$)/i.test(trimmed)) return null
  for (const part of trimmed.split(/[\s/]+/)) {
    const core = part.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9._-]+$/, "")
    if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(core)) return null
    const hex = core.replaceAll("-", "")
    if (hex.length >= 24 && /^[0-9a-fA-F]+$/.test(hex)) return null
    if (core.length >= 20 && /^[A-Za-z0-9_]+$/.test(core)
      && /[A-Za-z]/.test(core) && /[0-9]/.test(core)) return null
  }
  return trimmed
}
function enumValue(value, allowed, fallback = null) {
  return typeof value === "string" && allowed.has(value) ? value : fallback
}
function timestampOf(value) {
  const time = typeof value === "string" ? Date.parse(value) : NaN
  // A future timestamp is clock skew or a planted line, never ground
  // truth: it would poison firstAt/lastAt and latest-per-site order.
  // Small skew is tolerated; beyond it the event is stamped now (and
  // a planted future line then fails exact-form retention on read).
  if (Number.isNaN(time) || time > Date.now() + 300_000
    || time < Date.UTC(2020, 0, 1))
    return new Date().toISOString()
  return new Date(time).toISOString()
}
function versionOf(value) {
  if (typeof value === "string" && VERSION.test(value)) return value
  const current = buildInfo().version
  return VERSION.test(current) ? current : "0.0"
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
function modelOf(value, site = null) {
  const source = plain(value) ? value : {}
  // Hosts present models provider-prefixed (`gemma/ui2-…`,
  // `maxrouter-gemma/ui2-…`, account route
  // `maxrouter-gemma--<account-uuid>/ui3-…`); the canonical identity
  // is the bare ui2/ui3 hash. Strip only this site's own route
  // prefixes — a foreign site's prefix is a wrong-site identity and
  // stays dropped, never recorded as this site's model.
  let rawId = typeof source.id === "string" ? source.id : null
  if (rawId && typeof site === "string" && SITES.has(site) && site !== "unknown") {
    const prefixes = [site, `maxrouter-${site}`, `multiverse-${site}`,
      ...(site === "deepseek" ? ["deepseek-chat"] : [])]
    for (const prefix of prefixes) {
      if (rawId.startsWith(`${prefix}/`)) { rawId = rawId.slice(prefix.length + 1); break }
      const account = new RegExp(`^${prefix}--[0-9a-f-]{36}/`).exec(rawId)
      if (account) { rawId = rawId.slice(account[0].length); break }
    }
  }
  const id = rawId && MODEL_ID.test(rawId) && !SECRETISH.test(rawId)
    ? rawId : null
  // Site ground truth, not caller claims: DeepSeek has exactly the
  // four DeepThink/Search toggle-combination labels under provider
  // deepseek-chat (mode Chat, no modality/section) — an invented
  // backend label/provider/mode is dropped, never recorded as a
  // model that exists. Arena Battle/Battle Mode/Side-by-Side are
  // surfaces, never model labels (Side-by-Side stays recordable as
  // mode/section; Battle is not aliased to it).
  const DEEPSEEK_LABELS = new Set(["DeepSeek Chat (Search on)",
    "DeepSeek Chat (DeepThink + Search)", "DeepSeek Chat (DeepThink)",
    "DeepSeek Chat (Search off)"])
  const ARENA_SURFACE_LABELS = new Set(["battle", "battle mode",
    "side-by-side", "side by side"])
  let label = safeBugModelLabel(source.label)
  if (site === "deepseek" && label !== null && !DEEPSEEK_LABELS.has(label))
    label = null
  if (site === "arena" && label !== null
      && ARENA_SURFACE_LABELS.has(label.toLowerCase()))
    label = null
  const identityText = id || label
  const mode = taxonomyValue(source.mode, MODEL_MODES)
  const provider = safeToken(source.provider, 64)
  return {
    id,
    key: identityText
      ? createHash("sha256").update(identityText).digest("hex").slice(0, 16) : null,
    label,
    auth: ["guest", "signed-in", "unknown"].includes(source.auth) ? source.auth : null,
    mode: site === "deepseek" ? (mode === "Chat" ? mode : null) : mode,
    modality: site === "deepseek" ? null
      : taxonomyValue(source.modality, MODEL_MODALITIES),
    provider: site === "deepseek"
      ? (provider === "deepseek-chat" ? provider : null) : provider,
    section: site === "deepseek" ? null : enumValue(source.section, SECTIONS)
  }
}
export function httpStatusOfCode(code) {
  if (typeof code !== "string") return null
  const match = code.match(/HTTP_(\d{3})(?:_|$)/)
  if (match) {
    const status = Number(match[1])
    return status >= 100 && status <= 599 ? status : null
  }
  if (/(?:ACCESS_DENIED|HTTP_403)/.test(code)) return 403
  if (/(?:RATE_LIMITED|HTTP_429)/.test(code)) return 429
  if (/^BROWSER_LOGIN_REQUIRED$/.test(code)) return 401
  return null
}
export function classifyBugError(error) {
  if (!error) return null
  // A thrown string naming an exact code is that code, not a generic
  // runtime failure; only the closed-vocabulary head is read.
  const source = typeof error === "string" ? { message: error }
    : plain(error) || error instanceof Error ? error : {}
  const codeAllowed = (value) => codeShapeOk(value)
    && !/(?:SK|RK|WHSEC)_(?:LIVE|TEST)/.test(value)
    && /^(?:BROWSER|ARENA|INVALID|MODEL|COOKIE|ONE|MAXROUTER|EXISTING|ACCOUNT|SELF_UPDATE)_/.test(value)
    || value === "UNKNOWN_SITE" || value === "UNSAFE_BROWSER_PROFILE_DIRECTORY"
  let code = codeAllowed(source.code) ? source.code : null
  if (!code && typeof source.message === "string") {
    const head = source.message.split(":", 1)[0].trim()
    if (codeAllowed(head)) code = head
  }
  const name = ERROR_NAMES.has(source.name) ? source.name : "Error"
  if (!code && (name === "AbortError" || name === "TimeoutError")) code = "BROWSER_CANCELLED"
  code ??= "BROWSER_OPERATION_FAILED"
  // Exact diagnosis, one taxonomy for all eight sites: quota, Terms,
  // challenge, HTTP status and guard refusals are named precisely
  // instead of collapsing into runtime/arena-section/tool. Order is
  // load-bearing (ARENA_STOP_HTTP_403 is access-denied, not a section
  // failure; a quota gate outranks the login code it rides with).
  const http = httpStatusOfCode(code)
  let errorClass = "runtime", retrySafety = "unknown"
  if (SUCCESS_CODES.has(code)) {
    errorClass = "none"; retrySafety = "not-applicable"
  } else if (source.guestQuotaGate === true || source.quotaGate === "guest"
    || source.authState === "guest-quota"
    || source.class === "quota-login" || /QUOTA/.test(code)) {
    errorClass = "quota-login"; retrySafety = "manual"
  } else if (source.quotaGate === "limit"
    || source.authState === "quota-limit") {
    // Gemma signed-in limit kind rides guestQuotaGate=false; the
    // false must not hide the quota diagnosis as a generic site error.
    errorClass = "rate-limit"; retrySafety = "manual"
  } else if (/TERMS/.test(code)) {
    // Includes ARENA_TERMS_HUMAN_CHOICE_REQUIRED: a Terms stop the
    // owner must accept/decline, never a CAPTCHA to solve.
    errorClass = "terms-required"; retrySafety = "manual"
  } else if (code === "BROWSER_TURN_UNCERTAIN" || code === "BROWSER_AMBIGUOUS_RESPONSE"
    || (/_UNCERTAIN(?:_|$)/.test(code) && /TURN|SWITCH/.test(code))
    // Arena lifecycle/identity state that could not be proven from
    // the visible controls is uncertain, never a resendable failure:
    // a landed-but-unstable answer or an unproven generating state
    // must not be retried over.
    || /_UNPROVEN(?:_|$)/.test(code)) {
    errorClass = "uncertain"; retrySafety = "unsafe"
  } else if (/CAPTCHA|CHALLENGE/.test(code)
    || source.challengeWaiting === true) {
    errorClass = "human-required"; retrySafety = "manual"
  } else if (code.startsWith("ONE_BROWSER_")
    || code === "BROWSER_WINDOW_TAB_CAP") {
    // One-browser tab/window budget and account-switch refusals:
    // a manual finish/close/switch step, never a site failure.
    errorClass = "one-browser"; retrySafety = "manual"
  } else if (code === "BROWSER_STALL_PAUSED_RESUMABLE") {
    errorClass = "human-required"; retrySafety = "manual"
  } else if (CHECKPOINT_CODE.test(code)) {
    errorClass = "conversation-state"; retrySafety = "manual"
  } else if (COMPACTION_CODE.test(code) || code === "BROWSER_ONLY_POLICY") {
    errorClass = "invalid-request"; retrySafety = "manual"
  } else if (CONNECTIONS_CODE.test(code)) {
    errorClass = "not-connected"; retrySafety = "manual"
  } else if (code === "EXISTING_BROWSER_RESPONSE_INVALID"
      || code === "BROWSER_RESPONSE_INVALID") {
    // A bridge reply failed closed-shape validation; the rejected
    // field name rides along (validationField) so the particle says
    // exactly what was refused, never "unknown".
    errorClass = "response-invalid"; retrySafety = "manual"
  } else if (RESPONSE_INVALID_CODE.test(code)) {
    errorClass = "response-invalid"; retrySafety = "manual"
  } else if (BRIDGE_CODE.test(code)) {
    errorClass = "bridge"; retrySafety = "manual"
  } else if (code === "EXISTING_BROWSER_STATE_UNKNOWN") {
    errorClass = "conversation-state"; retrySafety = "manual"
  } else if (MONITOR_UNSAFE_CODE.test(code)) {
    errorClass = "monitor"; retrySafety = "manual"
  } else if (OPERATION_FAILED_CODE.test(code)) {
    errorClass = "operation-failed"; retrySafety = "unknown"
  } else if (LAUNCH_ENV_CODE.test(code)) {
    errorClass = "launch"; retrySafety = "manual"
  } else if (INSPECTOR_CODE.test(code)) {
    errorClass = "inspector"; retrySafety = "manual"
  } else if (code === "BROWSER_FLOW_SITE_NOT_REVIEWED") {
    errorClass = "discovery"; retrySafety = "manual"
  } else if (code === "BROWSER_CURRENT_MODEL_AMBIGUOUS") {
    errorClass = "identity"; retrySafety = "manual"
  } else if (code === "BROWSER_DIAGNOSTIC_DEADLINE") {
    errorClass = "transient"; retrySafety = "manual"
  } else if (code === "BROWSER_DOCTOR_FAILED") {
    errorClass = "doctor"; retrySafety = "manual"
  } else if (code === "MODEL_CAPABILITIES_MISMATCH") {
    errorClass = "model-unavailable"; retrySafety = "manual"
  } else if (STATE_UNPROVEN_CODE.test(code)) {
    errorClass = "conversation-state"; retrySafety = "manual"
  } else if (ARENA_INVALID_CODE.test(code)) {
    errorClass = "invalid-request"; retrySafety = "manual"
  } else if (code === "BROWSER_WINDOW_QUEUE_ABORTED"
    || code === "ARENA_STOP_OWNER_REQUESTED") {
    errorClass = "cancelled"; retrySafety = "unknown"
  } else if (code === "BROWSER_RUNTIME_CLEANUP_PENDING") {
    errorClass = "transient"; retrySafety = "unknown"
  } else if (code.startsWith("COOKIE_")) {
    // Includes COOKIE_IMPORT_GOOGLE_NOT_ALLOWED: a cookie refusal,
    // never a Google-availability claim.
    errorClass = "cookie-import"; retrySafety = "manual"
  } else if (code.includes("GOOGLE_NOT_AVAILABLE")) {
    errorClass = "google-not-available"; retrySafety = "manual"
  } else if (code === "BROWSER_RATE_LIMITED" || code === "ARENA_RATE_LIMITED") {
    errorClass = "rate-limit"; retrySafety = "manual"
  } else if (code === "BROWSER_SITE_ERROR"
    && (source.diagnosis === "site-http-refusal"
      || (Number.isInteger(source.httpStatus)
        && source.httpStatus >= 400 && source.httpStatus <= 599))) {
    // Precise terminal chat-POST refusal proven by sendChat (Duck
    // 418 shape): site-refused, not a generic site error. 403/429
    // keep their more precise classes.
    errorClass = source.httpStatus === 403 ? "access-denied"
      : source.httpStatus === 429 ? "rate-limit" : "site-refused"
    retrySafety = "manual"
  } else if (http === 401 || /LOGIN_REQUIRED|SESSION_EXPIRED|ORIGIN_REQUIRED/.test(code)) {
    errorClass = "login-required"; retrySafety = "manual"
  } else if (http === 403 || code === "BROWSER_ACCESS_DENIED" || code === "ARENA_ACCESS_DENIED") {
    errorClass = "access-denied"; retrySafety = "manual"
  } else if (http === 429 || /RATE_LIMITED/.test(code)) {
    errorClass = "rate-limit"; retrySafety = "manual"
  } else if ((http !== null && http >= 400 && http < 500) || /HTTP_4XX/.test(code)) {
    errorClass = "site-refused"; retrySafety = "manual"
  } else if ((http !== null && http >= 500) || /HTTP_5XX|SITE_ERROR|SITE_UNAVAILABLE/.test(code)) {
    errorClass = "site-error"; retrySafety = "unknown"
  } else if (/PROSE_ACTION_CLAIM|MARKER_DRIFT|AGENT_LOOP|AGENT_GUARD|AGENT_STEP/.test(code)) {
    errorClass = "guard"; retrySafety = "unknown"
  } else if (code.startsWith("MODEL_TEST_")) {
    errorClass = "model-test"; retrySafety = "unknown"
  } else if (/LAYOUT/.test(code) || code.includes("MAPPING") || code.includes("CATALOGUE")) {
    errorClass = /LAYOUT/.test(code) ? "layout" : "discovery"; retrySafety = "manual"
  } else if (/IDENTITY_DRIFT/.test(code)) {
    // Selection/routed identity did not settle on the chosen model
    // (Arena picker, DeepSeek toggles): identity, manual — never a
    // generic runtime failure. Aligns classifyBugCode.
    errorClass = "identity"; retrySafety = "manual"
  } else if (/MODEL_UNAVAILABLE|MODEL_NOT|MODEL_REQUIRED|MODEL_SELECTION/.test(code)) {
    // Align classifyBugCode: model-unavailable, not catalogue.
    errorClass = "model-unavailable"; retrySafety = "manual"
  } else if (/ARENA_(?:SWITCH|TOOLS_REQUIRE)/.test(code)
      || code.includes("BROWSER_ARENA_SWITCH")) {
    // Arena section-switch / tool-section guards are pre-dispatch
    // manual stops, not tool failures, despite TOOL in the code.
    errorClass = "arena-section"; retrySafety = "manual"
  } else if (code.includes("TOOL")) {
    errorClass = "tool"; retrySafety = "unknown"
  } else if (/GOOGLE_NOT_AVAILABLE/.test(code)) {
    errorClass = "google-not-available"; retrySafety = "manual"
  } else if (code.startsWith("COOKIE_")) {
    errorClass = "cookie-import"; retrySafety = "manual"
  } else if (REQUEST_INVALID_CODE.test(code)) {
    errorClass = "invalid-request"; retrySafety = "manual"
  } else if (STATE_CODE.test(code)) {
    errorClass = "conversation-state"; retrySafety = "manual"
  } else if (code === "BROWSER_SIGN_IN_IN_PROGRESS") {
    errorClass = "transient"; retrySafety = "manual"
  } else if (NOT_CONNECTED_CODE.test(code) || code === "BROWSER_RUNTIME_CLOSED") {
    errorClass = "not-connected"; retrySafety = "manual"
  } else if (MODEL_UNAVAILABLE_CODE.test(code)) {
    errorClass = "model-unavailable"; retrySafety = "manual"
  } else if (EXISTING_INVALID_CODE.test(code)) {
    errorClass = "invalid-request"; retrySafety = "manual"
  } else if (/IDENTITY/.test(code)) {
    errorClass = "identity"; retrySafety = "manual"
  } else if (code.includes("ARENA") || code.includes("SECTION")) {
    errorClass = "arena-section"; retrySafety = "manual"
  } else if (/CANCELLED/.test(code)) {
    errorClass = "cancelled"; retrySafety = "unknown"
  } else if (NETWORK_CODES.has(code)) {
    // Precise local-network class (proxy/TLS/DNS/refused/reset/…):
    // a manual local-network fix, never an automatic retry. Before
    // the TIMEOUT branch so the network-timeout code stays network.
    errorClass = "network"; retrySafety = "manual"
  } else if (/NAVIGATION/.test(code)) {
    errorClass = "navigation"; retrySafety = "unknown"
  } else if (code.includes("TIMEOUT") || code.includes("BUSY") || code.includes("CAPACITY")) {
    errorClass = "transient"; retrySafety = "unknown"
  } else if (/LAUNCH|PROFILE/.test(code)
    || /^INVALID_BROWSER_(EXECUTABLE|CHANNEL|ENV_PATH|OPTIONS)$/.test(code)) {
    errorClass = "launch"; retrySafety = "manual"
  } else if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED") {
    // Unwired site on the existing-browser surface (G4F/T3): a
    // missing map, not a malformed request (see causeNextOf).
    errorClass = "discovery"; retrySafety = "manual"
  } else if (code.startsWith("INVALID_") || code.includes("UNSUPPORTED")) {
    errorClass = "invalid-request"; retrySafety = "manual"
  }
  const validationField = typeof source.validationField === "string"
    && /^[a-z][A-Za-z0-9]{0,31}$/.test(source.validationField)
    && !SECRETISH.test(source.validationField)
    && !/[0-9]/.test(source.validationField)
    ? source.validationField : null
  return { class: errorClass, code, name, retrySafety,
    ...(validationField ? { validationField } : {}) }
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
  "challenge-seen", "challenge-cleared", "terms-seen", "terms-cleared",
  "completion", "stall-timeout",
  "turn-error", "turn-outcome",
  // Arena lifecycle stages (arena-lifecycle.mjs): a Terms human-choice
  // stop is its own phase, never filed as a challenge; follow-up
  // completion and checkpoint resume are distinct from first-turn
  // completion and from any resend (which never happens).
  "terms-gate-seen", "follow-up-ready", "checkpoint-resume"
])
export const BUG_STEPS = Object.freeze([
  "connect-open", "connect-navigation", "connect-clearance",
  "connect-confirm", "google-path",
  "cookie-paste", "cookie-import", "inspector-open", "inspector-view",
  "inspector-capture", "inspector-summary", "chat-routing",
  "section-switch", "model-discovery", "chat-dispatch", "terms-gate",
  // Particle-level timeline steps (owner rule 2026-12-21): browser
  // and tab lifecycle, human verification, login state, cookie
  // validation and model selection are their own events in the one
  // canonical timeline, never folded into a generic failure.
  "browser-launch", "tab-open", "tab-focus", "tab-close",
  "verification-seen", "verification-cleared", "login-state",
  "cookie-validate", "model-select",
  // Arena candidate-driver validation and existing-browser CLI
  // particles are their own steps, never filed as section-switch /
  // tab-focus approximations.
  "arena-validate", "browser-ping", "existing-browser-setup", "unknown"
])
// Cause + next action: closed enums derived from the error class /
// gate / outcome, so every failure in the one timeline names why it
// stopped and the one exact next step. Never free text.
export const BUG_CAUSES = Object.freeze(["none", "human-verification",
  "login-required", "quota", "rate-limit", "site-refused",
  "access-denied", "network", "mapping-missing", "layout-changed",
  "cookie-rejected", "model-unavailable", "uncertain-dispatch",
  "tool-guard", "timeout", "launch-failed", "terms-required",
  "cancelled", "invalid-request", "site-error", "not-connected",
  "one-browser-blocked", "owner-choice-required", "state-unproven",
  "response-invalid", "bridge-failed", "local-files-untrusted",
  "diagnostics-failed", "inspector-stop", "extension-not-set-up",
  "extension-not-connected", "bridge-token-refused",
  "bridge-ipc-occupied", "site-tab-open-failed", "answer-too-large",
  "monitor-lock-contended", "account-disabled", "account-not-found",
  "account-model-identity-required", "catalogue-empty",
  "catalogue-ambiguous", "catalogue-incomplete", "checkpoint-corrupt",
  "checkpoint-expired", "conversation-closed",
  "composer-draft-present", "update-failed", "unknown"])
export const BUG_NEXT_ACTIONS = Object.freeze(["none",
  "solve-verification-in-site-tab", "sign-in-manually-in-site-tab",
  "wait-then-retry-manually", "check-network-or-proxy",
  "paste-own-site-cookie", "reconnect-website", "update-site-mapping",
  "choose-another-model", "do-not-resend-check-site-tab",
  "install-or-configure-browser", "accept-terms-manually-or-stop",
  "fix-request-and-retry", "send-bug-monitor-file",
  "open-browser-with-extension", "check-site-tab-manually",
  "finish-or-close-tab-manually", "choose-section-or-model-manually",
  "let-invisible-check-run-or-stop", "fix-local-file-permissions",
  "reload-extension-and-retry", "run-existing-browser-setup",
  "rerun-setup-and-restart-browser", "close-other-native-host",
  "reopen-site-tab", "connect-as-guest-or-sign-in",
  "use-isolated-browser-mode-or-wait-for-map",
  "check-sign-in-and-refresh-models", "start-new-conversation",
  "clear-composer-draft-manually", "enable-account-or-choose-another",
  "select-account-scoped-model", "wait-for-current-operation", "reload-site-tab-and-retry",
  "run-connect-once", "run-bug-monitor-self-test"])
// Per-site health verdict states (owner rule 2026-12-24): the
// summary/bundle/report answer "which sites work, which are blocked
// and exactly why" without reading raw particles. Closed enum.
export const BUG_SITE_VERDICTS = Object.freeze(["working",
  "blocked-login", "blocked-layout", "blocked-catalogue",
  "bridge-down", "unsupported-by-design", "blocked-human-verification",
  "blocked-terms", "blocked-network", "blocked-uncertain",
  "blocked-quota", "blocked-owner-choice", "blocked-launch",
  "blocked-timeout", "cancelled",
  "blocked-other", "unknown-no-evidence"])
// Evidence fields a failure particle can carry; evidenceCompleteness
// names which are present/missing so a bundle reader knows whether
// the diagnosis is certain or which one action completes it.
export const BUG_EVIDENCE_FIELDS = Object.freeze(["error-code", "stage",
  "inner-stage", "validation-field", "identity-field", "auth-state",
  "quota-gate", "gate", "http-status", "dispatched-state",
  "extension-version", "missing-controls", "observed-controls"])
export const BUG_EVIDENCE_COMPLETIONS = Object.freeze(["none",
  "run-connect-once", "sign-in-then-connect", "reload-tab-then-connect",
  "open-browser-then-connect", "send-bug-bundle"])
const SESSION_AUTH_STATES = new Set(["signed-in", "signed-out", "guest", "unknown"])
function causeNextOf({ errorClass, code, gate, outcome, dispatched, stage,
  quotaGate, challengeKind = null, challengeObserved = null,
  gateSignal = null, termsGate = null, authState = null }) {
  if (outcome === "succeeded" || outcome === "started")
    return { cause: "none", nextAction: "none" }
  // Outcome coherence outranks class/gate guidance: an uncertain
  // outcome means the turn may already be on the site, so no
  // retry/sign-in/fix-request step may be advised over it (retry
  // safety is already unsafe); a cancelled outcome is a cancellation,
  // not a site error to wait out — and with a possibly-dispatched
  // turn the tab is checked, never resent over.
  // Proven-undispatched uncertain state (pre-dispatch identity /
  // generating proof) keeps its exact class/gate guidance below.
  if (outcome === "uncertain" && dispatched !== false)
    return { cause: "uncertain-dispatch",
      nextAction: "do-not-resend-check-site-tab" }
  if (outcome === "cancelled" && errorClass !== "uncertain")
    return { cause: "cancelled", nextAction: dispatched === false
      ? "none" : "do-not-resend-check-site-tab" }
  // An invisible token challenge has no widget a human can solve:
  // never guide it as a visible CAPTCHA, whatever gate/stage/code
  // shape it arrived in. Let it run normally in the visible
  // browser, or stop and report the alert.
  if (challengeKind === "invisible-token"
    && ((gate && /cloudflare|challenge/.test(gate))
      || /CAPTCHA|CHALLENGE/.test(code || "")
      || ["challenge-seen", "verification-seen"].includes(stage)
      || errorClass === "human-required" || errorClass === "challenge"))
    return { cause: "human-verification",
      nextAction: "let-invisible-check-run-or-stop" }
  if (gate && /cloudflare|challenge/.test(gate))
    return { cause: "human-verification", nextAction: "solve-verification-in-site-tab" }
  // G4F's first-visit dialog (language/consent/cake panel) is a
  // human graphical choice in the site tab, not Terms acceptance:
  // guiding it as accept-terms named the wrong owner step.
  if (gate === "g4f-dialog")
    return { cause: "owner-choice-required",
      nextAction: "check-site-tab-manually" }
  if (gate && /terms|trial|dialog/.test(gate))
    return { cause: "terms-required", nextAction: "accept-terms-manually-or-stop" }
  // A gate seen on a site with no named gate enum records
  // gate:"unknown" plus the exact closed-enum signal (Terms on
  // AskAI, trial on Infinall, a consent/panel dialog on either).
  // The signal is ground truth: without this the particle filed as
  // mapping-missing/update-the-map, hiding the human gate decision.
  if (!gate || gate === "unknown") {
    if (termsGate === true || gateSignal === "terms-dialog"
      || gateSignal === "trial-offer" || gateSignal === "email-offer")
      return { cause: "terms-required",
        nextAction: "accept-terms-manually-or-stop" }
    if (gateSignal === "cloudflare-challenge")
      return { cause: "human-verification",
        nextAction: "solve-verification-in-site-tab" }
    if (gateSignal === "consent-dialog" || gateSignal === "panel-dialog")
      return { cause: "owner-choice-required",
        nextAction: "check-site-tab-manually" }
  }
  if (gate === "gemma-quota")
    return { cause: "quota", nextAction: quotaGate === "limit"
      ? "wait-then-retry-manually" : "sign-in-manually-in-site-tab" }
  if (gate === "deepseek-quota")
    return { cause: "quota", nextAction: "wait-then-retry-manually" }
  if (gate === "deepseek-login" || gate === "google-sign-in")
    return { cause: "login-required", nextAction: "sign-in-manually-in-site-tab" }
  // Exact auth sub-cause outranks the flattened login code: a used
  // guest quota is a quota stop whose next step is signing in, a
  // quota limit is wait-then-retry, and the login-wall shapes are
  // manual sign-in in that same tab.
  if (authState === "guest-quota" || quotaGate === "guest")
    return { cause: "quota", nextAction: "sign-in-manually-in-site-tab" }
  if (authState === "quota-limit" || quotaGate === "limit")
    return { cause: "quota", nextAction: "wait-then-retry-manually" }
  if (AUTH_STATES.has(authState))
    return { cause: "login-required",
      nextAction: "sign-in-manually-in-site-tab" }
  // One-browser refusals name their exact manual step: budget /
  // switch-blocked / duplicate-or-closing window stops unblock by
  // finishing or closing a tab/window, a disabled account by
  // reconnecting, and a malformed budget/switch/account request by
  // fixing the request. None is a site failure or a resend.
  if (/^ONE_BROWSER_/.test(code || "")) {
    if (/_INVALID$/.test(code))
      return { cause: "invalid-request", nextAction: "fix-request-and-retry" }
    if (code === "ONE_BROWSER_ACCOUNT_DISABLED")
      return { cause: "not-connected", nextAction: "reconnect-website" }
    return { cause: "one-browser-blocked",
      nextAction: "finish-or-close-tab-manually" }
  }
  // An existing-browser chat turn whose bridge reply was lost or
  // unreadable may already be in the tab (the runtime quarantines
  // it): uncertain-dispatch, never a generic unknown failure. The
  // same code on a connect/discovery stage dispatched nothing.
  if (/^EXISTING_BROWSER_(?:FAILED|RESPONSE_INVALID|STATE_UNKNOWN|IPC_)/.test(code || "")
    && stage === "chat-turn" && dispatched !== false)
    return { cause: "uncertain-dispatch",
      nextAction: "do-not-resend-check-site-tab" }
  if (code === "EXISTING_BROWSER_NOT_SET_UP")
    return { cause: "extension-not-set-up", nextAction: "run-existing-browser-setup" }
  if (code === "EXISTING_BROWSER_UNAUTHORIZED" || code === "EXISTING_BROWSER_IPC_UNTRUSTED")
    return { cause: "bridge-token-refused", nextAction: "rerun-setup-and-restart-browser" }
  if (code === "EXISTING_BROWSER_IPC_OCCUPIED")
    return { cause: "bridge-ipc-occupied", nextAction: "close-other-native-host" }
  if (code === "EXISTING_BROWSER_TAB_FAILED")
    return { cause: "site-tab-open-failed", nextAction: "reopen-site-tab" }
  if (code === "EXISTING_BROWSER_CLIENT_GONE")
    return { cause: "extension-not-connected", nextAction: "open-browser-with-extension" }
  if (code === "BROWSER_DIAGNOSTICS_LOCK_TIMEOUT")
    return { cause: "monitor-lock-contended", nextAction: "wait-for-current-operation" }
  if (code === "EXISTING_BROWSER_NOT_CONNECTED")
    return { cause: "extension-not-connected", nextAction: "open-browser-with-extension" }
  if (code === "BROWSER_TAB_RELOAD_REQUIRED")
    return { cause: "not-connected", nextAction: "reload-site-tab-and-retry" }
  if (code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE")
    return { cause: "invalid-request", nextAction: "fix-request-and-retry" }
  // An unwired existing-browser site (G4F/T3/AskAI/Infinall) is a
  // missing map on that surface, not a malformed request: fixing
  // the request cannot wire it. Account-mode misuse is the owner's
  // mode choice; cookie/Google automation refusals keep reconnect.
  if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED")
    return { cause: "mapping-missing",
      nextAction: "use-isolated-browser-mode-or-wait-for-map" }
  if (code === "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED")
    return { cause: "owner-choice-required", nextAction: "reconnect-website" }
  if (/EXISTING_BROWSER_(COOKIE_PASTE_NOT_USED|GOOGLE_NOT_AUTOMATED)/.test(code || ""))
    return { cause: "invalid-request", nextAction: "reconnect-website" }
  if (/EXISTING_BROWSER_(COMMAND_INVALID|SITE_INVALID|EXTENSION_ID_INVALID|HOST_PATH_INVALID)/.test(code || ""))
    return { cause: "invalid-request", nextAction: "fix-request-and-retry" }
  if (code === "EXISTING_BROWSER_TIMEOUT"
    || code === "EXISTING_BROWSER_POPUP_TIMEOUT")
    return { cause: "timeout", nextAction: "check-site-tab-manually" }
  // Coverage audit: bridge/monitor/inspector families name their
  // cause and next step; only a code this build has never seen may
  // fall through to unknown below.
  if (code === "BROWSER_RESPONSE_TOO_LARGE")
    return { cause: "answer-too-large",
      nextAction: "do-not-resend-check-site-tab" }
  if (RESPONSE_INVALID_CODE.test(code || ""))
    return { cause: "response-invalid",
      nextAction: "reload-extension-and-retry" }
  if (BRIDGE_CODE.test(code || ""))
    return { cause: "bridge-failed",
      nextAction: "open-browser-with-extension" }
  if (code === "EXISTING_BROWSER_STATE_UNKNOWN")
    return { cause: "state-unproven",
      nextAction: "check-site-tab-manually" }
  if (code === "BROWSER_BUG_MONITOR_LOCK_TIMEOUT")
    return { cause: "monitor-lock-contended",
      nextAction: "wait-for-current-operation" }
  if (MONITOR_UNSAFE_CODE.test(code || ""))
    return { cause: "local-files-untrusted",
      nextAction: "fix-local-file-permissions" }
  if (/^SELF_UPDATE_(?:CHECK_FAILED|RATE_LIMITED|DOWNLOAD_REFUSED)$/.test(code || ""))
    return { cause: "update-failed", nextAction: "check-network-or-proxy" }
  if (/^SELF_UPDATE_(?:INSTALL_INVALID|ROLLBACK_FAILED)$/.test(code || ""))
    return { cause: "update-failed",
      nextAction: "rerun-setup-and-restart-browser" }
  if (/^SELF_UPDATE_/.test(code || ""))
    return { cause: "update-failed", nextAction: "wait-then-retry-manually" }
  if (/NETWORK|PROXY/.test(code || ""))
    return { cause: "network", nextAction: "check-network-or-proxy" }
  if (OPERATION_FAILED_CODE.test(code || ""))
    return { cause: "diagnostics-failed",
      nextAction: "send-bug-monitor-file" }
  if (LAUNCH_ENV_CODE.test(code || ""))
    return { cause: "launch-failed",
      nextAction: "install-or-configure-browser" }
  if (INSPECTOR_CODE.test(code || ""))
    return { cause: "inspector-stop",
      nextAction: "check-site-tab-manually" }
  if (code === "BROWSER_FLOW_SITE_NOT_REVIEWED")
    return { cause: "mapping-missing", nextAction: "update-site-mapping" }
  if (code === "BROWSER_CURRENT_MODEL_AMBIGUOUS")
    return { cause: "state-unproven", nextAction: "choose-another-model" }
  if (code === "BROWSER_DIAGNOSTIC_DEADLINE")
    return { cause: "timeout", nextAction: "wait-then-retry-manually" }
  if (code === "BROWSER_DOCTOR_FAILED")
    return { cause: "diagnostics-failed",
      nextAction: "send-bug-monitor-file" }
  if (code === "MODEL_CAPABILITIES_MISMATCH")
    return { cause: "model-unavailable",
      nextAction: "choose-another-model" }
  if (/EXISTING_BROWSER_/.test(code || ""))
    return { cause: "bridge-failed",
      nextAction: "check-site-tab-manually" }
  // An unmapped Arena section is a mapping stop, not a tool guard;
  // a router label that needs the owner's explicit choice is an
  // owner-choice stop, never an inferred section/model.
  if (/SECTION_UNMAPPED/.test(code || ""))
    return { cause: "mapping-missing", nextAction: "update-site-mapping" }
  if (/ROUTER_REQUIRES_OWNER_CHOICE/.test(code || ""))
    return { cause: "owner-choice-required",
      nextAction: "choose-section-or-model-manually" }
  // Arena choice stops: locked/absent/comparison/orchestrator/
  // side-by-side-mention/tool-section refusals are fixed by the
  // owner choosing a section/model (or clearing the mention state)
  // manually — not a tool guard to report. A mid-turn switch
  // refusal is unproven turn state: check the tab, never resend.
  if (/ARENA_(?:MODEL_LOCKED|LABEL_NOT_IN_SECTION|COMPARISON_NO_NAMED_MODEL|ORCHESTRATOR_NO_NAMED_MODEL|SIDE_BY_SIDE_MENTION|SECTION_NOT_AGENT_CANDIDATE|TOOLS_REQUIRE_SELECTABLE_SECTION)|BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE/.test(code || ""))
    return { cause: "owner-choice-required",
      nextAction: "choose-section-or-model-manually" }
  if (/ARENA_SWITCH_(?:MID|PENDING)/.test(code || ""))
    return { cause: "state-unproven", nextAction: "check-site-tab-manually" }
  if (/IDENTITY_DRIFT/.test(code || ""))
    return { cause: "state-unproven", nextAction: "check-site-tab-manually" }
  // Unproven Arena state: a landed answer or a dispatched turn is
  // uncertain-dispatch (never resend); a pre-dispatch identity /
  // generating proof failure is state-unproven, checked in the tab.
  if (/_UNPROVEN(?:_|$)/.test(code || ""))
    return dispatched === true || /COMPLETION_UNPROVEN/.test(code)
      || (dispatched !== false && /GENERATING_UNPROVEN/.test(code))
      ? { cause: "uncertain-dispatch",
          nextAction: "do-not-resend-check-site-tab" }
      : { cause: "state-unproven", nextAction: "check-site-tab-manually" }
  if (gate === "cookie-entry")
    return { cause: "cookie-rejected", nextAction: "paste-own-site-cookie" }
  if (gate === "mapping")
    return { cause: "mapping-missing", nextAction: "update-site-mapping" }
  if (/MODEL_UNAVAILABLE|MODEL_NOT|MODEL_REQUIRED|MODEL_SELECTION_REQUIRED|ACCOUNT_MODEL_MISMATCH|PREFLIGHT_MODEL_MISMATCH/.test(code || ""))
    return { cause: "model-unavailable", nextAction: "choose-another-model" }
  // Exact-code overrides: the class alone named the wrong owner
  // step for these live connect/chat stops (reconnecting cannot fix
  // an invalid request; signing in cannot create a Google button on
  // a site that offers none; a cookie restart needs a reconnect,
  // not another paste).
  if (/GOOGLE_NOT_AVAILABLE/.test(code || ""))
    return { cause: "login-required", nextAction: "reconnect-website" }
  // Account-slot management codes name their exact owner step:
  // limits/queues unblock by finishing work, registry trust by
  // fixing local files, label/id conflicts by fixing the request.
  if (/^ACCOUNT_(?:AGENT_LIMIT|LEASE_LIMIT|LIMIT|LIMIT_REACHED|QUEUE_FULL)$/.test(code || ""))
    return { cause: "one-browser-blocked",
      nextAction: "finish-or-close-tab-manually" }
  if (/^ACCOUNT_(?:CONFIRM_REQUIRED|SELECTION_REQUIRED)$/.test(code || ""))
    return { cause: "owner-choice-required",
      nextAction: "enable-account-or-choose-another" }
  if (/^ACCOUNT_REGISTRY_(?:UNAVAILABLE|UNREADABLE|UNTRUSTED)$/.test(code || ""))
    return { cause: "local-files-untrusted",
      nextAction: "fix-local-file-permissions" }
  if (/^ACCOUNT_(?:OPERATION_FAILED|PACING_UNRESOLVED)$/.test(code || ""))
    return { cause: "diagnostics-failed",
      nextAction: "send-bug-monitor-file" }
  if (/^ACCOUNT_/.test(code || "")
    && !/^ACCOUNT_(?:DISABLED|NOT_FOUND|IDENTITY_REQUIRED|NOT_CONNECTED)$/
      .test(code))
    return { cause: "invalid-request", nextAction: "fix-request-and-retry" }
  if (/ACCOUNT_DISABLED/.test(code || ""))
    return { cause: "account-disabled", nextAction: "enable-account-or-choose-another" }
  if (/ACCOUNT_NOT_FOUND/.test(code || ""))
    return { cause: "account-not-found", nextAction: "enable-account-or-choose-another" }
  if (/ACCOUNT_IDENTITY_REQUIRED/.test(code || ""))
    return { cause: "account-model-identity-required", nextAction: "select-account-scoped-model" }
  if (/^(?:BROWSER_)?(?:ACCOUNT_NOT_CONNECTED|NOT_READY|CONNECT_FAILED|SIGN_IN_FAILED|SESSION_TAB_CLOSED|TAB_UNAVAILABLE|WINDOW_CLOSED|ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED|RUNTIME_CLOSED)$/.test(code || ""))
    return { cause: "not-connected", nextAction: "reconnect-website" }
  if (code === "COOKIE_IMPORT_RESTART_REQUIRED")
    return { cause: "cookie-rejected", nextAction: "reconnect-website" }
  // Codeless blocked particles: the stage itself is the diagnosis
  // (a challenge/Terms/uncertain-dispatch observation carries no
  // error code, and must not read as unknown/send-the-file).
  if (!code && ["challenge-seen", "verification-seen"].includes(stage))
    return { cause: "human-verification", nextAction: "solve-verification-in-site-tab" }
  if (!code && ["terms-seen", "terms-gate", "terms-gate-seen"].includes(stage))
    return { cause: "terms-required", nextAction: "accept-terms-manually-or-stop" }
  if (!code && ["dispatch-uncertain", "stall-timeout"].includes(stage))
    return { cause: "uncertain-dispatch", nextAction: "do-not-resend-check-site-tab" }
  switch (errorClass) {
    case "human-required": case "challenge":
      return { cause: "human-verification", nextAction: "solve-verification-in-site-tab" }
    case "login-required":
      return { cause: "login-required", nextAction: "sign-in-manually-in-site-tab" }
    case "google-not-available":
      return { cause: "login-required", nextAction: "reconnect-website" }
    case "quota-login":
      return { cause: "quota", nextAction: "sign-in-manually-in-site-tab" }
    case "rate-limit": case "rate-limited":
      return { cause: "rate-limit", nextAction: "wait-then-retry-manually" }
    case "access-denied":
      // Solve-verification only when a challenge was actually
      // observed; a bare 403/access refusal is a session/access
      // check in the tab, not a CAPTCHA that may not exist.
      return { cause: "access-denied", nextAction:
        challengeObserved === true || challengeKind === "visible-interactive"
          ? "solve-verification-in-site-tab" : "check-site-tab-manually" }
    case "one-browser":
      return { cause: "one-browser-blocked",
        nextAction: "finish-or-close-tab-manually" }
    case "site-refused":
      return { cause: "site-refused", nextAction: "wait-then-retry-manually" }
    case "network": case "navigation":
      return { cause: "network", nextAction: "check-network-or-proxy" }
    case "mapping-required": case "discovery": case "catalogue":
      if (/CATALOGUE_(?:UNAVAILABLE|EMPTY)/.test(code || ""))
        return { cause: "catalogue-empty",
          nextAction: "check-sign-in-and-refresh-models" }
      if (/CATALOGUE_AMBIGUOUS/.test(code || ""))
        return { cause: "catalogue-ambiguous",
          nextAction: "check-sign-in-and-refresh-models" }
      if (/CATALOGUE_INCOMPLETE/.test(code || ""))
        return { cause: "catalogue-incomplete",
          nextAction: "check-sign-in-and-refresh-models" }
      return { cause: /MODEL_UNAVAILABLE|MODEL_NOT/.test(code || "")
        ? "model-unavailable" : "mapping-missing",
        nextAction: /MODEL_UNAVAILABLE|MODEL_NOT/.test(code || "")
        ? "choose-another-model" : "update-site-mapping" }
    case "layout":
      return { cause: "layout-changed", nextAction: "update-site-mapping" }
    case "cookie-import":
      return { cause: "cookie-rejected", nextAction: "paste-own-site-cookie" }
    case "uncertain":
      return { cause: "uncertain-dispatch", nextAction: "do-not-resend-check-site-tab" }
    case "guard": case "tool": case "arena-section": case "section":
    case "identity": case "model-test":
      return { cause: "tool-guard", nextAction: "send-bug-monitor-file" }
    case "transient": case "timeout":
      // Queue/busy/capacity/sign-in timeouts precede any dispatch;
      // a response timeout with unknown dispatch may already be on
      // the site, so only proven-undispatched may advise a retry.
      return { cause: "timeout", nextAction:
        /QUEUE|BUSY|CAPACITY|SIGN_IN_TIMEOUT|SIGN_IN_IN_PROGRESS/.test(code || "")
          || dispatched === false
          ? "wait-then-retry-manually" : "do-not-resend-check-site-tab" }
    case "launch":
      return { cause: "launch-failed", nextAction: "install-or-configure-browser" }
    case "terms-required": case "terms-gate": case "terms-human-choice":
      return { cause: "terms-required", nextAction: "accept-terms-manually-or-stop" }
    case "cancelled":
      return { cause: "cancelled", nextAction: "none" }
    case "invalid-request":
      return { cause: "invalid-request", nextAction: "fix-request-and-retry" }
    case "conversation-state":
      if (/CHECKPOINT_(?:CORRUPT|INVALID)/.test(code || ""))
        return { cause: "checkpoint-corrupt", nextAction: "start-new-conversation" }
      if (/CHECKPOINT_EXPIRED/.test(code || ""))
        return { cause: "checkpoint-expired", nextAction: "start-new-conversation" }
      if (/CONVERSATION_CLOSED/.test(code || ""))
        return { cause: "conversation-closed", nextAction: "start-new-conversation" }
      if (/COMPOSER_NOT_EMPTY|CHAT_NOT_EMPTY/.test(code || ""))
        return { cause: "composer-draft-present", nextAction: "clear-composer-draft-manually" }
      if (/DISCOVERY_WOULD_DISTURB/.test(code || ""))
        return { cause: "state-unproven", nextAction: "finish-or-close-tab-manually" }
      return { cause: "state-unproven", nextAction: "check-site-tab-manually" }
    case "not-connected":
      return { cause: "not-connected", nextAction: "reconnect-website" }
    case "model-unavailable":
      return { cause: "model-unavailable", nextAction: "choose-another-model" }
    case "site-error":
      return { cause: "site-error", nextAction: "wait-then-retry-manually" }
    case "response-invalid":
      return { cause: "response-invalid",
        nextAction: "reload-extension-and-retry" }
    case "bridge":
      return { cause: "bridge-failed",
        nextAction: "open-browser-with-extension" }
    case "monitor":
      return { cause: "diagnostics-failed",
        nextAction: "fix-local-file-permissions" }
    case "operation-failed": case "doctor":
      return { cause: "diagnostics-failed",
        nextAction: "send-bug-monitor-file" }
    case "inspector":
      return { cause: "inspector-stop",
        nextAction: "check-site-tab-manually" }
    default:
      return { cause: "unknown", nextAction: "send-bug-monitor-file" }
  }
}
export const BUG_SECTIONS = Object.freeze([...SECTIONS])
export const BUG_OUTCOMES = Object.freeze([
  "blocked", "fail-closed", "not-reached", "observed", "stopped",
  "cancelled", "timeout", "succeeded", "failed"
])
const DETAIL_OUTCOMES = new Set([...BUG_OUTCOMES,
  "ok", "error", "uncertain", "dispatched", "busy", "landed", "complete",
  "refused", "challenge", "site-refused", "login-required",
  "human-choice-required",
  "repair-dispatched", "completed", "unknown"])
const STALL_SHAPES = new Set(["busy-no-answer", "ended-no-answer",
  "no-generation-no-answer", "answer-landed-busy", "answer-landed-unstable"])
// Turn diagnosis (Duck live stall 2026-12-20): DOM counts alone could
// not separate a site HTTP refusal of the chat POST from a 200 stream
// that never yields a token or from no chat request at all. Closed
// enum + status/counts only; no URL, query, header or body field.
const DIAGNOSES = new Set(["site-http-refusal", "stream-no-token",
  "chat-request-failed", "no-chat-request", "heading-only",
  "answer-partial", "terms-gate", "quota-login", "challenge", "session-not-accepted",
  "marker-drift", "fake-completion", "unknown"])
// Arena signed-in evidence (2026-12-20) exposed monitor gaps: the
// route actually observed (/text vs the anonymous /text/direct
// alias), the lifecycle phase, section-switch from/to, and the
// first-send Terms gate had no field, so a Terms stop or a switch
// refusal read as a generic failure. Closed enums only: a raw path
// or query can never land here.
const ROUTES = new Set(["home", "direct", "text", "text-direct",
  "side-by-side", "agent", "code", "search", "auto", "image", "video",
  "chat", "catalogue", "other", "unknown"])
const PHASES = new Set(["connect", "discovery", "pre-dispatch",
  "dispatch", "generating", "completion", "tool-loop",
  "section-switch", "terms-gate", "challenge", "quota-gate",
  "inspector", "unknown"])
const TERMS_OUTCOMES = new Set(["seen", "accepted-by-owner",
  "declined", "blocked", "not-seen", "unknown"])
// Site gates observed in live evidence, as closed enums only (no
// page text, email, trial/terms content or challenge payload):
// AskAI trial/email offer, Infinall Terms + Cloudflare, G4F
// first-visit dialog, T3 signed-in picker + hCaptcha challenge,
// Arena Terms/Cloudflare, Gemma guest quota. A gate is always a
// human stop: never bypassed, automated or resent around.
const GATES = new Set(["askai-trial", "infinall-terms",
  "infinall-cloudflare", "g4f-dialog", "t3-picker", "t3-challenge",
  "arena-terms", "arena-cloudflare", "gemma-quota", "duck-challenge", "deepseek-login",
  "deepseek-quota",
  "google-sign-in", "cookie-entry", "mapping", "existing-browser", "unknown"])
const GATE_SIGNALS = new Set(["trial-offer", "email-offer",
  "terms-dialog", "cloudflare-challenge", "consent-dialog",
  "language-dialog", "panel-dialog", "picker-trigger",
  "picker-options", "hcaptcha-render-timeout", "failed-toast",
  "busy-then-failed", "no-reply", "quota-banner", "unknown"])
const GATE_OUTCOMES = new Set(["observed", "blocked", "stopped",
  "cleared-by-owner", "not-reached", "unknown"])
const GUARD_REASONS = new Set(["prose-action-claim", "marker-drift",
  "prose-instead-of-call", "multiple-calls", "malformed-envelope",
  "truncated-envelope", "loop-guidance", "loop-detected",
  "schema-escalated", "schema-invalid", "guard-error",
  "tool-definition-missing", "step-budget", "unknown"])
const DRIFT_KINDS = new Set(["fullwidth-brackets", "smart-brackets",
  "html-escaped-brackets", "zero-width-inside-marker",
  "fullwidth-underscore", "lowercase-marker", "hyphenated-marker",
  "spaced-marker", "padded-marker", "single-brackets",
  "fenced-envelope", "inline-code-envelope", "missing-close-slash",
  "prose-around-envelope", "marker-typo", "fullwidth-letters",
  "fullwidth-slash", "mixed-brackets", "near-marker",
  "indented-envelope", "dotted-marker", "missing-open-marker",
  "confusable-marker", "wrong-brackets", "truncated-marker",
  "swapped-marker", "slash-separated-marker"])
function guardOf(source, error) {
  const raw = plain(source.guard) ? source.guard
    : plain(error?.guardDecision) ? error.guardDecision : null
  if (!raw) return null
  // Bounded scans: a hostile/huge array must not stall the hot path
  // the monitor observes (1M unsafe button labels took seconds).
  const claims = Array.isArray(raw.claims) ? raw.claims.slice(0, 64) : []
  const languages = [...new Set(claims.map((c) => c?.language)
    .filter((l) => l === "en" || l === "fa"))]
  const categories = claims.map((c) => c?.category)
  const driftKinds = [...new Set(
    (Array.isArray(raw.drift?.kinds) ? raw.drift.kinds
      : Array.isArray(raw.driftKinds) ? raw.driftKinds : [])
      .slice(0, 64)
      .filter((kind) => DRIFT_KINDS.has(kind)))].slice(0, 8)
  const guard = {
    reason: GUARD_REASONS.has(raw.reason) ? raw.reason : null,
    action: ["accept", "allow", "repair", "stop", "warn"].includes(raw.action)
      ? raw.action : null,
    // Fake-completion language/category only; the claim text itself
    // has no field.
    language: languages.length > 1 ? "mixed" : languages[0] ?? null,
    claimCategory: ["completion", "test-result", "action"]
      .find((category) => categories.includes(category)) ?? null,
    driftKinds,
    attempt: intOrNull(raw.attempt, 1000)
  }
  for (const key of Object.keys(guard))
    if (guard[key] === null || (Array.isArray(guard[key]) && !guard[key].length))
      delete guard[key]
  return Object.keys(guard).length ? guard : null
}
const TURN_MODES = new Set(["fast", "reasoning", "thinking", "other"])
const TOOL_STAGES = new Set(["host", "tool-result", "final-confirmation",
  "guard-repair", "marker-repair", "ack-repair", "chunk-part", "chunk-final",
  "chunk-completion", "probe", "unknown"])
const AUTH_PATHS = new Set(["browser", "google", "cookies", "cookie-paste", "inspector"])
// LOGIN_REQUIRED/quota sub-cause evidence (closed enum, never page
// text), shared with the extension bridge authState field.
export const BUG_AUTH_STATES = Object.freeze(["guest-quota",
  "quota-limit", "login-wall", "password-form", "sign-in-control",
  "sign-in-page", "session-expired", "off-origin-redirect"])
const AUTH_STATES = new Set(BUG_AUTH_STATES)
// Closed enums for mapping/challenge diagnosis: control names and
// challenge shapes only, never selector or page text. An invisible
// token challenge (T3 hCaptcha) has no widget a human can solve, so
// it must never be recorded or guided as a visible CAPTCHA.
export const BUG_MISSING_CONTROLS = Object.freeze(["composer", "send", "newChat",
  "assistant", "turn", "turnAnswer", "busy", "done", "busy or done", "error",
  "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute"])
export const BUG_CHALLENGE_KINDS = Object.freeze([
  "visible-interactive", "invisible-token", "unknown"])
const MISSING_CONTROLS = new Set(BUG_MISSING_CONTROLS)
const CHALLENGE_KINDS = new Set(BUG_CHALLENGE_KINDS)
// Arena inspector context: route/phase are closed enums (never a
// URL or free text) and counts are bounded allowlisted integers.
const ARENA_ROUTES = new Set(["home", "direct", "text", "code", "side",
  "side-by-side", "agent", "search", "auto", "image", "video", "other"])
const ARENA_PHASES = new Set(["menu-open", "picker-open", "terms-gate",
  "generating", "done", "followup-ready", "between-tool-turns",
  "awaiting-tool-result", "marker-repair", "guard-repair", "ack-repair",
  "dispatched-uncertain", "unknown"])
const ARENA_COUNT_KEYS = ["menuCount", "optionCount", "selectedCount",
  "triggerCount", "mentionCount", "pickerCount", "filterCount",
  "unknownMenuCount"]
// Inspector evidence enums: route *templates* (conversation ids are
// already replaced by the inspector; a raw route never matches) and
// lifecycle phases. Closed sets only — free text has no field here.
const ROUTE_TEMPLATES = new Set([
  "/", "/direct", "/text", "/text/direct", "/side-by-side", "/agent", "/code",
  "/image/direct", "/video", "/search/direct",
  "/c/:id", "/chat/:id", "/conversation/:id", "/direct/:id", "/text/:id",
  "/code/:id", "/side-by-side/:id", "/other"
])
const INSPECTOR_PHASES = new Set([
  "terms-gate", "generating", "menu-open", "completed", "idle", "unknown"
])
const WINDOW_STATES = new Set(["not-opened", "open-preserved", "closed", "unknown"])
const PROFILE_STATES = new Set(["not-created", "preserved", "removed", "unknown"])
const SEVERITIES = new Set(["info", "warning", "error"])
// Existing-browser bridge diagnosis (extension popup lane): when a
// bridge command/reply is refused, the exact command and the exact
// rejected field are closed enums, never free text. The field list
// is every field a bridge command/reply may legitimately carry plus
// the client annotation fields; anything else records only
// "unknown-field", so a hostile or secret-shaped key name has no
// field to leak through.
export const BUG_BRIDGE_COMMANDS = Object.freeze([
  "ping", "open-site", "site-state", "discover-models", "chat-turn",
  "popup-status", "popup-export"])
export const BUG_BRIDGE_FIELDS = Object.freeze([
  "type", "requestId", "ok", "siteId", "tabId", "windowId", "origin",
  "state", "created", "error", "session", "guidance", "models",
  "text", "dispatched", "extensionId", "extensionVersion",
  "hostVersion", "contentExtensionVersion", "clientVersion",
  "contentVersionSkew", "versionSkew", "identityMismatch",
  "expectedExtensionId", "model", "label", "value", "prompt",
  "timeoutMs", "field", "unknown-field", "errorStage", "authState",
  "quotaGate"])
const BRIDGE_COMMANDS = new Set(BUG_BRIDGE_COMMANDS)
// Inner control stage of a layout/catalogue failure (extension
// errorStage / isolated layoutError), recorded beside the outer
// operation stage so one bundle names which control broke.
const INNER_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "composer", "catalogue-validate", "send", "model-picker", "new-chat"])
const BRIDGE_FIELDS = new Set(BUG_BRIDGE_FIELDS)
const IDENTITY_FIELDS = new Set([
  "x-maxrouter-conversation-id",
  "x-opencode-session", "x-opencode-session-id", "conversation_id",
  "x-maxrouter-agent-scope"
])
const BUTTON_TOKEN = /^[\p{L}\p{N}][\p{L}\p{N} ._+/-]{0,39}$/u
const boolOrNull = (value) => typeof value === "boolean" ? value : null
const intOrNull = (value, max) => Number.isInteger(value) && value >= 0 && value <= max ? value : null
export function safeBugModelLabel(value) {
  return safeToken(value, 64)
}
export function classifyBugCode(code) {
  if (!codeShapeOk(code))
    return { errorClass: code == null ? "none" : "unknown", httpStatus: null }
  const http = httpStatusOfCode(code)
  if (SUCCESS_CODES.has(code)) return { errorClass: "none", httpStatus: null }
  if (/QUOTA/.test(code)) return { errorClass: "quota-login", httpStatus: http }
  if (code === "ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    return { errorClass: "terms-human-choice", httpStatus: null }
  if (/TERMS_GATE/.test(code)) return { errorClass: "terms-gate", httpStatus: null }
  if (/TERMS/.test(code)) return { errorClass: "terms-required", httpStatus: http }
  if (/(ACCESS_DENIED|HTTP_403)/.test(code)) return { errorClass: "access-denied", httpStatus: 403 }
  if (/(RATE_LIMITED|HTTP_429)/.test(code)) return { errorClass: "rate-limited", httpStatus: 429 }
  if (http !== null && http >= 400 && http < 500 && http !== 401)
    return { errorClass: "site-refused", httpStatus: http }
  if ((http !== null && http >= 500) || /HTTP_5XX|SITE_ERROR|SITE_UNAVAILABLE/.test(code))
    return { errorClass: "site-error", httpStatus: http }
  if (/HTTP_4XX/.test(code)) return { errorClass: "site-refused", httpStatus: null }
  // Same uncertain family classifyBugError names: a detail-only
  // particle (no error object) carrying TURN_UNCERTAIN /
  // AMBIGUOUS_RESPONSE / *_UNPROVEN must derive the
  // uncertain-dispatch cause, never unknown/send-the-file. Before
  // MODEL_TEST_ so an unproven model test is uncertain first.
  if (code === "BROWSER_TURN_UNCERTAIN" || code === "BROWSER_AMBIGUOUS_RESPONSE"
    || (/_UNCERTAIN(?:_|$)/.test(code) && /TURN|SWITCH/.test(code))
    || /_UNPROVEN(?:_|$)/.test(code))
    return { errorClass: "uncertain", httpStatus: null }
  if (/PROSE_ACTION_CLAIM|MARKER_DRIFT|AGENT_LOOP|AGENT_GUARD|AGENT_STEP/.test(code))
    return { errorClass: "guard", httpStatus: http }
  if (code === "EXISTING_BROWSER_RESPONSE_INVALID"
      || code === "BROWSER_RESPONSE_INVALID")
    return { errorClass: "response-invalid", httpStatus: null }
  if (code.startsWith("MODEL_TEST_")) return { errorClass: "model-test", httpStatus: http }
  if (/(LOGIN_REQUIRED|HTTP_401|ARENA_ORIGIN_REQUIRED|SESSION_EXPIRED)/.test(code))
    return { errorClass: "login-required", httpStatus: /(HTTP_401|^BROWSER_LOGIN_REQUIRED$)/.test(code) ? 401 : null }
  if (/TERMS_GATE/.test(code)) return { errorClass: "terms-gate", httpStatus: null }
  if (/(CAPTCHA|CHALLENGE)/.test(code)) return { errorClass: "challenge", httpStatus: null }
  if (/TERMS.*HUMAN_CHOICE|HUMAN_CHOICE.*TERMS/.test(code))
    return { errorClass: "terms-human-choice", httpStatus: null }
  if (/MAPPING_REQUIRED/.test(code)) return { errorClass: "mapping-required", httpStatus: null }
  if (/^COOKIE_/.test(code)) return { errorClass: "cookie-import", httpStatus: null }
  if (/GOOGLE_NOT_AVAILABLE/.test(code)) return { errorClass: "google-not-available", httpStatus: null }
  if (code.startsWith("ONE_BROWSER_") || code === "BROWSER_WINDOW_TAB_CAP")
    return { errorClass: "one-browser", httpStatus: null }
  if (code === "BROWSER_STALL_PAUSED_RESUMABLE")
    return { errorClass: "human-required", httpStatus: null }
  if (CHECKPOINT_CODE.test(code))
    return { errorClass: "conversation-state", httpStatus: null }
  if (COMPACTION_CODE.test(code) || code === "BROWSER_ONLY_POLICY")
    return { errorClass: "invalid-request", httpStatus: null }
  if (CONNECTIONS_CODE.test(code))
    return { errorClass: "not-connected", httpStatus: null }
  if (code === "BROWSER_TAB_RELOAD_REQUIRED")
    return { errorClass: "not-connected", httpStatus: null }
  if (RESPONSE_INVALID_CODE.test(code))
    return { errorClass: "response-invalid", httpStatus: null }
  if (BRIDGE_CODE.test(code))
    return { errorClass: "bridge", httpStatus: null }
  if (code === "EXISTING_BROWSER_STATE_UNKNOWN")
    return { errorClass: "conversation-state", httpStatus: null }
  if (MONITOR_UNSAFE_CODE.test(code))
    return { errorClass: "monitor", httpStatus: null }
  if (OPERATION_FAILED_CODE.test(code))
    return { errorClass: "operation-failed", httpStatus: null }
  if (LAUNCH_ENV_CODE.test(code))
    return { errorClass: "launch", httpStatus: null }
  if (INSPECTOR_CODE.test(code))
    return { errorClass: "inspector", httpStatus: null }
  if (code === "BROWSER_FLOW_SITE_NOT_REVIEWED")
    return { errorClass: "discovery", httpStatus: null }
  if (code === "BROWSER_CURRENT_MODEL_AMBIGUOUS")
    return { errorClass: "identity", httpStatus: null }
  if (code === "BROWSER_DIAGNOSTIC_DEADLINE")
    return { errorClass: "transient", httpStatus: null }
  if (code === "BROWSER_DOCTOR_FAILED")
    return { errorClass: "doctor", httpStatus: null }
  if (code === "MODEL_CAPABILITIES_MISMATCH")
    return { errorClass: "model-unavailable", httpStatus: null }
  if (STATE_UNPROVEN_CODE.test(code))
    return { errorClass: "conversation-state", httpStatus: null }
  if (ARENA_INVALID_CODE.test(code))
    return { errorClass: "invalid-request", httpStatus: null }
  if (code === "BROWSER_WINDOW_QUEUE_ABORTED"
    || code === "ARENA_STOP_OWNER_REQUESTED")
    return { errorClass: "cancelled", httpStatus: null }
  if (code === "BROWSER_RUNTIME_CLEANUP_PENDING")
    return { errorClass: "transient", httpStatus: null }
  if (NOT_CONNECTED_CODE.test(code) || code === "BROWSER_RUNTIME_CLOSED")
    return { errorClass: "not-connected", httpStatus: null }
  if (MODEL_UNAVAILABLE_CODE.test(code))
    return { errorClass: "model-unavailable", httpStatus: null }
  if (EXISTING_INVALID_CODE.test(code))
    return { errorClass: "invalid-request", httpStatus: null }
  if (/IDENTITY/.test(code)) return { errorClass: "identity", httpStatus: null }
  if (REQUEST_INVALID_CODE.test(code)) return { errorClass: "invalid-request", httpStatus: null }
  if (STATE_CODE.test(code)) return { errorClass: "conversation-state", httpStatus: null }
  if (code === "BROWSER_SIGN_IN_IN_PROGRESS") return { errorClass: "transient", httpStatus: null }
  if (code === "BROWSER_RUNTIME_CLOSED"
    || /^EXISTING_BROWSER_(?:NOT_CONNECTED|CLIENT_GONE|NOT_SET_UP|TAB_FAILED|UNAUTHORIZED|IPC_)/.test(code))
    return { errorClass: "not-connected", httpStatus: null }
  // Tool-bridge codes are tool-guard particles, not unknown (and a
  // pending-tool-call switch stop is tool before it is section),
  // matching classifyBugError.
  if (code.includes("TOOL")) return { errorClass: "tool", httpStatus: null }
  if (/(SECTION|ROUTER|SWITCH|ROUTING)/.test(code)) return { errorClass: "section", httpStatus: null }
  if (NETWORK_CODES.has(code)) return { errorClass: "network", httpStatus: null }
  if (/NAVIGATION|SITE_UNAVAILABLE|HTTP_4XX|HTTP_5XX/.test(code)) return { errorClass: "navigation", httpStatus: null }
  if (/LAYOUT/.test(code)) return { errorClass: "layout", httpStatus: null }
  if (/(CATALOGUE|MODEL_)/.test(code)) return { errorClass: "catalogue", httpStatus: null }
  if (/CANCELLED/.test(code)) return { errorClass: "cancelled", httpStatus: null }
  if (/TIMEOUT|BUSY|CAPACITY/.test(code)) return { errorClass: "timeout", httpStatus: null }
  if (/(LAUNCH|PROFILE)/.test(code)
    || /^INVALID_BROWSER_(EXECUTABLE|CHANNEL|ENV_PATH|OPTIONS)$/.test(code))
    return { errorClass: "launch", httpStatus: null }
  if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED")
    return { errorClass: "discovery", httpStatus: null }
  if (code.startsWith("INVALID_") || code.includes("UNSUPPORTED"))
    return { errorClass: "invalid-request", httpStatus: null }
  // Align classifyBugError: Arena guide/capture/surface outcome
  // codes are arena-section particles, never unknown.
  if (code.includes("ARENA") || code.includes("SECTION"))
    return { errorClass: "arena-section", httpStatus: null }
  return { errorClass: "unknown", httpStatus: null }
}
function detailOf(value, error, errorCode = null, context = {}) {
  const source = plain(value) ? value : {}
  const loop = plain(source.toolLoop) ? source.toolLoop : {}
  const observedSource = plain(source.observed) ? source.observed : null
  const observed = observedSource ? {
    composer: boolOrNull(observedSource.composer), send: boolOrNull(observedSource.send),
    newChat: boolOrNull(observedSource.newChat), picker: boolOrNull(observedSource.picker),
    modelSelect: boolOrNull(observedSource.modelSelect),
    assistant: boolOrNull(observedSource.assistant),
    done: boolOrNull(observedSource.done), error: boolOrNull(observedSource.error)
  } : null
  const buttons = []
  if (Array.isArray(source.buttons)) for (const label of source.buttons.slice(0, 64)) {
    if (typeof label !== "string") continue
    const token = label.trim().replace(/\s+/g, " ")
    const safe = safeToken(token, 40)
    if (safe && BUTTON_TOKEN.test(safe) && !buttons.includes(safe)) buttons.push(safe)
    if (buttons.length >= 12) break
  }
  const turnKey = typeof source.turnKey === "string" && /^[0-9a-f]{16}$/.test(source.turnKey)
    ? source.turnKey
    : typeof source.turn === "string" && /^[0-9a-f-]{36}$/.test(source.turn)
      ? createHash("sha256").update(source.turn).digest("hex").slice(0, 16) : null
  const code = codeShapeOk(source.code) ? source.code : null
  // The real error code outranks a caller-claimed detail code/status:
  // a rate-limit failure can never be relabelled 403 by its detail.
  const classified = classifyBugCode(errorCode ?? code)
  const quotaGateValue = ["guest", "limit"].includes(source.quotaGate)
    ? source.quotaGate
    : ["guest", "limit"].includes(error?.quotaGate) ? error.quotaGate
    : source.guestQuotaGate === true || error?.guestQuotaGate === true
      ? "guest" : null
  // Gemma's quota banner is a named site gate (gemma-quota), exactly
  // like DeepSeek's login gate: derive it from the closed-enum quota
  // fields the turn actually observed, so a quota stop never reads
  // as a generic chat failure with no gate. An explicit caller gate
  // always wins; another site never gains Gemma's gate.
  const gateValue = GATES.has(source.gate) ? source.gate
    : context.site === "gemma" && quotaGateValue
        && !["succeeded", "started"].includes(context.outcome)
      ? "gemma-quota"
    : context.site === "deepseek" && quotaGateValue
        && !["succeeded", "started"].includes(context.outcome)
      ? "deepseek-quota"
    : context.site === "deepseek"
      && ["connect", "discovery"].includes(context.operation)
      && (errorCode ?? code) === "BROWSER_LOGIN_REQUIRED"
      ? "deepseek-login" : null
  const challengeKindValue = CHALLENGE_KINDS.has(source.challengeKind)
    ? source.challengeKind
    : CHALLENGE_KINDS.has(error?.challengeKind) ? error.challengeKind : null
  const authStateValue = AUTH_STATES.has(source.authState)
    ? source.authState
    : AUTH_STATES.has(error?.authState) ? error.authState : null
  const causeNext = causeNextOf({
    errorClass: context.errorClass ?? classified.errorClass,
    code: errorCode ?? code, gate: gateValue, quotaGate: quotaGateValue,
    outcome: context.outcome, dispatched: context.dispatched,
    stage: context.stage ?? null, challengeKind: challengeKindValue,
    gateSignal: GATE_SIGNALS.has(source.gateSignal) ? source.gateSignal : null,
    termsGate: source.termsGate === true ? true : null,
    challengeObserved: typeof context.challengeObserved === "boolean"
      ? context.challengeObserved
      : error?.challengeWaiting === true ? true : null,
    authState: authStateValue })
  const full = {
    seq: intOrNull(source.seq, 100_000),
    // Global order inside the one canonical timeline, assigned by
    // the append path under the file lock (authoritative), plus the
    // flow hash linking connect -> discovery -> chat particles of
    // one user action. Hash-only: no profile/conversation identity.
    globalSeq: Number.isInteger(source.globalSeq)
      && source.globalSeq >= 1 && source.globalSeq < 100_000_000
      ? source.globalSeq : null,
    flowKey: typeof source.flowKey === "string" && /^[0-9a-f]{16}$/.test(source.flowKey)
      ? source.flowKey : null,
    cause: causeNext.cause,
    nextAction: causeNext.nextAction,
    turnKey,
    stepOutcome: DETAIL_OUTCOMES.has(source.stepOutcome) ? source.stepOutcome
      : DETAIL_OUTCOMES.has(source.outcome) ? source.outcome : null,
    stallShape: STALL_SHAPES.has(source.stallShape) ? source.stallShape : null,
    // A proven Gemma guest-quota gate outranks the network-shape
    // diagnosis (a pre-submit quota stop has no chat POST, which
    // otherwise misreads as no-chat-request).
    diagnosis: gateValue === "gemma-quota" && quotaGateValue === "guest"
      ? "quota-login"
      : context.site === "deepseek"
        && ["cookies", "cookie-paste"].includes(source.authPath)
        && (errorCode ?? code) === "BROWSER_LOGIN_REQUIRED"
        ? "session-not-accepted"
      : DIAGNOSES.has(source.diagnosis) ? source.diagnosis
      : DIAGNOSES.has(error?.diagnosis) ? error.diagnosis : null,
    mode: TURN_MODES.has(source.mode) ? source.mode : null,
    busy: boolOrNull(source.busy),
    sawBusy: boolOrNull(source.sawBusy),
    composerCleared: boolOrNull(source.composerCleared),
    timeoutMs: intOrNull(source.timeoutMs, 86_400_000),
    buttons,
    // Only a true guest gate is recorded: every chat error used to
    // carry guestQuotaGate=false, which read as a checked-and-clear
    // claim on sites/turns that never checked Gemma quota at all.
    guestQuotaGate: source.guestQuotaGate === true || error?.guestQuotaGate === true
      ? true : null,
    browserClass: ["chrome", "msedge", "bundled-chromium", "custom-executable"]
      .includes(source.browserClass) ? source.browserClass : null,
    effectiveChannel: ["chrome", "msedge", "chromium"]
      .includes(source.effectiveChannel) ? source.effectiveChannel : null,
    quotaGate: quotaGateValue,
    authState: authStateValue,
    toolLoop: {
      stage: TOOL_STAGES.has(loop.stage) ? loop.stage : null,
      outcome: DETAIL_OUTCOMES.has(loop.outcome) ? loop.outcome : null
    },
    authPath: AUTH_PATHS.has(source.authPath) ? source.authPath : null,
    // One route/phase field, union of the monitor, Arena inspector
    // and lifecycle closed enums (duplicate keys silently dropped
    // picker-open/menu-open phases in integration).
    route: ROUTES.has(source.route) || ARENA_ROUTES.has(source.route) ? source.route : null,
    routeTemplate: ROUTE_TEMPLATES.has(source.routeTemplate) ? source.routeTemplate : null,
    phase: PHASES.has(source.phase) || ARENA_PHASES.has(source.phase)
      || INSPECTOR_PHASES.has(source.phase) ? source.phase : null,
    arenaCounts: (() => {
      if (!plain(source.arenaCounts) && !plain(source.counts)) return null
      const counts = {}
      for (const key of ARENA_COUNT_KEYS) {
        const value = source.arenaCounts?.[key] ?? source.counts?.[key]
        if (Number.isInteger(value) && value >= 0 && value <= 100_000)
          counts[key] = value
      }
      return Object.keys(counts).length ? counts : null
    })(),
    googleReached: boolOrNull(source.googleReached),
    windowState: WINDOW_STATES.has(source.windowState) ? source.windowState : null,
    profileState: PROFILE_STATES.has(source.profileState) ? source.profileState : null,
    severity: SEVERITIES.has(source.severity) ? source.severity : null,
    // A banner-derived quota gate observed no HTTP response:
    // deriving 429 (or 401) from the code name alone invents a
    // status the site never sent. An explicitly observed status
    // still records; without a quota gate the code-derived
    // status stands (real HTTP refusals name their code).
    httpStatus: quotaGateValue
      ? (Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599
          ? error.httpStatus
          : Number.isInteger(source.httpStatus) && source.httpStatus >= 100 && source.httpStatus <= 599
            ? source.httpStatus : null)
      : classified.httpStatus
        ?? (Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599
          ? error.httpStatus
          : Number.isInteger(source.httpStatus) && source.httpStatus >= 100 && source.httpStatus <= 599
            ? source.httpStatus : null),
    detailRule: stageShapeOk(source.detailRule) && source.detailRule.length <= 32
      && !SECRETISH.test(source.detailRule) ? source.detailRule : null,
    observed: observed && Object.values(observed).some((entry) => entry !== null) ? observed : null,
    missingControls: Array.isArray(source.missingControls)
      ? [...new Set(source.missingControls.slice(0, 64)
          .filter((entry) => MISSING_CONTROLS.has(entry)))]
        .slice(0, BUG_MISSING_CONTROLS.length) : null,
    challengeKind: challengeKindValue,
    breadcrumbs: Array.isArray(source.breadcrumbs)
      ? source.breadcrumbs.slice(-64)
          .filter((entry) => BUG_STEPS.includes(entry)).slice(-5) : [],
    dedupe: source.dedupe === true,
    repeatCount: source.dedupe === true
      ? intOrNull(source.repeatCount, 100_000) || 1 : 1,
    fingerprint: validFingerprint(source.fingerprint) ? source.fingerprint : null,
    fromSection: enumValue(source.fromSection, SECTIONS),
    toSection: enumValue(source.toSection, SECTIONS),
    termsGate: boolOrNull(source.termsGate),
    termsOutcome: TERMS_OUTCOMES.has(source.termsOutcome) ? source.termsOutcome : null,
    // DeepSeek has no guest chat: a login-required connect/discovery
    // stop IS the deepseek-login gate, even when the caller recorded
    // only the code (connect-confirm/discovery paths). Derived from
    // closed enums only; an explicit caller gate always wins, and
    // chat/other sites never gain this gate by derivation.
    gate: gateValue,
    gateSignal: GATE_SIGNALS.has(source.gateSignal) ? source.gateSignal
      : ["gemma-quota", "deepseek-quota"].includes(gateValue) ? "quota-banner" : null,
    gateOutcome: GATE_OUTCOMES.has(source.gateOutcome) ? source.gateOutcome
      : ["gemma-quota", "deepseek-quota"].includes(gateValue) ? "blocked"
      : context.site === "deepseek"
        && ["connect", "discovery"].includes(context.operation)
        && (errorCode ?? code) === "BROWSER_LOGIN_REQUIRED"
        && !GATES.has(source.gate) ? "blocked" : null,
    guard: guardOf(source, error),
    // Bridge command + exact rejected field (closed enums above);
    // an error object carrying the validator's field is read the
    // same way, so either caller shape names the same field.
    // Exact identity field behind a BROWSER_INVALID_CONVERSATION
    // refusal (closed enum of field names only, never a value), so
    // a host-shape identity bug names its field in the timeline.
    identityField: IDENTITY_FIELDS.has(source.identityField)
      ? source.identityField
      : IDENTITY_FIELDS.has(error?.identityField) ? error.identityField : null,
    bridgeCommand: BRIDGE_COMMANDS.has(source.bridgeCommand)
      ? source.bridgeCommand : null,
    innerStage: INNER_STAGES.has(source.innerStage)
      ? source.innerStage
      : INNER_STAGES.has(error?.innerStage) ? error.innerStage : null,
    bridgeField: BRIDGE_FIELDS.has(source.bridgeField)
      ? source.bridgeField
      : BRIDGE_FIELDS.has(error?.validationField)
        ? error.validationField
        : BRIDGE_FIELDS.has(error?.field) ? error.field : null,
    // Peer versions where known (two-number or "unknown" only), so
    // a version-skew failure names every copy in the particle.
    extensionVersion: VERSION.test(source.extensionVersion || "")
      || source.extensionVersion === "unknown"
      ? source.extensionVersion : null,
    hostVersion: VERSION.test(source.hostVersion || "")
      || source.hostVersion === "unknown" ? source.hostVersion : null,
    clientVersion: VERSION.test(source.clientVersion || "")
      || source.clientVersion === "unknown"
      ? source.clientVersion : null,
    // Closed-enum sign-in state where the caller observed it, so a
    // login-required particle says signed-out vs guest-quota vs
    // signed-in-but-refused instead of one generic bucket.
    authState: AUTH_STATES.has(source.authState) || SESSION_AUTH_STATES.has(source.authState) ? source.authState
      : AUTH_STATES.has(error?.authState) || SESSION_AUTH_STATES.has(error?.authState) ? error.authState : null,
    // Synthetic monitor self-test marker: proves recording works end
    // to end; excluded from verdicts and failure/success tallies.
    selfTest: source.selfTest === true ? true : null,
    rootCause: null, causeChain: null, evidence: null,
    dispatchedState: null
  }
  // Cause chain + evidence completeness (derived, closed enums only):
  // every failure names its root cause, the contributing stage chain
  // and whether the turn was dispatched, plus which evidence fields
  // are present/missing and the one action that completes evidence.
  if (!["succeeded", "started"].includes(context.outcome)) {
    full.rootCause = causeNext.cause
    full.dispatchedState = context.dispatched === true ? "dispatched"
      : context.dispatched === false ? "not-dispatched" : "unknown"
    full.causeChain = {
      rootCause: causeNext.cause,
      stage: stageShapeOk(context.stage) ? context.stage : "unknown",
      innerStage: full.innerStage ?? null,
      validationField: full.bridgeField ?? null,
      identityField: full.identityField ?? null,
      authState: full.authState ?? null,
      quotaGate: full.quotaGate ?? null,
      gate: full.gate ?? null,
      dispatchedState: full.dispatchedState
    }
    const present = []
    const has = (field, ok) => { if (ok) present.push(field) }
    has("error-code", Boolean(errorCode ?? code))
    has("stage", stageShapeOk(context.stage) && context.stage !== "unknown")
    has("inner-stage", Boolean(full.innerStage))
    has("validation-field", Boolean(full.bridgeField))
    has("identity-field", Boolean(full.identityField))
    has("auth-state", Boolean(full.authState))
    has("quota-gate", Boolean(full.quotaGate))
    has("gate", Boolean(full.gate))
    has("http-status", Number.isInteger(full.httpStatus))
    has("dispatched-state", full.dispatchedState !== "unknown")
    has("extension-version", Boolean(full.extensionVersion)
      && full.extensionVersion !== "unknown")
    has("missing-controls", Array.isArray(full.missingControls)
      && full.missingControls.length > 0)
    has("observed-controls", Boolean(full.observed))
    // Which fields this cause needs for a certain diagnosis.
    const needed = ["error-code", "stage", "dispatched-state"]
    if (causeNext.cause === "layout-changed")
      needed.push("inner-stage")
    if (["catalogue-empty", "catalogue-ambiguous",
      "catalogue-incomplete"].includes(causeNext.cause))
      needed.push("inner-stage")
    if (causeNext.cause === "response-invalid")
      needed.push("validation-field")
    if ((errorCode ?? code) === "BROWSER_INVALID_CONVERSATION")
      needed.push("identity-field")
    if (["login-required", "quota"].includes(causeNext.cause))
      needed.push("auth-state")
    if (["extension-not-connected", "extension-not-set-up",
      "bridge-failed", "bridge-token-refused", "bridge-ipc-occupied"]
      .includes(causeNext.cause)) needed.push("extension-version")
    const missing = needed.filter((field) => !present.includes(field))
    full.evidence = {
      present, missing, complete: missing.length === 0,
      completeWith: missing.length === 0 ? "none"
        : causeNext.cause === "login-required" || causeNext.cause === "quota"
          ? "sign-in-then-connect"
        : ["extension-not-connected", "extension-not-set-up",
            "bridge-failed"].includes(causeNext.cause)
          ? "open-browser-then-connect"
        : causeNext.cause === "not-connected"
          ? "reload-tab-then-connect"
        : causeNext.cause === "unknown" ? "send-bug-bundle"
        : "run-connect-once"
    }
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
  // Proven not-delivered outranks every dispatch claim: a submit
  // gesture was attempted (dispatchAttempted) yet bounded negative
  // evidence proved the site never received the turn, so
  // retry.dispatched is false, never true.
  const dispatched = source.error?.notDispatched === true ? false
    : typeof retrySource.dispatched === "boolean" ? retrySource.dispatched
    : typeof source.error?.dispatchAttempted === "boolean" ? source.error.dispatchAttempted
      : null
  // Outcome coherence: an event carrying an error is never recorded
  // as started/succeeded, whatever the caller claimed; the class
  // names blocked vs uncertain vs cancelled precisely. The exact
  // success markers (class "none") are the exception: they ride
  // succeeded cookie particles and are not errors.
  let outcome = enumValue(source.outcome, OUTCOMES,
    error && error.class !== "none" ? "failed" : "succeeded")
  if (error?.class === "uncertain" && outcome !== "cancelled")
    outcome = "uncertain"
  else if (error?.class === "cancelled"
    && (outcome === "blocked" || outcome === "failed"))
    outcome = "cancelled"
  else if (error && error.class !== "none"
    && (outcome === "succeeded" || outcome === "started"))
    outcome = error.class === "cancelled" ? "cancelled"
      : error.class === "uncertain" ? "uncertain"
        : ["human-required", "rate-limit", "access-denied", "login-required",
          "quota-login", "terms-required", "site-refused", "network"].includes(error.class)
          ? "blocked" : "failed"
  // Retry safety coherence: a dispatched turn that did not succeed
  // is never resendable ("manual" included — a human resend would
  // duplicate it); "safe" requires proof nothing was dispatched and
  // no manual step (login/mapping/Terms) in the way; a succeeded or
  // merely-started event has nothing to retry.
  let safety = enumValue(retrySource.safety, RETRY_SAFETY)
  if (!safety) safety = error ? error.retrySafety
    : ["blocked", "failed", "uncertain", "cancelled"].includes(outcome)
      ? "manual" : "not-applicable"
  if (outcome === "succeeded" || outcome === "started") safety = "not-applicable"
  else if (safety === "not-applicable") safety = "unknown"
  else if (outcome === "uncertain" || error?.class === "uncertain") safety = "unsafe"
  else if (dispatched === true) safety = "unsafe"
  else if (safety === "safe" && dispatched !== false) safety = "unknown"
  else if (safety === "safe" && error && error.retrySafety !== "safe")
    safety = error.retrySafety
  return {
    schemaVersion: BUG_MONITOR_SCHEMA_VERSION,
    timestamp: timestampOf(source.timestamp),
    version: versionOf(source.version),
    site: enumValue(source.site, SITES, "unknown"),
    operation: enumValue(source.operation, OPERATIONS, "runtime"),
    stage: stageShapeOk(stageCandidate)
      && (!SECRETISH.test(stageCandidate)
        || BUG_STEPS.includes(stageCandidate) || TURN_EVENT_STEPS.includes(stageCandidate))
      ? stageCandidate : "unknown",
    outcome,
    durationMs: boundedInt(source.durationMs, 7 * 24 * 3600_000) ?? 0,
    host: hostOf(source.host),
    model: modelOf(source.model, source.site),
    error: error ? { class: error.class, code: error.code, name: error.name,
      ...(error.validationField ? { validationField: error.validationField } : {}) } : null,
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
    detail: detailOf(source.detail, source.error, error?.code ?? null,
      { site: source.site, operation: source.operation, outcome,
        dispatched, errorClass: error?.class ?? null,
        challengeObserved: pageOf(source.page, source.error).challenge,
        stage: typeof stageCandidate === "string" ? stageCandidate : null })
  }
}

export function bugMonitorPaths({ root } = {}) {
  // One folder for all bug output: ~/.local/share/maxrouter/bug-monitor/
  // (explicit non-browser roots keep <root>/diagnostics for fixtures).
  const dir = root ? bugDirectoryForRoot(root) : activeBugDirectory()
  return {
    events: join(dir, "maxrouter-bugs.jsonl"),
    summary: join(dir, "maxrouter-bugs-summary.json")
  }
}
const unsafe = () => new Error("BROWSER_BUG_MONITOR_UNSAFE: bug monitor directory or file is a symlink, not owned by this user, or world-writable; it was not read or written")
// Lock contention is not an unsafe file: naming it UNSAFE sent the
// owner hunting symlinks/permissions when another process merely
// held the diagnostics lock past the bounded wait.
const lockTimeout = () => new Error("BROWSER_BUG_MONITOR_LOCK_TIMEOUT: bug monitor lock was held by another process past the bounded wait; the record was dropped, not written")
// Directory names MaxRouter itself owns as a root: the one-root
// folder and the isolated-browser profile root (a legacy
// diagnostics folder lives inside it). The bug folder's
// PARENT is tightened to 0700 only when it is one of these owned
// roots or was created by this very call. A pinned browser dir can
// put the bug folder directly under $HOME or even /, and chmod-ing
// that pre-existing user directory to 0700 would break the owner's
// home (or fail on /) for a folder MaxRouter does not own; such a
// parent is verified (real directory, not a symlink, not foreign or
// world-writable) and otherwise left exactly as found.
const OWNED_ROOT_DIR_NAMES = new Set(["maxrouter", "browser"])
async function privateDir(path, { parent = false } = {}) {
  const existedBefore = await lstat(path).then(() => true,
    (error) => error?.code === "ENOENT" ? false : true)
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()
    || localFileTrustIssues({ dir: stat }).some(trustIssueRefuses)) throw unsafe()
  const mayTighten = !parent || !existedBefore
    || OWNED_ROOT_DIR_NAMES.has(basename(path))
  if (mayTighten && process.platform !== "win32"
    && (stat.mode & 0o7777) !== 0o700) {
    let handle
    try {
      handle = await open(path, fsConstants.O_RDONLY
        | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_DIRECTORY || 0))
      const opened = await handle.stat()
      if (!opened.isDirectory()
        || localFileTrustIssues({ dir: opened }).some(trustIssueRefuses))
        throw unsafe()
      await handle.chmod(0o700)
      const tightened = await handle.stat()
      if (!tightened.isDirectory() || (tightened.mode & 0o7777) !== 0o700)
        throw unsafe()
    } catch (error) {
      throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE")
        ? error : unsafe()
    } finally { await handle?.close().catch(() => {}) }
  }
}
// Create/verify the bug folder and its parent under the ownership
// rule above. Shared with the bug bundle so both writers apply the
// exact same parent-chmod boundary.
export async function ensureBugMonitorDirectory(dir) {
  await privateDir(dirname(dir), { parent: true })
  await privateDir(dir)
}
async function checkedFile(path, { required = false } = {}) {
  let stat
  try { stat = await lstat(path) }
  catch (error) {
    if (error?.code === "ENOENT" && !required) return null
    throw unsafe()
  }
  // A hardlink is a symlink by another name: appending through it
  // would write the linked victim file. Refuse multi-linked files
  // on every platform, Windows included (see isHardlinked).
  if (!stat.isFile() || stat.isSymbolicLink()
    || isHardlinked(stat)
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
    await renameAtomic(temporary, path, { renameImpl: rename })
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
// Remove the lock only if it is still the exact file the caller
// verified. Rename-to-quarantine is atomic (one remover wins), the
// quarantined inode/token is re-verified before unlink, and a lock
// that turned out to be someone else's fresh lock is restored with
// link(), which never overwrites a newer lock. The old
// lstat-then-unlink(lockPath) could delete a fresh lock created in
// the gap and let two writers into the critical section.
async function removeLockIf(dir, lockPath, accept) {
  const quarantine = join(dir, `.maxrouter-bugs.lock.${randomUUID()}.stale`)
  try { await rename(lockPath, quarantine) } catch { return false }
  let verified = false
  try {
    const stat = await lstat(quarantine)
    verified = stat.isFile() && !stat.isSymbolicLink()
      && await accept(quarantine, stat)
  } catch { verified = false }
  if (verified) {
    try { await unlink(quarantine) } catch { /* already gone */ }
    return true
  }
  try {
    await link(quarantine, lockPath)
    await unlink(quarantine)
  } catch { /* displaced lock left quarantined, never deleted */ }
  return false
}
async function withFileLock(dir, operation, waitMs = BUG_LOCK_WAIT_MS) {
  const lockPath = join(dir, ".maxrouter-bugs.lock")
  const token = randomUUID()
  const deadline = Date.now() + waitMs
  let handle = null
  for (;;) {
    try {
      handle = await open(lockPath, "wx", 0o600)
      try { await handle.writeFile(`${token}\n${Date.now()}\n`) }
      catch (error) {
        await handle.close().catch(() => {})
        handle = null
        throw error
      }
      break
    } catch (error) {
      if (error?.code !== "EEXIST") throw unsafe()
      let observed = null
      try {
        observed = await lstat(lockPath)
        if (observed.isSymbolicLink() || !observed.isFile()
          || localFileTrustIssues({ file: observed })
            .some(trustIssueRefuses)) throw unsafe()
      } catch (lockError) {
        if (lockError?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE"))
          throw lockError
        observed = null
      }
      if (observed && Date.now() - observed.mtimeMs > 30_000) {
        await removeLockIf(dir, lockPath, async (_path, stat) =>
          stat.dev === observed.dev && stat.ino === observed.ino
          && Date.now() - stat.mtimeMs > 30_000)
        continue
      }
      if (Date.now() >= deadline) throw lockTimeout()
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(10, deadline - Date.now())))
    }
  }
  // Heartbeat: a live holder refreshes the lock mtime so the stale
  // breaker above can never break a lock whose operation merely
  // ran long (or the machine stalled) past the stale window.
  const heartbeat = setInterval(() => {
    const now = new Date()
    handle?.utimes(now, now).catch(() => {})
  }, 10_000)
  heartbeat.unref?.()
  try { return await operation() }
  finally {
    clearInterval(heartbeat)
    await handle?.close().catch(() => {})
    await removeLockIf(dir, lockPath, async (path) => {
      try {
        return (await readBoundedNoFollow(path, 256))
          .startsWith(`${token}\n`)
      } catch { return false }
    }).catch(() => {})
  }
}
async function readBoundedNoFollow(path, maxBytes) {
  const handle = await open(path,
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0)).catch(() => { throw unsafe() })
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes
      || isHardlinked(stat)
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
const canonicalJson = (value) => Array.isArray(value)
  ? `[${value.map(canonicalJson).join(",")}]`
  : plain(value)
    ? `{${Object.keys(value).sort().map((key) =>
        `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`
    : JSON.stringify(value)
async function readEvents(paths) {
  const stat = await checkedFile(paths.events)
  if (!stat) return { events: [], droppedLines: 0, oversized: false, lineCount: 0 }
  if (stat.size > BUG_MONITOR_MAX_BYTES)
    return { events: [], droppedLines: 0, oversized: true, lineCount: 0 }
  const text = await readBoundedNoFollow(paths.events, BUG_MONITOR_MAX_BYTES)
  const events = []
  let droppedLines = 0
  for (const line of text.split("\n")) {
    if (!line) continue
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) { droppedLines++; continue }
    let parsed
    try { parsed = JSON.parse(line) } catch { droppedLines++; continue }
    if (!plain(parsed)) { droppedLines++; continue }
    const sanitized = sanitizeBugEvent(parsed)
    // Retain only lines already in exact sanitized form. A planted
    // or hand-edited line is dropped, never carried into a support
    // export — and counted, so doctor/summary can say the file was
    // corrupt instead of silently reporting zero events. Exceptions
    // are derived fields only: a genuine pre-particle-timeline line
    // (exact except globalSeq/flowKey/cause/nextAction) and a line
    // written before a cause/class/outcome derivation refinement
    // (exact except those recomputed fields) are upgraded in place
    // with the recomputed values, never dropped as corrupt and
    // never carrying the stale/planted derived values.
    if (JSON.stringify(sanitized) === line) events.push(sanitized)
    else if (canonicalJson(sanitized) === canonicalJson(parsed)
      && !/"(site|operation|stage|outcome|timestamp)"\s*:[^}]*"\1"\s*:/.test(line))
      events.push(sanitized)
    else {
      const stripDerived = (event) => {
        const copy = { ...event, detail: { ...event.detail },
          retry: { ...event.retry },
          error: event.error ? { ...event.error } : event.error }
        delete copy.detail.globalSeq
        delete copy.detail.flowKey
        delete copy.detail.cause
        delete copy.detail.nextAction
        delete copy.detail.rootCause
        delete copy.detail.causeChain
        delete copy.detail.evidence
        delete copy.detail.dispatchedState
        if (copy.error) delete copy.error.class
        delete copy.outcome
        delete copy.retry.safety
        return copy
      }
      const legacyShape = OUTCOMES.has(parsed.outcome)
        && plain(parsed.detail) && plain(parsed.retry)
      if (legacyShape
        && canonicalJson(stripDerived(sanitized))
          === canonicalJson(stripDerived(parsed))) events.push(sanitized)
      else droppedLines++
    }
  }
  return { events: events.slice(-BUG_MONITOR_MAX_ENTRIES),
    droppedLines, oversized: false, lineCount: events.length + droppedLines }
}
function tally(events, pick) {
  const counts = {}
  for (const event of events) {
    const key = pick(event)
    if (typeof key === "string" && key) counts[key] = (counts[key] || 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

const VERDICT_SITES = ["duckai", "g4f", "askai", "t3-chat", "gemma",
  "infinall", "arena", "deepseek"]
// A user cancellation is not a site failure: it never counts as a
// terminal failure, a streak step, or a brokeAt regression.
const isTerminalFailure = (event) =>
  ["failed", "blocked", "uncertain"].includes(event.outcome)
// Chat-level success: a whole chat/tool-loop operation succeeded, or
// a turn reached its completion particle. A succeeded sub-particle
// (browser launch, tab open, composer filled, model selected, a
// discovery listing) proves only that step; it must never mask an
// unresolved chat failure or claim the site is "working" again.
// Turn particles carry detail.seq/turnKey, so only their terminal
// completion stages count as chat-level.
const isChatSuccess = (event) => event.outcome === "succeeded"
  && ["chat", "tool-loop"].includes(event.operation)
  && (!Number.isInteger(event.detail?.seq) && !event.detail?.turnKey
    || ["completion", "turn-outcome"].includes(event.stage))
// One site's health verdict from its retained particles: state,
// last success/failure with exact cause chain, failure streak,
// worked-before/broke-at regression flags, first-seen vs repeat for
// the latest failure signature, and the single exact next step.
// Order is retained-file order (index), not timestamps: particles
// recorded in the same millisecond still have a true sequence.
export function siteVerdictOf(events, site) {
  const own = events.filter((event) => event.site === site
    && event.detail?.selfTest !== true)
  const successes = own.filter((event) => event.outcome === "succeeded")
  const failures = own.filter(isTerminalFailure)
  const cancelled = own.filter((event) => event.outcome === "cancelled")
  const lastSuccess = successes.at(-1) ?? null
  const lastFailure = failures.at(-1) ?? null
  const lastCancelled = cancelled.at(-1) ?? null
  const lastChatSuccessIndex = own.findLastIndex(isChatSuccess)
  const lastChatSuccess = lastChatSuccessIndex >= 0
    ? own[lastChatSuccessIndex] : null
  // Failures no later success has resolved. A chat failure is
  // resolved only by a chat-level success (a later launch/tab/
  // discovery/composer particle does not prove chat works again);
  // a non-chat failure is also resolved by a later success of the
  // same operation (discovery listing again after a catalogue
  // stop). A cancellation resolves nothing.
  const unresolvedFailures = failures.filter((event) => {
    const index = own.indexOf(event)
    return !own.slice(index + 1).some((later) => isChatSuccess(later)
      || (!["chat", "tool-loop"].includes(event.operation)
        && later.outcome === "succeeded"
        && later.operation === event.operation))
  })
  const lastTerminal = [...own].reverse()
    .find((event) => event.outcome === "succeeded"
      || isTerminalFailure(event) || event.outcome === "cancelled")
    ?? null
  // Failure streak: unresolved terminal failures, counting dedupe
  // repeats. Cancellations and non-chat successes neither add to
  // nor reset the streak.
  const streak = unresolvedFailures.reduce((total, event) => total
    + (Number.isInteger(event.detail?.repeatCount)
      ? event.detail.repeatCount : 1), 0)
  const signature = (event) => [event.error?.code ?? "-",
    event.detail?.cause ?? "-", event.stage ?? "-"].join("|")
  const sameSignature = lastFailure
    ? failures.filter((event) => signature(event) === signature(lastFailure))
    : []
  const signatureCount = sameSignature.reduce((total, event) => total
    + (Number.isInteger(event.detail?.repeatCount)
      ? event.detail.repeatCount : 1), 0)
  // "Worked before" means chat itself worked, not merely that some
  // sub-particle once succeeded.
  const workedBefore = Boolean(lastChatSuccess)
  const brokeAt = workedBefore && unresolvedFailures.length
    ? unresolvedFailures[0].timestamp : null
  const causesBeforeSuccess = new Set(failures
    .filter((event) => own.indexOf(event) <= lastChatSuccessIndex)
    .map((event) => event.detail?.cause))
  const newCauseSinceLastSuccess = Boolean(lastChatSuccess && lastFailure
    && unresolvedFailures.includes(lastFailure)
    && !causesBeforeSuccess.has(lastFailure.detail?.cause))
  let state, nextStep
  if (!own.length) {
    state = "unknown-no-evidence"; nextStep = "run-connect-once"
  } else if (unresolvedFailures.length) {
    // An unresolved failure outranks any later sub-particle success
    // or cancellation: the site is blocked for exactly this cause
    // until a chat-level success proves otherwise. Cause labels are
    // exact: quota is not login, an owner choice is not Terms, and
    // a launch failure or timeout is not a network failure.
    const failure = unresolvedFailures.at(-1)
    const cause = failure.detail?.cause ?? "unknown"
    const code = failure.error?.code ?? null
    state = code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
      ? "unsupported-by-design"
      : cause === "quota" ? "blocked-quota"
      : ["login-required", "cookie-rejected",
          "account-disabled", "account-not-found",
          "account-model-identity-required"].includes(cause)
        ? "blocked-login"
      : cause === "layout-changed" ? "blocked-layout"
      : ["catalogue-empty", "catalogue-ambiguous",
          "catalogue-incomplete", "mapping-missing",
          "model-unavailable"].includes(cause) ? "blocked-catalogue"
      : ["extension-not-connected", "extension-not-set-up",
          "bridge-failed", "bridge-token-refused",
          "bridge-ipc-occupied"].includes(cause) ? "bridge-down"
      : cause === "human-verification" ? "blocked-human-verification"
      : cause === "terms-required" ? "blocked-terms"
      : cause === "owner-choice-required" ? "blocked-owner-choice"
      : cause === "launch-failed" ? "blocked-launch"
      : cause === "timeout" ? "blocked-timeout"
      : ["network", "rate-limit", "site-refused", "access-denied",
          "site-error"].includes(cause)
        ? "blocked-network"
      : cause === "uncertain-dispatch" ? "blocked-uncertain"
      : cause === "cancelled" ? "cancelled"
      : "blocked-other"
    nextStep = failure.detail?.nextAction ?? "send-bug-monitor-file"
  } else if (lastTerminal?.outcome === "cancelled") {
    // Neutral: the owner stopped the latest attempt. Not blocked,
    // not broke; the next step is the cancellation's own (none, or
    // check the tab when a dispatched turn may already be there).
    state = "cancelled"
    nextStep = lastCancelled?.detail?.nextAction ?? "none"
  } else if (lastChatSuccess || successes.length) {
    // Working requires a chat-level success with no later unresolved
    // failure (above), or, with no failure recorded at all, a
    // succeeded operation and nothing later contradicting it.
    state = "working"; nextStep = "none"
  } else {
    state = "unknown-no-evidence"; nextStep = "run-connect-once"
  }
  return {
    site, state, nextStep,
    events: own.length, successes: successes.length,
    failures: failures.length, cancelled: cancelled.length,
    lastSuccessAt: lastSuccess?.timestamp ?? null,
    lastChatSuccessAt: lastChatSuccess?.timestamp ?? null,
    lastCancelledAt: lastCancelled?.timestamp ?? null,
    lastFailureAt: lastFailure?.timestamp ?? null,
    lastFailure: lastFailure ? {
      timestamp: lastFailure.timestamp,
      operation: lastFailure.operation, stage: lastFailure.stage,
      outcome: lastFailure.outcome,
      errorCode: lastFailure.error?.code ?? null,
      errorClass: lastFailure.error?.class ?? null,
      cause: lastFailure.detail?.cause ?? null,
      rootCause: lastFailure.detail?.rootCause
        ?? lastFailure.detail?.cause ?? null,
      innerStage: lastFailure.detail?.innerStage ?? null,
      validationField: lastFailure.detail?.bridgeField ?? null,
      identityField: lastFailure.detail?.identityField ?? null,
      authState: lastFailure.detail?.authState ?? null,
      quotaGate: lastFailure.detail?.quotaGate ?? null,
      dispatchedState: lastFailure.detail?.dispatchedState
        ?? (lastFailure.retry?.dispatched === true ? "dispatched"
          : lastFailure.retry?.dispatched === false
            ? "not-dispatched" : "unknown"),
      evidence: lastFailure.detail?.evidence ?? null,
      nextAction: lastFailure.detail?.nextAction ?? null
    } : null,
    failureStreak: streak,
    workedBefore, brokeAt, newCauseSinceLastSuccess,
    latestFailureFirstSeenAt: sameSignature[0]?.timestamp ?? null,
    latestFailureCount: signatureCount,
    latestFailureIsRepeat: signatureCount > 1
  }
}
export function siteVerdictsOf(events) {
  return Object.fromEntries(VERDICT_SITES.map((site) =>
    [site, siteVerdictOf(events, site)]))
}
function summaryOf(events, paths, integrity = { droppedLines: 0, oversized: false }) {
  // Summary JSON is a support file: it names the files relative to
  // the profile root, never an absolute home path (username). The
  // local CLI/doctor export surface prints the absolute path.
  const displayPaths = { events: "bug-monitor/maxrouter-bugs.jsonl",
    summary: "bug-monitor/maxrouter-bugs-summary.json" }
  const selfTests = events.filter((event) => event.detail?.selfTest === true)
  const realEvents = events.filter((event) => event.detail?.selfTest !== true)
  const failures = realEvents.filter((event) => event.outcome !== "succeeded" && event.outcome !== "started")
  const seqEvents = events.filter((e) => Number.isInteger(e.detail?.globalSeq))
  const firstSeq = seqEvents.length
    ? Math.min(...seqEvents.map((e) => e.detail.globalSeq)) : null
  const lastSeq = seqEvents.length
    ? Math.max(...seqEvents.map((e) => e.detail.globalSeq)) : null
  // A genuine timeline never repeats a globalSeq (assigned under the
  // file lock as max+1); duplicates mean a raced lock break or a
  // planted line, and must be named instead of reading as clean.
  const duplicateGlobalSeq = seqEvents.length
    - new Set(seqEvents.map((e) => e.detail.globalSeq)).size
  // A hole INSIDE the retained window (particles lost between two
  // retained seqs, e.g. a dropped record under lock contention) and
  // seqs out of file order (raced writers / planted lines) must be
  // named too: evictedBeforeWindow only covers loss before the
  // window. Dedupe repeats consumed seqs after their particle, so
  // a non-final particle's repeatCount explains that many seqs of
  // the span; the final particle's repeats fall past the span.
  let outOfOrderGlobalSeq = 0
  for (let i = 1; i < seqEvents.length; i++)
    if (seqEvents[i].detail.globalSeq < seqEvents[i - 1].detail.globalSeq)
      outOfOrderGlobalSeq++
  const explainedRepeats = seqEvents.reduce((total, e) =>
    total + (e.detail.globalSeq < lastSeq
      && Number.isInteger(e.detail.repeatCount) && e.detail.repeatCount > 1
      ? e.detail.repeatCount - 1 : 0), 0)
  const missingGlobalSeq = firstSeq === null ? 0
    : Math.max(0, (lastSeq - firstSeq + 1)
      - new Set(seqEvents.map((e) => e.detail.globalSeq)).size
      - explainedRepeats)
  // Started-without-terminal: an operation start (not a turn
  // particle, which carries seq/turnKey) with no later terminal in
  // its flow is a hang, a process death mid-operation, or a
  // suppressed duplicate terminal. Doctor read failures=0/OK over a
  // hung operation before; name the count exactly. Terminals close
  // the most recent unmatched start in the same flow (nested ops).
  const openStarts = new Map()
  for (const event of events) {
    const flow = event.detail?.flowKey ?? ""
    if (event.outcome === "started"
      && !Number.isInteger(event.detail?.seq) && !event.detail?.turnKey)
      openStarts.set(flow, (openStarts.get(flow) || 0) + 1)
    else if (["succeeded", "failed", "cancelled", "uncertain"]
        .includes(event.outcome) && (openStarts.get(flow) || 0) > 0)
      openStarts.set(flow, openStarts.get(flow) - 1)
  }
  const startedWithoutTerminal = [...openStarts.values()]
    .reduce((total, count) => total + count, 0)
  // Rotation evicts oldest particles; name how many are gone so a
  // retained window starting at seq 147 is never read as complete.
  // A deduped first particle consumed one seq per merged repeat;
  // those repeats are retained (repeatCount), not evicted.
  const firstRepeat = seqEvents.find((e) => e.detail.globalSeq === firstSeq)
    ?.detail.repeatCount
  const evictedBeforeWindow = firstSeq === null ? 0
    : Math.max(0, firstSeq - (Number.isInteger(firstRepeat) && firstRepeat > 1
      ? firstRepeat : 1))
  return {
    schemaVersion: BUG_MONITOR_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    version: versionOf(),
    paths: displayPaths,
    totals: {
      events: realEvents.length,
      failures: failures.length,
      successes: realEvents.filter((event) => event.outcome === "succeeded").length,
      evictedBeforeWindow
    },
    firstAt: realEvents.length
      ? realEvents.map((e) => e.timestamp).sort()[0] : null,
    lastAt: realEvents.length
      ? realEvents.map((e) => e.timestamp).sort().at(-1) : null,
    bySite: tally(realEvents, (event) => event.site),
    byOperation: tally(realEvents, (event) => event.operation),
    byOutcome: tally(realEvents, (event) => event.outcome),
    byStage: tally(realEvents, (event) => event.stage),
    byErrorCode: tally(realEvents, (event) => event.error?.code),
    byErrorClass: tally(realEvents, (event) => event.error?.class),
    bySection: tally(realEvents, (event) => event.model?.section),
    byRoute: tally(realEvents, (event) => event.detail?.route),
    byRouteTemplate: tally(realEvents, (event) => event.detail?.routeTemplate),
    byPhase: tally(realEvents, (event) => event.detail?.phase),
    byToolLoopStage: tally(realEvents, (event) => event.detail?.toolLoop?.stage),
    byDiagnosis: tally(realEvents, (event) => event.detail?.diagnosis),
    byRetrySafety: tally(realEvents, (event) => event.retry?.safety),
    byGuardReason: tally(realEvents, (event) => event.detail?.guard?.reason),
    byGate: tally(realEvents, (event) => event.detail?.gate),
    byCause: tally(realEvents, (event) => event.detail?.cause),
    byNextAction: tally(realEvents, (event) => event.detail?.nextAction),
    // One canonical timeline: global order range plus a per-site
    // filtered view of the SAME events (never separate per-site
    // monitor files), so one site can be read alone without losing
    // cross-site order.
    seqRange: { first: firstSeq, last: lastSeq },
    bySiteDetail: Object.fromEntries(
      [...SITES].filter((site) => realEvents.some((event) => event.site === site))
        .map((site) => {
          const own = realEvents.filter((event) => event.site === site)
          const last = own.at(-1)
          return [site, {
            events: own.length,
            failures: own.filter((e) => e.outcome !== "succeeded" && e.outcome !== "started").length,
            successes: own.filter((e) => e.outcome === "succeeded").length,
            firstAt: own[0]?.timestamp ?? null,
            lastAt: last?.timestamp ?? null,
            lastGlobalSeq: last?.detail?.globalSeq ?? null,
            lastOperation: last?.operation ?? null,
            lastStage: last?.stage ?? null,
            lastOutcome: last?.outcome ?? null,
            lastDurationMs: last?.durationMs ?? null,
            lastErrorCode: last?.error?.code ?? null,
            lastErrorClass: last?.error?.class ?? null,
            lastCause: last?.detail?.cause ?? null,
            lastNextAction: last?.detail?.nextAction ?? null,
            byOperation: tally(own, (e) => e.operation),
            byStage: tally(own, (e) => e.stage),
            byErrorClass: tally(own, (e) => e.error?.class),
            byCause: tally(own, (e) => e.detail?.cause)
          }]
        })),
    integrity: { droppedLines: integrity.droppedLines ?? 0,
      oversized: integrity.oversized === true, evictedBeforeWindow,
      startedWithoutTerminal, duplicateGlobalSeq,
      missingGlobalSeq, outOfOrderGlobalSeq },
    // Latest diagnosis per site, computed over ALL retained events:
    // filtering the global latest-10 made a site vanish from doctor
    // as soon as another site recorded ten newer events.
    latestBySite: Object.fromEntries(
      [...SITES].filter((site) => realEvents.some((event) => event.site === site))
        .map((site) => {
          const event = realEvents.filter((entry) => entry.site === site).at(-1)
          return [site, {
            site, timestamp: event.timestamp, operation: event.operation,
            stage: event.stage, outcome: event.outcome,
            stepOutcome: event.detail?.stepOutcome ?? null,
            errorCode: event.error?.code ?? null,
            errorClass: event.error?.class ?? null,
            diagnosis: event.detail?.diagnosis ?? null,
            httpStatus: event.detail?.httpStatus ?? null,
            retrySafety: event.retry?.safety ?? null,
            dispatched: event.retry?.dispatched ?? null,
            challengeKind: event.detail?.challengeKind ?? null,
            quotaGate: event.detail?.quotaGate ?? null,
            guestQuotaGate: event.detail?.guestQuotaGate ?? null,
            section: event.model?.section ?? null,
            route: event.detail?.route ?? null,
            phase: event.detail?.phase ?? null,
            termsGate: event.detail?.termsGate ?? null,
            guardReason: event.detail?.guard?.reason ?? null,
            gate: event.detail?.gate ?? null,
            gateSignal: event.detail?.gateSignal ?? null,
            gateOutcome: event.detail?.gateOutcome ?? null,
            globalSeq: event.detail?.globalSeq ?? null,
            flowKey: event.detail?.flowKey ?? null,
            cause: event.detail?.cause ?? null,
            nextAction: event.detail?.nextAction ?? null,
            bridgeCommand: event.detail?.bridgeCommand ?? null,
            bridgeField: event.detail?.bridgeField ?? null,
            durationMs: event.durationMs ?? null
          }]
        })),
    latest: realEvents.slice(-10),
    latestFailures: failures.slice(-10),
    verdicts: siteVerdictsOf(events),
    selfTest: { count: selfTests.length,
      lastAt: selfTests.at(-1)?.timestamp ?? null },
    privacy: "Allowlisted structure only: no prompt/reply content, credentials, cookies, tokens, profile/conversation IDs, URLs or error messages."
  }
}
export async function bugMonitorSummary({ root } = {}) {
  const paths = bugMonitorPaths(root ? { root } : {})
  // Appends already initiated (but not yet awaited) belong before
  // this read; flushing first keeps call order observable.
  await flushAppendBatch(paths)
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
  // Read on the same serialized queue as appends: an append
  // initiated after this call must not tear the snapshot (a
  // plain-append write observed mid-flight counted as dropped
  // lines and reported a corrupt monitor). The snapshot is
  // therefore exactly before or exactly after each append batch.
  return serialized(paths.events, async () => {
    const read = await readEvents(paths)
    return summaryOf(read.events, paths, read)
  })
}
// Concurrent appends to the same monitor are coalesced into one
// batch: one directory check, one file lock, one read of the prior
// events, one write and one summary write for the whole burst.
// Timeline recording fires many events at once; doing the full
// locked read-modify-write per event made a 325-event burst exceed
// five seconds (and slowed real chat turns on slower disks).
// Semantics per event are unchanged: dedupe, amortized rotation,
// byte bound and the returned summary are applied sequentially in
// memory, in call order, exactly as one-at-a-time appends would.
const appendBatches = new Map()
function flushAppendBatch(paths) {
  const batch = appendBatches.get(paths.events)
  // No unflushed batch can still mean an append is in flight on the
  // serialized queue (hot-path records are initiated without being
  // awaited): summary/export reads must drain that queue first or
  // they race the very events they are meant to include.
  if (!batch) return queues.get(paths.events)?.catch(() => {})
    ?? Promise.resolve()
  appendBatches.delete(paths.events)
  const items = batch.items
  if (!bugMonitorEnabled()) {
    items.forEach((item) => item.resolve(null))
    return Promise.resolve()
  }
  return serialized(paths.events, () => appendBatchLocked(paths, items))
    .then((results) => items.forEach((item, index) => item.resolve(results[index])),
      (error) => items.forEach((item) => item.reject(error)))
}
async function appendBatchLocked(paths, items) {
  await ensureBugMonitorDirectory(dirname(paths.events))
  // A batch coalesced from mixed callers waits as long as its most
  // patient item: a direct append must not be dropped because a
  // hot-path record rode along in the same microtask batch.
  const waitMs = Math.max(...items.map((item) => item.lockWaitMs))
  return withFileLock(dirname(paths.events), async () => {
    await checkedFile(paths.events)
    await checkedFile(paths.summary)
    const priorRead = await readEvents(paths)
    const prior = priorRead.events
    let events = [...prior]
    let bytes = events.reduce(
      (total, entry) => total + Buffer.byteLength(JSON.stringify(entry)) + 1, 0)
    // A plain append of the new lines is only exact when the file on
    // disk already holds precisely the retained prior events: no
    // dropped/planted lines, no oversized file, no slice truncation.
    let plainAppend = !priorRead.oversized && priorRead.droppedLines === 0
      && priorRead.lineCount === prior.length
    const appendedLines = []
    const results = []
    let nextSeq = events.reduce((max, entry) =>
      Math.max(max, entry.detail?.globalSeq ?? 0), 0) + 1
    for (const item of items) {
      let stored = { ...item.event,
        detail: { ...item.event.detail, globalSeq: nextSeq++ } }
      // Dedupe exact repeats within a recent window, not only
      // consecutively: alternating A/B/A/B spam otherwise fills the
      // bounded 300-entry timeline and evicts real history. The
      // merged particle keeps the latest timestamp/seq at the end
      // with repeatCount naming every merged occurrence.
      // Stage-record fingerprints already hash the explicit/
      // ambient flowKey (null for an orphan), so fingerprint
      // equality proves flow equality there; comparing the
      // stored keys would defeat dedupe, because each orphan
      // append mints its own one-particle flowKey at the sink.
      // Direct appends with a caller fingerprint must still match
      // flowKey exactly.
      const dedupeIndex = stored.detail.dedupe && stored.detail.fingerprint
        ? events.slice(-16).findLastIndex((entry) =>
            entry.detail?.fingerprint === stored.detail.fingerprint
            && entry.site === stored.site
            && (item.fingerprintIncludesFlow
              || (entry.detail?.flowKey ?? null)
                === (stored.detail.flowKey ?? null))
            && (entry.detail?.httpStatus ?? null)
              === (stored.detail.httpStatus ?? null)
            && (entry.detail?.gate ?? null)
              === (stored.detail.gate ?? null)
            && entry.stage === stored.stage
            && entry.outcome === stored.outcome
            && (entry.error?.code ?? null) === (stored.error?.code ?? null))
        : -1
      if (dedupeIndex >= 0) {
        const index = events.length - Math.min(16, events.length)
          + dedupeIndex
        const previous = events[index]
        stored = { ...stored, detail: { ...stored.detail,
          repeatCount: Math.min(100_000, (previous.detail.repeatCount || 1) + 1) } }
        events = [...events.slice(0, index), ...events.slice(index + 1)]
        bytes -= Buffer.byteLength(JSON.stringify(previous)) + 1
        plainAppend = false
      }
      // Amortized rotation: at the bound, rewrite once to limit-100
      // so steady-state appends stay O(1) instead of rewriting the
      // whole file for every timeline event.
      if (events.length >= item.limit) {
        const keep = item.limit > 100 ? item.limit - 100 : item.limit
        const dropped = events.length + 1 - keep
        if (dropped > 0) {
          for (const entry of events.slice(0, dropped))
            bytes -= Buffer.byteLength(JSON.stringify(entry)) + 1
          events = events.slice(dropped)
          plainAppend = false
        }
      }
      const storedLine = JSON.stringify(stored)
      events.push(stored)
      bytes += Buffer.byteLength(storedLine) + 1
      // Amortized byte rotation, like the count bound above: at the
      // byte bound (the steady state for an active install) dropping
      // only until just under the bound rewrote the whole file under
      // the lock on every append, lengthening every other process's
      // lock wait. Drop to bound-minus-headroom once, then plain
      // appends resume until the bound is reached again.
      if (bytes > BUG_MONITOR_MAX_BYTES) {
        const target = BUG_MONITOR_MAX_BYTES - 32_768
        while (bytes > target && events.length > 1) {
          bytes -= Buffer.byteLength(JSON.stringify(events[0])) + 1
          events = events.slice(1)
        }
        plainAppend = false
      }
      if (plainAppend) appendedLines.push(storedLine)
      results.push({ path: paths.events, summaryPath: paths.summary,
        event: stored, summary: summaryOf(events, paths, priorRead) })
    }
    const stat = await checkedFile(paths.events)
    const priorBytes = prior.reduce(
      (total, entry) => total + Buffer.byteLength(JSON.stringify(entry)) + 1, 0)
    if (plainAppend && (stat?.size ?? 0) === priorBytes
      && bytes <= BUG_MONITOR_MAX_BYTES) {
      // O_NOFOLLOW + inode/nlink re-verification on the opened
      // handle: a symlink/hardlink swapped in after checkedFile
      // must not redirect the append, a size change since the
      // prior read means a concurrent writer, and a pre-existing
      // world-readable file is tightened to 0600, not kept.
      const handle = await open(paths.events,
        fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT
          | (fsConstants.O_NOFOLLOW || 0), 0o600).catch(() => { throw unsafe() })
      try {
        const opened = await handle.stat()
        if (!opened.isFile()
          || opened.size !== priorBytes
          || isHardlinked(opened)
          || (stat && (opened.dev !== stat.dev || opened.ino !== stat.ino))
          || localFileTrustIssues({ file: opened }).some(trustIssueRefuses))
          throw unsafe()
        if (process.platform !== "win32" && (opened.mode & 0o7777) !== 0o600)
          await handle.chmod(0o600)
        await handle.writeFile(`${appendedLines.join("\n")}\n`)
        await handle.sync().catch(() => {})
      } finally { await handle.close() }
    } else {
      await atomicWrite(paths.events,
        `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`)
    }
    const summary = results.at(-1).summary
    await atomicWrite(paths.summary, `${JSON.stringify(summary, null, 2)}\n`)
    return results
  }, waitMs)
}
export async function appendBugEvent(input, { root, maxEntries = BUG_MONITOR_MAX_ENTRIES, lockWaitMs, fingerprintIncludesFlow = false } = {}) {
  // MAXROUTER_BUG_MONITOR=off disables recording on every route:
  // direct appends (CLI/inspector stage records via appendBugRecord)
  // are dropped exactly like hot-path recordBugEvent calls, and no
  // diagnostics directory/file is created while disabled.
  if (!bugMonitorEnabled()) return null
  // Default root: migrate a legacy-only install to the new root
  // before recording, so the timeline lands under maxrouter/.
  if (!root) root = (await ensureProfileRootMigrated()).root
  const paths = bugMonitorPaths({ root })
  const limit = Number.isInteger(maxEntries)
    ? Math.min(BUG_MONITOR_MAX_ENTRIES, Math.max(1, maxEntries))
    : BUG_MONITOR_MAX_ENTRIES
  const waitMs = Number.isInteger(lockWaitMs)
    ? Math.min(BUG_LOCK_WAIT_MS, Math.max(0, lockWaitMs))
    : BUG_LOCK_WAIT_MS
  const sanitized = sanitizeBugEvent(input)
  // Sink guarantee: every newly appended particle carries a
  // flowKey. Inner particles inherit the ambient user-action key;
  // an orphan route (provider refusal, CLI tab-focus, inspector)
  // is its own one-particle flow. sanitizeBugEvent itself never
  // mints, so legacy/planted-line exactness checks stay honest.
  const event = sanitized.detail.flowKey ? sanitized
    : { ...sanitized, detail: { ...sanitized.detail,
        flowKey: currentBugFlowKey() ?? newBugFlowKey() } }
  const line = JSON.stringify(event)
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw unsafe()
  return new Promise((resolve, reject) => {
    let batch = appendBatches.get(paths.events)
    if (!batch) {
      batch = { items: [] }
      appendBatches.set(paths.events, batch)
      queueMicrotask(() => { flushAppendBatch(paths) })
    }
    batch.items.push({ limit, event, line, resolve, reject,
      lockWaitMs: waitMs, fingerprintIncludesFlow })
    // Bound one coalesced batch: a single-tick burst (many flows
    // recording at once) previously held the file lock for the
    // whole burst, starving other processes' bounded-wait records
    // into drops. Flushing at the cap releases the lock between
    // batches; call order and per-event semantics are unchanged.
    if (batch.items.length >= 128) flushAppendBatch(paths)
  })
}
export async function exportBugMonitor({ root } = {}) {
  if (!root) root = (await ensureProfileRootMigrated()).root
  const paths = bugMonitorPaths({ root })
  await flushAppendBatch(paths)
  return serialized(paths.events, async () => {
    await ensureBugMonitorDirectory(dirname(paths.events))
    return withFileLock(dirname(paths.events), async () => {
      await checkedFile(paths.events)
      await checkedFile(paths.summary)
      const read = await readEvents(paths)
      const events = read.events
      // Compact on export too, so the JSONL the owner sends contains
      // only exact sanitized lines even if it was planted/corrupted.
      await atomicWrite(paths.events,
        events.length ? `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n` : "")
      const summary = summaryOf(events, paths, read)
      await atomicWrite(paths.summary, `${JSON.stringify(summary, null, 2)}\n`)
      return { path: paths.summary, eventsPath: paths.events, summary }
    })
  })
}
export function bugMonitorEnabled(env = process.env) {
  return !["0", "off", "false", "no"].includes(
    String(env.MAXROUTER_BUG_MONITOR || "").trim().toLowerCase())
}
export async function recordBugEvent(input, options = {}) {
  if (!bugMonitorEnabled()) return null
  // Hot path: bounded lock wait (see BUG_RECORD_LOCK_WAIT_MS). The
  // caller already treats recording as fail-soft, so a contended
  // record is dropped promptly instead of stalling the operation.
  return appendBugEvent(input, { ...options, lockWaitMs: BUG_RECORD_LOCK_WAIT_MS })
}
// Synthetic self-test: appends one marked particle and reads the
// summary back, proving recording works end to end. The particle is
// excluded from verdicts and failure/success tallies, so it never
// pollutes real stats. Recording disabled is reported precisely.
export async function recordBugSelfTest({ root } = {}) {
  if (!bugMonitorEnabled())
    return { ok: false, recordingEnabled: false,
      code: "BUG_MONITOR_DISABLED",
      nextAction: "run-bug-monitor-self-test" }
  const appended = await appendBugEvent({
    site: "unknown", operation: "doctor",
    stage: "bug-monitor-self-test", outcome: "succeeded",
    detail: { selfTest: true }
  }, root ? { root } : {})
  const summary = await bugMonitorSummary(root ? { root } : {})
  const ok = Boolean(appended?.event?.detail?.selfTest === true
    && summary.selfTest?.count >= 1)
  return { ok, recordingEnabled: true,
    code: ok ? null : "BUG_MONITOR_SELF_TEST_FAILED",
    selfTestCount: summary.selfTest?.count ?? 0,
    lastSelfTestAt: summary.selfTest?.lastAt ?? null,
    nextAction: ok ? "none" : "send-bug-monitor-file" }
}
function outcomeForError(error) {
  const classified = classifyBugError(error)
  if (classified?.class === "cancelled") return "cancelled"
  if (classified?.class === "uncertain") return "uncertain"
  if (["human-required", "rate-limit", "access-denied", "login-required",
    "quota-login", "terms-required", "site-refused", "network"].includes(classified?.class)) return "blocked"
  return "failed"
}
export async function recordBugOperation(record, base, operation, {
  resultCounts = null, resultModel = null, resultStage = null,
  resultDetail = null, errorCounts = null, errorDetail = null
} = {}) {
  // Dynamic count/detail callbacks name ground truth only known at
  // the terminal (tool-loop repair breakdown, pending stage). A
  // throwing callback must never replace the operation outcome.
  const dynamic = (fn, arg) => {
    try { const value = fn?.(arg); return plain(value) ? value : {} }
    catch { return {} }
  }
  // Same rule for resultStage/resultModel: a throwing selector must
  // not turn a succeeded operation into a recorded/thrown failure.
  const dynamicValue = (fn, arg) => {
    try { return fn?.(arg) ?? null } catch { return null }
  }
  const started = performance.now()
  const flowKey = validBugFlowKey(base.detail?.flowKey)
    ?? currentBugFlowKey() ?? newBugFlowKey()
  const emit = async (event) => {
    try { await record({ ...event,
      detail: { ...(event.detail || {}), flowKey } }) }
    catch { /* monitor never replaces work */ }
  }
  // Particle timeline: the start is its own event (ms timestamp,
  // same flowKey), so a hang shows exactly which operation began
  // and never terminated, instead of only a terminal failure.
  await emit({ ...base, outcome: "started", durationMs: 0 })
  try {
    // Inner stage/turn/nested-operation particles inherit this key.
    const result = await withBugFlow(flowKey, operation)
    const counts = { ...(base.counts || {}),
      ...dynamic(resultCounts, result) }
    await emit({
      ...base,
      detail: { ...(base.detail || {}), ...dynamic(resultDetail, result) },
      stage: dynamicValue(resultStage, result) ?? base.stage,
      model: dynamicValue(resultModel, result) ?? base.model,
      outcome: "succeeded",
      durationMs: performance.now() - started,
      counts,
      retry: { ...(base.retry || {}),
        // A counted dispatch is a dispatched turn (and a counted
        // zero, e.g. a cached retry, is not); never leave the
        // terminal record at unknown when the count proves it.
        dispatched: typeof base.retry?.dispatched === "boolean"
          ? base.retry.dispatched
          : Number.isInteger(counts.dispatchCount)
            ? counts.dispatchCount > 0 : null,
        safety: base.retry?.safety ?? "not-applicable" }
    })
    return result
  } catch (error) {
    await emit({
      ...base,
      outcome: outcomeForError(error),
      durationMs: performance.now() - started,
      // A thrown null/primitive is still a failure with a code in
      // the timeline, never a codeless terminal; the original throw
      // is rethrown unchanged below.
      error: error instanceof Error || plain(error)
        || typeof error === "string"
        ? error : new Error("BROWSER_OPERATION_FAILED"),
      detail: { ...(base.detail || {}), ...dynamic(errorDetail, error) },
      counts: { ...(base.counts || {}),
        ...dynamic(errorCounts, error),
        ...(Number.isInteger(error?.dispatchCount)
          && error.dispatchCount >= 0
          ? { dispatchCount: error.dispatchCount } : {}) },
      retry: {
        ...(base.retry || {}),
        dispatched: error?.notDispatched === true ? false
          : typeof error?.dispatchAttempted === "boolean"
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
  "human-choice-required": "blocked", "login-required": "blocked",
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
  const error = codeShapeOk(input.errorClass)
    ? Object.assign(new Error(input.errorClass), {
        name: ["HcaptchaRenderTimeoutError", "TimeoutError", "AbortError", "Error"]
          .includes(input.errorName) ? input.errorName : "Error",
        ...(Number.isInteger(input.httpStatus) ? { httpStatus: input.httpStatus } : {}),
        ...(typeof input.diagnosis === "string" ? { diagnosis: input.diagnosis } : {}),
        ...(["guest", "limit"].includes(input.quotaGate)
          ? { quotaGate: input.quotaGate } : {}),
        ...(input.guestQuotaGate === true ? { guestQuotaGate: true } : {}) }) : null
  return sanitizeBugEvent({
    timestamp: input.at, site: input.site, operation: "chat", stage: input.step,
    outcome: TURN_OUTCOME_MAP[input.outcome] ?? "started",
    durationMs: Number.isInteger(input.elapsedMs) ? input.elapsedMs : 0,
    model: { id: typeof input.modelId === "string" ? input.modelId : null,
      label: input.modelLabel ?? null, section: input.section ?? null,
      mode: input.modelMode ?? null, modality: input.modality ?? null,
      provider: input.provider ?? null, auth: input.auth ?? null },
    error,
    page: { fingerprint: input.fingerprint ?? null,
      counts: plain(input.pageCounts) ? input.pageCounts : undefined,
      challenge: typeof input.challenge === "boolean" ? input.challenge : undefined },
    retry: { dispatched: ["dispatch", "dispatch-evidence", "dispatch-uncertain"].includes(input.step)
      ? true : typeof input.dispatched === "boolean" ? input.dispatched : null },
    counts,
    detail: { seq: input.seq, turn: input.turn, turnKey: input.turnKey,
      flowKey: validBugFlowKey(input.flowKey) ?? currentBugFlowKey() ?? input.turnKey,
      stepOutcome: input.outcome, stallShape: input.stallShape,
      diagnosis: input.diagnosis, mode: input.mode,
      httpStatus: input.httpStatus,
      quotaGate: input.quotaGate, guestQuotaGate: input.guestQuotaGate,
      busy: input.busy, sawBusy: input.sawBusy,
      composerCleared: input.composerCleared, timeoutMs: input.timeoutMs,
      buttons: input.buttons, route: input.route, phase: input.phase,
      fromSection: input.fromSection, toSection: input.toSection,
      termsGate: input.termsGate, termsOutcome: input.termsOutcome,
      gate: input.gate, gateSignal: input.gateSignal,
      gateOutcome: input.gateOutcome, guard: input.guard,
      challengeKind: input.challengeKind }
  })
}
export function createTurnEventRecorder({ site, modelId = null, model = null, sink, now = Date.now, flowKey = null } = {}) {
  // Full canonical model identity (id/label/auth/mode/modality/
  // provider/section), not only the id hash: every turn particle
  // names the exact model the outer chat operation names. A bare
  // modelId keeps working for existing callers.
  const modelFields = plain(model) ? {
    modelId: typeof model.id === "string" ? model.id : modelId,
    modelLabel: model.label ?? null, auth: model.auth ?? null,
    modelMode: model.mode ?? null, modality: model.modality ?? null,
    provider: model.provider ?? null, section: model.section ?? null
  } : { modelId }
  const turn = randomUUID()
  const startedAt = now()
  let seq = 0
  let recorded = 0
  let heartbeats = 0
  let droppedParticles = 0
  let chain = Promise.resolve()
  const terminal = new Set(["completion", "stall-timeout", "turn-error", "turn-outcome"])
  const record = (step, fields = {}) => {
    try {
      if (!TURN_EVENT_STEPS.includes(step)) return null
      // Heartbeat spam must not evict substantive particles
      // (answer-landed/busy-detached) from the per-turn cap, and
      // every cap drop is named on the next recorded particle
      // instead of vanishing from ground truth.
      if (step === "wait-heartbeat" && heartbeats >= 16) {
        droppedParticles++
        return null
      }
      if (recorded >= TURN_EVENT_MAX_PER_TURN - 2 && !terminal.has(step)) {
        droppedParticles++
        return null
      }
      if (recorded >= TURN_EVENT_MAX_PER_TURN) {
        droppedParticles++
        return null
      }
      const event = sanitizeTurnEvent({
        ...fields, ...modelFields,
        ...(droppedParticles > 0 ? { counts: {
          ...(plain(fields.counts) ? fields.counts : {}),
          droppedParticles } } : {}),
        // A section switch mid-turn names its own section; the
        // recorder's starting section must not overwrite it.
        ...(fields.section != null ? { section: fields.section } : {}),
        site, step, seq, turn,
        // Turn particles join the enclosing chat flow when there
        // is one; a standalone recorder keeps its turn-derived key.
        flowKey: validBugFlowKey(flowKey) ?? currentBugFlowKey()
          ?? createHash("sha256").update(turn).digest("hex").slice(0, 16),
        at: new Date(now()).toISOString(),
        elapsedMs: Math.max(0, Math.round(now() - startedAt))
      })
      if (!event) return null
      seq++
      recorded++
      if (step === "wait-heartbeat") heartbeats++
      droppedParticles = 0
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
  // Stage records are per-site: only Arena stages are arena-section.
  // Another site's chat-routing is chat, never Arena's section work.
  const operation = step.startsWith("connect") || ["google-path", "cookie-paste", "cookie-import", "cookie-validate", "browser-launch", "browser-ping", "existing-browser-setup", "tab-open", "tab-focus", "tab-close", "verification-seen", "verification-cleared", "login-state"].includes(step)
    ? "connect"
    : step.startsWith("inspector") ? "runtime"
    : step === "model-discovery" ? "discovery"
    : step === "chat-dispatch" || step === "terms-gate"
      || (step === "chat-routing" && siteId !== "arena") ? "chat"
    : siteId === "arena" ? "arena-section" : "runtime"
  const outcome = { succeeded: "succeeded", observed: "succeeded", blocked: "blocked",
    "fail-closed": "blocked", "not-reached": "blocked", stopped: "blocked",
    cancelled: "cancelled", timeout: "failed", failed: "failed" }[source.outcome] ?? "failed"
  const code = codeShapeOk(source.code) ? source.code : null
  const section = BUG_SECTIONS.includes(source.section) ? source.section : null
  const modelLabel = safeBugModelLabel(source.modelLabel)
  // Fingerprints hash sanitized structure only: raw caller counts/
  // viewport/observed objects could be circular (throwing into the
  // caller) or carry arbitrary nested values into the hash input.
  const counts = {}
  if (plain(source.counts)) for (const key of PAGE_COUNT_KEYS)
    if (Number.isInteger(source.counts[key])) counts[key] = source.counts[key]
  // Top-level counts: allowlisted inspector/turn counts plus the
  // dispatch count, bounded by countsOf in sanitizeBugEvent.
  const eventCounts = {}
  if (plain(source.counts)) for (const key of COUNT_KEYS)
    if (Number.isInteger(source.counts[key])) eventCounts[key] = source.counts[key]
  if (Number.isFinite(source.dispatchCount))
    eventCounts.dispatchCount = Math.round(source.dispatchCount)
  const pageFingerprint = validFingerprint(source.pageFingerprint) ? source.pageFingerprint
    : validFingerprint(source.fingerprint) && source.step === undefined ? source.fingerprint
    : createHash("sha256").update(JSON.stringify(
        { counts, eventCounts,
          viewport: plain(source.viewport)
            && Number.isInteger(source.viewport.width)
            && Number.isInteger(source.viewport.height)
            ? { width: source.viewport.width, height: source.viewport.height }
            : null,
          challenge: typeof source.challenge === "boolean" ? source.challenge : null,
          observed: plain(source.observed) ? Object.fromEntries(
            ["composer", "send", "newChat", "picker", "modelSelect",
              "assistant", "done", "error"]
              .map((key) => [key, typeof source.observed[key] === "boolean"
                ? source.observed[key] : null])) : null,
          routeTemplate: ROUTE_TEMPLATES.has(source.routeTemplate) ? source.routeTemplate : null,
          phase: INSPECTOR_PHASES.has(source.phase) || ARENA_PHASES.has(source.phase) ? source.phase : null })).digest("hex")
  const flowKey = validBugFlowKey(source.flowKey) ?? currentBugFlowKey()
  // Dedupe identity includes the user-action flow, the HTTP status
  // and the gate: the same stage/code in another flow, with another
  // status (403 vs 429) or behind another gate is a distinct
  // particle, never a repeat of the previous one.
  const fingerprint = createHash("sha256").update(JSON.stringify([
    siteId, step, section, modelLabel,
    AUTH_PATHS.has(source.authPath) ? source.authPath : null,
    typeof source.outcome === "string" ? source.outcome : null,
    code, pageFingerprint,
    ROUTES.has(source.route) || ARENA_ROUTES.has(source.route) ? source.route : null,
    PHASES.has(source.phase) || ARENA_PHASES.has(source.phase)
      || INSPECTOR_PHASES.has(source.phase) ? source.phase : null,
    enumValue(source.fromSection, SECTIONS),
    enumValue(source.toSection, SECTIONS),
    typeof source.termsGate === "boolean" ? source.termsGate : null,
    TERMS_OUTCOMES.has(source.termsOutcome) ? source.termsOutcome : null,
    ROUTE_TEMPLATES.has(source.routeTemplate) ? source.routeTemplate : null,
    counts, eventCounts,
    flowKey,
    classifyBugCode(code).httpStatus
      ?? (Number.isInteger(source.httpStatus) ? source.httpStatus : null),
    GATES.has(source.gate) ? source.gate : null,
    GATE_SIGNALS.has(source.gateSignal) ? source.gateSignal : null,
    GATE_OUTCOMES.has(source.gateOutcome) ? source.gateOutcome : null,
    CHALLENGE_KINDS.has(source.challengeKind) ? source.challengeKind : null,
    DIAGNOSES.has(source.diagnosis) ? source.diagnosis : null
  ])).digest("hex")
  return sanitizeBugEvent({
    timestamp: at ?? source.at, site: SITES.has(siteId) ? siteId : "unknown",
    operation, stage: step, outcome,
    // Stage records name their host too (CLI inspector/existing-
    // browser setup is cli, never unknown); hostOf allowlists it.
    host: plain(source.host) ? source.host : undefined,
    durationMs: Number.isFinite(source.durationMs) ? source.durationMs : 0,
    model: { id: typeof source.modelId === "string" ? source.modelId : null,
      label: modelLabel, section, mode: source.modelMode ?? null,
      modality: source.modality ?? null, provider: source.provider ?? null,
      auth: source.auth ?? null },
    error: code ? Object.assign(new Error(code), {
      ...(Number.isInteger(source.httpStatus) ? { httpStatus: source.httpStatus } : {}),
      ...(typeof source.diagnosis === "string" ? { diagnosis: source.diagnosis } : {}),
      ...(["guest", "limit"].includes(source.quotaGate)
        ? { quotaGate: source.quotaGate } : {}),
      ...(source.guestQuotaGate === true ? { guestQuotaGate: true } : {})
    }) : null,
    page: { fingerprint: pageFingerprint, challenge: source.challenge,
      viewport: source.viewport, counts },
    // Never invent dispatch: a fail-closed chat-dispatch stage with
    // dispatchCount 0 dispatched nothing; without a count or an
    // explicit flag the honest value is unknown (null), not true.
    retry: { dispatched: typeof source.dispatched === "boolean"
      ? source.dispatched
      : Number.isFinite(source.dispatchCount)
        ? source.dispatchCount > 0 : null },
    counts: eventCounts,
    detail: { stepOutcome: source.outcome, authPath: source.authPath,
      flowKey,
      routeTemplate: source.routeTemplate, phase: source.phase,
      googleReached: source.googleReached, windowState: source.windowState,
      profileState: source.profileState, severity: source.severity
        ?? (["succeeded", "observed"].includes(source.outcome) ? "info"
          : ["cancelled", "timeout", "not-reached"].includes(source.outcome) ? "warning" : "error"),
      httpStatus: source.httpStatus, code, detailRule: source.detailRule,
      observed: source.observed, missingControls: source.missingControls,
      challengeKind: source.challengeKind, breadcrumbs: source.breadcrumbs,
      route: source.route, phase: source.phase,
      arenaCounts: source.arenaCounts ?? source.counts,
      fromSection: source.fromSection, toSection: source.toSection,
      termsGate: source.termsGate, termsOutcome: source.termsOutcome,
      diagnosis: source.diagnosis
        ?? (step === "terms-gate" || source.termsGate === true ? "terms-gate" : null),
      quotaGate: source.quotaGate, guestQuotaGate: source.guestQuotaGate,
      guard: source.guard, gate: source.gate,
      gateSignal: source.gateSignal, gateOutcome: source.gateOutcome,
      dedupe: true, repeatCount: source.repeatCount, fingerprint }
  })
}
export async function appendBugRecord(siteId, record, { root, maxEvents } = {}) {
  if (!bugMonitorEnabled()) return null
  const event = sanitizedBugRecord(siteId, record)
  const result = await appendBugEvent(event,
    { ...(root ? { root } : {}), maxEntries: maxEvents,
      fingerprintIncludesFlow: true })
  return result ? { path: result.path, event: result.event } : null
}
// Arena candidate-driver events -> stage records. Validation,
// discovery and model selection are their own particles (never
// section-switch); turn particles (turn-prepare/composer-filled/
// dispatch/busy-seen/completion) already reach the timeline through
// the turn recorder's sendTurn onEvent, so the candidate sink
// suppresses its duplicate copy instead of filing a second,
// mislabelled event. Unknown steps are suppressed, not guessed.
export function arenaCandidateBugRecord(step, fields = {}) {
  const section = BUG_SECTIONS.includes(fields?.section)
    ? fields.section : null
  switch (step) {
    case "arena-candidate-validate": {
      const failureNames = Array.isArray(fields?.failures)
        ? fields.failures : []
      const failures = failureNames.length
      // A named stop keeps its exact code/flags in the timeline; a
      // quota/Terms/challenge/login validate is never filed as a
      // mapping failure (same priority as classifyArenaStop).
      const stop = failureNames.includes("challengeAbsent")
        ? { code: "BROWSER_CAPTCHA_REQUIRED", challenge: true }
        : failureNames.includes("termsDialogAbsent")
          ? { code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED", termsGate: true }
          : failureNames.includes("quotaAbsent")
            ? { code: "BROWSER_SITE_ERROR", quotaGate: "limit" }
            : failureNames.includes("loginAbsent")
              ? { code: "BROWSER_LOGIN_REQUIRED" }
              : { code: "BROWSER_MAPPING_REQUIRED" }
      return fields?.enabled === false
        ? { step: "arena-validate", section, outcome: "fail-closed",
            ...stop, dispatchCount: 0,
            counts: { failures } }
        : { step: "arena-validate", section, outcome: "observed",
            code: null, dispatchCount: 0, counts: { failures } }
    }
    case "arena-candidate-discovery":
      return { step: "model-discovery", section, outcome: "observed",
        code: null, dispatchCount: 0,
        counts: { models: Number.isInteger(fields?.models)
          ? fields.models : 0 } }
    case "arena-candidate-select":
      return { step: "model-select", section, outcome: "observed",
        code: null, dispatchCount: 0,
        modelLabel: typeof fields?.label === "string" ? fields.label : null }
    default:
      return null
  }
}
export function siteBugMonitorSummary(summary, siteId) {
  const last = summary?.latestBySite?.[siteId] ?? null
  const eventCount = summary?.bySite?.[siteId] ?? 0
  return { file: "maxrouter-bugs.jsonl",
    exists: eventCount > 0,
    fileExists: (summary?.totals?.events ?? 0) > 0,
    corrupt: (summary?.integrity?.droppedLines ?? 0) > 0
      || summary?.integrity?.oversized === true
      || (summary?.integrity?.duplicateGlobalSeq ?? 0) > 0
      || (summary?.integrity?.missingGlobalSeq ?? 0) > 0
      || (summary?.integrity?.outOfOrderGlobalSeq ?? 0) > 0,
    droppedLines: summary?.integrity?.droppedLines ?? 0,
    oversized: summary?.integrity?.oversized === true,
    startedWithoutTerminal: summary?.integrity?.startedWithoutTerminal ?? 0,
    duplicateGlobalSeq: summary?.integrity?.duplicateGlobalSeq ?? 0,
    missingGlobalSeq: summary?.integrity?.missingGlobalSeq ?? 0,
    outOfOrderGlobalSeq: summary?.integrity?.outOfOrderGlobalSeq ?? 0,
    eventCount,
    lastStep: last?.stage ?? null, lastCode: last?.errorCode ?? null,
    lastErrorClass: last?.errorClass ?? null,
    lastOutcome: last?.stepOutcome ?? last?.outcome ?? null,
    lastStepOutcome: last?.stepOutcome ?? null,
    lastHttpStatus: last?.httpStatus ?? null,
    lastDiagnosis: last?.diagnosis ?? null,
    lastRetrySafety: last?.retrySafety ?? null,
    lastSection: last?.section ?? null,
    lastRoute: last?.route ?? null,
    lastPhase: last?.phase ?? null,
    lastTermsGate: last?.termsGate ?? null,
    lastGuardReason: last?.guardReason ?? null,
    lastGate: last?.gate ?? null,
    lastGateSignal: last?.gateSignal ?? null,
    lastGateOutcome: last?.gateOutcome ?? null,
    lastCause: last?.cause ?? null,
    lastNextAction: last?.nextAction ?? null,
    lastBridgeCommand: last?.bridgeCommand ?? null,
    lastBridgeField: last?.bridgeField ?? null,
    lastGlobalSeq: last?.globalSeq ?? null,
    detail: summary?.bySiteDetail?.[siteId] ?? null,
    lastAt: last?.timestamp ?? null }
}
export async function readBugMonitorSummary(siteId, { root } = {}) {
  const summary = await bugMonitorSummary(root ? { root } : {})
  return siteBugMonitorSummary(summary, siteId)
}

// Filtered view of the ONE canonical timeline: same events, same
// global order, optionally one site only. There are no per-site
// monitor files to drift apart or send separately.
export async function readBugEvents({ root, site = null, limit = 100 } = {}) {
  const paths = bugMonitorPaths(root ? { root } : {})
  await flushAppendBatch(paths)
  let read
  try {
    const dirStat = await lstat(dirname(paths.events))
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()
      || localFileTrustIssues({ dir: dirStat }).some(trustIssueRefuses)) throw unsafe()
    read = await readEvents(paths)
  } catch (error) {
    if (error?.code === "ENOENT") return { events: [], droppedLines: 0, oversized: false }
    throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE") ? error : unsafe()
  }
  const bounded = Number.isInteger(limit)
    ? Math.min(BUG_MONITOR_MAX_ENTRIES, Math.max(1, limit)) : 100
  const filtered = site ? read.events.filter((event) => event.site === site)
    : read.events
  return { events: filtered.slice(-bounded),
    droppedLines: read.droppedLines, oversized: read.oversized }
}
