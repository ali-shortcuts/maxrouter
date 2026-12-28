// Extension popup data flow (owner directive 2026-12-23): the
// extension popup cannot read local files, so the native host serves
// a sanitized bug-monitor summary over native messaging. This module
// is the host side of that channel: a closed two-command request
// shape, an allowlist projection of the monitor summary/events, and
// the bridge-failure particle that names the exact command, stage
// and rejected field. No cookie, token, password, page text, prompt
// or reply content, local path or flow key has a field to ride in:
// every projected value is a closed enum, a two-number version, a
// timestamp, or a bounded count.
import {
  BUG_BRIDGE_COMMANDS, BUG_BRIDGE_FIELDS, bugMonitorEnabled,
  bugMonitorSummary, readBugEvents
} from "./bug-monitor.mjs"

export const POPUP_STATUS_SCHEMA = "maxrouter-extension-popup-v1"
export const POPUP_EXPORT_SCHEMA = "maxrouter-popup-bug-export-v1"
export const POPUP_RECENT_EVENTS = 20
export const POPUP_EXPORT_EVENTS = 100

const POPUP_TYPES = new Set(["popup-status", "popup-export"])
const POPUP_REQUEST_ID = /^popup-[A-Za-z0-9_-]{8,64}$/
const VERSION = /^(?:\d+\.\d+|unknown)$/
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/
const STAGE = /^[a-z][a-z0-9-]{0,63}$/
const TOKEN = /^[a-z][a-z0-9-]{0,63}$/
const SITES = new Set(["duckai", "g4f", "askai", "t3-chat", "gemma",
  "infinall", "arena", "deepseek", "unknown"])
const OPERATIONS = new Set(["connect", "discovery", "chat", "tool-loop",
  "arena-section", "runtime", "doctor", "test"])
const OUTCOMES = new Set(["started", "succeeded", "failed", "blocked",
  "cancelled", "uncertain"])
