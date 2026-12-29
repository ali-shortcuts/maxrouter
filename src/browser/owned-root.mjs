// MaxRouter-owned root proof (bug hunt cycle 9, Q7) and Windows
// path-alias canonicalization (Q1), shared by uninstall and the
// root-creation paths that stamp the ownership marker.
//
// Ownership: a folder MaxRouter created as a root carries
// `.maxrouter-owned.json` ({"owner":"maxrouter","version":1,
// "kind":...}). The marker is stamped only when the folder is new,
// empty, or already contains nothing but MaxRouter-shaped entries:
// stamping a pre-existing foreign folder (for example Documents
// pinned by a stray env value and then used once) would turn that
// whole folder into a recursive-delete target, which is exactly
// what the marker exists to prevent. A folder with foreign entries
// is never stamped, and uninstall refuses it by name.
//
// Legacy roots created before the marker existed are accepted only
// on strong contents evidence: at least one MaxRouter-specific
// artifact category (a uniquely named MaxRouter file, a site
// profile layout, a config file pair, bug output, or a one-root
// subfolder holding such an artifact) AND no entry outside the
// known MaxRouter shapes anywhere in the tree recursive delete
// would remove (bug hunt cycle 65, H63-9: the proof once stopped
// two levels down, so a foreign file at browser/<site>/keep.txt
// or config/updates/foreign/keep.txt was deleted on legacy
// evidence). The only opaque subtrees are the ones MaxRouter
// itself fills with arbitrary names: a site profile directory
// (<site>/<uuid>/, a Chromium user-data-dir) and a self-update
// rollback backup (updates/backup-<version>-.../, a copy of the
// install tree). A valid marker is whole-tree proof by itself:
// it is stamped only into a tree that passes this same full-tree
// shape check (ensureOwnedRootMarker), so files later added
// inside a marked root are inside a MaxRouter-owned root.
// Generic subfolder names alone prove
// nothing (bug hunt cycle 27, H26-1): a foreign folder holding
// only browser/ and config/ subfolders, whatever they contain,
// was judged owned and recursively deleted because the one-root
// layout check counted names without inspecting contents. One
// generic file (a lone browser.json in Documents) likewise
// proves nothing, and a mixed folder (MaxRouter files beside
// foreign files, including foreign files inside a known
// subfolder) is refused rather than recursively deleted.
// An empty folder is deletable: nothing can be lost with it.
// The fixed default folders under the home folder
// (~/.local/share/maxrouter and the legacy/previous names) are
// MaxRouter's namespace by path and are judged by uninstall
// itself, not by this contents check.
//
// Alias canonicalization: string containment alone let
// `\\?\C:\Users\<user>` (and `\\?\UNC\...`, trailing-dot/space
// segments, `\\localhost\C$\...`) name the home folder or its
// parent without matching either string, so uninstall would have
// deleted the home folder recursively. canonicalWindowsPath()
// folds those provable alias forms back to the plain drive/UNC
// form and refuses device-namespace forms (`\\.\...`,
// `\\?\GLOBALROOT\...`) and alternate-data-stream segments that
// cannot be folded safely. Aliases only the filesystem can resolve
// (8.3 short names, subst/mapped drives, junction ancestors) are
// caught at uninstall preflight by comparing realpath/final-path
// canonical forms, in both the JS and PowerShell uninstallers.
import { lstat, open, readdir } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { join, posix, win32 } from "node:path"
import { SITES } from "./sites.mjs"

export const OWNED_ROOT_MARKER = ".maxrouter-owned.json"
const SITE_IDS = new Set(SITES.map((site) => site.id))
const UUID_DIR =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Files only MaxRouter writes, under names no other program uses:
// one of these is strong evidence on its own.
const UNIQUE_FILES = new Set([
  OWNED_ROOT_MARKER, ".maxrouter-migrated.json",
  "com.maxrouter.browser.json", "existing-browser.token",
  "maxrouter-native-host.bat", "maxrouter-native-host.sh",
  "maxrouter-existing-browser.reg",
  "maxrouter-bugs.jsonl", "maxrouter-bugs-summary.json",
  "maxrouter-bug-bundle.json"
])
// Config-root files: individually generic, a pair is MaxRouter's
// config layout.
const CONFIG_FILES = new Set([
  "browser.json", "connections.json", "accounts.json",
  "model-test-claims.json", "native-host-status.json",
  "installed-files.json", "last-check.json", "last-update.json"
])
const ROOT_SUBDIRS = new Set(["browser", "bug-monitor", "config"])
const KNOWN_SUBDIRS = new Set([
  ...ROOT_SUBDIRS, "checkpoints", "diagnostics", "updates",
  "arena-switch", ...SITE_IDS
])
const BACKUP_DIR = /^backup-[0-9][0-9.]*-/
const CHECKPOINT_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/i
const ARENA_SWITCH_FILE = /^[0-9a-f]{64}\.json$/i
const KNOWN_FILES = new Set([...UNIQUE_FILES, ...CONFIG_FILES,
  "mapping-profile.json", "update.lock"])
