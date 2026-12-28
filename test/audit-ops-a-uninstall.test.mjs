// Audit fix lane A (uninstall / profiles / Windows scripts):
// regression tests for the five audit-proven defects. The
// PowerShell script cannot execute in this Linux VM, so its safety
// properties are pinned by structure assertions and its execution
// is honestly NOT_RUN here; the JS uninstall is exercised for real
// (simulated win32 environments where the defect is Windows-only).
import { test, expect } from "bun:test"
import { canCreateSymlink } from "./symlink-probe.mjs"
import { execFile } from "node:child_process"
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { uninstallPlan, runUninstall } from "../src/browser/uninstall.mjs"
import {
  profileRoots, profileRoot, bugMonitorDirectory, activeBugDirectory,
  profileRootState
} from "../src/browser/profiles.mjs"
import { maxrouterHome } from "../src/browser/local-text.mjs"
import { maxrouterHome as existingBrowserHome }
  from "../src/browser/existing-browser.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
// On a Windows host a confirmed uninstall deletes registry keys
// first; answer reg.exe's exact absent-key verdict through the
// exec seam so tests never touch the runner's real registry.
const absentRegistry = async () => ({ code: 1, stderr:
  "ERROR: The system was unable to find the specified registry key or value." })
async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-ops-a-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("defect 1: env-pinned browser/config roots are planned, labelled and deleted", async () => {
  await withTemp(async (root) => {
    const home = join(root, "home")
    const pinnedBrowser = join(root, "pinned", "browser")
    const bugSibling = join(root, "pinned", "bug-monitor")
    const pinnedConfig = join(root, "elsewhere", "config")
    for (const dir of [join(home, ".local", "share", "maxrouter"),
      pinnedBrowser, bugSibling, pinnedConfig])
      await mkdir(dir, { recursive: true })
    // Pinned folders need ownership proof before recursive delete
    // (cycle 9 Q7): the marker setup stamps into a real root.
    await writeFile(join(pinnedBrowser, ".maxrouter-owned.json"),
      JSON.stringify({ owner: "maxrouter", version: 1, kind: "browser" }))
    const env = { MAXROUTER_BROWSER_DIR: pinnedBrowser,
      MAXROUTER_CONFIG_DIR: pinnedConfig }
    const plan = uninstallPlan({ env, home, platform: process.platform })
    expect(plan.pinnedDirs).toEqual([
      { source: "MAXROUTER_BROWSER_DIR", path: pinnedBrowser },
      { source: "MAXROUTER_BROWSER_DIR (bug-monitor sibling)", path: bugSibling },
      { source: "MAXROUTER_CONFIG_DIR", path: pinnedConfig }])
    for (const dir of [pinnedBrowser, bugSibling, pinnedConfig])
      expect(plan.removeDirs).toContain(dir)
    const dry = await runUninstall({ env, home, platform: process.platform })
    expect(dry.dryRun).toBe(true)
    expect(existsSync(pinnedBrowser)).toBe(true)
    const done = await runUninstall(
      { confirm: true, env, home, platform: process.platform,
        exec: absentRegistry })
    for (const dir of [pinnedBrowser, bugSibling, pinnedConfig,
      join(home, ".local", "share", "maxrouter")]) {
      expect(existsSync(dir)).toBe(false)
      expect(done.removed).toContain(dir)
    }
  })
})

test("defect 1: CLI dry run labels env-pinned folders with their variable", async () => {
  await withTemp(async (root) => {
    const pinned = join(root, "pinned", "browser")
    const output = await new Promise((resolve, reject) => {
      execFile(process.execPath,
        [join(repoRoot, "bin", "maxrouter.mjs"), "uninstall"],
        { env: { ...process.env, HOME: join(root, "home"),
          USERPROFILE: join(root, "home"),
          MAXROUTER_BROWSER_DIR: pinned,
          MAXROUTER_CONFIG_DIR: join(root, "cfg", "config") } },
        (error, stdout, stderr) =>
          error ? reject(new Error(stderr || error.message)) : resolve(stdout))
    })
    expect(output).toContain(`${pinned} (pinned by MAXROUTER_BROWSER_DIR)`)
    expect(output).toContain("bug-monitor (pinned by MAXROUTER_BROWSER_DIR")
    expect(output).toContain("(pinned by MAXROUTER_CONFIG_DIR)")
    expect(output).toContain("dry run (nothing deleted)")
  })
}, 30_000)

