// Bug hunt cycle 65, fixer lane D regression (H63-9): uninstall
// ownership proof stopped two levels down. A pinned folder with
// strong legacy evidence at the top (config file pair, unique
// file) and a foreign file nested deeper
// (browser/<site>/family-photo.jpg, config/updates/foreign/,
// checkpoints/<site>/keep.txt) was judged MaxRouter-owned and
// recursively deleted, and the ownership marker was stamped over
// the same foreign contents. The proof now covers the whole tree
// recursive delete would remove; the only opaque subtrees are a
// site profile directory (<site>/<uuid>/, a Chromium
// user-data-dir) and a self-update rollback backup
// (updates/backup-<version>-.../). A valid marker stays
// whole-tree proof (it is stamped only into a full-tree-shaped
// root). The PowerShell twins mirror it (structure assertions;
// execution NOT_RUN on Linux).
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readFile, rm, symlink, writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runUninstall } from "../../src/browser/uninstall.mjs"
import {
  ensureOwnedRootMarker, ownedRootEvidence
} from "../../src/browser/owned-root.mjs"
import { canCreateSymlink } from "../symlink-probe.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle65d-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const put = async (path, body = "x") => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, body)
}
const configPair = async (dir) => {
  await put(join(dir, "config", "browser.json"), "{}")
  await put(join(dir, "config", "connections.json"), "{}")
}

