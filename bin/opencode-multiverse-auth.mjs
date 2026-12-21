#!/usr/bin/env node
import { stdin } from "node:process"
import { runDoctor, formatReport } from "../src/doctor.mjs"
import { runInspection } from "./inspect-controls.mjs"
import { removeProfile, forgetPreservedMappingProfile } from "../src/browser/profiles.mjs"
import { connectionArgs, runConnection } from "../src/browser/connection-command.mjs"
import { runAccountsCli, ACCOUNTS_CLI_USAGE } from "../src/browser/accounts-cli.mjs"
import { bugMonitorPaths, bugMonitorSummary, exportBugMonitor } from "../src/browser/bug-monitor.mjs"

const [command, siteId, ...rest] = process.argv.slice(2)
const help = `MaxRouter — browser-only plugin (eight sites)

Commands:
  doctor [--json]
  bugs [--json]  (bug-monitor file path + summary)
  bugs export [--json]  (write summary JSON; send it with maxrouter-bugs.jsonl)
  connect <site-id> [--google | --cookies] [--account <slot>]  (local graphical desktop and interactive terminal)
  accounts list|add|rename|enable|disable|set-active|remove ...  (up to five accounts per site; see below)
  inspect <site-id>  (local graphical desktop and interactive terminal)
  forget <site-id> <profile-uuid> --confirm
  forget <site-id> --mapping-profile --confirm  (delete the preserved mapping profile reused by Connect while the chat map is missing)

${ACCOUNTS_CLI_USAGE}

--google: Path 1 — Continue with Google (manual) only if offered; no automatic login or cookie fallback. --cookies: Path 2 — own-site cookies (JSON file for this site only, validated, one import into the selected profile). The host offers the same path as a paste field. --account binds connect to that account's isolated profile; without it the single site connection is used.
See README.md, docs/ACCOUNTS.md and docs/BROWSER-MAPPING.md. No API-key commands. Never paste Google cookies.`
const usageError = (reason) => { console.error(`USAGE_ERROR: ${reason}\n\n${help}`); process.exitCode = 1 }
if (command === "bugs" && (!siteId || siteId === "--json" && rest.length === 0
  || siteId === "export" && (rest.length === 0 || rest[0] === "--json" && rest.length === 1))) {
  try {
    const exported = siteId === "export" ? await exportBugMonitor() : null
    const summary = exported?.summary ?? await bugMonitorSummary()
    const json = siteId === "--json" || rest[0] === "--json"
    if (json) console.log(JSON.stringify(exported ?? { paths: bugMonitorPaths(), summary }, null, 2))
    else console.log([
      `MaxRouter bug monitor v${summary.version}`,
      `Events: ${bugMonitorPaths().events}`,
      `Summary: ${bugMonitorPaths().summary}`,
      `Totals: events=${summary.totals.events} failures=${summary.totals.failures} successes=${summary.totals.successes}`,
      `By site: ${JSON.stringify(summary.bySite)}`,
      `By operation: ${JSON.stringify(summary.byOperation)}`,
      `By error code: ${JSON.stringify(summary.byErrorCode)}`,
      exported ? "Export written. Send the summary JSON and maxrouter-bugs.jsonl complete for support; neither contains prompt/reply content or credentials."
        : "Run: maxrouter bugs export"
    ].join("\n"))
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":")[0])
      ? String(error.message).split(":")[0] : "BROWSER_BUG_MONITOR_UNSAFE"
    console.error(`${code}: bug monitor file was not read or written; check diagnostics directory ownership/permissions locally.`)
    process.exitCode = 1
  }
} else if (command === "doctor" && (!siteId || siteId === "--json" && rest.length === 0)) {
  const report = await runDoctor()
  console.log(siteId === "--json" ? JSON.stringify(report, null, 2) : formatReport(report))
  process.exitCode = report.ok ? 0 : 1
} else if (command === "accounts") {
  process.exitCode = await runAccountsCli([siteId, ...rest].filter((arg) => arg !== undefined))
} else if (command === "connect" && siteId && connectionArgs(rest) !== null) {
  if (!stdin.isTTY) usageError("connect requires an interactive terminal on a local graphical desktop")
  else {
    const { mode, account } = connectionArgs(rest)
    process.exitCode = await runConnection(siteId, mode, { account })
  }
} else if (command === "inspect" && siteId && rest.length === 0) {
  if (!stdin.isTTY) usageError("inspect requires an interactive terminal on a local graphical desktop")
  else await runInspection(siteId)
} else if (command === "forget" && siteId && rest[0] === "--mapping-profile" && rest[1] === "--confirm" && rest.length === 2) {
  try {
    const removed = await forgetPreservedMappingProfile(siteId, { deleteProfile: true })
    console.log(removed
      ? "Preserved mapping profile deleted. The next Connect for this site starts a fresh isolated profile. This does not revoke the website's server-side session."
      : "No preserved mapping profile was recorded for this site; nothing was deleted.")
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":")[0]) ? String(error.message).split(":")[0] : "PROFILE_DELETE_FAILED"
    console.error(`${code}: verify the site ID and close the browser first.`)
    process.exitCode = 1
  }
} else if (command === "forget" && siteId && rest[0] && rest[1] === "--confirm" && rest.length === 2) {
  try {
    await removeProfile(siteId, rest[0])
    console.log("Browser profile deleted. Also remove the connection from Magpie/OpenCode. This does not revoke the website's server-side session.")
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":")[0]) ? String(error.message).split(":")[0] : "PROFILE_DELETE_FAILED"
    console.error(`${code}: verify site/profile ID and close the browser first.`)
    process.exitCode = 1
  }
} else {
  if (!command || ["help", "--help", "-h"].includes(command)) console.log(help)
  else usageError(`unknown or malformed command: ${command}`)
}
