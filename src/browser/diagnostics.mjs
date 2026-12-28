import { link, lstat, mkdir, open, readFile, rename, unlink, utimes } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"
import { ensureProfileRootMigrated, bugDirectoryForRoot, activeBugDirectory } from "./profiles.mjs"
import { validFingerprint } from "./hardening.mjs"
import { localFileTrustIssues, trustIssueRefuses, renameAtomic, isHardlinked } from "./local-text.mjs"
import { NETWORK_FAILURE_CODES } from "./network-errors.mjs"

const NETWORK_CODES = new Set(NETWORK_FAILURE_CODES)

// Local diagnostics log for the structural error sniffer (ui.mjs
// captureStructuralSnapshot). One JSON line per layout/send/dispatch
// failure, bounded rotation, so the owner can send ONE file instead
// of screenshots and the next fix reads evidence, not guesses.
//
// Location: the ONE bug folder ~/.local/share/maxrouter/bug-monitor/
// <site>.jsonl, beside maxrouter-bugs.jsonl/summary/bundle (owner
// design 2026-12-23; old browser/diagnostics and legacy diagnostics
// folders migrate there once and are deleted, profiles.mjs).
//
// Privacy bounds: entries carry only the sanitized structural
// snapshot (control roles/labels/types/testids, sizes, position
// buckets, counts, viewport, stage, error code, timestamp, site id).
// Never page text, prompt text, composer value, URLs, chat IDs,
// profile IDs, cookies or tokens. See docs/DIAGNOSTICS.md.
//
// Trust bounds (lane 7): the log is a file the owner is told to send
// for support, inside the profile root that holds live sessions, so
// it gets the same discipline as profiles/config. The root and
// diagnostics directories and the log file itself must not be
// symlinks (a planted link must never redirect the write onto an
// unrelated file); on POSIX they must be owned by this user and not
// world-writable, and the directories are tightened to 0700 and the
// file written 0600 via an atomic rename. Every field is
// deep-sanitized here, not trusted from the caller, retained lines
// are kept only when they are already in exact sanitized form (a
// planted or legacy line is dropped, never carried forward), and
// the existing log is read only under a byte bound.
export const DIAGNOSTICS_MAX_ENTRIES = 50
const MAX_LOG_BYTES = 256_000
const TOKEN = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u
const STAGE = /^[a-z][a-z0-9-]{0,63}$/
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/
const COUNT_KEYS = ["composer", "send", "newChat", "modelTrigger",
  "assistant", "turn", "busy", "done", "error", "responseHeading", "messageActions"]
