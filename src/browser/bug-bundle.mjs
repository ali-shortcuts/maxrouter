import { lstat, open, readFile, realpath, rename, unlink } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { randomUUID } from "node:crypto"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { SITES } from "./sites.mjs"
import { buildInfo } from "../core/version.mjs"
import { runDoctor } from "../doctor.mjs"
import {
  bugMonitorEnabled, bugMonitorPaths, ensureBugMonitorDirectory,
  exportBugMonitor, readBugEvents, siteBugMonitorSummary
} from "./bug-monitor.mjs"
import {
  configDir, legacyConfigDir, previousConfigDir
} from "./config.mjs"
import {
  diagnosticsLogPath, sanitizedBugRecord, sanitizedStateCounts
} from "./diagnostics.mjs"
import { validFingerprint } from "./hardening.mjs"
import { ensureProfileRootMigrated } from "./profiles.mjs"
import { localFileTrustIssues, trustIssueRefuses, renameAtomic, isHardlinked } from "./local-text.mjs"
import { formatBugReport } from "./bug-report.mjs"
import { access } from "node:fs/promises"
import { constants as fsAccessConstants } from "node:fs"

// One-command bug bundle (owner lane K): `maxrouter bugs bundle`
// collects everything support asks for into ONE shareable file, so
// the owner never has to hunt down the monitor JSONL, the summary
// JSON and the per-site diagnostics logs separately, and never has
// to guess which of them is safe to send.
//
// Canonical monitor naming (one timeline, three files, same folder):
//   maxrouter-bugs.jsonl          particle events (bug-monitor.mjs)
//   maxrouter-bugs-summary.json   derived summary (bug-monitor.mjs)
//   maxrouter-bug-bundle.json     this bundle: summary + events +
//                                 per-site diagnostics + site status
//                                 + version/commit, allowlist-only
//   <site>.jsonl                  structural sniffer log per site
//                                 (diagnostics.mjs), projected in
//
// Privacy: the bundle is an allowlist projection, never a copy of
// local files. Monitor events/summary come from the bug monitor's
// own sanitized export/read path; per-site diagnostics lines are
// re-projected field by field (labels/testids/composer names are
// dropped entirely, the structured bug record reuses
// sanitizedBugRecord); doctor/site status is projected to enums,
// booleans and counts (no paths, no executablePath, no check detail
// text, no account labels). Cookies, tokens, passwords, prompt/reply
// text, profile/conversation IDs and URLs have no field to ride in.
// Nothing is uploaded: the owner sends the one file by hand.
export const BUG_BUNDLE_SCHEMA = "maxrouter-bug-bundle-v1"
export const BUG_BUNDLE_FILENAME = "maxrouter-bug-bundle.json"
export const BUG_MONITOR_FILENAMES = Object.freeze({
  events: "maxrouter-bugs.jsonl",
  summary: "maxrouter-bugs-summary.json",
  bundle: BUG_BUNDLE_FILENAME
})

const MAX_DIAGNOSTICS_BYTES = 256_000
const MAX_DIAGNOSTICS_ENTRIES = 50
const STAGE = /^[a-z][a-z0-9-]{0,63}$/
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/
const TOKEN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
const TALLY_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SITE_IDS = new Set(SITES.map((site) => site.id))
const COUNT_KEYS = ["composer", "send", "newChat", "modelTrigger",
  "assistant", "turn", "busy", "done", "error", "responseHeading",
  "messageActions"]
const AUTH_MODES = new Set(["browser-or-guest", "paste-own-site-cookies",
  "existing-browser", "guest"])
const plain = (value) => value !== null && typeof value === "object"
  && !Array.isArray(value)
const boundedInt = (value, max = 100_000) =>
  Number.isInteger(value) && value >= 0 && value <= max ? value : null
const boolOrNull = (value) => typeof value === "boolean" ? value : null
const tokenOrNull = (value) =>
  typeof value === "string" && TOKEN.test(value) ? value : null
const unsafe = () => new Error(
  "BROWSER_BUG_MONITOR_UNSAFE: bug bundle target is a symlink, hardlink, "
  + "directory, or not owned by this user; it was not written. "
  + "Choose a regular file path you own with --out, then try again")

/** Parse `bugs bundle [--json] [--out <path>]`; null = usage error. */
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

