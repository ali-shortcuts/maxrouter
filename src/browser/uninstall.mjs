import { lstat, rm } from "node:fs/promises"
import { execFile } from "node:child_process"
import { posix, win32 } from "node:path"
import {
  absoluteEnvPath, isFullyQualifiedWindowsPath, maxrouterHome
} from "./local-text.mjs"
import { EXISTING_BROWSER_HOST } from "./existing-browser.mjs"

// One-root uninstall (owner design 2026-12-23): everything MaxRouter
// owns on disk lives under ~/.local/share/maxrouter/ (browser/,
// bug-monitor/, config/ including the native-host manifest, wrapper
// and token). Exactly two things cannot live inside that folder:
//   1. Chrome/Edge's own extension registration (inside the browser
//      profile; only the user can remove the extension in
//      chrome://extensions / edge://extensions), and
//   2. the native-messaging registration the browser requires in its
//      own location: the Windows registry key
//      HKCU\SOFTWARE\<Google\Chrome|Microsoft\Edge>\NativeMessagingHosts\
//      com.maxrouter.browser, or on Linux/macOS the manifest copy in
//      the browser's NativeMessagingHosts folder.
// Uninstall removes the root folder, any legacy/previous folders,
// the manifest copies, and the registry keys; the extension and the
// Magpie/OpenCode plugin registration are named as manual steps.
//
// Env pins are part of the plan, not an afterthought: when
// MAXROUTER_BROWSER_DIR / MAXROUTER_CONFIG_DIR pin the profile or
// config root elsewhere, those pinned folders (and the bug-monitor
// sibling of a pinned ".../browser" root) are MaxRouter-owned too
// and must not survive an "uninstall complete". A pin is only ever
// deleted after safety confinement (below): a pin naming the
// filesystem root, the home folder itself, a parent of home or of a
// default MaxRouter folder, or a shallow path is refused by name and
// nothing is deleted, so a stray env value can never turn uninstall
// into a recursive delete of unrelated folders.
const normalizeForCompare = (pathApi, platform, value) => {
  const resolved = pathApi.resolve(value)
  const trimmed = resolved.length > pathApi.parse(resolved).root.length
    ? resolved.replace(/[\\/]+$/, "") : resolved
  return platform === "win32" ? trimmed.toLowerCase() : trimmed
}
function assertPinnedDirSafe(source, value, { pathApi, platform, base, protectedPaths }) {
  const refuse = (shown, reason) => {
    throw new Error(`UNINSTALL_UNSAFE_PIN: ${source} points at ${shown}, `
      + `which uninstall refuses to delete recursively (${reason}). `
      + "Move the pinned MaxRouter folder to its own deeper folder, or "
      + "delete that folder manually after checking its contents. "
      + "Nothing was deleted.")
  }
  // Check the value as given, BEFORE resolve(): on a real Windows
  // host resolve() silently roots a driveless value ("\mr\browser",
  // "/tmp", "/") on the current drive, so the resolved form looks
  // fully qualified and deep enough and the confinement below
  // accepted a pin whose folder depends on the launch drive. A
  // drive-relative value ("C:mr\browser") is cwd-dependent the
  // same way. Only fully qualified drive/UNC pins are confined.
  if (platform === "win32" && !isFullyQualifiedWindowsPath(value))
    refuse(value, "not a fully qualified drive or UNC path; "
      + "relative, drive-relative and driveless rooted paths resolve "
      + "against the current drive/directory")
  const resolved = pathApi.resolve(
    absoluteEnvPath(value, source, platform))
  const refuseResolved = (reason) => refuse(resolved, reason)
  const { root } = pathApi.parse(resolved)
  if (platform === "win32" && !/^[A-Za-z]:\\$/.test(root)
    && !root.startsWith("\\\\"))
    refuseResolved("not a fully qualified drive or UNC path")
  if (resolved === root) refuseResolved("the filesystem root")
  const segments = resolved.slice(root.length)
    .split(pathApi.sep).filter(Boolean)
  if (segments.length < 2)
    refuseResolved("a shallow path fewer than two folders below the filesystem root")
  const key = normalizeForCompare(pathApi, platform, resolved)
  const homeKey = normalizeForCompare(pathApi, platform, base)
  if (key === homeKey) refuseResolved("your home folder itself")
  const isAncestorOf = (other) => {
    const otherKey = normalizeForCompare(pathApi, platform, other)
    return otherKey.startsWith(key + pathApi.sep)
  }
  if (isAncestorOf(base)) refuseResolved("a parent folder of your home folder")
  if (protectedPaths.some((other) => isAncestorOf(other)))
    refuseResolved("a parent folder of a default MaxRouter folder")
  return resolved
}