// Runtime state counts (queue/lane/gate/pool sizes) are the evidence
// that names an exhaustion wedge — a probe queued behind a challenge
// gate or a full lane never reaches a page, so it has no structural
// snapshot. Numeric counts only, fixed keys; anything else dropped.
const STATE_KEYS = ["laneActive", "laneWaiters", "gatePages", "entries", "warmPages",
  "uncertain", "guardSaturated", "pages", "queueDepth"]
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const token = (value) => {
  if (typeof value !== "string") return null
  const trimmed = value.trim().replace(/\s+/g, " ")
  return TOKEN.test(trimmed) && !SECRETISH_LABEL.test(trimmed)
    ? trimmed : null
}
// Page-derived labels (button aria-labels, model names, composer
// names, test ids) get the bug monitor's stricter label rules: a
// secret-shaped word, a phone/card digit run or a long opaque
// mixed alphanumeric run is never a control label, even when it
// fits the token shape.
// Split in two: the word pattern is case-insensitive, the secret
// prefix pattern is case-SENSITIVE (lowercase sk_live_/whsec_/npm_
// and uppercase SK_LIVE shapes are secrets; an uppercase error code
// that merely contains those letters, e.g. a *_CONNECT_FAILED code,
// is not). Inline flag modifier groups are ES2025 syntax that
// Node 20/22 reject at load, so the distinction lives in two regexes.
const SECRETISH_LABEL_WORDS = /(?:bearer|cookie|token|password|passwd|secret|api[-_ ]?key|authorization|credential|session|prompt|reply|https?:|www\.|@|\bsk-[A-Za-z0-9])/i
const SECRETISH_LABEL_PREFIX = /\b(?:(?:sk|rk|pk|whsec|npm|pypi|dapi)[_-][A-Za-z0-9]|(?:SK|RK|WHSEC)_(?:LIVE|TEST))/
const SECRETISH_LABEL = { test: (value) => SECRETISH_LABEL_WORDS.test(value) || SECRETISH_LABEL_PREFIX.test(value) }
const labelToken = (value) => {
  const trimmed = token(value)
  if (!trimmed || SECRETISH_LABEL.test(trimmed)) return null
  // H70-6/H74-9: phone/card/one-time-code digit runs in every
  // separator and digit script the token shape admits (underscore
  // and non-ASCII decimal digits bypassed the old ASCII \d rule,
  // and a 6-digit code passed under the old 7-digit floor). Any
  // separator-joined sequence totalling 6+ decimal digits is never
  // a control label.
  for (const run of trimmed.matchAll(/[\p{Nd}][\p{Nd} ()._-]*/gu))
    if ((run[0].match(/\p{Nd}/gu) ?? []).length >= 6) return null
  for (const part of trimmed.split(/\s+/)) {
    // H70-8/H74-9: hyphen/dot/underscore-segmented and non-ASCII
    // opaque ids: judge the separator-stripped core, not the raw
    // part, so "abcd-efgh-..." segments cannot launder one id.
    const core = part.replace(/^[^\p{L}\p{N}]+/u, "")
      .replace(/[^\p{L}\p{N}._-]+$/u, "").replace(/[._-]/g, "")
    if (core.length >= 16 && /^[\p{L}\p{N}]+$/u.test(core)
      && /\p{L}/u.test(core) && /\p{Nd}/u.test(core)) return null
    if (core.length >= 24 && /^[\p{L}\p{N}]+$/u.test(core)) return null
    const segments = part.split(/[._-]+/).filter(Boolean)
    if (segments.length >= 3 && core.length >= 16
      && segments.every((segment) => segment.length <= 8)) return null
    if (core.length >= 20 && /^[0-9a-fA-F]+$/.test(core)) return null
  }
  // M30-10/H77-12: a secret chunked across spaces/hyphens/dots/
  // underscores is judged whole, not per chunk: three or more
  // short chunks whose joined core is long and digit-bearing in
  // at least two chunks (or mixed alphanumeric in at least two)
  // is an opaque credential shape, never a control label, in
  // every token() field (role/label/type/testid/pos/name/model).
  const chunks = trimmed.split(/[\s._-]+/).filter(Boolean)
  if (chunks.length >= 3) {
    const joined = chunks.join("")
    const digitChunks = chunks.filter((chunk) => /\p{Nd}/u.test(chunk)).length
    const mixedChunks = chunks.filter((chunk) =>
      /\p{L}/u.test(chunk) && /\p{Nd}/u.test(chunk)).length
    if (joined.length >= 12 && chunks.every((chunk) => chunk.length <= 8)
      && (mixedChunks >= 2 || digitChunks >= 1)) return null
    if (joined.length >= 16 && /\p{L}/u.test(joined)
      && /\p{Nd}/u.test(joined)
      && chunks.every((chunk) => /^[\p{L}\p{N}]+$/u.test(chunk)
        && chunk.length <= 8)) return null
  }
  return trimmed
}
// Only the canonical scoped model identity may be recorded. A
// host-presented account route (maxrouter-<site>--<account-uuid>/
// ui3-...) is stripped to the bare ui hash so the account UUID
// never lands in a support file; any other shape (a path, an opaque
// id, a foreign route) is dropped, never persisted verbatim.
const canonicalModelId = (siteId, value) => {
  if (typeof value !== "string") return null
  const match = /^(?:(.+)\/)?(ui[23]-[0-9a-f]{32}|ui-[0-9a-f]{16,64})$/.exec(value)
  if (!match) return null
  const [, prefix, id] = match
  if (prefix === undefined) return id
  const routes = [siteId, `maxrouter-${siteId}`, `multiverse-${siteId}`,
    ...(siteId === "deepseek" ? ["deepseek-chat"] : [])]
  if (routes.includes(prefix)) return `${prefix}/${id}`
  return routes.some((route) =>
    new RegExp(`^${route}--[0-9a-f-]{36}$`).test(prefix)) ? id : null
}
const boundedInt = (value, max) =>
  Number.isInteger(value) && value >= 0 && value <= max ? value : null
