// CLI-facing error surfacing.
//
// Runtime errors carry a precise CODE, and for a closed set of codes
// the text after "CODE: " is a fixed local guidance string written by
// this project (setup/config/profile/existing-browser refusals). The
// CLI used to keep only the code and print one generic line, which
// discarded exactly the next step the owner needed (for example
// "run maxrouter existing-browser setup first"). This module keeps
// that guidance for the allowlisted codes, maps the remaining known
// codes to a human next step, and never forwards raw error text for
// anything else: browser/site errors can carry private URLs, paths
// or account detail after their code, so they stay code-only.

import {
  readDispatchEvidence, STRUCTURAL_INNER_STAGE_OF
} from "./dispatch-evidence.mjs"

const CODE = /^[A-Z][A-Z0-9_]+$/

// Codes whose detail is a fixed local string in this codebase and is
// safe to show verbatim (still screened below as defence in depth).
const PRECISE_DETAIL = [
  /^EXISTING_BROWSER_/,
  /^BROWSER_CONFIG_/,
  /^INVALID_BROWSER_/,
  /^INVALID_SELECTORS$/,
  /^BROWSER_TOOL_OPT_IN_INVALID$/,
  /^INVALID_DIAGNOSTICS_SITE$/,
  /^BROWSER_BUG_MONITOR_/,
  /^UNSAFE_BROWSER_PROFILE_DIRECTORY$/,
  /^BROWSER_ACCOUNT_INVALID$/,
  /^ACCOUNT_(?:REMOVED|OPERATION_ABORTED|DISABLED)$/,
  /^BROWSER_ACCOUNT_DISABLED$/,
  /^BROWSER_CONNECTIONS_CLEANUP_PENDING$/,
  // N10: uninstall refusals carry the exact target/why in their
  // fixed local detail; show it when it passes the screening
  // below (a detail naming an absolute path still stays hidden,
  // and the mapped next step is self-contained either way).
  /^UNINSTALL_/
]

