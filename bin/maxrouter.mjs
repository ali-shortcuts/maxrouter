#!/usr/bin/env node
import { stdin } from "node:process"
import { runDoctor, formatReport } from "../src/doctor.mjs"
import { runInspection } from "./inspect-controls.mjs"
import { removeProfile, forgetPreservedMappingProfile, ensureProfileRootMigrated } from "../src/browser/profiles.mjs"
import { connectionArgs, runConnection } from "../src/browser/connection-command.mjs"
import { runAccountsCli, ACCOUNTS_CLI_USAGE } from "../src/browser/accounts-cli.mjs"
import { appendBugRecord, bugMonitorPaths, bugMonitorSummary, exportBugMonitor, readBugEvents, recordBugSelfTest, siteBugMonitorSummary } from "../src/browser/bug-monitor.mjs"
import { randomUUID } from "node:crypto"
import { existingBrowserCliBugRecord, sendExistingBrowserCommand } from "../src/browser/existing-browser.mjs"
import {
  parseExistingBrowserSetupArgs, setupExistingBrowser
} from "../src/browser/existing-browser-setup.mjs"
import { cliErrorCode, formatCliError } from "../src/browser/cli-errors.mjs"
import {
  existingBrowserResultGuidance, existingBrowserFailureGuidance
} from "../src/browser/existing-browser-guidance.mjs"
import { bugBundleGuidance, bugEnvironmentOf, parseBugBundleArgs, writeBugBundle } from "../src/browser/bug-bundle.mjs"
import { formatBugReport } from "../src/browser/bug-report.mjs"
import { runUninstall } from "../src/browser/uninstall.mjs"

const argv = process.argv.slice(2)
// Invoked under a *-doctor name with no command (symlink/copy), run
// doctor instead of printing help.
if (argv.length === 0 && /(?:^|[\\/])[^\\/]*-doctor(?:\.[cm]?js)?$/.test(process.argv[1] ?? ""))
  argv.push("doctor")
