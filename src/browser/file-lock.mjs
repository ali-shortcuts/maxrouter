// Shared single-writer file lock for the local JSON registries
// (connections/model-test claims via connection-store.mjs, accounts
// via accounts.mjs). Cycle 74 H73-4: the old acquisition created the
// lock file empty with open("wx") and recorded the owner afterwards,
// so a crash (or a failed owner write) in between stranded an empty
// or corrupt lock; recovery then failed JSON.parse before any age
// check and every later registry write stayed BUSY forever.
//
// Acquisition now never creates an empty/corrupt lock: the complete
// owner record is written to a unique candidate file first and then
// hard-linked into place, which is atomic and never overwrites an
// existing lock. A pre-existing empty/corrupt lock (stranded by an
// older build) is reclaimed only past the hard-stale bound, when it
// provably cannot belong to a live holder; anything younger, live,
// unreadable or untrusted stays fail-closed with an exact
// code/innerStage/nextStep. No credential transport.
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"

export const STALE_LOCK_MS = 10 * 60_000
// PID-reuse bound: a crashed writer's PID can be recycled by a live
// unrelated process, which would make the dead-owner check report
// "alive" forever and deadlock every later write. The lock is held
// only for one short local JSON write, so a lock older than this
// hard bound cannot belong to a live holder and is reclaimed even
// when its recorded PID currently exists — and likewise when it
// records no usable owner at all (empty/corrupt), where age past
// this bound is the only proof available.
export const HARD_STALE_LOCK_MS = 6 * STALE_LOCK_MS
const MAX_LOCK_BYTES = 4096
const MAX_ACQUIRE_ATTEMPTS = 8
// Removal-claim lease (H81-7): a claim older than this is treated as
// abandoned by a crashed remover and may be cleared by the next
// remover; the original remover aborts if its own claim has aged
// past this bound before it unlinks, so clearing an expired claim
// can never let that remover delete a fresh lock afterwards.
const CLAIM_TTL_MS = STALE_LOCK_MS

const ageText = (ageMs) => ageMs < 60_000
  ? "under a minute"
  : `about ${Math.max(1, Math.round(ageMs / 60_000))} minute(s)`

// Remove a lock only if it is still the exact file that was verified
// stale, without ever displacing a fresh holder (H81-7). The old
// quarantine-rename reclaim could rename a FRESH lock aside (created
// by another breaker after the stale one was removed), fail to
// restore it because a third writer had already created its lock,
// and leave two holders in the critical section at once.
//
// Removal now goes through a claim link instead: the remover
// hard-links the lock inode to a timestamped claim name (the lock
// name itself never moves, so no fresh lock can be created while
// the observed lock is still in place), verifies the claimed inode
// is exactly the observed stale file, and only the OLDEST live
// claim may unlink the lock name; every other remover withdraws its
// claim and reports busy. A remover that linked a fresh lock by
// mistake simply unlinks its claim name, leaving that holder sole
// owner. Release uses the same claim protocol, so a hard-stale
// holder releasing late cannot unlink a successor's fresh lock
// either. Participants that do not speak this protocol (an older
// build renaming the lock aside, or manual deletion) remain a
// documented residual: they can still displace a holder.
function parseClaimName(file, name) {
  const prefix = `${basename(file)}.lock.`
  const suffix = ".stale-claim"
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) return null
  const middle = name.slice(prefix.length, -suffix.length)
  const dot = middle.indexOf(".")
  if (dot <= 0) return null
  const ts = Number(middle.slice(0, dot))
  const id = middle.slice(dot + 1)
  if (!Number.isInteger(ts) || ts <= 0 || !/^[0-9a-f-]{36}$/.test(id))
    return null
  return { name, ts, id }
}

