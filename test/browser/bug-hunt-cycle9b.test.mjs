// Bug hunt cycle 9 fixer 2: Q1 uninstall home-alias bypass and
// Q7 uninstall ownership proof. The PowerShell twin cannot execute
// in this Linux VM; its properties are pinned by structure
// assertions and its execution is honestly NOT_RUN here.
import { test, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink }
  from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir, hostname } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { uninstallPlan, runUninstall }
  from "../../src/browser/uninstall.mjs"
import {
  canonicalWindowsPath, ownedRootEvidence, ensureOwnedRootMarker
} from "../../src/browser/owned-root.mjs"
import { profilePath } from "../../src/browser/profiles.mjs"
import { canCreateSymlink } from "../symlink-probe.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle9b-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const marker = (kind) => JSON.stringify(
  { owner: "maxrouter", version: 1, kind })

test("Q1: alias spellings of home/root are refused like the plain path", () => {
  const winHome = "C:\\Users\\Ali"
  const aliases = [
    "\\\\?\\C:\\Users\\Ali", // extended-length home
    "\\\\?\\C:\\Users", // extended-length parent of home
    "\\\\?\\C:\\", // extended-length root
    "//?/C:/Users/Ali", // forward-slash extended-length
    "C:\\Users\\Ali.", // trailing dot stripped by Windows
    "C:\\Users\\Ali ", // trailing space stripped by Windows
    "C:\\Users\\.\\Ali",
    "\\\\localhost\\C$\\Users\\Ali", // admin share on this machine
    "\\\\127.0.0.1\\C$\\Users",
    "\\\\?\\UNC\\localhost\\C$\\Users\\Ali"
  ]
  for (const pin of aliases)
    expect(() => uninstallPlan({
      env: { MAXROUTER_BROWSER_DIR: pin, USERPROFILE: winHome },
      platform: "win32" })).toThrow(/UNINSTALL_UNSAFE_PIN/)
  // This machine's own hostname admin share folds too.
  expect(canonicalWindowsPath(
    `\\\\${hostname()}\\C$\\Users\\Ali`, { hostname: hostname() }))
    .toBe("C:\\Users\\Ali")
  // Device/stream forms are refused, never guessed.
  for (const pin of ["\\\\.\\C:\\Users\\Ali",
    "\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\Users\\Ali",
    "C:\\Users\\Ali::$DATA", "D:\\mr\\browser::$DATA"])
    expect(() => uninstallPlan({
      env: { MAXROUTER_BROWSER_DIR: pin, USERPROFILE: winHome },
      platform: "win32" })).toThrow(/UNINSTALL_UNSAFE_PIN/)
  // A legitimate extended-length pin is confined and planned in
  // its plain form.
  const plan = uninstallPlan({
    env: { MAXROUTER_BROWSER_DIR: "\\\\?\\D:\\maxrouter\\browser",
      USERPROFILE: winHome },
    platform: "win32" })
  expect(plan.removeDirs).toContain("D:\\maxrouter\\browser")
  expect(plan.removeDirs).toContain("D:\\maxrouter\\bug-monitor")
  // An extended-length home anchors the same default folders.
  const aliasedHome = uninstallPlan({
    env: { USERPROFILE: "\\\\?\\C:\\Users\\Ali" }, platform: "win32" })
  expect(aliasedHome.root)
    .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter")
})

test("Q1: filesystem alias (symlinked ancestor) to home is refused at preflight", async () => {
  if (!canCreateSymlink) return
  await withTemp(async (root) => {
    const home = join(root, "home")
    const documents = join(home, "Documents")
    await mkdir(documents, { recursive: true })
    await writeFile(join(documents, "keep.txt"), "keep me")
    // Pin reaches home itself through a symlinked ancestor: the
    // string is deep and confined, the realpath is home.
    const aliasParent = join(root, "alias")
    await symlink(root, aliasParent, "junction")
    const pin = join(aliasParent, "home")
    let failure
    try {
      await runUninstall({ confirm: true, home,
        env: { MAXROUTER_BROWSER_DIR: pin },
        platform: process.platform })
    } catch (error) { failure = error }
    expect(failure?.message).toContain("UNINSTALL_UNSAFE")
    expect(failure?.message).toContain("home folder itself")
    expect(await readFile(join(documents, "keep.txt"), "utf8"))
      .toBe("keep me")
  })
})

