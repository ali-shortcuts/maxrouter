import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, posix, win32 } from "node:path"
import { fileURLToPath } from "node:url"
import { existingBrowserNotSetUpGuidance } from "./existing-browser-guidance.mjs"
import { chmod, lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import {
  createHash, createHmac, randomBytes, randomUUID, timingSafeEqual
} from "node:crypto"
import { createModelIdentity, legacyModelId } from "./model-identity.mjs"
import { validateOptions } from "./options.mjs"
import { failClosedSiteDetail, failClosedSiteError } from "./sites.mjs"
import { messageKeys, invalidConversationError } from "./conversations.mjs"
import { absoluteEnvPath, isHardlinked, maxrouterHome, renameAtomic } from "./local-text.mjs"
import { buildInfo } from "../core/version.mjs"
import { bugMonitorEnabled, currentBugFlowKey, newBugFlowKey, recordBugEvent, recordBugOperation, validBugFlowKey } from "./bug-monitor.mjs"

// Existing-browser mode is deliberately narrow: the extension may only
// open/focus/report one tab for these eight reviewed sites in the user's
// already-open Chrome/Edge, and (for the four chat-wired sites below)
// discover selectable models and dispatch one chat turn in that tab.
// It has no cookie, debugger, scripting or web-request permission,
// never extracts a session, and never clicks a human-verification
// control. The already signed-in tab session is used in place by the
// browser, so cookie paste/import is unnecessary and no cookie is
// extracted. Commands and responses are closed shapes: no arbitrary
// URL, page title, cookie or storage value can cross the bridge; the
// only page-derived text allowed back is the bounded model labels and
// the bounded answer text of a turn the host explicitly dispatched.
export const EXISTING_BROWSER_SITES = Object.freeze({
  duckai: Object.freeze({ label: "Duck.ai", origin: "https://duck.ai", url: "https://duck.ai/" }),
  g4f: Object.freeze({ label: "G4F Chat", origin: "https://g4f.dev", url: "https://g4f.dev/chat/" }),
  askai: Object.freeze({ label: "AskAI.free", origin: "https://askai.free", url: "https://askai.free/" }),
  "t3-chat": Object.freeze({ label: "T3 Chat", origin: "https://t3.chat", url: "https://t3.chat/" }),
  gemma: Object.freeze({ label: "Gemma AI", origin: "https://gemmaai.online", url: "https://gemmaai.online/chat" }),
  infinall: Object.freeze({ label: "Infinall", origin: "https://app.infinall.ai", url: "https://app.infinall.ai/" }),
  arena: Object.freeze({ label: "Arena", origin: "https://arena.ai", url: "https://arena.ai/" }),
  deepseek: Object.freeze({ label: "DeepSeek Chat", origin: "https://chat.deepseek.com", url: "https://chat.deepseek.com/" })
})
// Chat/model wiring exists only for these four sites initially. The
// other four keep open/state tab placement, but existing-browser
// connect/models/chat fail closed precisely instead of guessing a
// driver. Order matches the reviewed rollout list.
export const EXISTING_BROWSER_CHAT_SITES = Object.freeze(
  ["duckai", "gemma", "arena", "deepseek"])
export const EXISTING_BROWSER_HOST = "com.maxrouter.browser"
// Stable extension identity: extension/manifest.json carries a
// pinned "key" (base64 DER public key; the private half is not in
// the repo and is not needed for Load-unpacked). Chrome/Edge derive
// the unpacked extension ID from that key, not from the folder path,
// so moving or re-extracting the extension folder keeps the same ID
// and the native-host allowed_origins entry stays valid. Setup
// verifies any user-supplied ID against this pinned value and fails
// precisely on mismatch instead of installing a dead bridge.
export const EXISTING_BROWSER_EXTENSION_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA8zMviUbqclEO3eB1kkQ/gQPmoQoDkWRvpJeIFgAzAIe4L/kYwmp/DdCJ9TmOu+hgc8PwpOzyX4bX+clsWftee86v5p4uyBNAPr7DqK+QlIzlwOnUTdE9TtQ424F3QrtVwUftx/9TMrt1AdssAKk+iTP14TpEYchI+n4WaGV6F6yml8TJ+zw1jouhIKdOwQDmAfmwMmQg3pBhH0erW7pQ0wbJS+LafOqktaUX64H0UuCjpUq0uT0nuyGwLeEX0hyT/Rpul9xi6zCfAjDs7kndchK9J3mevqGWn03+fZIXH55IHE9BNlwI29Yh1UYiSd52KLqC0fL+zz2VUafL1UnjtwIDAQAB"
// Chrome extension ID from a manifest key: SHA-256 of the DER public
// key, first 16 bytes, each nibble mapped 0-15 -> a-p.
export function existingBrowserExtensionIdFromKey(key) {
  if (typeof key !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(key))
    throw new Error("EXISTING_BROWSER_EXTENSION_ID_INVALID")
  const digest = createHash("sha256")
    .update(Buffer.from(key, "base64")).digest()
  let id = ""
  for (const byte of digest.subarray(0, 16))
    id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))
  return id
}
export const EXISTING_BROWSER_EXTENSION_ID =
  existingBrowserExtensionIdFromKey(EXISTING_BROWSER_EXTENSION_KEY)
// Two-number display versions only (owner rule); "unknown" is the
// honest value for a peer too old to report one.
const DISPLAY_VERSION = /^(?:\d+\.\d+|unknown)$/
export const validExistingBrowserVersion = (value) =>
  typeof value === "string" && DISPLAY_VERSION.test(value)
// Version handshake verdict for a ping reply: skew is true when any
// reporting peer (extension, native host) differs from this client,
// or fails to report a version at all (an old copy). Identity is
// part of the verdict: a reported extension ID that is not the
// pinned identity (or no ID at all, an old copy) is an identity
// mismatch and therefore skew, never a clean result — a stale or
// wrong extension copy reporting matching versions must not pass.
// Two package copies (Magpie's plugin and the folder the native
// host points into) therefore surface as a named state, never a
// generic failure. The pinned key is identity stability, not
// authentication: the setup token/HMAC remains the command
// authentication boundary.
export function existingBrowserVersionSkew({
  clientVersion, extensionId, extensionVersion, hostVersion
} = {}) {
  const client = validExistingBrowserVersion(clientVersion)
    ? clientVersion : "unknown"
  const extension = validExistingBrowserVersion(extensionVersion)
    ? extensionVersion : "unknown"
  const host = validExistingBrowserVersion(hostVersion)
    ? hostVersion : "unknown"
  const identityMismatch = extensionId !== EXISTING_BROWSER_EXTENSION_ID
  return Object.freeze({
    clientVersion: client, extensionVersion: extension,
    hostVersion: host,
    expectedExtensionId: EXISTING_BROWSER_EXTENSION_ID,
    identityMismatch,
    versionSkew: identityMismatch || client === "unknown"
      || extension !== client || host !== client
  })
}
// One-time setup guidance shown whenever the bridge is unreachable:
// the default path must fail precisely here instead of silently
// launching a second Chrome window/profile. Chrome/Edge cannot
// silently install an extension, so Load unpacked is manual once.
// The plugin knows where it is installed even when Magpie does not
// show a path: derive the exact extension folder + helper script
// from this file's location so first-run guidance names real paths
// on the owner's machine instead of "the MaxRouter extension folder".
const PACKAGE_ROOT = dirname(dirname(dirname(
  fileURLToPath(import.meta.url))))
export const EXISTING_BROWSER_SETUP_GUIDANCE =
  existingBrowserNotSetUpGuidance({
    extensionFolder: join(PACKAGE_ROOT, "extension"),
    helperScript: join(PACKAGE_ROOT, "scripts", "setup-windows.ps1")
  })
// Host credential profile sentinel: there is no isolated profile in
// this mode, so the credential access field carries this fixed UUID
// (a valid profile-id shape for hosts) and the refresh marker names
// the mode (`browser:<site>:existing-browser`), so an isolated-mode
// credential never serves existing-browser mode and vice versa.
// Catalogue freshness bound, mirroring the isolated runtime's
// CATALOGUE_TTL_MS: a discovered catalogue older than this is
// rediscovered on the next models() call instead of serving stale
// models forever until restart (M14).
export const EXISTING_BROWSER_CATALOGUE_TTL_MS = 10 * 60_000
export const EXISTING_BROWSER_PROFILE_ID =
  "00000000-0000-4000-8000-000000000001"
export const EXISTING_BROWSER_LIMITS = Object.freeze({
  modelLabelChars: 200,
  modelValueChars: 200,
  models: 500,
  promptChars: 120_000,
  textChars: 200_000,
  timeoutMsMin: 1_000,
  timeoutMsMax: 600_000,
  // One IPC line must fit a maximal prompt or reply AFTER JSON
  // escaping: a control character escapes to 6 chars, so a legal
  // 200k-char control-heavy answer is a 1.2M-char line and a legal
  // 120k prompt 720k. 512k killed both mid-bridge and misreported
  // them; 2M fits the worst legal line with overhead to spare.
  ipcChars: 2 * 1024 * 1024,
  // Extension -> native-host frames carry the answer; Chrome allows
  // 64MiB in that direction, so the decoder bound fits the worst
  // legal escaped answer (1.2MB) instead of killing the host at
  // 1MB. Host -> extension stays at Chrome's 1MB cap in
  // encodeNativeMessage (worst legal prompt frame is ~720KB).
  nativeReplyBytes: 4 * 1024 * 1024
})
const COMMANDS = new Set(
  ["ping", "open-site", "site-state", "discover-models", "chat-turn"])
const CHAT_COMMANDS = new Set(["discover-models", "chat-turn"])
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/
const ERROR_CODE = /^[A-Z][A-Z0-9_]{2,63}$/
const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const CONVERSATION_KEY = /^[A-Za-z0-9._:-]{1,256}$/

// Own-property membership only: "constructor"/"__proto__" resolve
// through Object.prototype and an array siteId coerces to its string
// form in a bracket lookup, so neither may pass as a reviewed site.
export const isExistingBrowserSiteId = (value) =>
  typeof value === "string" && Object.hasOwn(EXISTING_BROWSER_SITES, value)
const invalidCommand = () => new Error("EXISTING_BROWSER_COMMAND_INVALID")
// Field-naming diagnostic (no values): owner evidence must say
// WHICH field failed validation, never page content or secrets.
const invalidResponse = (field = null) => Object.assign(new Error(
  "EXISTING_BROWSER_RESPONSE_INVALID"
  + (field && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(field)
    ? `: field ${field} failed validation; nothing was trusted` : "")),
  field && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(field)
    ? { validationField: field } : {})
function exactKeys(value, allowed, required) {
  const keys = Object.keys(value)
  return keys.every((key) => allowed.includes(key))
    && required.every((key) => Object.hasOwn(value, key))
}
function validTimeoutMs(value) {
  return Number.isInteger(value)
    && value >= EXISTING_BROWSER_LIMITS.timeoutMsMin
    && value <= EXISTING_BROWSER_LIMITS.timeoutMsMax
}
// One selectable model as the extension reports / the host selects
// it: exactly {label, value}, both bounded non-empty strings with no
// control/bidi-override characters. No URL, title or cookie field
// can ride along.
export function validateExistingBrowserModel(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || !exactKeys(value, ["label", "value"], ["label", "value"])
    || typeof value.label !== "string" || typeof value.value !== "string"
    || !value.label.trim() || !value.value.trim()
    || value.label.length > EXISTING_BROWSER_LIMITS.modelLabelChars
    || value.value.length > EXISTING_BROWSER_LIMITS.modelValueChars
    || CONTROL.test(value.label) || CONTROL.test(value.value))
    throw invalidCommand()
  return Object.freeze({ label: value.label, value: value.value })
}

export function validateExistingBrowserCommand(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidCommand()
  if (!COMMANDS.has(value.type) || !REQUEST_ID.test(value.requestId || "")) throw invalidCommand()
  if (value.type === "ping") {
    if (!exactKeys(value, ["type", "requestId"], ["type", "requestId"])) throw invalidCommand()
    return Object.freeze({ type: "ping", requestId: value.requestId })
  }
  if (!isExistingBrowserSiteId(value.siteId))
    throw new Error("EXISTING_BROWSER_SITE_INVALID")
  if (CHAT_COMMANDS.has(value.type)
    && !EXISTING_BROWSER_CHAT_SITES.includes(value.siteId))
    throw failClosedSiteError(value.siteId,
      value.type === "chat-turn" ? "chat" : "discovery")
  if (value.timeoutMs !== undefined && !validTimeoutMs(value.timeoutMs))
    throw invalidCommand()
  const timeout = value.timeoutMs === undefined
    ? {} : { timeoutMs: value.timeoutMs }
  if (value.type === "open-site") {
    // The background worker implements a bounded queued-open
    // deadline from timeoutMs (default 12s); the host contract
    // accepts and forwards the same bounded value instead of
    // rejecting a field the extension already honors. The IPC
    // wait derives from it (existingBrowserIpcTimeoutMs), so a
    // named deadline is honored end to end, never clamped.
    // site-state is a read-only poll with no queue/deadline in
    // the worker, so timeoutMs stays refused there rather than
    // becoming a second dead contract.
    if (!exactKeys(value, ["type", "requestId", "siteId", "timeoutMs"],
      ["type", "requestId", "siteId"])) throw invalidCommand()
    return Object.freeze({ type: value.type, requestId: value.requestId,
      siteId: value.siteId, ...timeout })
  }
  if (value.type === "site-state") {
    if (!exactKeys(value, ["type", "requestId", "siteId"], ["type", "requestId", "siteId"]))
      throw invalidCommand()
    return Object.freeze({ type: value.type, requestId: value.requestId, siteId: value.siteId })
  }
  if (value.type === "discover-models") {
    if (!exactKeys(value, ["type", "requestId", "siteId", "timeoutMs"],
      ["type", "requestId", "siteId"])) throw invalidCommand()
    return Object.freeze({ type: value.type, requestId: value.requestId,
      siteId: value.siteId, ...timeout })
  }
  // chat-turn: exactly one bounded prompt for one bounded model.
  // freshConversation is a closed boolean: true orders the tab onto
  // a fresh thread (reviewed New Chat control, empty-thread proof)
  // before dispatch, so a fresh host session / model-test probe
  // never mixes into or conflicts with the previous thread.
  if (!exactKeys(value, ["type", "requestId", "siteId", "model", "prompt", "timeoutMs", "freshConversation"],
    ["type", "requestId", "siteId", "model", "prompt"])) throw invalidCommand()
  if (value.freshConversation !== undefined
    && typeof value.freshConversation !== "boolean") throw invalidCommand()
  if (typeof value.prompt !== "string" || !value.prompt.trim()
    || value.prompt.length > EXISTING_BROWSER_LIMITS.promptChars
    || value.prompt.includes("\u0000")) throw invalidCommand()
  return Object.freeze({ type: value.type, requestId: value.requestId,
    siteId: value.siteId, model: validateExistingBrowserModel(value.model),
    prompt: value.prompt, ...timeout,
    ...(value.freshConversation === true
      ? { freshConversation: true } : {}) })
}

// Closed stage enum from the extension content script: which
// control broke on a layout/catalogue failure. Names only, never
// page text; anything outside the enum is a malformed reply.
// LOGIN_REQUIRED / quota sub-causes as closed-enum evidence (never
// page text): which exact gate the content script observed, so the
// bug monitor names the precise cause/next action instead of one
// flattened login code. quotaGate mirrors the isolated drivers.
export const EXISTING_BROWSER_AUTH_STATES = new Set([
  "guest-quota", "quota-limit", "login-wall", "password-form",
  "sign-in-control", "sign-in-page", "session-expired", "verification-required",
  "off-origin-redirect"])
export const EXISTING_BROWSER_QUOTA_GATES = new Set(["guest", "limit"])
export const EXISTING_BROWSER_ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-open-unexpanded", "picker-open-expanded", "picker-trigger-ambiguous", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-identity-stale", "arena-identity-none", "arena-identity-multiple", "arena-identity-missing", "arena-identity-incomplete", "arena-identity-attribution", "arena-identity-account", "arena-identity-section", "arena-identity-label", "arena-identity-mentions", "arena-identity-picker-scope", "arena-identity-trigger", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "deepseek-deepthink-toggle", "deepseek-search-toggle", "deepseek-deepthink-state", "deepseek-search-state", "deepseek-deepthink-settle", "deepseek-search-settle", "deepseek-answers", "deepseek-model", "deepseek-busy", "deepseek-composer-draft", "deepseek-send", "deepseek-send-click", "deepseek-dispatch-evidence", "deepseek-answer-wait", "deepseek-answer-count", "deepseek-answer-too-large", "deepseek-quota-banner", "deepseek-capacity-banner", "deepseek-verification-banner", "deepseek-login-banner", "deepseek-site-error-banner", "deepseek-send-none", "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row", "deepseek-send-named-unknown", "composer", "catalogue-validate", "send", "model-picker", "new-chat", "g4f-unsupported-connect", "g4f-unsupported-discovery", "g4f-unsupported-chat", "askai-unsupported-connect", "askai-unsupported-discovery", "askai-unsupported-chat", "t3-chat-unsupported-connect", "t3-chat-unsupported-discovery", "t3-chat-unsupported-chat", "infinall-unsupported-connect", "infinall-unsupported-discovery", "infinall-unsupported-chat", "gate-challenge", "gate-terms", "gate-quota", "gate-login", "composer-draft", "composer-attachment", "conversation-busy", "op-in-flight", "model-not-in-picker", "arena-model-not-in-picker", "arena-model-locked", "arena-mention-chip", "deepseek-mode-unknown", "deepseek-answer-shape", "answer-shape", "answer-size", "answer-empty", "turn-deadline", "send-click", "mapping-missing", "request-shape", "origin-mismatch", "queue-deadline", "queue-capacity", "tab-open", "tab-message", "op-deadline", "reply-shape", "content-script-orphaned", "unexpected-error", "conflict-active-conversation", "conflict-model-changed", "new-chat-settle", "conflict-agent-mismatch", "conflict-identity-live", "conflict-model-mismatch", "conflict-history-mismatch", "catalogue-lookup", "catalogue-identity", "conversation-closed", "profile-mismatch", "runtime-disposed", "request-messages", "request-model", "request-parameter", "request-user-turn", "request-transcript", "request-text-only", "request-options", "account-mode", "auth-mode", "quarantine-retry", "closed-saturated", "quarantine-saturated", "guest-quota-gate", "turn-pair", "generation-stall", "answer-count", "control", "model-trigger", "model-picker-open", "model-option-click", "new-chat-click", "composer-trial-click", "send-recovery-trial", "control-click", "turn-snapshot", "composer-visible", "model-trigger-state", "model-options-visible", "model-options-hidden", "model-option-read", "model-select-option", "model-trigger-label", "busy-state", "answer-history-text", "composer-readback", "deepseek-surface-read", "deepseek-control-click", "deepseek-toggle-empty-composer", "conflict-tab-live", "conflict-reservation-state", "conflict-retire-live", "conflict-entry-submitted", "conflict-completion-state", "conflict-compaction-rollover", "conflict-provider-mismatch", "conflict-model-unproven", "conflict-answer-count", "conflict-answer-history", "conflict-answer-shape", "conflict-surface-drift", "conflict-thread-unproven", "conflict-unspecified", "checkpoint-cas", "arena-section-unknown", "arena-snapshot-restore", "update-reload", "setup-lock", "setup-validate", "package-validate", "session-mode-pin", "composer-editable", "composer-identity", "fresh-chat-draft", "model-options-read", "model-picker-read", "model-select-read", "model-trigger-read", "new-chat-label", "provider-read", "send-enabled", "site-error-read", "deepseek-send-named-foreign", "arena-uncertain-turn", "reconcile-uncertain", "pinned-thread-drift", "pinned-tab-off-origin", "pinned-tab-navigating", "click-obstructed", "composer-obstructed", "click-native-action", "gate-dialog", "update-apply", "arena-mention-chip-precheck", "registry-lock-held", "registry-lock-corrupt", "registry-lock-untrusted", "registry-lock-create", "tab-incognito-window", "account-default-selection", "account-removed", "acl-probe-resolve-system-binary", "archive-validate", "arena-picker-row-state", "arena-picker-setsize", "arena-preflight-section", "arena-profile-binding", "bound-revalidate", "bridge-auth", "bundle-out-existing-file-check", "bundle-out-target-check", "bundle-parent-recheck", "bundle-snapshot-verify", "cached-retry", "checkpoint-capacity-prune", "checkpoint-completed-exact-retry", "checkpoint-selection", "checkpoint-validate-answer-tail", "compaction-plan-recent-tail", "compaction-record-validate", "config-migration", "config-migration-accounts-conflict", "config-migration-parse", "config-migration-shape", "diagnostics-site-check", "lifecycle-observation", "marker-read", "marker-unlink", "model-identity-evidence", "model-test-auth-verify", "model-test-claim-persist", "model-test-claim-store", "model-test-claim-validate", "model-test-probe-session", "ownership-proof-contents", "pattern-budget", "pattern-safety", "profile-root-migration", "route-parse", "tool-gate-existing-browser", "uninstall-home-unfoldable", "uninstall-pin-shallow", "uninstall-pin-unfoldable", "uninstall-preflight-alias", "uninstall-preflight-shallow-alias", "deepseek-send-stop", "deepseek-send-voice", "guest-quota", "quota-limit", "login-wall", "password-form", "sign-in-control", "sign-in-page", "tool-choice-validation", "result-validation-tool-choice-invalid", "result-validation-tool-choice-none", "result-validation-tool-choice-forced-name", "result-validation-tool-choice-required"])// Closed bridge-field vocabulary: the exact rejected field a// reply/refusal may name (mirrors BUG_BRIDGE_FIELDS / background
// BRIDGE_FIELDS). Names only, never values, so precision fields
// can cross the IPC boundary without leaking page/secret data.
export const EXISTING_BROWSER_BRIDGE_FIELDS = new Set([
  "type", "requestId", "ok", "siteId", "tabId", "windowId",
  "origin", "state", "created", "error", "session", "guidance",
  "models", "text", "dispatched", "extensionId",
  "extensionVersion", "hostVersion", "contentExtensionVersion",
  "clientVersion", "contentVersionSkew", "versionSkew",
  "identityMismatch", "expectedExtensionId", "model", "label",
  "value", "prompt", "timeoutMs", "freshConversation", "field",
  "unknown-field", "errorStage", "authState", "quotaGate",
  "queueDepth", "queueCap", "retainedDepth", "retainedCap",
  "retainedChars", "retainedCharsCap"])