// Installed packages carry no commit; a source checkout does. Read
// only the hex object name out of .git (HEAD -> ref -> packed-refs),
// never shell out, and output nothing but the validated hash.
async function sourceCommit() {
  const hex = (value) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value || "")
    ? value : null
  try {
    const packageRoot = fileURLToPath(new URL("../../", import.meta.url))
    let gitDir = join(packageRoot, ".git")
    const gitStat = await lstat(gitDir)
    if (gitStat.isFile()) {
      const pointer = (await readFile(gitDir, "utf8")).slice(0, 1024)
      const match = /^gitdir:\s*(.+)\s*$/m.exec(pointer)
      if (!match) return null
      gitDir = resolve(packageRoot, match[1].trim())
    } else if (!gitStat.isDirectory()) return null
    const head = (await readFile(join(gitDir, "HEAD"), "utf8"))
      .slice(0, 1024).trim()
    if (hex(head)) return head
    const ref = /^ref:\s*(refs\/[A-Za-z0-9._/-]+)$/.exec(head)?.[1]
    if (!ref || ref.includes("..")) return null
    // A linked worktree keeps shared refs in the common dir.
    let commonDir = gitDir
    try {
      const common = (await readFile(join(gitDir, "commondir"), "utf8"))
        .slice(0, 1024).trim()
      if (common) commonDir = resolve(gitDir, common)
    } catch { /* main worktree: refs live in gitDir */ }
    for (const base of [gitDir, commonDir]) {
      try {
        const value = (await readFile(join(base, ref), "utf8"))
          .slice(0, 256).trim()
        if (hex(value)) return value
      } catch { /* fall through to packed-refs */ }
    }
    const packedPath = join(commonDir, "packed-refs")
    if ((await lstat(packedPath)).size > 1_000_000) return null
    for (const line of (await readFile(packedPath, "utf8")).split("\n")) {
      const [value, name] = line.trim().split(/\s+/)
      if (name === ref) return hex(value)
    }
    return null
  } catch { return null }
}

function tallyOf(value) {
  const tally = {}
  if (!plain(value)) return tally
  for (const [key, count] of Object.entries(value)) {
    const bounded = boundedInt(count, 1_000_000)
    if (TALLY_KEY.test(key) && bounded !== null) tally[key] = bounded
  }
  return tally
}

