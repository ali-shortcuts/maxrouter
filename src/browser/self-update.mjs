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
//   hardlinks, devices, duplicates, credential-shaped names and
//   file/directory prefix collisions (a file that is another
//   entry's parent folder, or a directory entry wearing a file's
//   path, in any letter case) refuse the whole archive before
//   anything is written, so a colliding release can never leave
//   a folder where a later release ships a file and brick every
//   later update (H81-4).
// - The extracted package must prove it is MaxRouter at exactly
//   the release version, with the pinned extension manifest key,
//   so the extension ID (and native-host allowlist) survives,
//   and must be complete: every entry point, shipped path,
//   manifest/HTML/CSS reference and relative module import the
//   new version itself names must resolve inside the archive to
//   a present, non-empty file that parses under its own grammar
//   (JSON, classic script, or ES module) before anything is
//   replaced or removed, so a truncated release can never brick
//   the extension or host or delete the old working copies.
// - An update may keep or narrow the installed extension's
//   permission-bearing manifest fields (permissions, host and
//   optional permissions, content-script and web-accessible
//   matches, externally_connectable, content security policy);
//   any expansion beyond the current install, or a shape that
//   cannot prove none, refuses before anything is written,
//   naming each added entry (H81-1).
// - Downgrades and same-version "updates" refuse, judged against
//   the newest proven half of a mixed-version install (the newer
//   of package.json and extension/manifest.json), never the
//   oldest: a release between the halves would downgrade the
//   newer half, so it reads ahead-of-release and never applies,
//   while re-applying the complete release at exactly the newest
//   half still repairs the stale half (H81-6). Path identity
//   folds case on Windows and macOS, whose default filesystems
//   are case-insensitive, so a case-only rename is never a
//   removal of the file just written (H81-5). Files are
//   replaced one by one via temp-file + rename in the target
//   directory; a backup of every replaced/removed file is kept
//   and any mid-apply failure rolls the install back. Only the
//   An apply journal is written before the first install file is
//   replaced and cleared only after the complete apply verifies
//   (or a rollback fully restores the prior install), so a crash
//   mid-apply leaves a mixed install that the check reports as
//   incomplete/needs-repair, never up-to-date (H69-9). Only the
//   newest backup is kept: an older directory in the state
//   folder is pruned only when it is provably a backup this
//   module created (exact backup name shape plus the ownership
//   marker stamped inside it at creation, or the exact name
//   the previous update recorded), never merely for wearing a
//   backup-prefixed name, so a foreign folder sharing the
//   state directory is never recursively deleted.
// - A symlinked install path component refuses before any write,
//   so an update can never be redirected outside the install
//   folder. Files not in the tarball (node_modules, .git, user
//   files) are never touched; files a previous update installed
//   but the new release dropped are removed (backed up first).
import { spawnSync } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import {
  link, lstat, mkdir, open, readdir, readFile, realpath, rm,
  stat, utimes
} from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { Script } from "node:vm"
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
// H67-7: node_modules/.git are never touched by an update, but
// the guard matched exact case only. On a case-insensitive
// filesystem (Windows, default macOS) an archive entry under
// Node_Modules/ or .GIT/ aliases the real dependency tree /
// repository metadata and overwrites it during apply. Judge the
// segment case-insensitively on every platform: the same release
// must be installable everywhere. The same fold guards the
// recorded-removal list below, where a case variant could delete
// from those trees instead.
const isProtectedSegment = (segment) => {
  const folded = segment.toLowerCase()
  return folded === "node_modules" || folded === ".git"
}
// Archive refusals name why/where/innerStage/nextStep exactly
// (the entry path itself is never echoed: it is untrusted input).
const archiveInvalid = (why) => Object.assign(
  fail("SELF_UPDATE_ARCHIVE_INVALID"), {
    innerStage: "archive-validate",
    detail: Object.freeze({
      why,
      where: "self-update archive validation, before any install "
        + "file is replaced or removed",
      innerStage: "archive-validate",
      nextStep: "Nothing was changed and the previous version is "
        + "intact. Do not retry this release; publish a complete "
        + "release tarball with only plain package files (no "
        + "node_modules, .git, credential-shaped or unsafe names) "
        + "and update to that instead."
    })
  })
// H81-4: file/directory prefix collisions. The duplicate check
// alone let an archive carry both package/extension/collide (a
// file) and package/extension/collide/inner.js (a file under it
// as a folder), or an explicit directory entry wearing a file's
// path. Apply then failed mid-transaction and rollback left the
// empty collide/ folder behind, so every later release shipping
// collide as a file refused at preflight forever. Judge every
// entry against the files, explicit directories and implied
// parent folders already seen, case-folded on every platform
// (the same release must install on case-insensitive Windows
// and macOS filesystems too), and refuse the whole archive at
// validation, before anything is written. A directory entry
// that is merely the parent of a shipped file, and a dotted
// sibling file, are not collisions and stay installable.
const archiveCollision = () => archiveInvalid(
  "The downloaded release archive carries a file and a directory "
  + "with colliding prefix paths (one entry is the other "
  + "entry's parent folder, or a directory entry wears a file's "
  + "path, in any letter case), so applying it would fail "
  + "part-way and could leave a folder where a later release "
  + "ships a file, bricking every later update.")
