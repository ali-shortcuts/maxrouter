import { BrowserRuntime } from "./runtime.mjs"
import { optionsForSite } from "./config.mjs"
import { rememberConnection } from "./harness.mjs"
import { removeProfile } from "./profiles.mjs"
import { safeFailure } from "./provider.mjs"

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
  runtimeFactory = (id) => new BrowserRuntime(id, optionsForSite(id)),
  saveConnection = rememberConnection,
  deleteProfile = removeProfile,
  log = (text) => console.log(text),
  reportError = (text) => console.error(text),
  account = null,
  management = null
} = {}) {
  let runtime, connectedProfile, failure, saved = false, bound = null, boundLabel = null
  try {
    if (!["browser", "google", "cookies"].includes(mode)) throw new Error("INVALID_BROWSER_AUTH_MODE")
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
    runtime = runtimeFactory(siteId)
    if (runtime && typeof runtime === "object") runtime.bugMonitorHost = { kind: "cli" }
    const flow = await runtime.authorize(mode, undefined, bound)
    // Name the path that was actually chosen (Gap G9). The host and
    // the CLI must use the same path names: Path 1, Path 2, Browser.
    log(`Path: ${mode === "google" ? "Path 1 — Continue with Google (manual)" : mode === "cookies" ? "Path 2 — Paste own-site cookies" : "Browser / guest"}${bound ? ` · account ${boundLabel}` : ""}`)
    log(flow.instructions)
    log(flow.url ? `Open this short-lived local confirmation page: ${flow.url}` : "One MaxRouter window is open: website tab for verification/sign-in, MaxRouter Confirm tab in the same window to confirm.")
    const result = await flow.callback()
    connectedProfile = result.access
    if (bound) {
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
  if (connectedProfile && !saved && !bound) {
    try { await deleteProfile(siteId, connectedProfile) } catch (error) { failure ??= error }
  }
  if (failure) {
    const code = safeFailure(failure)
    const message = saved
      ? code === "BROWSER_CONNECTIONS_CLEANUP_PENDING"
        ? "Connection reference was saved, but registry lock cleanup did not finish; do not delete the referenced profile or bypass the registry lock."
        : "Connection reference was saved, but cleanup did not finish; close the existing browser process before reuse."
      : "Connection setup did not finish; check the selected website method, access and reviewed mapping."
    reportError(`${code === "BROWSER_OPERATION_FAILED" ? "BROWSER_CONNECT_FAILED" : code}: ${message} No automatic retry was attempted. No raw error or credential is shown.`)
    return 1
  }
  log(bound
    ? `Account ${boundLabel} connected on its isolated profile. Restart your host (or reload providers) so its entry picks up the session. No upstream credential was saved in configuration.`
    : "Local harness connection saved. Close other hosts using this profile before starting the MCP bridge. No upstream credential was saved in configuration.")
  return 0
}