// Summary projection: known fields only, local paths replaced by
// the canonical basenames, event bodies left to `events` (the
// summary's latest/latestFailures would duplicate them).
function summaryOf(summary) {
  const source = plain(summary) ? summary : {}
  const totals = plain(source.totals) ? source.totals : {}
  const integrity = plain(source.integrity) ? source.integrity : {}
  const seqRange = plain(source.seqRange) ? source.seqRange : {}
  const latestBySite = {}
  if (plain(source.latestBySite)) {
    for (const [site, entry] of Object.entries(source.latestBySite)) {
      if (!SITE_IDS.has(site) || !plain(entry)) continue
      latestBySite[site] = {
        timestamp: typeof entry.timestamp === "string"
          && !Number.isNaN(Date.parse(entry.timestamp))
          ? new Date(entry.timestamp).toISOString() : null,
        operation: tokenOrNull(entry.operation),
        stage: typeof entry.stage === "string" && STAGE.test(entry.stage)
          ? entry.stage : null,
        outcome: tokenOrNull(entry.outcome),
        errorCode: typeof entry.errorCode === "string"
          && CODE.test(entry.errorCode) ? entry.errorCode : null,
        errorClass: tokenOrNull(entry.errorClass),
        diagnosis: tokenOrNull(entry.diagnosis),
        httpStatus: boundedInt(entry.httpStatus, 599),
        retrySafety: tokenOrNull(entry.retrySafety),
        dispatched: boolOrNull(entry.dispatched),
        cause: tokenOrNull(entry.cause),
        nextAction: tokenOrNull(entry.nextAction),
        globalSeq: boundedInt(entry.globalSeq, 1_000_000_000),
        durationMs: boundedInt(entry.durationMs, 86_400_000)
      }
    }
  }
  return {
    schemaVersion: boundedInt(source.schemaVersion, 100),
    version: /^\d+\.\d+$/.test(source.version || "") ? source.version : null,
    totals: {
      events: boundedInt(totals.events, 1_000_000) ?? 0,
      failures: boundedInt(totals.failures, 1_000_000) ?? 0,
      successes: boundedInt(totals.successes, 1_000_000) ?? 0,
      evictedBeforeWindow: boundedInt(totals.evictedBeforeWindow, 1_000_000_000) ?? 0
    },
    firstAt: typeof source.firstAt === "string"
      && !Number.isNaN(Date.parse(source.firstAt))
      ? new Date(source.firstAt).toISOString() : null,
    lastAt: typeof source.lastAt === "string"
      && !Number.isNaN(Date.parse(source.lastAt))
      ? new Date(source.lastAt).toISOString() : null,
    bySite: tallyOf(source.bySite),
    byOperation: tallyOf(source.byOperation),
    byOutcome: tallyOf(source.byOutcome),
    byErrorCode: tallyOf(source.byErrorCode),
    byErrorClass: tallyOf(source.byErrorClass),
    byDiagnosis: tallyOf(source.byDiagnosis),
    byRetrySafety: tallyOf(source.byRetrySafety),
    byCause: tallyOf(source.byCause),
    byNextAction: tallyOf(source.byNextAction),
    seqRange: {
      first: boundedInt(seqRange.first, 1_000_000_000),
      last: boundedInt(seqRange.last, 1_000_000_000)
    },
    integrity: {
      droppedLines: boundedInt(integrity.droppedLines, 1_000_000) ?? 0,
      oversized: integrity.oversized === true,
      evictedBeforeWindow: boundedInt(integrity.evictedBeforeWindow, 1_000_000_000) ?? 0,
      startedWithoutTerminal: boundedInt(integrity.startedWithoutTerminal, 1_000_000) ?? 0,
      duplicateGlobalSeq: boundedInt(integrity.duplicateGlobalSeq, 1_000_000) ?? 0,
      missingGlobalSeq: boundedInt(integrity.missingGlobalSeq, 1_000_000) ?? 0,
      outOfOrderGlobalSeq: boundedInt(integrity.outOfOrderGlobalSeq, 1_000_000) ?? 0
    },
    latestBySite,
    verdicts: verdictsOf(source.verdicts),
    selfTest: {
      count: boundedInt(source.selfTest?.count, 1_000_000) ?? 0,
      lastAt: typeof source.selfTest?.lastAt === "string"
        && !Number.isNaN(Date.parse(source.selfTest.lastAt))
        ? new Date(source.selfTest.lastAt).toISOString() : null
    }
  }
}

const VERDICT_STATES = new Set(["working", "blocked-login",
  "blocked-layout", "blocked-catalogue", "bridge-down",
  "unsupported-by-design", "blocked-human-verification",
  "blocked-terms", "blocked-network", "blocked-uncertain",
  "blocked-quota", "blocked-owner-choice", "blocked-launch",
  "blocked-timeout", "cancelled",
  "blocked-other", "unknown-no-evidence"])
const isoOrNull = (value) => typeof value === "string"
  && !Number.isNaN(Date.parse(value))
  ? new Date(value).toISOString() : null