// Human next step per known code, used when the error carries no
// precise detail of its own (or to complete a bare refusal).
const NEXT_STEP = Object.freeze({
  ACCOUNT_REMOVED:
    "list the accounts and pick a current account; a removed account is never reused or resurrected, and no work was started on it",
  ACCOUNT_OPERATION_ABORTED:
    "list the accounts to see the current state, then send a new deliberate request if you still want this change; the cancelled change was not applied",
  ACCOUNT_DISABLED:
    "enable this account first (its sign-in is kept), then connect/use it again, or select another enabled account explicitly; if it was disabled during Connect (inner stage bound-revalidate) nothing was saved and no other account was substituted",
  BROWSER_ACCOUNT_DISABLED:
    "enable this account first (its sign-in is kept), then connect/use it again, or select another enabled account explicitly; nothing was dispatched and no other account was substituted",
  EXISTING_BROWSER_NOT_SET_UP:
    "run maxrouter existing-browser setup [--extension-id <id>] [--browser chrome|edge] once, import the registry file on Windows, restart Chrome/Edge, then try again",
  EXISTING_BROWSER_NOT_CONNECTED:
    "open the same Chrome/Edge that holds the MaxRouter extension (setup --browser must match that browser), keep it open, then try again",
  EXISTING_BROWSER_UNAUTHORIZED:
    "re-run maxrouter existing-browser setup for the browser that holds the extension, restart that browser, then try again",
  EXISTING_BROWSER_TIMEOUT:
    "check the already-open Chrome/Edge is responsive with the MaxRouter extension enabled, then try again; nothing was resent",
  EXISTING_BROWSER_SITE_INVALID:
    "use one of the eight site IDs: duckai, g4f, askai, t3-chat, gemma, infinall, arena, deepseek",
  EXISTING_BROWSER_EXTENSION_ID_INVALID:
    "check the ID on the MaxRouter Existing Browser card in chrome://extensions (or edge://extensions) against the pinned identity setup names, remove any old or wrong copy, Load unpacked this package's extension folder, then run setup again (--extension-id may be omitted)",
  EXISTING_BROWSER_EXTENSION_ID_MISMATCH:
    "this is an old or wrong extension copy: remove it in chrome://extensions (or edge://extensions), Load unpacked this package's extension folder, confirm the ID shown is the pinned identity, then run setup again (--extension-id may be omitted) and restart the browser once; nothing was sent",
  EXISTING_BROWSER_HOST_PATH_INVALID:
    "check the --browser value (chrome or edge), that the setup target files are regular files you own, and that this package is complete (extension folder with manifest, non-empty native-host script; inner stage setup-validate), then run setup again",
  EXISTING_BROWSER_SETUP_BUSY:
    "wait for the other MaxRouter setup run to finish (inner stage setup-lock), then run setup again; this run wrote nothing and the installed bridge was not touched",
  EXISTING_BROWSER_IPC_OCCUPIED:
    "another MaxRouter native host already owns the local bridge; close the other browser/profile using it, then try again",
  EXISTING_BROWSER_IPC_UNTRUSTED:
    "re-run maxrouter existing-browser setup and restart Chrome/Edge; nothing was sent",
  EXISTING_BROWSER_RESPONSE_INVALID:
    "restart Chrome/Edge with the MaxRouter extension enabled, then try again; nothing was resent",
  EXISTING_BROWSER_STATE_UNKNOWN:
    "check the site tab in your already-open Chrome/Edge, then run maxrouter existing-browser state <site-id> again",
  EXISTING_BROWSER_TAB_FAILED:
    "open a regular (non-incognito) window in the already-open Chrome/Edge and check it can open a new tab, then try again; MaxRouter never opens its site tab in an incognito window",
  EXISTING_BROWSER_COMMAND_INVALID:
    "check the command shape in maxrouter help, then try again",
  EXISTING_BROWSER_MESSAGE_TOO_LARGE:
    "if this was refused before sending, shorten the request and try again; if the turn may already have been sent, check the site tab first and do not resend it",
  BROWSER_CONFIG_INVALID_JSON:
    "fix the JSON syntax in browser.json in the MaxRouter config directory (the file content is not shown), then try again",
  BROWSER_CONFIG_INVALID:
    "browser.json supports only a top-level \"sites\" object; fix it in the MaxRouter config directory, then try again",
  BROWSER_CONFIG_INVALID_SITES:
    "browser.json \"sites\" must be an object keyed by site ID; fix it in the MaxRouter config directory, then try again",
  BROWSER_CONFIG_INVALID_SITE:
    "the site entry in browser.json must be an object; fix it in the MaxRouter config directory, then try again",
  BROWSER_CONFIG_UNREADABLE:
    "check browser.json exists as a regular file you own in the MaxRouter config directory, then try again",
  BROWSER_CONFIG_TOO_LARGE:
    "browser.json is larger than MaxRouter accepts; trim it to the site settings you need, then try again",
  BROWSER_CONFIG_UNTRUSTED:
    "browser.json or its directory is a symlink or not owned by you; replace it with a regular file you own, then try again",
  INVALID_BROWSER_OPTIONS:
    "check this site's entry in browser.json against docs/EXISTING-BROWSER.md (the configured value is not shown), then try again",
  INVALID_BROWSER_CHANNEL:
    "set \"channel\" in browser.json to exactly \"chrome\" or \"msedge\" (not \"edge\"), or remove it, then try again",
  INVALID_BROWSER_EXECUTABLE:
    "point executablePath in browser.json at a trusted local browser binary, or remove it and set \"channel\" instead, then try again",
  INVALID_BROWSER_AUTH_MODE:
    "use --google, --cookies, or no mode flag; see maxrouter help",
  INVALID_BROWSER_PROFILE:
    "verify the site and profile ID from the connection list, close the browser first, then try again",
  INVALID_DIAGNOSTICS_SITE:
    "use one of the eight site IDs: duckai, g4f, askai, t3-chat, gemma, infinall, arena, deepseek",
  PROFILE_DELETE_FAILED:
    "verify the site/profile ID and close the browser first, then try again",
  UNINSTALL_UNSAFE:
    "run maxrouter uninstall (dry run) to see the exact target list; one of those targets is symlinked, wrong-type, an alias of the home folder or a parent folder, or a pinned folder (or a default folder redirected by a symlinked/junction ancestor below your home folder) without MaxRouter ownership proof (marker or MaxRouter-shaped contents), so fix the pin or the redirect to name the real MaxRouter folder or remove that target manually after checking its contents, then run uninstall --confirm again; nothing was deleted",
  UNINSTALL_UNSAFE_PIN:
    "MAXROUTER_BROWSER_DIR / MAXROUTER_CONFIG_DIR points at a folder uninstall refuses to delete recursively (filesystem root, home itself or an alias spelling of it, a parent of home or of a MaxRouter folder, a shallow path, or a device/stream path); move the pinned folder deeper or delete it manually after checking its contents; nothing was deleted",
  UNINSTALL_REGISTRY_FAILED:
    "the native-messaging registry key was not removed and no folders were deleted yet; run uninstall again from your own Windows user session, or delete the MaxRouter key under HKCU Software Google/Edge NativeMessagingHosts manually in Registry Editor (the dry run lists the exact keys)",
  BROWSER_UI_TIMEOUT:
    "check the site tab in your browser for a sign-in, challenge or layout change at the named inner stage, finish it manually there, then try again; nothing was resent",
  BROWSER_LOGIN_REQUIRED:
    "sign in manually in the site tab (including Continue with Google where offered), then try again; nothing was sent",
  BROWSER_SESSION_CAPACITY:
    "a bounded local safety guard or queue is full and unresolved turns are never evicted to make room; finish or close running work first, and if it persists restart the host/plugin, then try again; nothing was sent",
  // Cycle 34 E33-2: proven not-dispatched thread drift only; a
  // dispatched/unknown conflict is overridden above with the
  // do-not-resend step, never this start-new guidance.
  BROWSER_CONVERSATION_CONFLICT:
    "the visible thread no longer matches the proven conversation (inner stage conflict-thread-unproven, pinned-thread-drift when MaxRouter's tab was navigated to another thread, or pinned-tab-off-origin when that tab left the site) and nothing was dispatched; reopen the proven thread in the site tab or start a new conversation explicitly, then send a new deliberate message",
  BROWSER_CONVERSATION_BUSY:
    "another operation for this site is still running (inner stage op-in-flight or conversation-busy) and nothing was dispatched by this request; wait for it to finish, then try again",
  BROWSER_QUEUE_TIMEOUT:
    "the turn waited in a local queue past its cap and was removed before dispatch; wait for the running turn to finish, then send again",
  BROWSER_HOST_TURN_TIMEOUT:
    "the host turn exceeded its total time budget; if nothing was dispatched send again when the running work finishes, and if it may already have been sent check the site tab first and do not resend it",
  BROWSER_TAB_RELOAD_REQUIRED:
    "reload that one site tab in your browser, wait for it to finish loading, then try again; nothing was resent",
  // Cycle 29 K28-9: precise driver/switcher states name their
  // exact inner stage and next step here too, never a generic line.
  BROWSER_MODEL_IDENTITY_DRIFT:
    "the site no longer shows the selected model identity (inner stage deepseek-verify-selection) and nothing was dispatched; reselect the exact model in the browser window, then send a new deliberate message",
  BROWSER_COMPOSER_NOT_EMPTY:
    "the composer already holds foreign text (inner stage composer-draft) and nothing was edited, cleared or dispatched; send or clear that draft manually in the browser window, then try again",
  BROWSER_ARENA_TERMS_GATE:
    "Arena is showing its Terms dialog (inner stage gate-terms) and nothing was dispatched; make that choice yourself in the browser window, then try again; Terms are never accepted automatically",
  ARENA_TERMS_GATE:
    "Arena is showing its Terms dialog (inner stage gate-terms) and nothing was dispatched; make that choice yourself in the browser window, then try again; Terms are never accepted automatically",
  BROWSER_ARENA_SNAPSHOT_INVALID:
    "the saved Arena section snapshot failed integrity validation (inner stage arena-snapshot-restore) and was not trusted, repaired or replayed; start a new conversation explicitly or reselect the Arena section in the browser window",
  BROWSER_ARENA_SECTION_UNKNOWN:
    "that Arena section is not a known section (inner stage arena-section-unknown) and nothing was clicked, substituted or dispatched; pick a listed Arena section/model explicitly, then try again",
  UNINSTALL_DELETE_FAILED:
    "close Chrome/Edge and Magpie first, then run uninstall again; the dry run lists exactly what remains",
  // Cycle 31 M30-2: a quota/rate-limit stop names the quota and the
  // exact inner stage here too, never a generic line. A proven
  // dispatched/unknown turn overrides this below (do-not-resend).
  BROWSER_RATE_LIMITED:
    "the site quota/rate limit is reached (inner stage guest-quota-gate for a Gemma quota banner, otherwise the recorded document stage); wait for the limit to reset or sign in/upgrade manually in the site tab, then run preflight again; nothing was dispatched by preflight and the limit is never bypassed",
  BROWSER_PREFLIGHT_UNKNOWN:
    "session health (including the Gemma quota state at inner stage guest-quota-gate) could not be verified, so chat is not proven; check the site tab for a quota banner, sign-in or layout change, then run preflight again; nothing was dispatched",
  // Cycle 71 H70-4: these three entries are reached only with a
  // proven not-dispatched stamp (the uncertain-code step below
  // outranks them for every unstamped/unknown error, and a hard
  // stamp outranks both), so their wording may safely name the
  // proven state and a new deliberate message.
  BROWSER_TURN_UNCERTAIN:
    "dispatch is proven not attempted for this request, so no turn landed from it; check the site tab state in your already-open Chrome/Edge, then send a new deliberate message",
  BROWSER_AMBIGUOUS_RESPONSE:
    "nothing was dispatched by this request, so the ambiguous visible state is not a turn this request sent; inspect the site tab in your already-open Chrome/Edge to resolve which answer belongs to which thread, then send a new deliberate message",
  BROWSER_RESPONSE_TIMEOUT:
    "nothing was dispatched by this request, so no turn landed from it; check the site tab in your already-open Chrome/Edge for a sign-in, challenge or layout change, then send a new deliberate message",
  // Cycle 75 H74-2: these three entries are reached only with a
  // proven not-dispatched stamp (the unstamped-unknown step below
  // outranks them for every unstamped error, and a hard/uncertain
  // stamp outranks both), so their wording may safely name the
  // proven state. Their producers stamp dispatch exactly; an
  // unstamped one has lost that stamp and proves nothing.
  BROWSER_RESPONSE_INVALID:
    "the extension reply failed shape validation (inner stage reply-shape) and dispatch is proven not attempted for this request, so no turn landed from it; update or reload the MaxRouter extension in chrome://extensions (or edge://extensions), restart Chrome/Edge, then send a new deliberate message",
  BROWSER_SITE_ERROR:
    "the site reported an error before dispatch (inner stage site-error) and nothing was sent by this request; check the site tab in your already-open Chrome/Edge for a quota, capacity or sign-in banner, clear it manually there, then send a new deliberate message",
  EXISTING_BROWSER_CLIENT_GONE:
    "the local client went away before dispatch was proven attempted (inner stage runtime-disposed) and nothing was sent by this request; open the same Chrome/Edge that holds the MaxRouter extension, keep it open, then try again",
  // H39-12: common codes that mapped to no next step, so the
  // caller's generic line stood and producer guidance was lost.
  // Post-dispatch-possible codes are in UNSTAMPED_POST_DISPATCH_STEP
  // below; these entries are reached with a proven not-dispatched
  // stamp or name a pre-dispatch refusal by construction.
  BROWSER_CAPTCHA_REQUIRED:
    "a CAPTCHA/bot check is showing (inner stage gate-challenge) and nothing was dispatched by this request; solve it yourself in the site tab, then send a new deliberate message; it is never solved or bypassed automatically",
  BROWSER_MAPPING_REQUIRED:
    "this site has no reviewed chat map on this surface (inner stage mapping-missing), so discovery/chat fail closed with zero models and nothing was dispatched; run maxrouter doctor for the exact missing controls and next step, and do not substitute guessed selectors",
  BROWSER_ACCESS_DENIED:
    "the website returned HTTP 403 for its document (inner stage document-response) and nothing was dispatched; access is blocked, so stop, check the site tab manually, and do not retry or bypass automatically",
  BROWSER_MODEL_UNAVAILABLE:
    "the selected model is not selectable in the website UI right now (inner stage model-picker) and nothing was dispatched or substituted; refresh models and pick an exact listed model, then send a new deliberate message",
  BROWSER_LAYOUT_CHANGED:
    "the site layout no longer matches the reviewed controls (inner stage layout-validate) and nothing was dispatched by this request; check the site tab for a sign-in, challenge or layout change, then run maxrouter doctor and maxrouter bugs report so the selector update is reviewed, never guessed",
  BROWSER_SESSION_EXPIRED:
    "the website session expired (inner stage gate-login) and nothing was dispatched by this request; sign in manually in the site tab (including Continue with Google where offered), then send a new deliberate message",
  BROWSER_CATALOGUE_UNAVAILABLE:
    "model discovery could not list selectable models (inner stage catalogue-validate) and nothing was dispatched; check the site tab for sign-in/challenge, refresh models, and pick only an exact listed model",
  BROWSER_CATALOGUE_EMPTY:
    "model discovery found no selectable models (inner stage catalogue-validate) and nothing was dispatched or invented; check the site tab for sign-in/challenge or a picker change, then refresh models",
  BROWSER_CATALOGUE_AMBIGUOUS:
    "model discovery found ambiguous model rows (inner stage catalogue-validate) and nothing was dispatched or guessed; check the site tab picker manually, then refresh models and pick an exact listed model",
  BROWSER_CATALOGUE_INCOMPLETE:
    "model discovery returned an incomplete catalogue (inner stage catalogue-validate) and nothing was dispatched; check the site tab for sign-in/challenge, then refresh models before choosing a model",
  BROWSER_RUNTIME_CLOSED:
    "the local browser runtime is closed (inner stage runtime-disposed) and nothing was dispatched by this request; reconnect the site explicitly, then send a new deliberate message",
  BROWSER_CANCELLED:
    "the operation was cancelled before dispatch was proven attempted (inner stage runtime-disposed); check the site tab state, then send a new deliberate request only if you still want it",
  BROWSER_OPERATION_FAILED:
    "the browser operation failed at the named inner stage; check the site tab and run maxrouter bugs report for the exact root cause/stage, then follow that next step instead of resending blindly",
  BROWSER_NOT_READY:
    "the site session is not ready (inner stage session-mode-pin) and nothing was dispatched; finish sign-in/setup in the site tab, run maxrouter doctor, then reconnect explicitly",
  BROWSER_WINDOW_CLOSED:
    "the browser window/tab was closed (inner stage tab-open) and nothing was dispatched by this request; reopen the connection explicitly in your already-open Chrome/Edge, then send a new deliberate message",
  BROWSER_TAB_UNAVAILABLE:
    "no usable site tab is available (inner stage tab-open) and nothing was dispatched; open a regular window in your already-open Chrome/Edge, then reconnect explicitly",
  BROWSER_CHAT_NOT_EMPTY:
    "the chat already holds a conversation (inner stage composer-draft) and nothing was edited or dispatched; start a new conversation explicitly or continue that thread deliberately",
  BROWSER_CONTROL_OBSTRUCTED:
    "a site control is obstructed (inner stage click-obstructed) and nothing was dispatched by this request; clear the dialog/banner manually in the site tab, then send a new deliberate message",
  BROWSER_SEND_DISABLED:
    "the send control is disabled (inner stage send-enabled) and nothing was dispatched; check the composer and site tab for a quota, sign-in or challenge banner, clear it manually, then send a new deliberate message",
  BROWSER_NAVIGATION_FAILED:
    "website navigation did not provide a usable document (inner stage document-response) and nothing was dispatched; check your connection and the site tab, then reconnect explicitly; no automatic retry was attempted",
  BROWSER_NAVIGATION_TIMEOUT:
    "website navigation timed out (inner stage document-response) and nothing was dispatched; check your connection and the site tab, then reconnect explicitly; no automatic reload or retry was attempted",
  BROWSER_SITE_UNAVAILABLE:
    "the website document returned an HTTP error (inner stage document-response) and nothing was dispatched; wait for normal access, check the site tab manually, then reconnect explicitly",
  BROWSER_TERMS_REQUIRED:
    "the site is showing a Terms dialog (inner stage gate-terms) and nothing was dispatched; make that choice yourself in the site tab, then send a new deliberate message; Terms are never accepted automatically",
  BROWSER_PREFLIGHT_TAB_CLOSED:
    "the website tab is closed (inner stage tab-open) and nothing was dispatched; reopen the connection explicitly, then run preflight again",
  BROWSER_PREFLIGHT_OFF_SITE:
    "the browser tab is not on the website (inner stage tab-open) and nothing was dispatched; finish signing in manually in the site tab, then run preflight again",
  BROWSER_PREFLIGHT_MODEL_MISMATCH:
    "the website UI has a different model selected than required (inner stage model-picker) and nothing was dispatched or substituted; select the exact model in the site tab or change the task model explicitly",
  BROWSER_PREFLIGHT_COMPOSER_NOT_READY:
    "the chat composer is not uniquely visible and editable (inner stage composer) and nothing was dispatched; check the site tab for a consent, sign-in or layout change, then run preflight again",
  BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY:
    "the composer already holds a draft (inner stage composer-draft) and nothing was edited, cleared or dispatched; send or clear that draft manually in the site tab, then run preflight again",
  BROWSER_ARENA_IDENTITY_DRIFT:
    "the Arena section/model identity drifted (inner stage arena-identity-label) and nothing was dispatched by this request; reselect the exact Arena section/model in the site tab, then send a new deliberate message",
  BROWSER_ARENA_IDENTITY_UNPROVEN:
    "the Arena section/model identity could not be proven (inner stage arena-identity-label) and nothing was dispatched; check the Arena tab section/model manually, then reselect it explicitly",
  BROWSER_CHECKPOINT_CORRUPT:
    "the saved checkpoint failed integrity validation (inner stage checkpoint-cas) and was not trusted, repaired or replayed; start a new conversation explicitly instead of resuming that checkpoint",
  BROWSER_CHECKPOINT_CONFLICT:
    "the saved checkpoint conflicts with the current history (inner stage checkpoint-cas) and nothing was replayed; start a new conversation explicitly or re-present the exact history the checkpoint proves",
  EXISTING_BROWSER_SITE_UNSUPPORTED:
    "this site is unsupported by design in existing-browser mode (discovery/chat fail closed with zero models, nothing dispatched); run maxrouter doctor for the exact inner stage and the reviewed-map next step for this site",
  BROWSER_ACCOUNT_INVALID:
    "the account selector or account record is invalid (inner stage account-mode) and no default account was substituted; list the accounts and use an exact current account id",
  BROWSER_BUG_MONITOR_UNSAFE:
    "the bug-monitor folder/file is a symlink, not owned by this user, or world-writable (inner stage diagnostics-rotate) and was not read or written; replace any symlink with a real folder/file you own, then run maxrouter doctor again",
  BROWSER_DIAGNOSTICS_UNSAFE:
    "the diagnostics folder/log is a symlink, not owned by this user, or world-writable (inner stage diagnostics-rotate) and was not read or written; replace any symlink with a real folder/file you own, then try again",
  BROWSER_DIAGNOSTICS_OVERSIZED:
    "the existing diagnostics log is oversized and was left exactly as found (inner stage diagnostics-rotate); move that log file aside yourself, then reproduce once so a fresh bounded log starts",
  UNSAFE_BROWSER_PROFILE_DIRECTORY:
    "a profile/diagnostics directory is a symlink or not owned by this user (inner stage profile-root-migration) and was left untouched; replace any symlink with a real directory you own, then run maxrouter doctor again",
  INVALID_SELECTORS:
    "custom selectors in browser.json are invalid (inner stage layout-validate) and site defaults were not substituted; fix or remove those selectors locally, then run maxrouter doctor again",
  BROWSER_TOOL_OPT_IN_INVALID:
    "a toolOptIns entry is malformed (inner stage account-mode); fix it to name an exact ui2-/ui3- model identity with the exact acknowledgement and a bounded expiry, or remove it, then run maxrouter doctor again",
  BROWSER_LAUNCH_FAILED:
    "the isolated browser could not launch (inner stage tab-open) and nothing was dispatched; run maxrouter doctor to check the configured browser/channel, install Google Chrome or set channel msedge, then reconnect explicitly"
})