const [command, siteId, ...rest] = argv
const help = `MaxRouter — browser-only plugin (eight sites)

Commands:
  doctor [--json]
  bugs [--json] [--site <site-id>]  (one canonical bug-monitor timeline; optional per-site filtered view)
  bugs timeline [--site <site-id>] [--limit <n>]  (particle-level events in global order)
  bugs export [--json]  (write summary JSON; send it with maxrouter-bugs.jsonl)
  bugs bundle [--json] [--out <path>]  (ONE shareable file: sanitized monitor summary+events, per-site diagnostics, site status, version/commit; send only maxrouter-bug-bundle.json)
  bugs report [--json]  (compact copy-paste per-site verdict block: state, exact root cause/stage, streak, worked-before, exact next step)
  bugs self-test [--json]  (append one marked synthetic particle and read it back, proving recording works; excluded from verdicts/stats)
  connect <site-id> [--google | --cookies] [--account <slot>]  (local graphical desktop and interactive terminal)
  accounts list|add|rename|enable|disable|set-active|remove ...  (up to five accounts per site; see below)
  inspect <site-id>  (local graphical desktop and interactive terminal)
  existing-browser setup [--extension-id <id>] [--browser chrome|edge]
  existing-browser ping|open <site-id>|state <site-id>|discover <site-id>  (tab in already-open Chrome/Edge via extension; plain English next step printed after the JSON)
  forget <site-id> <profile-uuid> --confirm
  forget <site-id> --mapping-profile --confirm  (delete the preserved mapping profile reused by Connect while the chat map is missing)
  uninstall [--confirm] [--json]  (dry-run plan by default, including any MAXROUTER_BROWSER_DIR / MAXROUTER_CONFIG_DIR pinned folders; --confirm deletes ~/.local/share/maxrouter, old folders, pinned folders, native-messaging manifest copies and Windows registry keys; extension + Magpie plugin removal stay manual, named in the output)

${ACCOUNTS_CLI_USAGE}

--google: Path 1 — Continue with Google (manual) only if offered; no automatic login or cookie fallback. --cookies: Path 2 — own-site cookies (JSON file for this site only, validated, one import into the selected profile). The host offers the same path as a paste field. --account binds connect to that account's isolated profile; without it the single site connection is used.
See README.md, docs/ACCOUNTS.md and docs/BROWSER-MAPPING.md. No API-key commands. Never paste Google cookies.`
const usageError = (reason) => { console.error(`USAGE_ERROR: ${reason}\n\n${help}`); process.exitCode = 1 }
const bugsArgs = [siteId, ...rest].filter((arg) => arg !== undefined)
const bugsSiteIndex = bugsArgs.indexOf("--site")
const bugsSite = bugsSiteIndex >= 0 ? bugsArgs[bugsSiteIndex + 1] : null
const bugsLimitIndex = bugsArgs.indexOf("--limit")
const bugsLimit = bugsLimitIndex >= 0 ? Number(bugsArgs[bugsLimitIndex + 1]) : 50
const BUGS_SITE_IDS = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
const bugsSubcommands = bugsArgs.filter((arg) => ["export", "timeline", "report", "self-test"].includes(arg))
const bugsValid = command === "bugs" && bugsArgs[0] !== "bundle"
  // Contradictory or repeated flags are refused, never silently
  // merged: two subcommands, duplicate --json/--site/--limit, and
  // --limit outside timeline all used to be accepted and ignored.
  && bugsSubcommands.length <= 1
  && new Set(bugsArgs.filter((arg) => arg.startsWith("--"))).size
    === bugsArgs.filter((arg) => arg.startsWith("--")).length
  && (bugsLimitIndex < 0 || bugsArgs.includes("timeline"))
  // A flag value position only counts when the flag is present:
  // with no --site/--limit the index is -1 and index 0 would
  // otherwise pass as a "value", silently accepting any first
  // argument (e.g. `bugs --bogus` printed the summary, exit 0).
  && bugsArgs.every((arg, index) => ["export", "timeline", "report", "self-test", "--json", "--site", "--limit"].includes(arg)
    || (bugsSiteIndex >= 0 && index === bugsSiteIndex + 1)
    || (bugsLimitIndex >= 0 && index === bugsLimitIndex + 1))
  // --site is a filtered view; export writes the whole summary and
  // would silently ignore it, so the combination is refused.
  && (bugsSiteIndex < 0 || !bugsArgs.includes("export"))
  && (bugsSiteIndex < 0 || BUGS_SITE_IDS.includes(bugsSite))
  && (bugsLimitIndex < 0 || (Number.isInteger(bugsLimit) && bugsLimit >= 1 && bugsLimit <= 300))
