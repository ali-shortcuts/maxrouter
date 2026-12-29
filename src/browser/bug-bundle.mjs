import { lstat, open, readFile, realpath, rename, unlink } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { randomUUID } from "node:crypto"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { SITES } from "./sites.mjs"
import { buildInfo } from "../core/version.mjs"
import { runDoctor } from "../doctor.mjs"
import {
  bugMonitorEnabled, bugMonitorPaths, bugStageOf,
  ensureBugMonitorDirectory, exportBugMonitor, readBugEvents,
  siteBugMonitorSummary
} from "./bug-monitor.mjs"
import {
  configDir, legacyConfigDir, previousConfigDir
} from "./config.mjs"
import {
  diagnosticsLogPath, sanitizedBugRecord, sanitizedStateCounts
} from "./diagnostics.mjs"
import { validFingerprint } from "./hardening.mjs"
import {
  ensureProfileRootMigrated, LEGACY_ROOT_DIR_NAME, profileRoots
} from "./profiles.mjs"
import { localFileTrustIssues, trustIssueRefuses, renameAtomic, isHardlinked } from "./local-text.mjs"
import { formatBugReport } from "./bug-report.mjs"
import { access } from "node:fs/promises"
import { parseBugBundleArgs } from "./bug-bundle-args.mjs"

export { parseBugBundleArgs }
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
// booleans, counts and screened fixed why/innerStage/nextStep
// guidance (no paths, no executablePath, no raw check detail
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
const TOKEN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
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
// H66-3: a planted/hand-edited diagnostics line (or doctor/summary
// object) could ride a secret-shaped value through the plain token/
// code shapes below -- the diagnostics writer screens its own lines,
// but the bundle re-reads raw files, so the projection must screen
// again. Mirrors the bug-monitor/diagnostics secret-prefix rules
// (case-sensitive: lowercase sk_live_/whsec_/npm_ and uppercase
// SK_LIVE shapes are secrets; an error code merely containing those
// letters is not) plus long-opaque/hex/digit-run/JWT/UUID shapes.
// Bare words are NOT screened: exact diagnosis values legitimately
// carry them (authState "password-form"/"session-expired",
// challengeKind "invisible-token", bridgeField "session"/"prompt"),
// and dropping those would gut the why/where evidence.
const SECRET_PREFIX = /(?:(?:sk|rk|pk|whsec|npm|pypi|dapi)[_-][A-Za-z0-9]|(?:SK|RK|WHSEC)_(?:LIVE|TEST)|\bghp_[A-Za-z0-9]|\bgithub_pat_|\bglpat-|\bAIza[0-9A-Za-z_-]{10,}|\bxai-[A-Za-z0-9]{8,}|\bhf_[A-Za-z0-9]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{12,}|\bxox[baprs]-|\beyJ[A-Za-z0-9_-]{8,}|\b[Bb]earer\s+\S)/
const secretShaped = (value) => {
  if (typeof value !== "string") return false
  if (SECRET_PREFIX.test(value)) return true
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    .test(value)) return true
  if (/\d{7,}/.test(value)) return true
  const core = value.replace(/-/g, "")
  if (core.length >= 24 && /^[0-9a-fA-F]+$/.test(core)) return true
  // Long opaque mixed run: a label/enum is hyphenated, UPPER_SNAKE
  // (codes keep their underscores) or short camelCase; a 20+ run
  // mixing letters and digits with mixed case or no separator is an
  // identifier/secret, not a diagnosis token.
  if (value.length >= 20 && /^[A-Za-z0-9_]+$/.test(value)
    && /[A-Za-z]/.test(value) && /[0-9]/.test(value)
    && (/[a-z]/.test(value) && /[A-Z]/.test(value)
      || !value.includes("_"))) return true
  return false
}
// Uppercase code fields additionally refuse secret-word segments
// (SK_LIVE_... is caught above; SECRET_/API_KEY_/ACCESS_TOKEN_
// segments name credential material, never a MaxRouter error code).
const CODE_SECRET_SEGMENT =
  /(?:^|_)(?:SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|PRIVATE|APIKEY|TOKEN|API_KEY|ACCESS_TOKEN|AUTH_TOKEN)(?:_|$)/
const tokenOrNull = (value) =>
  typeof value === "string" && TOKEN.test(value)
    && !secretShaped(value) ? value : null
const codeOrNull = (value) =>
  typeof value === "string" && CODE.test(value) && value.length <= 48
    && !/\d{4,}/.test(value)
    && value.split("_").every((segment) => segment.length <= 16
      && !(/\d/.test(segment) && /[A-Z]/.test(segment)
        && segment.length > 6))
    && !secretShaped(value) && !CODE_SECRET_SEGMENT.test(value)
    ? value : null