async function listClaims(file, io) {
  if (typeof io.readdir !== "function") return null
  const dir = dirname(file) || "."
  let names
  try { names = await io.readdir(dir) } catch { return null }
  return names
    .map((name) => parseClaimName(file, name))
    .filter(Boolean)
    .map((claim) => ({ ...claim, path: join(dir, claim.name) }))
    .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1))
}

// Claim the right to remove the observed lock. Returns
// { claim, ts } for the winning remover, "blocked" when another
// live claim is older, "mismatch" when the lock is no longer the
// observed file, and "gone" when it vanished. The claim name is
// always withdrawn on a non-winning outcome.
async function claimRemoval(file, io, observed, { token, minAgeMs, recordedAt }) {
  const ts = Date.now()
  const claim = `${file}.lock.${ts}.${randomUUID()}.stale-claim`
  try { await io.link(`${file}.lock`, claim) }
  catch (error) { return error?.code === "ENOENT" ? "gone" : "mismatch" }
  const withdraw = async (outcome) => {
    try { await io.unlink(claim) } catch { /* already gone */ }
    return outcome
  }
  try {
    const stat = await io.lstat(claim)
    const now = Date.now()
    // Age proof: the file mtime, or -- when the mtime is implausibly
    // in the future (clock skew / restored backup) and therefore
    // proves nothing -- the owner's recorded time past the hard
    // bound (beyond-cap H81 lower: a dead owner's future-mtime lock
    // otherwise bricked every later write until that future date).
    const ageProven = minAgeMs === null
      || now - stat.mtimeMs > minAgeMs
      || (stat.mtimeMs > now + 60_000 && recordedAt !== null
        && now - recordedAt > HARD_STALE_LOCK_MS)
    let verified = stat.isFile() && !stat.isSymbolicLink()
      && stat.dev === observed.dev && stat.ino === observed.ino
      && stat.size === observed.size && ageProven
    if (verified && token !== null) {
      const owner = JSON.parse(await io.readFile(claim, "utf8"))
      verified = owner?.token === token
    }
    if (!verified) return withdraw("mismatch")
    const claims = await listClaims(file, io)
    if (claims === null) return withdraw("blocked")
    const live = []
    for (const other of claims) {
      if (other.path !== claim && now - other.ts > CLAIM_TTL_MS) {
        // Abandoned claim from a crashed remover. Its owner aborts
        // on the TTL check below if it ever resumes, so clearing
        // the name cannot resurrect it as a second remover.
        try { await io.unlink(other.path) } catch { /* already gone */ }
      } else live.push(other)
    }
    if (live.length === 0 || live[0].path !== claim)
      return withdraw("blocked")
    // The lock name must still be the observed inode: a participant
    // outside this protocol may have swapped it despite our claim.
    const current = await io.lstat(`${file}.lock`)
    if (current.dev !== observed.dev || current.ino !== observed.ino)
      return withdraw("mismatch")
    if (Date.now() - ts > CLAIM_TTL_MS) return withdraw("blocked")
    return { claim, ts }
  } catch { return withdraw("mismatch") }
}

// Unlink the lock name under a winning claim, then the claim name.
// Aborts (withdrawing the claim) if the claim aged past its lease
// while this process was paused, so an expired-and-cleared claim
// never deletes a successor's fresh lock.
async function removeClaimedLock(file, io, { claim, ts }) {
  if (Date.now() - ts > CLAIM_TTL_MS) {
    try { await io.unlink(claim) } catch { /* already gone */ }
    return false
  }
  let removed = false
  try { await io.unlink(`${file}.lock`); removed = true }
  catch (error) { removed = error?.code === "ENOENT" }
  try { await io.unlink(claim) } catch { /* already gone */ }
  return removed
}

// Reclaim a provably stale lock. Returns true when removed,
// "blocked" when another remover holds the older claim, and false
// when the lock changed under inspection.
async function removeStaleLock(file, io, observed, minAgeMs, token, recordedAt = null) {
  const claimed = await claimRemoval(file, io, observed,
    { token, minAgeMs, recordedAt })
  if (typeof claimed === "string")
    return claimed === "blocked" ? "blocked" : false
  return removeClaimedLock(file, io, claimed)
}

