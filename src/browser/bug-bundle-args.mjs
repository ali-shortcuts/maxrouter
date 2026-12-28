// Pure `bugs bundle` argument parsing, split from
// bug-bundle.mjs so the CLI entry can route every `bugs` command
// without loading the doctor/bundle collector behind a bundle.
// No I/O, no state. bug-bundle.mjs re-exports this so existing
// importers keep one source of truth.
export function parseBugBundleArgs(args) {
  if (!Array.isArray(args) || args[0] !== "bundle") return null
  let json = false, out = null
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--json" && !json) json = true
    else if (arg === "--out" && out === null
      && typeof args[index + 1] === "string" && args[index + 1]
      && !args[index + 1].startsWith("--")) out = args[++index]
    else return null
  }
  return { json, out }
}
