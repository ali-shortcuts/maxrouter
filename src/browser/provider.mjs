import { randomUUID } from "node:crypto"
import { BrowserRuntime, profileOf } from "./runtime.mjs"
import {
  EXISTING_BROWSER_CHAT_SITES, EXISTING_BROWSER_PROFILE_ID,
  ExistingBrowserRuntime
} from "./existing-browser.mjs"
export { ExistingBrowserRuntime }
import { parseSiteCookies, siteCookieMap } from "./cookies.mjs"
import { siteById, SITE_SURFACES, failClosedSiteDetail, failClosedSiteError } from "./sites.mjs"
import { readBridgeBody } from "./request-body.mjs"
import { optionsForSite } from "./config.mjs"
import { existingBrowserEnabled } from "./options.mjs"
import { conversationScope, stripScopeHeaders, setScopeHeader, claimScopeHeaders, forgetScopeClaim, preserveSiblingScopeHeaders, CONVERSATION_HEADER, AGENT_HEADER, validConversationKey, digest, agentLabelOf } from "./conversations.mjs"
import { createModelIdentity, legacyModelId, classifyModelId, matchesLegacyModelId, arenaToolClaimEligible, classifyModelLabel, stripCapabilitySuffix, boundedDisplayText, KNOWN_SITE_IDS } from "./model-identity.mjs"
import { validateCompactionRecord } from "./compaction.mjs"
import { MAX_CLAIM_TTL_MS, CLAIM_CLOCK_SKEW_MS, activeToolOptIn, combinedClaimFlags } from "./model-tests.mjs"
import { readModelTestClaims } from "./claim-store.mjs"
import { normalizeToolRequest } from "./tool-calls.mjs"
import { createAccountModelIdentity, parseAccountModelId } from "./account-routing.mjs"
import { normalizeAccountLabel } from "./accounts.mjs"
import { validProfileId } from "./profiles.mjs"
import { NETWORK_FAILURE_CODES, networkFailureMessage } from "./network-errors.mjs"
import { classifyBugError, recordBugEvent } from "./bug-monitor.mjs"

const DUMMY_BASE = "https://multiverse-browser.invalid/v1"
const CODES = new Set([
  "BROWSER_CANCELLED",
  "BROWSER_SIGN_IN_CANCELLED", "BROWSER_SIGN_IN_TIMEOUT", "BROWSER_LAUNCH_FAILED", "BROWSER_SIGN_IN_FAILED", "BROWSER_CONNECTIONS_BUSY",
  "BROWSER_GOOGLE_NOT_AVAILABLE", "BROWSER_CONNECTIONS_CLEANUP_PENDING",
  "BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED", "BROWSER_SITE_UNAVAILABLE", "BROWSER_NAVIGATION_TIMEOUT", "BROWSER_NAVIGATION_FAILED",
  // Precise local-network classes (proxy tunnel/connect, TLS, DNS,
  // refused/reset/timeout/unreachable/protocol): never collapsed to
  // the generic navigation failure.
  ...NETWORK_FAILURE_CODES,
  "BROWSER_SESSION_TAB_CLOSED", "BROWSER_RUNTIME_CLOSED", "BROWSER_SIGN_IN_IN_PROGRESS", "BROWSER_PROFILE_UNAVAILABLE", "BROWSER_MAPPING_REQUIRED", "BROWSER_LAYOUT_CHANGED", "BROWSER_UI_TIMEOUT", "BROWSER_CONTROL_OBSTRUCTED", "BROWSER_LOGIN_REQUIRED", "BROWSER_TEXT_ONLY",
  "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED", "COOKIE_IMPORT_NAME_REQUIRED", "COOKIE_IMPORT_INVALID",
  "COOKIE_IMPORT_WRONG_SITE", "COOKIE_IMPORT_EXPIRED", "COOKIE_IMPORT_RESTART_REQUIRED",
  "BROWSER_NOT_READY", "BROWSER_RESPONSE_TOO_LARGE", "BROWSER_COMPOSER_MISMATCH", "BROWSER_CONNECTIONS_UNAVAILABLE",
  "BROWSER_CONFIG_INVALID_JSON", "BROWSER_CONFIG_INVALID_SITE", "BROWSER_CONFIG_INVALID_SITES",
  "BROWSER_CONFIG_TOO_LARGE", "BROWSER_CONFIG_UNREADABLE", "BROWSER_CONNECTIONS_INVALID",
  "BROWSER_CONNECTIONS_UNREADABLE", "INVALID_BROWSER_PROFILE", "UNSAFE_BROWSER_PROFILE_DIRECTORY",
  "INVALID_BROWSER_AUTH_MODE", "INVALID_BROWSER_OPTIONS", "BROWSER_ONLY_POLICY",
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_SEND_DISABLED", "BROWSER_CHAT_NOT_EMPTY", "BROWSER_SITE_ERROR", "BROWSER_AMBIGUOUS_RESPONSE",
  "BROWSER_RESPONSE_TIMEOUT", "BROWSER_HOST_TURN_TIMEOUT", "BROWSER_QUEUE_TIMEOUT",
  "BROWSER_MODEL_UNAVAILABLE", "BROWSER_CATALOGUE_UNAVAILABLE",
  "BROWSER_CATALOGUE_AMBIGUOUS", "BROWSER_TRANSCRIPT_TOO_LARGE", "BROWSER_USER_TURN_REQUIRED",
  "BROWSER_MODEL_REQUIRED", "BROWSER_SINGLE_RESPONSE_ONLY", "BROWSER_UNSUPPORTED_PARAMETER", "INVALID_MESSAGES",
  "BROWSER_TOOL_SCHEMA_INVALID", "BROWSER_TOOL_SCHEMA_UNSUPPORTED", "BROWSER_TOOL_CALL_REQUIRED", "BROWSER_TOOL_CALL_INVALID", "BROWSER_TOOL_CALL_NOT_ALLOWED", "BROWSER_TOOL_HISTORY_INVALID", "BROWSER_TOOL_RESULT_INVALID",
  "BROWSER_TOOL_CALL_MULTIPLE", "BROWSER_TOOL_CALL_TOO_LARGE", "BROWSER_TOOL_ARGUMENTS_INVALID", "BROWSER_TOOL_RESULT_TOO_LARGE",
  "BROWSER_INVALID_CONVERSATION", "BROWSER_CONVERSATION_CONFLICT", "BROWSER_CONVERSATION_CLOSED",
  "UNKNOWN_SITE", "INVALID_SELECTORS", "INVALID_MODEL_PICKER", "INVALID_MODEL_ATTRIBUTE", "INVALID_TURN_MODE",
  "INVALID_BROWSER_CHANNEL", "INVALID_BROWSER_EXECUTABLE", "BROWSER_CONFIG_INVALID",
  "BROWSER_CONVERSATION_ID_REQUIRED", "BROWSER_SESSION_CAPACITY", "BROWSER_TURN_UNCERTAIN", "BROWSER_CONVERSATION_BUSY",
  // Stall/checkpoint/preflight codes (lane A wiring of lane 7):
  // precise resumable states, never collapsed to a generic failure.
  "BROWSER_STALL_PAUSED_RESUMABLE", "BROWSER_SWITCH_NOT_EXPLICIT", "BROWSER_SWITCH_TARGET_NOT_READY",
  "BROWSER_SWITCH_SAME_TARGET", "BROWSER_HANDOFF_INVALID", "BROWSER_SESSION_EXPIRED",
  "BROWSER_PREFLIGHT_TAB_CLOSED", "BROWSER_PREFLIGHT_OFF_SITE", "BROWSER_PREFLIGHT_MODEL_MISMATCH",
  "BROWSER_PREFLIGHT_COMPOSER_NOT_READY", "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY", "BROWSER_PREFLIGHT_UNKNOWN",
  "BROWSER_CHECKPOINT_INVALID", "BROWSER_CHECKPOINT_CORRUPT", "BROWSER_CHECKPOINT_NOT_FOUND",
  "BROWSER_CHECKPOINT_EXPIRED", "BROWSER_CHECKPOINT_CAPACITY", "BROWSER_CHECKPOINT_CONFLICT",
  "BROWSER_CHECKPOINT_SITE_MISMATCH", "BROWSER_CHECKPOINT_PROFILE_MISMATCH",
  "BROWSER_CHECKPOINT_MODEL_MISMATCH", "BROWSER_CHECKPOINT_HISTORY_MISMATCH",
  "BROWSER_CHECKPOINT_TERMINAL", "BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
  // WAVE3-1 wiring codes: discovery guard, compaction bounds, chunked
  // tool-result delivery and agent guards surface precisely, never as
  // a generic failure or a silent empty model list.
  "BROWSER_DISCOVERY_WOULD_DISTURB", "BROWSER_CATALOGUE_EMPTY", "BROWSER_CATALOGUE_INCOMPLETE",
  // One-browser window gate: precise switch/budget refusals.
  "ONE_BROWSER_SWITCH_BLOCKED", "ONE_BROWSER_WINDOW_BUDGET",
  "ONE_BROWSER_WINDOW_CLOSE_FAILED", "ONE_BROWSER_TAB_BUDGET",
  "BROWSER_BOUNDS_EXCEEDED", "BROWSER_COMPACTION_SUMMARY_REQUIRED",
  "BROWSER_COMPACTION_SUMMARY_TOO_LARGE", "BROWSER_COMPACTION_INSUFFICIENT",
  "BROWSER_COMPACTION_NOTHING_TO_SUMMARIZE", "BROWSER_COMPACTION_HISTORY_PROOF_FAILED",
  "BROWSER_COMPACTION_CONTINUATION_MISMATCH", "BROWSER_COMPACTION_PENDING_TOOL_CALL_UNPROVABLE",
  "BROWSER_COMPACTION_RECORD_INVALID", "BROWSER_COMPACTION_RECORD_CORRUPT",
  "BROWSER_COMPACTION_BOUNDS_INVALID",
  "BROWSER_COMPACTION_PROOF_FAILED",
  "BROWSER_TOOL_RESULT_CHUNK_INVALID", "BROWSER_TOOL_RESULT_ACK_INVALID",
  "BROWSER_TOOL_RESULT_CHUNK_DUPLICATE", "BROWSER_TOOL_RESULT_MISSING_PARTS",
  "BROWSER_TOOL_RESULT_TOO_LARGE_FOR_CHUNKING", "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
  "BROWSER_TOOL_RESULT_SPILL_INVALID", "BROWSER_TOOL_RESULT_REASSEMBLY_MISMATCH",
  "BROWSER_AGENT_LOOP_GUIDANCE", "BROWSER_AGENT_LOOP_DETECTED",
  "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED", "BROWSER_TOOL_PROSE_ACTION_CLAIM",
  "BROWSER_TOOL_MARKER_DRIFT", "BROWSER_AGENT_GUARD_INVALID_INPUT",
  // WAVE5-18: untrusted local config and unprovable tool-schema
  // keywords are precise refusals, never a generic failure.
  "BROWSER_CONFIG_UNTRUSTED", "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
  "INVALID_BROWSER_ENV_PATH", "BROWSER_CONNECTIONS_UNTRUSTED",
  "BROWSER_TOOL_OPT_IN_INVALID", "BROWSER_TOOL_OPT_IN_REQUIRED", "BROWSER_TOOL_EXISTING_BROWSER_UNSUPPORTED",
  "BROWSER_TOOL_TEST_FAILED", "MODEL_TEST_CLAIM_INVALID",
  "MODEL_TEST_CLAIMS_UNREADABLE", "MODEL_TEST_CLAIMS_UNTRUSTED",
  // Arena routing boundary codes: precise fail-closed section state,
  // never a generic failure or a silent section/model substitution.
  "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED", "ARENA_MODEL_LOCKED",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "ARENA_COMPARISON_NO_NAMED_MODEL",
  "ARENA_ORCHESTRATOR_NO_NAMED_MODEL", "ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION",
  "ARENA_SWITCH_MID_TURN", "ARENA_TURN_IN_PROGRESS",
  "ARENA_SECTION_OUT_OF_SCOPE",
  "ARENA_LOGIN_REQUIRED", "ARENA_RATE_LIMITED", "ARENA_ACCESS_DENIED",
  "ARENA_ROUTING_HINT_CONFLICT", "INVALID_ARENA_ROUTING_HINT",
  "INVALID_ARENA_SECTION", "ARENA_LABEL_CATALOGUE_REQUIRED",
  "ARENA_LABEL_NOT_IN_SECTION", "ARENA_LABEL_SECTION_AMBIGUOUS",
  "ARENA_SECTION_NOT_AGENT_CANDIDATE",
  // Multi-account codes (lane B1): precise account selection states,
  // never a generic failure and never a silent account switch.
  "BROWSER_ACCOUNT_INVALID", "BROWSER_ACCOUNT_NOT_FOUND",
  "BROWSER_ACCOUNT_DISABLED", "ACCOUNT_DISABLED",
  "BROWSER_ACCOUNT_NOT_CONNECTED",
  "BROWSER_ACCOUNT_IDENTITY_REQUIRED", "BROWSER_ACCOUNT_MODEL_MISMATCH",
  "BROWSER_ACCOUNT_PROFILE_NOT_FRESH",
  // Arena section-switcher wiring codes (lane B3).
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_SWITCH_UNCERTAIN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN", "BROWSER_ARENA_SWITCH_CONFLICT",
  "BROWSER_ACCESS_DENIED", "BROWSER_SITE_ERROR",
  // Arena production wiring (round 3): dispatch-guard and lifecycle
  // codes, precise fail-closed states, never generic failures.
  "BROWSER_ARENA_TERMS_REQUIRED", "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
  "BROWSER_ARENA_OBSERVATION_INVALID", "BROWSER_ARENA_DRIVER_INVALID",
  "ARENA_TERMS_HUMAN_CHOICE_REQUIRED", "ARENA_GENERATING_UNPROVEN",
  "ARENA_COMPLETION_UNPROVEN",
  // Existing-browser mode codes: precise bridge/tab states, never a
  // generic failure and never a cookie/session claim.
  "EXISTING_BROWSER_NOT_SET_UP", "EXISTING_BROWSER_NOT_CONNECTED",
  "EXISTING_BROWSER_TIMEOUT", "EXISTING_BROWSER_SITE_INVALID",
  "EXISTING_BROWSER_SITE_UNSUPPORTED",
  "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED",
  "EXISTING_BROWSER_COOKIE_PASTE_NOT_USED",
  "EXISTING_BROWSER_COMMAND_INVALID", "EXISTING_BROWSER_RESPONSE_INVALID",
  "EXISTING_BROWSER_TAB_FAILED", "EXISTING_BROWSER_UNAUTHORIZED",
  "EXISTING_BROWSER_MESSAGE_TOO_LARGE", "EXISTING_BROWSER_FAILED",
  "EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED",
  "EXISTING_BROWSER_EXTENSION_ID_INVALID",
  "EXISTING_BROWSER_HOST_PATH_INVALID",
  // Cycle 58 H57-1: existingBrowser flipped against the session
  // mode pinned at runtime creation; a precise pre-dispatch
  // refusal, never a wrong-session dispatch or generic failure.
  "BROWSER_SESSION_MODE_CHANGED",
  // Extension-side precise states (existing-browser content script).
  "BROWSER_RESPONSE_INVALID", "BROWSER_REQUEST_INVALID",
  "BROWSER_TAB_UNAVAILABLE", "BROWSER_TAB_RELOAD_REQUIRED",
  "BROWSER_TERMS_REQUIRED",
  // Cycle 29 K28-9: precise driver/switcher states that were
  // collapsing to BROWSER_OPERATION_FAILED at this boundary.
  "BROWSER_MODEL_IDENTITY_DRIFT", "BROWSER_COMPOSER_NOT_EMPTY",
  "BROWSER_ARENA_TERMS_GATE", "ARENA_TERMS_GATE",
  "BROWSER_ARENA_SNAPSHOT_INVALID", "BROWSER_ARENA_SECTION_UNKNOWN"
])
/** True only for a precise failure code on the closed allowlist.
 *  Shared with the harness so every host face ranks a precise code
 *  over ambient challenge/cancel flags the same way safeFailure
 *  does, and an arbitrary CODE-shaped string never counts. */
