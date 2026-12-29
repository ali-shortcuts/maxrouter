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
import { ensureOwnedRootMarker } from "./owned-root.mjs"
import {
  readDispatchEvidence, STRUCTURAL_INNER_STAGE_OF
} from "./dispatch-evidence.mjs"

// BROWSER_NETWORK_AMBIGUOUS is network-errors' internal sentinel
// for conflicting transport evidence (classifyNetworkError returns
// null for it, never the code itself); if it ever rides a detail
// particle it is still a network stop, never unknown/runtime.
const NETWORK_CODES = new Set([...NETWORK_FAILURE_CODES,
  "BROWSER_NETWORK_AMBIGUOUS"])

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
// they explicitly asked for the write and must not lose it. That
// full wait spans the stale-lock window: each locked append reads
// and rewrites the bounded timeline, so under parallel host load a
// queue of direct appends legitimately serializes past 5s and the
// old deadline dropped records the caller explicitly asked to keep
// (multi-process appends losing the bound). The hot path above is
// unchanged, so operations still never stall on recording.
const BUG_RECORD_LOCK_WAIT_MS = 250
const BUG_LOCK_WAIT_MS = 30_000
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
// H86-7: shape bounds alone are a bounded PII/secret carrier
// (BROWSER_ACCESS_TOKEN_<opaque>, alice-smith-123-main-street,
// alice-smith-home, aliceSmithHomeAddress all fit the old shapes
// and rode into the shareable bundle). Codes refuse secret-word
// segments and long/opaque segments (every real code segment is
// <=16 chars, no 4+ digit run, no long letter+digit segment);
// stages and detail rules are closed vocabularies below, so an
// arbitrary name/address has no field to ride in through.
const CODE_SECRET_SEGMENTS = new Set(["TOKEN", "PASSWORD", "PASSWD",
  "SECRET", "CREDENTIAL", "CREDENTIALS", "PRIVATE", "APIKEY"])
const codeShapeOk = (value) => typeof value === "string" && CODE.test(value)
  && value.length <= 48 && !/\d{4,}/.test(value)
  && value.split("_").every((segment) => segment.length <= 16
    && !CODE_SECRET_SEGMENTS.has(segment)
    && !(/\d/.test(segment) && /[A-Z]/.test(segment)
      && segment.length > 6))
// Outer operation stages beyond BUG_STEPS/TURN_EVENT_STEPS/
// BUG_INNER_STAGES that real producers stamp (runtime, provider,
// existing-browser bridge-<command>, diagnostics, CLI). Anything
// else records as "unknown": a crafted stage is not evidence.
const EXTRA_BUG_STAGES = ["auxiliary-request", "bridge-chat-turn",
  "bridge-discover-models", "bridge-open-site", "bridge-ping",
  "bridge-popup-export", "bridge-popup-status", "bridge-site-state",
  "bridge-unavailable", "bug-monitor-self-test", "catalogue",
  "chat-cached", "chat-complete", "chat-turn", "connect",
  "connect-browser", "discovery", "doctor-check",
  "final-confirmation", "guard-repair", "host", "ipc-claim",
  "ipc-listen", "launch", "layout", "loader-build", "loader-fetch",
  "marker-repair", "probe-lane-wait", "profile-delete",
  "provider-identity-conflict", "queued", "send-and-wait", "setup",
  "tool-call", "tool-final", "tool-loop", "tool-result", "tool-turn",
  "uninstall", "update-state-validation"]
let knownStages = null
const stageShapeOk = (value) => {
  if (typeof value !== "string" || !STAGE.test(value)) return false
  // Built lazily: BUG_STEPS/TURN_EVENT_STEPS/BUG_INNER_STAGES are
  // declared below; first sanitize call happens after module init.
  knownStages ??= new Set([...BUG_STEPS, ...TURN_EVENT_STEPS,
    ...BUG_INNER_STAGES, ...EXTRA_BUG_STAGES])
  return knownStages.has(value)
}
// Closed stage vocabulary check for bundle/report projections:
// a planted summary stage outside it never reaches a shareable file.
export const bugStageOf = (value) =>
  stageShapeOk(value) ? value : null
// Detail rules are the cookie parser's fixed rule vocabulary
// (cookies.mjs, mirrored in confirmation.mjs) plus the runtime's
// signed-in-unproven marker; anything else is dropped, never
// reflected into the timeline or bundle.
const DETAIL_RULES = new Set(["ambiguous-expiry", "ambiguous-path",
  "ambiguous-scope", "bad-domain", "bad-expires-date",
  "bad-expiry-type", "bad-flag-type", "bad-max-age", "bad-name",
  "bad-path", "bad-samesite", "bad-value", "cookie-too-large",
  "curl-cookie-file", "curl-no-cookie", "duplicate-attribute",
  "duplicate-cookie", "duplicate-json-key", "empty-paste",
  "empty-value", "expired", "expiry-too-far", "google-domain",
  "json-object-map-metadata", "malformed-json", "malformed-netscape",
  "malformed-paste", "malformed-row", "malformed-segment",
  "missing-domain", "missing-name", "not-text", "partitioned-cookie",
  "paste-too-large", "prefix-rule", "signed-in-unproven",
  "too-many-cookies", "unknown-attribute", "unmatched-quote",
  "wrong-site",
  ...["ambiguous-expiry", "ambiguous-path", "bad-domain",
    "bad-expiry-type", "bad-flag-type", "bad-name", "bad-path",
    "bad-samesite", "bad-value", "cookie-too-large", "expired",
    "expiry-too-far", "malformed-row", "missing-domain",
    "partitioned-cookie", "prefix-rule"]
    .map((rule) => `session-row-${rule}`)])