test("defect 1: unsafe env pins are refused by name, nothing planned for deletion", async () => {
  await withTemp(async (root) => {
    const home = join(root, "home")
    const unsafe = [
      "/", // filesystem root
      home, // home itself
      root, // parent of home
      "/tmp", // shallow: one folder below the root
      join(home, ".local", "share"), // parent of the default root
      join(home, ".config"), // parent of a default config folder
      "relative/browser" // not absolute
    ]
    for (const pin of unsafe) {
      expect(() => uninstallPlan({
        env: { MAXROUTER_BROWSER_DIR: pin }, home,
        platform: process.platform }))
        .toThrow(/UNINSTALL_UNSAFE_PIN|INVALID_BROWSER_ENV_PATH/)
      expect(() => uninstallPlan({
        env: { MAXROUTER_CONFIG_DIR: pin }, home,
        platform: process.platform }))
        .toThrow(/UNINSTALL_UNSAFE_PIN|INVALID_BROWSER_ENV_PATH/)
    }
    // Simulated win32 confinement.
    const winHome = "C:\\Users\\Ali"
    for (const pin of ["C:\\", "C:\\Users", "C:\\Users\\Ali", "D:\\mr",
      "\\mr\\browser", "C:mr\\browser"])
      expect(() => uninstallPlan({
        env: { MAXROUTER_BROWSER_DIR: pin, USERPROFILE: winHome },
        platform: "win32" }))
        .toThrow(/UNINSTALL_UNSAFE_PIN|INVALID_BROWSER_ENV_PATH/)
    // Driveless rooted pins must refuse by the pin code itself, on
    // every host: on a real Windows host resolve() roots them on
    // the current drive ("\mr\browser" -> "D:\mr\browser"), which
    // used to pass confinement as a deep fully qualified folder.
    for (const pin of ["\\mr\\browser", "/mr/browser", "/", "/tmp",
      "C:mr\\browser", "\\\\srv\\share"])
      expect(() => uninstallPlan({
        env: { MAXROUTER_BROWSER_DIR: pin, USERPROFILE: winHome },
        platform: "win32" }))
        .toThrow(/UNINSTALL_UNSAFE_PIN/)
    // A deep, own pinned folder is accepted on simulated win32.
    const win = uninstallPlan({
      env: { MAXROUTER_BROWSER_DIR: "D:\\maxrouter\\browser",
        MAXROUTER_CONFIG_DIR: "D:\\maxrouter\\config",
        USERPROFILE: winHome },
      platform: "win32" })
    expect(win.removeDirs).toContain("D:\\maxrouter\\browser")
    expect(win.removeDirs).toContain("D:\\maxrouter\\bug-monitor")
    expect(win.removeDirs).toContain("D:\\maxrouter\\config")
    // A pin naming a default folder dedupes instead of double-listing.
    const dup = uninstallPlan({
      env: { MAXROUTER_CONFIG_DIR:
        join(home, ".local", "share", "maxrouter", "config") },
      home, platform: process.platform })
    expect(dup.removeDirs.filter((dir) =>
      dir.endsWith(join("maxrouter", "config")))).toHaveLength(1)
  })
})

