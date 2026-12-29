// Pure `connect` argument parsing, split from
// connection-command.mjs so the CLI entry can refuse malformed
// connect flags without loading the browser runtime behind a real
// connection. No I/O, no state. connection-command.mjs re-exports
// these so existing importers keep one source of truth.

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