const BRIDGE_COMMANDS = new Set(BUG_BRIDGE_COMMANDS)
const BRIDGE_FIELDS = new Set(BUG_BRIDGE_FIELDS)
// Exact-cause closed enums, mirroring the extension content
// script / existing-browser validator. The monitor stores them
// as detail.innerStage / detail.authState / detail.quotaGate;
// projecting them here (instead of dropping them) is what lets
// the popup name why, not just which code.
const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-open-unexpanded", "picker-open-expanded", "picker-trigger-ambiguous", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-identity-stale", "arena-identity-none", "arena-identity-multiple", "arena-identity-missing", "arena-identity-incomplete", "arena-identity-attribution", "arena-identity-account", "arena-identity-section", "arena-identity-label", "arena-identity-mentions", "arena-identity-picker-scope", "arena-identity-trigger", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "deepseek-deepthink-toggle", "deepseek-search-toggle", "deepseek-deepthink-state", "deepseek-search-state", "deepseek-deepthink-settle", "deepseek-search-settle", "deepseek-answers", "deepseek-model", "deepseek-busy", "deepseek-composer-draft", "deepseek-send", "deepseek-send-click", "deepseek-dispatch-evidence", "deepseek-answer-wait", "deepseek-answer-count", "deepseek-answer-too-large", "deepseek-quota-banner", "deepseek-capacity-banner", "deepseek-verification-banner", "deepseek-login-banner", "deepseek-site-error-banner", "deepseek-send-none", "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row", "deepseek-send-named-unknown", "composer", "catalogue-validate", "send", "model-picker", "new-chat", "g4f-unsupported-connect", "g4f-unsupported-discovery", "g4f-unsupported-chat", "askai-unsupported-connect", "askai-unsupported-discovery", "askai-unsupported-chat", "t3-chat-unsupported-connect", "t3-chat-unsupported-discovery", "t3-chat-unsupported-chat", "infinall-unsupported-connect", "infinall-unsupported-discovery", "infinall-unsupported-chat", "gate-challenge", "gate-terms", "gate-quota", "gate-login", "composer-draft", "composer-attachment", "conversation-busy", "op-in-flight", "model-not-in-picker", "arena-model-not-in-picker", "arena-model-locked", "arena-mention-chip", "deepseek-mode-unknown", "deepseek-answer-shape", "answer-shape", "answer-size", "answer-empty", "turn-deadline", "send-click", "mapping-missing", "request-shape", "origin-mismatch", "queue-deadline", "queue-capacity", "tab-open", "tab-message", "op-deadline", "reply-shape", "content-script-orphaned", "unexpected-error", "conflict-active-conversation", "conflict-model-changed", "new-chat-settle", "conflict-agent-mismatch", "conflict-identity-live", "conflict-model-mismatch", "conflict-history-mismatch", "catalogue-lookup", "catalogue-identity", "conversation-closed", "profile-mismatch", "runtime-disposed", "request-messages", "request-model", "request-parameter", "request-user-turn", "request-transcript", "request-text-only", "request-options", "account-mode", "auth-mode", "quarantine-retry", "closed-saturated", "quarantine-saturated", "guest-quota-gate", "turn-pair", "generation-stall", "answer-count", "control", "model-trigger", "model-picker-open", "model-option-click", "new-chat-click", "composer-trial-click", "send-recovery-trial", "control-click", "turn-snapshot", "composer-visible", "model-trigger-state", "model-options-visible", "model-options-hidden", "model-option-read", "model-select-option", "model-trigger-label", "busy-state", "answer-history-text", "composer-readback", "deepseek-surface-read", "deepseek-control-click", "deepseek-toggle-empty-composer", "conflict-tab-live", "conflict-reservation-state", "conflict-retire-live", "conflict-entry-submitted", "conflict-completion-state", "conflict-compaction-rollover", "conflict-provider-mismatch", "conflict-model-unproven", "conflict-answer-count", "conflict-answer-history", "conflict-answer-shape", "conflict-surface-drift", "conflict-thread-unproven", "conflict-unspecified", "checkpoint-cas", "arena-section-unknown", "arena-snapshot-restore", "update-reload", "setup-lock", "setup-validate", "package-validate", "session-mode-pin", "composer-editable", "composer-identity", "fresh-chat-draft", "model-options-read", "model-picker-read", "model-select-read", "model-trigger-read", "new-chat-label", "provider-read", "send-enabled", "site-error-read", "deepseek-send-named-foreign", "arena-uncertain-turn", "reconcile-uncertain", "pinned-thread-drift", "pinned-tab-off-origin", "pinned-tab-navigating", "click-obstructed", "composer-obstructed", "click-native-action", "gate-dialog", "update-apply", "arena-mention-chip-precheck", "registry-lock-held", "registry-lock-corrupt", "registry-lock-untrusted", "registry-lock-create", "tab-incognito-window", "account-default-selection", "account-removed", "acl-probe-resolve-system-binary", "archive-validate", "arena-picker-row-state", "arena-picker-setsize", "arena-preflight-section", "arena-profile-binding", "bound-revalidate", "bridge-auth", "bundle-out-existing-file-check", "bundle-out-target-check", "bundle-parent-recheck", "bundle-snapshot-verify", "cached-retry", "checkpoint-capacity-prune", "checkpoint-completed-exact-retry", "checkpoint-selection", "checkpoint-validate-answer-tail", "compaction-plan-recent-tail", "compaction-record-validate", "config-migration", "config-migration-accounts-conflict", "config-migration-parse", "config-migration-shape", "diagnostics-site-check", "lifecycle-observation", "marker-read", "marker-unlink", "model-identity-evidence", "model-test-auth-verify", "model-test-claim-persist", "model-test-claim-store", "model-test-claim-validate", "model-test-probe-session", "ownership-proof-contents", "pattern-budget", "pattern-safety", "profile-root-migration", "route-parse", "tool-gate-existing-browser", "uninstall-home-unfoldable", "uninstall-pin-shallow", "uninstall-pin-unfoldable", "uninstall-preflight-alias", "uninstall-preflight-shallow-alias", "deepseek-send-stop", "deepseek-send-voice", "guest-quota", "quota-limit", "login-wall", "password-form", "sign-in-control", "sign-in-page", "tool-choice-validation", "result-validation-tool-choice-invalid", "result-validation-tool-choice-none", "result-validation-tool-choice-forced-name", "result-validation-tool-choice-required"]);
const AUTH_STATES = new Set(["guest-quota", "quota-limit",  "login-wall", "password-form", "sign-in-control", "sign-in-page",
  "session-expired", "verification-required", "off-origin-redirect"])
