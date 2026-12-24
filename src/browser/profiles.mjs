import { mkdir, chmod, lstat, realpath, rm, rmdir, open, rename, unlink, readdir, appendFile, readFile } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { existsSync } from "node:fs"
import { join, resolve, dirname, basename, posix, win32 } from "node:path"
import { randomUUID } from "node:crypto"
import { siteById } from "./sites.mjs"
import { absoluteEnvPath, maxrouterHome, renameAtomic } from "./local-text.mjs"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function newProfileId() { return randomUUID() }
export function validProfileId(id) { return typeof id === "string" && UUID.test(id) }
// MAXROUTER_BROWSER_DIR pins the root; the default root is
// ~/.local/share/maxrouter/browser. Owner
// revision 2026-12-23: paths must become new and everything must be
// registered fresh under the new root, so a legacy-only install is
// migrated once by ensureProfileRootMigrated() (called from the async
// entry points that first touch the root: profilePath, bug-monitor
// append/export, diagnostics append, doctor). Until that migration
// succeeds the legacy root stays authoritative, so signed-in
// profiles/cookies are never orphaned or moved under a running
// browser; once the new root exists it is authoritative.
// The home every root below derives from is the one canonical
// maxrouterHome() rule (USERPROFILE wins on win32, HOME on POSIX) --
// the same rule existing-browser setup, config and uninstall use.
// A stray HOME from Git Bash/MSYS on Windows must not split the
// profile/bug roots away from the token/manifest folders. The
// platform parameter (default: host) decides both the home rule and
// the path separators, so a simulated win32 environment resolves
// exactly as it would on Windows; on the matching host this is
// unchanged.
const pathApiFor = (platform) => platform === "win32" ? win32 : posix
export function profileRoots(env = process.env, home, platform = process.platform) {
  const pathApi = pathApiFor(platform)
  const pinned = env.MAXROUTER_BROWSER_DIR
  if (pinned) return { pinned: pathApi.resolve(absoluteEnvPath(pinned,
    "MAXROUTER_BROWSER_DIR", platform)), current: null, legacy: null }
  const base = absoluteEnvPath(home ?? maxrouterHome(env, platform),
    "HOME/USERPROFILE", platform)
  return {
    pinned: null,
    current: pathApi.resolve(pathApi.join(base, ".local", "share", "maxrouter", "browser")),
    legacy: pathApi.resolve(pathApi.join(base, ".local", "share", "opencode-multiverse-auth", "browser"))
  }
}
export function profileRoot(env = process.env, home, platform = process.platform) {
  const { pinned, current, legacy } = profileRoots(env, home, platform)
  if (pinned) return pinned
  return !existsSync(current) && existsSync(legacy) ? legacy : current
}
// Owner design 2026-12-23: ALL bug-hunter/monitor output for ALL
// sites lives in ONE folder, ~/.local/share/maxrouter/bug-monitor/
// (timeline JSONL, summary JSON, bundle, per-site diagnostics JSONL).
// Nothing bug/log-related is written under browser/diagnostics or
// the legacy root after migration; old diagnostics folders are moved
// out and deleted by ensureProfileRootMigrated().
export function bugMonitorDirectory(env = process.env, home, platform = process.platform) {
  const pathApi = pathApiFor(platform)
  const { pinned, current } = profileRoots(env, home, platform)
  if (pinned) return pathApi.basename(pinned) === "browser"
    ? pathApi.join(pathApi.dirname(pinned), "bug-monitor")
    : pathApi.join(pinned, "diagnostics")
  return pathApi.join(pathApi.dirname(current), "bug-monitor")
}
// Bug folder for an explicit browser root. A root named "browser"
// (the default/pinned layout) keeps bug output in the sibling
// bug-monitor folder; any other explicit root (test fixtures, pinned
// stores) keeps the historical <root>/diagnostics layout.
export function bugDirectoryForRoot(root, platform = process.platform) {
  const pathApi = pathApiFor(platform)
  const resolved = pathApi.resolve(root)
  return pathApi.basename(resolved) === "browser"
    ? pathApi.join(pathApi.dirname(resolved), "bug-monitor")
    : pathApi.join(resolved, "diagnostics")
}
// Sync default bug folder, state-aware for read-only callers: while
// migration is still pending the files physically live in the old
// diagnostics folder and reads must find them there; once migrated
// (or fresh) the single bug-monitor folder is authoritative.
export function activeBugDirectory(env = process.env, home, platform = process.platform) {
  const pathApi = pathApiFor(platform)
  const { pinned, current, legacy } = profileRoots(env, home, platform)
  const target = bugMonitorDirectory(env, home, platform)
  if (existsSync(target)) return target
  const old = pinned
    ? (pathApi.basename(pinned) === "browser"
      ? pathApi.join(pinned, "diagnostics") : null)
    : existsSync(pathApi.join(current, "diagnostics"))
      ? pathApi.join(current, "diagnostics")
    : legacy && existsSync(pathApi.join(legacy, "diagnostics"))
      ? pathApi.join(legacy, "diagnostics") : null
  return old ?? target
}
// Sync, read-only view of which root is active and why. Doctor and
// the bug-bundle surface report this; it creates and moves nothing.
export function profileRootState(env = process.env, home, platform = process.platform) {
  const pathApi = pathApiFor(platform)
  const { pinned, current, legacy } = profileRoots(env, home, platform)
  if (pinned) return { state: "pinned", root: pinned, rootKind: "pinned",
    current: null, legacy: null, legacyExists: false, migrated: false,
    bugMonitorDir: bugMonitorDirectory(env, home, platform),
    bugMonitorState: activeBugDirectory(env, home, platform)
      === bugMonitorDirectory(env, home, platform)
      ? "current" : "legacy-pending-migration" }
  const currentExists = existsSync(current)
  const legacyExists = existsSync(legacy)
  const marker = currentExists
    && existsSync(pathApi.join(current, ".maxrouter-migrated.json"))
  const state = currentExists
    ? (legacyExists ? "both-exist" : marker ? "migrated" : "current")
    : legacyExists ? "legacy-pending-migration" : "fresh"
  const bugDir = bugMonitorDirectory(env, home, platform)
  return { state, root: currentExists || !legacyExists ? current : legacy,
    rootKind: currentExists || !legacyExists ? "current" : "legacy",
    current, legacy, legacyExists, migrated: marker,
    bugMonitorDir: bugDir,
    bugMonitorState: activeBugDirectory(env, home, platform) === bugDir
      ? "current" : "legacy-pending-migration" }
}
// Verify one profile directory component, creating it first when
// asked. A pre-existing directory is never trusted as found: on Unix
// it must be owned by this user and is tightened to exactly 0700
// (a loose MAXROUTER_BROWSER_DIR or an older install's 0755 root
// would otherwise expose live account sessions to other local
// users); if it cannot be tightened, fail precisely instead of
// launching a browser into it. Symlinks and non-directories are
// refused. On Windows POSIX modes/ownership do not describe ACLs:
// nothing is set or verified there, and the owner must apply
// user-only ACLs (SECURITY.md; doctor warns about this limit).
async function privateDirectory(path, { create = true } = {}) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 })
  const unsafe = (detail) => new Error(`UNSAFE_BROWSER_PROFILE_DIRECTORY: ${detail}`)
  let stat = await lstat(path)
  // Windows realpath expands 8.3 short names / drive casing, so a
  // literal compare against resolve() false-positives on ordinary
  // temp/profile paths. Canonicalise the parent the same way and
  // compare case-insensitively; a junction/symlink component itself
  // is still refused by isSymbolicLink above and by the parent-
  // canonical mismatch (its realpath leaves the parent).
  const canonical = await realpath(path)
  const expected = process.platform === "win32"
    ? join(await realpath(dirname(resolve(path))), basename(resolve(path)))
    : resolve(path)
  const samePath = process.platform === "win32"
    ? canonical.toLowerCase() === expected.toLowerCase()
    : canonical === expected
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath)
    throw unsafe("profile directory is a symlink or not a directory; move it aside and reconnect")
  if (process.platform === "win32") return
  if (typeof process.getuid === "function" && stat.uid !== process.getuid())
    throw unsafe("profile directory is owned by another user; point MAXROUTER_BROWSER_DIR at a directory only you own")
  if ((stat.mode & 0o7777) !== 0o700) {
    try { await chmod(path, 0o700) }
    catch { throw unsafe("profile directory permissions could not be tightened to 0700; fix them locally or choose another MAXROUTER_BROWSER_DIR") }
    stat = await lstat(path)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o7777) !== 0o700)
      throw unsafe("profile directory permissions are not 0700 after tightening; fix them locally or choose another MAXROUTER_BROWSER_DIR")
  }
}
const MIGRATION_MARKER = ".maxrouter-migrated.json"
const MIGRATION_LOCK = ".maxrouter-browser-migration.lock"
const MIGRATION_LOCK_STALE_MS = 10 * 60_000
// A Chromium user-data-dir holds SingletonLock/Cookie/Socket entries
// while its browser runs. Profiles live at <root>/<site>/<uuid>, so a
// bounded scan finds a running isolated browser without walking the
// whole profile tree.
async function browserRunningUnder(root, depth = 0) {
  let entries
  try { entries = await readdir(root, { withFileTypes: true }) }
  catch { return false }
  for (const entry of entries) {
    if (entry.name.startsWith("Singleton")) return true
    if (depth < 3 && entry.isDirectory() && !entry.isSymbolicLink()
      && await browserRunningUnder(join(root, entry.name), depth + 1))
      return true
  }
  return false
}
// One-time legacy -> current root migration (owner revision
// 2026-12-23). Rename, never copy: both roots share the
// ~/.local/share parent, so the move is atomic on one filesystem and
// profiles, diagnostics, checkpoints and account state arrive
// together, byte for byte. Refusals are precise states, not throws,
// and leave the legacy root authoritative and untouched: a running
// isolated browser, another process already migrating, a symlinked
// or foreign-owned legacy root, or a failed rename (locked files on
// Windows). The next entry-point call retries. Idempotent: once the
// current root exists this is a read-only state report. An env pin
// is never migrated.
const BUG_FILE = /^(maxrouter-bugs\.jsonl|maxrouter-bugs-summary\.json|maxrouter-bug-bundle\.json|[a-z0-9][a-z0-9-]*\.jsonl|\.maxrouter-(bugs|diagnostics)\.lock(\..*\.stale)?|\..*\.tmp)$/
// Move every known bug/log file from one old diagnostics folder into
// the single bug-monitor folder, verify, then delete the old folder
// (owner order 2026-12-23: old bug/log paths cleaned out; browser
// profiles/cookies are never touched here). JSONL timelines merge by
// append when the target already has the file, so no event is lost;
// derived summary/bundle keep the target copy. Symlinked files or
// folders are refused and left in place, named by the returned code.
async function migrateBugFilesFrom(sourceDir, targetDir) {
  let entries
  try {
    await privateDirectory(sourceDir, { create: false })
    entries = await readdir(sourceDir, { withFileTypes: true })
  } catch (error) {
    if (error?.code === "ENOENT") return { moved: 0, code: null }
    return { moved: 0, code: "UNSAFE_BROWSER_PROFILE_DIRECTORY" }
  }
  await privateDirectory(dirname(targetDir))
  await privateDirectory(targetDir)
  let moved = 0
  for (const entry of entries) {
    if (!BUG_FILE.test(entry.name)) continue
    const source = join(sourceDir, entry.name)
    const target = join(targetDir, entry.name)
    const stat = await lstat(source).catch(() => null)
    if (!stat?.isFile() || stat.isSymbolicLink())
      return { moved, code: "UNSAFE_BROWSER_PROFILE_DIRECTORY" }
    const existing = await lstat(target).catch(() => null)
    try {
      if (!existing) await rename(source, target)
      else if (entry.name.endsWith(".jsonl")) {
        const text = await readFile(source, "utf8")
        if (text) await appendFile(target, text.endsWith("\n") ? text : `${text}\n`)
        await unlink(source)
      } else await unlink(source) // derived file: target copy wins
    } catch {
      return { moved, code: "BROWSER_PROFILE_MIGRATION_FAILED" }
    }
    // Verify the file really landed before counting the move.
    const landed = await lstat(target).catch(() => null)
    if (!landed?.isFile() || landed.isSymbolicLink())
      return { moved, code: "BROWSER_PROFILE_MIGRATION_FAILED" }
    moved++
  }
  // Delete the old diagnostics folder once only unknown entries (if
  // any) remain; unknown owner files are never deleted.
  const remaining = await readdir(sourceDir).catch(() => [])
  if (remaining.length === 0) await rmdir(sourceDir).catch(() => {})
  return { moved, code: null, folderRemoved: remaining.length === 0 }
}
const CONFIG_FILES = new Set(["browser.json", "connections.json",
  "accounts.json", "model-test-claims.json", "existing-browser.token",
  "com.maxrouter.browser.json", "maxrouter-native-host.bat",
  "maxrouter-native-host.sh", "maxrouter-existing-browser.reg"])