const bundleArgs = command === "bugs" ? parseBugBundleArgs(bugsArgs) : null
if (bundleArgs) {
  try {
    const { path, bundle } = await writeBugBundle({ out: bundleArgs.out })
    if (bundleArgs.json) console.log(JSON.stringify({
      path, sendThisFile: bundle.sendThisFile,
      version: bundle.maxrouter.version, commit: bundle.maxrouter.commit,
      totals: bundle.monitor.summary.totals,
      guidance: bugBundleGuidance(path)
    }, null, 2))
    else console.log([
      `MaxRouter bug bundle v${bundle.maxrouter.version}`
        + `${bundle.maxrouter.commit ? ` commit ${bundle.maxrouter.commit.slice(0, 12)}` : " commit unknown (installed package)"}`,
      `Bundle: ${path}`,
      `Totals: events=${bundle.monitor.summary.totals.events} failures=${bundle.monitor.summary.totals.failures} successes=${bundle.monitor.summary.totals.successes}`,
      bugBundleGuidance(path)
    ].join("\n"))
  } catch (error) {
    console.error(formatCliError(error, {
      fallbackCode: "BROWSER_BUG_MONITOR_UNSAFE",
      generic: "bug bundle was not written; check diagnostics directory ownership/permissions locally."
    }))
    process.exitCode = 1
  }
} else if (bugsValid) {
  try {
    await ensureProfileRootMigrated()
    const exported = bugsArgs.includes("export") ? await exportBugMonitor() : null
    const summary = exported?.summary ?? await bugMonitorSummary()
    const json = bugsArgs.includes("--json")
    if (bugsArgs.includes("self-test")) {
      const result = await recordBugSelfTest()
      if (json) console.log(JSON.stringify(result, null, 2))
      else console.log(result.ok
        ? `Bug monitor self-test OK: recording works end to end (selfTests=${result.selfTestCount}, last=${result.lastSelfTestAt}). The synthetic particle is excluded from verdicts and stats.`
        : `Bug monitor self-test FAILED: ${result.code}. Next action: ${result.nextAction}.`)
      if (!result.ok) process.exitCode = 1
    } else if (bugsArgs.includes("report")) {
      const { events } = await readBugEvents({ limit: 300 })
      const environment = await bugEnvironmentOf({ events, summary })
      const report = formatBugReport(summary, environment)
      if (json) console.log(JSON.stringify({
        verdicts: summary.verdicts, environment, report }, null, 2))
      else console.log(report)
    } else if (bugsArgs.includes("timeline")) {
      const { events } = await readBugEvents({ site: bugsSite, limit: bugsLimit })
      if (json) console.log(JSON.stringify({ paths: bugMonitorPaths(), site: bugsSite, events }, null, 2))
      else console.log(events.map((event) => [
        `#${event.detail?.globalSeq ?? "-"}`, event.timestamp, event.site,
        `${event.operation}/${event.stage}`, event.outcome,
        `${event.durationMs}ms`,
        event.error ? `${event.error.class}:${event.error.code}` : "-",
        `cause=${event.detail?.cause ?? "-"}`,
        `next=${event.detail?.nextAction ?? "-"}`
      ].join(" ")).join("\n") || "No bug-monitor events recorded yet.")
    } else if (json) console.log(JSON.stringify(exported ?? { paths: bugMonitorPaths(), summary,
      ...(bugsSite ? { site: siteBugMonitorSummary(summary, bugsSite) } : {}) }, null, 2))
    else if (bugsSite) {
      const view = siteBugMonitorSummary(summary, bugsSite)
      console.log([
        `MaxRouter bug monitor v${summary.version} — site view: ${bugsSite} (filtered from the one canonical timeline)`,
        `Events: ${bugMonitorPaths().events}`,
        `Site events=${view.eventCount} failures=${view.detail?.failures ?? 0} successes=${view.detail?.successes ?? 0}`,
        `Last: #${view.lastGlobalSeq ?? "-"} ${view.lastAt ?? "-"} ${view.lastStep ?? "-"} ${view.lastOutcome ?? "-"} ${view.lastCode ?? ""}`,
        `Cause: ${view.lastCause ?? "-"}  Next action: ${view.lastNextAction ?? "-"}`,
        `By stage: ${JSON.stringify(view.detail?.byStage ?? {})}`,
        `By cause: ${JSON.stringify(view.detail?.byCause ?? {})}`
      ].join("\n"))
    }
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
    console.error(formatCliError(error, {
      fallbackCode: "BROWSER_BUG_MONITOR_UNSAFE",
      generic: "bug monitor file was not read or written; check diagnostics directory ownership/permissions locally."
    }))
    process.exitCode = 1
  }
} else if (command === "doctor" && (!siteId || siteId === "--json" && rest.length === 0)) {
  try {
    const report = await runDoctor()
    console.log(siteId === "--json" ? JSON.stringify(report, null, 2) : formatReport(report))
    process.exitCode = report.ok ? 0 : 1
  } catch (error) {
    console.error(formatCliError(error, {
      fallbackCode: "BROWSER_DOCTOR_FAILED",
      generic: "doctor did not finish; check browser.json in the MaxRouter config directory and local file ownership/permissions."
    }))
    process.exitCode = 1
  }
} else if (command === "existing-browser" && siteId === "setup") {
  const parsed = parseExistingBrowserSetupArgs(rest)
  if (!parsed) {
    const browserIndex = rest.indexOf("--browser")
    usageError(browserIndex >= 0 && !["chrome", "edge"].includes(rest[browserIndex + 1])
      ? "existing-browser setup --browser must be chrome or edge (the browser that holds the MaxRouter extension)"
      : "existing-browser setup accepts [--extension-id <id>] [--browser chrome|edge] with no other arguments (--extension-id may be omitted: the pinned extension identity is assumed)")
  }
  else {
    const setupStarted = Date.now()
    try {
      const result = await setupExistingBrowser(parsed)
      const setupRecord = existingBrowserCliBugRecord("setup",
        { result: { ok: true }, durationMs: Date.now() - setupStarted })
      await appendBugRecord(setupRecord.siteId, setupRecord.record).catch(() => {})
      console.log(`Extension ID (pinned): ${result.extensionId}\nInstalled native host manifest for ${result.browser === "edge" ? "Microsoft Edge" : "Google Chrome"}: ${result.installedManifest ?? result.manifestPath}\n${result.nextStep}`)
    } catch (error) {
      const code = cliErrorCode(error, "EXISTING_BROWSER_FAILED")
      const setupRecord = existingBrowserCliBugRecord("setup",
        { errorCode: code, durationMs: Date.now() - setupStarted })
      await appendBugRecord(setupRecord.siteId, setupRecord.record).catch(() => {})
      const failureGuidance = existingBrowserFailureGuidance(code)
      console.error(`${formatCliError(error, {
        fallbackCode: "EXISTING_BROWSER_FAILED",
        generic: "existing-browser setup did not finish."
      })} No token or credential is shown.${failureGuidance ? `\n${failureGuidance}` : ""}`)
      process.exitCode = 1
    }
  }
} else if (command === "existing-browser" && ["ping", "open", "state", "discover"].includes(siteId)
  && (siteId === "ping" ? rest.length === 0 : rest.length === 1)) {
  const type = siteId === "ping" ? "ping" : siteId === "open" ? "open-site"
    : siteId === "discover" ? "discover-models" : "site-state"
  const started = Date.now()
  try {
    const result = await sendExistingBrowserCommand({ type, requestId: randomUUID(), ...(type === "ping" ? {} : { siteId: rest[0] }) })
    // Existing-browser CLI particles belong in the one timeline too,
    // with their exact step, observed tab state and error code.
    const cliRecord = existingBrowserCliBugRecord(type,
      { siteId: rest[0] || null, result, durationMs: Date.now() - started })
    await appendBugRecord(cliRecord.siteId, cliRecord.record).catch(() => {})
    console.log(JSON.stringify(result, null, 2))
    console.log(existingBrowserResultGuidance(siteId, result))
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    const code = cliErrorCode(error, "EXISTING_BROWSER_STATE_UNKNOWN")
    const cliRecord = existingBrowserCliBugRecord(type,
      { siteId: rest[0] || null, errorCode: code,
        durationMs: Date.now() - started })
    await appendBugRecord(cliRecord.siteId, cliRecord.record).catch(() => {})
    const failureGuidance = existingBrowserFailureGuidance(code)
    console.error(`${formatCliError(error, {
      fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN",
      generic: "existing-browser command did not finish; check Chrome/Edge and the MaxRouter extension."
    })} No token or credential is shown.${failureGuidance ? `\n${failureGuidance}` : ""}`); process.exitCode = 1 }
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
} else if (command === "uninstall"
  && [siteId, ...rest].filter((arg) => arg !== undefined)
    .every((arg) => ["--confirm", "--json"].includes(arg))) {
  const args = [siteId, ...rest].filter((arg) => arg !== undefined)
  try {
    const result = await runUninstall({ confirm: args.includes("--confirm") })
    if (args.includes("--json")) console.log(JSON.stringify(result, null, 2))
    else {
      // Env-pinned folders are labelled with the variable that pins
      // them, in the dry run and after deletion alike, so a pinned
      // profile/config root is never silently left behind or
      // silently deleted.
      const pinnedSource = new Map((result.plan.pinnedDirs ?? [])
        .map((entry) => [entry.path, entry.source]))
      const label = (path) => pinnedSource.has(path)
        ? `  ${path} (pinned by ${pinnedSource.get(path)})` : `  ${path}`
      console.log([
        result.dryRun
          ? "MaxRouter uninstall dry run (nothing deleted). Re-run with --confirm to delete:"
          : "MaxRouter uninstall complete. Deleted:",
        ...(result.dryRun
          ? [...result.plan.removeDirs.map(label),
             ...result.plan.manifestFiles.map((path) => `  ${path}`),
             ...result.plan.registryKeys.map((key) => `  registry: ${key}`)]
          : result.removed.map(label)),
        ...(!result.dryRun && result.alreadyAbsent?.length
          ? ["Already absent (nothing to delete):",
             ...result.alreadyAbsent.map((path) => `  ${path}`)] : []),
        "Manual steps that cannot live inside the root folder:",
        ...result.plan.manualSteps.map((step) => `  - ${step}`)
      ].join("\n"))
    }
  } catch (error) {
    console.error(formatCliError(error, {
      fallbackCode: "UNINSTALL_FAILED",
      generic: "close Chrome/Edge and Magpie first, then run uninstall again."
    }))
    process.exitCode = 1
  }
} else if (command === "forget" && siteId && rest[0] === "--mapping-profile" && rest[1] === "--confirm" && rest.length === 2) {
  try {
    const removed = await forgetPreservedMappingProfile(siteId, { deleteProfile: true })
    console.log(removed
      ? "Preserved mapping profile deleted. The next Connect for this site starts a fresh isolated profile. This does not revoke the website's server-side session."
      : "No preserved mapping profile was recorded for this site; nothing was deleted.")
  } catch (error) {
    console.error(formatCliError(error, {
      fallbackCode: "PROFILE_DELETE_FAILED",
      generic: "verify the site ID and close the browser first."
    }))
    process.exitCode = 1
  }
} else if (command === "forget" && siteId && rest[0] && rest[1] === "--confirm" && rest.length === 2) {
  try {
    await removeProfile(siteId, rest[0])
    console.log("Browser profile deleted. Also remove the connection from Magpie/OpenCode. This does not revoke the website's server-side session.")
  } catch (error) {
    console.error(formatCliError(error, {
      fallbackCode: "PROFILE_DELETE_FAILED",
      generic: "verify site/profile ID and close the browser first."
    }))
    process.exitCode = 1
  }
} else {
  if (!command || ["help", "--help", "-h"].includes(command)) console.log(help)
  else if (command === "connect")
    usageError(siteId
      ? "connect accepts only [--google | --cookies] [--account <slot>] after the site ID; mixed or unknown flags are refused"
      : "connect requires a site ID: maxrouter connect <site-id> [--google | --cookies]")
  else if (command === "existing-browser")
    usageError("existing-browser requires setup, ping, open <site-id> or state <site-id>")
  else if (command === "doctor")
    usageError("doctor accepts only [--json]")
  else if (command === "inspect")
    usageError("inspect requires exactly one site ID: maxrouter inspect <site-id>")
  else if (command === "forget")
    usageError("forget requires <site-id> <profile-uuid> --confirm or <site-id> --mapping-profile --confirm")
  else if (command === "uninstall")
    usageError("uninstall accepts only [--confirm] [--json]")
  else if (command === "bugs")
    usageError("bugs accepts only [export|timeline] [--json] [--site <site-id>] [--limit <1-300>], or bundle [--json] [--out <path>]")
  else usageError(`unknown or malformed command: ${command}`)
}
