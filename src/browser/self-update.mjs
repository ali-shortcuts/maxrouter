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
  link, lstat, mkdir, open, readdir, readFile, realpath, rm,
  stat, utimes, writeFile
} from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { gunzipSync } from "node:zlib"
import { EXISTING_BROWSER_EXTENSION_KEY } from "./existing-browser.mjs"
import { renameAtomic } from "./local-text.mjs"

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
  // A size mismatch is not a digest mismatch: name it exactly so
  // the popup guidance matches what actually failed.
  if (bytes.length !== asset.size)
    throw fail("SELF_UPDATE_SIZE_MISMATCH")
  if (!verifyAssetDigest(bytes, asset.digest))
    throw fail("SELF_UPDATE_DIGEST_MISMATCH")
  return bytes
}

// The SBOM is not decoration: parse it and bind it to this exact
// release before anything is applied. A digest-verified but
// wrong-package/wrong-version SBOM (release asset mix-up) refuses
// instead of being filed beside the backup unexamined. npm's
// CycloneDX root component carries the package identity in its
// purl/bom-ref (its name field is checkout-directory derived).
export function validateSbom(bytes, toVersion) {
  let sbom
  try { sbom = JSON.parse(Buffer.from(bytes).toString("utf8")) }
  catch { throw fail("SELF_UPDATE_SBOM_INVALID") }
  const component = sbom?.metadata?.component
  const purl = typeof component?.purl === "string" ? component.purl : ""
  const bomRef = typeof component?.["bom-ref"] === "string"
    ? component["bom-ref"] : ""
  const identity = /^pkg:npm\/maxrouter@(.+)$/.exec(purl)?.[1]
    ?? /^maxrouter@(.+)$/.exec(bomRef)?.[1]
  if (sbom?.bomFormat !== "CycloneDX"
    || !/^\d+\.\d+$/.test(sbom?.specVersion || "")
    || displayOf(component?.version) !== toVersion
    || displayOf(identity) !== toVersion
    || (sbom.components !== undefined
      && !Array.isArray(sbom.components)))
    throw fail("SELF_UPDATE_SBOM_INVALID")
  return true
}

// --- Safe tar.gz extraction (in memory; nothing hits disk until
// the whole archive has been validated). -------------------------
const CREDENTIAL_NAME =
  /(^|\/)(\.env(\..*)?|\.npmrc|[^/]*\.(pem|key|p12|pfx|token)|id_(rsa|ed25519)[^/]*|[^/]*(credential|secret)[^/]*)$/i
