// Local atomic registry writes. A committed rename must never be reported as
// a failed save merely because releasing its lock failed: callers might then
// remove the profile now referenced by the registry. No credential transport.
import * as fs from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { localFileTrustIssues, trustIssueRefuses, renameAtomic } from "./local-text.mjs"
import { acquireFileLock, releaseFileLock } from "./file-lock.mjs"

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
// Exact lock errors (cycle 74 H73-4): code plus innerStage/nextStep
// naming why the registry lock blocked the write and what to do.
function lockError(kind, innerStage, detail, nextStep) {
  const code = kind === "busy"
    ? "BROWSER_CONNECTIONS_BUSY" : "BROWSER_CONNECTIONS_UNAVAILABLE"
  const error = new Error(`${code}: ${detail}`)
  error.code = code
  error.innerStage = innerStage
  error.nextStep = nextStep
  return error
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
  // Symlinked immediate parent (P8): mkdir through it would
  // create/write wherever the link points and the leaf check
  // below would pass on the target. Refuse before creating
  // anything; deeper ancestors are the owner's layout.
  const parentStat = await io.lstat(dirname(dir)).catch(() => null)
  if (parentStat?.isSymbolicLink())
    throw new Error("BROWSER_CONNECTIONS_UNTRUSTED: connections parent directory is a symlink; nothing was written")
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
  const lock = await acquireFileLock(file, io, lockError)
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
    if (await releaseFileLock(file, io, lock)) cleanupPending = true
  }
  // Only reached after rename succeeded. Earlier errors keep their original
  // outcome even when cleanup also fails; they never trigger another write.
  return { cleanupPending }
}
