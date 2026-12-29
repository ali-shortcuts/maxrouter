import { test, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, chmod, symlink, rm } from "node:fs/promises"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runDoctor, securityWarnings } from "../../src/doctor.mjs"
import { readBrowserConfig, optionsForSite, executablePathIssues } from "../../src/browser/config.mjs"
import { readBoundedLocalText, localFileTrustIssues,
  windowsAclProbeFailure, windowsAclProbeSummary } from "../../src/browser/local-text.mjs"

// WAVE5-13 (reaudit H1): executablePath/selectors in the legacy config
// are code-adjacent and were honored with no owner/mode/symlink check,
// while doctor only inspected the current config file. These fixtures
// pin refusal at read time plus doctor warnings for BOTH files, with
// no config path or value ever echoed.
// POSIX mode-bit semantics only: Windows mode bits do not describe
// ACLs, so world/group-writable assertions cannot run there. Pure
// symlink-refusal tests use canCreateSymlink instead and run on
// Windows whenever link creation is permitted.
const posix = process.platform !== "win32"
const ENV_KEYS = ["HOME", "USERPROFILE", "MAXROUTER_CONFIG_DIR", "MAXROUTER_CONFIG_DIR",
  "MAXROUTER_BROWSER_DIR", "MAXROUTER_BROWSER_DIR"]

async function withHome(fn) {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-config-trust-"))
  const saved = {}
  for (const key of ENV_KEYS) { saved[key] = process.env[key]; delete process.env[key] }
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.MAXROUTER_BROWSER_DIR = join(home, "profiles")
  try { return await fn(home) } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}
const legacyDir = (home) => join(home, ".config", "opencode-multiverse-auth")
const currentDir = (home) => join(home, ".local", "share", "maxrouter", "config")
async function writeConfig(dir, sites, { dirMode = 0o700, fileMode = 0o600 } = {}) {
  await mkdir(dir, { recursive: true })
  const file = join(dir, "browser.json")
  await writeFile(file, JSON.stringify({ sites }))
  if (posix) { await chmod(dir, dirMode); await chmod(file, fileMode) }
  return file
}
const checkOf = (report, id) => report.checks.find((check) => check.id === id)

// A "trusted" fixture on Windows must be genuinely verified-clean:
// a runner temp directory can inherit Authenticated Users/Users
// write from its ancestors, which is real writable-by-others and
// must warn/refuse, not be whitewashed. Remove inheritance and
// grant only the current user, SYSTEM and Administrators (the
// trusted SIDs), so trusted means the ACL probe verifies clean.
// Fails loudly if icacls/whoami cannot do it.
function tightenWindowsAcl(path, isDir) {
  const who = spawnSync("whoami", ["/user", "/fo", "csv", "/nh"],
    { encoding: "utf8" })
  const sid = who.stdout?.match(/S-\d+(?:-\d+)+/)?.[0]
  if (who.status !== 0 || !sid)
    throw new Error(`whoami /user failed: ${who.stderr || who.stdout}`)
  const suffix = isDir ? ":(OI)(CI)F" : ":F"
  const grants = [sid, "S-1-5-18", "S-1-5-32-544"]
    .map((grantSid) => `*${grantSid}${suffix}`)
  const result = spawnSync("icacls",
    [path, "/inheritance:r", "/grant:r", ...grants],
    { encoding: "utf8" })
  if (result.status !== 0)
    throw new Error(`icacls tighten failed: ${result.stderr || result.stdout}`)
}

test.skipIf(!posix)("world-writable legacy config carrying executablePath+selectors is refused and doctor warns for legacy", async () => {
  await withHome(async (home) => {
    await writeConfig(legacyDir(home), {
      gemma: { executablePath: process.execPath, selectors: { composer: "#private-selector-value" } }
    }, { fileMode: 0o666 })
    let message = ""
    try { readBrowserConfig() } catch (error) { message = error.message }
    expect(message).toContain("BROWSER_CONFIG_UNTRUSTED")
    expect(message).not.toContain(home)
    expect(message).not.toContain(process.execPath)
    expect(() => optionsForSite("gemma")).toThrow("BROWSER_CONFIG_UNTRUSTED")

    const report = await runDoctor()
    expect(report.ok).toBe(false)
    expect(checkOf(report, "config").detail).toContain("BROWSER_CONFIG_UNTRUSTED")
    expect(checkOf(report, "config").detail).toContain("legacy")
    for (const id of ["legacy-config-permissions", "legacy-config-executable-path",
      "legacy-config-selectors", "gemma-executable-path", "gemma-selectors"]) {
      expect(checkOf(report, id)?.warning, id).toBe(true)
    }
    expect(checkOf(report, "legacy-config-permissions").detail).toContain("refused")
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain(home)
    expect(serialized).not.toContain(process.execPath)
    expect(serialized).not.toContain("private-selector-value")
  })
})

