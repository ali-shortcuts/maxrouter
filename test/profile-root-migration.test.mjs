import { test, expect } from "bun:test"
import { canCreateSymlink } from "./symlink-probe.mjs"
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, symlink, chmod } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  profileRoot, profileRootState, ensureProfileRootMigrated, profilePath
} from "../src/browser/profiles.mjs"
import { appendBugEvent, bugMonitorPaths, exportBugMonitor }
  from "../src/browser/bug-monitor.mjs"
import { appendDiagnosticsLog, diagnosticsLogPath }
  from "../src/browser/diagnostics.mjs"
import { writeBugBundle } from "../src/browser/bug-bundle.mjs"
import { runDoctor } from "../src/doctor.mjs"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { createMcpServer } from "../src/browser/mcp.mjs"
import { configDir } from "../src/browser/config.mjs"
import { uninstallPlan, runUninstall } from "../src/browser/uninstall.mjs"

const PROFILE = "11111111-1111-4111-8111-111111111111"
const legacyOf = (home) =>
  join(home, ".local", "share", "opencode-multiverse-auth", "browser")
const currentOf = (home) =>
  join(home, ".local", "share", "maxrouter", "browser")
const bugDirOf = (home) =>
  join(home, ".local", "share", "maxrouter", "bug-monitor")

async function withHome(fn) {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-migration-"))
  const saved = {}
  for (const key of ["HOME", "USERPROFILE", "MAXROUTER_CONFIG_DIR",
    "MULTIVERSE_CONFIG_DIR", "MAXROUTER_BROWSER_DIR",
    "MULTIVERSE_BROWSER_DIR"]) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  try { return await fn(home) } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}

async function seedLegacy(home) {
  const legacy = legacyOf(home)
  await mkdir(join(legacy, "duckai", PROFILE), { recursive: true })
  await mkdir(join(legacy, "diagnostics"), { recursive: true })
  await writeFile(join(legacy, "duckai", PROFILE, "Cookies"), "session")
  await writeFile(join(legacy, "diagnostics", "maxrouter-bugs.jsonl"), "{}\n")
  await writeFile(join(legacy, "diagnostics", "maxrouter-bugs-summary.json"), "{}\n")
  await writeFile(join(legacy, "diagnostics", "duckai.jsonl"), "{}\n")
  return legacy
}

test("migration: legacy-only root moves profiles+diagnostics to the new root once, idempotent", async () => {
  await withHome(async (home) => {
    const legacy = await seedLegacy(home)
    const current = currentOf(home)
    expect(profileRootState({}, home).state).toBe("legacy-pending-migration")
    expect(profileRoot({}, home)).toBe(legacy)
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.state).toBe("migrated")
    expect(result.migratedNow).toBe(true)
    expect(result.root).toBe(current)
    expect(existsSync(legacy)).toBe(false)
    expect(await readFile(join(current, "duckai", PROFILE, "Cookies"), "utf8"))
      .toBe("session")
    expect(await readFile(
      join(bugDirOf(home), "maxrouter-bugs.jsonl"), "utf8")).toBe("{}\n")
    expect(existsSync(join(current, "diagnostics"))).toBe(false)
    expect(existsSync(join(current, ".maxrouter-migrated.json"))).toBe(true)
    expect(profileRoot({}, home)).toBe(current)
    if (process.platform !== "win32")
      expect((await stat(current)).mode & 0o7777).toBe(0o700)
    const again = await ensureProfileRootMigrated({ env: {}, home })
    expect(again.state).toBe("migrated")
    expect(again.migratedNow).toBe(false)
  })
})

