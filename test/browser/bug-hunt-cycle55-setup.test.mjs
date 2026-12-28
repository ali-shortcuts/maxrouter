// Cycle 55 setup lane: H54-4 an empty/corrupt setup lock bricked
// setup forever with generic "wait" guidance, and setup itself
// could create that empty lock (exclusive create, then a swallowed
// write failure or a crash before the body landed). The lock now
// appears atomically complete (private temp file hard-linked into
// place), an unchanged empty/corrupt/oversized lock past the stale
// bound or a dead-pid lock past a minute is reclaimed, and a
// younger unproven lock refuses naming its exact shape, file and
// recovery. H54-8 setup reported success for a manifest that could
// never connect (no manifest_version 3, no nativeMessaging/tabs
// permission, no content script for the eight sites); the exact
// connecting shape is now validated before any write, naming the
// missing piece. Raw fs failures also gain code/innerStage/nextStep.
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setupExistingBrowser }
  from "../../src/browser/existing-browser-setup.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c55-setup-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}
const setupArgs = (dir, extra = {}) => ({
  env: { MAXROUTER_CONFIG_DIR: join(dir, "config") },
  home: join(dir, "home"), platform: process.platform,
  execPath: process.execPath, packageRoot: process.cwd(), ...extra
})
const capture = async (promise) => {
  try { await promise } catch (error) { return error }
  throw new Error("expected setup to refuse")
}
const ageFile = async (path, ageMs) => {
  const old = new Date(Date.now() - ageMs)
  await utimes(path, old, old)
}
const plantLock = async (dir, body, ageMs = 0) => {
  const config = join(dir, "config")
  await mkdir(config, { recursive: true })
  const lock = join(config, ".maxrouter-setup.lock")
  await writeFile(lock, body, { mode: 0o600 })
  if (ageMs) await ageFile(lock, ageMs)
  return { config, lock }
}
// Real temp homes run under the HOST platform: simulating
// "linux" on a Windows host made absoluteEnvPath refuse the
// drive-letter pin/home as a relative POSIX path before the
// setup logic under test ever ran (CI round 4: every setup
// test failed on windows-latest, Ubuntu green). Installed
// names follow the host: .bat wrapper plus the registry file
// on Windows, .sh wrapper elsewhere.
const installedFiles = process.platform === "win32"
  ? ["com.maxrouter.browser.json", "existing-browser.token",
      "maxrouter-existing-browser.reg", "maxrouter-native-host.bat"]
  : ["com.maxrouter.browser.json", "existing-browser.token",
      "maxrouter-native-host.sh"]

