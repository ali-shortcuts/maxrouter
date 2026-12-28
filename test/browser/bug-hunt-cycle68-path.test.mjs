// Bug hunt cycle 68 fixer lane C: H67-4 — canonicalWindowsPath
// erased a ".. " parent segment (the trailing-dot/space strip ran
// before dot-segment recognition, turning ".. " into ""), so path
// confinement judged a different folder than the one named: the
// pin "C:\Users\Ali\Sub\Deep\.. \.." names the home folder, but
// confinement saw "C:\Users\Ali\Sub". The PowerShell twin in
// scripts/uninstall-windows.ps1 carries the same fix; it cannot
// execute in this Linux VM, so its properties are pinned by
// structure assertions and its execution is honestly NOT_RUN here.
import { test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { uninstallPlan } from "../../src/browser/uninstall.mjs"
import {
  canonicalWindowsPath, foldersBelowFilesystemRoot
} from "../../src/browser/owned-root.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const winHome = "C:\\Users\\Ali"

test("H67-4: '.. ' is the parent segment, never erased", () => {
  // The proven pin: two parent steps from Deep land on home.
  expect(canonicalWindowsPath("C:\\Users\\Ali\\Sub\\Deep\\.. \\.."))
    .toBe(winHome)
  expect(canonicalWindowsPath("C:\\Users\\Ali\\Sub\\Deep\\..  \\.. "))
    .toBe(winHome)
  expect(canonicalWindowsPath("C:\\Users\\Ali\\Sub\\.. \\Deep"))
    .toBe("C:\\Users\\Ali\\Deep")
  // ". " is the current-folder segment.
  expect(canonicalWindowsPath("C:\\Users\\Ali\\Sub\\. \\Deep"))
    .toBe("C:\\Users\\Ali\\Sub\\Deep")
  // A parent step at the root stays at the root.
  expect(canonicalWindowsPath("C:\\.. \\Users\\Ali")).toBe(winHome)
  expect(foldersBelowFilesystemRoot(
    "C:\\Users\\Ali\\Sub\\Deep\\.. \\..", "win32")).toBe(2)
})

test("H67-4: ambiguous all-dots/spaces segments refuse, not erase", () => {
  for (const pin of [
    "C:\\Users\\Ali\\Sub\\Deep\\.. .\\..",
    "C:\\Users\\Ali\\...\\Sub",
    "C:\\Users\\Ali\\Sub\\. .\\Deep",
    "C:\\Users\\Ali\\Sub\\   \\Deep",
    "\\\\server\\.. \\evil",
    "\\\\.. \\share\\evil"
  ]) {
    expect(canonicalWindowsPath(pin)).toBeNull()
    expect(foldersBelowFilesystemRoot(pin, "win32")).toBeNull()
  }
})

test("H67-4: legitimate trailing dot/space names still fold", () => {
  expect(canonicalWindowsPath("C:\\Users\\Ali. \\Sub "))
    .toBe("C:\\Users\\Ali\\Sub")
  expect(canonicalWindowsPath("C:\\Users\\.hidden.\\..foo "))
    .toBe("C:\\Users\\.hidden\\..foo")
  expect(canonicalWindowsPath("D:\\maxrouter\\browser"))
    .toBe("D:\\maxrouter\\browser")
  // The UNC server/share head folds the same way, so admin-share
  // spellings with a trailing dot/space reach the drive form.
  expect(canonicalWindowsPath("\\\\localhost.\\C$\\Users\\Ali"))
    .toBe(winHome)
  expect(canonicalWindowsPath("\\\\localhost\\C$ \\Users\\Ali"))
    .toBe(winHome)
  expect(canonicalWindowsPath("\\\\server\\share.. \\evil"))
    .toBe("\\\\server\\share\\evil")
})

test("H67-4: uninstall confinement refuses the home pin spelled with '.. '", () => {
  for (const pin of [
    "C:\\Users\\Ali\\Sub\\Deep\\.. \\..",
    "C:\\Users\\Ali\\Sub\\.. ",
    "\\\\localhost.\\C$\\Users\\Ali",
    "\\\\localhost\\C$ \\Users\\Ali"
  ])
    expect(() => uninstallPlan({
      env: { MAXROUTER_BROWSER_DIR: pin, USERPROFILE: winHome },
      platform: "win32" })).toThrow(/UNINSTALL_UNSAFE_PIN/)
  // Ambiguous dot/space segments refuse with the exact stage.
  expect(() => uninstallPlan({
    env: {
      MAXROUTER_BROWSER_DIR: "C:\\Users\\Ali\\Sub\\Deep\\.. .\\..",
      USERPROFILE: winHome
    },
    platform: "win32" }))
    .toThrow(/innerStage=uninstall-pin-unfoldable/)
  // A legitimate deeper pin with trailing dot/space segments is
  // still confined and planned in its plain form.
  const plan = uninstallPlan({
    env: {
      MAXROUTER_BROWSER_DIR: "D:\\maxrouter. \\browser ",
      USERPROFILE: winHome
    },
    platform: "win32" })
  expect(plan.removeDirs).toContain("D:\\maxrouter\\browser")
})

test("H67-4: PowerShell twin carries the same fix (execution NOT_RUN)", async () => {
  const ps = await readFile(
    join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
  // Dot segments recognised with only trailing spaces removed,
  // before the trailing-dot/space strip.
  expect(ps).toContain('$dotForm = $raw -replace " +$", ""')
  expect(ps).toContain('if ($dotForm -eq "..")')
  // An all-dots/spaces segment refuses instead of being erased.
  expect(ps).toContain('if ($segment -eq "") { return $null }')
  expect(ps).not.toContain('if ($segment -eq "") { continue }')
  // UNC server/share head folds trailing dots/spaces too.
  expect(ps).toContain('$server = $rawServer -replace "[. ]+$", ""')
  expect(ps).toContain('$shareName = $rawShare -replace "[. ]+$", ""')
  // Refusals name the exact stage.
  expect(ps).toContain("innerStage=uninstall-pin-unfoldable")
  expect(ps).toContain("innerStage=uninstall-home-unfoldable")
})