test("migration: running isolated browser blocks precisely, legacy untouched, retry after close succeeds", async () => {
  await withHome(async (home) => {
    const legacy = await seedLegacy(home)
    const lock = join(legacy, "duckai", PROFILE, "SingletonLock")
    await writeFile(lock, "host-123")
    const blocked = await ensureProfileRootMigrated({ env: {}, home })
    expect(blocked.state).toBe("migration-blocked-browser-running")
    expect(blocked.code).toBe("BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING")
    expect(blocked.root).toBe(legacy)
    expect(existsSync(legacy)).toBe(true)
    expect(existsSync(currentOf(home))).toBe(false)
    await rm(lock)
    const done = await ensureProfileRootMigrated({ env: {}, home })
    expect(done.migratedNow).toBe(true)
    expect(existsSync(join(currentOf(home), "duckai", PROFILE, "Cookies")))
      .toBe(true)
  })
})

test("migration: env pin is never migrated; fresh install creates nothing; both-exist keeps new root", async () => {
  await withHome(async (home) => {
    await seedLegacy(home)
    const pinned = await ensureProfileRootMigrated(
      { env: { MAXROUTER_BROWSER_DIR: join(home, "pinned") }, home })
    expect(pinned.state).toBe("pinned")
    expect(existsSync(legacyOf(home))).toBe(true)
    expect(existsSync(currentOf(home))).toBe(false)
  })
  await withHome(async (home) => {
    const fresh = await ensureProfileRootMigrated({ env: {}, home })
    expect(fresh.state).toBe("fresh")
    expect(fresh.root).toBe(currentOf(home))
    expect(existsSync(currentOf(home))).toBe(false)
  })
  await withHome(async (home) => {
    await seedLegacy(home)
    await mkdir(currentOf(home), { recursive: true })
    const both = await ensureProfileRootMigrated({ env: {}, home })
    expect(both.state).toBe("both-exist")
    expect(both.root).toBe(currentOf(home))
    expect(existsSync(legacyOf(home))).toBe(true)
  })
})

test.skipIf(!canCreateSymlink)("migration: symlinked legacy root is refused and left in place", async () => {
  await withHome(async (home) => {
    const elsewhere = join(home, "elsewhere")
    await mkdir(join(elsewhere, "browser"), { recursive: true })
    await mkdir(join(home, ".local", "share", "opencode-multiverse-auth"),
      { recursive: true })
    await symlink(join(elsewhere, "browser"), legacyOf(home), "junction")
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.state).toBe("legacy-unsafe")
    expect(result.code).toBe("UNSAFE_BROWSER_PROFILE_DIRECTORY")
    expect(existsSync(currentOf(home))).toBe(false)
  })
})

test("migration: profilePath and bug-monitor append land under the new root", async () => {
  await withHome(async (home) => {
    await seedLegacy(home)
    const path = await profilePath("duckai", PROFILE)
    expect(path).toBe(join(currentOf(home), "duckai", PROFILE))
    expect(existsSync(legacyOf(home))).toBe(false)
  })
  await withHome(async (home) => {
    await seedLegacy(home)
    await appendBugEvent({ site: "duckai", operation: "connect",
      stage: "tab-open", outcome: "succeeded" })
    expect(existsSync(legacyOf(home))).toBe(false)
    expect(bugMonitorPaths().events).toBe(join(bugDirOf(home),
      "maxrouter-bugs.jsonl"))
    const text = await readFile(bugMonitorPaths().events, "utf8")
    expect(text).toContain("duckai")
  })
})

test("doctor: profile-root check names active root, migration and bundle path", async () => {
  await withHome(async (home) => {
    await seedLegacy(home)
    const report = await runDoctor({ existingBrowserProbe: async () => {} })
    const check = report.checks.find((entry) => entry.id === "profile-root")
    expect(check).toBeTruthy()
    expect(check.detail).toContain("new maxrouter root")
    expect(check.detail).toContain("migrated from the legacy")
    // Doctor names the POSIX bug-monitor path only off Windows;
    // on win32 it deliberately points at the folder beside the
    // active root instead of a "~/..." shape cmd cannot expand.
    if (process.platform === "win32") {
      expect(check.detail).toContain(
        "the one bug-monitor folder beside the active root")
      expect(check.detail).not.toContain("~/.local/share/maxrouter/")
    } else
      expect(check.detail)
        .toContain("~/.local/share/maxrouter/bug-monitor/")
    expect(check.detail).not.toContain(home)
    expect(report.profileRoot.state).toBe("migrated")
    expect(report.profileRoot.migratedNow).toBe(true)
    expect(existsSync(legacyOf(home))).toBe(false)
  })
})