describe("H54-4 empty/corrupt setup lock never bricks setup", () => {
  test("aged empty, corrupt and oversized locks are reclaimed", async () => {
    for (const body of ["", "{not json", "x".repeat(5000),
      JSON.stringify({ pid: "soon", at: 1, token: "t" })]) {
      await withTemp(async (dir) => {
        const { config } = await plantLock(dir, body, 11 * 60_000)
        await setupExistingBrowser(setupArgs(dir))
        expect((await readdir(config)).sort()).toEqual(installedFiles)
      })
    }
  }, 30_000)

  test("young empty/corrupt lock refuses with exact recovery", async () => {
    for (const [body, shape] of [["", /empty/],
      ["{not json", /corrupt/]]) {
      await withTemp(async (dir) => {
        const { config } = await plantLock(dir, body)
        const error = await capture(setupExistingBrowser(setupArgs(dir)))
        expect(error.code).toBe("EXISTING_BROWSER_SETUP_BUSY")
        expect(error.innerStage).toBe("setup-lock")
        expect(error.message).toMatch(shape)
        expect(error.message).toContain(".maxrouter-setup.lock")
        expect(error.message).toMatch(/delete that one lock file/)
        expect(error.nextStep).toContain(".maxrouter-setup.lock")
        expect(await readdir(config)).toEqual([".maxrouter-setup.lock"])
      })
    }
  })

  test("dead-pid lock is reclaimed after a minute, precise before", async () => {
    const body = JSON.stringify({
      pid: 2_147_483_646, at: Date.now() - 2 * 60_000,
      token: "crashed" })
    await withTemp(async (dir) => {
      const { config } = await plantLock(dir, body, 2 * 60_000)
      await setupExistingBrowser(setupArgs(dir))
      expect((await readdir(config)).sort()).toEqual(installedFiles)
    })
    await withTemp(async (dir) => {
      await plantLock(dir, JSON.stringify({
        pid: 2_147_483_646, at: Date.now(), token: "crashed" }))
      const error = await capture(setupExistingBrowser(setupArgs(dir)))
      expect(error.innerStage).toBe("setup-lock")
      expect(error.message).toMatch(/no longer running/)
      expect(error.message).toMatch(/delete that one lock file/)
    })
  })

  test("live lock still blocks; symlink lock refused precisely", async () => {
    await withTemp(async (dir) => {
      const { config } = await plantLock(dir, JSON.stringify({
        pid: process.pid, at: Date.now(), token: "held" }))
      const error = await capture(setupExistingBrowser(setupArgs(dir)))
      expect(error.message).toContain("EXISTING_BROWSER_SETUP_BUSY")
      expect(error.message).toMatch(/already in progress/)
      expect(await readdir(config)).toEqual([".maxrouter-setup.lock"])
    })
    if (process.platform !== "win32") await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      const victim = join(dir, "victim.txt")
      await writeFile(victim, "victim\n")
      await symlink(victim, join(config, ".maxrouter-setup.lock"))
      const error = await capture(setupExistingBrowser(setupArgs(dir)))
      expect(error.innerStage).toBe("setup-lock")
      expect(error.message).toMatch(/symlink/)
      expect(await readFile(victim, "utf8")).toBe("victim\n")
    })
  })

  test("aged lock temp/quarantine leftovers are swept", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      for (const name of [".maxrouter-setup.lock.123.abcdef.tmp",
        ".maxrouter-setup.lock.abcdef.stale"]) {
        const leftover = join(config, name)
        await writeFile(leftover, "leftover\n", { mode: 0o600 })
        await ageFile(leftover, 11 * 60_000)
      }
      await setupExistingBrowser(setupArgs(dir))
      expect((await readdir(config)).sort()).toEqual(installedFiles)
    })
  })

  test("concurrent runs: one installs, no lock/temp left behind", async () => {
    await withTemp(async (dir) => {
      const results = await Promise.allSettled([
        setupExistingBrowser(setupArgs(dir)),
        setupExistingBrowser(setupArgs(dir)),
        setupExistingBrowser(setupArgs(dir))
      ])
      expect(results.filter((r) => r.status === "fulfilled").length)
        .toBe(1)
      for (const refused of results.filter(
        (r) => r.status === "rejected")) {
        expect(refused.reason.code).toBe("EXISTING_BROWSER_SETUP_BUSY")
        expect(refused.reason.innerStage).toBe("setup-lock")
      }
      expect((await readdir(join(dir, "config"))).sort())
        .toEqual(installedFiles)
    })
  })
})

const SITE_PATTERNS = [
  "https://duck.ai/*", "https://g4f.dev/*",
  "https://askai.free/*", "https://t3.chat/*",
  "https://gemmaai.online/*", "https://app.infinall.ai/*",
  "https://arena.ai/*", "https://chat.deepseek.com/*"
]
const validManifest = () => ({
  manifest_version: 3, name: "MaxRouter Existing Browser",
  version: "0.8", key: EXISTING_BROWSER_EXTENSION_KEY,
  background: { service_worker: "background.js" },
  action: { default_popup: "popup.html" },
  permissions: ["nativeMessaging", "tabs"],
  host_permissions: [...SITE_PATTERNS],
  content_scripts: [{ js: ["content.js"], matches: [...SITE_PATTERNS] }]
})
const fakePackage = async (dir, manifest, popup = "<html></html>\n") => {
  const root = join(dir, "pkg")
  await mkdir(join(root, "bin"), { recursive: true })
  await mkdir(join(root, "extension"), { recursive: true })
  await writeFile(join(root, "bin", "maxrouter-native-host.mjs"),
    "// native host\n")
  await writeFile(join(root, "extension", "manifest.json"),
    JSON.stringify(manifest))
  await writeFile(join(root, "extension", "background.js"), "// bg\n")
  await writeFile(join(root, "extension", "content.js"), "// cs\n")
  await writeFile(join(root, "extension", "popup.html"), popup)
  return root
}

