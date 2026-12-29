// Bug-hunt cycle 82, fixer lane C regression (H81-2, H81-3).
//
// H81-2: uninstall preflight canonicalized only the folders it
// deletes; the Linux/macOS native-host manifest copies were checked
// with lstat on the final component only, so a symlinked
// NativeMessagingHosts (or google-chrome / Library ancestor) below
// home redirected the delete into a foreign folder and removed a
// foreign com.maxrouter.browser.json there. A manifest copy is now
// deleted only at its expected canonical location below the
// canonical home; a redirected one refuses the whole uninstall
// before anything is deleted.
//
// H81-3: setup pin validation refused root/shallow/home pins but
// accepted a pin that is a parent folder of a default MaxRouter
// folder (for example MAXROUTER_CONFIG_DIR=~/.config, parent of
// ~/.config/maxrouter and of the manifest copies). Setup then
// tightened that shared parent to 0700 and installed the token
// there, while uninstall refuses exactly that pin, stranding the
// token. Setup now refuses parent-of-default pins for both pin
// names, before any write or chmod, mirroring uninstall.
//
// PowerShell twins: setup-windows.ps1 delegates pin validation to
// the JS setup it invokes (scripts/setup-existing-browser.mjs), so
// the H81-3 refusal covers that route with no PS change; Windows
// has no manifest copy file (registry instead) and
// uninstall-windows.ps1 already refuses reparse-point ancestors.
// PowerShell execution is NOT_RUN on this Linux host; the twin
// properties are pinned by structure assertions only.
import { describe, expect, test } from "bun:test"
import {
  chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink,
  writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { runUninstall, uninstallPlan }
  from "../../src/browser/uninstall.mjs"
import { setupExistingBrowser }
  from "../../src/browser/existing-browser-setup.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)),
  "..", "..")
const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c82c-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}
const capture = async (promise) => {
  try { await promise } catch (error) { return error }
  throw new Error("expected a refusal")
}
const MANIFEST = "com.maxrouter.browser.json"

describe("H81-2 uninstall never deletes through a symlinked "
  + "manifest ancestor", () => {
  test.skipIf(process.platform === "win32" || !canCreateSymlink)(
    "symlinked NativeMessagingHosts refuses, foreign file and "
    + "default root intact", async () => {
      await withTemp(async (dir) => {
        const home = join(dir, "home")
        const victim = join(dir, "victim")
        await mkdir(join(home, ".config", "google-chrome"),
          { recursive: true })
        await mkdir(join(home, ".local", "share", "maxrouter"),
          { recursive: true })
        await writeFile(join(home, ".local", "share", "maxrouter",
          "keep.txt"), "installed\n")
        await mkdir(victim, { recursive: true })
        await writeFile(join(victim, MANIFEST), "FOREIGN-CONTENT")
        await writeFile(join(victim, "keep.txt"), "keep")
        await symlink(victim, join(home, ".config", "google-chrome",
          "NativeMessagingHosts"), "junction")
        const error = await capture(runUninstall(
          { confirm: true, env: {}, home, platform: "linux" }))
        expect(error.message).toContain("UNINSTALL_UNSAFE")
        expect(error.message)
          .toContain("innerStage=uninstall-preflight-alias")
        expect(error.message).toContain("Nothing was deleted")
        // The foreign manifest and its neighbour survive, and the
        // refusal is preflight: the default root is untouched too.
        expect(await readFile(join(victim, MANIFEST), "utf8"))
          .toBe("FOREIGN-CONTENT")
        expect(await readFile(join(victim, "keep.txt"), "utf8"))
          .toBe("keep")
        expect(existsSync(join(home, ".local", "share", "maxrouter",
          "keep.txt"))).toBe(true)
      })
    })

  test.skipIf(process.platform === "win32" || !canCreateSymlink)(
    "symlinked google-chrome ancestor and darwin Library ancestor "
    + "refuse the same way", async () => {
      await withTemp(async (dir) => {
        const home = join(dir, "home")
        const victim = join(dir, "victim")
        await mkdir(join(home, ".config"), { recursive: true })
        await mkdir(join(victim, "NativeMessagingHosts"),
          { recursive: true })
        await writeFile(join(victim, "NativeMessagingHosts",
          MANIFEST), "FOREIGN-CONTENT")
        await symlink(victim, join(home, ".config", "google-chrome"),
          "junction")
        const error = await capture(runUninstall(
          { confirm: true, env: {}, home, platform: "linux" }))
        expect(error.message).toContain("UNINSTALL_UNSAFE")
        expect(error.message)
          .toContain("innerStage=uninstall-preflight-alias")
        expect(await readFile(join(victim, "NativeMessagingHosts",
          MANIFEST), "utf8")).toBe("FOREIGN-CONTENT")
      })
      await withTemp(async (dir) => {
        const home = join(dir, "home")
        const victim = join(dir, "victim")
        const chromeDir = join(home, "Library", "Application Support",
          "Google", "Chrome")
        await mkdir(chromeDir, { recursive: true })
        await mkdir(victim, { recursive: true })
        await writeFile(join(victim, MANIFEST), "FOREIGN-CONTENT")
        await symlink(victim, join(chromeDir, "NativeMessagingHosts"),
          "junction")
        const error = await capture(runUninstall(
          { confirm: true, env: {}, home, platform: "darwin" }))
        expect(error.message).toContain("UNINSTALL_UNSAFE")
        expect(error.message)
          .toContain("innerStage=uninstall-preflight-alias")
        expect(await readFile(join(victim, MANIFEST), "utf8"))
          .toBe("FOREIGN-CONTENT")
      })
    })

  // Manifest copies are a Linux/macOS shape; Windows registers
  // the manifest in the registry and has no copy to delete.
  test.skipIf(process.platform === "win32")(
    "manifest at its expected location is still deleted, "
    + "including through a symlinked home itself", async () => {
    await withTemp(async (dir) => {
      const home = join(dir, "home")
      const manifestDir = join(home, ".config", "google-chrome",
        "NativeMessagingHosts")
      await mkdir(manifestDir, { recursive: true })
      await mkdir(join(home, ".local", "share", "maxrouter"),
        { recursive: true })
      await writeFile(join(manifestDir, MANIFEST), "{}\n")
      const done = await runUninstall(
        { confirm: true, env: {}, home, platform: "linux" })
      expect(done.removed).toContain(join(manifestDir, MANIFEST))
      expect(existsSync(join(manifestDir, MANIFEST))).toBe(false)
      expect(existsSync(join(home, ".local", "share", "maxrouter")))
        .toBe(false)
    })
    if (!canCreateSymlink) return
    await withTemp(async (dir) => {
      // Only the home folder itself is aliased: canonical home
      // anchors the expected location, so this stays deletable.
      const realHome = join(dir, "real-home")
      const manifestDir = join(realHome, ".config", "google-chrome",
        "NativeMessagingHosts")
      await mkdir(manifestDir, { recursive: true })
      await writeFile(join(manifestDir, MANIFEST), "{}\n")
      const linkHome = join(dir, "link-home")
      await symlink(realHome, linkHome, "junction")
      const done = await runUninstall(
        { confirm: true, env: {}, home: linkHome, platform: "linux" })
      expect(done.removed.length).toBeGreaterThan(0)
      expect(existsSync(join(manifestDir, MANIFEST))).toBe(false)
    })
  })
})

