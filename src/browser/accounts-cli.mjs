// `maxrouter accounts …` CLI: list/add/rename/enable/disable/
// set-active/remove for the up-to-five accounts per site, over the
// shared AccountManagement service. Output is label/slot/state
// only — never an email, cookie, profile path or any UUID (the
// account ID included); accounts are selected by slot here, and
// the stable account ID remains the host/MCP selector.
import { AccountManagement, accountConnectCommand } from "./account-management.mjs"
import { AccountRegistryStore } from "./accounts.mjs"
import { readHarnessConnections, forgetConnection } from "./harness.mjs"
import { SITES } from "./sites.mjs"
import { ACCOUNTS_CLI_USAGE } from "./accounts-cli-usage.mjs"

export { ACCOUNTS_CLI_USAGE }

const usage = (detail) => {
  const error = new Error(`USAGE_ERROR: ${detail}`)
  error.code = "USAGE_ERROR"
  return error
}
const SITE_IDS = new Set(SITES.map((site) => site.id))
function checkedSite(value) {
  if (!SITE_IDS.has(value))
    throw usage(`site must be one of: ${[...SITE_IDS].join(", ")}`)
  return value
}
function checkedSlot(value) {
  if (!/^[1-5]$/.test(value ?? ""))
    throw usage("account slot must be 1-5 (see: maxrouter accounts list)")
  return value
}
// Split trailing --json from positionals; unknown flags refuse.
function splitJson(argv) {
  const json = argv.at(-1) === "--json"
  return { args: json ? argv.slice(0, -1) : argv, json }
}
export function parseAccountsArgs(argv) {
  if (!Array.isArray(argv) || !argv.length)
    throw usage(`accounts needs a subcommand:\n${ACCOUNTS_CLI_USAGE}`)
  const [action, ...rest] = argv
  const { args, json } = splitJson(rest)
  if (args.some((arg) => arg === "--json")) throw usage("--json goes last")
  switch (action) {
    case "list": {
      if (args.length > 1) throw usage("accounts list takes at most one site")
      return { action, siteId: args[0] ? checkedSite(args[0]) : null, json }
    }
    case "add": {
      const [siteId, ...flags] = args
      let label, disabled = false
      for (let i = 0; i < flags.length; i++) {
        // A flag-shaped label value is a missing label, never a
        // label (H20-16): "--label --json" must not mint an
        // account literally labelled with a flag.
        if (flags[i] === "--label" && flags[i + 1] !== undefined
          && !flags[i + 1].startsWith("--") && label === undefined)
          label = flags[++i]
        else if (flags[i] === "--disabled" && !disabled) disabled = true
        else throw usage("accounts add accepts --label <label> and --disabled")
      }
      return { action, siteId: checkedSite(siteId), label, disabled, json }
    }
    case "rename": {
      const [siteId, slot, ...labelParts] = args
      if (!labelParts.length || labelParts.some((part) => part.startsWith("--")))
        throw usage("accounts rename needs a label")
      return { action, siteId: checkedSite(siteId), slot: checkedSlot(slot),
        label: labelParts.join(" "), json }
    }
    case "enable": case "disable": case "set-active": {
      if (args.length !== 2) throw usage(`accounts ${action} needs <site-id> <slot>`)
      return { action, siteId: checkedSite(args[0]), slot: checkedSlot(args[1]), json }
    }
    case "remove": {
      const [siteId, slot, ...flags] = args
      const confirm = flags.includes("--confirm")
      const keep = flags.includes("--keep-profile")
      const del = flags.includes("--delete-profile")
      // Duplicate flags refuse (P13), like add's --label/--disabled.
      if (flags.some((flag) => !["--confirm", "--keep-profile", "--delete-profile"].includes(flag))
        || new Set(flags).size !== flags.length
        || keep === del)
        throw usage("accounts remove needs exactly one of --keep-profile / --delete-profile")
      return { action, siteId: checkedSite(siteId), slot: checkedSlot(slot),
        confirm, profileDisposition: del ? "delete" : "retain", json }
    }
    default:
      // Never echo argv (H20-16): the unknown token may be a
      // pasted secret; the usage shape is the whole answer.
      throw usage(`unknown accounts subcommand\n${ACCOUNTS_CLI_USAGE}`)
  }
}

