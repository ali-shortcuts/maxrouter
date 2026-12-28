// Cycle 50 setup lane: H49-1 concurrent setup runs had no lock, so
// a failing run's rollback could delete/restore over the bridge a
// concurrent successful run had just installed. H49-3 setup
// reported success for an incomplete package: no extension folder
// at all, or an empty native-host script the wrapper would launch
// into a silently dead bridge. Setup now takes an exclusive lock
// (busy runs refuse precisely at inner stage setup-lock and write
// nothing) and validates the package (non-empty native-host
// script, extension manifest and its referenced files) before any
// write, refusing at inner stage setup-validate.
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  existingBrowserWrapperBody, setupExistingBrowser
} from "../../src/browser/existing-browser-setup.mjs"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"
import { formatCliError } from "../../src/browser/cli-errors.mjs"

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c50-setup-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}
const setupArgs = (dir, extra = {}) => ({
  env: { MAXROUTER_CONFIG_DIR: join(dir, "config") },
  home: join(dir, "home"), platform: process.platform,
  execPath: process.execPath, packageRoot: process.cwd(), ...extra
})
// A minimal complete package: non-empty host script plus an
// extension folder whose manifest references real files.
const fakePackage = async (dir, mutate = async () => {}) => {
  const root = join(dir, "pkg")
  await mkdir(join(root, "bin"), { recursive: true })
  await mkdir(join(root, "extension"), { recursive: true })
  await writeFile(join(root, "bin", "maxrouter-native-host.mjs"),
    "// native host\n")
  await writeFile(join(root, "extension", "manifest.json"),
    JSON.stringify({
      manifest_version: 3, name: "MaxRouter Existing Browser",
      version: "0.8", key: EXISTING_BROWSER_EXTENSION_KEY,
      background: { service_worker: "background.js" },
      action: { default_popup: "popup.html" },
      permissions: ["nativeMessaging", "tabs"],
      host_permissions: ["https://duck.ai/*", "https://g4f.dev/*", "https://askai.free/*", "https://t3.chat/*", "https://gemmaai.online/*", "https://app.infinall.ai/*", "https://arena.ai/*", "https://chat.deepseek.com/*"],
      content_scripts: [{ js: ["content.js"],
        matches: ["https://duck.ai/*", "https://g4f.dev/*", "https://askai.free/*", "https://t3.chat/*", "https://gemmaai.online/*", "https://app.infinall.ai/*", "https://arena.ai/*", "https://chat.deepseek.com/*"] }]
    }))
  await writeFile(join(root, "extension", "background.js"), "// bg\n")
  await writeFile(join(root, "extension", "content.js"), "// cs\n")
  await writeFile(join(root, "extension", "popup.html"), "<html></html>\n")
  await mutate(root)
  return root
}
// Real temp homes run under the HOST platform: simulating
// "linux" on a Windows host made absoluteEnvPath refuse the
// drive-letter pin/home as a relative POSIX path before the
// setup logic under test ever ran (CI round 4: every setup
// test failed on windows-latest, Ubuntu green). Installed
// names follow the host: .bat wrapper plus the registry file
// on Windows, .sh wrapper elsewhere.
const installedConfigFiles = process.platform === "win32"
  ? ["com.maxrouter.browser.json", "existing-browser.token",
      "maxrouter-existing-browser.reg", "maxrouter-native-host.bat"]
  : ["com.maxrouter.browser.json", "existing-browser.token",
      "maxrouter-native-host.sh"]
const wrapperName = process.platform === "win32"
  ? "maxrouter-native-host.bat" : "maxrouter-native-host.sh"
const capture = async (promise) => {
  try { await promise } catch (error) { return error }
  throw new Error("expected setup to refuse")
}