const QUOTA_GATES = new Set(["guest", "limit"])
const plain = (value) => value !== null && typeof value === "object"
  && !Array.isArray(value)
const versionOf = (value) =>
  typeof value === "string" && VERSION.test(value) ? value : "unknown"
const timestampOf = (value) => typeof value === "string"
  && !Number.isNaN(Date.parse(value))
  ? new Date(value).toISOString() : null
// Invalid counts stay null (unknown), never an invented 0.
const countOf = (value) => Number.isInteger(value) && value >= 0
  && value <= 1_000_000 ? value : null
const tokenOf = (value, allowed) =>
  typeof value === "string" && allowed.has(value) ? value : null

/** Closed popup request: exactly {type, requestId}, nothing else. */
export function validatePopupRequest(value) {
  if (!plain(value) || !POPUP_TYPES.has(value.type)
    || typeof value.requestId !== "string"
    || !POPUP_REQUEST_ID.test(value.requestId)
    || Object.keys(value).length !== 2)
    throw new Error("EXISTING_BROWSER_POPUP_REQUEST_INVALID")
  return Object.freeze({ type: value.type, requestId: value.requestId })
}
/**
 * Precise rejection for an invalid popup request, so the native
 * host can always answer instead of leaving the popup waiter to
 * time out: the requestId is echoed only in its valid shape (an
 * arbitrary string is never reflected), the rejected field is
 * named from the closed bridge-field set, and the command type
 * falls back to popup-status only for the monitor particle.
 */
export function popupRequestRejection(value) {
  const requestId = typeof value?.requestId === "string"
    && POPUP_REQUEST_ID.test(value.requestId) ? value.requestId
    : "invalid"
  const field = !plain(value) || !POPUP_TYPES.has(value.type) ? "type"
    : requestId === "invalid" ? "requestId" : "unknown-field"
  return Object.freeze({
    requestId, field,
    commandType: POPUP_TYPES.has(value?.type) ? value.type
      : "popup-status",
    error: "EXISTING_BROWSER_POPUP_REQUEST_INVALID"
  })
}

function tallyOf(value, allowedKeys = null) {
  const tally = {}
  if (!plain(value)) return tally
  for (const [key, count] of Object.entries(value).slice(0, 32)) {
    if (allowedKeys ? !allowedKeys.has(key)
      : !CODE.test(key) && !TOKEN.test(key)) continue
    tally[key] = countOf(count)
  }
  return tally
}

