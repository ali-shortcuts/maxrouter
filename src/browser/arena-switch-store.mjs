// Durable per-profile Arena section-switch snapshot store.
//
// The switcher snapshot is hash-only structural state (section ids,
// phase, hashes; see arena-switcher.mjs snapshot()). It rides in its
// own per-profile record, never inside a checkpoint: the checkpoint
// schema is strict and has no Arena-switch field, and embedding it
// there would need a reviewed schema change. One record per profile
// hash, so accounts never share switch state and a restart can
// restore exactly the profile that was mid-switch. Restored
// snapshots stay untrusted: ArenaSectionSwitcher.restore clears
// explicit-choice claims and dispatch stays off until the live page
// re-verifies (owner re-authorization rules unchanged).
//
// Fail-closed storage, mirroring CheckpointStore: private 0700
// directories, 0600 files, symlink refusal, atomic rename, bounded
// size, and a corrupt/unsafe record is evidence — it is reported
// with a coded error and never silently reset, repaired or deleted.
import { open, lstat, readFile, rename, rm, chmod } from "node:fs/promises"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { privateDirectory } from "./checkpoint.mjs"
import { profileRoot } from "./profiles.mjs"
import { ArenaSectionSwitcher } from "./arena-switcher.mjs"
import { renameAtomic } from "./local-text.mjs"

export const MAX_ARENA_SWITCH_BYTES = 16_000
const PROFILE_HASH = /^[a-f0-9]{64}$/

export function arenaSwitchStoreError(code, detail) {
  const error = new Error(`${code}: ${detail}`)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    automaticRetry: { value: false, configurable: true }
  })
  return error
}
const invalid = (detail) =>
  arenaSwitchStoreError("BROWSER_ARENA_SWITCH_RECORD_INVALID", detail)

// Full structural validation through the switcher's own restore
// rules (integrity, version fields, phase coherence) with a dummy
// driver that is never called: construction/restore touch no page.
// Fixture snapshots validate as fixture; the runtime restore still
// refuses a fixture/production mismatch for its own mode.
const validationDriver = Object.freeze({
  observe: async () => { throw invalid("validation driver never observes") },
  activateSection: async () => {
    throw invalid("validation driver never activates")
  }
})
export function validateArenaSwitchSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object"
      || Array.isArray(snapshot))
    throw invalid("arena switch snapshot must be an object")
  try {
    ArenaSectionSwitcher.restore(snapshot,
      { driver: validationDriver, fixture: snapshot.fixture === true })
  } catch (error) {
    throw invalid(`arena switch snapshot refused: ${
      String(error?.message ?? error).slice(0, 200)}`)
  }
  return snapshot
}

// In-process mutex per record path, shared across store instances.
const inProcessLocks = new Map()
async function withLock(key, fn) {
  const prior = inProcessLocks.get(key) ?? Promise.resolve()
  let release
  const gate = new Promise((resolveGate) => { release = resolveGate })
  const chain = prior.then(() => gate)
  inProcessLocks.set(key, chain)
  await prior
  try { return await fn() } finally {
    release()
    if (inProcessLocks.get(key) === chain) inProcessLocks.delete(key)
  }
}

export class ArenaSwitchStore {
  constructor({ root = profileRoot() } = {}) {
    this.root = resolve(root)
  }
  directory() { return join(this.root, "arena-switch") }
  pathFor(profileHash) {
    if (typeof profileHash !== "string" || !PROFILE_HASH.test(profileHash))
      throw invalid("profileHash must be a SHA-256 hash")
    return join(this.directory(), `${profileHash}.json`)
  }
  async #verifyDirectories({ create = false } = {}) {
    await privateDirectory(this.root, { create })
    await privateDirectory(this.directory(), { create })
  }
  // Persist one profile's snapshot atomically. A newer snapshot
  // replaces the older one for the same profile only; other
  // profiles' records are never touched.
  async save(profileHash, snapshot) {
    const target = this.pathFor(profileHash)
    validateArenaSwitchSnapshot(snapshot)
    const text = JSON.stringify(snapshot)
    if (Buffer.byteLength(text, "utf8") > MAX_ARENA_SWITCH_BYTES)
      throw invalid(
        `arena switch record exceeds the ${MAX_ARENA_SWITCH_BYTES}-byte bound`)
    return withLock(target, async () => {
      await this.#verifyDirectories({ create: true })
      const temp = join(this.directory(),
        `.${profileHash}.${process.pid}.${randomUUID()}.tmp`)
      try {
        const handle = await open(temp, "wx", 0o600)
        try {
          await handle.writeFile(text, "utf8")
          await handle.sync()
        } finally { await handle.close() }
        await renameAtomic(temp, target, { renameImpl: rename })
        try {
          const dirHandle = await open(this.directory(), "r")
          try { await dirHandle.sync() } finally { await dirHandle.close() }
        } catch { /* rename already succeeded */ }
      } catch (error) {
        await rm(temp, { force: true }).catch(() => {})
        throw error
      }
      return snapshot
    })
  }
  // Load one profile's snapshot, or null when none was ever saved.
  // Corrupt, oversized, symlinked or non-regular records throw a
  // coded error and are left exactly as found.
  async load(profileHash) {
    const target = this.pathFor(profileHash)
    return withLock(target, async () => {
      try { await this.#verifyDirectories({ create: false }) }
      catch (error) {
        if (error?.code === "ENOENT") return null
        throw error
      }
      let stat
      try { stat = await lstat(target) }
      catch (error) {
        if (error?.code === "ENOENT") return null
        throw error
      }
      if (!stat.isFile() || stat.isSymbolicLink())
        throw arenaSwitchStoreError("BROWSER_ARENA_SWITCH_RECORD_UNSAFE",
          "arena switch record is a symlink or not a regular file; "
          + "it was not read, trusted or deleted")
      if (typeof process.getuid === "function"
          && stat.uid !== process.getuid())
        throw arenaSwitchStoreError("BROWSER_ARENA_SWITCH_RECORD_UNSAFE",
          "arena switch record is owned by another user; it was not read")
      if (stat.size > MAX_ARENA_SWITCH_BYTES)
        throw invalid("arena switch record exceeds the size bound; "
          + "it was not read, trusted or deleted")
      if (process.platform !== "win32" && (stat.mode & 0o7777) !== 0o600) {
        try { await chmod(target, 0o600) }
        catch {
          throw arenaSwitchStoreError("BROWSER_ARENA_SWITCH_RECORD_UNSAFE",
            "arena switch record permissions could not be tightened "
            + "to 0600; fix them locally")
        }
        stat = await lstat(target)
        if (!stat.isFile() || stat.isSymbolicLink()
            || (stat.mode & 0o7777) !== 0o600)
          throw arenaSwitchStoreError("BROWSER_ARENA_SWITCH_RECORD_UNSAFE",
            "arena switch record permissions are not 0600 after "
            + "tightening; fix them locally")
      }
      let parsed
      try { parsed = JSON.parse(await readFile(target, "utf8")) }
      catch {
        throw invalid("arena switch record is not valid JSON; "
          + "it was not reset, repaired or deleted")
      }
      return validateArenaSwitchSnapshot(parsed)
    })
  }
}
