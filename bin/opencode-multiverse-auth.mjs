#!/usr/bin/env node
import { stdin } from "node:process"
import { runDoctor, formatReport } from "../src/doctor.mjs"
import { runInspection } from "./inspect-controls.mjs"
import { removeProfile } from "../src/browser/profiles.mjs"
import { connectionMode, runConnection } from "../src/browser/connection-command.mjs"
import { bugMonitorPaths, bugMonitorSummary, exportBugMonitor } from "../src/browser/bug-monitor.mjs"

const [command, siteId, ...rest] = process.argv.slice(2)
const help = "MaxRouter — browser-only plugin (seven sites)\n\nCommands:\n  doctor [--json]\n  bugs [--json]  (bug-monitor file path + summary)\n  bugs export [--json]  (write summary JSON; send it with maxrouter-bugs.jsonl)\n  connect <site-id> [--google | --cookies]  (local graphical desktop and interactive terminal)\n  inspect <site-id>  (local graphical desktop and interactive terminal)\n  forget <site-id> <profile-uuid> --confirm\n\n--google: Path 1 — Continue with Google (manual) only if offered; no automatic login or cookie fallback. --cookies: Path 2 — own-site cookies (JSON file for this site only, validated, one import into a fresh profile). The host offers the same path as a paste field.\nSee README.md and docs/BROWSER-MAPPING.md. No API-key commands. Never paste Google cookies."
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
} else if (command === "connect" && siteId && connectionMode(rest) !== null) {
  if (!stdin.isTTY) usageError("connect requires an interactive terminal on a local graphical desktop")
  else process.exitCode = await runConnection(siteId, connectionMode(rest))
} else if (command === "inspect" && siteId && rest.length === 0) {
  if (!stdin.isTTY) usageError("inspect requires an interactive terminal on a local graphical desktop")
  else await runInspection(siteId)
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
