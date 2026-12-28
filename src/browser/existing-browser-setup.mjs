// Existing-browser setup: install the native-host manifest and the
// local IPC token. Validation happens before any write, so a bad
// extension ID or browser choice leaves no half-installed state.
// Token/wrapper/manifest targets are never followed through a
// symlink: a pre-planted link must not redirect the token or the
// executable wrapper into another file.
import { randomBytes } from "node:crypto"
import {
  access, link, lstat, mkdir, open, readdir, readFile, rename, rm,
  stat, unlink
} from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { dirname, join, posix, resolve, win32 } from "node:path"
import { fileURLToPath } from "node:url"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_EXTENSION_KEY,
  EXISTING_BROWSER_HOST,
  existingBrowserPaths, maxrouterHome, nativeHostManifest,
  readExistingBrowserToken
} from "./existing-browser.mjs"
import {
  absoluteEnvPath, isFullyQualifiedWindowsPath, renameAtomic
} from "./local-text.mjs"
import { canonicalWindowsPath } from "./owned-root.mjs"
import { LEGACY_ROOT_DIR_NAME } from "./profiles.mjs"
import { hostname } from "node:os"
import { existingBrowserSetupGuidance } from "./existing-browser-guidance.mjs"

const unsafeTarget = async (path) => {
  try {
    const info = await lstat(path)
    return info.isSymbolicLink() || !info.isFile()
      || info.nlink > 1
  } catch (error) {
    if (error?.code === "ENOENT") return false
    throw setupFsError(error, "inspecting a setup target")
  }
}
// Every setup refusal names its exact inner stage (cycle 50
// H49-1/H49-3): setup-validate for a package/target refused before
// any write, setup-lock for a concurrent run refused by the lock.
const unsafeSetup = (detail, innerStage = "setup-validate") =>
  Object.assign(new Error(
    `EXISTING_BROWSER_HOST_PATH_INVALID: ${detail}`), {
    code: "EXISTING_BROWSER_HOST_PATH_INVALID", innerStage,
    nextStep: "fix the named setup problem locally, then run "
      + "existing-browser setup again"
  })
// Cycle 55 (lower, same file): a raw fs failure during setup used
// to escape as a bare errno with a host path and no code, inner
// stage or next step. Wrap it precisely (errno kept as fsCode and
// in the detail, path never echoed) instead.
const setupFsError = (error, what, innerStage = "setup-validate") =>
  error?.innerStage ? error : Object.assign(new Error(
    "EXISTING_BROWSER_HOST_PATH_INVALID: "
    + `${what} failed (${error?.code || "unknown error"}); fix the `
    + "config folder permissions or disk space locally, then run "
    + "existing-browser setup again"), {
    code: "EXISTING_BROWSER_HOST_PATH_INVALID",
    fsCode: error?.code || null, innerStage,
    nextStep: "fix the config folder permissions or disk space "
      + "locally, then run existing-browser setup again"
  })
const unsafeTargetError = () => unsafeSetup(
  "a setup target is a symlink or not a regular file; remove it locally and run setup again. Nothing was written through it")