export function isAllowlistedFailureCode(code) {
  return typeof code === "string" && CODES.has(code)
}
// Precise next-step guidance per allowlisted code. Fixed local strings
// only; never page text, selectors, URLs or raw browser messages.
const GUIDANCE = {
  BROWSER_CANCELLED: "The host cancelled or timed out this request; if it had already been dispatched, its completion is still observed and recorded, never replayed.",
  BROWSER_CONVERSATION_BUSY: "A generation is already running in the website tab; wait for it to finish, then send again.",
  BROWSER_TURN_UNCERTAIN: "The previous turn may already have been sent; inspect the website tab before sending anything else. It will not be replayed.",
  BROWSER_CONVERSATION_CLOSED: "That conversation is closed and will not be silently reopened; start a new conversation.",
  BROWSER_CONVERSATION_ID_REQUIRED: "Send the conversation ID from the earlier response so the right tab is reused.",
  BROWSER_CONVERSATION_CONFLICT: "The history or model does not match the open conversation; start a new conversation instead of mixing histories.",
  BROWSER_SESSION_TAB_CLOSED: "Reopen the connection explicitly (Connect website); no browser was restarted automatically.",
  BROWSER_ACCESS_DENIED: "The site refused this browser/network (403), before sign-in: Continue with Google was not reached. The browser window and profile are preserved; finish any ordinary site check manually there, or stop and explicitly reconnect only after normal access returns. Nothing is bypassed or retried automatically, and refreshing models will not retry while this stop is retained. The stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for this site).",
  BROWSER_RATE_LIMITED: "The site rate-limited this session (429). Wait until normal access is restored, then explicitly reconnect (Connect website); do not rotate session, profile or account, do not re-paste cookies, and do not resend. Limits are never bypassed and refreshing models will not retry while this stop is retained.",
  BROWSER_MAPPING_REQUIRED: "This site's chat map is not reviewed yet; browser setup observation and cookie sign-in can establish the session for mapping, but chat stays disabled until the map exists. The stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for this site).",
  ARENA_SECTION_UNMAPPED: "That Arena section has no reviewed signed-in chat map; dispatch stays fail-closed and no section or model was substituted.",
  ARENA_ROUTER_REQUIRES_OWNER_CHOICE: "Auto, Agent and router labels are orchestrator-chosen; only an explicit owner choice may select them, never inference.",
  ARENA_SWITCH_MID_TURN: "Arena section switches happen only between turns and are announced; finish or stop the current turn first. Nothing was dispatched.",
  ARENA_TURN_IN_PROGRESS: "An Arena turn is already generating in this conversation; wait for it to finish or reconcile it from the site tab before sending again. Nothing was dispatched or resent.",
  BROWSER_ARENA_SECTION_UNMAPPED: "That Arena section has no reviewed signed-in section map or driver; the switch was not attempted with guessed selectors and nothing was dispatched.",
  BROWSER_ARENA_WRONG_SECTION: "Arena is showing a different section than this conversation expects; nothing was clicked or dispatched. Check the section in the browser window.",
  BROWSER_ARENA_SECTION_DRIFT: "The Arena section changed unexpectedly; dispatch is blocked and no corrective click was attempted. Check the browser window.",
  ARENA_TERMS_HUMAN_CHOICE_REQUIRED: "Arena is showing its Terms dialog; make that choice yourself in the browser window, then send again. It is never accepted automatically and nothing was dispatched.",
  BROWSER_ARENA_TERMS_REQUIRED: "Arena is showing its Terms dialog; make that choice yourself in the browser window, then send again. It is never accepted automatically and nothing was dispatched.",
  ARENA_GENERATING_UNPROVEN: "Arena generation state could not be proven from the visible controls; nothing was dispatched or resent. Check the browser window.",
  ARENA_COMPLETION_UNPROVEN: "An Arena answer landed without the full completion shape; it was not served as done and nothing was resent. Check the browser window.",
  BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE: "Arena composer side-by-side (@) is active; clear it between turns in the browser window. It is composer state, not a section, and blocks single-model dispatch.",
  INVALID_TURN_MODE: "The custom selector map mixes assistant and turn-pair extraction fields; fix browser.json locally (docs/BROWSER-MAPPING.md). Site defaults are not substituted and nothing was dispatched.",
  BROWSER_LAUNCH_FAILED: "The browser could not start. Install Google Chrome, or if you use Microsoft Edge set \"channel\": \"msedge\" for this site in browser.json (exactly \"msedge\", not \"edge\"; a standard Edge install needs no executablePath, and executablePath overrides channel when both are set). Close any other MaxRouter browser window for this site (another window may be using the same profile), then try Connect once more. On Linux, do not run the host as root: the browser sandbox cannot start as root and MaxRouter will not disable it; run as a normal user instead. Run maxrouter doctor to see which browser was found on this computer.",
  INVALID_BROWSER_CHANNEL: "The configured browser channel is invalid and no browser was substituted. Use exactly \"chrome\" for Google Chrome, \"msedge\" for Microsoft Edge (not \"edge\"), or \"chromium\" for bundled Chromium, per site in browser.json; or remove the channel and set an absolute executablePath instead (executablePath overrides channel). The configured value is not shown. Run maxrouter doctor after fixing it.",
  INVALID_BROWSER_EXECUTABLE: "The configured browser executablePath is invalid, missing or refused, and no browser was substituted. For a standard Microsoft Edge install remove executablePath and set \"channel\": \"msedge\" instead (\"chrome\" for Google Chrome); otherwise executablePath must be the absolute path to a trusted local browser binary (it overrides channel). The configured value is not shown. Run maxrouter doctor after fixing it.",
  BROWSER_PROFILE_UNAVAILABLE: "The isolated browser profile could not be opened. Close any other MaxRouter browser window for this site, then try Connect once more. If it still fails, check that your user account can read and write the MaxRouter profile folder and that no other program is locking it; do not delete or share the profile to fix this.",
  BROWSER_LOGIN_REQUIRED: "Sign in manually in the isolated browser window (or paste your own site cookie), then reconnect.",
  BROWSER_MODEL_UNAVAILABLE: "That model is not selectable in the website UI right now; refresh models and pick a listed one.",
  BROWSER_CATALOGUE_UNAVAILABLE: "No selectable models were readable; check the browser window is on the chat page, then refresh models.",
  BROWSER_CATALOGUE_AMBIGUOUS: "The model picker showed duplicate identities; check the browser window, then refresh models.",
  BROWSER_CAPTCHA_REQUIRED: "Solve the CAPTCHA/bot check yourself in the open plugin browser window, then send again. It is never solved or bypassed automatically.",
  BROWSER_SEND_DISABLED: "Finish site consent or sign-in manually in the browser window so Send becomes enabled.",
  BROWSER_LAYOUT_CHANGED: "The website layout no longer matches the reviewed map. A sanitized structural snapshot was appended to the local diagnostics log (docs/DIAGNOSTICS.md); send that file instead of screenshots.",
  BROWSER_CHAT_NOT_EMPTY: "The website tab is not on an empty chat; finish or clear it manually, then retry.",
  BROWSER_SITE_ERROR: "The website showed an error; inspect the browser window before sending again.",
  BROWSER_RESPONSE_TIMEOUT: "Completion was not confirmed; inspect the website tab. The turn may have been sent and will not be replayed.",
  BROWSER_HOST_TURN_TIMEOUT: "The host turn exceeded its total active budget (queue, preparation, repair/chunk sends and generation share one deadline, plus one shared human-challenge pause). If it had already been dispatched it is uncertain and will not be resent; inspect the website tab and send the same turn again to reconcile from evidence. Raise turnTimeoutMs in browser.json if this site legitimately needs longer.",
  BROWSER_QUEUE_TIMEOUT: "The turn waited in a local queue past its time cap and was removed; nothing was dispatched and it will not start later. Send again when the running turn finishes.",
  BROWSER_AMBIGUOUS_RESPONSE: "More than one answer was visible; inspect the website tab. Nothing was guessed.",
  BROWSER_SESSION_CAPACITY: "A bounded local safety guard is full. Existing exact cached answers remain readable, but no new website message will be sent until the host/plugin restarts; unresolved turns are never evicted to make room.",
  BROWSER_COMPOSER_MISMATCH: "The website composer altered the prompt; nothing was sent. Shorten the prompt and retry.",
  BROWSER_TRANSCRIPT_TOO_LARGE: "Shorten the conversation history and retry.",
  BROWSER_TEXT_ONLY: "This browser bridge accepts text only; images and attachments remain unsupported.",
  BROWSER_TOOL_CALL_REQUIRED: "The website model did not return the required structured tool request. No local tool was executed; retry with a supported model or perform the step manually. An untested model is offered tools only after L4 tool-marker proof or an explicit owner tool opt-in (labelled 'tools untested (owner enabled)'); neither is a native tool-calling claim.",
  BROWSER_TOOL_OPT_IN_REQUIRED: "This exact model identity has no validated L4 tool-marker proof usable on this auth-blind host face and no live owner tool opt-in, so no tool schemas were sent to the website and no website turn was spent. Explicitly accept untested tool use with a per-site toolOptIns entry naming this exact ui2-/ui3- model ID and acknowledged \"enable tools (untested)\" (bounded issuedAt/expiresAt) in browser.json or the plugin options, refresh models, then send a new message. A single-auth L4 claim surfaces only on the exact-auth MCP listing/status; proof in both guest and signed-in states also unlocks this face. Plain chat without tools remains available, and explicit MCP maxrouter_chat tools remain the trusted-host path.",
  BROWSER_TOOL_TEST_FAILED: "This exact model identity has a recorded L4 tool-marker failure, so no tool schemas were sent and no website turn was spent. An owner tool opt-in does not override a recorded failure: re-run the model test for this exact identity (exact auth/mode/modality/provider) until L4 passes, or explicitly select another authorized model, then send a new message. Plain chat without tools remains available.",
  MODEL_TEST_CLAIM_INVALID: "The durable model-test claim file failed validation, so no tool schemas were sent and no claim was honored; it was not reset or overwritten. Fix or explicitly remove model-test-claims.json in the MaxRouter config directory, then refresh models. Plain chat without tools remains available.",
  MODEL_TEST_CLAIMS_UNREADABLE: "The durable model-test claim file could not be read, so no tool schemas were sent and no claim was honored. Check local config-directory permissions, then refresh models. Plain chat without tools remains available.",
  MODEL_TEST_CLAIMS_UNTRUSTED: "The durable model-test claim file was refused as untrusted (symlink, another owner, or world-writable), so no tool schemas were sent and no claim was honored; no path or value is shown. Fix the claim file/directory ownership and permissions (remove any symlink), then refresh models. Plain chat without tools remains available.",
  BROWSER_TOOL_CALL_INVALID: "The website model returned a malformed tool request. No local tool was executed.",
  BROWSER_TOOL_CALL_NOT_ALLOWED: "The website model requested a tool not supplied by the host. No local tool was executed.",
  BROWSER_TOOL_SCHEMA_INVALID: "The host supplied an invalid or oversized tool definition. No browser message was sent.",
  BROWSER_TOOL_SCHEMA_UNSUPPORTED: "The browser bridge supports OpenAI-compatible function tools only; legacy function schemas and other tool types are not supported.",
  BROWSER_TOOL_HISTORY_INVALID: "The host returned an invalid tool-call history. No browser message was sent.",
  BROWSER_TOOL_RESULT_INVALID: "The host tool result did not match the outstanding local tool request. No browser message was sent.",
  BROWSER_TOOL_CALL_MULTIPLE: "The website model requested several tools in one answer. Calls are sequential: no local tool was executed and none was silently dropped; ask for one call, then continue after its result.",
  BROWSER_TOOL_CALL_TOO_LARGE: "The website model's tool call exceeded the bridge size bound. No local tool was executed; split the work into smaller sequential calls.",
  BROWSER_TOOL_ARGUMENTS_INVALID: "The website model's tool arguments did not match the host tool schema. No local tool was executed and no argument was invented or coerced.",
  BROWSER_TOOL_RESULT_TOO_LARGE: "The host tool result exceeded the bridge size bound. No browser message was sent; truncate or summarize the result and send it again.",
  BROWSER_UNSUPPORTED_PARAMETER: "Remove unsupported request parameters. Sampling options and optional tool schemas are ignored; required native tool calls are not supported.",
  BROWSER_STALL_PAUSED_RESUMABLE: "The task is paused at a durable checkpoint (see checkpoint_id) and resumes exactly where it stopped. Solve the website check yourself in the open plugin browser window, then send the same turn again. Nothing was resent, substituted or discarded.",
  BROWSER_SWITCH_NOT_EXPLICIT: "Switching site/model mid-task requires an explicit owner decision; no automatic failover was performed and the checkpoint is preserved.",
  BROWSER_SWITCH_TARGET_NOT_READY: "The switch target must already be connected and pass preflight; connect it explicitly first. The checkpoint is preserved.",
  BROWSER_SWITCH_SAME_TARGET: "The switch target is the current site and model; there is nothing to switch to.",
  BROWSER_HANDOFF_INVALID: "The switch handoff summary must be bounded text supplied by the host; nothing was switched.",
  BROWSER_SESSION_EXPIRED: "The website session expired. Sign in again manually in the isolated browser window, then send the same turn again; the task checkpoint is preserved and resumes after re-login.",
  BROWSER_PREFLIGHT_TAB_CLOSED: "The website tab is closed. Reopen the connection explicitly; the checkpoint is preserved and nothing was dispatched.",
  BROWSER_PREFLIGHT_OFF_SITE: "The browser tab is not on the website (sign-in or another page). Finish signing in manually in the isolated browser window, then send the same turn again.",
  BROWSER_PREFLIGHT_MODEL_MISMATCH: "The website UI has a different model selected than the task requires. Select the exact model in the browser window or change the task model explicitly; nothing was dispatched or substituted.",
  BROWSER_PREFLIGHT_COMPOSER_NOT_READY: "The chat composer is not uniquely visible and editable. Check the browser window for a consent, sign-in or layout change, then send again.",
  BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY: "The composer already holds a draft. Send or clear it manually in the browser window; nothing was edited or discarded.",
  BROWSER_PREFLIGHT_UNKNOWN: "Session health could not be read, so nothing was dispatched. Check the browser window, then send again; the checkpoint is preserved.",
  BROWSER_CHECKPOINT_CONFLICT: "The durable checkpoint moved or the presented history does not match it; nothing was dispatched or replayed. Resume from the checkpoint state or start a new conversation explicitly.",
  BROWSER_CHECKPOINT_HISTORY_MISMATCH: "The presented history does not match the durable checkpoint; nothing was dispatched or replayed. Continue the exact checkpointed conversation or start a new one explicitly.",
  BROWSER_CHECKPOINT_PROFILE_MISMATCH: "The checkpoint belongs to a different isolated browser profile; reconnect that profile or explicitly rebind after manual re-login. Nothing was dispatched.",
  BROWSER_CHECKPOINT_MODEL_MISMATCH: "The checkpoint is bound to a different model; continue with that model or explicitly switch. No model was substituted.",
  BROWSER_CHECKPOINT_SITE_MISMATCH: "The checkpoint belongs to a different site; continue it there or explicitly switch. Nothing was dispatched.",
  BROWSER_CHECKPOINT_TERMINAL: "That checkpoint is completed or was explicitly switched; continue on the switch target or start a new conversation.",
  BROWSER_CHECKPOINT_CORRUPT: "The durable checkpoint file failed integrity validation and was not trusted or deleted. Start a new conversation explicitly; nothing was replayed.",
  BROWSER_CHECKPOINT_NOT_FOUND: "No durable checkpoint exists for this task; nothing was resumed or replayed. Start the task explicitly.",
  BROWSER_CHECKPOINT_EXPIRED: "The checkpoint lifetime elapsed; start a new task explicitly instead of resuming stale state.",
  BROWSER_CHECKPOINT_CAPACITY: "Too many durable checkpoints are stored for this site; finish or explicitly delete one before starting another long task.",
  BROWSER_CHECKPOINT_INVALID: "The checkpoint state was invalid and nothing was dispatched; start a new conversation explicitly.",
  BROWSER_CHECKPOINT_UNSAFE_DIRECTORY: "The checkpoint directory is unsafe (symlink or not a directory); fix local directory permissions. Nothing was dispatched.",
  ONE_BROWSER_SWITCH_BLOCKED: "The open account window for this site has live work, so the account switch was refused; nothing was closed, resent or substituted. Finish or handle that work, then switch explicitly.",
  ONE_BROWSER_WINDOW_BUDGET: "The maximum number of site windows is already open and every one is busy; nothing was closed and no work was moved. Finish work in an open site window, then retry.",
  ONE_BROWSER_WINDOW_CLOSE_FAILED: "A site window could not be closed, so nothing else was opened and no work was moved. Close that window manually, then retry.",
  ONE_BROWSER_TAB_BUDGET: "This site window (or the open site windows together) already holds the maximum number of tabs, so no new tab was opened and nothing was closed or adopted. Finish or close a tab, then retry.",
  BROWSER_DISCOVERY_WOULD_DISTURB: "Model list was not refreshed because the connected tab holds your conversation and no separate catalogue tab could be opened; finish or close it, then refresh. Nothing was sent, cleared or detached.",
  BROWSER_BOUNDS_EXCEEDED: "The presented history exceeds the bridge bounds and nothing was dispatched. Compact it with an explicit host summary (compaction_summary + compaction_explicit) or start a new conversation; exact continuations are bound-checked on the new tail only.",
  BROWSER_COMPACTION_RECORD_CORRUPT: "The durable compaction record failed its integrity proof, so it was not trusted and nothing was dispatched. Start a new conversation; do not edit the record to make it pass.",
  BROWSER_TOOL_EXISTING_BROWSER_UNSUPPORTED: "Tool use is not available in existing-browser mode: that mode has no isolated profile or exact model identity proof, and an owner tool opt-in cannot enable it there. Plain chat without tools remains available; for tools, connect the site in the isolated browser profile, refresh models, then send a new message. Nothing was dispatched.",
  BROWSER_COMPACTION_SUMMARY_REQUIRED: "Compaction needs a host-provided summary; none is invented. Supply compaction_summary with compaction_explicit, or start a new conversation.",
  BROWSER_TOOL_RESULT_ACK_INVALID: "The website model did not acknowledge a chunked tool-result part exactly; no part was guessed and the result was not acted on as complete.",
  BROWSER_TOOL_RESULT_CHUNK_DUPLICATE: "That chunked tool-result delivery was already completed and will not be redelivered; continue with a new deliberate message.",
  BROWSER_TOOL_RESULT_SPILL_REQUIRED: "The tool result is too large for chunked delivery; spill it host-side and resend with a spill descriptor instead of truncating.",
  BROWSER_AGENT_LOOP_DETECTED: "The website model repeated an identical tool call after guidance; no tool was executed for the repeat. Change approach or start a new conversation.",
  BROWSER_AGENT_STEP_BUDGET_EXHAUSTED: "The agent tool-step budget for this conversation is exhausted; no further tool call was executed. Start a new conversation explicitly to continue.",
  BROWSER_TOOL_PROSE_ACTION_CLAIM: "The website model claimed an action in prose without a tool call; nothing was executed on that claim.",
  BROWSER_TOOL_MARKER_DRIFT: "The website model's tool marker drifted from the required format; no tool was executed.",
  BROWSER_CONFIG_UNTRUSTED: "The local browser config was refused as untrusted (symlink, another owner, or world-writable) and nothing from it was honored; no path or value is shown. Fix the config file/directory ownership and permissions (remove any symlink), then reconnect or refresh models.",
  INVALID_BROWSER_ENV_PATH: "A MaxRouter environment directory (config, browser profile or home) is not an absolute path, so nothing was read or honored; relative paths would resolve against the host working directory. Set it to an absolute path locally; the value is not shown.",
  BROWSER_CONNECTIONS_UNTRUSTED: "The saved connection references were refused as untrusted (symlink, another owner, or world-writable) and no profile was selected from them; no path or value is shown. Fix the connections file/directory ownership and permissions (remove any symlink), then reconnect.",
  BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED: "A host tool schema uses a keyword the bridge cannot prove (see guardEscalations: coded keyword/path only), so the tool call was refused and no local tool was executed. Simplify the tool schema to provable keywords (drop or inline constructs such as $ref/format) and send again; arguments are never reported valid unproven.",
  BROWSER_AGENT_GUARD_INVALID_INPUT: "The agent guard refused malformed guard state or input and failed closed; no local tool was executed and nothing was guessed. Check the host tool definitions and tool-call history, or start a new conversation explicitly.",
  BROWSER_ACCOUNT_NOT_FOUND: "No such account on this site; pick a stable account ID from the accounts list in status. No account was substituted.",
  BROWSER_ACCOUNT_DISABLED: "This account is disabled; enable it to use its models again (its sign-in is kept), or select another account explicitly. Nothing was dispatched.",
  BROWSER_ACCOUNT_NOT_CONNECTED: "This account is not connected yet; connect it explicitly (Connect website, or Paste own-site cookies through the masked prompt), then refresh models. Other accounts are not affected.",
  BROWSER_ACCOUNT_IDENTITY_REQUIRED: "Select the account-scoped ui3 model ID listed for this account; unscoped ui2 ids are migration data only and cannot select a model across accounts.",
  BROWSER_ACCOUNT_PROFILE_NOT_FRESH: "Cookie import could not replace this account's site session. Close that account's browser window and try Paste own-site cookies once more, or sign in via Connect website.",
  EXISTING_BROWSER_NOT_SET_UP: "One-time setup is not done yet, so no second Chrome window was opened. Next step only: run the guided helper scripts/setup-windows.ps1 from the MaxRouter folder in PowerShell (-Browser chrome, or -Browser edge for Edge); it walks through Load unpacked, setup, registry Yes, browser restart and ping. No cookie paste is used in this mode.",
  EXISTING_BROWSER_NOT_CONNECTED: "The MaxRouter extension in your already-open Chrome/Edge is not connected. Open Chrome/Edge with the extension enabled, then reconnect. No cookie paste is used in this mode.",
  EXISTING_BROWSER_TIMEOUT: "The existing-browser tab did not answer in time. Check the website tab in your already-open browser; if a turn was dispatched it will not be resent automatically.",
  EXISTING_BROWSER_SITE_UNSUPPORTED: "This site is unsupported by design in existing-browser mode and fails closed with zero models; switching browser mode alone will not enable it. Use a wired site (Duck.ai, Gemma AI, Arena or DeepSeek Chat) until a reviewed driver for this site exists.",
  EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: "Existing-browser mode uses your already-open browser tab and its own session, so per-account entries do not apply. Use the site's main entry in existing-browser mode, or set existingBrowser to false to use isolated account profiles.",
  BROWSER_SESSION_MODE_CHANGED: "The existingBrowser setting for this site changed after this host pinned its browser session (already-open tab session or isolated profile), so the request was refused instead of dispatching through the wrong browser session/account and nothing was dispatched. Restart or re-register the MaxRouter host to pin the new mode, or set existingBrowser back to the pinned value, then send a new deliberate request.",
  EXISTING_BROWSER_COOKIE_PASTE_NOT_USED: "Existing-browser mode never pastes or imports cookies. Sign in manually in the website tab in your already-open browser instead.",
  EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED: "Sign in manually (including Continue with Google where the site offers it) in the website tab in your already-open browser; no isolated Google flow is started and no cookie paste is used.",
  EXISTING_BROWSER_EXTENSION_ID_INVALID: "The extension ID for existing-browser setup is invalid. Copy the exact 32-character ID from chrome://extensions or edge://extensions for the MaxRouter extension, then run the setup again.",
  EXISTING_BROWSER_HOST_PATH_INVALID: "The native-host path for existing-browser setup is invalid. Re-run the existing-browser setup from the installed MaxRouter package.",
  EXISTING_BROWSER_COMMAND_INVALID: "The existing-browser bridge refused a malformed command and nothing was dispatched. Update/reload the MaxRouter extension, then reconnect.",
  EXISTING_BROWSER_UNAUTHORIZED: "The existing-browser bridge refused the local token. Re-run the existing-browser setup, restart Chrome/Edge, then reconnect.",
  // Default (dispatch state unproven) must never claim nothing was
  // dispatched: a post-dispatch oversize reply means the turn may
  // already be in the tab. siteGuidance narrows this with the
  // stamped dispatch state when the error carries one.
  EXISTING_BROWSER_MESSAGE_TOO_LARGE: "The existing-browser message exceeded the bridge size bound and its dispatch state is unproven, so the turn may already have been sent in the website tab. Inspect the tab before sending anything else; do not resend this turn. Shorten future turns.",
  EXISTING_BROWSER_FAILED: "The existing-browser bridge failed and nothing was resent. Check Chrome/Edge and the MaxRouter extension, then reconnect.",
  EXISTING_BROWSER_SITE_INVALID: "That site is not one of the eight registered MaxRouter sites; nothing was opened or dispatched.",
  EXISTING_BROWSER_TAB_FAILED: "The website tab could not be opened or focused in your already-open Chrome/Edge. Check that browser and the MaxRouter extension, then reconnect.",
  EXISTING_BROWSER_RESPONSE_INVALID: "The existing-browser extension returned a malformed response and nothing from it was trusted; if a chat turn was in flight it may already have reached the site tab, so check that tab first and do not resend the turn blindly. Update/reload the MaxRouter extension, then reconnect.",
  BROWSER_RESPONSE_INVALID: "The existing-browser extension returned a malformed response and nothing from it was trusted; if a chat turn was in flight it may already have reached the site tab, so check that tab first and do not resend the turn blindly. Update/reload the MaxRouter extension, then reconnect.",
  BROWSER_TAB_UNAVAILABLE: "The website tab in your already-open browser was unavailable (closed, still loading, or the extension was reloaded). Open the site tab there, then reconnect; nothing was dispatched.",
  BROWSER_TAB_RELOAD_REQUIRED: "The website tab was open while the MaxRouter extension updated or reloaded, so its content script is orphaned. Reload that one tab in your already-open browser, then reconnect; nothing was dispatched.",
  BROWSER_TERMS_REQUIRED: "The website is showing its Terms dialog in your browser tab; make that choice yourself there, then send again. It is never accepted automatically and nothing was dispatched.",
  BROWSER_ACCOUNT_MODEL_MISMATCH: "This model identity belongs to a different account; it was not rerouted and the same-named model on this account was not substituted. Refresh models on the selected account and pick its listed ID.",
  BROWSER_MODEL_IDENTITY_DRIFT: "The website UI no longer shows the selected model identity (inner stage deepseek-verify-selection), so nothing was dispatched and no other model was substituted. Reselect the exact model in the browser window, then send a new deliberate message.",
  BROWSER_COMPOSER_NOT_EMPTY: "The composer already holds foreign text (inner stage composer-draft); nothing was edited, cleared or dispatched. Send or clear that draft manually in the browser window, then send again.",
  BROWSER_ARENA_TERMS_GATE: "Arena is showing its Terms dialog (inner stage gate-terms); make that choice yourself in the browser window, then send again. It is never accepted automatically and nothing was dispatched.",
  ARENA_TERMS_GATE: "Arena is showing its Terms dialog (inner stage gate-terms); make that choice yourself in the browser window, then send again. It is never accepted automatically and nothing was dispatched.",
  BROWSER_ARENA_SNAPSHOT_INVALID: "The saved Arena section snapshot failed integrity validation (inner stage arena-snapshot-restore) and was not trusted, repaired or replayed; nothing was dispatched. Start a new conversation explicitly or reselect the Arena section in the browser window.",
  BROWSER_ARENA_SECTION_UNKNOWN: "That Arena section is not a known section (inner stage arena-section-unknown), so nothing was clicked, substituted or dispatched. Pick a listed Arena section/model explicitly, then send again.",
}
// Site-specific guidance: the bug monitor and the legitimate next
// steps belong to THIS site, never Arena's. Alternatives are only
// the legitimate routes that site actually offers (guest where a
// guest chat was observed, manual Google only where offered or
// visibly rendered, own-site cookie entry as observation step 1,
// inspector/Observe) — never bypass, account creation, trial,
// terms/payment acceptance, session rotation or resend. A signed-in
// session in another browser/cloud never transfers into the
// isolated profile and is never copied here.
const MAPPING_ALTERNATIVES = {
  g4f: "Legitimate next steps for G4F Chat: open the guest setup in the isolated browser and use Observe, or paste your own-site cookie as step 1 so the page can be observed; no Google route exists in the reviewed guest UI (signed-in surface unobserved). Chat and selectable models stay disabled until a reviewed map exists.",
  askai: "Legitimate next steps for AskAI.free: sign in manually in the isolated browser, including Continue with Google only if the website offers it there, or paste your own-site cookie as step 1, then use Observe; the guest landing page is not a chat. Chat and selectable models stay disabled until a reviewed map exists.",
  "t3-chat": "Legitimate next steps for T3 Chat: open the guest setup in the isolated browser and use Observe, or paste your own-site cookie as step 1; Google was not observed on the guest landing/after-send page (sign-in surface unobserved), so use it only if visibly rendered in the isolated browser. Chat and selectable models stay disabled until a reviewed map exists.",
  infinall: "Legitimate next steps for Infinall: sign in manually in the isolated browser or paste your own-site cookie as step 1, then use Observe; use Google only if a visibly rendered button appears there (a GSI iframe or text alone is not a clickable route). Chat and selectable models stay disabled until a reviewed map exists.",
  arena: "Legitimate next steps for Arena: signed-in mapping on the owner machine per docs/ARENA-RUNBOOK.md; chat and selectable models stay disabled until a reviewed map exists.",
  deepseek: "Legitimate next steps for DeepSeek Chat: sign in manually in the isolated browser (email/phone flow, or Log in with Google / Login with Apple only if visibly offered there; solve any website check and enter any verification code yourself), or paste your own-site cookie, then confirm to list the DeepThink/Search modes per docs/DEEPSEEK-CHAT.md; there is no guest chat and signed-out listing fails closed with zero modes. DeepSeek Terms bar robot/automatic capture-copying and account sharing, free chat has an unpublished daily quota (never unlimited), and data is stored/processed in China — continuing is explicit opt-in at your own account risk."
}
// K28-2: one proven prior send is dispatched ground truth. Any
// notDispatched / dispatchAttempted:false stamp riding it is a
// contradiction and must resolve to dispatched/uncertain with
// automaticRetry:false, never forwarded as "never sent".
const provenPriorDispatch = (error) =>
  Number.isInteger(error?.dispatchCount) && error.dispatchCount > 0
