import { lstat, realpath, rm } from "node:fs/promises"
import { execFile } from "node:child_process"
import { hostname } from "node:os"
import { posix, win32 } from "node:path"
import {
  absoluteEnvPath, isFullyQualifiedWindowsPath, maxrouterHome
} from "./local-text.mjs"
import { EXISTING_BROWSER_HOST } from "./existing-browser.mjs"
import {
  canonicalWindowsPath, foldersBelowFilesystemRoot, ownedRootEvidence
} from "./owned-root.mjs"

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
//
// Confinement compares canonical forms, never raw strings (bug
// hunt cycle 9, Q1): `\\?\C:\Users\<user>`, `\\?\UNC\...`,
// trailing-dot/space segments and `\\localhost\C$\...` name the
// home folder without matching its string, and device/stream
// forms (`\\.\...`, `\\?\GLOBALROOT\...`, `name::$DATA`) are
// refused outright. A parent segment spelled ".. " is the parent
// segment (Windows strips the trailing space), never an erased
// segment, and an ambiguous all-dots/spaces segment ("...", ".. .")
// is refused rather than judged as a different folder (bug hunt
// cycle 68, H67-4). Aliases only the filesystem can resolve (8.3
// short names, subst/mapped drives, junction ancestors) are
// re-checked at delete preflight against realpath canonical
// forms. And confinement alone is not ownership (Q7): a pinned
// folder is deleted only with proof it is a MaxRouter-owned root
// (ownership marker, strong legacy contents evidence, or empty);
// a pin naming Documents is refused by name, nothing deleted.
const normalizeForCompare = (pathApi, platform, value) => {
  const canonical = platform === "win32"
    ? canonicalWindowsPath(value, { hostname: hostname() }) : value
  // An unfoldable form (device/stream, ambiguous dot/space segment)
  // compares equal to nothing and ancestor of nothing: falling back
  // to the raw string would let confinement judge a spelling whose
  // real folder is unprovable (H67-4). Reachable pins and the home
  // anchor are refused on null before this comparison; this keeps
  // the comparison itself fail-closed for every other input.
  if (canonical === null)
    return `\0unfoldable\0${String(value).toLowerCase()}`
  const folded = canonical
  const resolved = pathApi.resolve(folded)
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
  // Fold provable alias forms before confinement: an extended-
  // length, admin-share or trailing-dot spelling of the home
  // folder must be refused exactly like the plain spelling, and
  // the plan deletes the plain form it confined. Device/stream
  // forms cannot be folded and are refused, never guessed.
  let confined = value
  if (platform === "win32") {
    confined = canonicalWindowsPath(value, { hostname: hostname() })
    if (confined === null)
      refuse(value, "a device-namespace, alternate-data-stream or "
        + "ambiguous dot/space-segment path, not a plain drive or "
        + "UNC folder (innerStage=uninstall-pin-unfoldable; why: "
        + "the folder it names cannot be proven from the string, "
        + "so confinement must not judge a different folder; next "
        + "step: pin MaxRouter to a plain deeper folder without "
        + "device, stream or dot/space-only segments)")
  }
  const resolved = pathApi.resolve(
    absoluteEnvPath(confined, source, platform))
  const refuseResolved = (reason) => refuse(resolved, reason)
  const { root } = pathApi.parse(resolved)
  if (platform === "win32" && !/^[A-Za-z]:\\$/.test(root)
    && !root.startsWith("\\\\"))
    refuseResolved("not a fully qualified drive or UNC path")
  if (resolved === root) refuseResolved("the filesystem root")
  // Depth counts folders below the root only: the drive letter
  // and the UNC server/share are not folders (H49-4).
  const depth = foldersBelowFilesystemRoot(resolved, platform,
    { hostname: hostname() })
  if (depth === null)
    refuseResolved("not a plain fully qualified folder path")
  if (depth < 2)
    refuseResolved(`a shallow path only ${depth} folder(s) below `
      + "the filesystem root; at least two are required "
      + "(innerStage=uninstall-pin-shallow; next step: pin "
      + "MaxRouter to its own deeper folder)")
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
  let base = absoluteEnvPath(home, "HOME/USERPROFILE", platform)
  // An extended-length or admin-share spelling of home anchors the
  // same default folders; fold it so plan paths and confinement
  // comparisons use one plain form. A device-namespace home is
  // refused like a root home below.
  if (platform === "win32") {
    const folded = canonicalWindowsPath(base, { hostname: hostname() })
    if (folded === null)
      throw new Error("INVALID_BROWSER_ENV_PATH: HOME/USERPROFILE is "
        + "a device-namespace or ambiguous dot/space-segment path "
        + "(innerStage=uninstall-home-unfoldable); refusing to "
        + "delete from it. Nothing was deleted. Next step: run "
        + "uninstall from your own user session, where "
        + "HOME/USERPROFILE names your home folder in plain form.")
    base = folded
  }
  // Root-home refusal, mirroring uninstall-windows.ps1: a home of
  // "/" or "C:\\" is absolute (and on Windows fully qualified), so
  // the checks above pass, yet every default folder then anchors
  // at the filesystem/drive root and the recursive deletes run
  // from there. A UNC share root ("\\\\server\\share") is refused
  // the same way. The value itself is not shown.
  const resolvedBase = pathApi.resolve(base)
  if (resolvedBase === pathApi.parse(resolvedBase).root)
    throw new Error("INVALID_BROWSER_ENV_PATH: HOME/USERPROFILE is "
      + "the filesystem root; refusing to delete from it. Nothing "
      + "was deleted. Run uninstall from your own user session, "
      + "where HOME/USERPROFILE names your home folder.")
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
    root, base, defaultDirs, removeDirs, pinnedDirs, manifestFiles,
    registryKeys,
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
  // Canonical confinement + ownership, still before any delete.
  // String confinement in the plan cannot see aliases only the
  // filesystem resolves (8.3 short names, subst/mapped drives,
  // junction/symlink ancestors), so every present folder is
  // re-checked in realpath form against the realpath home and
  // default folders: an alias of the home folder, its parent, the
  // filesystem root or a parent of a default folder is refused
  // exactly like the plain spelling. A pinned folder additionally
  // needs ownership proof (marker, strong legacy contents
  // evidence, or empty); the fixed default folders are MaxRouter's
  // namespace by path only at their expected canonical location
  // below the canonical home — a default folder reached through a
  // symlinked/junction ancestor below home needs the same proof
  // (H60-4). A pin naming a default folder is judged as
  // that default folder.
  const pathApi = platform === "win32" ? win32 : posix
  const canonicalKey = (value) => normalizeForCompare(
    pathApi, platform, value)
  const isAncestorKey = (key, otherKey) =>
    otherKey.startsWith(`${key}/`) || otherKey.startsWith(`${key}\\`)
  const realOrNull = async (path) => {
    try { return await realpath(path) } catch { return null }
  }
  const canonicalHome = await realOrNull(plan.base) ?? plan.base
  const homeKey = canonicalKey(canonicalHome)
  const protectedKeys = []
  for (const dir of [...plan.defaultDirs, ...plan.manifestFiles]) {
    const real = await realOrNull(dir)
    protectedKeys.push(canonicalKey(real
      ?? pathApi.join(canonicalHome,
        pathApi.relative(plan.base, dir))))
  }
  const defaultKeys = new Set(plan.defaultDirs.map(
    (dir) => canonicalKey(dir)))
  // Where each default folder must resolve when only the home
  // folder itself is aliased: canonical home + the folder's path
  // below home. A default folder resolving anywhere else was
  // reached through a symlinked/junction ancestor below home
  // (for example ~/.local/share -> another folder), so its
  // contents are not MaxRouter's namespace by path alone.
  const defaultExpected = new Map(plan.defaultDirs.map((dir) => [
    canonicalKey(dir),
    { key: canonicalKey(pathApi.join(canonicalHome,
        pathApi.relative(plan.base, dir))),
      path: pathApi.join(canonicalHome,
        pathApi.relative(plan.base, dir)) }
  ]))
  for (const target of present) {
    if (target.kind !== "directory") {
      // H81-2: the manifest copies were the one target class this
      // canonical preflight skipped, so a symlinked ancestor below
      // home (NativeMessagingHosts itself, google-chrome, or the
      // macOS Library chain) redirected the delete into a foreign
      // folder and removed a foreign file carrying the manifest
      // name. A manifest copy is MaxRouter's by path only at its
      // expected canonical location below the canonical home
      // (setup likewise refuses to install through a symlinked
      // ancestor); a redirected copy has no ownership proof that
      // could redeem it, so it refuses the whole uninstall before
      // anything is deleted. Only the home folder itself may be
      // aliased: canonicalHome already anchors that case. macOS
      // compares case-insensitively, like its default filesystem.
      const real = await realOrNull(target.path)
      const expected = pathApi.join(canonicalHome,
        pathApi.relative(plan.base, target.path))
      const manifestKey = (value) => platform === "darwin"
        ? canonicalKey(value).toLowerCase() : canonicalKey(value)
      if (real === null)
        problems.push(`${target.path} could not be canonicalized `
          + "through the filesystem (innerStage="
          + "uninstall-preflight-alias; why: a manifest copy is "
          + "only deleted at its expected location below your home "
          + "folder; next step: remove the named target manually "
          + "after checking its contents)")
      else if (manifestKey(real) !== manifestKey(expected))
        problems.push(`${target.path} resolves to ${real}, not `
          + `${expected}, so an ancestor below your home folder is `
          + "a symlink redirecting it (innerStage="
          + "uninstall-preflight-alias; why: deleting through the "
          + "redirect would remove a file in a foreign folder that "
          + "merely carries the manifest name; next step: check the "
          + "resolved file really is MaxRouter's manifest copy, "
          + "remove the redirect, or delete that one file manually "
          + "after checking its contents)")
      continue
    }
    const real = await realOrNull(target.path)
    if (real === null) {
      problems.push(`${target.path} could not be canonicalized `
        + "through the filesystem")
      continue
    }
    const key = canonicalKey(real)
    // Recount depth below the filesystem root in canonical form
    // (H49-4): splitting the whole path counted the drive letter
    // ("C:" + "evil") and the UNC server/share as folders, so an
    // alias resolving to C:\evil or \\server\share\evil
    // passed the shallow check the plan-time pin confinement
    // would have refused. The drive root and the UNC share root
    // are not folders; device/stream forms prove no depth.
    const depth = foldersBelowFilesystemRoot(real, platform,
      { hostname: hostname() })
    if (depth === null)
      problems.push(`${target.path} resolves to ${real}, which is `
        + "not a plain fully qualified folder path (path alias; "
        + "innerStage=uninstall-preflight-alias; next step: fix "
        + "the pin to name the real MaxRouter folder or delete "
        + "this folder manually after checking its contents)")
    else if (depth < 2)
      problems.push(`${target.path} resolves to ${real}, `
        + (depth === 0 ? "the filesystem root"
          : "a shallow path only 1 folder below the filesystem "
            + "root; at least two are required")
        + " (path alias; "
        + "innerStage=uninstall-preflight-shallow-alias; why: the "
        + "drive letter and UNC server/share do not count as "
        + "folders; next step: move the pinned MaxRouter folder "
        + "to its own deeper folder, or delete this folder "
        + "manually after checking its contents)")
    else if (key === homeKey)
      problems.push(`${target.path} resolves to ${real}, your home `
        + "folder itself (path alias; "
        + "innerStage=uninstall-preflight-alias; next step: fix "
        + "the pin to name the real MaxRouter folder)")
    else if (isAncestorKey(key, homeKey))
      problems.push(`${target.path} resolves to ${real}, a parent `
        + "folder of your home folder (path alias; "
        + "innerStage=uninstall-preflight-alias; next step: fix "
        + "the pin to name the real MaxRouter folder)")
    else if (protectedKeys.some((other) => isAncestorKey(key, other)))
      problems.push(`${target.path} resolves to ${real}, a parent `
        + "folder of a default MaxRouter folder (path alias; "
        + "innerStage=uninstall-preflight-alias; next step: fix "
        + "the pin to name the real MaxRouter folder)")
    // A default folder at its expected canonical location is
    // MaxRouter's namespace by path and needs no contents proof.
    // A default folder resolving elsewhere (symlinked/junction
    // ancestor below home, bug hunt cycle 60 H60-4) is judged
    // exactly like a pinned folder: ownership proof or refusal,
    // so a redirected ~/.local/share can never turn uninstall
    // into a recursive delete of a foreign folder that merely
    // carries a MaxRouter-shaped name.
    const expectedDefault = defaultExpected.get(
      canonicalKey(target.path))
    const aliasedDefault = Boolean(expectedDefault)
      && key !== expectedDefault.key
    if (defaultKeys.has(canonicalKey(target.path))
      && !aliasedDefault) continue
    const evidence = await ownedRootEvidence(target.path)
    if (!evidence.owned)
      problems.push(`${target.path} has no MaxRouter ownership `
        + "proof (no .maxrouter-owned.json marker and no strong "
        + "MaxRouter-shaped contents"
        + (evidence.innerStage
          ? `; innerStage=${evidence.innerStage}` : "")
        + (evidence.why ? `; why: ${evidence.why}` : "")
        + (evidence.unknownCount
          ? `; where: ${evidence.unknownCount} entr`
            + `${evidence.unknownCount === 1 ? "y is" : "ies are"} `
            + "not MaxRouter-shaped"
            + (evidence.unknown?.length
              ? ` (${evidence.unknown.join(", ")}`
                + `${evidence.unknownCount > evidence.unknown.length
                  ? ", ..." : ""})`
              : "")
          : "")
        + (aliasedDefault
          ? `; innerStage=uninstall-preflight-alias; where: this `
            + `default folder resolves to ${real}, not `
            + `${expectedDefault.path}, so an ancestor below your `
            + "home folder is a symlink/junction redirecting it; "
            + "why: a redirected default folder is only deleted "
            + "with ownership proof, exactly like a pinned folder; "
            + "next step: check the resolved folder really is "
            + "MaxRouter's, remove the redirect, or delete this "
            + "folder manually after checking its contents)"
          : "); a pinned folder is only deleted when it is a "
            + "MaxRouter-owned root, so next step: check the pin "
            + "names the real MaxRouter folder or delete this folder "
            + "manually after checking its contents"))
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