// Codes that by construction happen before any chat dispatch
// (setup/config/profile/uninstall refusals). Unstamped or proven
// not-dispatched, their precise setup guidance stands. But a hard
// or uncertain dispatch stamp riding one is ground truth about a
// turn that may already have landed (cycle 63 H62-7): the code
// family names where the failure surfaced, never proof the stamp
// is noise, so do-not-resend leads and the setup step follows it
// with its try-again clauses stripped.
const PRE_DISPATCH_CODE = /^(?:EXISTING_BROWSER_(?:NOT_SET_UP|SITE_INVALID|EXTENSION_ID_INVALID|EXTENSION_ID_MISMATCH|HOST_PATH_INVALID|SETUP_BUSY|COMMAND_INVALID|ACCOUNT_UNSUPPORTED)|BROWSER_CONFIG_|INVALID_BROWSER_|INVALID_SELECTORS$|INVALID_DIAGNOSTICS_SITE$|BROWSER_TOOL_OPT_IN_INVALID$|BROWSER_BUG_MONITOR_|UNSAFE_BROWSER_PROFILE_DIRECTORY$|BROWSER_ACCOUNT_(?:INVALID|DISABLED)$|ACCOUNT_DISABLED$|PROFILE_DELETE_FAILED$|UNINSTALL_)/