// Move known config files from a previous config folder into the one
// root (~/.local/share/maxrouter/config/), merging browser.json
// sites and connections.json entries (target wins), then delete the
// old folder when only known files were in it. Unknown owner files
// are never deleted. Symlinks refused and left in place.
async function migrateConfigFilesFrom(sourceDir, targetDir) {
  let entries
  try {
    await privateDirectory(sourceDir, { create: false })
    entries = await readdir(sourceDir, { withFileTypes: true })
  } catch (error) {
    if (error?.code === "ENOENT") return { moved: 0, code: null }
    return { moved: 0, code: "UNSAFE_BROWSER_PROFILE_DIRECTORY" }
  }
  await privateDirectory(dirname(targetDir))
  await privateDirectory(targetDir)
  let moved = 0
  for (const entry of entries) {
    const source = join(sourceDir, entry.name)
    const target = join(targetDir, entry.name)
    if (entry.name === "updates" && entry.isDirectory()
      && !entry.isSymbolicLink()) {
      const inner = await migrateConfigFilesFrom(source, target)
      moved += inner.moved
      if (inner.code) return { moved, code: inner.code }
      continue
    }
    if (!CONFIG_FILES.has(entry.name) && dirname(sourceDir).endsWith("config")
      && !/\.(json|tmp)$/.test(entry.name)) continue
    if (!CONFIG_FILES.has(entry.name)
      && !basename(sourceDir).includes("updates")) continue
    const stat = await lstat(source).catch(() => null)
    if (!stat?.isFile() || stat.isSymbolicLink())
      return { moved, code: "UNSAFE_BROWSER_PROFILE_DIRECTORY" }
    const existing = await lstat(target).catch(() => null)
    try {
      if (!existing) await rename(source, target)
      else if (entry.name === "browser.json" || entry.name === "connections.json") {
        const key = entry.name === "browser.json" ? "sites" : "connections"
        const oldData = JSON.parse(await readFile(source, "utf8"))
        const newData = JSON.parse(await readFile(target, "utf8"))
        const merged = { ...newData,
          [key]: { ...(oldData?.[key] ?? {}), ...(newData?.[key] ?? {}) } }
        const handle = await open(target, "w", 0o600)
        try { await handle.writeFile(`${JSON.stringify(merged, null, 2)}\n`) }
        finally { await handle.close() }
        await unlink(source)
      } else await unlink(source)
    } catch {
      return { moved, code: "BROWSER_PROFILE_MIGRATION_FAILED" }
    }
    moved++
  }
  const remaining = await readdir(sourceDir).catch(() => [])
  if (remaining.length === 0) await rmdir(sourceDir).catch(() => {})
  return { moved, code: null }
}
export async function ensureProfileRootMigrated(
  { env = process.env, platform = process.platform,
    home = maxrouterHome(env, platform) } = {}) {
  const before = profileRootState(env, home, platform)
  const { pinned, current, legacy } = profileRoots(env, home, platform)
  const bugTarget = bugMonitorDirectory(env, home, platform)
  const bugSources = pinned
    ? (basename(pinned) === "browser" ? [join(pinned, "diagnostics")] : [])
    : [join(current, "diagnostics"),
       ...(legacy ? [join(legacy, "diagnostics")] : [])]
  const bugPending = bugSources.some((dir) => existsSync(dir))
  const configPinned = Boolean(env.MAXROUTER_CONFIG_DIR)
  const configTarget = configPinned ? null
    : join(absoluteEnvPath(home, "HOME/USERPROFILE"),
      ".local", "share", "maxrouter", "config")
  // Newer previous folder first: JSON merges keep the target, so
  // previous wins over legacy and the root config wins over both.
  const configSources = configPinned ? [] : [
    join(absoluteEnvPath(home, "HOME/USERPROFILE"), ".config", "maxrouter"),
    join(absoluteEnvPath(home, "HOME/USERPROFILE"),
      ".config", "opencode-multiverse-auth")]
  const configPending = configSources.some((dir) => existsSync(dir))
  if (before.state !== "legacy-pending-migration" && !bugPending
    && !configPending)
    return { ...before, migratedNow: false, bugFilesMoved: 0,
      configFilesMoved: 0, code: null }
  const shareDir = pinned ? dirname(pinned) : dirname(dirname(legacy))
  await mkdir(shareDir, { recursive: true, mode: 0o700 })
  const lockPath = join(shareDir, MIGRATION_LOCK)
  let lock = null
  const acquire = async () => {
    try {
      lock = await open(lockPath, "wx", 0o600)
      await lock.writeFile(`${JSON.stringify(
        { pid: process.pid, at: new Date().toISOString() })}\n`)
      return true
    } catch (error) {
      if (error?.code !== "EEXIST") throw error
      return false
    }
  }
  try {
    if (!await acquire()) {
      // A crashed migrator must not pin the legacy root forever.
      const stat = await lstat(lockPath).catch(() => null)
      if (!stat || stat.isSymbolicLink()
        || Date.now() - stat.mtimeMs < MIGRATION_LOCK_STALE_MS
        || !await unlink(lockPath).then(acquire, () => false))
        return { ...before, migratedNow: false, bugFilesMoved: 0,
          state: "migration-in-progress",
          code: "BROWSER_PROFILE_MIGRATION_IN_PROGRESS" }
    }
    let migratedNow = false
    // Re-check under the lock: another process may have finished.
    if (profileRootState(env, home, platform).state === "legacy-pending-migration") {
      try { await privateDirectory(legacy, { create: false }) }
      catch {
        return { ...before, migratedNow: false, bugFilesMoved: 0,
          state: "legacy-unsafe",
          code: "UNSAFE_BROWSER_PROFILE_DIRECTORY" }
      }
      if (await browserRunningUnder(legacy))
        return { ...before, migratedNow: false, bugFilesMoved: 0,
          state: "migration-blocked-browser-running",
          code: "BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING" }
      await privateDirectory(dirname(current))
      try { await rename(legacy, current) }
      catch {
        return { ...before, migratedNow: false, bugFilesMoved: 0,
          state: "migration-failed",
          code: "BROWSER_PROFILE_MIGRATION_FAILED" }
      }
      migratedNow = true
      await privateDirectory(current)
      // Drop the now-empty legacy parent so nothing named
      // opencode-multiverse-auth remains; non-empty is left as found.
      await rmdir(dirname(legacy)).catch(() => {})
      // Marker proves migrated-vs-fresh for doctor; best-effort only.
      try {
        const handle = await open(join(current, MIGRATION_MARKER), "wx", 0o600)
        try {
          await handle.writeFile(`${JSON.stringify({ version: 1,
            from: "opencode-multiverse-auth",
            at: new Date().toISOString() })}\n`)
        } finally { await handle.close() }
      } catch { /* marker is evidence, not the migration itself */ }
    }
    // Bug/log files: from whichever old diagnostics folders exist
    // now (legacy, or the new browser root from a pre-bug-monitor
    // install) into the single bug-monitor folder, old folders
    // deleted. Profiles/cookies are never touched by this step.
    let bugFilesMoved = 0, bugCode = null
    for (const source of bugSources) {
      if (!existsSync(source)) continue
      const result = await migrateBugFilesFrom(source, bugTarget)
      bugFilesMoved += result.moved
      if (result.code) { bugCode = result.code; break }
    }
    if (!pinned && legacy && !existsSync(legacy))
      await rmdir(dirname(legacy)).catch(() => {})
    let configFilesMoved = 0
    if (!bugCode && configTarget) {
      for (const source of configSources) {
        if (!existsSync(source)) continue
        const result = await migrateConfigFilesFrom(source, configTarget)
        configFilesMoved += result.moved
        if (result.code) { bugCode = result.code; break }
      }
    }
    return { ...profileRootState(env, home, platform), migratedNow,
      bugFilesMoved, configFilesMoved, code: bugCode }
  } finally {
    if (lock) {
      await lock.close().catch(() => {})
      await unlink(lockPath).catch(() => {})
    }
  }
}
// Resolve the root for an async entry point: an explicit root is the
// caller's (tests, pinned stores) and is never migrated; the default
// root migrates first when it still can.
async function resolvedRoot(root) {
  if (root !== undefined) return resolve(root)
  return (await ensureProfileRootMigrated()).root
}
export async function profilePath(siteId, id, { root, create = true } = {}) {
  siteById(siteId)
  if (!validProfileId(id)) throw new Error("INVALID_BROWSER_PROFILE: reconnect through the browser")
  const base = await resolvedRoot(root)
  const site = join(base, siteId)
  const target = join(site, id)
  // Verification runs on the reuse path too: an existing profile is
  // where the live session actually is.
  await privateDirectory(base, { create })
  await privateDirectory(site, { create })
  await privateDirectory(target, { create })
  return target
}
export async function removeProfile(siteId, id) {
  // Idempotent cleanup: a missing profile is already removed.
  let target
  try { target = await profilePath(siteId, id, { create: false }) }
  catch (error) { if (error?.code === "ENOENT") return; throw error }
  await rm(target, { recursive: true, force: true })
}

