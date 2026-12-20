import { chmod, lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { profileRoot } from "./profiles.mjs"
import { validFingerprint } from "./hardening.mjs"
import { localFileTrustIssues, trustIssueRefuses } from "./local-text.mjs"

// Local diagnostics log for the structural error sniffer (ui.mjs
// captureStructuralSnapshot). One JSON line per layout/send/dispatch
// failure, bounded rotation, so the owner can send ONE file instead
// of screenshots and the next fix reads evidence, not guesses.
//
// Location: <profileRoot>/diagnostics/<site>.jsonl, i.e. by default
// ~/.local/share/maxrouter/browser/diagnostics/ (legacy installs keep ~/.local/share/opencode-multiverse-auth/browser/)
// (MAXROUTER_BROWSER_DIR overrides the root, as for profiles).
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
  "assistant", "turn", "busy", "done", "error"]
// Runtime state counts (queue/lane/gate/pool sizes) are the evidence
// that names an exhaustion wedge — a probe queued behind a challenge
// gate or a full lane never reaches a page, so it has no structural
// snapshot. Numeric counts only, fixed keys; anything else dropped.
const STATE_KEYS = ["laneActive", "laneWaiters", "gatePages", "entries", "warmPages",
  "uncertain", "pages", "queueDepth"]
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const token = (value) => {
  if (typeof value !== "string") return null
  const trimmed = value.trim().replace(/\s+/g, " ")
  return TOKEN.test(trimmed) ? trimmed : null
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
    tag: token(source.composer.tag),
    name: token(source.composer.name),
    placeholderPresent: source.composer.placeholderPresent === true,
    editable: source.composer.editable === true
  } : null
  const buttons = Array.isArray(source.buttons)
    ? source.buttons.slice(0, 16).map((button) => {
      const row = plain(button) ? button : {}
      return {
        role: token(row.role), label: token(row.label), type: token(row.type),
        testid: token(row.testid), disabled: row.disabled === true,
        w: boundedInt(row.w, 100_000), h: boundedInt(row.h, 100_000),
        pos: token(row.pos)
      }
    }) : []
  return {
    at, site: siteId,
    stage: typeof source.stage === "string" && STAGE.test(source.stage)
      ? source.stage : null,
    code: typeof source.code === "string" && CODE.test(source.code)
      ? source.code : null,
    viewport, counts,
    challenge: typeof source.challenge === "boolean" ? source.challenge : null,
    // Layout-shape hash only (hardening.mjs); a non-hex value from a
    // caller is dropped, never persisted verbatim.
    fingerprint: validFingerprint(source.fingerprint) ? source.fingerprint : null,
    state: sanitizedStateCounts(source.state),
    composer, buttons
  }
}
export function diagnosticsLogPath(siteId, { root = profileRoot() } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(siteId || ""))) throw new Error("INVALID_DIAGNOSTICS_SITE")
  return join(root, "diagnostics", `${siteId}.jsonl`)
}
const unsafe = () => new Error("BROWSER_DIAGNOSTICS_UNSAFE: diagnostics directory or log is a symlink, not owned by this user, or world-writable; it was not read or written")
async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()
    || localFileTrustIssues({ dir: stat }).some(trustIssueRefuses)) throw unsafe()
  if (process.platform !== "win32" && (stat.mode & 0o7777) !== 0o700) {
    try { await chmod(path, 0o700) } catch { throw unsafe() }
    const tightened = await lstat(path)
    if (!tightened.isDirectory() || tightened.isSymbolicLink()
      || (tightened.mode & 0o7777) !== 0o700) throw unsafe()
  }
}
export async function appendDiagnosticsLog(siteId, snapshot, { root, maxEntries = DIAGNOSTICS_MAX_ENTRIES } = {}) {
  const path = diagnosticsLogPath(siteId, root ? { root } : {})
  const dir = dirname(path)
  const limit = Number.isInteger(maxEntries)
    ? Math.min(DIAGNOSTICS_MAX_ENTRIES, Math.max(1, maxEntries))
    : DIAGNOSTICS_MAX_ENTRIES
  const entry = JSON.stringify(sanitizedEntry(siteId, snapshot, new Date().toISOString()))
  await privateDir(dirname(dir))
  await privateDir(dir)
  let lines = []
  let existing = null
  try { existing = await lstat(path) }
  catch (error) { if (error?.code !== "ENOENT") throw unsafe() }
  if (existing) {
    if (!existing.isFile() || existing.isSymbolicLink()
      || localFileTrustIssues({ file: existing }).some(trustIssueRefuses)) throw unsafe()
    // An oversized log is not read into memory and none of it is
    // retained; rotation restarts from this entry.
    if (existing.size <= MAX_LOG_BYTES) {
      const text = await readFile(path, "utf8").catch(() => { throw unsafe() })
      if (Buffer.byteLength(text) <= MAX_LOG_BYTES)
        lines = text.split("\n").filter(Boolean).filter((line) => {
          let parsed
          try { parsed = JSON.parse(line) } catch { return false }
          // Retain only lines already in exact sanitized form for
          // this site: anything planted, legacy or hand-edited is
          // dropped instead of being carried into a support file.
          return plain(parsed) && typeof parsed.at === "string"
            && !Number.isNaN(Date.parse(parsed.at))
            && JSON.stringify(sanitizedEntry(siteId, parsed, parsed.at)) === line
        })
    }
  }
  lines = [...lines.slice(-(limit - 1)), entry]
  const temporary = join(dir, `.${siteId}.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try { await handle.writeFile(`${lines.join("\n")}\n`) }
    finally { await handle.close() }
    // Rename replaces the directory entry itself, so a log swapped
    // for a symlink after the check above is replaced, not followed.
    await rename(temporary, path)
  } catch (error) {
    try { await unlink(temporary) } catch { /* already gone */ }
    throw error?.message?.startsWith("BROWSER_DIAGNOSTICS_UNSAFE") ? error : unsafe()
  }
  return path
}