// Per-site verdicts re-projected field by field (allowlist only):
// state, exact next step, last success/failure cause chain, streak,
// regression flags. Raw summary objects never ride in as-is.
function verdictsOf(value) {
  const verdicts = {}
  if (!plain(value)) return verdicts
  for (const [site, entry] of Object.entries(value)) {
    if (!SITE_IDS.has(site) || !plain(entry)) continue
    const failure = plain(entry.lastFailure) ? entry.lastFailure : null
    const evidence = plain(failure?.evidence) ? failure.evidence : null
    const fields = (list) => Array.isArray(list)
      ? list.filter((field) => tokenOrNull(field)).slice(0, 16) : []
    verdicts[site] = {
      site,
      state: VERDICT_STATES.has(entry.state)
        ? entry.state : "unknown-no-evidence",
      nextStep: tokenOrNull(entry.nextStep),
      events: boundedInt(entry.events, 1_000_000) ?? 0,
      successes: boundedInt(entry.successes, 1_000_000) ?? 0,
      failures: boundedInt(entry.failures, 1_000_000) ?? 0,
      cancelled: boundedInt(entry.cancelled, 1_000_000) ?? 0,
      lastSuccessAt: isoOrNull(entry.lastSuccessAt),
      lastChatSuccessAt: isoOrNull(entry.lastChatSuccessAt),
      lastCancelledAt: isoOrNull(entry.lastCancelledAt),
      lastFailureAt: isoOrNull(entry.lastFailureAt),
      lastFailure: failure ? {
        timestamp: isoOrNull(failure.timestamp),
        operation: tokenOrNull(failure.operation),
        stage: typeof failure.stage === "string"
          && STAGE.test(failure.stage) ? failure.stage : null,
        outcome: tokenOrNull(failure.outcome),
        errorCode: typeof failure.errorCode === "string"
          && CODE.test(failure.errorCode) ? failure.errorCode : null,
        errorClass: tokenOrNull(failure.errorClass),
        cause: tokenOrNull(failure.cause),
        rootCause: tokenOrNull(failure.rootCause),
        innerStage: tokenOrNull(failure.innerStage),
        validationField: tokenOrNull(failure.validationField),
        identityField: tokenOrNull(failure.identityField),
        authState: tokenOrNull(failure.authState),
        quotaGate: tokenOrNull(failure.quotaGate),
        dispatchedState: ["dispatched", "not-dispatched", "unknown"]
          .includes(failure.dispatchedState)
          ? failure.dispatchedState : "unknown",
        evidence: evidence ? {
          present: fields(evidence.present),
          missing: fields(evidence.missing),
          complete: evidence.complete === true,
          completeWith: tokenOrNull(evidence.completeWith)
        } : null,
        nextAction: tokenOrNull(failure.nextAction)
      } : null,
      failureStreak: boundedInt(entry.failureStreak, 1_000_000) ?? 0,
      workedBefore: entry.workedBefore === true,
      brokeAt: isoOrNull(entry.brokeAt),
      newCauseSinceLastSuccess: entry.newCauseSinceLastSuccess === true,
      latestFailureFirstSeenAt: isoOrNull(entry.latestFailureFirstSeenAt),
      latestFailureCount: boundedInt(entry.latestFailureCount, 1_000_000) ?? 0,
      latestFailureIsRepeat: entry.latestFailureIsRepeat === true
    }
  }
  return verdicts
}

// Environment fingerprint: versions/skew/runtime/platform/browser
// kind/root kind/monitor folder state/recording/integrity. Enums and
// bounded versions only; no local path, username or executable path.
export async function bugEnvironmentOf({ doctorReport = null,
  events = [], summary = null, root } = {}) {
  const info = buildInfo()
  const latestVersion = (key) => {
    for (const event of [...events].reverse()) {
      const value = event?.detail?.[key]
      if (/^\d+\.\d+$/.test(value || "")) return value
    }
    return null
  }
  const extensionVersion = latestVersion("extensionVersion")
  const hostVersion = latestVersion("hostVersion")
  const compare = (a, b) => {
    const [aMajor, aMinor] = a.split(".").map(Number)
    const [bMajor, bMinor] = b.split(".").map(Number)
    return aMajor - bMajor || aMinor - bMinor
  }
  const versionSkew = !extensionVersion || !hostVersion ? "unknown"
    : compare(extensionVersion, hostVersion) === 0 ? "in-sync"
    : compare(extensionVersion, hostVersion) < 0
      ? "extension-older" : "host-older"
  const channels = new Set((Array.isArray(doctorReport?.sites)
    ? doctorReport.sites : [])
    .map((site) => site?.browser?.effectiveChannel ?? site?.channel)
    .filter((channel) => ["chrome", "msedge", "chromium"].includes(channel)))
  const browserKind = channels.size === 1 ? [...channels][0]
    : channels.size > 1 ? "mixed" : "unknown"
  let bugMonitorFolderState = "unknown"
  try {
    const dir = dirname(bugMonitorPaths(root ? { root } : {}).events)
    const stat = await lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()
      || localFileTrustIssues({ dir: stat }).some(trustIssueRefuses))
      bugMonitorFolderState = "unsafe"
    else {
      await access(dir, fsAccessConstants.W_OK)
      bugMonitorFolderState = "writable"
    }
  } catch (error) {
    bugMonitorFolderState = error?.code === "ENOENT" ? "absent"
      : error?.code === "EACCES" || error?.code === "EPERM"
        ? "not-writable" : "unknown"
  }
  const integrity = plain(summary?.integrity) ? summary.integrity : {}
  return {
    maxrouterVersion: info.version,
    extensionVersion, hostVersion, versionSkew,
    runtime: info.runtime, runtimeVersion: info.runtimeVersion,
    nodeVersion: info.node,
    bunVersion: info.runtime === "bun" ? info.runtimeVersion : null,
    platform: process.platform, arch: process.arch,
    browserKind,
    rootKind: ["current", "legacy", "pinned"]
      .includes(doctorReport?.profileRoot?.rootKind)
      ? doctorReport.profileRoot.rootKind : "unknown",
    rootState: tokenOrNull(doctorReport?.profileRoot?.state),
    bugMonitorFolderState,
    recordingEnabled: bugMonitorEnabled(),
    eventCounts: {
      events: boundedInt(summary?.totals?.events, 1_000_000) ?? 0,
      failures: boundedInt(summary?.totals?.failures, 1_000_000) ?? 0,
      successes: boundedInt(summary?.totals?.successes, 1_000_000) ?? 0,
      selfTests: boundedInt(summary?.selfTest?.count, 1_000_000) ?? 0
    },
    integrity: {
      droppedLines: boundedInt(integrity.droppedLines, 1_000_000) ?? 0,
      oversized: integrity.oversized === true,
      missingGlobalSeq: boundedInt(integrity.missingGlobalSeq, 1_000_000) ?? 0,
      duplicateGlobalSeq:
        boundedInt(integrity.duplicateGlobalSeq, 1_000_000) ?? 0,
      outOfOrderGlobalSeq:
        boundedInt(integrity.outOfOrderGlobalSeq, 1_000_000) ?? 0,
      startedWithoutTerminal:
        boundedInt(integrity.startedWithoutTerminal, 1_000_000) ?? 0
    }
  }
}