// H71-2: every explicit dispatch-truth spelling the lower layers
// stamp, resolved once with the bug monitor's precedence (hard
// dispatched > explicit uncertain > proven not-dispatched). The
// provider used to read only notDispatched/dispatchAttempted
// booleans, so an explicit uncertain stamp (dispatchState
// "uncertain"/"unknown", dispatched:null, dispatchUncertain, a
// reconcile-uncertain queue timeout, a host-turn timeout with no
// recorded dispatch) forwarded NO structured dispatch state, and a
// dispatched stamp beside dispatchAttempted:false forwarded false:
// a host reading either as "never sent" could resend a turn the
// site may already have received. Unknown is null, never false;
// no stamp at all stays absent (null return), never invented.
const UNCERTAIN_DISPATCH_STATES = new Set(["unknown", "uncertain",
  "dispatched-uncertain", "dispatch-pending"])
const UNCERTAIN_CODES = new Set(["BROWSER_TURN_UNCERTAIN",
  "BROWSER_RESPONSE_TIMEOUT", "BROWSER_AMBIGUOUS_RESPONSE",
  "BROWSER_HOST_TURN_TIMEOUT"])
const dispatchTruthOf = (error) => {
  if (!error || typeof error !== "object") return null
  const states = [error.dispatchState, error.dispatchedState]
  const hard = provenPriorDispatch(error)
    || (Number.isInteger(error.sends) && error.sends > 0)
    || (Number.isInteger(error.chatPosts) && error.chatPosts > 0)
    || error.dispatched === true
    || error.dispatchAttempted === true
    || error.notDispatched === false
    || states.includes("dispatched")
  if (hard) return { attempted: true }
  const uncertain = error.dispatchUncertain === true
    || error.uncertainDispatch === true
    || error.dispatched === null
    || error.dispatchAttempted === null
    || error.safety === "unsafe" || error.retrySafety === "unsafe"
    || states.some((state) => UNCERTAIN_DISPATCH_STATES.has(state))
  if (uncertain) return { attempted: null }
  const provenNot = error.notDispatched === true
    || error.dispatched === false
    || error.dispatchAttempted === false
    || states.includes("not-dispatched")
  if (provenNot) return { attempted: false }
  // An uncertain-family code with no dispatch stamp at all is the
  // lower layer's explicit unknown (a host-turn timeout records no
  // dispatch boolean when the state stands unrecorded); a proven
  // not-dispatched stamp above still wins over the code alone.
  const code = String(error.message || "").split(":", 1)[0]
  if (UNCERTAIN_CODES.has(code)
    || /(?:^|_)UNCERTAIN(?:_|$)|_UNPROVEN$/.test(code))
    return { attempted: null }
  return null
}
const safeInnerStage = (error) =>
  typeof error?.innerStage === "string"
    && /^[a-z][a-z0-9-]{0,63}$/.test(error.innerStage)
    ? error.innerStage : null
const safeNextStep = (error) =>
  typeof error?.nextStep === "string"
    && error.nextStep.length >= 1 && error.nextStep.length <= 500
    && !/[\u0000-\u001f\u007f]/.test(error.nextStep)
    ? error.nextStep : null
// H78-4: guidance (or a producer nextStep riding beside it) that
// claims nothing was sent/dispatched or invites a retry/resend
// contradicts a dispatched/uncertain stamp and invites a duplicate
// send. The old detector only knew "nothing dispatched", "then send
// again" and "try again", so "nothing was sent. Shorten the prompt
// and retry" (BROWSER_COMPOSER_MISMATCH), bare "then retry", "send
// it again", "send a new message", "resend with a spill descriptor"
// and "nothing was clicked/edited/opened or dispatched" all survived
// beside dispatchAttempted:true. Negated safety wording ("do not
// resend", "will not be replayed/resent", "will not retry", "never
// retried", "nothing was resent" -- a resent claim is truthful
// beside a single dispatch) is stripped first so precise safe
// guidance is kept; what remains must not invite a resend.
const RESEND_SAFE_NEGATIONS =
  /do[-\s]not[-\s](?:re[-\s]?send|re[-\s]?submit|retry|replay|repost|submit|post|dispatch|send)(?:\s+(?:it|this|the turn|again))?|will not be (?:replayed|resent|redelivered|resubmitted|reposted)|will not (?:retry|resend|replay|resubmit)|never (?:replayed|resent|retried|resubmitted|reposted)|not (?:be )?(?:resent|resubmitted|replayed) automatically|retried automatically|no automatic (?:retry|resend)|nothing was (?:resent|resubmitted|replayed)/gi
const RESEND_INVITATION = new RegExp([
  // "nothing was sent", "nothing was edited, cleared or dispatched"
  String.raw`\bnothing (?:was |is )?(?:[a-z]+,? (?:or |and )?){0,3}?(?:sent|dispatched)\b`,
  // "no browser message was sent", "no website turn was spent"
  String.raw`\bno (?:[a-z]+ ){0,4}?(?:was|were) (?:sent|spent)\b`,
  String.raw`\bnot (?:sent|dispatched|submitted|posted|delivered)\b`,
  String.raw`\bnothing (?:was |is )?(?:[a-z]+,? (?:or |and )?){0,3}?(?:submitted|posted|delivered)\b`,
  // H84-4 synonyms: re-send/re-submit/replay/repost, submit/post/
  // dispatch/fire again or once more, another attempt.
  String.raw`\b(?:try again|sending again|retry|resend|re-send|resubmit|re-submit|replay|repost|re-post)\b`,
  String.raw`\b(?:send|submit|post|dispatch|fire|try sending|try submitting)\b[^.;]{0,48}?\b(?:again|once more)\b`,
  String.raw`\b(?:send|submit|post) (?:another|a new (?:deliberate )?(?:message|request|turn|prompt))\b`,
  String.raw`\b(?:another attempt|attempt (?:it )?again|try (?:it )?once more)\b`,
  String.raw`\bsend or (?:clear|remove)\b`
].join("|"), "i")
const invitesResendText = (text) => typeof text === "string"
  && RESEND_INVITATION.test(text.replace(RESEND_SAFE_NEGATIONS, ""))
// Checkpoint-resume codes whose guidance is written for a turn that
// may already have dispatched: sending the same turn again there is
// the reconcile-from-evidence protocol, not a blind resend, and the
// exact checkpoint/stage wording must survive.
const RESUME_GUIDANCE_CODES = new Set([
  "BROWSER_STALL_PAUSED_RESUMABLE", "BROWSER_HOST_TURN_TIMEOUT"])
