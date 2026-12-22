// Bound local configuration reads before buffering/decoding. Not a transport.
import { openSync, closeSync, fstatSync, lstatSync, readSync, constants } from "node:fs"
import { rename as fsRename } from "node:fs/promises"
import { dirname, isAbsolute } from "node:path"

// Environment-named local directories (config/profile roots, and the
// home they are derived from) must be absolute: a relative value
// resolves against the host process working directory, so a project
// checkout the host was launched in could supply the browser.json
// (executablePath/selectors) or the profile root merely by being the
// cwd. Same rationale as the absolute-executablePath rule. The
// variable names are named; the value is never echoed.
export function absoluteEnvPath(value, names) {
  if (typeof value !== "string" || !value || !isAbsolute(value)
    || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error(`INVALID_BROWSER_ENV_PATH: ${names} must be an absolute path; relative paths are refused and the value is not shown`)
  return value
}


/**
 * Atomic replace rename with bounded Windows retry. On Windows,
 * rename-over-existing fails EPERM/EBUSY/EACCES while the target or
 * temp file is briefly held open (a concurrent reader, antivirus
 * scan, search indexer); POSIX rename has no such transient. The
 * retry keeps the same temp->target atomic replace — it never
 * deletes the target first, so a crash mid-retry still leaves
 * either the old or the new complete file. Non-Windows and
 * non-transient errors fail immediately.
 */
export async function renameAtomic(from, to, {
  platform = process.platform, renameImpl = fsRename,
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  const delays = [10, 25, 50, 100, 200, 400]
  for (let attempt = 0; ; attempt++) {
    try { return await renameImpl(from, to) } catch (error) {
      if (platform !== "win32" || attempt >= delays.length
        || !["EPERM", "EBUSY", "EACCES"].includes(error?.code))
        throw error
      await sleepImpl(delays[attempt])
    }
  }
}

// Config-trust verification (reaudit H1). browser.json can name an
// executablePath and selectors, so it is code-adjacent. Precise
// refusal/warning split, on platforms that expose POSIX
// ownership/modes: a config file (current or legacy) is REFUSED
// when it or its directory is a symlink, is owned by a user other
// than the current user (or root, for read-only system locations),
// or is world-writable. Group-writable alone is a doctor WARNING,
// not a refusal: default umasks (0002/0007) create group-writable
// files in the user's own group, so refusing it would break every
// hand-written config while adding little against other local
// users, who are stopped by the world-writable/owner checks. On
// Windows POSIX uid/mode bits say nothing about ACLs, so only
// symlink refusal is enforced there and doctor warns that ACLs are
// not verified. Verification covers the file and its immediate
// directory only; ancestors above that directory are the owner's
// responsibility. Refusal is a fixed code: paths and values are
// never echoed.
const flag = (stat, key) => typeof stat[key] === "function" ? stat[key]() : Boolean(stat[key])
function normalized(stat) {
  if (!stat) return null
  return {
    isFile: flag(stat, "isFile"), isDirectory: flag(stat, "isDirectory"),
    isSymbolicLink: flag(stat, "isSymbolicLink"),
    uid: typeof stat.uid === "number" ? stat.uid : null,
    mode: typeof stat.mode === "number" ? stat.mode : null,
    dev: stat.dev ?? null, ino: stat.ino ?? null
  }
}
export function localFileTrustIssues({
  platform = process.platform,
  uid = typeof process.getuid === "function" ? process.getuid() : null,
  file = null, dir = null
} = {}) {
  const issues = []
  const fileStat = normalized(file), dirStat = normalized(dir)
  if (fileStat?.isSymbolicLink) issues.push("file-symlink")
  if (dirStat?.isSymbolicLink) issues.push("dir-symlink")
  if (platform === "win32") return issues
  const foreign = (stat) => stat && uid !== null && stat.uid !== null
    && stat.uid !== uid && stat.uid !== 0
  if (foreign(fileStat)) issues.push("file-owner")
  if (foreign(dirStat)) issues.push("dir-owner")
  if (fileStat?.mode != null && (fileStat.mode & 0o020) !== 0) issues.push("file-group-writable")
  if (dirStat?.mode != null && (dirStat.mode & 0o020) !== 0) issues.push("dir-group-writable")
  if (fileStat?.mode != null && (fileStat.mode & 0o002) !== 0) issues.push("file-world-writable")
  if (dirStat?.mode != null && (dirStat.mode & 0o002) !== 0) issues.push("dir-world-writable")
  return issues
}
/** Group-writable warns; every other trust issue refuses the read. */
export function trustIssueRefuses(issue) {
  return !issue.endsWith("-group-writable")
}
/** Stat-only trust inspection for doctor; reads no file content. */
export function inspectLocalFileTrust(file, options = {}) {
  let fileStat
  try { fileStat = lstatSync(file) }
  catch (error) {
    if (error.code === "ENOENT") return { exists: false, issues: [], file: null, dir: null }
    return { exists: true, issues: ["file-unreadable"], file: null, dir: null }
  }
  let dirStat = null
  try { dirStat = lstatSync(dirname(file)) } catch { /* reported below */ }
  const issues = localFileTrustIssues({ ...options, file: fileStat, dir: dirStat })
  if (!dirStat) issues.push("dir-unreadable")
  return { exists: true, issues, file: normalized(fileStat), dir: normalized(dirStat) }
}

export function readBoundedLocalText(file, maxBytes, { unreadable, tooLarge, untrusted, noFollow }) {
  // Callers that pass `untrusted` get fail-closed trust verification
  // (browser.json, connections.json, accounts.json); other local
  // files keep the plain bounded read. `noFollow` alone refuses
  // symlinks without mode/owner checks
  // (doctor's presence scan of a file it will not honor).
  let before = null
  if (untrusted || noFollow) {
    const inspection = inspectLocalFileTrust(file)
    if (!inspection.exists) return null
    before = inspection.file
    const refusal = untrusted || unreadable
    if (inspection.issues.some((issue) => issue.endsWith("-symlink"))) throw new Error(refusal)
    if (untrusted && inspection.issues.some(trustIssueRefuses)) throw new Error(untrusted)
    if (!before?.isFile) throw new Error(unreadable)
    if (inspection.dir && !inspection.dir.isDirectory) throw new Error(refusal)
  }
  let descriptor
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK || 0)
      | ((untrusted || noFollow) ? (constants.O_NOFOLLOW || 0) : 0))
  } catch (error) {
    if (error.code === "ENOENT" && !before) return null
    // A swap to a symlink between lstat and open lands here (ELOOP)
    // where O_NOFOLLOW exists; it is a trust refusal, not a read error.
    if ((untrusted || noFollow) && (error.code === "ELOOP" || error.code === "ENOENT"))
      throw new Error(untrusted || unreadable)
    throw new Error(unreadable)
  }
  try {
    const metadata = fstatSync(descriptor)
    if (!metadata.isFile()) throw new Error(unreadable)
    if (untrusted) {
      // Re-verify the opened inode, not just the path checked before:
      // a swapped file must still be owner-trusted and not writable
      // by others, and must be the inode that was inspected.
      const opened = normalized(metadata)
      if (before && (opened.dev !== before.dev || opened.ino !== before.ino))
        throw new Error(untrusted)
      if (localFileTrustIssues({ file: metadata }).some(trustIssueRefuses)) throw new Error(untrusted)
    }
    if (metadata.size > maxBytes) throw new Error(tooLarge)
    const buffer = Buffer.alloc(maxBytes + 1)
    let bytes = 0
    while (bytes < buffer.length) {
      const count = readSync(descriptor, buffer, bytes, buffer.length - bytes, null)
      if (!count) break
      bytes += count
    }
    // Reading one extra byte also detects growth after the metadata check.
    if (bytes > maxBytes) throw new Error(tooLarge)
    return buffer.toString("utf8", 0, bytes)
  } catch (error) {
    throw new Error(error.message === tooLarge || error.message === untrusted
      ? error.message : unreadable)
  } finally { try { closeSync(descriptor) } catch {} }
}