describe("H49-1 concurrent setup cannot roll back a successful run", () => {
  test("two concurrent runs: one installs, the other refuses busy, bridge intact", async () => {
    await withTemp(async (dir) => {
      const results = await Promise.allSettled([
        setupExistingBrowser(setupArgs(dir)),
        setupExistingBrowser(setupArgs(dir))
      ])
      const ok = results.filter((r) => r.status === "fulfilled")
      const refused = results.filter((r) => r.status === "rejected")
      expect(ok.length).toBe(1)
      expect(refused.length).toBe(1)
      expect(refused[0].reason.message)
        .toContain("EXISTING_BROWSER_SETUP_BUSY")
      expect(refused[0].reason.innerStage).toBe("setup-lock")
      // The successful run's bridge survives whole: token, wrapper
      // and manifest present, no lock or temp file left behind.
      const config = join(dir, "config")
      expect((await readdir(config)).sort())
        .toEqual(installedConfigFiles)
      const token = await readFile(
        join(config, "existing-browser.token"), "utf8")
      expect(token.trim()).toMatch(/^[0-9a-f]{64}$/)
      expect(await readFile(join(config, wrapperName),
        "utf8")).toContain("maxrouter-native-host.mjs")
      // A later sequential run still succeeds and keeps the token.
      await setupExistingBrowser(setupArgs(dir))
      expect(await readFile(join(config, "existing-browser.token"),
        "utf8")).toBe(token)
    })
  })

  test("a live setup lock refuses precisely and writes nothing", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      await writeFile(join(config, ".maxrouter-setup.lock"),
        JSON.stringify({ pid: process.pid, at: Date.now(),
          token: "held-by-test" }), { mode: 0o600 })
      const error = await capture(setupExistingBrowser(setupArgs(dir)))
      expect(error.message).toContain("EXISTING_BROWSER_SETUP_BUSY")
      expect(error.innerStage).toBe("setup-lock")
      expect(error.message).toContain("Nothing was written by this run")
      expect(await readdir(config)).toEqual([".maxrouter-setup.lock"])
    })
  })

  test("a stale lock from a dead process is reclaimed, setup succeeds", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      const lock = join(config, ".maxrouter-setup.lock")
      // A pid that cannot be a live process here, aged past the
      // stale bound: a crashed setup must not brick every later run.
      await writeFile(lock, JSON.stringify({
        pid: 2_147_483_646, at: Date.now() - 11 * 60_000,
        token: "crashed" }), { mode: 0o600 })
      const old = new Date(Date.now() - 11 * 60_000)
      await utimes(lock, old, old)
      await setupExistingBrowser(setupArgs(dir))
      expect((await readdir(config)).sort())
        .toEqual(installedConfigFiles)
    })
  })
})

describe("H49-3 incomplete package never reports setup success", () => {
  test("empty native-host script refuses before any write", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir, async (root) => {
        await writeFile(
          join(root, "bin", "maxrouter-native-host.mjs"), "")
      })
      const error = await capture(
        setupExistingBrowser(setupArgs(dir, { packageRoot })))
      expect(error.message).toMatch(/native-host script.*empty/)
      expect(error.innerStage).toBe("setup-validate")
      expect(await readdir(dir)).toEqual(["pkg"])
    })
  })

  test("missing extension folder refuses before any write", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir, async (root) => {
        await rm(join(root, "extension"), { recursive: true })
      })
      const error = await capture(
        setupExistingBrowser(setupArgs(dir, { packageRoot })))
      expect(error.message).toMatch(/extension folder/)
      expect(error.innerStage).toBe("setup-validate")
      expect(await readdir(dir)).toEqual(["pkg"])
    })
  })

  test("empty, malformed and dangling-reference manifests refuse", async () => {
    for (const mutate of [
      async (root) => writeFile(
        join(root, "extension", "manifest.json"), ""),
      async (root) => writeFile(
        join(root, "extension", "manifest.json"), "{not json"),
      async (root) => rm(join(root, "extension", "background.js")),
      async (root) => writeFile(
        join(root, "extension", "background.js"), "")
    ]) {
      await withTemp(async (dir) => {
        const packageRoot = await fakePackage(dir, mutate)
        const error = await capture(
          setupExistingBrowser(setupArgs(dir, { packageRoot })))
        expect(error.message).toContain("EXISTING_BROWSER_HOST_PATH_INVALID")
        expect(error.innerStage).toBe("setup-validate")
        expect(await readdir(dir)).toEqual(["pkg"])
      })
    }
  })

  test("a complete fake package still installs", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir)
      const result = await setupExistingBrowser(
        setupArgs(dir, { packageRoot }))
      expect((await stat(result.manifestPath)).isFile()).toBe(true)
    })
  })
})