// One atomic creation attempt. Returns the held lock, or null when a
// lock already exists and must be examined. Throws the caller's
// unavailable error when no lock could be created at all; in that
// case no (empty/corrupt) lock file is left behind.
async function tryCreateLock(file, io, makeError) {
  const token = randomUUID()
  const candidate = `${file}.lock.${token}.candidate`
  let handle
  try { handle = await io.open(candidate, "wx", 0o600) }
  catch {
    throw makeError("unavailable", "registry-lock-create",
      "the registry lock could not be created; nothing was written",
      "check local directory permissions and disk space, then retry")
  }
  const discard = async () => {
    try { await handle.close() } catch { /* already closed */ }
    try { await io.unlink(candidate) } catch { /* already gone */ }
  }
  try {
    const payload = JSON.stringify({ pid: process.pid, at: Date.now(), token })
    // A wrapped handle without writeFile (test doubles) falls back to
    // writing the exclusively-created candidate by path; the payload
    // is complete before the lock name ever exists either way.
    if (typeof handle.writeFile === "function") await handle.writeFile(payload)
    else await io.writeFile(candidate, payload)
    // Best-effort durability so a power loss cannot resurrect the
    // linked lock as an empty file where the platform supports it.
    try { await handle.sync?.() } catch { /* best effort */ }
  } catch {
    await discard()
    throw makeError("unavailable", "registry-lock-create",
      "the registry lock owner record could not be written; no lock was taken and nothing was written",
      "check local directory permissions and disk space, then retry")
  }
  try {
    // link() is the atomic publish: it fails with EEXIST instead of
    // overwriting, so the lock name only ever appears complete.
    await io.link(candidate, `${file}.lock`)
  } catch (error) {
    await discard()
    if (error?.code === "EEXIST") return null
    throw makeError("unavailable", "registry-lock-create",
      "the registry lock could not be published atomically; no lock was taken and nothing was written",
      "check that the config directory is on a local filesystem that supports hard links, plus permissions and disk space, then retry")
  }
  // The candidate name is now a second name for the held lock inode;
  // drop it, remembering it for release if this unlink fails.
  let candidateLeft = candidate
  try { await io.unlink(candidate); candidateLeft = null } catch { /* release retries */ }
  return { handle, token, recorded: true, candidate: candidateLeft }
}

