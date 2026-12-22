import { mkdir, chmod, lstat, realpath, rm, open, rename, unlink, readdir } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve, dirname, basename } from "node:path"
import { randomUUID } from "node:crypto"
import { siteById } from "./sites.mjs"
import { absoluteEnvPath, renameAtomic } from "./local-text.mjs"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function newProfileId() { return randomUUID() }
export function validProfileId(id) { return typeof id === "string" && UUID.test(id) }
// MaxRouter rename: MAXROUTER_BROWSER_DIR supersedes
// MULTIVERSE_BROWSER_DIR (either pins the root, new name wins) and the
// default root moved to ~/.local/share/maxrouter/browser. An existing
// legacy root keeps being used in place when the new root does not yet
// exist, so signed-in profiles/cookies are preserved exactly where they
// are and never moved under a possibly running browser; fresh installs
// get the new root. Once the new root exists it is authoritative.
export function profileRoot(env = process.env, home = env.HOME || env.USERPROFILE || homedir()) {
  const pinned = env.MAXROUTER_BROWSER_DIR || env.MULTIVERSE_BROWSER_DIR
  if (pinned) return resolve(absoluteEnvPath(pinned,
    "MAXROUTER_BROWSER_DIR/MULTIVERSE_BROWSER_DIR"))
  const base = absoluteEnvPath(home, "HOME/USERPROFILE")
  const current = join(base, ".local", "share", "maxrouter", "browser")
  const legacy = join(base, ".local", "share", "opencode-multiverse-auth", "browser")
  return resolve(!existsSync(current) && existsSync(legacy) ? legacy : current)
}
// Verify one profile directory component, creating it first when
// asked. A pre-existing directory is never trusted as found: on Unix
// it must be owned by this user and is tightened to exactly 0700
// (a loose MAXROUTER_BROWSER_DIR/MULTIVERSE_BROWSER_DIR or an older install's 0755 root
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
export async function profilePath(siteId, id, { root = profileRoot(), create = true } = {}) {
  siteById(siteId)
  if (!validProfileId(id)) throw new Error("INVALID_BROWSER_PROFILE: reconnect through the browser")
  const base = resolve(root)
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
export async function readPreservedMappingProfile(siteId, { root = profileRoot() } = {}) {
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
export async function rememberPreservedMappingProfile(siteId, id, { root = profileRoot() } = {}) {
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
export async function forgetPreservedMappingProfile(siteId, { root = profileRoot(), deleteProfile = false } = {}) {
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
export async function profileDirState(siteId, id, { root = profileRoot() } = {}) {
  let target
  try { target = await profilePath(siteId, id, { root, create: false }) }
  catch (error) { if (error?.code === "ENOENT") return "absent"; throw error }
  const entries = await readdir(target)
  return entries.length === 0 ? "empty" : "nonempty"
}