// Explicit timeout above the 30s ACL probe bound: on Windows this
// test spawns the real PowerShell probe, and Bun's 5s default would
// kill it before any verdict (audit 2026-12-24).
test("trusted legacy executablePath/selectors warn in doctor and merge per option under current config", { timeout: 45_000 }, async () => {
  await withHome(async (home) => {
    const exe = join(home, "private-browser-binary")
    await writeFile(exe, "#!/bin/sh\nexit 0\n")
    if (posix) await chmod(exe, 0o700)
    else { tightenWindowsAcl(home, true); tightenWindowsAcl(exe, false) }
    // Trusted means verified-clean on every platform; name the
    // exact issue codes if not (writable vs acl-unverified vs
    // owner) and the ACL probe failure kind, so a Windows failure
    // is diagnosable from the log alone.
    expect(executablePathIssues(exe),
      `trusted fixture issues: ${executablePathIssues(exe).join(",")}`
      + ` probe-failure: ${windowsAclProbeFailure()}`
      + ` probe-summary: ${JSON.stringify(windowsAclProbeSummary())}`)
      .toEqual([])
    await writeConfig(legacyDir(home), {
      gemma: { executablePath: exe, selectors: { composer: "#private-selector-value" } },
      duckai: { executablePath: exe }
    })
    // Current config wins per option: gemma's channel comes from the
    // current file while its legacy executablePath/selectors (options
    // the current file never sets) are still the honored ones, as is
    // duckai's legacy executablePath.
    await writeConfig(currentDir(home), { gemma: { channel: "chrome" } })
    expect(readBrowserConfig().sites.gemma.channel).toBe("chrome")
    const report = await runDoctor()
    for (const id of ["legacy-config-executable-path", "legacy-config-selectors",
      "duckai-executable-path"]) {
      expect(checkOf(report, id)?.warning, id).toBe(true)
    }
    expect(checkOf(report, "legacy-config-executable-path").detail).toContain("gemma")
    expect(checkOf(report, "legacy-config-executable-path").detail).toContain("duckai")
    expect(checkOf(report, "legacy-config-executable-path").detail).toContain("new config wins per option")
    // Per-option merge honors gemma's legacy values, so the per-site
    // code-adjacent warnings fire for them too.
    expect(checkOf(report, "gemma-executable-path")?.warning).toBe(true)
    expect(checkOf(report, "gemma-selectors")?.warning).toBe(true)
    expect(checkOf(report, "legacy-config-permissions")).toBeUndefined()
    expect(checkOf(report, "duckai-executable-permissions")).toBeUndefined()
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain(home)
    expect(serialized).not.toContain(exe)
    expect(serialized).not.toContain("private-selector-value")
  })
})

test.skipIf(!posix)("symlinked config file, symlinked legacy dir and writable config dir are refused", async () => {
  await withHome(async (home) => {
    const outside = join(home, "outside.json")
    await writeFile(outside, JSON.stringify({ sites: { gemma: { channel: "chrome" } } }))
    await chmod(outside, 0o600)
    await mkdir(currentDir(home), { recursive: true })
    await chmod(currentDir(home), 0o700)
    await symlink(outside, join(currentDir(home), "browser.json"))
    expect(() => readBrowserConfig()).toThrow("BROWSER_CONFIG_UNTRUSTED")
    const report = await runDoctor()
    expect(checkOf(report, "config-permissions")?.warning).toBe(true)
    expect(checkOf(report, "config-permissions").detail).toContain("symlink")
    expect(JSON.stringify(report)).not.toContain(home)
    await rm(join(currentDir(home), "browser.json"))

    // Legacy directory itself is a symlink: never followed for config.
    const realLegacy = join(home, "real-legacy")
    await writeConfig(realLegacy, { gemma: { channel: "chrome" } })
    await mkdir(join(home, ".config"), { recursive: true })
    await symlink(realLegacy, legacyDir(home))
    expect(() => readBrowserConfig()).toThrow("BROWSER_CONFIG_UNTRUSTED")
    await rm(legacyDir(home))

    // Group/world-writable directory can replace the file: refused.
    await writeConfig(currentDir(home), { gemma: { channel: "chrome" } }, { dirMode: 0o777 })
    expect(() => readBrowserConfig()).toThrow("BROWSER_CONFIG_UNTRUSTED")
  })
})