const isKnownEntry = (entry) => {
  const name = entry.name
  if (entry.isDirectory()) return KNOWN_SUBDIRS.has(name)
  if (KNOWN_FILES.has(name)) return true
  // Lock and temp siblings of the known state files, bug-monitor
  // per-site diagnostics, and the migration lock's stale forms.
  if (/^\.maxrouter-[a-z-]+\.lock(\..*\.stale)?$/.test(name)) return true
  if (/^(browser|connections|accounts)\.json\.lock$/.test(name)) return true
  if (/^\..*\.tmp$/.test(name) || /\.[0-9a-f-]{36}\.tmp$/i.test(name))
    return true
  if (name.endsWith(".jsonl")
    && SITE_IDS.has(name.slice(0, -".jsonl".length))) return true
  return false
}
// Full-tree shape proof (H63-9): every entry recursive delete
// would remove must be MaxRouter-shaped for its place in the
// tree, not only the top two levels. Context follows the known
// layout: a site folder holds profile UUID directories (opaque:
// Chromium writes arbitrary names inside a profile) and the
// mapping-profile marker; checkpoints/ holds one folder per site
// holding <checkpointId>.json records; arena-switch/ holds
// <profileHash>.json records; updates/ holds update state and
// backup-<version>-.../ rollback copies (opaque: a copy of the
// install tree). Every other known subfolder recurses under the
// same known shapes. A symlink or non-regular entry anywhere in
// the proved tree is foreign: recursive delete must never be
// aimed through a link the proof did not account for. Depth and
// entry bounds keep a hostile or accidental tree from making the
// proof itself unbounded; exceeding either is unprovable, hence
// refused, never guessed. Foreign subtrees are named, not
// descended into, so the count names each foreign entry once.
const MAX_PROOF_DEPTH = 16
const MAX_PROOF_ENTRIES = 100_000
const contextFor = (name) =>
  SITE_IDS.has(name) ? "site"
  : name === "checkpoints" ? "checkpoints"
  : name === "arena-switch" ? "arena-switch"
  : name === "updates" ? "updates"
  : "generic"
async function treeUnknowns(dir, entries) {
  const unknown = []
  let visited = 0
  const walk = async (absDir, prefix, context, level, depth) => {
    for (const entry of level) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      visited += 1
      if (visited > MAX_PROOF_ENTRIES) {
        unknown.push(`${rel} (tree too large to prove ownership)`)
        return false
      }
      if (entry.isSymbolicLink()
        || (!entry.isDirectory() && !entry.isFile())) {
        unknown.push(rel)
        continue
      }
      if (entry.isDirectory()) {
        // Opaque MaxRouter-filled subtrees (see above).
        if (context === "site" && UUID_DIR.test(entry.name)) continue
        if (context === "updates" && BACKUP_DIR.test(entry.name))
          continue
        const known = context === "checkpoints"
          ? SITE_IDS.has(entry.name)
          : context === "checkpoint-site"
            || context === "arena-switch"
            ? false
            : KNOWN_SUBDIRS.has(entry.name)
        if (!known) { unknown.push(rel); continue }
        if (depth >= MAX_PROOF_DEPTH) {
          unknown.push(`${rel}/ (too deep to prove ownership)`)
          continue
        }
        let inner
        try {
          inner = await readdir(join(absDir, entry.name),
            { withFileTypes: true })
        } catch {
          unknown.push(`${rel}/ (unreadable)`)
          continue
        }
        const childContext = context === "checkpoints"
          ? "checkpoint-site" : contextFor(entry.name)
        if (!await walk(join(absDir, entry.name), rel,
          childContext, inner, depth + 1)) return false
        continue
      }
      const known = isKnownEntry(entry)
        || (context === "checkpoint-site"
          && (CHECKPOINT_FILE.test(entry.name)
            || /^\.[0-9a-f-]{36}\.lock$/i.test(entry.name)))
        || (context === "arena-switch"
          && ARENA_SWITCH_FILE.test(entry.name))
      if (!known) unknown.push(rel)
    }
    return true
  }
  await walk(dir, "", "generic", entries, 0)
  return unknown
}