test("doctor: simulated win32 profile-root text names no POSIX path", async () => {
  await withHome(async (home) => {
    await seedLegacy(home)
    const report = await runDoctor({ platform: "win32",
      existingBrowserProbe: async () => {},
      browserProbe: async () => ({ chrome: true, msedge: true }) })
    const check = report.checks.find((entry) => entry.id === "profile-root")
    expect(check).toBeTruthy()
    expect(check.detail).toContain("new maxrouter root")
    expect(check.detail).toContain(
      "the one bug-monitor folder beside the active root")
    expect(check.detail).not.toContain("~/.local/share/maxrouter/")
    expect(check.detail).not.toContain(home)
    expect(report.profileRoot.state).toBe("migrated")
  })
})

test("migration: config merge replaces a read-only target, never truncates it in place", async () => {
  await withHome(async (home) => {
    const previous = join(home, ".config", "maxrouter")
    const current = join(home, ".local", "share", "maxrouter", "config")
    await mkdir(previous, { recursive: true })
    await mkdir(current, { recursive: true })
    await writeFile(join(previous, "browser.json"), JSON.stringify(
      { sites: { gemma: { existingBrowser: false } } }))
    const target = join(current, "browser.json")
    await writeFile(target, JSON.stringify(
      { sites: { gemma: { timeoutMs: 99 } } }))
    // A read-only current file stands in for the Windows sharing
    // violation that failed every valid merge in CI round 5: an
    // in-place O_TRUNC open cannot write it, an atomic rename
    // over it in a writable directory can. (On win32 chmod sets
    // the read-only attribute rename-over also refuses, so the
    // read-only leg is POSIX-only; the merge itself runs there.)
    if (process.platform !== "win32") await chmod(target, 0o444)
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBeNull()
    const merged = JSON.parse(await readFile(target, "utf8"))
    expect(merged.sites.gemma)
      .toEqual({ existingBrowser: false, timeoutMs: 99 })
    expect(existsSync(join(previous, "browser.json"))).toBe(false)
    if (process.platform !== "win32")
      expect((await stat(target)).mode & 0o7777).toBe(0o600)
    // No merge temp file is left behind in the config folder.
    expect((await readdir(current)).sort()).toEqual(["browser.json"])
  })
})

test("doctor: a root migration throw is a failed profile-root check, never ok:true", async () => {
  await withHome(async (home) => {
    const legacy = await seedLegacy(home)
    // Pin config away from the blocked root so the config read is
    // clean and only the migration itself fails: a regular file
    // where ~/.local/share/maxrouter must become a directory makes
    // ensureProfileRootMigrated throw instead of returning a state.
    process.env.MAXROUTER_CONFIG_DIR = join(home, "cfg")
    await mkdir(join(home, "cfg"), { recursive: true })
    await writeFile(join(home, ".local", "share", "maxrouter"), "blocker")
    const report = await runDoctor({
      existingBrowserProbe: async () => ({ ok: true }),
      browserProbe: async () => ({ chrome: true, msedge: true }) })
    expect(report.ok).toBe(false)
    const check = report.checks.find((entry) => entry.id === "profile-root")
    expect(check).toBeTruthy()
    expect(check.ok).toBe(false)
    expect(check.warning).toBeUndefined()
    expect(check.detail).toContain("BROWSER_PROFILE_MIGRATION_FAILED")
    expect(check.detail).toContain("inner stage profile-root-migration")
    expect(check.detail).toContain("run doctor again")
    expect(check.detail).not.toContain(home)
    expect(report.profileRoot).toEqual({ state: "migration-failed",
      rootKind: null, legacyExists: null, migratedNow: false,
      code: "BROWSER_PROFILE_MIGRATION_FAILED" })
    // Nothing was moved or deleted by the failed migration.
    expect(existsSync(legacy)).toBe(true)
  })
})