export function siteGuidance(code, siteId, error = null) {
  // Local-network classes carry fixed guidance from network-errors;
  // strip the code prefix like every other GUIDANCE entry. Beside a
  // dispatched/uncertain stamp that text ("then reconnect") carries
  // no do-not-resend warning, so it falls through to the dispatch
  // truth replacement below instead of standing alone (H78-4).
  const network = networkFailureMessage(code)
  const earlyTruth = dispatchTruthOf(error)
  if (network && (!earlyTruth || earlyTruth.attempted === false))
    return network.slice(code.length + 2)
  let label = "this site"
  try { label = siteById(siteId).label } catch { /* generic guidance */ }
  if (code === "BROWSER_CAPTCHA_REQUIRED"
    && error?.challengeKind === "invisible-token"
    && (!earlyTruth || earlyTruth.attempted === false))
    return `${label} is waiting on an invisible hCaptcha token: there is no checkbox or widget to solve. Let it run normally in the visible isolated browser; if the hCaptcha alert recurs, stop and report it. It is never solved, bypassed or resent around, and nothing was dispatched by this guidance.`
  if (code === "BROWSER_SITE_ERROR" && error?.httpStatus === 418)
    return `${label} refused the submitted chat request (HTTP 418) and no answer landed; the turn was not resent and will not be replayed. A common cause is bundled Chromium instead of Google Chrome/Microsoft Edge: run maxrouter doctor and check the effective browser class/channel for ${label}; if it says bundled Chromium, install Google Chrome or set "channel": "chrome" (or "msedge") in browser.json, reconnect explicitly, then send a new deliberate message. Do not rotate the session/profile or resend the refused turn.`
  if (code === "BROWSER_SITE_ERROR"
    && error?.diagnosis === "site-http-refusal") {
    const status = Number.isInteger(error?.httpStatus)
      ? error.httpStatus : null
    const cause = status === 429
      ? "That is a rate limit: wait before sending a new deliberate message; do not retry in a loop."
      : status === 403
        ? "That is an access refusal: check the signed-in session in the isolated browser manually; do not rotate profiles to evade it."
        : status !== null && status >= 500
          ? "That is a site/server error: wait and send a new deliberate message later."
          : "Check the site in the isolated browser manually before a new deliberate message."
    return `${label} refused the submitted chat request${status ? ` (HTTP ${status})` : ""} and no answer landed; the turn was not resent and will not be replayed. ${cause}`
  }
  const failClosedOp = ["connect", "discovery", "chat"].includes(error?.operation)
    ? error.operation
    : typeof error?.innerStage === "string"
      && error.innerStage.startsWith(`${siteId}-unsupported-`)
      ? error.innerStage.slice(siteId.length + 13) : "chat"
  if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED") {
    const detail = failClosedSiteDetail(siteId, failClosedOp)
    if (detail) return `${detail.message.slice(code.length + 2)} `
      + `Also, no automatic retry was sent; the stage was recorded in `
      + `the local bug monitor `
      + `(maxrouter-bugs.jsonl for ${label}).`
  }
  if (code === "BROWSER_MAPPING_REQUIRED" && MAPPING_ALTERNATIVES[siteId]) {
    const detail = failClosedSiteDetail(siteId, failClosedOp, "isolated")
    if (detail) return `${detail.message.slice(code.length + 2)} `
      + `${MAPPING_ALTERNATIVES[siteId]} `
      + `Also, no automatic retry was sent; the stage was recorded in the `
      + `local bug monitor (maxrouter-bugs.jsonl for ${label}).`
    return `This site's chat map is not reviewed yet for ${label}; browser setup observation and cookie sign-in can establish the session for mapping, but chat stays disabled until the map exists. ${MAPPING_ALTERNATIVES[siteId]} The stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}).`
  }
  if (code === "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED") {
    const detail = failClosedSiteDetail(siteId, failClosedOp)
    if (detail) return `${GUIDANCE[code]} Note: ${detail.message} `
      + `Inner stage: ${detail.innerStage}.`
  }
  if (code === "EXISTING_BROWSER_MESSAGE_TOO_LARGE") {
    // Proven pre-dispatch refusal is retry-safe after shortening;
    // post-dispatch oversize is uncertain and must not invite a
    // blind resend of a turn that may already be in the tab.
    // K28-2: exactly one proven prior send already contradicts a
    // not-dispatched claim; the guard is dispatchCount > 0, never
    // > 1 (the bug monitor has always read > 0 as dispatched).
    if ((error?.notDispatched === true
        && error?.dispatchAttempted !== true
        && !provenPriorDispatch(error))
      || (error?.dispatchAttempted === false
        && error?.notDispatched !== false
        && !provenPriorDispatch(error)))
      return "The existing-browser message exceeded the bridge size bound before dispatch and nothing was sent. Shorten the turn and send a new deliberate message."
    if (error?.dispatchAttempted === true)
      return "The existing-browser reply exceeded the bridge size bound after the chat command was sent, so the turn may already have been dispatched in the website tab. Inspect the tab before sending anything else; do not resend this turn. Shorten future turns."
  }
  // Cycle 63 H62-8: a reconcile-uncertain queue timeout queued
  // behind an earlier turn of unknown dispatch state; the generic
  // queue guidance ("nothing was dispatched, send again") would
  // invite a duplicate. The uncertain stamp / exact stage wins.
  if (code === "BROWSER_QUEUE_TIMEOUT"
    && (error?.dispatchUncertain === true
      || error?.dispatchState === "unknown"
      || error?.browserStage === "reconcile-uncertain"
      || error?.innerStage === "reconcile-uncertain"))
    return "The turn waited in the reconcile-uncertain queue past its time cap (inner stage reconcile-uncertain) and that reconciliation will not start later. The original turn's dispatch state is unknown, so it may already have reached the site tab: do not resend it. Check the site tab first and send the same turn again only to reconcile from tab evidence, never as a fresh dispatch."
  const base = GUIDANCE[code]
  const resolved = base?.replace("(maxrouter-bugs.jsonl for this site)",
    `(maxrouter-bugs.jsonl for ${label})`) ?? null
  // H71-2: explicit dispatched/uncertain truth outranks generic
  // per-code guidance. A checkpoint-conflict or captcha text saying
  // "nothing was dispatched" / "then send again" beside an
  // uncertain or dispatched stamp invites a duplicate send; the
  // exact inner stage and next step ride the replacement. Guidance
  // that already says do-not-resend/reconcile is kept, with the
  // exact stage/next step appended when it does not name them.
  const truth = dispatchTruthOf(error)
  if (!truth || truth.attempted === false) return resolved
  const innerStage = safeInnerStage(error)
  // H78-4: a producer nextStep is appended verbatim beside the
  // do-not-resend replacement, so a nextStep claiming "nothing was
  // sent, retry now" laundered the same invitation back in. Drop a
  // resend-inviting nextStep; the replacement names the exact
  // inner stage and the check-the-tab/reconcile next step instead.
  const rawNextStep = safeNextStep(error)
  const nextStep = rawNextStep && !invitesResendText(rawNextStep)
    ? rawNextStep : null
  const stageNote = innerStage && !resolved?.includes(innerStage)
    ? ` Inner stage: ${innerStage}.` : ""
  const stepNote = nextStep && !resolved?.includes(nextStep)
    ? ` Next step: ${nextStep}` : ""
  const invitesResend = resolved !== null
    && !RESUME_GUIDANCE_CODES.has(code)
    && invitesResendText(resolved)
  const alreadySafe = resolved !== null && !invitesResend
    && (RESUME_GUIDANCE_CODES.has(code)
      || /do not resend|will not be (?:replayed|resent)|never replayed|not be resent|reconcile/i
        .test(resolved))
  if (alreadySafe) return `${resolved}${stageNote}${stepNote}`
  if (truth.attempted === true && resolved !== null && !invitesResend)
    return `${resolved}${stageNote}${stepNote}`
  return truth.attempted === null
    ? `The dispatch state of this turn is unknown${innerStage ? ` (inner stage ${innerStage})` : ""}: it may already have reached the ${label} tab, so do not resend it and no automatic retry was sent. Check the site tab first, resolve the cause there, and reconcile the turn from tab evidence before any new dispatch.${stepNote}`
    : `This turn was already dispatched to the ${label} tab${innerStage ? ` (inner stage ${innerStage})` : ""}, so do not resend it and no automatic retry was sent. Check the site tab first, resolve the cause there, and reconcile the turn from tab evidence before any new dispatch.${stepNote}`
}
// Sanitized precise-refusal forwarding: only the closed metadata a
// proven submitted site refusal carries (HTTP status, diagnosis enum,
// quota kind) plus truthful dispatch state crosses to a host face.
// Anything malformed is dropped, never partially echoed.
export function sanitizedRefusalState(error) {
  const code = String(error?.message || "").split(":", 1)[0]
  // Z1/K28-2: a notDispatched stamp riding a proven dispatch
  // attempt (or even exactly one proven prior send) is a laundered
  // later-send stamp, not proof the refused turn never reached the
  // site; it must not drop the precise refusal. A truly pre-submit
  // refusal keeps returning null.
  // H71-2: only a proven pre-submit refusal (notDispatched stamp
  // resolving false, no harder/uncertain stamp beside it) drops
  // the precise refusal. An uncertain stamp beside notDispatched
  // keeps it and forwards dispatchAttempted:null, never false; a
  // lone dispatchAttempted:null is a malformed claim here (the
  // queue producer stamps dispatchUncertain/state beside it), so
  // it stays absent exactly as before.
  let truth = dispatchTruthOf(error)
  if (truth?.attempted === null && error?.dispatchAttempted === null
    && error?.dispatched !== null
    && error?.dispatchUncertain !== true
    && error?.uncertainDispatch !== true
    && error?.safety !== "unsafe" && error?.retrySafety !== "unsafe"
    && ![error?.dispatchState, error?.dispatchedState]
      .some((state) => UNCERTAIN_DISPATCH_STATES.has(state)))
    truth = null
  if (code !== "BROWSER_SITE_ERROR"
    || (truth?.attempted === false && error?.notDispatched === true))
    return null
  const httpStatus = Number.isInteger(error?.httpStatus)
    && error.httpStatus >= 400 && error.httpStatus <= 599
    ? error.httpStatus : null
  const diagnosis = error?.diagnosis === "site-http-refusal"
    ? error.diagnosis : null
  const quotaGate = ["guest", "limit"].includes(error?.quotaGate)
    ? error.quotaGate : null
  if (httpStatus === null && !diagnosis && !quotaGate
    && error?.guestQuotaGate !== true) return null
  return {
    ...(httpStatus !== null ? { httpStatus } : {}),
    ...(diagnosis ? { diagnosis } : {}),
    ...(quotaGate ? { quotaGate } : {}),
    // H71-2: resolved dispatch truth crosses exactly: true for a
    // proven dispatch (a contradictory false stamp never wins),
    // null for explicit unknown, absent only when no stamp exists.
    // A host reading dispatchAttempted:false as "never sent" would
    // resend a turn the site may already have received and refused.
    ...(truth ? { dispatchAttempted: truth.attempted } : {}),
    automaticRetry: false
  }
}
// Sanitized dispatch-state forwarding for every provider error, not
// only a proven site refusal: a turn that reached the website and
// then failed the tool-marker contract, timed out, or hit a
// challenge is dispatched, and a host that reads a bare 400/502 as
// "never sent" may retry a turn the site already received.
// H71-2: resolved explicit truth crosses exactly (dispatchTruthOf):
// true for proven dispatch (Z1/K28-2/C32-6 counted or stamped, a
// contradictory false/notDispatched stamp never wins), null for
// explicit unknown (never false, automaticRetry:false), false only
// for proven not-delivered, and absent (null return) only when the
// lower layer stamped no dispatch truth at all.
export function sanitizedDispatchState(error) {
  const truth = dispatchTruthOf(error)
  if (!truth) return null
  return { dispatchAttempted: truth.attempted, automaticRetry: false }
}
export function safeFailure(error) {
  // A challenge waiting for the human is the precise state even when
  // the host request timed out during the pause; never mask it as a
  // generic cancellation (owner v0.1.6 banner showed TURN_UNCERTAIN
  // with no hint a CAPTCHA was waiting in the browser window).
  const code = String(error?.message || "").split(":", 1)[0]
  // Arena section-unmapped on a site with no reviewed chat map keeps
  // the established host code; the precise routing decision rides
  // sanitizedArenaRouting beside it, never a silent substitution.
  if (code === "ARENA_SECTION_UNMAPPED"
    && String(error?.message || "").includes("BROWSER_MAPPING_REQUIRED"))
    return "BROWSER_MAPPING_REQUIRED"
  // A precise known code always wins over the challenge-waiting /
  // host-abort flags riding the same error. The runtime stamps those
  // flags from ambient state (a challenge gate open on the profile,
  // the host signal aborted), so they describe the surroundings, not
  // necessarily this failure: a layout, login, quota, stall or
  // mapping failure must surface as exactly that, with its
  // innerStage, never masked as captcha/cancelled. The flags still
  // ride the response beside the code (challenge_waiting), so no
  // human-action hint is lost.
  // The one exception is a timing-only code, which names no cause:
  // a host timeout while a challenge waits for the human is the
  // challenge state (owner rounds 4-5 sent nothing and the bare
  // timeout named no cause), and a host abort is a cancellation
  // with its stage detail preserved by the caller.
  // C32-8: BROWSER_QUEUE_TIMEOUT and BROWSER_CANCELLED are not
  // timing-only. Queue timeout proves where the turn died (the
  // local queue, before dispatch; next step: send again when the
  // running turn finishes) and cancelled proves the host stopped
  // it; masking either as CAPTCHA because a challenge gate was
  // ambiently open sent the human to solve a challenge that was
  // not this failure's cause. The challenge_waiting flag still
  // rides beside the exact code, so no hint is lost.
  const timingOnly = code === "BROWSER_UI_TIMEOUT"
    || code === "BROWSER_HOST_TURN_TIMEOUT"
  if (CODES.has(code) && !timingOnly) return code
  if (code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
    || code === "BROWSER_MAPPING_REQUIRED") return code
  if (error?.challengeWaiting) return "BROWSER_CAPTCHA_REQUIRED"
  if (error?.hostAborted) return "BROWSER_CANCELLED"
  return CODES.has(code) ? code : error?.name === "AbortError" ? "BROWSER_CANCELLED" : error?.name === "TimeoutError" ? "BROWSER_UI_TIMEOUT" : "BROWSER_OPERATION_FAILED"
}
// Sanitized agent-guard forwarding (WAVE5-18): the runtime attaches
// guardDecision/guardEscalations to results and refusal errors, but
// the raw decision carries a call hash, repair prompt, prose claims
// and free-text note messages. Only allowlisted coded fields cross
// to a host face: action/kind/reason/code, the tool name, bounded
// counters, and escalation/issue notes as {code, keyword, path}.
// Anything malformed is dropped, never partially echoed.
const GUARD_ACTIONS = new Set(["allow", "accept", "repair", "stop", "warn"])
const GUARD_KINDS = new Set(["tool-call", "text", "tool-result", "tool-call-candidate"])
const GUARD_CODES = new Set([
  "BROWSER_AGENT_GUARD_INVALID_INPUT", "BROWSER_AGENT_LOOP_GUIDANCE",
  "BROWSER_AGENT_LOOP_DETECTED", "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED",
  "BROWSER_TOOL_PROSE_ACTION_CLAIM", "BROWSER_TOOL_CALL_REQUIRED",
  "BROWSER_TOOL_MARKER_DRIFT", "BROWSER_TOOL_ARGUMENTS_INVALID",
  "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", "BROWSER_TOOL_SCHEMA_SHALLOW_GAP"
])
const GUARD_NOTE_CODES = new Set([
  "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", "BROWSER_TOOL_SCHEMA_SHALLOW_GAP"
])
const GUARD_KEYWORD = /^\$?[A-Za-z][A-Za-z0-9]{0,63}$/
// C36-12: agent-guards emits $.[redacted] for a non-identifier
// schema field name; the path allowlist omitted that segment, so
// every escalation/issue note under such a field was silently
// dropped from the host face.
const GUARD_PATH = /^\$(?:\.[A-Za-z0-9_-]{1,64}|\.\[redacted\]|\[\d{1,6}\])*$/
function sanitizedGuardNotes(raw, codes) {
  if (!Array.isArray(raw)) return []
  const notes = []
  for (const note of raw) {
    if (notes.length >= 20) break
    if (!note || typeof note !== "object" || Array.isArray(note)) continue
    if (typeof note.code !== "string" || !codes.test(note.code)) continue
    if (typeof note.keyword !== "string" || !GUARD_KEYWORD.test(note.keyword)) continue
    if (typeof note.path !== "string" || note.path.length > 256
      || !GUARD_PATH.test(note.path)) continue
    notes.push({ code: note.code, keyword: note.keyword, path: note.path,
      ...(typeof note.coveredByDeepValidator === "boolean"
        ? { coveredByDeepValidator: note.coveredByDeepValidator } : {}) })
  }
  return notes
}
export function sanitizedGuardState(source) {
  const rawDecision = source?.guardDecision
  const rawEscalations = Array.isArray(source?.guardEscalations)
    ? source.guardEscalations : rawDecision?.escalations
  const guardEscalations = sanitizedGuardNotes(rawEscalations,
    { test: (code) => GUARD_NOTE_CODES.has(code) })
  let guardDecision = null
  // H84-11: action/code/kind must be producer-coherent
  // (agent-guards): allow/accept carry no refusal code, warn is
  // only loop guidance on a tool result, repair/stop always carry
  // a coded refusal, allow is only a tool call. An allow beside
  // LOOP_DETECTED would invite dispatching the blocked loop call,
  // so an incoherent decision is dropped whole (escalations, if
  // independently valid, still cross).
  const guardCoherent = rawDecision
    && (rawDecision.action !== "allow"
        || (rawDecision.kind === "tool-call"
          && (rawDecision.code === null
            || rawDecision.code === undefined)))
    && (rawDecision.action !== "warn"
        || (rawDecision.kind === "tool-result"
          && rawDecision.code === "BROWSER_AGENT_LOOP_GUIDANCE"))
  if (rawDecision && typeof rawDecision === "object" && !Array.isArray(rawDecision)
    && guardCoherent
    && GUARD_ACTIONS.has(rawDecision.action)
    && GUARD_KINDS.has(rawDecision.kind)
    && (rawDecision.reason === null || rawDecision.reason === undefined
      || (typeof rawDecision.reason === "string"
        && /^[a-z][a-z0-9-]{0,63}$/.test(rawDecision.reason)))
    && (rawDecision.code === null || rawDecision.code === undefined
      || GUARD_CODES.has(rawDecision.code))) {
    const boundedInt = (value) => Number.isInteger(value) && value >= 0 && value <= 100_000
      ? value : undefined
    const issues = sanitizedGuardNotes(rawDecision.issues,
      { test: (code) => /^BROWSER_TOOL_ARGUMENT_[A-Z_]{1,40}$/.test(code) })
    guardDecision = {
      action: rawDecision.action, kind: rawDecision.kind,
      reason: rawDecision.reason ?? null, code: rawDecision.code ?? null,
      ...(typeof rawDecision.toolName === "string"
        && /^[A-Za-z0-9_-]{1,64}$/.test(rawDecision.toolName)
        ? { toolName: rawDecision.toolName } : {}),
      // Contradictory done claims resolve fail-closed (H50-4):
      // acceptedAsDone:true is only coherent on an accept/text
      // stamp with no refusal code (agent-guards observeAnswer).
      // Beside stop/repair/warn/allow or a tool candidate it would
      // read as false success, so the flag is forced false while
      // the exact action/kind/code stamps are preserved.
      ...(typeof rawDecision.acceptedAsDone === "boolean"
        ? { acceptedAsDone: rawDecision.acceptedAsDone
            && rawDecision.action === "accept"
            && rawDecision.kind === "text"
            && (rawDecision.code === null
              || rawDecision.code === undefined) } : {}),
      ...(boundedInt(rawDecision.repeats) !== undefined
        ? { repeats: boundedInt(rawDecision.repeats) } : {}),
      ...(boundedInt(rawDecision.period) !== undefined
        ? { period: boundedInt(rawDecision.period) } : {}),
      ...(boundedInt(rawDecision.toolSteps) !== undefined
        ? { toolSteps: boundedInt(rawDecision.toolSteps) } : {}),
      ...(boundedInt(rawDecision.attempt) !== undefined
        ? { attempt: boundedInt(rawDecision.attempt) } : {}),
      ...(issues.length ? { issues } : {}),
      escalations: sanitizedGuardNotes(rawDecision.escalations,
        { test: (code) => GUARD_NOTE_CODES.has(code) })
    }
  }
  if (!guardDecision && !guardEscalations.length) return null
  return { guardDecision, guardEscalations }
}
// Sanitized Arena routing forwarding: the runtime decision carries a
// model label, free-text reason and a hash scope key; only the coded
// action/code/section/substitution, the dispatch flag and the bounded
// generated announcement cross to a host face. Anything malformed is
// dropped whole, never partially echoed.
const ARENA_ROUTING_ACTIONS = new Set(["stay", "switch", "fail-closed"])
const ARENA_ROUTING_SECTIONS = new Set(["text", "code", "side-by-side",
  "search", "auto", "agent", "maxrouter-label", "image", "video"])