export function sanitizedStateCounts(state) {
  if (!plain(state)) return null
  const counts = {}
  for (const key of STATE_KEYS) {
    const value = state[key]
    if (Number.isFinite(value) && value >= 0) counts[key] = Math.min(100_000, Math.round(value))
  }
  return Object.keys(counts).length ? counts : null
}
// Bug monitor record (OMNIX-style structured recorder): one precise,
// machine-readable shape per failure — site, step, model, timing,
// error class, page fingerprint, tool-loop stage/outcome — so a
// final-confirmation uncertain is recorded exactly instead of as a
// bare banner. Every field is enum/int/token sanitized here; prompt,
// answer, tool argument/result, credential, cookie and personal
// content have no field to ride in and are dropped.
export const BUG_RECORD_SCHEMA = "maxrouter-bug-v1"
const BUG_ERROR_CLASSES = new Set([
  "turn-uncertain", "response-timeout", "quota-login", "login-required",
  "site-error", "challenge", "rate-limited", "access-denied", "layout",
  "guard", "tool", "conversation", "cancelled", "network", "other"
])
const BUG_TOOL_STAGES = new Set([
  "host", "tool-result", "final-confirmation", "guard-repair",
  "marker-repair", "ack-repair", "chunk-part", "chunk-final",
  "chunk-completion", "probe", "unknown"
])
const BUG_OUTCOMES = new Set([
  "uncertain", "site-refused", "login-required", "repair-dispatched",
  "completed", "failed", "cancelled", "unknown"
])
export function bugErrorClass(code, error = null) {
  if (error?.guestQuotaGate === true) return "quota-login"
  if (error?.quotaGate === "limit") return "rate-limited"
  const value = String(code || "")
  if (value === "BROWSER_TURN_UNCERTAIN") return "turn-uncertain"
  if (value === "BROWSER_RESPONSE_TIMEOUT" || value === "BROWSER_UI_TIMEOUT"
    || value === "BROWSER_HOST_TURN_TIMEOUT" || value === "BROWSER_QUEUE_TIMEOUT")
    return "response-timeout"
  if (value === "BROWSER_LOGIN_REQUIRED" || value === "BROWSER_SESSION_EXPIRED")
    return "login-required"
  if (value === "BROWSER_SITE_ERROR" || value === "BROWSER_AMBIGUOUS_RESPONSE")
    return "site-error"
  if (value === "BROWSER_CAPTCHA_REQUIRED") return "challenge"
  if (value === "BROWSER_RATE_LIMITED") return "rate-limited"
  if (value === "BROWSER_ACCESS_DENIED") return "access-denied"
  if (NETWORK_CODES.has(value)) return "network"
  if (value.startsWith("BROWSER_LAYOUT") || value === "BROWSER_SEND_DISABLED"
    || value === "BROWSER_CONTROL_OBSTRUCTED") return "layout"
  if (value.startsWith("BROWSER_AGENT_")) return "guard"
  if (value.startsWith("BROWSER_TOOL_")) return "tool"
  if (value.startsWith("BROWSER_CONVERSATION_")
    || value === "BROWSER_CHAT_NOT_EMPTY") return "conversation"
  if (value === "BROWSER_CANCELLED") return "cancelled"
  return "other"
}
export function sanitizedBugRecord(siteId, bug) {
  if (!plain(bug)) return null
  const timing = plain(bug.timing) ? bug.timing : {}
  const loop = plain(bug.toolLoop) ? bug.toolLoop : {}
  const int = (value, max = 100_000) => boundedInt(value, max)
  return {
    schema: BUG_RECORD_SCHEMA,
    site: siteId,
    step: typeof bug.step === "string" && STAGE.test(bug.step) ? bug.step : null,
    // Catalogue model label / scoped model id only (public UI names,
    // bounded token shape); anything longer or prose-shaped is null.
    model: typeof bug.model === "string" && bug.model.length <= 80
      ? labelToken(bug.model) : null,
    modelId: canonicalModelId(siteId, bug.modelId),
    timing: {
      elapsedMs: int(timing.elapsedMs, 86_400_000),
      timeoutMs: int(timing.timeoutMs, 86_400_000)
    },
    errorClass: BUG_ERROR_CLASSES.has(bug.errorClass) ? bug.errorClass : "other",
    fingerprint: validFingerprint(bug.fingerprint) ? bug.fingerprint : null,
    toolLoop: {
      stage: BUG_TOOL_STAGES.has(loop.stage) ? loop.stage : "unknown",
      outcome: BUG_OUTCOMES.has(loop.outcome) ? loop.outcome : "unknown",
      sends: int(loop.sends, 10_000),
      guardRepairs: int(loop.guardRepairs, 10_000),
      markerRepairs: int(loop.markerRepairs, 10_000),
      ackRepairs: int(loop.ackRepairs, 10_000),
      answersBefore: int(loop.answersBefore),
      answersObserved: int(loop.answersObserved),
      expectedAnswers: int(loop.expectedAnswers),
      busy: typeof loop.busy === "boolean" ? loop.busy : null
    }
  }
}
function sanitizedEntry(siteId, snapshot, at) {
  const source = plain(snapshot) ? snapshot : {}
  const viewport = plain(source.viewport)
    && boundedInt(source.viewport.width, 100_000) !== null
    && boundedInt(source.viewport.height, 100_000) !== null
    ? { width: source.viewport.width, height: source.viewport.height } : null
  const counts = {}
  if (plain(source.counts)) for (const key of COUNT_KEYS) {
    const count = boundedInt(source.counts[key], 100_000)
    if (count !== null) counts[key] = count
  }
  const composer = plain(source.composer) ? {
    tag: labelToken(source.composer.tag),
    name: labelToken(source.composer.name),
    placeholderPresent: source.composer.placeholderPresent === true,
    editable: source.composer.editable === true
  } : null
  const buttons = Array.isArray(source.buttons)
    ? source.buttons.slice(0, 16).map((button) => {
      const row = plain(button) ? button : {}
      return {
        role: labelToken(row.role), label: labelToken(row.label),
        type: labelToken(row.type),
        testid: labelToken(row.testid), disabled: row.disabled === true,
        w: boundedInt(row.w, 100_000), h: boundedInt(row.h, 100_000),
        pos: labelToken(row.pos)
      }
    }) : []
  return {
    at, site: siteId,
    stage: typeof source.stage === "string" && STAGE.test(source.stage)
      ? source.stage : null,
    code: typeof source.code === "string" && CODE.test(source.code)
      && !SECRETISH_LABEL.test(source.code) ? source.code : null,
    viewport, counts,
    challenge: typeof source.challenge === "boolean" ? source.challenge : null,
    // Layout-shape hash only (hardening.mjs); a non-hex value from a
    // caller is dropped, never persisted verbatim.
    fingerprint: validFingerprint(source.fingerprint) ? source.fingerprint : null,
    state: sanitizedStateCounts(source.state),
    composer, buttons,
    // Bug monitor record, only when the caller supplied one: legacy
    // lines without it stay in exact sanitized form and are retained.
    ...(plain(source.bug) ? { bug: sanitizedBugRecord(siteId, source.bug) } : {})
  }
}
// H70-3: the per-site logs share the one bug-monitor folder with
// the canonical monitor files, so a siteId naming one of those
// stems would aim the diagnostics rotation at the monitor itself:
// "maxrouter-bugs" resolves to maxrouter-bugs.jsonl, the bug-monitor
// timeline, and appendDiagnosticsLog would rewrite it keeping only
// diagnostics-shaped lines -- destroying the timeline evidence.
// The summary/bundle stems are reserved with it so no diagnostics
// log can masquerade as a canonical monitor file. No registered
// site id is in this set.
const RESERVED_DIAGNOSTICS_SITE_IDS = new Set([
  "maxrouter-bugs", "maxrouter-bugs-summary", "maxrouter-bug-bundle"
])
export function diagnosticsLogPath(siteId, { root } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(siteId || ""))) throw new Error("INVALID_DIAGNOSTICS_SITE")
  if (RESERVED_DIAGNOSTICS_SITE_IDS.has(siteId)) throw new Error(
    `INVALID_DIAGNOSTICS_SITE: siteId "${siteId}" is reserved for `
    + "MaxRouter's canonical bug-monitor files in the same folder "
    + "(innerStage=diagnostics-site-check); no diagnostics log was "
    + "read or written and the bug-monitor timeline was not touched. "
    + "Next step: use a real registered site id for the diagnostics log")
  const dir = root ? bugDirectoryForRoot(root) : activeBugDirectory()
  return join(dir, `${siteId}.jsonl`)
}
const unsafe = () => new Error("BROWSER_DIAGNOSTICS_UNSAFE: diagnostics directory or log is a symlink, not owned by this user, or world-writable; it was not read or written")
// Same parent-chmod ownership boundary as the bug monitor: the
// diagnostics folder itself is tightened to 0700, but its parent
// only when MaxRouter created it in this call or it is an owned
// root (maxrouter/browser). A pinned root can put the folder
// directly under $HOME or /; that pre-existing user directory is
// verified and left exactly as found, never chmod-ed.
const OWNED_ROOT_DIR_NAMES = new Set(["maxrouter", "browser"])
async function privateDir(path, { parent = false } = {}) {
  const existedBefore = await lstat(path).then(() => true,
    (error) => error?.code === "ENOENT" ? false : true)
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()
    || localFileTrustIssues({ dir: stat }).some(trustIssueRefuses)) throw unsafe()
  const mayTighten = !parent || !existedBefore
    || OWNED_ROOT_DIR_NAMES.has(basename(path))
  if (mayTighten && process.platform !== "win32" && (stat.mode & 0o7777) !== 0o700) {
    // M34-10: chmod through a no-follow directory handle whose
    // identity matches the lstat above, never by path: a symlink
    // swapped in between must not redirect the chmod onto a
    // foreign directory.
    let handle = null
    try {
      handle = await open(path, fsConstants.O_RDONLY
        | (fsConstants.O_DIRECTORY || 0)
        | (fsConstants.O_NOFOLLOW || 0))
      const opened = await handle.stat()
      if (!opened.isDirectory() || opened.dev !== stat.dev
        || opened.ino !== stat.ino) throw unsafe()
      await handle.chmod(0o700)
      const tightened = await handle.stat()
      if ((tightened.mode & 0o7777) !== 0o700) throw unsafe()
    } catch (error) {
      throw error?.message?.startsWith("BROWSER_DIAGNOSTICS_UNSAFE")
        ? error : unsafe()
    } finally { await handle?.close().catch(() => {}) }
  }
}
export async function appendDiagnosticsLog(siteId, snapshot, { root, maxEntries = DIAGNOSTICS_MAX_ENTRIES } = {}) {
  if (/^(?:off|0|false|no)$/i.test(
    String(process.env.MAXROUTER_BUG_MONITOR ?? "").trim())) return null
  if (!root) root = (await ensureProfileRootMigrated()).root
  const path = diagnosticsLogPath(siteId, { root })
  const limit = Number.isInteger(maxEntries)
    ? Math.min(DIAGNOSTICS_MAX_ENTRIES, Math.max(1, maxEntries))
    : DIAGNOSTICS_MAX_ENTRIES
  const entry = JSON.stringify(sanitizedEntry(siteId, snapshot, new Date().toISOString()))
  return appendJsonlLog(path, siteId, entry, limit, (parsed, line) =>
    plain(parsed) && typeof parsed.at === "string"
    && !Number.isNaN(Date.parse(parsed.at))
    && JSON.stringify(sanitizedEntry(siteId, parsed, parsed.at)) === line)
}
// Serialize appends per log path in-process AND cross-process:
// parallel probe turns share one bug-monitor file, and the
// read-modify-write rotation loses events to the last rename when
// two processes (host + native host + CLI) append at once. The
// in-process chain alone could not stop that; a bounded file lock
// in the same private directory now wraps the whole rotation,
// with the bug monitor's stale-lock discipline: the holder
// heartbeats the lock mtime while it works (M34-10/H43-11: a
// slow/paused holder must never look stale and be reclaimed
// into two concurrent appenders), a lock older than the stale
// window is reclaimed only after inode re-verification via
// rename-to-quarantine, and ownership is re-verified by token
// immediately before the rotation rename.
const appendChains = new Map()
function appendJsonlLog(path, siteId, entry, limit, retainLine) {
  const prior = appendChains.get(path) || Promise.resolve()
  const next = prior.then(async () => {
    const dir = dirname(path)
    await privateDir(dirname(dir), { parent: true })
    await privateDir(dir)
    return withDiagnosticsLock(dir, (verifyLock) =>
      appendJsonlLogNow(path, siteId, entry, limit, retainLine, verifyLock))
  })
  appendChains.set(path, next.catch(() => {}))
  return next
}
const DIAGNOSTICS_LOCK_WAIT_MS = 5_000
const DIAGNOSTICS_LOCK_STALE_MS = 30_000
async function removeDiagnosticsLockIf(dir, lockPath, accept) {
  const quarantine = join(dir,
    `.maxrouter-diagnostics.lock.${randomUUID()}.stale`)
  try { await rename(lockPath, quarantine) } catch { return false }
  let verified = false
  try {
    const stat = await lstat(quarantine)
    verified = stat.isFile() && !stat.isSymbolicLink()
      && await accept(quarantine, stat)
  } catch { verified = false }
  if (verified) {
    try { await unlink(quarantine) } catch { /* already gone */ }
    return true
  }
  try {
    await link(quarantine, lockPath)
    await unlink(quarantine)
  } catch { /* displaced lock left quarantined, never deleted */ }
  return false
}
async function withDiagnosticsLock(dir, operation) {
  const lockPath = join(dir, ".maxrouter-diagnostics.lock")
  const token = randomUUID()
  const deadline = Date.now() + DIAGNOSTICS_LOCK_WAIT_MS
  let handle = null
  for (;;) {
    try {
      handle = await open(lockPath, "wx", 0o600)
      try { await handle.writeFile(`${token}\n${Date.now()}\n`) }
      catch (error) {
        await handle.close().catch(() => {})
        handle = null
        throw error
      }
      break
    } catch (error) {
      if (error?.code !== "EEXIST") throw unsafe()
      let observed = null
      try {
        observed = await lstat(lockPath)
        if (observed.isSymbolicLink() || !observed.isFile()
          || localFileTrustIssues({ file: observed })
            .some(trustIssueRefuses)) throw unsafe()
      } catch (lockError) {
        if (lockError?.message?.startsWith("BROWSER_DIAGNOSTICS_UNSAFE"))
          throw lockError
        observed = null
      }
      if (observed
        && Date.now() - observed.mtimeMs > DIAGNOSTICS_LOCK_STALE_MS) {
        await removeDiagnosticsLockIf(dir, lockPath,
          async (_path, stat) => stat.dev === observed.dev
            && stat.ino === observed.ino
            && Date.now() - stat.mtimeMs > DIAGNOSTICS_LOCK_STALE_MS)
        continue
      }
      if (Date.now() >= deadline)
        throw new Error("BROWSER_DIAGNOSTICS_LOCK_TIMEOUT: "
          + "diagnostics lock was held by another process past the "
          + "bounded wait; the entry was dropped, not written")
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(10, deadline - Date.now())))
    }
  }
  const ownsLock = async () => {
    try {
      return (await readFile(lockPath, "utf8")).startsWith(`${token}\n`)
    } catch { return false }
  }
  const heartbeat = setInterval(() => {
    // Touch only our own lock: if it was reclaimed, the successor
    // lock at this path must not be kept alive by us.
    ownsLock().then((owns) => {
      if (owns) return utimes(lockPath, new Date(), new Date())
    }).catch(() => {})
  }, 5_000)
  heartbeat.unref?.()
  try { return await operation(ownsLock) }
  finally {
    clearInterval(heartbeat)
    await handle?.close().catch(() => {})
    await removeDiagnosticsLockIf(dir, lockPath, async (path) => {
      try {
        return (await readFile(path, "utf8")).startsWith(`${token}\n`)
      } catch { return false }
    }).catch(() => {})
  }
}
const oversizedLog = () => new Error(
  "BROWSER_DIAGNOSTICS_OVERSIZED: the existing diagnostics log is "
  + "larger than MaxRouter reads back (inner stage diagnostics-rotate), "
  + "so it was left exactly as found instead of being silently purged "
  + "and this entry was not written. Next step: move that log file "
  + "aside yourself (it is evidence; send it with a bug bundle if "
  + "support asks), then reproduce once so a fresh bounded log starts")