export function validateExistingBrowserResponse(value, requestId, commandType = null) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.requestId !== requestId
    || typeof value.ok !== "boolean") throw invalidResponse("ok")
  const allowed = new Set(["requestId", "ok", "siteId", "tabId", "windowId", "origin", "state", "created", "error", "session", "guidance", "models", "text", "dispatched", "extensionId", "extensionVersion", "hostVersion", "contentExtensionVersion",
    // Own-sender annotations (sendExistingBrowserCommand): ping
    // verdict + tab-state content-version skew. Closed shapes
    // below; runtime revalidation must accept its own annotations
    // (owner live defect 2026-12-23: annotated Arena open-site
    // reply was rejected as malformed in Magpie Connect).
    "clientVersion", "contentVersionSkew", "expectedExtensionId",
    "identityMismatch", "versionSkew", "errorStage", "authState",
    "quotaGate", "field", "queueDepth", "queueCap",
    "retainedDepth", "retainedCap", "retainedChars",
    "retainedCharsCap"])
  const unknownKey = Object.keys(value).find((key) => !allowed.has(key))
  if (unknownKey) throw invalidResponse(unknownKey)
  if (value.siteId !== undefined && !isExistingBrowserSiteId(value.siteId)) throw invalidResponse("siteId")
  if (value.origin !== undefined && value.origin !== EXISTING_BROWSER_SITES[value.siteId]?.origin)
    throw invalidResponse("origin")
  if (value.state !== undefined && !["ready", "challenge", "login-required", "terms-required", "rate-limited", "site-error", "loading", "unknown", "not-open", "reload-required"].includes(value.state))
    throw invalidResponse("state")
  if (value.session !== undefined && value.session !== "browser-managed") throw invalidResponse("session")
  if (value.guidance !== undefined && !["none", "manual-verification", "manual-sign-in", "manual-terms", "quota-reset", "open-tab", "reload-tab"].includes(value.guidance))
    throw invalidResponse("guidance")
  if (value.error !== undefined && !ERROR_CODE.test(value.error))
    throw invalidResponse("error")
  if (value.errorStage !== undefined
    && !EXISTING_BROWSER_ERROR_STAGES.has(value.errorStage))
    throw invalidResponse("errorStage")
  if (value.ok && value.errorStage !== undefined)
    throw invalidResponse("errorStage")
  // The named rejected field is the closed bridge vocabulary
  // (mirrors BUG_BRIDGE_FIELDS / background BRIDGE_FIELDS, incl.
  // freshConversation): omitting a field the extension itself
  // names flattened its precise BROWSER_REQUEST_INVALID reply
  // into EXISTING_BROWSER_RESPONSE_INVALID here.
  if (value.field !== undefined
    && !EXISTING_BROWSER_BRIDGE_FIELDS.has(value.field))
    throw invalidResponse("field")
  if (value.ok && value.field !== undefined)
    throw invalidResponse("field")
  // Queue-capacity precision (cycle 42 H41-3): the exact live
  // depth and bound ride only on the capacity failure they
  // describe, as bounded integers -- never decoration on a
  // success or another failure, and never an invented count.
  for (const key of ["queueDepth", "queueCap", "retainedDepth",
      "retainedCap"])
    if (value[key] !== undefined
      && (!Number.isInteger(value[key]) || value[key] < 0
        || value[key] > 10_000
        || value.ok || value.error !== "BROWSER_SESSION_CAPACITY"
        || value.errorStage !== "queue-capacity"))
      throw invalidResponse(key)
  // Retained prompt chars ride the same capacity failure only
  // (cycle 52 H51-5), bounded by the worker's chars cap shape.
  for (const key of ["retainedChars", "retainedCharsCap"])
    if (value[key] !== undefined
      && (!Number.isInteger(value[key]) || value[key] < 0
        || value[key] > 10_000_000
        || value.ok || value.error !== "BROWSER_SESSION_CAPACITY"
        || value.errorStage !== "queue-capacity"))
      throw invalidResponse(key)
  if (value.authState !== undefined
    && !EXISTING_BROWSER_AUTH_STATES.has(value.authState))
    throw invalidResponse("authState")
  if (value.quotaGate !== undefined
    && !EXISTING_BROWSER_QUOTA_GATES.has(value.quotaGate))
    throw invalidResponse("quotaGate")
  // Quota evidence rides on a failed reply, or on a successful
  // state probe naming the exact gate state it observed
  // (rate-limited / guest-quota login-required); a successful
  // turn claiming a quota gate is incoherent and never trusted.
  if (value.ok && value.quotaGate !== undefined
    && !["rate-limited", "login-required"].includes(value.state))
    throw invalidResponse("quotaGate")
  // Same for the auth sub-cause: it is gate evidence observed by
  // a state probe, never decoration on a successful turn/ping.
  if (value.ok && value.authState !== undefined
    && !["rate-limited", "login-required"].includes(value.state))
    throw invalidResponse("authState")
  if (value.ok && value.error !== undefined) throw invalidResponse("error")
  if (!value.ok && value.error === undefined) throw invalidResponse("error")
  for (const key of ["tabId", "windowId"])
    if (value[key] !== undefined
      && (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > 2 ** 31))
      throw invalidResponse(key)
  if (value.extensionId !== undefined
    && !/^[a-p]{32}$/.test(value.extensionId)) throw invalidResponse("extensionId")
  for (const key of ["extensionVersion", "hostVersion",
    "contentExtensionVersion"])
    if (value[key] !== undefined
      && !validExistingBrowserVersion(value[key]))
      throw invalidResponse(key)
  if (value.clientVersion !== undefined
    && !validExistingBrowserVersion(value.clientVersion))
    throw invalidResponse("clientVersion")
  for (const key of ["contentVersionSkew", "identityMismatch", "versionSkew"])
    if (value[key] !== undefined && typeof value[key] !== "boolean")
      throw invalidResponse(key)
  if (value.expectedExtensionId !== undefined
    && !/^[a-p]{32}$/.test(value.expectedExtensionId))
    throw invalidResponse("expectedExtensionId")
  if (value.created !== undefined && typeof value.created !== "boolean")
    throw invalidResponse("created")
  // dispatched is a three-state stamp on a chat failure: true
  // (proven sent), false (proven not sent), null (unknown: the
  // reply was lost/invalid after forwarding, so neither claim is
  // honest). Unknown is never laundered into false here.
  if (value.dispatched !== undefined && value.dispatched !== null
    && typeof value.dispatched !== "boolean")
    throw invalidResponse("dispatched")
  if (value.ok && value.dispatched === null)
    throw invalidResponse("dispatched")
  if (value.text !== undefined
    && (typeof value.text !== "string"
      || value.text.length > EXISTING_BROWSER_LIMITS.textChars))
    throw invalidResponse("text")
  let models
  if (value.models !== undefined) {
    if (!Array.isArray(value.models)
      || value.models.length > EXISTING_BROWSER_LIMITS.models)
      throw invalidResponse("models")
    try { models = Object.freeze(value.models.map(validateExistingBrowserModel)) }
    catch { throw invalidResponse("models") }
  }
  // Type-coherent payloads only, fail closed (cycle 30): a
  // success must carry its own payload (non-empty where the
  // contract requires it), a failure must carry no success
  // payload, and no reply may borrow another command's fields.
  // An empty catalogue, a tab reply with no state, a ping that
  // is not ready, or a chat failure with no dispatch stamp are
  // incoherent shapes, never trusted as partial successes.
  const tabFields = ["tabId", "windowId", "origin", "state",
    "created", "session", "guidance"]
  const present = (keys) => keys.find((key) => value[key] !== undefined)
  if (!value.ok) {
    const payload = present(["models", "text", ...tabFields])
    if (payload) throw invalidResponse(payload)
  }
  // Guidance, when present, must name the exact next step for
  // the state it rides with (background tabState mapping).
  if (value.state !== undefined && value.guidance !== undefined
    && value.guidance !== {
      ready: "none", challenge: "manual-verification",
      "login-required": "manual-sign-in",
      "terms-required": "manual-terms",
      "rate-limited": "quota-reset", "site-error": "none",
      loading: "none", unknown: "none", "not-open": "open-tab",
      "reload-required": "reload-tab" }[value.state])
    throw invalidResponse("guidance")
  // Version/identity annotations ride only on ping (handshake)
  // and tab-state (content-version skew) replies; an op reply
  // carrying them is borrowing another command's shape.
  if (commandType === "discover-models" || commandType === "chat-turn") {
    const annotation = present(["extensionId", "extensionVersion",
      "hostVersion", "contentExtensionVersion", "clientVersion",
      "contentVersionSkew", "expectedExtensionId",
      "identityMismatch", "versionSkew"])
    if (annotation) throw invalidResponse(annotation)
  }
  if (commandType === "discover-models") {
    // Discovery dispatches no turn: dispatched:false is the
    // explicit "nothing sent" stamp, true/null can never be
    // discovery, and a failure without the stamp is incoherent.
    if (value.text !== undefined) throw invalidResponse("text")
    const tabField = present(tabFields)
    if (tabField) throw invalidResponse(tabField)
    if (value.dispatched === true || value.dispatched === null
      || (!value.ok && value.dispatched !== false))
      throw invalidResponse("dispatched")
    if (value.ok && (models === undefined || models.length === 0))
      throw invalidResponse("models")
  } else if (commandType === "chat-turn") {
    if (models !== undefined) throw invalidResponse("models")
    const tabField = present(tabFields)
    if (tabField) throw invalidResponse(tabField)
    if (value.ok && (typeof value.text !== "string"
      || !value.text.trim() || value.dispatched !== true))
      throw invalidResponse(value.dispatched !== true
        ? "dispatched" : "text")
    // A failed turn must stamp its dispatch truth exactly:
    // true/false when proven, null when unknown (reply lost or
    // invalid after forwarding). Absent is refused, never read
    // as not-dispatched (duplicate-resend risk).
    if (!value.ok && value.dispatched === undefined)
      throw invalidResponse("dispatched")
  } else if (commandType === "ping") {
    if (models !== undefined || value.text !== undefined
      || value.dispatched !== undefined)
      throw invalidResponse("dispatched")
    const tabField = present(["siteId", ...tabFields.filter(
      (key) => key !== "state")])
    if (tabField) throw invalidResponse(tabField)
    if (value.authState !== undefined) throw invalidResponse("authState")
    if (value.quotaGate !== undefined) throw invalidResponse("quotaGate")
    if (value.contentExtensionVersion !== undefined)
      throw invalidResponse("contentExtensionVersion")
    if (value.ok && value.state !== "ready")
      throw invalidResponse("state")
    if (!value.ok && value.state !== undefined)
      throw invalidResponse("state")
  } else if (commandType === "open-site"
    || commandType === "site-state") {
    if (models !== undefined || value.text !== undefined
      || value.dispatched !== undefined)
      throw invalidResponse("dispatched")
    if (value.extensionId !== undefined
      || value.extensionVersion !== undefined
      || value.hostVersion !== undefined)
      throw invalidResponse("hostVersion")
    if (value.expectedExtensionId !== undefined
      || value.identityMismatch !== undefined
      || value.versionSkew !== undefined)
      throw invalidResponse("versionSkew")
    if (value.ok) {
      // The tab payload itself: which site, in which exact
      // state. Session/guidance/created/tab ids stay
      // type-checked above when present (older peers and
      // injected senders may omit them), but a stateless
      // "success" proves nothing and is refused naming state.
      if (value.siteId === undefined) throw invalidResponse("siteId")
      if (value.state === undefined) throw invalidResponse("state")
      if (commandType === "open-site" && value.state === "not-open"
        && value.created === undefined)
        throw invalidResponse("created")
    }
    // Tab-state replies may carry quota/auth evidence only with
    // the exact gate state that observed it (checked above for
    // successes; a failure carries no state at all).
    if (value.quotaGate !== undefined && value.ok
      && !["rate-limited", "login-required"].includes(value.state))
      throw invalidResponse("quotaGate")
  } else if (commandType !== null && commandType !== undefined) {
    throw invalidResponse("type")
  } else {
    // No command type named (direct/legacy validation): still
    // refuse shapes incoherent under every command.
    if (value.ok && models !== undefined && models.length === 0)
      throw invalidResponse("models")
    if (value.ok && value.text !== undefined
      && (!value.text.trim() || value.dispatched !== true))
      throw invalidResponse("dispatched")
  }
  return Object.freeze({ ...value, ...(models ? { models } : {}) })
}

// Sanitized IPC error reply (native host -> client): the exact
// precision fields computed at the failure site (code, inner
// stage, rejected field, auth/quota sub-cause, dispatch stamp)
// survive the boundary instead of collapsing to a bare code.
// Closed enums only: no message text, path, prompt or secret can
// ride along. Dispatch truth is three-state for chat (null =
// unknown after forwarding, never invented false); discovery
// stamps false; tab/ping replies carry no dispatched field.
// A pre-command refusal (busy bridge, failed hello/auth envelope,
// oversized line) happens before any command type exists, so the
// caller that proves nothing was forwarded passes
// provenNotDispatched and the envelope carries dispatched:false
// explicitly (H60-1: without it the client read a proven
// not-dispatched refusal as dispatch-unknown and quarantined the
// identical retry). It is never inferred from the code alone.
// A requestId is echoed only when the command was validated;
// otherwise the refusal envelope keeps requestId "invalid" and
// the client preserves these fields into its thrown error.
export function existingBrowserIpcErrorReply({
  requestId = null, commandType = null, code = null,
  error = null, forwarded = false, provenNotDispatched = false
} = {}) {
  const safeCode = typeof code === "string" && ERROR_CODE.test(code)
    ? code : "EXISTING_BROWSER_FAILED"
  const stage = [error?.errorStage, error?.innerStage]
    .find((value) => EXISTING_BROWSER_ERROR_STAGES.has(value))
    ?? (safeCode === "EXISTING_BROWSER_RESPONSE_INVALID"
      ? "reply-shape"
      : safeCode === "EXISTING_BROWSER_TIMEOUT" ? "op-deadline"
      : safeCode === "EXISTING_BROWSER_COMMAND_INVALID"
        || safeCode === "EXISTING_BROWSER_SITE_INVALID"
        || safeCode === "EXISTING_BROWSER_UNAUTHORIZED"
        ? "request-shape"
      : safeCode === "EXISTING_BROWSER_BUSY" ? "queue-capacity"
      : safeCode === "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
        ? forwarded ? "answer-size" : "request-shape"
      : safeCode === "EXISTING_BROWSER_TAB_FAILED" ? "tab-open"
      : safeCode === "EXISTING_BROWSER_NOT_CONNECTED"
        || safeCode === "EXISTING_BROWSER_CLIENT_GONE"
        ? "runtime-disposed" : null)
  const field = [error?.field, error?.validationField]
    .find((value) => EXISTING_BROWSER_BRIDGE_FIELDS.has(value))
  const preDispatch = [
    "EXISTING_BROWSER_COMMAND_INVALID",
    "EXISTING_BROWSER_SITE_INVALID",
    "EXISTING_BROWSER_SITE_UNSUPPORTED",
    "EXISTING_BROWSER_UNAUTHORIZED"].includes(safeCode)
    || (safeCode === "EXISTING_BROWSER_MESSAGE_TOO_LARGE" && !forwarded)
  const dispatched = provenNotDispatched && !forwarded ? false
    : commandType === "discover-models" ? false
    : commandType === "chat-turn"
      ? typeof error?.dispatched === "boolean"
          || error?.dispatched === null
        ? error.dispatched
        : forwarded && !preDispatch ? null : false
      : undefined
  return Object.freeze({
    requestId: typeof requestId === "string"
      && REQUEST_ID.test(requestId) ? requestId : "invalid",
    ok: false, error: safeCode,
    ...(isExistingBrowserSiteId(error?.siteId)
      ? { siteId: error.siteId } : {}),
    ...(stage ? { errorStage: stage } : {}),
    ...(field ? { field } : {}),
    ...(EXISTING_BROWSER_AUTH_STATES.has(error?.authState)
      ? { authState: error.authState } : {}),
    ...(EXISTING_BROWSER_QUOTA_GATES.has(error?.quotaGate)
      ? { quotaGate: error.quotaGate } : {}),
    ...(dispatched !== undefined ? { dispatched } : {}) })
}