// H86-7: stages are the monitor's closed vocabulary, not a
// shape -- a planted summary/diagnostics stage carrying a name
// or address never reaches the shareable bundle.
const stageOrNull = (value) => bugStageOf(value)
// Doctor why/nextStep text (cycle 63, bundle dropped the exact
// diagnosis): a check's fixed guidance strings cross only when
// they still look like this project's own bounded guidance --
// single-line, no URL, email, UUID, absolute path or long
// token-shaped run. Raw check detail text never crosses.
const safeGuidanceText = (value) => {
  if (typeof value !== "string") return null
  const text = value.replace(/\s+/g, " ").trim()
  if (!text || text.length > 600) return null
  if (/https?:\/\/|www\./i.test(text)) return null
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(text)) return null
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    .test(text)) return null
  if (/(^|\s)(\/home\/|\/Users\/|\/tmp\/|\/var\/|[A-Za-z]:\\)/.test(text))
    return null
  if (/[A-Za-z0-9+/=_-]{32,}/.test(text)) return null
  if (SECRET_PREFIX.test(text)) return null
  if (/\b(?:api[-_ ]?key|access[-_ ]?token|auth[-_ ]?token|password|passwd|secret|credential|cookie|authorization)\s*[:=]\s*\S/i
    .test(text)) return null
  if (/[\u0000-\u001f\u007f]/.test(text)) return null
  // H81-9: a config site key carrying PII (phone digit run or a
  // relative path shape) must not ride doctor why/nextStep text
  // into the bundle; fixed guidance carries neither.
  if (/(?<![A-Za-z0-9])\+?\d(?:[ ().-]*\d){6,}(?![A-Za-z0-9])/
    .test(text)) return null
  if (/(^|\s)[A-Za-z]+\/[A-Za-z]+(\s|$)/.test(text)) return null
  return text
}
// C1 (cycle 86): real doctor checks are detail-only (config,
// bridge, browser channel, site checks carry no code/why/
// nextStep fields), so projecting only those fields dropped the
// exact why/where/next step from bundle and report. Derive them
// from the detail text under the same screening: code and inner
// stage are closed-vocabulary tokens extracted verbatim; why/
// next step cross only when the detail reads as this project's
// fixed guidance (a named code, a Next step, or run-doctor-again
// guidance) and survive redaction of URLs, emails, paths, phone
// runs and long opaque tokens. Arbitrary detail text (a planted
// secret/path) still never crosses.
const redactedGuidance = (value) => {
  if (typeof value !== "string") return null
  const text = value.replace(/\s+/g, " ").trim()
    .replace(/https?:\/\/\S+/gi, "[redacted]")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[redacted]")
    .replace(/(^|\s)(?:[A-Za-z]:\\|\\|\/|~\/)[^\s]*/g, "$1[redacted]")
    .replace(/(^|\s)[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g,
      "$1[redacted]")
    .replace(/(?<![A-Za-z0-9])\+?\d(?:[ ().-]*\d){6,}(?![A-Za-z0-9])/g,
      "[redacted]")
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, "[redacted]")
  const bounded = text.length > 600
    ? text.slice(0, 600).replace(/\s+\S*$/, "") : text
  return safeGuidanceText(bounded)
}
const doctorDetailOf = (check) => {
  const detail = typeof check.detail === "string" ? check.detail : ""
  if (!detail) return {}
  const code = [...detail.matchAll(/\b[A-Z][A-Z0-9_]{2,63}\b/g)]
    .map((match) => match[0]).find((candidate) =>
      candidate.includes("_") && codeOrNull(candidate)) ?? null
  const stageMatch = /inner ?[Ss]tage[:= ]+([a-z][a-z0-9-]{0,63})/
    .exec(detail)
  const innerStage = stageMatch ? stageOrNull(stageMatch[1]) : null
  const guidanceShaped = Boolean(code)
    || /next step:/i.test(detail) || /run doctor again/i.test(detail)
  if (!guidanceShaped) return { code, innerStage }
  const nextMatch = /next step:\s*(.+)$/i.exec(detail)
  const doctorAgain = detail.split(/(?<=[.;])\s+/)
    .find((sentence) => /run doctor again/i.test(sentence))
  return { code, innerStage,
    why: redactedGuidance(detail),
    nextStep: redactedGuidance(nextMatch?.[1])
      ?? redactedGuidance(doctorAgain) }
}
const doctorCheckOf = (check) => {
  const migration = plain(check.migrationDetail)
    ? check.migrationDetail : null
  const derived = doctorDetailOf(check)
  const innerStage = stageOrNull(check.innerStage)
    ?? stageOrNull(migration?.innerStage) ?? derived.innerStage
  const why = safeGuidanceText(check.why)
    ?? safeGuidanceText(migration?.why) ?? derived.why
  const nextStep = safeGuidanceText(check.nextStep)
    ?? safeGuidanceText(migration?.nextStep) ?? derived.nextStep
  const migrationWhy = safeGuidanceText(migration?.why)
  const migrationNext = safeGuidanceText(migration?.nextStep)
  const migrationDetail = migration ? {
    ...(codeOrNull(migration.code) ? { code: migration.code } : {}),
    ...(innerStage ? { innerStage } : {}),
    ...(typeof migration.file === "string"
        && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(migration.file)
        && !secretShaped(migration.file)
      ? { file: migration.file } : {}),
    ...(migrationWhy ? { why: migrationWhy } : {}),
    ...(migrationNext ? { nextStep: migrationNext } : {})
  } : null
  return { id: check.id, ok: check.ok === true,
    warning: check.warning === true,
    ...(codeOrNull(check.code) ? { code: check.code }
      : derived.code ? { code: derived.code } : {}),
    ...(innerStage ? { innerStage } : {}),
    ...(why ? { why } : {}),
    ...(nextStep ? { nextStep } : {}),
    ...(migrationDetail && Object.keys(migrationDetail).length
      ? { migrationDetail } : {}) }
}
const unsafe = () => new Error(
  "BROWSER_BUG_MONITOR_UNSAFE: bug bundle target is a symlink, hardlink, "
  + "directory, or not owned by this user; it was not written. "
  + "Choose a regular file path you own with --out, then try again")