async function readMarker(dir) {
  const marker = join(dir, OWNED_ROOT_MARKER)
  let stat
  try { stat = await lstat(marker) }
  catch { return false }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096)
    return false
  let text
  try {
    const handle = await open(marker,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0))
    try { text = await handle.readFile("utf8") }
    finally { await handle.close() }
  } catch { return false }
  try {
    const parsed = JSON.parse(text)
    return Boolean(parsed) && typeof parsed === "object"
      && !Array.isArray(parsed) && parsed.owner === "maxrouter"
      && parsed.version === 1
      && typeof parsed.kind === "string" && parsed.kind.length <= 32
  } catch { return false }
}

// One level of artifact evidence inside a named subfolder, used for
// the one-root layout (browser/ holding site profiles, config/
// holding the token/manifest, bug-monitor/ holding bug output).
async function subdirHasArtifact(dir, name) {
  let entries
  try { entries = await readdir(join(dir, name), { withFileTypes: true }) }
  catch { return false }
  if (entries.filter((entry) => !entry.isDirectory()
    && CONFIG_FILES.has(entry.name)).length >= 2) return true
  for (const entry of entries) {
    if (!entry.isDirectory() && UNIQUE_FILES.has(entry.name)) return true
    if (!entry.isDirectory() && entry.name.endsWith(".jsonl")
      && SITE_IDS.has(entry.name.slice(0, -".jsonl".length))) return true
    if (entry.isDirectory() && SITE_IDS.has(entry.name)) {
      const inner = await readdir(join(dir, name, entry.name),
        { withFileTypes: true }).catch(() => [])
      if (inner.some((child) => child.isDirectory()
        && UUID_DIR.test(child.name))) return true
    }
  }
  return false
}

/**
 * Contents proof that `dir` is a MaxRouter-owned root.
 * Returns { owned, via, unknown } where via is "empty", "marker"
 * or "legacy-evidence", and unknown names the top-level entries
 * outside the known MaxRouter shapes (capped; names only, the
 * caller decides whether to show them).
 */
export async function ownedRootEvidence(dir) {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) }
  catch (error) {
    return { owned: false, via: null, unknown: [],
      error: error?.code || "unreadable" }
  }
  if (entries.length === 0) return { owned: true, via: "empty", unknown: [] }
  if (await readMarker(dir))
    return { owned: true, via: "marker", unknown: [] }
  // Contents, not names, over the whole tree (H26-1, H63-9):
  // a foreign entry at any depth recursive delete would reach
  // defeats legacy evidence, so neither a generic subfolder
  // name nor a known name two levels up can carry foreign
  // contents into recursive deletion.
  const unknown = await treeUnknowns(dir, entries)
  if (unknown.length)
    return { owned: false, via: null, unknown: unknown.slice(0, 5),
      unknownCount: unknown.length,
      innerStage: "ownership-proof-contents",
      why: "entries in the tree are not MaxRouter-shaped for "
        + "their place in it, and ownership proof must cover "
        + "the whole tree recursive delete would remove" }
  const names = new Set(entries.map((entry) => entry.name))
  const dirs = new Set(entries.filter((entry) => entry.isDirectory())
    .map((entry) => entry.name))
  let artifact = [...names].some((name) => UNIQUE_FILES.has(name))
  if (!artifact
    && [...names].filter((name) => CONFIG_FILES.has(name)).length >= 2)
    artifact = true
  if (!artifact) {
    for (const site of SITE_IDS) {
      if (!dirs.has(site)) continue
      const inner = await readdir(join(dir, site), { withFileTypes: true })
        .catch(() => [])
      if (inner.some((child) => child.isDirectory()
        && UUID_DIR.test(child.name))) { artifact = true; break }
    }
  }
  if (!artifact) {
    // The one-root layout is evidence only through its contents:
    // at least one of browser/, config/, bug-monitor/ must hold
    // a MaxRouter-specific artifact (site profile layout, config
    // file pair, unique file, bug output). Two or three generic
    // subfolder names, empty or foreign-filled, prove nothing
    // (H26-1; foreign contents already refused above).
    for (const name of ROOT_SUBDIRS) {
      if (!dirs.has(name)) continue
      if (await subdirHasArtifact(dir, name)) {
        artifact = true
        break
      }
    }
  }
  if (!artifact && dirs.has("checkpoints")) {
    const inner = await readdir(join(dir, "checkpoints"),
      { withFileTypes: true }).catch(() => [])
    if (inner.some((entry) => entry.isDirectory()
      && SITE_IDS.has(entry.name))) artifact = true
  }
  if (!artifact && dirs.has("diagnostics"))
    artifact = await subdirHasArtifact(dir, "diagnostics")
  if (!artifact) {
    const siteLogs = [...names].filter((name) => name.endsWith(".jsonl")
      && SITE_IDS.has(name.slice(0, -".jsonl".length)))
    if (siteLogs.length >= 1) artifact = true
  }
  return artifact
    ? { owned: true, via: "legacy-evidence", unknown: [] }
    : { owned: false, via: null, unknown: [],
        innerStage: "ownership-proof-contents",
        why: "no MaxRouter-specific artifact inside the "
          + "MaxRouter-named entries (generic names alone prove "
          + "nothing)" }
}