const ARENA_ROUTING_CODES = new Set([
  "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED", "ARENA_MODEL_LOCKED",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "ARENA_COMPARISON_NO_NAMED_MODEL",
  "ARENA_ORCHESTRATOR_NO_NAMED_MODEL", "ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION",
  "ARENA_SWITCH_MID_TURN", "ARENA_TURN_IN_PROGRESS",
  "ARENA_SECTION_OUT_OF_SCOPE",
  "ARENA_LOGIN_REQUIRED", "ARENA_RATE_LIMITED", "ARENA_ACCESS_DENIED",
  "ARENA_ROUTING_HINT_CONFLICT", "INVALID_ARENA_ROUTING_HINT",
  "INVALID_ARENA_SECTION", "BROWSER_CAPTCHA_REQUIRED",
  "ARENA_LABEL_CATALOGUE_REQUIRED", "ARENA_LABEL_NOT_IN_SECTION",
  "ARENA_LABEL_SECTION_AMBIGUOUS", "ARENA_SECTION_NOT_AGENT_CANDIDATE",
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_SWITCH_UNCERTAIN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN", "BROWSER_ARENA_SWITCH_CONFLICT",
  "BROWSER_MAPPING_REQUIRED", "BROWSER_ARENA_TERMS_REQUIRED",
  "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
  "BROWSER_ARENA_OBSERVATION_INVALID",
  "ARENA_TERMS_HUMAN_CHOICE_REQUIRED", "ARENA_GENERATING_UNPROVEN",
  "ARENA_COMPLETION_UNPROVEN", "BROWSER_TURN_UNCERTAIN",
  "BROWSER_CONVERSATION_BUSY", "BROWSER_AMBIGUOUS_RESPONSE",
  "BROWSER_SITE_ERROR", "BROWSER_LOGIN_REQUIRED",
  "BROWSER_RATE_LIMITED", "BROWSER_ACCESS_DENIED"
])
// H82-6: only the announcement shapes the Arena producers actually
// generate may cross (arena-routing switch/fallback decisions,
// arena-switch-wiring landed switch, arena-evidence tool-turn
// switch), with known section ids and the router's closed reason
// set. The old regex tail (`.*`) let arbitrary directive prose ride
// beside dispatchAllowed:true to host faces; anything outside these
// exact shapes drops the whole routing record below.
const ARENA_ANNOUNCEMENT_REASONS = [
  "explicit owner section choice", "explicit section hint",
  "compareModels hint", "needsCurrentInfo hint",
  "picker label lives in a selectable section", "coding hint",
  "tool-bearing agent request", "general request",
  "announced fallback, no silent substitution"
]
const ARENA_ANNOUNCEMENT_REASON = new RegExp(
  "^(?:" + ARENA_ANNOUNCEMENT_REASONS
    .map((reason) => reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")
  + "|intent (?:coding|debug|research|current-events|comparison"
  + "|general|image|video)(?:; staying in suitable Text section)?"
  + "|text heuristic: (?:coding|comparison|current-events|general))$")
const ARENA_FALLBACK_ANNOUNCEMENT =
  "Arena section switch: code is unmapped, using mapped text for "
  + "this coding request (announced fallback, no silent substitution)."
function provenArenaAnnouncement(value, raw) {
  if (typeof value !== "string" || value.length > 512) return false
  if (value === ARENA_FALLBACK_ANNOUNCEMENT)
    return raw.substitution === "announced-fallback"
      && raw.targetSection === "text"
      && (raw.action === "stay" || raw.action === "switch"
        // A landed fallback that then fails closed keeps its
        // announcement on the refusal record, dispatch refused.
        || (raw.action === "fail-closed"
          && raw.dispatchAllowed === false))
  const match = /^Arena section switch: ([a-z-]+) -> ([a-z-]+) between (tool )?turns(?: \(([^()]+)\))?\.(?: (New section-scoped conversation\/checkpoint identity; prior checkpoint is not reused across sections\.|Marker bridge re-instructed in the new section; new checkpoint scope, prior checkpoint not reused\.))?$/
    .exec(value)
  if (!match) return false
  const [, from, to, toolTurns, reason, tail] = match
  // Known sections only ("unknown" is the wiring's unobserved-from
  // stamp), a real switch into the stamped target, never a stay.
  // A switch that landed and was announced, then failed closed
  // (fixture/unmapped), keeps the announcement on its refusal
  // record with dispatchAllowed:false; that shape is proven too.
  if (!(from === "unknown" || ARENA_ROUTING_SECTIONS.has(from))
    || !ARENA_ROUTING_SECTIONS.has(to) || from === to
    || !(raw.action === "switch"
      || (raw.action === "fail-closed"
        && raw.dispatchAllowed === false))
    || raw.targetSection !== to)
    return false
  if (toolTurns)
    return reason === undefined
      && tail === "Marker bridge re-instructed in the new section; "
        + "new checkpoint scope, prior checkpoint not reused."
  if (tail?.startsWith("Marker bridge")) return false
  if (reason !== undefined
    && !ARENA_ANNOUNCEMENT_REASON.test(reason)) return false
  // The announced-fallback parenthetical is only coherent on an
  // announced-fallback stamp into text (wiring landed fallback).
  if (reason === "announced fallback, no silent substitution"
    && !(raw.substitution === "announced-fallback" && to === "text"))
    return false
  return true
}
export function sanitizedArenaRouting(source) {
  const raw = source?.arenaRouting
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (!ARENA_ROUTING_ACTIONS.has(raw.action)) return null
  if (!(raw.code === null || raw.code === undefined
    || ARENA_ROUTING_CODES.has(raw.code))) return null
  if (!(raw.targetSection === null || raw.targetSection === undefined
    || ARENA_ROUTING_SECTIONS.has(raw.targetSection))) return null
  if (typeof raw.dispatchAllowed !== "boolean") return null
  if (!["none", "announced-fallback"].includes(raw.substitution)) return null
  const announcement = provenArenaAnnouncement(raw.announcement, raw)
    ? raw.announcement : null
  if (raw.announcement !== null && raw.announcement !== undefined
    && !announcement) return null
  // Section-switch outcome: only the coded state, bounded section
  // ids and booleans cross; identity scope keys and labels never do.
  // A malformed sectionSwitch drops the whole routing record.
  let sectionSwitch
  if (raw.sectionSwitch !== undefined && raw.sectionSwitch !== null) {
    const sw = raw.sectionSwitch
    const states = ["not-required", "switched", "already-there", "refused"]
    const sectionOrNull = (value) => value === null || value === undefined
      || ARENA_ROUTING_SECTIONS.has(value)
    if (!sw || typeof sw !== "object" || Array.isArray(sw)
      || !states.includes(sw.state)
      || !sectionOrNull(sw.from) || !sectionOrNull(sw.to)
      || typeof sw.announced !== "boolean"
      || typeof sw.fixture !== "boolean"
      || (sw.guardVerified !== undefined
        && typeof sw.guardVerified !== "boolean")
      || (sw.state === "switched" && !announcement)
      || (sw.fixture && raw.dispatchAllowed)) return null
    sectionSwitch = { state: sw.state, from: sw.from ?? null,
      to: sw.to ?? null, announced: sw.announced, fixture: sw.fixture,
      ...(sw.guardVerified !== undefined
        ? { guardVerified: sw.guardVerified } : {}) }
  }
  // Lifecycle summary: closed enums/counts only. A malformed or
  // forged lifecycle (unknown state/code/phase, a resend or
  // dispatch claim) drops the whole routing record.
  let lifecycle
  if (raw.lifecycle !== undefined && raw.lifecycle !== null) {
    const lc = raw.lifecycle
    const states = ["empty", "terms-gate", "generating",
      "generating-unproven", "answer-landed-unstable", "done",
      "error", "challenge", "login", "ambiguous"]
    const codes = [null, "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
      "ARENA_GENERATING_UNPROVEN", "ARENA_COMPLETION_UNPROVEN",
      "BROWSER_SITE_ERROR", "BROWSER_CAPTCHA_REQUIRED",
      "BROWSER_LOGIN_REQUIRED", "BROWSER_AMBIGUOUS_RESPONSE"]
    const checkpointPhases = ["ready", "paused-terms",
      "dispatched-uncertain", "completed", "failed-resumable",
      "paused-challenge", "paused-login"]
    const bugPhases = ["turn-prepare", "terms-gate-seen", "busy-seen",
      "answer-landed", "completion", "follow-up-ready", "turn-error",
      "challenge-seen", "checkpoint-resume"]
    const resumeActions = ["none", "reconcile-only",
      "wait-for-human-choice", "read-landed-answer",
      "dispatch-once-after-human-choice"]
    const driverActions = ["none", "wait", "read-answer"]
    if (!lc || typeof lc !== "object" || Array.isArray(lc)
      || !states.includes(lc.state)
      || !codes.includes(lc.code ?? null)
      || !checkpointPhases.includes(lc.checkpointPhase)
      || !bugPhases.includes(lc.bugPhase)
      || !resumeActions.includes(lc.resumeAction)
      || !driverActions.includes(lc.driverAction)
      || typeof lc.humanChoiceRequired !== "boolean"
      || lc.resendAllowed !== false
      || (lc.dispatchAllowed !== undefined && lc.dispatchAllowed !== false)
      || (lc.state === "terms-gate"
        && (lc.code !== "ARENA_TERMS_HUMAN_CHOICE_REQUIRED"
          || lc.humanChoiceRequired !== true))
      || (raw.dispatchAllowed && lc.state !== "empty")) return null
    lifecycle = { state: lc.state, code: lc.code ?? null,
      checkpointPhase: lc.checkpointPhase, bugPhase: lc.bugPhase,
      resumeAction: lc.resumeAction, driverAction: lc.driverAction,
      humanChoiceRequired: lc.humanChoiceRequired, resendAllowed: false }
  }
  // Contradictory dispatch claims resolve fail-closed (H50-4):
  // dispatchAllowed:true is only coherent on a stay/switch stamp
  // with no refusal code, a candidate target section (text/code),
  // an announced switch/fallback, and no refused section switch.
  // Anything else would invite a duplicate/foreign dispatch, so
  // the flag is forced false while the exact action/code/section
  // stamps are preserved.
  const dispatchAllowed = raw.dispatchAllowed
    && (raw.action === "stay" || raw.action === "switch")
    && (raw.code === null || raw.code === undefined)
    && ["text", "code"].includes(raw.targetSection)
    && (raw.action !== "switch" || announcement !== null)
    && (raw.substitution !== "announced-fallback"
      || (announcement !== null && raw.targetSection === "text"))
    && sectionSwitch?.state !== "refused"
    // H84-12: the section switch must land in the stamped target
    // section. A switch landing in another section (to != target),
    // a switched stamp beside a stay, or a switch action whose
    // switch never happened (not-required/already-there) is a
    // wrong-section dispatch claim, so dispatch is forced false
    // while exact action/section stamps are preserved.
    && (sectionSwitch?.to === null || sectionSwitch?.to === undefined
      || sectionSwitch.to === raw.targetSection)
    && (sectionSwitch?.state !== "switched"
      || (raw.action === "switch"
        && sectionSwitch.from !== sectionSwitch.to))
    && (raw.action !== "switch"
      || sectionSwitch === undefined
      || sectionSwitch.state === "switched")
  return { arenaRouting: {
    action: raw.action, code: raw.code ?? null,
    targetSection: raw.targetSection ?? null,
    dispatchAllowed, substitution: raw.substitution,
    announcement,
    ...(sectionSwitch ? { sectionSwitch } : {}),
    ...(lifecycle ? { lifecycle } : {})
  } }
}
// Tested flags are forwarded only in the exact model-tests shape;
// anything absent, malformed, inconsistent, expired or forged reads
// as untested (level -1, every claim false), never as a capability
// claim. This is the one strict validator for row flags: the harness
// reuses it instead of forwarding runtime rows on a weaker check.
// Every tier flag and both claims must agree exactly with a level in
// -1..5 (codingLoop/codingAgentClaim only at L5, toolMarker/
// toolCallClaim only at L4+), repairAssisted needs L4+, a failed
// marker cannot coexist with an L4+ claim, and expiry must be null
// when untested or a live instant no claim could outlive (the
// longest TTL model-tests grants, plus its clock-skew allowance):
// an already-expired or far-future expiry is stale/forged evidence,
// not a claim.
const TESTED_FLAG_KEYS = ["level", "listed", "selectable", "answers", "continues",
  "toolMarker", "codingLoop", "toolCallClaim", "codingAgentClaim", "repairAssisted", "expiresAt"]
export const UNTESTED_FLAGS = Object.freeze({
  level: -1, listed: false, selectable: false, answers: false, continues: false,
  toolMarker: false, codingLoop: false, toolCallClaim: false,
  codingAgentClaim: false, repairAssisted: false, expiresAt: null
})
export function testedFlagsOf(model, now = Date.now()) {
  const raw = model?.modelTestFlags ?? model?.tested
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...UNTESTED_FLAGS }
  if (Object.keys(raw).some((key) => !TESTED_FLAG_KEYS.includes(key) && key !== "failed"))
    return { ...UNTESTED_FLAGS }
  const level = raw.level
  const consistent = Number.isInteger(level) && level >= -1 && level <= 5
    && raw.listed === (level >= 0) && raw.selectable === (level >= 1)
    && raw.answers === (level >= 2) && raw.continues === (level >= 3)
    && raw.toolMarker === (level >= 4) && raw.codingLoop === (level >= 5)
    && raw.toolCallClaim === (level >= 4) && raw.codingAgentClaim === (level >= 5)
    && typeof raw.repairAssisted === "boolean" && (!raw.repairAssisted || level >= 4)
    && (raw.failed === undefined || typeof raw.failed === "boolean")
    && !(raw.failed === true && level >= 4)
    && (level < 0 ? raw.expiresAt === null
      : typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt)
        && Number.isFinite(now) && raw.expiresAt > now
        && raw.expiresAt <= now + MAX_CLAIM_TTL_MS + CLAIM_CLOCK_SKEW_MS)
  if (!consistent) return { ...UNTESTED_FLAGS }
  return Object.fromEntries([...TESTED_FLAG_KEYS.map((key) => [key, raw[key]]),
    ...(raw.failed === true ? [["failed", true]] : [])])
}
// Cap tested flags below the tool tier for an identity that may not
// carry a tool claim (Arena non-candidate section / router label):
// L4/L5 evidence there is inconsistent with the routing candidate
// gate, so hosts see at most the contiguous L3 it would imply and
// never a tool/coding claim. Eligible identities pass through.
export function capToolClaimFlags(tested, eligible) {
  if (eligible || !tested || tested.level <= 3) return tested
  const level = 3
  return {
    level, listed: true, selectable: true, answers: true, continues: true,
    toolMarker: false, codingLoop: false, toolCallClaim: false,
    codingAgentClaim: false, repairAssisted: false,
    expiresAt: tested.expiresAt
  }
}
// Explicit host capabilities for one advertised model. Every
// host-facing record carries capabilities.toolcall (and the
// OpenCode tools spelling) mirroring the one validated boolean:
// true only on validated L4+ proof or a live labelled owner
// opt-in, never derived from a row's own capabilities claim.
// Magpie 0.1.6914's plugin-host summary drops toolcall entirely,
// so its gateway shows tool_call:true for every chat model
// whatever is sent here (stub-proven host limitation, not a
// MaxRouter claim); the explicit fields serve hosts that read
// them and a fixed Magpie.
// Input/output state this bridge's text-only truth; reasoning and
// temperature stay unclaimed (unknown, not false).
export function hostModelCapabilities(toolCall) {
  const tools = toolCall === true
  const textOnly = { text: true, image: false, audio: false, video: false, pdf: false }
  return {
    toolcall: tools, tools, attachment: false,
    input: { ...textOnly }, output: { ...textOnly }
  }
}
// Router evidence for one catalogue row (H62-5): every label/flag
// field the row and its identity/scope object carry, judged
// together. Rebuilding the identity from fullName ?? name + kind
// alone dropped a router label sitting in name/label (or a
// router/orchestratorChosen flag, or the stored identity's own
// name/kind) beside a named fullName, so an Arena row rendering
// "Auto" advertised as a named tool-enabled model. Why: the fields
// disagree, so no single field may speak for the row. Where:
// provider identity mint (listing, claim enrichment, account
// translation). innerStage: "model-identity-evidence". nextStep:
// refresh the catalogue; a contradictory/malformed row is dropped
// fail-closed by the callers, an honest router row stays listed
// capped below the tool tier.
function routerEvidenceOf(row, scope, siteId) {
  const invalid = (detail) => {
    const error = new Error(`INVALID_MODEL_IDENTITY: ${detail}`)
    error.innerStage = "model-identity-evidence"
    error.nextStep = "refresh the model catalogue; the row carries "
      + "contradictory or malformed router evidence and is not listed"
    return error
  }
  const sources = [row, scope].filter(
    (source) => source && typeof source === "object")
  const labels = []
  for (const source of sources)
    for (const field of ["name", "label", "fullName"]) {
      const value = source[field]
      if (value === undefined || value === null) continue
      if (typeof value !== "string")
        throw invalid(`${field} must be a string label; `
          + "router evidence in a malformed label field is never ignored")
      labels.push(value)
    }
  const flag = (field) => {
    let seen
    for (const source of sources) {
      const value = source[field]
      if (value === undefined) continue
      if (typeof value !== "boolean")
        throw invalid(`${field} must be a boolean; `
          + "a non-boolean router flag never mints as a named model")
      seen = seen === true || value
    }
    return seen
  }
  const kinds = sources.map((source) => source.kind)
    .filter((kind) => kind !== undefined)
  if (new Set(kinds).size > 1)
    throw invalid("conflicting kind claims on one catalogue row; "
      + "a router row is never also a named backend model")
  const site = scope?.site ?? siteId
  // The mint reads name/label/fullName only, so a router label in a
  // fourth field (the stored identity's name beside the row's own
  // name/label/fullName) is folded into the router flag here; with
  // kind:"named" beside it the mint then refuses the contradiction.
  const labelRouter = labels.some((label) =>
    classifyModelLabel({ site, name: label }).kind === "router")
  const router = labelRouter || flag("router") || undefined
  const orchestratorChosen = flag("orchestratorChosen")
  if (kinds[0] === "named" && (router || orchestratorChosen))
    throw invalid("a router label cannot be claimed as a named "
      + "backend model")
  return {
    name: row?.name, label: row?.label ?? scope?.label ?? scope?.name,
    fullName: row?.fullName ?? scope?.fullName,
    router, orchestratorChosen, kind: kinds[0]
  }
}
// Host projection of one live catalogue row. Identity scope
// (site/mode/modality/provider/value), the pre-v2 legacyId and tested
// flags ride along so OpenCode/DSH can advertise the scoped ui2- id,
// migrate a stored legacy selection exactly once, and label untested
// models honestly. A row whose scope does not recompute to its id
// (or whose legacyId does not match its value) is dropped, never
// advertised under a guessed identity. The catalogue name is never
// mutated here; capability suffixes are projection-time only.
//
// With an accountId binding (lane B1) the advertised id is the
// account-scoped ui3 identity and the ui2 base rides as baseModelId
// (migration/diagnostic only); a row without a verifiable scope is
// dropped rather than advertised unscoped on an account surface.
export function modelRecords(models, siteId = null, now = Date.now(), toolOptIns = [], accountId = null) {
  // Null-prototype map: a scopeless catalogue id is website text, so
  // "__proto__" must be an ordinary own key (a plain object would
  // swallow it as the records prototype and drop the row from
  // keys/JSON), and "constructor"/"prototype" lookups must never
  // resolve through Object.prototype when the row is absent.
  const records = Object.create(null)
  const recordFingerprints = new Map()
  const poisonedIds = new Set()
  for (const model of models.values()) {
    if (!model || typeof model.id !== "string" || typeof model.name !== "string") continue
    // H78-16: a scopeless catalogue id is website text and was
    // forwarded verbatim at any length, newlines included, into
    // host records/headers/logs. A usable model id is one bounded
    // token; anything else drops the row fail-closed. (Scoped
    // rows are re-minted below, but the raw id still gates here
    // so a hostile id never rides any projection path.)
    if (!model.id || model.id.length > 256
      || /[\u0000-\u0020\u007f\u202a-\u202e\u2066-\u2069]/.test(model.id))
      continue
    // Exact site label only: one bounded line, no control/bidi
    // forgery, no capability suffix from any host face and no
    // trailing internal hash token (either order); hash-only names
    // are not displayable rows.
    // Strip suffix/hash BEFORE the 200-char bound: truncating
    // first could cut a capability suffix in half and leave its
    // partial claim text ("… · tool ma") in the display name.
    const unadorned = stripCapabilitySuffix(model.name
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ").trim()
      .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim())
      .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim()
    const cleanName = boundedDisplayText(unadorned, 200).trim()
    if (!cleanName || /^ui[23]?-[0-9a-f]{32}$/i.test(cleanName)) continue
    const rawScope = model.identity ?? model.scope ?? null
    // Foreign-site identity (H50-2): a row scoped to another site
    // is never advertised, tool-claimed or account-translated on
    // this site's surface, whatever claims/opt-ins it carries.
    // An account binding additionally requires the named site, so
    // a ui3 is never minted for an unscoped/foreign identity.
    if (rawScope?.site !== undefined && rawScope?.site !== null
      && siteId !== null && siteId !== undefined
      && rawScope.site !== siteId) continue
    if (accountId && (siteId === null || siteId === undefined)) continue
    const value = rawScope?.value ?? model.value
    let identity = null, id = model.id, baseModelId = null, scopedKind = null
    // Evidence is judged even for a scopeless row: its tested flags
    // alone must never tool-enable a router label (H62-5).
    let evidence
    try { evidence = routerEvidenceOf(model, rawScope, siteId) }
    catch { continue }
    if (evidence.router || evidence.orchestratorChosen
      || evidence.kind === "router") scopedKind = "router"
    if (rawScope || value !== undefined) {
      try {
        const scoped = createModelIdentity({
          site: rawScope?.site ?? siteId, mode: rawScope?.mode,
          modality: rawScope?.modality, provider: rawScope?.provider,
          value, ...evidence
        })
        scopedKind = scoped.kind
        identity = {
          site: scoped.site, mode: scoped.mode, modality: scoped.modality,
          provider: scoped.provider, value: scoped.value
        }
        if (classifyModelId(model.id) === "scoped-v2" && model.id !== scoped.id) continue
        if (classifyModelId(model.id) === "legacy-v1"
          && !matchesLegacyModelId(model.id, scoped.value)) continue
        id = scoped.id
        if (accountId) {
          const accountIdentity = createAccountModelIdentity({
            accountSlot: accountId, site: scoped.site, mode: scoped.mode,
            modality: scoped.modality, provider: scoped.provider,
            value: scoped.value, ...evidence
          })
          baseModelId = accountIdentity.baseModelId
          id = accountIdentity.id
          identity = { ...identity, accountId }
        }
      } catch { continue }
    }
    if (accountId && !baseModelId) continue
    // A scopeless row's legacyId is forwarded only in exact
    // legacy shape; an arbitrary string there is not a migration
    // identity and must never ride into the host record.
    const legacyId = identity ? legacyModelId(identity.value)
      : classifyModelId(model.legacyId) === "legacy-v1"
        ? model.legacyId : null
    // Arena tool claims need a named Chat+Text/Code identity; a
    // scopeless Arena row cannot prove its section either, and an
    // explicit unknown site is not a non-Arena site.
    const effectiveSite = identity?.site ?? siteId
    // A scopeless router row cannot prove a named backend on any
    // site; a scoped non-Arena router identity (DeepSeek toggles)
    // keeps its existing eligibility, Arena is judged below.
    // C17: a scopeless row has no exact identity on ANY site, so
    // its tested flags (which belong to some identity) can never
    // tool-claim this row; only a scoped identity can.
    const toolEligible = identity === null
      ? false
      : effectiveSite === "arena"
        ? identity !== null && arenaToolClaimEligible(
            { ...identity, kind: scopedKind ?? model.kind })
        // siteId null is the legacy unspecified-site direct call;
        // an explicit unknown site string fails closed.
        : effectiveSite === null || effectiveSite === undefined
          || KNOWN_SITE_IDS.includes(effectiveSite)
    const tested = capToolClaimFlags(testedFlagsOf(model, now), toolEligible)
    // Owner tool opt-in (WAVE8B-1, model-tests.mjs): tool_call is
    // true on exactly two bases — a validated, unexpired L4+
    // tool-marker proof, or a live owner opt-in for this exact
    // scoped identity. The opt-in is risk acceptance, not evidence:
    // tested flags below are untouched, the host projection labels
    // the model "tools untested (owner enabled)", a recorded marker
    // failure outranks it, and expiry/revoke/identity drift turn it
    // off. Without either basis hosts that gate tool offers on this
    // boolean (OpenCode capabilities.tools) offer no tools — the
    // model chats but cannot read/build — while the harness/MCP
    // chat tools parameter can still attempt the bridge explicitly.
    const optIn = !toolEligible || tested.toolCallClaim === true
        || tested.failed === true
      ? null : activeToolOptIn(toolOptIns, id, now)
    const rawKind = scopedKind ?? model.kind
    const kind = rawKind === "router" || rawKind === "named" ? rawKind : null
    const toolCall = tested.toolCallClaim === true || optIn !== null
    const record = {
      id, name: cleanName,
      tool_call: toolCall,
      capabilities: hostModelCapabilities(toolCall),
      ...(optIn ? { toolOptIn: { ...optIn } } : {}),
      ...(baseModelId ? { baseModelId } : {}),
      attachment: false,
      // Unknown website limits are not represented as verified provider limits.
      modalities: { input: ["text"], output: ["text"] },
      ...(identity ? { identity } : {}),
      ...(legacyId ? { legacyId } : {}),
      ...(kind ? { kind, orchestratorChosen: kind === "router" || model.orchestratorChosen === true } : {}),
      tested, modelTestFlags: tested
    }
    // One identity, two conflicting rows (label drift merged into one
    // listing): last-wins would advertise whichever row came second.
    // Exact duplicates dedupe; conflicting duplicates drop the id.
    if (poisonedIds.has(id)) continue
    const fingerprint = JSON.stringify(record)
    if (recordFingerprints.has(id) && recordFingerprints.get(id) !== fingerprint) {
      delete records[id]
      poisonedIds.add(id)
      continue
    }
    recordFingerprints.set(id, fingerprint)
    records[id] = record
  }
  return records
}
// Prompt-time check for the cookie-paste method's inline field. The
// host calls this before accepting the answer, so an invalid paste is
// refused with no browser launch at all. Row-level detail only (row
// index + rule), never a cookie name, domain value, or value — the same
// detail the helper page reports.
export function cookiePastePromptError(value, site) {
  try { parseSiteCookies(value, site); return null }
  catch (error) {
    const rowDetail = typeof error?.rowIndex === "number" && typeof error?.rule === "string"
      ? ` Cookie row ${error.rowIndex + 1}: ${error.rule}. No cookie name or value is shown.`
      : ""
    if (error?.rule === "empty-paste") return "The cookie paste is empty. Paste your own selected-site cookie as name=value, or paste its JSON export. Nothing was opened or applied, and Google was not reached."
    if (error?.message === "COOKIE_IMPORT_NAME_REQUIRED") {
      const map = siteCookieMap(site)
      const host = new URL(site.url).hostname
      const prefixNote = map?.primaryCookieNamePrefix
        ? ` ${site.label}'s session cookie name begins ${map.primaryCookieNamePrefix} and may be split across several rows, so paste every ${map.primaryCookieNamePrefix}* row together.`
        : ""
      return `The pasted value has no cookie name, and no exact primary cookie name is reviewed for ${site.label}, so it is not guessed.${prefixNote} Paste the full name=value (copy the name and value columns together from DevTools, tab-separated rows are accepted), several name=value pairs separated by ; or newlines, a Cookie: header, or a JSON/Netscape export of ${host} cookies. Google-domain rows in a multi-row export are dropped, never imported.`
    }
    if (typeof error?.rule === "string"
      && error.rule.startsWith("session-row-"))
      return `The session row in this export is unusable (${error.rule.slice("session-row-".length)}), so the whole paste was refused and nothing was applied; any existing signed-in session in the profile was left untouched.${rowDetail} Paste a fresh export that includes a valid session row for ${site.label}.`
    if (error?.message === "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED") return `Google cookies are never accepted.${rowDetail}`
    if (error?.message === "COOKIE_IMPORT_WRONG_SITE") return `Cookies must belong to this site.${rowDetail}`
    if (error?.message === "COOKIE_IMPORT_EXPIRED") return `A cookie has expired.${rowDetail}`
    return `Invalid own-site cookie paste.${rowDetail} Paste it as name=value (for example session=...) or paste the JSON export.`
  }
}
export function responseFor(text, model, stream, conversationId, toolCall = null, extra = null) {
  // Buffered honesty: the website boundary emits no token stream;
  // a streamed response is one compatibility chunk after the proven
  // final answer, never partial text. Say so on every response.
  // Only a well-formed conversation key rides the header/body: a
  // malformed id must not throw at Response construction after a
  // proven answer (losing it) or smuggle header text.
  const safeConversationId = validConversationKey(conversationId)
    ? conversationId : null
  const headers = { ...(safeConversationId
      ? { [CONVERSATION_HEADER]: safeConversationId } : {}),
    "cache-control": "no-store",
    "x-maxrouter-streaming": "buffered",
    "x-maxrouter-native-streaming": "false" }
  const conversation = safeConversationId
    ? { conversation_id: safeConversationId } : {}
  // Hash/count-only compaction record so the host can adopt the
  // compacted history explicitly; never summary text or transcripts.
  // The record is forwarded only when it passes the strict
  // compaction validator — a malformed/forged record carrying
  // prose fields is dropped whole, never echoed verbatim.
  let compaction = {}
  if (extra?.compaction?.record) {
    try {
      compaction = { compaction:
        { record: validateCompactionRecord(extra.compaction.record) } }
    } catch { compaction = {} }
  }
  const guard = sanitizedGuardState(extra) ?? {}
  const arena = sanitizedArenaRouting(extra) ?? {}
  // Dispatch honesty: a cached exact-retry answer is labelled as
  // cached with dispatch_count 0 in body and headers, never
  // presented as a fresh live dispatch (a host model test must not
  // read it as proof the model just answered). Only the runtime's
  // own boolean/count cross; anything malformed is dropped.
  const dispatch = typeof extra?.cached === "boolean"
    && Number.isInteger(extra?.dispatchCount)
    && extra.dispatchCount >= 0 && extra.dispatchCount <= 1024
    ? { cached: extra.cached, dispatch_count: extra.dispatchCount }
    : {}
  if (dispatch.cached !== undefined) {
    headers["x-maxrouter-cached"] = String(dispatch.cached)
    headers["x-maxrouter-dispatch-count"] = String(dispatch.dispatch_count)
  }
  const id = `chatcmpl-browser-${randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  const toolMessage = toolCall
    ? { role: "assistant", content: null, tool_calls: [toolCall] }
    : { role: "assistant", content: text }
  const finish = toolCall ? "tool_calls" : "stop"
  if (!stream) return Response.json({ ...conversation, ...compaction, ...guard, ...arena, ...dispatch, id, object: "chat.completion", created, model,
    choices: [{ index: 0, message: toolMessage, finish_reason: finish }] }, { headers })
  // Buffered compatibility SSE. The website itself still emits ordinary text;
  // the validated envelope is shaped as one host-native tool call here.
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ ...conversation, ...compaction, ...guard, ...arena, ...dispatch, id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`
  const delta = toolCall
    ? { role: "assistant", tool_calls: [{ index: 0, ...toolCall }] }
    : { role: "assistant", content: text }
  return new Response(chunk(delta) + chunk({}, finish) + "data: [DONE]\n\n", {
    headers: { ...headers, "content-type": "text/event-stream" }
  })
}
// One host provider entry. Without an account binding this is the
// legacy per-site entry (provider id = site id, ui2 model ids).
// With a binding {accountId, label, slot, active, profileId} it is
// that account's entry (docs/ACCOUNTS.md): slot 1 keeps the
// maxrouter-<site> route, later accounts are
// maxrouter-<site>--<accountId>, the display name names the label,
// only a credential for THIS account's isolated profile serves the
// entry, and models/chat select by ui3 identity. Both authorize
// methods connect THIS account: the runtime flow is bound to the
// account's registered isolated profile (no fresh unregistered
// profile, no copying from another account), and the minted
// credential names the account so another account's credential
// never serves this entry.
export function defineBrowserProvider(siteId, accountBinding = null) {
  const site = siteById(siteId)
  let binding = null
  if (accountBinding !== null) {
    const { accountId, label, slot, active, profileId } = accountBinding ?? {}
    if (!validProfileId(accountId)
      || !Number.isInteger(slot) || slot < 1 || slot > 5
      || !validProfileId(profileId))
      throw new Error("BROWSER_ACCOUNT_INVALID: account binding needs a stable account ID, slot 1-5 and its isolated profile reference")
    let safeLabel
    try { safeLabel = normalizeAccountLabel(label) }
    catch { safeLabel = `Account ${slot}` }
    binding = Object.freeze({
      accountId, label: safeLabel, slot, active: active === true, profileId,
      route: slot === 1 ? `maxrouter-${siteId}` : `maxrouter-${siteId}--${accountId}`,
      displayName: `MaxRouter · ${site.label} · ${safeLabel}`
    })
  }
  // Host provider id: DeepSeek Chat must not collide with hosts'
  // built-in DeepSeek API vendor ("deepseek"), whose catalogue
  // models would otherwise merge into this browser provider's list
  // (observed live in Magpie: 2 API models shown signed-out).
  const providerId = binding?.route
    ?? (siteId === "deepseek" ? "deepseek-chat" : siteId)
  const boundProfileOf = (auth) => {
    if (!binding) return profileOf(auth, siteId)
    // The credential must name this account (bound form) or be the
    // legacy migrated form for exactly this account's profile.
    const profile = profileOf(auth, siteId, binding.accountId)
    return profile === binding.profileId ? profile : null
  }
  const boundTarget = binding
    ? { accountId: binding.accountId, profileId: binding.profileId } : null
  return async function plugin(_input, options = {}) {
    // Fixture seam: a command sender injected through plugin options
    // is stripped before config validation, so saved config can
    // never carry a function (validateOptions rejects the key) and
    // only code that constructs the plugin can inject one.
    const pluginOptions = options && typeof options === "object"
      && !Array.isArray(options) ? { ...options } : options
    let existingBrowserSender
    if (pluginOptions && typeof pluginOptions === "object"
      && Object.hasOwn(pluginOptions, "existingBrowserSender")) {
      existingBrowserSender = pluginOptions.existingBrowserSender
      delete pluginOptions.existingBrowserSender
    }
    const resolvedOptions = optionsForSite(siteId, pluginOptions)
    // Default (owner rule 2026-12-22): the main entry uses a tab in
    // the already-open Chrome/Edge. Only explicit existingBrowser:
    // false opts into the isolated profile. Account-slot entries
    // (binding) are explicit isolated account profiles by
    // construction and stay isolated unless existingBrowser: true
    // was set explicitly, which then refuses precisely below.
    const existingBrowser = !binding
      && existingBrowserEnabled(resolvedOptions)
    if (existingBrowser && existingBrowserSender !== undefined
      && typeof existingBrowserSender !== "function")
      throw new Error("INVALID_BROWSER_OPTIONS: existingBrowserSender must be a function")
    // Existing-browser mode swaps the runtime only: the tab/session
    // live in the user's already-open Chrome/Edge, there is no
    // isolated profile, no cookie paste and no Confirm tab;
    // discovery runs in the background after manual sign-in.
    // Isolated mode runs only on explicit existingBrowser: false
    // (or an account-slot entry).
    const runtime = existingBrowser
      ? new ExistingBrowserRuntime(siteId, resolvedOptions, existingBrowserSender)
      : new BrowserRuntime(siteId, resolvedOptions)
    const existingUnsupported = existingBrowser
      && !EXISTING_BROWSER_CHAT_SITES.includes(siteId)
    const existingAccountUnsupported = binding !== null
      && resolvedOptions.existingBrowser === true
    // Credential profile for this entry: in existing-browser mode
    // only the sentinel access plus the mode refresh marker serve
    // (an isolated credential, or another site's, is a login
    // failure); isolated/account entries keep profileOf binding.
    // H82-1: an account entry under existingBrowser:true must never
    // fall through to the isolated runtime (authorize/cookie-paste
    // silently created an isolated profile session while chat and
    // discovery refused). Every surface refuses with the exact code,
    // the existing account-mode inner stage and the exact next step:
    // the main entry's already-open tab with manual sign-in, or an
    // explicit existingBrowser:false opt-in for account profiles.
    // No cookie is read, pasted or imported on this refusal path.
    const existingAccountError = () => {
      const error = new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: "
        + "existing-browser mode uses your already-open browser tab "
        + "and its own session; per-account entries belong to the "
        + "isolated-profile mode, so no isolated session was created "
        + "or used and no cookie was pasted or imported")
      error.innerStage = "account-mode"
      error.nextStep = "use this site's main entry and sign in "
        + "manually in the website tab in your already-open browser, "
        + "or set existingBrowser to false for this site to connect "
        + "this account's isolated profile"
      error.dispatchAttempted = false
      error.notDispatched = true
      return error
    }
    const profileOfAuth = (auth) => {
      if (existingAccountUnsupported) return null
      if (!existingBrowser) return boundProfileOf(auth)
      return (auth?.type === "oauth" || auth?.type === "success")
        && auth.access === EXISTING_BROWSER_PROFILE_ID
        && auth.refresh === `browser:${siteId}:existing-browser`
        && auth.accountId === undefined
        ? EXISTING_BROWSER_PROFILE_ID : null
    }
    const assertExistingUsable = (operation = "discovery") => {
      if (existingAccountUnsupported) throw existingAccountError()
      if (existingUnsupported)
        throw failClosedSiteError(siteId, operation)
    }
    const mappingError = (operation) =>
      failClosedSiteError(siteId, operation, "isolated")
      ?? new Error("BROWSER_MAPPING_REQUIRED")
    // Tool opt-ins never advertise tools in existing-browser mode:
    // this runtime returns answer text only (toolCall null), so a
    // tool_call claim would be unproven on this surface.
    // H71-5: opt-ins are re-read fresh at each enumeration/tool
    // turn (like loadClaims below), never captured once at plugin
    // construction: the documented revoke-by-deleting-the-entry
    // plus refresh-models must drop a stale opt-in, and a newly
    // added entry must apply, without a host restart. An explicit
    // plugin-options list still replaces the saved list whole
    // (optionsForSite merge), so an override decision is honored
    // exactly. A config that became unreadable/invalid after
    // construction honors no opt-in (fail closed, tools off);
    // listing and plain chat continue on the resolved options.
    const liveToolOptIns = () => {
      if (existingBrowser) return []
      try {
        return optionsForSite(siteId, pluginOptions).toolOptIns ?? []
      } catch { return [] }
    }
    // Durable model-test claims (claim-store.mjs), read fresh at each
    // enumeration/tool turn so expiry, a newly earned proof and a
    // recorded marker failure apply without a host restart. A
    // corrupt/untrusted file honors no claim and suppresses opt-ins
    // (a marker failure could hide inside it): listing and plain
    // chat continue, tool offers fail closed with the precise code.
    const loadClaims = () => {
      if (existingBrowser) return { claims: [], errorCode: null }
      try { return { claims: readModelTestClaims(), errorCode: null } }
      catch (error) {
        const code = String(error?.message || "").split(":", 1)[0]
        return { claims: [], errorCode:
          ["MODEL_TEST_CLAIM_INVALID", "MODEL_TEST_CLAIMS_UNREADABLE",
            "MODEL_TEST_CLAIMS_UNTRUSTED"].includes(code)
            ? code : "MODEL_TEST_CLAIM_INVALID" }
      }
    }
    // Enrich catalogue rows with both-auth claim flags for the exact
    // advertised identity (ui3 on an account entry, ui2 otherwise):
    // this face cannot observe guest vs signed-in, so a single-auth
    // claim never surfaces here (combinedClaimFlags). A recorded
    // marker failure outranks row flags and any opt-in downstream.
    const enrichRows = (rows, claims, now = Date.now()) => {
      if (!claims.length || !(rows instanceof Map)) return rows
      const enriched = new Map()
      for (const [key, row] of rows) {
        let next = row
        try {
          const scope = row?.identity ?? row?.scope ?? null
          const value = scope?.value ?? row?.value
          // Foreign-site rows never earn this site's claim flags.
          if (value !== undefined
            && (scope?.site === undefined || scope?.site === null
              || scope.site === siteId)) {
            const evidence = routerEvidenceOf(row, scope, siteId)
            const scoped = createModelIdentity({
              site: scope?.site ?? siteId, mode: scope?.mode,
              modality: scope?.modality, provider: scope?.provider,
              value, ...evidence
            })
            const advertisedId = binding
              ? createAccountModelIdentity({
                  accountSlot: binding.accountId, site: scoped.site,
                  mode: scoped.mode, modality: scoped.modality,
                  provider: scoped.provider, value: scoped.value,
                  ...evidence
                }).id
              : scoped.id
            const combined = combinedClaimFlags(claims, {
              site: siteId, model: advertisedId,
              mode: scoped.mode ?? undefined,
              modality: scoped.modality ?? undefined,
              provider: scoped.provider ?? undefined
            }, { now })
            const rowFlags = testedFlagsOf(row, now)
            if (combined.failed || combined.level > rowFlags.level)
              next = { ...row, tested: combined, modelTestFlags: combined }
          }
        } catch { /* an unscoped row keeps its own validated flags */ }
        enriched.set(key, next)
      }
      if (rows.catalogue)
        Object.defineProperty(enriched, "catalogue",
          { value: rows.catalogue })
      return enriched
    }
    // Empty projection (H50-3): discovery returning rows that all
    // drop (foreign/malformed) or no rows at all is an explicit
    // catalogue-empty unknown, never a green empty list hosts
    // render as "site offers no models" or a successful refresh.
    const catalogueEmptyError = () => {
      const error = new Error(
        `BROWSER_CATALOGUE_EMPTY: no usable ${site.label} models were listed; the catalogue state is unknown/incomplete, not proof the site offers no models, and nothing was dispatched`)
      error.innerStage = "catalogue-validate"
      error.nextStep =
        "check sign-in in the browser tab, then refresh models; do not treat the empty list as the site offering no models"
      return error
    }
    const recordsFor = (rows, now = Date.now()) => {
      const { claims, errorCode } = loadClaims()
      return modelRecords(enrichRows(rows, claims, now), siteId, now,
        errorCode ? [] : liveToolOptIns(),
        existingBrowser ? null : binding?.accountId ?? null)
    }
    // Capability gate for tool-bearing provider turns (Magpie's
    // gateway defaults tool_call:true, so the host may offer schemas
    // to an untested model whatever the plugin advertised): schemas
    // reach the website only on validated L4+ proof usable on this
    // auth-blind face (row flags or both-auth claims) or a live
    // owner opt-in for the exact identity, never over a recorded
    // marker failure. Refusal spends no website turn; plain chat
    // (no tools / empty / tool_choice:"none") is never gated, and
    // explicit MCP maxrouter_chat tools stay the trusted-host path.
    const assertToolUseAllowed = async (profile, modelId, signal) => {
      const now = Date.now()
      if (existingBrowser) {
        // C13: the opt-in remedy can never work here (opt-ins name
        // scoped identities existing-browser mode does not have),
        // so name the real blocker and remedy instead.
        const error = new Error("BROWSER_TOOL_EXISTING_BROWSER_UNSUPPORTED")
        error.innerStage = "tool-gate-existing-browser"
        error.nextStep = "connect the site in the isolated browser profile for tool use, or send plain chat without tools in existing-browser mode"
        throw error
      }
      const { claims, errorCode } = loadClaims()
      if (errorCode) throw new Error(errorCode)
      // One fresh snapshot for the whole gate decision (H71-5).
      const toolOptIns = liveToolOptIns()
      const optIn = activeToolOptIn(toolOptIns, modelId, now)
      const recordFrom = (rows) => {
        const records = modelRecords(enrichRows(rows, claims, now), siteId,
          now, toolOptIns, binding?.accountId ?? null)
        if (records[modelId]) return records[modelId]
        // G3: two records sharing one legacy id are two identities;
        // first-match would gate tools on the wrong one.
        const legacyMatches = Object.values(records)
          .filter((entry) => entry.legacyId === modelId)
        return legacyMatches.length === 1 ? legacyMatches[0] : null
      }
      // C36-7: cachedCatalogue returns the latest catalogue of ANY
      // scope for the profile, so a cache miss may mean "wrong
      // scope cached", not "model absent/untested". On a miss,
      // refresh discovery once and re-judge; a present-but-untested
      // record is proven and never refresh-looped. A failed
      // refresh keeps the fail-closed gate refusal (the runtime
      // records the discovery error precisely).
      const recordWithRefreshOnMiss = async () => {
        const cached = runtime.cachedCatalogue?.(profile)
        if (!cached) return recordFrom(await runtime.models(profile, signal))
        const record = recordFrom(cached)
        if (record) return record
        try {
          return recordFrom(
            await runtime.models(profile, signal, { forceRefresh: true }))
        } catch { return null }
      }
      if (optIn && siteId !== "arena" && siteId !== "g4f") {
        const combined = combinedClaimFlags(claims,
          { site: siteId, model: modelId }, { now })
        if (combined.failed) throw new Error("BROWSER_TOOL_TEST_FAILED")
        // A warm catalogue that does not list this identity as a
        // tool-claimed own-site model contradicts the opt-in
        // shortcut (foreign/absent identity): fail closed instead
        // of tool-claiming it on this site. A cold cache keeps the
        // established shortcut; runtime model lookup still gates.
        if (runtime.cachedCatalogue?.(profile)) {
          const cachedRecord = await recordWithRefreshOnMiss()
          if (cachedRecord?.tested?.failed === true)
            throw new Error("BROWSER_TOOL_TEST_FAILED")
          if (cachedRecord?.tool_call !== true)
            throw new Error("BROWSER_TOOL_OPT_IN_REQUIRED")
        }
        return
      }
      const record = await recordWithRefreshOnMiss()
      if (record?.tool_call === true) return
      if (record?.tested?.failed === true)
        throw new Error("BROWSER_TOOL_TEST_FAILED")
      throw new Error("BROWSER_TOOL_OPT_IN_REQUIRED")
    }
    // Mapping-required includes Arena with a custom selector map but
    // no explicit catalogueScope (scope is wired through
    // config/options into the runtime). Candidate Arena (no custom
    // map) is not mapping-required: it connects only when structural
    // discovery validates uniquely on the signed-in page, and fails
    // closed with zero dispatch otherwise (runtime.mappingRequired).
    const mappingRequired = runtime.mappingRequired()
    // No presented profile means "not connected yet", which is a
    // login demand only on login-gated sites. Guest-mapped sites
    // (Duck.ai, Gemma) need no sign-in: naming LOGIN_REQUIRED there
    // sent the owner to sign in for a guest catalogue and filled
    // the bug monitor with a false cause on every host poll.
    const notConnectedCode = () => SITE_SURFACES[siteId]?.auth.guestChat === "mapped"
      ? existingBrowser ? "EXISTING_BROWSER_NOT_CONNECTED"
        : "BROWSER_ACCOUNT_NOT_CONNECTED"
      : "BROWSER_LOGIN_REQUIRED"
    const refreshActions = [
      { id: "refresh-models", label: "Refresh models from connected session" },
      { id: "list-conversations", label: "List managed conversation IDs" },
      { id: "close-conversation", label: "Close a managed conversation tab" },
      { id: "discovery-status", label: "Show last model discovery error" }
    ]
    // Provider-level bug-monitor records (chat refusals before the
    // runtime is entered): initiated without awaiting locked file
    // work, flushed boundedly on dispose, never prompt content.
    const pendingBugRecords = new Set()
    // C20: account-bound catalogue misses are negative-cached
    // briefly so a stale/invalid ui3 id cannot force a full
    // discovery on every chat; a hit clears the entry.
    const accountMissUntil = new Map()
    const recordProviderChatRefusal = (error, modelId, messageCount, startedAt) => {
      const errorClass = classifyBugError(error)?.class
      const outcome = errorClass === "cancelled" ? "cancelled"
        : errorClass === "uncertain" ? "uncertain"
        : ["human-required", "rate-limit", "access-denied",
            "login-required", "quota-login", "terms-required",
            "not-connected", "site-refused", "network"].includes(errorClass)
          ? "blocked" : "failed"
      let recording
      try {
        recording = recordBugEvent({
          site: siteId, operation: "chat", stage: "chat-routing",
          outcome, durationMs: Date.now() - startedAt,
          model: { id: typeof modelId === "string" ? modelId : null },
          error, counts: { messageCount, dispatchCount: 0 },
          retry: { dispatched: false },
          detail: { phase: "pre-dispatch" }
        })
      } catch { return }
      const pending = Promise.resolve(recording).catch(() => {})
      pendingBugRecords.add(pending)
      pending.then(() => pendingBugRecords.delete(pending))
    }
    // H82-1: the account/existing-browser authorize refusal never
    // enters a runtime, so the provider records it itself with the
    // exact stage (connect-open vs cookie-paste), innerStage
    // account-mode and next step riding the error; the monitor maps
    // the code to owner-choice-required / reconnect-website. No
    // cookie value or prompt content is ever recorded.
    const authorizeExistingAccountRefusal = (stage) => async () => {
      const error = existingAccountError()
      let recording
      try {
        recording = recordBugEvent({
          site: siteId, operation: "connect", stage,
          outcome: "blocked", durationMs: 0, error,
          counts: { dispatchCount: 0 },
          retry: { dispatched: false },
          detail: { phase: "pre-dispatch" }
        })
      } catch { recording = null }
      if (recording) {
        const pending = Promise.resolve(recording).catch(() => {})
        pendingBugRecords.add(pending)
        pending.then(() => pendingBugRecords.delete(pending))
      }
      throw error
    }
    return {
      dispose: async () => {
        await runtime.dispose()
        if (pendingBugRecords.size) {
          let timer
          try {
            await Promise.race([Promise.allSettled([...pendingBugRecords]),
              new Promise((resolve) => { timer = setTimeout(resolve, 1_000) })])
          } finally { clearTimeout(timer) } // awaited bound: ref'd, never outlives the race
        }
      },
      async "chat.headers"(input, output) {
        const provider = input?.model?.providerID ?? input?.provider?.id
        if (!output?.headers) return
        // Fail closed: stale or spoofed scope headers (either the
        // x-maxrouter-* or legacy x-multiverse-* spelling, any casing)
        // never survive this provider's hook — including on a foreign
        // provider's request, where our conversation/agent scope must
        // not leak — and an invalid agent identity never degrades
        // into the shared unscoped namespace. Only the
        // x-maxrouter-* spelling is emitted below.
        // Sibling ownership (C36-3): the host runs every registered
        // MaxRouter instance's hook over these same headers, so when
        // the target sibling already ran and claimed exactly the
        // values now present, this foreign instance must preserve
        // them (legacy names still stripped) instead of stripping
        // the request into the shared unscoped namespace — which
        // also removed the F11 invalid-identity sentinels. Anything
        // unclaimed, tampered, or claimed for another target is
        // stripped as before, so scope never leaks to a foreign
        // provider and a reused headers object cannot carry a stale
        // claim into a request for a different provider.
        if (provider !== providerId
            && preserveSiblingScopeHeaders(output.headers, provider))
          return
        stripScopeHeaders(output.headers)
        forgetScopeClaim(output.headers)
        if (provider !== providerId) return
        // Hosts may present the agent as {name} / {id}; coerce to
        // its label instead of poisoning every request with an
        // invalid-agent scope.
        const agent = agentLabelOf(input.agent)
        const agentInvalid = agent !== undefined && agent !== null && agent !== ""
          && (typeof agent !== "string" || !agent.trim() || agent.length > 256)
        // Identity degradation fails closed (F11): a present-but-invalid
        // session or agent identity is forwarded as an invalid scope
        // the bridge refuses, never silently dropped into the shared
        // unscoped namespace where agents would merge.
        // Magpie's plugin host always sends sessionID as a string
        // (`sessionID: session ?? ""`), so "" is its no-session
        // shape (model test / gateway probe), identical to an absent
        // sessionID. Poisoning it with the sentinel refused every
        // such chat pre-dispatch. Any other present-but-invalid
        // session still fails closed below.
        if (input?.sessionID !== undefined && input?.sessionID !== null
          && input.sessionID !== ""
          && !validConversationKey(input.sessionID)) {
          setScopeHeader(output.headers, CONVERSATION_HEADER, "invalid-conversation-identity!")
          if (agentInvalid) setScopeHeader(output.headers, AGENT_HEADER, "invalid-agent-identity")
          // Claim the F11 sentinels too: a later sibling hook must
          // not strip them into the shared unscoped namespace.
          claimScopeHeaders(output.headers, providerId)
          return
        }
        // Absent/empty session: no conversation header, but the
        // agent scope still rides the request; dropping it would
        // merge distinct agents into the shared unscoped namespace.
        if (validConversationKey(input?.sessionID))
          setScopeHeader(output.headers, CONVERSATION_HEADER, input.sessionID)
        if (agentInvalid) setScopeHeader(output.headers, AGENT_HEADER, "invalid-agent-identity")
        else if (typeof agent === "string" && agent.trim()) setScopeHeader(output.headers, AGENT_HEADER, digest(agent.trim()))
        // Claim exactly what this instance set (absence included),
        // so later sibling hooks preserve it and anything added or
        // changed after this hook is stripped by the next sibling.
        claimScopeHeaders(output.headers, providerId)
      },
      async config(config) {
        config.provider ||= {}
        config.provider[providerId] = {
          name: binding?.displayName ?? site.label, npm: "@ai-sdk/openai-compatible", api: DUMMY_BASE,
          options: { baseURL: DUMMY_BASE, apiKey: "local-browser-only", maxRetries: 0 }, models: {}
        }
      },
      auth: {
        actions: refreshActions,
        async action(name, getAuth, payload = {}) {
          if (!refreshActions.some((entry) => entry.id === name))
            return { ok: false, message: "BROWSER_REQUEST_INVALID",
              lastDiscoveryError:
                runtime.lastDiscoveryError(binding?.profileId ?? null) }
          if (!payload || typeof payload !== "object" || Array.isArray(payload))
            return { ok: false, message: "BROWSER_REQUEST_INVALID",
              lastDiscoveryError:
                runtime.lastDiscoveryError(binding?.profileId ?? null) }
          const profile = profileOfAuth(await getAuth?.())
          // Error face of this entry: the authenticated profile, or
          // the bound account's profile when no credential is
          // presented — never another account's recorded error.
          const errorProfile = profile ?? binding?.profileId ?? null
          if (name === "discovery-status") {
            // Precise partial state: while discovery runs, a host
            // list missing this site is partial, not proof the
            // site offers no models.
            const discoveryState = typeof runtime.discoveryState === "function"
              ? runtime.discoveryState(errorProfile) : null
            const boundError = runtime.lastDiscoveryError(errorProfile)
            return { ok: true, lastDiscoveryError: boundError,
              discoveryState,
              message: discoveryState?.partial
                ? `Model discovery is still running for ${site.label}; the current model list is partial and absence is not proof the site offers no models; no automatic retry was sent`
                : boundError
                  ? `Last model discovery failed: ${boundError.code}${boundError.innerStage ? ` (inner stage ${boundError.innerStage})` : ""}; zero models are listed for an unsupported site and no automatic retry was sent${boundError.nextStep ? `. Next step: ${boundError.nextStep}` : ""}`
                  : "No model discovery error recorded" }
          }
          if (name !== "discovery-status"
            && (existingUnsupported || existingAccountUnsupported)) {
            const code = existingAccountUnsupported
              ? "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED"
              : "EXISTING_BROWSER_SITE_UNSUPPORTED"
            const detail = existingUnsupported
              ? failClosedSiteDetail(siteId, "discovery") : null
            runtime.noteDiscoveryError?.(detail
              ? failClosedSiteError(siteId, "discovery") : code,
              { profile: errorProfile })
            return { ok: false, message: code, models: {},
              ...(detail ? { innerStage: detail.innerStage,
                nextStep: detail.nextStep, detail: detail.message } : {}),
              lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
          }
          // No selectable models on any host while the chat map is
          // missing: refresh refuses precisely before login/discovery,
          // never a stale or catalogue-only list.
          if (name === "refresh-models" && mappingRequired) {
            const error = mappingError("discovery")
            const detail = failClosedSiteDetail(siteId, "discovery", "isolated")
            runtime.noteDiscoveryError?.(error, { profile: errorProfile })
            return { ok: false, message: "BROWSER_MAPPING_REQUIRED",
              models: {},
              ...(detail ? { innerStage: detail.innerStage,
                nextStep: detail.nextStep, detail: detail.message } : {}),
              lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
          }
          if (!profile) {
            const code = notConnectedCode()
            runtime.noteDiscoveryError?.(code, { profile: errorProfile })
            return { ok: false, message: code,
              lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
          }
          try {
            if (name === "list-conversations") return { ok: true, conversations: [...runtime.pool(profile).entries.values()].map(({ id, model, lastUsed, agent }) => ({ id, model, lastUsed, agent })) }
            if (name === "close-conversation") {
              if (!validConversationKey(payload.conversationId) || payload.agent && !/^[a-f0-9]{64}$/.test(payload.agent)) return { ok: false, message: "BROWSER_INVALID_CONVERSATION" }
              return { ok: await runtime.closeConversation(profile, payload.conversationId, payload.agent || ""), message: runtime.reuseConnectedTab ? "Local conversation closed; the connected website tab stays open. Website history is not deleted" : "Only the local tab is closed; website history is not deleted" }
            }
            if (name !== "refresh-models") return { ok: false, message: "BROWSER_REQUEST_INVALID" }
            const refreshedModels = recordsFor(
              await runtime.models(profile, undefined, { forceRefresh: true }))
            if (!Object.keys(refreshedModels).length) {
              const error = catalogueEmptyError()
              runtime.noteDiscoveryError?.(error, { profile: errorProfile })
              return { ok: false, message: "BROWSER_CATALOGUE_EMPTY",
                models: {}, innerStage: error.innerStage,
                nextStep: error.nextStep, detail: error.message,
                lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
            }
            return { ok: true, models: refreshedModels,
              lastDiscoveryError: null, message: "Live browser model list refreshed" }
          } catch (error) {
            // Z9: keep the exact sanitized stage/next step, not
            // only the bare code.
            const innerStage = safeInnerStage(error)
            const nextStep = safeNextStep(error)
            return { ok: false, message: safeFailure(error),
              ...(innerStage ? { innerStage } : {}),
              ...(nextStep ? { nextStep } : {}),
              lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
          }
        },
        provider: providerId,
        // 'oauth' is the HOST's asynchronous browser-flow type, not a claim
        // that the website gives this plugin a Google OAuth client.
        methods: [{
          type: "oauth",
          label: existingAccountUnsupported
            ? "Connect website · existing browser tab · account entry unsupported (use the main entry, or existingBrowser:false for account profiles)"
            : existingBrowser
              ? existingUnsupported
                ? "Open website tab · existing browser · chat map missing (fails closed)"
                : "Connect website · existing browser tab"
              : `${mappingRequired ? "Open website setup (chat map missing)" : runtime.arenaCandidate ? "Connect website (candidate driver, live proof pending)" : "Connect website"} · ${(site.id === "duckai" || site.id === "gemma") ? "Guest (no registration)" : "isolated browser"}${binding ? ` · ${binding.label}` : ""}`,
          // Manual sign-in (including the website's own Google
          // button where offered) happens in this account's
          // isolated profile, or in the existing browser tab in
          // existing-browser mode; nothing is automated or
          // substituted, and no cookie is read in that mode.
          // H82-1: an account entry under existingBrowser:true
          // refuses here instead of authorizing the isolated
          // runtime that construction fell back to.
          authorize: existingAccountUnsupported
            ? authorizeExistingAccountRefusal("connect-open")
            : () => runtime.authorize("browser", undefined, boundTarget)
        }, existingBrowser || existingAccountUnsupported ? {
          // No cookie paste in existing-browser mode: the second
          // entry is the same open-tab + discover flow, labelled so
          // nobody pastes a cookie into it. No prompts are declared.
          // An account entry under existingBrowser:true refuses the
          // same way (H82-1): no prompt, no import, no isolated
          // session; cookie paste needs existingBrowser:false.
          type: "oauth",
          // Name the exact opt-in that reaches cookie paste, so
          // the default entry never reads as a dead end.
          label: existingAccountUnsupported
            ? "Connect website · existing browser tab · account entry unsupported · no cookie paste (paste needs existingBrowser:false)"
            : existingUnsupported
              ? "Open website tab · existing browser · chat map missing · no cookie paste (paste needs existingBrowser:false)"
              : "Connect website · existing browser tab · no cookie paste (paste needs existingBrowser:false)",
          authorize: existingAccountUnsupported
            ? authorizeExistingAccountRefusal("cookie-paste")
            : () => runtime.authorize("browser", undefined, boundTarget)
        } : {
          type: "oauth", label: `Paste own site cookies · empty local field${mappingRequired ? " · session first, chat map pending" : runtime.arenaCandidate ? " · candidate driver, live proof pending" : ""}${binding ? ` · ${binding.label}` : ""}`,
          // Inline paste (owner rule): a prompting host asks this
          // method's prompts one at a time and passes the answers to
          // authorize(); Magpie passes inputs only when prompts are
          // declared (host.js authorize), so this declaration is what
          // makes the inline path reachable there. One password prompt
          // (typed unseen) carries the own-site cookie paste — plain
          // name=value, or the JSON export; the plugin validates it
          // before any launch. Hosts that pass nothing keep
          // the loopback helper-page flow. The value is never stored,
          // logged or echoed by the plugin; it transits the host's own
          // input channel in the inline path, which the plugin cannot
          // control — see AGENTS.md.
          prompts: [{
            key: "cookies",
            type: "password",
            message: (site.id === "infinall"
              ? "Paste your own Infinall cookie: the refresh_token value alone, refresh_token name=value, or a JSON/Netscape export of app.infinall.ai cookies"
              : `Paste your own ${site.label} cookies for ${new URL(site.url).hostname}: export ALL cookies for that domain (JSON or Netscape) — a session often needs several cookies, one name=value may not sign you in. Cookie:/Set-Cookie: header and curl -b forms also work`)
              + ". Never another site's cookies. One attempt: if the site then shows a consent/language screen, finish it in the browser window and reconnect; the paste is not stored",
            placeholder: site.id === "infinall" ? "refresh_token=... (or its value alone)" : "session=...",
            validate: (value) => cookiePastePromptError(value, site)
          }],
          authorize: (inputs) => runtime.authorize("cookie-paste", typeof inputs === "string" ? inputs : inputs?.cookies, boundTarget)
        }],
        async loader(getAuth) {
          return {
            apiKey: "local-browser-only", baseURL: DUMMY_BASE, maxRetries: 0,
            async fetch(input, init = {}) {
              const request = input instanceof Request ? input : null
              let url
              const policyRefusal = () => Response.json({ error: {
                code: "BROWSER_ONLY_POLICY",
                message: "Only the local browser chat bridge is available. No remote API fallback.",
                type: "browser_bridge_error",
                dispatch_attempted: false, automatic_retry: false
              } }, { status: 400 })
              try { url = new URL(typeof input === "string" || input instanceof URL ? input : input.url) }
              catch { return policyRefusal() }
              if (url.origin !== new URL(DUMMY_BASE).origin || url.pathname !== "/v1/chat/completions" || (init.method || request?.method || "GET").toUpperCase() !== "POST") {
                return policyRefusal()
              }
              const chatStartedAt = Date.now()
              let enteredRuntime = false
              let presentedModelId = null
              let messageCount = 0
              // Monitor metadata only, from an already-materialized
              // string body: a login/mapping refusal precedes the
              // real body read, but its event should still name the
              // presented model. Parse failure changes nothing —
              // precedence and the real read below are untouched,
              // and only the sanitized model id/count can land.
              if (typeof init.body === "string"
                && init.body.length <= 2_097_152) {
                try {
                  const peek = JSON.parse(init.body)
                  if (typeof peek?.model === "string")
                    presentedModelId = peek.model
                  if (Array.isArray(peek?.messages))
                    messageCount = peek.messages.length
                } catch { /* real parse below reports it precisely */ }
              }
              try {
                const liveAuth = await getAuth()
                assertExistingUsable("chat")
                const profile = profileOfAuth(liveAuth)
                // Mapping-required precedes login-required: signing
                // in cannot repair a missing map/scope. A credential
                // naming another account stays a login/identity
                // failure first.
                if (mappingRequired && !(binding && liveAuth?.access && !profile))
                  throw mappingError("chat")
                if (!profile) throw new Error(notConnectedCode())
                // K28-3: an explicit init.signal:null /
                // init.headers:null clears the Request's value
                // (fetch init semantics); ?? resurrected the
                // cleared signal/headers. Only an absent key
                // inherits from the original Request.
                const signal = "signal" in init
                  ? init.signal ?? undefined : request?.signal
                const raw = await readBridgeBody(request, init.body, signal)
                let body
                try { body = JSON.parse(raw) } catch { throw new Error("INVALID_MESSAGES") }
                if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_MESSAGES")
                const headers = new Headers("headers" in init
                  ? init.headers ?? undefined : request?.headers)
                const scope = conversationScope(headers, body)
                // Magpie's gateway names models provider/model
                // (duckai/ui2-…); the runtime catalogue keys are the
                // bare scoped ids. Strip only this provider's exact
                // prefix — a foreign prefix stays and fails closed
                // downstream — and keep the presented form in the
                // response. Bare ids pass through unchanged.
                const presentedModel = body.model
                presentedModelId = typeof body.model === "string"
                  ? body.model : null
                messageCount = Array.isArray(body.messages)
                  ? body.messages.length : 0
                const modelId = typeof body.model === "string"
                    && body.model.startsWith(`${providerId}/`)
                  ? body.model.slice(providerId.length + 1) : body.model
                // Account-bound entry: verify the ui3 selection
                // against this account's catalogue and translate to
                // the runtime's ui2 base; the response still names
                // the presented ui3 identity.
                let dispatchBody = { ...body, model: modelId }
                if (binding) {
                  if (!parseAccountModelId(modelId))
                    throw new Error("BROWSER_ACCOUNT_IDENTITY_REQUIRED: select the account-scoped ui3 model ID listed for this account")
                  const findBase = (rows) => {
                    for (const row of rows?.values() ?? []) {
                      const scopeRow = row?.identity ?? row?.scope ?? null
                      const value = scopeRow?.value ?? row?.value
                      if (value === undefined) continue
                      // A foreign-site row never translates onto
                      // this site's account (H50-2).
                      if (scopeRow?.site !== undefined
                        && scopeRow?.site !== null
                        && scopeRow.site !== siteId) continue
                      try {
                        const identity = createAccountModelIdentity({
                          accountSlot: binding.accountId,
                          site: scopeRow?.site ?? siteId, mode: scopeRow?.mode,
                          modality: scopeRow?.modality, provider: scopeRow?.provider,
                          value, ...routerEvidenceOf(row, scopeRow, siteId)
                        })
                        if (identity.id === modelId) return identity.baseModelId
                      } catch {}
                    }
                    return null
                  }
                  let base = findBase(runtime.cachedCatalogue?.(profile))
                  if (!base) {
                    const missKey = `${profile}\0${modelId}`
                    if ((accountMissUntil.get(missKey) ?? 0) > Date.now())
                      throw new Error("BROWSER_MODEL_UNAVAILABLE")
                    base = findBase(await runtime.models(
                      profile, signal, { forceRefresh: true }))
                    if (base) accountMissUntil.delete(missKey)
                    else {
                      if (accountMissUntil.size >= 256)
                        accountMissUntil.clear()
                      accountMissUntil.set(missKey, Date.now() + 60_000)
                    }
                  }
                  if (!base) throw new Error("BROWSER_MODEL_UNAVAILABLE")
                  dispatchBody = { ...body, model: base }
                }
                // Tool-bearing turns pass the capability gate before
                // any schema or website turn is spent; the gate's
                // catalogue read (cache-first) sends no chat.
                if (Array.isArray(body.tools) && body.tools.length > 0
                    && body.tool_choice !== "none") {
                  // Schema-shape validation first: a malformed tool
                  // offer fails with its precise code, never masked
                  // by (or spending) the capability catalogue read.
                  normalizeToolRequest(body)
                  await assertToolUseAllowed(profile, modelId, signal)
                }
                enteredRuntime = true
                const result = await runtime.chatTurn(profile, dispatchBody, signal, scope)
                return responseFor(result.text, presentedModel, body.stream === true, result.conversationId, result.toolCall, result)
              } catch (error) {
                // A chat refusal before the runtime is entered
                // (login/mapping/invalid request/account identity)
                // is still a chat event in the canonical timeline,
                // recorded exactly once here; once chatTurn is
                // entered the runtime records its own started and
                // terminal particles and this must not duplicate.
                if (!enteredRuntime)
                  recordProviderChatRefusal(error, presentedModelId,
                    messageCount, chatStartedAt)
                const code = safeFailure(error)
                // Surface only allowlisted diagnostic tags: the staged UI
                // wait (ui.mjs) and the runtime stage (runtime.mjs). Raw
                // browser text can contain selectors, URLs or page content
                // and is never returned. Untagged failures keep the generic
                // message, so no new detail leaks by default.
                const uiStage = /^BROWSER_UI_TIMEOUT: ([a-z0-9-]+)$/.exec(String(error?.message || ""))?.[1]
                const browserStage = typeof error?.browserStage === "string" && /^[a-z-]+$/.test(error.browserStage) ? error.browserStage : null
                const innerStage = typeof error?.innerStage === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(error.innerStage) ? error.innerStage : null
                const layoutDetail = typeof error?.layoutDetail === "string"
                  && /^(?:(?:composer|send|new-chat|model-trigger)=\d+ ?)+$|^(?:(?:composer|send|new-chat|model-trigger)=\d+ )*viewport=\d+x\d+$/.test(error.layoutDetail)
                  ? error.layoutDetail : null
                const snifferDetail = typeof error?.snifferDetail === "string"
                  && /^(?:ans=\d+ )?(?:busy=\d+ )?(?:err=\d+ )?(?:btns=[A-Za-z0-9_.\-|]{1,140} )?(?:fp=[0-9a-f]{8})?$/.test(error.snifferDetail)
                  && error.snifferDetail.length <= 160
                  ? error.snifferDetail : null
                const stateDetail = typeof error?.stateDetail === "string"
                  && /^state=lane\d+\/\d+,gate\d+,entries\d+,warm\d+,uncertain\d+,guardSaturated[01],pages\d+$/.test(error.stateDetail)
                  ? error.stateDetail : null
                const boundDetail = typeof error?.boundDetail === "string"
                  && /^[a-z-]+(?::[A-Za-z0-9_.-]+)?(?:>\d+)?$/.test(error.boundDetail)
                  ? `bound ${error.boundDetail}` : null
                const identityDetail = code === "BROWSER_INVALID_CONVERSATION"
                  && typeof error?.identityField === "string"
                  && /^[a-z0-9_-]{1,64}$/.test(error.identityField)
                  ? `identity field ${error.identityField}` : null
                const detail = [identityDetail, uiStage, boundDetail, browserStage ? `stage ${browserStage}` : null,
                  innerStage && innerStage !== browserStage ? `inner ${innerStage}` : null,
                  error?.challengeWaiting ? "challenge-waiting" : null,
                  layoutDetail, snifferDetail, stateDetail].filter(Boolean).join(" ")
                // Sanitized stall surfacing: only a generated UUID
                // checkpoint ID and a boolean resumable flag may ride
                // the error; never page text, URLs or transcripts.
                const checkpointId = typeof error?.checkpointId === "string"
                  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(error.checkpointId)
                  ? error.checkpointId : null
                const resumable = error?.resumable === true
                const guard = sanitizedGuardState(error)
                const arena = sanitizedArenaRouting(error)
                const refusal = sanitizedRefusalState(error)
                const dispatch = sanitizedDispatchState(error)
                // H71-2: a dispatched/uncertain turn carries its
                // exact inner stage and next step structured, not
                // only inside guidance prose; a missing next step
                // is synthesized as do-not-resend, never resend.
                const dispatchRisk = dispatch
                  && dispatch.dispatchAttempted !== false
                // H84-4: structured next_step must pass the same
                // resend filter as guidance prose; a producer
                // nextStep inviting resend (or claiming nothing
                // was sent) beside dispatch risk is replaced by
                // the exact do-not-resend/reconcile step.
                const rawStructuredNextStep = safeNextStep(error)
                const structuredNextStep = dispatchRisk
                  ? (rawStructuredNextStep
                      && !invitesResendText(rawStructuredNextStep)
                      ? rawStructuredNextStep
                      : "do not resend this turn; check the site tab and reconcile it from tab evidence before any new dispatch")
                  : (rawStructuredNextStep ?? null)
                const guidance = siteGuidance(code, siteId, error)
                const unsupported = error?.unsupportedByDesign === true
                  || code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
                return Response.json({ error: {
                  code,
                  message: unsupported
                    ? `${code}${detail ? `: ${detail}` : ""}. ${guidance ?? "Unsupported by design; zero models are listed and nothing was dispatched."}`
                    : `${code}${detail ? `: ${detail}` : ""}. No automatic retry was sent.${guidance ? ` ${guidance}` : " Check the bug monitor record for this exact code and stage before sending a new deliberate request."}`,
                  type: "browser_bridge_error",
                  ...(unsupported && innerStage
                    ? { inner_stage: innerStage,
                        unsupported_by_design: true,
                        ...(() => { const step = safeNextStep(error)
                          return step && !invitesResendText(step)
                            ? { next_step: step } : {} })() } : {}),
                  ...(checkpointId ? { checkpoint_id: checkpointId } : {}),
                  ...(resumable ? { resumable: true } : {}),
                  ...(error?.challengeWaiting ? { challenge_waiting: true } : {}),
                  ...(refusal ? {
                    ...(refusal.httpStatus !== undefined
                      ? { http_status: refusal.httpStatus } : {}),
                    ...(refusal.diagnosis
                      ? { diagnosis: refusal.diagnosis } : {}),
                    ...(refusal.quotaGate
                      ? { quota_gate: refusal.quotaGate } : {})
                  } : {}),
                  ...(innerStage ? { inner_stage: innerStage } : {}),
                  ...(structuredNextStep
                    ? { next_step: structuredNextStep } : {}),
                  ...(dispatch ? {
                    // H71-2: explicit unknown is null (with the
                    // uncertain state named), never false/absent.
                    dispatch_attempted: dispatch.dispatchAttempted,
                    ...(dispatch.dispatchAttempted === null
                      ? { dispatch_state: "uncertain" } : {}),
                    automatic_retry: false
                  } : refusal ? {
                    // Explicit unknown refusal dispatch is null,
                    // never dispatch_attempted:false; absent only
                    // when no stamp exists (sanitizedRefusalState).
                    ...("dispatchAttempted" in refusal
                      ? { dispatch_attempted: refusal.dispatchAttempted,
                          ...(refusal.dispatchAttempted === null
                            ? { dispatch_state: "uncertain" } : {}) }
                      : {}),
                    automatic_retry: false
                  } : !enteredRuntime ? {
                    // C4: a refusal before the runtime is entered
                    // dispatched nothing; say so explicitly instead
                    // of leaving hosts to guess (and retry).
                    dispatch_attempted: false, automatic_retry: false
                  } : { automatic_retry: false }),
                  ...(guard ? { guardDecision: guard.guardDecision,
                    guardEscalations: guard.guardEscalations } : {}),
                  ...(arena ? { arenaRouting: arena.arenaRouting } : {})
                } }, {
                  // Not 401: there is no API key here, and hosts render
                  // 401 as generic "API key is invalid", masking the
                  // precise code + guidance above (owner dsh AUTH).
                  // Paused/conflict/switch/checkpoint states are 409:
                  // the request conflicts with durable task state and
                  // resumes after the owner action, not a server fault.
                  status: code === "BROWSER_LOGIN_REQUIRED" || code === "BROWSER_SESSION_EXPIRED" || code === "BROWSER_ACCOUNT_NOT_CONNECTED" || code === "EXISTING_BROWSER_NOT_CONNECTED" ? 502 : code === "BROWSER_CANCELLED" ? 499 : code === "INVALID_MESSAGES" || code === "BROWSER_TEXT_ONLY" || code.startsWith("BROWSER_TOOL_") || code.startsWith("MODEL_TEST_CLAIM") || code === "BROWSER_UNSUPPORTED_PARAMETER" || code === "BROWSER_INVALID_CONVERSATION" || code === "BROWSER_BOUNDS_EXCEEDED" || code.startsWith("BROWSER_COMPACTION_") || code.startsWith("BROWSER_AGENT_") || code === "BROWSER_ACCOUNT_IDENTITY_REQUIRED" || code === "BROWSER_ACCOUNT_INVALID" ? 400 : code.startsWith("BROWSER_CONVERSATION_") || code === "BROWSER_TURN_UNCERTAIN" || code === "BROWSER_SESSION_CAPACITY" || code === "BROWSER_CONTROL_OBSTRUCTED" || code.startsWith("BROWSER_STALL_") || code.startsWith("BROWSER_SWITCH_") || code === "BROWSER_HANDOFF_INVALID" || code.startsWith("BROWSER_CHECKPOINT_") || code === "BROWSER_PREFLIGHT_MODEL_MISMATCH" || code === "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY" || code === "BROWSER_DISCOVERY_WOULD_DISTURB" || code.startsWith("BROWSER_ACCOUNT_") || code === "ARENA_TERMS_HUMAN_CHOICE_REQUIRED" || code === "BROWSER_ARENA_TERMS_REQUIRED" || code === "BROWSER_MODEL_IDENTITY_DRIFT" || code === "BROWSER_COMPOSER_NOT_EMPTY" || code === "BROWSER_ARENA_TERMS_GATE" || code === "ARENA_TERMS_GATE" || code === "BROWSER_ARENA_SNAPSHOT_INVALID" || code === "BROWSER_ARENA_SECTION_UNKNOWN" ? 409 : 502
                })
              }
            }
          }
        }
      },
      provider: {
        id: providerId,
        async models(_provider, { auth } = {}) {
          try { assertExistingUsable("discovery") }
          catch (error) {
            // Genuinely site-level (existing-browser usability), so
            // this note stays unscoped and labels every profile.
            runtime.noteDiscoveryError?.(error)
            throw error
          }
          const profile = profileOfAuth(auth)
          // A presented credential for ANOTHER account is a login
          // failure first (identity binding); with no credential at
          // all, the mapping gate precedes login on unmapped sites.
          if (!existingBrowser && binding && auth?.access && !profile) {
            runtime.noteDiscoveryError?.("BROWSER_LOGIN_REQUIRED",
              { profile: binding?.profileId ?? null })
            throw new Error("BROWSER_LOGIN_REQUIRED")
          }
          if (mappingRequired) {
            const error = mappingError("discovery")
            runtime.noteDiscoveryError?.(error,
              { profile: profile ?? binding?.profileId ?? null })
            throw error
          }
          if (!profile) {
            const code = notConnectedCode()
            runtime.noteDiscoveryError?.(code,
              { profile: binding?.profileId ?? null })
            throw new Error(code)
          }
          // No cross-account disk catalogue or hardcoded model names.
          // Enumeration may serve this profile's authorize-time live
          // discovery within its TTL (runtime.models); the explicit
          // refresh-models action always rediscovers. A discovery
          // failure is a coded throw recorded as lastDiscoveryError,
          // never a silent empty list that hosts render as "site
          // offers no models".
          const enumerated = recordsFor(await runtime.models(profile))
          if (!Object.keys(enumerated).length) {
            const error = catalogueEmptyError()
            runtime.noteDiscoveryError?.(error,
              { profile: profile ?? binding?.profileId ?? null })
            throw error
          }
          return enumerated
        }
      },
    }
  }
}
