import { BrowserRuntime } from "./runtime.mjs"
import { ExistingBrowserRuntime } from "./existing-browser.mjs"
import { optionsForSite } from "./config.mjs"
import { existingBrowserEnabled } from "./options.mjs"
import { rememberConnection } from "./harness.mjs"
import { removeProfile } from "./profiles.mjs"
import { safeFailure } from "./provider.mjs"
import { formatCliError } from "./cli-errors.mjs"

// A CLI connection chooses one explicit mode, never a fallback chain.
export function connectionMode(args) {
  return connectionArgs(args)?.mode ?? null
}
/**
 * Parse `connect <site> [--google|--cookies] [--account <slot|id>]`.
 * --account binds the flow to that account's registered isolated
 * profile; without it the legacy single-connection flow is
 * unchanged. Duplicate/unknown flags refuse (null).
 */
export function connectionArgs(args) {
  if (!Array.isArray(args)) return null
  let mode = "browser", account = null, modeSeen = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--google" || args[i] === "--cookies") {
      if (modeSeen) return null
      modeSeen = true
      mode = args[i] === "--google" ? "google" : "cookies"
    } else if (args[i] === "--account") {
      if (account !== null || args[i + 1] === undefined) return null
      account = args[++i]
      if (!/^[1-5]$/.test(account)
        && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(account))
        return null
    } else return null
  }
  return { mode, account }
}

// Dependency seams let offline tests exercise the actual CLI save/cleanup path.
// Production defaults always use BrowserRuntime and the scoped local registry.
export async function runConnection(siteId, mode, {
  runtimeFactory = null,
  saveConnection = rememberConnection,
  deleteProfile = removeProfile,
  log = (text) => console.log(text),
  reportError = (text) => console.error(text),
  account = null,
  management = null
} = {}) {
  let runtime, connectedProfile, failure, saved = false, bound = null, boundLabel = null
  let existingBrowser = false
  try {
    if (!["browser", "google", "cookies"].includes(mode)) throw new Error("INVALID_BROWSER_AUTH_MODE")
    // Existing-browser is the default on the CLI too (owner rule
    // 2026-12-22): never launch a second Chrome window or import
    // cookies behind it. An explicit --account is an explicit
    // isolated-profile request, unless existingBrowser: true was
    // set explicitly, which then refuses precisely. Unwired sites
    // still open their tab via the runtime, then fail closed.
    const siteOptions = optionsForSite(siteId)
    const hasAccount = account !== null && account !== undefined
    existingBrowser = hasAccount
      ? siteOptions.existingBrowser === true
      : existingBrowserEnabled(siteOptions)
    if (existingBrowser) {
      if (hasAccount)
        throw new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser mode uses your already-open browser tab and its own session; per-account entries belong to the isolated-profile mode. Set existingBrowser to false for this site to connect an account profile")
      if (mode === "cookies")
        throw new Error("EXISTING_BROWSER_COOKIE_PASTE_NOT_USED: existing-browser mode never pastes or imports cookies; sign in manually in the website tab in your already-open browser instead")
      if (mode === "google")
        throw new Error("EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED: sign in manually (including Continue with Google where the site offers it) in the website tab in your already-open browser; no isolated Google flow is started")
    }
    if (account !== null && account !== undefined) {
      // Resolve the named account BEFORE any runtime/browser exists:
      // unknown/disabled accounts refuse precisely, and the flow is
      // bound to that account's registered isolated profile.
      const { defaultAccountManagement } = await import("./accounts-cli.mjs")
      const target = await (management ?? defaultAccountManagement())
        .connectTarget(siteId, account)
      bound = target.bound
      boundLabel = target.account.label
    }
    runtime = existingBrowser
      ? new ExistingBrowserRuntime(siteId, siteOptions)
      : runtimeFactory
        ? runtimeFactory(siteId)
        : new BrowserRuntime(siteId, siteOptions)
    if (runtime && typeof runtime === "object") runtime.bugMonitorHost = { kind: "cli" }
    const flow = await runtime.authorize(mode, undefined, bound)
    // Name the path that was actually chosen (Gap G9). The host and
    // the CLI must use the same path names: Path 1, Path 2, Browser.
    log(`Path: ${mode === "google" ? "Path 1 — Continue with Google (manual)" : mode === "cookies" ? "Path 2 — Paste own-site cookies" : "Browser / guest"}${bound ? ` · account ${boundLabel}` : ""}`)
    log(flow.instructions)
    log(existingBrowser
      ? "No Confirm tab: sign in manually in the website tab if asked; MaxRouter detects the signed-in tab in the background and lists the discovered models automatically."
      : flow.url ? `Open this short-lived local confirmation page: ${flow.url}` : "One MaxRouter window is open: website tab for verification/sign-in, MaxRouter Confirm tab in the same window to confirm.")
    const result = await flow.callback()
    connectedProfile = result.access
    if (existingBrowser) {
      // No isolated connection reference is saved: the tab session
      // stays in the user's browser and hosts route by config.
      saved = true
    } else if (bound) {
      // The registry already registers this profile to the account;
      // the legacy connection pointer is never overwritten, and a
      // credential for any other account/profile is refused.
      if (result.access !== bound.profileId
        || result.accountId !== bound.accountId)
        throw new Error("BROWSER_ACCOUNT_INVALID: the connection did not confirm for the selected account; nothing was saved")
      saved = true
    } else {
      const saveResult = await saveConnection(siteId, connectedProfile)
      saved = true
      if (saveResult?.cleanupPending) throw new Error("BROWSER_CONNECTIONS_CLEANUP_PENDING")
    }
  } catch (error) { failure = error }
  // Cleanup failures must not escape as raw browser errors or replace a more
  // useful access/cancellation code. Never retry sign-in or saving here.
  try { await runtime?.dispose() } catch (error) { failure ??= error }
  if (connectedProfile && !saved && !bound && !existingBrowser) {
    try { await deleteProfile(siteId, connectedProfile) } catch (error) { failure ??= error }
  }
  if (failure) {
    const code = safeFailure(failure)
    const message = saved
      ? code === "BROWSER_CONNECTIONS_CLEANUP_PENDING"
        ? "Connection reference was saved, but registry lock cleanup did not finish; do not delete the referenced profile or bypass the registry lock."
        : "Connection reference was saved, but cleanup did not finish; close the existing browser process before reuse."
      : "Connection setup did not finish; check the selected website method, access and reviewed mapping."
    // Precise local refusals (existing-browser mode, browser.json,
    // account binding) keep their fixed guidance and next step;
    // browser/site failures stay code-only via safeFailure above.
    const precise = formatCliError(failure, {
      code: code === "BROWSER_OPERATION_FAILED"
        ? "BROWSER_CONNECT_FAILED" : code,
      generic: message
    })
    reportError(`${precise} No automatic retry was attempted. No raw error or credential is shown.`)
    return 1
  }
  log(existingBrowser
    ? "Existing-browser tab is ready. Keep Chrome/Edge open with the MaxRouter extension enabled; no cookie was read or stored and no isolated profile was created."
    : bound
      ? `Account ${boundLabel} connected on its isolated profile. Restart your host (or reload providers) so its entry picks up the session. No upstream credential was saved in configuration.`
      : "Local harness connection saved. Close other hosts using this profile before starting the MCP bridge. No upstream credential was saved in configuration.")
  return 0
}