// One structural-sniffer entry, re-projected: counts/enums/booleans
// only. Button labels/testids and the composer name are dropped
// outright here (the on-disk log keeps its token-allowlisted form);
// the structured bug record reuses diagnostics' own sanitizer.
function diagnosticsEntryOf(siteId, entry) {
  if (!plain(entry) || entry.site !== siteId) return null
  const at = typeof entry.at === "string" && !Number.isNaN(Date.parse(entry.at))
    ? new Date(entry.at).toISOString() : null
  if (!at) return null
  const counts = {}
  if (plain(entry.counts)) for (const key of COUNT_KEYS) {
    const count = boundedInt(entry.counts[key])
    if (count !== null) counts[key] = count
  }
  const viewport = plain(entry.viewport)
    && boundedInt(entry.viewport.width) !== null
    && boundedInt(entry.viewport.height) !== null
    ? { width: entry.viewport.width, height: entry.viewport.height } : null
  const composer = plain(entry.composer) ? {
    tag: tokenOrNull(entry.composer.tag),
    placeholderPresent: entry.composer.placeholderPresent === true,
    editable: entry.composer.editable === true
  } : null
  const buttons = Array.isArray(entry.buttons)
    ? entry.buttons.slice(0, 16).map((button) => {
      const row = plain(button) ? button : {}
      return {
        role: tokenOrNull(row.role), type: tokenOrNull(row.type),
        disabled: row.disabled === true,
        w: boundedInt(row.w), h: boundedInt(row.h),
        pos: tokenOrNull(row.pos)
      }
    }) : []
  return {
    at, site: siteId,
    stage: typeof entry.stage === "string" && STAGE.test(entry.stage)
      ? entry.stage : null,
    code: typeof entry.code === "string" && CODE.test(entry.code)
      ? entry.code : null,
    viewport, counts,
    challenge: boolOrNull(entry.challenge),
    fingerprint: validFingerprint(entry.fingerprint)
      ? entry.fingerprint : null,
    state: sanitizedStateCounts(entry.state),
    composer, buttons,
    ...(plain(entry.bug)
      ? { bug: sanitizedBugRecord(siteId, entry.bug) } : {})
  }
}