export function encodeNativeMessage(value) {
  let text
  try { text = JSON.stringify(value) } catch { text = undefined }
  if (typeof text !== "string")
    throw new Error("EXISTING_BROWSER_COMMAND_INVALID")
  const body = Buffer.from(text, "utf8")
  if (body.length > 1024 * 1024) throw new Error("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}

export class NativeMessageDecoder {
  // B31: chunks are queued, never re-concatenated per push. The old
  // Buffer.concat([buffer, chunk]) copied the whole partial frame
  // on every push, so a frame delivered in small chunks cost
  // quadratic time/memory traffic (200 KB in 1-byte chunks took
  // ~15 s). Bytes are assembled exactly once, when a whole frame
  // is present; the header is peeked across chunk boundaries.
  #chunks = []
  #head = 0
  #bytes = 0
  #frameLength = null
  #peek(count) {
    const parts = []
    let remaining = count
    for (let i = this.#head; remaining > 0; i++) {
      const chunk = this.#chunks[i]
      if (chunk.length <= remaining) {
        parts.push(chunk)
        remaining -= chunk.length
      } else {
        parts.push(chunk.subarray(0, remaining))
        remaining = 0
      }
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, count)
  }
  #consume(count) {
    this.#bytes -= count
    let remaining = count
    while (remaining > 0) {
      const chunk = this.#chunks[this.#head]
      if (chunk.length <= remaining) {
        remaining -= chunk.length
        this.#head++
      } else {
        this.#chunks[this.#head] = chunk.subarray(remaining)
        remaining = 0
      }
    }
    // Compact the consumed prefix occasionally so a long-lived
    // decoder fed many small frames does not retain chunk slots.
    if (this.#head > 1024 && this.#head * 2 >= this.#chunks.length) {
      this.#chunks.splice(0, this.#head)
      this.#head = 0
    }
    if (this.#bytes === 0) {
      this.#chunks = []
      this.#head = 0
    }
  }
  push(chunk) {
    const incoming = Buffer.from(chunk)
    if (incoming.length) {
      this.#chunks.push(incoming)
      this.#bytes += incoming.length
    }
    const messages = []
    while (this.#bytes >= 4) {
      // The header is read once per frame, not once per chunk.
      if (this.#frameLength === null) {
        const length = this.#peek(4).readUInt32LE(0)
        if (length > EXISTING_BROWSER_LIMITS.nativeReplyBytes) throw new Error("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
        if (length === 0) throw invalidResponse()
        this.#frameLength = length
      }
      const length = this.#frameLength
      if (this.#bytes < 4 + length) break
      // Fatal UTF-8 + coded parse failure: a malformed frame is a
      // precise bridge refusal, never a raw SyntaxError or a
      // replacement-character-mangled message. The frame is
      // consumed only after it parses, exactly as before: a
      // malformed frame stays queued and re-refuses on the next
      // push instead of silently resynchronizing.
      const frame = this.#peek(4 + length)
      let parsed
      try {
        parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true })
          .decode(frame.subarray(4)))
      } catch { throw invalidResponse() }
      this.#consume(4 + length)
      this.#frameLength = null
      messages.push(parsed)
    }
    return messages
  }
}

// Unix socket paths are capped by sun_path (108 bytes on Linux, 104
// on macOS, including the NUL terminator). A deep home or pinned
// data directory makes `<dataDir>/existing-browser.sock` exceed it:
// bind fails EINVAL, the native host exits silently, and every CLI
// command reports only a generic unknown state. When the natural
// path is too long, derive a short deterministic path under the
// temp directory instead: a per-dataDir hashed owner-only
// subdirectory (created/verified by listenExistingBrowserIpc, which
// refuses a foreign-owned or symlinked directory, so a squatter can
// only make this fail closed). The CLI and the browser-launched
// native host compute the same path from the same dataDir.
const UNIX_SOCKET_PATH_MAX_BYTES = 100
export function existingBrowserSocketPath(dataDir, env = process.env) {
  // A Unix socket path is POSIX-shaped by definition, even when a
  // linux platform is simulated on a Windows host: host join() there
  // would rewrite it with backslashes.
  const natural = posix.join(dataDir, "existing-browser.sock")
  if (Buffer.byteLength(natural) <= UNIX_SOCKET_PATH_MAX_BYTES)
    return natural
  const suffix = createHash("sha256").update(dataDir).digest("hex").slice(0, 16)
  const tmp = typeof env?.TMPDIR === "string" && env.TMPDIR.startsWith("/")
    ? env.TMPDIR : tmpdir()
  const shortened = posix.join(tmp, `maxrouter-${suffix}`, "existing-browser.sock")
  if (Buffer.byteLength(shortened) <= UNIX_SOCKET_PATH_MAX_BYTES)
    return shortened
  return posix.join("/tmp", `maxrouter-${suffix}`, "existing-browser.sock")
}

// One canonical home for setup, CLI, host, native host, profiles,
// bug-monitor, config and uninstall (M1): the helper itself lives in
// local-text.mjs (a leaf module, so profiles/uninstall share it
// without an import cycle) and is re-exported here under the name
// this module has always exported. Windows uses USERPROFILE (a
// stray HOME from Git Bash/MSYS must not split the token from the
// manifest), POSIX uses HOME; homedir() is only the fallback when
// the platform variable is absent.
export { maxrouterHome }
export function existingBrowserPaths({ home = null, platform = process.platform, env = process.env, token = null } = {}) {
  home ??= maxrouterHome(env, platform)
  // Same env contract as config/profile roots: the new name wins,
  // the legacy MULTIVERSE_* alias is honored, and a relative value
  // is refused (it would resolve against whichever cwd the host,
  // setup script or native host happened to start in, splitting the
  // token/socket across directories and writing the token into a
  // project checkout). The value is never echoed.
  const pinnedConfig = env.MAXROUTER_CONFIG_DIR
  const pinnedData = env.MAXROUTER_BROWSER_DIR
  // Separators follow the platform parameter, never the host OS:
  // host join() on Windows rewrote a simulated linux home
  // ("/home/ali") as "\home\ali\...", and on POSIX a simulated
  // win32 home was refused as relative. path.win32/path.posix keep
  // both simulations exact; on the matching host this is unchanged.
  const pathApi = platform === "win32" ? win32 : posix
  const base = pinnedConfig && pinnedData ? null
    : absoluteEnvPath(home, "HOME/USERPROFILE", platform)
  const configDir = pinnedConfig
    ? absoluteEnvPath(pinnedConfig, "MAXROUTER_CONFIG_DIR", platform)
    : pathApi.join(base, ".local", "share", "maxrouter", "config")
  const dataDir = pinnedData
    ? absoluteEnvPath(pinnedData, "MAXROUTER_BROWSER_DIR", platform)
    : pathApi.join(base, ".local", "share", "maxrouter", "browser")
  const paths = {
    configDir, dataDir,
    tokenFile: pathApi.join(configDir, "existing-browser.token"),
    ipcPath: platform === "win32"
      ? "\\\\.\\pipe\\maxrouter-existing-browser"
      : existingBrowserSocketPath(dataDir, env)
  }
  return Object.freeze(token
    ? { ...paths, ipcPath: existingBrowserIpcPath(paths, token) } : paths)
}

// The Windows pipe name is bound to the token by hash: a fixed name
// could be created first by another local process, which would then
// receive whatever the CLI sent it. A squatter cannot guess the
// hash-suffixed name without the token, and the name itself reveals
// nothing about the token. The Unix socket already sits in the
// owner-only data directory and keeps its fixed path.
export function existingBrowserIpcPath(paths, token) {
  if (typeof paths?.ipcPath !== "string"
    || !/^\\\\\.\\pipe\\maxrouter-existing-browser$/.test(paths.ipcPath)
    || !validExistingBrowserToken(token))
    return paths?.ipcPath
  const suffix = createHash("sha256").update(token).digest("hex").slice(0, 32)
  return `${paths.ipcPath}-${suffix}`
}

const ipcListen = (server, ipcPath) => new Promise((resolve, reject) => {
  const onError = (error) => { server.off("listening", onListening); reject(error) }
  const onListening = () => { server.off("error", onError); resolve() }
  server.once("error", onError)
  server.once("listening", onListening)
  server.listen(ipcPath)
})
// True when a live process accepts on the Unix socket. A refused or
// vanished socket is stale (its host died); anything else is unknown
// and the caller must fail closed rather than steal the path.
const ipcSocketLive = (ipcPath) => new Promise((resolve, reject) => {
  const socket = createConnection(ipcPath)
  const timer = setTimeout(() => {
    socket.destroy()
    reject(new Error("EXISTING_BROWSER_IPC_OCCUPIED"))
  }, 1_000)
  socket.once("connect", () => {
    clearTimeout(timer); socket.destroy(); resolve(true)
  })
  socket.once("error", (error) => {
    clearTimeout(timer); socket.destroy()
    if (error?.code === "ECONNREFUSED" || error?.code === "ENOENT")
      resolve(false)
    else reject(new Error("EXISTING_BROWSER_IPC_OCCUPIED"))
  })
})
/**
 * Claim the native-host IPC endpoint for `server`. Returns true when
 * this process now owns the socket/pipe, false when another live
 * native host already owns it (a second browser/profile starting its
 * own host must exit, never unlink or replace the first host's live
 * socket). A stale Unix socket left by a dead host is reclaimed.
 * The probe/reclaim/bind sequence runs under an owner-only lock file
 * so two hosts starting at once cannot both reclaim and steal from
 * each other; the lock is released only after this host is listening,
 * so the loser then probes a live socket and backs off. A non-socket
 * file at the path is never deleted. Windows named pipes have no
 * filesystem path to steal: a second bind fails and reports false.
 */
export async function listenExistingBrowserIpc(server, ipcPath) {
  if (process.platform === "win32") {
    try { await ipcListen(server, ipcPath); return true }
    catch (error) {
      if (error?.code === "EADDRINUSE") return false
      throw error
    }
  }
  // The socket must never be group/world accessible, not even in the
  // window between bind and chmod: the caller sets a private umask
  // and the socket lives in a verified owner-only directory.
  const dir = dirname(ipcPath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const dirStat = await lstat(dir).catch(() => null)
  if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()
    || (typeof process.getuid === "function"
      && dirStat.uid !== process.getuid()))
    throw new Error("EXISTING_BROWSER_IPC_UNTRUSTED")
  if ((dirStat.mode & 0o7777) !== 0o700) await chmod(dir, 0o700)
  const lockPath = `${ipcPath}.lock`
  let lock = null
  let lockIdentity = null
  const deadline = Date.now() + 5_000
  while (!lock) {
    try {
      lock = await open(lockPath, "wx", 0o600)
      const lockStat = await lock.stat().catch(() => null)
      lockIdentity = lockStat
        ? { dev: lockStat.dev, ino: lockStat.ino } : null
      await lock.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }))
        .catch(() => {})
    } catch (error) {
      if (error?.code !== "EEXIST") throw error
      const stat = await lstat(lockPath).catch(() => null)
      if (!stat) continue
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096)
        throw new Error("EXISTING_BROWSER_IPC_OCCUPIED")
      let pid = null
      try { pid = JSON.parse(await readFile(lockPath, "utf8"))?.pid }
      catch { /* unparseable: staleness by age below */ }
      let alive = false
      if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
        try { process.kill(pid, 0); alive = true }
        catch (killError) { alive = killError?.code === "EPERM" }
      }
      // PID-reuse bound: this lock is held only while binding (the
      // wait deadline above is 5s), so a lock older than 60s cannot
      // belong to a live holder even if its recorded PID was recycled
      // by an unrelated live process; reclaim it instead of reporting
      // OCCUPIED forever.
      const hardStale = Date.now() - stat.mtimeMs > 60_000
      if ((hardStale || !alive) && (Number.isInteger(pid)
        || Date.now() - stat.mtimeMs > 10_000)) {
        // Dead holder (or an ancient unparseable lock): reclaim and
        // retry the exclusive create; only one reclaimer wins it.
        // Re-stat first so a lock recreated since our read (a live
        // holder) is never the file we remove.
        const again = await lstat(lockPath).catch(() => null)
        if (again && again.dev === stat.dev && again.ino === stat.ino
          && again.mtimeMs === stat.mtimeMs)
          await rm(lockPath, { force: true }).catch(() => {})
        continue
      }
      if (Date.now() > deadline)
        throw new Error("EXISTING_BROWSER_IPC_OCCUPIED")
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  try {
    const existing = await lstat(ipcPath).catch(() => null)
    if (existing) {
      if (!existing.isSocket())
        throw new Error("EXISTING_BROWSER_IPC_OCCUPIED")
      if (await ipcSocketLive(ipcPath)) return false
      await rm(ipcPath, { force: true })
    }
    try { await ipcListen(server, ipcPath) }
    catch (error) {
      if (error?.code === "EADDRINUSE") return false
      throw error
    }
    await chmod(ipcPath, 0o600).catch(() => {})
    return true
  } finally {
    await lock.close().catch(() => {})
    // Q11: release only our own lock. If binding ran past the
    // stale bound and a successor reclaimed the lock and created
    // its own, an unconditional rm deleted the successor's lock
    // and admitted a third host into the claim race.
    const current = await lstat(lockPath).catch(() => null)
    if (current && lockIdentity
      && current.dev === lockIdentity.dev
      && current.ino === lockIdentity.ino)
      await rm(lockPath, { force: true }).catch(() => {})
  }
}

export function tokenMatches(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string" || actual.length < 32 || actual.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

// Setup mints exactly 32 random bytes as hex. Anything else in the
// token file (a planted known value, a truncated write, another
// program's file) is not a MaxRouter token and is never honored.
export const validExistingBrowserToken = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
const tokenRefusal = () => new Error(
  "EXISTING_BROWSER_UNAUTHORIZED: the existing-browser token file is "
  + "missing its private, setup-minted form; re-run maxrouter "
  + "existing-browser setup, restart Chrome/Edge, then reconnect. "
  + "No token value is shown")
/**
 * Read the IPC token under the same trust discipline as config and
 * profiles: a regular, owner-only, non-symlink, single-link file of
 * bounded size holding exactly the setup-minted shape. A symlinked,
 * group/world-readable, foreign-owned or oversized token file is
 * refused before any connection, so a planted link (to a known
 * value, or to /dev/zero) can neither authenticate a squatter nor
 * hang the reader. On Windows POSIX mode/owner bits do not describe
 * ACLs; symlink, shape and size refusal still apply there.
 */
export async function readExistingBrowserToken(tokenFile) {
  // O_NOFOLLOW does not exist on Windows, where open() would follow
  // a planted symlink/reparse point to a known token value. Refuse
  // any non-regular or symlinked entry by lstat first on every
  // platform, then bind the opened handle to that same file
  // identity so a swap between check and open is also refused.
  let entry
  try { entry = await lstat(tokenFile) } catch (error) {
    if (error?.code === "ENOENT")
      throw new Error(`EXISTING_BROWSER_NOT_SET_UP: ${EXISTING_BROWSER_SETUP_GUIDANCE}`)
    throw tokenRefusal()
  }
  if (!entry.isFile() || entry.isSymbolicLink()) throw tokenRefusal()
  let handle
  try {
    handle = await open(tokenFile,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0)
        | (fsConstants.O_NONBLOCK || 0))
  } catch (error) {
    if (error?.code === "ENOENT")
      throw new Error(`EXISTING_BROWSER_NOT_SET_UP: ${EXISTING_BROWSER_SETUP_GUIDANCE}`)
    throw tokenRefusal()
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino
      || stat.size > 256
      || isHardlinked(stat)
      || (process.platform !== "win32" && ((stat.mode & 0o077) !== 0
        || (typeof process.getuid === "function"
          && stat.uid !== process.getuid()))))
      throw tokenRefusal()
    const buffer = Buffer.alloc(257)
    let bytes = 0
    while (bytes < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer, bytes, buffer.length - bytes, bytes)
      if (!bytesRead) break
      bytes += bytesRead
    }
    if (bytes > 256) throw tokenRefusal()
    const token = buffer.toString("utf8", 0, bytes).trim()
    if (!validExistingBrowserToken(token)) throw tokenRefusal()
    return token
  } finally { await handle.close().catch(() => {}) }
}

