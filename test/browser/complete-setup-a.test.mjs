import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, symlink, writeFile, mkdir, link, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { existingBrowserPaths, maxrouterHome } from "../../src/browser/existing-browser.mjs"
import { setupExistingBrowser } from "../../src/browser/existing-browser-setup.mjs"
import { existingBrowserNotSetUpGuidance } from "../../src/browser/existing-browser-guidance.mjs"

describe("complete setup A", () => {
  test("M1 canonical home: USERPROFILE wins on win32, HOME on POSIX", () => {
    const env = { HOME: "/gitbash/home", USERPROFILE: "C:\\Users\\Ali" }
    expect(maxrouterHome(env, "win32")).toBe("C:\\Users\\Ali")
    expect(maxrouterHome(env, "linux")).toBe("/gitbash/home")
    const paths = existingBrowserPaths({ env: { HOME: "/home/ali" }, platform: "linux" })
    expect(paths.configDir).toBe("/home/ali/.local/share/maxrouter/config")
  })
  test("M15/M17 setup refuses symlinked ancestor and writes nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "mr-a-"))
    const real = join(root, "real"); await mkdir(real)
    const home = join(root, "home"); await symlink(real, home)
    await expect(setupExistingBrowser({ env: {}, home, platform: "linux" }))
      .rejects.toThrow(/symlink/)
  })
  test("M16 hardlinked target refused, other file intact", async () => {
    const home = await mkdtemp(join(tmpdir(), "mr-a-"))
    const cfg = join(home, ".local", "share", "maxrouter", "config")
    await mkdir(cfg, { recursive: true })
    const victim = join(home, "victim.txt"); await writeFile(victim, "keep me")
    await link(victim, join(cfg, "existing-browser.token"))
    await expect(setupExistingBrowser({ env: {}, home, platform: "linux" }))
      .rejects.toThrow(/symlink or not a regular file/)
    expect(await readFile(victim, "utf8")).toBe("keep me")
  })
  test("setup succeeds and ping command is paste-safe quoted", async () => {
    const home = await mkdtemp(join(tmpdir(), "mr-a-"))
    const result = await setupExistingBrowser({ env: {}, home, platform: "linux" })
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