export function uninstallPlan({
  env = process.env, platform = process.platform,
  home = maxrouterHome(env, platform)
} = {}) {
  // Separators and the home rule follow the platform parameter, not
  // the host OS (same rule as existingBrowserPaths): on win32
  // USERPROFILE wins over a stray Git Bash/MSYS HOME, on POSIX HOME
  // wins. maxrouterHome is the one canonical helper every root
  // (profiles, bug-monitor, config, setup, uninstall) shares.
  const pathApi = platform === "win32" ? win32 : posix
  const { join } = pathApi
  // On a real Windows host the home anchors recursive deletes, so
  // it must be fully qualified: a driveless USERPROFILE would root
  // the whole plan on the current drive. Simulated win32 on a
  // POSIX host keeps the fixture contract (POSIX-shaped fake home).
  if (platform === "win32" && platform === process.platform
    && !isFullyQualifiedWindowsPath(home))
    throw new Error("INVALID_BROWSER_ENV_PATH: HOME/USERPROFILE must be "
      + "a fully qualified drive or UNC path on Windows; relative, "
      + "drive-relative and driveless rooted paths are refused and "
      + "the value is not shown. Nothing was deleted.")
  const base = absoluteEnvPath(home, "HOME/USERPROFILE", platform)
  const root = join(base, ".local", "share", "maxrouter")
  const defaultDirs = [
    root,
    join(base, ".local", "share", "opencode-multiverse-auth"),
    join(base, ".config", "maxrouter"),
    join(base, ".config", "opencode-multiverse-auth")
  ]
  const manifestFiles = platform === "win32" ? []
    : platform === "darwin" ? [
      join(base, "Library", "Application Support", "Google", "Chrome",
        "NativeMessagingHosts", `${EXISTING_BROWSER_HOST}.json`),
      join(base, "Library", "Application Support", "Microsoft Edge",
        "NativeMessagingHosts", `${EXISTING_BROWSER_HOST}.json`)]
    : [
      join(base, ".config", "google-chrome", "NativeMessagingHosts",
        `${EXISTING_BROWSER_HOST}.json`),
      join(base, ".config", "microsoft-edge", "NativeMessagingHosts",
        `${EXISTING_BROWSER_HOST}.json`)]
  const registryKeys = platform === "win32" ? [
    `HKCU\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts\\${EXISTING_BROWSER_HOST}`,
    `HKCU\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts\\${EXISTING_BROWSER_HOST}`
  ] : []
  // Env-pinned roots, safety-confined before they enter the plan.
  // The bug-monitor sibling of a pinned ".../browser" root is
  // MaxRouter-owned bug output (see bugMonitorDirectory in
  // profiles.mjs) and is planned with the pin that creates it; a pin
  // not named "browser" keeps diagnostics inside itself.
  const confinement = { pathApi, platform, base,
    protectedPaths: [...defaultDirs, ...manifestFiles] }
  const pinnedDirs = []
  if (env.MAXROUTER_BROWSER_DIR) {
    const pinned = assertPinnedDirSafe("MAXROUTER_BROWSER_DIR",
      env.MAXROUTER_BROWSER_DIR, confinement)
    pinnedDirs.push(Object.freeze(
      { source: "MAXROUTER_BROWSER_DIR", path: pinned }))
    if (pathApi.basename(pinned) === "browser")
      pinnedDirs.push(Object.freeze({
        source: "MAXROUTER_BROWSER_DIR (bug-monitor sibling)",
        path: assertPinnedDirSafe(
          "MAXROUTER_BROWSER_DIR (bug-monitor sibling)",
          join(pathApi.dirname(pinned), "bug-monitor"), confinement)
      }))
  }
  if (env.MAXROUTER_CONFIG_DIR)
    pinnedDirs.push(Object.freeze({
      source: "MAXROUTER_CONFIG_DIR",
      path: assertPinnedDirSafe("MAXROUTER_CONFIG_DIR",
        env.MAXROUTER_CONFIG_DIR, confinement)
    }))
  const seen = new Set()
  const removeDirs = []
  for (const dir of [...pinnedDirs.map((entry) => entry.path),
    ...defaultDirs]) {
    const key = normalizeForCompare(pathApi, platform, dir)
    if (seen.has(key)) continue
    seen.add(key)
    removeDirs.push(dir)
  }
  return Object.freeze({
    root, removeDirs, pinnedDirs, manifestFiles, registryKeys,
    manualSteps: [
      "Remove the MaxRouter extension in chrome://extensions (edge://extensions on Edge): Chrome's own extension registration lives in the browser profile and cannot be deleted from disk by MaxRouter.",
      "Remove the MaxRouter plugin in Magpie/OpenCode (its registration lives in the host's own config), and delete the extracted package/clone folder if you kept one.",
      "Restart Chrome/Edge once so the native-messaging registration is dropped."
    ]
  })
}