test("defect 2: one canonical home - USERPROFILE wins on win32 everywhere", () => {
  const env = { HOME: "/gitbash/home", USERPROFILE: "C:\\Users\\Ali" }
  // The helper existing-browser always exported is the same function.
  expect(existingBrowserHome).toBe(maxrouterHome)
  expect(maxrouterHome(env, "win32")).toBe("C:\\Users\\Ali")
  expect(maxrouterHome(env, "linux")).toBe("/gitbash/home")
  // Uninstall plan (simulated win32): USERPROFILE, not the stray HOME.
  const plan = uninstallPlan({ env, platform: "win32" })
  expect(plan.root).toBe("C:\\Users\\Ali\\.local\\share\\maxrouter")
  // Profile and bug roots (simulated win32): same home, same tree.
  const roots = profileRoots(env, undefined, "win32")
  expect(roots.current)
    .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter\\browser")
  expect(roots.legacy).toBe(
    "C:\\Users\\Ali\\.local\\share\\opencode-multiverse-auth\\browser")
  expect(profileRoot(env, undefined, "win32")).toBe(roots.current)
  expect(bugMonitorDirectory(env, undefined, "win32"))
    .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter\\bug-monitor")
  expect(activeBugDirectory(env, undefined, "win32"))
    .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter\\bug-monitor")
  expect(profileRootState(env, undefined, "win32").bugMonitorDir)
    .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter\\bug-monitor")
  // POSIX keeps HOME.
  expect(profileRoots(env, undefined, "linux").current)
    .toBe("/gitbash/home/.local/share/maxrouter/browser")
  expect(uninstallPlan({ env, platform: "linux" }).root)
    .toBe("/gitbash/home/.local/share/maxrouter")
  // Pinned roots resolve with the simulated platform's separators.
  const pinnedEnv = { ...env, MAXROUTER_BROWSER_DIR: "D:\\mr\\browser" }
  expect(profileRoots(pinnedEnv, undefined, "win32").pinned)
    .toBe("D:\\mr\\browser")
  expect(bugMonitorDirectory(pinnedEnv, undefined, "win32"))
    .toBe("D:\\mr\\bug-monitor")
})

test("defect 3: registry failure is reported precisely, never as removed", async () => {
  const home = "C:\\Users\\Ali"
  const removedPaths = []
  const remove = async (path) => { removedPaths.push(path) }
  // Access denied: precise failure, no folder deletion attempted.
  let failure
  try {
    await runUninstall({ confirm: true, env: { USERPROFILE: home },
      platform: "win32", remove,
      exec: async () => ({ code: 1, stderr: "ERROR: Access is denied." }) })
  } catch (error) { failure = error }
  expect(failure?.message).toContain("UNINSTALL_REGISTRY_FAILED")
  expect(failure?.message).toContain("Access is denied")
  expect(failure?.message).toContain("NOT removed")
  expect(failure?.message).toContain("no folders were deleted yet")
  expect(failure?.removed).toEqual([])
  expect(removedPaths).toEqual([])
  // A bare nonzero exit with no explanation is also a failure.
  await expect(runUninstall({ confirm: true, env: { USERPROFILE: home },
    platform: "win32", remove, exec: async () => 1 }))
    .rejects.toThrow(/UNINSTALL_REGISTRY_FAILED/)
  // reg.exe itself failing to run is a failure, not a removal.
  await expect(runUninstall({ confirm: true, env: { USERPROFILE: home },
    platform: "win32", remove,
    exec: async () => { throw new Error("spawn reg.exe ENOENT") } }))
    .rejects.toThrow(/UNINSTALL_REGISTRY_FAILED.*ENOENT/)
  // Second key fails after the first was removed: both facts named.
  let calls = 0
  failure = undefined
  try {
    await runUninstall({ confirm: true, env: { USERPROFILE: home },
      platform: "win32", remove,
      exec: async () => ++calls === 1
        ? { code: 0 }
        : { code: 1, stderr: "ERROR: Access is denied." } })
  } catch (error) { failure = error }
  expect(failure?.message).toContain("already removed:")
  expect(failure?.removed).toHaveLength(1)
  expect(failure?.removed[0]).toContain("Google\\Chrome")
  expect(removedPaths).toEqual([])
})