// N9/U11/M34-11: bounded nofollow read. A size check followed by
// an unbounded readFile is a TOCTOU hole (the file can grow between
// stat and read); read at most maxBytes+1 and refuse beyond it.
async function readBoundedText(path, maxBytes) {
  const handle = await open(path, fsConstants.O_RDONLY
    | (fsConstants.O_NOFOLLOW || 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) return null
    const buffer = Buffer.alloc(maxBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return offset > maxBytes ? null : buffer.toString("utf8", 0, offset)
  } finally { await handle.close().catch(() => {}) }
}

/** Parse `bugs bundle [--json] [--out <path>]`; null = usage error. */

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
      const pointer = (await readBoundedText(gitDir, 1024)) ?? ""
      const match = /^gitdir:\s*(.+)\s*$/m.exec(pointer)
      if (!match) return null
      gitDir = resolve(packageRoot, match[1].trim())
    } else if (!gitStat.isDirectory()) return null
    const head = ((await readBoundedText(join(gitDir, "HEAD"), 1024))
      ?? "").trim()
    if (hex(head)) return head
    const ref = /^ref:\s*(refs\/[A-Za-z0-9._/-]+)$/.exec(head)?.[1]
    if (!ref || ref.includes("..")) return null
    // A linked worktree keeps shared refs in the common dir.
    let commonDir = gitDir
    try {
      const common = ((await readBoundedText(
        join(gitDir, "commondir"), 1024)) ?? "").trim()
      if (common) commonDir = resolve(gitDir, common)
    } catch { /* main worktree: refs live in gitDir */ }
    for (const base of [gitDir, commonDir]) {
      try {
        const value = ((await readBoundedText(join(base, ref), 256))
          ?? "").trim()
        if (hex(value)) return value
      } catch { /* fall through to packed-refs */ }
    }
    const packedPath = join(commonDir, "packed-refs")
    const packed = await readBoundedText(packedPath, 1_000_000)
    if (packed === null) return null
    for (const line of packed.split("\n")) {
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
    if (TALLY_KEY.test(key) && bounded !== null
      && !secretShaped(key)
      && !(CODE.test(key) && CODE_SECRET_SEGMENT.test(key)))
      tally[key] = bounded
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
        stage: stageOrNull(entry.stage),
        outcome: tokenOrNull(entry.outcome),
        errorCode: codeOrNull(entry.errorCode),
        errorClass: tokenOrNull(entry.errorClass),
        diagnosis: tokenOrNull(entry.diagnosis),
        httpStatus: boundedInt(entry.httpStatus, 599),
        retrySafety: tokenOrNull(entry.retrySafety),
        dispatched: boolOrNull(entry.dispatched),
        cause: tokenOrNull(entry.cause),
        nextAction: tokenOrNull(entry.nextAction),
        innerStage: tokenOrNull(entry.innerStage),
        authState: tokenOrNull(entry.authState),
        quotaGate: tokenOrNull(entry.quotaGate),
        bridgeCommand: tokenOrNull(entry.bridgeCommand),
        bridgeField: tokenOrNull(entry.bridgeField),
        gate: tokenOrNull(entry.gate),
        gateSignal: tokenOrNull(entry.gateSignal),
        challengeKind: tokenOrNull(entry.challengeKind),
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
      cancelled: boundedInt(totals.cancelled, 1_000_000)
        ?? boundedInt(source.byOutcome?.cancelled, 1_000_000) ?? 0,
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
    byInnerStage: tallyOf(source.byInnerStage),
    byNextAction: tallyOf(source.byNextAction),
    seqRange: {
      first: boundedInt(seqRange.first, 1_000_000_000),
      last: boundedInt(seqRange.last, 1_000_000_000)
    },
    integrity: {
      droppedLines: boundedInt(integrity.droppedLines, 1_000_000) ?? 0,
      deepNestedLines: boundedInt(integrity.deepNestedLines, 1_000_000) ?? 0,
      oversized: integrity.oversized === true,
      evictedBeforeWindow: boundedInt(integrity.evictedBeforeWindow, 1_000_000_000) ?? 0,
      startedWithoutTerminal: boundedInt(integrity.startedWithoutTerminal, 1_000_000) ?? 0,
      duplicateGlobalSeq: boundedInt(integrity.duplicateGlobalSeq, 1_000_000) ?? 0,
      missingGlobalSeq: boundedInt(integrity.missingGlobalSeq, 1_000_000) ?? 0,
      outOfOrderGlobalSeq: boundedInt(integrity.outOfOrderGlobalSeq, 1_000_000) ?? 0,
      quarantinedLines: boundedInt(integrity.quarantinedLines, 1_000_000) ?? 0,
      quarantinedOversized: integrity.quarantinedOversized === true,
      quarantinedFile: typeof integrity.quarantinedFile === "string"
        && /^maxrouter-bugs\.quarantine-[A-Za-z0-9-]+\.jsonl$/
          .test(integrity.quarantinedFile)
        ? integrity.quarantinedFile : null
    },
    latestBySite,
    verdicts: verdictsOf(source.verdicts),
    unknownSite: verdictsOf({ unknown: source.unknownSite }).unknown
      ?? null,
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
  "blocked-timeout", "cancelled", "blocked-identity",
  "blocked-conversation", "blocked-hang", "blocked-other",
  "unknown-no-evidence"])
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
    if ((!SITE_IDS.has(site) && site !== "unknown") || !plain(entry))
      continue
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
        stage: stageOrNull(failure.stage),
        outcome: tokenOrNull(failure.outcome),
        errorCode: codeOrNull(failure.errorCode),
        errorClass: tokenOrNull(failure.errorClass),
        cause: tokenOrNull(failure.cause),
        rootCause: tokenOrNull(failure.rootCause),
        innerStage: tokenOrNull(failure.innerStage),
        validationField: tokenOrNull(failure.validationField),
        identityField: tokenOrNull(failure.identityField),
        authState: tokenOrNull(failure.authState),
        quotaGate: tokenOrNull(failure.quotaGate),
        gate: tokenOrNull(failure.gate),
        gateSignal: tokenOrNull(failure.gateSignal),
        challengeKind: tokenOrNull(failure.challengeKind),
        httpStatus: boundedInt(failure.httpStatus, 599),
        bridgeCommand: tokenOrNull(failure.bridgeCommand),
        missingControls: (Array.isArray(failure.missingControls)
          ? failure.missingControls : [])
          .filter((entry) => typeof entry === "string"
            && /^[A-Za-z][A-Za-z0-9 ]{0,31}$/.test(entry)
            && !secretShaped(entry)).slice(0, 14),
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
      // H39-2: the exact open/hung operation rides the bundle
      // verdict, allowlisted field by field like lastFailure.
      openOperation: plain(entry.openOperation) ? {
        operation: tokenOrNull(entry.openOperation.operation),
        stage: stageOrNull(entry.openOperation.stage),
        timestamp: isoOrNull(entry.openOperation.timestamp),
        startedWithoutTerminal: boundedInt(
          entry.openOperation.startedWithoutTerminal, 1_000_000) ?? 0
      } : null,
      startedWithoutTerminal:
        boundedInt(entry.startedWithoutTerminal, 1_000_000) ?? 0,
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
  // N8/U9: versions pair only from the SAME event, and a newer
  // explicit "unknown" stops the scan (an older known version is
  // stale evidence, never current). Cross-event pairing invented
  // a skew no single observation ever proved.
  const latestVersion = (key) => {
    for (let index = events.length - 1; index >= 0; index--) {
      const value = events[index]?.detail?.[key]
      if (/^\d+\.\d+$/.test(value || ""))
        return { value, index }
      if (value === "unknown") return { value: null, index }
    }
    return { value: null, index: -1 }
  }
  const extension = latestVersion("extensionVersion")
  const host = latestVersion("hostVersion")
  const extensionVersion = extension.value
  const hostVersion = host.value
  const paired = extension.index >= 0
    && extension.index === host.index
  const compare = (a, b) => {
    const [aMajor, aMinor] = a.split(".").map(Number)
    const [bMajor, bMinor] = b.split(".").map(Number)
    return aMajor - bMajor || aMinor - bMinor
  }
  const versionSkew = !paired || !extensionVersion || !hostVersion
    ? "unknown"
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
      deepNestedLines: boundedInt(integrity.deepNestedLines, 1_000_000) ?? 0,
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
const COMPOSER_TAGS = new Set(["textarea", "input", "div", "span",
  "p", "section", "article", "main", "form", "button", "a",
  "select", "label", "rich-textarea", "contenteditable"])