describe("H54-8 never-connecting manifest never reports success", () => {
  test("each missing connecting piece is named, nothing written", async () => {
    const cases = [
      [(m) => { delete m.manifest_version }, /manifest_version 3/],
      [(m) => { m.manifest_version = 2 }, /manifest_version 3/],
      [(m) => { delete m.name }, /declare a name/],
      [(m) => { delete m.version }, /declare a version/],
      [(m) => { m.permissions = ["tabs"] }, /nativeMessaging permission/],
      [(m) => { m.permissions = ["nativeMessaging"] }, /tabs permission/],
      [(m) => { delete m.permissions }, /nativeMessaging permission/],
      [(m) => {
        m.host_permissions = SITE_PATTERNS.slice(1)
      }, /host permission for duck\.ai/],
      [(m) => { delete m.host_permissions },
        /host permission for duck\.ai/],
      [(m) => { delete m.background }, /background service worker/],
      [(m) => { delete m.action }, /popup \(action\.default_popup\)/],
      [(m) => { delete m.content_scripts }, /no content scripts/],
      [(m) => { m.content_scripts = [] }, /no content scripts/],
      [(m) => {
        m.content_scripts = [{ js: [], matches: SITE_PATTERNS }]
      }, /content script entry with no js/],
      [(m) => {
        m.content_scripts = [{ js: ["content.js"], matches: [] }]
      }, /content script entry with no matches/],
      [(m) => {
        m.content_scripts = [{ js: ["content.js"],
          matches: SITE_PATTERNS.slice(0, 7) }]
      }, /no content script matching chat\.deepseek\.com/]
    ]
    for (const [mutate, pattern] of cases) {
      await withTemp(async (dir) => {
        const manifest = validManifest()
        mutate(manifest)
        const packageRoot = await fakePackage(dir, manifest)
        const error = await capture(
          setupExistingBrowser(setupArgs(dir, { packageRoot })))
        expect(error.message).toMatch(pattern)
        expect(error.message).toContain("could never connect")
        expect(error.innerStage).toBe("setup-validate")
        expect(await readdir(dir)).toEqual(["pkg"])
      })
    }
  }, 30_000)

  test("popup referencing a missing script refuses precisely", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir, validManifest(),
        '<html><script src="popup.js"></script></html>\n')
      const error = await capture(
        setupExistingBrowser(setupArgs(dir, { packageRoot })))
      expect(error.message).toContain("extension/popup.js")
      expect(error.innerStage).toBe("setup-validate")
      expect(await readdir(dir)).toEqual(["pkg"])
    })
  })

  test("a complete connecting manifest still installs", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir, validManifest(),
        '<html><script src="popup.js"></script></html>\n')
      await writeFile(join(packageRoot, "extension", "popup.js"),
        "// popup\n")
      const result = await setupExistingBrowser(
        setupArgs(dir, { packageRoot }))
      expect(result.manifestPath).toContain("com.maxrouter.browser.json")
      expect((await readdir(join(dir, "config"))).sort())
        .toEqual(installedFiles)
    })
  })
})

describe("setup raw fs errors are precise", () => {
  test("config folder under a file names code/stage/next step", async () => {
    await withTemp(async (dir) => {
      const blocker = join(dir, "blocker")
      await writeFile(blocker, "not a folder\n")
      const error = await capture(setupExistingBrowser(setupArgs(dir, {
        env: { MAXROUTER_CONFIG_DIR: join(blocker, "config") }
      })))
      expect(error.code).toBe("EXISTING_BROWSER_HOST_PATH_INVALID")
      // mkdir under a regular file is ENOTDIR on POSIX; Windows
      // reports the same shape as ENOENT/EEXIST through libuv.
      // Either way the exact code is named, never swallowed.
      if (process.platform === "win32")
        expect(["ENOTDIR", "ENOENT", "EEXIST"]).toContain(error.fsCode)
      else expect(error.fsCode).toBe("ENOTDIR")
      expect(error.innerStage).toBe("setup-validate")
      expect(error.message).toContain(error.fsCode)
      expect(error.message).not.toContain(dir)
      expect(error.nextStep).toMatch(/run existing-browser setup again/)
    })
  })
})