// One monitor event, projected field by field. Model identity,
// page counts, flow keys and every other stored field stay local.
function eventOf(event) {
  if (!plain(event)) return null
  const detail = plain(event.detail) ? event.detail : {}
  // No invented defaults: a missing/invalid site, operation,
  // stage or outcome stays null. Defaulting outcome to "failed"
  // previously manufactured a last error out of an event that
  // never recorded one.
  return {
    timestamp: timestampOf(event.timestamp),
    site: tokenOf(event.site, SITES),
    operation: tokenOf(event.operation, OPERATIONS),
    stage: typeof event.stage === "string" && STAGE.test(event.stage)
      ? event.stage : null,
    outcome: tokenOf(event.outcome, OUTCOMES),
    durationMs: Number.isInteger(event.durationMs)
      && event.durationMs >= 0 && event.durationMs <= 604_800_000
      ? event.durationMs : null,
    errorCode: typeof event.error?.code === "string"
      && CODE.test(event.error.code) ? event.error.code : null,
    errorClass: typeof event.error?.class === "string"
      && TOKEN.test(event.error.class) ? event.error.class : null,
    bridgeCommand: tokenOf(detail.bridgeCommand, BRIDGE_COMMANDS),
    bridgeField: tokenOf(detail.bridgeField, BRIDGE_FIELDS)
      ?? tokenOf(event.error?.validationField, BRIDGE_FIELDS),
    errorStage: tokenOf(detail.innerStage, ERROR_STAGES)
      ?? tokenOf(detail.errorStage, ERROR_STAGES),
    authState: tokenOf(detail.authState, AUTH_STATES),
    quotaGate: tokenOf(detail.quotaGate, QUOTA_GATES),
    extensionVersion: versionOf(detail.extensionVersion),
    hostVersion: versionOf(detail.hostVersion),
    clientVersion: versionOf(detail.clientVersion),
    cause: typeof detail.cause === "string" && TOKEN.test(detail.cause)
      ? detail.cause : null,
    nextAction: typeof detail.nextAction === "string"
      && TOKEN.test(detail.nextAction) ? detail.nextAction : null,
    rootCause: typeof detail.rootCause === "string"
      && TOKEN.test(detail.rootCause) ? detail.rootCause : null,
    gate: typeof detail.gate === "string" && TOKEN.test(detail.gate)
      ? detail.gate : null,
    gateSignal: typeof detail.gateSignal === "string"
      && TOKEN.test(detail.gateSignal) ? detail.gateSignal : null,
    challengeKind: typeof detail.challengeKind === "string"
      && TOKEN.test(detail.challengeKind) ? detail.challengeKind : null,
    httpStatus: Number.isInteger(detail.httpStatus)
      && detail.httpStatus >= 100 && detail.httpStatus <= 599
      ? detail.httpStatus : null,
    missingControls: (Array.isArray(detail.missingControls)
      ? detail.missingControls : [])
      .filter((entry) => typeof entry === "string"
        && /^[A-Za-z][A-Za-z0-9 ]{0,31}$/.test(entry)).slice(0, 14),
    evidence: plain(detail.evidence) ? {
      present: (Array.isArray(detail.evidence.present)
        ? detail.evidence.present : [])
        .filter((f) => typeof f === "string" && TOKEN.test(f)).slice(0, 16),
      missing: (Array.isArray(detail.evidence.missing)
        ? detail.evidence.missing : [])
        .filter((f) => typeof f === "string" && TOKEN.test(f)).slice(0, 16),
      complete: detail.evidence.complete === true,
      completeWith: typeof detail.evidence.completeWith === "string"
        && TOKEN.test(detail.evidence.completeWith)
        ? detail.evidence.completeWith : null
    } : null,
    repeatCount: Number.isInteger(detail.repeatCount)
      && detail.repeatCount >= 1 && detail.repeatCount <= 100_000
      ? detail.repeatCount : null,
    dispatched: typeof event.retry?.dispatched === "boolean"
      ? event.retry.dispatched : null,
    globalSeq: Number.isInteger(detail.globalSeq)
      && detail.globalSeq >= 0 && detail.globalSeq <= 1_000_000_000
      ? detail.globalSeq : null
  }
}

function monitorOf(summary, events, recentLimit) {
  const source = plain(summary) ? summary : {}
  const totals = plain(source.totals) ? source.totals : {}
  const projected = (Array.isArray(events) ? events : [])
    .map(eventOf).filter(Boolean)
  const failures = projected.filter((event) =>
    ["failed", "blocked", "uncertain"].includes(event.outcome))
  // The summary's own latest failures are authoritative for the
  // last error: the events window handed here is bounded (the
  // last 300 read for status, 100 for export), so a failure
  // older than that window must not vanish from the popup while
  // the totals still count it.
  const summaryFailures = (Array.isArray(source.latestFailures)
    ? source.latestFailures : []).map(eventOf).filter((event) =>
      event && ["failed", "blocked", "uncertain"]
        .includes(event.outcome))
  return {
    totals: {
      events: countOf(totals.events),
      failures: countOf(totals.failures),
      successes: countOf(totals.successes)
    },
    lastAt: timestampOf(source.lastAt),
    bySite: tallyOf(source.bySite, SITES),
    byOutcome: tallyOf(source.byOutcome, OUTCOMES),
    byErrorCode: tallyOf(source.byErrorCode),
    // Newest of the two snapshots wins (they are read separately).
    lastError: [summaryFailures.at(-1), failures.at(-1)]
      .filter(Boolean)
      .sort((x, y) => String(x.timestamp || "")
        .localeCompare(String(y.timestamp || ""))).at(-1) ?? null,
    recent: projected.slice(-recentLimit)
  }
}

