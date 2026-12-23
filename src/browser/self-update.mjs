// Extension self-update, native-host side.
//
// Reality check: an unpacked (Load unpacked) extension cannot use
// Chrome Web Store silent updates. The strongest honest route is:
// the extension popup asks, over the existing native-messaging
// bridge, and this module — running in the native host, which knows
// the exact install folder it was started from — checks the pinned
// GitHub repository's latest release, downloads the release tarball
// and SBOM, verifies both SHA-256 digests against the GitHub API
// asset digests, extracts with a traversal/symlink-proof parser,
// atomically replaces the package files in place with a rollback
// backup, and the extension then reloads itself and re-checks.
// Nothing here claims a silent store update, and every future
// release published the same way (tag vX.Y, assets
// maxrouter-X.Y.tgz + sbom.cyclonedx.json) appears in the popup.
//
// Security contract:
// - The repository, API URL and asset URLs are pinned constants,
//   constructed in this file. The extension (and therefore any web
//   page, which cannot reach this bridge at all) can send only the
//   closed {type, requestId} request shape: no URL, version, path
//   or command can ride along.
// - Redirects are followed manually, HTTPS only, to an allowlist
//   of GitHub download hosts, at most 5 hops.
// - Downloads and extraction are size-bounded; the asset size and
//   digest from the API must match the downloaded bytes exactly,
//   and a release without digests is refused, never trusted.
// - The archive may contain only regular files/directories under
//   package/: absolute paths, "..", backslashes, symlinks,
//   hardlinks, devices, duplicates and credential-shaped names
//   refuse the whole archive before anything is written.
// - The extracted package must prove it is MaxRouter at exactly
//   the release version, with the pinned extension manifest key,
//   so the extension ID (and native-host allowlist) survives.
// - Downgrades and same-version "updates" refuse. Files are
//   replaced one by one via temp-file + rename in the target
//   directory; a backup of every replaced/removed file is kept
//   and any mid-apply failure rolls the install back.
// - A symlinked install path component refuses before any write,
//   so an update can never be redirected outside the install
//   folder. Files not in the tarball (node_modules, .git, user
//   files) are never touched; files a previous update installed
//   but the new release dropped are removed (backed up first).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import {
  lstat, mkdir, open, readdir, readFile, realpath, rename, rm,
  stat, writeFile
} from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { gunzipSync } from "node:zlib"
import { EXISTING_BROWSER_EXTENSION_KEY } from "./existing-browser.mjs"

export const SELF_UPDATE_REPO = "ali-shortcuts/maxrouter"
const RELEASE_API_URL =
  `https://api.github.com/repos/${SELF_UPDATE_REPO}/releases/latest`
const DOWNLOAD_HOSTS = new Set([
  "github.com", "api.github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com"
])
export const SELF_UPDATE_LIMITS = Object.freeze({
  tarballBytes: 32 * 1024 * 1024,
  sbomBytes: 4 * 1024 * 1024,
  apiBytes: 1024 * 1024,
  archiveEntries: 5000,
  extractedBytes: 64 * 1024 * 1024,
  fileBytes: 32 * 1024 * 1024,
  redirects: 5,
  checkTimeoutMs: 30_000,
  downloadTimeoutMs: 120_000
})
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/
const DIGEST = /^sha256:[0-9a-f]{64}$/
const fail = (code) => new Error(code)

// Two-number display versions only (owner rule). Package semver
// "0.6.0" displays as "0.6"; a release tag must be exactly "v0.6".
export function parseDisplayVersion(value) {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(
    typeof value === "string" ? value.trim() : "")
  return match
    ? { major: Number(match[1]), minor: Number(match[2]) } : null
}
export function parseReleaseTag(value) {
  const match = /^v(\d+)\.(\d+)$/.exec(
    typeof value === "string" ? value : "")
  return match ? `${match[1]}.${match[2]}` : null
}
export function compareDisplayVersions(a, b) {
  const left = parseDisplayVersion(a)
  const right = parseDisplayVersion(b)
  if (!left || !right) return null
  return Math.sign(left.major - right.major || left.minor - right.minor)
}
const displayOf = (value) => {
  const parsed = parseDisplayVersion(value)
  return parsed ? `${parsed.major}.${parsed.minor}` : null
}