// Windows refuses or silently rewrites these segment shapes, so an
// archive carrying one could never apply as named on Windows (and
// worse, could alias a different file): reserved device names
// (CON, NUL, COM1, ... with any extension), a trailing dot or space
// (stripped by Win32, so "file.txt." aliases "file.txt"), a colon
// (NTFS alternate-data-stream separator, "file.txt:hidden"), and
// the remaining Win32-invalid characters. Refuse the whole archive
// up front instead of discovering it mid-apply on the owner's
// machine. Applied on every platform: the same release must be
// installable everywhere.
const WINDOWS_RESERVED_SEGMENT =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)$/i
export function windowsUnsafeSegment(segment) {
  if (typeof segment !== "string" || !segment) return true
  if (/[<>:"|?*]/.test(segment)) return true
  if (segment.endsWith(".") || segment.endsWith(" ")) return true
  const base = segment.split(".")[0].replace(/[. ]+$/, "")
  return WINDOWS_RESERVED_SEGMENT.test(base)
}
function validateEntryPath(path) {
  if (typeof path !== "string" || !path || path.length > 512
    || path.includes("\\") || path.includes("\0")
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.startsWith("/") || /^[A-Za-z]:/.test(path))
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  const segments = path.split("/")
  if (segments[0] !== "package" || segments.length < 2
    || segments.some((segment) => !segment || segment === "."
      || segment === ".." || windowsUnsafeSegment(segment)))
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
    // Carry the archive mode so executable package files (bin/*)
    // stay executable on POSIX instead of being flattened to
    // 0o644 by the apply step. Only permission bits survive.
    const mode = tarNumber(header.subarray(100, 108)) & 0o777
    files.push(Object.freeze(
      { path, data: Buffer.from(data), mode }))
  }
  if (!files.length) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  return Object.freeze(files)
}

// The extracted tree must prove it is this package at exactly the
// release version, with the pinned extension identity, before a
// single byte of the install is touched.
function validatePackageFiles(files, toVersion) {
  const byPath = new Map(files.map((file) => [file.path, file.data]))
  // Every file the manifest/popup actually load, plus the CLI/MCP
  // bins: a tarball missing content.js or popup.js previously
  // applied cleanly and the removal step then deleted the old
  // copies, bricking the extension with a "successful" update.
  // The native host's own import closure is required for the same
  // reason: a tarball missing src/browser/self-update.mjs (or the
  // bridge/popup/profile modules the host imports) would replace
  // the host with one that cannot start, and the removal step
  // would delete the old working copies.
  const required = [
    "package/package.json", "package/extension/manifest.json",
    "package/extension/background.js",
    "package/extension/content.js",
    "package/extension/popup.html",
    "package/extension/popup.js",
    "package/extension/update.js",
    "package/extension/update.css",
    "package/bin/maxrouter-native-host.mjs",
    "package/bin/maxrouter.mjs",
    "package/bin/maxrouter-mcp.mjs",
    "package/src/browser/self-update.mjs",
    "package/src/browser/existing-browser.mjs",
    "package/src/browser/extension-popup.mjs",
    "package/src/browser/profiles.mjs",
    "package/src/browser/bug-monitor.mjs"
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
    const manifestVersion = displayOf(manifest.version)
    if (pkg.name !== "maxrouter" || !version || !manifestVersion
      || manifest.key !== EXISTING_BROWSER_EXTENSION_KEY)
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    // The install is only as new as its oldest copy: a stale
    // extension manifest beside a current package.json (partial
    // manual copy, interrupted earlier update) must report the
    // older version so check offers the release and apply
    // repairs every file, instead of "up-to-date" forever.
    return compareDisplayVersions(manifestVersion, version) < 0
      ? manifestVersion : version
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
      if (error?.code === "ENOENT")
        return { present: false, mode: null }
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    }
    if (info.isSymbolicLink())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    if (i < segments.length - 1 && !info.isDirectory())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    if (i === segments.length - 1 && !info.isFile())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    if (i === segments.length - 1)
      return { present: true, mode: info.mode & 0o777 }
  }
  return { present: false, mode: null }
}
async function writeAtomically(target, data, mode = 0o644,
  { platform = process.platform, renameImpl = undefined } = {}) {
  const temp = join(dirname(target),
    `.maxrouter-update-${randomBytes(6).toString("hex")}.tmp`)
  try {
    const handle = await open(temp,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL
        | (fsConstants.O_NOFOLLOW || 0), 0o600)
    try {
      await handle.writeFile(data)
      // Set the final mode before the rename so an executable
      // bin never lands as 0o644 (POSIX native host / CLI would
      // stop launching) and no window exposes wider bits.
      await handle.chmod(mode & 0o777)
    } finally { await handle.close() }
    // renameAtomic retries the bounded Windows transient
    // (EPERM/EBUSY/EACCES while antivirus/indexer/a reader holds
    // the target) instead of failing the whole update on the
    // first collision; POSIX behaviour is unchanged.
    await renameAtomic(temp, target, { platform, renameImpl })
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}
// A recorded removal target must be a plain package-relative
// path under the same rules the archive parser enforces. The
// state file is ours, but a corrupted/hand-edited one previously
// could name node_modules/..., .git/... or any user file inside
// the install folder and the next update would delete it,
// contradicting the "files not in the tarball are never
// touched" contract. Unsafe entries are dropped, never deleted;
// safe removals still proceed.
function safeInstalledRel(rel) {
  if (typeof rel !== "string" || !rel || rel.length > 512
    || rel.includes("\\") || rel.includes("\0")
    || /[\u0000-\u001f\u007f]/.test(rel)
    || rel.startsWith("/") || /^[A-Za-z]:/.test(rel))
    return false
  const segments = rel.split("/")
  if (segments.some((segment) => !segment || segment === "."
      || segment === ".." || windowsUnsafeSegment(segment))
    || segments.includes("node_modules")
    || segments.includes(".git"))
    return false
  if (CREDENTIAL_NAME.test(`package/${rel}`)) return false
  // Only paths a release can actually ship (package.json "files")
  // are removable: a recorded user file elsewhere in the install
  // folder (notes, backups) is never deleted by an update.
  const shippedRoots = ["extension", "bin", "src", "dist", "docs",
    "examples", "integrations", "scripts"]
  const shippedRootFiles = ["package.json", "README.md",
    "CHANGELOG.md", "CONTRIBUTING.md", "LICENSE", "SECURITY.md",
    "opencode.mjs", "opencode2.mjs", "index.mjs"]
  return segments.length === 1
    ? shippedRootFiles.includes(rel)
    : shippedRoots.includes(segments[0])
}
async function readInstalledState(stateDir) {
  try {
    const state = JSON.parse(await readFile(
      join(stateDir, "installed-files.json"), "utf8"))
    if (Array.isArray(state?.files))
      return [...new Set(state.files.filter(safeInstalledRel))]
        .slice(0, SELF_UPDATE_LIMITS.archiveEntries)
  } catch {}
  return []
}

export async function applyExtractedUpdate({
  installRoot, stateDir, files, fromVersion, toVersion,
  onFileApplied = null, platform = process.platform,
  renameImpl = undefined
}) {
  validatePackageFiles(files, toVersion)
  const root = await realpath(resolve(installRoot))
    .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
  // Defense in depth for direct callers: the handler's archive
  // parser already validated these paths, but apply must never
  // trust a path that could escape the install root.
  for (const file of files) validateEntryPath(file.path)
  const relFiles = files.map((file) => ({
    rel: file.path.replace(/^package\//, ""), data: file.data,
    mode: Number.isInteger(file.mode) ? file.mode & 0o777 : null
  }))
  // Path identity follows the target filesystem: on Windows a
  // case-only rename (extension/Background.js recorded by the
  // previous update, extension/background.js in the new release)
  // is the SAME file. An exact-case set difference classified the
  // old spelling as "dropped by the new release" and the removal
  // step then deleted the file the apply step had just written,
  // reporting a successful update with a missing file. Fold case
  // for every identity comparison under win32 semantics; POSIX
  // stays exact, where the two spellings really are two files.
  const fold = (rel) => platform === "win32" ? rel.toLowerCase() : rel
  const newRels = new Set(relFiles.map((file) => file.rel))
  const newFolded = new Set(relFiles.map((file) => fold(file.rel)))
  if (newFolded.size !== relFiles.length)
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const stateInfo = await lstat(stateDir).catch(() => null)
  if (!stateInfo?.isDirectory() || stateInfo.isSymbolicLink())
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  const previousFiles = await readInstalledState(stateDir)
  const removals = previousFiles.filter((rel) => !newFolded.has(fold(rel)))
  // Preflight every target before the first write.
  const presence = new Map()
  for (const { rel } of relFiles)
    presence.set(rel, await preflightTarget(root, rel))
  for (const rel of removals)
    presence.set(rel, await preflightTarget(root, rel))
  // The state files are part of the transaction, not an epilogue:
  // capture their exact prior form (bytes, absence, or a non-file
  // entry the atomic rename will refuse) so a state-write failure
  // rolls the install AND the state back together. Previously the
  // state writes sat after the rollback try: a throw there left
  // new files on disk, a stale installed-files.json, no extension
  // reload, and a SELF_UPDATE_FAILED verdict for an update that
  // had in fact applied.
  const stateFiles = ["installed-files.json", "last-update.json"]
  const priorState = new Map()
  for (const name of stateFiles) {
    const path = join(stateDir, name)
    const info = await lstat(path).catch(() => null)
    if (info?.isFile() && info.size > 4 * 1024 * 1024)
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    priorState.set(name, !info ? { kind: "absent" }
      : info.isFile() && !info.isSymbolicLink()
        ? { kind: "file", data: await readFile(path).catch(() => null),
            mode: info.mode & 0o777 }
        : { kind: "other" })
    if (priorState.get(name).kind === "file"
      && priorState.get(name).data === null)
      throw fail("SELF_UPDATE_INSTALL_INVALID")
  }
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
  const atomic = { platform, renameImpl }
  try {
    for (const { rel, data, mode } of relFiles) {
      const target = join(root, ...rel.split("/"))
      await mkdir(dirname(target), { recursive: true })
      const existing = presence.get(rel)
      if (existing?.present) {
        await backupOne(rel)
        replaced.push(rel)
      } else added.push(rel)
      // Preserve the replaced file's mode exactly; a new file
      // is executable only when the archive says so.
      await writeAtomically(target, data, existing?.present
        ? existing.mode
        : mode !== null && (mode & 0o111) ? 0o755 : 0o644, atomic)
      if (onFileApplied) await onFileApplied(rel)
    }
    for (const rel of removals) {
      if (!presence.get(rel)?.present) continue
      await backupOne(rel)
      removed.push(rel)
      await rm(join(root, ...rel.split("/")))
    }
    // State last, still inside the transaction, each write atomic
    // (temp + rename in the state directory): success is reported
    // only when files and state agree, and any failure here rolls
    // both back instead of stranding a half-recorded update.
    await writeAtomically(join(stateDir, "installed-files.json"),
      `${JSON.stringify({ version: toVersion,
        files: [...newRels].sort() }, null, 2)}\n`, 0o600, atomic)
    await writeAtomically(join(stateDir, "last-update.json"),
      `${JSON.stringify({ fromVersion, toVersion, backupDir: backupName,
        at: new Date().toISOString(), replaced: replaced.length,
        added: added.length, removed: removed.length }, null, 2)}\n`,
      0o600, atomic)
  } catch (error) {
    // Roll back: restore replaced/removed from backup, delete
    // added, and restore the state files to their prior form (a
    // state file the failed transaction created is removed; one
    // it replaced gets its exact prior bytes back; a non-file
    // entry was never touched by the refused rename). A rollback
    // failure is reported distinctly and the backup directory is
    // left in place for manual recovery.
    try {
      for (const rel of [...replaced, ...removed]) {
        const target = join(root, ...rel.split("/"))
        await mkdir(dirname(target), { recursive: true })
        await writeAtomically(target,
          await readFile(join(backupDir, ...rel.split("/"))),
          presence.get(rel)?.mode ?? 0o644, atomic)
      }
      for (const rel of added)
        await rm(join(root, ...rel.split("/")), { force: true })
      for (const name of stateFiles) {
        const prior = priorState.get(name)
        const path = join(stateDir, name)
        if (prior.kind === "file")
          await writeAtomically(path, prior.data, prior.mode, atomic)
        else if (prior.kind === "absent")
          await rm(path, { force: true })
      }
    } catch { throw fail("SELF_UPDATE_ROLLBACK_FAILED") }
    if (error?.message?.startsWith("SELF_UPDATE_")) throw error
    throw fail("SELF_UPDATE_APPLY_FAILED")
  }
  // Keep only the newest backup; older ones are ours by name
  // pattern inside the state directory and nothing else is pruned.
  // Pruning is best-effort housekeeping after the transaction has
  // committed: it can never change the verdict.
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
// lock file in the state directory holding a random owner token.
// The apply worst case (release fetch + two downloads, each up
// to 6 redirect hops at the per-hop timeout) is ~27 minutes, so
// a fixed 15-minute stale bound alone let a second host reclaim
// a live apply's lock and run concurrently. The holder therefore
// heartbeats the lock mtime, and stale means "no heartbeat for
// the stale bound" (dead or suspended host), never merely "apply
// is slow". Reclaim is by atomic rename, so two reclaimers
// cannot both win, and a renamed lock that turns out fresh (the
// race where the winner just recreated it) is linked back
// untouched. Release and heartbeat are token-checked: a holder
// whose lock was reclaimed after a long suspension never deletes
// or refreshes the new owner's lock, and assertOwned lets the
// apply abort (and roll back) once it notices the loss.
export const SELF_UPDATE_LOCK_STALE_MS = 15 * 60_000
export const SELF_UPDATE_LOCK_HEARTBEAT_MS = 30_000
export async function withUpdateLock(stateDir, run, {
  staleMs = SELF_UPDATE_LOCK_STALE_MS,
  heartbeatMs = SELF_UPDATE_LOCK_HEARTBEAT_MS
} = {}) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const lockPath = join(stateDir, "update.lock")
  const token = `${process.pid}:${randomBytes(16).toString("hex")}`
  let handle = null
  for (let attempt = 0; attempt < 4 && !handle; attempt++) {
    try {
      handle = await open(lockPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL
          | (fsConstants.O_NOFOLLOW || 0), 0o600)
    } catch (error) {
      if (error?.code !== "EEXIST") throw fail("SELF_UPDATE_APPLY_FAILED")
      const info = await stat(lockPath).catch(() => null)
      if (!info || Date.now() - info.mtimeMs <= staleMs)
        throw fail("SELF_UPDATE_IN_PROGRESS")
      // Atomic reclaim: exactly one reclaimer renames the stale
      // lock away; the loser sees ENOENT/EEXIST and retries into
      // the winner's fresh lock, which refuses it precisely.
      const trash = `${lockPath}.reclaim-${randomBytes(6).toString("hex")}`
      try { await renameAtomic(lockPath, trash) }
      catch { continue }
      const moved = await stat(trash).catch(() => null)
      if (moved && Date.now() - moved.mtimeMs <= staleMs) {
        // We renamed a fresh lock (its owner created it between
        // our stat and rename): put the same inode back and
        // refuse; never delete another owner's lock.
        await link(trash, lockPath).catch(() => {})
        await rm(trash, { force: true }).catch(() => {})
        throw fail("SELF_UPDATE_IN_PROGRESS")
      }
      await rm(trash, { force: true }).catch(() => {})
    }
  }
  if (!handle) throw fail("SELF_UPDATE_IN_PROGRESS")
  const owned = async () => {
    try {
      return (await readFile(lockPath, "utf8")).trim() === token
    } catch { return false }
  }
  let heartbeat = null
  try {
    await handle.writeFile(`${token}\n`)
    await handle.sync().catch(() => {})
    heartbeat = setInterval(() => {
      void (async () => {
        if (await owned()) {
          const now = new Date()
          await utimes(lockPath, now, now).catch(() => {})
        }
      })()
    }, heartbeatMs)
    heartbeat.unref?.()
    return await run({
      assertOwned: async () => {
        if (!await owned()) throw fail("SELF_UPDATE_IN_PROGRESS")
      }
    })
  } finally {
    if (heartbeat) clearInterval(heartbeat)
    await handle.close().catch(() => {})
    // Token-checked release: if this lock was reclaimed while we
    // were suspended, the file now belongs to another apply.
    if (await owned())
      await rm(lockPath, { force: true }).catch(() => {})
  }
}

const CHECK_CACHE_TTL_MS = 6 * 60 * 60_000
async function readCheckCache(stateDir, currentVersion) {
  try {
    const cache = JSON.parse(await readFile(
      join(stateDir, "last-check.json"), "utf8"))
    const latestVersion = displayOf(cache?.latestVersion)
    const cmp = latestVersion
      ? compareDisplayVersions(latestVersion, currentVersion) : null
    // The cached state must agree with the cached versions: a
    // hand-edited/corrupt cache claiming "up-to-date" beside a
    // newer latest (or "update-available" beside an older one)
    // is ignored and refetched, never shown as truth. The
    // returned latest is normalized to the two-number form.
    const expectedState = cmp === null ? null
      : cmp > 0 ? "update-available"
      : cmp < 0 ? "ahead-of-release" : "up-to-date"
    if (cache?.currentVersion === currentVersion
      && latestVersion && cache.state === expectedState
      && Number.isInteger(cache.at) && cache.at >= 0
      && Date.now() - cache.at < CHECK_CACHE_TTL_MS
      && cache.at <= Date.now())
      return { state: cache.state, currentVersion, latestVersion }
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
    return await withUpdateLock(stateDir, async ({ assertOwned }) => {
      // Re-read inside the lock: another host may have just updated.
      const fromVersion = await readInstallVersion(installRoot)
      const release = await fetchLatestRelease(fetchImpl, fromVersion)
      if (release.state !== "update-available")
        throw fail("SELF_UPDATE_NOT_NEWER")
      const tarball = await downloadAsset(fetchImpl, release.tarball,
        SELF_UPDATE_LIMITS.tarballBytes)
      const sbom = await downloadAsset(fetchImpl, release.sbom,
        SELF_UPDATE_LIMITS.sbomBytes)
      validateSbom(sbom, release.latestVersion)
      const files = parseTarGz(tarball)
      // If the lock was reclaimed during the long download
      // (suspended host), abort before touching files; the
      // per-file check aborts and rolls back mid-apply.
      await assertOwned()
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion, toVersion: release.latestVersion,
        onFileApplied: assertOwned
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