describe("setup precision in monitor and CLI", () => {
  test("setup-lock/setup-validate are closed-enum stages with exact next steps", () => {
    expect(BUG_INNER_STAGES).toContain("setup-lock")
    expect(BUG_INNER_STAGES).toContain("setup-validate")
    const busy = sanitizeBugEvent({
      site: "duckai", operation: "connect", stage: "setup",
      outcome: "failed",
      error: Object.assign(
        new Error("EXISTING_BROWSER_SETUP_BUSY: another setup run"),
        { innerStage: "setup-lock" }),
      retry: { dispatched: false } })
    expect(busy.detail.innerStage).toBe("setup-lock")
    expect(busy.detail.cause).toBe("monitor-lock-contended")
    expect(busy.detail.nextAction).toBe("wait-for-current-operation")
    const line = formatCliError(Object.assign(
      new Error("EXISTING_BROWSER_SETUP_BUSY: another MaxRouter "
        + "setup run is already in progress; nothing was written"),
      { innerStage: "setup-lock" }),
    { fallbackCode: "EXISTING_BROWSER_SETUP_BUSY",
      generic: "setup failed" })
    expect(line).toContain("EXISTING_BROWSER_SETUP_BUSY")
    expect(line).toContain("setup-lock")
    expect(line).toMatch(/wait/i)
  })
})

describe("H49-2 setup refuses pins uninstall would refuse", () => {
  test("driveless, device, ADS, root, shallow and home pins refuse", async () => {
    const winHome = "C:\\Users\\ali"
    for (const pin of [
      "\\mr\\config", "/mr/config", "C:mr\\config",
      "\\\\.\\C:\\mr\\config", "\\\\?\\GLOBALROOT\\mr\\config",
      "C:\\mr\\config::$DATA", "C:\\", "C:\\mr",
      "C:\\Users\\ali", "C:\\Users"
    ]) {
      const error = await capture(setupExistingBrowser({
        env: { MAXROUTER_CONFIG_DIR: pin }, home: winHome,
        platform: "win32", execPath: process.execPath,
        packageRoot: process.cwd()
      }))
      expect(error.message).toContain("MAXROUTER_CONFIG_DIR")
      expect(error.innerStage).toBe("setup-validate")
      expect(error.message).not.toContain(pin)
    }
    for (const pin of ["/", "/cfg"]) {
      const error = await capture(setupExistingBrowser({
        env: { MAXROUTER_BROWSER_DIR: pin }, home: "/home/ali",
        platform: "linux", execPath: process.execPath,
        packageRoot: process.cwd()
      }))
      expect(error.message).toContain("MAXROUTER_BROWSER_DIR")
      expect(error.innerStage).toBe("setup-validate")
    }
  })
})

describe("H49-5 wrapper embeds the env pins setup installed under", () => {
  test("pinned setup writes export lines; unpinned stays bare", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "pinned config")
      const browserDir = join(dir, "pinned-browser")
      await setupExistingBrowser({
        env: { MAXROUTER_CONFIG_DIR: config,
          MAXROUTER_BROWSER_DIR: browserDir },
        home: join(dir, "home"), platform: process.platform,
        execPath: process.execPath, packageRoot: process.cwd()
      })
      const wrapper = await readFile(
        join(config, wrapperName), "utf8")
      if (process.platform === "win32") {
        expect(wrapper)
          .toContain(`set "MAXROUTER_CONFIG_DIR=${config}"`)
        expect(wrapper)
          .toContain(`set "MAXROUTER_BROWSER_DIR=${browserDir}"`)
      } else {
        expect(wrapper)
          .toContain(`export MAXROUTER_CONFIG_DIR='${config}'`)
        expect(wrapper)
          .toContain(`export MAXROUTER_BROWSER_DIR='${browserDir}'`)
      }
    })
    const bare = existingBrowserWrapperBody({
      platform: "linux", execPath: "/usr/bin/node",
      hostScript: "/pkg/bin/maxrouter-native-host.mjs" })
    expect(bare).not.toContain("MAXROUTER_")
    const bat = existingBrowserWrapperBody({
      platform: "win32", execPath: "C:\\node.exe",
      hostScript: "C:\\pkg\\bin\\maxrouter-native-host.mjs",
      envPins: { MAXROUTER_CONFIG_DIR: "D:\\mr\\config",
        MAXROUTER_BROWSER_DIR: "D:\\mr\\browser" } })
    expect(bat).toContain('set "MAXROUTER_CONFIG_DIR=D:\\mr\\config"')
    expect(bat).toContain('set "MAXROUTER_BROWSER_DIR=D:\\mr\\browser"')
    expect(bat.indexOf("set \"MAXROUTER_CONFIG_DIR"))
      .toBeLessThan(bat.indexOf('"C:\\node.exe"'))
  })
})
