// Existing-browser setup: install the native-host manifest and the
// local IPC token. Validation happens before any write, so a bad
// extension ID or browser choice leaves no half-installed state.
// Token/wrapper/manifest targets are never followed through a
// symlink: a pre-planted link must not redirect the token or the
// executable wrapper into another file.
import { randomBytes } from "node:crypto"
import { lstat, mkdir, open, readFile, rm } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { dirname, join, posix, resolve, win32 } from "node:path"
import { fileURLToPath } from "node:url"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_HOST,
  existingBrowserPaths, maxrouterHome, nativeHostManifest,
  readExistingBrowserToken
} from "./existing-browser.mjs"
import { absoluteEnvPath } from "./local-text.mjs"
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
// Write through an O_NOFOLLOW handle, tightening the mode on the
// opened inode before any body bytes land: a symlink swapped in
// after the pre-check is refused by the open itself, and a
// pre-existing loose file never holds the new token/wrapper at its
// old permissions. The open must NOT carry O_TRUNC: truncation
// happens at open, before the hardlink check below, so a target
// hardlinked to another file would destroy that file's contents
// even though the write is then refused. Truncate explicitly only
// after the opened inode is proven single-linked and regular.
async function writePrivate(path, body, mode) {
  let handle
  try {
    handle = await open(path,
      fsConstants.O_WRONLY | fsConstants.O_CREAT
        | (fsConstants.O_NOFOLLOW || 0), mode)
  } catch {
    throw unsafeSetup("a setup target is a symlink or not a regular file; remove it locally and run setup again. Nothing was written through it")
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink > 1)
      throw unsafeSetup("a setup target is a symlink or not a regular file; remove it locally and run setup again. Nothing was written through it")
    if (process.platform !== "win32") await handle.chmod(mode)
    await handle.truncate(0)
    await handle.writeFile(body)
  } finally { await handle.close().catch(() => {}) }
}
// The config directory holds the token, wrapper and manifest: it is
// created owner-only, a pre-existing symlinked/foreign directory is
// refused (writes must not land wherever a planted link points),
// and a loose existing directory is tightened to 0700. The browser's
// NativeMessagingHosts directory is only checked, never tightened:
// it belongs to Chrome/Edge's own config tree.
async function verifiedDirectory(path, { tighten = false } = {}) {
  // M17: a symlinked ancestor redirects every write below it; check
  // each existing component from the filesystem root down (missing
  // components are created by mkdir and rechecked by the lstat).
  const parts = resolve(path).split(/[\\/]/).filter(Boolean)
  let cursor = resolve(path).startsWith("/") ? "/" : ""
  for (const part of parts) {
    cursor = cursor === "/" ? `/${part}` : cursor ? join(cursor, part) : part
    const info = await lstat(cursor).catch(() => null)
    if (info?.isSymbolicLink() && cursor !== "/" )
      throw unsafeSetup("a setup directory ancestor is a symlink; remove it locally and run setup again. Nothing was written through it")
  }
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path).catch(() => null)
  if (!stat?.isDirectory() || stat.isSymbolicLink()
    || (process.platform !== "win32"
      && typeof process.getuid === "function"
      && stat.uid !== process.getuid()))
    throw unsafeSetup("a setup directory is a symlink, not a directory, or owned by another user; remove it locally and run setup again. Nothing was written through it")
  if (tighten && process.platform !== "win32"
    && (stat.mode & 0o7777) !== 0o700) {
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
  const hostScript = join(packageRoot, "bin", "maxrouter-native-host.mjs")
  const wrapper = pathApi.join(paths.configDir,
    platform === "win32" ? "maxrouter-native-host.bat" : "maxrouter-native-host.sh")
  // nativeHostManifest validates the extension ID; the wrapper body
  // quotes both paths (see shellQuote / the batch refusal below).
  const manifest = nativeHostManifest({ extensionId, hostPath: wrapper })
  const unquotable = platform === "win32"
    ? /["\r\n%^&|<>\u0000-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/
  if (unquotable.test(execPath) || unquotable.test(hostScript)
    || /[\u0000-\u001f\u007f]/.test(wrapper))
    throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID: the Node or package path cannot be quoted safely in the native-host wrapper")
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
  for (const target of [paths.tokenFile, wrapper, manifestPath,
    ...(installedManifest ? [installedManifest] : []),
    ...(registryFile ? [registryFile] : [])])
    if (await unsafeTarget(target))
      throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID: a setup target is a symlink or not a regular file; remove it locally and run setup again. Nothing was written through it")

  // M15: snapshot every target before the first write; any failure
  // rolls back to the exact prior state so a partial setup never
  // breaks a working bridge.
  const targets = [paths.tokenFile, wrapper, manifestPath,
    ...(installedManifest ? [installedManifest] : []),
    ...(registryFile ? [registryFile] : [])]
  const backup = new Map()
  for (const target of targets)
    backup.set(target, await readFile(target).catch(() => null))
  try {
  await verifiedDirectory(paths.configDir, { tighten: true })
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
  }
  const wrapperBody = platform === "win32"
    ? `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"${execPath}" "${hostScript}" %*\r\n`
    : `#!/bin/sh\nexec ${shellQuote(execPath)} ${shellQuote(hostScript)} "$@"\n`
  await writePrivate(wrapper, wrapperBody, 0o700)
  const manifestBody = `${JSON.stringify(manifest, null, 2)}\n`
  await writePrivate(manifestPath, manifestBody, 0o600)
  if (platform === "win32") {
    const key = browser === "edge"
      ? "HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts"
      : "HKEY_CURRENT_USER\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts"
    await writePrivate(registryFile,
      `Windows Registry Editor Version 5.00\r\n\r\n[${key}\\${EXISTING_BROWSER_HOST}]\r\n@="${manifestPath.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"\r\n`,
      0o600)
  } else {
    await verifiedDirectory(installedDir)
    await writePrivate(installedManifest, manifestBody, 0o600)
  }
  // Full-path ping command: the tarball/clone route does not put
  // `maxrouter` on PATH, so the bare command in the old nextStep
  // failed for exactly the owners following the documented route.
  // PowerShell needs the call operator before a quoted path.
  } catch (error) {
    for (const [target, body] of backup) {
      if (body === null) await rm(target, { force: true }).catch(() => {})
      else await writePrivate(target, body, 0o600).catch(() => {})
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