// Every dispatch stamp, counted tally, repair tally and
// structural proof an error carries, in every bag and spelling,
// is read by the shared dispatch-evidence reader (cycle 78
// H77-2): this face used to read stamps/tallies only, so
// structural proof (busy/answer/completion stage or phase,
// landed step outcome, stall shape, post-send diagnosis,
// counted chat requests/answers, sawBusy/composerCleared,
// observed/page controls, a completed tool loop, a send-click
// inner stage) beside a stale notDispatched claim still
// printed try-again guidance for a turn that had landed. The
// CLI face reads a bare repair tally as a counted send
// (H74-3), hence repairTalliesHard.
function dispatchEvidenceOf(error) {
  return readDispatchEvidence([error], { repairTalliesHard: true })
}

// The dispatch risk an error's own stamps prove (cycle 31 M30-1):
// "dispatched" when a send was attempted, "unknown" when a stamp
// is present but cannot prove the turn never reached the site, and
// null when dispatch is proven not attempted or no stamp exists at
// all (setup/connect faces keep their exact guidance). The most
// severe stamp in any bag wins: a contradictory
// dispatchAttempted:false beside dispatched:true, a counted
// sends/chatPosts tally, or a dispatched error.cause never
// launders a possibly-sent turn into a resendable one.
export function dispatchRiskOf(error, code) {
  // Cycle 75 H74-2: BROWSER_RESPONSE_TOO_LARGE is dispatch proof
  // by construction -- its producers fire only over a completed
  // answer that exceeded the local size bound, so the turn was
  // dispatched and landed. Unstamped it mapped to no next step
  // and the caller's generic try-again line stood; a stale
  // not-dispatched stamp beside it cannot un-land that answer.
  if (code === "BROWSER_RESPONSE_TOO_LARGE") return "dispatched"
  if (!error || typeof error !== "object") return null
  const evidence = dispatchEvidenceOf(error)
  if (evidence.hard || evidence.attempted) return "dispatched"
  // dispatch-pending is stamped before submit, so the submit may or
  // may not have happened: unknown, never proven either way.
  if (evidence.uncertain) return "unknown"
  return null
}