async function diagnosticsOf(root) {
  const sites = {}
  for (const site of SITES) {
    const view = { file: `${site.id}.jsonl`, present: false,
      status: "absent", entries: [], droppedLines: 0 }
    sites[site.id] = view
    const path = diagnosticsLogPath(site.id, root ? { root } : {})
    let stat
    try { stat = await lstat(path) }
    catch (error) {
      if (error?.code !== "ENOENT") view.status = "unsafe"
      continue
    }
    view.present = true
    if (!stat.isFile() || stat.isSymbolicLink()
      || isHardlinked(stat)
      || localFileTrustIssues({ file: stat }).some(trustIssueRefuses)) {
      view.status = "unsafe"
      continue
    }
    if (stat.size > MAX_DIAGNOSTICS_BYTES) {
      view.status = "oversized"
      continue
    }
    let text
    try {
      const handle = await open(path, fsConstants.O_RDONLY
        | (fsConstants.O_NOFOLLOW || 0))
      try {
        const opened = await handle.stat()
        if (!opened.isFile()
          || isHardlinked(opened)
          || opened.dev !== stat.dev || opened.ino !== stat.ino
          || opened.size > MAX_DIAGNOSTICS_BYTES) {
          view.status = "unsafe"
          continue
        }
        text = await handle.readFile("utf8")
      } finally { await handle.close() }
    } catch { view.status = "unsafe"; continue }
    view.status = "ok"
    for (const line of text.split("\n").filter(Boolean)) {
      let parsed = null
      try { parsed = JSON.parse(line) } catch { /* dropped below */ }
      const entry = parsed ? diagnosticsEntryOf(site.id, parsed) : null
      if (entry) view.entries.push(entry)
      else view.droppedLines++
    }
    view.entries = view.entries.slice(-MAX_DIAGNOSTICS_ENTRIES)
  }
  return sites
}

// Doctor/site projection: enums, booleans and the per-site monitor
// view only. Check detail text, URLs, executable paths, selectors
// and account labels never enter the bundle.
function siteStatusOf(doctorReport, summary) {
  const reported = Array.isArray(doctorReport?.sites)
    ? doctorReport.sites.filter((site) => plain(site) && SITE_IDS.has(site.id))
    : []
  const rows = reported.length ? reported
    : SITES.map((site) => ({ id: site.id }))
  return rows.map((site) => {
    const mapping = plain(site.mapping) ? site.mapping : {}
    const browser = plain(site.browser) ? site.browser : null
    return {
      id: site.id,
      optionsValid: boolOrNull(site.optionsValid),
      mappingReady: boolOrNull(site.mappingReady),
      existingBrowser: site.existingBrowser === true,
      authModes: Array.isArray(site.authModes)
        ? site.authModes.filter((mode) => AUTH_MODES.has(mode)) : [],
      guestEligible: boolOrNull(site.guestEligible),
      manualGoogleStatus: tokenOrNull(site.manualGoogleStatus),
      liveChatVerified: site.liveChatVerified === true,
      channel: ["chrome", "msedge", "chromium"].includes(site.channel)
        ? site.channel : null,
      executableFound: boolOrNull(site.executableFound),
      mapping: {
        chatReady: boolOrNull(mapping.chatReady),
        pickerReady: boolOrNull(mapping.pickerReady),
        missing: Array.isArray(mapping.missing)
          ? mapping.missing.filter((item) => typeof item === "string"
            && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(item)).slice(0, 32) : [],
        error: typeof mapping.error === "string" && CODE.test(mapping.error)
          ? mapping.error : null
      },
      browser: browser ? {
        browserClass: tokenOrNull(browser.browserClass),
        effectiveChannel: tokenOrNull(browser.effectiveChannel),
        configuredChannel: tokenOrNull(browser.configuredChannel),
        bundledChromium: browser.bundledChromium === true,
        channelOverridden: browser.channelOverridden === true
      } : null,
      bugMonitor: monitorViewOf(summary, site.id)
    }
  })
}

// Per-site monitor view with its detail tallies re-projected (the
// raw detail object is never copied into the bundle as-is).
function monitorViewOf(summary, siteId) {
  const view = siteBugMonitorSummary(summary, siteId)
  const detail = plain(view.detail) ? view.detail : null
  return { ...view, detail: detail ? {
    events: boundedInt(detail.events, 1_000_000) ?? 0,
    failures: boundedInt(detail.failures, 1_000_000) ?? 0,
    successes: boundedInt(detail.successes, 1_000_000) ?? 0,
    byOperation: tallyOf(detail.byOperation),
    byStage: tallyOf(detail.byStage),
    byErrorClass: tallyOf(detail.byErrorClass),
    byCause: tallyOf(detail.byCause)
  } : null }
}

/**
 * Collect the bundle object (no file written). Monitor export runs
 * first so the JSONL/summary on disk and the bundle agree exactly.
 */