test("MCP maxrouter_bug_bundle: no-Node route writes bundle under the new root and returns its path", async () => {
  await withHome(async (home) => {
    await seedLegacy(home)
    const [a, b] = InMemoryTransport.createLinkedPair()
    const server = createMcpServer({ dispose: async () => {} })
    const client = new Client({ name: "local-fixture", version: "1.0.0" })
    await server.connect(a)
    await client.connect(b)
    try {
      const result = await client.callTool(
        { name: "maxrouter_bug_bundle", arguments: {} })
      expect(result.isError).not.toBe(true)
      const parsed = JSON.parse(result.content[0].text)
      expect(parsed.path).toBe(join(bugDirOf(home),
        "maxrouter-bug-bundle.json"))
      expect(parsed.sendThisFile).toBe("maxrouter-bug-bundle.json")
      expect(parsed.profileRoot.state).toBe("migrated")
      expect(parsed.guidance).toContain(parsed.path)
      expect(existsSync(parsed.path)).toBe(true)
      expect(existsSync(legacyOf(home))).toBe(false)
      const bundle = JSON.parse(await readFile(parsed.path, "utf8"))
      expect(bundle.schema).toBe("maxrouter-bug-bundle-v1")
    } finally { await client.close(); await server.close() }
  })
})

test("bug monitor: every diagnostics file moves to the new root and nothing writes legacy after", async () => {
  await withHome(async (home) => {
    await seedLegacy(home)
    const diagnostics = bugDirOf(home)
    await appendBugEvent({ site: "duckai", operation: "connect",
      stage: "tab-open", outcome: "succeeded" })
    const exported = await exportBugMonitor()
    await appendDiagnosticsLog("duckai", { stage: "send-and-wait",
      error: "BROWSER_LAYOUT_CHANGED" })
    const { path } = await writeBugBundle()
    // All four canonical files now live under the new maxrouter root.
    expect(bugMonitorPaths().events)
      .toBe(join(diagnostics, "maxrouter-bugs.jsonl"))
    expect(exported.path).toBe(join(diagnostics, "maxrouter-bugs-summary.json"))
    expect(diagnosticsLogPath("duckai")).toBe(join(diagnostics, "duckai.jsonl"))
    expect(path).toBe(join(diagnostics, "maxrouter-bug-bundle.json"))
    for (const name of ["maxrouter-bugs.jsonl", "maxrouter-bugs-summary.json",
      "duckai.jsonl", "maxrouter-bug-bundle.json"])
      expect(existsSync(join(diagnostics, name))).toBe(true)
    // The legacy root and every old diagnostics folder are gone,
    // and later writes do not recreate them.
    expect(existsSync(legacyOf(home))).toBe(false)
    expect(existsSync(join(currentOf(home), "diagnostics"))).toBe(false)
    await appendBugEvent({ site: "gemma", operation: "connect",
      stage: "tab-open", outcome: "succeeded" })
    expect(existsSync(join(home, ".local", "share",
      "opencode-multiverse-auth"))).toBe(false)
    const events = await readFile(bugMonitorPaths().events, "utf8")
    expect(events).toContain("duckai")
    expect(events).toContain("gemma")
  })
})

test("bug monitor: current-root browser/diagnostics migrates to bug-monitor, folder deleted, profiles kept", async () => {
  await withHome(async (home) => {
    const current = currentOf(home)
    await mkdir(join(current, "duckai", PROFILE), { recursive: true })
    await mkdir(join(current, "diagnostics"), { recursive: true })
    await writeFile(join(current, "duckai", PROFILE, "Cookies"), "session")
    await writeFile(join(current, "diagnostics", "maxrouter-bugs.jsonl"),
      "{\"site\":\"duckai\"}\n")
    await writeFile(join(current, "diagnostics", "gemma.jsonl"), "{}\n")
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBeNull()
    expect(result.bugFilesMoved).toBe(2)
    expect(result.bugMonitorState).toBe("current")
    expect(existsSync(join(current, "diagnostics"))).toBe(false)
    expect(await readFile(join(bugDirOf(home), "maxrouter-bugs.jsonl"), "utf8"))
      .toContain("duckai")
    expect(existsSync(join(bugDirOf(home), "gemma.jsonl"))).toBe(true)
    // Profiles/cookies are never deleted by bug-file migration.
    expect(await readFile(join(current, "duckai", PROFILE, "Cookies"), "utf8"))
      .toBe("session")
    const again = await ensureProfileRootMigrated({ env: {}, home })
    expect(again.bugFilesMoved).toBe(0)
    expect(again.code).toBeNull()
  })
})