function doNotResendStep(risk, innerStage) {
  const why = risk === "dispatched"
    ? "dispatch was attempted and the turn may already have reached the site"
    : "the dispatch state is unknown, so the turn may already have reached the site"
  const where = innerStage ? ` at inner stage ${innerStage}` : ""
  return `do not resend this turn: ${why}${where}; check the site tab in your already-open Chrome/Edge first, and only send a new deliberate message after the tab proves no turn landed; restarting the browser or reconnecting does not make resending safe`
}

// The mapped human next step for a known code (or the network
// guidance for BROWSER_NETWORK_*), or null when no exact step is
// known. Shared so every host face (CLI, MCP) names the same step
// instead of inventing its own. When the error itself is supplied
// and its dispatch stamps prove a send was attempted or leave the
// dispatch state unknown (M30-1), the do-not-resend step replaces
// every plain try-again/restart-and-resend step: resending a turn
// that may already have landed is the one unsafe next step. A
// proven not-dispatched stamp (dispatched/dispatchAttempted false,
// notDispatched true) keeps the mapped retry guidance exactly.
// Proven not-dispatched stamp (the only shape that earns the
// "nothing was resent" retry wording), in any bag/spelling
// (H56-7). Sound on its own (H43-1): a counted dispatch/send or
// any contradictory dispatched/unknown stamp in any bag defeats
// the not-dispatched claim.
export function provenNotDispatched(error) {
  if (!error || typeof error !== "object") return false
  const evidence = dispatchEvidenceOf(error)
  return !evidence.hard && !evidence.attempted && !evidence.uncertain
    && (evidence.provenNot || evidence.boundedNot
      || evidence.attemptFalse)
}

// Bridge timeout / malformed-reply codes (cycle 35 M34-2): the
// producer fires these after the command is on the wire, so a
// bare/unstamped error proves nothing about dispatch and must
// never claim nothing was sent. Only a proven not-dispatched
// stamp keeps the plain try-again wording; unstamped guidance
// names the unknown dispatch state, the exact inner stage, and
// the check-the-tab / do-not-resend-blindly next step.
const UNSTAMPED_BRIDGE_STEP = Object.freeze({
  EXISTING_BROWSER_TIMEOUT:
    "the bridge did not answer in time (inner stage op-deadline) and the dispatch state is unknown, so a chat turn may already have reached the site; check the site tab in your already-open Chrome/Edge first and do not resend blindly, and only try again once the tab proves no turn landed (or for a non-chat command, once Chrome/Edge is responsive with the MaxRouter extension enabled)",
  EXISTING_BROWSER_RESPONSE_INVALID:
    "the bridge reply was malformed or lost (inner stage reply-shape) and the dispatch state is unknown, so a chat turn may already have reached the site; check the site tab in your already-open Chrome/Edge first and do not resend blindly, then restart Chrome/Edge with the MaxRouter extension enabled and only send a new deliberate message once the tab proves no turn landed"
})