// The exec seam returns the child exit code (number) or
// { code, stdout, stderr }; the default captures reg.exe output so a
// failure can be reported precisely instead of claimed as removed.
const defaultExec = (file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true }, (error, stdout, stderr) => {
    if (!error) return resolve({ code: 0, stdout, stderr })
    resolve({
      code: typeof error.code === "number" ? error.code : 1,
      stdout: stdout ?? "",
      stderr: stderr || error.message || ""
    })
  })
})
const normalizeExecResult = (result) => {
  if (result === null || result === undefined)
    return { code: 0, stdout: "", stderr: "" }
  if (typeof result === "number")
    return { code: result, stdout: "", stderr: "" }
  return {
    code: typeof result.code === "number" ? result.code
      : typeof result.exitCode === "number" ? result.exitCode : 1,
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? "")
  }
}
// reg.exe delete on a key that was never registered exits nonzero
// with this exact complaint; that one case is "already absent", not
// a failure and not a removal. Every other nonzero exit (access
// denied, reg.exe missing, ...) is a failure and is reported as one.
const REGISTRY_KEY_ABSENT =
  /unable to find the specified registry|specified registry key or value/i
const firstLine = (text) => String(text ?? "")
  .replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200)

export async function runUninstall({
  confirm = false, env, home, platform = process.platform,
  remove = (path) => rm(path, { recursive: true, force: true }),
  exec = defaultExec
} = {}) {
  const plan = uninstallPlan({ env, home, platform })
  if (!confirm)
    return { dryRun: true, removed: [], alreadyAbsent: [], registry: [], plan }
  // Preflight EVERY target before deleting anything: a symlinked or
  // wrong-type folder late in the list must not leave a half-deleted
  // install behind an error. All problems are named in one refusal.
  const targets = [
    ...plan.removeDirs.map((path) => ({ path, kind: "directory" })),
    ...plan.manifestFiles.map((path) => ({ path, kind: "file" }))
  ]
  const present = []
  const alreadyAbsent = []
  const problems = []
  for (const target of targets) {
    let stat
    try { stat = await lstat(target.path) }
    catch (error) {
      if (error?.code === "ENOENT") { alreadyAbsent.push(target.path); continue }
      problems.push(`${target.path} could not be inspected `
        + `(${error?.code || firstLine(error?.message) || "unknown error"})`)
      continue
    }
    if (stat.isSymbolicLink()
      || (target.kind === "directory" ? !stat.isDirectory() : !stat.isFile()))
      problems.push(`${target.path} is a symlink or not a ${target.kind}`)
    else present.push(target)
  }
  if (problems.length)
    throw new Error(`UNINSTALL_UNSAFE: ${problems.join("; ")}. `
      + "Remove the named target(s) manually, then run uninstall again. "
      + "Nothing was deleted.")
  const removed = []
  const registry = []
  // Registry first: if reg.exe refuses, no folder has been deleted
  // yet and the whole uninstall can simply be re-run after fixing
  // the cause. A key is only reported removed when reg.exe actually
  // exited 0; an absent key is reported already-absent.
  for (const key of plan.registryKeys) {
    let result
    try { result = normalizeExecResult(
      await exec("reg.exe", ["delete", key, "/f"])) }
    catch (error) {
      result = { code: 1, stdout: "",
        stderr: firstLine(error?.message) || "reg.exe could not be run" }
    }
    if (result.code === 0) {
      registry.push({ key, status: "removed" })
      removed.push(key)
      continue
    }
    if (REGISTRY_KEY_ABSENT.test(`${result.stdout}\n${result.stderr}`)) {
      registry.push({ key, status: "already-absent" })
      alreadyAbsent.push(key)
      continue
    }
    const failure = new Error(`UNINSTALL_REGISTRY_FAILED: reg.exe delete `
      + `${key} exited ${result.code}`
      + (firstLine(result.stderr) ? ` (${firstLine(result.stderr)})` : "")
      + ". The registry key was NOT removed and no folders were deleted yet"
      + (removed.length
        ? `; already removed: ${removed.join(", ")}` : "")
      + ". Fix the cause (for example run from your own Windows user "
      + "session), then run uninstall again.")
    failure.removed = [...removed]
    failure.registry = [...registry]
    throw failure
  }
  // Deepest first, so a pinned folder nested inside another planned
  // folder is deleted before its parent instead of vanishing with it
  // uncounted. A delete failure names what is already gone.
  const depth = (path) => path.split(/[\\/]/).filter(Boolean).length
  const ordered = [...present].sort((a, b) => depth(b.path) - depth(a.path))
  for (const target of ordered) {
    try { await remove(target.path) }
    catch (error) {
      const failure = new Error(`UNINSTALL_DELETE_FAILED: could not delete `
        + `${target.path} (${error?.code
          || firstLine(error?.message) || "unknown error"}). `
        + (removed.length
          ? `Already removed: ${removed.join(", ")}. ` : "")
        + "Close Chrome/Edge and Magpie, then run uninstall again; "
        + "what remains is exactly what the dry run lists.")
      failure.removed = [...removed]
      failure.registry = [...registry]
      throw failure
    }
    removed.push(target.path)
  }
  return { dryRun: false, removed, alreadyAbsent, registry, plan }
}
