import { mkdir, chmod, lstat, realpath, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { siteById } from "./sites.mjs"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function newProfileId() { return randomUUID() }
export function validProfileId(id) { return typeof id === "string" && UUID.test(id) }
export function profileRoot() {
  return resolve(process.env.MULTIVERSE_BROWSER_DIR || join(homedir(), ".local", "share", "opencode-multiverse-auth", "browser"))
}
async function privateDirectory(path) {
  const created = await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== resolve(path)) throw new Error("UNSAFE_BROWSER_PROFILE_DIRECTORY")
  // Only tighten directories this plugin created; never chmod a
  // pre-existing (possibly shared) directory the user pointed us at.
  if (created && process.platform !== "win32") await chmod(path, 0o700)
}
export async function profilePath(siteId, id, { root = profileRoot(), create = true } = {}) {
  siteById(siteId)
  if (!validProfileId(id)) throw new Error("INVALID_BROWSER_PROFILE: reconnect through the browser")
  const base = resolve(root)
  const site = join(base, siteId)
  const target = join(site, id)
  if (create) {
    await privateDirectory(base)
    await privateDirectory(site)
    await privateDirectory(target)
  }
  // No symlinks at any profile component, including a symlinked root ancestor.
  if (await realpath(base) !== base || await realpath(site) !== site || await realpath(target) !== target) {
    throw new Error("UNSAFE_BROWSER_PROFILE_DIRECTORY")
  }
  return target
}
export async function removeProfile(siteId, id) {
  // Idempotent cleanup: a missing profile is already removed.
  let target
  try { target = await profilePath(siteId, id, { create: false }) }
  catch (error) { if (error?.code === "ENOENT") return; throw error }
  await rm(target, { recursive: true, force: true })
}
