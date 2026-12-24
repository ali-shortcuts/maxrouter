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
  /^BROWSER_CONNECTIONS_CLEANUP_PENDING$/
]

// Human next step per known code, used when the error carries no
// precise detail of its own (or to complete a bare refusal).
const NEXT_STEP = Object.freeze({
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
    "check the --browser value (chrome or edge) and that the setup target files are regular files you own, then run setup again",
  EXISTING_BROWSER_IPC_OCCUPIED:
    "another MaxRouter native host already owns the local bridge; close the other browser/profile using it, then try again",
  EXISTING_BROWSER_IPC_UNTRUSTED:
    "re-run maxrouter existing-browser setup and restart Chrome/Edge; nothing was sent",
  EXISTING_BROWSER_RESPONSE_INVALID:
    "restart Chrome/Edge with the MaxRouter extension enabled, then try again; nothing was resent",
  EXISTING_BROWSER_STATE_UNKNOWN:
    "check the site tab in your already-open Chrome/Edge, then run maxrouter existing-browser state <site-id> again",
  EXISTING_BROWSER_TAB_FAILED:
    "check the already-open Chrome/Edge can open a new tab, then try again",
  EXISTING_BROWSER_COMMAND_INVALID:
    "check the command shape in maxrouter help, then try again",
  EXISTING_BROWSER_MESSAGE_TOO_LARGE:
    "nothing was sent; shorten the request and try again",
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
    "run the uninstall dry run to see the exact targets, remove the named symlinked or wrong-type target manually, then run uninstall --confirm again; nothing was deleted",
  UNINSTALL_UNSAFE_PIN:
    "MAXROUTER_BROWSER_DIR / MAXROUTER_CONFIG_DIR points at a folder uninstall refuses to delete recursively (filesystem root, home itself, a parent of home or of a MaxRouter folder, or a shallow path); move the pinned folder deeper or delete it manually after checking its contents; nothing was deleted",
  UNINSTALL_REGISTRY_FAILED:
    "the native-messaging registry key was not removed and no folders were deleted yet; run uninstall again from your own Windows user session, or delete the named HKCU NativeMessagingHosts key manually in Registry Editor",
  UNINSTALL_DELETE_FAILED:
    "close Chrome/Edge and Magpie first, then run uninstall again; the dry run lists exactly what remains"
})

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
  if (!PRECISE_DETAIL.some((pattern) => pattern.test(code))) return null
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
  const nextStep = NEXT_STEP[code]
  const rawBody = detail ?? generic
  const body = /[.!?]$/.test(rawBody) ? rawBody : `${rawBody}.`
  const parts = [`${code}: ${body}`]
  // Append the mapped next step only when the body does not already
  // carry it (precise details usually name the step themselves).
  if (nextStep && !(detail && detail.toLowerCase().includes(
    nextStep.split(" ").slice(0, 4).join(" ").toLowerCase())))
    parts.push(`Next: ${nextStep}.`)
  return parts.join(" ").replace(/\.\./g, ".")
}
