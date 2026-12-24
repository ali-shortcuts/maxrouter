import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, symlink, writeFile, mkdir, link, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { existingBrowserPaths, maxrouterHome } from "../../src/browser/existing-browser.mjs"
import { setupExistingBrowser } from "../../src/browser/existing-browser-setup.mjs"
import { existingBrowserNotSetUpGuidance } from "../../src/browser/existing-browser-guidance.mjs"
import { uninstallPlan } from "../../src/browser/uninstall.mjs"

describe("complete setup A", () => {
  test("M1 canonical home: USERPROFILE wins on win32, HOME on POSIX", () => {
    const env = { HOME: "/gitbash/home", USERPROFILE: "C:\\Users\\Ali" }
    expect(maxrouterHome(env, "win32")).toBe("C:\\Users\\Ali")
    expect(maxrouterHome(env, "linux")).toBe("/gitbash/home")
    const paths = existingBrowserPaths({ env: { HOME: "/home/ali" }, platform: "linux" })
    expect(paths.configDir).toBe("/home/ali/.local/share/maxrouter/config")
    expect(paths.dataDir).toBe("/home/ali/.local/share/maxrouter/browser")
    expect(paths.tokenFile)
      .toBe("/home/ali/.local/share/maxrouter/config/existing-browser.token")
  })
  test("path separators follow the platform parameter, not the host OS", () => {
    // Simulated win32 on any host: backslash joins, USERPROFILE home,
    // and a drive-letter path is absolute (host POSIX join/isAbsolute
    // previously refused or mangled both directions).
    const win = existingBrowserPaths({
      env: { HOME: "/gitbash/home", USERPROFILE: "C:\\Users\\Ali" },
      platform: "win32" })
    expect(win.configDir)
      .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter\\config")
    expect(win.dataDir)
      .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter\\browser")
    expect(win.tokenFile).toBe(
      "C:\\Users\\Ali\\.local\\share\\maxrouter\\config\\existing-browser.token")
    expect(win.ipcPath).toBe("\\\\.\\pipe\\maxrouter-existing-browser")
    // Pinned dirs are validated against the simulated platform too.
    const pinned = existingBrowserPaths({
      platform: "win32",
      env: { MAXROUTER_CONFIG_DIR: "D:\\mr\\config",
        MAXROUTER_BROWSER_DIR: "D:\\mr\\browser" } })
    expect(pinned.configDir).toBe("D:\\mr\\config")
    expect(pinned.tokenFile).toBe("D:\\mr\\config\\existing-browser.token")
    // A relative home is still refused under either simulation.
    expect(() => existingBrowserPaths({
      env: { USERPROFILE: "Users\\Ali" }, platform: "win32" }))
      .toThrow(/absolute path/)
    expect(() => existingBrowserPaths({
      env: { HOME: "home/ali" }, platform: "linux" }))
      .toThrow(/absolute path/)
    // Uninstall plan honours the same platform separators.
    expect(uninstallPlan({
      env: {}, home: "C:\\Users\\Ali", platform: "win32" }).root)
      .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter")
    expect(uninstallPlan({
      env: {}, home: "/home/ali", platform: "linux" }).root)
      .toBe("/home/ali/.local/share/maxrouter")
  })
  // Real temp homes below run under the HOST platform: simulating
  // "linux" with a real Windows temp home (C:\\...) is refused by
  // absoluteEnvPath, correctly -- absoluteness follows the platform
  // parameter. Simulated-platform shapes are covered above with
  // fake homes; real-filesystem behaviour is covered here per host.
  test("M15/M17 setup refuses symlinked ancestor and writes nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "mr-a-"))
    const real = join(root, "real"); await mkdir(real)
    const home = join(root, "home"); await symlink(real, home)
    await expect(setupExistingBrowser({ env: {}, home, platform: process.platform }))
      .rejects.toThrow(/symlink/)
  })
  test("M16 hardlinked target refused, other file intact", async () => {
    const home = await mkdtemp(join(tmpdir(), "mr-a-"))
    const cfg = join(home, ".local", "share", "maxrouter", "config")
    await mkdir(cfg, { recursive: true })
    const victim = join(home, "victim.txt"); await writeFile(victim, "keep me")
    await link(victim, join(cfg, "existing-browser.token"))
    await expect(setupExistingBrowser({ env: {}, home, platform: process.platform }))
      .rejects.toThrow(/symlink or not a regular file/)
    expect(await readFile(victim, "utf8")).toBe("keep me")
  })
  test("setup succeeds and ping command is paste-safe quoted", async () => {
    const home = await mkdtemp(join(tmpdir(), "mr-a-"))
    const result = await setupExistingBrowser({ env: {}, home, platform: process.platform })
    expect(result.pingCommand).toContain("'")
    expect(result.pingCommand).not.toContain('"')
    expect((await stat(result.manifestPath)).isFile()).toBe(true)
  })
  test("M18 guidance single-quotes helper path with $ and quote", () => {
    const text = existingBrowserNotSetUpGuidance({
      extensionFolder: "C:\\Users\\A$li\\extension",
      helperScript: "C:\\Users\\O'Brien$\\setup-windows.ps1" })
    expect(text).toContain("-File 'C:\\Users\\O''Brien$\\setup-windows.ps1'")
  })
  test("M19/M20 ps1 casing and config root", async () => {
    const ps1 = await readFile(new URL("../../scripts/setup-windows.ps1", import.meta.url), "utf8")
    expect(ps1).toContain("ToLowerInvariant()")
    expect(ps1).toContain(".local\\share\\maxrouter\\config")
    expect(ps1).not.toContain('".config\\maxrouter"')
    expect(ps1).toContain("playwright-core")
  })
})
