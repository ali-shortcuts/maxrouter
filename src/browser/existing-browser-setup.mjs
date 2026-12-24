// Existing-browser setup: install the native-host manifest and the
// local IPC token. Validation happens before any write, so a bad
// extension ID or browser choice leaves no half-installed state.
// Token/wrapper/manifest targets are never followed through a
// symlink: a pre-planted link must not redirect the token or the
// executable wrapper into another file.
import { randomBytes } from "node:crypto"
import { access, lstat, mkdir, open, rm, stat } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { dirname, join, posix, resolve, win32 } from "node:path"
import { fileURLToPath } from "node:url"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_HOST,
  existingBrowserPaths, maxrouterHome, nativeHostManifest,
  readExistingBrowserToken
} from "./existing-browser.mjs"
import { absoluteEnvPath, renameAtomic } from "./local-text.mjs"
import { existingBrowserSetupGuidance } from "./existing-browser-guidance.mjs"

const unsafeTarget = async (path) => {
  try {
    const info = await lstat(path)
    return info.isSymbolicLink() || !info.isFile()
      || info.nlink > 1
  } catch (error) {
    if (error?.code === "ENOENT") return false
    throw error
  }
}
const unsafeSetup = (detail) => new Error(
  `EXISTING_BROWSER_HOST_PATH_INVALID: ${detail}`)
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
    throw error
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
  await mkdir(path, { recursive: true, mode: 0o700 })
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
export function existingBrowserWrapperBody({ platform, execPath, hostScript }) {
  return platform === "win32"
    ? "@echo off\r\nchcp 65001 >nul\r\n"
      + `setlocal DisableDelayedExpansion\r\n"${execPath}" "${hostScript}" %*\r\n`
    : `#!/bin/sh\nexec ${shellQuote(execPath)} ${shellQuote(hostScript)} "$@"\n`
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
async function requireSetupFile(path, { what, hint, executable = false, platform }) {
  let info = null
  try { info = await stat(path) } catch { info = null }
  if (!info?.isFile())
    throw unsafeSetup(`${what} does not exist or is not a regular file; ${hint}. Nothing was written`)
  if (executable && platform !== "win32") {
    try { await access(path, fsConstants.X_OK) }
    catch {
      throw unsafeSetup(`${what} is not executable; ${hint}. Nothing was written`)
    }
  }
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
    || /[\u0000-\u001f\u007f]/.test(wrapper))
    throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID: the Node or package path cannot be quoted safely in the native-host wrapper. Nothing was written")
  // Both files the wrapper will name must exist before any write:
  // a moved package or a stale Node path otherwise installs a
  // silently dead bridge that only fails at browser start.
  await requireSetupFile(execPath, {
    what: "the Node executable this setup would register",
    hint: "reinstall Node or run setup with the Node that will run the native host",
    executable: true, platform
  })
  await requireSetupFile(hostScript, {
    what: "the native-host script in this package (bin/maxrouter-native-host.mjs)",
    hint: "re-extract or re-clone the complete package and run setup from it",
    platform
  })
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
  // M15: snapshot every target (bounded bytes + exact mode, symlink
  // and hardlink targets refused) before the first write; any later
  // failure rolls back to the exact prior state so a partial setup
  // never breaks a working bridge.
  const targets = [paths.tokenFile, wrapper, manifestPath,
    ...(installedManifest ? [installedManifest] : []),
    ...(registryFile ? [registryFile] : [])]
  const backup = new Map()
  for (const target of targets)
    backup.set(target, await snapshotSetupTarget(target, pathApi))
  const written = []
  try {
  await verifiedDirectory(paths.configDir, { tighten: true, platform })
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
    existingBrowserWrapperBody({ platform, execPath, hostScript }), 0o700)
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
      const original = error?.code
        || String(error?.message || "").split(":")[0]
        || "unknown error"
      throw new Error("EXISTING_BROWSER_SETUP_ROLLBACK_FAILED: "
        + `setup failed (${original}) and rollback could not restore `
        + `${failures.map((f) => `${f.name} (${f.code})`).join(", ")}; `
        + `those files may hold partial setup state. Fix the cause `
        + `locally, then run setup again`)
    }
    throw error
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