function pinnedAsset(release, version, name, maxBytes) {
  const asset = Array.isArray(release?.assets)
    ? release.assets.find((entry) => entry?.name === name) : null
  const url = `https://github.com/${SELF_UPDATE_REPO}`
    + `/releases/download/v${version}/${name}`
  if (!asset || asset.browser_download_url !== url
    || !Number.isInteger(asset.size) || asset.size <= 0
    || asset.size > maxBytes)
    throw fail("SELF_UPDATE_RELEASE_INVALID")
  if (typeof asset.digest !== "string" || !DIGEST.test(asset.digest))
    throw fail("SELF_UPDATE_DIGEST_UNAVAILABLE")
  return Object.freeze({ name, size: asset.size, digest: asset.digest, url })
}

// Validate the GitHub "latest release" JSON against the pinned
// shape. Drafts/prereleases, a non-two-number tag, unexpected
// asset names/URLs/sizes, or missing digests all refuse.
export function parseLatestRelease(release, currentVersion) {
  const current = displayOf(currentVersion)
  const latestVersion = parseReleaseTag(release?.tag_name)
  if (!current || !latestVersion || release.draft !== false
    || release.prerelease !== false)
    throw fail("SELF_UPDATE_RELEASE_INVALID")
  const tarball = pinnedAsset(release, latestVersion,
    `maxrouter-${latestVersion}.tgz`, SELF_UPDATE_LIMITS.tarballBytes)
  const sbom = pinnedAsset(release, latestVersion,
    "sbom.cyclonedx.json", SELF_UPDATE_LIMITS.sbomBytes)
  const cmp = compareDisplayVersions(latestVersion, current)
  return Object.freeze({
    state: cmp > 0 ? "update-available"
      : cmp < 0 ? "ahead-of-release" : "up-to-date",
    currentVersion: current, latestVersion, tarball, sbom
  })
}

export function verifyAssetDigest(bytes, digest) {
  if (!Buffer.isBuffer(bytes) || typeof digest !== "string"
    || !DIGEST.test(digest)) return false
  const actual = createHash("sha256").update(bytes).digest()
  const expected = Buffer.from(digest.slice("sha256:".length), "hex")
  return actual.length === expected.length
    && timingSafeEqual(actual, expected)
}

// Closed request shape from the extension: exactly {type,
// requestId}. Anything else (a URL, a version, a path) is refused
// before it can influence the pinned download.
export function validateSelfUpdateRequest(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return null
  if (!["self-update-check", "self-update-apply"].includes(value.type)
    || !REQUEST_ID.test(value.requestId || "")
    || !Object.keys(value).every((key) =>
      ["type", "requestId", "force"].includes(key))
    || (value.force !== undefined && typeof value.force !== "boolean")
    || (value.type === "self-update-apply" && value.force !== undefined))
    return null
  return Object.freeze({ type: value.type, requestId: value.requestId,
    ...(value.force ? { force: true } : {}) })
}

async function fetchBounded(fetchImpl, url, maxBytes, timeoutMs) {
  let current = url
  for (let hop = 0; hop <= SELF_UPDATE_LIMITS.redirects; hop++) {
    const target = new URL(current)
    if (target.protocol !== "https:" || !DOWNLOAD_HOSTS.has(target.hostname))
      throw fail("SELF_UPDATE_DOWNLOAD_REFUSED")
    let response
    try {
      response = await fetchImpl(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "maxrouter-self-update"
        }
      })
    } catch { throw fail("SELF_UPDATE_CHECK_FAILED") }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location")
      if (!location) throw fail("SELF_UPDATE_CHECK_FAILED")
      current = new URL(location, current).href
      continue
    }
    if (!response.ok) {
      // Unauthenticated GitHub API quota is per-IP (60/hour): name
      // it precisely instead of blaming the connection. The check
      // cache below keeps normal use far under the quota.
      if ((response.status === 403 || response.status === 429)
        && response.headers.get("x-ratelimit-remaining") === "0")
        throw fail("SELF_UPDATE_RATE_LIMITED")
      throw fail("SELF_UPDATE_CHECK_FAILED")
    }
    const declared = Number(response.headers.get("content-length"))
    if (Number.isFinite(declared) && declared > maxBytes)
      throw fail("SELF_UPDATE_DOWNLOAD_TOO_LARGE")
    const chunks = []
    let total = 0
    try {
      for await (const chunk of response.body) {
        total += chunk.length
        if (total > maxBytes) throw fail("SELF_UPDATE_DOWNLOAD_TOO_LARGE")
        chunks.push(Buffer.from(chunk))
      }
    } catch (error) {
      if (error?.message === "SELF_UPDATE_DOWNLOAD_TOO_LARGE") throw error
      throw fail("SELF_UPDATE_CHECK_FAILED")
    }
    return Buffer.concat(chunks)
  }
  throw fail("SELF_UPDATE_CHECK_FAILED")
}