test("defect 3: absent registry key is already-absent, present key removed", async () => {
  const done = await runUninstall({
    confirm: true, env: { USERPROFILE: "C:\\Users\\Ali" },
    platform: "win32", remove: async () => {},
    exec: async (file, args) => args[1].includes("Google")
      ? { code: 0, stdout: "The operation completed successfully." }
      : { code: 1, stderr:
          "ERROR: The system was unable to find the specified registry key or value." }
  })
  expect(done.registry).toEqual([
    { key: done.plan.registryKeys[0], status: "removed" },
    { key: done.plan.registryKeys[1], status: "already-absent" }])
  expect(done.removed).toContain(done.plan.registryKeys[0])
  expect(done.removed).not.toContain(done.plan.registryKeys[1])
  expect(done.alreadyAbsent).toContain(done.plan.registryKeys[1])
})

test("defect 5: preflight validates every target before deleting anything", async () => {
  if (!canCreateSymlink) return
  await withTemp(async (root) => {
    const home = join(root, "home")
    const maxrouterRoot = join(home, ".local", "share", "maxrouter")
    const victim = join(root, "victim")
    await mkdir(join(maxrouterRoot, "browser"), { recursive: true })
    await mkdir(victim, { recursive: true })
    await writeFile(join(victim, "keep.txt"), "keep me")
    // Two unsafe targets late in the list: a symlinked legacy folder
    // and (off Windows, where manifest copies exist) a symlinked
    // manifest file. The valid root comes first in the plan, so
    // the old code deleted it before throwing. The platform is the
    // HOST platform: the home is a real host temp path, and forcing
    // "linux" on a Windows host made absoluteEnvPath refuse the
    // drive-letter home as a relative POSIX path
    // (INVALID_BROWSER_ENV_PATH) before preflight ever ran.
    const platform = process.platform
    await mkdir(join(home, ".local", "share"), { recursive: true })
    await symlink(victim,
      join(home, ".local", "share", "opencode-multiverse-auth"), "junction")
    if (platform !== "win32") {
      const manifestDir = platform === "darwin"
        ? join(home, "Library", "Application Support", "Google",
            "Chrome", "NativeMessagingHosts")
        : join(home, ".config", "google-chrome", "NativeMessagingHosts")
      await mkdir(manifestDir, { recursive: true })
      await symlink(join(victim, "keep.txt"),
        join(manifestDir, "com.maxrouter.browser.json"))
    }
    let failure
    try {
      await runUninstall({ confirm: true, env: {}, home, platform })
    } catch (error) { failure = error }
    expect(failure?.message).toContain("UNINSTALL_UNSAFE")
    expect(failure?.message).toContain("opencode-multiverse-auth")
    if (platform !== "win32")
      expect(failure?.message).toContain("com.maxrouter.browser.json")
    expect(failure?.message).toContain("Nothing was deleted")
    // Nothing was deleted: root, victim and links all intact.
    expect(existsSync(join(maxrouterRoot, "browser"))).toBe(true)
    expect(await readFile(join(victim, "keep.txt"), "utf8")).toBe("keep me")
    expect(existsSync(
      join(home, ".local", "share", "opencode-multiverse-auth"))).toBe(true)
  })
})

test("defect 5: a delete failure names what is already removed", async () => {
  await withTemp(async (root) => {
    const home = join(root, "home")
    const maxrouterRoot = join(home, ".local", "share", "maxrouter")
    const legacy = join(home, ".local", "share", "opencode-multiverse-auth")
    await mkdir(maxrouterRoot, { recursive: true })
    await mkdir(legacy, { recursive: true })
    let failure
    try {
      await runUninstall({ confirm: true, env: {}, home,
        platform: process.platform, exec: absentRegistry,
        remove: async (path) => {
          if (path === legacy) {
            const error = new Error("locked"); error.code = "EBUSY"
            throw error
          }
          await rm(path, { recursive: true, force: true })
        } })
    } catch (error) { failure = error }
    expect(failure?.message).toContain("UNINSTALL_DELETE_FAILED")
    expect(failure?.message).toContain("EBUSY")
    expect(failure?.removed).toContain(maxrouterRoot)
    expect(existsSync(legacy)).toBe(true)
  })
})