test("Q7: pinned Documents without ownership proof is refused, nothing deleted", async () => {
  await withTemp(async (root) => {
    const home = join(root, "home")
    const documents = join(home, "Documents")
    await mkdir(join(home, ".local", "share", "maxrouter"),
      { recursive: true })
    await mkdir(documents, { recursive: true })
    await writeFile(join(documents, "family-photo.jpg"), "photo")
    // Even a lone generic MaxRouter-ish file proves nothing.
    await writeFile(join(documents, "browser.json"), "{}")
    let failure
    try {
      await runUninstall({ confirm: true, home,
        env: { MAXROUTER_CONFIG_DIR: documents },
        platform: process.platform })
    } catch (error) { failure = error }
    expect(failure?.message).toContain("UNINSTALL_UNSAFE")
    expect(failure?.message).toContain("ownership proof")
    expect(failure?.message).toContain("Nothing was deleted")
    expect(existsSync(join(documents, "family-photo.jpg"))).toBe(true)
    // The default root was not half-deleted behind the refusal.
    expect(existsSync(join(home, ".local", "share", "maxrouter")))
      .toBe(true)
  })
})

test("Q7: marker, legacy evidence and empty pinned roots still uninstall", async () => {
  await withTemp(async (root) => {
    const home = join(root, "home")
    await mkdir(home, { recursive: true })
    const marked = join(root, "pinned", "browser")
    const legacyConfig = join(root, "elsewhere", "config")
    const legacyBrowser = join(root, "legacy", "browser")
    for (const dir of [marked, legacyConfig,
      join(legacyBrowser, "duckai",
        "11111111-1111-4111-8111-111111111111")])
      await mkdir(dir, { recursive: true })
    await writeFile(join(marked, ".maxrouter-owned.json"),
      marker("browser"))
    await writeFile(join(marked, "notes.txt"), "user note in owned root")
    // Legacy config: token + manifest, no marker.
    await writeFile(join(legacyConfig, "existing-browser.token"), "t")
    await writeFile(join(legacyConfig, "com.maxrouter.browser.json"),
      "{}")
    const done = await runUninstall({ confirm: true, home,
      env: { MAXROUTER_BROWSER_DIR: marked,
        MAXROUTER_CONFIG_DIR: legacyConfig },
      platform: process.platform })
    expect(done.removed).toContain(marked)
    expect(done.removed).toContain(legacyConfig)
    expect(existsSync(marked)).toBe(false)
    // Legacy browser root: site profile layout, no marker. The
    // bug-monitor sibling is absent here, which stays absent.
    const done2 = await runUninstall({ confirm: true, home,
      env: { MAXROUTER_BROWSER_DIR: legacyBrowser },
      platform: process.platform })
    expect(done2.removed).toContain(legacyBrowser)
    expect(existsSync(legacyBrowser)).toBe(false)
  })
})

test("Q7: mixed foreign contents defeat legacy evidence", async () => {
  await withTemp(async (root) => {
    const mixed = join(root, "mixed")
    await mkdir(mixed, { recursive: true })
    await writeFile(join(mixed, "existing-browser.token"), "t")
    await writeFile(join(mixed, "tax-return.pdf"), "foreign")
    const evidence = await ownedRootEvidence(mixed)
    expect(evidence.owned).toBe(false)
    expect(evidence.unknownCount).toBe(1)
  })
})

test("Q7: marker is stamped only into MaxRouter-shaped roots", async () => {
  await withTemp(async (root) => {
    const fresh = join(root, "fresh", "browser")
    await mkdir(fresh, { recursive: true })
    expect(await ensureOwnedRootMarker(fresh, "browser")).toBe(true)
    expect((await ownedRootEvidence(fresh)).via).toBe("marker")
    const foreign = join(root, "Documents")
    await mkdir(foreign, { recursive: true })
    await writeFile(join(foreign, "keep.txt"), "keep")
    expect(await ensureOwnedRootMarker(foreign, "browser")).toBe(false)
    expect(existsSync(join(foreign, ".maxrouter-owned.json")))
      .toBe(false)
    // profilePath stamps a fresh pinned root end to end.
    const pinned = join(root, "pinned-root")
    await profilePath("duckai",
      "22222222-2222-4222-8222-222222222222", { root: pinned })
    expect(existsSync(join(pinned, ".maxrouter-owned.json"))).toBe(true)
  })
})

test("Q1/Q7: PowerShell twin structure (execution NOT_RUN on Linux)", async () => {
  const ps1 = await readFile(
    join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
  expect(ps1).toContain("Get-CanonicalWindowsPath")
  expect(ps1).toContain("Get-FinalPath")
  expect(ps1).toContain("GetFinalPathNameByHandle")
  expect(ps1).toContain("Test-OwnedRoot")
  expect(ps1).toContain(".maxrouter-owned.json")
  expect(ps1).toContain("ownership proof")
  expect(ps1).toContain("path alias")
  expect(ps1).not.toContain("??")
  expect(ps1).not.toContain("&&")
  const setup = await readFile(
    join(repoRoot, "scripts", "setup-windows.ps1"), "utf8")
  expect(setup).toContain("Add-OwnedRootMarker")
})