async function fetchLatestRelease(fetchImpl, currentVersion) {
  const body = await fetchBounded(fetchImpl, RELEASE_API_URL,
    SELF_UPDATE_LIMITS.apiBytes, SELF_UPDATE_LIMITS.checkTimeoutMs)
  let release
  try { release = JSON.parse(body.toString("utf8")) }
  catch { throw fail("SELF_UPDATE_RELEASE_INVALID") }
  return parseLatestRelease(release, currentVersion)
}

async function downloadAsset(fetchImpl, asset, maxBytes) {
  const bytes = await fetchBounded(fetchImpl, asset.url, maxBytes,
    SELF_UPDATE_LIMITS.downloadTimeoutMs)
  if (bytes.length !== asset.size)
    throw fail("SELF_UPDATE_DIGEST_MISMATCH")
  if (!verifyAssetDigest(bytes, asset.digest))
    throw fail("SELF_UPDATE_DIGEST_MISMATCH")
  return bytes
}

// --- Safe tar.gz extraction (in memory; nothing hits disk until
// the whole archive has been validated). -------------------------
const CREDENTIAL_NAME =
  /(^|\/)(\.env(\..*)?|\.npmrc|[^/]*\.(pem|key|p12|pfx|token)|id_(rsa|ed25519)[^/]*|[^/]*(credential|secret)[^/]*)$/i
function validateEntryPath(path) {
  if (typeof path !== "string" || !path || path.length > 512
    || path.includes("\\") || path.includes("\0")
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.startsWith("/") || /^[A-Za-z]:/.test(path))
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  const segments = path.split("/")
  if (segments[0] !== "package" || segments.length < 2
    || segments.some((segment) => !segment || segment === "."
      || segment === ".."))
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  if (CREDENTIAL_NAME.test(path)
    || segments.includes("node_modules") || segments.includes(".git"))
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  return path
}
function tarNumber(field) {
  // Octal ASCII, or GNU base-256 for large values (high bit set).
  if (field[0] & 0x80) {
    let value = field[0] & 0x7f
    for (let i = 1; i < field.length; i++) value = value * 256 + field[i]
    return value
  }
  const text = field.toString("ascii").replace(/\0.*$/, "").trim()
  if (!/^[0-7]*$/.test(text)) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  return text ? Number.parseInt(text, 8) : 0
}
const tarText = (field) =>
  field.toString("utf8").replace(/\0.*$/, "")