/**
 * Popup status payload served by the native host. `clientVersion`
 * is "unknown" until a MaxRouter client has connected to this host
 * process and reported one; the host never guesses it from its own
 * package version (the two copies can differ, which is exactly the
 * skew the popup exists to show).
 */
export function projectPopupStatus({
  summary, events, hostVersion, clientVersion, clientSeenAt,
  recordingEnabled
} = {}) {
  return {
    schema: POPUP_STATUS_SCHEMA,
    hostVersion: versionOf(hostVersion),
    clientVersion: versionOf(clientVersion),
    clientSeenAt: timestampOf(clientSeenAt),
    recordingEnabled: typeof recordingEnabled === "boolean"
      ? recordingEnabled : null,
    monitor: monitorOf(summary, events, POPUP_RECENT_EVENTS)
  }
}

/** Bounded sanitized export the popup copies/downloads in one click. */
export function projectPopupExport({
  summary, events, hostVersion, clientVersion, extensionVersion,
  generatedAt
} = {}) {
  const monitor = monitorOf(summary, events, POPUP_EXPORT_EVENTS)
  return {
    schema: POPUP_EXPORT_SCHEMA,
    generatedAt: timestampOf(generatedAt) ?? new Date().toISOString(),
    versions: {
      extension: versionOf(extensionVersion),
      host: versionOf(hostVersion),
      client: versionOf(clientVersion)
    },
    monitor: {
      totals: monitor.totals,
      lastAt: monitor.lastAt,
      bySite: monitor.bySite,
      byOutcome: monitor.byOutcome,
      byErrorCode: monitor.byErrorCode,
      lastError: monitor.lastError
    },
    events: monitor.recent,
    privacy: "Allowlist only: no prompt/reply content, cookies, "
      + "tokens, passwords, page text, profile/conversation IDs, "
      + "URLs or local paths. Nothing was uploaded."
  }
}

export async function collectPopupStatus({
  root, hostVersion, clientVersion, clientSeenAt
} = {}) {
  const [summary, read] = await Promise.all([
    bugMonitorSummary(root ? { root } : {}),
    readBugEvents({ ...(root ? { root } : {}), limit: 300 })
  ])
  return projectPopupStatus({
    summary, events: read.events, hostVersion, clientVersion,
    clientSeenAt, recordingEnabled: bugMonitorEnabled() })
}

export async function collectPopupExport({
  root, hostVersion, clientVersion, extensionVersion
} = {}) {
  const [summary, read] = await Promise.all([
    bugMonitorSummary(root ? { root } : {}),
    readBugEvents({ ...(root ? { root } : {}), limit: 300 })
  ])
  return projectPopupExport({
    summary, events: read.events, hostVersion, clientVersion,
    extensionVersion, generatedAt: new Date().toISOString() })
}

// Fields a bridge reply may legitimately carry today. A reply
// carrying anything else is refused by the response validator; this
// names that exact field for the popup/monitor without echoing an
// arbitrary key name (unknown keys record only "unknown-field").
const REPLY_FIELDS = new Set([
  "requestId", "ok", "siteId", "tabId", "windowId", "origin", "state",
  "created", "error", "session", "guidance", "models", "text",
  "dispatched", "extensionId", "extensionVersion", "hostVersion",
  "contentExtensionVersion", "errorStage", "authState", "quotaGate",
  "field", "queueDepth", "queueCap", "retainedDepth",
  "retainedCap", "retainedChars", "retainedCharsCap"])

