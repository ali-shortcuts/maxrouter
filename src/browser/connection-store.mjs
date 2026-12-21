// Local atomic registry writes. A committed rename must never be reported as
// a failed save merely because releasing its lock failed: callers might then
// remove the profile now referenced by the registry. No credential transport.
import * as fs from "node:fs/promises"
import { dirname } from "node:path"
import { randomUUID } from "node:crypto"
import { localFileTrustIssues, trustIssueRefuses } from "./local-text.mjs"

const STALE_LOCK_MS = 10 * 60_000
async function acquireLock(file, io) {
  try {
    const lock = await io.open(`${file}.lock`, "wx", 0o600)
    // Record ownership so a crashed writer's lock can be told apart from a
    // live one. Best-effort: an unrecorded lock simply stays fail-closed.
    try { await lock.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() })) } catch {}
    return lock
  } catch (error) {
    if (error?.code !== "EEXIST") throw new Error("BROWSER_CONNECTIONS_UNAVAILABLE: check local directory permissions and disk space")
    // Recover only a provably stale lock: old mtime AND a dead owner PID.
    // Anything else (fresh, live owner, unreadable) stays busy fail-closed.
    try {
      // A planted lock must not be followed or read unbounded: only a
      // small regular non-symlink lock file can prove staleness.
      const stat = await io.lstat(`${file}.lock`)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096)
        throw new Error("BROWSER_CONNECTIONS_BUSY")
      const owner = JSON.parse(await io.readFile(`${file}.lock`, "utf8"))
      if (!Number.isInteger(owner?.pid) || owner.pid <= 1 || owner.pid > 2_147_483_647)
        throw new Error("BROWSER_CONNECTIONS_BUSY")
      let alive = true
      try { process.kill(owner.pid, 0) } catch (killError) { alive = killError?.code === "EPERM" }
      if (!alive && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
        await io.unlink(`${file}.lock`)
        return acquireLock(file, io)
      }
    } catch {}
    throw new Error("BROWSER_CONNECTIONS_BUSY")
  }
}
export async function persistConnections(file, update, io = fs) {
  const dir = dirname(file)
  try { await io.mkdir(dir, { recursive: true, mode: 0o700 }) }
  catch { throw new Error("BROWSER_CONNECTIONS_UNAVAILABLE: check local directory permissions and disk space") }
  // Never write through a symlinked, foreign-owned or world-writable
  // directory: the rename would land wherever the link points, in a
  // directory another local user can swap entries in.
  const dirStat = await io.lstat(dir).catch(() => null)
  if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()
    || localFileTrustIssues({ dir: dirStat }).some(trustIssueRefuses))
    throw new Error("BROWSER_CONNECTIONS_UNTRUSTED: connections directory is a symlink, owned by another user, or world-writable; nothing was written")
  const temporary = `${file}.${randomUUID()}.tmp`
  const lock = await acquireLock(file, io)
  let cleanupPending = false
  try {
    // Read/merge happens under the same single-writer lock as the rename.
    const connections = await update()
    await io.writeFile(temporary, JSON.stringify({ connections }, null, 2) + "\n", { flag: "wx", mode: 0o600 })
    // Durability: flush the temp file before the atomic rename and the
    // directory after it, best-effort where the platform/io supports it.
    try { const handle = await io.open(temporary, "r"); try { await handle.sync?.() } finally { await handle.close() } } catch {}
    await io.rename(temporary, file)
    try { const dir = await io.open(dirname(file), "r"); try { await dir.sync?.() } finally { await dir.close() } } catch {}
  } finally {
    try { await io.unlink(temporary) } catch (error) { if (error.code !== "ENOENT") cleanupPending = true }
    let closed = false
    try { await lock.close(); closed = true } catch { cleanupPending = true }
    // If close is uncertain, retain the lock rather than letting another
    // writer race a descriptor whose release was not confirmed.
    if (closed) {
      try { await io.unlink(`${file}.lock`) } catch (error) { if (error.code !== "ENOENT") cleanupPending = true }
    }
  }
  // Only reached after rename succeeded. Earlier errors keep their original
  // outcome even when cleanup also fails; they never trigger another write.
  return { cleanupPending }
}