export function parseTarGz(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length
    || bytes.length > SELF_UPDATE_LIMITS.tarballBytes)
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  let tar
  try {
    tar = gunzipSync(bytes, {
      maxOutputLength: SELF_UPDATE_LIMITS.extractedBytes
        + SELF_UPDATE_LIMITS.archiveEntries * 1024
    })
  } catch { throw fail("SELF_UPDATE_ARCHIVE_INVALID") }
  const files = []
  const seen = new Set()
  let total = 0
  let pendingPath = null
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    // Header checksum: sum of all bytes with the checksum field
    // read as spaces; a corrupt header refuses the archive.
    let checksum = 0
    for (let i = 0; i < 512; i++)
      checksum += i >= 148 && i < 156 ? 0x20 : header[i]
    if (tarNumber(header.subarray(148, 156)) !== checksum)
      throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    const size = tarNumber(header.subarray(124, 136))
    if (!Number.isSafeInteger(size) || size < 0
      || size > SELF_UPDATE_LIMITS.fileBytes)
      throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    const data = tar.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / 512) * 512
    const typeflag = String.fromCharCode(header[156])
    const prefix = tarText(header.subarray(345, 500))
    const name = (prefix ? `${prefix}/` : "")
      + tarText(header.subarray(0, 100))
    if (typeflag === "L") { // GNU long name for the next entry
      pendingPath = data.toString("utf8").replace(/\0.*$/, "")
      continue
    }
    if (typeflag === "x") { // pax extended header: path= override
      const text = data.toString("utf8")
      const match = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(`\n${text}`)
      pendingPath = match ? match[1] : pendingPath
      continue
    }
    if (typeflag === "g") continue // pax global header: no paths
    const path = validateEntryPath(
      (pendingPath ?? name).replace(/\/$/, ""))
    pendingPath = null
    if (typeflag === "5") continue // directory: created on demand
    // Regular files only. Symlinks ("2"), hardlinks ("1"), devices,
    // fifos and anything else refuse the whole archive.
    if (typeflag !== "0" && typeflag !== "\0")
      throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    const key = path.toLowerCase()
    if (seen.has(key)) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    seen.add(key)
    total += size
    if (files.length >= SELF_UPDATE_LIMITS.archiveEntries
      || total > SELF_UPDATE_LIMITS.extractedBytes)
      throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    files.push(Object.freeze({ path, data: Buffer.from(data) }))
  }
  if (!files.length) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  return Object.freeze(files)
}

// The extracted tree must prove it is this package at exactly the
// release version, with the pinned extension identity, before a
// single byte of the install is touched.
function validatePackageFiles(files, toVersion) {
  const byPath = new Map(files.map((file) => [file.path, file.data]))
  const required = [
    "package/package.json", "package/extension/manifest.json",
    "package/extension/background.js",
    "package/bin/maxrouter-native-host.mjs"
  ]
  if (required.some((path) => !byPath.has(path)))
    throw fail("SELF_UPDATE_PACKAGE_INVALID")
  let pkg, manifest
  try {
    pkg = JSON.parse(byPath.get("package/package.json").toString("utf8"))
    manifest = JSON.parse(
      byPath.get("package/extension/manifest.json").toString("utf8"))
  } catch { throw fail("SELF_UPDATE_PACKAGE_INVALID") }
  if (pkg.name !== "maxrouter"
    || displayOf(pkg.version) !== toVersion
    || manifest.version !== toVersion
    || manifest.key !== EXISTING_BROWSER_EXTENSION_KEY
    || manifest.manifest_version !== 3)
    throw fail("SELF_UPDATE_PACKAGE_INVALID")
}