test("one root: config migrates into share/maxrouter/config, old config folders deleted", async () => {
  await withHome(async (home) => {
    const previous = join(home, ".config", "maxrouter")
    const legacyCfg = join(home, ".config", "opencode-multiverse-auth")
    await mkdir(previous, { recursive: true })
    await mkdir(legacyCfg, { recursive: true })
    await writeFile(join(previous, "browser.json"),
      JSON.stringify({ sites: { gemma: { channel: "chrome" } } }))
    await writeFile(join(legacyCfg, "browser.json"),
      JSON.stringify({ sites: { duckai: { channel: "msedge" },
        gemma: { channel: "chromium" } } }))
    await writeFile(join(previous, "existing-browser.token"), "tok\n")
    await writeFile(join(previous, "com.maxrouter.browser.json"), "{}\n")
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBeNull()
    expect(configDir({}, home)).toBe(
      join(home, ".local", "share", "maxrouter", "config"))
    const merged = JSON.parse(await readFile(
      join(configDir({}, home), "browser.json"), "utf8"))
    expect(merged.sites.gemma.channel).toBe("chrome")
    expect(merged.sites.duckai.channel).toBe("msedge")
    expect(existsSync(join(configDir({}, home), "existing-browser.token")))
      .toBe(true)
    expect(existsSync(join(configDir({}, home),
      "com.maxrouter.browser.json"))).toBe(true)
    expect(existsSync(previous)).toBe(false)
    expect(existsSync(legacyCfg)).toBe(false)
  })
})

test("uninstall: dry run deletes nothing; confirm removes root, legacy, manifests, registry keys", async () => {
  await withHome(async (home) => {
    const root = join(home, ".local", "share", "maxrouter")
    for (const dir of [join(root, "browser"), join(root, "bug-monitor"),
      join(root, "config"),
      join(home, ".local", "share", "opencode-multiverse-auth"),
      join(home, ".config", "maxrouter"),
      join(home, ".config", "google-chrome", "NativeMessagingHosts")])
      await mkdir(dir, { recursive: true })
    await writeFile(join(home, ".config", "google-chrome",
      "NativeMessagingHosts", "com.maxrouter.browser.json"), "{}\n")
    const plan = uninstallPlan({ env: {}, home, platform: process.platform })
    expect(plan.root).toBe(root)
    expect(plan.manualSteps.join(" ")).toContain("chrome://extensions")
    const dry = await runUninstall({ env: {}, home, platform: process.platform })
    expect(dry.dryRun).toBe(true)
    expect(existsSync(root)).toBe(true)
    const done = await runUninstall(
      { confirm: true, env: {}, home, platform: process.platform })
    expect(done.dryRun).toBe(false)
    for (const dir of plan.removeDirs) expect(existsSync(dir)).toBe(false)
    for (const file of plan.manifestFiles)
      expect(existsSync(file)).toBe(false)
    // Windows registry keys are deleted through reg.exe (injected).
    const calls = []
    const win = await runUninstall({ confirm: true, env: {}, home,
      platform: "win32",
      exec: async (file, args) => { calls.push([file, ...args]); return 0 } })
    expect(win.plan.registryKeys).toHaveLength(2)
    expect(calls).toEqual(win.plan.registryKeys.map(
      (key) => ["reg.exe", "delete", key, "/f"]))
  })
})