async function appendJsonlLogNow(path, siteId, entry, limit, retainLine,
  verifyLock = null) {
  const dir = dirname(path)
  await privateDir(dirname(dir), { parent: true })
  await privateDir(dir)
  let lines = []
  let existing = null
  try { existing = await lstat(path) }
  catch (error) { if (error?.code !== "ENOENT") throw unsafe() }
  if (existing) {
    if (!existing.isFile() || existing.isSymbolicLink()
      || isHardlinked(existing)
      || localFileTrustIssues({ file: existing }).some(trustIssueRefuses)) throw unsafe()
    // H39-11: an oversized log is evidence, never silently purged
    // by rotation: refuse precisely and leave it untouched.
    if (existing.size > MAX_LOG_BYTES) throw oversizedLog()
    // M34-10: bounded read on a no-follow handle whose identity
    // matches the lstat, reading at most MAX_LOG_BYTES+1: a file
    // grown or swapped after the size check cannot make this an
    // unbounded read or smuggle a different file's lines in.
    let handle = null
    try {
      handle = await open(path, fsConstants.O_RDONLY
        | (fsConstants.O_NOFOLLOW || 0))
      const opened = await handle.stat()
      if (!opened.isFile() || opened.dev !== existing.dev
        || opened.ino !== existing.ino || isHardlinked(opened)
        || localFileTrustIssues({ file: opened })
          .some(trustIssueRefuses)) throw unsafe()
      const chunks = []
      let total = 0
      for (;;) {
        const buffer = Buffer.alloc(
          Math.min(65_536, MAX_LOG_BYTES + 1 - total))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        chunks.push(buffer.subarray(0, bytesRead))
        total += bytesRead
        if (total > MAX_LOG_BYTES) throw oversizedLog()
      }
      const text = Buffer.concat(chunks).toString("utf8")
      lines = text.split("\n").filter(Boolean).filter((line) => {
        let parsed
        try { parsed = JSON.parse(line) } catch { return false }
        // Retain only lines already in exact sanitized form for
        // this site: anything planted, legacy or hand-edited is
        // dropped instead of being carried into a support file.
        return retainLine(parsed, line)
      })
    } catch (error) {
      throw error?.message?.startsWith("BROWSER_DIAGNOSTICS_")
        ? error : unsafe()
    } finally { await handle?.close().catch(() => {}) }
  }
  lines = [...(limit > 1 ? lines.slice(-(limit - 1)) : []), entry]
  const temporary = join(dir, `.${siteId}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try { await handle.writeFile(`${lines.join("\n")}\n`)
      await handle.sync().catch(() => {}) }
    finally { await handle.close() }
    // H43-11: re-verify lock ownership by token immediately
    // before the rename; a reclaimed lock means another appender
    // owns rotation now and this write must not overwrite it.
    if (verifyLock && !await verifyLock())
      throw new Error("BROWSER_DIAGNOSTICS_LOCK_LOST: diagnostics "
        + "lock ownership was lost before rotation (inner stage "
        + "diagnostics-lock), so this entry was not written and the "
        + "current log was left to its owner")
    // Rename replaces the directory entry itself, so a log swapped
    // for a symlink after the check above is replaced, not followed.
    await renameAtomic(temporary, path, { renameImpl: rename })
  } catch (error) {
    try { await unlink(temporary) } catch { /* already gone */ }
    throw error?.message?.startsWith("BROWSER_DIAGNOSTICS_") ? error : unsafe()
  }
  return path
}