// Examine an existing lock. Returns true when a provably stale lock
// was reclaimed and creation should be retried; throws the caller's
// busy error with the exact reason otherwise. Returns false only
// when the lock vanished in the race and creation should be retried.
async function examineExistingLock(file, io, makeError) {
  let stat
  try { stat = await io.lstat(`${file}.lock`) }
  catch (error) {
    if (error?.code === "ENOENT") return false
    throw makeError("busy", "registry-lock-untrusted",
      "the registry lock exists but could not be inspected, so its owner cannot be proven dead; nothing was written",
      "check local directory permissions, then retry; remove the lock file manually only after verifying no MaxRouter process is writing")
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_LOCK_BYTES)
    throw makeError("busy", "registry-lock-untrusted",
      "the registry lock is not a small regular file (symlink, directory or oversized), so it was not followed or removed; nothing was written",
      "verify no MaxRouter process is writing, remove the lock entry manually, then retry")
  const lockAgeMs = Date.now() - stat.mtimeMs
  // An mtime implausibly in the future (clock skew, restored
  // backup) proves nothing about age: it must neither keep a
  // provably dead owner's lock alive until that future date nor
  // be reported as a negative age.
  const mtimeFuture = stat.mtimeMs > Date.now() + 60_000
  let owner = null
  try { owner = JSON.parse(await io.readFile(`${file}.lock`, "utf8")) }
  catch { owner = null }
  const pidValid = Number.isInteger(owner?.pid)
    && owner.pid > 1 && owner.pid <= 2_147_483_647
  // A usable owner record also needs a sane recorded time: a future
  // or non-integer "at" is corrupt/forged, so the record proves
  // nothing about liveness and only the hard age bound can reclaim.
  const atValid = Number.isInteger(owner?.at)
    && owner.at > 0 && owner.at <= Date.now() + 60_000
  if (!pidValid || !atValid) {
    // Empty/corrupt lock: no owner proof exists. Past the hard-stale
    // bound it cannot belong to a live holder (one short JSON write)
    // and is reclaimed; younger it may be a live older-build writer
    // between creating and recording its lock, so it stays busy.
    if (lockAgeMs > HARD_STALE_LOCK_MS) {
      const removed = await removeStaleLock(file, io, stat, HARD_STALE_LOCK_MS, null)
      if (removed === true) return true
      throw makeError("busy", "registry-lock-corrupt",
        removed === "blocked"
          ? "an empty or corrupt registry lock older than 60 minutes is already being reclaimed by another process; nothing was written"
          : "an empty or corrupt registry lock older than 60 minutes could not be reclaimed because it changed during inspection; nothing was written",
        "retry; if it persists, verify no MaxRouter process is writing and remove the lock file manually")
    }
    if (mtimeFuture)
      throw makeError("busy", "registry-lock-corrupt",
        "the registry lock is empty or corrupt and its timestamp is in the future, so its age cannot be proven and a live writer cannot be ruled out; nothing was written",
        "verify no MaxRouter process is writing, remove the lock file manually, then retry")
    throw makeError("busy", "registry-lock-corrupt",
      `the registry lock is empty or corrupt and ${ageText(Math.max(0, lockAgeMs))} old, so a live writer cannot be ruled out yet; nothing was written`,
      "wait and retry; an empty or corrupt lock is reclaimed automatically once it is over 60 minutes old, or remove it manually only after verifying no MaxRouter process is writing")
  }
  let alive = true
  try { process.kill(owner.pid, 0) }
  catch (killError) { alive = killError?.code === "EPERM" }
  const recordedAgeMs = Date.now() - owner.at
  const hardStale = recordedAgeMs > HARD_STALE_LOCK_MS
    && (lockAgeMs > HARD_STALE_LOCK_MS || mtimeFuture)
  if ((hardStale || !alive) && (lockAgeMs > STALE_LOCK_MS || mtimeFuture)
    && (!mtimeFuture || hardStale)) {
    const token = typeof owner.token === "string" ? owner.token : null
    const removed = await removeStaleLock(file, io, stat, STALE_LOCK_MS, token, owner.at)
    if (removed === true) return true
    throw makeError("busy", "registry-lock-held",
      removed === "blocked"
        ? "a provably stale registry lock is already being reclaimed by another process; nothing was written"
        : "a provably stale registry lock changed during reclaim, so another writer may now hold it; nothing was written",
      "retry; the current holder releases the lock when its write finishes, and an abandoned reclaim claim expires after 10 minutes")
  }
  if (alive)
    throw makeError("busy", "registry-lock-held",
      mtimeFuture
        ? `another MaxRouter process (pid ${owner.pid}) holds the registry lock and its timestamp is in the future, so its age cannot be proven; nothing was written`
        : `another MaxRouter process (pid ${owner.pid}) holds the registry lock, ${ageText(Math.max(0, lockAgeMs))} old; nothing was written`,
      "wait for that write to finish and retry; a lock over 60 minutes old is reclaimed automatically")
  throw makeError("busy", "registry-lock-held",
    mtimeFuture
      ? `the registry lock owner (pid ${owner.pid}) is gone but its timestamp is in the future and its recorded time is only ${ageText(Math.max(0, recordedAgeMs))} old, so staleness is not proven yet; nothing was written`
      : `the registry lock owner (pid ${owner.pid}) is gone but the lock is only ${ageText(Math.max(0, lockAgeMs))} old, so staleness is not proven yet; nothing was written`,
    "wait and retry; a dead owner's lock is reclaimed automatically once it is over 10 minutes old (over 60 minutes by its recorded time when its timestamp is in the future)")
}