export async function collectBugBundle({ root, doctor = runDoctor } = {}) {
  const exported = await exportBugMonitor(root ? { root } : {})
  const { events, droppedLines, oversized } = await readBugEvents(
    { ...(root ? { root } : {}), limit: 300 })
  let doctorReport = null, doctorError = null
  try { doctorReport = await doctor() }
  catch (error) {
    // A broken config is exactly when the bundle matters: name the
    // code only and still ship monitor + diagnostics + site status.
    const code = String(error?.message || "").split(":")[0]
    doctorError = CODE.test(code) ? code : "BROWSER_DOCTOR_FAILED"
  }
  const info = buildInfo()
  const projectedSummary = summaryOf(exported.summary)
  const environment = await bugEnvironmentOf({
    doctorReport, events, summary: exported.summary, root })
  return {
    schema: BUG_BUNDLE_SCHEMA,
    generatedAt: new Date().toISOString(),
    sendThisFile: BUG_BUNDLE_FILENAME,
    maxrouter: {
      version: info.version,
      commit: await sourceCommit(),
      runtime: info.runtime,
      runtimeVersion: info.runtimeVersion,
      platform: process.platform,
      arch: process.arch
    },
    monitor: {
      files: { ...BUG_MONITOR_FILENAMES },
      recordingEnabled: bugMonitorEnabled(),
      summary: projectedSummary,
      events,
      droppedLines,
      oversized
    },
    environment,
    report: formatBugReport(projectedSummary, environment),
    diagnostics: { sites: await diagnosticsOf(root) },
    siteStatus: siteStatusOf(doctorReport, exported.summary),
    doctor: {
      ok: doctorReport ? doctorReport.ok === true : false,
      error: doctorError,
      checks: Array.isArray(doctorReport?.checks)
        ? doctorReport.checks.filter((check) => plain(check)
          && typeof check.id === "string" && TALLY_KEY.test(check.id))
          .map((check) => ({ id: check.id, ok: check.ok === true,
            warning: check.warning === true }))
        : []
    },
    privacy: "Allowlist only: no prompt/reply content, cookies, tokens, "
      + "passwords, profile/conversation IDs, URLs, local paths or error "
      + "messages. Nothing was uploaded; send this one file by hand."
  }
}

// `--out` must never replace a canonical MaxRouter file: one flag
// typo naming the monitor timeline, the summary, a per-site
// diagnostics log, browser.json or the existing-browser token would
// otherwise destroy exactly the evidence/config the bundle exists
// to preserve, and any target inside the config directory risks the
// same for files added later. Refusal is precise and happens before
// the monitor export side effect; nothing is written or touched.
const CONFIG_FILE_LABELS = Object.freeze({
  "browser.json": "browser.json config file",
  "existing-browser.token": "existing-browser token file",
  "connections.json": "connections.json config file",
  "accounts.json": "accounts.json config file",
  "model-test-claims.json": "model-test-claims.json config file",
  "com.maxrouter.browser.json": "native-messaging host manifest",
  "maxrouter-native-host.bat": "native-messaging host launcher",
  "maxrouter-native-host.sh": "native-messaging host launcher",
  "maxrouter-existing-browser.reg": "native-messaging registry file"
})
const normalizePath = (path) => process.platform === "win32"
  ? resolve(path).toLowerCase() : resolve(path)
