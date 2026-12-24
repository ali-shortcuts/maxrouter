import { randomUUID } from "node:crypto"
import { BrowserRuntime, profileOf } from "./runtime.mjs"
import {
  EXISTING_BROWSER_CHAT_SITES, EXISTING_BROWSER_PROFILE_ID,
  ExistingBrowserRuntime
} from "./existing-browser.mjs"
export { ExistingBrowserRuntime }
import { parseSiteCookies, siteCookieMap } from "./cookies.mjs"
import { siteById, SITE_SURFACES } from "./sites.mjs"
import { readBridgeBody } from "./request-body.mjs"
import { optionsForSite } from "./config.mjs"
import { existingBrowserEnabled } from "./options.mjs"
import { conversationScope, stripScopeHeaders, CONVERSATION_HEADER, AGENT_HEADER, validConversationKey, digest, agentLabelOf } from "./conversations.mjs"
import { createModelIdentity, legacyModelId, classifyModelId, matchesLegacyModelId, arenaToolClaimEligible, stripCapabilitySuffix, boundedDisplayText, KNOWN_SITE_IDS } from "./model-identity.mjs"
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
  "BROWSER_COMPACTION_RECORD_INVALID", "BROWSER_COMPACTION_BOUNDS_INVALID",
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
  "BROWSER_TOOL_OPT_IN_INVALID", "BROWSER_TOOL_OPT_IN_REQUIRED",
  "BROWSER_TOOL_TEST_FAILED", "MODEL_TEST_CLAIM_INVALID",
  "MODEL_TEST_CLAIMS_UNREADABLE", "MODEL_TEST_CLAIMS_UNTRUSTED",
  // Arena routing boundary codes: precise fail-closed section state,
  // never a generic failure or a silent section/model substitution.
  "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED", "ARENA_MODEL_LOCKED",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "ARENA_COMPARISON_NO_NAMED_MODEL",
  "ARENA_ORCHESTRATOR_NO_NAMED_MODEL", "ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION",
  "ARENA_SWITCH_MID_TURN", "ARENA_SECTION_OUT_OF_SCOPE",
  "ARENA_LOGIN_REQUIRED", "ARENA_RATE_LIMITED", "ARENA_ACCESS_DENIED",
  "ARENA_ROUTING_HINT_CONFLICT", "INVALID_ARENA_ROUTING_HINT",
  "INVALID_ARENA_SECTION", "ARENA_LABEL_CATALOGUE_REQUIRED",
  "ARENA_LABEL_NOT_IN_SECTION", "ARENA_LABEL_SECTION_AMBIGUOUS",
  "ARENA_SECTION_NOT_AGENT_CANDIDATE",
  // Multi-account codes (lane B1): precise account selection states,
  // never a generic failure and never a silent account switch.
  "BROWSER_ACCOUNT_INVALID", "BROWSER_ACCOUNT_NOT_FOUND",
  "BROWSER_ACCOUNT_DISABLED", "BROWSER_ACCOUNT_NOT_CONNECTED",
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
  // Extension-side precise states (existing-browser content script).
  "BROWSER_RESPONSE_INVALID", "BROWSER_REQUEST_INVALID",
  "BROWSER_TAB_UNAVAILABLE", "BROWSER_TAB_RELOAD_REQUIRED",
  "BROWSER_TERMS_REQUIRED"
])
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
  EXISTING_BROWSER_SITE_UNSUPPORTED: "Existing-browser model discovery and chat are wired only for Duck.ai, Gemma AI, Arena and DeepSeek Chat. This site fails closed in existing-browser mode; set existingBrowser to false for it to explicitly use the isolated browser instead.",
  EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: "Existing-browser mode uses your already-open browser tab and its own session, so per-account entries do not apply. Use the site's main entry in existing-browser mode, or set existingBrowser to false to use isolated account profiles.",
  EXISTING_BROWSER_COOKIE_PASTE_NOT_USED: "Existing-browser mode never pastes or imports cookies. Sign in manually in the website tab in your already-open browser instead.",
  EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED: "Sign in manually (including Continue with Google where the site offers it) in the website tab in your already-open browser; no isolated Google flow is started and no cookie paste is used.",
  EXISTING_BROWSER_EXTENSION_ID_INVALID: "The extension ID for existing-browser setup is invalid. Copy the exact 32-character ID from chrome://extensions or edge://extensions for the MaxRouter extension, then run the setup again.",
  EXISTING_BROWSER_HOST_PATH_INVALID: "The native-host path for existing-browser setup is invalid. Re-run the existing-browser setup from the installed MaxRouter package.",
  EXISTING_BROWSER_COMMAND_INVALID: "The existing-browser bridge refused a malformed command and nothing was dispatched. Update/reload the MaxRouter extension, then reconnect.",
  EXISTING_BROWSER_UNAUTHORIZED: "The existing-browser bridge refused the local token. Re-run the existing-browser setup, restart Chrome/Edge, then reconnect.",
  EXISTING_BROWSER_MESSAGE_TOO_LARGE: "The existing-browser message exceeded the bridge size bound and nothing was dispatched. Shorten the turn and send a new deliberate message.",
  EXISTING_BROWSER_FAILED: "The existing-browser bridge failed and nothing was resent. Check Chrome/Edge and the MaxRouter extension, then reconnect.",
  EXISTING_BROWSER_SITE_INVALID: "That site is not one of the eight registered MaxRouter sites; nothing was opened or dispatched.",
  EXISTING_BROWSER_TAB_FAILED: "The website tab could not be opened or focused in your already-open Chrome/Edge. Check that browser and the MaxRouter extension, then reconnect.",
  EXISTING_BROWSER_RESPONSE_INVALID: "The existing-browser extension returned a malformed response and nothing from it was trusted. Update/reload the MaxRouter extension, then reconnect.",
  BROWSER_RESPONSE_INVALID: "The existing-browser extension returned a malformed response and nothing from it was trusted. Update/reload the MaxRouter extension, then reconnect.",
  BROWSER_TAB_UNAVAILABLE: "The website tab in your already-open browser was unavailable (closed, still loading, or the extension was reloaded). Open the site tab there, then reconnect; nothing was dispatched.",
  BROWSER_TAB_RELOAD_REQUIRED: "The website tab was open while the MaxRouter extension updated or reloaded, so its content script is orphaned. Reload that one tab in your already-open browser, then reconnect; nothing was dispatched.",
  BROWSER_TERMS_REQUIRED: "The website is showing its Terms dialog in your browser tab; make that choice yourself there, then send again. It is never accepted automatically and nothing was dispatched.",
  BROWSER_ACCOUNT_MODEL_MISMATCH: "This model identity belongs to a different account; it was not rerouted and the same-named model on this account was not substituted. Refresh models on the selected account and pick its listed ID.",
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
export function siteGuidance(code, siteId, error = null) {
  // Local-network classes carry fixed guidance from network-errors;
  // strip the code prefix like every other GUIDANCE entry.
  const network = networkFailureMessage(code)
  if (network) return network.slice(code.length + 2)
  let label = "this site"
  try { label = siteById(siteId).label } catch { /* generic guidance */ }
  if (code === "BROWSER_CAPTCHA_REQUIRED"
    && error?.challengeKind === "invisible-token")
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
  if (code === "BROWSER_MAPPING_REQUIRED" && MAPPING_ALTERNATIVES[siteId])
    return `This site's chat map is not reviewed yet for ${label}; browser setup observation and cookie sign-in can establish the session for mapping, but chat stays disabled until the map exists. ${MAPPING_ALTERNATIVES[siteId]} The stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}).`
  const base = GUIDANCE[code]
  if (!base) return null
  return base.replace("(maxrouter-bugs.jsonl for this site)",
    `(maxrouter-bugs.jsonl for ${label})`)
}
// Sanitized precise-refusal forwarding: only the closed metadata a
// proven submitted site refusal carries (HTTP status, diagnosis enum,
// quota kind) plus truthful dispatch state crosses to a host face.
// Anything malformed is dropped, never partially echoed.
export function sanitizedRefusalState(error) {
  const code = String(error?.message || "").split(":", 1)[0]
  if (code !== "BROWSER_SITE_ERROR" || error?.notDispatched) return null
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
    dispatchAttempted: error?.dispatchAttempted === true,
    automaticRetry: false
  }
}
// Sanitized dispatch-state forwarding for every provider error, not
// only a proven site refusal: a turn that reached the website and
// then failed the tool-marker contract, timed out, or hit a
// challenge is dispatched, and a host that reads a bare 400/502 as
// "never sent" may retry a turn the site already received. Only a
// stamped boolean crosses; unknown state stays absent, never
// invented as false. Proven not-delivered (notDispatched) is
// dispatch_attempted:false even when a submit gesture was tried.
export function sanitizedDispatchState(error) {
  if (error?.notDispatched === true)
    return { dispatchAttempted: false, automaticRetry: false }
  if (typeof error?.dispatchAttempted !== "boolean") return null
  return { dispatchAttempted: error.dispatchAttempted,
    automaticRetry: false }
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
  // Precise stall/checkpoint/preflight states win over the generic
  // challenge-waiting/host-abort masks below: a paused resumable task
  // with a durable checkpoint must surface as exactly that.
  if (CODES.has(code) && /^(BROWSER_STALL_|BROWSER_SWITCH_|BROWSER_HANDOFF_|BROWSER_CHECKPOINT_|BROWSER_PREFLIGHT_|BROWSER_SESSION_EXPIRED)/.test(code))
    return code
  if (error?.checkpointId && error?.resumable && CODES.has(code)) return code
  if (code === "BROWSER_CAPTCHA_REQUIRED") return code
  // A host timeout while a challenge waits for the human is the
  // challenge state, not a generic cancellation: the banner must
  // tell the owner to solve it in the browser window (owner rounds
  // 4-5 sent nothing and the bare timeout named no cause).
  if (error?.challengeWaiting) return "BROWSER_CAPTCHA_REQUIRED"
  // A host abort/timeout is a cancellation with its stage detail, not
  // a layout or UI-timeout failure (owner banner showed the first
  // failing model's layout code while later probes died on timeout).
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
const GUARD_PATH = /^\$(?:\.[A-Za-z0-9_-]{1,64}|\[\d{1,6}\])*$/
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
  if (rawDecision && typeof rawDecision === "object" && !Array.isArray(rawDecision)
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
      ...(typeof rawDecision.acceptedAsDone === "boolean"
        ? { acceptedAsDone: rawDecision.acceptedAsDone } : {}),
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
  "ARENA_SWITCH_MID_TURN", "ARENA_SECTION_OUT_OF_SCOPE",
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
  const announcement = typeof raw.announcement === "string"
    && raw.announcement.length <= 512
    && /^Arena section switch: [a-z-]+( -> [a-z-]+)?( between turns|.*)?\.$/
      .test(raw.announcement)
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
  return { arenaRouting: {
    action: raw.action, code: raw.code ?? null,
    targetSection: raw.targetSection ?? null,
    dispatchAllowed: raw.dispatchAllowed, substitution: raw.substitution,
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
  const records = {}
  const recordFingerprints = new Map()
  const poisonedIds = new Set()
  for (const model of models.values()) {
    if (!model || typeof model.id !== "string" || typeof model.name !== "string") continue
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
    const value = rawScope?.value ?? model.value
    let identity = null, id = model.id, baseModelId = null, scopedKind = null
    if (rawScope || value !== undefined) {
      try {
        const scoped = createModelIdentity({
          site: rawScope?.site ?? siteId, mode: rawScope?.mode,
          modality: rawScope?.modality, provider: rawScope?.provider,
          value, name: model.fullName ?? model.name, kind: model.kind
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
            value: scoped.value, name: model.fullName ?? model.name,
            kind: model.kind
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
    const toolEligible = effectiveSite === "arena"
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
  const id = `chatcmpl-browser-${randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  const toolMessage = toolCall
    ? { role: "assistant", content: null, tool_calls: [toolCall] }
    : { role: "assistant", content: text }
  const finish = toolCall ? "tool_calls" : "stop"
  if (!stream) return Response.json({ ...conversation, ...compaction, ...guard, ...arena, id, object: "chat.completion", created, model,
    choices: [{ index: 0, message: toolMessage, finish_reason: finish }] }, { headers })
  // Buffered compatibility SSE. The website itself still emits ordinary text;
  // the validated envelope is shaped as one host-native tool call here.
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ ...conversation, ...compaction, ...guard, ...arena, id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`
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
    const profileOfAuth = (auth) => {
      if (!existingBrowser) return boundProfileOf(auth)
      if (existingAccountUnsupported) return null
      return (auth?.type === "oauth" || auth?.type === "success")
        && auth.access === EXISTING_BROWSER_PROFILE_ID
        && auth.refresh === `browser:${siteId}:existing-browser`
        && auth.accountId === undefined
        ? EXISTING_BROWSER_PROFILE_ID : null
    }
    const assertExistingUsable = () => {
      if (existingAccountUnsupported)
        throw new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser mode uses your already-open browser tab and its own session; per-account entries belong to the isolated-profile mode")
      if (existingUnsupported)
        throw new Error("EXISTING_BROWSER_SITE_UNSUPPORTED: existing-browser model discovery and chat are wired only for Duck.ai, Gemma AI, Arena and DeepSeek Chat; this site fails closed and nothing was dispatched")
    }
    // Tool opt-ins never advertise tools in existing-browser mode:
    // this runtime returns answer text only (toolCall null), so a
    // tool_call claim would be unproven on this surface.
    const toolOptIns = existingBrowser ? [] : resolvedOptions.toolOptIns ?? []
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
          if (value !== undefined) {
            const scoped = createModelIdentity({
              site: scope?.site ?? siteId, mode: scope?.mode,
              modality: scope?.modality, provider: scope?.provider,
              value, name: row.fullName ?? row.name, kind: row.kind
            })
            const advertisedId = binding
              ? createAccountModelIdentity({
                  accountSlot: binding.accountId, site: scoped.site,
                  mode: scoped.mode, modality: scoped.modality,
                  provider: scoped.provider, value: scoped.value,
                  name: row.fullName ?? row.name, kind: row.kind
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
    const recordsFor = (rows, now = Date.now()) => {
      const { claims, errorCode } = loadClaims()
      return modelRecords(enrichRows(rows, claims, now), siteId, now,
        errorCode ? [] : toolOptIns,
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
      if (existingBrowser) throw new Error("BROWSER_TOOL_OPT_IN_REQUIRED")
      const { claims, errorCode } = loadClaims()
      if (errorCode) throw new Error(errorCode)
      const optIn = activeToolOptIn(toolOptIns, modelId, now)
      if (optIn && siteId !== "arena" && siteId !== "g4f") {
        const combined = combinedClaimFlags(claims,
          { site: siteId, model: modelId }, { now })
        if (combined.failed) throw new Error("BROWSER_TOOL_TEST_FAILED")
        return
      }
      const rows = runtime.cachedCatalogue?.(profile)
        ?? await runtime.models(profile, signal)
      const records = modelRecords(enrichRows(rows, claims, now), siteId,
        now, toolOptIns, binding?.accountId ?? null)
      const record = records[modelId]
        ?? Object.values(records).find((entry) => entry.legacyId === modelId)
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
        stripScopeHeaders(output.headers)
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
          output.headers[CONVERSATION_HEADER] = "invalid-conversation-identity!"
          if (agentInvalid) output.headers[AGENT_HEADER] = "invalid-agent-identity"
          return
        }
        // Absent/empty session: no conversation header, but the
        // agent scope still rides the request; dropping it would
        // merge distinct agents into the shared unscoped namespace.
        if (validConversationKey(input?.sessionID))
          output.headers[CONVERSATION_HEADER] = input.sessionID
        if (agentInvalid) output.headers[AGENT_HEADER] = "invalid-agent-identity"
        else if (typeof agent === "string" && agent.trim()) output.headers[AGENT_HEADER] = digest(agent.trim())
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
                  ? `Last model discovery failed: ${boundError.code}; no automatic retry was sent`
                  : "No model discovery error recorded" }
          }
          if (name !== "discovery-status"
            && (existingUnsupported || existingAccountUnsupported)) {
            const code = existingAccountUnsupported
              ? "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED"
              : "EXISTING_BROWSER_SITE_UNSUPPORTED"
            runtime.noteDiscoveryError?.(code, { profile: errorProfile })
            return { ok: false, message: code,
              lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
          }
          // No selectable models on any host while the chat map is
          // missing: refresh refuses precisely before login/discovery,
          // never a stale or catalogue-only list.
          if (name === "refresh-models" && mappingRequired) {
            runtime.noteDiscoveryError?.("BROWSER_MAPPING_REQUIRED",
              { profile: errorProfile })
            return { ok: false, message: "BROWSER_MAPPING_REQUIRED",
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
            return { ok: true, models: recordsFor(await runtime.models(profile, undefined, { forceRefresh: true })),
              lastDiscoveryError: null, message: "Live browser model list refreshed" }
          } catch (error) {
            return { ok: false, message: safeFailure(error),
              lastDiscoveryError: runtime.lastDiscoveryError(errorProfile) }
          }
        },
        provider: providerId,
        // 'oauth' is the HOST's asynchronous browser-flow type, not a claim
        // that the website gives this plugin a Google OAuth client.
        methods: [{
          type: "oauth",
          label: existingBrowser
            ? existingUnsupported || existingAccountUnsupported
              ? "Open website tab · existing browser · chat map missing (fails closed)"
              : "Connect website · existing browser tab"
            : `${mappingRequired ? "Open website setup (chat map missing)" : runtime.arenaCandidate ? "Connect website (candidate driver, live proof pending)" : "Connect website"} · ${(site.id === "duckai" || site.id === "gemma") ? "Guest (no registration)" : "isolated browser"}${binding ? ` · ${binding.label}` : ""}`,
          // Manual sign-in (including the website's own Google
          // button where offered) happens in this account's
          // isolated profile, or in the existing browser tab in
          // existing-browser mode; nothing is automated or
          // substituted, and no cookie is read in that mode.
          authorize: () => runtime.authorize("browser", undefined, boundTarget)
        }, existingBrowser ? {
          // No cookie paste in existing-browser mode: the second
          // entry is the same open-tab + discover flow, labelled so
          // nobody pastes a cookie into it. No prompts are declared.
          type: "oauth",
          // Name the exact opt-in that reaches cookie paste, so
          // the default entry never reads as a dead end.
          label: existingUnsupported || existingAccountUnsupported
            ? "Open website tab · existing browser · chat map missing · no cookie paste (paste needs existingBrowser:false)"
            : "Connect website · existing browser tab · no cookie paste (paste needs existingBrowser:false)",
          authorize: () => runtime.authorize("browser", undefined, boundTarget)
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
                assertExistingUsable()
                const profile = profileOfAuth(liveAuth)
                // Mapping-required precedes login-required: signing
                // in cannot repair a missing map/scope. A credential
                // naming another account stays a login/identity
                // failure first.
                if (mappingRequired && !(binding && liveAuth?.access && !profile))
                  throw new Error("BROWSER_MAPPING_REQUIRED")
                if (!profile) throw new Error(notConnectedCode())
                const signal = init.signal ?? request?.signal
                const raw = await readBridgeBody(request, init.body, signal)
                let body
                try { body = JSON.parse(raw) } catch { throw new Error("INVALID_MESSAGES") }
                if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_MESSAGES")
                const headers = new Headers(init.headers ?? request?.headers)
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
                      try {
                        const identity = createAccountModelIdentity({
                          accountSlot: binding.accountId,
                          site: scopeRow?.site ?? siteId, mode: scopeRow?.mode,
                          modality: scopeRow?.modality, provider: scopeRow?.provider,
                          value, name: row.fullName ?? row.name, kind: row.kind
                        })
                        if (identity.id === modelId) return identity.baseModelId
                      } catch {}
                    }
                    return null
                  }
                  const base = findBase(runtime.cachedCatalogue?.(profile))
                    ?? findBase(await runtime.models(profile, signal, { forceRefresh: true }))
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
                const innerStage = typeof error?.innerStage === "string" && /^[a-z-]+$/.test(error.innerStage) ? error.innerStage : null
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
                return Response.json({ error: {
                  code,
                  message: `${code}${detail ? `: ${detail}` : ""}. Check the browser window and selector mapping; no automatic retry was sent.${siteGuidance(code, siteId, error) ? ` ${siteGuidance(code, siteId, error)}` : ""}`,
                  type: "browser_bridge_error",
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
                  ...(dispatch ? {
                    dispatch_attempted: dispatch.dispatchAttempted,
                    automatic_retry: false
                  } : refusal ? {
                    dispatch_attempted: refusal.dispatchAttempted,
                    automatic_retry: false
                  } : {}),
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
                  status: code === "BROWSER_LOGIN_REQUIRED" || code === "BROWSER_SESSION_EXPIRED" || code === "BROWSER_ACCOUNT_NOT_CONNECTED" || code === "EXISTING_BROWSER_NOT_CONNECTED" ? 502 : code === "BROWSER_CANCELLED" ? 499 : code === "INVALID_MESSAGES" || code === "BROWSER_TEXT_ONLY" || code.startsWith("BROWSER_TOOL_") || code.startsWith("MODEL_TEST_CLAIM") || code === "BROWSER_UNSUPPORTED_PARAMETER" || code === "BROWSER_INVALID_CONVERSATION" || code === "BROWSER_BOUNDS_EXCEEDED" || code.startsWith("BROWSER_COMPACTION_") || code.startsWith("BROWSER_AGENT_") || code === "BROWSER_ACCOUNT_IDENTITY_REQUIRED" || code === "BROWSER_ACCOUNT_INVALID" ? 400 : code.startsWith("BROWSER_CONVERSATION_") || code === "BROWSER_TURN_UNCERTAIN" || code === "BROWSER_SESSION_CAPACITY" || code === "BROWSER_CONTROL_OBSTRUCTED" || code.startsWith("BROWSER_STALL_") || code.startsWith("BROWSER_SWITCH_") || code === "BROWSER_HANDOFF_INVALID" || code.startsWith("BROWSER_CHECKPOINT_") || code === "BROWSER_PREFLIGHT_MODEL_MISMATCH" || code === "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY" || code === "BROWSER_DISCOVERY_WOULD_DISTURB" || code.startsWith("BROWSER_ACCOUNT_") || code === "ARENA_TERMS_HUMAN_CHOICE_REQUIRED" || code === "BROWSER_ARENA_TERMS_REQUIRED" ? 409 : 502
                })
              }
            }
          }
        }
      },
      provider: {
        id: providerId,
        async models(_provider, { auth } = {}) {
          try { assertExistingUsable() }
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
            runtime.noteDiscoveryError?.("BROWSER_MAPPING_REQUIRED",
              { profile: profile ?? binding?.profileId ?? null })
            throw new Error("BROWSER_MAPPING_REQUIRED")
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
          return recordsFor(await runtime.models(profile))
        }
      },
    }
  }
}
