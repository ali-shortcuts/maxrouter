// Bug-hunt cycle 8, findings P1, P2, P4 and the harness errorCode
// residual from cycle 7.
//
// P1: forgetConnection rewrote only the current connections.json,
// so a migrated account whose pointer also lived in the legacy /
// previous connections file resurrected on the next merged read.
// P2: profile-root migration appended to / truncated through a
// symlinked target file, mutating a foreign file before its own
// landed-check noticed.
// P4: readBrowserConfig merged per site wholesale, so a current
// entry carrying only timeoutMs dropped a legacy
// existingBrowser:false (and every other legacy option).
// Residual: harness errorCode checked the ambient
// challengeWaiting/hostAborted flags before the precise code, the
// same masking cycle 7 fixed in provider safeFailure.
import { test, expect } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import {
  mkdtemp, mkdir, writeFile, readFile, chmod, symlink, rm
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  BrowserHarness, readHarnessConnections, forgetConnection,
  connectionsFile
} from "../../src/browser/harness.mjs"
import { readBrowserConfig, optionsForSite }
  from "../../src/browser/config.mjs"
import { existingBrowserEnabled } from "../../src/browser/options.mjs"
import { ensureProfileRootMigrated }
  from "../../src/browser/profiles.mjs"

const PROFILE_A = "11111111-1111-4111-8111-111111111111"
const PROFILE_B = "22222222-2222-4222-8222-222222222222"
const posix = process.platform !== "win32"
const ENV_KEYS = ["HOME", "USERPROFILE", "MAXROUTER_CONFIG_DIR",
  "MAXROUTER_BROWSER_DIR"]