// Cycle 75 H74-2: response/site/client codes whose producers
// stamp dispatch exactly (extension reply-shape validation, the
// site-error banner after a possible send, the native host's
// mid-command client-gone waiter) but which mapped to no next
// step at all, so unstamped the caller's generic try-again line
// stood for a turn that may already have landed. Only a proven
// not-dispatched stamp earns the mapped guidance above; every
// other unstamped shape names the unknown dispatch state, the
// exact inner stage, and the check-the-tab / do-not-resend
// next step. (BROWSER_RESPONSE_TOO_LARGE is stronger still:
// dispatchRiskOf proves it dispatched from the code alone.)
const UNSTAMPED_UNKNOWN_STEP = Object.freeze({
  BROWSER_RESPONSE_INVALID:
    "the extension reply failed shape validation (inner stage reply-shape) and the dispatch state is unknown, so a chat turn may already have reached the site; check the site tab in your already-open Chrome/Edge first and do not resend blindly, then update or reload the MaxRouter extension in chrome://extensions (or edge://extensions), restart Chrome/Edge, and only send a new deliberate message once the tab proves no turn landed",
  BROWSER_SITE_ERROR:
    "the site reported an error (inner stage site-error) and the dispatch state is unknown, so the turn may already have reached the site; check the site tab in your already-open Chrome/Edge first and do not resend blindly, clear any quota, capacity or sign-in banner manually there, and only send a new deliberate message once the tab proves no turn landed",
  EXISTING_BROWSER_CLIENT_GONE:
    "the local client went away mid-command (inner stage runtime-disposed) and the dispatch state is unknown, so a chat turn may already have reached the site and its late reply was dropped; check the site tab in your already-open Chrome/Edge first and do not resend blindly, and only try again once the tab proves no turn landed (or for a non-chat command, once the same Chrome/Edge holding the MaxRouter extension is open again)"
})

// Cycle 71 H70-4: uncertain-family codes are themselves the
// dispatch evidence. The bug monitor already classifies this
// exact family uncertain/unsafe (TURN_UNCERTAIN,
// AMBIGUOUS_RESPONSE, *_UNCERTAIN turn/switch, *_UNPROVEN), and
// BROWSER_RESPONSE_TIMEOUT means completion was never confirmed
// for a turn that may already have been sent; yet unstamped, the
// CLI mapped them to no next step at all and printed the
// caller's generic try-again line -- resend guidance for a turn
// that may already have landed. Only a proven not-dispatched
// stamp earns the mapped guidance above; every other shape
// (unstamped, code-only, unknown) gets do-not-resend with the
// exact cause and inner stage.
const UNCERTAIN_CODE = /^(?:BROWSER_TURN_UNCERTAIN|BROWSER_AMBIGUOUS_RESPONSE|BROWSER_RESPONSE_TIMEOUT)$|_UNPROVEN(?:_|$)/
function isUncertainCode(code) {
  const value = String(code || "")
  return UNCERTAIN_CODE.test(value)
    || (/_UNCERTAIN(?:_|$)/.test(value) && /TURN|SWITCH/.test(value))
}
function uncertainCodeStep(code, innerStage) {
  const why = code === "BROWSER_TURN_UNCERTAIN"
    ? "the turn state is uncertain, so the turn may already have reached the site"
    : code === "BROWSER_AMBIGUOUS_RESPONSE"
      ? "the visible response state is ambiguous, so the dispatched turn cannot be proven from the tab and may already have landed"
      : code === "BROWSER_RESPONSE_TIMEOUT"
        ? "completion was not confirmed before the deadline, so the turn may already have been sent"
        : "this code records an unproven dispatch/completion state, so the turn may already have reached the site"
  const where = innerStage ? ` at inner stage ${innerStage}` : ""
  return `do not resend this turn: ${why}${where}; check the site tab in your already-open Chrome/Edge first, and only send a new deliberate message after the tab proves no turn landed; restarting the browser or reconnecting does not make resending safe`
}

