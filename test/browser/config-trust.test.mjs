import { test, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, chmod, symlink, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runDoctor, securityWarnings } from "../../src/doctor.mjs"
import { readBrowserConfig, optionsForSite } from "../../src/browser/config.mjs"
import { readBoundedLocalText, localFileTrustIssues } from "../../src/browser/local-text.mjs"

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

test("trusted legacy executablePath/selectors warn in doctor even when shadowed by current config", async () => {
  await withHome(async (home) => {
    const exe = join(home, "private-browser-binary")
    await writeFile(exe, "#!/bin/sh\nexit 0\n")
    if (posix) await chmod(exe, 0o700)
    await writeConfig(legacyDir(home), {
      gemma: { executablePath: exe, selectors: { composer: "#private-selector-value" } },
      duckai: { executablePath: exe }
    })
    // Current config wins per site: gemma's legacy values are shadowed,
    // duckai's legacy executablePath is still the honored one.
    await writeConfig(currentDir(home), { gemma: { channel: "chrome" } })
    expect(readBrowserConfig().sites.gemma.channel).toBe("chrome")
    const report = await runDoctor()
    for (const id of ["legacy-config-executable-path", "legacy-config-selectors",
      "duckai-executable-path"]) {
      expect(checkOf(report, id)?.warning, id).toBe(true)
    }
    expect(checkOf(report, "legacy-config-executable-path").detail).toContain("gemma")
    expect(checkOf(report, "legacy-config-executable-path").detail).toContain("duckai")
    expect(checkOf(report, "legacy-config-executable-path").detail).toContain("new config wins per site")
    // Shadowed values are not the honored ones: no per-site warning.
    expect(checkOf(report, "gemma-executable-path")).toBeUndefined()
    expect(checkOf(report, "gemma-selectors")).toBeUndefined()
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
    await writeConfig(currentDir(home), { gemma: { executablePath: "private-relative-browser" } })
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
    await writeConfig(currentDir(home), { gemma: { executablePath: exe } })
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
    parseWindowsAclProbeOutput, absoluteEnvPath } =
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