const SITE_PATTERNS = [
  "https://duck.ai/*", "https://g4f.dev/*",
  "https://askai.free/*", "https://t3.chat/*",
  "https://gemmaai.online/*", "https://app.infinall.ai/*",
  "https://arena.ai/*", "https://chat.deepseek.com/*"
]
const fakePackage = async (dir) => {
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
      host_permissions: [...SITE_PATTERNS],
      content_scripts: [{ js: ["content.js"],
        matches: [...SITE_PATTERNS] }]
    }))
  await writeFile(join(root, "extension", "background.js"), "// bg\n")
  await writeFile(join(root, "extension", "content.js"), "// cs\n")
  await writeFile(join(root, "extension", "popup.html"),
    '<script src="popup.js"></script>\n')
  await writeFile(join(root, "extension", "popup.js"), "// popup\n")
  return root
}

describe("H81-3 setup refuses parent-of-default pins", () => {
  test("MAXROUTER_CONFIG_DIR=~/.config refuses before chmod or "
    + "token write, matching uninstall", async () => {
    await withTemp(async (dir) => {
      const home = join(dir, "home")
      const pin = join(home, ".config")
      await mkdir(pin, { recursive: true })
      await writeFile(join(pin, "keep.txt"), "shared\n")
      await chmod(pin, 0o755)
      const packageRoot = await fakePackage(dir)
      // Host platform over the real temp home: simulating
      // "linux" on Windows refused the drive-letter pin as a
      // relative POSIX path before pin validation ran.
      const error = await capture(setupExistingBrowser({
        env: { MAXROUTER_CONFIG_DIR: pin }, home,
        platform: process.platform,
        execPath: process.execPath, packageRoot
      }))
      expect(error.code).toBe("EXISTING_BROWSER_HOST_PATH_INVALID")
      expect(error.innerStage).toBe("setup-validate")
      expect(error.message).toContain("MAXROUTER_CONFIG_DIR")
      expect(error.message)
        .toContain("parent folder of a default MaxRouter folder")
      expect(error.message).toContain("Nothing was written")
      expect(error.message).not.toContain(pin)
      expect(error.nextStep).toContain("setup again")
      // No 0700 tightening of the shared parent, no token stranded.
      // (Windows synthesizes mode bits; the chmod is POSIX-only.)
      if (process.platform !== "win32")
        expect((await stat(pin)).mode & 0o777).toBe(0o755)
      expect(existsSync(join(pin, "existing-browser.token")))
        .toBe(false)
      expect(await readFile(join(pin, "keep.txt"), "utf8"))
        .toBe("shared\n")
      // Parity: uninstall refuses the same pin, which is exactly
      // why setup must never install into it.
      expect(() => uninstallPlan({
        env: { MAXROUTER_CONFIG_DIR: pin }, home,
        platform: process.platform
      })).toThrow("UNINSTALL_UNSAFE_PIN")
    })
  })

  test("every parent-of-default spelling refuses for both pins, "
    + "all platforms", async () => {
    await withTemp(async (dir) => {
      const home = join(dir, "home")
      const packageRoot = await fakePackage(dir)
      // Parents of a default folder under the HOST platform over
      // the real temp home (simulating linux on Windows refused
      // the drive-letter pin before pin validation). The
      // manifest-copy parents exist only off Windows.
      const hostParents = [
        join(home, ".local"),
        join(home, ".local", "share"),
        join(home, ".config"),
        ...(process.platform === "win32" ? [] : [
          join(home, ".config", "google-chrome"),
          join(home, ".config", "microsoft-edge",
            "NativeMessagingHosts")]),
        // Dot-segment spelling of the same parent folder.
        join(home, "elsewhere", "..", ".config")
      ]
      for (const pin of hostParents) {
        const error = await capture(setupExistingBrowser({
          env: { MAXROUTER_CONFIG_DIR: pin }, home,
          platform: process.platform,
          execPath: process.execPath, packageRoot
        }))
        expect(error.innerStage).toBe("setup-validate")
        expect(error.message)
          .toContain("parent folder of a default MaxRouter folder")
        expect(error.message).not.toContain(pin)
      }
      // The browser pin is refused the same way, and the valid
      // config pin beside it receives nothing.
      const config = join(dir, "config")
      const browserError = await capture(setupExistingBrowser({
        env: { MAXROUTER_CONFIG_DIR: config,
          MAXROUTER_BROWSER_DIR: join(home, ".config") },
        home, platform: process.platform,
        execPath: process.execPath, packageRoot
      }))
      expect(browserError.message).toContain("MAXROUTER_BROWSER_DIR")
      expect(browserError.innerStage).toBe("setup-validate")
      expect(existsSync(config)).toBe(false)
      // Simulated darwin manifest parents and win32 parents
      // (case-folded) refuse before any write as well.
      // Simulated darwin needs a POSIX-shaped home, so it runs
      // only off Windows; simulated win32 is exact everywhere.
      for (const [platform, pinHome, pin] of [
        ...(process.platform === "win32" ? [] : [
          ["darwin", home, join(home, "Library",
            "Application Support", "Google", "Chrome")],
          ["darwin", home, join(home, "Library")]]),
        ["win32", "C:\\Users\\ali", "C:\\Users\\ali\\.config"],
        ["win32", "C:\\Users\\ali", "C:\\USERS\\ALI\\.LOCAL\\SHARE"]
      ]) {
        const error = await capture(setupExistingBrowser({
          env: { MAXROUTER_CONFIG_DIR: pin }, home: pinHome,
          platform, execPath: process.execPath, packageRoot
        }))
        expect(error.innerStage).toBe("setup-validate")
        expect(error.message)
          .toContain("parent folder of a default MaxRouter folder")
        expect(error.message).not.toContain(pin)
      }
    })
  })

  test("a pin naming a default folder itself still installs and "
    + "stays uninstallable", async () => {
    await withTemp(async (dir) => {
      const home = join(dir, "home")
      const pin = join(home, ".config", "maxrouter")
      const packageRoot = await fakePackage(dir)
      const result = await setupExistingBrowser({
        env: { MAXROUTER_CONFIG_DIR: pin }, home,
        platform: process.platform,
        execPath: process.execPath, packageRoot
      })
      expect(existsSync(join(pin, "existing-browser.token")))
        .toBe(true)
      expect((await lstat(pin)).isDirectory()).toBe(true)
      expect(result.manifestPath).toBe(join(pin, MANIFEST))
      // Uninstall accepts exactly this pin (no stranded token).
      const plan = uninstallPlan({
        env: { MAXROUTER_CONFIG_DIR: pin }, home,
        platform: process.platform
      })
      expect(plan.removeDirs).toContain(pin)
    })
  })

  test("PowerShell twins carry the same refusals by delegation "
    + "and ancestor check (execution NOT_RUN on Linux)", async () => {
    const setupPs = await readFile(
      join(repoRoot, "scripts", "setup-windows.ps1"), "utf8")
    // Pin validation lives in the JS setup the script invokes and
    // the script stops when it refuses, before stamping a marker.
    expect(setupPs).toContain("setup-existing-browser.mjs")
    expect(setupPs).toContain("Setup did not finish")
    const uninstallPs = await readFile(
      join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
    expect(uninstallPs).toContain("ancestor $ancestor is a "
      + "junction or symlink (reparse point)")
  })
})