// Cycle 78 H77-4: post-dispatch-possible codes whose mapped
// step asserted "nothing was sent/resent/dispatched" for every
// unstamped error. Each producer can also fire after a turn
// was dispatched (a UI wait timing out over a generating
// answer, a login/quota banner surfacing mid-turn, a capacity
// guard tripping inside a tool loop, a bridge trust refusal
// mid-command), and unstamped the error proves nothing about
// dispatch, so the assertion was a resend invitation. Only a
// proven not-dispatched stamp earns the mapped wording above;
// unstamped guidance names the unknown dispatch state, the
// exact inner stage, the check-the-tab / do-not-resend next
// step, and keeps the code's own fix. (Codes that by
// construction refuse this request before dispatch --
// conversation conflict/busy, queue timeout, composer draft,
// model-identity drift, Arena Terms/section/snapshot,
// preflight -- keep their mapped wording unstamped.)
const UNSTAMPED_POST_DISPATCH_STEP = Object.freeze({
  BROWSER_UI_TIMEOUT:
    "the browser UI wait timed out and the dispatch state is unknown, so the turn may already have reached the site; check the site tab in your browser for a sign-in, challenge or layout change at the named inner stage, finish it manually there, and do not resend blindly -- only send a new deliberate message once the tab proves no turn landed",
  BROWSER_LOGIN_REQUIRED:
    "a sign-in wall is showing (inner stage gate-login) and the dispatch state is unknown, so the turn may already have reached the site; sign in manually in the site tab (including Continue with Google where offered), check the tab for a landed turn, and do not resend blindly -- only send a new deliberate message once the tab proves no turn landed",
  BROWSER_SESSION_CAPACITY:
    "a bounded local safety guard or queue is full and unresolved turns are never evicted to make room (inner stage queue-capacity), and the dispatch state is unknown, so the turn may already have reached the site; finish or close running work first, check the site tab and do not resend blindly, and if it persists restart the host/plugin, then only send a new deliberate message once the tab proves no turn landed",
  BROWSER_RATE_LIMITED:
    "the site quota/rate limit is reached (inner stage guest-quota-gate for a Gemma quota banner, otherwise the recorded document stage) and the dispatch state is unknown, so the turn may already have reached the site; wait for the limit to reset or sign in/upgrade manually in the site tab, check the tab for a landed turn, and do not resend blindly -- the limit is never bypassed and only a new deliberate message may follow once the tab proves no turn landed",
  EXISTING_BROWSER_IPC_UNTRUSTED:
    "the local bridge refused the connection as untrusted (inner stage bridge-auth) and the dispatch state is unknown, so a chat turn may already have reached the site; re-run maxrouter existing-browser setup, restart Chrome/Edge, check the site tab, and do not resend blindly -- only try again once the tab proves no turn landed (or for a non-chat command, once the bridge is trusted again)",
  // H39-12: same discipline for the common codes above whose
  // producers can also fire after a turn was dispatched.
  BROWSER_CAPTCHA_REQUIRED:
    "a CAPTCHA/bot check is showing (inner stage gate-challenge) and the dispatch state is unknown, so the turn may already have reached the site; solve the check yourself in the site tab, check the tab for a landed turn, and do not resend blindly -- only send a new deliberate message once the tab proves no turn landed; it is never solved or bypassed automatically",
  BROWSER_LAYOUT_CHANGED:
    "the site layout no longer matches the reviewed controls (inner stage layout-validate) and the dispatch state is unknown, so the turn may already have reached the site; check the site tab for a landed turn and do not resend blindly, then run maxrouter bugs report so the selector update is reviewed, never guessed",
  BROWSER_SESSION_EXPIRED:
    "the website session expired (inner stage gate-login) and the dispatch state is unknown, so the turn may already have reached the site; sign in manually in the site tab, check the tab for a landed turn, and do not resend blindly -- only send a new deliberate message once the tab proves no turn landed",
  BROWSER_ACCESS_DENIED:
    "the website returned HTTP 403 (inner stage document-response) and the dispatch state is unknown, so the turn may already have reached the site; stop, check the site tab manually for a landed turn, and do not retry, resend or bypass automatically",
  BROWSER_WINDOW_CLOSED:
    "the browser window/tab was closed (inner stage tab-open) and the dispatch state is unknown, so the turn may already have reached the site; reopen the site tab in your already-open Chrome/Edge, check it for a landed turn, and do not resend blindly",
  BROWSER_RUNTIME_CLOSED:
    "the local browser runtime closed (inner stage runtime-disposed) and the dispatch state is unknown, so the turn may already have reached the site; reconnect explicitly, check the site tab for a landed turn, and do not resend blindly",
  BROWSER_CANCELLED:
    "the operation was cancelled (inner stage runtime-disposed) and the dispatch state is unknown, so the turn may already have reached the site; check the site tab for a landed turn and do not resend blindly -- only send a new deliberate message once the tab proves no turn landed",
  BROWSER_OPERATION_FAILED:
    "the browser operation failed at the named inner stage and the dispatch state is unknown, so the turn may already have reached the site; check the site tab for a landed turn, run maxrouter bugs report for the exact root cause/stage, and do not resend blindly"
})

export function nextStepForCode(code, error = null, innerStage = null) {
  const risk = dispatchRiskOf(error, code)
  // H77-2 precision: structural proof names where it sits when
  // the error carries no inner stage of its own.
  if (risk && !innerStage && error && typeof error === "object")
    innerStage = STRUCTURAL_INNER_STAGE_OF[
      dispatchEvidenceOf(error).structural] ?? null
  if (risk) {
    const step = doNotResendStep(risk, innerStage)
    // H62-7: a pre-dispatch-family code (setup/config/uninstall)
    // carrying a hard/uncertain stamp still owes its exact fix,
    // after the do-not-resend warning and with every try-again /
    // nothing-was-sent clause stripped, so neither half is lost.
    if (PRE_DISPATCH_CODE.test(code || "") && NEXT_STEP[code]) {
      const unsafe = /\b(?:try again|send again|resend|nothing was (?:sent|dispatched|resent|deleted|started)|restart[^.;]*then (?:try|send))\b/i
      const kept = NEXT_STEP[code].split(/;\s*/)
        .map((clause) => clause.trim()
          .replace(/,?\s*(?:and\s+)?then (?:try|send) again\b.*$/i, "")
          .trim())
        .filter((clause) => clause && !unsafe.test(clause))
      if (kept.length)
        return `${step}; the underlying ${code} still needs: `
          + kept.join("; ")
    }
    return step
  }
  if (isUncertainCode(code) && !provenNotDispatched(error))
    return uncertainCodeStep(code, innerStage)
  if (UNSTAMPED_BRIDGE_STEP[code] && !provenNotDispatched(error))
    return UNSTAMPED_BRIDGE_STEP[code]
  if (UNSTAMPED_UNKNOWN_STEP[code] && !provenNotDispatched(error))
    return UNSTAMPED_UNKNOWN_STEP[code]
  if (UNSTAMPED_POST_DISPATCH_STEP[code]
    && !provenNotDispatched(error))
    return UNSTAMPED_POST_DISPATCH_STEP[code]
  if (NEXT_STEP[code]) return NEXT_STEP[code]
  return /^BROWSER_NETWORK_/.test(code)
    ? "check your internet connection and system proxy/VPN settings, confirm the site loads in your everyday browser, run maxrouter doctor, then reconnect explicitly; no automatic retry was attempted"
    : null
}

export function cliErrorCode(error, fallbackCode) {
  const fromCode = String(error?.code || "")
  if (CODE.test(fromCode)) return fromCode
  const fromMessage = String(error?.message || "").split(":")[0]
  return CODE.test(fromMessage) ? fromMessage : fallbackCode
}