// Legitimate setup targets are tiny (token, wrapper, manifest,
// registry file: each well under a kilobyte). The rollback snapshot
// refuses anything larger instead of reading an unbounded planted
// file into memory before the first write.
export const EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES = 64 * 1024
// Atomic private write: the body lands in a fresh owner-only temp
// file in the target's own directory, takes its final mode there,
// and is renamed over the target, so a reader (or a crash) never
// sees a truncated token/wrapper/manifest and a failed write leaves
// the prior file byte-for-byte intact. The target itself is checked
// for symlink/hardlink/non-regular shape before and after the temp
// write; rename replaces a swapped-in link itself rather than
// following it, so the body can never be redirected elsewhere.
async function writePrivate(path, body, mode) {
  if (await unsafeTarget(path)) throw unsafeTargetError()
  const directory = dirname(path)
  const temporary = join(directory,
    `.maxrouter-setup-${process.pid}-${randomBytes(8).toString("hex")}.tmp`)
  try {
    const handle = await open(temporary, "wx", 0o600)
    try {
      await handle.writeFile(body)
      if (process.platform !== "win32") await handle.chmod(mode)
      await handle.sync()
    } finally { await handle.close().catch(() => {}) }
    if (await unsafeTarget(path)) throw unsafeTargetError()
    await renameAtomic(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw setupFsError(error,
      `writing a setup file (${path.split(/[\\/]/).filter(Boolean).at(-1) || "setup target"})`)
  }
  // Best-effort directory fsync so the rename itself is durable;
  // the rename already succeeded if this is refused (Windows).
  try {
    const dirHandle = await open(directory, "r")
    try { await dirHandle.sync() } finally { await dirHandle.close() }
  } catch { /* rename already succeeded */ }
}
// Every ancestor of an absolute setup directory, root excluded,
// enumerated with the target platform's own path rules. Splitting
// "C:\Users\..." on separators alone yields a drive-relative "C:"
// then "C:Users", whose meaning depends on the process cwd, and a
// UNC "\\server\share\..." yields a bare relative "server": both
// lstat the wrong place and can wave a symlinked ancestor through.
// path.win32/path.posix parse() keeps the true root ("C:\",
// "\\server\share\", "\\?\C:\", "/") and join() rebuilds each
// ancestor from it, cwd-independent on either host.
export function setupAncestorPaths(path, platform = process.platform) {
  const pathApi = platform === "win32" ? win32 : posix
  if (typeof path !== "string" || !pathApi.isAbsolute(path))
    throw unsafeSetup("a setup directory path is not absolute; fix the home or config directory locally and run setup again. Nothing was written")
  const resolved = pathApi.resolve(path)
  const { root } = pathApi.parse(resolved)
  const parts = resolved.slice(root.length)
    .split(pathApi.sep).filter(Boolean)
  const ancestors = []
  let cursor = root
  for (const part of parts) {
    cursor = pathApi.join(cursor, part)
    ancestors.push(cursor)
  }
  return ancestors
}
// The config directory holds the token, wrapper and manifest: it is
// created owner-only, a pre-existing symlinked/foreign directory is
// refused (writes must not land wherever a planted link points),
// and a loose existing directory is tightened to 0700. The browser's
// NativeMessagingHosts directory is only checked, never tightened:
// it belongs to Chrome/Edge's own config tree.
async function verifiedDirectory(path,
  { tighten = false, platform = process.platform } = {}) {
  // M17: a symlinked ancestor redirects every write below it; check
  // each existing component from the filesystem root down (missing
  // components are created by mkdir and rechecked by the lstat).
  for (const ancestor of setupAncestorPaths(path, platform)) {
    const info = await lstat(ancestor).catch(() => null)
    if (info?.isSymbolicLink())
      throw unsafeSetup("a setup directory ancestor is a symlink; remove it locally and run setup again. Nothing was written through it")
  }
  try { await mkdir(path, { recursive: true, mode: 0o700 }) }
  catch (error) {
    throw setupFsError(error, "creating a setup folder")
  }
  const info = await lstat(path).catch(() => null)
  if (!info?.isDirectory() || info.isSymbolicLink()
    || (process.platform !== "win32"
      && typeof process.getuid === "function"
      && info.uid !== process.getuid()))
    throw unsafeSetup("a setup directory is a symlink, not a directory, or owned by another user; remove it locally and run setup again. Nothing was written through it")
  if (tighten && process.platform !== "win32"
    && (info.mode & 0o7777) !== 0o700) {
    const handle = await open(path, fsConstants.O_RDONLY
      | (fsConstants.O_NOFOLLOW || 0)
      | (fsConstants.O_DIRECTORY || 0)).catch(() => null)
    if (!handle) throw unsafeSetup("the config directory permissions could not be tightened to 0700; fix them locally and run setup again")
    try { await handle.chmod(0o700) }
    catch { throw unsafeSetup("the config directory permissions could not be tightened to 0700; fix them locally and run setup again") }
    finally { await handle.close().catch(() => {}) }
  }
}
// POSIX single quotes make $, backticks and backslashes literal; only
// a single quote needs the close-escape-reopen form. A batch file
// has no such quoting (%VAR% expands inside double quotes), so
// expansion/metacharacters in a Windows path are refused instead.
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`
// Native-host wrapper body. The Windows .bat is UTF-8, but cmd.exe
// decodes batch files with the console OEM codepage, which garbles
// any non-ASCII profile/package path (and a UTF-8 BOM neither
// switches cmd to UTF-8 nor survives as the first line). The two
// ASCII-only opening lines switch the console to codepage 65001
// before the first non-ASCII byte is read; the file has no labels
// or goto, so the codepage switch cannot disturb cmd's file
// positioning. The POSIX .sh is plain UTF-8, which /bin/sh reads
// byte-wise inside single quotes.
export function existingBrowserWrapperBody({
  platform, execPath, hostScript, envPins = {}
}) {
  // H49-5: the browser launches the native host without the env
  // setup ran under, so a pinned config/browser root must ride in
  // the wrapper itself; otherwise the host reads the default
  // token/socket while setup installed the bridge under the pin
  // and the two never meet. Only the two reviewed pin names are
  // embedded, quoted like the paths beside them.
  const pins = ["MAXROUTER_CONFIG_DIR", "MAXROUTER_BROWSER_DIR"]
    .filter((name) => typeof envPins?.[name] === "string"
      && envPins[name])
  if (platform === "win32")
    return "@echo off\r\nchcp 65001 >nul\r\n"
      + "setlocal DisableDelayedExpansion\r\n"
      + pins.map((name) => `set "${name}=${envPins[name]}"\r\n`).join("")
      + `"${execPath}" "${hostScript}" %*\r\n`
  return "#!/bin/sh\n"
    + pins.map((name) =>
      `export ${name}=${shellQuote(envPins[name])}\n`).join("")
    + `exec ${shellQuote(execPath)} ${shellQuote(hostScript)} "$@"\n`
}
// H49-2: setup must refuse every env pin uninstall would refuse
// to delete (driveless/drive-relative, device-namespace or
// alternate-data-stream, filesystem root, shallow, the home folder
// or its parent, or a parent folder of a default MaxRouter folder
// or manifest copy): accepting one installs a token/bridge
// uninstall can never remove, stranding it. The parent-of-default
// case (H81-3, for example MAXROUTER_CONFIG_DIR=~/.config) also
// tightened that shared parent folder to 0700 in
// verifiedDirectory before stranding the token inside it. Mirrors
// assertPinnedDirSafe in uninstall.mjs, protected paths included;
// the pin value is never echoed.
function validateSetupPin(source, value, { platform, home }) {
  const refuse = (reason) => {
    throw unsafeSetup(`${source} points at ${reason}, which setup `
      + "refuses to install into because uninstall could not "
      + "remove it later; pin it to its own deeper folder (a fully "
      + "qualified drive or UNC path on Windows) and run setup "
      + "again. Nothing was written")
  }
  const pathApi = platform === "win32" ? win32 : posix
  let confined = value
  if (platform === "win32") {
    if (!isFullyQualifiedWindowsPath(value))
      refuse("a path that is not fully qualified (relative, "
        + "drive-relative and driveless rooted paths resolve "
        + "against the current drive/directory)")
    confined = canonicalWindowsPath(value, { hostname: hostname() })
    if (confined === null)
      refuse("a device-namespace or alternate-data-stream path, "
        + "not a plain drive or UNC folder")
  }
  const resolved = pathApi.resolve(
    absoluteEnvPath(confined, source, platform))
  const { root } = pathApi.parse(resolved)
  if (resolved === root) refuse("the filesystem root")
  const segments = resolved.slice(root.length)
    .split(pathApi.sep).filter(Boolean)
  if (segments.length < 2)
    refuse("a shallow path fewer than two folders below the "
      + "filesystem root")
  const fold = (p) => {
    let value = p
    if (platform === "win32") {
      // Fold provable alias spellings (extended-length, admin
      // share, trailing dot/space) exactly like uninstall, so an
      // aliased spelling of a protected parent cannot slip past;
      // an unfoldable form compares equal to nothing.
      const canonical = canonicalWindowsPath(value,
        { hostname: hostname() })
      if (canonical === null)
        return `\0unfoldable\0${String(value).toLowerCase()}`
      value = canonical
    }
    const r = pathApi.resolve(value)
    const t = r.length > pathApi.parse(r).root.length
      ? r.replace(/[\\/]+$/, "") : r
    // Windows and macOS default filesystems compare
    // case-insensitively: ~/.CONFIG is ~/.config there.
    return platform === "win32" || platform === "darwin"
      ? t.toLowerCase() : t
  }
  if (typeof home === "string" && home
    && pathApi.isAbsolute(home)) {
    const key = fold(resolved), homeKey = fold(home)
    if (key === homeKey) refuse("your home folder itself")
    if (homeKey.startsWith(key + pathApi.sep))
      refuse("a parent folder of your home folder")
    // H81-3: a parent folder of a default MaxRouter folder or
    // manifest copy (the exact protected set uninstall confines
    // pins against) is refused here, before verifiedDirectory
    // can tighten that shared parent to 0700 or any token lands
    // where uninstall can never remove it. A pin naming a
    // default folder itself is not a parent and stays accepted,
    // exactly as in uninstall.
    const { join: joinPath } = pathApi
    const protectedPaths = [
      joinPath(home, ".local", "share", "maxrouter"),
      joinPath(home, ".local", "share",
        LEGACY_ROOT_DIR_NAME),
      joinPath(home, ".config", "maxrouter"),
      joinPath(home, ".config", LEGACY_ROOT_DIR_NAME),
      ...(platform === "win32" ? []
        : platform === "darwin" ? [
          joinPath(home, "Library", "Application Support",
            "Google", "Chrome", "NativeMessagingHosts",
            `${EXISTING_BROWSER_HOST}.json`),
          joinPath(home, "Library", "Application Support",
            "Microsoft Edge", "NativeMessagingHosts",
            `${EXISTING_BROWSER_HOST}.json`)]
        : [
          joinPath(home, ".config", "google-chrome",
            "NativeMessagingHosts",
            `${EXISTING_BROWSER_HOST}.json`),
          joinPath(home, ".config", "microsoft-edge",
            "NativeMessagingHosts",
            `${EXISTING_BROWSER_HOST}.json`)])
    ]
    if (protectedPaths.some((other) =>
      fold(other).startsWith(key + pathApi.sep)))
      refuse("a parent folder of a default MaxRouter folder "
        + "(innerStage=setup-validate; why: setup would tighten "
        + "that shared parent folder to owner-only permissions "
        + "and install the token there, but uninstall refuses a "
        + "parent-of-default pin, so the token could never be "
        + "uninstalled; next step: pin it to its own deeper "
        + "folder below that parent, for example a maxrouter "
        + "subfolder)")
  }
}
// Registry Editor 5.00 files are UTF-16LE with a byte-order mark;
// written as UTF-8, a non-ASCII manifest path is garbled or the
// import is refused. Return the exact bytes to write.
export function existingBrowserRegistryFileBody({ browser, manifestPath }) {
  const key = browser === "edge"
    ? "HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts"
    : "HKEY_CURRENT_USER\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts"
  const text = "Windows Registry Editor Version 5.00\r\n\r\n"
    + `[${key}\\${EXISTING_BROWSER_HOST}]\r\n`
    + `@="${manifestPath.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"\r\n`
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])
}
// The wrapper is only as good as the two files it names: refuse
// before any write when the Node executable or the package's
// native-host script is missing or not a regular file, instead of
// installing a bridge that can never start. Paths are not echoed.
async function requireSetupFile(path, {
  what, hint, executable = false, nonEmpty = false, platform
}) {
  let info = null
  try { info = await stat(path) } catch { info = null }
  if (!info?.isFile())
    throw unsafeSetup(`${what} does not exist or is not a regular file; ${hint}. Nothing was written`)
  // H49-3: an empty file exists but can never run: an empty
  // native-host script (or Node binary) installed a bridge that
  // only failed at browser start, after setup reported success.
  if (nonEmpty && info.size === 0)
    throw unsafeSetup(`${what} is empty; ${hint}. Nothing was written`)
  if (executable && platform !== "win32") {
    try { await access(path, fsConstants.X_OK) }
    catch {
      throw unsafeSetup(`${what} is not executable; ${hint}. Nothing was written`)
    }
  }
  return info
}
// H49-3: setup also proves the extension half of the package
// before any write. Load unpacked needs this folder, and the
// pinned ID comes from the manifest key: a package with no
// extension folder, an empty/malformed manifest, no key, or a
// manifest naming missing/empty background/content/popup files
// can never connect, however cleanly the native host installs.
async function requireExtensionPackage(packageRoot) {
  const hint = "re-extract or re-clone the complete package and run setup from it"
  const extensionDir = join(packageRoot, "extension")
  let dirInfo = null
  try { dirInfo = await stat(extensionDir) } catch { dirInfo = null }
  if (!dirInfo?.isDirectory())
    throw unsafeSetup(`the extension folder in this package (extension/) does not exist or is not a folder; ${hint}. Nothing was written`)
  const manifestPath = join(extensionDir, "manifest.json")
  const manifestInfo = await requireSetupFile(manifestPath, {
    what: "the extension manifest in this package (extension/manifest.json)",
    hint, nonEmpty: true, platform: process.platform
  })
  if (manifestInfo.size > EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES)
    throw unsafeSetup(`the extension manifest in this package (extension/manifest.json) is larger than ${EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES} bytes; ${hint}. Nothing was written`)
  let manifest = null
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  } catch { manifest = null }
  if (!manifest || typeof manifest !== "object"
    || Array.isArray(manifest))
    throw unsafeSetup(`the extension manifest in this package (extension/manifest.json) is not valid JSON with the pinned identity key; ${hint}. Nothing was written`)
  // H69-8: presence of a key is not identity. A manifest carrying
  // any other key loads under a different extension ID, so the
  // native-host allowed_origins setup installs for the pinned ID
  // would never match it: setup reported success for a bridge
  // that could never connect (and for an unreviewed extension
  // copy). The key must equal the pinned value exactly; the
  // foreign key itself is never echoed.
  if (manifest.key !== EXISTING_BROWSER_EXTENSION_KEY)
    throw unsafeSetup(`the extension manifest in this package (extension/manifest.json) does not carry the pinned MaxRouter identity key, so it would load under a different extension ID than ${EXISTING_BROWSER_EXTENSION_ID} and the native-host bridge setup installs could never connect to it; ${hint}. Nothing was written`)
  // H54-8: a manifest can carry the pinned key and real files yet
  // never connect: no manifest_version 3 (the service worker never
  // loads), no nativeMessaging permission (the background can
  // never reach the native host), no tabs permission (it can never
  // open/focus the site tab), or no content script matching the
  // eight sites (nothing runs in the tab). Setup reported success
  // for each. Validate the exact shape connecting needs and name
  // the one missing piece instead.
  const missing = (piece) => {
    throw unsafeSetup(`the extension manifest in this package (extension/manifest.json) ${piece}, so the extension could never connect; ${hint}. Nothing was written`)
  }
  // H67-3: presence is not enough. A manifest carrying the pinned
  // key and every required piece plus cookies/debugger/scripting/
  // webRequest, an <all_urls> host or content-script match, an
  // externally_connectable surface, or optional permissions setup
  // accepted and installed the native-host bridge for an extension
  // far more powerful than the reviewed one (eight site host
  // permissions only; no cookie/debugger access to the owner's
  // everyday browser). The permission set is exact and fail-closed:
  // any entry outside it refuses before any write, naming the one
  // unexpected piece (bounded and sanitized; the manifest is
  // untrusted input) at inner stage setup-validate.
  const unexpected = (piece) => {
    throw unsafeSetup(`the extension manifest in this package (extension/manifest.json) ${piece}, which is outside the exact reviewed permission set (nativeMessaging and tabs only, the eight site host permissions only, no optional or externally connectable surface); ${hint}. Nothing was written`)
  }
  const permissionLabel = (value) => typeof value === "string"
    && /^[A-Za-z0-9_.<>/*:-]{1,80}$/.test(value)
    ? `"${value}"` : "an invalid (non-text or oversized) entry"
  if (manifest.manifest_version !== 3)
    missing("does not declare manifest_version 3")
  if (typeof manifest.name !== "string" || !manifest.name)
    missing("does not declare a name")
  if (typeof manifest.version !== "string" || !manifest.version)
    missing("does not declare a version")
  const permissions = Array.isArray(manifest.permissions)
    ? manifest.permissions : []
  for (const permission of ["nativeMessaging", "tabs"])
    if (!permissions.includes(permission))
      missing(`does not declare the ${permission} permission`)
  for (const permission of permissions)
    if (!["nativeMessaging", "tabs"].includes(permission))
      unexpected(`declares the unexpected permission ${permissionLabel(permission)}`)
  for (const field of ["optional_permissions",
    "optional_host_permissions", "web_accessible_resources"])
    if (manifest[field] !== undefined
      && !(Array.isArray(manifest[field]) && !manifest[field].length))
      unexpected(`declares ${field}`)
  if (manifest.externally_connectable !== undefined)
    unexpected("declares externally_connectable")
  const sitePatterns = [
    "https://duck.ai/*", "https://g4f.dev/*",
    "https://askai.free/*", "https://t3.chat/*",
    "https://gemmaai.online/*", "https://app.infinall.ai/*",
    "https://arena.ai/*", "https://chat.deepseek.com/*"
  ]
  const hostPermissions = Array.isArray(manifest.host_permissions)
    ? manifest.host_permissions : []
  for (const pattern of sitePatterns)
    if (!hostPermissions.includes(pattern))
      missing(`does not declare the host permission for ${pattern.slice("https://".length)}`)
  for (const pattern of hostPermissions)
    if (!sitePatterns.includes(pattern))
      unexpected(`declares the unexpected host permission ${permissionLabel(pattern)}`)
  if (typeof manifest.background?.service_worker !== "string"
    || !manifest.background.service_worker)
    missing("does not name a background service worker (background.service_worker)")
  if (typeof manifest.action?.default_popup !== "string"
    || !manifest.action.default_popup)
    missing("does not name a popup (action.default_popup)")
  if (!Array.isArray(manifest.content_scripts)
    || !manifest.content_scripts.length)
    missing("declares no content scripts (content_scripts)")
  const contentMatches = []
  for (const entry of manifest.content_scripts) {
    if (!entry || typeof entry !== "object"
      || !Array.isArray(entry.js) || !entry.js.length
      || entry.js.some((name) => typeof name !== "string" || !name))
      missing("has a content script entry with no js files")
    if (!Array.isArray(entry.matches) || !entry.matches.length
      || entry.matches.some((name) =>
        typeof name !== "string" || !name))
      missing("has a content script entry with no matches")
    if (entry.css !== undefined
      && (!Array.isArray(entry.css)
        || entry.css.some((name) =>
          typeof name !== "string" || !name)))
      missing("has a content script entry with invalid css files")
    for (const pattern of entry.matches)
      if (!sitePatterns.includes(pattern))
        unexpected(`declares a content script matching the unexpected pattern ${permissionLabel(pattern)}`)
    contentMatches.push(...entry.matches)
  }
  for (const pattern of sitePatterns)
    if (!contentMatches.includes(pattern))
      missing(`has no content script matching ${pattern.slice("https://".length)}`)
  const iconRefs = [
    ...(typeof manifest.action?.default_icon === "string"
      ? [manifest.action.default_icon]
      : manifest.action?.default_icon
        && typeof manifest.action.default_icon === "object"
        ? Object.values(manifest.action.default_icon) : []),
    ...(manifest.icons && typeof manifest.icons === "object"
      && !Array.isArray(manifest.icons)
      ? Object.values(manifest.icons) : [])
  ]
  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...manifest.content_scripts.flatMap((entry) =>
      [...entry.js, ...(entry.css || [])]),
    ...iconRefs
  ]
  if (referenced.some((name) => typeof name !== "string" || !name
      || name.startsWith("/") || name.startsWith("\\")
      || /^[A-Za-z]:/.test(name)
      || name.split(/[\\/]/).includes("..")))
    throw unsafeSetup(`the extension manifest in this package (extension/manifest.json) does not name its background, popup and content files inside the extension folder; ${hint}. Nothing was written`)
  for (const name of referenced)
    await requireSetupFile(join(extensionDir, name), {
      what: `an extension file named by the manifest (extension/${name})`,
      hint, nonEmpty: true, platform: process.platform
    })
  // The popup page's own local script/style references (popup.js,
  // update.js, update.css in the shipped package) are named by no
  // manifest field; a missing one leaves a dead popup after a
  // "successful" setup. Bounded read, local relative refs only.
  const popupPath = join(extensionDir, manifest.action.default_popup)
  const popupInfo = await stat(popupPath).catch(() => null)
  if (popupInfo && popupInfo.size <= EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES) {
    const popupHtml = await readFile(popupPath, "utf8").catch(() => "")
    for (const match of popupHtml.matchAll(
      /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
      const ref = match[1].trim()
      if (!ref || ref.startsWith("#") || ref.startsWith("//")
        || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(ref)) continue
      const clean = ref.split(/[?#]/)[0]
      if (!clean || clean.startsWith("/") || clean.startsWith("\\")
        || /^[A-Za-z]:/.test(clean)
        || clean.split(/[\\/]/).includes(".."))
        missing(`popup (extension/${manifest.action.default_popup}) references a file outside the extension folder (${ref})`)
      await requireSetupFile(join(dirname(popupPath), clean), {
        what: `a file referenced by the extension popup (extension/${clean})`,
        hint, nonEmpty: true, platform: process.platform
      })
    }
  }
}
// H49-1: one setup run at a time per config directory. Without a
// lock, two concurrent runs snapshot the same prior state and the
// failing run's rollback deletes or restores over the bridge the
// successful run just installed. The lock is an exclusive-create
// owner-only file carrying pid/token; a busy run refuses precisely
// and writes nothing, and only a proven stale lock (dead pid, or
// hard-stale age, mirroring accounts.mjs) is reclaimed, through a
// quarantine rename so one reclaimer wins and a fresh lock is
// never deleted.
export const EXISTING_BROWSER_SETUP_LOCK = ".maxrouter-setup.lock"
const SETUP_STALE_LOCK_MS = 10 * 60_000
const SETUP_HARD_STALE_LOCK_MS = 6 * SETUP_STALE_LOCK_MS
const setupBusy = (detail) => Object.assign(new Error(
  "EXISTING_BROWSER_SETUP_BUSY: " + detail), {
  code: "EXISTING_BROWSER_SETUP_BUSY", innerStage: "setup-lock",
  nextStep: "wait for the other MaxRouter setup run to finish, "
    + "then run existing-browser setup again"
})
const setupLockBusy = () => setupBusy(
  "another MaxRouter setup run is already in progress for this "
  + "config folder (inner stage setup-lock); wait for it to "
  + "finish, then run setup again. Nothing was written by this run")
// H54-4: a lock that cannot prove a live holder (empty, corrupt,
// oversized, or a dead pid) must never be answered with generic
// "wait": name the exact shape, the file, and how to recover.
const setupLockUnproven = (shape) => Object.assign(new Error(
  "EXISTING_BROWSER_SETUP_BUSY: the setup lock file "
  + `(${EXISTING_BROWSER_SETUP_LOCK}) in the config folder is `
  + `${shape}, so no live setup run can be proven from it (inner `
  + "stage setup-lock). If a setup run is actually in progress, "
  + "wait for it to finish; if none is running, delete that one "
  + "lock file from the config folder and run setup again (an "
  + "unchanged lock is also reclaimed automatically once its age "
  + "proves no live holder). Nothing was written by this run"), {
  code: "EXISTING_BROWSER_SETUP_BUSY", innerStage: "setup-lock",
  nextStep: "if no setup run is in progress, delete the "
    + `${EXISTING_BROWSER_SETUP_LOCK} file from the config folder `
    + "and run existing-browser setup again"
})
// Reclaim through a quarantine rename so one reclaimer wins and a
// fresh lock is never deleted: the quarantined file must still be
// the exact inode, age and content that was judged reclaimable.
async function removeStaleSetupLock(lockPath, observed,
  { minAgeMs, raw = null } = {}) {
  const quarantine = `${lockPath}.${randomBytes(8).toString("hex")}.stale`
  try { await rename(lockPath, quarantine) }
  catch (error) { return error?.code === "ENOENT" ? "gone" : "lost" }
  let verified = false
  try {
    const info = await lstat(quarantine)
    verified = info.isFile() && !info.isSymbolicLink()
      && info.dev === observed.dev && info.ino === observed.ino
      && info.size === observed.size
      && Date.now() - info.mtimeMs > minAgeMs
      && (raw === null
        || await readFile(quarantine, "utf8") === raw)
  } catch { verified = false }
  if (verified) {
    try { await unlink(quarantine) } catch { /* already gone */ }
    return "reclaimed"
  }
  try {
    await link(quarantine, lockPath)
    await unlink(quarantine)
  } catch { /* displaced lock left quarantined, never deleted */ }
  return "lost"
}
const SETUP_DEAD_PID_LOCK_MS = 60_000
async function acquireSetupLock(configDir, pathApi) {
  const lockPath = pathApi.join(configDir, EXISTING_BROWSER_SETUP_LOCK)
  // A crash between writing the lock temp file and linking it (or
  // mid-reclaim) can strand a temp/quarantine file in the config
  // folder; sweep only this lock's own aged leftovers, never a
  // young file a concurrent run may still be using.
  try {
    for (const name of await readdir(configDir)) {
      if (!name.startsWith(`${EXISTING_BROWSER_SETUP_LOCK}.`)
        || !(name.endsWith(".tmp") || name.endsWith(".stale")))
        continue
      const leftover = pathApi.join(configDir, name)
      const info = await lstat(leftover).catch(() => null)
      if (info?.isFile() && !info.isSymbolicLink()
        && Date.now() - info.mtimeMs > SETUP_STALE_LOCK_MS)
        await unlink(leftover).catch(() => {})
    }
  } catch { /* the lock attempt below reports any real failure */ }
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = randomBytes(16).toString("hex")
    const body = JSON.stringify(
      { pid: process.pid, at: Date.now(), token })
    // H54-4: never create the lock empty and fill it in place: a
    // crash (or a swallowed write failure) between the exclusive
    // create and the write left an empty lock that no later run
    // could parse, reclaim or release, bricking setup forever.
    // Write the complete lock body to a private temp file in the
    // same folder, sync it, then hard-link it into place: the
    // lock name only ever appears complete, and link() fails
    // EEXIST when another run already holds it.
    const temporary = `${lockPath}.${process.pid}.`
      + `${randomBytes(8).toString("hex")}.tmp`
    let handle = null
    try {
      const tempHandle = await open(temporary, "wx", 0o600)
      try {
        await tempHandle.writeFile(body)
        await tempHandle.sync().catch(() => {})
      } finally { await tempHandle.close().catch(() => {}) }
      try {
        await link(temporary, lockPath)
      } catch (error) {
        if (error?.code === "EEXIST") throw error
        // Filesystems without hard links: fall back to the
        // exclusive create, but a failed body write now removes
        // our own just-created lock instead of leaving it empty,
        // and the recovery below frees any leftover regardless.
        if (!["EPERM", "EXDEV", "ENOTSUP", "EOPNOTSUPP", "ENOSYS",
          "EINVAL"].includes(error?.code)) throw error
        handle = await open(lockPath, "wx", 0o600)
        try {
          await handle.writeFile(body)
          await handle.sync().catch(() => {})
        } catch (writeError) {
          const created = await handle.stat().catch(() => null)
          const current = await lstat(lockPath).catch(() => null)
          if (created && current
            && created.dev === current.dev
            && created.ino === current.ino)
            await unlink(lockPath).catch(() => {})
          await handle.close().catch(() => {})
          throw writeError
        }
      }
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      if (error?.code !== "EEXIST")
        throw setupFsError(error,
          "creating the setup lock in the config folder",
          "setup-lock")
      // Another lock name exists: judge it by content plus age.
      let info = null
      try { info = await lstat(lockPath) }
      catch (statError) {
        if (statError?.code === "ENOENT") continue
        throw setupFsError(statError,
          "inspecting the setup lock in the config folder",
          "setup-lock")
      }
      if (info.isSymbolicLink() || !info.isFile())
        throw setupLockUnproven(
          "a symlink or not a regular file, never a lock this "
          + "setup created")
      const lockAgeMs = Date.now() - info.mtimeMs
      let raw = null, owner = null
      if (info.size <= 4096) {
        raw = await readFile(lockPath, "utf8").catch(() => null)
        try { owner = raw === null ? null : JSON.parse(raw) }
        catch { owner = null }
      }
      const valid = Number.isInteger(owner?.pid)
        && owner.pid > 1 && owner.pid <= 2_147_483_647
        && Number.isInteger(owner?.at)
        && typeof owner?.token === "string" && owner.token
      if (!valid) {
        // Empty/corrupt/oversized: a live legacy holder is only
        // possible in the instant between its create and write,
        // so an unchanged file past the stale bound provably has
        // no live holder and is reclaimed; younger is refused
        // with the exact recovery, never generic wait.
        if (lockAgeMs > SETUP_STALE_LOCK_MS) {
          const outcome = await removeStaleSetupLock(lockPath, info,
            { minAgeMs: SETUP_STALE_LOCK_MS, raw })
          if (outcome !== "lost") continue
        }
        throw setupLockUnproven(info.size === 0 ? "empty"
          : info.size > 4096 ? "oversized"
            : "corrupt (not a valid setup lock record)")
      }
      let alive = true
      try { process.kill(owner.pid, 0) }
      catch (killError) { alive = killError?.code === "EPERM" }
      const recordedAgeMs = Date.now() - owner.at
      const hardStale = lockAgeMs > SETUP_HARD_STALE_LOCK_MS
        && recordedAgeMs > SETUP_HARD_STALE_LOCK_MS
      // Dead pid plus a minute of unchanged age, or a hard-stale
      // lock however live its pid looks (pid reuse), provably has
      // no setup holder left and is reclaimed.
      if ((!alive && lockAgeMs > SETUP_DEAD_PID_LOCK_MS)
        || hardStale) {
        const outcome = await removeStaleSetupLock(lockPath, info,
          { minAgeMs: hardStale && alive
              ? SETUP_HARD_STALE_LOCK_MS : SETUP_DEAD_PID_LOCK_MS,
            raw })
        if (outcome !== "lost") continue
        throw setupLockBusy()
      }
      if (!alive)
        throw setupLockUnproven(
          `held by process ${owner.pid}, which is no longer running`)
      throw setupLockBusy()
    }
    await rm(temporary, { force: true }).catch(() => {})
    return { lockPath, token, handle }
  }
  throw setupLockBusy()
}
async function releaseSetupLock(lock) {
  if (!lock) return
  try {
    // Remove only our own lock: if the file no longer carries our
    // token it belongs to a newer run and must stay.
    const info = await lstat(lock.lockPath).catch(() => null)
    if (info?.isFile() && !info.isSymbolicLink() && info.size <= 4096
      && JSON.parse(await readFile(lock.lockPath, "utf8"))?.token
        === lock.token)
      await unlink(lock.lockPath)
  } catch { /* stale reclaim frees a leftover lock later */ }
  await lock.handle?.close().catch(() => {})
}
// Bounded rollback snapshot of one existing target: exact bytes and
// exact mode, read through an O_NOFOLLOW handle whose inode is
// re-proven single-linked and regular, never more than the bound
// plus one byte however the file grows between lstat and read.
async function snapshotSetupTarget(target, pathApi) {
  const name = pathApi.basename(target)
  let info
  try { info = await lstat(target) }
  catch (error) {
    if (error?.code === "ENOENT") return { body: null, mode: null }
    throw unsafeSetup(`an existing setup target (${name}) could not be inspected for backup (${error?.code || "unknown error"}); fix it locally and run setup again. Nothing was written`)
  }
  if (info.isSymbolicLink() || !info.isFile() || info.nlink > 1)
    throw unsafeTargetError()
  const tooLarge = () => unsafeSetup(
    `an existing setup target (${name}) is larger than ${EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES} bytes; move it aside locally and run setup again. Nothing was written`)
  if (info.size > EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES) throw tooLarge()
  let handle
  try {
    handle = await open(target,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0))
  } catch (error) {
    if (error?.code === "ENOENT") return { body: null, mode: null }
    if (error?.code === "ELOOP") throw unsafeTargetError()
    throw unsafeSetup(`an existing setup target (${name}) could not be read for backup (${error?.code || "unknown error"}); fix it locally and run setup again. Nothing was written`)
  }
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.nlink > 1) throw unsafeTargetError()
    if (opened.size > EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES) throw tooLarge()
    const buffer = Buffer.alloc(
      EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES + 1)
    let total = 0
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer, total, buffer.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
    }
    if (total > EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES) throw tooLarge()
    return { body: buffer.subarray(0, total), mode: opened.mode & 0o7777 }
  } finally { await handle.close().catch(() => {}) }
}
// Roll back exactly the targets this setup run wrote, newest
// first, restoring prior bytes at the prior mode (a 0o700 wrapper
// stays 0o700, not flattened to 0o600) through the same atomic
// write, and removing targets that did not exist before. Targets
// never written are never touched, so a refusal before the first
// write cannot rewrite files through a rejected directory.
// Failures are collected and returned, never swallowed.
export async function rollbackExistingBrowserSetup(backup, written) {
  const failures = []
  for (const target of [...written].reverse()) {
    const prior = backup.get(target)
    if (!prior) continue
    try {
      if (prior.body === null) await rm(target, { force: true })
      else await writePrivate(target, prior.body, prior.mode ?? 0o600)
    } catch (error) {
      failures.push({
        name: target.split(/[\\/]/).filter(Boolean).at(-1) || "setup target",
        code: error?.code
          || String(error?.message || "").split(":")[0]
          || "unknown error"
      })
    }
  }
  return failures
}

export function parseExistingBrowserSetupArgs(args) {
  if (!Array.isArray(args)) return null
  // Accept the --flag=value form owners paste from docs, trim a
  // pasted extension ID, and refuse duplicates: a repeated --browser
  // used to silently take the last value, so setup could register
  // Edge while the extension sat in Chrome (dead bridge, no error).
  let extensionId = null, browser = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const eq = typeof arg === "string" && arg.startsWith("--")
      ? arg.indexOf("=") : -1
    const flag = eq > 0 ? arg.slice(0, eq) : arg
    const inline = eq > 0 ? arg.slice(eq + 1) : null
    const value = inline ?? (typeof args[i + 1] === "string" ? args[++i] : null)
    if (flag === "--extension-id" && extensionId === null && value !== null)
      extensionId = value.trim()
    else if (flag === "--browser" && browser === null
      && ["chrome", "edge"].includes(value)) browser = value
    else return null
  }
  // --extension-id is optional: omitted (null) means the pinned
  // extension identity; an explicitly empty ID is refused.
  if (extensionId === "") return null
  return { extensionId, browser: browser ?? "chrome" }
}

export async function setupExistingBrowser({
  extensionId = EXISTING_BROWSER_EXTENSION_ID, browser = "chrome",
  env = process.env, platform = process.platform,
  home = maxrouterHome(env, platform), execPath = process.execPath,
  packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
} = {}) {
  // Validate everything before the first write.
  // The extension identity is pinned by the manifest key, so the ID
  // Chrome/Edge shows for a correctly loaded unpacked extension is
  // always EXISTING_BROWSER_EXTENSION_ID, wherever the folder lives.
  // A different ID means an old copy (pre-key, path-derived) or the
  // wrong folder was loaded: installing allowed_origins for it would
  // leave a silently dead bridge, so refuse precisely instead.
  // Omitted ID (null from the arg parser) means the pinned identity.
  if (extensionId === null || extensionId === undefined)
    extensionId = EXISTING_BROWSER_EXTENSION_ID
  if (extensionId !== EXISTING_BROWSER_EXTENSION_ID) {
    if (!/^[a-p]{32}$/.test(extensionId || ""))
      throw new Error("EXISTING_BROWSER_EXTENSION_ID_INVALID: "
        + `--extension-id must be the 32-letter ID Chrome/Edge shows `
        + `for MaxRouter Existing Browser (expected `
        + `${EXISTING_BROWSER_EXTENSION_ID}); reload the extension `
        + `folder from this package and run setup again. `
        + `Nothing was written`)
    // Keep this detail within the CLI formatter's precise-detail
    // bound (src/browser/cli-errors.mjs) so the CLI surfaces it
    // verbatim instead of flattening it to a generic line.
    throw new Error("EXISTING_BROWSER_EXTENSION_ID_MISMATCH: "
      + `this is an old or wrong extension copy (loaded ID `
      + `${extensionId}, pinned ${EXISTING_BROWSER_EXTENSION_ID}). `
      + `Remove it in chrome://extensions (edge://extensions on `
      + `Edge), Load unpacked this package's extension folder, `
      + `confirm the ID shown is ${EXISTING_BROWSER_EXTENSION_ID}, `
      + `then run setup again and restart the browser once. `
      + `Nothing was written`)
  }
  if (!["chrome", "edge"].includes(browser))
    throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID: --browser must be chrome or edge")
  // H49-2/H49-5: validate the env pins uninstall would refuse
  // before any write, and carry the accepted pins into the
  // wrapper so the browser-launched native host reads the same
  // token/socket setup installed.
  const envPins = {}
  for (const name of ["MAXROUTER_CONFIG_DIR", "MAXROUTER_BROWSER_DIR"]) {
    if (typeof env?.[name] === "string" && env[name]) {
      validateSetupPin(name, env[name], { platform, home })
      envPins[name] = env[name]
    }
  }
  const paths = existingBrowserPaths({ home, platform, env })
  // Paths derived from the platform-shaped configDir/home keep that
  // platform's separators (see existingBrowserPaths); packageRoot is
  // a real host path and keeps host join().
  const pathApi = platform === "win32" ? win32 : posix
  if (typeof packageRoot !== "string" || !packageRoot)
    throw unsafeSetup("the MaxRouter package folder is not set; run setup from the extracted package or clone and run setup again. Nothing was written")
  const hostScript = join(packageRoot, "bin", "maxrouter-native-host.mjs")
  const wrapper = pathApi.join(paths.configDir,
    platform === "win32" ? "maxrouter-native-host.bat" : "maxrouter-native-host.sh")
  // nativeHostManifest validates the extension ID; the wrapper body
  // quotes both paths (see shellQuote / the batch refusal below).
  const manifest = nativeHostManifest({ extensionId, hostPath: wrapper })
  const unquotable = platform === "win32"
    ? /["\r\n%^&|<>\u0000-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/
  if (typeof execPath !== "string" || !execPath
    || unquotable.test(execPath) || unquotable.test(hostScript)
    || Object.values(envPins).some((pin) => unquotable.test(pin))
    || /[\u0000-\u001f\u007f]/.test(wrapper))
    throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID: the Node or package path cannot be quoted safely in the native-host wrapper. Nothing was written")
  // Both files the wrapper will name must exist before any write:
  // a moved package or a stale Node path otherwise installs a
  // silently dead bridge that only fails at browser start.
  await requireSetupFile(execPath, {
    what: "the Node executable this setup would register",
    hint: "reinstall Node or run setup with the Node that will run the native host",
    executable: true, nonEmpty: true, platform
  })
  await requireSetupFile(hostScript, {
    what: "the native-host script in this package (bin/maxrouter-native-host.mjs)",
    hint: "re-extract or re-clone the complete package and run setup from it",
    nonEmpty: true, platform
  })
  // H49-3: the extension half must be loadable too, before any
  // write (and before the lock, so a bad package never blocks a
  // concurrent good run).
  await requireExtensionPackage(packageRoot)
  const manifestPath = pathApi.join(paths.configDir, `${EXISTING_BROWSER_HOST}.json`)
  const installedDir = platform === "win32" ? null
    : platform === "darwin"
      ? pathApi.join(absoluteEnvPath(home, "HOME/USERPROFILE", platform), "Library",
        "Application Support",
        browser === "edge" ? "Microsoft Edge" : "Google/Chrome",
        "NativeMessagingHosts")
      : pathApi.join(absoluteEnvPath(home, "HOME/USERPROFILE", platform), ".config",
        browser === "edge" ? "microsoft-edge" : "google-chrome",
        "NativeMessagingHosts")
  const installedManifest = installedDir
    ? pathApi.join(installedDir, `${EXISTING_BROWSER_HOST}.json`) : null
  const registryFile = platform === "win32"
    ? pathApi.join(paths.configDir, "maxrouter-existing-browser.reg") : null
  // H49-1: snapshot, writes and any rollback all run under the
  // exclusive setup lock, so a concurrent run can neither snapshot
  // this run's half-written state nor roll back over its bridge;
  // it refuses busy instead. The config directory is verified
  // first because the lock lives in it.
  await verifiedDirectory(paths.configDir, { tighten: true, platform })
  const lock = await acquireSetupLock(paths.configDir, pathApi)
  const written = []
  const backup = new Map()
  try {
  // M15: snapshot every target (bounded bytes + exact mode, symlink
  // and hardlink targets refused) before the first write; any later
  // failure rolls back to the exact prior state so a partial setup
  // never breaks a working bridge.
  const targets = [paths.tokenFile, wrapper, manifestPath,
    ...(installedManifest ? [installedManifest] : []),
    ...(registryFile ? [registryFile] : [])]
  for (const target of targets)
    backup.set(target, await snapshotSetupTarget(target, pathApi))
  // Keep the existing token only in its exact setup-minted, private
  // form (a running native host keeps working across re-setup). A
  // planted known value, a loose-mode file or any other shape is
  // rotated to a fresh token instead of being honored.
  let token = null
  try { token = await readExistingBrowserToken(paths.tokenFile) }
  catch { token = null }
  if (!token) {
    token = randomBytes(32).toString("hex")
    await writePrivate(paths.tokenFile, `${token}\n`, 0o600)
    written.push(paths.tokenFile)
  }
  await writePrivate(wrapper,
    existingBrowserWrapperBody(
      { platform, execPath, hostScript, envPins }), 0o700)
  written.push(wrapper)
  const manifestBody = `${JSON.stringify(manifest, null, 2)}\n`
  await writePrivate(manifestPath, manifestBody, 0o600)
  written.push(manifestPath)
  if (platform === "win32") {
    await writePrivate(registryFile,
      existingBrowserRegistryFileBody({ browser, manifestPath }), 0o600)
    written.push(registryFile)
  } else {
    await verifiedDirectory(installedDir, { platform })
    await writePrivate(installedManifest, manifestBody, 0o600)
    written.push(installedManifest)
  }
  // Full-path ping command: the tarball/clone route does not put
  // `maxrouter` on PATH, so the bare command in the old nextStep
  // failed for exactly the owners following the documented route.
  // PowerShell needs the call operator before a quoted path.
  } catch (error) {
    const failures = await rollbackExistingBrowserSetup(backup, written)
    if (failures.length) {
      // Surface both failures precisely (file names and codes only,
      // never paths or contents) instead of swallowing the rollback
      // failure behind the original setup error.
      const original = error?.fsCode || error?.code
        || String(error?.message || "").split(":")[0]
        || "unknown error"
      throw new Error("EXISTING_BROWSER_SETUP_ROLLBACK_FAILED: "
        + `setup failed (${original}) and rollback could not restore `
        + `${failures.map((f) => `${f.name} (${f.code})`).join(", ")}; `
        + `those files may hold partial setup state. Fix the cause `
        + `locally, then run setup again`)
    }
    throw setupFsError(error, "installing the existing-browser bridge")
  } finally {
    await releaseSetupLock(lock)
  }
  const cliPath = join(packageRoot, "bin", "maxrouter.mjs")
  const psQuote = (v) => `'${v.replaceAll("'", "''")}'`
  const pingCommand = platform === "win32"
    ? `& ${psQuote(execPath)} ${psQuote(cliPath)} existing-browser ping`
    : `${shellQuote(execPath)} ${shellQuote(cliPath)} existing-browser ping`
  return Object.freeze({
    browser, extensionId, manifestPath, installedManifest, registryFile,
    pingCommand,
    nextStep: existingBrowserSetupGuidance(
      { browser, platform, registryFile, pingCommand })
  })
}
