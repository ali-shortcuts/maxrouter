// Local atomic registry writes. A committed rename must never be reported as
// a failed save merely because releasing its lock failed: callers might then
// remove the profile now referenced by the registry. No credential transport.
import * as fs from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { localFileTrustIssues, trustIssueRefuses, renameAtomic } from "./local-text.mjs"

const STALE_LOCK_MS = 10 * 60_000
// PID-reuse bound: a crashed writer's PID can be recycled by a live
// unrelated process, which would make the dead-owner check below
// report "alive" forever and deadlock every later write. The lock is
// held only for one short local JSON write, so a lock older than this
// hard bound cannot belong to a live holder and is reclaimed even
// when its recorded PID currently exists.
const HARD_STALE_LOCK_MS = 6 * STALE_LOCK_MS
// Same-process writers queue per file instead of failing BUSY
// against each other: parallel flows in one host (connection save
// racing a model-test claim persist, two account saves) previously
// lost one write to a spurious busy error even though the critical
// section is short and local. Cross-process contention still fails
// closed as BUSY immediately; the caller retries explicitly.
const writeQueues = new Map()
const writeContext = new AsyncLocalStorage()
function serializedWrite(file, operation) {
  const key = resolve(file)
  // A producer re-entering the same file would deadlock on its own
  // queue slot; fail precisely as busy instead of hanging.
  if (writeContext.getStore()?.has(key))
    return Promise.reject(new Error("BROWSER_CONNECTIONS_BUSY"))
  const entry = writeQueues.get(key) ?? { tail: Promise.resolve(), depth: 0 }
  // Bounded queue: a spamming caller fails closed as busy instead
  // of retaining unbounded producer closures.
  if (entry.depth >= 64)
    return Promise.reject(new Error("BROWSER_CONNECTIONS_BUSY"))
  entry.depth++
  const run = entry.tail.catch(() => {}).then(() => {
    const held = new Set(writeContext.getStore() ?? [])
    held.add(key)
    return writeContext.run(held, operation)
  })
  entry.tail = run
  writeQueues.set(key, entry)
  const drained = () => {
    entry.depth--
    if (entry.depth === 0 && writeQueues.get(key) === entry)
      writeQueues.delete(key)
  }
  run.then(drained, drained)
  return run
}
// Remove a lock only if it is still the exact file that was
// verified stale: rename-to-quarantine is atomic (one breaker
// wins), the quarantined inode is re-verified before unlink, and a
// lock that turned out to be a fresh writer's is restored with
// link(), which never overwrites a newer lock. The old
// lstat-then-unlink could delete a fresh lock created in the gap
// by another breaker and let two writers in together.
async function removeStaleLock(file, io, observed) {
  const quarantine = `${file}.lock.${randomUUID()}.stale`
  try { await io.rename(`${file}.lock`, quarantine) } catch { return false }
  let verified = false
  try {
    const stat = await io.lstat(quarantine)
    verified = stat.isFile() && !stat.isSymbolicLink()
      && stat.dev === observed.dev && stat.ino === observed.ino
      && Date.now() - stat.mtimeMs > STALE_LOCK_MS
  } catch { verified = false }
  if (verified) {
    try { await io.unlink(quarantine) } catch { /* already gone */ }
    return true
  }
  try {
    await io.link(quarantine, `${file}.lock`)
    await io.unlink(quarantine)
  } catch { /* displaced lock left quarantined, never deleted */ }
  return false
}
async function acquireLock(file, io) {
  try {
    const handle = await io.open(`${file}.lock`, "wx", 0o600)
    const token = randomUUID()
    // Record ownership so a crashed writer's lock can be told apart from a
    // live one, and so release removes only this writer's lock.
    // Best-effort: an unrecorded lock simply stays fail-closed.
    let recorded = true
    try { await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now(), token })) }
    catch { recorded = false }
    return { handle, token, recorded }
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
      const lockAgeMs = Date.now() - stat.mtimeMs
      const recordedAgeMs = Number.isInteger(owner.at)
        ? Date.now() - owner.at : lockAgeMs
      const hardStale = lockAgeMs > HARD_STALE_LOCK_MS
        && recordedAgeMs > HARD_STALE_LOCK_MS
      if ((hardStale || !alive) && lockAgeMs > STALE_LOCK_MS
        && await removeStaleLock(file, io, stat))
        return acquireLock(file, io)
    } catch {}
    throw new Error("BROWSER_CONNECTIONS_BUSY")
  }
}
export async function persistConnections(file, update, io = fs) {
  return persistLocalJson(file,
    async () => JSON.stringify({ connections: await update() }, null, 2) + "\n",
    io)
}

/**
 * Atomic private JSON write for one local state file (connections,
 * model-test claims): single-writer lock, read/merge inside
 * `produceText` under that lock, temp file 0o600, fsync, rename.
 * A symlinked/foreign/world-writable directory refuses the write.
 * Same-process calls for one file serialize (see writeQueues).
 */
export async function persistLocalJson(file, produceText, io = fs) {
  return serializedWrite(file, () => persistLocalJsonLocked(file, produceText, io))
}
async function persistLocalJsonLocked(file, produceText, io) {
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
    const text = await produceText()
    await io.writeFile(temporary, text, { flag: "wx", mode: 0o600 })
    // Durability: flush the temp file before the atomic rename and the
    // directory after it, best-effort where the platform/io supports it.
    try { const handle = await io.open(temporary, "r"); try { await handle.sync?.() } finally { await handle.close() } } catch {}
    await renameAtomic(temporary, file, { renameImpl: io.rename })
    try { const dir = await io.open(dirname(file), "r"); try { await dir.sync?.() } finally { await dir.close() } } catch {}
  } finally {
    try { await io.unlink(temporary) } catch (error) { if (error.code !== "ENOENT") cleanupPending = true }
    let closed = false
    try { await lock.handle.close(); closed = true } catch { cleanupPending = true }
    // If close is uncertain, retain the lock rather than letting another
    // writer race a descriptor whose release was not confirmed.
    if (closed) {
      // Remove only our own lock: if the file no longer carries
      // this writer's token it belongs to another writer and must
      // not be deleted under it.
      // An unrecorded lock (token write failed) cannot be
      // token-verified; it was still created exclusively by this
      // writer and no stale-breaker can reclaim it while this
      // process lives, so release it rather than strand it.
      let ours = lock.recorded ? false : true
      try {
        if (!lock.recorded) throw Object.assign(new Error("skip"),
          { code: "ENOENT" })
        const stat = await io.lstat(`${file}.lock`)
        ours = stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096
          && JSON.parse(await io.readFile(`${file}.lock`, "utf8"))?.token === lock.token
      } catch (error) {
        if (error?.code === "ENOENT") ours = null
      }
      if (ours === true) {
        try { await io.unlink(`${file}.lock`) } catch (error) { if (error.code !== "ENOENT") cleanupPending = true }
      } else if (ours === false) cleanupPending = true
    }
  }
  // Only reached after rename succeeded. Earlier errors keep their original
  // outcome even when cleanup also fails; they never trigger another write.
  return { cleanupPending }
}