// Every spelling of one path that could name the same file: the
// resolved lexical form, the realpath form when it exists, and the
// realpath-parent form (a symlinked parent directory pointing into
// the config/monitor folder, target not yet created).
async function pathForms(path) {
  const forms = new Set([normalizePath(path)])
  try { forms.add(normalizePath(await realpath(path))) } catch { /* absent */ }
  try {
    forms.add(normalizePath(join(await realpath(dirname(path)),
      basename(path))))
  } catch { /* parent absent: lexical form already checked */ }
  return forms
}
async function refuseCanonicalBundleTarget(path, root, defaultDir) {
  const refused = (what) => new Error(
    `BROWSER_BUG_MONITOR_TARGET_REFUSED: --out ${what}; the bundle `
    + "was not written and that file was not touched. Choose a "
    + "different --out path outside the MaxRouter config directory, "
    + "then try again")
  const configDirs = new Set()
  for (const candidate of [
    () => configDir(), () => previousConfigDir(), () => legacyConfigDir(),
    () => basename(root) === "browser"
      ? join(dirname(root), "config") : join(root, "config"),
    () => join(dirname(defaultDir), "config")
  ]) {
    try {
      const dir = candidate()
      if (dir) configDirs.add(resolve(dir))
    } catch { /* an unusable env dir names no canonical file here */ }
  }
  const canonicalFiles = new Map()
  const addFile = (file, label) => {
    if (file && !canonicalFiles.has(normalizePath(file)))
      canonicalFiles.set(normalizePath(file), label)
  }
  for (const paths of [bugMonitorPaths({ root }),
    (() => { try { return bugMonitorPaths() } catch { return null } })()]) {
    if (!paths) continue
    addFile(paths.events, "bug-monitor timeline (maxrouter-bugs.jsonl)")
    addFile(paths.summary,
      "bug-monitor summary (maxrouter-bugs-summary.json)")
    const dir = dirname(paths.events)
    addFile(join(dir, ".maxrouter-bugs.lock"), "bug-monitor lock file")
    addFile(join(dir, ".maxrouter-diagnostics.lock"),
      "diagnostics lock file")
  }
  for (const site of SITES) {
    addFile(diagnosticsLogPath(site.id, { root }),
      `per-site diagnostics log (${site.id}.jsonl)`)
    try {
      addFile(diagnosticsLogPath(site.id),
        `per-site diagnostics log (${site.id}.jsonl)`)
    } catch { /* default root unusable; explicit root already added */ }
  }
  for (const dir of configDirs)
    for (const [name, label] of Object.entries(CONFIG_FILE_LABELS))
      addFile(join(dir, name), label)
  const targetForms = await pathForms(path)
  for (const [file, label] of canonicalFiles) {
    const fileForms = await pathForms(file)
    if ([...targetForms].some((form) => fileForms.has(form)))
      throw refused(`resolves to MaxRouter's canonical ${label}`)
  }
  for (const dir of configDirs) {
    const dirForms = await pathForms(dir)
    for (const form of targetForms) for (const dirForm of dirForms) {
      const rel = relative(dirForm, form)
      if (!rel || (rel !== ".." && !rel.startsWith(`..${sep}`)
        && !isAbsolute(rel)))
        throw refused("is inside MaxRouter's config directory")
    }
  }
}

/**
 * Collect and write the bundle atomically (0600). Default target is
 * the diagnostics folder beside the monitor files; `--out` may name
 * another regular file the owner chooses (parent must already
 * exist). A symlinked/hardlinked/directory target is refused and
 * never followed or overwritten, and so is any `--out` resolving to
 * a canonical monitor/config/token file or inside the config
 * directory.
 */
export async function writeBugBundle({ root, out = null, doctor } = {}) {
  // Migrate a legacy-only root BEFORE naming the target: collecting
  // first would move the diagnostics folder out from under a path
  // computed from the legacy root.
  if (!root) root = (await ensureProfileRootMigrated()).root
  const defaultDir = dirname(bugMonitorPaths({ root }).events)
  const path = out ? resolve(out) : join(defaultDir, BUG_BUNDLE_FILENAME)
  const dir = dirname(path)
  if (out) {
    const stat = await lstat(dir).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw unsafe()
    await refuseCanonicalBundleTarget(path, root, defaultDir)
  } else {
    await ensureBugMonitorDirectory(defaultDir)
  }
  let existing = null
  try { existing = await lstat(path) }
  catch (error) { if (error?.code !== "ENOENT") throw unsafe() }
  if (existing && (!existing.isFile() || existing.isSymbolicLink()
    || isHardlinked(existing)
    || localFileTrustIssues({ file: existing }).some(trustIssueRefuses)))
    throw unsafe()
  // Target validated first: a refused target must not trigger the
  // monitor export side effect on the way to failing.
  const bundle = await collectBugBundle({ root, doctor })
  const temporary = join(dir, `.${basename(path)}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try { await handle.writeFile(`${JSON.stringify(bundle, null, 2)}\n`) }
    finally { await handle.close() }
    // Rename replaces the directory entry itself, so a target
    // swapped for a symlink after the check is replaced, not followed.
    await renameAtomic(temporary, path, { renameImpl: rename })
  } catch (error) {
    try { await unlink(temporary) } catch { /* already gone */ }
    throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE")
      ? error : unsafe()
  }
  return { path, bundle }
}

/** Plain English next step naming exactly what to send. */
export function bugBundleGuidance(path) {
  return [
    `Send only this one file: ${path}`,
    "Do not send cookies, passwords, tokens or message text; "
      + "this file contains none of them. Nothing was uploaded automatically.",
  ].join("\n")
}