describe("uninstall ownership proof covers the whole tree (H63-9)", () => {
  test("foreign file at browser/<site>/ defeats legacy evidence, "
    + "nothing deleted", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home")
      const pinned = join(root, "pinned-root")
      await mkdir(home, { recursive: true })
      await configPair(pinned)
      await put(join(pinned, "browser", "duckai", "family-photo.jpg"))
      const evidence = await ownedRootEvidence(pinned)
      expect(evidence.owned).toBe(false)
      expect(evidence.innerStage).toBe("ownership-proof-contents")
      expect(evidence.unknown)
        .toContain("browser/duckai/family-photo.jpg")
      expect(evidence.why).toContain("whole tree")
      let failure
      try {
        await runUninstall({ confirm: true, home,
          env: { MAXROUTER_BROWSER_DIR: pinned },
          platform: process.platform })
      } catch (error) { failure = error }
      expect(failure?.message).toContain("UNINSTALL_UNSAFE")
      expect(failure?.message)
        .toContain("innerStage=ownership-proof-contents")
      expect(failure?.message)
        .toContain("browser/duckai/family-photo.jpg")
      expect(failure?.message).toContain("next step")
      expect(failure?.message).toContain("Nothing was deleted")
      expect(existsSync(join(pinned, "browser", "duckai",
        "family-photo.jpg"))).toBe(true)
      expect(existsSync(join(pinned, "config", "browser.json")))
        .toBe(true)
    })
  })
  test("foreign nested folders/files at any depth defeat evidence",
    async () => {
      await withTemp(async (root) => {
        const cases = [
          ["config", "updates", "foreign", "keep.txt"],
          ["checkpoints", "duckai", "keep.txt"],
          ["bug-monitor", "config", "keep.txt"],
          ["arena-switch", "keep.txt"],
          ["config", "updates", "backup-notes", "keep.txt"],
          ["browser", "checkpoints", "duckai", "notes.txt"]
        ]
        for (const [index, rel] of cases.entries()) {
          const dir = join(root, `case-${index}`)
          await configPair(dir)
          await put(join(dir, ...rel))
          const evidence = await ownedRootEvidence(dir)
          expect(evidence.owned).toBe(false)
          expect(evidence.unknownCount).toBeGreaterThanOrEqual(1)
          expect(existsSync(join(dir, ...rel))).toBe(true)
        }
      })
    })
  test("marker is never stamped over foreign nested contents",
    async () => {
      await withTemp(async (root) => {
        const foreign = join(root, "foreign")
        await put(join(foreign, "browser", "duckai", "keep.txt"))
        await mkdir(join(foreign, "config"), { recursive: true })
        expect(await ensureOwnedRootMarker(foreign, "root"))
          .toBe(false)
        expect(existsSync(join(foreign, ".maxrouter-owned.json")))
          .toBe(false)
        const shaped = join(root, "shaped")
        await put(join(shaped, "browser", "duckai",
          "11111111-1111-4111-8111-111111111111", "Preferences"), "{}")
        await put(join(shaped, "config", "updates",
          "backup-0.7-2026-01-01-abcdef", "src", "x.mjs"))
        expect(await ensureOwnedRootMarker(shaped, "root")).toBe(true)
        expect((await ownedRootEvidence(shaped)).via).toBe("marker")
      })
    })
  test("legit legacy full tree still uninstalls", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home")
      const legacy = join(root, "legacy-root")
      await mkdir(home, { recursive: true })
      // Chromium profile subtree: arbitrary names are MaxRouter's.
      await put(join(legacy, "browser", "duckai",
        "11111111-1111-4111-8111-111111111111", "Default",
        "Preferences"), "{}")
      await put(join(legacy, "browser", "duckai",
        "mapping-profile.json"), "{}")
      await put(join(legacy, "browser", "checkpoints", "duckai",
        "22222222-2222-4222-8222-222222222222.json"), "{}")
      await put(join(legacy, "browser", "arena-switch",
        `${"a".repeat(64)}.json`), "{}")
      await configPair(legacy)
      await put(join(legacy, "config", "updates",
        "installed-files.json"), "{}")
      // Rollback backup subtree: a copy of the install tree.
      await put(join(legacy, "config", "updates",
        "backup-0.7-2026-01-01-abcdef", "src", "browser", "x.mjs"))
      await put(join(legacy, "bug-monitor", "maxrouter-bugs.jsonl"))
      await put(join(legacy, "bug-monitor", "duckai.jsonl"))
      expect(await ownedRootEvidence(legacy)).toEqual(
        { owned: true, via: "legacy-evidence", unknown: [] })
      const done = await runUninstall({ confirm: true, home,
        env: { MAXROUTER_BROWSER_DIR: legacy },
        platform: process.platform })
      expect(done.removed).toContain(legacy)
      expect(existsSync(legacy)).toBe(false)
    })
  })
  test("marked root stays whole-tree proof and uninstalls",
    async () => {
      await withTemp(async (root) => {
        const home = join(root, "home")
        const marked = join(root, "pinned", "browser")
        await mkdir(home, { recursive: true })
        await put(join(marked, ".maxrouter-owned.json"),
          JSON.stringify({ owner: "maxrouter", version: 1,
            kind: "browser" }))
        await put(join(marked, "notes.txt"),
          "user note in owned root")
        const done = await runUninstall({ confirm: true, home,
          env: { MAXROUTER_BROWSER_DIR: marked },
          platform: process.platform })
        expect(done.removed).toContain(marked)
        expect(existsSync(marked)).toBe(false)
      })
    })
  test("deep symlink in the proved tree defeats legacy evidence",
    async () => {
      if (!canCreateSymlink) return
      await withTemp(async (root) => {
        const dir = join(root, "linked")
        const outside = join(root, "outside.txt")
        await configPair(dir)
        await writeFile(outside, "outside")
        await mkdir(join(dir, "config", "updates"),
          { recursive: true })
        await symlink(outside,
          join(dir, "config", "updates", "installed-files.json"))
        const evidence = await ownedRootEvidence(dir)
        expect(evidence.owned).toBe(false)
        expect(evidence.unknown)
          .toContain("config/updates/installed-files.json")
        expect(await readFile(outside, "utf8")).toBe("outside")
      })
    })
  test("PowerShell twins mirror the full-tree rule (NOT_RUN here)",
    async () => {
      const ps1 = await readFile(
        join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
      expect(ps1).toContain("Test-TreeKnown")
      expect(ps1).toContain("H63-9")
      expect(ps1).toContain("innerStage=ownership-proof-contents")
      expect(ps1).toContain("arena-switch")
      expect(ps1).not.toContain("Test-KnownInnerEntry")
      expect(ps1).not.toContain("??")
      expect(ps1).not.toContain("&&")
      const setup = await readFile(
        join(repoRoot, "scripts", "setup-windows.ps1"), "utf8")
      expect(setup).toContain("Test-MaxRouterShapedTree")
      expect(setup).toContain("H63-9")
      expect(setup).not.toContain("??")
      expect(setup).not.toContain("&&")
    })
})