// A precise detail is shown only when it still looks like one of this
// project's fixed guidance strings: bounded, single-line, and free of
// URLs, emails, UUIDs, absolute paths and long token-shaped runs.
function safeDetail(code, error) {
  // Fail-closed descriptor errors are fixed local strings too: the
  // isolated mapping refusal must reach the CLI with its site, why,
  // inner stage and next step, not a generic line.
  const failClosed = code === "BROWSER_MAPPING_REQUIRED"
    && error?.unsupportedByDesign === true
    && /^(g4f|askai|t3-chat|infinall)-unsupported-(connect|discovery|chat)$/
      .test(error?.innerStage || "")
  if (!failClosed
    && !PRECISE_DETAIL.some((pattern) => pattern.test(code))) return null
  const message = String(error?.message || "")
  const prefix = `${code}: `
  if (!message.startsWith(prefix)) return null
  const detail = message.slice(prefix.length).replace(/\s+/g, " ").trim()
  // Bound covers this project's longest fixed guidance string (the
  // existing-browser first-run guidance with this machine's exact
  // extension/helper paths); anything longer is not a fixed local
  // string and stays code-only.
  if (!detail || detail.length > 1400) return null
  if (/https?:\/\/|www\./i.test(detail)) return null
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(detail)) return null
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(detail)) return null
  // Absolute paths stay hidden except the owner's own MaxRouter
  // extension/helper paths in the first-run setup guidance, which
  // are exactly what he must click/run (owner defect 2026-12-23).
  const ownSetupPaths = (code === "EXISTING_BROWSER_NOT_SET_UP"
    || code === "EXISTING_BROWSER_NOT_CONNECTED")
    && detail.includes("setup-windows.ps1")
  if (!ownSetupPaths
    && /(^|\s)(\/home\/|\/Users\/|\/tmp\/|\/var\/|[A-Za-z]:\\)/.test(detail)) return null
  if (!ownSetupPaths && /[A-Za-z0-9+/=_-]{40,}/.test(detail)) return null
  if (/[\u0000-\u001f\u007f]/.test(detail)) return null
  return detail
}

/**
 * Format one CLI failure as "CODE: <precise detail or generic line>.
 * Next: <human next step>." The generic line is the caller's existing
 * fallback wording, kept for codes with no precise detail or mapping.
 */
export function formatCliError(error, { fallbackCode, generic, code: codeOverride } = {}) {
  const code = CODE.test(String(codeOverride || ""))
    ? codeOverride : cliErrorCode(error, fallbackCode)
  const detail = safeDetail(code, error)
  // Queue/deadline producers stamp browserStage (or only the
  // code); the exact inner stage must still reach the CLI line
  // instead of vanishing (cycle 19 Z4).
  const innerStage = /^[a-z][a-z0-9-]{0,63}$/.test(error?.innerStage || "")
    ? error.innerStage
    : /^[a-z][a-z0-9-]{0,63}$/.test(error?.errorStage || "")
      ? error.errorStage
      : /^[a-z][a-z0-9-]{0,63}$/.test(error?.browserStage || "")
        ? error.browserStage
        : /^[a-z][a-z0-9-]{0,63}$/.test(error?.bugContext?.step || "")
          ? error.bugContext.step
          : code === "BROWSER_QUEUE_TIMEOUT"
              || code === "BROWSER_WINDOW_QUEUE_TIMEOUT"
            ? "queue-deadline"
            : code === "BROWSER_HOST_TURN_TIMEOUT" ? "turn-deadline"
            // H74-2: exact inner stage defaults for the
            // response/site/client codes, so the do-not-resend
            // step names where even on a bare unstamped error.
            : code === "BROWSER_RESPONSE_TOO_LARGE" ? "answer-size"
            : code === "BROWSER_RESPONSE_INVALID" ? "reply-shape"
            : code === "BROWSER_SITE_ERROR" ? "site-error"
            : code === "EXISTING_BROWSER_CLIENT_GONE"
              ? "runtime-disposed"
            : null
  // M30-1: a dispatched/unknown-dispatch turn must never be told to
  // plain try-again or restart-and-resend, in the next step or in
  // a precise detail body that contradicts the dispatch stamp
  // ("nothing was sent", "then try again"). Contradictory clauses
  // are dropped; the exact code and inner stage are preserved and
  // the do-not-resend step names why, where and what to do first.
  const risk = dispatchRiskOf(error, code)
  const structuralStage = risk && !innerStage
    ? STRUCTURAL_INNER_STAGE_OF[dispatchEvidenceOf(error).structural]
    : null
  // M34-2: a bare bridge timeout / malformed reply is unstamped,
  // not proven not-dispatched, so the same clause stripping
  // applies to any precise detail claiming nothing was sent.
  // H70-4: an uncertain-family code without a proven
  // not-dispatched stamp is the same shape -- its generic or
  // precise body must never keep try-again wording either.
  const unstampedUnsafe = (Boolean(UNSTAMPED_BRIDGE_STEP[code])
      || Boolean(UNSTAMPED_UNKNOWN_STEP[code])
      || Boolean(UNSTAMPED_POST_DISPATCH_STEP[code])
      || isUncertainCode(code))
    && !risk && !provenNotDispatched(error)
  const nextStep = nextStepForCode(code, error,
    innerStage ?? structuralStage)
  let rawBody = detail ?? generic
  if (risk || unstampedUnsafe) {
    const unsafe = /\b(?:try again|send again|resend|nothing was (?:sent|dispatched|resent)|restart[^.;]*then (?:try|send))\b/i
    if (unsafe.test(rawBody)) {
      const kept = rawBody.split(/(?<=[.!?])\s+|;\s*/)
        .map((clause) => clause.trim()).filter((clause) => clause && !unsafe.test(clause))
      rawBody = kept.length ? kept.join("; ")
        : risk === "dispatched"
          ? "the turn failed after dispatch was attempted, so it may already have reached the site"
          : "the turn failed with its dispatch state unknown, so it may already have reached the site"
    }
  }
  const body = /[.!?]$/.test(rawBody) ? rawBody : `${rawBody}.`
  const parts = [`${code}: ${body}`]
  const shownStage = innerStage ?? structuralStage
  if (shownStage && !body.includes(shownStage))
    parts.push(`Inner stage: ${shownStage}.`)
  // Append the mapped next step only when the body does not already
  // carry it (precise details usually name the step themselves).
  // The do-not-resend step always rides: it overrides any retry
  // wording the producer left in its detail.
  if (nextStep && (risk || unstampedUnsafe
    || !(detail && detail.toLowerCase().includes(
    nextStep.split(" ").slice(0, 4).join(" ").toLowerCase()))))
    parts.push(`Next: ${nextStep}.`)
  return parts.join(" ").replace(/\.\./g, ".")
}