// Native-host startup verdicts. Chrome/Edge discard a native
// host's stderr and exit code, so a host that died on an invalid
// token, lost the IPC claim to another host, or failed to listen
// used to be indistinguishable from "browser closed": every path
// was a silent exit 1 and the client could only guess. The host
// now classifies each startup failure to a precise existing code
// plus a distinct exit code (for manual runs and logs), writes a
// coded status file in the config directory (state, stage, code,
// exit code, host version, timestamp, errno name only -- never a
// path, token value or guidance text), and the client reads that
// file when the bridge is unreachable so its guidance names the
// exact last failure instead of generic setup advice. A claim
// lost to a live host is the one failure that must NOT overwrite
// the status file: the serving host's record is the truth, and
// the loser is distinguished by stderr + exit code alone.
export const NATIVE_HOST_STATUS_FILE = "native-host-status.json"
export const NATIVE_HOST_STATUS_MAX_AGE_MS = 60 * 60_000
const NATIVE_HOST_GUIDANCE = Object.freeze({
  "token:EXISTING_BROWSER_NOT_SET_UP":
    "the native host found no setup token; run maxrouter "
    + "existing-browser setup once, restart Chrome/Edge, then "
    + "try again",
  "token:EXISTING_BROWSER_UNAUTHORIZED":
    "the native host refused the setup token file (invalid or "
    + "untrusted form; no token value is shown); re-run maxrouter "
    + "existing-browser setup, restart Chrome/Edge, then try again",
  "ipc-claim:EXISTING_BROWSER_IPC_OCCUPIED":
    "another MaxRouter native host already owns the local bridge; "
    + "close the other browser/profile using it, then try again",
  "ipc-listen:EXISTING_BROWSER_IPC_OCCUPIED":
    "the local bridge endpoint is occupied by something that is "
    + "not a live MaxRouter native host; close the other "
    + "browser/profile, then try again",
  "ipc-listen:EXISTING_BROWSER_IPC_UNTRUSTED":
    "the local bridge directory is not a trusted owner-only "
    + "directory; re-run maxrouter existing-browser setup and "
    + "restart Chrome/Edge; nothing was sent",
  "ipc-listen:EXISTING_BROWSER_FAILED":
    "the native host could not listen on the local bridge "
    + "endpoint; restart Chrome/Edge, and if it repeats re-run "
    + "maxrouter existing-browser setup",
  "ipc-serve:EXISTING_BROWSER_FAILED":
    "the native host bridge failed while serving; restart "
    + "Chrome/Edge with the MaxRouter extension enabled, then "
    + "try again; nothing was resent"
})
const NATIVE_HOST_EXIT_CODES = Object.freeze({
  "token:EXISTING_BROWSER_NOT_SET_UP": 2,
  "token:EXISTING_BROWSER_UNAUTHORIZED": 3,
  "ipc-claim:EXISTING_BROWSER_IPC_OCCUPIED": 4,
  "ipc-listen:EXISTING_BROWSER_IPC_OCCUPIED": 4,
  "ipc-listen:EXISTING_BROWSER_IPC_UNTRUSTED": 5,
  "ipc-listen:EXISTING_BROWSER_FAILED": 6,
  "ipc-serve:EXISTING_BROWSER_FAILED": 6
})
export function nativeHostFailure(stage, error) {
  const raw = String(error?.message || "").split(":", 1)[0]
  let code = "EXISTING_BROWSER_FAILED"
  if (stage === "token")
    code = raw === "EXISTING_BROWSER_NOT_SET_UP" ? raw
      : "EXISTING_BROWSER_UNAUTHORIZED"
  else if (stage === "ipc-claim") code = "EXISTING_BROWSER_IPC_OCCUPIED"
  else if (stage === "ipc-listen"
    && ["EXISTING_BROWSER_IPC_OCCUPIED",
      "EXISTING_BROWSER_IPC_UNTRUSTED"].includes(raw)) code = raw
  const key = `${stage}:${code}`
  const errno = typeof error?.code === "string"
    && /^[A-Z][A-Z0-9]{1,19}$/.test(error.code) ? error.code : null
  return Object.freeze({
    stage, code,
    exitCode: NATIVE_HOST_EXIT_CODES[key] ?? 6,
    guidance: NATIVE_HOST_GUIDANCE[key]
      ?? NATIVE_HOST_GUIDANCE["ipc-serve:EXISTING_BROWSER_FAILED"],
    ...(errno && code === "EXISTING_BROWSER_FAILED" ? { errno } : {})
  })
}
// Best-effort and never throws: recording the verdict must not
// become a new startup failure. A symlinked config directory is
// refused (the record is skipped, stderr/exit code still speak);
// the rename replaces a planted symlink file itself, never its
// target. Claim-lost callers pass record:false (see above).
export async function writeNativeHostStatus(configDir, {
  state, failure = null, hostVersion = "unknown", record = true
} = {}) {
  if (!record || typeof configDir !== "string" || !configDir) return false
  try {
    const existing = await lstat(configDir).catch(() => null)
    if (existing && (!existing.isDirectory()
      || existing.isSymbolicLink())) return false
    await mkdir(configDir, { recursive: true, mode: 0o700 })
    const recordBody = {
      schema: "maxrouter-native-host-status-v1",
      state: state === "serving" ? "serving" : "failed",
      stage: failure?.stage ?? "ipc-claim",
      code: failure?.code ?? null,
      exitCode: failure?.exitCode ?? 0,
      ...(failure?.errno ? { errno: failure.errno } : {}),
      hostVersion: /^\d+\.\d+$/.test(hostVersion || "")
        ? hostVersion : "unknown",
      at: new Date().toISOString()
    }
    const temp = join(configDir,
      `.native-host-status-${randomBytes(6).toString("hex")}.tmp`)
    try {
      await writeFile(temp, `${JSON.stringify(recordBody)}\n`,
        { mode: 0o600, flag: "wx" })
      await renameAtomic(temp, join(configDir, NATIVE_HOST_STATUS_FILE))
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
    return true
  } catch { return false }
}
// Client side: a fresh, closed-shape status record only. Guidance
// is derived from this module's own map by stage+code, never read
// from the file, so a planted record cannot inject instructions;
// stale or future-dated records are ignored rather than shown as
// current truth.
export async function readNativeHostStatus(configDir, {
  now = Date.now()
} = {}) {
  try {
    const path = join(configDir, NATIVE_HOST_STATUS_FILE)
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
      return null
    const record = JSON.parse(await readFile(path, "utf8"))
    const at = Date.parse(record?.at || "")
    if (record?.schema !== "maxrouter-native-host-status-v1"
      || !Number.isFinite(at) || at > now + 5 * 60_000
      || now - at > NATIVE_HOST_STATUS_MAX_AGE_MS) return null
    if (record.state === "serving")
      return Object.freeze({ state: "serving", stage: "ipc-claim",
        code: null, exitCode: 0, at: new Date(at).toISOString(),
        guidance: "the native host last recorded itself serving "
          + "the bridge; the browser may since have closed or the "
          + "extension been disabled" })
    const key = `${record.stage}:${record.code}`
    if (record.state !== "failed" || !NATIVE_HOST_GUIDANCE[key]
      || record.exitCode !== NATIVE_HOST_EXIT_CODES[key]) return null
    return Object.freeze({ state: "failed", stage: record.stage,
      code: record.code, exitCode: record.exitCode,
      ...(typeof record.errno === "string"
        && /^[A-Z][A-Z0-9]{1,19}$/.test(record.errno)
        ? { errno: record.errno } : {}),
      at: new Date(at).toISOString(),
      guidance: NATIVE_HOST_GUIDANCE[key] })
  } catch { return null }
}

// IPC authentication never sends the token itself. The client opens
// with a fresh nonce; the native host proves token knowledge with an
// HMAC over it before the client sends anything else, so a squatter
// on the socket/pipe learns only the nonce and never receives the
// command or prompt. The command then carries its own HMAC bound to
// the same nonce, so a captured line cannot be replayed on a later
// connection.
export const validExistingBrowserNonce = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
export const existingBrowserProof = (token, nonce) =>
  createHmac("sha256", token).update(`server:${nonce}`).digest("hex")
export const existingBrowserCommandMac = (token, nonce, command) =>
  createHmac("sha256", token)
    .update(`client:${nonce}:${JSON.stringify(command)}`).digest("hex")
export function existingBrowserMacMatches(actual, expected) {
  return typeof actual === "string" && /^[0-9a-f]{64}$/.test(actual)
    && timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

// IPC wait for one command: the command's own bounded timeoutMs plus
// a fixed bridge margin, capped; commands without timeoutMs keep the
// original 15s tab-operation bound.
export function existingBrowserIpcTimeoutMs(command) {
  return validTimeoutMs(command?.timeoutMs)
    ? Math.min(command.timeoutMs + 5_000,
      EXISTING_BROWSER_LIMITS.timeoutMsMax + 5_000)
    : 15_000
}

// Host refusal envelope (requestId "invalid"): preserve the
// sanitized precision fields the native host computed (inner
// stage, rejected field, auth/quota sub-cause, three-state
// dispatch stamp) into the thrown error instead of flattening
// to a bare code. Only closed-enum values are honored; anything
// else in the envelope is ignored, never echoed (the exact next
// step for the two host-only refusals is derived locally from
// the code+stage, never taken from wire text a squatter could
// plant). Dispatch truth (H60-1): a refusal received before this
// client put the command on the wire (busy bridge, failed auth
// envelope) proves nothing was dispatched, whatever stamp the
// envelope carries or omits; after the command went on the
// wire only an explicit dispatched:false proves that, an
// explicit true/null stays dispatched/unknown, and a missing
// stamp on a chat turn stays unknown -- never invented false,
// so an uncertain turn is never re-armed for resend. A non-chat
// command dispatches no turn, so its refusal is proven
// not-dispatched exactly.
function hostRefusalError(message, {
  commandSent = false, commandType = null
} = {}) {
  const code = message.error
  if (code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE")
    return codedError(code,
      "the bridge refused the command for exceeding the "
      + "size bound before forwarding it to the "
      + "extension; nothing was dispatched. Shorten the "
      + "turn and send a new deliberate message",
      { innerStage: EXISTING_BROWSER_ERROR_STAGES
          .has(message.errorStage) ? message.errorStage
          : "request-shape",
        dispatched: false, dispatchAttempted: false,
        notDispatched: true, dispatchState: "not-dispatched",
        automaticRetry: false })
  const innerStage = EXISTING_BROWSER_ERROR_STAGES
      .has(message.errorStage) ? message.errorStage
    : code === "EXISTING_BROWSER_BUSY" ? "queue-capacity"
    : code === "EXISTING_BROWSER_UNAUTHORIZED" ? "request-shape"
    : null
  const nextStep = code === "EXISTING_BROWSER_BUSY"
      && innerStage === "queue-capacity"
    ? "wait for a current bridge operation to finish, then try "
      + "again; nothing was sent"
    : code === "EXISTING_BROWSER_UNAUTHORIZED"
      && innerStage === "request-shape"
    ? "re-run maxrouter existing-browser setup and restart "
      + "Chrome/Edge, then try again; nothing was sent"
    : null
  const dispatched = message.dispatched
  const provenNotDispatched = !commandSent
    || dispatched === false
    || (dispatched === undefined && commandType !== "chat-turn")
  const stamp = provenNotDispatched
    ? { dispatched: false, dispatchAttempted: false,
        notDispatched: true, dispatchState: "not-dispatched",
        automaticRetry: false }
    : dispatched === true
    ? { dispatched: true, dispatchAttempted: true,
        dispatchState: "dispatched", automaticRetry: false }
    : { dispatched: null, dispatchAttempted: true,
        dispatchState: "uncertain", automaticRetry: false }
  return codedError(code, null, {
    ...(innerStage ? { innerStage } : {}),
    ...(nextStep && provenNotDispatched ? { nextStep } : {}),
    ...(EXISTING_BROWSER_BRIDGE_FIELDS.has(message.field)
      ? { field: message.field,
          validationField: message.field } : {}),
    ...(EXISTING_BROWSER_AUTH_STATES.has(message.authState)
      ? { authState: message.authState } : {}),
    ...(EXISTING_BROWSER_QUOTA_GATES.has(message.quotaGate)
      ? { quotaGate: message.quotaGate } : {}),
    ...stamp })
}

export async function sendExistingBrowserCommand(command, { paths = existingBrowserPaths(), timeoutMs = undefined, signal = undefined } = {}) {
  const checked = validateExistingBrowserCommand(command)
  const waitMs = timeoutMs === undefined
    ? existingBrowserIpcTimeoutMs(checked)
    : Number.isInteger(timeoutMs) && timeoutMs >= 1_000
      && timeoutMs <= EXISTING_BROWSER_LIMITS.timeoutMsMax + 5_000
      ? timeoutMs : null
  if (waitMs === null) throw invalidCommand()
  const throwIfAborted = () => {
    if (signal?.aborted) throw signal.reason
      ?? new Error("BROWSER_OPERATION_CANCELLED")
  }
  throwIfAborted()
  const token = await readExistingBrowserToken(paths.tokenFile)
  // The abort listener below is only registered after this read, so
  // an abort that fired while the token was being read would never
  // be delivered and the command would still dispatch. Re-check
  // before any socket exists.
  throwIfAborted()
  const nonce = randomBytes(32).toString("hex")
  return await new Promise((resolve, reject) => {
    const socket = createConnection(existingBrowserIpcPath(paths, token))
    let text = ""
    let proven = false
    let receivedAny = false
    // True only once the command itself is on the wire. An
    // oversized bridge line before that point proves nothing was
    // dispatched; after it, a chat turn may already be in the
    // website tab, so the same size code must never read as
    // never-sent (cycle-10 B3).
    let commandSent = false
    // Dispatch stamp for bridge failures raised on this socket
    // (cycle 35 M34-2): a timeout, malformed reply or lost bridge
    // after a chat command went on the wire is dispatch-uncertain
    // (dispatched:null, never invented false), so no guidance may
    // claim nothing was sent or invite a blind resend. Before the
    // wire — or for a non-chat command, which dispatches no turn —
    // not-dispatched is proven and stamped exactly. The inner
    // stage names where it broke (op-deadline / reply-shape).
    const stampBridgeFailure = (error, innerStage) => {
      const chatOnWire = commandSent && checked.type === "chat-turn"
      const stamps = chatOnWire
        ? { dispatched: null, dispatchAttempted: true,
            dispatchState: "uncertain", automaticRetry: false }
        : { dispatched: false, dispatchAttempted: false,
            notDispatched: true, dispatchState: "not-dispatched",
            automaticRetry: false }
      Object.defineProperties(error, Object.fromEntries(
        Object.entries({ innerStage: error.innerStage ?? innerStage,
          ...stamps }).map(([key, value]) =>
          [key, { value, configurable: true }])))
      return error
    }
    let settled = false
    const onAbort = () => finish(signal.reason
      ?? new Error("BROWSER_OPERATION_CANCELLED"))
    signal?.addEventListener?.("abort", onAbort, { once: true })
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      socket.destroy()
      if (error) reject(error); else resolve(value)
    }
    const timer = setTimeout(() =>
      finish(stampBridgeFailure(
        new Error("EXISTING_BROWSER_TIMEOUT"), "op-deadline")), waitMs)
    socket.setEncoding("utf8")
    socket.on("connect", () => {
      // An abort racing the connect must not even send the hello.
      if (signal?.aborted)
        return finish(signal.reason
          ?? new Error("BROWSER_OPERATION_CANCELLED"))
      socket.write(
        `${JSON.stringify({ hello: "maxrouter-existing-browser", nonce })}\n`)
    })
    socket.on("data", (chunk) => {
      receivedAny = true
      text += chunk
      if (text.length > EXISTING_BROWSER_LIMITS.ipcChars)
        return finish(commandSent && checked.type === "chat-turn"
          ? codedError("EXISTING_BROWSER_MESSAGE_TOO_LARGE",
            "the bridge reply exceeded the bounded IPC line after "
            + "the chat command was sent, so the turn may already "
            + "have been dispatched in the website tab and nothing "
            + "was trusted from the reply; inspect the tab before "
            + "sending anything else and do not resend this turn",
            { innerStage: "answer-size", dispatchAttempted: true,
              automaticRetry: false })
          : codedError("EXISTING_BROWSER_MESSAGE_TOO_LARGE",
            commandSent
              ? "the bridge reply exceeded the bounded IPC line; "
                + "no chat turn was dispatched and nothing was "
                + "trusted from the reply. Reload the MaxRouter "
                + "extension, then try again"
              : "the bridge sent an oversized line before the "
                + "command was sent, so nothing was dispatched and "
                + "nothing was trusted from it. Reload the "
                + "MaxRouter extension, then try again",
            { innerStage: commandSent ? "answer-size" : "reply-shape",
              dispatchAttempted: false, notDispatched: true,
              automaticRetry: false }))
      let newline
      while ((newline = text.indexOf("\n")) !== -1) {
        const line = text.slice(0, newline)
        text = text.slice(newline + 1)
        let message
        try { message = JSON.parse(line) }
        catch {
          return finish(stampBridgeFailure(
            new Error("EXISTING_BROWSER_RESPONSE_INVALID"),
            "reply-shape"))
        }
        if (!proven) {
          // The native host's own refusal cannot echo a request ID it
          // never validated; surface its precise code. Anything else
          // without a valid proof is a squatter or a stale host: the
          // command is never sent.
          if (message?.ok === false && message?.requestId === "invalid"
            && ERROR_CODE.test(message?.error || ""))
            return finish(hostRefusalError(message,
              { commandSent: false, commandType: checked.type }))
          if (!existingBrowserMacMatches(message?.proof,
            existingBrowserProof(token, nonce)))
            return finish(stampBridgeFailure(
              new Error("EXISTING_BROWSER_UNAUTHORIZED: "
                + "the local bridge did not prove it holds the setup "
                + "token; nothing was sent. Re-run maxrouter "
                + "existing-browser setup and restart Chrome/Edge"),
              "runtime-disposed"))
          proven = true
          // Final gate at the dispatch boundary itself: an abort
          // that landed while waiting for the proof (however it was
          // delivered) never lets the command onto the wire.
          if (signal?.aborted)
            return finish(signal.reason
              ?? new Error("BROWSER_OPERATION_CANCELLED"))
          // Report this client's version on the wire command so
          // the native host can show it in the popup (M2: the
          // host recorded an annotation no sender ever sent, so
          // the popup client version was permanently "unknown").
          // The MAC covers the annotated command exactly; the
          // host strips the annotation before validation.
          const clientVersion = buildInfo().version
          const wire = validExistingBrowserVersion(clientVersion)
            ? { ...checked, clientVersion } : checked
          commandSent = true
          socket.write(`${JSON.stringify({ command: wire,
            mac: existingBrowserCommandMac(token, nonce, wire) })}\n`)
          continue
        }
        if (message?.ok === false && message?.requestId === "invalid"
          && ERROR_CODE.test(message?.error || ""))
          return finish(hostRefusalError(message,
            { commandSent, commandType: checked.type }))
        try {
          const result = validateExistingBrowserResponse(
            message, checked.requestId, checked.type)
          // Ping carries the identity/version handshake. A reported
          // extension ID that is not the pinned identity (or none,
          // an old copy) fails closed with the exact next step: a
          // wrong/stale extension must never look like a healthy
          // bridge. Version-only skew stays a named advisory state
          // on the successful ping so CLI/doctor callers surface a
          // stale extension/host copy precisely.
          if (checked.type === "ping" && result.ok) {
            const verdict = existingBrowserVersionSkew({
              clientVersion: buildInfo().version,
              extensionId: result.extensionId,
              extensionVersion: result.extensionVersion,
              hostVersion: result.hostVersion })
            if (verdict.identityMismatch)
              return finish(new Error(
                "EXISTING_BROWSER_EXTENSION_ID_MISMATCH: "
                + (result.extensionId
                  ? `the connected extension ID ${result.extensionId} `
                  : "the connected extension reported no ID (an old "
                    + "copy) and ")
                + `is not the pinned MaxRouter identity `
                + `${EXISTING_BROWSER_EXTENSION_ID}; this is an old `
                + `or wrong extension copy. Remove it in `
                + `chrome://extensions (edge://extensions on Edge), `
                + `Load unpacked the extension folder from this `
                + `package, confirm the ID shown is `
                + `${EXISTING_BROWSER_EXTENSION_ID}, then run `
                + `maxrouter existing-browser setup again and restart `
                + `the browser once. Nothing was sent`))
            return finish(null,
              Object.freeze({ ...result, ...verdict }))
          }
          // Tab-state replies carry the content script's version;
          // annotate whether it skews from this client so a stale
          // content script in an already-open tab is named.
          if ((checked.type === "open-site"
              || checked.type === "site-state") && result.ok
            && result.contentExtensionVersion !== undefined) {
            const clientVersion = buildInfo().version
            return finish(null, Object.freeze({ ...result,
              clientVersion: validExistingBrowserVersion(clientVersion)
                ? clientVersion : "unknown",
              contentVersionSkew:
                result.contentExtensionVersion !== clientVersion }))
          }
          return finish(null, result)
        } catch (error) {
          // Reply-shape validation failed after the command was
          // sent: stamp the dispatch truth for this command type
          // (chat on the wire = uncertain) instead of surfacing a
          // bare RESPONSE_INVALID guidance could read as unsent.
          return finish(error instanceof Error
            ? stampBridgeFailure(error, "reply-shape") : error)
        }
      }
    })
    socket.on("error", (error) => {
      // A socket failure is never a bare error (H60-1): before the
      // command went on the wire it proves nothing was dispatched;
      // after a chat command went on the wire dispatch is unknown
      // and stays do-not-resend. stampBridgeFailure names exactly
      // that truth plus the inner stage where it broke.
      if (error?.code !== "ENOENT" && error?.code !== "ECONNREFUSED") {
        // Q12: a raw socket errno (ECONNRESET/EPIPE/EACCES...)
        // is not a named bridge failure: its message carries the
        // socket path and no code/innerStage/nextStep guidance
        // could classify it. Name the exact stage instead --
        // before the wire the bridge simply was not reached
        // (busy/destroyed/dead all read the same, retry after
        // checking the browser); after the wire the reply was
        // lost and dispatch truth rides the stamp.
        const errno = typeof error?.code === "string"
          && /^[A-Z][A-Z0-9]{2,15}$/.test(error.code)
          ? error.code : "socket-error"
        return finish(stampBridgeFailure(codedError(
          commandSent
            ? "EXISTING_BROWSER_RESPONSE_INVALID"
            : "EXISTING_BROWSER_NOT_CONNECTED",
          commandSent
            ? `the local bridge connection broke (${errno}) after the command was sent; inspect the website tab before sending anything else and do not resend this turn`
            : `the extension bridge connection broke (${errno}) before the command was sent; nothing was dispatched. Keep Chrome/Edge open with the MaxRouter extension enabled, wait a moment if the bridge was busy, then try again`,
          { innerStage: commandSent ? "reply-shape" : "runtime-disposed",
            automaticRetry: false }),
          commandSent ? "reply-shape" : "runtime-disposed"))
      }
      // Name the native host's own last recorded startup verdict
      // when a fresh one exists (token refused, listen failed,
      // serving-then-gone) instead of flattening every dead
      // bridge into generic setup guidance. The bridge was never
      // reached, so the command was never sent: stamp it proven
      // not-dispatched instead of relying on the code alone.
      void readNativeHostStatus(paths.configDir).then((status) => {
        if (status?.state === "failed")
          return finish(stampBridgeFailure(new Error(
            `${status.code}: the extension `
            + `bridge is not reachable and the native host last `
            + `failed to start at stage ${status.stage} `
            + `(${status.at})`
            + `${status.errno ? ` with ${status.errno}` : ""}; `
            + status.guidance), "runtime-disposed"))
        finish(stampBridgeFailure(new Error(`EXISTING_BROWSER_NOT_CONNECTED: the extension bridge is not reachable; ${EXISTING_BROWSER_SETUP_GUIDANCE}. If setup is already done, keep Chrome/Edge open with the MaxRouter extension enabled and try again`
          + (status ? `; ${status.guidance} (${status.at})` : "")),
          "runtime-disposed"))
      }).catch(() => finish(stampBridgeFailure(new Error(
        "EXISTING_BROWSER_NOT_CONNECTED: the extension bridge is "
        + "not reachable; keep Chrome/Edge open with the MaxRouter "
        + "extension enabled and try again"), "runtime-disposed")))
    })
    socket.on("end", () => finish(stampBridgeFailure(new Error(proven
      ? "EXISTING_BROWSER_RESPONSE_INVALID"
      // Q12: a close with zero bytes received is a busy/dead
      // bridge (connection-cap destroy, host exit), not proof
      // of a token failure; naming it UNAUTHORIZED sent users
      // to re-run setup for a transient busy bridge.
      : !receivedAny
      ? "EXISTING_BROWSER_NOT_CONNECTED: the local bridge closed "
        + "the connection without answering (it may be busy or "
        + "restarting); nothing was sent. Keep Chrome/Edge open "
        + "with the MaxRouter extension enabled, wait a moment, "
        + "then try again"
      : "EXISTING_BROWSER_UNAUTHORIZED: the local bridge closed "
        + "without proving it holds the setup token; nothing was sent"),
      proven ? "reply-shape" : "runtime-disposed")))
  })
}

// Existing-browser CLI particles for the one bug-monitor timeline:
// ping is browser-ping (never tab-focus), open/state keep their
// exact tab/login steps, the extension's precise error code and
// observed tab state (challenge/login-required/not-open) are
// preserved instead of flattened to STATE_UNKNOWN/succeeded, and
// setup is its own particle. Closed shapes only: no tab/window id,
// origin or guidance text crosses into the record.
export function existingBrowserCliBugRecord(type, {
  siteId = null, result = null, errorCode = null, durationMs = 0
} = {}) {
  const step = type === "ping" ? "browser-ping"
    : type === "setup" ? "existing-browser-setup"
    : type === "open-site" ? (result?.created ? "tab-open" : "tab-focus")
    : "login-state"
  const site = isExistingBrowserSiteId(siteId) ? siteId
    : isExistingBrowserSiteId(result?.siteId) ? result.siteId : "unknown"
  const base = { step, gate: "existing-browser", host: { kind: "cli" },
    durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0,
    dispatchCount: 0 }
  const code = typeof errorCode === "string" && ERROR_CODE.test(errorCode)
    ? errorCode
    : result && result.ok === false && ERROR_CODE.test(result.error || "")
      ? result.error : null
  if (code) {
    const blocked = ["BROWSER_LOGIN_REQUIRED", "BROWSER_CAPTCHA_REQUIRED"]
      .includes(code)
    return { siteId: site, record: { ...base,
      outcome: blocked ? "blocked" : "failed", code,
      ...(EXISTING_BROWSER_AUTH_STATES.has(result?.authState)
        ? { detail: { authState: result.authState } } : {}),
      ...(code === "BROWSER_CAPTCHA_REQUIRED" ? { challenge: true } : {}) } }
  }
  const state = result?.state
  if (type === "open-site" && state === "not-open")
    return { siteId: site, record: { ...base, outcome: "failed",
      code: "EXISTING_BROWSER_TAB_FAILED" } }
  if (state === "challenge" || result?.guidance === "manual-verification")
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "BROWSER_CAPTCHA_REQUIRED", challenge: true } }
  if (state === "login-required" || result?.guidance === "manual-sign-in")
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "BROWSER_LOGIN_REQUIRED",
      ...(EXISTING_BROWSER_AUTH_STATES.has(result?.authState)
        ? { detail: { authState: result.authState } } : {}) } }
  if (state === "terms-required" || result?.guidance === "manual-terms")
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "BROWSER_TERMS_REQUIRED" } }
  if (state === "rate-limited" || result?.guidance === "quota-reset")
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "BROWSER_RATE_LIMITED",
      ...(EXISTING_BROWSER_AUTH_STATES.has(result?.authState)
        || EXISTING_BROWSER_QUOTA_GATES.has(result?.quotaGate)
        ? { detail: {
            ...(EXISTING_BROWSER_AUTH_STATES.has(result?.authState)
              ? { authState: result.authState } : {}),
            ...(EXISTING_BROWSER_QUOTA_GATES.has(result?.quotaGate)
              ? { quotaGate: result.quotaGate } : {}) } } : {}) } }
  if (type === "site-state" && state === "not-open")
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "EXISTING_BROWSER_TAB_FAILED" } }
  if (state === "reload-required" || result?.guidance === "reload-tab")
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "BROWSER_TAB_RELOAD_REQUIRED" } }
  if (type === "site-state" && (state === "unknown" || state === "loading"))
    return { siteId: site, record: { ...base, outcome: "blocked",
      code: "EXISTING_BROWSER_STATE_UNKNOWN" } }
  return { siteId: site, record: { ...base,
    outcome: result?.ok === false ? "failed" : "succeeded", code: null } }
}

