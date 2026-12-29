// Accounts CLI usage lines, split from accounts-cli.mjs so the
// CLI entry can print help without loading the account registry,
// harness and site modules behind the accounts command. Pure text:
// no I/O, no state. accounts-cli.mjs re-exports this so existing
// importers keep one source of truth.
export const ACCOUNTS_CLI_USAGE = [
  "maxrouter accounts list [site-id] [--json]",
  "maxrouter accounts add <site-id> [--label <label>] [--disabled] [--json]",
  "maxrouter accounts rename <site-id> <slot> <label> [--json]",
  "maxrouter accounts enable|disable|set-active <site-id> <slot> [--json]",
  "maxrouter accounts remove <site-id> <slot> --confirm (--keep-profile | --delete-profile) [--json]",
  "maxrouter connect <site-id> --account <slot> [--google | --cookies]"
].join("\n")