test("defect 4: uninstall-windows.ps1 safety structure (execution NOT_RUN on Linux)", async () => {
  const ps1 = await readFile(
    join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
  // Fails loudly instead of always succeeding.
  expect(ps1).toContain('$ErrorActionPreference = "Stop"')
  expect(ps1).toContain("exit 1")
  expect(ps1).toContain("exit 0")
  expect(ps1).not.toContain("2>$null")
  // Empty USERPROFILE can never become a drive-rooted delete.
  expect(ps1).toContain("IsNullOrWhiteSpace($env:USERPROFILE)")
  expect(ps1).toContain("Test-FullyQualified $env:USERPROFILE")
  // Env pins enter the plan, safety-confined, labelled in dry run.
  expect(ps1).toContain("$env:MAXROUTER_BROWSER_DIR")
  expect(ps1).toContain("$env:MAXROUTER_CONFIG_DIR")
  expect(ps1).toContain("bug-monitor sibling")
  expect(ps1).toContain("Assert-PinnedDirSafe")
  expect(ps1).toContain("pinned by")
  expect(ps1).toContain("shallow path")
  expect(ps1).toContain("your home folder itself")
  // Reparse-point refusal, in preflight, before any deletion.
  expect(ps1).toContain("ReparsePoint")
  const preflightAt = ps1.indexOf("Preflight EVERY target")
  const registryAt = ps1.indexOf("Registry first")
  const deleteAt = ps1.indexOf("Remove-Item -LiteralPath $target.Path -Recurse")
  expect(preflightAt).toBeGreaterThan(-1)
  expect(registryAt).toBeGreaterThan(preflightAt)
  expect(deleteAt).toBeGreaterThan(registryAt)
  // Registry result is checked; absent is distinct from failure.
  expect(ps1).toContain("ExitCode")
  expect(ps1).toContain("unable to find the specified registry")
  expect(ps1).toContain("already absent")
  expect(ps1).toContain("was NOT removed")
  expect(ps1).not.toContain(
    "Removed registry key $key (missing key is already uninstalled)")
  // "Complete" is printed only on the success path, after deletes.
  expect(ps1.indexOf("MaxRouter uninstall complete."))
    .toBeGreaterThan(deleteAt)
  // Windows PowerShell 5.1 syntax only: no ternary / null-coalescing
  // / pipeline-chain operators. The $? automatic variable (last
  // command succeeded) is valid 5.1 and must not read as a ternary
  // "?": blank standalone $? / ${?} tokens before the ternary scan.
  // The lookarounds keep the ban intact where a real ternary "?"
  // touches an automatic variable: "$? ? a : b" still leaves the
  // operator "?" to match, "$?? a : b" is not blanked (and trips
  // the "??" ban below), and "$$? a : b" is not blanked either.
  const ternaryScan = (source) => source
    .replace(/(?<!\$)\$\?(?!\?)/g, "$__lastCommandSucceeded")
    .replace(/\$\{\?\}/g, "$__lastCommandSucceeded")
  expect(ternaryScan('if (-not $?) { return $false }'))
    .not.toMatch(/\?\s*[^:]+:/)
  expect(ternaryScan("$x = $cond ? $a : $b")).toMatch(/\?\s*[^:]+:/)
  expect(ternaryScan("$x = $? ? $a : $b")).toMatch(/\?\s*[^:]+:/)
  expect(ternaryScan("$x = $$? $a : $b")).toMatch(/\?\s*[^:]+:/)
  expect(ps1).not.toContain("??")
  expect(ps1).not.toContain("&&")
  expect(ternaryScan(ps1)).not.toMatch(/\?\s*[^:]+:/)
})