function createArchivePathTracker() {
  const fileKeys = new Set()
  const dirKeys = new Set()
  const impliedDirKeys = new Set()
  const ancestorsOf = (key) => {
    const segments = key.split("/")
    return segments.slice(0, -1)
      .map((_, index) => segments.slice(0, index + 1).join("/"))
  }
  return {
    // Returns "duplicate", "collision", or null when accepted.
    addFile(path) {
      const key = path.toLowerCase()
      if (fileKeys.has(key)) return "duplicate"
      const ancestors = ancestorsOf(key)
      if (dirKeys.has(key) || impliedDirKeys.has(key)
        || ancestors.some((ancestor) => fileKeys.has(ancestor)))
        return "collision"
      fileKeys.add(key)
      for (const ancestor of ancestors) impliedDirKeys.add(ancestor)
      return null
    },
    addDirectory(path) {
      const key = path.toLowerCase()
      const ancestors = ancestorsOf(key)
      if (fileKeys.has(key)
        || ancestors.some((ancestor) => fileKeys.has(ancestor)))
        return "collision"
      dirKeys.add(key)
      for (const ancestor of ancestors) impliedDirKeys.add(ancestor)
      return null
    }
  }
}
function validateEntryPath(path) {
  if (typeof path !== "string" || !path || path.length > 512
    || path.includes("\\") || path.includes("\0")
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.startsWith("/") || /^[A-Za-z]:/.test(path))
    throw archiveInvalid("The downloaded release archive carries "
      + "an entry path that is not a plain package-relative path, "
      + "so applying it could write outside the install folder.")
  const segments = path.split("/")
  if (segments[0] !== "package" || segments.length < 2
    || segments.some((segment) => !segment || segment === "."
      || segment === ".." || windowsUnsafeSegment(segment)))
    throw archiveInvalid("The downloaded release archive carries "
      + "an entry path with an empty, dot, parent or "
      + "Windows-unsafe segment, so it could alias a different "
      + "file on the owner's machine.")
  if (segments.some(isProtectedSegment))
    throw archiveInvalid("The downloaded release archive carries "
      + "an entry under node_modules or .git (in any letter "
      + "case), which an update must never overwrite: on a "
      + "case-insensitive filesystem that entry aliases the real "
      + "dependency tree or repository metadata.")
  if (CREDENTIAL_NAME.test(path))
    throw archiveInvalid("The downloaded release archive carries "
      + "a credential-shaped entry name, which a release package "
      + "must never ship.")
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
  const pathTracker = createArchivePathTracker()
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
    if (typeflag === "5") { // directory: created on demand
      // H81-4: an explicit directory entry still collides with a
      // file wearing its path (or sitting above it), even though
      // apply creates directories on demand and never writes it.
      if (pathTracker.addDirectory(path)) throw archiveCollision()
      continue
    }
    // Regular files only. Symlinks ("2"), hardlinks ("1"), devices,
    // fifos and anything else refuse the whole archive.
    if (typeflag !== "0" && typeflag !== "\0")
      throw fail("SELF_UPDATE_ARCHIVE_INVALID")
    const pathProblem = pathTracker.addFile(path)
    if (pathProblem === "collision") throw archiveCollision()
    if (pathProblem) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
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
//
// Completeness is derived from the package itself, not from a
// hand-kept list: a fixed required-files list is never the import
// closure (it missed even src/browser/local-text.mjs, which this
// module imports, plus the runtime/doctor/MCP modules, the
// package entry points and dist/), so a truncated or incompletely
// packed release applied "successfully", the removal step then
// deleted the old copies of the missing files, and the extension
// or native host was bricked. Before any file is replaced or
// removed, every reference the new version itself makes must
// resolve inside the archive to a present, non-empty file:
// package.json entry points (main/types/bin/exports) and its
// shipped "files" list, every extension/manifest.json reference,
// popup/HTML src+href and CSS url()/@import references, and every
// relative import/require specifier in every shipped
// JS module, every hash-prefixed package-imports specifier
// (resolved through the package.json imports map, pattern
// captures included; a missing map entry or target refuses),
// plus every require-resolve / import-meta-resolve
// target (static string forms must resolve inside the archive,
// grouping parentheses around the resolve base or member and
// simple aliases included; a dynamic or otherwise unprovable
// resolve form refuses, because its target cannot be proven
// present), including
// no-space side-effect imports, where
// the import keyword touches the quoted path,
// template-literal dynamic imports, whose
// static parts must resolve inside the archive,
// parenthesized dynamic import/require specifiers, and
// concatenated dynamic specifiers: an all-literal
// concatenation must resolve exactly, and one with any
// non-literal part refuses as unprovable, because its target
// cannot be proven present), plus every worker-script
// helper load, import-map entry in a shipped page, and
// worker-constructor script reference under the same
// static/interpolated/non-literal rules. A shipped
// directory entry in "files" is never satisfied by any one file
// under it: the known shipped directories must contain their
// specific entry files (for example the DeepSeek Harness
// adapter entry integrations/deepseek-harness/index.ts).
// Every shipped JSON file must parse, classic
// scripts (the extension .js files) must parse as scripts, and
// every shipped ES module (.mjs, plus .js under a type:module
// package) must parse as a module, so a file truncated
// mid-write refuses too instead of replacing the working
// native host with one that cannot start. Any problem fails closed
// here, in memory, with the exact paths named; the old install
// is untouched and no removal is ever derived from an incomplete
// archive.
const PACKAGE_NEXT_STEP = "Nothing was changed and the previous "
  + "version is intact. Do not retry this release; publish a "
  + "complete release tarball (every referenced file present) "
  + "and update to that instead."
function packageIncomplete(problems) {
  const error = fail("SELF_UPDATE_PACKAGE_INVALID")
  error.innerStage = "package-validate"
  error.detail = Object.freeze({
    why: "The downloaded release package is incomplete, "
      + "unparseable, or not provably this package at the "
      + "release version, so applying it could brick the "
      + "extension or native host.",
    where: "self-update package validation, before any install "
      + "file is replaced or removed",
    innerStage: "package-validate",
    nextStep: PACKAGE_NEXT_STEP,
    problemCount: problems.length,
    problems: Object.freeze(problems.slice(0, 20)
      .map((problem) => Object.freeze(problem)))
  })
  return error
}
// Resolve a package-relative reference against a package-relative
// directory, POSIX-style (archive paths always use "/"). Returns
// null when the reference escapes the package root.
function resolvePackageRef(fromDir, ref) {
  const clean = String(ref).split(/[?#]/)[0]
  const segments = clean.startsWith("/")
    ? [] : fromDir ? fromDir.split("/") : []
  for (const segment of clean.split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") {
      if (!segments.length) return null
      segments.pop()
    } else segments.push(segment)
  }
  return segments.join("/")
}
const packageDirOf = (rel) =>
  rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ""
// Parse-check shipped ES modules without executing them.
// node:vm SourceTextModule is the exact module grammar (import/
// export declarations, import.meta, top-level await, hashbang),
// but it exists only behind --experimental-vm-modules, which
// the native host is not started with, and no parser dependency
// ships with the package. One short-lived child of this same
// Node binary, started with that flag, receives every module
// source as JSON data on stdin and reports the paths whose
// SourceTextModule construction throws; construction parses
// only, nothing is linked or evaluated. A checker that cannot
// run or answer exactly returns null and validation fails
// closed: an unproven module is never applied over a working
// install.
const MODULE_PARSE_SCRIPT = [
  'const vm = require("node:vm")',
  'let input = ""',
  'process.stdin.setEncoding("utf8")',
  'process.stdin.on("data", (chunk) => { input += chunk })',
  'process.stdin.on("end", () => {',
  "  const bad = []",
  "  for (const file of JSON.parse(input)) {",
  "    try {",
  "      new vm.SourceTextModule(file.source,",
  "        { identifier: file.path })",
  "    } catch { bad.push(file.path) }",
  "  }",
  "  process.stdout.write(JSON.stringify(bad))",
  "})"
].join("\n")
function unparseableModules(moduleSources) {
  if (!moduleSources.length) return []
  let result
  try {
    result = spawnSync(process.execPath,
      ["--experimental-vm-modules", "--no-warnings",
        "-e", MODULE_PARSE_SCRIPT],
      { input: JSON.stringify(moduleSources), encoding: "utf8",
        timeout: 60_000, maxBuffer: 1024 * 1024,
        windowsHide: true })
  } catch { return null }
  if (!result || result.error || result.status !== 0) return null
  let bad
  try { bad = JSON.parse(result.stdout) } catch { return null }
  const known = new Set(moduleSources.map((file) => file.path))
  if (!Array.isArray(bad)
    || bad.some((path) => typeof path !== "string" || !known.has(path)))
    return null
  return bad
}
function collectStrings(value, out = []) {
  if (typeof value === "string") out.push(value)
  else if (Array.isArray(value))
    for (const entry of value) collectStrings(entry, out)
  else if (value && typeof value === "object")
    for (const entry of Object.values(value)) collectStrings(entry, out)
  return out
}

function validatePackageFiles(files, toVersion) {
  const byPath = new Map(files.map((file) => [file.path, file.data]))
  const relOf = (path) => path.replace(/^package\//, "")
  const byRel = new Map([...byPath].map(([path, data]) =>
    [relOf(path), data]))
  const textOf = (data) => Buffer.isBuffer(data)
    ? data.toString("utf8") : String(data ?? "")
  const problems = []
  const referenced = new Set()
  const requireRel = (rel, kind, referencedBy) => {
    if (rel) referenced.add(rel)
    if (!rel || !byRel.has(rel))
      problems.push({ kind, path: rel || "(outside package)",
        ...(referencedBy ? { referencedBy } : {}) })
  }
  // Floor: the files the manifest/popup/host load by name, kept
  // even if a future manifest/package.json stopped naming them.
  const required = [
    "package.json", "extension/manifest.json",
    "extension/background.js", "extension/content.js",
    "extension/popup.html", "extension/popup.js",
    "extension/update.js", "extension/update.css",
    "bin/maxrouter-native-host.mjs", "bin/maxrouter.mjs",
    "bin/maxrouter-mcp.mjs", "src/browser/self-update.mjs",
    "src/browser/existing-browser.mjs",
    "src/browser/extension-popup.mjs", "src/browser/profiles.mjs",
    "src/browser/bug-monitor.mjs"
  ]
  for (const rel of required) requireRel(rel, "missing-required-file")
  // Identity files must parse to JSON objects proving this
  // package at exactly the release version. Truthiness is never
  // the gate (bug hunt cycle 46, H45-1): a package.json or
  // manifest.json parsing to a falsy value (null, false, 0, "")
  // previously skipped the identity check AND that file's
  // entry-point/shipped-files/manifest-reference closure below,
  // so a truncated release applied and the removal step deleted
  // the old copies of the missing files. Every non-object parse
  // (falsy, array, string, number, true), every unparseable
  // identity file, and every missing or wrong identity field is
  // recorded as an exact problem and normalized to null, so the
  // closure scan still runs and the refusal names each broken
  // file and field; a missing identity file is already a
  // missing-required-file problem above.
  const identityObject = (rel) => {
    if (!byRel.has(rel)) return null
    let parsed
    try { parsed = JSON.parse(textOf(byRel.get(rel))) }
    catch {
      problems.push({ kind: "unparseable-json", path: rel })
      return null
    }
    if (!parsed || typeof parsed !== "object"
      || Array.isArray(parsed)) {
      problems.push({ kind: "identity-json-not-object", path: rel })
      return null
    }
    return parsed
  }
  const pkg = identityObject("package.json")
  const manifest = identityObject("extension/manifest.json")
  const identityField = (object, rel, field, ok) => {
    if (object && !ok)
      problems.push({ kind: "identity-field-mismatch", path: rel,
        referencedBy: field })
  }
  identityField(pkg, "package.json", "name",
    pkg?.name === "maxrouter")
  identityField(pkg, "package.json", "version",
    displayOf(pkg?.version) === toVersion)
  identityField(manifest, "extension/manifest.json", "version",
    manifest?.version === toVersion)
  identityField(manifest, "extension/manifest.json", "key",
    manifest?.key === EXISTING_BROWSER_EXTENSION_KEY)
  identityField(manifest, "extension/manifest.json",
    "manifest_version", manifest?.manifest_version === 3)
  // Archive-target and package-map (imports/exports) closure
  // helpers, shared by the entry-point, module-specifier and
  // resolve-call scans below (bug hunt cycle 55, H54-3: a
  // hash-prefixed imports specifier in shipped code was never
  // judged, so a truncated release whose imports target was
  // absent applied and the removal step deleted the old copy).
  const moduleCandidates = (rel) => [rel, `${rel}.mjs`, `${rel}.js`,
    `${rel}.cjs`, `${rel}.mts`, `${rel}.ts`, `${rel}.json`,
    `${rel}/index.mjs`, `${rel}/index.js`, `${rel}/index.cjs`,
    `${rel}/index.mts`, `${rel}/index.ts`, `${rel}/index.json`]
  // Present candidate for a package-relative target, resolving a
  // directory through its package.json main (default index.js);
  // that file must ship too. Null when absent.
  const archiveTarget = (target, record = true) => {
    let found = target
      ? moduleCandidates(target).find((candidate) =>
          byRel.has(candidate)) : null
    if (!found && target && byRel.has(`${target}/package.json`)) {
      let main = "./index.js"
      try {
        const inner = JSON.parse(
          textOf(byRel.get(`${target}/package.json`)))
        if (typeof inner?.main === "string" && inner.main)
          main = inner.main.startsWith(".")
            ? inner.main : `./${inner.main}`
      } catch { main = null }
      const mainTarget = main
        ? resolvePackageRef(target, main) : null
      found = mainTarget
        ? moduleCandidates(mainTarget).find((candidate) =>
            byRel.has(candidate)) : null
      if (found && record) referenced.add(`${target}/package.json`)
    }
    if (found && record) referenced.add(found)
    return found || null
  }
  const requireArchiveTarget = (rel, target, kind, fallback) => {
    if (archiveTarget(target)) return true
    problems.push({ kind, path: target || fallback,
      referencedBy: rel })
    return false
  }
  // Node package-map lookup: exact key, else the pattern key
  // (one "*") with the longest matching prefix, else a
  // trailing-slash folder key. Returns { mapped, capture }.
  const lookupMapped = (map, specifier) => {
    if (!map || typeof map !== "object" || Array.isArray(map))
      return null
    if (Object.hasOwn(map, specifier))
      return { mapped: map[specifier], capture: null }
    let best = null
    for (const [key, mapped] of Object.entries(map)) {
      const star = key.indexOf("*")
      if (star >= 0) {
        const prefix = key.slice(0, star)
        const suffix = key.slice(star + 1)
        if (specifier.startsWith(prefix)
            && specifier.endsWith(suffix)
            && specifier.length >= prefix.length + suffix.length
            && (!best || prefix.length > best.prefix.length
              || (prefix.length === best.prefix.length
                && key.length > best.key.length)))
          best = { key, prefix, mapped,
            capture: specifier.slice(prefix.length,
              specifier.length - suffix.length) }
      } else if (key.endsWith("/") && specifier.startsWith(key)
          && (!best || key.length > best.prefix.length))
        best = { key, prefix: key, mapped,
          capture: specifier.slice(key.length) }
    }
    return best ? { mapped: best.mapped, capture: best.capture }
      : null
  }
  // Judge one mapped value: a package-relative target must ship
  // (pattern capture substituted; an unsubstituted "*" is a
  // prefix/suffix bound at least one shipped file must match),
  // a hash-prefixed target recurses through the imports map, a
  // bare or node: target lives in node_modules, which an update
  // never removes, and an absolute/URL or null target can never
  // be proven inside the archive. Conditional objects require
  // every non-null branch; fallback arrays require one branch.
  const requireMapped = (rel, specifier, mapped, capture, kind,
      record = true, depth = 0) => {
    const failMapped = (path) => {
      if (record)
        problems.push({ kind, path, referencedBy: rel })
      return false
    }
    if (depth > 8) return failMapped(specifier)
    if (Array.isArray(mapped)) {
      for (const entry of mapped)
        if (requireMapped(rel, specifier, entry, capture, kind,
            false, depth + 1))
          return requireMapped(rel, specifier, entry, capture,
            kind, record, depth + 1)
      return failMapped(specifier)
    }
    if (mapped && typeof mapped === "object") {
      const branches = Object.values(mapped)
        .filter((entry) => entry !== null)
      if (!branches.length) return failMapped(specifier)
      let ok = true
      for (const branch of branches)
        ok = requireMapped(rel, specifier, branch, capture, kind,
          record, depth + 1) && ok
      return ok
    }
    if (typeof mapped !== "string" || !mapped)
      return failMapped(specifier)
    if (mapped.startsWith("#")) {
      const inner = capture === null ? mapped
        : mapped.replaceAll("*", () => capture)
      const hit = lookupMapped(pkg?.imports, inner)
      return hit
        ? requireMapped(rel, inner, hit.mapped, hit.capture,
            kind, record, depth + 1)
        : failMapped(inner)
    }
    if (mapped.startsWith("./") || mapped.startsWith("../")) {
      let ref = mapped
      if (capture !== null && ref.includes("*"))
        ref = ref.replaceAll("*", () => capture)
      else if (capture !== null && ref.endsWith("/"))
        ref = `${ref}${capture}`
      if (ref.includes("*")) {
        const star = ref.indexOf("*")
        const prefix = resolvePackageRef("", ref.slice(0, star))
        const suffix = ref.slice(star + 1)
        const matches = prefix === null ? []
          : [...byRel.keys()].filter((path) =>
              path.startsWith(prefix) && path.endsWith(suffix)
              && path.length > prefix.length)
        if (matches.length) {
          if (record)
            for (const match of matches) referenced.add(match)
          return true
        }
        return failMapped(prefix === null ? specifier
          : `${prefix}*${suffix}`)
      }
      const target = resolvePackageRef("", ref)
      if (record)
        return requireArchiveTarget(rel, target, kind, specifier)
      return archiveTarget(target, false) !== null
    }
    if (mapped.startsWith("/")
        || (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(mapped)
          && !mapped.startsWith("node:")))
      return failMapped(specifier)
    return true
  }
  const requireImportsSpecifier = (rel, specifier,
      kind = "missing-import") => {
    const hit = lookupMapped(pkg?.imports, specifier)
    if (!hit) {
      problems.push({ kind, path: specifier, referencedBy: rel })
      return false
    }
    return requireMapped(rel, specifier, hit.mapped, hit.capture,
      kind)
  }
  // package.json entry points and shipped-files list.
  if (pkg) {
    const entryRefs = [
      ...collectStrings([pkg.main, pkg.types, pkg.typings, pkg.bin]),
      ...collectStrings(pkg.exports)
    ].filter((ref) => ref.startsWith("./"))
    for (const ref of entryRefs)
      // A pattern entry ("./features/*.mjs") is a bound at
      // least one shipped file must match, never a literal
      // path containing a star.
      if (ref.includes("*"))
        requireMapped("package.json", ref, ref, null,
          "missing-entry-point")
      else
        requireRel(resolvePackageRef("", ref),
          "missing-entry-point", "package.json")
    // The imports map is part of the package's own declared
    // closure, like exports: every hash-prefixed entry's
    // target must ship, even before any module names it.
    if (pkg.imports && typeof pkg.imports === "object"
        && !Array.isArray(pkg.imports))
      for (const [key, mapped] of Object.entries(pkg.imports))
        if (key.startsWith("#"))
          requireMapped("package.json", key, mapped, null,
            "missing-entry-point")
    if (Array.isArray(pkg.files)) {
      // A directory entry is not satisfied by any single file
      // under it: a truncated archive carrying one stray file
      // under integrations/deepseek-harness/ (but not its
      // index.ts entry, which the DSH loader loads by path)
      // previously applied and deleted the old adapter. Each
      // known shipped directory must contain its specific
      // entry files; entry points/exports/manifest/imports
      // above and below require the rest of the closure. An
      // unknown future directory still needs at least one
      // shipped file, plus every reference into it resolves.
      const shippedDirEntries = {
        "dist": ["dist/plugin.js", "dist/plugin.d.ts"],
        "src": ["src/browser/runtime.mjs",
          "src/browser/self-update.mjs",
          "src/browser/existing-browser.mjs"],
        "extension": ["extension/manifest.json",
          "extension/background.js", "extension/content.js",
          "extension/popup.html", "extension/popup.js",
          "extension/update.js", "extension/update.css"],
        "examples": ["examples/harness.mjs",
          "examples/smoke.mjs"],
        "integrations/deepseek-harness": [
          "integrations/deepseek-harness/index.ts",
          "integrations/deepseek-harness/bridge.ts",
          "integrations/deepseek-harness/README.md"]
      }
      for (const entry of pkg.files) {
        if (typeof entry !== "string" || entry.startsWith("!")
          || entry.includes("*")) continue
        const rel = resolvePackageRef("", entry)
        if (!rel) continue
        referenced.add(rel)
        if (byRel.has(rel)) continue
        const expected = shippedDirEntries[rel]
        if (expected) {
          for (const expectedRel of expected)
            requireRel(expectedRel, "missing-shipped-path",
              "package.json files")
        } else if (![...byRel.keys()].some((path) =>
            path.startsWith(`${rel}/`)))
          problems.push({ kind: "missing-shipped-path", path: rel,
            referencedBy: "package.json files" })
      }
    }
  }
  // Every file extension/manifest.json names must ship beside it.
  if (manifest) {
    const refs = [
      manifest.background?.service_worker,
      ...collectStrings(manifest.background?.scripts),
      manifest.action?.default_popup,
      ...collectStrings(manifest.action?.default_icon),
      ...collectStrings(manifest.icons),
      manifest.options_page, manifest.options_ui?.page,
      manifest.devtools_page, manifest.side_panel?.default_path,
      ...collectStrings(manifest.sandbox?.pages),
      ...collectStrings(manifest.chrome_url_overrides),
      ...(Array.isArray(manifest.content_scripts)
        ? manifest.content_scripts.flatMap((script) => [
            ...collectStrings(script?.js),
            ...collectStrings(script?.css)]) : []),
      ...(Array.isArray(manifest.web_accessible_resources)
        ? manifest.web_accessible_resources.flatMap((entry) =>
            collectStrings(entry?.resources)) : []),
      ...(Array.isArray(manifest.declarative_net_request?.rule_resources)
        ? manifest.declarative_net_request.rule_resources
            .map((entry) => entry?.path) : [])
    ].filter((ref) => typeof ref === "string" && ref)
    for (const ref of refs)
      requireRel(resolvePackageRef("extension", ref),
        "missing-manifest-reference", "extension/manifest.json")
  }
  // HTML src/href/srcset and CSS url()/@import references, in
  // every shipped page/stylesheet (the popup loads popup.js,
  // update.js and update.css this way; nothing else names them).
  // H67-8: the HTML pattern required a quoted value, so an
  // unquoted src=missing.js (legal HTML the browser loads) or a
  // srcset candidate named no closure file: a truncated release
  // applied and the removal step deleted the old copy. Quoted
  // and unquoted attribute values both count, and every srcset
  // candidate URL must ship. Candidate parsing follows the HTML
  // rule (URL runs to whitespace, a trailing comma ends the
  // candidate, descriptors run to the next comma), so a data:
  // URI candidate keeps its commas and stays non-local.
  const isLocalRef = (ref) => ref && !ref.startsWith("#")
    && !ref.startsWith("//") && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(ref)
  const srcsetUrls = (value) => {
    const urls = []
    let rest = value
    while (rest) {
      rest = rest.replace(/^[\s,]+/, "")
      if (!rest) break
      const url = /^[^\s]+/.exec(rest)[0]
      rest = rest.slice(url.length)
      if (url.endsWith(",")) urls.push(url.replace(/,+$/, ""))
      else {
        urls.push(url)
        const comma = rest.indexOf(",")
        rest = comma === -1 ? "" : rest.slice(comma + 1)
      }
    }
    return urls.filter(Boolean)
  }
  for (const [rel, data] of byRel) {
    const patterns = rel.endsWith(".html")
      ? [/\b(?:src|href)\s*=\s*(?:["']([^"']+)["']|([^\s"'`=<>]+))/gi]
      : rel.endsWith(".css")
        ? [/url\(\s*["']?([^"')]+)["']?\s*\)/gi,
            /@import\s+["']([^"']+)["']/gi]
        : []
    for (const pattern of patterns)
      for (const match of textOf(data).matchAll(pattern)) {
        const ref = (match[1] ?? match[2] ?? "").trim()
        if (isLocalRef(ref))
          requireRel(resolvePackageRef(packageDirOf(rel), ref),
            "missing-referenced-file", rel)
      }
    if (rel.endsWith(".html"))
      for (const match of textOf(data).matchAll(
        /\b(?:srcset|imagesrcset)\s*=\s*(?:["']([^"']+)["']|([^\s"'`=<>]+))/gi))
        for (const ref of srcsetUrls(match[1] ?? match[2] ?? ""))
          if (isLocalRef(ref))
            requireRel(resolvePackageRef(packageDirOf(rel), ref),
              "missing-referenced-file", rel)
  }
  // Relative module specifiers in every shipped JS/TS module:
  // the full import closure of the bins, host, plugin entries
  // and extension, derived from the new version's own code.
  // new URL() asset reads are deliberately not specifiers here:
  // the shipped code uses them for directory roots and for an
  // optional prepack-generated version file read inside
  // try/catch, so requiring them would refuse genuine releases.
  // Quoted specifiers, including the no-space side-effect form
  // where the import keyword touches the quoted relative path
  // (legal JS the old whitespace-requiring pattern never
  // matched, so a package missing that module applied), and
  // the same no-space form after a re-export clause. Comments
  // are trivia everywhere whitespace is (bug hunt cycle 27,
  // H26-4): a block or line comment between import, export-from,
  // dynamic import or require and its quoted relative specifier
  // is legal JS the whitespace-only pattern missed, so a
  // truncated release missing that module
  // applied. A line comment must end at its newline before the
  // specifier counts, so a specifier inside the comment itself
  // is never mistaken for code.
  // The block-comment body may not contain "*/": a lazy
  // [\s\S]*? body backtracks past the first closing delimiter
  // and swallows whole following lines (specifiers included)
  // while hunting for a later one.
  // Grouping parentheses around a dynamic import/require
  // specifier are the same trivial wrapper (bug hunt cycle 38,
  // H37-5): a grouping-parenthesized relative specifier is
  // legal JS none of the patterns below matched, so a truncated
  // release missing that module applied. Static import/from
  // specifiers cannot be parenthesized, so only the dynamic
  // import/require forms gain grouping parentheses, with
  // comment trivia inside and around them. A parenthesized
  // first concatenation part is judged whole by the concat
  // pattern, never as its truncated first part: the grouped
  // alternative below suppresses a specifier followed by one
  // closing parenthesis and a +, while the plain alternative
  // keeps requiring the specifier when a literal is
  // concatenated after a plain require call,
  // where the + is outside the call. Deeper grouping around a
  // first concatenation part still requires that part beside
  // the joined specifier (fail closed, never a missed module).
  const trivia = "(?:\\s|/\\*(?:[^*]|\\*(?!/))*\\*/|//[^\\n]*\\n)*"
  const groupingOpen = `(?:\\(${trivia})*`
  const groupingOpen1 = `(?:\\(${trivia})+`
  // Relative and hash-prefixed package-imports specifiers
  // alike: the hash form resolves through the imports map
  // (cycle 55, H54-3), never as a path beside the importer.
  const specifierPattern = new RegExp(
    `(?:\\bfrom${trivia}|\\bimport${trivia}\\(${trivia}`
    + `|\\bimport${trivia}(?=["'])`
    + `|\\brequire${trivia}(?:\\?\\.${trivia})?\\(${trivia})`
    // Not the first part of a concatenation: a concatenated
    // dynamic specifier is judged whole by the concat pattern
    // below, never as its truncated first part.
    + `[\"']((?:\\.|#)[^\"']+)[\"'](?!${trivia}\\+)`
    + `|\\b(?:import|require)${trivia}(?:\\?\\.${trivia})?`
    + `\\(${trivia}${groupingOpen1}`
    + `[\"']((?:\\.|#)[^\"']+)[\"']`
    + `(?!${trivia}(?:\\)${trivia})?\\+)`, "g")
  // Template-literal dynamic imports/requires: a fully static
  // template is an exact specifier; an interpolated one (a
  // static directory prefix, a name hole, a static suffix) can
  // only be proven from its static parts, so at least one
  // shipped file must match the static prefix+suffix, else the
  // whole directory the code loads from is absent and applying
  // would delete the old copies. Comments between the keyword,
  // the parenthesis and the template count as trivia here too,
  // and grouping parentheses may wrap the template.
  const templateSpecifierPattern = new RegExp(
    `\\b(?:import|require)${trivia}(?:\\?\\.${trivia})?`
    + `\\(${trivia}${groupingOpen}`
    + "`([.#][^`\\\\]*(?:\\\\.[^`\\\\]*)*)`"
    + `(?!${trivia}\\+)`, "g")
  // Static string-concatenation dynamic imports/requires
  // (two or more quoted parts joined by +): every part is a
  // string literal, so the joined specifier is exact and must
  // ship. Grouping parentheses may wrap the whole
  // concatenation, any single part, or a leading sub-concatenation
  // (a grouped sub-concatenation joined to a suffix). A concat
  // with any non-literal part is not matched here and is not
  // provable from its literal parts either (bug hunt cycle 65,
  // H63-7): the unprovable-concat scan below refuses it
  // fail-closed, naming the exact static bound, instead of
  // letting a truncated release apply and delete the old copy
  // of the module the concatenation names at runtime.
  const concatPart = `["'][^"']*["']`
  const concatSpecifierPattern = new RegExp(
    // Bare first part; later parts may be parenthesized. The
    // separator demands the + before any closing parenthesis,
    // so a literal concatenated after the call itself
    // is never swallowed as a part.
    `\\b(?:import|require)${trivia}(?:\\?\\.${trivia})?`
    + `\\(${trivia}(${concatPart}(?:${trivia}\\+${trivia}${groupingOpen}`
    + `${concatPart}(?:${trivia}\\))*)+)(?=${trivia}[),])`
    // Grouped first part or whole concatenation: closing
    // parentheses may precede a separator +.
    + `|\\b(?:import|require)${trivia}(?:\\?\\.${trivia})?`
    + `\\(${trivia}${groupingOpen1}`
    + `(${concatPart}(?:${trivia}(?:\\)${trivia})*\\+${trivia}`
    + `${groupingOpen}${concatPart})+)`
    + `(?=${trivia}[),])`, "g")
  const requireSpecifier = (rel, specifier) => {
    if (specifier.startsWith("#")) {
      requireImportsSpecifier(rel, specifier)
      return
    }
    const target = resolvePackageRef(packageDirOf(rel), specifier)
    requireArchiveTarget(rel, target, "missing-import", specifier)
  }
  const requireTemplateSpecifier = (rel, raw) => {
    if (!raw.includes("${")) {
      requireSpecifier(rel, raw)
      return
    }
    const parts = raw.split(/\$\{[^}]*\}/)
    const prefix = parts[0]
    const suffix = parts.at(-1)
    if (prefix.startsWith("#")) {
      // Interpolated hash specifier: provable only as a bound
      // through the imports map -- an exact key matching the
      // static prefix/suffix whose target ships, or a pattern
      // key whose mapped directory bound has a shipped file.
      // Anything else refuses fail-closed (cycle 55, H54-3).
      const importsMap = pkg?.imports
      let proven = false
      if (importsMap && typeof importsMap === "object"
          && !Array.isArray(importsMap))
        for (const [key, mapped] of Object.entries(importsMap)) {
          if (proven) break
          const star = key.indexOf("*")
          if (star < 0) {
            if (key.startsWith(prefix) && key.endsWith(suffix)
                && key.length > prefix.length)
              proven = requireMapped(rel, key, mapped, null,
                "missing-import", false)
            continue
          }
          const keyPrefix = key.slice(0, star)
          const keySuffix = key.slice(star + 1)
          if (!prefix.startsWith(keyPrefix)
              || (keySuffix && !suffix.endsWith(keySuffix))
              || typeof mapped !== "string"
              || !mapped.includes("*")) continue
          const mappedStar = mapped.indexOf("*")
          const boundPrefix = resolvePackageRef("",
            mapped.slice(0, mappedStar)
            + prefix.slice(keyPrefix.length))
          if (boundPrefix === null) continue
          const boundSuffix = suffix
          const matches = [...byRel.keys()].filter((path) =>
            path.startsWith(boundPrefix)
            && (!boundSuffix || path.endsWith(boundSuffix))
            && path.length > boundPrefix.length)
          if (matches.length) {
            for (const match of matches) referenced.add(match)
            proven = true
          }
        }
      if (!proven)
        problems.push({ kind: "missing-import", path: raw,
          referencedBy: rel })
      return
    }
    const resolvedPrefix = resolvePackageRef(
      packageDirOf(rel), prefix)
    // resolvePackageRef drops a trailing slash; restore the
    // directory boundary so "./plugins/" cannot be satisfied
    // by a sibling "plugins-legacy/..." file.
    const pathPrefix = resolvedPrefix === null ? null
      : prefix.endsWith("/")
        ? (resolvedPrefix ? `${resolvedPrefix}/` : "")
        : resolvedPrefix
    const matches = pathPrefix === null ? []
      : [...byRel.keys()].filter((path) =>
          path.startsWith(pathPrefix)
          && (!suffix || path.endsWith(suffix))
          && path.length > pathPrefix.length)
    if (matches.length) {
      for (const match of matches) referenced.add(match)
    } else {
      problems.push({ kind: "missing-import",
        path: pathPrefix === null ? raw
          : `${pathPrefix}*${suffix}`,
        referencedBy: rel })
    }
  }
  for (const [rel, data] of byRel) {
    if (!/\.(?:mjs|cjs|js|mts|ts)$/.test(rel)) continue
    const source = textOf(data)
    for (const match of source.matchAll(specifierPattern))
      requireSpecifier(rel, match[1] ?? match[2])
    for (const match of source.matchAll(templateSpecifierPattern))
      requireTemplateSpecifier(rel, match[1])
    for (const match of source.matchAll(concatSpecifierPattern)) {
      const joined = [...(match[1] ?? match[2])
        .matchAll(/["']([^"']*)["']/g)]
        .map((part) => part[1]).join("")
      if (joined.startsWith(".") || joined.startsWith("#"))
        requireSpecifier(rel, joined)
    }
  }
  // Resolve-call closure (bug hunt cycle 52, H51-7): the
  // specifier patterns above never matched a require-resolve or
  // import-meta-resolve call, so a truncated release whose code
  // resolved a missing shipped module at runtime applied
  // "successfully" and the removal step then deleted the old
  // copy, bricking the host on its next start. Every such call
  // in shipped code is now judged: a static string form (quoted,
  // static template, or concatenation of those, grouping
  // parentheses and comment trivia allowed) naming a relative
  // target must resolve inside the archive, a self-reference or
  // "#imports" target must resolve through package.json, and a
  // bare specifier is left to Node/dependencies (node_modules
  // is never touched by an update). Anything dynamic or
  // otherwise unprovable -- an identifier/call/conditional
  // argument, an interpolated template without a relative
  // static prefix, a second argument that could redirect
  // resolution, an absolute/URL target outside the package, or
  // the resolve function handed somewhere this scan cannot
  // follow -- refuses the whole package before any install
  // file is touched, naming the exact form and file. Simple
  // aliases are followed: a createRequire result, a require or
  // import-meta alias, and a destructured/assigned resolve
  // function. Grouping parentheses around the base, around
  // the whole member, or around an aliased function are the
  // same trivial wrapper (cycle 55, H54-3): a parenthesized
  // base previously matched no pattern at all, so a truncated
  // release resolved a missing module and applied. A
  // parenthesized expression that merely contains a base
  // (conditional, logical, assignment) is unprovable and
  // refuses. The dotted call spellings are deliberately never
  // written literally in this file, so this scan does not flag
  // its own shipped source.
  const escapeRegExp = (text) =>
    text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const decodeLiteral = (raw) => {
    let out = ""
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== "\\") { out += raw[i]; continue }
      const next = raw[++i]
      if (next === undefined) return null
      if (next === "\n") continue
      if (next === "\r") { if (raw[i + 1] === "\n") i++; continue }
      const simple = { n: "\n", r: "\r", t: "\t", b: "\b",
        f: "\f", v: "\v" }
      if (next in simple) { out += simple[next]; continue }
      if (next === "0") {
        if (/[0-9]/.test(raw[i + 1] || "")) return null
        out += "\0"; continue
      }
      if (next === "x") {
        const hex = raw.slice(i + 1, i + 3)
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null
        out += String.fromCharCode(parseInt(hex, 16)); i += 2
        continue
      }
      if (next === "u") {
        if (raw[i + 1] === "{") {
          const end = raw.indexOf("}", i + 2)
          const hex = end < 0 ? "" : raw.slice(i + 2, end)
          if (!/^[0-9a-fA-F]+$/.test(hex)) return null
          const point = parseInt(hex, 16)
          if (point > 0x10ffff) return null
          out += String.fromCodePoint(point); i = end; continue
        }
        const hex = raw.slice(i + 1, i + 5)
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null
        out += String.fromCharCode(parseInt(hex, 16)); i += 4
        continue
      }
      out += next
    }
    return out
  }
  // Strip comments outside strings/templates; null when a
  // comment or literal never terminates (unprovable).
  const stripComments = (text) => {
    let out = ""
    for (let i = 0; i < text.length; i++) {
      const ch = text[i], next = text[i + 1]
      if (ch === "/" && next === "/") {
        while (i < text.length && text[i] !== "\n") i++
        out += " "; i--; continue
      }
      if (ch === "/" && next === "*") {
        const end = text.indexOf("*/", i + 2)
        if (end < 0) return null
        out += " "; i = end + 1; continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        out += ch
        for (i++; i < text.length; i++) {
          out += text[i]
          if (text[i] === "\\") { out += text[++i] ?? ""; continue }
          if (text[i] === ch) break
        }
        if (i >= text.length) return null
        continue
      }
      out += ch
    }
    return out
  }
  const splitTopLevel = (text, separator) => {
    const parts = []
    let depth = 0, start = 0, quote = null
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (quote) {
        if (ch === "\\") i++
        else if (ch === quote) quote = null
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch
      else if ("([{".includes(ch)) depth++
      else if (")]}".includes(ch)) depth--
      else if (ch === separator && depth === 0) {
        parts.push(text.slice(start, i)); start = i + 1
      }
    }
    parts.push(text.slice(start))
    return parts
  }
  const isWrapped = (text) => {
    if (!text.startsWith("(") || !text.endsWith(")")) return false
    let depth = 0, quote = null
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (quote) {
        if (ch === "\\") i++
        else if (ch === quote) quote = null
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch
      else if (ch === "(") depth++
      else if (ch === ")" && --depth === 0)
        return i === text.length - 1
    }
    return false
  }
  // Classify one resolve argument: { value } for a provably
  // static string, { prefix, suffix } for an interpolated
  // template, null for anything unprovable.
  const classifyResolveArg = (rawArg) => {
    let text = stripComments(rawArg)
    if (text === null) return null
    text = text.trim()
    while (isWrapped(text)) text = text.slice(1, -1).trim()
    if (!text) return null
    const parts = splitTopLevel(text, "+")
    if (parts.length > 1) {
      let joined = ""
      for (const part of parts) {
        const piece = classifyResolveArg(part)
        if (!piece || piece.value === undefined) return null
        joined += piece.value
      }
      return { value: joined }
    }
    const quoted = /^(["'])((?:\\.|(?!\1)[^\\])*)\1$/.exec(text)
    if (quoted) {
      const value = decodeLiteral(quoted[2])
      return value === null ? null : { value }
    }
    if (text.startsWith("`") && text.endsWith("`")
        && text.length >= 2) {
      const body = text.slice(1, -1)
      if (!body.includes("${")) {
        if (/(?<!\\)`/.test(body)) return null
        const value = decodeLiteral(body)
        return value === null ? null : { value }
      }
      const hole = body.indexOf("${")
      const close = body.lastIndexOf("}")
      if (close < hole) return null
      const prefix = decodeLiteral(body.slice(0, hole))
      const suffix = decodeLiteral(body.slice(close + 1))
      if (prefix === null || suffix === null
          || suffix.includes("`")) return null
      return { prefix, suffix }
    }
    return null
  }
  // Extract the argument text of the call whose "(" is at
  // openIndex, plus whether a non-empty second argument (which
  // could redirect resolution) is present.
  const scanCallArgs = (source, openIndex) => {
    let depth = 0, quote = null, comma = -1
    const templateHoles = []
    for (let i = openIndex; i < source.length; i++) {
      const ch = source[i], next = source[i + 1]
      if (quote) {
        if (ch === "\\") i++
        else if (quote === "`" && ch === "$" && next === "{") {
          templateHoles.push(depth); quote = null; depth++; i++
        } else if (ch === quote) quote = null
        continue
      }
      if (ch === "/" && next === "/") {
        while (i < source.length && source[i] !== "\n") i++
        continue
      }
      if (ch === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2)
        if (end < 0) return null
        i = end + 1; continue
      }
      if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue }
      if ("([{".includes(ch)) depth++
      else if (")]}".includes(ch)) {
        depth--
        if (depth === 0) {
          if (ch !== ")") return null
          return { arg: source.slice(openIndex + 1,
              comma < 0 ? i : comma),
            second: comma >= 0
              && stripComments(source.slice(comma + 1, i))
                ?.trim() !== "" }
        }
        if (ch === "}" && templateHoles.at(-1) === depth)
          { templateHoles.pop(); quote = "`" }
      } else if (ch === "," && depth === 1 && comma < 0) comma = i
    }
    return null
  }
  const unprovableResolve = (rel, form) => problems.push({
    kind: "unprovable-resolve-specifier", path: form,
    referencedBy: rel })
  const requireResolveTarget = (rel, specifier,
      fromDir = packageDirOf(rel)) => {
    const target = resolvePackageRef(fromDir, specifier)
    requireArchiveTarget(rel, target, "missing-resolve-target",
      specifier)
  }
  const requireMappedTarget = (rel, specifier, hit) => {
    if (!hit) {
      problems.push({ kind: "missing-resolve-target",
        path: specifier, referencedBy: rel })
      return
    }
    requireMapped(rel, specifier, hit.mapped, hit.capture,
      "missing-resolve-target")
  }
  const judgeResolveCall = (rel, form, rawArg, second) => {
    if (second) unprovableResolve(rel, form)
    const classified = classifyResolveArg(rawArg)
    if (!classified) { unprovableResolve(rel, form); return }
    if (classified.value === undefined) {
      // Interpolated template: only a relative static prefix
      // is a provable bound (same rule as dynamic imports).
      if (!/^\.\.?\//.test(classified.prefix)) {
        unprovableResolve(rel, form); return
      }
      const resolvedPrefix = resolvePackageRef(
        packageDirOf(rel), classified.prefix)
      const pathPrefix = resolvedPrefix === null ? null
        : classified.prefix.endsWith("/")
          ? (resolvedPrefix ? `${resolvedPrefix}/` : "")
          : resolvedPrefix
      const matches = pathPrefix === null ? []
        : [...byRel.keys()].filter((path) =>
            path.startsWith(pathPrefix)
            && (!classified.suffix
              || path.endsWith(classified.suffix))
            && path.length > pathPrefix.length)
      if (matches.length) {
        for (const match of matches) referenced.add(match)
      } else problems.push({ kind: "missing-resolve-target",
        path: pathPrefix === null ? classified.prefix
          : `${pathPrefix}*${classified.suffix}`,
        referencedBy: rel })
      return
    }
    const specifier = classified.value
    if (!specifier) unprovableResolve(rel, form)
    else if (/^\.\.?(?:\/|$)/.test(specifier)) {
      requireResolveTarget(rel, specifier)
    } else if (specifier.startsWith("#")) {
      requireMappedTarget(rel, specifier,
        lookupMapped(pkg?.imports, specifier))
    } else if (pkg?.name && (specifier === pkg.name
        || specifier.startsWith(`${pkg.name}/`))) {
      const key = specifier === pkg.name ? "."
        : `./${specifier.slice(pkg.name.length + 1)}`
      requireMappedTarget(rel, specifier,
        lookupMapped(pkg?.exports, key))
    } else if (specifier.startsWith("/")
        || /^[A-Za-z]:[\\/]/.test(specifier)
        || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier)
          && !specifier.startsWith("node:")) {
      // Absolute or URL target: outside the package, so its
      // presence in the archive can never be proven.
      unprovableResolve(rel, form)
    }
    // Otherwise a bare specifier (node: builtin or a dependency
    // in node_modules, which an update never removes).
  }
  // Unprovable-concatenation dynamic import/require closure
  // (bug hunt cycle 65, H63-7): a dynamic call whose argument
  // concatenates literal parts with any non-literal part (an
  // identifier, a call, a conditional, an interpolated
  // template) matched none of the specifier patterns above --
  // the quoted pattern suppresses a first literal followed by
  // a plus, the template pattern suppresses a template
  // followed by a plus, and the concat pattern requires every
  // part quoted -- so a truncated release whose code built a
  // relative specifier that way applied "successfully" and
  // the removal step deleted the old copy of the named
  // module, bricking the host on its next start. The exact
  // target cannot be proven from the literal parts (a bound
  // such as a directory prefix is satisfied by any sibling
  // file), so the whole package refuses here, before any
  // install file is touched, naming the exact static bound
  // with each non-literal part shown as a star. An
  // all-literal concatenation is exact and was judged above;
  // one mixing a static template part with quoted parts was
  // matched by neither pattern, so its joined specifier is
  // judged exactly here. Grouping parentheses around the
  // whole concatenation or any part and comment trivia are
  // unwrapped the same way the resolve scan unwraps them. A
  // member call on some other object is not a dynamic import
  // or the ambient require and is left alone. A concatenation
  // with no literal part at all names nothing static to judge
  // (the plain dynamic form), and an unscannable argument is
  // left to the module parse check below, which refuses an
  // unparseable file by name; neither is guessed at here, so
  // pattern text in shipped code is never mistaken for a
  // call. The literal call spellings are deliberately never
  // written in this comment, so this scan does not flag its
  // own shipped source.
  const dynamicCallPattern = new RegExp(
    `(?<![A-Za-z0-9_$.])(import|require)${trivia}`
    + `(?:\\?\\.${trivia})?\\(`, "g")
  for (const [rel, data] of byRel) {
    if (!/\.(?:mjs|cjs|js|mts|ts)$/.test(rel)) continue
    const source = textOf(data)
    for (const match of source.matchAll(dynamicCallPattern)) {
      const unprovableConcat = (bound) => problems.push({
        kind: "unprovable-import-specifier",
        path: bound && /[^*]/.test(bound)
          ? bound.replace(/[^\x20-\x7e]/g, "?").slice(0, 160)
          : match[1],
        referencedBy: rel })
      const scanned = scanCallArgs(source,
        match.index + match[0].length - 1)
      if (!scanned) continue
      let text = stripComments(scanned.arg)
      if (text === null) continue
      text = text.trim()
      while (isWrapped(text)) text = text.slice(1, -1).trim()
      const parts = splitTopLevel(text, "+")
      if (parts.length < 2) continue
      const classified = parts.map(
        (part) => classifyResolveArg(part))
      if (classified.every((piece) => !piece)) continue
      if (classified.every((piece) =>
          piece && piece.value !== undefined)) {
        const hasTemplatePart = parts.some((part) => {
          let piece = stripComments(part)?.trim() ?? ""
          while (isWrapped(piece)) piece = piece.slice(1, -1).trim()
          return piece.startsWith("`")
        })
        if (hasTemplatePart) {
          const joined = classified
            .map((piece) => piece.value).join("")
          if (joined.startsWith(".") || joined.startsWith("#"))
            requireSpecifier(rel, joined)
        }
        continue
      }
      unprovableConcat(classified.map((piece) =>
        piece?.value !== undefined ? piece.value
          : piece ? `${piece.prefix}*${piece.suffix}` : "*"
      ).join(""))
    }
  }
  const IDENT = "[A-Za-z_$][A-Za-z0-9_$]*"
  for (const [rel, data] of byRel) {
    if (!/\.(?:mjs|cjs|js|mts|ts)$/.test(rel)) continue
    const source = textOf(data)
    // Alias discovery (simple assignments only; anything more
    // complex leaves the resolve form unprovable below).
    const createNames = new Set(["createRequire"])
    for (const match of source.matchAll(new RegExp(
        `\\bcreateRequire${trivia}(?:as|:)${trivia}(${IDENT})`,
        "g"))) createNames.add(match[1])
    const requireAliases = new Set()
    const metaAliases = new Set()
    const directFns = new Set()
    const assigned = (rhs) => new RegExp(
      `(?<![A-Za-z0-9_$.])(${IDENT})${trivia}`
      + `=(?![=>])${trivia}(?:${rhs})`, "g")
    // Grouping parentheses (with an optional comma-sequence
    // prefix whose last operand is the base) around a base,
    // member or aliased function: the same trivial wrapper
    // everywhere below (cycle 55, H54-3).
    const groupOpen = `(?:\\(${trivia}`
      + `(?:[^(),;]*,${trivia})*)*`
    // Plain grouping for the unanchored whole-file scans: the
    // sequence form there backtracks over every call argument
    // list in large modules, and a sequence base is still
    // judged from its base token plus the closing grouping.
    const groupOpenPlain = `(?:\\(${trivia})*`
    const groupClose = `(?:${trivia}\\))*`
    for (const name of createNames)
      for (const match of source.matchAll(assigned(
          `${groupOpen}(?:${IDENT}${trivia}\\.${trivia})?`
          + `${escapeRegExp(name)}${groupClose}${trivia}\\(`)))
        requireAliases.add(match[1])
    const requireBase = `(?:\\bmodule\\b${groupClose}`
      + `${trivia}\\.${trivia}require\\b|\\brequire\\b)`
    const metaBase = `\\bimport${trivia}\\.${trivia}meta\\b`
    const grouped = (base) =>
      `${groupOpen}(?:${base})${groupClose}`
    const groupedPlain = (base) =>
      `${groupOpenPlain}(?:${base})${groupClose}`
    for (const match of source.matchAll(assigned(
        `${grouped(requireBase)}(?![A-Za-z0-9_$.(])`)))
      requireAliases.add(match[1])
    for (const match of source.matchAll(assigned(
        `${grouped(metaBase)}(?![A-Za-z0-9_$.])`)))
      metaAliases.add(match[1])
    // Alias-to-alias assignments, grouped or plain, until no
    // new name is learned (bounded by the names in the file).
    for (let round = 0; round < 8; round++) {
      const beforeCount = requireAliases.size + metaAliases.size
      for (const [names, set] of [[requireAliases, requireAliases],
          [metaAliases, metaAliases]])
        for (const name of [...names])
          for (const match of source.matchAll(assigned(
              `${grouped(`\\b${escapeRegExp(name)}\\b`)}`
              + `(?![A-Za-z0-9_$.(])`)))
            set.add(match[1])
      if (requireAliases.size + metaAliases.size === beforeCount)
        break
    }
    const memberResolve = `(?:${trivia}\\.${trivia}resolve`
      + `|${trivia}\\?\\.${trivia}resolve`
      + `|${trivia}\\[${trivia}["'\`]resolve["'\`]${trivia}\\])`
    const aliasBases = [...requireAliases, ...metaAliases]
      .map(escapeRegExp)
    const baseAlternatives = `(?:${requireBase}|${metaBase}`
      + (aliasBases.length
        ? `|\\b(?:${aliasBases.join("|")})\\b` : "") + ")"
    const anyBase = grouped(baseAlternatives)
    const headBase = groupedPlain(baseAlternatives)
    for (const match of source.matchAll(assigned(
        `${anyBase}${memberResolve}${groupClose}`
        + `(?![A-Za-z0-9_$(.])`)))
      directFns.add(match[1])
    for (const match of source.matchAll(new RegExp(
        // Plain grouping only, and a bounded default value:
        // an unbounded [^}]* here backtracks across whole
        // large modules (measured >45s on runtime.mjs).
        `(?:\\(${trivia})*\\{${trivia}resolve${trivia}`
        + `(?::${trivia}(${IDENT}))?`
        + `(?:${trivia}=[^};\\n]{0,80})?`
        + `${trivia}\\}${trivia}=(?![=>])${trivia}${anyBase}`
        + `(?![A-Za-z0-9_$.(])`, "g")))
      directFns.add(match[1] || "resolve")
    // Direct-function alias-to-alias, grouped or plain.
    for (let round = 0; round < 8; round++) {
      const beforeCount = directFns.size
      for (const name of [...directFns])
        for (const match of source.matchAll(assigned(
            `${grouped(`\\b${escapeRegExp(name)}\\b`)}`
            + `(?![A-Za-z0-9_$.(])`)))
          directFns.add(match[1])
      if (directFns.size === beforeCount) break
    }
    // Every resolve-form occurrence must be a direct call
    // (judged above) or the simple alias assignment just
    // followed; any other use is unprovable and refuses.
    const headPattern = new RegExp(
      `(${headBase})${memberResolve}`, "g")
    for (const match of source.matchAll(headPattern)) {
      const base = /\bimport\b[\s\S]*\bmeta\b/.test(match[1])
        ? "import.meta"
        : /\bmodule\b/.test(match[1]) ? "module.require"
        : (match[1].match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || [])
            .at(-1) || "require"
      const form = `${base}.resolve`
      const rest = source.slice(match.index + match[0].length)
      // Grouping may close around the whole member before the
      // call parenthesis.
      const call = new RegExp(
        `^${groupClose}${trivia}(?:\\?\\.${trivia})?\\(`)
        .exec(rest)
      if (call) {
        const scanned = scanCallArgs(source,
          match.index + match[0].length + call[0].length - 1)
        if (!scanned) unprovableResolve(rel, form)
        else judgeResolveCall(rel, form, scanned.arg,
          scanned.second)
        continue
      }
      const pathsCall = new RegExp(
        `^${groupClose}${trivia}\\.${trivia}paths${trivia}`
        + `(?:\\?\\.${trivia})?\\(`).exec(rest)
      if (pathsCall) {
        const scanned = scanCallArgs(source,
          match.index + match[0].length + pathsCall[0].length - 1)
        if (!scanned) unprovableResolve(rel, form)
        else judgeResolveCall(rel, form, scanned.arg,
          scanned.second)
        continue
      }
      const before = source.slice(
        Math.max(0, match.index - 200), match.index)
      const aliasAssign = new RegExp(
        `(?<![A-Za-z0-9_$.])(${IDENT})${trivia}`
        + `=(?![=>])${trivia}${groupOpen}$`).exec(before)
      // Assignment ends at ; , ) ] } or at a newline that does
      // not continue the expression with . ( or [ (ASI);
      // grouping around the member may close first.
      const terminated = /^(?:\s*\))*\s*(?:[;,)\]}]|$)/
          .test(rest)
        || /^(?:\s*\))*\s*\n(?!\s*[.\(\[])/.test(rest)
      if (aliasAssign && directFns.has(aliasAssign[1])
          && terminated) continue
      unprovableResolve(rel, form)
    }
    // Direct calls of an aliased resolve function, and of an
    // aliased require itself (its relative targets are the
    // same closure), are judged the same way.
    for (const name of directFns) {
      const callPattern = new RegExp(
        `(?<![A-Za-z0-9_$.])${groupOpenPlain}`
        + `${escapeRegExp(name)}${groupClose}${trivia}`
        + `(?:\\?\\.${trivia})?\\(`, "g")
      for (const match of source.matchAll(callPattern)) {
        const scanned = scanCallArgs(source,
          match.index + match[0].length - 1)
        if (!scanned) unprovableResolve(rel, name)
        else judgeResolveCall(rel, name, scanned.arg,
          scanned.second)
      }
    }
    for (const name of requireAliases) {
      const callPattern = new RegExp(
        `(?<![A-Za-z0-9_$.])${groupOpenPlain}`
        + `${escapeRegExp(name)}${groupClose}${trivia}`
        + `(?:\\?\\.${trivia})?\\(`, "g")
      for (const match of source.matchAll(callPattern)) {
        const scanned = scanCallArgs(source,
          match.index + match[0].length - 1)
        if (!scanned) unprovableResolve(rel, name)
        else judgeResolveCall(rel, name, scanned.arg,
          scanned.second)
      }
    }
    // Parenthesized expressions that merely contain a base or
    // aliased function (conditional, logical, assignment, a
    // call result) followed by the resolve member or a call
    // are unprovable and refuse (cycle 55, H54-3); an exact
    // base/member, optionally behind a comma sequence, was
    // already judged above. A grouped require call itself is
    // judged here, since the specifier patterns need the
    // keyword beside its parenthesis.
    // Matching parentheses in one pass (a per-paren rescan is
    // quadratic on a crafted archive).
    const parenMatches = new Map()
    {
      const stack = []
      let quote = null
      for (let i = 0; i < source.length; i++) {
        const ch = source[i], next = source[i + 1]
        if (quote) {
          if (ch === "\\") i++
          else if (quote === "`" && ch === "$" && next === "{") {
            stack.push({ ch: "${", index: i }); quote = null; i++
          } else if (ch === quote) quote = null
          continue
        }
        if (ch === "/" && next === "/") {
          while (i < source.length && source[i] !== "\n") i++
          continue
        }
        if (ch === "/" && next === "*") {
          const end = source.indexOf("*/", i + 2)
          if (end < 0) break
          i = end + 1; continue
        }
        if (ch === '"' || ch === "'" || ch === "`") {
          quote = ch; continue
        }
        if ("([{".includes(ch)) stack.push({ ch, index: i })
        else if (")]}".includes(ch)) {
          const top = stack.at(-1)
          const opener = ch === ")" ? "(" : ch === "]" ? "["
            : "{"
          if (top?.ch === opener) {
            stack.pop()
            if (ch === ")") parenMatches.set(top.index, i)
          } else if (ch === "}" && top?.ch === "${") {
            stack.pop(); quote = "`"
          }
        }
      }
    }
    const aliasNames = [...requireAliases, ...metaAliases,
      ...directFns]
    const exactBase = new RegExp(
      "^(?:require|module\\s*\\.\\s*require"
      + "|import\\s*\\.\\s*meta"
      + (aliasNames.length
        ? `|(?:${aliasNames.map(escapeRegExp).join("|")})` : "")
      + ")$")
    const exactMember = new RegExp(
      "^(?:require|module\\s*\\.\\s*require"
      + "|import\\s*\\.\\s*meta"
      + ([...requireAliases, ...metaAliases].length
        ? `|(?:${[...requireAliases, ...metaAliases]
            .map(escapeRegExp).join("|")})` : "")
      + ")\\s*(?:\\.\\s*resolve|\\?\\.\\s*resolve"
      + "|\\[\\s*[\"'`]resolve[\"'`]\\s*\\])$")
    for (const i of [...parenMatches.keys()]
        .sort((a, b) => a - b)) {
      const close = parenMatches.get(i)
      const after = source.slice(close + 1)
      const memberAfter = new RegExp(
        `^${trivia}(?:\\.${trivia}resolve\\b`
        + `|\\?\\.${trivia}resolve\\b`
        + `|\\[${trivia}["'\`]resolve["'\`]${trivia}\\]`
        + `|\\.${trivia}require\\b${trivia}`
        + `(?:\\.${trivia}resolve\\b`
        + `|\\?\\.${trivia}resolve\\b`
        + `|\\[${trivia}["'\`]resolve["'\`]${trivia}\\]))`)
        .test(after)
      const callAfter = new RegExp(
        `^${trivia}(?:\\?\\.${trivia})?\\(`).exec(after)
      if (!memberAfter && !callAfter) continue
      const stripped = stripComments(source.slice(i + 1, close))
      if (stripped === null) continue
      let inner = stripped.trim()
      while (isWrapped(inner)) inner = inner.slice(1, -1).trim()
      const lastOperand = splitTopLevel(inner, ",")
        .at(-1).trim()
      let operand = lastOperand
      while (isWrapped(operand))
        operand = operand.slice(1, -1).trim()
      // Grouping around the base inside a grouped member:
      // normalize a parenthesized dotted name to the name.
      for (let round = 0; round < 4; round++) {
        const next = operand.replace(
          /\(\s*([A-Za-z_$][A-Za-z0-9_$]*(?:\s*\.\s*[A-Za-z_$][A-Za-z0-9_$]*)?)\s*\)/g,
          "$1")
        if (next === operand) break
        operand = next
      }
      if (memberAfter && exactBase.test(operand)) continue
      if (callAfter && exactMember.test(operand)) continue
      if (callAfter && exactBase.test(operand)) {
        // Grouped require/alias call: plain-grouped aliases
        // were judged by their call patterns above; the bare
        // bases and comma-sequence forms were not.
        const sequence = splitTopLevel(inner, ",").length > 1
        if (sequence
            || /^(?:require|module\s*\.\s*require)$/
              .test(operand)) {
          const scanned = scanCallArgs(source,
            close + 1 + callAfter[0].length - 1)
          if (!scanned) unprovableResolve(rel, operand)
          else judgeResolveCall(rel, operand, scanned.arg,
            scanned.second)
        }
        continue
      }
      // Top-level skeleton only: a base token nested inside a
      // function body, object or call argument is not the
      // value of this parenthesized expression (an IIFE using
      // the meta URL is ordinary shipped code), and any
      // resolve form in there is judged by the scans above.
      const blanked = (() => {
        const noStrings = inner.replace(
          /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
          '""')
        let depth = 0, out = ""
        for (const ch of noStrings) {
          if ("([{".includes(ch)) { depth++; out += ch; continue }
          if (")]}".includes(ch)) {
            depth = Math.max(0, depth - 1); out += ch; continue
          }
          out += depth ? " " : ch
        }
        return out
      })()
      // A base token read through another member (the meta
      // URL, the require cache) is not the resolve value.
      const hasBaseToken = (pattern) => {
        for (const match of blanked.matchAll(pattern)) {
          const following = blanked.slice(
            match.index + match[0].length)
          const member =
            /^\s*(?:\?\.|\.)\s*([A-Za-z_$][A-Za-z0-9_$]*)/
              .exec(following)
          if (!member || member[1] === "resolve"
              || member[1] === "require") return true
        }
        return false
      }
      const metaToken = hasBaseToken(
        /\bimport\s*\.\s*meta\b/g)
      const moduleToken = hasBaseToken(/\bmodule\b/g)
      const aliasToken = aliasNames.find((name) =>
        hasBaseToken(new RegExp(
          `\\b${escapeRegExp(name)}\\b`, "g")))
      if (!metaToken && !moduleToken && !aliasToken
          && !hasBaseToken(/\brequire\b/g)) continue
      const baseName = metaToken ? "import.meta"
        : moduleToken ? "module.require"
        : aliasToken || "require"
      const memberInside = /(?:\.\s*resolve\b|\[\s*\])/
        .test(blanked)
      unprovableResolve(rel,
        memberAfter || memberInside
          ? `${baseName}.resolve` : baseName)
    }
  }
  // Worker-script, import-map and worker-constructor closure
  // (bug hunt cycle 74, H73-3): the scans above never judged
  // the other ways shipped code loads a sibling file at
  // runtime -- a worker script loading helpers through the
  // importScripts global, an import map declared in a shipped
  // page, or a Worker/SharedWorker constructor naming its
  // script -- so a truncated release missing that helper,
  // mapped module or worker script applied "successfully" and
  // the removal step then deleted the old copy, bricking the
  // extension on its next start. Every such reference is now
  // judged before any install file is touched, under the same
  // rules as the import closure: a static string form (quoted,
  // static template, all-literal concatenation, grouping
  // parentheses and comment trivia allowed, a URL-constructor
  // wrapper around a worker script included) must resolve
  // exactly to a shipped file, an interpolated template is
  // proven from its static prefix/suffix bound (at least one
  // shipped file must match, else the whole directory the
  // code loads from is absent), and a concatenation with a
  // non-literal part, or an interpolated template with no
  // static prefix, refuses fail-closed naming the exact bound
  // (the H63-7 rule). A bare name is relative to the loading
  // file, a root-relative name resolves at the extension root
  // for extension files (the package root otherwise), and an
  // external URL names no archive file an update could
  // delete. A plain dynamic argument names nothing static to
  // judge and is left alone, exactly as a plain dynamic
  // import is; a member call/constructor on another object is
  // not the platform global. An import map that does not
  // parse, or whose value is not a URL-like string, refuses:
  // the browser would reject the whole map and every bare
  // specifier it was meant to resolve would fail. The literal
  // call spellings are deliberately never written in this
  // comment, so this scan does not flag its own shipped
  // source.
  const isExternalRef = (ref) => ref.startsWith("//")
    || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(ref)
  const rootBaseOf = (rel) =>
    rel.startsWith("extension/") ? "extension" : ""
  // Resolve a URL-style reference: root-relative names clamp
  // at the extension/package root the way URL normalization
  // does, relative names resolve beside the loading file and
  // may not escape the package.
  const resolveUrlRef = (rel, ref) => {
    const clean = ref.split(/[?#]/)[0]
    const rooted = clean.startsWith("/")
    const base = rooted
      ? (rootBaseOf(rel) ? [rootBaseOf(rel)] : [])
      : packageDirOf(rel) ? packageDirOf(rel).split("/") : []
    const floor = rooted ? base.length : 0
    const segments = [...base]
    for (const segment of clean.split("/")) {
      if (!segment || segment === ".") continue
      if (segment === "..") {
        if (segments.length <= floor) {
          if (rooted) continue
          return null
        }
        segments.pop()
      } else segments.push(segment)
    }
    return segments.join("/")
  }
  const urlProblem = (kind, path, referencedBy) => {
    const clean = String(path)
      .replace(/[^\x20-\x7e]/g, "?").slice(0, 160)
    if (!problems.some((problem) => problem.kind === kind
        && problem.path === clean
        && problem.referencedBy === referencedBy))
      problems.push({ kind, path: clean, referencedBy })
  }
  const judgeUrlRef = (rel, kinds, classified) => {
    if (classified.value !== undefined) {
      const value = classified.value
      if (!value || value.startsWith("#")) {
        urlProblem(kinds.unprovable, value || kinds.form, rel)
        return
      }
      if (isExternalRef(value)) return
      const target = resolveUrlRef(rel, value)
      if (value.endsWith("/")) {
        const prefix = target === null ? null
          : target ? `${target}/` : ""
        const matches = prefix === null ? []
          : [...byRel.keys()].filter((path) =>
              path.startsWith(prefix) && path.length > prefix.length)
        if (matches.length) {
          for (const match of matches) referenced.add(match)
        } else urlProblem(kinds.missing,
          prefix === null ? value : `${prefix}*`, rel)
        return
      }
      if (target && byRel.has(target)) referenced.add(target)
      else urlProblem(kinds.missing,
        target || "(outside package)", rel)
      return
    }
    const { prefix, suffix } = classified
    if (isExternalRef(prefix)) return
    if (!prefix) {
      urlProblem(kinds.unprovable, `*${suffix}`, rel)
      return
    }
    const resolvedPrefix = resolveUrlRef(rel, prefix)
    const pathPrefix = resolvedPrefix === null ? null
      : prefix.endsWith("/")
        ? (resolvedPrefix ? `${resolvedPrefix}/` : "")
        : resolvedPrefix
    const matches = pathPrefix === null ? []
      : [...byRel.keys()].filter((path) =>
          path.startsWith(pathPrefix)
          && (!suffix || path.endsWith(suffix))
          && path.length > pathPrefix.length)
    if (matches.length) {
      for (const match of matches) referenced.add(match)
    } else urlProblem(kinds.missing,
      pathPrefix === null ? `${prefix}*${suffix}`
        : `${pathPrefix}*${suffix}`, rel)
  }
  const judgeUrlArg = (rel, kinds, rawArg, urlCtor = false) => {
    let text = stripComments(rawArg)
    if (text === null) return
    text = text.trim()
    while (isWrapped(text)) text = text.slice(1, -1).trim()
    if (!text) return
    const parts = splitTopLevel(text, "+")
    if (parts.length > 1) {
      const classified = parts.map(
        (part) => classifyResolveArg(part))
      if (classified.every((piece) => !piece)) return
      if (classified.every((piece) =>
          piece && piece.value !== undefined)) {
        judgeUrlRef(rel, kinds,
          { value: classified.map((piece) => piece.value)
              .join("") })
        return
      }
      urlProblem(kinds.unprovable, classified.map((piece) =>
        piece?.value !== undefined ? piece.value
          : piece ? `${piece.prefix}*${piece.suffix}` : "*"
      ).join(""), rel)
      return
    }
    const classified = classifyResolveArg(text)
    if (classified) {
      judgeUrlRef(rel, kinds, classified)
      return
    }
    if (urlCtor) {
      const ctor = /^new\s+URL\s*\(/.exec(text)
      if (ctor) {
        const scanned = scanCallArgs(text, ctor[0].length - 1)
        if (scanned) judgeUrlArg(rel, kinds, scanned.arg)
      }
    }
    // Otherwise a plain dynamic argument: nothing static to
    // judge, left alone like a plain dynamic import.
  }
  // Inner text of the call whose "(" is at openIndex, for the
  // multi-argument worker-script loader; null when the call
  // never closes (the parse check below refuses that file).
  const scanCallInner = (source, openIndex) => {
    let depth = 0, quote = null
    const templateHoles = []
    for (let i = openIndex; i < source.length; i++) {
      const ch = source[i], next = source[i + 1]
      if (quote) {
        if (ch === "\\") i++
        else if (quote === "`" && ch === "$" && next === "{") {
          templateHoles.push(depth); quote = null; depth++; i++
        } else if (ch === quote) quote = null
        continue
      }
      if (ch === "/" && next === "/") {
        while (i < source.length && source[i] !== "\n") i++
        continue
      }
      if (ch === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2)
        if (end < 0) return null
        i = end + 1; continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch; continue
      }
      if ("([{".includes(ch)) depth++
      else if (")]}".includes(ch)) {
        depth--
        if (depth === 0)
          return ch === ")"
            ? source.slice(openIndex + 1, i) : null
        if (ch === "}" && templateHoles.at(-1) === depth)
          { templateHoles.pop(); quote = "`" }
      }
    }
    return null
  }
  const importScriptsKinds = {
    missing: "missing-import-scripts-target",
    unprovable: "unprovable-import-scripts-specifier",
    form: "importScripts" }
  const workerKinds = {
    missing: "missing-worker-target",
    unprovable: "unprovable-worker-specifier",
    form: "Worker" }
  const importScriptsPattern = new RegExp(
    `(?<![A-Za-z0-9_$.])`
    + `(?:(?:self|globalThis)${trivia}\\.${trivia})?`
    + `importScripts${trivia}(?:\\?\\.${trivia})?\\(`, "g")
  const workerPattern = new RegExp(
    `\\bnew${trivia}${groupingOpen}`
    + `(?:(?:self|window|globalThis)${trivia}\\.${trivia})?`
    + `(?:Worker|SharedWorker)${trivia}(?:${trivia}\\))*`
    + `${trivia}\\(`, "g")
  for (const [rel, data] of byRel) {
    if (!/\.(?:mjs|cjs|js|mts|ts)$/.test(rel)) continue
    const source = textOf(data)
    for (const match of source.matchAll(importScriptsPattern)) {
      const inner = scanCallInner(source,
        match.index + match[0].length - 1)
      if (inner === null) continue
      for (const arg of splitTopLevel(inner, ","))
        judgeUrlArg(rel, importScriptsKinds, arg)
    }
    for (const match of source.matchAll(workerPattern)) {
      const scanned = scanCallArgs(source,
        match.index + match[0].length - 1)
      if (scanned)
        judgeUrlArg(rel, workerKinds, scanned.arg, true)
    }
  }
  const importmapKinds = {
    missing: "missing-importmap-target",
    unprovable: "unprovable-importmap-target",
    form: "importmap" }
  for (const [rel, data] of byRel) {
    if (!rel.endsWith(".html")) continue
    for (const match of textOf(data).matchAll(
        /<script\b([^>]*)>([\s\S]*?)<\/script(?:\s[^>]*)?>/gi)) {
      const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/i
        .exec(match[1])
      if ((type?.[1] ?? type?.[2] ?? type?.[3] ?? "")
          .trim().toLowerCase() !== "importmap") continue
      let map = null
      try { map = JSON.parse(match[2].trim()) } catch { map = null }
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        urlProblem("unparseable-importmap", rel, rel)
        continue
      }
      const judgeMap = (entries) => {
        if (entries === undefined) return true
        if (!entries || typeof entries !== "object"
            || Array.isArray(entries)) return false
        for (const [key, value] of Object.entries(entries)) {
          if (typeof value !== "string" || !value) {
            urlProblem(importmapKinds.unprovable, key, rel)
          } else if (isExternalRef(value)) continue
          else if (!/^\.\.?\//.test(value)
              && !value.startsWith("/"))
            urlProblem(importmapKinds.unprovable, value, rel)
          else judgeUrlRef(rel, importmapKinds, { value })
        }
        return true
      }
      if (!judgeMap(map.imports))
        urlProblem("unparseable-importmap", rel, rel)
      if (map.scopes !== undefined) {
        if (!map.scopes || typeof map.scopes !== "object"
            || Array.isArray(map.scopes)
            || !Object.values(map.scopes).every(judgeMap))
          urlProblem("unparseable-importmap", rel, rel)
      }
    }
  }
  // Present is not enough: a zero-byte or unparseable file bricks
  // the same way a missing one does. Code/config/page files and
  // everything referenced above must be non-empty; every shipped
  // JSON must parse; classic scripts must parse as scripts; and
  // every shipped ES module must parse as a module. A .js file
  // is a module when the package is type:module (dist/) or the
  // source itself carries module syntax (an extension module
  // service worker); extension .js files otherwise stay classic
  // scripts, and a .cjs file is always a classic script, so
  // module syntax inside one is the corruption it is.
  const moduleSources = []
  for (const [rel, data] of byRel) {
    const length = Buffer.isBuffer(data) ? data.length
      : String(data ?? "").length
    if (!length && (referenced.has(rel)
      || /\.(?:mjs|cjs|js|mts|ts|json|html|css|ps1|sh)$/.test(rel)))
      problems.push({ kind: "empty-file", path: rel })
    if (!length) continue
    if (rel.endsWith(".json")) {
      try { JSON.parse(textOf(data)) }
      catch {
        // The identity files already recorded this exact problem
        // above; never report one broken file twice.
        if (!problems.some((problem) =>
          problem.kind === "unparseable-json" && problem.path === rel))
          problems.push({ kind: "unparseable-json", path: rel })
      }
    }
    if (rel.endsWith(".mjs")) {
      moduleSources.push({ path: rel, source: textOf(data) })
    } else if (/\.(?:js|cjs)$/.test(rel)) {
      const source = textOf(data)
      const isModule = rel.endsWith(".js")
        && ((pkg?.type === "module" && !rel.startsWith("extension/"))
          || /^\s*(?:import(?=[\s"'({])|export\s)/m.test(source)
          || source.includes("import.meta"))
      if (isModule) moduleSources.push({ path: rel, source })
      else {
        try { new Script(source, { filename: rel }) }
        catch { problems.push({ kind: "unparseable-script", path: rel }) }
      }
    }
  }
  const badModules = unparseableModules(moduleSources)
  if (badModules === null)
    problems.push({ kind: "module-parse-check-failed",
      path: "package",
      referencedBy: `${moduleSources.length} shipped modules` })
  else
    for (const path of badModules)
      problems.push({ kind: "unparseable-module", path })
  if (problems.length) throw packageIncomplete(problems)
}

// --- Apply with backup + rollback. -------------------------------
// Both proven identity halves of the install. H81-6: judging a
// mixed-version install by its oldest half alone (package.json
// 0.6 beside extension/manifest.json 0.9 reported 0.6) made a
// 0.8 release look like an update, and applying it downgraded
// the 0.9 half. The newest half is therefore the floor for
// every version comparison (check state, apply eligibility,
// journal repair, check cache): a release below it never
// applies. The oldest half still names the version being
// repaired from, so a stale half beside a current one is
// offered the complete release at (or above) the newest half
// and repaired, instead of reading up-to-date forever.
async function readInstallVersions(installRoot) {
  try {
    const pkg = JSON.parse(await readFile(
      join(installRoot, "package.json"), "utf8"))
    const manifest = JSON.parse(await readFile(
      join(installRoot, "extension", "manifest.json"), "utf8"))
    // Same identity shape as package validation: a falsy or
    // non-object install identity file is invalid explicitly,
    // never by an incidental property-access throw.
    const plainObject = (value) => value
      && typeof value === "object" && !Array.isArray(value)
    if (!plainObject(pkg) || !plainObject(manifest))
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    const version = displayOf(pkg.version)
    const manifestVersion = displayOf(manifest.version)
    if (pkg.name !== "maxrouter" || !version || !manifestVersion
      || manifest.key !== EXISTING_BROWSER_EXTENSION_KEY)
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    const cmp = compareDisplayVersions(manifestVersion, version)
    return Object.freeze({
      packageVersion: version, manifestVersion,
      oldest: cmp < 0 ? manifestVersion : version,
      newest: cmp < 0 ? version : manifestVersion,
      mixed: cmp !== 0
    })
  } catch (error) {
    if (error?.message === "SELF_UPDATE_INSTALL_INVALID") throw error
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  }
}
// H81-6: applying a release below the newest proven half would
// downgrade that half, whatever the stale half claims. Refuse
// before any state or install file is written, naming both
// halves and the exact next step. Applying at exactly the
// newest half is the repair of a stale half, not a downgrade,
// and stays allowed here; the handler still refuses a plain
// same-version apply with no journal and no mixed half.
function downgradeRefusal(versions, toVersion) {
  const error = fail("SELF_UPDATE_NOT_NEWER")
  error.innerStage = "update-apply"
  error.detail = Object.freeze({
    why: `This install already proves MaxRouter ${versions.newest} `
      + `(package.json ${versions.packageVersion}, `
      + `extension/manifest.json ${versions.manifestVersion}), so `
      + `applying ${toVersion} would downgrade its newest half.`,
    where: "self-update version comparison against the newest "
      + "proven install half, before any install file is "
      + "replaced or removed",
    innerStage: "update-apply",
    nextStep: "Nothing was changed and the previous version is "
      + "intact. Do not retry this release; update only to a "
      + `release at or above ${versions.newest}, or re-extract `
      + "the complete newest release from GitHub over this "
      + "folder and re-run the existing-browser setup.",
    fromVersion: versions.oldest, toVersion,
    newestVersion: versions.newest
  })
  return error
}
// The check verdict for one latest release against both halves,
// in the existing states only. The reported current version is
// the half the verdict is about: the oldest when an update or
// repair is offered (the version being repaired from), the
// newest when the install is ahead of the release (the half
// that must not be downgraded). A mixed install whose newest
// half equals the latest release is a repair offer, never
// up-to-date; a release below the newest half is ahead, even
// when it sits above the oldest half.
function checkVerdict(versions, latestVersion) {
  const cmp = compareDisplayVersions(latestVersion, versions.newest)
  if (cmp > 0 || (cmp === 0 && versions.mixed))
    return { state: "update-available",
      currentVersion: versions.oldest, latestVersion }
  if (cmp < 0)
    return { state: "ahead-of-release",
      currentVersion: versions.newest, latestVersion }
  return { state: "up-to-date",
    currentVersion: versions.newest, latestVersion }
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
// H81-5: Windows and macOS default filesystems are
// case-insensitive, so a realpath that differs only in letter
// case names the same folder there; other POSIX filesystems
// stay exact, where the two spellings really are two folders.
const caseInsensitivePlatform = (platform) =>
  platform === "win32" || platform === "darwin"
const sameRealPath = (a, b, platform) => a !== null && b !== null
  && (caseInsensitivePlatform(platform)
    ? a.toLowerCase() === b.toLowerCase() : a === b)
// Create/verify a directory chain below a base that is already a
// verified real directory, one level at a time: a symlinked or
// junction component (planted before the update, or swapped in
// mid-apply after preflight, bug hunt cycle 60 H60-5) refuses
// instead of being followed by a recursive mkdir, and the final
// realpath must be exactly the lexical chain below the base.
async function ensureRealDirChain(base, segments,
  { platform = process.platform, mode = undefined } = {}) {
  let current = base
  for (const segment of segments) {
    current = join(current, segment)
    let info = await lstat(current).catch((error) => {
      if (error?.code === "ENOENT") return null
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    })
    if (!info) {
      await mkdir(current, mode === undefined ? {} : { mode })
        .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
      info = await lstat(current).catch(() => null)
    }
    if (!info?.isDirectory() || info.isSymbolicLink())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
  }
  const real = await realpath(current).catch(() => null)
  if (!sameRealPath(real, current, platform))
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  return current
}
async function writeAtomically(target, data, mode = 0o644,
  { platform = process.platform, renameImpl = undefined,
    expectedParentReal = null } = {}) {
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
    // The temp file proves where the rename would land: if the
    // parent was swapped for a symlink/junction after preflight
    // (H60-5), the temp was created outside the verified folder
    // and the rename must not follow it there. Remove only the
    // random-named temp this call just created, then refuse.
    if (expectedParentReal !== null) {
      const parentReal = await realpath(dirname(target))
        .catch(() => null)
      if (!sameRealPath(parentReal, expectedParentReal, platform))
        throw fail("SELF_UPDATE_INSTALL_INVALID")
    }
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
    // H67-7: case variants alias node_modules/.git on a
    // case-insensitive filesystem; never delete from them.
    || segments.some(isProtectedSegment))
    return false
  if (CREDENTIAL_NAME.test(`package/${rel}`)) return false
  // Only paths a release can actually ship (package.json "files")
  // are removable: a recorded user file elsewhere in the install
  // folder (notes, backups) is never deleted by an update.
  const shippedRoots = ["extension", "bin", "src", "dist", "docs",
    "examples", "integrations", "scripts"]
  const shippedRootFiles = ["package.json", "README.md",
    "CHANGELOG.md", "CONTRIBUTING.md", "LICENSE", "SECURITY.md",
    "opencode.mjs", "opencode2.mjs", "index.mjs",
    // Root type entries ship in package.json "files" too; a
    // release dropping one must remove the recorded old copy
    // instead of leaving it beside the new entry points.
    "opencode.d.mts", "opencode2.d.mts", "index.d.mts"]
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

// Backup ownership proof (bug hunt cycle 65, H63-8): pruning
// older backups previously deleted every real directory in
// the state folder whose name merely started with the backup
// prefix, recursively -- a foreign folder sharing the state
// directory (a user's own backup-prefixed folder, or the
// state directory pinned somewhere shared) was destroyed by
// an unrelated successful update. A directory is now pruned
// only when it is provably a backup this module created:
// the exact name shape this module mints (display version,
// ISO stamp, random suffix), a real directory whose contents
// are only the plain files/directories a backup holds (never
// a symlink or other entry type), and either the ownership
// marker stamped inside it at creation, bound to that exact
// directory name and version, or -- for a backup created
// before the marker existed -- the exact name the previous
// update recorded in last-update.json. Anything else is left
// exactly as found; an unprovable directory is never deleted
// to keep the state folder tidy.
const BACKUP_NAME_PATTERN =
  /^backup-(\d+\.\d+)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{12}$/
const BACKUP_MARKER_NAME = ".maxrouter-backup.json"
async function backupContentsArePlain(dir) {
  const stack = [dir]
  let seen = 0
  while (stack.length) {
    const current = stack.pop()
    const entries = await readdir(current).catch(() => null)
    if (entries === null) return false
    for (const entry of entries) {
      if (++seen > SELF_UPDATE_LIMITS.archiveEntries + 1)
        return false
      const path = join(current, entry)
      const info = await lstat(path).catch(() => null)
      if (!info || info.isSymbolicLink()) return false
      if (info.isDirectory()) stack.push(path)
      else if (!info.isFile()) return false
    }
  }
  return true
}
async function isProvableBackup(stateReal, entry,
    priorRecordedBackup, platform) {
  const match = BACKUP_NAME_PATTERN.exec(entry)
  if (!match) return false
  const dir = join(stateReal, entry)
  const info = await lstat(dir).catch(() => null)
  if (!info?.isDirectory() || info.isSymbolicLink()) return false
  const dirReal = await realpath(dir).catch(() => null)
  if (!sameRealPath(dirReal, dir, platform)) return false
  if (!await backupContentsArePlain(dir)) return false
  if (entry === priorRecordedBackup) return true
  const markerPath = join(dir, BACKUP_MARKER_NAME)
  const markerInfo = await lstat(markerPath).catch(() => null)
  if (!markerInfo?.isFile() || markerInfo.isSymbolicLink()
      || markerInfo.size > 4096) return false
  try {
    const marker = JSON.parse(await readFile(markerPath, "utf8"))
    return Boolean(marker) && typeof marker === "object"
      && !Array.isArray(marker)
      && marker.owner === "maxrouter" && marker.version === 1
      && marker.kind === "self-update-backup"
      && marker.backupDir === entry
      && marker.fromVersion === match[1]
  } catch { return false }
}
// The backup name the previous update recorded, proven from
// the prior last-update.json bytes captured before this
// transaction overwrites them; a hand-edited or corrupt
// record proves nothing.
function recordedBackupName(prior) {
  if (prior?.kind !== "file" || !prior.data) return null
  try {
    const record = JSON.parse(prior.data.toString("utf8"))
    const match = typeof record?.backupDir === "string"
      ? BACKUP_NAME_PATTERN.exec(record.backupDir) : null
    return match && record.fromVersion === match[1]
      && displayOf(record.toVersion) !== null
      ? record.backupDir : null
  } catch { return null }
}

// Apply journal (bug hunt cycle 70, H69-9): files are replaced
// one by one, so a crash (power loss, host killed) mid-apply
// leaves a mixed install. When package.json and the extension
// manifest had already landed, the version files reported the
// new version and the check answered "up-to-date" forever for an
// install whose remaining files were still the old release. The
// journal is written atomically in the state directory before
// the first install file is replaced or removed and cleared only
// after the complete apply verifies (or a rollback fully
// restores the prior install). Its presence therefore proves an
// apply started and never proved completion: check refuses with
// SELF_UPDATE_INCOMPLETE_APPLY at inner stage update-apply, and
// apply re-applies the complete release as the repair (even at
// the same version the mixed install claims). A journal that is
// corrupt, oversized or a symlink proves nothing except that an
// apply may have started, so it is treated the same way and
// never read through.
export const SELF_UPDATE_APPLY_JOURNAL = "apply-journal.json"
async function readApplyJournal(stateDir) {
  if (typeof stateDir !== "string" || !stateDir) return null
  const path = join(stateDir, SELF_UPDATE_APPLY_JOURNAL)
  const info = await lstat(path).catch(() => null)
  if (!info) return null
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
    return Object.freeze({ invalid: true })
  try {
    const journal = JSON.parse(await readFile(path, "utf8"))
    if (journal?.owner === "maxrouter" && journal.version === 1
      && journal.kind === "self-update-apply-journal"
      && displayOf(journal.fromVersion) !== null
      && displayOf(journal.toVersion) !== null)
      return Object.freeze({ invalid: false,
        fromVersion: displayOf(journal.fromVersion),
        toVersion: displayOf(journal.toVersion) })
  } catch {}
  return Object.freeze({ invalid: true })
}
function incompleteApplyError(journal) {
  const error = fail("SELF_UPDATE_INCOMPLETE_APPLY")
  error.innerStage = "update-apply"
  const versions = journal && !journal.invalid
    ? ` (from ${journal.fromVersion} to ${journal.toVersion})`
    : ""
  error.detail = Object.freeze({
    why: `A previous MaxRouter update did not finish applying${versions}, `
      + "so this install may mix old and new files; its version "
      + "files alone cannot prove it is complete or up to date.",
    where: "self-update apply journal in the update state "
      + "folder, checked before any up-to-date verdict",
    innerStage: "update-apply",
    nextStep: "Click Update now to repair the install by "
      + "applying the complete release again; if that fails, "
      + "re-extract the complete release from GitHub over this "
      + "folder and re-run the existing-browser setup. Do not "
      + "treat this install as up to date.",
    ...(journal && !journal.invalid
      ? { fromVersion: journal.fromVersion,
          toVersion: journal.toVersion } : {})
  })
  return error
}

// Permission-expansion guard (bug hunt cycle 82, H81-1): setup
// accepts only the exact reviewed permission set, but self-update
// never compared the downloaded manifest against the installed
// one, so a release (compromised, mistaken, or merely unreviewed)
// could silently add cookies/debugger/scripting, an <all_urls>
// host or content-script match, optional permissions, an
// externally_connectable surface, or a weakened content security
// policy, and apply over the working install with no prompt: the
// unpacked extension reloads with the wider set already granted.
// An update may keep or narrow every permission-bearing field of
// the current install; anything beyond it refuses here, before
// any state or install file is written, naming each added entry.
// A permission-bearing field whose shape cannot be proven (wrong
// type, non-text entry) on either side also refuses: unprovable
// is never treated as unchanged.
const permissionLabel = (value) => typeof value === "string"
  && /^[A-Za-z0-9_.<>/*:' -]{1,80}$/.test(value)
  ? value : "(invalid entry)"
const isHostPattern = (value) => value === "<all_urls>"
  || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)
  || value.startsWith("*://")
// Parse one Chrome match pattern; null when unparseable (which
// can then only ever match itself exactly, never cover or be
// covered by a different spelling).
function parseMatchPattern(pattern) {
  if (pattern === "<all_urls>")
    return { all: true, schemes: null, host: "*", path: "/*" }
  const match = /^([A-Za-z*][A-Za-z0-9+.-]*):\/\/([^/]*)(\/.*)$/
    .exec(pattern)
  if (!match) return null
  const [, scheme, host, path] = match
  // "*" scheme means http/https only in Chrome match patterns.
  const schemes = scheme === "*" ? ["http", "https"] : [scheme]
  return { all: false, schemes, host: host.toLowerCase(), path }
}
function hostCovers(current, next) {
  if (current === "*") return true
  if (next === "*") return false
  if (current.startsWith("*."))
    return next === current.slice(2)
      || next.endsWith(current.slice(1))
      || next === current
  return current === next
}
function pathCovers(current, next) {
  if (current === next) return true
  const star = current.indexOf("*")
  if (star < 0) return false
  // Sound prefix rule: every path the narrower glob can match
  // starts with its literal prefix, so that prefix starting with
  // the current glob's literal prefix proves coverage. Anything
  // subtler refuses rather than guessing.
  const nextStar = next.indexOf("*")
  const nextPrefix = nextStar < 0 ? next : next.slice(0, nextStar)
  return nextPrefix.startsWith(current.slice(0, star))
}
// True when the current pattern already grants everything the
// next pattern would (same or narrower), so applying it expands
// nothing.
function patternCovers(currentPattern, nextPattern) {
  if (currentPattern === nextPattern) return true
  const current = parseMatchPattern(currentPattern)
  const next = parseMatchPattern(nextPattern)
  if (!current || !next) return false
  if (current.all) return true
  if (next.all) return false
  return next.schemes.every((scheme) =>
      current.schemes.includes(scheme))
    && hostCovers(current.host, next.host)
    && pathCovers(current.path, next.path)
}
// Extract every permission-bearing field of one manifest into
// comparable sets. Shape problems are recorded, never silently
// read as empty.
function manifestPermissions(manifest, problems) {
  const stringList = (value, field) => {
    if (value === undefined) return []
    if (!Array.isArray(value)
      || value.some((entry) =>
        typeof entry !== "string" || !entry)) {
      problems.push({ field, permission: "(invalid shape)" })
      return []
    }
    return value
  }
  const plain = (value) => value && typeof value === "object"
    && !Array.isArray(value)
  const contentMatches = []
  if (manifest.content_scripts !== undefined) {
    if (!Array.isArray(manifest.content_scripts))
      problems.push({ field: "content_scripts",
        permission: "(invalid shape)" })
    else for (const entry of manifest.content_scripts)
      contentMatches.push(...stringList(
        plain(entry) ? entry.matches : null,
        "content_scripts.matches"))
  }
  const warMatches = [], warIds = [], warPlain = []
  if (manifest.web_accessible_resources !== undefined) {
    if (!Array.isArray(manifest.web_accessible_resources))
      problems.push({ field: "web_accessible_resources",
        permission: "(invalid shape)" })
    else for (const entry of manifest.web_accessible_resources) {
      // MV2 string form exposes the resource to every origin.
      if (typeof entry === "string" && entry) warPlain.push(entry)
      else if (plain(entry)) {
        warMatches.push(...stringList(entry.matches,
          "web_accessible_resources.matches"))
        warIds.push(...stringList(entry.extension_ids,
          "web_accessible_resources.extension_ids"))
      } else problems.push({ field: "web_accessible_resources",
        permission: "(invalid shape)" })
    }
  }
  let externalMatches = [], externalIds = []
  if (manifest.externally_connectable !== undefined) {
    if (!plain(manifest.externally_connectable))
      problems.push({ field: "externally_connectable",
        permission: "(invalid shape)" })
    else {
      externalMatches = stringList(
        manifest.externally_connectable.matches,
        "externally_connectable.matches")
      externalIds = stringList(
        manifest.externally_connectable.ids,
        "externally_connectable.ids")
    }
  }
  // Content security policy sources per directive; a directive
  // the update drops falls back to the browser default, which
  // this comparison cannot prove narrower, so it counts below.
  const csp = {}
  const cspValue = manifest.content_security_policy
  const cspPolicies = typeof cspValue === "string"
    ? { extension_pages: cspValue }
    : plain(cspValue) ? cspValue : null
  if (cspValue !== undefined && !cspPolicies)
    problems.push({ field: "content_security_policy",
      permission: "(invalid shape)" })
  else if (cspPolicies)
    for (const [surface, policy] of Object.entries(cspPolicies)) {
      if (typeof policy !== "string") {
        problems.push({ field: "content_security_policy",
          permission: "(invalid shape)" })
        continue
      }
      for (const directive of policy.split(";")) {
        const tokens = directive.trim().split(/\s+/)
          .filter(Boolean)
        if (tokens.length)
          csp[`${surface} ${tokens[0].toLowerCase()}`] =
            tokens.slice(1)
      }
    }
  // Incognito reach is permission-bearing too (H83-9): absent
  // means Chrome's spanning default (the extension may run in
  // incognito windows, where its site tab would be a guest
  // session whose history evaporates), "split" runs a separate
  // incognito instance, and only "not_allowed" keeps MaxRouter
  // out. An unrecognised value is unprovable, never unchanged.
  const incognitoRank = { not_allowed: 0, spanning: 1, split: 2 }
  let incognito = 1
  if (manifest.incognito !== undefined) {
    if (Object.hasOwn(incognitoRank, manifest.incognito))
      incognito = incognitoRank[manifest.incognito]
    else problems.push({ field: "incognito",
      permission: "(invalid shape)" })
  }
  return {
    incognito,
    permissions: stringList(manifest.permissions, "permissions"),
    optionalPermissions: stringList(
      manifest.optional_permissions, "optional_permissions"),
    hostPermissions: stringList(
      manifest.host_permissions, "host_permissions"),
    optionalHostPermissions: stringList(
      manifest.optional_host_permissions,
      "optional_host_permissions"),
    contentMatches, warMatches, warIds, warPlain,
    externalMatches, externalIds, csp
  }
}
// Every entry of the next manifest that the current install does
// not already grant. Required entries must already be required
// (an optional grant the user may never have approved, or a
// prompt the update would skip, is an expansion); optional
// entries may already be required or optional. Host patterns
// ride in whichever field names them and are judged by coverage,
// so a narrower respelling of a granted pattern still applies.
function permissionExpansion(current, next) {
  const added = []
  const seen = new Set()
  const add = (field, permission) => {
    const entry = { field, permission: permissionLabel(permission) }
    const key = `${field}\0${entry.permission}`
    if (!seen.has(key)) { seen.add(key); added.push(entry) }
  }
  const api = (field, entries, granted) => {
    for (const entry of entries)
      if (!isHostPattern(entry) && !granted.includes(entry))
        add(field, entry)
  }
  const hosts = (field, entries, grantedPatterns) => {
    for (const entry of entries)
      if (isHostPattern(entry) && !grantedPatterns.some(
          (pattern) => patternCovers(pattern, entry)))
        add(field, entry)
  }
  const exact = (field, entries, granted) => {
    for (const entry of entries)
      if (!granted.includes(entry)) add(field, entry)
  }
  const requiredPatterns = [...current.hostPermissions,
    ...current.permissions.filter(isHostPattern)]
  const optionalPatterns = [...requiredPatterns,
    ...current.optionalHostPermissions,
    ...current.optionalPermissions.filter(isHostPattern)]
  if (next.incognito > current.incognito)
    add("incognito", next.incognito === 2 ? "split" : "spanning")
  api("permissions", next.permissions, current.permissions)
  hosts("permissions", next.permissions, requiredPatterns)
  api("optional_permissions", next.optionalPermissions,
    [...current.permissions, ...current.optionalPermissions])
  hosts("optional_permissions", next.optionalPermissions,
    optionalPatterns)
  hosts("host_permissions", next.hostPermissions, requiredPatterns)
  exact("host_permissions",
    next.hostPermissions.filter((entry) => !isHostPattern(entry)),
    current.hostPermissions)
  hosts("optional_host_permissions", next.optionalHostPermissions,
    optionalPatterns)
  exact("optional_host_permissions",
    next.optionalHostPermissions
      .filter((entry) => !isHostPattern(entry)),
    [...current.hostPermissions,
      ...current.optionalHostPermissions])
  hosts("content_scripts.matches", next.contentMatches,
    current.contentMatches)
  exact("content_scripts.matches",
    next.contentMatches.filter((entry) => !isHostPattern(entry)),
    current.contentMatches)
  hosts("web_accessible_resources.matches", next.warMatches,
    current.warMatches)
  exact("web_accessible_resources.matches",
    next.warMatches.filter((entry) => !isHostPattern(entry)),
    current.warMatches)
  exact("web_accessible_resources.extension_ids", next.warIds,
    current.warIds)
  exact("web_accessible_resources", next.warPlain, current.warPlain)
  hosts("externally_connectable.matches", next.externalMatches,
    current.externalMatches)
  exact("externally_connectable.matches",
    next.externalMatches.filter((entry) => !isHostPattern(entry)),
    current.externalMatches)
  exact("externally_connectable.ids", next.externalIds,
    current.externalIds)
  for (const [directive, sources] of Object.entries(next.csp))
    for (const source of sources)
      if (!(current.csp[directive] || []).includes(source))
        add("content_security_policy", `${directive} ${source}`)
  for (const directive of Object.keys(current.csp))
    if (!(directive in next.csp))
      add("content_security_policy", `${directive} removed`)
  return added
}
function permissionExpansionError(added, fromVersion, toVersion) {
  const error = fail("SELF_UPDATE_PERMISSION_EXPANSION")
  error.innerStage = "package-validate"
  error.detail = Object.freeze({
    why: "The downloaded release would expand the extension "
      + "permissions beyond what the current install already "
      + "grants, so applying it would silently widen the "
      + "extension's access to the browser with no prompt.",
    where: "self-update permission comparison of the downloaded "
      + "extension/manifest.json against the installed one, "
      + "before any install file is replaced or removed",
    innerStage: "package-validate",
    nextStep: "Nothing was changed and the previous version is "
      + "intact. Do not retry this release; publish a release "
      + "whose extension permissions are the same as or narrower "
      + "than the current install, or re-run the existing-browser "
      + "setup manually to review and accept a wider set.",
    fromVersion, toVersion,
    addedCount: added.length,
    addedPermissions: Object.freeze(added.slice(0, 20)
      .map((entry) => Object.freeze(entry)))
  })
  return error
}
// Compare the downloaded manifest (already identity-proven by
// validatePackageFiles) with the installed one and refuse any
// expansion. The installed manifest is read through the same
// symlink refusal as every apply target; an unreadable or
// unparseable installed manifest cannot prove the baseline, so
// it refuses as an invalid install instead of guessing.
async function refusePermissionExpansion(root, files,
  fromVersion, toVersion) {
  const nextFile = files.find((file) =>
    file.path === "package/extension/manifest.json")
  let nextManifest = null
  try {
    nextManifest = JSON.parse(
      Buffer.isBuffer(nextFile?.data)
        ? nextFile.data.toString("utf8") : String(nextFile?.data))
  } catch { nextManifest = null }
  if (!nextManifest || typeof nextManifest !== "object"
    || Array.isArray(nextManifest))
    throw fail("SELF_UPDATE_PACKAGE_INVALID")
  const presence = await preflightTarget(
    root, "extension/manifest.json")
  if (!presence.present) throw fail("SELF_UPDATE_INSTALL_INVALID")
  let currentManifest = null
  try {
    currentManifest = JSON.parse(await readFile(
      join(root, "extension", "manifest.json"), "utf8"))
  } catch { currentManifest = null }
  if (!currentManifest || typeof currentManifest !== "object"
    || Array.isArray(currentManifest))
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  const problems = []
  const current = manifestPermissions(currentManifest, problems)
  const next = manifestPermissions(nextManifest, problems)
  const added = [...problems,
    ...permissionExpansion(current, next)]
  if (added.length)
    throw permissionExpansionError(added, fromVersion, toVersion)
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
  // H81-4 defense in depth for direct callers: the same
  // file/directory prefix-collision and case-duplicate refusal
  // the archive parser makes, before any state or install file
  // is written, so a colliding file set can never fail mid-apply
  // and leave a folder bricking later updates.
  const pathTracker = createArchivePathTracker()
  for (const file of files) {
    const pathProblem = pathTracker.addFile(file.path)
    if (pathProblem === "collision") throw archiveCollision()
    if (pathProblem) throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  }
  // Path identity follows the target filesystem: on Windows and
  // macOS (H81-5; both default to case-insensitive filesystems)
  // a case-only rename (extension/Background.js recorded by the
  // previous update, extension/background.js in the new release)
  // is the SAME file. An exact-case set difference classified the
  // old spelling as "dropped by the new release" and the removal
  // step then deleted the file the apply step had just written,
  // reporting a successful update with a missing file. Fold case
  // for every identity comparison under win32/darwin semantics;
  // other POSIX stays exact, where the two spellings really are
  // two files.
  const fold = (rel) => caseInsensitivePlatform(platform)
    ? rel.toLowerCase() : rel
  const newRels = new Set(relFiles.map((file) => file.rel))
  const newFolded = new Set(relFiles.map((file) => fold(file.rel)))
  if (newFolded.size !== relFiles.length)
    throw fail("SELF_UPDATE_ARCHIVE_INVALID")
  // H81-6 defense in depth for direct callers: never apply
  // below the newest proven half, whatever fromVersion claims,
  // and refuse before the state directory, backup, journal or
  // any install file is written.
  const installVersions = await readInstallVersions(root)
  if (compareDisplayVersions(toVersion, installVersions.newest) < 0)
    throw downgradeRefusal(installVersions, toVersion)
  // H81-1: refuse a permission-expanding release before the
  // state directory, backup, journal or any install file is
  // written, so the old install stays byte-for-byte intact.
  await refusePermissionExpansion(root, files,
    fromVersion, toVersion)
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const stateInfo = await lstat(stateDir).catch(() => null)
  if (!stateInfo?.isDirectory() || stateInfo.isSymbolicLink())
    throw fail("SELF_UPDATE_INSTALL_INVALID")
  // State/backup writes go through the verified real state
  // directory, so a symlinked ancestor above it (a pinned config
  // root) is resolved once here and any later swap of the state
  // directory itself is caught by the parent-realpath check.
  const stateReal = await realpath(stateDir)
    .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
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
  // Exclusive creation under a random suffix: a pre-planted
  // backup folder (or a symlink wearing its name) is never
  // reused, so backups can never be redirected outside the
  // state directory by a name collision.
  const backupName = `backup-${fromVersion}-${stamp}`
    + `-${randomBytes(6).toString("hex")}`
  const backupDir = join(stateReal, backupName)
  await mkdir(backupDir, { mode: 0o700 })
    .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
  // Stamp the ownership marker before any file is backed up
  // or replaced (H63-8): a later update may prune this
  // directory only on this proof, bound to this exact name,
  // so a backup whose marker could not be written is never
  // created half-proven -- the update refuses here, with the
  // install still untouched, instead.
  const priorRecordedBackup =
    recordedBackupName(priorState.get("last-update.json"))
  await writeAtomically(join(backupDir, BACKUP_MARKER_NAME),
    `${JSON.stringify({ owner: "maxrouter", version: 1,
      kind: "self-update-backup", backupDir: backupName,
      fromVersion, toVersion, at: new Date().toISOString() })}\n`,
    0o600, { platform, renameImpl, expectedParentReal: backupDir })
    .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
  // H69-9: journal before the first install mutation. If this
  // write fails the install is still untouched, so refuse here
  // rather than apply without crash evidence.
  await writeAtomically(join(stateReal, SELF_UPDATE_APPLY_JOURNAL),
    `${JSON.stringify({ owner: "maxrouter", version: 1,
      kind: "self-update-apply-journal", fromVersion, toVersion,
      backupDir: backupName, at: new Date().toISOString() })}\n`,
    0o600, { platform, renameImpl, expectedParentReal: stateReal })
    .catch(() => { throw fail("SELF_UPDATE_INSTALL_INVALID") })
  const replaced = [], added = [], removed = []
  const backupOne = async (rel) => {
    // Re-prove the source immediately before reading it: a
    // parent swapped for a symlink after preflight must not
    // turn the backup read (or the write that follows) into an
    // outside-the-install operation (H60-5).
    const now = await preflightTarget(root, rel)
    if (!now.present) throw fail("SELF_UPDATE_INSTALL_INVALID")
    const segments = rel.split("/")
    const parent = await ensureRealDirChain(backupDir,
      segments.slice(0, -1), { platform, mode: 0o700 })
    await writeAtomically(join(parent, segments.at(-1)),
      await readFile(join(root, ...segments)), 0o600,
      { platform, renameImpl, expectedParentReal: parent })
  }
  const readBackup = async (rel) => {
    const segments = rel.split("/")
    const parent = join(backupDir, ...segments.slice(0, -1))
    const parentReal = await realpath(parent).catch(() => null)
    if (!sameRealPath(parentReal, parent, platform))
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    const path = join(parent, segments.at(-1))
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile() || info.isSymbolicLink())
      throw fail("SELF_UPDATE_INSTALL_INVALID")
    return readFile(path)
  }
  const atomic = { platform, renameImpl }
  try {
    for (const { rel, data, mode } of relFiles) {
      const segments = rel.split("/")
      const target = join(root, ...segments)
      const existing = presence.get(rel)
      // Re-prove the target immediately before mutating it
      // (H60-5): preflight ran before the first write, so a
      // parent swapped for a symlink/junction since then — or
      // a file planted where the release adds a new one, which
      // would be overwritten without a backup — refuses here
      // and rolls back, never writes outside the install.
      const now = await preflightTarget(root, rel)
      if (now.present !== Boolean(existing?.present))
        throw fail("SELF_UPDATE_INSTALL_INVALID")
      if (existing?.present) {
        await backupOne(rel)
        replaced.push(rel)
      } else added.push(rel)
      const parent = await ensureRealDirChain(root,
        segments.slice(0, -1), { platform })
      // Preserve the replaced file's mode exactly; a new file
      // is executable only when the archive says so.
      await writeAtomically(target, data, existing?.present
        ? existing.mode
        : mode !== null && (mode & 0o111) ? 0o755 : 0o644,
        { ...atomic, expectedParentReal: parent })
      if (onFileApplied) await onFileApplied(rel)
    }
    for (const rel of removals) {
      if (!presence.get(rel)?.present) continue
      // Same re-proof before the delete (H60-5): a swapped
      // symlinked parent must not turn the removal into
      // deleting a same-named file outside the install. A
      // target that vanished on its own needs no delete.
      if (!(await preflightTarget(root, rel)).present) continue
      await backupOne(rel)
      removed.push(rel)
      if (!(await preflightTarget(root, rel)).present) continue
      await rm(join(root, ...rel.split("/")))
    }
    // State last, still inside the transaction, each write atomic
    // (temp + rename in the state directory): success is reported
    // only when files and state agree, and any failure here rolls
    // both back instead of stranding a half-recorded update.
    await writeAtomically(join(stateReal, "installed-files.json"),
      `${JSON.stringify({ version: toVersion,
        files: [...newRels].sort() }, null, 2)}\n`, 0o600,
      { ...atomic, expectedParentReal: stateReal })
    await writeAtomically(join(stateReal, "last-update.json"),
      `${JSON.stringify({ fromVersion, toVersion, backupDir: backupName,
        at: new Date().toISOString(), replaced: replaced.length,
        added: added.length, removed: removed.length }, null, 2)}\n`,
      0o600, { ...atomic, expectedParentReal: stateReal })
    // H69-9: clear the journal only after the applied install
    // verifies as the target version on BOTH identity halves
    // (H81-6: one half at the target beside a stale other half
    // is a mixed install, not a completed update). A failure
    // here rolls the whole transaction back with the journal
    // still present; a crash before this point leaves it for
    // the check to find.
    const appliedVersions = await readInstallVersions(root)
    if (appliedVersions.oldest !== toVersion
      || appliedVersions.newest !== toVersion)
      throw fail("SELF_UPDATE_APPLY_FAILED")
    await rm(join(stateReal, SELF_UPDATE_APPLY_JOURNAL),
      { force: true })
  } catch (error) {
    // Roll back: restore replaced/removed from backup, delete
    // added, and restore the state files to their prior form (a
    // state file the failed transaction created is removed; one
    // it replaced gets its exact prior bytes back; a non-file
    // entry was never touched by the refused rename). A rollback
    // failure is reported distinctly and the backup directory is
    // left in place for manual recovery.
    // Every rollback step is attempted even when one refuses
    // (for example restoring through a parent that was swapped
    // for a symlink, H60-5): one un-restorable file must not
    // strand the added files and state the rest of the rollback
    // could still clean up. Any failure is reported distinctly
    // at the end, with the backup left for manual recovery.
    let rollbackFailed = false
    const attempt = async (step) => {
      try { await step() } catch { rollbackFailed = true }
    }
    for (const rel of [...replaced, ...removed])
      await attempt(async () => {
        const segments = rel.split("/")
        const parent = await ensureRealDirChain(root,
          segments.slice(0, -1), { platform })
        await writeAtomically(join(parent, segments.at(-1)),
          await readBackup(rel),
          presence.get(rel)?.mode ?? 0o644,
          { ...atomic, expectedParentReal: parent })
      })
    for (const rel of added)
      await attempt(async () => {
        const segments = rel.split("/")
        const parent = join(root, ...segments.slice(0, -1))
        // Never delete through a swapped symlinked parent: the
        // same-named file outside the install is not ours.
        const parentReal = await realpath(parent).catch(() => null)
        if (parentReal === null) return
        if (!sameRealPath(parentReal, parent, platform))
          throw fail("SELF_UPDATE_INSTALL_INVALID")
        await rm(join(parent, segments.at(-1)), { force: true })
      })
    for (const name of stateFiles)
      await attempt(async () => {
        const prior = priorState.get(name)
        const path = join(stateReal, name)
        if (prior.kind === "file")
          await writeAtomically(path, prior.data, prior.mode,
            { ...atomic, expectedParentReal: stateReal })
        else if (prior.kind === "absent") {
          const stateNow = await realpath(stateReal).catch(() => null)
          if (!sameRealPath(stateNow, stateReal, platform))
            throw fail("SELF_UPDATE_INSTALL_INVALID")
          await rm(path, { force: true })
        }
      })
    // H69-9: a fully rolled-back install is the prior complete
    // install again, so its journal clears; a failed rollback
    // leaves a mixed install and the journal stays as evidence.
    if (!rollbackFailed)
      await rm(join(stateReal, SELF_UPDATE_APPLY_JOURNAL),
        { force: true }).catch(() => {})
    if (rollbackFailed) throw fail("SELF_UPDATE_ROLLBACK_FAILED")
    if (error?.message?.startsWith("SELF_UPDATE_")) throw error
    throw fail("SELF_UPDATE_APPLY_FAILED")
  }
  // Keep only the newest backup. An older directory is pruned
  // only when it is provably a backup this module created
  // (H63-8, isProvableBackup above): exact minted name shape,
  // plain contents, and the bound ownership marker or the
  // previous update's recorded name. A foreign backup-prefixed
  // folder, a planted symlink wearing a backup name, and a
  // markerless unrecorded directory are all left exactly as
  // found. Pruning is best-effort housekeeping after the
  // transaction has committed: it can never change the verdict.
  for (const entry of await readdir(stateReal).catch(() => [])) {
    if (entry === backupName) continue
    if (await isProvableBackup(stateReal, entry,
        priorRecordedBackup, platform).catch(() => false))
      await rm(join(stateReal, entry), { recursive: true, force: true })
        .catch(() => {})
  }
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
  const lockDirInfo = await lstat(stateDir).catch(() => null)
  if (!lockDirInfo?.isDirectory() || lockDirInfo.isSymbolicLink())
    throw fail("SELF_UPDATE_INSTALL_INVALID")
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
async function readCheckCache(stateDir, versions) {
  try {
    // A planted symlink is not our cache: never read through it.
    const cacheInfo = await lstat(join(stateDir, "last-check.json"))
      .catch(() => null)
    if (!cacheInfo?.isFile() || cacheInfo.isSymbolicLink())
      return null
    const cache = JSON.parse(await readFile(
      join(stateDir, "last-check.json"), "utf8"))
    const latestVersion = displayOf(cache?.latestVersion)
    // The cached verdict must still be the verdict both proven
    // halves produce for that latest version (H81-6): a cache
    // minted before a half moved (claiming "update-available"
    // for a release now below the newest half, which applying
    // would downgrade), or a hand-edited/corrupt cache claiming
    // "up-to-date" beside a newer latest, is ignored and
    // refetched, never shown as truth. The returned latest is
    // normalized to the two-number form.
    const expected = latestVersion
      ? checkVerdict(versions, latestVersion) : null
    if (expected && cache?.currentVersion === expected.currentVersion
      && cache.state === expected.state
      && Number.isInteger(cache.at) && cache.at >= 0
      && Date.now() - cache.at < CHECK_CACHE_TTL_MS
      && cache.at <= Date.now())
      return expected
  } catch {}
  return null
}
// Best-effort state-file write that can never truncate a
// planted symlink's target (bug hunt cycle 60 H60-6): the state
// directory itself must be a real directory, and the write is
// temp + rename inside its verified real path, so a symlink
// wearing the file's name is replaced itself, never followed.
async function writeStateFileBestEffort(stateDir, name, data) {
  try {
    await mkdir(stateDir, { recursive: true, mode: 0o700 })
    const info = await lstat(stateDir).catch(() => null)
    if (!info?.isDirectory() || info.isSymbolicLink()) return
    const stateReal = await realpath(stateDir).catch(() => null)
    if (stateReal === null) return
    await writeAtomically(join(stateReal, name), data, 0o600,
      { expectedParentReal: stateReal })
  } catch {}
}
async function writeCheckCache(stateDir, result) {
  await writeStateFileBestEffort(stateDir, "last-check.json",
    `${JSON.stringify({ ...result, at: Date.now() })}\n`)
}

// Entry point for the native host. Never throws: every failure is
// a precise coded state the popup can show verbatim. The reply
// carries versions and counts only — no install paths, URLs or
// digests. The one exception is a package-completeness refusal,
// whose bounded detail names package-relative paths from the
// public release archive itself (why/where/next step plus the
// exact missing/empty/unparseable files) so the popup and bug
// monitor can state precisely what was wrong with the release.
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
    if (request.type === "self-update-check") {
      // H69-9: an apply journal means a previous apply never
      // proved completion; never answer from the version files
      // or the check cache beside it.
      const journal = await readApplyJournal(stateDir)
      if (journal) throw incompleteApplyError(journal)
      const versions = await readInstallVersions(installRoot)
      // Serve a fresh-enough cached check: the worker restarts
      // often and the unauthenticated GitHub API quota is
      // 60 requests/hour per IP. Apply never uses the cache.
      const cached = request.force ? null
        : await readCheckCache(stateDir, versions)
      if (cached) return Object.freeze({ requestId, ok: true, ...cached })
      // H81-6: fetch judged against the newest proven half, then
      // the verdict names the half it is about (checkVerdict).
      const release = await fetchLatestRelease(fetchImpl,
        versions.newest)
      const result = checkVerdict(versions, release.latestVersion)
      await writeCheckCache(stateDir, result)
      return Object.freeze({ requestId, ok: true, ...result })
    }
    return await withUpdateLock(stateDir, async ({ assertOwned }) => {
      // Re-read inside the lock: another host may have just updated.
      const versions = await readInstallVersions(installRoot)
      const fromVersion = versions.oldest
      const journal = await readApplyJournal(stateDir)
      // H81-6: eligibility is judged against the newest proven
      // half; fromVersion (the oldest) only names the repair.
      const release = await fetchLatestRelease(fetchImpl,
        versions.newest)
      const verdict = checkVerdict(versions, release.latestVersion)
      if (verdict.state !== "update-available") {
        // H69-9 repair: a mixed install may already claim the
        // latest version; re-applying that complete release (or
        // a newer one) is the repair, not a same-version update.
        // A journal naming a version newer than the latest
        // release, a latest release below the newest proven half
        // (H81-6), or an unreadable journal beside a current
        // install, refuses incomplete instead of downgrading.
        const repairable = journal && !journal.invalid
          && compareDisplayVersions(
            release.latestVersion, journal.toVersion) >= 0
          && compareDisplayVersions(
            release.latestVersion, versions.newest) >= 0
        if (!repairable)
          throw journal ? incompleteApplyError(journal)
            : compareDisplayVersions(
                release.latestVersion, versions.newest) < 0
              ? downgradeRefusal(versions, release.latestVersion)
              : fail("SELF_UPDATE_NOT_NEWER")
      }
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
      // Keep the verified SBOM beside the backup record, through
      // the same symlink-proof state write as the check cache:
      // a planted sbom.cyclonedx.json symlink must never turn
      // this into truncating its target (H60-6).
      await writeStateFileBestEffort(stateDir,
        "sbom.cyclonedx.json", sbom)
      return Object.freeze({ requestId, ok: true, ...result })
    })
  } catch (error) {
    const code = /^SELF_UPDATE_[A-Z_]+$/.test(error?.message || "")
      ? error.message : "SELF_UPDATE_FAILED"
    return Object.freeze({ requestId, ok: false, error: code,
      ...(error?.detail ? { detail: error.detail } : {}) })
  }
}
