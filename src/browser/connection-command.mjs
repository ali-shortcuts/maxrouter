import { BrowserRuntime } from "./runtime.mjs"
import { optionsForSite } from "./config.mjs"
import { rememberConnection } from "./harness.mjs"
import { removeProfile } from "./profiles.mjs"
import { safeFailure } from "./provider.mjs"

// A CLI connection chooses one explicit mode, never a fallback chain.
export function connectionMode(args) {
  if (!Array.isArray(args)) return null
  if (!args.length) return "browser"
  if (args.length !== 1) return null
  return args[0] === "--google" ? "google" : args[0] === "--cookies" ? "cookies" : null
}

// Dependency seams let offline tests exercise the actual CLI save/cleanup path.
// Production defaults always use BrowserRuntime and the scoped local registry.
export async function runConnection(siteId, mode, {
  runtimeFactory = (id) => new BrowserRuntime(id, optionsForSite(id)),
  saveConnection = rememberConnection,
  deleteProfile = removeProfile,
  log = (text) => console.log(text),
  reportError = (text) => console.error(text)
} = {}) {
  let runtime, connectedProfile, failure, saved = false
  try {
    if (!["browser", "google", "cookies"].includes(mode)) throw new Error("INVALID_BROWSER_AUTH_MODE")
    runtime = runtimeFactory(siteId)
    if (runtime && typeof runtime === "object") runtime.bugMonitorHost = { kind: "cli" }
    const flow = await runtime.authorize(mode)
    // Name the path that was actually chosen (Gap G9). The host and
    // the CLI must use the same path names: Path 1, Path 2, Browser.
    log(`Path: ${mode === "google" ? "Path 1 — Continue with Google (manual)" : mode === "cookies" ? "Path 2 — Paste own-site cookies" : "Browser / guest"}`)
    log(flow.instructions)
    log(`Open this short-lived local confirmation page: ${flow.url}`)
    const result = await flow.callback()
    connectedProfile = result.access
    const saveResult = await saveConnection(siteId, connectedProfile)
    saved = true
    if (saveResult?.cleanupPending) throw new Error("BROWSER_CONNECTIONS_CLEANUP_PENDING")
  } catch (error) { failure = error }
  // Cleanup failures must not escape as raw browser errors or replace a more
  // useful access/cancellation code. Never retry sign-in or saving here.
  try { await runtime?.dispose() } catch (error) { failure ??= error }
  if (connectedProfile && !saved) {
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
  log("Local harness connection saved. Close other hosts using this profile before starting the MCP bridge. No upstream credential was saved in configuration.")
  return 0
}