/**
 * Stamp the ownership marker into a root MaxRouter is creating or
 * reusing, but only when every existing entry is MaxRouter-shaped
 * (a foreign or mixed folder is left unstamped, so uninstall keeps
 * refusing it). Best-effort by design: a failed stamp never blocks
 * the operation that needed the root; uninstall then falls back to
 * the legacy-evidence check. Returns true when a valid marker is
 * present afterwards.
 */
export async function ensureOwnedRootMarker(dir, kind) {
  try {
    if (await readMarker(dir)) return true
    const entries = await readdir(dir, { withFileTypes: true })
    // Same full-tree contents rule as the legacy-evidence check
    // (H26-1, H63-9): a pre-existing folder holding a foreign
    // entry at any depth is never stamped, or the stamp would
    // make those foreign contents a recursive-delete target.
    if ((await treeUnknowns(dir, entries)).length) return false
    const handle = await open(join(dir, OWNED_ROOT_MARKER), "wx", 0o600)
    try {
      await handle.writeFile(
        `${JSON.stringify({ owner: "maxrouter", version: 1, kind })}\n`)
    } finally { await handle.close() }
    return true
  } catch { return readMarker(dir).catch(() => false) }
}

/**
 * Fold provable Windows alias forms to the plain drive/UNC form:
 * extended-length prefixes (`\\?\C:\...`, `\\?\UNC\srv\share\...`,
 * forward-slash spellings), an admin share on this machine
 * (`\\localhost\C$\...`, `\\<hostname>\C$\...` when hostname is
 * given), and trailing dots/spaces Windows strips from each
 * segment. Returns null for forms that name a device or stream
 * instead of a plain folder (`\\.\...`, `\\?\GLOBALROOT\...`, any
 * other `\\?\` namespace, a `:` alternate-data-stream segment),
 * and for a segment made only of dots/spaces that is not exactly
 * "." or ".." once trailing spaces are stripped ("...", ".. .",
 * ". .", a spaces-only segment): Windows strips trailing
 * dots/spaces per segment, so ".. " IS the parent segment, and
 * erasing such a segment would make confinement judge a different
 * folder than the one named (bug hunt cycle 68, H67-4) — ambiguous
 * dot/space segments are refused, never erased or guessed. 8.3
 * short names and subst drives cannot be folded from the string;
 * uninstall preflight resolves them through the filesystem.
 */