/**
 * Exact rejected field of a bridge reply, or null when no single
 * field can be named honestly. Annotation fields a client adds
 * after validation (clientVersion, contentVersionSkew, ...) are
 * named exactly: that is the owner-visible RESPONSE_INVALID shape.
 */
export function bridgeResponseField(message, commandType) {
  if (!plain(message)) return null
  for (const key of Object.keys(message)) {
    if (!REPLY_FIELDS.has(key))
      return BRIDGE_FIELDS.has(key) ? key : "unknown-field"
  }
  if (typeof message.requestId !== "string" || !message.requestId)
    return "requestId"
  if (typeof message.ok !== "boolean") return "ok"
  if (message.ok && message.error !== undefined) return "error"
  if (!message.ok && message.error === undefined) return "error"
  if (message.error !== undefined
    && (typeof message.error !== "string" || !CODE.test(message.error)))
    return "error"
  // Coherence failures name their exact field too (cycle 30):
  // empty catalogue, stateless tab success, non-ready ping,
  // chat/discovery failure with no dispatch stamp, and success
  // payload riding on a failure.
  if (!message.ok) {
    for (const key of ["models", "text", "tabId", "windowId",
      "origin", "state", "created", "session", "guidance"])
      if (message[key] !== undefined) return key
  }
  if (commandType === "discover-models") {
    if (message.ok && (!Array.isArray(message.models)
      || message.models.length === 0)) return "models"
    if (!message.ok && message.dispatched !== false)
      return "dispatched"
    if (message.dispatched === true || message.dispatched === null)
      return "dispatched"
  }
  if (commandType === "chat-turn") {
    if (message.ok && (typeof message.text !== "string"
      || !message.text.trim())) return "text"
    if (message.ok && message.dispatched !== true)
      return "dispatched"
    if (!message.ok && message.dispatched === undefined)
      return "dispatched"
  }
  if ((commandType === "open-site" || commandType === "site-state")
    && message.ok) {
    if (message.siteId === undefined) return "siteId"
    if (message.state === undefined) return "state"
  }
  if (commandType === "ping" && message.ok
    && message.state !== "ready") return "state"
  return null
}

const OPERATION_OF_COMMAND = {
  ping: "connect", "open-site": "connect", "site-state": "connect",
  "discover-models": "discovery", "chat-turn": "chat",
  "popup-status": "runtime", "popup-export": "runtime"
}

/**
 * Bridge-failure particle for the one monitor timeline. The runtime
 * and CLI already record connect/discovery/chat outcomes; the
 * native host records only the bridge-level failures they cannot
 * name exactly (reply refused by validation, IPC timeout,
 * unauthorized or malformed command), with the exact stage
 * (`bridge-<command>`) and rejected field. Closed shapes only.
 */
export function bridgeBugParticle({
  commandType, siteId, code, field, durationMs, dispatched,
  extensionVersion, hostVersion, clientVersion, innerStage,
  authState, quotaGate
} = {}) {
  const command = BRIDGE_COMMANDS.has(commandType)
    ? commandType : "ping"
  return {
    site: SITES.has(siteId) ? siteId : "unknown",
    operation: OPERATION_OF_COMMAND[command],
    stage: `bridge-${command}`,
    outcome: "failed",
    durationMs: Number.isFinite(durationMs)
      ? Math.max(0, Math.round(durationMs)) : 0,
    error: new Error(typeof code === "string" && CODE.test(code)
      ? code : "EXISTING_BROWSER_FAILED"),
    retry: { dispatched: typeof dispatched === "boolean"
      ? dispatched : null },
    detail: {
      gate: "existing-browser",
      bridgeCommand: command,
      ...(BRIDGE_FIELDS.has(field) ? { bridgeField: field } : {}),
      ...(ERROR_STAGES.has(innerStage) ? { innerStage } : {}),
      ...(AUTH_STATES.has(authState) ? { authState } : {}),
      ...(QUOTA_GATES.has(quotaGate) ? { quotaGate } : {}),
      extensionVersion: versionOf(extensionVersion),
      hostVersion: versionOf(hostVersion),
      clientVersion: versionOf(clientVersion)
    }
  }
}