// Request/config validation and conversation/tab-state families:
// thrown pre-dispatch stops whose exact owner step is fixing the
// request or checking the tab, never a generic runtime failure.
const REQUEST_INVALID_CODE = /^(?:INVALID_(?!BROWSER_(?:EXECUTABLE|CHANNEL|ENV_PATH|OPTIONS|PROFILE)(?:_|$)|CATALOGUE)|BROWSER_(?:ACCOUNT_INVALID|BOUNDS_EXCEEDED|CONFIG_|PROVIDER_CONFIG_INVALID|CONNECTIONS_INVALID|HANDOFF_INVALID|INVALID_CONVERSATION|CONVERSATION_ID_REQUIRED|SESSION_ID_REQUIRED|SINGLE_RESPONSE_ONLY|TEXT_ONLY|TRANSCRIPT_TOO_LARGE|USER_TURN_REQUIRED|SWITCH_NOT_EXPLICIT|SWITCH_SAME_TARGET|REQUEST_INVALID)|EXISTING_BROWSER_MESSAGE_TOO_LARGE)/
const STATE_CODE = /^BROWSER_(?:CONVERSATION_CLOSED|CONVERSATION_CONFLICT|CONVERSATION_BUSY|CHAT_NOT_EMPTY|COMPOSER_NOT_EMPTY|COMPOSER_MISMATCH|SEND_DISABLED|CONTROL_OBSTRUCTED|PREFLIGHT_|DISCOVERY_WOULD_DISTURB|SWITCH_TARGET_NOT_READY|SESSION_MODE_CHANGED)/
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
const EXISTING_INVALID_CODE = /^EXISTING_BROWSER_(?:ACCOUNT_UNSUPPORTED|COOKIE_PASTE_NOT_USED|GOOGLE_NOT_AUTOMATED|COMMAND_INVALID|SITE_INVALID|EXTENSION_ID_INVALID|EXTENSION_ID_MISMATCH|HOST_PATH_INVALID)$/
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
const MONITOR_UNSAFE_CODE = /^(?:BROWSER_(?:BUG_MONITOR_UNSAFE|BUG_MONITOR_LOCK_TIMEOUT|BUG_MONITOR_TARGET_REFUSED|DIAGNOSTICS_UNSAFE)|ARENA_STOP_CAPTURE_FAILED)$/
const OPERATION_FAILED_CODE = /^BROWSER_OPERATION_FAILED$/
const LAUNCH_ENV_CODE = /^BROWSER_(?:DISPLAY_UNAVAILABLE|EXECUTABLE_MISSING|SANDBOX_UNAVAILABLE)$/
const INSPECTOR_CODE = /^BROWSER_(?:FLOW_(?:FAILED|NOT_EMPTY_IDLE)|RESEARCH_(?:GATE_STOP|NOT_EMPTY_IDLE|NO_DISPATCH)|REVIEW_(?:FAILED|STARTUP_FAILED)|INSPECTION_FAILED|PUBLIC_ACCESS_STOP|SITE_ALERT_STOP|UNEXPECTED_RESEARCH_REPLY)$/
const STATE_UNPROVEN_CODE = /^BROWSER_(?:ARENA_(?:COMPOSER_SIDE_BY_SIDE|ROUTE_REFUSED)|WINDOW_(?:ACCOUNT_JAR_CONFLICT|CHECKPOINT_REQUIRED))$/
const ARENA_INVALID_CODE = /^BROWSER_ARENA_(?:DRIVER|OBSERVATION|SNAPSHOT)_INVALID$/
// Account-routing refusals (account-routing.mjs) are exact
// pre-dispatch stops, one table for both classifiers and
// causeNextOf so class/cause/next step can never drift apart.
// Several codes carry no BROWSER_/ACCOUNT_ prefix
// (IDENTITY_COLLISION, SAME_ACCOUNT_SWITCH, ...): without this
// exact allowlist they collapsed into BROWSER_OPERATION_FAILED /
// diagnostics-failed / send-the-file, hiding that the fix is a
// catalogue refresh, an explicit account choice, or a corrected
// switch request. Exact codes only, never a prefix widening: a
// crafted look-alike code still has no field to ride in through.
const ACCOUNT_ROUTING_CODES = new Map([
  ["INVALID_ACCOUNT_SLOT", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["INVALID_CATALOGUE_SCOPE", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["INVALID_CATALOGUE_ROWS", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["INVALID_CATALOGUE", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["INVALID_BLOCK_KIND", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["INVALID_AGENT_SCOPE", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["INVALID_DISPATCH", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  ["HANDOFF_CONTENT_FORBIDDEN", ["invalid-request", "invalid-request",
    "fix-request-and-retry", "manual"]],
  // One identity carrying conflicting names, or an id registered
  // under another account: the catalogue itself is ambiguous, so
  // rebuilding it from a fresh discovery is the exact step.
  ["IDENTITY_COLLISION", ["identity", "catalogue-ambiguous",
    "check-sign-in-and-refresh-models", "manual"]],
  ["ACCOUNT_LIMIT", ["one-browser", "one-browser-blocked",
    "finish-or-close-tab-manually", "manual"]],
  ["ACCOUNT_AGENT_LIMIT", ["one-browser", "one-browser-blocked",
    "finish-or-close-tab-manually", "manual"]],
  ["ACCOUNT_QUEUE_FULL", ["one-browser", "one-browser-blocked",
    "finish-or-close-tab-manually", "manual"]],
  ["ACCOUNT_SELECTION_REQUIRED", ["one-browser",
    "owner-choice-required", "enable-account-or-choose-another",
    "manual"]],
  ["ACCOUNT_CONFIRM_REQUIRED", ["one-browser",
    "owner-choice-required", "enable-account-or-choose-another",
    "manual"]],
  ["EXPLICIT_SWITCH_NOT_CONFIRMED", ["one-browser",
    "owner-choice-required", "enable-account-or-choose-another",
    "manual"]],
  ["SAME_ACCOUNT_SWITCH", ["one-browser", "owner-choice-required",
    "enable-account-or-choose-another", "manual"]],
  ["MODEL_SELECTION_REQUIRED", ["model-unavailable",
    "model-unavailable", "choose-another-model", "manual"]],
  ["ACCOUNT_MODEL_MISMATCH", ["model-unavailable",
    "model-unavailable", "choose-another-model", "manual"]],
  ["MODEL_NOT_IN_ACCOUNT_CATALOGUE", ["model-unavailable",
    "model-unavailable", "choose-another-model", "manual"]],
  ["ACCOUNT_IDENTITY_REQUIRED", ["identity",
    "account-model-identity-required", "select-account-scoped-model",
    "manual"]],
  // A switch without its hash-only checkpoint handoff cannot move
  // the conversation: resume from a checkpoint or start new.
  ["CHECKPOINT_HANDOFF_REQUIRED", ["conversation-state",
    "checkpoint-mismatch", "start-new-conversation", "manual"]],
  ["ACCOUNT_PACING_UNRESOLVED", ["operation-failed",
    "diagnostics-failed", "send-bug-monitor-file", "unknown"]]
])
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
  // H81-10: a two-segment all-alpha slash shape is a relative
  // path (home/ali, ali/documents), never a model label; labels
  // with a slash carry a digit/version (GPT-5/Mini, meta/llama-3).
  if (/^[A-Za-z]+(?:\/[A-Za-z]+)+$/.test(trimmed)) return null
  // Non-ASCII digit phones/cards are the same shape in another
  // script: judge the Unicode digit skeleton too.
  if ((trimmed.match(/\p{Nd}/gu) || []).length >= 7
    && /^[\p{L}\p{Nd} ().+-]+$/u.test(trimmed)) return null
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

// Dispatch evidence merge (cycle 54 H53-1, widened cycle 57
// H56-8): every stamp spelling a producer can carry is read,
// wherever it rides -- top level, the error, the retry bag, the
// detail bag, a nested retry/detail/error bag, the error.cause
// chain, or a counts bag (dispatchCount, and the counted sends /
// chatPosts tallies a turn that reached the site leaves behind).
// Reading only the error's own dispatched/dispatchState let a hard
// stamp in any other spelling or bag (detail.dispatchedState
// "dispatched", retry.dispatchState, error.counts.dispatchCount
// > 0, counts.sends/chatPosts > 0, a dispatched error.cause, a
// contradictory second state spelling, retry state/safety
// "unsafe") be laundered by a stale dispatched:false into
// not-dispatched plus wait-then-retry-manually guidance: a
// duplicate-send invitation.
// The most severe stamp wins, exactly as cli-errors dispatchRiskOf
// reads it: hard dispatch > uncertain > attempted > bounded
// not-delivered proof (notDispatched:true) > not-dispatched claim.
// Cycle 60 H59-1: notDispatched:true beside dispatchAttempted:true
// is a contradictory stamp pair, not bounded proof: one stamp says
// the site never received the turn, the other says a dispatch was
// attempted, and no stamp here proves which is stale. The pair
// merges to uncertain (unknown dispatch, do-not-resend guidance),
// never to proven not-dispatched with retry guidance: laundering
// it into wait-then-retry-manually was a duplicate-send invitation.
// Only proven not-dispatched with no harder or contradictory stamp
// earns retry guidance. Bounded, cycle-safe: bags expand two nested
// levels, the cause chain four.
// Structural dispatch evidence (cycle 75 H74-1) and the full
// stamp/tally merge live in dispatch-evidence.mjs, shared with
// the CLI face (cycle 78 H77-3): the walk now also enters the
// bugContext/bug/toolLoop/counts/internalPhase bags and reads
// repair tallies in their tool-loop context, which this layer
// used to miss beside a stale dispatched:false.
const DISPATCH_STAMP_KEYS = ["dispatched", "dispatchAttempted",
  "notDispatched", "clickNotDelivered", "dispatchState",
  "dispatchedState", "dispatchUncertain", "uncertainDispatch",
  "dispatchCount", "sends", "chatPosts"]
// The stamp fields a bag carries, for adapters that rebuild an
// event/error and must not drop a spelling on the way (H53-1).
const dispatchStampsOf = (bag) => plain(bag) || bag instanceof Error
  ? Object.fromEntries(DISPATCH_STAMP_KEYS
      .filter((key) => bag[key] !== undefined)
      .map((key) => [key, bag[key]])) : {}
function dispatchEvidenceOf(...bags) {
  const evidence = readDispatchEvidence(bags)
  if (evidence.count !== null)
    evidence.count = boundedInt(evidence.count, 100_000)
  return evidence
}
// Merged dispatched truth from evidence, or the caller's fallback
// (boolean/null) when no stamp speaks at all.
function mergedDispatched(evidence, fallback = null) {
  if (evidence.hard) return true
  if (evidence.uncertain) return null
  if (evidence.boundedNot) return false
  if (evidence.attempted) return true
  if (evidence.provenNot || evidence.attemptFalse) return false
  return fallback
}

export function classifyBugError(error) {
  if (!error) return null
  // A thrown string naming an exact code is that code, not a generic
  // runtime failure; only the closed-vocabulary head is read.
  const source = typeof error === "string" ? { message: error }
    : plain(error) || error instanceof Error ? error : {}
  // H84-13: UNINSTALL_* is an exact allowlist, never a prefix
  // family: the old `|| /^UNINSTALL_.../` arm bypassed codeShapeOk
  // entirely (operator precedence), so an unbounded crafted code
  // carrying a phone/secret-shaped suffix was recorded verbatim in
  // the monitor file and summary. Only the codes uninstall.mjs /
  // cli-errors / bin actually emit may cross, shape-checked like
  // every other code.
  const UNINSTALL_CODES = new Set(["UNINSTALL_FAILED",
    "UNINSTALL_UNSAFE", "UNINSTALL_UNSAFE_PIN",
    "UNINSTALL_REGISTRY_FAILED", "UNINSTALL_DELETE_FAILED"])
  const codeAllowed = (value) => codeShapeOk(value)
    && !/(?:SK|RK|WHSEC)_(?:LIVE|TEST)/.test(value)
    && (/^(?:BROWSER|ARENA|INVALID|MODEL|COOKIE|ONE|MAXROUTER|EXISTING|ACCOUNT|SELF_UPDATE)_/.test(value)
      || ACCOUNT_ROUTING_CODES.has(value)
      || value === "UNKNOWN_SITE"
      || value === "UNSAFE_BROWSER_PROFILE_DIRECTORY"
      // Local profile/uninstall failures (cycle 75 H74-5): the exact
      // codes bin/maxrouter and cli-errors already name. Without
      // them a detail.code-only PROFILE_DELETE_FAILED/UNINSTALL_*
      // particle classified as BROWSER_OPERATION_FAILED, failed the
      // detail-code synthesis check, and filed as succeeded/working.
      || value === "PROFILE_DELETE_FAILED"
      // C2: exact mapping-marker refusal (profiles.mjs), not a
      // prefix widening; UNINSTALL_* stays the exact H84-13 set.
      || value === "MAPPING_PROFILE_MARKER_CLEAR_FAILED"
      || UNINSTALL_CODES.has(value))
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
  // Cycle 44 H43-2: a quota flag must never launder an ambiguous
  // dispatched turn into a manual rate-limit/quota stop. An
  // uncertain-family code, or an explicit ambiguous dispatch stamp
  // (null dispatched/dispatchAttempted, unknown/uncertain/
  // dispatch-pending state in either spelling) riding with a
  // quota flag, means the turn may already be on the site: class
  // uncertain, safety unsafe, cause uncertain-dispatch with
  // do-not-resend (quota gate/inner stage still recorded beside
  // it). A proven quota stop carries no ambiguous stamp:
  // pre-dispatch quota (notDispatched) and a proven post-submit
  // quota refusal (dispatched/dispatchAttempted true) keep their
  // exact quota-login/rate-limit class below.
  const quotaFlag = source.guestQuotaGate === true
    || ["guest", "limit"].includes(source.quotaGate)
    || ["guest-quota", "quota-limit"].includes(source.authState)
    || ["quota-login", "rate-limit"].includes(source.class)
    || /QUOTA/.test(code)
  const uncertainCode = code === "BROWSER_TURN_UNCERTAIN"
    || code === "BROWSER_AMBIGUOUS_RESPONSE"
    || (/_UNCERTAIN(?:_|$)/.test(code) && /TURN|SWITCH/.test(code))
    || /_UNPROVEN(?:_|$)/.test(code)
  // Every bag/spelling (H53-1): a nested retry/detail/counts
  // uncertain stamp riding with a quota flag is the same ambiguous
  // turn as a top-level null stamp.
  const sourceEvidence = dispatchEvidenceOf(source)
  const ambiguousDispatch = sourceEvidence.uncertain
    || sourceEvidence.detailUncertain
  let errorClass = "runtime", retrySafety = "unknown"
  if (SUCCESS_CODES.has(code)) {
    errorClass = "none"; retrySafety = "not-applicable"
  } else if (ACCOUNT_ROUTING_CODES.has(code)) {
    // Exact account-routing diagnosis (see table): never the
    // generic operation-failed bucket, never a quota/identity
    // substring guess.
    const [routingClass, , , routingRetry] =
      ACCOUNT_ROUTING_CODES.get(code)
    errorClass = routingClass; retrySafety = routingRetry
  } else if (quotaFlag && (uncertainCode || ambiguousDispatch)) {
    errorClass = "uncertain"; retrySafety = "unsafe"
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
  } else if (code === "PROFILE_DELETE_FAILED"
      || code.startsWith("UNINSTALL_")) {
    // H74-5: a local profile-delete/uninstall failure, never a
    // generic runtime/operation failure and never a success.
    // causeNextRaw names the exact cause/next step per code.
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
  } else if (/ARENA_(?:SWITCH|TOOLS_REQUIRE|TURN_IN_PROGRESS)/.test(code)
      || code.includes("BROWSER_ARENA_SWITCH")) {
    // Arena section-switch / tool-section guards are pre-dispatch
    // manual stops, not tool failures, despite TOOL in the code.
    errorClass = "arena-section"; retrySafety = "manual"
  } else if (code === "UNKNOWN_SITE"
      || code === "BROWSER_TOOL_CALL_NOT_ALLOWED"
      || code === "BROWSER_TOOL_HISTORY_INVALID") {
    errorClass = "invalid-request"; retrySafety = "manual"
  } else if (/^ACCOUNT_(?:OPERATION_FAILED|PACING_UNRESOLVED)$/.test(code)) {
    errorClass = "operation-failed"; retrySafety = "unknown"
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
  } else if (code === "EXISTING_BROWSER_SETUP_BUSY") {
    // Cycle 50 H49-1: a concurrent setup run holds the setup
    // lock (inner stage setup-lock); wait, never a bridge failure.
    errorClass = "transient"; retrySafety = "manual"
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
  } else if (code === "BROWSER_SESSION_CAPACITY") {
    // A full bounded local guard/queue, never a conversation that
    // is merely busy: waiting alone cannot evict unresolved turns,
    // so the manual step is finishing work or restarting the host
    // (causeNextOf names which from the inner stage). Before the
    // generic CAPACITY substring below.
    errorClass = "transient"; retrySafety = "manual"
  } else if (code === "BROWSER_QUEUE_TIMEOUT"
      || code === "BROWSER_WINDOW_QUEUE_TIMEOUT") {
    // Queue expiry is proven pre-dispatch by construction (the
    // queued work is removed and never starts later): a manual
    // wait-then-retry, never unknown dispatch.
    errorClass = "transient"; retrySafety = "manual"
  } else if (code === "BROWSER_HOST_TURN_TIMEOUT") {
    errorClass = "transient"
    const timeoutEvidence = dispatchEvidenceOf(source)
    retrySafety = (timeoutEvidence.boundedNot
        || timeoutEvidence.attemptFalse)
      && !timeoutEvidence.hard && !timeoutEvidence.uncertain
      && !timeoutEvidence.attempted ? "manual" : "unknown"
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
  // H86-7: a shape-only field name is a PII carrier
  // (aliceSmithHomeAddress); only the closed bridge-field
  // vocabulary survives, anything else names unknown-field so
  // the evidence that a field was refused is never lost.
  const validationField = BRIDGE_FIELDS.has(source.validationField)
    ? source.validationField
    : typeof source.validationField === "string"
        && source.validationField ? "unknown-field" : null
  const innerStage = innerStageOf(source, code)
  return { class: errorClass, code, name, retrySafety,
    ...(validationField ? { validationField } : {}),
    ...(innerStage ? { innerStage } : {}) }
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
  "composer-draft-present", "update-failed", "identity-drift",
  "conversation-conflict", "conversation-busy", "checkpoint-mismatch",
  "control-obstructed", "send-disabled", "generating-unproven",
  "model-test-failed", "session-capacity", "session-mode-changed",
  "profile-delete-failed", "uninstall-failed", "incognito-window",
  "unknown"])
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
  "run-connect-once", "run-bug-monitor-self-test",
  "reselect-model-manually", "resolve-overlay-in-site-tab",
  "restart-host-then-retry",
  "wait-for-complete-release", "repair-update-manually",
  "close-browser-then-retry", "open-regular-browser-window",
  "forget-mapping-profile-and-reconnect"])
// Per-site health verdict states (owner rule 2026-12-24): the
// summary/bundle/report answer "which sites work, which are blocked
// and exactly why" without reading raw particles. Closed enum.
export const BUG_SITE_VERDICTS = Object.freeze(["working",
  "blocked-login", "blocked-layout", "blocked-catalogue",
  "bridge-down", "unsupported-by-design", "blocked-human-verification",
  "blocked-terms", "blocked-network", "blocked-uncertain",
  "blocked-quota", "blocked-owner-choice", "blocked-launch",
  "blocked-timeout", "cancelled", "blocked-identity",
  "blocked-conversation", "blocked-hang", "blocked-other",
  "unknown-no-evidence"])
// Evidence fields a failure particle can carry; evidenceCompleteness
// names which are present/missing so a bundle reader knows whether
// the diagnosis is certain or which one action completes it.
export const BUG_EVIDENCE_FIELDS = Object.freeze(["error-code", "stage",
  "inner-stage", "validation-field", "identity-field", "auth-state",
  "quota-gate", "gate", "http-status", "dispatched-state",
  "extension-version", "missing-controls", "observed-controls"])
export const BUG_EVIDENCE_COMPLETIONS = Object.freeze(["none",
  "run-connect-once", "sign-in-then-connect", "reload-tab-then-connect",
  "open-browser-then-connect", "send-bug-bundle",
  // Bridge-token/ipc evidence (N11): a connect run cannot complete
  // evidence while the token is refused or another host owns the
  // IPC endpoint; name the exact unblocking action instead.
  "rerun-setup-then-connect", "close-other-host-then-connect"])
const SESSION_AUTH_STATES = new Set(["signed-in", "signed-out", "guest", "unknown"])
function causeNextRaw({ errorClass, code, gate, outcome, dispatched, stage,
  quotaGate, challengeKind = null, challengeObserved = null,
  gateSignal = null, termsGate = null, authState = null,
  innerStage = null, operation = null }) {
  // A chat/tool-loop turn (or the chat-turn stage) may already be
  // dispatched; connect/discovery/doctor dispatched nothing, so
  // their exact manual guidance stands even with dispatched null.
  const dispatchRelevant = ["chat", "tool-loop"].includes(operation)
    || stage === "chat-turn"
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
  // An uncertain-class turn that is not proven undispatched keeps
  // the uncertain-dispatch cause even when a quota/auth/gate flag
  // rides along (H43-2): the gate branches below would otherwise
  // relabel it quota/login with sign-in/wait guidance. The quota
  // gate, auth state and inner stage still record why/where.
  if (errorClass === "uncertain" && dispatched !== false
    && dispatchRelevant)
    return { cause: "uncertain-dispatch",
      nextAction: "do-not-resend-check-site-tab" }
  // Account-routing refusals are pre-dispatch and exact (see
  // table): a gate/auth claim riding along cannot relabel an
  // identity collision or an unconfirmed switch as a site gate.
  if (ACCOUNT_ROUTING_CODES.has(code)) {
    const [, cause, nextAction] = ACCOUNT_ROUTING_CODES.get(code)
    return { cause, nextAction }
  }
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
  if (AUTH_STATES.has(authState) || authState === "signed-out")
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
  // The native host's bridge particle stages this bridge-chat-turn
  // (operation chat), not chat-turn, so dispatch relevance -- not
  // the exact stage string -- decides (cycle 42 H41-1: the exact
  // match filed it response-invalid/reload-and-retry, resend
  // guidance over an unknown dispatch).
  if (/^EXISTING_BROWSER_(?:FAILED|RESPONSE_INVALID|STATE_UNKNOWN|IPC_)/.test(code || "")
    && dispatchRelevant && dispatched !== false)
    return { cause: "uncertain-dispatch",
      nextAction: "do-not-resend-check-site-tab" }
  if (code === "EXISTING_BROWSER_NOT_SET_UP")
    return { cause: "extension-not-set-up", nextAction: "run-existing-browser-setup" }
  if (code === "EXISTING_BROWSER_UNAUTHORIZED" || code === "EXISTING_BROWSER_IPC_UNTRUSTED")
    return { cause: "bridge-token-refused", nextAction: "rerun-setup-and-restart-browser" }
  if (code === "EXISTING_BROWSER_IPC_OCCUPIED")
    return { cause: "bridge-ipc-occupied", nextAction: "close-other-native-host" }
  // Only an incognito (or no regular) window was available, so no
  // site tab was opened there: a guest/incognito session would
  // sign in as a foreign/guest account and its history would
  // evaporate with the window (H83-9). Exact next step is a
  // regular window, never reopening the incognito tab.
  if (innerStage === "tab-incognito-window")
    return { cause: "incognito-window",
      nextAction: "open-regular-browser-window" }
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
  if (code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE") {
    // Oversize after the chat command reached the extension means
    // the turn may already be dispatched: never advise a retry.
    // Only a proven pre-dispatch refusal (dispatched === false)
    // is a fix-the-request stop. Bridge particles stage this
    // bridge-chat-turn, so dispatch relevance decides (H41-1).
    if (dispatchRelevant && dispatched !== false)
      return { cause: "uncertain-dispatch",
        nextAction: "do-not-resend-check-site-tab" }
    return { cause: "invalid-request", nextAction: "fix-request-and-retry" }
  }
  // An unwired existing-browser site (G4F/T3/AskAI/Infinall) is a
  // missing map on that surface, not a malformed request: fixing
  // the request cannot wire it. Account-mode misuse is the owner's
  // mode choice; cookie/Google automation refusals keep reconnect.
  if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED")
    // Switching to the isolated browser does not enable these four
    // sites either (same missing reviewed map/driver there), so the
    // only honest next action is the reviewed mapping work itself.
    return { cause: "mapping-missing",
      nextAction: "update-site-mapping" }
  if (code === "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED")
    return { cause: "owner-choice-required", nextAction: "reconnect-website" }
  if (/EXISTING_BROWSER_(COOKIE_PASTE_NOT_USED|GOOGLE_NOT_AUTOMATED)/.test(code || ""))
    return { cause: "invalid-request", nextAction: "reconnect-website" }
  if (code === "EXISTING_BROWSER_SETUP_BUSY")
    // Cycle 50 H49-1: setup lock held by a concurrent run (inner
    // stage setup-lock); the bridge was not touched by this run.
    return { cause: "monitor-lock-contended",
      nextAction: "wait-for-current-operation" }
  // A connected extension whose ID is not the pinned identity is
  // an old/wrong copy: the exact step is removing it, loading this
  // package's extension folder, rerunning setup and restarting the
  // browser (cli-errors names the same step), never checking the
  // site tab or fixing the chat request. Pre-dispatch by
  // construction (setup validation / ping handshake).
  if (code === "EXISTING_BROWSER_EXTENSION_ID_MISMATCH")
    return { cause: "bridge-failed",
      nextAction: "rerun-setup-and-restart-browser" }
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
  if (code === "BROWSER_BUG_MONITOR_TARGET_REFUSED")
    // Bundle --out named a protected tree / existing non-bundle
    // file (H23-1): the exact step is a fresh --out path, not a
    // permissions fix.
    return { cause: "local-files-untrusted",
      nextAction: "fix-request-and-retry" }
  if (MONITOR_UNSAFE_CODE.test(code || ""))
    return { cause: "local-files-untrusted",
      nextAction: "fix-local-file-permissions" }
  if (/^SELF_UPDATE_(?:CHECK_FAILED|RATE_LIMITED|DOWNLOAD_REFUSED)$/.test(code || ""))
    return { cause: "update-failed", nextAction: "check-network-or-proxy" }
  // Cycle 52 H51-7: a refused incomplete/unprovable release
  // package (inner stage package-validate) must never advise
  // retrying that same release; the exact step is waiting for
  // a later complete release, previous version intact.
  if (code === "SELF_UPDATE_PACKAGE_INVALID")
    return { cause: "update-failed",
      nextAction: "wait-for-complete-release" }
  // Cycle 82 H81-1: a permission-expanding release refuses at
  // package-validate with the added entries named; retrying it
  // can never succeed, so the exact step is a same-or-narrower
  // release (or manual setup to review a wider set), previous
  // version intact.
  if (code === "SELF_UPDATE_PERMISSION_EXPANSION")
    return { cause: "update-failed",
      nextAction: "wait-for-complete-release" }
  if (/^SELF_UPDATE_(?:INSTALL_INVALID|ROLLBACK_FAILED)$/.test(code || ""))
    return { cause: "update-failed",
      nextAction: "rerun-setup-and-restart-browser" }
  // Cycle 70 H69-9: a crash mid-apply left the apply journal
  // behind; the install is mixed and must be repaired by running
  // the update again (or re-extracting the complete release),
  // never read as up to date.
  if (code === "SELF_UPDATE_INCOMPLETE_APPLY")
    return { cause: "update-failed",
      nextAction: "repair-update-manually" }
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
  // H74-5: exact local-cleanup diagnosis, mirroring cli-errors:
  // a locked profile/uninstall target is closed-browser-then-retry
  // (verify the site/profile ID first for a profile delete), an
  // unsafe uninstall target is a local-files fix, never a browser
  // install step and never a success.
  if (code === "PROFILE_DELETE_FAILED")
    return { cause: "profile-delete-failed",
      nextAction: "close-browser-then-retry" }
  if (/^UNINSTALL_(?:UNSAFE|UNSAFE_PIN)$/.test(code || ""))
    return { cause: "uninstall-failed",
      nextAction: "fix-local-file-permissions" }
  if (/^UNINSTALL_/.test(code || ""))
    return { cause: "uninstall-failed",
      nextAction: "close-browser-then-retry" }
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
  if (code === "EXISTING_BROWSER_POPUP_BUSY")
    return { cause: "bridge-failed", nextAction: "wait-for-current-operation" }
  if (/EXISTING_BROWSER_/.test(code || ""))
    return { cause: "bridge-failed",
      nextAction: "check-site-tab-manually" }
  // Precision families (owner live report 2026-12-25: top cause
  // state-unproven=61, drift/conflict repeats with no inner stage):
  // a classified failure names its exact cause and next step here,
  // never the generic state-unproven/check-the-tab pair. The inner
  // stage naming WHICH control/phase broke rides in detail.innerStage
  // (guard test: a verdict in these families without it is a defect).
  // Identity drift/unproven (cycle 24 H23-2): manual reselect is
  // resend guidance, so only a proven not-dispatched turn (or a
  // non-chat operation that dispatched nothing) may be advised it.
  // Unknown/null/true dispatch on a chat turn means the prompt may
  // already be in the conversation: do not resend, check the tab.
  if (/IDENTITY_DRIFT/.test(code || ""))
    return dispatched === false || !dispatchRelevant
      ? { cause: "identity-drift",
          nextAction: "reselect-model-manually" }
      : { cause: "identity-drift",
          nextAction: "do-not-resend-check-site-tab" }
  if (/_IDENTITY_UNPROVEN(?:_|$)/.test(code || "")
      || code === "MODEL_TEST_SELECTION_UNPROVEN")
    return dispatched === true
      ? { cause: "uncertain-dispatch",
          nextAction: "do-not-resend-check-site-tab" }
      : dispatched === false || !dispatchRelevant
        ? { cause: "identity-drift",
            nextAction: "reselect-model-manually" }
        : { cause: "identity-drift",
            nextAction: "do-not-resend-check-site-tab" }
  if (/GENERATING_UNPROVEN/.test(code || ""))
    return dispatched === false
      ? { cause: "generating-unproven",
          nextAction: "check-site-tab-manually" }
      : { cause: "uncertain-dispatch",
          nextAction: "do-not-resend-check-site-tab" }
  if (code === "BROWSER_CONVERSATION_CONFLICT")
    // Cycle 34 E33-2: thread drift found AFTER the send click
    // (conflict-thread-unproven, dispatched) may already have
    // landed the turn in some thread -- start-new-conversation
    // there reads as resend guidance and duplicates it. Only a
    // proven not-dispatched conflict (or a non-chat operation)
    // may be advised a new conversation.
    return dispatched === false || !dispatchRelevant
      ? { cause: "conversation-conflict",
          nextAction: "start-new-conversation" }
      : { cause: "conversation-conflict",
          nextAction: "do-not-resend-check-site-tab" }
  // Cycle 58 H57-1: existingBrowser flipped against the session
  // mode pinned at runtime creation. Proven pre-dispatch by
  // construction (the harness refuses before profile/account
  // resolution), so the exact step is restarting the host to pin
  // the new mode (or flipping the config back); causeNextOf still
  // overrides to do-not-resend when dispatch is unknown/proven.
  if (code === "BROWSER_SESSION_MODE_CHANGED")
    return { cause: "session-mode-changed",
      nextAction: "restart-host-then-retry" }
  if (code === "BROWSER_SESSION_CAPACITY")
    // Exact capacity diagnosis (cycle 19 Z4): a stamped
    // queue-capacity is a full local queue that drains as work
    // finishes; any other (including unstamped) capacity is the
    // bounded safety guard, whose unresolved turns are never
    // evicted to make room, so waiting alone cannot clear it and
    // the exact step is restarting the host/plugin. Filing both
    // as conversation-busy/wait hid the restart step forever.
    return innerStage === "queue-capacity"
      ? { cause: "conversation-busy",
          nextAction: "wait-for-current-operation" }
      : { cause: "session-capacity",
          nextAction: "restart-host-then-retry" }
  if (code === "BROWSER_CONVERSATION_BUSY"
      || /ARENA_(?:SWITCH_(?:MID|PENDING)|TURN_IN_PROGRESS)|BROWSER_ARENA_SWITCH_(?:CONFLICT|NOT_BETWEEN_TURNS)/.test(code || ""))
    return { cause: "conversation-busy",
      nextAction: "wait-for-current-operation" }
  if (code === "BROWSER_AMBIGUOUS_RESPONSE" && dispatched === false)
    return { cause: "state-unproven",
      nextAction: "check-site-tab-manually" }
  // Cycle 40 H39-1: start-new-conversation is resend guidance for
  // a checkpoint turn. Only proven not-dispatched earns it; a
  // dispatched or dispatch-unknown (uncertain stamp, or no stamp
  // at all) checkpoint turn may already be on the site, so the
  // exact step is do-not-resend/check-the-tab, never a fresh
  // conversation presented as safe.
  if (/CHECKPOINT_(?:CONFLICT|HISTORY_MISMATCH|MODEL_MISMATCH|PROFILE_MISMATCH|SITE_MISMATCH|SECTION_MISMATCH)/.test(code || ""))
    return { cause: "checkpoint-mismatch",
      nextAction: dispatched === false
        ? "start-new-conversation" : "do-not-resend-check-site-tab" }
  if (/CHECKPOINT_(?:NOT_FOUND|TERMINAL)/.test(code || ""))
    return { cause: "checkpoint-mismatch",
      nextAction: dispatched === false
        ? "start-new-conversation" : "do-not-resend-check-site-tab" }
  if (code === "BROWSER_CHECKPOINT_CAPACITY")
    return { cause: "one-browser-blocked",
      nextAction: "finish-or-close-tab-manually" }
  if (/CHECKPOINT_UNSAFE|ARENA_SWITCH_RECORD_UNSAFE/.test(code || ""))
    return { cause: "local-files-untrusted",
      nextAction: "fix-local-file-permissions" }
  if (code === "BROWSER_WINDOW_CHECKPOINT_REQUIRED")
    return { cause: "checkpoint-mismatch",
      nextAction: dispatched === false
        ? "start-new-conversation" : "do-not-resend-check-site-tab" }
  if (code === "BROWSER_WINDOW_ACCOUNT_JAR_CONFLICT")
    return { cause: "one-browser-blocked",
      nextAction: "finish-or-close-tab-manually" }
  if (code === "BROWSER_COMPOSER_MISMATCH")
    return { cause: "composer-draft-present",
      nextAction: "clear-composer-draft-manually" }
  if (code === "BROWSER_CONTROL_OBSTRUCTED")
    return { cause: "control-obstructed",
      nextAction: "resolve-overlay-in-site-tab" }
  // Cycle 69 H68-1: the resolved control's native semantics
  // (form submit/reset, link navigation) would have fired
  // instead of the intended action, so the click was refused
  // not-dispatched with the draft/tab untouched. That is a
  // changed control shape, not a mapping the user can fix by
  // resending: check the site tab manually, then retry.
  if (innerStage === "click-native-action")
    return { cause: "layout-changed",
      nextAction: "check-site-tab-manually" }
  // Cycle 70 H69-6: contenteditable fill focus/selection was
  // proven in a rival editor (or could not be proven inside
  // the intended composer), so the fill refused
  // not-dispatched with every draft untouched. The exact step
  // is checking the site tab manually, then retrying -- not a
  // mapping update and never a blind resend.
  if (innerStage === "composer-identity")
    return { cause: "layout-changed",
      nextAction: "check-site-tab-manually" }
  // Cycle 73 H72-1: an Arena @mention (Side-by-Side) chip was
  // found by the pre-mutation guard, before any Mode/Modality/
  // picker/model/New Chat click could destroy the chip, the
  // user's draft or their surface. Proven not-dispatched with
  // zero clicks; the exact step is the owner clearing the
  // @mention / choosing the section or model manually in the
  // Arena tab, then retrying -- never a blind resend.
  if (code === "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE"
      && innerStage === "arena-mention-chip-precheck")
    return { cause: "owner-choice-required",
      nextAction: "choose-section-or-model-manually" }
  if (code === "BROWSER_SEND_DISABLED")
    return { cause: "send-disabled",
      nextAction: "check-site-tab-manually" }
  if (/PREFLIGHT_(?:OFF_SITE|TAB_CLOSED)/.test(code || ""))
    return { cause: "not-connected", nextAction: "reopen-site-tab" }
  if (code === "BROWSER_PREFLIGHT_MODEL_MISMATCH")
    return { cause: "model-unavailable", nextAction: "choose-another-model" }
  if (code === "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    return { cause: "composer-draft-present", nextAction: "clear-composer-draft-manually" }
  if (code === "BROWSER_PREFLIGHT_COMPOSER_NOT_READY")
    return { cause: "layout-changed", nextAction: "check-site-tab-manually" }
  if (/^BROWSER_PREFLIGHT_/.test(code || ""))
    return { cause: "state-unproven", nextAction: "reload-site-tab-and-retry" }
  if (code === "BROWSER_SWITCH_TARGET_NOT_READY"
      || code === "BROWSER_ARENA_ROUTE_REFUSED"
      || /ARENA_(?:LABEL_SECTION_AMBIGUOUS|ROUTING_HINT_CONFLICT|SECTION_(?:AMBIGUOUS|UNKNOWN|DRIFT|OUT_OF_SCOPE)|VIEW_OUT_OF_SCOPE)|BROWSER_ARENA_(?:SECTION_(?:AMBIGUOUS|UNKNOWN|DRIFT)|WRONG_SECTION)/.test(code || ""))
    return { cause: "owner-choice-required",
      nextAction: "choose-section-or-model-manually" }
  if (/(?:^|_)SECTION_LOCKED$/.test(code || ""))
    return { cause: "model-unavailable",
      nextAction: "choose-another-model" }
  if (code === "BROWSER_ARENA_SWITCH_RECORD_INVALID")
    return { cause: "invalid-request",
      nextAction: "fix-request-and-retry" }
  if (code === "ARENA_STOP_NAVIGATION_FAILED")
    return { cause: "network", nextAction: "check-network-or-proxy" }
  // Inspector capture/guide/surface outcome codes are inspector
  // stops naming the tab to inspect, never a tool guard to report.
  if (/^ARENA_(?:CAPTURE|GUIDE|SURFACE|VIEW)_/.test(code || ""))
    return { cause: "inspector-stop",
      nextAction: "check-site-tab-manually" }
  // Host tool-request shape refusals are fixed by fixing the
  // request; only marker/result protocol mismatches (guard detail
  // rides along) stay tool-guard/send-the-file.
  if (/^BROWSER_TOOL_(?:ARGUMENTS_INVALID|ARGUMENT_ADDITIONAL|CALL_INVALID|CALL_MULTIPLE|CALL_TOO_LARGE|CALL_REQUIRED|CALL_NOT_ALLOWED|HISTORY_INVALID|OPT_IN_INVALID|OPT_IN_REQUIRED|SCHEMA_INVALID|SCHEMA_KEYWORD_ESCALATED|SCHEMA_SHALLOW_GAP|SCHEMA_UNSUPPORTED)$/.test(code || "")
      || code === "BROWSER_AGENT_GUARD_INVALID_INPUT")
    return { cause: "invalid-request",
      nextAction: code === "BROWSER_TOOL_CALL_NOT_ALLOWED"
        || code === "BROWSER_TOOL_HISTORY_INVALID"
        ? "use-isolated-browser-mode-or-wait-for-map"
        : "fix-request-and-retry" }
  if (/^BROWSER_AGENT_(?:LOOP_DETECTED|LOOP_GUIDANCE|STEP_BUDGET_EXHAUSTED)$/.test(code || ""))
    return { cause: "tool-guard",
      nextAction: "start-new-conversation" }
  // C2: mapping marker could not be cleared; the producer's exact
  // step is forgetting the mapping profile, then reconnecting --
  // never update-the-map (the map is not what broke).
  if (code === "MAPPING_PROFILE_MARKER_CLEAR_FAILED")
    return { cause: "local-files-untrusted",
      nextAction: "forget-mapping-profile-and-reconnect" }
  // Answer landed but its checkpoint boundary could not persist:
  // success unclaimed, exact turn never resent (runtime producer).
  if (code === "BROWSER_CHECKPOINT_BOUNDARY_FAILED")
    return { cause: "checkpoint-mismatch",
      nextAction: "do-not-resend-check-site-tab" }
  // Arena profile binding conflict: another profile/account owns
  // the surface; choose explicitly, never a tool guard.
  if (code === "BROWSER_ARENA_PROFILE_CONFLICT")
    return { cause: "identity-drift",
      nextAction: "check-sign-in-and-refresh-models" }
  if (/^MODEL_TEST_/.test(code || ""))
    return { cause: "model-test-failed",
      nextAction: "send-bug-monitor-file" }
  if (code === "UNKNOWN_SITE")
    return { cause: "invalid-request",
      nextAction: "fix-request-and-retry" }
  // Self-update reload pending (cycle 49 E5): new site work was
  // refused proven-not-dispatched while the extension finishes
  // in-flight work and reloads. The exact step is waiting for
  // that reload, never reopening the site tab.
  if (code === "BROWSER_TAB_UNAVAILABLE"
      && innerStage === "update-reload")
    return { cause: "conversation-busy",
      nextAction: "wait-for-current-operation" }
  // H72-2: MaxRouter's tab was still navigating (pendingUrl) to
  // a thread-proof-passing target when the bounded wait ran out,
  // so nothing was dispatched into the document being replaced.
  // The exact step is waiting for that tab to finish loading and
  // retrying deliberately -- not reopening the tab (it exists)
  // and never a blind resend.
  if (code === "BROWSER_TAB_UNAVAILABLE"
      && innerStage === "pinned-tab-navigating")
    return { cause: "identity-drift",
      nextAction: "wait-then-retry-manually" }
  if (code === "BROWSER_TAB_UNAVAILABLE")
    return { cause: "not-connected", nextAction: "reopen-site-tab" }
  if (code === "EXISTING_BROWSER_POPUP_BUSY")
    return { cause: "bridge-failed",
      nextAction: "wait-for-current-operation" }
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
  // Cycle 71 H70-5: a codeless dispatch-relevant failure (chat /
  // tool-loop, or the chat-turn stage) with dispatch not proven
  // undispatched may already be in the conversation: the exact
  // cause is uncertain-dispatch and the next step is
  // do-not-resend/check-the-site-tab, never unknown/send-the-file
  // beside manual safety. Explicit human-gate stamps returned
  // their exact gate step above; proven not-dispatched and
  // non-chat shapes keep the guidance below. (Codeless cancel is
  // named at the top: cause cancelled, same next step.)
  if (!code && dispatchRelevant && outcome === "failed"
      && dispatched !== false)
    return { cause: "uncertain-dispatch",
      nextAction: "do-not-resend-check-site-tab" }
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
      // H39-1: a corrupt/expired checkpoint whose turn dispatch
      // is unknown may already have landed that turn; starting a
      // new conversation is advised only on proven not-dispatched.
      if (/CHECKPOINT_(?:CORRUPT|INVALID)/.test(code || ""))
        return { cause: "checkpoint-corrupt",
          nextAction: dispatched === false
            ? "start-new-conversation" : "do-not-resend-check-site-tab" }
      if (/CHECKPOINT_EXPIRED/.test(code || ""))
        return { cause: "checkpoint-expired",
          nextAction: dispatched === false
            ? "start-new-conversation" : "do-not-resend-check-site-tab" }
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
// Retry-guidance guard (cycle 16 U4): a resend/retry next step for
// a dispatch-relevant operation (chat/tool-loop, or the chat-turn
// stage) is advised ONLY when dispatch is proven not-dispatched
// (dispatched === false). Unknown/null/true dispatch means the
// turn may already be in the conversation: do not resend, check
// the site tab/conversation first. Proven pre-dispatch timeout
// families (queue/busy/capacity/sign-in) keep their wait guidance:
// those codes by construction precede any dispatch. Non-chat
// operations (connect/discovery/doctor) dispatched nothing and
// keep their exact reconnect/reload guidance.
const RETRY_NEXT_ACTIONS = new Set(["wait-then-retry-manually",
  "fix-request-and-retry", "reload-extension-and-retry",
  "reload-site-tab-and-retry",
  // Manual reselect implies sending again (H23-2): same guard.
  "reselect-model-manually",
  // Starting a new conversation over a dispatch-unknown turn
  // invites resending it there (H39-1): same guard.
  "start-new-conversation"])
const PRE_DISPATCH_TIMEOUT_CODE =
  /QUEUE|BUSY|CAPACITY|SIGN_IN_TIMEOUT|SIGN_IN_IN_PROGRESS/
// Setup/config/monitor/update refusals happen before any chat
// dispatch by construction (same family cli-errors M30-1
// names): with dispatch merely unknown their exact setup step
// stands below. A proven/uncertain dispatch stamp outranks even
// these (cycle 51 H50-1, all codes): several carry a literal
// fix-request-and-retry step, and retry advice over a turn that
// may already be in the conversation is never exact, whatever
// family the code belongs to; the cause still names the setup
// refusal precisely beside do-not-resend.
const SETUP_EXEMPT_CODE =
  /^(?:EXISTING_BROWSER_(?:NOT_SET_UP|SITE_INVALID|EXTENSION_ID_INVALID|EXTENSION_ID_MISMATCH|HOST_PATH_INVALID|SETUP_BUSY|COMMAND_INVALID|ACCOUNT_UNSUPPORTED)|BROWSER_CONFIG_|INVALID_BROWSER_|INVALID_SELECTORS$|INVALID_DIAGNOSTICS_SITE$|BROWSER_TOOL_OPT_IN_INVALID$|BROWSER_BUG_MONITOR_|BROWSER_DIAGNOSTICS_UNSAFE$|ARENA_STOP_CAPTURE_FAILED$|UNSAFE_BROWSER_PROFILE_DIRECTORY$|BROWSER_ACCOUNT_INVALID$|PROFILE_DELETE_FAILED$|SELF_UPDATE_|UNINSTALL_|BROWSER_DOCTOR_FAILED$)/
// Classes that can surface after a turn was dispatched (the same
// post-dispatch-possible set retry safety uses): with dispatch
// unknown, ANY next step for one of these -- not only the plain
// retry spellings above -- reads as resend-adjacent guidance
// (check-network, reopen-the-tab, clear-the-draft, send-the-file)
// over a turn that may already be in the conversation.
const POST_DISPATCH_CLASSES = new Set(["site-error",
  "response-invalid", "bridge", "rate-limit", "transient",
  "timeout", "network", "navigation", "site-refused",
  "access-denied", "guard", "tool", "operation-failed",
  "identity", "runtime", "conversation-state",
  // H39-9: same widened set retry safety uses, so guidance and
  // safety never contradict over an unknown dispatch.
  "launch", "discovery", "layout", "model-unavailable",
  "not-connected", "cookie-import", "google-not-available",
  "arena-section", "one-browser"])
function causeNextOf(args) {
  const result = causeNextRaw(args)
  // Hard dispatch evidence outranks the pre-dispatch substring
  // families (cycle 47 H46-5): a counted dispatch, a dispatched
  // stamp, or an explicit uncertain stamp (H46-4) is ground truth
  // about this turn, while QUEUE/BUSY/CAPACITY/SIGN_IN in the code
  // name only where the failure surfaced. Wait/restart guidance
  // over such a turn reads as resend guidance and duplicates it,
  // so the exact next step is do-not-resend/check-the-tab. Only
  // an unstamped pre-dispatch family keeps its wait guidance.
  const hardCount = Number.isInteger(args.dispatchCount)
    && args.dispatchCount > 0
  const explicitUncertain = args.dispatchUncertain === true
  // A proven dispatched stamp is dispatch-relevant whatever the
  // operation label says: retry safety already reads unsafe for
  // it, so guidance must not contradict that with a resend-adjacent
  // step on a connect/discovery-labelled particle either.
  const dispatchRelevant = ["chat", "tool-loop"].includes(args.operation)
    || args.stage === "chat-turn" || explicitUncertain || hardCount
    || args.dispatched === true
  const retryGuidance = RETRY_NEXT_ACTIONS.has(result.nextAction)
    || ((args.dispatched === true || explicitUncertain || hardCount)
      && ["wait-for-current-operation", "restart-host-then-retry"]
        .includes(result.nextAction))
  const doNotResend = { cause: result.cause === "none"
      ? "uncertain-dispatch" : result.cause,
    nextAction: "do-not-resend-check-site-tab" }
  // Proven-dispatched (cycle 51 H50-1): the guard above covered
  // only the plain retry spellings, so most codes still advised a
  // resend-adjacent step (solve/sign-in/check-network/choose a
  // model/reopen/clear the draft/...) over a turn already in the
  // conversation, while safety already read unsafe. A proven
  // dispatch (stamp or counted dispatch) or an explicit uncertain
  // stamp outranks every such step, whatever the class: the exact
  // next step is do-not-resend/check-the-site-tab first, and the
  // precise cause, gate and inner stage recorded beside it still
  // name why and where. Only a succeeded/started particle
  // (nextAction "none") is exempt; proven not-dispatched keeps
  // its exact guidance below.
  const setupExempt = SETUP_EXEMPT_CODE.test(args.code || "")
    || ACCOUNT_ROUTING_CODES.has(args.code)
  if (dispatchRelevant
    && result.nextAction !== "none"
    && result.nextAction !== "do-not-resend-check-site-tab"
    && (args.dispatched === true || hardCount || explicitUncertain))
    return doNotResend
  // Dispatch unknown in a post-dispatch-possible class (H50-1):
  // the same override for the non-retry spellings. An unstamped
  // pre-dispatch timeout family (queue/busy/capacity/sign-in)
  // still keeps its wait guidance, and an unstamped human gate
  // keeps its manual gate step (resume is not a resend); only a
  // proven/uncertain stamp overrides those, above.
  if (dispatchRelevant && !setupExempt
    && args.dispatched !== false
    && result.nextAction !== "none"
    && result.nextAction !== "do-not-resend-check-site-tab"
    && POST_DISPATCH_CLASSES.has(args.errorClass)
    && !PRE_DISPATCH_TIMEOUT_CODE.test(args.code || ""))
    return doNotResend
  // Plain retry spellings keep the pre-cycle-51 override even
  // for setup/account codes: unknown dispatch plus a literal
  // retry step is do-not-resend, never manual retry guidance.
  if (dispatchRelevant && args.dispatched !== false
    && retryGuidance
    && !(PRE_DISPATCH_TIMEOUT_CODE.test(args.code || "")
      && args.dispatched !== true && !explicitUncertain && !hardCount))
    return doNotResend
  return result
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
  "sign-in-page", "session-expired", "verification-required", "off-origin-redirect"])
const AUTH_STATES = new Set(BUG_AUTH_STATES)
// Closed enums for mapping/challenge diagnosis: control names and
// challenge shapes only, never selector or page text. An invisible
// token challenge (T3 hCaptcha) has no widget a human can solve, so
// it must never be recorded or guided as a visible CAPTCHA.
export const BUG_MISSING_CONTROLS = Object.freeze(["composer", "send", "newChat",
  "assistant", "turn", "turnAnswer", "busy", "done", "busy or done", "error",
  "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute",
  "model picker"])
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
  "timeoutMs", "freshConversation", "field", "unknown-field", "errorStage", "authState",
  "quotaGate", "queueDepth", "queueCap", "retainedDepth",
  "retainedCap", "retainedChars", "retainedCharsCap"])
const BRIDGE_COMMANDS = new Set(BUG_BRIDGE_COMMANDS)
// Inner control stage of a layout/catalogue failure (extension
// errorStage / isolated layoutError), recorded beside the outer
// operation stage so one bundle names which control broke.
export const BUG_INNER_STAGES = Object.freeze(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-open-unexpanded", "picker-open-expanded", "picker-trigger-ambiguous", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-identity-stale", "arena-identity-none", "arena-identity-multiple", "arena-identity-missing", "arena-identity-incomplete", "arena-identity-attribution", "arena-identity-account", "arena-identity-section", "arena-identity-label", "arena-identity-mentions", "arena-identity-picker-scope", "arena-identity-trigger", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "deepseek-deepthink-toggle", "deepseek-search-toggle", "deepseek-deepthink-state", "deepseek-search-state", "deepseek-deepthink-settle", "deepseek-search-settle", "deepseek-answers", "deepseek-model", "deepseek-busy", "deepseek-composer-draft", "deepseek-send", "deepseek-send-click", "deepseek-dispatch-evidence", "deepseek-answer-wait", "deepseek-answer-count", "deepseek-answer-too-large", "deepseek-quota-banner", "deepseek-capacity-banner", "deepseek-verification-banner", "deepseek-login-banner", "deepseek-site-error-banner", "deepseek-send-none", "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row", "deepseek-send-named-unknown", "composer", "catalogue-validate", "send", "model-picker", "new-chat", "g4f-unsupported-connect", "g4f-unsupported-discovery", "g4f-unsupported-chat", "askai-unsupported-connect", "askai-unsupported-discovery", "askai-unsupported-chat", "t3-chat-unsupported-connect", "t3-chat-unsupported-discovery", "t3-chat-unsupported-chat", "infinall-unsupported-connect", "infinall-unsupported-discovery", "infinall-unsupported-chat", "gate-challenge", "gate-terms", "gate-quota", "gate-login", "composer-draft", "composer-attachment", "conversation-busy", "op-in-flight", "model-not-in-picker", "arena-model-not-in-picker", "arena-model-locked", "arena-mention-chip", "deepseek-mode-unknown", "deepseek-answer-shape", "answer-shape", "answer-size", "answer-empty", "turn-deadline", "send-click", "mapping-missing", "request-shape", "origin-mismatch", "queue-deadline", "queue-capacity", "tab-open", "tab-message", "op-deadline", "reply-shape", "content-script-orphaned", "unexpected-error", "conflict-active-conversation", "conflict-model-changed", "new-chat-settle", "conflict-agent-mismatch", "conflict-identity-live", "conflict-model-mismatch", "conflict-history-mismatch", "catalogue-lookup", "catalogue-identity", "conversation-closed", "profile-mismatch", "runtime-disposed", "request-messages", "request-model", "request-parameter", "request-user-turn", "request-transcript", "request-text-only", "request-options", "account-mode", "auth-mode", "quarantine-retry", "closed-saturated", "quarantine-saturated", "guest-quota-gate", "turn-pair", "generation-stall", "answer-count", "control", "model-trigger", "model-picker-open", "model-option-click", "new-chat-click", "composer-trial-click", "send-recovery-trial", "control-click", "turn-snapshot", "composer-visible", "model-trigger-state", "model-options-visible", "model-options-hidden", "model-option-read", "model-select-option", "model-trigger-label", "busy-state", "answer-history-text", "composer-readback", "deepseek-surface-read", "deepseek-control-click", "deepseek-toggle-empty-composer", "conflict-tab-live", "conflict-reservation-state", "conflict-retire-live", "conflict-entry-submitted", "conflict-completion-state", "conflict-compaction-rollover", "conflict-provider-mismatch", "conflict-model-unproven", "conflict-answer-count", "conflict-answer-history", "conflict-answer-shape", "conflict-surface-drift", "conflict-thread-unproven", "conflict-unspecified", "checkpoint-cas", "arena-section-unknown", "arena-snapshot-restore", "update-reload", "setup-lock", "setup-validate", "package-validate", "session-mode-pin", "composer-editable", "composer-identity", "fresh-chat-draft", "model-options-read", "model-picker-read", "model-select-read", "model-trigger-read", "new-chat-label", "provider-read", "send-enabled", "site-error-read", "deepseek-send-named-foreign", "arena-uncertain-turn", "reconcile-uncertain", "pinned-thread-drift", "pinned-tab-off-origin", "pinned-tab-navigating", "click-obstructed", "composer-obstructed", "click-native-action", "gate-dialog", "update-apply", "arena-mention-chip-precheck", "registry-lock-held", "registry-lock-corrupt", "registry-lock-untrusted", "registry-lock-create", "tab-incognito-window", "account-default-selection", "account-removed", "acl-probe-resolve-system-binary", "archive-validate", "arena-picker-row-state", "arena-picker-setsize", "arena-preflight-section", "arena-profile-binding", "bound-revalidate", "bridge-auth", "bundle-out-existing-file-check", "bundle-out-target-check", "bundle-parent-recheck", "bundle-snapshot-verify", "cached-retry", "checkpoint-capacity-prune", "checkpoint-completed-exact-retry", "checkpoint-selection", "checkpoint-validate-answer-tail", "compaction-plan-recent-tail", "compaction-record-validate", "config-migration", "config-migration-accounts-conflict", "config-migration-parse", "config-migration-shape", "diagnostics-site-check", "lifecycle-observation", "marker-read", "marker-unlink", "model-identity-evidence", "model-test-auth-verify", "model-test-claim-persist", "model-test-claim-store", "model-test-claim-validate", "model-test-probe-session", "ownership-proof-contents", "pattern-budget", "pattern-safety", "profile-root-migration", "route-parse", "tool-gate-existing-browser", "uninstall-home-unfoldable", "uninstall-pin-shallow", "uninstall-pin-unfoldable", "uninstall-preflight-alias", "uninstall-preflight-shallow-alias", "deepseek-send-stop", "deepseek-send-voice", "guest-quota", "quota-limit", "login-wall", "password-form", "sign-in-control", "sign-in-page", "tool-choice-validation", "result-validation-tool-choice-invalid", "result-validation-tool-choice-none", "result-validation-tool-choice-forced-name", "result-validation-tool-choice-required"]);
const INNER_STAGES = new Set(BUG_INNER_STAGES);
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
  if (ACCOUNT_ROUTING_CODES.has(code))
    return { errorClass: ACCOUNT_ROUTING_CODES.get(code)[0],
      httpStatus: null }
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
  if (code === "PROFILE_DELETE_FAILED" || code.startsWith("UNINSTALL_"))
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
  if (code === "EXISTING_BROWSER_SETUP_BUSY")
    return { errorClass: "transient", httpStatus: null }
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
  if (code === "UNKNOWN_SITE" || code === "BROWSER_TOOL_CALL_NOT_ALLOWED"
      || code === "BROWSER_TOOL_HISTORY_INVALID")
    return { errorClass: "invalid-request", httpStatus: null }
  if (/^ACCOUNT_(?:OPERATION_FAILED|PACING_UNRESOLVED)$/.test(code))
    return { errorClass: "operation-failed", httpStatus: null }
  if (code.includes("TOOL")) return { errorClass: "tool", httpStatus: null }
  if (/(SECTION|ROUTER|SWITCH|ROUTING)/.test(code)) return { errorClass: "section", httpStatus: null }
  if (NETWORK_CODES.has(code)) return { errorClass: "network", httpStatus: null }
  if (/NAVIGATION|SITE_UNAVAILABLE|HTTP_4XX|HTTP_5XX/.test(code)) return { errorClass: "navigation", httpStatus: null }
  if (/LAYOUT/.test(code)) return { errorClass: "layout", httpStatus: null }
  if (/(CATALOGUE|MODEL_)/.test(code)) return { errorClass: "catalogue", httpStatus: null }
  if (/CANCELLED/.test(code)) return { errorClass: "cancelled", httpStatus: null }
  if (code === "BROWSER_SESSION_CAPACITY")
    return { errorClass: "transient", httpStatus: null }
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
// Exact inner stage for queue/deadline/capacity failures (cycle
// 19 Z4): an explicit allowlisted stamp wins, then an allowlisted
// browserStage, then the stage the code itself proves
// (queue expiry waited in a queue; host-turn expiry hit the turn
// deadline). SESSION_CAPACITY deliberately derives nothing: an
// unstamped capacity may be the safety guard, and inventing
// queue-capacity would misname its cause and next step.
function innerStageOf(source, code) {
  const raw = plain(source) || source instanceof Error ? source : {}
  for (const candidate of [raw.innerStage, raw.errorStage,
      raw.browserStage])
    if (INNER_STAGES.has(candidate)) return candidate
  if (code === "BROWSER_QUEUE_TIMEOUT"
      || code === "BROWSER_WINDOW_QUEUE_TIMEOUT")
    return "queue-deadline"
  if (code === "BROWSER_HOST_TURN_TIMEOUT") return "turn-deadline"
  // Cycle 29 K28-9: precise codes whose producer may not stamp a
  // stage still pinpoint exactly here (a stamped stage above
  // always wins): identity drift at selection verification, a
  // foreign composer draft, the Arena Terms gate, an unknown
  // Arena section, and a failed Arena snapshot restore.
  if (code === "BROWSER_MODEL_IDENTITY_DRIFT")
    return "deepseek-verify-selection"
  if (code === "BROWSER_COMPOSER_NOT_EMPTY") return "composer-draft"
  if (code === "BROWSER_ARENA_TERMS_GATE"
      || code === "ARENA_TERMS_GATE") return "gate-terms"
  if (code === "BROWSER_ARENA_SECTION_UNKNOWN")
    return "arena-section-unknown"
  if (code === "BROWSER_ARENA_SNAPSHOT_INVALID")
    return "arena-snapshot-restore"
  // Cycle 52 H51-7: package completeness refusal happens in
  // package validation, before any install file is touched.
  if (code === "SELF_UPDATE_PACKAGE_INVALID")
    return "package-validate"
  // Cycle 82 H81-1: permission-expansion refusal pinpoints at
  // the manifest comparison, before any install file is touched.
  if (code === "SELF_UPDATE_PERMISSION_EXPANSION")
    return "package-validate"
  // Cycle 70 H69-9: incomplete-apply detection pinpoints at the
  // apply journal check, before any up-to-date verdict.
  if (code === "SELF_UPDATE_INCOMPLETE_APPLY")
    return "update-apply"
  // Cycle 58 H57-1: the mode-pin refusal happens at connection
  // resolution, before any dispatch.
  if (code === "BROWSER_SESSION_MODE_CHANGED")
    return "session-mode-pin"
  // Cycle 62 H61-1: an uncertain dispatched Arena turn refused at
  // resume/switchTo/abandon/guard pinpoints exactly here even if
  // a producer did not stamp the stage.
  if (code === "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
    return "arena-uncertain-turn"
  // C2: marker refusal without a stamped stage still pinpoints
  // the marker read (producers stamp marker-read/marker-unlink).
  if (code === "MAPPING_PROFILE_MARKER_CLEAR_FAILED")
    return "marker-read"
  if (code === "BROWSER_CHECKPOINT_BOUNDARY_FAILED")
    return "checkpoint-validate-answer-tail"
  if (code === "BROWSER_ARENA_PROFILE_CONFLICT")
    return "arena-profile-binding"
  return null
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
  // H23-12: an observed signed-out session is login evidence, not
  // decoration: it must name cause login-required / sign-in next
  // step. Signed-in/guest/unknown stay out (they prove no wall).
  const authStateValue = AUTH_STATES.has(source.authState)
      || source.authState === "signed-out"
    ? source.authState
    : AUTH_STATES.has(error?.authState)
      || error?.authState === "signed-out" ? error.authState : null
  const innerStageValue = INNER_STAGES.has(source.innerStage)
    ? source.innerStage
    : INNER_STAGES.has(source.errorStage) ? source.errorStage
    : innerStageOf(error, errorCode ?? code)
  const causeNext = causeNextOf({
    innerStage: innerStageValue,
    errorClass: context.errorClass ?? classified.errorClass,
    code: errorCode ?? code, gate: gateValue, quotaGate: quotaGateValue,
    outcome: context.outcome, dispatched: context.dispatched,
    dispatchUncertain: context.dispatchUncertain === true,
    dispatchCount: Number.isInteger(context.dispatchCount)
      ? context.dispatchCount : null,
    operation: context.operation ?? null,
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
    // U12: an observed error status (400-599) is ground truth and
    // wins over the code-derived status; the code-derived value
    // only fills in when nothing was observed (or the observed
    // value is a non-error status a failure cannot rest on).
    httpStatus: (() => {
      const observed = [error?.httpStatus, source.httpStatus]
        .find((value) => Number.isInteger(value)
          && value >= 100 && value <= 599) ?? null
      if (quotaGateValue) return observed
      if (observed !== null && observed >= 400) return observed
      return classified.httpStatus ?? observed
    })(),
    detailRule: DETAIL_RULES.has(source.detailRule)
      ? source.detailRule : null,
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
    // H39-10: a dedupe-merged particle keeps its FIRST occurrence
    // time beside the latest timestamp, so first-seen/broke-at
    // never rewrite to the latest repeat.
    firstSeenAt: source.dedupe === true
      && typeof source.firstSeenAt === "string"
      && !Number.isNaN(Date.parse(source.firstSeenAt))
      ? timestampOf(source.firstSeenAt) : null,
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
    innerStage: innerStageValue,
    bridgeField: BRIDGE_FIELDS.has(source.bridgeField)
      ? source.bridgeField
      : BRIDGE_FIELDS.has(error?.validationField)
        ? error.validationField
        : BRIDGE_FIELDS.has(error?.field) ? error.field
        // H86-7 round-trip: classifyBugError names a non-enum
        // validation field unknown-field; detail must agree or
        // read-back exact-form retention drops the whole event.
        : typeof error?.validationField === "string"
            && error.validationField ? "unknown-field" : null,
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
    // Only the module's own self-test shape may carry it (cycle 31
    // M30-3): unknown site, doctor operation, the exact self-test
    // stage, a succeeded outcome and no error/cause/turn identity.
    // A real event merely claiming selfTest:true (e.g. a chat
    // failure) loses the marker and counts as the real event it is;
    // the claim can never hide a failure from verdicts or tallies.
    selfTest: source.selfTest === true
      && context.site === "unknown" && context.operation === "doctor"
      && context.stage === "bug-monitor-self-test"
      && context.outcome === "succeeded"
      && !errorCode && !code
      && (!context.errorClass || context.errorClass === "none")
      && causeNext.cause === "none"
      && !turnKey && !Number.isInteger(source.seq)
      ? true : null,
    rootCause: null, causeChain: null, evidence: null,
    dispatchedState: null,
    // Explicit unknown dispatch (cycle 47 H46-4), persisted so
    // read-back re-sanitize keeps the turn unknown end to end: a
    // zero count or a pre-dispatch code substring must never
    // launder it into not-dispatched plus retry guidance. Only
    // the fail-closed direction is recorded (true), and hard
    // counted dispatch outranks it in sanitizeBugEvent.
    dispatchUncertain: context.dispatchUncertain === true
      ? true : null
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
    // An explicit uncertain stamp (H46-4, H74-1 send-click) is
    // itself complete dispatched-state evidence: the diagnosis
    // is certainly unknown-dispatch with do-not-resend guidance,
    // not a missing field.
    has("dispatched-state", full.dispatchedState !== "unknown"
      || (context.dispatchUncertain === true
        && Boolean(errorCode ?? code)))
    has("extension-version", Boolean(full.extensionVersion)
      && full.extensionVersion !== "unknown")
    has("missing-controls", Array.isArray(full.missingControls)
      && full.missingControls.length > 0)
    has("observed-controls", Boolean(full.observed))
    // Which fields this cause needs for a certain diagnosis.
    const needed = ["error-code", "stage", "dispatched-state"]
    // Stage-required causes: without the inner stage the verdict
    // cannot pinpoint the control/phase, so evidence is incomplete
    // by definition (owner rule: generic verdict = defect).
    if (["layout-changed", "catalogue-empty", "catalogue-ambiguous",
      "catalogue-incomplete", "identity-drift",
      "conversation-conflict", "conversation-busy", "state-unproven",
      "mapping-missing", "model-unavailable", "control-obstructed",
      "send-disabled", "generating-unproven", "composer-draft-present",
      // A checkpoint mismatch without its inner stage (e.g.
      // checkpoint-cas) cannot say which checkpoint phase broke.
      "checkpoint-mismatch",
      // Queue/deadline timeouts and session capacity without the
      // inner stage cannot say which queue/guard stopped the turn.
      "timeout", "session-capacity"]
      .includes(causeNext.cause))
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
        : causeNext.cause === "bridge-token-refused"
          ? "rerun-setup-then-connect"
        : causeNext.cause === "bridge-ipc-occupied"
          ? "close-other-host-then-connect"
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
  // A detail.code-only particle is an error particle (cycle 47
  // H46-3): the code used to shape cause/nextAction once, then
  // vanish from the stored event, so read-back laundered an
  // uncertain turn into unknown/manual and a succeeded shape
  // carrying an error code faked a working verdict. Synthesize
  // the error from the closed-vocabulary detail code (carrying
  // the detail's own quota/auth/http/inner-stage stamps) so
  // outcome, class, safety and verdict all read the same code
  // on write and on read-back. A real error still outranks a
  // claimed detail code; success markers classify class "none".
  const detailSource = plain(source.detail) ? source.detail : {}
  // Contradictory blocking evidence (cycle 75 H74-6): a particle
  // claiming success while its own detail/page/counts prove a
  // login wall, quota gate, challenge, Terms gate, failed step or
  // counted chat failure is not a success. The blocking evidence
  // wins: synthesize the exact error it names so outcome, class,
  // cause, next step and verdict all file blocked/failed/
  // uncertain, never succeeded/working. A cleared gate
  // (gateOutcome cleared-by-owner, Terms accepted-by-owner) and
  // signed-in/guest session states are not blocking. A real
  // error already governs the outcome and is never replaced.
  const blockingError = (() => {
    // Only a success claim (explicit or the absent-outcome
    // default) is contradicted; a started/failed/blocked particle
    // already files its own outcome and exact cause.
    if (source.error
      || (source.outcome !== undefined
        && source.outcome !== "succeeded")) return null
    const d = detailSource
    const auth = AUTH_STATES.has(d.authState)
      || d.authState === "signed-out" ? d.authState : null
    if (auth === "guest-quota" || d.quotaGate === "guest"
      || d.guestQuotaGate === true)
      return { code: "BROWSER_LOGIN_REQUIRED", quotaGate: "guest",
        ...(auth ? { authState: auth } : {}),
        innerStage: "guest-quota-gate", blockingOutcome: "blocked" }
    if (auth === "quota-limit" || d.quotaGate === "limit")
      return { code: "BROWSER_RATE_LIMITED", quotaGate: "limit",
        ...(auth ? { authState: auth } : {}),
        innerStage: "guest-quota-gate", blockingOutcome: "blocked" }
    if (auth)
      return { code: "BROWSER_LOGIN_REQUIRED", authState: auth,
        innerStage: "gate-login", blockingOutcome: "blocked" }
    const challenge = source.page?.challenge === true
      || CHALLENGE_KINDS.has(d.challengeKind)
      || d.gateSignal === "cloudflare-challenge"
      || d.diagnosis === "challenge"
    if (challenge)
      return { code: "BROWSER_CAPTCHA_REQUIRED",
        ...(CHALLENGE_KINDS.has(d.challengeKind)
          ? { challengeKind: d.challengeKind } : {}),
        innerStage: "gate-challenge", blockingOutcome: "blocked" }
    const terms = (d.termsGate === true
        && !["accepted-by-owner", "not-seen"].includes(d.termsOutcome))
      || ["terms-dialog", "trial-offer", "email-offer"]
        .includes(d.gateSignal)
      || d.diagnosis === "terms-gate"
    if (terms)
      return { code: "BROWSER_TERMS_REQUIRED",
        innerStage: "gate-terms", blockingOutcome: "blocked" }
    if (GATES.has(d.gate) && d.gate !== "unknown"
      && d.gateOutcome !== "cleared-by-owner"
      && d.termsOutcome !== "accepted-by-owner") {
      if (/cloudflare|challenge/.test(d.gate))
        return { code: "BROWSER_CAPTCHA_REQUIRED",
          innerStage: "gate-challenge", blockingOutcome: "blocked" }
      if (/terms|trial|dialog/.test(d.gate))
        return { code: "BROWSER_TERMS_REQUIRED",
          innerStage: "gate-terms", blockingOutcome: "blocked" }
      if (/quota/.test(d.gate))
        return { code: "BROWSER_RATE_LIMITED", quotaGate: "limit",
          innerStage: "guest-quota-gate", blockingOutcome: "blocked" }
      if (d.gate === "mapping")
        return { code: "BROWSER_MAPPING_REQUIRED",
          innerStage: "mapping-missing", blockingOutcome: "blocked" }
      if (d.gate === "existing-browser")
        return { code: "EXISTING_BROWSER_NOT_SET_UP",
          blockingOutcome: "blocked" }
      return { code: "BROWSER_LOGIN_REQUIRED",
        innerStage: "gate-login", blockingOutcome: "blocked" }
    }
    // H77-16: an observed HTTP error status (or its diagnosis)
    // contradicts a success claim exactly as a gate does.
    if ((Number.isInteger(d.httpStatus) && d.httpStatus >= 400
        && d.httpStatus <= 599)
      || d.diagnosis === "site-http-refusal") {
      const status = Number.isInteger(d.httpStatus) ? d.httpStatus : null
      return { code: status === 401 ? "BROWSER_LOGIN_REQUIRED"
          : status === 403 ? "BROWSER_ACCESS_DENIED"
          : status === 429 ? "BROWSER_RATE_LIMITED"
          : "BROWSER_SITE_ERROR",
        ...(status ? { httpStatus: status } : {}),
        blockingOutcome: status === 401 || status === 403
          || status === 429 ? "blocked" : "failed" }
    }
    if (d.diagnosis === "fake-completion")
      return { code: "BROWSER_AMBIGUOUS_RESPONSE",
        blockingOutcome: "uncertain" }
    const stepOutcome = DETAIL_OUTCOMES.has(d.stepOutcome)
      ? d.stepOutcome : null
    if (stepOutcome === "login-required")
      return { code: "BROWSER_LOGIN_REQUIRED",
        innerStage: "gate-login", blockingOutcome: "blocked" }
    if (stepOutcome === "challenge")
      return { code: "BROWSER_CAPTCHA_REQUIRED",
        innerStage: "gate-challenge", blockingOutcome: "blocked" }
    if (stepOutcome === "human-choice-required")
      return { code: "BROWSER_TERMS_REQUIRED",
        innerStage: "gate-terms", blockingOutcome: "blocked" }
    if (stepOutcome === "cancelled")
      return { code: "BROWSER_CANCELLED",
        blockingOutcome: "cancelled" }
    if (["failed", "error", "timeout", "blocked", "refused",
        "site-refused", "fail-closed", "not-reached", "stopped"]
        .includes(stepOutcome))
      return { code: "BROWSER_OPERATION_FAILED",
        blockingOutcome: stepOutcome === "blocked"
          || stepOutcome === "fail-closed"
          || stepOutcome === "not-reached" ? "blocked" : "failed" }
    const counts = plain(source.counts) ? source.counts : {}
    const chatLike = ["chat", "tool-loop"].includes(source.operation)
      || source.stage === "chat-turn"
    if ((Number.isInteger(counts.chatFailed) && counts.chatFailed > 0)
      || (chatLike
        && ((Number.isInteger(counts.err) && counts.err > 0)
          || (Number.isInteger(counts.failures)
            && counts.failures > 0))))
      return { code: "BROWSER_OPERATION_FAILED",
        blockingOutcome: "failed" }
    return null
  })()
  const detailCode = !source.error && !blockingError
    && codeShapeOk(detailSource.code)
    ? detailSource.code : null
  const detailError = detailCode ? {
    code: detailCode,
    ...(typeof detailSource.innerStage === "string"
      ? { innerStage: detailSource.innerStage } : {}),
    ...(["guest", "limit"].includes(detailSource.quotaGate)
      ? { quotaGate: detailSource.quotaGate } : {}),
    ...(detailSource.guestQuotaGate === true
      ? { guestQuotaGate: true } : {}),
    ...(typeof detailSource.authState === "string"
      ? { authState: detailSource.authState } : {}),
    ...(Number.isInteger(detailSource.httpStatus)
      ? { httpStatus: detailSource.httpStatus } : {}),
    ...(typeof detailSource.diagnosis === "string"
      ? { diagnosis: detailSource.diagnosis } : {}),
    ...(typeof detailSource.challengeKind === "string"
      ? { challengeKind: detailSource.challengeKind } : {}),
    // Dispatch stamps riding the detail bag (H53-1) classify the
    // same as error stamps: a detail.dispatchedState "unknown"
    // beside a quota code is an ambiguous turn, never a proven
    // quota stop with retry guidance.
    ...dispatchStampsOf(detailSource),
    ...(plain(detailSource.counts)
      ? { counts: detailSource.counts } : {}),
    ...(plain(detailSource.retry)
      ? { retry: detailSource.retry } : {})
  } : null
  const errorSource = source.error
    ?? blockingError
    ?? (detailError
      && classifyBugError(detailError)?.code === detailCode
      ? detailError : null)
  const error = errorSource ? classifyBugError(errorSource) : null
  const stageCandidate = source.stage ?? errorSource?.browserStage
    ?? errorSource?.innerStage ?? errorSource?.snifferSnapshot?.stage
  const retrySource = plain(source.retry) ? source.retry : {}
  // Dispatch truth merge (cycle 35 M34-1, widened cycle 54
  // H53-1): the most severe stamp wins, exactly as cli-errors
  // dispatchRiskOf reads it, and every bag/spelling is read --
  // source, error, retry and detail top levels, nested
  // retry/detail bags, both state spellings, and every counts
  // bag. Hard dispatch evidence (a counted dispatch, cycle 24
  // H23-3; dispatched:true; notDispatched:false; either state
  // spelling "dispatched") is ground truth the turn reached (or
  // may have reached) the site, so it wins over a stale
  // dispatched:false claim in any bag: the merged state is
  // dispatched, never not-dispatched, and resend guidance can
  // never ride on it. An uncertain stamp (dispatched/
  // dispatchAttempted null in any bag, either state spelling
  // uncertain/unknown/dispatched-uncertain/dispatch-pending,
  // dispatchUncertain, retry safety "unsafe", the persisted
  // explicit-unknown marker H46-4) likewise wins over that stale
  // false and merges to unknown (null), never proven
  // not-dispatched. Proven not-delivered (notDispatched:true)
  // beside dispatchAttempted:true is contradictory (H59-1): the
  // pair merges to unknown with do-not-resend guidance, never to
  // proven not-dispatched, because neither stamp proves the other
  // stale. Retry guidance is earned only by proven
  // not-dispatched with no contradictory stamp, never by a stale
  // caller claim.
  const eventCounts = countsOf(source.counts)
  const dispatchEvidence = dispatchEvidenceOf(source, errorSource,
    { retry: retrySource }, detailSource)
  const dispatchCount = dispatchEvidence.count
    ?? eventCounts.dispatchCount
    ?? (Number.isInteger(source.dispatchCount)
      ? boundedInt(source.dispatchCount, 100_000) : null)
    ?? (Number.isInteger(errorSource?.dispatchCount)
      ? boundedInt(errorSource.dispatchCount, 100_000) : null)
  // A counted dispatch found in any bag is persisted in the
  // canonical counts, so read-back keeps the same hard evidence
  // instead of re-deriving not-dispatched from a stale claim.
  if (dispatchEvidence.count !== null)
    eventCounts.dispatchCount = dispatchEvidence.count
  const hardDispatched = dispatchEvidence.hard
  const uncertainDispatch = dispatchEvidence.uncertain
  const dispatched = mergedDispatched(dispatchEvidence)
  // Outcome coherence: an event carrying an error is never recorded
  // as started/succeeded, whatever the caller claimed; the class
  // names blocked vs uncertain vs cancelled precisely. The exact
  // success markers (class "none") are the exception: they ride
  // succeeded cookie particles and are not errors.
  // A present-but-invalid outcome fails closed as failed (cycle
  // 16 U3): it is never sanitized into succeeded/started. Only an
  // absent outcome keeps the legacy error-derived default.
  let outcome = source.outcome !== undefined
      && !OUTCOMES.has(source.outcome)
    ? "failed"
    : enumValue(source.outcome, OUTCOMES,
        error && error.class !== "none" ? "failed" : "succeeded")
  // Cycle 40 H39-1: an explicit uncertain dispatch stamp on a
  // checkpoint / human-gate stop is ground truth the turn may
  // already be on the site. The stamp used to be lost here: the
  // particle filed as failed/blocked with manual safety and
  // start-new-conversation / solve-the-gate guidance, inviting a
  // resend. Preserve it as an uncertain outcome (which forces
  // unsafe safety, uncertain-dispatch cause, do-not-resend next
  // step and a blocked-uncertain verdict), exactly as an
  // uncertain-class error already does. The error code, class
  // and inner stage still name the checkpoint/gate precisely.
  // Rate-limit joined the list in cycle 44 (H43-2): a quota-limit
  // flag was the one human-gate shape whose ambiguous stamp still
  // filed blocked-quota instead of blocked-uncertain.
  // Hard dispatch evidence outranks the uncertain stamp (the
  // merged dispatched:true above), so it is not downgraded.
  if (error?.class === "uncertain" && outcome !== "cancelled")
    outcome = "uncertain"
  else if (uncertainDispatch && !hardDispatched
    && outcome !== "cancelled"
    && ["conversation-state", "human-required", "terms-required",
      "terms-human-choice", "quota-login", "rate-limit", "login-required"]
      .includes(error?.class))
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
  // H74-6: the blocking evidence names its own terminal shape
  // (a mapping/setup gate is blocked, not failed; an absent
  // outcome over a gate is blocked, not the failed default).
  if (blockingError && outcome !== blockingError.blockingOutcome
    && (outcome === "succeeded" || outcome === "started"
      || (source.outcome === undefined && outcome === "failed")
      || blockingError.blockingOutcome === "blocked"))
    outcome = blockingError.blockingOutcome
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
  else if (outcome === "uncertain" || error?.class === "uncertain") safety = "unsafe"
  else if (dispatched === true) safety = "unsafe"
  // An explicit uncertain stamp in any bag/spelling (H46-4/H46-5,
  // H53-1) is never manual/safe, whatever the code family or
  // operation label: guidance is do-not-resend, so manual safety
  // would contradict it. The pre-dispatch substring exemption
  // below is for unstamped queue/busy/capacity/sign-in stops only.
  // An explicit unsafe stamp is preserved, never downgraded.
  else if (uncertainDispatch && !hardDispatched)
    safety = safety === "unsafe" ? "unsafe" : "unknown"
  // Codeless chat/tool-loop failure/cancel (cycle 71 H70-5): with
  // no error code the class list below never matched, so the
  // default (or caller-claimed) "manual" safety rode beside
  // dispatched:null -- manual-resend guidance over a turn that may
  // already be in the conversation. Unknown dispatch is never
  // manual/safe here: safety is unknown (an explicit unsafe claim
  // is preserved) and causeNextOf names do-not-resend-check-site-
  // tab (cause uncertain-dispatch, or cancelled for a cancel).
  // Proven not-dispatched keeps manual; non-chat shapes keep
  // their exact guidance; an explicit human-gate stamp on a
  // failure (challenge/Terms gate, signal or stage) keeps manual
  // because its exact gate step comes first and resume is not a
  // resend, exactly as coded human-gate classes do below.
  else if (!error
    && (["chat", "tool-loop"].includes(source.operation)
      || source.stage === "chat-turn")
    && ["failed", "cancelled"].includes(outcome)
    && dispatched !== false
    && !(outcome === "failed"
      && ((typeof detailSource.gate === "string"
          && /cloudflare|challenge|terms|trial|dialog/
            .test(detailSource.gate))
        || detailSource.termsGate === true
        || ["terms-dialog", "trial-offer", "email-offer",
          "cloudflare-challenge", "consent-dialog", "panel-dialog"]
          .includes(detailSource.gateSignal)
        || ["challenge-seen", "verification-seen", "terms-seen",
          "terms-gate", "terms-gate-seen"].includes(stageCandidate))))
    safety = safety === "unsafe" ? "unsafe" : "unknown"
  // Unknown/null dispatch on a chat/tool-loop failure whose class
  // can occur after dispatch (site/bridge/response/rate-limit/
  // transient/network/guard/tool) is not resendable either (U4):
  // safety drops manual/safe to unknown and the next action is
  // do-not-resend-check-site-tab (causeNextOf guard), never a
  // resend. Human-gate classes (challenge/quota/Terms/login) keep
  // manual: the manual step comes first and resume is not a
  // resend. Proven pre-dispatch timeout families are exempt.
  else if ((["chat", "tool-loop"].includes(source.operation)
      || source.stage === "chat-turn")
    && dispatched !== false
    && ["site-error", "response-invalid", "bridge", "rate-limit",
      "transient", "timeout", "network", "navigation",
      "site-refused", "access-denied", "guard", "tool",
      "operation-failed",
      // Identity drift can be detected after dispatch (routed
      // model read back from a landed answer): unknown dispatch
      // is not manual-resendable either (H23-2). Same for a
      // checkpoint/conversation-state stop (H39-1): its guidance
      // is do-not-resend unless proven not-dispatched, so manual
      // safety would contradict it.
      "identity", "runtime", "conversation-state",
      // H39-9: launch/discovery/layout/model/not-connected/cookie/
      // section stops can also surface after dispatch on a chat
      // turn; unknown dispatch is never manual-resendable there.
      "launch", "discovery", "layout", "model-unavailable",
      "not-connected", "cookie-import", "google-not-available",
      "arena-section", "one-browser"].includes(error?.class)
    && !PRE_DISPATCH_TIMEOUT_CODE.test(error?.code || ""))
    safety = "unknown"
  else if (safety === "not-applicable") safety = "unknown"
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
    page: pageOf(source.page, errorSource),
    retry: {
      safety,
      dispatched,
      // Hard invariant: MaxRouter never auto-resends a website turn.
      automaticRetry: false,
      attempt: Number.isInteger(retrySource.attempt)
        ? boundedInt(retrySource.attempt, 100) : null
    },
    counts: eventCounts,
    // H74-1 precision: structural dispatch proof names where it
    // sits (busy/answer/stall/send-click inner stage) when the
    // particle carries no inner stage of its own, so the
    // do-not-resend guidance says why/where/innerStage/next step.
    detail: detailOf(
      dispatchEvidence.structural
        && STRUCTURAL_INNER_STAGE_OF[dispatchEvidence.structural]
        && !INNER_STAGES.has(detailSource.innerStage)
        && !INNER_STAGES.has(detailSource.errorStage)
        && !INNER_STAGES.has(errorSource?.innerStage)
        ? { ...detailSource,
            innerStage:
              STRUCTURAL_INNER_STAGE_OF[dispatchEvidence.structural] }
        : source.detail,
      errorSource, error?.code ?? null,
      { site: source.site, operation: source.operation, outcome,
        dispatched, errorClass: error?.class ?? null,
        dispatchUncertain: uncertainDispatch && !hardDispatched,
        dispatchCount,
        challengeObserved: pageOf(source.page, errorSource).challenge,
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
  // Ownership marker for uninstall (cycle 9 Q7), stamped only
  // while contents are MaxRouter-shaped; best-effort. The parent
  // is stamped only in the one-root layout, never a home folder a
  // pinned root happens to sit directly under.
  await ensureOwnedRootMarker(dir, "bug-monitor")
  if (basename(dirname(dir)) === "maxrouter")
    await ensureOwnedRootMarker(dirname(dir), "root")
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
// Cycle 40 H39-4: canonical form for the exact-sanitized line
// comparison, computed iteratively with a hard depth bound. The
// recursive form threw RangeError on a deeply nested planted
// line (thousands of nested arrays fit inside the 8192-byte line
// cap), bricking every monitor read/append/summary/doctor over
// one corrupt line. A genuine sanitized event nests only a few
// levels, so anything past the bound is not a genuine line:
// canonicalJson returns null (never equal to a real canonical
// form) and readEvents drops that line by name
// (integrity.deepNestedLines) and keeps processing the rest.
const MAX_CANONICAL_DEPTH = 64
const canonicalJson = (root) => {
  let out = ""
  const stack = [{ value: root, depth: 0, stage: 0, keys: null, index: 0 }]
  while (stack.length) {
    const frame = stack[stack.length - 1]
    const { value, depth } = frame
    if (depth > MAX_CANONICAL_DEPTH) return null
    if (!Array.isArray(value) && !plain(value)) {
      out += JSON.stringify(value) ?? "null"
      stack.pop()
      continue
    }
    if (frame.stage === 0) {
      frame.stage = 1
      frame.keys = Array.isArray(value)
        ? value.map((_, index) => index)
        : Object.keys(value).sort()
      out += Array.isArray(value) ? "[" : "{"
      continue
    }
    if (frame.index < frame.keys.length) {
      const key = frame.keys[frame.index++]
      if (frame.index > 1) out += ","
      if (!Array.isArray(value)) out += `${JSON.stringify(key)}:`
      stack.push({ value: value[key], depth: depth + 1,
        stage: 0, keys: null, index: 0 })
      continue
    }
    out += Array.isArray(value) ? "]" : "}"
    stack.pop()
  }
  return out
}
// Iterative nesting depth of a parsed line, bounded: returns
// MAX_CANONICAL_DEPTH + 1 as soon as the bound is exceeded, so a
// hostile line is named and skipped before sanitize/compare.
const exceedsCanonicalDepth = (root) => {
  const stack = [{ value: root, depth: 0 }]
  while (stack.length) {
    const { value, depth } = stack.pop()
    if (depth > MAX_CANONICAL_DEPTH) return true
    if (Array.isArray(value))
      for (const entry of value) stack.push({ value: entry, depth: depth + 1 })
    else if (plain(value))
      for (const entry of Object.values(value))
        stack.push({ value: entry, depth: depth + 1 })
  }
  return false
}
async function readEvents(paths) {
  const stat = await checkedFile(paths.events)
  if (!stat) return { events: [], droppedLines: 0, deepNestedLines: 0,
    oversized: false, droppedPositions: [], lineCount: 0 }
  if (stat.size > BUG_MONITOR_MAX_BYTES)
    return { events: [], droppedLines: 0, deepNestedLines: 0,
      oversized: true, droppedPositions: [], lineCount: 0 }
  const text = await readBoundedNoFollow(paths.events, BUG_MONITOR_MAX_BYTES)
  const events = []
  let droppedLines = 0
  let deepNestedLines = 0
  // H59-8: where each corrupt line sat, as the count of retained
  // events before it. A dropped line after a site's resolving
  // success could be that site's later failure, so the verdict
  // must not read working over it; one before that success is
  // already superseded by it. Position, not just the count.
  const droppedPositions = []
  const drop = () => {
    droppedLines++
    droppedPositions.push(events.length)
  }
  for (const line of text.split("\n")) {
    if (!line) continue
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) { drop(); continue }
    let parsed
    try { parsed = JSON.parse(line) } catch { drop(); continue }
    if (!plain(parsed)) { drop(); continue }
    // H39-4: one deep-nested line is a named dropped line, never
    // a monitor-wide crash; later genuine lines still process.
    if (exceedsCanonicalDepth(parsed)) {
      drop(); deepNestedLines++; continue
    }
    let sanitized
    try { sanitized = sanitizeBugEvent(parsed) }
    catch { drop(); continue }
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
    else if (canonicalJson(parsed) !== null
      && canonicalJson(sanitized) === canonicalJson(parsed)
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
        // Explicit-unknown marker is recomputed from the stamp
        // (H46-4): a genuine pre-marker line upgrades in place
        // instead of dropping as corrupt.
        delete copy.detail.dispatchUncertain
        // Self-test marker is recomputed too (M30-3): a legacy line
        // whose selfTest:true rode a real failure upgrades to that
        // real event (marker stripped by sanitize) instead of
        // dropping as corrupt or staying hidden; a genuine
        // self-test line keeps its marker in the sanitized form.
        delete copy.detail.selfTest
        delete copy.detail.firstSeenAt
        if (copy.error) delete copy.error.class
        delete copy.outcome
        delete copy.retry.safety
        // Dispatched is recomputed from the counted dispatch
        // (H23-3): a genuine line whose stale dispatched:false
        // masked dispatchCount > 0 upgrades to dispatched on read
        // instead of dropping as corrupt; the planted/stale value
        // itself is never carried.
        delete copy.retry.dispatched
        return copy
      }
      const legacyShape = OUTCOMES.has(parsed.outcome)
        && plain(parsed.detail) && plain(parsed.retry)
      if (legacyShape
        && canonicalJson(stripDerived(parsed)) !== null
        && canonicalJson(stripDerived(sanitized))
          === canonicalJson(stripDerived(parsed))) events.push(sanitized)
      else drop()
    }
  }
  const retained = events.slice(-BUG_MONITOR_MAX_ENTRIES)
  // Rebase dropped positions onto the retained window: a drop in
  // the evicted prefix precedes every retained event (position 0).
  const evicted = events.length - retained.length
  return { events: retained,
    droppedLines, deepNestedLines, oversized: false,
    droppedPositions: droppedPositions.map(
      (position) => Math.max(0, position - evicted)),
    lineCount: events.length + droppedLines }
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
// Only a well-formed self-test particle is excluded from verdicts
// and tallies (cycle 31 M30-3): the exact shape recordBugSelfTest
// writes — unknown site, doctor operation, bug-monitor-self-test
// stage, succeeded, no error code, no failure cause, no turn
// identity. Any other event merely claiming detail.selfTest:true
// (wrong site/operation/stage, a failure outcome, a real error
// code) is a real event and counts in full. Fail closed.
const isWellFormedSelfTest = (event) =>
  event?.detail?.selfTest === true
  && event.site === "unknown" && event.operation === "doctor"
  && event.stage === "bug-monitor-self-test"
  && event.outcome === "succeeded"
  && !event.error?.code
  && (!event.error?.class || event.error.class === "none")
  && (!event.detail.cause || event.detail.cause === "none")
  && !event.detail.rootCause && !event.detail.turnKey
  && !Number.isInteger(event.detail.seq)
// Merged dispatched truth for one event (H23-3, H53-1): the same
// every-bag/spelling merge sanitize applies, so a stored particle
// whose detail.dispatchedState, counts bag or retry state carries
// hard/uncertain evidence reads dispatched/unknown in the
// summary/verdict, never not-dispatched from a stale retry claim.
const dispatchedOfEvent = (event) =>
  mergedDispatched(dispatchEvidenceOf(event,
    { retry: event?.retry }, event?.detail))
const dispatchedStateOfEvent = (event) =>
  dispatchedOfEvent(event) === true ? "dispatched"
    : dispatchedOfEvent(event) === false ? "not-dispatched"
    : "unknown"
// Proven not dispatched (cycle 31 M30-4): the merged dispatch
// state is not-dispatched, or the event itself counted exactly
// zero dispatches with no dispatched claim contradicting it. Such
// a chat success never reached the site (cache/short-circuit), so
// it proves no live site health. Unknown dispatch is not proven
// undispatched and keeps its legacy reading.
const isProvenUndispatched = (event) => {
  const evidence = dispatchEvidenceOf(event,
    { retry: event?.retry }, event?.detail)
  // Any hard/uncertain stamp defeats a zero count (H53-1): a
  // counted zero beside detail.dispatchedState "dispatched" or
  // an unknown stamp is not proven undispatched.
  // Cycle 63 H62-9: every counted dispatch spelling proves the
  // zero, not dispatchCount alone -- a success counting sends:0
  // or chatPosts:0 dispatched nothing exactly as dispatchCount:0
  // does, and must not resolve a failure into "working".
  return !evidence.hard && !evidence.uncertain
    && !evidence.attempted
    && (dispatchedStateOfEvent(event) === "not-dispatched"
      || ["dispatchCount", "sends", "chatPosts"]
        .some((key) => event?.counts?.[key] === 0))
}
// Explicit dispatch-uncertain stamp (H62-9): the turn may or may
// not have reached the site, so a "succeeded" particle carrying
// it proves no live site health and resolves no failure. Hard
// dispatch evidence outranks the uncertain stamp (the merged
// dispatched truth), and an unstamped legacy success keeps its
// reading -- only the explicit stamp defeats resolution.
const isDispatchUncertain = (event) => {
  const evidence = dispatchEvidenceOf(event,
    { retry: event?.retry }, event?.detail)
  return evidence.uncertain && !evidence.hard
}
// Chat-level success: a whole chat/tool-loop operation succeeded, or
// a turn reached its completion particle. A succeeded sub-particle
// (browser launch, tab open, composer filled, model selected, a
// discovery listing) proves only that step; it must never mask an
// unresolved chat failure or claim the site is "working" again.
// Turn particles carry detail.seq/turnKey, so only their terminal
// completion stages count as chat-level.
const isChatSuccess = (event) => event.outcome === "succeeded"
  && ["chat", "tool-loop"].includes(event.operation)
  // A cached exact-retry answer dispatched nothing: it proves no
  // live model/site health, so it never resolves a chat failure,
  // claims "working", or counts as worked-before. It is tallied
  // separately as cachedSuccesses in the verdict.
  && event.stage !== "chat-cached"
  // Same for any proven-undispatched chat/tool-loop success,
  // whatever its stage label (M30-4), and for an explicitly
  // dispatch-uncertain success (H62-9): only a success that was
  // neither proven undispatched nor dispatch-uncertain resolves
  // failures or proves "working".
  && !isProvenUndispatched(event)
  && !isDispatchUncertain(event)
  && (!Number.isInteger(event.detail?.seq) && !event.detail?.turnKey
    || ["completion", "turn-outcome"].includes(event.stage))
// Cached success tally covers tool-loop too (H62-9): a cached
// tool-loop answer dispatched nothing exactly as a cached chat
// answer does, and alone it must not read "working" either.
const isCachedSuccess = (event) => event.outcome === "succeeded"
  && ["chat", "tool-loop"].includes(event.operation)
  && event.stage === "chat-cached"
// One site's health verdict from its retained particles: state,
// last success/failure with exact cause chain, failure streak,
// worked-before/broke-at regression flags, first-seen vs repeat for
// the latest failure signature, and the single exact next step.
// Order is the globalSeq order when every retained particle of the
// site carries one (cycle 60 H59-8): a corrupt or raced file whose
// lines sit out of seq order must not let an earlier success, filed
// after a later failure, resolve that failure into "working".
// Without seqs (legacy/in-memory particles) retained-file order
// stands, never timestamps: particles recorded in the same
// millisecond still have a true sequence. Corruption at or after
// the success a "working" verdict would rest on (out-of-order or
// duplicate globalSeq, a missing-seq hole that may sit after it, a
// dropped corrupt line filed after it) blocks that verdict: the
// state reads blocked-other with send-bug-monitor-file, and
// timelineIntegrity names the exact why/where/innerStage. A precise
// blocked verdict from the seq-ordered evidence itself (e.g. the
// later failure is a login stop) keeps its exact state/next step.
export function siteVerdictOf(events, site, integrity = {}) {
  const fileOwn = events.filter((event) => event.site === site
    && !isWellFormedSelfTest(event))
  const seqOf = (event) => Number.isInteger(event.detail?.globalSeq)
    ? event.detail.globalSeq : null
  const ownSeqs = fileOwn.map(seqOf).filter((seq) => seq !== null)
  let outOfOrderGlobalSeq = 0
  const outOfOrderMaxSeqs = []
  for (let i = 1; i < ownSeqs.length; i++)
    if (ownSeqs[i] < ownSeqs[i - 1]) {
      outOfOrderGlobalSeq++
      outOfOrderMaxSeqs.push(ownSeqs[i - 1])
    }
  const seqCounts = new Map()
  for (const event of events) {
    const seq = seqOf(event)
    if (seq !== null) seqCounts.set(seq, (seqCounts.get(seq) || 0) + 1)
  }
  const duplicateSeqs = [...new Set(ownSeqs
    .filter((seq) => seqCounts.get(seq) > 1))]
  const own = fileOwn.length && ownSeqs.length === fileOwn.length
    && !duplicateSeqs.length
    ? [...fileOwn].sort((a, b) => seqOf(a) - seqOf(b)) : fileOwn
  const successes = own.filter((event) => event.outcome === "succeeded")
  const failures = own.filter(isTerminalFailure)
  const cancelled = own.filter((event) => event.outcome === "cancelled")
  const lastSuccess = successes.at(-1) ?? null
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
  // An uncertain turn (cycle 75 H74-4) is resolved only by a
  // later chat success of the SAME turn: a different turn's
  // success proves the site works for that turn, never that the
  // uncertain prompt did not land, so it must not clear the
  // blocked-uncertain / do-not-resend state. Identity binds on
  // turnKey when the uncertain particle carries one (a success
  // with a different or missing turnKey is foreign), else on
  // flowKey; an identity-less legacy uncertain particle keeps
  // the legacy any-chat-success resolution, since no foreign
  // turn can be proven from it either.
  const isUncertainFailure = (event) =>
    event.outcome === "uncertain"
    || event.error?.class === "uncertain"
    || event.detail?.cause === "uncertain-dispatch"
  const resolvesUncertain = (event, later) => {
    if (!isChatSuccess(later)) return false
    const turnKey = event.detail?.turnKey ?? null
    const flowKey = event.detail?.flowKey ?? null
    if (turnKey) return later.detail?.turnKey === turnKey
    if (flowKey) return later.detail?.flowKey === flowKey
    return true
  }
  const unresolvedFailures = failures.filter((event) => {
    const index = own.indexOf(event)
    return !own.slice(index + 1).some((later) =>
      isUncertainFailure(event)
        ? resolvesUncertain(event, later)
        : isChatSuccess(later)
          || (!["chat", "tool-loop"].includes(event.operation)
            && later.outcome === "succeeded"
            && later.operation === event.operation))
  })
  // The verdict's named failure is the BLOCKING unresolved one
  // when one exists: state/nextStep below already derive from it,
  // so lastFailure/lastFailureAt and the repeat-signature fields
  // must name that same particle. Naming the latest failure
  // overall instead pointed the owner at a later, already-resolved
  // sub-failure (e.g. a discovery stop that then listed again)
  // while the site stayed blocked by an earlier unresolved chat
  // failure. With nothing unresolved, the latest failure overall
  // remains the historical record.
  const lastFailure = unresolvedFailures.at(-1)
    ?? failures.at(-1) ?? null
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
    event.detail?.cause ?? "-", event.stage ?? "-",
    event.detail?.innerStage ?? "-",
    event.detail?.authState ?? "-"].join("|")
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
    ? unresolvedFailures[0].detail?.firstSeenAt
      ?? unresolvedFailures[0].timestamp : null
  const causesBeforeSuccess = new Set(failures
    .filter((event) => own.indexOf(event) <= lastChatSuccessIndex)
    .map((event) => event.detail?.cause))
  const newCauseSinceLastSuccess = Boolean(lastChatSuccess && lastFailure
    && unresolvedFailures.includes(lastFailure)
    && !causesBeforeSuccess.has(lastFailure.detail?.cause))
  // Cycle 40 H39-2: an open started-without-terminal operation
  // (same flow matching summaryOf integrity uses: an operation
  // start, not a turn particle, closed by the next terminal in
  // its flow) is a hang / process death / suppressed terminal.
  // It used to be invisible here, so a site with a chat success
  // followed by a hung operation still verdicted "working".
  // Name the exact open operation(s); the verdict below never
  // reads working/cancelled/unknown over one.
  const openStartStack = []
  for (const event of own) {
    const flow = event.detail?.flowKey ?? ""
    if (event.outcome === "started"
      && !Number.isInteger(event.detail?.seq) && !event.detail?.turnKey)
      openStartStack.push(event)
    else if (["succeeded", "failed", "blocked", "cancelled",
        "uncertain"].includes(event.outcome)) {
      // Terminals close the most recent unmatched start in the
      // same flow (nested operations), as in summaryOf.
      if (Number.isInteger(event.detail?.seq)) continue
      for (let i = openStartStack.length - 1; i >= 0; i--) {
        if ((openStartStack[i].detail?.flowKey ?? "") === flow
          && openStartStack[i].operation === event.operation) {
          openStartStack.splice(i, 1)
          break
        }
      }
    }
  }
  const openStarted = openStartStack.at(-1) ?? null
  const openOperation = openStarted ? {
    operation: openStarted.operation, stage: openStarted.stage,
    timestamp: openStarted.timestamp,
    startedWithoutTerminal: openStartStack.length
  } : null
  // The success a working verdict would rest on: the latest
  // chat-level success, or a non-cached succeeded operation that is
  // not a proven-undispatched chat/tool-loop success (M30-4;
  // discovery/connect successes dispatch no turn and keep proving
  // the site works).
  // U6: only connect/discovery successes prove the site surface
  // works; a runtime/doctor/test success proves nothing about it.
  // H70-9: stage-bound too -- a connect/discovery success at an
  // unrelated stage (tab-close, verification-cleared, unknown)
  // proves no site surface.
  const resolvingSuccess = own.filter((event) => isChatSuccess(event)
    || (event.outcome === "succeeded" && !isCachedSuccess(event)
      && ((event.operation === "connect"
          && (event.stage.startsWith("connect")
            || ["tab-open", "browser-ping", "login-state",
              "existing-browser-setup"].includes(event.stage)))
        || (event.operation === "discovery"
          && event.stage === "model-discovery"))
      && !(["chat", "tool-loop"].includes(event.operation)
        && (isProvenUndispatched(event)
          || isDispatchUncertain(event))))).at(-1) ?? null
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
      || (code === "BROWSER_MAPPING_REQUIRED"
        && ["g4f", "askai", "t3-chat", "infinall"].includes(site))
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
      : cause === "identity-drift" ? "blocked-identity"
      : ["conversation-conflict", "conversation-busy",
          "session-capacity",
          "conversation-closed", "composer-draft-present",
          "checkpoint-mismatch", "checkpoint-corrupt",
          "checkpoint-expired"].includes(cause)
        ? "blocked-conversation"
      : cause === "uncertain-dispatch" ? "blocked-uncertain"
      : cause === "cancelled" ? "cancelled"
      : "blocked-other"
    nextStep = failure.detail?.nextAction ?? "send-bug-monitor-file"
  } else if (openOperation && !(resolvingSuccess
      && openStartStack.every((open) =>
        own.indexOf(resolvingSuccess) > own.indexOf(open)
        && resolvingSuccess.operation === open.operation
        && (resolvingSuccess.detail?.flowKey ?? null)
          !== (open.detail?.flowKey ?? null)))) {
    // H66-8: a later resolving success of the SAME operation
    // proves that operation recovered; an old unmatched start
    // (process death) must not verdict blocked-hang forever.
    // A later success of a different operation proves nothing
    // about this open start (H39-2 nested flows: a chat success
    // beside an open discovery start is still blocked-hang),
    // and every open start must be superseded, not only the
    // most recent. openOperation still names it below.
    // H39-2: the open operation is named exactly in
    // openOperation (operation/stage/since/count); waiting for
    // it (or checking whether its process died) is the step,
    // never a fresh dispatch over a possibly-running turn.
    state = "blocked-hang"; nextStep = "wait-for-current-operation"
  } else if (lastTerminal?.outcome === "cancelled") {
    // Neutral: the owner stopped the latest attempt. Not blocked,
    // not broke; the next step is the cancellation's own (none, or
    // check the tab when a dispatched turn may already be there).
    state = "cancelled"
    nextStep = lastCancelled?.detail?.nextAction ?? "none"
  } else if (resolvingSuccess) {
    // Working requires a chat-level success with no later unresolved
    // failure (above), or, with no failure recorded at all, a
    // succeeded operation and nothing later contradicting it. A
    // cached answer alone is not evidence the site works.
    state = "working"; nextStep = "none"
  } else {
    state = "unknown-no-evidence"; nextStep = "run-connect-once"
  }
  // H59-8: corruption at/after the resolving success invalidates
  // a working verdict (never a precise blocked one, which the
  // seq-ordered evidence already proves). Corruption wholly before
  // that success is named in timelineIntegrity but superseded by
  // it, exactly as a dropped line before a later success is.
  const resolvingSeq = resolvingSuccess ? seqOf(resolvingSuccess) : null
  const resolvingIndex = resolvingSuccess
    ? events.indexOf(resolvingSuccess) : -1
  const droppedPositions = Array.isArray(integrity.droppedPositions)
    ? integrity.droppedPositions.filter(Number.isInteger) : []
  const droppedLinesAfterSuccess = resolvingSuccess
    ? droppedPositions.filter((position) => position > resolvingIndex)
        .length : 0
  const missingGlobalSeq = Number.isInteger(integrity.missingGlobalSeq)
    && integrity.missingGlobalSeq > 0 ? integrity.missingGlobalSeq : 0
  const missingMayFollowSuccess = missingGlobalSeq > 0
    && Boolean(resolvingSuccess)
    && (resolvingSeq === null
      || !Number.isInteger(integrity.lastGlobalSeq)
      || resolvingSeq < integrity.lastGlobalSeq)
  const blocksWorking = Boolean(resolvingSuccess)
    && (droppedLinesAfterSuccess > 0 || missingMayFollowSuccess
      || duplicateSeqs.some((seq) => resolvingSeq === null
          || seq >= resolvingSeq)
      || outOfOrderMaxSeqs.some((seq) => resolvingSeq === null
          || seq >= resolvingSeq))
  const timelineCorrupt = outOfOrderGlobalSeq > 0
    || duplicateSeqs.length > 0 || missingGlobalSeq > 0
    || droppedPositions.length > 0
  const timelineIntegrity = {
    corrupt: timelineCorrupt,
    blocksWorking,
    cause: timelineCorrupt ? "corrupt-timeline" : null,
    innerStage: timelineCorrupt ? "bug-monitor-timeline" : null,
    outOfOrderGlobalSeq,
    duplicateGlobalSeq: duplicateSeqs.length,
    missingGlobalSeq,
    droppedLinesAfterSuccess,
    nextStep: state === "working" && blocksWorking
      ? "send-bug-monitor-file" : null
  }
  if (state === "working" && blocksWorking) {
    state = "blocked-other"; nextStep = "send-bug-monitor-file"
  }
  return {
    site, state, nextStep,
    events: own.length, successes: successes.length,
    cachedSuccesses: own.filter(isCachedSuccess).length,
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
      gate: lastFailure.detail?.gate ?? null,
      gateSignal: lastFailure.detail?.gateSignal ?? null,
      challengeKind: lastFailure.detail?.challengeKind ?? null,
      httpStatus: lastFailure.detail?.httpStatus ?? null,
      bridgeCommand: lastFailure.detail?.bridgeCommand ?? null,
      missingControls: lastFailure.detail?.missingControls ?? null,
      dispatchedState: dispatchedStateOfEvent(lastFailure),
      evidence: lastFailure.detail?.evidence ?? null,
      nextAction: lastFailure.detail?.nextAction ?? null
    } : null,
    failureStreak: streak,
    timelineIntegrity,
    openOperation,
    startedWithoutTerminal: openStartStack.length,
    workedBefore, brokeAt, newCauseSinceLastSuccess,
    latestFailureFirstSeenAt: sameSignature.length
      ? sameSignature.map((event) =>
          event.detail?.firstSeenAt ?? event.timestamp).sort()[0]
      : null,
    latestFailureCount: signatureCount,
    latestFailureIsRepeat: signatureCount > 1
  }
}
export function siteVerdictsOf(events, integrity = {}) {
  return Object.fromEntries(VERDICT_SITES.map((site) =>
    [site, siteVerdictOf(events, site, integrity)]))
}
// Per-site events in timeline order (cycle 63, latestBySite
// file-order defect): when every retained particle of the site
// carries a globalSeq, seq order is the true order -- a raced or
// corrupt file whose lines sit out of seq order must not name an
// earlier success, filed after a later failure, as the site's
// latest (the verdict already reads seq order, H59-8; latest and
// bySiteDetail contradicted it). Without seqs (legacy particles)
// retained-file order stands, never timestamps.
function siteEventsInOrder(events, site) {
  const own = events.filter((event) => event.site === site)
  return own.length
    && own.every((event) => Number.isInteger(event.detail?.globalSeq))
    ? [...own].sort((a, b) =>
        a.detail.globalSeq - b.detail.globalSeq)
    : own
}
function summaryOf(events, paths, integrity = { droppedLines: 0, oversized: false }) {
  // Summary JSON is a support file: it names the files relative to
  // the profile root, never an absolute home path (username). The
  // local CLI/doctor export surface prints the absolute path.
  const displayPaths = { events: "bug-monitor/maxrouter-bugs.jsonl",
    summary: "bug-monitor/maxrouter-bugs-summary.json" }
  // Only well-formed self-test particles leave the tallies
  // (M30-3); a malformed selfTest claim counts as a real event.
  const selfTests = events.filter(isWellFormedSelfTest)
  const realEvents = events.filter((event) => !isWellFormedSelfTest(event))
  // N7/U7/M34-12: a cancellation is not a failure in totals,
// latestFailures or per-site detail (byOutcome still counts it).
  const failures = realEvents.filter(isTerminalFailure)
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
  // window. A dedupe-merged particle keeps its LATEST occurrence
  // seq (the writer moves it to the end), so its repeatCount - 1
  // earlier occurrences consumed seqs that are holes inside the
  // span -- including when the merged particle is the final
  // retained event (cycle 44 H43-3: excluding it read every
  // genuine final repeat as missingGlobalSeq corruption and made
  // doctor WARN over a clean timeline). Holes beyond the total
  // explained repeats are still named missing below.
  let outOfOrderGlobalSeq = 0
  for (let i = 1; i < seqEvents.length; i++)
    if (seqEvents[i].detail.globalSeq < seqEvents[i - 1].detail.globalSeq)
      outOfOrderGlobalSeq++
  // H23-10: only a genuine dedupe-merged particle (dedupe flag +
  // valid fingerprint, the shape the writer merges) explains seq
  // holes; a bare forged repeatCount explains nothing.
  const explainedRepeats = seqEvents.reduce((total, e) =>
    total + (e.detail.dedupe === true
      && validFingerprint(e.detail.fingerprint)
      && Number.isInteger(e.detail.repeatCount)
      && e.detail.repeatCount > 1 ? e.detail.repeatCount - 1 : 0), 0)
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
  // "blocked" is a terminal too: a login/quota/human stop ends the
  // operation, so omitting it read every blocked operation as a
  // hang and made doctor integrity falsely unhealthy.
  // H66-4: a terminal closes only an unmatched start of the SAME
  // operation in its flow. An inner stage/discovery terminal in
  // the same flow must not close the outer chat/connect start and
  // hide its hang. H23-11: a mid-turn particle terminal
  // (detail.seq) closes only its turn step, never the operation.
  const openStartList = []
  for (const event of events) {
    const flow = event.detail?.flowKey ?? ""
    if (event.outcome === "started"
      && !Number.isInteger(event.detail?.seq) && !event.detail?.turnKey)
      openStartList.push(event)
    else if (["succeeded", "failed", "blocked", "cancelled", "uncertain"]
        .includes(event.outcome)
        && !Number.isInteger(event.detail?.seq)) {
      for (let i = openStartList.length - 1; i >= 0; i--) {
        if ((openStartList[i].detail?.flowKey ?? "") === flow
          && openStartList[i].operation === event.operation) {
          openStartList.splice(i, 1)
          break
        }
      }
    }
  }
  const startedWithoutTerminal = openStartList.length
  // Rotation evicts oldest particles; name how many are gone so a
  // retained window starting at seq 147 is never read as complete.
  // A deduped first particle consumed one seq per merged repeat;
  // those repeats are retained (repeatCount), not evicted.
  const firstEvent = seqEvents.find((e) => e.detail.globalSeq === firstSeq)
  const firstRepeat = firstEvent?.detail.dedupe === true
    && validFingerprint(firstEvent?.detail.fingerprint)
    ? firstEvent.detail.repeatCount : null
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
    byInnerStage: tally(realEvents, (event) => event.detail?.innerStage),
    byNextAction: tally(realEvents, (event) => event.detail?.nextAction),
    // One canonical timeline: global order range plus a per-site
    // filtered view of the SAME events (never separate per-site
    // monitor files), so one site can be read alone without losing
    // cross-site order.
    seqRange: { first: firstSeq, last: lastSeq },
    bySiteDetail: Object.fromEntries(
      [...SITES].filter((site) => realEvents.some((event) => event.site === site))
        .map((site) => {
          const own = siteEventsInOrder(realEvents, site)
          const last = own.at(-1)
          return [site, {
            events: own.length,
            failures: own.filter(isTerminalFailure).length,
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
            lastInnerStage: last?.detail?.innerStage ?? null,
            lastAuthState: last?.detail?.authState ?? null,
            lastQuotaGate: last?.detail?.quotaGate ?? null,
            byOperation: tally(own, (e) => e.operation),
            byStage: tally(own, (e) => e.stage),
            byErrorClass: tally(own, (e) => e.error?.class),
            byCause: tally(own, (e) => e.detail?.cause)
          }]
        })),
    integrity: { droppedLines: integrity.droppedLines ?? 0,
      // H39-4: deep-nested corrupt lines dropped by name (a
      // subset of droppedLines), so doctor/bundle readers know
      // exactly why those lines were skipped and that the rest
      // of the timeline still processed.
      deepNestedLines: integrity.deepNestedLines ?? 0,
      oversized: integrity.oversized === true,
      quarantinedLines: integrity.quarantinedLines ?? 0,
      quarantinedOversized: integrity.quarantinedOversized === true,
      quarantinedFile: typeof integrity.quarantinedFile === "string"
        ? integrity.quarantinedFile : null,
      evictedBeforeWindow,
      startedWithoutTerminal, duplicateGlobalSeq,
      missingGlobalSeq, outOfOrderGlobalSeq },
    // Latest diagnosis per site, computed over ALL retained events:
    // filtering the global latest-10 made a site vanish from doctor
    // as soon as another site recorded ten newer events.
    latestBySite: Object.fromEntries(
      [...SITES].filter((site) => realEvents.some((event) => event.site === site))
        .map((site) => {
          const event = siteEventsInOrder(realEvents, site).at(-1)
          return [site, {
            site, timestamp: event.timestamp, operation: event.operation,
            stage: event.stage, outcome: event.outcome,
            stepOutcome: event.detail?.stepOutcome ?? null,
            errorCode: event.error?.code ?? null,
            errorClass: event.error?.class ?? null,
            diagnosis: event.detail?.diagnosis ?? null,
            httpStatus: event.detail?.httpStatus ?? null,
            retrySafety: event.retry?.safety ?? null,
            dispatched: dispatchedOfEvent(event),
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
            innerStage: event.detail?.innerStage ?? null,
            authState: event.detail?.authState ?? null,
            quotaGate: event.detail?.quotaGate ?? null,
            missingControls: event.detail?.missingControls ?? null,
            bridgeCommand: event.detail?.bridgeCommand ?? null,
            bridgeField: event.detail?.bridgeField ?? null,
            durationMs: event.durationMs ?? null
          }]
        })),
    latest: realEvents.slice(-10),
    latestFailures: failures.slice(-10),
    // H59-8: the verdicts read the same integrity evidence the
    // summary names (dropped-line positions, missing-seq holes), so
    // a corrupt timeline cannot verdict working in the summary
    // while its own integrity block reports the corruption.
    verdicts: siteVerdictsOf(events, {
      droppedPositions: integrity.droppedPositions,
      missingGlobalSeq, lastGlobalSeq: lastSeq }),
    // H39-3: a bridge/unknown-site failure lowers no site verdict,
    // so name it in its own verdict instead of vanishing.
    unknownSite: (() => {
      const verdict = siteVerdictOf(events, "unknown", {
        droppedPositions: integrity.droppedPositions,
        missingGlobalSeq, lastGlobalSeq: lastSeq })
      return verdict.failures > 0 || verdict.openOperation
        ? verdict : null
    })(),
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
// Exact-diagnosis identity of a stored event, for the dedupe
// merge below: stage-record fingerprints already hash these
// fields, but a direct append carrying a caller fingerprint must
// not merge two failures whose operation, identity field, inner
// stage, auth state, missing controls, bridge command/field,
// quota gate, guest-quota gate, dispatched state or model differ
// (cycle 57 H56-10: a chat failure and a discovery failure, or
// two identity refusals naming different identity fields, are
// distinct diagnoses, never one repeat count). Missing controls
// compare as
// a set (enum order), so control order alone never splits a true
// repeat. Every value is re-normalized to the closed shape the
// stored event carries, so a planted line cannot split or merge
// on a value sanitization would have dropped.
function dedupeDiagnosisKey(event) {
  const detail = event?.detail
  const missing = Array.isArray(detail?.missingControls)
    ? [...new Set(detail.missingControls
        .filter((entry) => MISSING_CONTROLS.has(entry)))]
        .sort((a, b) => BUG_MISSING_CONTROLS.indexOf(a)
          - BUG_MISSING_CONTROLS.indexOf(b))
    : []
  return JSON.stringify([
    OPERATIONS.has(event?.operation) ? event.operation : null,
    IDENTITY_FIELDS.has(detail?.identityField)
      ? detail.identityField : null,
    INNER_STAGES.has(detail?.innerStage) ? detail.innerStage : null,
    AUTH_STATES.has(detail?.authState)
      || SESSION_AUTH_STATES.has(detail?.authState)
      ? detail.authState : null,
    missing.length ? missing : null,
    BRIDGE_COMMANDS.has(detail?.bridgeCommand)
      ? detail.bridgeCommand : null,
    BRIDGE_FIELDS.has(detail?.bridgeField) ? detail.bridgeField : null,
    ["guest", "limit"].includes(detail?.quotaGate)
      ? detail.quotaGate : null,
    detail?.guestQuotaGate === true ? true : null,
    dispatchedOfEvent(event),
    typeof event?.model?.id === "string"
      && MODEL_ID.test(event.model.id) && !SECRETISH.test(event.model.id)
      ? event.model.id : null,
    // M30-5: repeats across extension/host/client versions are
    // distinct evidence (a skew fix that did not take must not
    // merge into the pre-fix particle).
    VERSION.test(event?.version || "") ? event.version : null,
    VERSION.test(detail?.extensionVersion || "")
      || detail?.extensionVersion === "unknown"
      ? detail.extensionVersion : null,
    VERSION.test(detail?.hostVersion || "")
      || detail?.hostVersion === "unknown" ? detail.hostVersion : null,
    VERSION.test(detail?.clientVersion || "")
      || detail?.clientVersion === "unknown"
      ? detail.clientVersion : null,
    // H74-8: distinct diagnoses never merge -- cause, class, gate
    // shape, challenge, diagnosis, section and model identity
    // (key hash, never the raw label) all split the repeat.
    typeof detail?.cause === "string" ? detail.cause : null,
    typeof event?.error?.class === "string" ? event.error.class : null,
    typeof detail?.gate === "string" ? detail.gate : null,
    typeof detail?.gateSignal === "string" ? detail.gateSignal : null,
    typeof detail?.challengeKind === "string"
      ? detail.challengeKind : null,
    typeof detail?.diagnosis === "string" ? detail.diagnosis : null,
    typeof event?.model?.section === "string"
      ? event.model.section : null,
    typeof event?.model?.key === "string" ? event.model.key : null,
    typeof detail?.stepOutcome === "string"
      ? detail.stepOutcome : null,
    // C4 (cycle 86): provider/auth/mode/modality, guard decision,
    // window/profile state, severity, detail rule and arena
    // counts are diagnosis identity too -- merging across them
    // kept only the latest particle and erased the first
    // diagnosis (guest prose-claim info vs signed-in marker-drift
    // error read as one repeat). Values re-normalized to the
    // closed shapes sanitize stores.
    safeToken(event?.model?.provider, 64),
    ["guest", "signed-in", "unknown"].includes(event?.model?.auth)
      ? event.model.auth : null,
    taxonomyValue(event?.model?.mode, MODEL_MODES),
    taxonomyValue(event?.model?.modality, MODEL_MODALITIES),
    plain(detail?.guard) ? [
      GUARD_REASONS.has(detail.guard.reason) ? detail.guard.reason : null,
      ["accept", "allow", "repair", "stop", "warn"]
        .includes(detail.guard.action) ? detail.guard.action : null,
      typeof detail.guard.language === "string"
        ? detail.guard.language : null,
      typeof detail.guard.claimCategory === "string"
        ? detail.guard.claimCategory : null,
      Array.isArray(detail.guard.driftKinds)
        ? detail.guard.driftKinds.filter((k) => DRIFT_KINDS.has(k)) : [],
      intOrNull(detail.guard.attempt, 1000)] : null,
    WINDOW_STATES.has(detail?.windowState) ? detail.windowState : null,
    PROFILE_STATES.has(detail?.profileState) ? detail.profileState : null,
    SEVERITIES.has(detail?.severity) ? detail.severity : null,
    DETAIL_RULES.has(detail?.detailRule) ? detail.detailRule : null,
    plain(detail?.arenaCounts) ? ARENA_COUNT_KEYS
      .filter((key) => Number.isInteger(detail.arenaCounts[key]))
      .map((key) => [key, detail.arenaCounts[key]]) : null,
    plain(event?.counts) ? COUNT_KEYS
      .filter((key) => Number.isInteger(event.counts[key]))
      .map((key) => [key, event.counts[key]]) : null
  ])
}
// U5/M34-6: an oversized or corrupt timeline is evidence. Before
// any rewrite that would compact it away, move the original file
// aside in the same folder (basename named in summary integrity);
// a failed quarantine refuses the rewrite instead of destroying it.
async function quarantineTimeline(paths, read) {
  if (!read.oversized && !(read.droppedLines > 0)) return null
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const name = `maxrouter-bugs.quarantine-${stamp}-`
    + `${randomUUID().slice(0, 8)}.jsonl`
  try { await rename(paths.events, join(dirname(paths.events), name)) }
  catch { throw unsafe() }
  return { droppedLines: 0, deepNestedLines: 0, oversized: false,
    droppedPositions: [], quarantinedLines: read.droppedLines ?? 0,
    quarantinedOversized: read.oversized === true,
    quarantinedFile: name }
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
            && dedupeDiagnosisKey(entry)
              === dedupeDiagnosisKey(stored)
            && (entry.error?.code ?? null) === (stored.error?.code ?? null))
        : -1
      if (dedupeIndex >= 0) {
        const index = events.length - Math.min(16, events.length)
          + dedupeIndex
        const previous = events[index]
        stored = { ...stored, detail: { ...stored.detail,
          repeatCount: Math.min(100_000, (previous.detail.repeatCount || 1) + 1),
          // H39-10: first occurrence time survives every merge.
          firstSeenAt: previous.detail.firstSeenAt
            ?? previous.timestamp } }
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
        event: stored, summary: summaryOf(events, paths, priorRead),
        snapshot: [...events] })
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
      // M34-7/H23-9: after cleanup the summary integrity describes
      // the file now on disk (clean), with the quarantined counts
      // named beside it -- never stale dropped/oversized claims.
      const cleaned = await quarantineTimeline(paths, priorRead)
      await atomicWrite(paths.events,
        `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`)
      if (cleaned) for (const result of results)
        result.summary = summaryOf(result.snapshot, paths, cleaned)
    }
    for (const result of results) delete result.snapshot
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
      // U5: the original oversized/corrupt file is quarantined
      // first, never destroyed; summary integrity then describes
      // the compacted file plus the quarantined evidence (M34-7).
      const cleaned = await quarantineTimeline(paths, read)
      await atomicWrite(paths.events,
        events.length ? `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n` : "")
      const summary = summaryOf(events, paths, cleaned ?? read)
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
  const ok = Boolean(isWellFormedSelfTest(appended?.event)
    && summary.selfTest?.count >= 1)
  return { ok, recordingEnabled: true,
    code: ok ? null : "BUG_MONITOR_SELF_TEST_FAILED",
    selfTestCount: summary.selfTest?.count ?? 0,
    lastSelfTestAt: summary.selfTest?.lastAt ?? null,
    nextAction: ok ? "none" : "send-bug-monitor-file" }
}
function outcomeForError(error, base = null) {
  const classified = classifyBugError(error)
  if (classified?.class === "cancelled") return "cancelled"
  if (classified?.class === "uncertain") return "uncertain"
  // H39-1: same uncertain-stamp preservation as sanitizeBugEvent,
  // so the operation terminal particle is uncertain at record
  // time, not only after a later re-sanitize.
  if (["conversation-state", "human-required", "terms-required",
      "terms-human-choice", "quota-login", "rate-limit", "login-required"]
      .includes(classified?.class)
    // Every bag/spelling (H53-1): an uncertain stamp on the base,
    // its retry/detail bags or a counts bag is the same ambiguous
    // turn; hard evidence anywhere outranks it.
    && (() => { const evidence = dispatchEvidenceOf(error, base,
        { retry: base?.retry }, base?.detail)
      return evidence.uncertain && !evidence.hard })())
    return "uncertain"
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
    const terminalCounts = dynamic(resultCounts, result)
    const counts = { ...(base.counts || {}), ...terminalCounts }
    const successDetail = dynamic(resultDetail, result)
    // Terminal merge reads every bag/spelling (H53-1): a hard or
    // uncertain stamp on the base/detail/retry/counts bags wins
    // over a stale base dispatched:false or a counted zero.
    // The one exception is the base retry dispatched:null
    // placeholder beside a terminal resultCounts dispatchCount:
    // that count is ground truth known only at the terminal
    // (a cached retry counts zero, a live turn counts one), so
    // the placeholder must not file a proven cached success as
    // dispatch-unknown. With no terminal count, an explicit
    // base retry dispatched:null stays the H46-4 unknown stamp;
    // any other uncertain stamp still wins over the count.
    const terminalDispatchCount =
      Number.isInteger(terminalCounts.dispatchCount)
        && terminalCounts.dispatchCount >= 0
        ? terminalCounts.dispatchCount : null
    const successEvidence = dispatchEvidenceOf(base, { retry: base.retry },
      base.detail, successDetail, { counts },
      base.retry?.dispatched === null
          && terminalDispatchCount === null
        ? { dispatchUncertain: true } : null)
    if (successEvidence.count !== null)
      counts.dispatchCount = successEvidence.count
    await emit({
      ...base,
      detail: { ...(base.detail || {}), ...successDetail,
        // Explicit unknown dispatch stays unknown (H46-4): a
        // zero count must not file it proven-undispatched.
        ...(successEvidence.uncertain && !successEvidence.hard
          ? { dispatchUncertain: true } : {}) },
      stage: dynamicValue(resultStage, result) ?? base.stage,
      model: dynamicValue(resultModel, result) ?? base.model,
      outcome: "succeeded",
      durationMs: performance.now() - started,
      counts,
      retry: { ...(base.retry || {}),
        // A counted dispatch is a dispatched turn (and a counted
        // zero, e.g. a cached retry, is not); never leave the
        // terminal record at unknown when the count proves it, and
        // a stale base dispatched:false never masks a real count
        // (H23-3).
        dispatched: mergedDispatched(successEvidence,
          Number.isInteger(counts.dispatchCount)
            ? counts.dispatchCount > 0 : null),
        safety: base.retry?.safety ?? "not-applicable" }
    })
    return result
  } catch (error) {
    const failureCounts = { ...(base.counts || {}),
      ...dynamic(errorCounts, error),
      ...(Number.isInteger(error?.dispatchCount)
        && error.dispatchCount >= 0
        ? { dispatchCount: error.dispatchCount } : {}) }
    const failureDetail = dynamic(errorDetail, error)
    // Terminal merge reads every bag/spelling (H53-1), including
    // the error counts bag and base retry/detail stamps; a counted
    // dispatch anywhere is persisted, never masked by a zero.
    const stampedEvidence = dispatchEvidenceOf(error, base,
      { retry: base.retry }, base.detail, failureDetail,
      { counts: failureCounts })
    // A base retry dispatched:null is the not-yet-known placeholder
    // the operation started with. It is an explicit unknown stamp
    // (H46-4) only while nothing resolved it: a terminal error that
    // proves not-dispatched (bounded notDispatched / dispatched:false
    // / dispatchAttempted:false, with no hard, attempted or uncertain
    // stamp of its own) resolves the placeholder, and filing the
    // particle uncertain/unsafe would contradict its own proven
    // dispatch truth and invite treating a named gate stop as a
    // possibly-dispatched turn.
    const provenNotDispatched = !stampedEvidence.hard
      && !stampedEvidence.attempted && !stampedEvidence.uncertain
      && (stampedEvidence.boundedNot || stampedEvidence.provenNot
        || stampedEvidence.attemptFalse)
    const failureEvidence = base.retry?.dispatched === null
        && !provenNotDispatched
      ? dispatchEvidenceOf(error, base,
          { retry: base.retry }, base.detail, failureDetail,
          { dispatchUncertain: true }, { counts: failureCounts })
      : stampedEvidence
    if (failureEvidence.count !== null)
      failureCounts.dispatchCount = failureEvidence.count
    await emit({
      ...base,
      outcome: outcomeForError(error, base),
      durationMs: performance.now() - started,
      // A thrown null/primitive is still a failure with a code in
      // the timeline, never a codeless terminal; the original throw
      // is rethrown unchanged below.
      error: error instanceof Error || plain(error)
        || typeof error === "string"
        ? error : new Error("BROWSER_OPERATION_FAILED"),
      detail: { ...(base.detail || {}), ...failureDetail,
        ...(failureEvidence.uncertain && !failureEvidence.hard
          ? { dispatchUncertain: true } : {}) },
      counts: failureCounts,
      retry: {
        ...(base.retry || {}),
        // Hard dispatch evidence wins over a stale base
        // dispatched:false (H23-3, M34-1, H53-1); an uncertain
        // stamp merges to unknown, never proven not-dispatched.
        // sanitizeBugEvent enforces the same merge.
        dispatched: mergedDispatched(failureEvidence)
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
  // Every stamp spelling/bag on the turn input survives the
  // adapter (H53-1); the step itself is evidence too.
  const turnEvidence = dispatchEvidenceOf(input, { counts })
  if (["dispatch", "dispatch-evidence"].includes(input.step))
    turnEvidence.hard = true
  if (input.step === "dispatch-uncertain")
    turnEvidence.uncertain = true
  if (turnEvidence.count !== null)
    counts.dispatchCount = turnEvidence.count
  const error = codeShapeOk(input.errorClass)
    ? Object.assign(new Error(input.errorClass), {
        name: ["HcaptchaRenderTimeoutError", "TimeoutError", "AbortError", "Error"]
          .includes(input.errorName) ? input.errorName : "Error",
        ...(Number.isInteger(input.httpStatus) ? { httpStatus: input.httpStatus } : {}),
        ...(typeof input.diagnosis === "string" ? { diagnosis: input.diagnosis } : {}),
        ...(["guest", "limit"].includes(input.quotaGate)
          ? { quotaGate: input.quotaGate } : {}),
        ...(input.guestQuotaGate === true ? { guestQuotaGate: true } : {}),
        // Explicit unknown dispatch rides the error stamp
        // (H46-4), never dropped for a zero count/substring;
        // every other spelling rides too (H53-1).
        ...dispatchStampsOf(input),
        ...(plain(input.counts) ? { counts: input.counts } : {}),
        ...(plain(input.retry) ? { retry: input.retry } : {}),
        ...(plain(input.detail) ? { detail: input.detail } : {}) }) : null
  return sanitizeBugEvent({
    timestamp: input.at, site: input.site, operation: "chat", stage: input.step,
    // Present-but-invalid turn outcome fails closed as failed
    // (U3), never started; only an absent outcome is a started
    // particle.
    outcome: input.outcome === undefined ? "started"
      : TURN_OUTCOME_MAP[input.outcome] ?? "failed",
    durationMs: Number.isInteger(input.elapsedMs) ? input.elapsedMs : 0,
    model: { id: typeof input.modelId === "string" ? input.modelId : null,
      label: input.modelLabel ?? null, section: input.section ?? null,
      mode: input.modelMode ?? null, modality: input.modality ?? null,
      provider: input.provider ?? null, auth: input.auth ?? null },
    error,
    page: { fingerprint: input.fingerprint ?? null,
      counts: plain(input.pageCounts) ? input.pageCounts : undefined,
      challenge: typeof input.challenge === "boolean" ? input.challenge : undefined },
    // Dispatch/dispatch-evidence steps prove the turn went out;
    // dispatch-uncertain proves the opposite of certainty, so it
    // files unknown (a counted dispatch still wins in the merge),
    // never dispatched:true (H46-4).
    // Top-level stamps ride the rebuilt event as well, so the
    // sanitize merge reads the same evidence the adapter read.
    ...dispatchStampsOf(input),
    retry: { ...(plain(input.retry) ? input.retry : {}),
      dispatched: mergedDispatched(turnEvidence) },
    counts,
    detail: { ...dispatchStampsOf(input.detail),
      seq: input.seq, turn: input.turn, turnKey: input.turnKey,
      ...(turnEvidence.uncertain && !turnEvidence.hard
        ? { dispatchUncertain: true } : {}),
      flowKey: validBugFlowKey(input.flowKey) ?? currentBugFlowKey() ?? input.turnKey,
      stepOutcome: input.outcome, stallShape: input.stallShape,
      diagnosis: input.diagnosis, mode: input.mode,
      httpStatus: input.httpStatus,
      quotaGate: input.quotaGate ?? input.detail?.quotaGate,
      guestQuotaGate: input.guestQuotaGate
        ?? input.detail?.guestQuotaGate,
      busy: input.busy, sawBusy: input.sawBusy,
      composerCleared: input.composerCleared, timeoutMs: input.timeoutMs,
      buttons: input.buttons, route: input.route, phase: input.phase,
      fromSection: input.fromSection, toSection: input.toSection,
      termsGate: input.termsGate, termsOutcome: input.termsOutcome,
      gate: input.gate, gateSignal: input.gateSignal,
      gateOutcome: input.gateOutcome, guard: input.guard,
      innerStage: input.innerStage ?? input.errorStage
        ?? input.detail?.innerStage ?? input.detail?.errorStage,
      // Auth/quota/identity/version exact fields survive the turn
      // adapter too (H56-9), top level or detail bag; detailOf
      // allowlists each to its closed shape.
      authState: input.authState ?? input.detail?.authState,
      identityField: input.identityField
        ?? input.detail?.identityField,
      extensionVersion: input.extensionVersion
        ?? input.detail?.extensionVersion,
      hostVersion: input.hostVersion ?? input.detail?.hostVersion,
      clientVersion: input.clientVersion
        ?? input.detail?.clientVersion,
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
  // Exact-diagnosis fields ride the record top level, its detail
  // bag, or its error bag depending on the producer (cycle 57
  // H56-9): reading only the top level dropped detail-bag auth,
  // quota, identity-field and peer-version stamps, so the stored
  // particle named the wrong cause/next step (a guest-quota stop
  // filed as generic login-required, a version skew with no
  // versions). Every field below resolves through all three bags;
  // detailOf still allowlists each value to its closed shape.
  const detailBag = plain(source.detail) ? source.detail : {}
  const errorBag = source.error && typeof source.error === "object"
    ? source.error : {}
  const field = (key) => source[key] ?? detailBag[key] ?? errorBag[key]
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
  const code = codeShapeOk(field("code")) ? field("code") : null
  const section = BUG_SECTIONS.includes(source.section) ? source.section : null
  const modelLabel = safeBugModelLabel(source.modelLabel)
  // Fingerprints hash sanitized structure only: raw caller counts/
  // viewport/observed objects could be circular (throwing into the
  // caller) or carry arbitrary nested values into the hash input.
  const counts = {}
  if (plain(field("counts"))) for (const key of PAGE_COUNT_KEYS)
    if (Number.isInteger(field("counts")[key]))
      counts[key] = field("counts")[key]
  // Top-level counts: allowlisted inspector/turn counts plus the
  // dispatch count, bounded by countsOf in sanitizeBugEvent.
  const eventCounts = {}
  if (plain(field("counts"))) for (const key of COUNT_KEYS)
    if (Number.isInteger(field("counts")[key]))
      eventCounts[key] = field("counts")[key]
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
  // particle, never a repeat of the previous one. It also includes
  // the exact-diagnosis fields detailOf records (operation,
  // identity field, inner stage, auth state, missing controls,
  // bridge command/field, quota gate, guest-quota gate, peer
  // versions, dispatched state, model; cycle 57 H56-10): the same
  // code failing in another operation, at another control, behind
  // another auth state, on another bridge/identity field or
  // against another peer version names a different why/where, a
  // guest quota stop is not a signed-in limit stop, a dispatched
  // turn is not a proven-undispatched one, and another model is
  // another identity, so merging any of those would hide the
  // precise cause behind one repeat count.
  // Every value is normalized exactly as detailOf normalizes it
  // (closed enums only, missing controls deduplicated and sorted
  // into enum order), so no free text, secret or raw ID can enter
  // the hash and true repeats still dedupe.
  const dedupeInnerStage = INNER_STAGES.has(field("innerStage"))
    ? field("innerStage")
    : INNER_STAGES.has(field("errorStage")) ? field("errorStage")
    : innerStageOf({ ...detailBag, ...errorBag, ...source }, code)
  const dedupeAuthState = AUTH_STATES.has(field("authState"))
    || SESSION_AUTH_STATES.has(field("authState"))
    ? field("authState") : null
  const dedupeMissingControls = Array.isArray(field("missingControls"))
    ? [...new Set(field("missingControls").slice(0, 64)
        .filter((entry) => MISSING_CONTROLS.has(entry)))]
        .sort((a, b) => BUG_MISSING_CONTROLS.indexOf(a)
          - BUG_MISSING_CONTROLS.indexOf(b))
    : []
  const dedupeBridgeCommand = BRIDGE_COMMANDS.has(field("bridgeCommand"))
    ? field("bridgeCommand") : null
  const dedupeBridgeField = BRIDGE_FIELDS.has(field("bridgeField"))
    ? field("bridgeField")
    : BRIDGE_FIELDS.has(field("validationField"))
      ? field("validationField")
    : BRIDGE_FIELDS.has(field("field")) ? field("field") : null
  const dedupeIdentityField = IDENTITY_FIELDS.has(field("identityField"))
    ? field("identityField") : null
  const dedupeVersion = (key) => VERSION.test(field(key) || "")
    || field(key) === "unknown" ? field(key) : null
  // Normalized exactly as detailOf/the retry/model builders below
  // store them: a guest-quota flag alone names the guest gate, a
  // counted dispatch is a dispatched turn, and only a validated
  // bare model id is a model identity (route prefixes stripped,
  // anything else dropped, never hashed raw).
  const dedupeQuotaGate = ["guest", "limit"].includes(field("quotaGate"))
    ? field("quotaGate")
    : field("guestQuotaGate") === true ? "guest" : null
  const dedupeGuestQuotaGate = field("guestQuotaGate") === true
    ? true : null
  // Every bag/spelling merges the same way here as in the event
  // (H23-3, H46-4, H53-1): hard/uncertain evidence in the retry,
  // detail or counts bags wins over a stale dispatched:false, in
  // the dedupe identity exactly as in the stored event.
  const recordEvidence = dispatchEvidenceOf(source,
    { counts: eventCounts })
  if (recordEvidence.count !== null)
    eventCounts.dispatchCount = recordEvidence.count
  const dedupeDispatched = mergedDispatched(recordEvidence,
    Number.isFinite(source.dispatchCount)
      ? source.dispatchCount > 0 : null)
  const dedupeModelId = modelOf(
    { id: typeof source.modelId === "string" ? source.modelId : null },
    siteId).id
  const fingerprint = createHash("sha256").update(JSON.stringify([
    siteId, operation, step, section, modelLabel,
    AUTH_PATHS.has(field("authPath")) ? field("authPath") : null,
    typeof source.outcome === "string" ? source.outcome : null,
    code, pageFingerprint,
    ROUTES.has(field("route")) || ARENA_ROUTES.has(field("route"))
      ? field("route") : null,
    PHASES.has(field("phase")) || ARENA_PHASES.has(field("phase"))
      || INSPECTOR_PHASES.has(field("phase")) ? field("phase") : null,
    enumValue(field("fromSection"), SECTIONS),
    enumValue(field("toSection"), SECTIONS),
    typeof field("termsGate") === "boolean" ? field("termsGate") : null,
    TERMS_OUTCOMES.has(field("termsOutcome"))
      ? field("termsOutcome") : null,
    ROUTE_TEMPLATES.has(field("routeTemplate"))
      ? field("routeTemplate") : null,
    counts, eventCounts,
    flowKey,
    classifyBugCode(code).httpStatus
      ?? (Number.isInteger(field("httpStatus"))
        ? field("httpStatus") : null),
    GATES.has(field("gate")) ? field("gate") : null,
    GATE_SIGNALS.has(field("gateSignal")) ? field("gateSignal") : null,
    GATE_OUTCOMES.has(field("gateOutcome"))
      ? field("gateOutcome") : null,
    CHALLENGE_KINDS.has(field("challengeKind"))
      ? field("challengeKind") : null,
    DIAGNOSES.has(field("diagnosis")) ? field("diagnosis") : null,
    dedupeInnerStage, dedupeAuthState,
    dedupeMissingControls.length ? dedupeMissingControls : null,
    dedupeBridgeCommand, dedupeBridgeField, dedupeIdentityField,
    dedupeVersion("extensionVersion"), dedupeVersion("hostVersion"),
    dedupeVersion("clientVersion"),
    dedupeQuotaGate, dedupeGuestQuotaGate,
    dedupeDispatched, dedupeModelId,
    // C4: same diagnosis identity as dedupeDiagnosisKey --
    // provider/auth/mode/modality, guard, window/profile state,
    // severity, detail rule, arena counts split the repeat.
    (() => { const model = modelOf({ provider: source.provider ?? null,
      auth: source.auth ?? null, mode: source.modelMode ?? null,
      modality: source.modality ?? null }, siteId)
      return [model.provider, model.auth, model.mode, model.modality] })(),
    guardOf({ guard: field("guard") }, null),
    WINDOW_STATES.has(field("windowState")) ? field("windowState") : null,
    PROFILE_STATES.has(field("profileState"))
      ? field("profileState") : null,
    SEVERITIES.has(field("severity")) ? field("severity")
      : ["succeeded", "observed"].includes(source.outcome) ? "info"
      : ["cancelled", "timeout", "not-reached"].includes(source.outcome)
        ? "warning" : "error",
    DETAIL_RULES.has(field("detailRule")) ? field("detailRule") : null,
    (() => { const bag = plain(field("arenaCounts"))
        ? field("arenaCounts") : plain(field("counts"))
          ? field("counts") : null
      return bag ? ARENA_COUNT_KEYS
        .filter((key) => Number.isInteger(bag[key])
          && bag[key] >= 0 && bag[key] <= 100_000)
        .map((key) => [key, bag[key]]) : null })(),
    // Explicit unknown is a distinct diagnosis from unstamped
    // (H46-4): never merge the two into one repeat count.
    recordEvidence.uncertain && !recordEvidence.hard ? true : null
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
      ...(Number.isInteger(field("httpStatus"))
        ? { httpStatus: field("httpStatus") } : {}),
      ...(typeof field("diagnosis") === "string"
        ? { diagnosis: field("diagnosis") } : {}),
      ...(["guest", "limit"].includes(field("quotaGate"))
        ? { quotaGate: field("quotaGate") } : {}),
      ...(field("guestQuotaGate") === true
        ? { guestQuotaGate: true } : {}),
      // Auth/identity/version stamps ride the error too (H56-9),
      // so classify/detailOf name the exact cause from either bag.
      ...(typeof field("authState") === "string"
        ? { authState: field("authState") } : {}),
      ...(dedupeIdentityField
        ? { identityField: dedupeIdentityField } : {}),
      ...(typeof field("challengeKind") === "string"
        ? { challengeKind: field("challengeKind") } : {}),
      ...(typeof field("innerStage") === "string"
        ? { innerStage: field("innerStage") } : {}),
      // Every dispatch spelling rides the error stamp (H46-4,
      // H53-1, H56-8), never dropped for a zero count/substring;
      // a wrapped cause keeps its own stamps for the merge.
      ...dispatchStampsOf(detailBag),
      ...dispatchStampsOf(errorBag),
      ...dispatchStampsOf(source),
      ...(errorBag.cause && typeof errorBag.cause === "object"
        ? { cause: errorBag.cause } : {}),
      ...(plain(field("counts")) ? { counts: field("counts") } : {}),
      ...(plain(source.retry) ? { retry: source.retry } : {}),
      ...(plain(source.detail) ? { detail: source.detail } : {})
    }) : null,
    page: { fingerprint: pageFingerprint, challenge: source.challenge,
      viewport: source.viewport, counts },
    // Never invent dispatch: a fail-closed chat-dispatch stage with
    // dispatchCount 0 dispatched nothing; without a count or an
    // explicit flag the honest value is unknown (null), not true.
    // A counted dispatch wins over a stale dispatched:false (H23-3);
    // an explicit dispatched:null is unknown and wins over a zero
    // count, never filing not-dispatched (H46-4).
    ...dispatchStampsOf(source),
    retry: { ...(plain(source.retry) ? source.retry : {}),
      dispatched: dedupeDispatched },
    counts: eventCounts,
    detail: { ...dispatchStampsOf(source.detail),
      stepOutcome: source.outcome, authPath: field("authPath"),
      flowKey,
      ...(recordEvidence.uncertain && !recordEvidence.hard
        ? { dispatchUncertain: true } : {}),
      routeTemplate: field("routeTemplate"), phase: field("phase"),
      googleReached: field("googleReached"),
      windowState: field("windowState"),
      profileState: field("profileState"), severity: field("severity")
        ?? (["succeeded", "observed"].includes(source.outcome) ? "info"
          : ["cancelled", "timeout", "not-reached"].includes(source.outcome) ? "warning" : "error"),
      httpStatus: field("httpStatus"), code,
      detailRule: field("detailRule"),
      observed: field("observed"),
      missingControls: field("missingControls"),
      challengeKind: field("challengeKind"),
      breadcrumbs: field("breadcrumbs"),
      route: field("route"), phase: field("phase"),
      arenaCounts: field("arenaCounts") ?? field("counts"),
      fromSection: field("fromSection"), toSection: field("toSection"),
      termsGate: field("termsGate"), termsOutcome: field("termsOutcome"),
      diagnosis: field("diagnosis")
        ?? (step === "terms-gate" || field("termsGate") === true
          ? "terms-gate" : null),
      quotaGate: field("quotaGate"),
      guestQuotaGate: field("guestQuotaGate"),
      innerStage: field("innerStage") ?? field("errorStage"),
      authState: field("authState"),
      identityField: dedupeIdentityField,
      extensionVersion: dedupeVersion("extensionVersion"),
      hostVersion: dedupeVersion("hostVersion"),
      clientVersion: dedupeVersion("clientVersion"),
      bridgeCommand: field("bridgeCommand"),
      bridgeField: field("bridgeField") ?? field("validationField")
        ?? field("field"),
      guard: field("guard"), gate: field("gate"),
      gateSignal: field("gateSignal"), gateOutcome: field("gateOutcome"),
      dedupe: true, repeatCount: field("repeatCount"), fingerprint }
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
      // H23-8: named validation failures are a stop whatever the
      // enabled flag claims; observed/success is only for a clean
      // validation with no named failure.
      return fields?.enabled === false || failures > 0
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
    lastInnerStage: last?.innerStage ?? null,
    lastAuthState: last?.authState ?? null,
    lastQuotaGate: last?.quotaGate ?? null,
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
    if (error?.code === "ENOENT") return { events: [], droppedLines: 0,
      deepNestedLines: 0, oversized: false }
    throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE") ? error : unsafe()
  }
  const bounded = Number.isInteger(limit)
    ? Math.min(BUG_MONITOR_MAX_ENTRIES, Math.max(1, limit)) : 100
  const filtered = site ? read.events.filter((event) => event.site === site)
    : read.events
  return { events: filtered.slice(-bounded),
    droppedLines: read.droppedLines,
    deepNestedLines: read.deepNestedLines ?? 0,
    oversized: read.oversized }
}