export function canonicalWindowsPath(value, { hostname = null } = {}) {
  if (typeof value !== "string" || !value) return null
  let path = value.replace(/\//g, "\\")
  const extended = /^\\\\\?\\(.*)$/.exec(path)
  if (extended) {
    const rest = extended[1]
    if (/^[A-Za-z]:\\/.test(rest)) path = rest
    else if (/^UNC\\/i.test(rest)) path = `\\\\${rest.slice(4)}`
    else return null
  } else if (/^\\\\\.\\/.test(path)) return null
  const stripTail = (segment) => segment.replace(/[. ]+$/, "")
  const drive = /^([A-Za-z]:)\\(.*)$/.exec(path)
  const share = drive ? null : /^\\\\([^\\]+)\\([^\\]+)(\\.*)?$/.exec(path)
  if (!drive && !share) return path
  let head, rest
  if (drive) {
    head = `${drive[1]}\\`
    rest = drive[2]
  } else {
    // The UNC server/share head folds like any other segment:
    // Windows strips its trailing dots/spaces too, so
    // "\\localhost.\C$ \Users\..." is the admin-share spelling of
    // "C:\Users\...", and a server/share that strips to "", "."
    // or ".." names no plain share and is refused, never erased.
    const server = stripTail(share[1])
    const shareName = stripTail(share[2])
    if (!server || !shareName || server === "." || server === ".."
      || shareName === "." || shareName === ".."
      || server.includes(":") || shareName.includes(":"))
      return null
    rest = (share[3] || "").replace(/^\\/, "")
    const admin = /^([A-Za-z])\$$/.exec(shareName)
    const serverKey = server.toLowerCase()
    if (admin && (serverKey === "localhost" || serverKey === "127.0.0.1"
      || (hostname && serverKey === String(hostname).toLowerCase()))) {
      // Admin share on this machine: \\localhost\C$\Users\... is
      // C:\Users\... under another name.
      head = `${admin[1].toUpperCase()}:\\`
    } else {
      head = `\\\\${server}\\${shareName}\\`
    }
  }
  const segments = []
  for (const raw of rest.split("\\")) {
    if (raw === "") continue
    if (raw.includes(":")) return null
    // Dot segments are recognised BEFORE the trailing-dot/space
    // strip, with only trailing spaces removed: Windows strips
    // those, so ". " is "." and ".. " is the parent segment.
    // Stripping dots first turned ".. " into "" and silently
    // erased the parent step (H67-4): the pin
    // "C:\Users\Ali\Sub\Deep\.. \.." names the home folder, but
    // confinement judged "C:\Users\Ali\Sub" instead.
    const dotForm = raw.replace(/ +$/, "")
    if (dotForm === ".") continue
    if (dotForm === "..") { segments.pop(); continue }
    // Windows strips trailing dots and spaces from each segment in
    // the plain (non-extended) form, so "Ali." and "Ali " name the
    // folder "Ali".
    const segment = stripTail(raw)
    // A segment of only dots/spaces that is not "." or ".." above
    // ("...", ".. .", ". .", spaces only) strips to nothing; what
    // folder it names is not provable from the string, so refuse
    // the whole path instead of erasing the segment and judging a
    // different folder.
    if (segment === "") return null
    segments.push(segment)
  }
  return head + segments.join("\\")
}

/**
 * Folders below the filesystem root, or null when no plain folder
 * depth is provable. The root itself is not a folder: on Windows
 * the drive letter ("C:\evil" is one folder deep, not two) and
 * the UNC server/share ("\\server\share\evil" is one folder
 * deep, not three) never count, so an alias resolving to a
 * shallow folder is refused exactly like the plain spelling
 * (bug hunt cycle 51, H49-4). Windows alias spellings fold first
 * (canonicalWindowsPath); device/stream, relative, drive-relative
 * and driveless forms return null and are refused, never guessed.
 */
export function foldersBelowFilesystemRoot(value, platform,
  { hostname = null } = {}) {
  if (typeof value !== "string" || !value) return null
  if (platform === "win32") {
    const canonical = canonicalWindowsPath(value, { hostname })
    if (canonical === null
      || (!/^[A-Za-z]:\\/.test(canonical)
        && !/^\\\\[^\\]+\\[^\\]+/.test(canonical)))
      return null
    const resolved = win32.resolve(canonical)
    const { root } = win32.parse(resolved)
    return resolved.slice(root.length).split(win32.sep)
      .filter(Boolean).length
  }
  if (!posix.isAbsolute(value)) return null
  const resolved = posix.resolve(value)
  return resolved.slice(posix.parse(resolved).root.length)
    .split(posix.sep).filter(Boolean).length
}