/**
 * Acquire the single-writer lock for `file`.
 * `makeError(kind, innerStage, detail, nextStep)` builds the caller's
 * exact error ("busy" | "unavailable"). Cross-process contention
 * fails closed as busy immediately; the caller retries explicitly.
 */
export async function acquireFileLock(file, io, makeError) {
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const lock = await tryCreateLock(file, io, makeError)
    if (lock) return lock
    // Existing lock: reclaim-and-retry only on proof of staleness,
    // otherwise examineExistingLock throws the exact busy error.
    await examineExistingLock(file, io, makeError)
  }
  throw makeError("busy", "registry-lock-held",
    "the registry lock kept changing hands during acquisition; nothing was written",
    "retry; another MaxRouter process is actively writing")
}

/**
 * Release a lock from acquireFileLock. Removes only this writer's
 * lock (token-verified). If closing the descriptor is uncertain the
 * lock is retained rather than letting another writer race a
 * descriptor whose release was not confirmed. Returns true when
 * cleanup is pending (the committed write still stands).
 */
export async function releaseFileLock(file, io, lock) {
  let cleanupPending = false
  if (lock.candidate) {
    try { await io.unlink(lock.candidate) }
    catch (error) { if (error?.code !== "ENOENT") cleanupPending = true }
  }
  let closed = false
  try { await lock.handle.close(); closed = true }
  catch { cleanupPending = true }
  if (!closed) return true
  // A young lock cannot be reclaimed by another participant (the
  // owner pid is alive and neither stale bound is met), so the
  // plain token-verified unlink is safe and keeps the normal path
  // claim-free. An old lock may be mid-reclaim, though: a plain
  // token-check-then-unlink could then delete a successor's fresh
  // lock, so old-lock release goes through the same claim protocol
  // as reclaim (H81-7), retrying briefly while a remover is
  // mid-flight -- it either withdraws (it linked this lock by
  // mistake) or removes this lock itself.
  let stat
  try { stat = await io.lstat(`${file}.lock`) }
  catch (error) {
    if (error?.code !== "ENOENT") cleanupPending = true
    return cleanupPending
  }
  if (!stat.isFile() || stat.isSymbolicLink()
    || stat.size > MAX_LOCK_BYTES) return true
  let owner = null
  try { owner = JSON.parse(await io.readFile(`${file}.lock`, "utf8")) }
  catch { owner = null }
  if (owner?.token !== lock.token) return true
  // H20-10: no young-lock plain-unlink fast path. Token-check
  // then unlink is a TOCTOU: a lock displaced between the check
  // and the unlink (manual removal, an older build's rename, a
  // reclaim racing a long pause) meant the unlink deleted the
  // successor's fresh lock and admitted two writers. Every
  // release goes through the claim protocol below, which links
  // the exact inode first and only unlinks that inode's name.
  for (let attempt = 0; attempt < 80; attempt++) {
    let current
    try { current = await io.lstat(`${file}.lock`) }
    catch (error) {
      if (error?.code !== "ENOENT") cleanupPending = true
      return cleanupPending
    }
    if (!current.isFile() || current.isSymbolicLink()
      || current.size > MAX_LOCK_BYTES) return true
    const claimed = await claimRemoval(file, io, current,
      { token: lock.token, minAgeMs: null, recordedAt: null })
    if (typeof claimed !== "string") {
      if (!await removeClaimedLock(file, io, claimed))
        cleanupPending = true
      return cleanupPending
    }
    if (claimed === "gone") return cleanupPending
    if (claimed === "mismatch") return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return true
  return cleanupPending
}