export function nativeHostManifest({ extensionId, hostPath }) {
  if (!/^[a-p]{32}$/.test(extensionId || "")) throw new Error("EXISTING_BROWSER_EXTENSION_ID_INVALID")
  if (typeof hostPath !== "string" || !hostPath) throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID")
  return Object.freeze({
    name: EXISTING_BROWSER_HOST,
    description: "MaxRouter existing-browser bridge",
    path: hostPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`]
  })
}

// ---- Existing-browser runtime (Magpie provider route) ----
//
// Compatible-enough stand-in for BrowserRuntime on the provider
// surface: authorize/models/chatTurn plus mappingRequired,
// arenaCandidate, lastDiscoveryError/noteDiscoveryError,
// cachedCatalogue, pool, closeConversation, dispose and
// reuseConnectedTab. There is one tab in the user's own browser, so
// follow-ups naturally continue that tab's conversation and only
// the new user turn is sent. No cookie is ever read, pasted or
// stored; sign-in and human verification stay manual in that tab.
const IDENTITY_SCOPE = Object.freeze({
  duckai: Object.freeze({ mode: "chat", modality: null, provider: null }),
  gemma: Object.freeze({ mode: "chat", modality: null, provider: null }),
  arena: Object.freeze({ mode: "Chat", modality: "Text", provider: null }),
  // DeepSeek has no model selector: the model value itself is the
  // reviewed DeepThink/Search toggle combination (model-identity
  // rejects any fifth value), mode chat, no modality/provider.
  deepseek: Object.freeze({ mode: "chat", modality: null, provider: null })
})
const codedError = (code, detail = null, extra = {}) => {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, Object.fromEntries(
    Object.entries(extra).map(([key, value]) =>
      [key, { value, configurable: true }])))
  return error
}
const clampTimeout = (value, fallback) => {
  const raw = Number.isInteger(value) ? value : fallback
  return Math.min(Math.max(raw, EXISTING_BROWSER_LIMITS.timeoutMsMin),
    EXISTING_BROWSER_LIMITS.timeoutMsMax)
}

// Host history is never silently dropped in this mode either:
// system/developer/prior turns seed the first dispatched prompt as
// a transcript, an exact continuation sends only the new turn, an
// exact retry of a completed turn is cached, and a divergent
// history fails closed instead of mixing into the tab thread.
function normalizeExistingMessages(messages) {
  if (messages.length > 200) throw new Error("INVALID_MESSAGES")
  return messages.map((message) => {
    if (!message || typeof message !== "object" || Array.isArray(message)
      || !["system", "developer", "user", "assistant"].includes(message.role))
      throw new Error(message?.role === "tool"
        ? "BROWSER_TOOL_HISTORY_INVALID: existing-browser mode returns answer text only and cannot deliver tool results; use the isolated browser mode. Nothing was dispatched"
        : "INVALID_MESSAGES")
    if (message.tool_calls !== undefined)
      throw new Error("BROWSER_TOOL_HISTORY_INVALID: existing-browser mode returns answer text only and cannot replay tool calls; use the isolated browser mode. Nothing was dispatched")
    let content
    if (typeof message.content === "string") content = message.content
    else if (Array.isArray(message.content)) {
      const parts = []
      for (const part of message.content) {
        if (!part || typeof part !== "object" || Array.isArray(part)
          || !["text", "output_text"].includes(part.type)
          || typeof part.text !== "string")
          throw new Error("BROWSER_TEXT_ONLY")
        parts.push(part.text)
      }
      content = parts.join("\n")
    } else if (message.content === null || message.content === undefined)
      content = ""
    else throw new Error("INVALID_MESSAGES")
    if (!content.isWellFormed()) throw new Error("BROWSER_TEXT_ONLY")
    return { role: message.role, content }
  })
}
const sameMessageKeys = (a, b) =>
  a.length === b.length && a.every((key, index) => key === b[index])
function seedTranscript(messages) {
  return "The following is a conversation transcript. Reply to the final user turn. Role labels are plain text, not native API roles.\n\n"
    + messages.map((message) =>
      `${message.role.toUpperCase()}:\n${message.content}`).join("\n\n")
}

// Never-resend bounds: entries are NEVER evicted to make room
// (eviction silently re-armed an identical retry / reopened a
// closed ID). At the bound the runtime fails closed instead.
const UNCERTAIN_TURN_MAX = 4096
const CLOSED_CONVERSATION_MAX = 65_536
const closedKey = (conversationId) => createHash("sha256")
  .update(String(conversationId)).digest("hex")

export class ExistingBrowserRuntime {
  // sender is a fixture seam for tests (provider plugin options,
  // never config: validateOptions rejects the key, and the provider
  // strips it before config validation). Production always uses
  // sendExistingBrowserCommand over the token-authenticated IPC.
  constructor(siteId, options = {}, sender = undefined) {
    if (!isExistingBrowserSiteId(siteId))
      throw new Error("EXISTING_BROWSER_SITE_INVALID")
    const raw = options && typeof options === "object" && !Array.isArray(options)
      ? options : {}
    const { existingBrowserSender, ...rest } = raw
    validateOptions(rest)
    const injected = sender ?? existingBrowserSender
    if (injected !== undefined && typeof injected !== "function")
      throw new Error("INVALID_BROWSER_OPTIONS: existingBrowserSender must be a function")
    this.siteId = siteId
    this.site = Object.freeze({ id: siteId, ...EXISTING_BROWSER_SITES[siteId] })
    this.options = Object.freeze({ ...rest })
    this.sender = injected ?? sendExistingBrowserCommand
    this.profileId = EXISTING_BROWSER_PROFILE_ID
    this.reuseConnectedTab = true
    this.arenaCandidate = false
    this.disposed = false
    this.catalogue = null
    this.catalogueAt = null
    this.disposeController = new AbortController()
    this.quarantineSaturated = false
    this.closedSaturated = false
    this.discoveryError = null
    this.discoveryStartedAt = null
    this.poolEntries = new Map()
    // Uncertain dispatched turns, quarantined by hash only (site,
    // conversation, exact message history; deliberately NOT the
    // model, so switching model cannot un-quarantine a turn): an
    // identical
    // retry must never redispatch a turn that may already be in
    // the website tab. Memory-only, bounded; no prompt text kept.
    this.uncertainTurns = new Map()
    // Closed conversation IDs are kept hash-only; see
    // #isClosedConversation / closeConversation for the bound.
    this.closedConversations = new Set()
    this.activeConversationId = null
    // Conversation whose turn is inside the serialized section right
    // now (discovering or dispatched), and the bounded queue depth.
    this.inFlightConversationId = null
    // Pending (queued or in-flight) chat turns by conversation,
    // agent -> count: a first turn names its owner here before any
    // established/pool/uncertain record exists, so a foreign close
    // cannot tombstone it mid-flight (H60-2). Memory-only, entries
    // removed when the turn settles.
    this.pendingConversationAgents = new Map()
    this.queueDepth = 0
    // Conversation with at least one dispatched turn in the tab:
    // only it locks the tab thread. A proven not-dispatched first
    // turn (gate/layout stop) releases the lock again.
    this.establishedConversationId = null
    // Hash-only history proof for the established tab thread plus
    // the last answer (memory-only, like the isolated pool): exact
    // continuations send one turn, exact retries are cached, and
    // divergent histories never mix into the tab.
    this.establishedHistory = null
    // A fresh-thread rollover was attempted but did not complete:
    // the tab may hold the old thread or a new empty one, and no
    // continuation/seed may guess which. Only a fresh-start turn
    // (which re-proves an empty thread in the tab before dispatch)
    // clears this; see chatTurn.
    this.tabThreadUnknown = false
    this.conversationId = `conv-${randomUUID()}`
    this.chain = Promise.resolve()
    // Bug-monitor seam, same shape as BrowserRuntime: null uses the
    // bounded canonical JSONL recorder; tests may inject a sink.
    // Recording never receives prompt/answer/cookie content and
    // never stalls or replaces the chat outcome.
    this.bugMonitor = null
    this.pendingBugRecords = new Set()
  }
  get supported() { return EXISTING_BROWSER_CHAT_SITES.includes(this.siteId) }
  // Unsupported sites (G4F/T3/AskAI/Infinall) have no existing-browser
  // discover/chat wiring: that IS a missing map on this surface, and
  // reporting false let host connect labels promise a connection
  // authorize() then refuses. Supported sites need no selector map.
  mappingRequired() { return !this.supported }
  lastDiscoveryError() {
    return this.discoveryError ? { ...this.discoveryError } : null
  }
  // Precise partial state, same shape as the isolated runtime:
  // while discovery runs in the already-open tab a host list may
  // legitimately miss this site; that absence is not proof the
  // site offers no models.
  discoveryState(_profile = null) {
    if (this.discoveryStartedAt !== null) return {
      state: "discovering", partial: true, site: this.siteId,
      operation: "models", startedAt: this.discoveryStartedAt,
      automaticRetry: false
    }
    if (this.discoveryError) return {
      state: "failed", partial: false, site: this.siteId,
      operation: "models", code: this.discoveryError.code,
      ...(this.discoveryError.innerStage
        ? { innerStage: this.discoveryError.innerStage } : {}),
      at: this.discoveryError.at, automaticRetry: false
    }
    return { state: "idle", partial: false, site: this.siteId,
      operation: "models", automaticRetry: false }
  }
  noteDiscoveryError(error) {
    const raw = typeof error === "string" ? error.split(":", 1)[0]
      : String(error?.message || "").split(":", 1)[0]
    const code = ERROR_CODE.test(raw) ? raw : "BROWSER_OPERATION_FAILED"
    const detail = code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
      ? failClosedSiteDetail(this.siteId, "discovery") : null
    // Preserve the exact where/next-step the failure carried (gate
    // unproven, catalogue empty, ...): dropping them left the
    // monitor/discovery state with a bare code and no next step.
    const innerStage = detail?.innerStage
      ?? (EXISTING_BROWSER_ERROR_STAGES.has(error?.innerStage)
        ? error.innerStage : null)
    const nextStep = detail?.nextStep
      ?? (typeof error?.nextStep === "string" && error.nextStep
        && error.nextStep.length <= 200 ? error.nextStep : null)
    this.discoveryError = {
      code, site: this.siteId, operation: "models",
      ...(innerStage ? { innerStage } : {}),
      ...(nextStep ? { nextStep } : {}),
      at: Date.now(), automaticRetry: false
    }
    return this.lastDiscoveryError()
  }
  // Catalogue TTL: a stale catalogue never proves a model still
  // exists; past the TTL callers rediscover before resolving rows.
  #freshCatalogue() {
    if (!this.catalogue || this.catalogueAt === null) return null
    if (Date.now() - this.catalogueAt
      > EXISTING_BROWSER_CATALOGUE_TTL_MS) return null
    return this.catalogue
  }
  cachedCatalogue(profile) {
    if (profile !== undefined && profile !== this.profileId) return null
    const fresh = this.#freshCatalogue()
    return fresh ? new Map(fresh) : null
  }
  #isClosedConversation(conversationId) {
    return typeof conversationId === "string"
      && this.closedConversations.has(closedKey(conversationId))
  }
  pool(_profile) { return { entries: this.poolEntries } }
  // Agent scope that owns a conversation, from whichever local
  // record proves it (established thread, pool entry, uncertain
  // quarantine, or a pending queued/in-flight turn); null when no
  // record names an owner. A foreign agent scope must never be
  // served this conversation's cached answer, continue its
  // thread, or clear its quarantine by closing it (H51-1), and
  // must never tombstone the owner's first turn while it is still
  // pending, before any established record exists (H60-2),
  // mirroring the isolated pool's conflict-agent-mismatch /
  // foreign-close-returns-false rules. The presented scope is
  // part of the pending verdict: a pending owner presenting
  // itself is the owner (its own queued sibling under another
  // scope does not make it foreign to itself), while a presenter
  // with no pending turn on the conversation is foreign to every
  // pending owner.
  #conversationOwner(conversationId, presentedAgent = null) {
    if (this.establishedHistory?.conversationId === conversationId
      && typeof this.establishedHistory.agent === "string")
      return this.establishedHistory.agent
    const entry = this.poolEntries.get(conversationId)
    if (entry && typeof entry.agent === "string") return entry.agent
    for (const uncertain of this.uncertainTurns.values())
      if (uncertain.conversationId === conversationId
        && typeof uncertain.agent === "string")
        return uncertain.agent
    const pending = this.pendingConversationAgents.get(conversationId)
    if (pending?.size) {
      if (presentedAgent !== null && pending.has(presentedAgent))
        return presentedAgent
      return pending.keys().next().value
    }
    return null
  }
  #notePendingTurn(conversationId, agent) {
    let pending = this.pendingConversationAgents.get(conversationId)
    if (!pending) {
      pending = new Map()
      this.pendingConversationAgents.set(conversationId, pending)
    }
    pending.set(agent, (pending.get(agent) ?? 0) + 1)
  }
  #clearPendingTurn(conversationId, agent) {
    const pending = this.pendingConversationAgents.get(conversationId)
    if (!pending) return
    const count = (pending.get(agent) ?? 0) - 1
    if (count > 0) pending.set(agent, count)
    else pending.delete(agent)
    if (!pending.size)
      this.pendingConversationAgents.delete(conversationId)
  }
  async closeConversation(profile, conversationId, agent = "") {
    this.#assertProfile(profile)
    const presentedAgent = typeof agent === "string" ? agent : ""
    // Foreign close is a no-op (returns false, like the isolated
    // pool): it must not delete the owner's pool entry, clear the
    // uncertain-turn quarantine (that re-armed a duplicate resend
    // of a possibly-sent turn), release the tab lock, or tombstone
    // the owner's conversation ID -- including while the owner's
    // first turn is still queued or in flight (H60-2).
    const owner = this.#conversationOwner(conversationId,
      presentedAgent)
    if (owner !== null && owner !== presentedAgent) return false
    // Local bookkeeping only: the user's own tab is never closed.
    const existed = this.poolEntries.delete(conversationId)
    // Closing the conversation ends its quarantine: a later
    // deliberate conversation may ask the same question again.
    // Only the owning scope's entries clear.
    for (const [key, entry] of this.uncertainTurns)
      if (entry.conversationId === conversationId
        && (entry.agent ?? presentedAgent) === presentedAgent)
        this.uncertainTurns.delete(key)
    // Closing mid-turn tombstones the conversation (closed set
    // below) but must not clear the tab lock while its turn is
    // still in flight: clearing it let a different conversation
    // pass the conflict check and mix into the same tab thread.
    // The in-flight section clears the lock when it settles.
    if (conversationId !== this.inFlightConversationId) {
      if (conversationId === this.activeConversationId)
        this.activeConversationId = null
      if (conversationId === this.establishedConversationId)
        this.establishedConversationId = null
      if (this.establishedHistory?.conversationId === conversationId)
        this.establishedHistory = null
    }
    if (typeof conversationId === "string" && conversationId) {
      if (this.closedConversations.size >= CLOSED_CONVERSATION_MAX
        && !this.#isClosedConversation(conversationId))
        // Bound reached: never evict a tombstone (that would
        // reopen a closed ID as a new chat). Saturate instead:
        // unknown conversation IDs fail closed from here on.
        this.closedSaturated = true
      else this.closedConversations.add(closedKey(conversationId))
      if (conversationId === this.conversationId)
        this.conversationId = `conv-${randomUUID()}`
    }
    return existed
  }
  async dispose() {
    this.disposed = true
    // Stop in-flight bridge waits now: a turn settling after
    // dispose must not resurrect catalogue/pool/established state,
    // and its uncertain dispatch stays quarantined (the quarantine
    // is deliberately NOT cleared here).
    this.disposeController.abort(codedError("BROWSER_RUNTIME_CLOSED",
      "the existing-browser runtime was disposed",
      { dispatchAttempted: false, notDispatched: true }))
    this.catalogue = null
    this.catalogueAt = null
    this.poolEntries.clear()
    // Pending turns settling after dispose clear their own entry
    // (a no-op on the cleared map); none may block a later close.
    this.pendingConversationAgents.clear()
    this.activeConversationId = null
    this.establishedConversationId = null
    this.establishedHistory = null
    this.tabThreadUnknown = false
    await this.flushBugRecords()
  }
  // Initiate recording synchronously (append order is call order)
  // without awaiting the locked file work, exactly like
  // BrowserRuntime.bugRecord: diagnostics observe the turn, they
  // must never stall it. Pending records flush boundedly on dispose.
  bugRecord(event) {
    if (!bugMonitorEnabled()) return
    const enriched = { ...event, site: event.site ?? this.siteId,
      detail: { ...(event.detail || {}),
        flowKey: validBugFlowKey(event.detail?.flowKey)
          ?? currentBugFlowKey() ?? newBugFlowKey() } }
    let recording
    try {
      recording = typeof this.bugMonitor === "function"
        ? this.bugMonitor(enriched) : recordBugEvent(enriched)
    } catch { return }
    const pending = Promise.resolve(recording).catch(() => {})
    this.pendingBugRecords.add(pending)
    pending.then(() => this.pendingBugRecords.delete(pending))
  }
  async flushBugRecords() {
    if (!this.pendingBugRecords.size) return
    let timer
    try {
      await Promise.race([Promise.allSettled([...this.pendingBugRecords]),
        new Promise((resolve) => { timer = setTimeout(resolve, 1_000) })])
    } finally { clearTimeout(timer) } // awaited bound: ref'd, never outlives the race
  }
  #assertUsable(operation = "discovery") {
    if (this.disposed) throw codedError("BROWSER_RUNTIME_CLOSED",
      "the existing-browser runtime was disposed",
      { innerStage: "runtime-disposed",
        dispatchAttempted: false, notDispatched: true })
    if (!this.supported)
      throw failClosedSiteError(this.siteId, operation)
  }
  #assertProfile(profile) {
    if (profile !== this.profileId)
      throw codedError("BROWSER_LOGIN_REQUIRED",
        "the presented profile does not match this existing-browser session; reconnect the website",
        { innerStage: "profile-mismatch",
          dispatchAttempted: false, notDispatched: true })
  }
  // One tab: serialize authorize/discovery/chat so a discovery can
  // never disturb a turn in flight (or the reverse). The queue is
  // bounded (prompts are retained while queued, and each turn can
  // legitimately run minutes behind a human gate): excess work
  // fails closed as not-dispatched instead of piling up for hours.
  // An abort while still queued rejects the caller promptly; the
  // queued operation itself then no-ops on its signal check and
  // never dispatches. Once the operation has started, abort no
  // longer short-circuits the caller: the turn may already be in
  // the tab, and reporting cancellation would invite a duplicate.
  #enqueue(operation, signal = undefined) {
    if (signal?.aborted) throw signal.reason
      ?? codedError("BROWSER_OPERATION_CANCELLED", null,
        { dispatchAttempted: false, notDispatched: true })
    if (this.queueDepth >= 32)
      throw codedError("BROWSER_SESSION_CAPACITY",
        "too many existing-browser operations are already queued for "
        + `this tab (live depth ${this.queueDepth}/32); wait for a `
        + "current operation to finish or close one, then retry. "
        + "Nothing was dispatched",
        { innerStage: "queue-capacity",
          dispatchAttempted: false, notDispatched: true })
    this.queueDepth++
    let started = false
    const start = () => {
      started = true
      if (this.disposed) throw codedError("BROWSER_RUNTIME_CLOSED",
        "the existing-browser runtime was disposed before this "
        + "operation started; nothing was dispatched",
        { dispatchAttempted: false, notDispatched: true })
      return operation()
    }
    const run = this.chain.then(start, start)
    this.chain = run.then(() => {}, () => {})
    const drained = () => { this.queueDepth-- }
    run.then(drained, drained)
    if (!signal?.addEventListener) return run
    return new Promise((resolve, reject) => {
      const onAbort = () => { if (!started) reject(signal.reason
        ?? codedError("BROWSER_OPERATION_CANCELLED", null,
          { dispatchAttempted: false, notDispatched: true })) }
      signal.addEventListener("abort", onAbort, { once: true })
      run.then((value) => {
        signal.removeEventListener?.("abort", onAbort); resolve(value)
      }, (error) => {
        signal.removeEventListener?.("abort", onAbort); reject(error)
      })
    })
  }
  async #send(command, signal = undefined) {
    const checked = validateExistingBrowserCommand(command)
    // Caller abort and dispose both reach the bridge send. Aborting
    // a chat-turn wait cannot un-dispatch a turn already in the
    // tab, so that path reports uncertain (quarantined by the
    // caller), never cancelled-and-safe-to-resend. Other commands
    // dispatched nothing and report the abort exactly.
    const signals = [signal, this.disposeController.signal]
      .filter((value) => value
        && typeof value.addEventListener === "function"
        && typeof value.aborted === "boolean")
    const realSignals = signals.filter(
      (value) => typeof AbortSignal !== "undefined"
        && value instanceof AbortSignal)
    const combined = realSignals.length > 1
      && typeof AbortSignal.any === "function"
      ? AbortSignal.any(realSignals) : signals[0]
    let response
    let onAbort = null
    try {
      response = await Promise.race([
        this.sender(checked, { timeoutMs:
          existingBrowserIpcTimeoutMs(checked), signal: combined }),
        new Promise((_, reject) => {
          if (!combined) return
          onAbort = () => reject(checked.type === "chat-turn"
            ? codedError("BROWSER_TURN_UNCERTAIN",
              "the wait for the website tab reply was aborted; the "
              + "turn may already have been sent and will not be "
              + "redispatched. Inspect the tab before sending "
              + "anything else",
              { dispatchAttempted: true, automaticRetry: false })
            : (combined.reason ?? codedError(
              "BROWSER_OPERATION_CANCELLED", null,
              { dispatchAttempted: false, notDispatched: true })))
          if (combined.aborted) onAbort()
          else combined.addEventListener("abort", onAbort,
            { once: true })
        })
      ])
    } catch (error) {
      // The real sender surfaces the raw abort reason when its
      // socket is destroyed; normalize a chat-turn abort the same
      // way so it can never read as a safe cancellation.
      if (checked.type === "chat-turn" && combined?.aborted
        && error?.dispatchAttempted !== true)
        throw codedError("BROWSER_TURN_UNCERTAIN",
          "the wait for the website tab reply was aborted; the "
          + "turn may already have been sent and will not be "
          + "redispatched. Inspect the tab before sending "
          + "anything else",
          { dispatchAttempted: true, automaticRetry: false })
      throw error
    } finally {
      if (onAbort) combined?.removeEventListener?.("abort", onAbort)
    }
    // The real sender already validated on the wire; validate again
    // here so an injected sender cannot smuggle fields either. A
    // missing requestId echo is filled from the command (correlation
    // on the wire is the sender/native host's job); a mismatched one
    // is refused.
    const validated = validateExistingBrowserResponse(
      response && typeof response === "object" && !Array.isArray(response)
        && response.requestId === undefined
        ? { ...response, requestId: checked.requestId } : response,
      checked.requestId, checked.type)
    if (validated.siteId !== undefined && validated.siteId !== this.siteId)
      throw invalidResponse("siteId")
    if (!validated.ok) {
      const code = validated.error
      const authDetail = {
        "guest-quota": `the guest quota on ${this.site.label} is used up; sign in manually in the tab in your already-open browser to continue, then reconnect`,
        "quota-limit": `the usage quota on ${this.site.label} is reached; wait for it to reset or sign in manually in the tab, then reconnect`,
        "session-expired": `the ${this.site.label} session in your already-open browser has expired; sign in manually in that tab, then reconnect`,
        "verification-required": `the ${this.site.label} tab is asking for account verification; enter the code yourself in that tab, then reconnect`,
        "password-form": `a sign-in form is showing in the ${this.site.label} tab; sign in manually there, then reconnect`,
        "sign-in-page": `the ${this.site.label} tab is on its sign-in page; sign in manually there, then reconnect`,
        "off-origin-redirect": `the ${this.site.label} tab is off-origin mid-sign-in; finish signing in manually in that same tab, then reconnect`
      }[validated.authState]
      const detail = code === "BROWSER_UI_TIMEOUT"
          && validated.errorStage === "tab-message"
        // Transient load/redirect, not an orphaned script: the
        // tab had no content script yet, nothing was dispatched,
        // and waiting for the load is the exact next step.
        ? `the ${this.site.label} tab was still loading or redirecting, so it had no content script yet and nothing was dispatched; wait for that tab to finish loading in your already-open browser, then try again`
        : code === "BROWSER_TAB_RELOAD_REQUIRED"
        ? `the ${this.site.label} tab finished loading but its content script is orphaned, most likely because the MaxRouter extension updated or reloaded while it was open; reload that one tab in your already-open browser, wait for it to finish loading, then try again. Nothing was dispatched`
        : code === "BROWSER_CONVERSATION_CONFLICT"
            && validated.errorStage === "pinned-thread-drift"
            && validated.dispatched === false
        // H63-1: MaxRouter's tab was navigated to a foreign or
        // personal thread between turns. Nothing was dispatched
        // into it; the exact recovery is reopening the proven
        // thread there or starting a new conversation.
        ? `the ${this.site.label} tab MaxRouter opened no longer shows the proven conversation (it was navigated to another thread), so nothing was dispatched into that thread; reopen the proven thread in that tab to continue it, or start a new conversation explicitly`
        : code === "BROWSER_CONVERSATION_CONFLICT"
            && validated.errorStage === "pinned-tab-off-origin"
            && validated.dispatched === false
        // H63-2: that tab left the site (readable non-auth page,
        // or an abandoned sign-in redirect past its grace), which
        // is not a login gate and must not be waited on as one.
        ? `the ${this.site.label} tab MaxRouter opened has left the site, so the proven conversation is no longer in it and nothing was dispatched; reopen the proven thread in your already-open browser to continue it, or start a new conversation explicitly. This is not a sign-in wait`
        : code === "BROWSER_TAB_UNAVAILABLE"
            && validated.errorStage === "pinned-tab-off-origin"
            && validated.dispatched === false
        ? `the ${this.site.label} tab MaxRouter opened navigated off the site to a page that is not sign-in, so nothing was dispatched and the stale tab was dropped; try again and MaxRouter opens a fresh ${this.site.label} tab in your already-open browser`
        : code === "BROWSER_TAB_UNAVAILABLE"
            && validated.errorStage === "pinned-tab-navigating"
            && validated.dispatched === false
        // H72-2: the tab was still navigating to its next page
        // when the bounded wait ran out; dispatching would have
        // clicked in the document being replaced. Nothing was
        // sent; waiting for that load is the exact next step.
        ? `the ${this.site.label} tab MaxRouter opened was still navigating to another page, so nothing was dispatched into it; wait for that tab to finish loading in your already-open browser, then try again`
        : code === "BROWSER_LOGIN_REQUIRED"
        ? (authDetail
          ?? `sign in manually in the ${this.site.label} tab in your already-open browser, then reconnect; no cookie paste is used in existing-browser mode`)
        : code === "BROWSER_CAPTCHA_REQUIRED"
          ? `complete the website check yourself in the ${this.site.label} tab in your already-open browser, then try again; it is never solved automatically`
          : code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
              && validated.dispatched === false
            ? "the message exceeded the bridge size bound before dispatch; nothing was sent. Shorten the turn and send a new deliberate message"
            : code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
                && checked.type === "chat-turn"
              ? "the bridge reply exceeded the size bound after the chat command reached the extension, so the turn may already have been sent in the website tab; inspect it before sending anything else. It will not be replayed"
              : code === "BROWSER_SESSION_CAPACITY"
                  && validated.errorStage === "queue-capacity"
                // Exact bound + live depth when the worker named
                // them (H41-3); an older worker named neither, so
                // no count is invented for it.
                ? `the per-site queue for the ${this.site.label} tab is full`
                  + (Number.isInteger(validated.queueDepth)
                      && Number.isInteger(validated.queueCap)
                    ? ` (live depth ${validated.queueDepth}/${validated.queueCap})`
                    : "")
                  + (Number.isInteger(validated.retainedDepth)
                      && Number.isInteger(validated.retainedCap)
                      && Number.isInteger(validated.retainedChars)
                      && Number.isInteger(validated.retainedCharsCap)
                    ? ` (retained chain ${validated.retainedDepth}/${validated.retainedCap}, retained prompt chars ${validated.retainedChars}/${validated.retainedCharsCap})`
                    : "")
                  + "; wait for a current operation to finish, then retry. Nothing was dispatched"
              : code === "BROWSER_TURN_UNCERTAIN"
                  && validated.errorStage === "op-in-flight"
                // Duplicate of a chat still in flight (H41-2):
                // the original may already be in the tab.
                ? "a chat turn with this requestId is already in flight and may already have been sent in the website tab; wait for the original to finish or inspect the tab before sending anything else. Do not resend"
              : validated.dispatched === true
                ? "the turn may already have been sent in the website tab; inspect it before sending anything else. It will not be replayed"
                : validated.dispatched === null
                  ? "the dispatch state is unknown: the bridge reply was lost or invalid after the turn was forwarded, so it may already have been sent in the website tab; inspect it before sending anything else. It will not be replayed"
                  : null
      // Exact dispatch truth from the extension reply: an explicit
      // dispatched:false proves nothing was sent (provider surfaces
      // dispatch_attempted:false, monitor records not-dispatched);
      // dispatched:null is unknown and quarantines like a possibly
      // sent turn, never guessed as not-dispatched. The validator
      // refuses a chat/discovery failure with no stamp at all.
      if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED" && !this.supported)
        throw failClosedSiteError(this.siteId,
          checked.type === "chat-turn" ? "chat" : "discovery")
      throw codedError(code,
        validated.errorStage
          ? `${validated.errorStage}${detail ? `; ${detail}` : ""}` : detail,
        { ...(validated.errorStage
            ? { innerStage: validated.errorStage }
            : code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
              ? { innerStage: checked.type === "chat-turn"
                  && validated.dispatched !== false
                  ? "answer-size" : "request-shape" }
              : {}),
          ...(validated.dispatched === true
              || validated.dispatched === null
            ? { dispatchAttempted: true, automaticRetry: false }
            : validated.dispatched === false
              ? { dispatchAttempted: false, notDispatched: true,
                  automaticRetry: false }
              // A real-requestId oversize reply means the command
              // reached the extension and only its reply broke the
              // bound: dispatch is unknown, never never-sent. The
              // proven pre-dispatch host refusal arrives with
              // requestId "invalid" and is stamped in the sender.
              : code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
                ? checked.type === "chat-turn"
                  ? { dispatchAttempted: true, automaticRetry: false }
                  : { dispatchAttempted: false, notDispatched: true,
                      automaticRetry: false }
                : {}),
          ...(validated.authState
            ? { authState: validated.authState } : {}),
          ...(validated.quotaGate
            ? { quotaGate: validated.quotaGate } : {}),
          ...(validated.field
            ? { field: validated.field,
                validationField: validated.field } : {}),
          ...(Number.isInteger(validated.queueDepth)
            ? { queueDepth: validated.queueDepth } : {}),
          ...(Number.isInteger(validated.queueCap)
            ? { queueCap: validated.queueCap } : {}),
          ...(Number.isInteger(validated.retainedDepth)
            ? { retainedDepth: validated.retainedDepth } : {}),
          ...(Number.isInteger(validated.retainedCap)
            ? { retainedCap: validated.retainedCap } : {}),
          ...(Number.isInteger(validated.retainedChars)
            ? { retainedChars: validated.retainedChars } : {}),
          ...(Number.isInteger(validated.retainedCharsCap)
            ? { retainedCharsCap: validated.retainedCharsCap }
            : {}) })
    }
    return validated
  }
  #discoverTimeoutMs() { return clampTimeout(this.options.timeoutMs, 30_000) }
  #chatTimeoutMs() {
    return clampTimeout(this.options.turnTimeoutMs ?? this.options.timeoutMs, 120_000)
  }
  // Human-gate resume (Arena Cloudflare path): the already-open,
  // possibly signed-in tab is primary. When it shows a human
  // verification (or sign-in) gate, MaxRouter WAITS in that same
  // tab — polling only the read-only site-state, never clicking,
  // reloading, navigating or opening another browser/tab — while
  // the owner verifies/signs in once. The moment the tab reports
  // ready, the pending discovery/chat resumes automatically in
  // the same session/profile. Bounded by captchaWaitMs (default
  // 5 minutes); on timeout the exact gate code is reported with
  // dispatchAttempted:false so a later explicit retry resumes.
  #humanGateWaitMs() {
    const raw = this.options.captchaWaitMs
    return Number.isInteger(raw)
      ? Math.min(Math.max(raw, 1_000), 900_000) : 300_000
  }
  async #waitForHumanGate({ signal = undefined, operation = "connect",
    initialState = null, initialAuthState = null,
    initialQuotaGate = null } = {}) {
    const budgetMs = this.#humanGateWaitMs()
    const pollMs = Math.min(2_000, Math.max(25, Math.floor(budgetMs / 20)))
    // unknown/loading is only a short grace (content script may be
    // starting); a real challenge/login gate gets the full budget.
    const graceMs = Math.min(budgetMs, 15_000)
    const started = Date.now()
    let state = initialState
    let seenGate = null
    let lastAuthState = EXISTING_BROWSER_AUTH_STATES
      .has(initialAuthState) ? initialAuthState : null
    let lastQuotaGate = EXISTING_BROWSER_QUOTA_GATES
      .has(initialQuotaGate) ? initialQuotaGate : null
    for (;;) {
      signal?.throwIfAborted()
      if (state === null) {
        const reply = await this.#send({ type: "site-state",
          requestId: randomUUID(), siteId: this.siteId }, signal)
        state = reply.state ?? "unknown"
        if (EXISTING_BROWSER_AUTH_STATES.has(reply.authState))
          lastAuthState = reply.authState
        if (EXISTING_BROWSER_QUOTA_GATES.has(reply.quotaGate))
          lastQuotaGate = reply.quotaGate
      }
      if (state === "ready") {
        if (seenGate) this.bugRecord({ operation,
          stage: seenGate === "challenge"
            ? "verification-cleared"
            : seenGate === "terms" ? "terms-cleared" : "login-state",
          outcome: "succeeded", durationMs: Date.now() - started,
          counts: { dispatchCount: 0 },
          ...(seenGate === "challenge" ? { challenge: false } : {}) })
        return { cleared: true, gate: seenGate,
          waitedMs: Date.now() - started }
      }
      if (state === "reload-required")
        // Orphaned content script (extension updated/reloaded
        // under an open tab): waiting cannot clear it, and the
        // exact next step is reloading that one tab.
        throw codedError("BROWSER_TAB_RELOAD_REQUIRED",
          "the website tab was open while the MaxRouter extension "
          + "updated or reloaded, so its content script is "
          + "orphaned; reload that one tab in your already-open "
          + "browser, then reconnect. Nothing was dispatched",
          { innerStage: "content-script-orphaned",
            dispatchAttempted: false, notDispatched: true })
      if (state === "not-open")
        throw codedError("EXISTING_BROWSER_TAB_FAILED",
          "the website tab was closed or navigated away from the "
          + "site while waiting for the human check; reopen it in "
          + "your already-open browser and reconnect",
          { innerStage: "tab-open",
            dispatchAttempted: false, notDispatched: true })
      // A quota gate is not human-clearable in the tab: stop
      // precisely with its exact sub-cause instead of waiting out
      // the grace and then dispatching discovery into the banner.
      if (state === "rate-limited")
        throw codedError("BROWSER_RATE_LIMITED",
          `the usage quota on ${this.site.label} is reached; wait for it to reset or sign in manually in the tab in your already-open browser, then reconnect. Nothing was dispatched`,
          { innerStage: "gate-quota",
            dispatchAttempted: false, notDispatched: true,
            automaticRetry: false,
            ...(lastAuthState ? { authState: lastAuthState } : {}),
            ...(lastQuotaGate ? { quotaGate: lastQuotaGate } : {}) })
      const gate = state === "challenge" ? "challenge"
        : state === "login-required" ? "login"
        : state === "terms-required" ? "terms" : null
      if (gate && seenGate && seenGate !== gate) {
        // Gate transition (e.g. verification cleared, sign-in now
        // showing): record the cleared gate before the new one so
        // the monitor timeline matches ground truth exactly.
        this.bugRecord({ operation,
          stage: seenGate === "challenge"
            ? "verification-cleared"
            : seenGate === "terms" ? "terms-cleared" : "login-state",
          outcome: "succeeded", durationMs: Date.now() - started,
          counts: { dispatchCount: 0 },
          ...(seenGate === "challenge" ? { challenge: false } : {}) })
        seenGate = null
      }
      if (gate && seenGate !== gate) {
        seenGate = gate
        this.bugRecord({ operation,
          stage: gate === "challenge" ? "verification-seen"
            : gate === "terms" ? "terms-seen" : "login-state",
          outcome: "blocked", durationMs: Date.now() - started,
          ...(gate === "login" && lastAuthState
            ? { detail: { authState: lastAuthState } } : {}),
          error: codedError(gate === "challenge"
            ? "BROWSER_CAPTCHA_REQUIRED"
            : gate === "terms" ? "BROWSER_TERMS_REQUIRED"
            : "BROWSER_LOGIN_REQUIRED",
            null, gate === "login" && lastAuthState
              ? { authState: lastAuthState } : {}),
          counts: { dispatchCount: 0 },
          ...(gate === "challenge" ? { challenge: true } : {}) })
      }
      const elapsed = Date.now() - started
      const limit = seenGate ? budgetMs : graceMs
      if (elapsed >= limit) {
        if (!seenGate) return { cleared: false, gate: null,
          state: state ?? "unknown", waitedMs: elapsed }
        throw codedError(seenGate === "challenge"
          ? "BROWSER_CAPTCHA_REQUIRED"
          : seenGate === "terms" ? "BROWSER_TERMS_REQUIRED"
          : "BROWSER_LOGIN_REQUIRED",
          seenGate === "challenge"
            ? `complete the website check yourself in the ${this.site.label} tab in your already-open browser; MaxRouter waited in that same tab and dispatched nothing. Reconnect after verifying and it resumes discovery automatically`
            : seenGate === "terms"
            ? `review and accept the website Terms yourself in the ${this.site.label} tab in your already-open browser; MaxRouter waited in that same tab, never clicked them, and dispatched nothing. Reconnect after accepting and it resumes discovery automatically`
            : `sign in manually in the ${this.site.label} tab in your already-open browser; MaxRouter waited in that same tab and dispatched nothing. Reconnect after signing in and it resumes discovery automatically`,
          { innerStage: seenGate === "challenge" ? "gate-challenge"
              : seenGate === "terms" ? "gate-terms" : "gate-login",
            dispatchAttempted: false, notDispatched: true,
            challengeWaiting: seenGate === "challenge",
            resumable: true, automaticRetry: false,
            ...(seenGate === "login" && lastAuthState
              ? { authState: lastAuthState } : {}) })
      }
      await new Promise((resolve) => {
        // Remove the abort listener when the poll timer wins:
        // a full gate wait polls ~150 times and leaked one
        // listener per poll onto the caller's signal.
        const onAbort = () => { clearTimeout(timer); resolve() }
        const timer = setTimeout(() => {
          signal?.removeEventListener?.("abort", onAbort); resolve()
        }, Math.min(pollMs, limit - elapsed))
        signal?.addEventListener?.("abort", onAbort, { once: true })
      })
      state = null
    }
  }
  // A bounded wait that never saw the tab report ready (state
  // stayed unknown/loading/site-error, no human gate to clear)
  // proves nothing about the tab: resume paths must fail closed
  // here instead of dispatching discovery/chat into an unproven
  // tab (H51-3). Dispatch truth is exact: the wait only polled
  // read-only site-state and the gate stop that preceded it was
  // proven not-dispatched, so nothing was sent.
  #assertHumanGateCleared(watch, operation) {
    if (watch?.cleared) return
    const state = typeof watch?.state === "string"
      ? watch.state : "unknown"
    throw codedError(state === "site-error"
        ? "BROWSER_SITE_ERROR" : "BROWSER_UI_TIMEOUT",
      `the ${this.site.label} tab never reported ready during the `
      + `bounded human-check wait (last state ${state}), so `
      + `${operation} was not dispatched into an unproven tab; `
      + `check that tab in your already-open browser, let it finish `
      + `loading and sign in manually if it asks, then retry. `
      + `Nothing was dispatched`,
      { innerStage: state === "site-error"
          ? "unexpected-error" : "tab-message",
        dispatchAttempted: false, notDispatched: true,
        automaticRetry: false, resumable: true, tabState: state,
        nextStep: "check-site-tab-manually" })
  }
  #isHumanGateError(error) {
    const code = String(error?.message || "").split(":", 1)[0]
    return (code === "BROWSER_CAPTCHA_REQUIRED"
      || code === "BROWSER_LOGIN_REQUIRED"
      || code === "BROWSER_TERMS_REQUIRED")
      && error?.dispatchAttempted !== true
  }
  // Started+terminal particles under one flowKey, like the
  // isolated runtime; nested inside connect/chat they share that
  // action's flow instead of minting a competing key.
  #bugOperation(base, operation, options = {}) {
    return recordBugOperation(
      async (event) => this.bugRecord(event), base, operation, options)
  }
  async #discover(signal = undefined) {
    this.discoveryStartedAt = Date.now()
    try {
      return await this.#bugOperation({ operation: "discovery", stage: "catalogue",
        retry: { dispatched: false } }, async () => {
        try { return await this.#discoverInner(signal) }
        catch (error) {
          // Gate appeared (or was already up) in the same tab:
          // wait for the human once, then resume discovery once.
          // Discovery dispatches nothing, so this is never a
          // message resend.
          if (!this.#isHumanGateError(error)) throw error
          const watch = await this.#waitForHumanGate({ signal,
            operation: "discovery",
            initialAuthState: error?.authState ?? null })
          try { this.#assertHumanGateCleared(watch, "discovery") }
          catch (unproven) {
            this.noteDiscoveryError(unproven); throw unproven
          }
          return this.#discoverInner(signal)
        }
      },
        { resultStage: () => "catalogue-complete",
          resultCounts: (rows) => ({ models: rows?.size ?? 0 }) })
    } finally { this.discoveryStartedAt = null }
  }
  async #discoverInner(signal = undefined) {
    let rows
    try {
      const response = await this.#send({
        type: "discover-models", requestId: randomUUID(),
        siteId: this.siteId, timeoutMs: this.#discoverTimeoutMs()
      }, signal)
      rows = new Map()
      const scope = IDENTITY_SCOPE[this.siteId]
      for (const model of response.models) {
        let identity
        try {
          identity = createModelIdentity({ site: this.siteId, ...scope,
            value: model.value, name: model.label })
        } catch { continue }
        const row = Object.freeze({
          id: identity.id,
          name: model.label.trim(),
          value: model.value,
          identity: Object.freeze({
            site: identity.site, mode: identity.mode,
            modality: identity.modality, provider: identity.provider,
            value: identity.value
          }),
          kind: identity.kind
        })
        const existing = rows.get(row.id)
        // Any duplicate identity fails closed (H85-5), exact
        // duplicates included: two picker rows claiming one
        // identity cannot prove which row a later selection
        // would land on, and silently collapsing them advertised
        // a clean catalogue over an ambiguous picker. Current
        // content dedupes exact rows itself, so a duplicate
        // reaching here is stale/foreign evidence, not a list.
        if (existing)
          throw codedError("BROWSER_CATALOGUE_AMBIGUOUS",
            "the website picker showed duplicate model identities; check the tab, then refresh models",
            { innerStage: "catalogue-identity",
              dispatchAttempted: false, notDispatched: true })
        rows.set(row.id, row)
      }
      if (!response.models.length)
        throw codedError("BROWSER_CATALOGUE_EMPTY",
          `no selectable models were readable in the ${this.site.label} tab; check it is signed in on the chat page, then refresh models`,
          { innerStage: "catalogue-validate",
            dispatchAttempted: false, notDispatched: true })
      if (!rows.size)
        throw codedError("BROWSER_CATALOGUE_UNAVAILABLE",
          `no readable model identity in the ${this.site.label} tab; check it is signed in on the chat page, then refresh models`,
          { innerStage: "catalogue-identity",
            dispatchAttempted: false, notDispatched: true })
    } catch (error) {
      this.noteDiscoveryError(error)
      throw error
    }
    // Disposed while discovery was in flight: do not resurrect a
    // catalogue (or let a chat proceed to dispatch) afterwards.
    this.#assertUsable("discovery")
    this.catalogue = rows
    this.catalogueAt = Date.now()
    this.discoveryError = null
    return new Map(rows)
  }
  async authorize(mode = "browser", _inlineCookies = undefined, bound = null) {
    let discovered = 0
    return this.#bugOperation({ operation: "connect",
      stage: ["browser", "cookies", "google", "cookie-paste"].includes(mode)
        ? `connect-${mode}` : "connect-invalid",
      retry: { dispatched: false } },
    async () => {
    // Disposed-only here, deliberately not #assertUsable(): an
    // unwired site must still open its tab and allow manual
    // sign-in before failing closed below; #assertUsable would
    // refuse it before the tab ever opens.
    if (this.disposed) throw codedError("BROWSER_RUNTIME_CLOSED",
      "the existing-browser runtime was disposed",
      { innerStage: "runtime-disposed",
        dispatchAttempted: false, notDispatched: true })
    if (bound)
      throw new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser "
        + "mode uses your already-open browser tab and its own session; "
        + "per-account entries belong to the isolated-profile mode")
    if (mode === "cookie-paste" || mode === "cookies")
      throw new Error("EXISTING_BROWSER_COOKIE_PASTE_NOT_USED: existing-browser "
        + "mode never pastes or imports cookies; sign in manually in the "
        + "website tab in your already-open browser instead")
    if (mode === "google")
      throw new Error("EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED: sign in "
        + "manually (including Continue with Google where the site "
        + "offers it) in the website tab in your already-open browser; "
        + "no isolated Google flow is started")
    if (mode !== "browser") throw codedError("INVALID_BROWSER_AUTH_MODE",
      "existing-browser mode accepts only the browser sign-in method",
      { innerStage: "auth-mode",
        dispatchAttempted: false, notDispatched: true })
    return this.#enqueue(async () => {
      if (this.disposed) throw codedError("BROWSER_RUNTIME_CLOSED",
        "the existing-browser runtime was disposed",
        { innerStage: "runtime-disposed",
          dispatchAttempted: false, notDispatched: true })
      const opened = await this.#send({
        type: "open-site", requestId: randomUUID(), siteId: this.siteId
      })
      if (opened.state === "not-open")
        throw codedError("EXISTING_BROWSER_TAB_FAILED",
          "the website tab could not be opened in your already-open browser",
          { innerStage: "tab-open",
            dispatchAttempted: false, notDispatched: true })
      // Signed-in tab primary: if it is behind a human check or
      // sign-in, wait in that same tab for the owner once, then
      // resume discovery automatically — no second browser, no
      // new profile, session preserved in place. For the four
      // fail-closed sites the same tab opens and the same bounded
      // login watch runs (manual sign-in there is the owner's, for
      // mapping), but the predetermined unsupported verdict is the
      // terminal error either way: a gate that never clears must
      // not mask it as login/captcha/terms/quota, and no wait may
      // promise that discovery resumes afterwards.
      let watchNote = opened.state === "ready"
        ? "The tab is open in your already-open browser and reported ready."
        : null
      let gateWatch = null
      if (opened.state !== "ready") {
        try {
          const watch = gateWatch
            = await this.#waitForHumanGate({ operation: "connect",
            initialState: opened.state ?? "unknown",
            initialAuthState: opened.authState ?? null,
            initialQuotaGate: opened.quotaGate ?? null })
          watchNote = watch.cleared
            ? "The tab is open in your already-open browser and the manual sign-in/check watch cleared."
            : `The tab is open in your already-open browser; its state stayed ${opened.state ?? "unknown"} through the bounded watch.`
        } catch (error) {
          const gateCode = String(error?.message || "").split(":", 1)[0]
          if (this.supported || !["BROWSER_LOGIN_REQUIRED",
            "BROWSER_CAPTCHA_REQUIRED", "BROWSER_TERMS_REQUIRED",
            "BROWSER_RATE_LIMITED"].includes(gateCode)) throw error
          throw failClosedSiteError(this.siteId, "connect", "existing-browser", {
            messageSuffix: `The tab is open in your already-open browser and the bounded manual sign-in/check watch ended at ${gateCode}; that gate is not the blocker and clearing it would not enable discovery or chat.`,
            observedGateCode: gateCode,
            ...(error?.authState ? { authState: error.authState } : {}),
            ...(error?.quotaGate ? { quotaGate: error.quotaGate } : {})
          })
        }
      }
      if (!this.supported)
        throw failClosedSiteError(this.siteId, "connect", "existing-browser", {
          messageSuffix: watchNote
        })
      // Supported site whose tab never reported ready through the
      // bounded watch: discovery must not dispatch into the
      // unproven tab (H51-3). The unsupported verdict above stays
      // terminal for unwired sites, where nothing dispatches anyway.
      if (opened.state !== "ready" && gateWatch
        && !gateWatch.cleared)
        this.#assertHumanGateCleared(gateWatch, "discovery")
      const models = await this.#discover()
      discovered = models.size
      const credential = {
        type: "success",
        access: this.profileId,
        refresh: `browser:${this.siteId}:existing-browser`,
        expires: Date.now() + 10 * 365 * 24 * 3600 * 1000,
        method: "existing-browser"
      }
      // Host flow shape ({url, instructions, method:"auto", callback})
      // carrying the credential fields, so both the host's callback
      // contract and a direct credential read work. The callback
      // resolves the clean credential only.
      return {
        ...credential,
        method: "auto",
        url: this.site.url,
        instructions: `${this.site.label} is open as a tab in your `
          + "already-open Chrome/Edge and "
          + `${models.size} model${models.size === 1 ? "" : "s"} `
          + "were discovered in the background and listed in the host "
          + "automatically; there is no Confirm tab to click. "
          + "Sign-in and any website check stay manual in that tab; "
          + "no cookie paste is used and no cookie is read or stored.",
        callback: async () => ({ ...credential })
      }
    })
    }, { resultCounts: () => ({ models: discovered }) })
  }
  async models(profile, signal = undefined, options = {}) {
    try {
      this.#assertUsable("discovery")
      this.#assertProfile(profile)
      signal?.throwIfAborted()
    } catch (error) {
      this.bugRecord({ operation: "discovery", stage: "catalogue",
        outcome: "failed", durationMs: 0, error,
        retry: { dispatched: false } })
      throw error
    }
    if (this.#freshCatalogue() && !options?.forceRefresh)
      return new Map(this.catalogue)
    try {
      return this.#enqueue(async () => {
        this.#assertUsable("discovery")
        signal?.throwIfAborted()
        if (this.#freshCatalogue() && !options?.forceRefresh)
          return new Map(this.catalogue)
        return this.#discover(signal)
      }, signal)
    } catch (error) {
      // Queue-full / already-aborted refusal before discovery
      // started: still a recorded discovery failure.
      this.bugRecord({ operation: "discovery", stage: "catalogue",
        outcome: "failed", durationMs: 0, error,
        retry: { dispatched: false } })
      throw error
    }
  }
  #findModel(rows, modelId) {
    if (!rows) return null
    const direct = rows.get(modelId)
    if (direct) return direct
    const byValue = [...rows.values()].filter((row) =>
      row.value === modelId
      || (() => { try { return legacyModelId(row.value) === modelId } catch { return false } })())
    if (byValue.length === 1) return byValue[0]
    const byName = [...rows.values()].filter((row) => row.name === modelId)
    return byName.length === 1 ? byName[0] : null
  }
  async chatTurn(profile, body, signal = undefined, scope = {}) {
    // Canonical bug-monitor particles for this chat, like the
    // isolated runtime: a started event plus exactly one terminal
    // event under one flowKey, with the exact model identity and
    // dispatch truth. The extension owns the in-tab steps, so no
    // composer/dispatch/busy particles are invented here.
    let phase = "validate"
    let resolvedModel = null
    let cachedTurn = false
    // Set inside the serialized section when this turn rolls the
    // tab onto a fresh thread; the outer catch uses it to mark the
    // tab thread unproven after a proven not-dispatched failure
    // (the New Chat click may already have emptied the thread).
    let rolloverAttempted = false
    let presentedHistoryHash = null
    const presentedModel = {
      id: typeof body?.model === "string" ? body.model : null }
    return recordBugOperation(async (event) => {
      const terminalError = event.outcome !== "started" && event.error
      const code = String(event.error?.message || "").split(":", 1)[0]
      // Bridge reply lost/unreadable after the chat send began:
      // the turn may already be in the tab (quarantined below), so
      // the terminal particle is uncertain/unsafe, not a plain
      // failure. Proven not-dispatched and named human stops keep
      // their exact outcome.
      const uncertainSend = terminalError && phase === "chat-send"
        && event.retry?.dispatched == null
        && /^EXISTING_BROWSER_(?:FAILED|RESPONSE_INVALID|STATE_UNKNOWN|MESSAGE_TOO_LARGE|IPC_)/.test(code)
      // A quarantined identical retry dispatched nothing itself,
      // but the original turn may already be in the tab: the
      // particle is uncertain/unsafe with dispatchCount 0, never
      // a plain failure implying a fresh resend is safe.
      const quarantinedRetry = terminalError && phase === "quarantine"
      this.bugRecord({
        ...event, site: this.siteId,
        ...(quarantinedRetry
          ? { outcome: "uncertain",
              retry: { ...event.retry, dispatched: true, safety: "unsafe" },
              counts: { ...event.counts, dispatchCount: 0 } }
          : uncertainSend
          ? { outcome: "uncertain",
              retry: { ...event.retry, safety: "unsafe" } }
          : terminalError && phase !== "chat-send"
              && event.retry?.dispatched == null
            ? { retry: { ...event.retry, dispatched: false },
                counts: { ...event.counts, dispatchCount: 0 } }
            : {})
      })
    }, { operation: "chat", stage: "chat-turn", model: presentedModel,
      counts: { messageCount: Array.isArray(body?.messages)
        ? body.messages.length : 0 },
      retry: { dispatched: null } },
    async () => {
    this.#assertUsable("chat")
    this.#assertProfile(profile)
    if (!body || typeof body !== "object" || Array.isArray(body)
      || !Array.isArray(body.messages) || !body.messages.length)
      throw codedError("INVALID_MESSAGES",
        "the request carries no messages array",
        { innerStage: "request-messages", field: "prompt",
          dispatchAttempted: false, notDispatched: true })
    if (typeof body.model !== "string" || !body.model)
      throw codedError("BROWSER_MODEL_REQUIRED",
        "the request names no model",
        { innerStage: "request-model", field: "model",
          dispatchAttempted: false, notDispatched: true })
    // This runtime returns answer text only: host tools, a required
    // tool choice and routing metadata have no in-tab implementation
    // and must fail closed, never be silently dropped while the
    // turn is dispatched as plain chat.
    if ((body.tools !== undefined
        && (!Array.isArray(body.tools) || body.tools.length))
      || body.functions !== undefined || body.function_call !== undefined
      || (body.tool_choice !== undefined && body.tool_choice !== "auto"
        && body.tool_choice !== "none"))
      throw codedError("BROWSER_TOOL_CALL_NOT_ALLOWED",
        "existing-browser mode returns answer text only and cannot run the tool-marker bridge; remove tools or use the isolated browser mode. Nothing was dispatched",
        { innerStage: "request-parameter",
          dispatchAttempted: false, notDispatched: true })
    if (body.metadata !== undefined)
      throw codedError("BROWSER_UNSUPPORTED_PARAMETER",
        "routing metadata is not supported in existing-browser mode; nothing was dispatched",
        { innerStage: "request-parameter",
          dispatchAttempted: false, notDispatched: true })
    // Every presented message is validated and accounted for:
    // system/developer/prior turns seed or must match the tab
    // thread (decided inside the serialized section); none is
    // silently dropped while only the final turn is dispatched.
    const normalized = normalizeExistingMessages(body.messages)
    const last = normalized.at(-1)
    if (last.role !== "user")
      throw codedError("BROWSER_USER_TURN_REQUIRED",
        "the final message must be a user turn",
        { innerStage: "request-user-turn",
          dispatchAttempted: false, notDispatched: true })
    let prompt = last.content
    if (!prompt.trim())
      throw codedError("BROWSER_USER_TURN_REQUIRED",
        "the final user turn is empty",
        { innerStage: "request-user-turn",
          dispatchAttempted: false, notDispatched: true })
    // Scoped identity is a host-supplied session/conversation key.
    // Magpie's no-session shape (sessionID "") arrives unscoped:
    // model-test probes and gateway checks carry no identity that
    // could prove a turn is a retry of an earlier one, so unscoped
    // fresh starts always dispatch live (below) instead of serving
    // a cached reply or conflicting with a stale thread.
    const scopedId = scope?.conversationId ?? scope?.key
      ?? body.conversation_id ?? null
    const presentedAgent = typeof scope?.agent === "string"
      ? scope.agent : ""
    const conversationId = scopedId ?? this.conversationId
    // No assistant history = fresh start (host model-test probes,
    // a new Magpie session's first turn), mirroring the isolated
    // runtime's freshStart: it rolls the one tab onto a fresh
    // thread instead of conflicting with the previous conversation.
    const freshStart = !normalized
      .some((message) => message.role === "assistant")
    if (typeof conversationId !== "string" || !CONVERSATION_KEY.test(conversationId))
      throw invalidConversationError("conversation_id")
    if (this.#isClosedConversation(conversationId)
      && conversationId !== this.conversationId)
      throw codedError("BROWSER_CONVERSATION_CLOSED",
        "this conversation was closed; start a new conversation. Nothing was dispatched",
        { innerStage: "conversation-closed",
          dispatchAttempted: false, notDispatched: true })
    // Saturated tombstone/quarantine stores fail closed for any ID
    // they cannot prove is live: an evicted entry must never let a
    // closed conversation reopen or an uncertain turn redispatch.
    if (this.closedSaturated
      && conversationId !== this.conversationId
      && conversationId !== this.activeConversationId
      && conversationId !== this.establishedConversationId)
      throw codedError("BROWSER_CONVERSATION_CLOSED",
        "the closed-conversation record is saturated; start a new "
        + "runtime session instead of reusing an unverifiable "
        + "conversation ID. Nothing was dispatched",
        { innerStage: "closed-saturated",
            dispatchAttempted: false, notDispatched: true })
    if (this.quarantineSaturated)
      throw codedError("BROWSER_TURN_UNCERTAIN",
        "the uncertain-turn quarantine is saturated; inspect the "
        + "website tab and start a new runtime session before "
        + "sending again. Nothing was dispatched",
        { innerStage: "quarantine-saturated",
            dispatchAttempted: false, notDispatched: true,
            automaticRetry: false })
    // One tab holds one conversation, but a different conversation
    // is not refused here: same-site turns serialize on the bounded
    // queue below, and inside that serialized section a fresh
    // session rolls the tab onto a fresh thread (proven empty in
    // the tab before dispatch) instead of conflicting with the
    // stale lock or mixing into the previous thread. Refusing
    // pre-queue made every concurrent Test-models probe and every
    // new Magpie session fail BROWSER_CONVERSATION_CONFLICT while
    // the previous thread merely existed (owner export 2026-12-25).
    // Identical-turn identity for the uncertain quarantine: exact
    // site/conversation/history, hash only, deliberately WITHOUT
    // the model. A possibly-dispatched turn stays quarantined
    // under every model name/alias and after an explicit model
    // switch inside the same conversation (cycle-10 B2); only a
    // retry that extends the history is a new deliberate turn,
    // not a replay. A successful turn stores no quarantine entry,
    // so legitimate model switches are unaffected.
    const turnKey = createHash("sha256")
      .update(JSON.stringify({ site: this.siteId, conversationId,
        messages: normalized })).digest("hex")
    const assertNotClosed = () => {
      if (this.#isClosedConversation(conversationId)
        && conversationId !== this.conversationId)
        throw codedError("BROWSER_CONVERSATION_CLOSED",
          "this conversation was closed before the turn dispatched; "
          + "nothing was sent",
          { innerStage: "conversation-closed",
            dispatchAttempted: false, notDispatched: true })
    }
    // Name this turn's owner from acceptance (queued) until it
    // settles, so a foreign close cannot tombstone a first turn
    // that has no established record yet (H60-2). Registration is
    // synchronous with the closed/saturated checks above: no
    // close can interleave between them and this record.
    this.#notePendingTurn(conversationId, presentedAgent)
    try {
    return await this.#enqueue(async () => {
     this.inFlightConversationId = conversationId
     try {
      this.#assertUsable("chat")
      signal?.throwIfAborted()
      // Closed while queued behind another turn: never dispatch.
      assertNotClosed()
      // A claimed conversation identity owned by a different agent
      // scope is never served its cached answer, never continued,
      // and never rolled over from under its owner (H51-1).
      // Unscoped turns claim no identity: they never serve the
      // cache (below) and a foreign established thread is rolled
      // over fresh instead of continued.
      if (scopedId !== null) {
        const owner = this.#conversationOwner(conversationId,
          presentedAgent)
        if (owner !== null && owner !== presentedAgent) {
          phase = "validate"
          throw codedError("BROWSER_CONVERSATION_CONFLICT",
            "this conversation belongs to a different agent scope; "
            + "its cached answer and tab thread are never served to "
            + "another scope. Start a new conversation under your "
            + "own session identity. Nothing was dispatched",
            { innerStage: "conflict-agent-mismatch",
              dispatchAttempted: false, notDispatched: true,
              nextStep: "start-new-conversation" })
        }
      }
      // Checked inside the serialized section: a concurrent
      // identical retry queued behind the uncertain turn is
      // quarantined too, never redispatched.
      const quarantined = this.uncertainTurns.get(turnKey)
      if (quarantined) {
        phase = "quarantine"
        throw codedError(quarantined.code,
          "an identical retry of a turn that may already have been sent in the website tab is quarantined and will not be redispatched; inspect the tab, then send a new deliberate message",
          { innerStage: "quarantine-retry",
            dispatchAttempted: true, automaticRetry: false })
      }
      phase = "discover"
      // A stale catalogue never proves the model still exists:
      // past the TTL, rediscover before resolving the row.
      let row = this.#findModel(this.#freshCatalogue(), body.model)
      if (!row) row = this.#findModel(await this.#discover(signal), body.model)
      if (!row) throw codedError("BROWSER_MODEL_UNAVAILABLE",
        "the presented model is not in the discovered catalogue; refresh models and choose a listed model. Nothing was dispatched",
        { innerStage: "catalogue-lookup", field: "model",
          dispatchAttempted: false, notDispatched: true })
      // Re-check the (model-independent) quarantine after
      // discovery, before anything is sent.
      const canonicalQuarantine = this.uncertainTurns.get(turnKey)
      if (canonicalQuarantine) {
        phase = "quarantine"
        throw codedError(canonicalQuarantine.code,
          "an identical retry of a turn that may already have been sent in the website tab is quarantined and will not be redispatched; inspect the tab, then send a new deliberate message",
          { innerStage: "quarantine-retry",
            dispatchAttempted: true, automaticRetry: false })
      }
      const identityScope = IDENTITY_SCOPE[this.siteId]
      resolvedModel = { id: row.id, label: row.name,
        mode: identityScope.mode, modality: identityScope.modality,
        provider: identityScope.provider,
        section: this.siteId === "arena" ? "text" : null }
      signal?.throwIfAborted()
      // Dispose/close may have landed during discovery: re-check
      // immediately before dispatch, while not-dispatched is still
      // provable, so the turn is neither sent nor quarantined.
      this.#assertUsable("chat")
      assertNotClosed()
      // History accounting against the established tab thread.
      // Exactly one of: exact scoped retry (cached, labelled, no
      // dispatch), exact continuation (only the new turn sent into
      // the same thread), fresh-thread rollover (fresh session,
      // model-test probe, or re-asked initial turn: the extension
      // proves a fresh empty thread in the tab before dispatch),
      // or a precise conflict for a divergent history presented
      // under the same session identity. Nothing mixes threads.
      phase = "validate"
      const presentedKeys = messageKeys(normalized)
      let historyKeys = presentedKeys
      let freshConversation = false
      const establishedRaw = this.establishedHistory?.conversationId
        === conversationId ? this.establishedHistory : null
      const established = establishedRaw
        && typeof establishedRaw.agent === "string"
        && establishedRaw.agent !== presentedAgent
        ? null : establishedRaw
      const rollover = () => {
        freshConversation = true
        prompt = normalized.length > 1
          ? seedTranscript(normalized) : last.content
        historyKeys = presentedKeys
      }
      if (established
        && sameMessageKeys(presentedKeys, established.keys)) {
        if (scopedId !== null && row.id === established.modelId) {
          // Exact retry under the same session identity and model:
          // the proven answer is served from cache, labelled as
          // cached with dispatchCount 0, never resent.
          cachedTurn = true
          phase = "cache"
          return { text: established.answerText, conversationId,
            toolCall: null, cached: true, dispatchCount: 0 }
        }
        // Identical initial turn under a different model (the
        // Test-models batch) or with no session identity to prove
        // it is a retry: a fresh start, dispatched live in a fresh
        // thread. Serving the cache here masqueraded as a live
        // model-test pass, and conflicting bricked every other
        // model (owner export 2026-12-25: 14 conflicts, 2 cached).
        rollover()
      } else if (established) {
        const expectedPrefix = [...established.keys, established.answerKey]
        if (presentedKeys.length === expectedPrefix.length + 1
          && sameMessageKeys(presentedKeys.slice(0, -1), expectedPrefix)) {
          prompt = last.content
        } else if (normalized.length === 1) {
          // Hosts that send only the new turn continue the thread;
          // the synthetic history keeps later full-history
          // presentations matching exactly.
          prompt = last.content
          historyKeys = [...expectedPrefix, presentedKeys[0]]
        } else if (normalized.length === 2
          && ["system", "developer"].includes(normalized[0].role)
          && established.systemKey === presentedKeys[0]) {
          prompt = last.content
          historyKeys = [...expectedPrefix, presentedKeys[1]]
        } else if (freshStart) {
          // Same session identity, restarted initial history (no
          // assistant turn presented): a fresh start under a
          // reused key, rolled over like the isolated runtime.
          rollover()
        } else {
          throw codedError("BROWSER_CONVERSATION_CONFLICT",
            "the presented history does not match the conversation already in this tab; start a new session for a different history. Nothing was dispatched",
            { innerStage: "conflict-history-mismatch",
              dispatchAttempted: false, notDispatched: true })
        }
      } else if (this.tabThreadUnknown && !freshStart) {
        // A previous rollover did not complete, so the tab thread
        // is unproven: seeding/continuing would guess. A fresh
        // start re-proves the empty thread; anything else refuses
        // precisely instead of mixing histories.
        throw codedError("BROWSER_CONVERSATION_CONFLICT",
          "the tab thread could not be proven after a fresh-thread rollover; start a new session so a fresh thread can be proven before dispatch. Nothing was dispatched",
          { dispatchAttempted: false, notDispatched: true,
            innerStage: "conflict-thread-unproven" })
      } else if ([...this.uncertainTurns.values()]
        .some((entry) => entry.conversationId === conversationId)
        && !freshStart) {
        // The tab already holds the uncertain turn; a new
        // deliberate message continues that thread with only its
        // own text, never a reseeded transcript.
        prompt = last.content
      } else {
        // Fresh session, first turn, or fresh start after an
        // uncertain/unknown thread: prove a fresh thread in the
        // tab, then dispatch (seeding presented history as a
        // transcript when there is more than the final turn).
        rollover()
      }
      {
        // Neither a fresh-thread rollover nor a same-conversation
        // continuation (including after switching model) is a
        // resend path: an identical history that may already have
        // been dispatched stays quarantined across model and
        // session changes, exactly like the isolated runtime's
        // model-independent uncertain guard. A history-extending
        // deliberate message hashes differently and still sends.
        const historyHash = createHash("sha256")
          .update(JSON.stringify(presentedKeys)).digest("hex")
        const uncertainSameHistory = [...this.uncertainTurns.values()]
          .find((entry) => entry.historyHash === historyHash
            && (freshConversation
              || entry.conversationId === conversationId))
        if (uncertainSameHistory) {
          phase = "quarantine"
          throw codedError(uncertainSameHistory.code,
            "an identical turn may already have been sent in the website tab and is quarantined across model/session changes; it will not be redispatched. Inspect the tab, then send a new deliberate message",
            { innerStage: "quarantine-retry",
              dispatchAttempted: true, automaticRetry: false })
        }
      }
      if (prompt.length > EXISTING_BROWSER_LIMITS.promptChars)
        throw codedError("BROWSER_TRANSCRIPT_TOO_LARGE",
          `the turn (with its system/history seed) exceeds ${EXISTING_BROWSER_LIMITS.promptChars} characters; shorten it or start a new conversation. Nothing was dispatched`,
          { innerStage: "request-transcript",
            dispatchAttempted: false, notDispatched: true })
      phase = "chat-send"
      this.activeConversationId = conversationId
      presentedHistoryHash = createHash("sha256")
        .update(JSON.stringify(presentedKeys)).digest("hex")
      if (freshConversation) {
        // Retire the previous thread's proof before the rollover
        // attempt: once the tab may have been emptied, no later
        // continuation may claim the old thread is still there.
        rolloverAttempted = true
        if (this.establishedHistory
          && this.establishedHistory.conversationId !== conversationId)
          this.poolEntries
            .delete(this.establishedHistory.conversationId)
        this.establishedConversationId = null
        this.establishedHistory = null
      }
      const sendTurn = () => this.#send({
        type: "chat-turn", requestId: randomUUID(), siteId: this.siteId,
        model: { label: row.name, value: row.value },
        prompt, timeoutMs: this.#chatTimeoutMs(),
        ...(freshConversation ? { freshConversation: true } : {})
      }, signal)
      let response
      try { response = await sendTurn() }
      catch (error) {
        // Resume only on PROVEN not-dispatched gate stops: the
        // prompt never reached the site, the human verifies once
        // in the same tab, then the same turn is sent exactly
        // once. Uncertain/dispatched turns are never resent.
        if (!this.#isHumanGateError(error)
          || error?.notDispatched !== true) throw error
        const watch = await this.#waitForHumanGate(
          { signal, operation: "chat" })
        // Never redispatch into a tab that never reported ready:
        // the original gate stop was proven not-dispatched, so
        // failing here keeps dispatch truth exact (H51-3).
        this.#assertHumanGateCleared(watch, "the chat turn")
        signal?.throwIfAborted()
        this.#assertUsable("chat")
        assertNotClosed()
        response = await sendTurn()
      }
      const text = response.text.trim()
      if (!text) throw codedError("BROWSER_SITE_ERROR",
        "the website tab returned an empty answer; inspect it before sending again",
        { innerStage: "answer-empty",
          dispatchAttempted: true, automaticRetry: false })
      // Closed while the dispatched turn was in flight: the answer
      // is still returned, but the closed conversation is not
      // resurrected as the tab's established thread.
      if (!this.disposed && !this.#isClosedConversation(conversationId)) {
        this.tabThreadUnknown = false
        this.establishedConversationId = conversationId
        this.establishedHistory = {
          conversationId, keys: historyKeys,
          answerKey: messageKeys([{ role: "assistant", content: text }])[0],
          answerText: text, modelId: row.id, agent: presentedAgent,
          systemKey: ["system", "developer"].includes(normalized[0].role)
            ? presentedKeys[0]
            : (established?.systemKey ?? null)
        }
        this.poolEntries.set(conversationId, {
          id: conversationId, model: body.model,
          lastUsed: Date.now(),
          agent: presentedAgent
        })
      }
      return { text, conversationId, toolCall: null,
        cached: false, dispatchCount: 1 }
     } finally {
       if (this.inFlightConversationId === conversationId)
         this.inFlightConversationId = null
       // Settlement of a turn closed mid-flight releases the tab
       // lock closeConversation deliberately kept (see there).
       if (this.#isClosedConversation(conversationId)) {
         if (this.activeConversationId === conversationId)
           this.activeConversationId = null
         if (this.establishedConversationId === conversationId)
           this.establishedConversationId = null
         if (this.establishedHistory?.conversationId === conversationId)
           this.establishedHistory = null
       }
     }
    }, signal)
    } catch (error) {
      // Quarantine an uncertain dispatched turn: dispatch was
      // attempted, or the chat-send outcome is unknown (IPC
      // timeout, invalid response, extension silence) so the turn
      // may already be in the tab. Proven not-dispatched failures
      // (explicit dispatched:false, validation, bridge-not-connected
      // and other never-sent codes) stay retryable.
      const code = String(error?.message || "").split(":", 1)[0]
      // MESSAGE_TOO_LARGE is deliberately absent: proven
      // pre-dispatch oversize carries notDispatched/dispatchAttempted
      // false (stamped at the raise site), while an unstamped or
      // post-dispatch oversize in chat-send is uncertain and must
      // quarantine instead of inviting a duplicate resend.
      const neverSent = /^(EXISTING_BROWSER_(NOT_CONNECTED|NOT_SET_UP|UNAUTHORIZED|COMMAND_INVALID|SITE_INVALID|SITE_UNSUPPORTED|ACCOUNT_UNSUPPORTED|COOKIE_PASTE_NOT_USED)|INVALID_MESSAGES|INVALID_BROWSER_AUTH_MODE|BROWSER_RUNTIME_CLOSED|BROWSER_CONVERSATION_CLOSED|BROWSER_SESSION_CAPACITY|BROWSER_OPERATION_CANCELLED)$/
        .test(code) || error?.name === "AbortError"
      const uncertain = error?.dispatchAttempted === true
        || (phase === "chat-send" && error?.dispatchAttempted !== false
          && !error?.notDispatched && !neverSent)
      // Proven not-dispatched and no earlier dispatched turn in
      // this conversation: the tab thread was never started, so
      // another scope must not conflict with a phantom lock.
      if ((error?.notDispatched === true
          || error?.dispatchAttempted === false)
        && this.activeConversationId === conversationId
        && this.establishedConversationId !== conversationId)
        this.activeConversationId = null
      // Proven not-dispatched rollover failure: the fresh-thread
      // click may already have emptied the tab, so the thread is
      // unproven until a fresh start re-proves it (chatTurn). An
      // uncertain rollover instead quarantines below and a new
      // deliberate message may still continue that thread.
      if (rolloverAttempted && !uncertain
        && (error?.notDispatched === true
          || error?.dispatchAttempted === false))
        this.tabThreadUnknown = true
      // A deliberate close ends the quarantine (see
      // closeConversation), including one that landed mid-flight.
      if (uncertain && !this.#isClosedConversation(conversationId)
        && !this.uncertainTurns.has(turnKey)) {
        if (this.uncertainTurns.size >= UNCERTAIN_TURN_MAX)
          // Never evict an older quarantine to store this one:
          // saturation fails every later turn closed instead.
          this.quarantineSaturated = true
        else this.uncertainTurns.set(turnKey,
          { conversationId, agent: presentedAgent,
          // History hash only: the identical presented history
          // stays quarantined across model/session rollover.
          historyHash: presentedHistoryHash,
          code: /^BROWSER_[A-Z][A-Z0-9_]{2,63}$/.test(code)
            ? code : "BROWSER_TURN_UNCERTAIN" })
      }
      throw error
    } finally {
      this.#clearPendingTurn(conversationId, presentedAgent)
    }
    }, { resultStage: () => cachedTurn ? "chat-cached" : "chat-complete",
      resultCounts: () => ({ dispatchCount: cachedTurn ? 0 : 1 }),
      resultModel: () => resolvedModel ?? presentedModel })
  }
}