// Preserved mapping profile (reverify 2026-12-21): while a site's
// chat map is missing, Connect/Observe keeps the isolated profile so
// the owner does not sign in from zero every time — but it used to
// be orphaned: the next Connect minted a fresh profile and the
// preserved session was never reused, only accumulated. The marker
// below names the one preserved profile per site so the next
// mapping-required Connect reuses it. It holds only the profile
// UUID (the same identifier the host credential carries), in the
// private site directory, owner-only, never a symlink target.
// Deletion is explicit only: forgetPreservedMappingProfile (CLI
// `maxrouter forget <site> --mapping-profile --confirm`) removes
// the marker and, on request, the profile itself.
const mappingMarkerPath = (siteId, root) => {
  siteById(siteId)
  return join(resolve(root), siteId, "mapping-profile.json")
}
export async function readPreservedMappingProfile(siteId, { root: givenRoot } = {}) {
  const root = await resolvedRoot(givenRoot)
  const marker = mappingMarkerPath(siteId, root)
  // Verify the directory chain before reading through it: a
  // symlinked site directory must not redirect the marker read.
  try {
    await privateDirectory(resolve(root), { create: false })
    await privateDirectory(dirname(marker), { create: false })
  } catch { return null }
  let text
  try {
    const stat = await lstat(marker)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return null
    const handle = await open(marker,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0))
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.size > 4096) return null
      text = await handle.readFile("utf8")
    } finally { await handle.close() }
  } catch { return null }
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || Object.keys(parsed).some((key) => key !== "profileId" && key !== "version")
    || parsed.version !== 1 || !validProfileId(parsed.profileId)) return null
  // A marker naming a deleted profile is never reused (and never
  // recreates it silently as an empty signed-out profile).
  try { await profilePath(siteId, parsed.profileId, { root, create: false }) }
  catch { return null }
  return parsed.profileId
}
export async function rememberPreservedMappingProfile(siteId, id, { root: givenRoot } = {}) {
  const root = await resolvedRoot(givenRoot)
  if (!validProfileId(id)) throw new Error("INVALID_BROWSER_PROFILE: reconnect through the browser")
  const marker = mappingMarkerPath(siteId, root)
  await privateDirectory(resolve(root))
  await privateDirectory(dirname(marker))
  try {
    const stat = await lstat(marker)
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error("UNSAFE_BROWSER_PROFILE_DIRECTORY: mapping profile marker is a symlink or not a file; move it aside and reconnect")
  } catch (error) { if (error?.code !== "ENOENT") throw error }
  const temporary = join(dirname(marker), `.mapping-profile.${randomUUID()}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try { await handle.writeFile(`${JSON.stringify({ version: 1, profileId: id })}\n`) }
    finally { await handle.close() }
    await renameAtomic(temporary, marker, { renameImpl: rename })
  } catch (error) {
    try { await unlink(temporary) } catch { /* already gone */ }
    throw error
  }
}
export async function forgetPreservedMappingProfile(siteId, { root: givenRoot, deleteProfile = false } = {}) {
  const root = await resolvedRoot(givenRoot)
  const id = await readPreservedMappingProfile(siteId, { root })
  // Never unlink through an unverified directory: a symlinked site
  // directory would redirect the delete onto another location's
  // mapping-profile.json. A missing root/site directory means there
  // is no marker to forget.
  try {
    await privateDirectory(resolve(root), { create: false })
    await privateDirectory(dirname(mappingMarkerPath(siteId, root)),
      { create: false })
  } catch (error) {
    if (error?.code === "ENOENT") return id
    throw error
  }
  try { await unlink(mappingMarkerPath(siteId, root)) }
  catch (error) { if (error?.code !== "ENOENT") throw error }
  if (deleteProfile && id) {
    let target
    try { target = await profilePath(siteId, id, { root, create: false }) }
    catch (error) { if (error?.code !== "ENOENT") throw error }
    if (target) await rm(target, { recursive: true, force: true })
  }
  return id
}

// Read-only freshness probe for bound cookie import: never creates
// anything. Symlink/owner/mode discipline is profilePath's.
export async function profileDirState(siteId, id, { root: givenRoot } = {}) {
  const root = await resolvedRoot(givenRoot)
  let target
  try { target = await profilePath(siteId, id, { root, create: false }) }
  catch (error) { if (error?.code === "ENOENT") return "absent"; throw error }
  const entries = await readdir(target)
  return entries.length === 0 ? "empty" : "nonempty"
}