test("trust issue classification: owner/mode on POSIX, symlink-only where modes do not apply", () => {
  const file = { isFile: true, isDirectory: false, isSymbolicLink: false, uid: 1000, mode: 0o100600 }
  const dir = { isFile: false, isDirectory: true, isSymbolicLink: false, uid: 1000, mode: 0o40700 }
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file, dir })).toEqual([])
  // Root-owned read-only system locations are trusted; other users are not.
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file: { ...file, uid: 0 }, dir })).toEqual([])
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file: { ...file, uid: 1001 }, dir }))
    .toEqual(["file-owner"])
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file, dir: { ...dir, uid: 1001 } }))
    .toEqual(["dir-owner"])
  // Group-writable warns only (default umasks create it); world-writable refuses.
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file: { ...file, mode: 0o100660 }, dir }))
    .toEqual(["file-group-writable"])
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file: { ...file, mode: 0o100666 }, dir }))
    .toEqual(["file-group-writable", "file-world-writable"])
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file, dir: { ...dir, mode: 0o40777 } }))
    .toEqual(["dir-group-writable", "dir-world-writable"])
  expect(localFileTrustIssues({ platform: "linux", uid: 1000, file: { ...file, isSymbolicLink: true }, dir }))
    .toEqual(["file-symlink"])
  // Windows: POSIX uid/mode say nothing about ACLs (doctor warns about
  // that separately); symlink refusal still applies.
  expect(localFileTrustIssues({ platform: "win32", uid: null,
    file: { ...file, uid: 1001, mode: 0o100666 }, dir: { ...dir, uid: 1001, mode: 0o40777 } })).toEqual([])
  expect(localFileTrustIssues({ platform: "win32", uid: null,
    file: { ...file, isSymbolicLink: true }, dir })).toEqual(["file-symlink"])
  const warnings = securityWarnings({ platform: "win32",
    configSources: [{ kind: "legacy", issues: ["file-symlink"], executableSiteIds: ["gemma"], selectorSiteIds: [] }] })
  expect(warnings.map((warning) => warning.id)).toContain("legacy-config-permissions")
  expect(warnings.map((warning) => warning.id)).toContain("windows-acl")
})