async function withHome(fn) {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-cycle8-"))
  const saved = {}
  for (const key of ENV_KEYS) {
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
const legacyDir = (home) =>
  join(home, ".config", "opencode-multiverse-auth")
const previousDir = (home) => join(home, ".config", "maxrouter")
const currentDir = (home) =>
  join(home, ".local", "share", "maxrouter", "config")
async function writeJson(dir, name, value) {
  await mkdir(dir, { recursive: true })
  const file = join(dir, name)
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
  if (posix) { await chmod(dir, 0o700); await chmod(file, 0o600) }
  return file
}

test("P1: forgetting a migrated connection removes it from every layer", async () => {
  await withHome(async (home) => {
    await writeJson(legacyDir(home), "connections.json",
      { connections: { gemma: PROFILE_A, duckai: PROFILE_B } })
    await writeJson(previousDir(home), "connections.json",
      { connections: { gemma: PROFILE_A } })
    await writeJson(currentDir(home), "connections.json",
      { connections: { gemma: PROFILE_A } })
    expect(readHarnessConnections().gemma).toBe(PROFILE_A)

    await forgetConnection("gemma", PROFILE_A)

    // No resurrection from a lower layer, and the other site's
    // legacy pointer survives untouched.
    const merged = readHarnessConnections()
    expect(merged.gemma).toBeUndefined()
    expect(merged.duckai).toBe(PROFILE_B)
    for (const dir of [legacyDir(home), previousDir(home),
      currentDir(home)]) {
      const onDisk = JSON.parse(
        await readFile(join(dir, "connections.json"), "utf8"))
      expect(onDisk.connections.gemma).toBeUndefined()
    }
    expect(JSON.parse(await readFile(
      join(legacyDir(home), "connections.json"), "utf8"))
      .connections.duckai).toBe(PROFILE_B)
  })
})

test("P1: forgetting never clears another profile's pointer", async () => {
  await withHome(async (home) => {
    await writeJson(legacyDir(home), "connections.json",
      { connections: { gemma: PROFILE_B } })
    await writeJson(currentDir(home), "connections.json",
      { connections: { gemma: PROFILE_A } })
    await forgetConnection("gemma", PROFILE_A)
    // The legacy pointer names a different profile: it is not this
    // removal's to clear, so it becomes the merged view again.
    expect(readHarnessConnections().gemma).toBe(PROFILE_B)
    expect(JSON.parse(await readFile(connectionsFile(), "utf8"))
      .connections.gemma).toBeUndefined()
  })
})

test.skipIf(!canCreateSymlink)(
  "P2: bug-file migration never appends through a symlinked target",
  async () => {
    await withHome(async (home) => {
      const diagnostics = join(home, ".local", "share", "maxrouter",
        "browser", "diagnostics")
      const bugDir = join(home, ".local", "share", "maxrouter",
        "bug-monitor")
      const foreign = join(home, "foreign.jsonl")
      await writeFile(foreign, "foreign\n")
      await mkdir(diagnostics, { recursive: true })
      await mkdir(bugDir, { recursive: true })
      await writeFile(join(diagnostics, "maxrouter-bugs.jsonl"),
        "{\"event\":1}\n")
      await symlink(foreign, join(bugDir, "maxrouter-bugs.jsonl"))

      const result = await ensureProfileRootMigrated({ env: {}, home })

      expect(result.code).toBe("UNSAFE_BROWSER_PROFILE_DIRECTORY")
      expect(await readFile(foreign, "utf8")).toBe("foreign\n")
      // Source left in place for the owner to resolve, not deleted.
      expect(existsSync(join(diagnostics, "maxrouter-bugs.jsonl")))
        .toBe(true)
    })
  })

test.skipIf(!canCreateSymlink)(
  "P2: config migration never truncates through a symlinked target",
  async () => {
    await withHome(async (home) => {
      const foreign = join(home, "foreign-browser.json")
      await writeFile(foreign, "foreign\n")
      await writeJson(previousDir(home), "browser.json",
        { sites: { gemma: { channel: "chrome" } } })
      await mkdir(currentDir(home), { recursive: true })
      await symlink(foreign, join(currentDir(home), "browser.json"))

      const result = await ensureProfileRootMigrated({ env: {}, home })

      expect(result.code).toBe("UNSAFE_BROWSER_PROFILE_DIRECTORY")
      expect(await readFile(foreign, "utf8")).toBe("foreign\n")
      expect(existsSync(join(previousDir(home), "browser.json")))
        .toBe(true)
    })
  })

test.skipIf(!canCreateSymlink)(
  "P2: derived-file migration refuses a symlinked target, source kept",
  async () => {
    await withHome(async (home) => {
      const foreign = join(home, "foreign-accounts.json")
      await writeFile(foreign, "foreign\n")
      await writeJson(previousDir(home), "accounts.json",
        { accounts: [] })
      await mkdir(currentDir(home), { recursive: true })
      await symlink(foreign, join(currentDir(home), "accounts.json"))

      const result = await ensureProfileRootMigrated({ env: {}, home })

      expect(result.code).toBe("UNSAFE_BROWSER_PROFILE_DIRECTORY")
      expect(await readFile(foreign, "utf8")).toBe("foreign\n")
      expect(existsSync(join(previousDir(home), "accounts.json")))
        .toBe(true)
    })
  })

test("P4: config layers merge per option, existingBrowser:false survives", async () => {
  await withHome(async (home) => {
    await writeJson(legacyDir(home), "browser.json", {
      sites: { gemma: { existingBrowser: false, channel: "chrome" } }
    })
    await writeJson(currentDir(home), "browser.json", {
      sites: { gemma: { timeoutMs: 1234 } }
    })
    const merged = readBrowserConfig().sites.gemma
    expect(merged.existingBrowser).toBe(false)
    expect(merged.channel).toBe("chrome")
    expect(merged.timeoutMs).toBe(1234)
    expect(existingBrowserEnabled(optionsForSite("gemma"))).toBe(false)

    // A newer layer still wins per option it actually sets.
    await writeJson(currentDir(home), "browser.json", {
      sites: { gemma: { existingBrowser: true, timeoutMs: 1234 } }
    })
    const overridden = readBrowserConfig().sites.gemma
    expect(overridden.existingBrowser).toBe(true)
    expect(overridden.channel).toBe("chrome")
  })
})

test("P4: config migration merge also keeps per-option values", async () => {
  await withHome(async (home) => {
    await writeJson(previousDir(home), "browser.json", {
      sites: { gemma: { existingBrowser: false } }
    })
    await writeJson(currentDir(home), "browser.json", {
      sites: { gemma: { timeoutMs: 4321 } }
    })
    const result = await ensureProfileRootMigrated({ env: {}, home })
    expect(result.code).toBeNull()
    const migrated = JSON.parse(await readFile(
      join(currentDir(home), "browser.json"), "utf8"))
    expect(migrated.sites.gemma.existingBrowser).toBe(false)
    expect(migrated.sites.gemma.timeoutMs).toBe(4321)
  })
})

test("residual: precise code wins over ambient challenge/cancel flags", () => {
  const harness = new BrowserHarness({ connections: {} })
  const codeOf = (error) => {
    harness.recordDiscovery("gemma", error)
    return harness.lastDiscoveryError("gemma")?.code
  }
  const flagged = (code, flags) =>
    Object.assign(new Error(`${code}: detail`), flags)

  for (const code of ["BROWSER_LAYOUT_CHANGED", "BROWSER_LOGIN_REQUIRED",
    "BROWSER_RATE_LIMITED", "BROWSER_MAPPING_REQUIRED"]) {
    expect(codeOf(flagged(code, { challengeWaiting: true })), code)
      .toBe(code)
    expect(codeOf(flagged(code, { hostAborted: true })), code)
      .toBe(code)
  }
  // Timing-only codes name no cause: the flags still name it.
  expect(codeOf(flagged("BROWSER_UI_TIMEOUT",
    { challengeWaiting: true }))).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(codeOf(flagged("BROWSER_HOST_TURN_TIMEOUT",
    { hostAborted: true }))).toBe("BROWSER_CANCELLED")
  // Unknown codes never mask the ambient state either.
  expect(codeOf(flagged("SOME_UNKNOWN_CODE",
    { challengeWaiting: true }))).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(codeOf(Object.assign(new Error("boom"),
    { name: "AbortError" }))).toBe("BROWSER_CANCELLED")
  expect(codeOf(Object.assign(new Error("boom"),
    { name: "TimeoutError" }))).toBe("BROWSER_UI_TIMEOUT")
  // No flags: the precise code surfaces exactly as before.
  expect(codeOf(flagged("BROWSER_LAYOUT_CHANGED", {})))
    .toBe("BROWSER_LAYOUT_CHANGED")
})