// --- Apply with backup + rollback. -------------------------------
async function readInstallVersion(installRoot) {
  try {
    const pkg = JSON.parse(await readFile(
      join(installRoot, "package.json"), "utf8"))
    const manifest = JSON.parse(await readFile(
      join(installRoot, "extension", "manifest.json"), "utf8"))
    const version = displayOf(pkg.version)
    if (pkg.name !== "maxrouter" || !version
      || manifest.key !== EXISTING_BROWSER_EXTENSION_KEY)
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    return version
  } catch (error) {
    if (error?.message === "SELF_UPDATE_INSTALL_INVALID") throw error
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  }
}
// Every existing component of a target path inside the install
// root must be a real directory/file, never a symlink: otherwise
// the rename could land outside the install folder.
async function preflightTarget(installRoot, relPath) {
  const segments = relPath.split("/")
  let current = installRoot
  for (let i = 0; i < segments.length; i++) {
    current = join(current, segments[i])
    let info
    try { info = await lstat(current) }
    catch (error) {
      if (error?.code === "ENOENT") return "absent"
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    }
    if (info.isSymbolicLink())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    if (i < segments.length - 1 && !info.isDirectory())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    if (i === segments.length - 1 && !info.isFile())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
  }
  return "present"
}
async function writeAtomically(target, data) {
  const temp = join(dirname(target),
    `.maxrouter-update-${randomBytes(6).toString("hex")}.tmp`)
  try {
    const handle = await open(temp,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL
        | (fsConstants.O_NOFOLLOW || 0), 0o644)
    try { await handle.writeFile(data) }
    finally { await handle.close() }
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}
async function readInstalledState(stateDir) {
  try {
    const state = JSON.parse(await readFile(
      join(stateDir, "installed-files.json"), "utf8"))
    if (Array.isArray(state?.files)
      && state.files.every((file) => typeof file === "string"
        && !file.includes("..") && !file.startsWith("/")))
      return state.files
  } catch {}
  return []
}

export async function applyExtractedUpdate({
  installRoot, stateDir, files, fromVersion, toVersion,
  onFileApplied = null
}) {
  validatePackageFiles(files, toVersion)
  const root = await realpath(resolve(installRoot))
    .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
  const relFiles = files.map((file) => ({
    rel: file.path.replace(/^package\//, ""), data: file.data
  }))
  const newRels = new Set(relFiles.map((file) => file.rel))
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const stateInfo = await lstat(stateDir).catch(() => null)
  if (!stateInfo?.isDirectory() || stateInfo.isSymbolicLink())
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  const previousFiles = await readInstalledState(stateDir)
  const removals = previousFiles.filter((rel) => !newRels.has(rel))
  // Preflight every target before the first write.
  const presence = new Map()
  for (const { rel } of relFiles)
    presence.set(rel, await preflightTarget(root, rel))
  for (const rel of removals)
    presence.set(rel, await preflightTarget(root, rel))
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const backupName = `backup-${fromVersion}-${stamp}`
  const backupDir = join(stateDir, backupName)
  await mkdir(backupDir, { recursive: true, mode: 0o700 })
  const replaced = [], added = [], removed = []
  const backupOne = async (rel) => {
    const target = join(backupDir, ...rel.split("/"))
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await writeFile(target, await readFile(join(root, ...rel.split("/"))),
      { mode: 0o600 })
  }
  try {
    for (const { rel, data } of relFiles) {
      const target = join(root, ...rel.split("/"))
      await mkdir(dirname(target), { recursive: true })
      if (presence.get(rel) === "present") {
        await backupOne(rel)
        replaced.push(rel)
      } else added.push(rel)
      await writeAtomically(target, data)
      if (onFileApplied) await onFileApplied(rel)
    }
    for (const rel of removals) {
      if (presence.get(rel) !== "present") continue
      await backupOne(rel)
      removed.push(rel)
      await rm(join(root, ...rel.split("/")))
    }
  } catch (error) {
    // Roll back: restore replaced/removed from backup, delete
    // added. A rollback failure is reported distinctly and the
    // backup directory is left in place for manual recovery.
    try {
      for (const rel of [...replaced, ...removed]) {
        const target = join(root, ...rel.split("/"))
        await mkdir(dirname(target), { recursive: true })
        await writeAtomically(target,
          await readFile(join(backupDir, ...rel.split("/"))))
      }
      for (const rel of added)
        await rm(join(root, ...rel.split("/")), { force: true })
    } catch { throw fail("SELF_UPDATE_ROLLBACK_FAILED") }
    if (error?.message?.startsWith("SELF_UPDATE_")) throw error
    throw fail("SELF_UPDATE_APPLY_FAILED")
  }
  await writeFile(join(stateDir, "installed-files.json"),
    `${JSON.stringify({ version: toVersion,
      files: [...newRels].sort() }, null, 2)}\n`, { mode: 0o600 })
  await writeFile(join(stateDir, "last-update.json"),
    `${JSON.stringify({ fromVersion, toVersion, backupDir: backupName,
      at: new Date().toISOString(), replaced: replaced.length,
      added: added.length, removed: removed.length }, null, 2)}\n`,
    { mode: 0o600 })
  // Keep only the newest backup; older ones are ours by name
  // pattern inside the state directory and nothing else is pruned.
  for (const entry of await readdir(stateDir).catch(() => []))
    if (entry.startsWith("backup-") && entry !== backupName)
      await rm(join(stateDir, entry), { recursive: true, force: true })
        .catch(() => {})
  return Object.freeze({
    state: "updated", fromVersion, toVersion,
    filesReplaced: replaced.length, filesAdded: added.length,
    filesRemoved: removed.length, backupKept: true
  })
}

// One update at a time across native-host processes: an O_EXCL
// lock file in the state directory; a lock older than 15 minutes
// is stale (its host died mid-update) and is reclaimed.
async function withUpdateLock(stateDir, run) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const lockPath = join(stateDir, "update.lock")
  let handle = null
  for (let attempt = 0; attempt < 2 && !handle; attempt++) {
    try {
      handle = await open(lockPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
        0o600)
    } catch (error) {
      if (error?.code !== "EEXIST") throw fail("SELF_UPDATE_APPLY_FAILED")
      const info = await stat(lockPath).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 15 * 60_000) {
        await rm(lockPath, { force: true })
        continue
      }
      throw fail("SELF_UPDATE_IN_PROGRESS")
    }
  }
  try {
    await handle.writeFile(`${process.pid}\n`)
    return await run()
  } finally {
    await handle.close().catch(() => {})
    await rm(lockPath, { force: true }).catch(() => {})
  }
}