test.skipIf(!posix)("bounded reader enforces trust only when the caller requires it, with a fixed code", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-local-trust-"))
  try {
    await chmod(root, 0o700)
    const file = join(root, "browser.json")
    await writeFile(file, "{}")
    await chmod(file, 0o666)
    const errors = { unreadable: "LOCAL_UNREADABLE", tooLarge: "LOCAL_TOO_LARGE", untrusted: "LOCAL_UNTRUSTED" }
    let message = ""
    try { readBoundedLocalText(file, 1024, errors) } catch (error) { message = error.message }
    expect(message).toBe("LOCAL_UNTRUSTED")
    expect(message).not.toContain(root)
    await chmod(file, 0o600)
    expect(readBoundedLocalText(file, 1024, errors)).toBe("{}")
    // Missing stays missing (null), never an untrusted refusal.
    expect(readBoundedLocalText(join(root, "absent.json"), 1024, errors)).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("relative executablePath is refused at use and named by doctor without echoing it", async () => {
  await withHome(async (home) => {
    await writeConfig(currentDir(home), { gemma: { existingBrowser: false, executablePath: "private-relative-browser" } })
    expect(() => optionsForSite("gemma")).toThrow("INVALID_BROWSER_EXECUTABLE")
    expect(() => optionsForSite("duckai", { executablePath: "private-relative-browser" }))
      .toThrow("INVALID_BROWSER_EXECUTABLE")
    const report = await runDoctor()
    const gemma = report.sites.find((site) => site.id === "gemma")
    expect(gemma.optionsValid).toBe(false)
    expect(checkOf(report, "gemma").detail).toContain("INVALID_BROWSER_EXECUTABLE")
    expect(checkOf(report, "gemma-executable-path")?.warning).toBe(true)
    expect(JSON.stringify(report)).not.toContain("private-relative-browser")
    expect(JSON.stringify(report)).not.toContain(home)
  })
})

test.skipIf(!posix)("world-writable executablePath target is refused and doctor warns", async () => {
  await withHome(async (home) => {
    const exe = join(home, "private-browser-binary")
    await writeFile(exe, "#!/bin/sh\nexit 0\n")
    await chmod(exe, 0o777)
    await writeConfig(currentDir(home), { gemma: { existingBrowser: false, executablePath: exe } })
    let message = ""
    try { optionsForSite("gemma") } catch (error) { message = error.message }
    expect(message).toContain("INVALID_BROWSER_EXECUTABLE")
    expect(message).not.toContain(exe)
    const report = await runDoctor()
    expect(checkOf(report, "gemma-executable-permissions")?.warning).toBe(true)
    expect(checkOf(report, "gemma").ok).toBe(false)
    expect(checkOf(report, "gemma").detail).toContain("INVALID_BROWSER_EXECUTABLE")
    expect(JSON.stringify(report)).not.toContain(exe)
    expect(JSON.stringify(report)).not.toContain(home)
    // A trusted absolute executable (root- or user-owned, not writable
    // by others) is still accepted.
    await chmod(exe, 0o700)
    expect(optionsForSite("gemma").executablePath).toBe(exe)
    expect(optionsForSite("duckai", { executablePath: exe }).executablePath).toBe(exe)
  })
})

test.skipIf(!posix)("group-writable config is honored with a doctor warning, not refused", async () => {
  await withHome(async (home) => {
    // Default umasks (0002/0007) create exactly this; refusing it
    // would break hand-written configs in the user's own group.
    await writeConfig(legacyDir(home), { gemma: { channel: "chrome" } },
      { dirMode: 0o770, fileMode: 0o660 })
    expect(readBrowserConfig().sites.gemma.channel).toBe("chrome")
    const report = await runDoctor()
    const warning = checkOf(report, "legacy-config-permissions")
    expect(warning?.warning).toBe(true)
    expect(warning.detail).toContain("group-writable")
    expect(warning.detail).toContain("still honored")
    expect(checkOf(report, "config").ok).toBe(true)
  })
})

test("windows ACL classification: writable-by-others and foreign owner, simulated on POSIX", async () => {
  const { classifyWindowsAcl, windowsAclIssues, isHardlinked,
    parseWindowsAclProbeOutput, absoluteEnvPath,
    isFullyQualifiedWindowsPath } =
    await import("../../src/browser/local-text.mjs")
  const { executablePathIssues } = await import("../../src/browser/config.mjs")
  const me = "S-1-5-21-1000-2000-3000-1001"
  const allow = (sid, rights, propagation = "None") =>
    ({ sid, type: "Allow", rights, propagation })
  const base = { ownerSid: me, currentUserSid: me }
  // A normal user-profile / Program Files shape: owner + SYSTEM +
  // Administrators write, BUILTIN\Users only read/execute.
  expect(classifyWindowsAcl({ ...base, rules: [
    allow(me, "FullControl"), allow("S-1-5-18", "FullControl"),
    allow("S-1-5-32-544", "FullControl"),
    allow("S-1-5-32-545", "ReadAndExecute, Synchronize"),
    allow("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
      "ReadAndExecute, Synchronize")
  ] })).toEqual([])
  // Everyone / Authenticated Users / BUILTIN\Users / another user
  // with any write-like right can swap or rewrite the binary.
  for (const sid of ["S-1-1-0", "S-1-5-11", "S-1-5-32-545",
    "S-1-5-21-1000-2000-3000-1002"]) {
    expect(classifyWindowsAcl({ ...base,
      rules: [allow(sid, "Write, Synchronize")] }), sid)
      .toEqual(["acl-writable-by-others"])
    expect(classifyWindowsAcl({ ...base,
      rules: [allow(sid, "Modify, Synchronize")] }), sid)
      .toEqual(["acl-writable-by-others"])
    expect(classifyWindowsAcl({ ...base,
      rules: [allow(sid, "DeleteSubdirectoriesAndFiles")] }), sid)
      .toEqual(["acl-writable-by-others"])
  }
  // Deny grants nothing; inherit-only ACEs do not apply to the
  // object itself (the CREATOR OWNER shape on Program Files).
  expect(classifyWindowsAcl({ ...base, rules: [
    { sid: "S-1-1-0", type: "Deny", rights: "FullControl", propagation: "None" },
    allow("S-1-3-0", "FullControl", "InheritOnly")
  ] })).toEqual([])
  // Foreign owner, and unverifiable shapes never claim trust.
  expect(classifyWindowsAcl({ ownerSid: "S-1-5-32-545",
    currentUserSid: me, rules: [] })).toEqual(["acl-owner"])
  expect(classifyWindowsAcl({ ownerSid: "BUILTIN\\Users",
    currentUserSid: me, rules: [] })).toEqual(["acl-unverified"])
  expect(classifyWindowsAcl({ ...base,
    rules: [allow("Everyone", "FullControl")] })).toEqual(["acl-unverified"])
  expect(classifyWindowsAcl({})).toEqual(["acl-unverified"])

  // Probe plumbing: entries classify, missing/error entries and a
  // failing probe are acl-unverified, never silently trusted.
  const probed = windowsAclIssues(["C:\\trusted\\browser.exe"], {
    platform: "win32",
    runImpl: (paths) => paths.map((path) => ({ path, me, owner: me,
      rules: [allow("S-1-1-0", "Write")] }))
  })
  expect(probed.get("C:\\trusted\\browser.exe"))
    .toEqual(["acl-writable-by-others"])
  // Diagnostic summary: counts/SID-shape booleans only, so one CI
  // log line separates probe-threw / error-entries / unmatched /
  // bad-shape branches without echoing paths or SIDs.
  expect(windowsAclProbeSummary()).toEqual({ wanted: 1, entries: 1,
    errorEntries: 0, matched: 1, partial: 0, meSidShape: true,
    ownerSidShape: true, rules: 1, ruleSidShapes: 1 })
  const failed = windowsAclIssues(["C:\\trusted\\browser.exe"], {
    platform: "win32", runImpl: () => { throw new Error("no powershell") }
  })
  expect(failed.get("C:\\trusted\\browser.exe")).toEqual(["acl-unverified"])
  const missing = windowsAclIssues(["C:\\trusted\\browser.exe"], {
    platform: "win32", runImpl: () => []
  })
  expect(missing.get("C:\\trusted\\browser.exe")).toEqual(["acl-unverified"])
  expect(windowsAclIssues(["/usr/bin/browser"], { platform: "linux" })
    .get("/usr/bin/browser")).toEqual([])

  // Probe stdout shapes from real PowerShell: BOM/host noise before
  // the JSON, a single entry object, and garbage that must fail the
  // probe instead of classifying anything.
  const entry = { path: "C:\\trusted\\browser.exe", me, owner: me, rules: [] }
  expect(parseWindowsAclProbeOutput(JSON.stringify([entry]))).toEqual([entry])
  expect(parseWindowsAclProbeOutput("\uFEFF" + JSON.stringify(entry)))
    .toEqual([entry])
  expect(parseWindowsAclProbeOutput("host noise\n" + JSON.stringify([entry])))
    .toEqual([entry])
  expect(() => parseWindowsAclProbeOutput("no json here")).toThrow()
  expect(() => parseWindowsAclProbeOutput("")).toThrow()
  // Numeric FileSystemRights masks (no exact named combination)
  // still classify by their write bits: 2032127 is FullControl's
  // mask, 131209 is ReadAndExecute's.
  expect(classifyWindowsAcl({ ...base,
    rules: [allow("S-1-1-0", "2032127")] }))
    .toEqual(["acl-writable-by-others"])
  expect(classifyWindowsAcl({ ...base,
    rules: [allow("S-1-1-0", "131209")] })).toEqual([])
  // Env-path absoluteness follows the platform parameter exactly:
  // a drive-letter path simulated as linux is refused (on POSIX it
  // would resolve against the cwd), a POSIX home simulated as
  // linux is accepted, and relative values refuse under both.
  expect(() => absoluteEnvPath("C:\\Users\\Ali", "HOME", "linux"))
    .toThrow("INVALID_BROWSER_ENV_PATH")
  expect(absoluteEnvPath("/home/ali", "HOME", "linux")).toBe("/home/ali")
  expect(absoluteEnvPath("C:\\Users\\Ali", "HOME", "win32"))
    .toBe("C:\\Users\\Ali")
  expect(() => absoluteEnvPath("relative/home", "HOME", "win32"))
    .toThrow("INVALID_BROWSER_ENV_PATH")
  // Windows rooted-but-driveless and drive-relative values resolve
  // against the current drive/directory on a real Windows host;
  // recursive-delete callers (uninstall) refuse them via this
  // helper, while fully qualified drive and UNC forms pass.
  for (const driveless of ["\\Users\\Ali", "/Users/Ali", "/",
    "C:Users\\Ali", "relative\\home", ""])
    expect(isFullyQualifiedWindowsPath(driveless)).toBe(false)
  for (const qualified of ["C:\\Users\\Ali", "C:/Users/Ali",
    "\\\\srv\\share\\Ali", "//srv/share/Ali",
    "\\\\?\\C:\\Users\\Ali"])
    expect(isFullyQualifiedWindowsPath(qualified)).toBe(true)

  // Hardlink detection is platform-independent.
  expect(isHardlinked({ nlink: 2 })).toBe(true)
  expect(isHardlinked({ nlink: 1 })).toBe(false)
  expect(isHardlinked({})).toBe(false)
  expect(isHardlinked(null)).toBe(false)

  // Simulated win32 executable trust: the resolved target parent's
  // ACL decides, a probe failure is acl-unverified (doctor warning,
  // never a silent pass), and doctor names it precisely.
  const root = await mkdtemp(join(tmpdir(), "maxrouter-win32-acl-"))
  try {
    const writable = join(root, "writable")
    await mkdir(writable)
    const exe = join(writable, "browser.exe")
    await writeFile(exe, "MZ")
    const seen = []
    const writableParent = executablePathIssues(exe, {
      platform: "win32",
      aclProbe: (paths) => {
        seen.push(...paths)
        return new Map(paths.map((path) => [path,
          path === writable ? ["acl-writable-by-others"] : []]))
      }
    })
    expect(seen).toContain(writable)
    expect(seen).toContain(exe)
    expect(writableParent).toContain("writable")
    const unverified = executablePathIssues(exe, {
      platform: "win32",
      aclProbe: () => { throw new Error("probe unavailable") }
    })
    expect(unverified).toEqual(["acl-unverified"])
    const foreignOwner = executablePathIssues(exe, {
      platform: "win32",
      aclProbe: (paths) => new Map(paths.map((path) =>
        [path, path === exe ? ["acl-owner"] : []]))
    })
    expect(foreignOwner).toContain("owner")
    const warnings = securityWarnings({ platform: "win32",
      executablePermissionSiteIds: ["gemma"] })
    const permissions = warnings.find((warning) =>
      warning.id === "gemma-executable-permissions")
    expect(permissions?.warning).toBe(true)
    expect(permissions.detail).toContain("acl-unverified")
    expect(permissions.detail).toContain("Windows ACL")
    const acl = warnings.find((warning) => warning.id === "windows-acl")
    expect(acl.detail).toContain("not set or verified")
    expect(acl.detail).toContain("executablePath")
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("windows ACL probe shapes: ACL serialization variants classify identically", async () => {
  const { classifyWindowsAcl, windowsAclIssues, parseIcaclsAcl,
    windowsAclProbeCandidates, windowsAclEncodedCommand,
    normalizeWindowsAclRule, WINDOWS_ACL_SCRIPT, runWindowsAclProbe } =
    await import("../../src/browser/local-text.mjs")
  const me = "S-1-5-21-1000-2000-3000-1001"
  const base = { ownerSid: me, currentUserSid: me }
  // Access as a single object, AccessControlType numeric 0/1,
  // IdentityReference as { Value }, rights as a bare number and
  // PropagationFlags numeric: every shape the probe or a fixture
  // can plausibly emit must classify like the canonical form.
  expect(classifyWindowsAcl({ ...base, rules:
    { sid: "S-1-1-0", type: "Allow", rights: "Write", propagation: "None" } }))
    .toEqual(["acl-writable-by-others"])
  expect(classifyWindowsAcl({ ...base, rules: [
    { IdentityReference: { Value: "S-1-1-0" }, AccessControlType: 0,
      FileSystemRights: 2032127, PropagationFlags: 0 }] }))
    .toEqual(["acl-writable-by-others"])
  expect(classifyWindowsAcl({ ...base, rules: [
    { IdentityReference: { Value: "S-1-1-0" }, AccessControlType: 1,
      FileSystemRights: "FullControl", PropagationFlags: 0 }] }))
    .toEqual([])
  // Numeric InheritOnly bit (2) does not apply to the object.
  expect(classifyWindowsAcl({ ...base, rules: [
    { sid: "S-1-3-0", type: 0, rights: "FullControl", propagation: 2 }] }))
    .toEqual([])
  // Clean owner-only ACL: no issue, so doctor stays silent.
  expect(classifyWindowsAcl({ ...base, rules: [
    { sid: me, type: "Allow", rights: "FullControl", propagation: "None" },
    { sid: "S-1-5-18", type: "Allow", rights: "FullControl", propagation: "None" }
  ] })).toEqual([])
  // Unknown owner never masks a proven Everyone-write grant, and
  // never claims trust either.
  expect(classifyWindowsAcl({ ownerSid: null, currentUserSid: me, rules: [
    { sid: "S-1-1-0", type: "Allow", rights: "Write", propagation: "None" }] }))
    .toEqual(["acl-unverified", "acl-writable-by-others"])
  expect(normalizeWindowsAclRule(null)).toBeNull()
  expect(normalizeWindowsAclRule({ sid: 42 })).toMatchObject({ sid: null })

  // icacls fallback parsing, in the shape real icacls prints:
  // simple rights OUTSIDE the parentheses, resolvable identities
  // by NAME (a *S-1-1-0 grant displays as Everyone). Well-known
  // names map to SIDs so the fallback can prove the broad grant;
  // read-only, deny and inherit-only lines are not write grants;
  // unknown names stay unverified, never trusted.
  const writable = parseIcaclsAcl([
    "C:\\Temp\\writable NT AUTHORITY\\SYSTEM:(OI)(CI)F",
    "                  BUILTIN\\Administrators:(OI)(CI)F",
    "                  Everyone:(OI)(CI)W",
    "                  NT AUTHORITY\\Authenticated Users:(OI)(CI)(W,DC)",
    "                  BUILTIN\\Users:(OI)(CI)RX",
    "Successfully processed 1 files; Failed processing 0 files"
  ].join("\r\n"), "C:\\Temp\\writable")
  expect(writable.partial).toBe(true)
  expect(writable.rules).toEqual([
    { sid: "S-1-5-18", type: "Allow", rights: "Write", propagation: "None" },
    { sid: "S-1-5-32-544", type: "Allow", rights: "Write", propagation: "None" },
    { sid: "S-1-1-0", type: "Allow", rights: "Write", propagation: "None" },
    { sid: "S-1-5-11", type: "Allow", rights: "Write", propagation: "None" }])
  // A probed path containing spaces is stripped verbatim from the
  // first line, so the identity is not polluted by path residue.
  const spaced = parseIcaclsAcl(
    "C:\\Temp Dir\\writable Everyone:(OI)(CI)W\r\n"
    + "                      BUILTIN\\Users:(OI)(CI)M",
    "C:\\Temp Dir\\writable")
  expect(spaced.rules.map((rule) => rule.sid))
    .toEqual(["S-1-1-0", "S-1-5-32-545"])
  const partial = windowsAclIssues(["C:\\Temp\\writable"], {
    platform: "win32", runImpl: () => [writable] })
  expect(partial.get("C:\\Temp\\writable"))
    .toEqual(["acl-unverified", "acl-writable-by-others"])
  const readOnly = parseIcaclsAcl(
    "C:\\Temp\\clean Everyone:(OI)(CI)RX\r\n"
    + "                  Everyone:(DENY)(W)\r\n"
    + "                  *S-1-3-0:(OI)(CI)(IO)F",
    "C:\\Temp\\clean")
  expect(readOnly.rules).toEqual([
    { sid: "S-1-1-0", type: "Deny", rights: "Write", propagation: "None" },
    { sid: "S-1-3-0", type: "Allow", rights: "Write", propagation: "InheritOnly" }])
  const partialClean = windowsAclIssues(["C:\\Temp\\clean"], {
    platform: "win32", runImpl: () => [readOnly] })
  expect(partialClean.get("C:\\Temp\\clean")).toEqual(["acl-unverified"])

  // Probe invocation hardening: absolute SystemRoot candidates
  // ONLY (cycle 48 H47-4: a bare powershell.exe/icacls.exe name is
  // resolved via PATH/current directory and can be hijacked by a
  // planted binary, so no trusted root means no candidates and a
  // fail-closed probe), and the script travels EncodedCommand so
  // spawn quoting cannot mangle it.
  expect(windowsAclProbeCandidates({ SystemRoot: "C:\\Windows" })).toEqual([
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    "C:\\Windows\\System32\\icacls.exe"])
  expect(windowsAclProbeCandidates({})).toEqual([])
  const decoded = Buffer.from(
    windowsAclEncodedCommand("Write-Output $env:X | ConvertTo-Json"),
    "base64").toString("utf16le")
  expect(decoded).toBe("Write-Output $env:X | ConvertTo-Json")
  expect(Buffer.from(windowsAclEncodedCommand(), "base64")
    .toString("utf16le")).toBe(WINDOWS_ACL_SCRIPT)

  // Regression (PR #108 windows unit root cause): Windows
  // PowerShell 5.1 ConvertFrom-Json returns a top-level JSON array
  // as one Object[], so @($env:... | ConvertFrom-Json) nests it,
  // foreach iterates once with the whole array, entry.path is an
  // array, nothing matches, and every ACL is acl-unverified. The
  // script must parse assignment-first, then @() the variable.
  expect(WINDOWS_ACL_SCRIPT).not.toMatch(/@\([^)]*ConvertFrom-Json/)
  expect(WINDOWS_ACL_SCRIPT).toContain(
    "$parsed = $env:MAXROUTER_ACL_PATHS | ConvertFrom-Json\n"
    + "$paths = @($parsed)")
  // Round 6: SID-native calls keep an in-script fallback with
  // name translation as last resort, plain-string fields, exact
  // path echo, and per-entry error stage/kind (never the
  // exception message, which echoes paths).
  // Regression (windows-latest CI): psErrorStages {get-acl:2} /
  // CommandNotFoundException -- the spawned powershell.exe had
  // no Get-Acl cmdlet (Microsoft.PowerShell.Security not loaded),
  // so every entry errored before owner/rules. The probe must
  // read the ACL through .NET File/Directory.GetAccessControl
  // directly, with NTAccount fallbacks, and must not depend on
  // the cmdlet or its PowerShell-only Owner/Access properties.
  expect(WINDOWS_ACL_SCRIPT).not.toContain("Get-Acl")
  expect(WINDOWS_ACL_SCRIPT).not.toContain("$acl.Owner")
  expect(WINDOWS_ACL_SCRIPT).not.toContain("$acl.Access")
  expect(WINDOWS_ACL_SCRIPT).toContain(
    "[System.IO.Directory]::GetAccessControl($target)")
  expect(WINDOWS_ACL_SCRIPT).toContain(
    "[System.IO.File]::GetAccessControl($target)")
  expect(WINDOWS_ACL_SCRIPT).toContain(
    "ConvertTo-SidString $acl.GetOwner($ntType).Value")
  expect(WINDOWS_ACL_SCRIPT).toContain(
    "$acl.GetAccessRules($true, $true, $ntType)")
  expect(WINDOWS_ACL_SCRIPT).toContain("path = [string]$p")
  expect(WINDOWS_ACL_SCRIPT).toContain("errorStage = $stage")
  expect(WINDOWS_ACL_SCRIPT).not.toContain("Exception.Message")

  // Empty-rules shapes: ConvertTo-Json may emit rules as null or
  // []; with valid owner/current-user SIDs both are a clean ACL
  // granting nobody write access, never acl-unverified. A garbage
  // rules shape still fails closed.
  expect(classifyWindowsAcl({ ...base, rules: null })).toEqual([])
  expect(classifyWindowsAcl({ ...base, rules: [] })).toEqual([])
  expect(classifyWindowsAcl({ ...base, rules: "garbage" }))
    .toEqual(["acl-unverified"])
  const nullRules = windowsAclIssues(["C:\\trusted\\browser.exe"], {
    platform: "win32",
    runImpl: (paths) => paths.map((path) =>
      ({ path, me, owner: me, rules: null }))
  })
  expect(nullRules.get("C:\\trusted\\browser.exe")).toEqual([])

  // Zero matched entries is a probe failure, not a verdict: the
  // nested-array shape (entry.path an array) must fall through to
  // the icacls fallback with the failure kind named, instead of
  // silently reporting every path acl-unverified.
  const nestedSpawn = (exe) => /powershell\.exe$/i.test(exe)
    ? { status: 0, stdout: JSON.stringify(
        [{ path: "C:\\Temp\\writable", error: true,
          errorStage: "rules", errorKind: "MethodInvocationException" },
         { path: "C:\\elsewhere", me, owner: me, rules: [] }]) }
    : { status: 0, stdout:
        "C:\\Temp\\writable Everyone:(OI)(CI)W\r\n" }
  const nestedShape = runWindowsAclProbe(["C:\\Temp\\writable"], {
    env: { SystemRoot: "C:\\Windows" }, spawnImpl: nestedSpawn
  })
  expect(nestedShape).toHaveLength(1)
  expect(nestedShape[0].partial).toBe(true)
  expect(nestedShape[0].rules.map((rule) => rule.sid))
    .toContain("S-1-1-0")
  expect(windowsAclProbeFailure()).toBe("no-matched-entries")
  // The summary distinguishes PowerShell error entries (with
  // stage/kind) from unmatched entries, and survives the icacls
  // fallback instead of being overwritten by it; the fallback
  // proves writable from the Everyone name while unverified (no
  // owner) stays alongside.
  const fallbackIssues = windowsAclIssues(["C:\\Temp\\writable"], {
    platform: "win32",
    runImpl: (paths) => runWindowsAclProbe(paths, {
      env: { SystemRoot: "C:\\Windows" }, spawnImpl: nestedSpawn })
  })
  expect(fallbackIssues.get("C:\\Temp\\writable"))
    .toEqual(["acl-unverified", "acl-writable-by-others"])
  expect(windowsAclProbeSummary()).toMatchObject({
    partial: 1, psEntries: 2, psErrorEntries: 1, psMatched: 0,
    psUnmatchedEntries: 1,
    psErrorStages: { rules: 1 },
    psErrorKinds: { MethodInvocationException: 1 } })
  // A matched PowerShell entry returns directly and clears the
  // failure kind; icacls is never spawned.
  const matchedProbe = runWindowsAclProbe(["C:\\trusted\\browser.exe"], {
    env: { SystemRoot: "C:\\Windows" },
    spawnImpl: (exe) => {
      expect(exe).toMatch(/powershell\.exe$/i)
      return { status: 0, stdout: JSON.stringify(
        [{ path: "C:\\trusted\\browser.exe", me, owner: me,
          rules: null }]) }
    }
  })
  expect(matchedProbe).toHaveLength(1)
  expect(windowsAclProbeFailure()).toBeNull()
  // Summary state is per probe call, order-independent: the real
  // probe above left ps* fields behind, and a following injected
  // runImpl summary must not inherit them (windows-latest CI:
  // psEntries/psMatched from an earlier real probe leaked into
  // this exact-shape assertion).
  const afterRealProbe = windowsAclIssues(["C:\\trusted\\browser.exe"], {
    platform: "win32",
    runImpl: (paths) => paths.map((path) => ({ path, me, owner: me,
      rules: [{ sid: "S-1-1-0", type: "Allow", rights: "Write",
        propagation: "None" }] }))
  })
  expect(afterRealProbe.get("C:\\trusted\\browser.exe"))
    .toEqual(["acl-writable-by-others"])
  expect(windowsAclProbeSummary()).toEqual({ wanted: 1, entries: 1,
    errorEntries: 0, matched: 1, partial: 0, meSidShape: true,
    ownerSidShape: true, rules: 1, ruleSidShapes: 1 })

  // Extended-length paths from realpathSync (\\?\C:\...) are
  // rejected by the ACL probe/icacls, so they are probed in plain form;
  // otherwise a clean resolved target/parent classifies
  // acl-unverified while the plain link parent verifies fine.
  const { normalizeWindowsAclPath } =
    await import("../../src/browser/local-text.mjs")
  expect(normalizeWindowsAclPath("\\\\?\\C:\\Users\\Ali\\browser.exe"))
    .toBe("C:\\Users\\Ali\\browser.exe")
  expect(normalizeWindowsAclPath("\\\\?\\UNC\\server\\share\\browser.exe"))
    .toBe("\\\\server\\share\\browser.exe")
  expect(normalizeWindowsAclPath("C:\\Users\\Ali\\browser.exe"))
    .toBe("C:\\Users\\Ali\\browser.exe")
  expect(normalizeWindowsAclPath("\\\\server\\share\\browser.exe"))
    .toBe("\\\\server\\share\\browser.exe")
  const extended = windowsAclIssues(["\\\\?\\C:\\trusted\\browser.exe"], {
    platform: "win32",
    runImpl: (paths) => {
      expect(paths).toEqual(["C:\\trusted\\browser.exe"])
      return paths.map((path) => ({ path, me, owner: me, rules: [] }))
    }
  })
  expect(extended.get("C:\\trusted\\browser.exe")).toEqual([])
})

test.skipIf(!posix)("doctor site check warns with warning-level executable trust issues, never silent ok", async () => {
  await withHome(async (home) => {
    const exe = join(home, "private-browser-binary")
    await writeFile(exe, "#!/bin/sh\nexit 0\n")
    // Group-writable: still runs, but trust is not verified clean.
    await chmod(exe, 0o770)
    await writeConfig(currentDir(home), { gemma: { existingBrowser: false, executablePath: exe } })
    const report = await runDoctor()
    expect(checkOf(report, "gemma-executable-permissions")?.warning)
      .toBe(true)
    const site = checkOf(report, "gemma")
    expect(site.warning).toBe(true)
    expect(site.detail).toContain("group-writable")
    expect(site.detail).toContain("not verified clean")
  })
})
