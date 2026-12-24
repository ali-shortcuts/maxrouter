// Capability probe for symlink tests.
//
// Symlink *refusal* logic is platform-independent, but creating a
// symlink on Windows needs a privilege (or Developer Mode) the CI
// runner may or may not grant. Blanket-skipping these tests on win32
// left the owner's platform with no proof; instead probe once and
// skip only when creation is genuinely impossible here. On POSIX
// this always succeeds.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync }
  from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

function probe() {
  let dir
  try {
    dir = mkdtempSync(join(tmpdir(), "maxrouter-symlink-probe-"))
    writeFileSync(join(dir, "target.txt"), "x")
    symlinkSync(join(dir, "target.txt"), join(dir, "file-link"))
    mkdirSync(join(dir, "target-dir"))
    // Junctions are the unprivileged directory-link form on Windows;
    // the type argument is ignored on POSIX.
    symlinkSync(join(dir, "target-dir"), join(dir, "dir-link"), "junction")
    return true
  } catch {
    return false
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
}

export const canCreateSymlink = probe()