const BUTTON_ROLES = new Set(["button", "textbox", "searchbox",
  "combobox", "listbox", "option", "menu", "menubar", "menuitem",
  "menuitemcheckbox", "menuitemradio", "tab", "tablist", "switch",
  "checkbox", "radio", "link", "slider", "spinbutton", "toolbar",
  "group", "presentation", "none", "img", "heading", "dialog",
  "alertdialog", "treeitem", "gridcell", "columnheader"])
const BUTTON_TYPES = new Set(["button", "submit", "reset", "text",
  "search", "checkbox", "radio", "file", "hidden", "image",
  "password", "email", "number", "tel", "url"])
const BUTTON_POSITIONS = new Set(["left", "right", "center",
  "above", "below", "unknown"])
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
  // Structural fields have a tiny legitimate vocabulary (ui.mjs
  // sniffer: composer tagName, ARIA role, input/button type,
  // position bucket). Allowlist them outright (H66-3): any other
  // value -- secret-shaped or not -- is not structural evidence.
  const composer = plain(entry.composer) ? {
    tag: COMPOSER_TAGS.has(entry.composer.tag)
      ? entry.composer.tag : null,
    placeholderPresent: entry.composer.placeholderPresent === true,
    editable: entry.composer.editable === true
  } : null
  const buttons = Array.isArray(entry.buttons)
    ? entry.buttons.slice(0, 16).map((button) => {
      const row = plain(button) ? button : {}
      return {
        role: BUTTON_ROLES.has(row.role) ? row.role : null,
        type: BUTTON_TYPES.has(row.type) ? row.type : null,
        disabled: row.disabled === true,
        w: boundedInt(row.w), h: boundedInt(row.h),
        pos: BUTTON_POSITIONS.has(row.pos) ? row.pos : null
      }
    }) : []
  return {
    at, site: siteId,
    stage: stageOrNull(entry.stage),
    code: codeOrNull(entry.code),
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
      status: "absent", entries: [], droppedLines: 0,
      totalEntries: 0, truncatedEntries: 0 }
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
        // Bounded read (N9/U11): growth after the stat cannot
        // turn this into an unbounded read.
        const buffer = Buffer.alloc(MAX_DIAGNOSTICS_BYTES + 1)
        let offset = 0
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(
            buffer, offset, buffer.length - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        if (offset > MAX_DIAGNOSTICS_BYTES) {
          view.status = "oversized"
          continue
        }
        text = buffer.toString("utf8", 0, offset)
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
    // H39-11: truncation is named, never silent.
    view.totalEntries = view.entries.length
    view.truncatedEntries = Math.max(0,
      view.entries.length - MAX_DIAGNOSTICS_ENTRIES)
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
      existingBrowser: boolOrNull(site.existingBrowser),
      authModes: Array.isArray(site.authModes)
        ? site.authModes.filter((mode) => AUTH_MODES.has(mode)) : [],
      guestEligible: boolOrNull(site.guestEligible),
      manualGoogleStatus: tokenOrNull(site.manualGoogleStatus),
      liveChatVerified: boolOrNull(site.liveChatVerified),
      channel: ["chrome", "msedge", "chromium"].includes(site.channel)
        ? site.channel : null,
      executableFound: boolOrNull(site.executableFound),
      mapping: {
        chatReady: boolOrNull(mapping.chatReady),
        pickerReady: boolOrNull(mapping.pickerReady),
        missing: Array.isArray(mapping.missing)
          ? mapping.missing.filter((item) => typeof item === "string"
            && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(item)
            && !secretShaped(item)).slice(0, 32) : [],
        error: codeOrNull(mapping.error)
      },
      browser: browser ? {
        browserClass: tokenOrNull(browser.browserClass),
        effectiveChannel: tokenOrNull(browser.effectiveChannel),
        configuredChannel: tokenOrNull(browser.configuredChannel),
        bundledChromium: boolOrNull(browser.bundledChromium),
        channelOverridden: boolOrNull(browser.channelOverridden)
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

// H66-9: one consistent snapshot, never a torn one. Doctor runs
// FIRST (its own probes/records then belong to the snapshot instead
// of landing between the monitor read and the diagnostics read,
// where the bundle showed a diagnostics failure the monitor summary
// denied). The monitor export+events and the per-site diagnostics
// are then read as a sandwich -- monitor, diagnostics, monitor,
// diagnostics -- and the bundle ships only when both passes agree
// exactly, so a concurrent append (host, native host, CLI) either
// lands wholly before the snapshot, wholly after it, or is caught
// by the verify pass and retried. A snapshot that never stabilizes
// fails with the exact stage instead of shipping torn evidence.
const SNAPSHOT_ATTEMPTS = 3
async function consistentSnapshot(root) {
  const readPass = async () => {
    const exported = await exportBugMonitor(root ? { root } : {})
    const read = await readBugEvents(
      { ...(root ? { root } : {}), limit: 300 })
    const diagnostics = await diagnosticsOf(root)
    return { exported, read, diagnostics }
  }
  // generatedAt is the export clock, not evidence; everything else
  // in the summary is derived from the events/integrity read.
  const fingerprint = (pass) => JSON.stringify({
    summary: { ...pass.exported.summary, generatedAt: null },
    read: pass.read, diagnostics: pass.diagnostics })
  for (let attempt = 1; attempt <= SNAPSHOT_ATTEMPTS; attempt++) {
    const first = await readPass()
    const verify = await readPass()
    if (fingerprint(first) === fingerprint(verify)) return verify
  }
  throw new Error(
    "BROWSER_BUG_BUNDLE_SNAPSHOT_UNSTABLE: bug-monitor or "
    + "diagnostics evidence kept changing while the bundle was "
    + "collected (innerStage=bundle-snapshot-verify, attempts="
    + `${SNAPSHOT_ATTEMPTS}); no bundle was written, because a torn `
    + "snapshot would show evidence the summary denies. Next step: "
    + "wait for the running MaxRouter operation to finish, then run "
    + "the bundle command again")
}

/**
 * Collect the bundle object (no file written). Doctor runs first,
 * then one verified-consistent monitor+diagnostics snapshot (see
 * consistentSnapshot), so the JSONL/summary on disk, the events,
 * the verdicts and the diagnostics in the bundle agree exactly.
 */
export async function collectBugBundle({ root, doctor = runDoctor } = {}) {
  let doctorReport = null, doctorError = null
  try { doctorReport = await doctor() }
  catch (error) {
    // A broken config is exactly when the bundle matters: name the
    // code only and still ship monitor + diagnostics + site status.
    const code = String(error?.message || "").split(":")[0]
    doctorError = codeOrNull(code) ?? "BROWSER_DOCTOR_FAILED"
  }
  const { exported, read, diagnostics } = await consistentSnapshot(root)
  const { events, droppedLines, oversized } = read
  const info = buildInfo()
  const projectedSummary = summaryOf(exported.summary)
  const environment = await bugEnvironmentOf({
    doctorReport, events, summary: exported.summary, root })
  const doctorChecks = Array.isArray(doctorReport?.checks)
    ? doctorReport.checks.filter((check) => plain(check)
      && typeof check.id === "string" && TALLY_KEY.test(check.id)
      && !secretShaped(check.id))
      .map(doctorCheckOf)
    : []
  const bridge = plain(doctorReport?.existingBrowserBridge)
    ? doctorReport.existingBrowserBridge : null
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
    report: formatBugReport(projectedSummary, environment,
      { checks: doctorChecks }),
    diagnostics: { sites: diagnostics },
    siteStatus: siteStatusOf(doctorReport, exported.summary),
    doctor: {
      // H43-10: no doctor report is unknown, never a fabricated
      // ok:false verdict (the error code beside it names why).
      ok: doctorReport ? doctorReport.ok === true : null,
      error: doctorError,
      checks: doctorChecks,
      // C1: bridge reachability is part of the exact diagnosis
      // (reachable/code/innerStage/sites), projected closed-form.
      existingBrowserBridge: bridge ? {
        reachable: typeof bridge.reachable === "boolean"
          ? bridge.reachable : null,
        code: codeOrNull(bridge.code),
        innerStage: stageOrNull(bridge.innerStage),
        siteIds: Array.isArray(bridge.siteIds)
          ? bridge.siteIds.filter((id) => SITE_IDS.has(id)) : []
      } : null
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
// same for files added later. The same holds for the profile and
// checkpoint trees (cycle 24 H23-1): a target inside a site profile
// directory or the checkpoints directory — or anywhere inside the
// browser profile root / one-root MaxRouter folder in the real
// layout — would overwrite live session or resume state, and an
// existing file that is not a previous bundle is never overwritten
// wherever it sits. Only a fresh path, or a previous bundle file,
// may be written. Refusal is precise (code + innerStage + next
// step) and happens before the monitor export side effect; nothing
// is written or touched.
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
const insideDir = (dirForm, form) => {
  const rel = relative(dirForm, form)
  return !rel || (rel !== ".." && !rel.startsWith(`..${sep}`)
    && !isAbsolute(rel))
}
async function refuseCanonicalBundleTarget(path, root, defaultDir) {
  const refused = (what) => new Error(
    `BROWSER_BUG_MONITOR_TARGET_REFUSED: --out ${what} `
    + "(innerStage=bundle-out-target-check); the bundle "
    + "was not written and that file was not touched. Next step: "
    + "choose a fresh --out path outside the MaxRouter root, "
    + "profile, checkpoint and config directories (or a previous "
    + "bundle file), then try again")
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
  // Protected directory trees (H23-1): config, every candidate
  // root's checkpoint and per-site profile directories, and — in
  // the real layout — the whole browser profile root and one-root
  // MaxRouter folder. The bug-monitor folder itself stays writable
  // for a fresh/previous-bundle target (it is the default home);
  // its canonical files are refused above and any existing
  // non-bundle file is refused by the existing-file check.
  const protectedDirs = []
  const addDir = (dir, label, exceptDir = null) => {
    if (dir) protectedDirs.push({ dir: resolve(dir), label, exceptDir })
  }
  for (const dir of configDirs)
    addDir(dir, "MaxRouter's config directory")
  const rootCandidates = new Set([resolve(root)])
  try {
    const roots = profileRoots()
    for (const candidate of [roots.pinned, roots.current, roots.legacy])
      if (candidate) rootCandidates.add(resolve(candidate))
  } catch { /* unusable env root: explicit root already protected */ }
  for (const candidate of rootCandidates) {
    addDir(join(candidate, "checkpoints"),
      "MaxRouter's checkpoint directory")
    for (const site of SITES)
      addDir(join(candidate, site.id),
        `MaxRouter's browser profile directory (${site.id})`)
    if (basename(candidate) === "browser") {
      addDir(candidate, "MaxRouter's browser profile root")
      const parent = dirname(candidate)
      if (["maxrouter", LEGACY_ROOT_DIR_NAME]
        .includes(basename(parent)))
        addDir(parent, "the MaxRouter root directory", defaultDir)
    }
    if (["maxrouter", LEGACY_ROOT_DIR_NAME]
      .includes(basename(candidate)))
      addDir(candidate, "the MaxRouter root directory", defaultDir)
  }
  const exceptForms = await pathForms(defaultDir)
  for (const { dir, label, exceptDir } of protectedDirs) {
    const dirForms = await pathForms(dir)
    for (const form of targetForms) for (const dirForm of dirForms) {
      if (!insideDir(dirForm, form)) continue
      if (exceptDir && [...exceptForms]
        .some((exceptForm) => insideDir(exceptForm, form))) continue
      throw refused(`is inside ${label}`)
    }
  }
}

// An existing `--out` file may be replaced only when it is empty
// or a genuine previous bundle; anything else — a checkpoint, a
// profile file, a document the owner named by typo, or a file
// merely quoting the schema string in its first bytes — is
// refused untouched (H23-1, cycle 35 M34-3). Genuine means the
// whole file (bounded read, nofollow) parses as JSON carrying
// this schema plus every required top-level shape collectBugBundle
// writes; a schema substring alone proves nothing. An unreadable,
// oversized or shape-mismatched file is not a bundle this build
// wrote, so it is refused, not guessed. A symlinked target is
// already refused by the caller's lstat check before this runs
// (and again at the rename boundary), and O_NOFOLLOW here keeps
// this read from ever following one swapped in between.
const MAX_PREVIOUS_BUNDLE_BYTES = 16 * 1024 * 1024
function isGenuineBugBundle(value) {
  return plain(value)
    && value.schema === BUG_BUNDLE_SCHEMA
    && typeof value.generatedAt === "string"
    && !Number.isNaN(Date.parse(value.generatedAt))
    && value.sendThisFile === BUG_BUNDLE_FILENAME
    && plain(value.maxrouter)
    && /^\d+\.\d+$/.test(value.maxrouter.version || "")
    && plain(value.monitor)
    && plain(value.monitor.files)
    && value.monitor.files.events === BUG_MONITOR_FILENAMES.events
    && value.monitor.files.summary === BUG_MONITOR_FILENAMES.summary
    && value.monitor.files.bundle === BUG_MONITOR_FILENAMES.bundle
    && plain(value.monitor.summary)
    && Array.isArray(value.monitor.events)
    && plain(value.environment)
    && typeof value.report === "string"
    && plain(value.diagnostics)
    && plain(value.diagnostics.sites)
    && Array.isArray(value.siteStatus)
    && plain(value.doctor)
    && Array.isArray(value.doctor.checks)
    && typeof value.privacy === "string"
}
async function refuseExistingNonBundleTarget(path, via = "--out") {
  let handle
  try {
    handle = await open(path, fsConstants.O_RDONLY
      | (fsConstants.O_NOFOLLOW || 0))
    const stat = await handle.stat()
    if (stat.isFile() && stat.size === 0) return
    if (stat.isFile() && stat.size <= MAX_PREVIOUS_BUNDLE_BYTES) {
      const buffer = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset === buffer.length
        && isGenuineBugBundle(JSON.parse(buffer.toString("utf8"))))
        return
    }
  } catch { /* unreadable/unparseable existing file: refused below */ }
  finally { await handle?.close().catch(() => {}) }
  throw new Error(
    `BROWSER_BUG_MONITOR_TARGET_REFUSED: ${via} names an existing `
    + "file that is not a genuine previous bug bundle (full "
    + "bundle shape proof failed at "
    + "innerStage=bundle-out-existing-file-check); the bundle was "
    + "not written and that file was not touched. Next step: "
    + (via === "--out"
      ? "choose a fresh --out path, an empty file, or a previous "
        + "bundle file, then try again"
      : "move that file aside (or choose a fresh --out path), "
        + "then try again"))
}

/**
 * Collect and write the bundle atomically (0600). Default target is
 * the diagnostics folder beside the monitor files; `--out` may name
 * another regular file the owner chooses (parent must already
 * exist). A symlinked/hardlinked/directory target is refused and
 * never followed or overwritten, and so is any `--out` resolving to
 * a canonical monitor/config/token file, inside the MaxRouter
 * root/profile/checkpoint/config directories, or naming an existing
 * file that is not a previous bundle. The default target gets the
 * same existing-file proof (H70-1): a non-bundle file sitting at
 * maxrouter-bug-bundle.json is refused untouched, never silently
 * overwritten. The parent directory's identity and (for `--out`)
 * the canonical/protected proof are re-proven after collection and
 * again at the rename boundary (H70-2), so a parent swapped for a
 * symlink into the config directory while the bundle was collected
 * cannot turn the bundle into the live browser.json.
 */
export async function writeBugBundle({ root, out = null, doctor } = {}) {
  // Migrate a legacy-only root BEFORE naming the target: collecting
  // first would move the diagnostics folder out from under a path
  // computed from the legacy root.
  if (!root) root = (await ensureProfileRootMigrated()).root
  const defaultDir = dirname(bugMonitorPaths({ root }).events)
  const path = out ? resolve(out) : join(defaultDir, BUG_BUNDLE_FILENAME)
  const dir = dirname(path)
  const via = out ? "--out"
    : `the default bundle target (${BUG_BUNDLE_FILENAME} in the `
      + "bug-monitor folder)"
  let dirIdentity = null
  if (out) {
    // Canonical/protected refusal first: a symlinked parent into a
    // checkpoint/profile tree names that exact tree, not a generic
    // unsafe-target refusal.
    await refuseCanonicalBundleTarget(path, root, defaultDir)
    const stat = await lstat(dir).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw unsafe()
    dirIdentity = { dev: stat.dev, ino: stat.ino }
  } else {
    await ensureBugMonitorDirectory(defaultDir)
    const stat = await lstat(dir).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw unsafe()
    dirIdentity = { dev: stat.dev, ino: stat.ino }
  }
  const proveExistingTarget = async () => {
    let existing = null
    try { existing = await lstat(path) }
    catch (error) { if (error?.code !== "ENOENT") throw unsafe() }
    if (existing && (!existing.isFile() || existing.isSymbolicLink()
      || isHardlinked(existing)
      || localFileTrustIssues({ file: existing }).some(trustIssueRefuses)))
      throw unsafe()
    if (existing) await refuseExistingNonBundleTarget(path, via)
  }
  await proveExistingTarget()
  // Target validated first: a refused target must not trigger the
  // monitor export side effect on the way to failing.
  const bundle = await collectBugBundle({ root, doctor })
  // H70-2: collection (doctor probes, monitor export) is a long
  // window in which the target's parent directory can be swapped
  // for a symlink -- into the config directory, where the bundle
  // would land as the live browser.json, or anywhere else. Re-prove
  // before the temp file is created (so no temp is written through
  // a swapped parent either) and again at the rename boundary: the
  // canonical/protected check names the exact protected file when
  // the swap aims there, and the parent dev/ino identity refuses
  // every other swap. A file that appeared or was swapped in during
  // collection gets the same existing-file refusal (H70-1 for the
  // default target too), never a silent replace.
  const reproveTarget = async () => {
    if (out) await refuseCanonicalBundleTarget(path, root, defaultDir)
    const stat = await lstat(dir).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()
      || stat.dev !== dirIdentity.dev || stat.ino !== dirIdentity.ino)
      throw new Error(
        "BROWSER_BUG_MONITOR_TARGET_REFUSED: the bundle target's "
        + "parent directory changed identity while the bundle was "
        + "collected (innerStage=bundle-parent-recheck); the bundle "
        + "was not written and no file in the swapped-in directory "
        + "was touched. Next step: make sure the target folder is "
        + "the real folder you chose, then try again")
    await proveExistingTarget()
  }
  await reproveTarget()
  const temporary = join(dir, `.${basename(path)}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try { await handle.writeFile(`${JSON.stringify(bundle, null, 2)}\n`) }
    finally { await handle.close() }
    await reproveTarget()
    // Rename replaces the directory entry itself, so a target
    // swapped for a symlink after the check is replaced, not followed.
    await renameAtomic(temporary, path, { renameImpl: rename })
  } catch (error) {
    try { await unlink(temporary) } catch { /* already gone */ }
    throw error?.message?.startsWith("BROWSER_BUG_MONITOR_UNSAFE")
      || error?.message?.startsWith("BROWSER_BUG_MONITOR_TARGET_REFUSED")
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