const CHECK_CACHE_TTL_MS = 6 * 60 * 60_000
async function readCheckCache(stateDir, currentVersion) {
  try {
    const cache = JSON.parse(await readFile(
      join(stateDir, "last-check.json"), "utf8"))
    if (cache?.currentVersion === currentVersion
      && displayOf(cache.latestVersion)
      && ["update-available", "up-to-date", "ahead-of-release"]
        .includes(cache.state)
      && Number.isFinite(cache.at)
      && Date.now() - cache.at < CHECK_CACHE_TTL_MS
      && cache.at <= Date.now())
      return { state: cache.state, currentVersion,
        latestVersion: cache.latestVersion }
  } catch {}
  return null
}
async function writeCheckCache(stateDir, result) {
  try {
    await mkdir(stateDir, { recursive: true, mode: 0o700 })
    await writeFile(join(stateDir, "last-check.json"),
      `${JSON.stringify({ ...result, at: Date.now() })}\n`,
      { mode: 0o600 })
  } catch {}
}

// Entry point for the native host. Never throws: every failure is
// a precise coded state the popup can show verbatim. The reply
// carries versions and counts only — no paths, URLs or digests.
export async function handleSelfUpdateRequest(message, {
  installRoot, stateDir, fetchImpl = fetch
} = {}) {
  const request = validateSelfUpdateRequest(message)
  const requestId = typeof message?.requestId === "string"
    ? message.requestId : "invalid"
  if (!request)
    return Object.freeze({ requestId, ok: false,
      error: "SELF_UPDATE_REQUEST_INVALID" })
  try {
    const currentVersion = await readInstallVersion(installRoot)
    if (request.type === "self-update-check") {
      // Serve a fresh-enough cached check: the worker restarts
      // often and the unauthenticated GitHub API quota is
      // 60 requests/hour per IP. Apply never uses the cache.
      const cached = request.force ? null
        : await readCheckCache(stateDir, currentVersion)
      if (cached) return Object.freeze({ requestId, ok: true, ...cached })
      const release = await fetchLatestRelease(fetchImpl, currentVersion)
      const result = { state: release.state,
        currentVersion: release.currentVersion,
        latestVersion: release.latestVersion }
      await writeCheckCache(stateDir, result)
      return Object.freeze({ requestId, ok: true, ...result })
    }
    return await withUpdateLock(stateDir, async () => {
      // Re-read inside the lock: another host may have just updated.
      const fromVersion = await readInstallVersion(installRoot)
      const release = await fetchLatestRelease(fetchImpl, fromVersion)
      if (release.state !== "update-available")
        throw fail("SELF_UPDATE_NOT_NEWER")
      const tarball = await downloadAsset(fetchImpl, release.tarball,
        SELF_UPDATE_LIMITS.tarballBytes)
      const sbom = await downloadAsset(fetchImpl, release.sbom,
        SELF_UPDATE_LIMITS.sbomBytes)
      const files = parseTarGz(tarball)
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion, toVersion: release.latestVersion
      })
      // Keep the verified SBOM beside the backup record.
      await writeFile(join(stateDir, "sbom.cyclonedx.json"), sbom,
        { mode: 0o600 }).catch(() => {})
      return Object.freeze({ requestId, ok: true, ...result })
    })
  } catch (error) {
    const code = /^SELF_UPDATE_[A-Z_]+$/.test(error?.message || "")
      ? error.message : "SELF_UPDATE_FAILED"
    return Object.freeze({ requestId, ok: false, error: code })
  }
}