// CLI view: no accountId (UUID), no profile reference, ever.
const cliAccount = (account, siteId) => ({
  slot: account.slot, label: account.label, enabled: account.enabled,
  active: account.active, state: account.state,
  // Slot 1 route is UUID-free; later routes embed the account ID,
  // which CLI output never shows (hosts/MCP use the exact route).
  providerRoute: account.slot === 1 ? account.providerRoute
    : `maxrouter-${siteId}--<account>`,
  displayName: account.displayName
})
const accountLine = (siteId, account) =>
  `${siteId} slot ${account.slot} · ${account.label} · ${account.enabled ? "enabled" : "disabled"}${account.active ? " · active" : ""} · ${account.state}`

export function defaultAccountManagement() {
  return new AccountManagement({
    store: new AccountRegistryStore(),
    connections: () => readHarnessConnections(),
    forgetConnection: (siteId, profileId) => forgetConnection(siteId, profileId)
  })
}

export async function runAccountsCli(argv, {
  management = defaultAccountManagement(),
  log = (text) => console.log(text),
  reportError = (text) => console.error(text)
} = {}) {
  try {
    const parsed = parseAccountsArgs(argv)
    const emit = (payload, lines) => {
      if (parsed.json) log(JSON.stringify(payload, null, 2))
      else for (const line of lines) log(line)
    }
    switch (parsed.action) {
      case "list": {
        const { sites } = await management.list(parsed.siteId)
        emit(
          { sites: sites.map((site) => ({
            siteId: site.siteId, siteLabel: site.siteLabel,
            accounts: site.accounts.map((a) => cliAccount(a, site.siteId)) })) },
          sites.flatMap((site) => site.accounts.length
            ? site.accounts.map((account) => accountLine(site.siteId, account))
            : [`${site.siteId} · no accounts yet — add one: maxrouter accounts add ${site.siteId} --label Work`]))
        return 0
      }
      case "add": {
        const result = await management.add(parsed.siteId, {
          ...(parsed.label === undefined ? {} : { label: parsed.label }),
          ...(parsed.disabled ? { enabled: false } : {})
        })
        emit({ siteId: parsed.siteId, account: cliAccount(result.account, parsed.siteId),
            nextStep: result.nextStep },
          [`Added ${accountLine(parsed.siteId, result.account)}`, result.nextStep,
           "Restart your host (or reload providers) so the new account entry appears."])
        return 0
      }
      case "rename": case "enable": case "disable": case "set-active": {
        const result = parsed.action === "rename"
          ? await management.rename(parsed.siteId, parsed.slot, parsed.label)
          : parsed.action === "set-active"
            ? await management.setActive(parsed.siteId, parsed.slot)
            : await management.setEnabled(parsed.siteId, parsed.slot,
                parsed.action === "enable")
        emit({ siteId: parsed.siteId, account: cliAccount(result.account, parsed.siteId) },
          [accountLine(parsed.siteId, result.account),
           "Restart your host (or reload providers) to apply this in host entries."])
        return 0
      }
      case "remove": {
        const result = await management.remove(parsed.siteId, parsed.slot, {
          confirm: parsed.confirm,
          profileDisposition: parsed.profileDisposition
        })
        emit({ siteId: parsed.siteId, removed: cliAccount(result.removed, parsed.siteId),
            profileDisposition: result.profileDisposition,
            profileDeleted: result.profileDeleted,
            profileRetained: result.profileRetained,
            nextStep: result.nextStep },
          [`Removed ${accountLine(parsed.siteId, result.removed)}`, result.nextStep])
        return 0
      }
      default: throw usage("unknown accounts subcommand")
    }
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.code || ""))
      ? error.code
      : /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":")[0])
        ? String(error.message).split(":")[0] : "ACCOUNT_OPERATION_FAILED"
    // AccountError details are fixed local strings (label/slot/site);
    // they never carry an email, cookie, path or UUID. Usage errors
    // carry only the command shape. Anything else is code-only.
    const detail = code === "USAGE_ERROR"
      ? String(error.message).replace(/^USAGE_ERROR: /, "")
      : /^ACCOUNT_[A-Z_]+$/.test(code) || code.startsWith("BROWSER_ACCOUNT_")
        ? String(error.message).replace(/^[A-Z][A-Z0-9_]+: /, "")
        : "nothing was changed; check the account list and retry"
    reportError(`${code}: ${detail}`)
    return 1
  }
}
export { accountConnectCommand }
