// Bug hunt cycle 51, H49-4: uninstall delete preflight recounted
// depth by splitting the whole canonical path, so the drive letter
// ("C:" + "evil" = 2) and the UNC server/share ("server" + "share"
// + "evil" = 3) counted as folders. A deep-looking pin whose
// junction/subst/8.3 alias resolves to C:\evil or
// \\server\share\evil therefore passed the shallow check that the
// plan-time pin confinement (which slices the root off first)
// would have refused, and recursive delete ran on a shallow
// folder. Depth must count only folders below the filesystem
// root: the drive root, or the UNC share root, is not a folder.
// The PowerShell twin cannot execute on Linux (NOT_RUN); its
// final-path depth count is pinned by structure assertions.
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readFile, rm, symlink, writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runUninstall, uninstallPlan }
  from "../../src/browser/uninstall.mjs"
import { foldersBelowFilesystemRoot }
  from "../../src/browser/owned-root.mjs"
import { canCreateSymlink } from "../symlink-probe.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c51-uninstall-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}

describe("H49-4 folders below the filesystem root", () => {
  test("drive letter and UNC share are not folders", () => {
    const win = (value) => foldersBelowFilesystemRoot(value, "win32")
    // Shallow: root itself and one folder below it, every spelling.
    expect(win("C:\\")).toBe(0)
    expect(win("C:\\evil")).toBe(1)
    expect(win("c:\\evil\\")).toBe(1)
    expect(win("\\\\server\\share")).toBe(0)
    expect(win("\\\\server\\share\\")).toBe(0)
    expect(win("\\\\server\\share\\evil")).toBe(1)
    // Alias spellings fold before counting (Q1 canonical forms).
    expect(win("\\\\?\\C:\\evil")).toBe(1)
    expect(win("\\\\?\\UNC\\server\\share\\evil")).toBe(1)
    expect(win("\\\\localhost\\C$\\evil")).toBe(1)
    expect(win("C:\\evil.\\")).toBe(1)
    // Legit deep MaxRouter roots keep their depth.
    expect(win("D:\\maxrouter\\browser")).toBe(2)
    expect(win("C:\\Users\\Ali\\.local\\share\\maxrouter")).toBe(5)
    expect(win("\\\\server\\share\\maxrouter\\browser")).toBe(2)
    // Not plain fully qualified folders: no depth is provable.
    expect(win("\\\\.\\C:\\evil")).toBeNull()
    expect(win("\\\\?\\GLOBALROOT\\evil")).toBeNull()
    expect(win("C:\\evil::$DATA")).toBeNull()
    expect(win("\\evil\\browser")).toBeNull()
    expect(win("C:evil\\browser")).toBeNull()
    expect(win("evil\\browser")).toBeNull()
  })

  test("POSIX depth counts folders below / only", () => {
    expect(foldersBelowFilesystemRoot("/", "linux")).toBe(0)
    expect(foldersBelowFilesystemRoot("/evil", "linux")).toBe(1)
    expect(foldersBelowFilesystemRoot("/home/ali/maxrouter", "linux"))
      .toBe(3)
    expect(foldersBelowFilesystemRoot("relative/path", "linux")).toBeNull()
  })

  test("plan-time pins: shallow drive/UNC refused, deep accepted", () => {
    const env = { USERPROFILE: "C:\\Users\\Ali" }
    for (const pin of ["C:\\evil", "\\\\server\\share\\evil",
      "\\\\?\\C:\\evil", "\\\\localhost\\C$\\evil"])
      expect(() => uninstallPlan({
        env: { ...env, MAXROUTER_CONFIG_DIR: pin }, platform: "win32" }))
        .toThrow(/UNINSTALL_UNSAFE_PIN.*shallow.*innerStage=uninstall-pin-shallow/s)
    const plan = uninstallPlan({
      env: { ...env,
        MAXROUTER_BROWSER_DIR: "\\\\server\\share\\maxrouter\\browser",
        MAXROUTER_CONFIG_DIR: "D:\\maxrouter\\config" },
      platform: "win32" })
    expect(plan.removeDirs)
      .toContain("\\\\server\\share\\maxrouter\\browser")
    expect(plan.removeDirs).toContain("D:\\maxrouter\\config")
  })

  test("preflight alias refusal names stage, deletes nothing",
    async () => {
      if (!canCreateSymlink) return
      await withTemp(async (root) => {
        // A deep-looking pin whose ancestor alias resolves onto
        // the home folder: string confinement passes, filesystem
        // preflight must refuse before any delete. The shallow
        // drive/UNC form of the same alias (C:\\evil,
        // \\\\server\\share\\evil) cannot exist on this Linux
        // host, so its depth proof is the helper test above plus
        // the PowerShell structure pin below.
        const home = join(root, "home")
        await mkdir(join(home, ".local", "share", "maxrouter"),
          { recursive: true })
        await symlink(root, join(root, "alias"), "junction")
        let failure
        try {
          await runUninstall({ confirm: true, home,
            platform: process.platform,
            env: { MAXROUTER_CONFIG_DIR: join(root, "alias", "home") } })
        } catch (error) { failure = error }
        expect(failure?.message).toContain("UNINSTALL_UNSAFE")
        expect(failure?.message).toContain("home folder itself")
        expect(failure?.message)
          .toContain("innerStage=uninstall-preflight-alias")
        expect(failure?.message).toContain("Nothing was deleted")
        expect(existsSync(join(home, ".local", "share", "maxrouter")))
          .toBe(true)
      })
    }, 30_000)

  test("legit deep owned pinned root still uninstalls", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home")
      const pinned = join(root, "pinned", "config")
      await mkdir(join(home, ".local", "share", "maxrouter"),
        { recursive: true })
      await mkdir(pinned, { recursive: true })
      await writeFile(join(pinned, ".maxrouter-owned.json"),
        JSON.stringify({ owner: "maxrouter", version: 1, kind: "config" }))
      const done = await runUninstall({ confirm: true, home,
        platform: process.platform,
        env: { MAXROUTER_CONFIG_DIR: pinned } })
      expect(done.removed).toContain(pinned)
      expect(existsSync(pinned)).toBe(false)
    })
  }, 30_000)

  test("PowerShell twin counts below the root (execution NOT_RUN)",
    async () => {
      const ps1 = await readFile(
        join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
      // Final-path preflight slices the drive/UNC root off before
      // counting, never splits the whole path (H49-4).
      expect(ps1).toContain("$final.Substring($finalRoot.Length)")
      expect(ps1).toContain("innerStage=uninstall-preflight-shallow-alias")
      expect(ps1).toContain("innerStage=uninstall-pin-shallow")
      expect(ps1).not.toContain("$final -split")
    })
})
