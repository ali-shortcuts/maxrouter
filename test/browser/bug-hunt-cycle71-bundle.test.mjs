// Cycle 71 lane A (data loss): H70-1 default bundle target must
// never silently overwrite an existing non-bundle file; H70-2 an
// --out parent directory swapped during collection must not escape
// the protected-target check onto a live config file; H70-3 a
// diagnostics siteId of maxrouter-bugs must never overwrite the
// bug-monitor timeline.
import { test, expect } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink,
  writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BUG_BUNDLE_FILENAME, BUG_BUNDLE_SCHEMA, writeBugBundle }
  from "../../src/browser/bug-bundle.mjs"
import { bugMonitorPaths } from "../../src/browser/bug-monitor.mjs"
import { appendDiagnosticsLog, diagnosticsLogPath }
  from "../../src/browser/diagnostics.mjs"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c71-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const fakeDoctor = async () => ({ ok: true, checks: [], sites: [] })

test("H70-1: default bundle target refuses an existing non-bundle file untouched", async () => {
  await withRoot(async (root) => {
    const dir = join(root, "diagnostics")
    await mkdir(dir, { recursive: true })
    const target = join(dir, BUG_BUNDLE_FILENAME)
    await writeFile(target, "owner notes, not a bundle\n")
    const error = await writeBugBundle({ root, doctor: fakeDoctor })
      .then(() => null, (e) => e)
    expect(error?.message).toContain("BROWSER_BUG_MONITOR_TARGET_REFUSED")
    expect(error?.message).toContain("innerStage=bundle-out-existing-file-check")
    expect(error?.message).toContain("Next step:")
    expect(await readFile(target, "utf8")).toBe("owner notes, not a bundle\n")
  })
})

test("H70-1: default target still replaces a genuine previous bundle and an empty file", async () => {
  await withRoot(async (root) => {
    const first = await writeBugBundle({ root, doctor: fakeDoctor })
    const second = await writeBugBundle({ root, doctor: fakeDoctor })
    expect(second.path).toBe(first.path)
    expect(JSON.parse(await readFile(second.path, "utf8")).schema)
      .toBe(BUG_BUNDLE_SCHEMA)
    await writeFile(second.path, "")
    const third = await writeBugBundle({ root, doctor: fakeDoctor })
    expect(JSON.parse(await readFile(third.path, "utf8")).schema)
      .toBe(BUG_BUNDLE_SCHEMA)
  })
})

test("H70-2: --out parent swapped for the config dir during collection is refused, live config intact", async () => {
  await withRoot(async (root) => {
    const config = join(root, "config")
    await mkdir(config, { recursive: true })
    // No browser.json yet (first run): nothing for the existing-file
    // check to catch if the swapped parent escapes the protected check.
    const swapDir = join(root, "swap")
    await mkdir(swapDir)
    // Doctor runs during collection, after the initial target
    // checks: swap the --out parent for a symlink into config/.
    const swappingDoctor = async () => {
      await rename(swapDir, join(root, "swap-orig"))
      await symlink(config, swapDir)
      return { ok: true, checks: [], sites: [] }
    }
    const error = await writeBugBundle({ root, doctor: swappingDoctor,
      out: join(swapDir, "browser.json") }).then(() => null, (e) => e)
    expect(error?.message).toContain("BROWSER_BUG_MONITOR_TARGET_REFUSED")
    expect(error?.message).toContain("innerStage=")
    expect(error?.message).toContain("Next step:")
    // The bundle was not written as the live config, and no bundle
    // temp file was written into the config directory either.
    expect(await readdir(config)).toEqual([])
  })
})

test("H70-2: --out parent swapped for another plain directory is refused by identity", async () => {
  await withRoot(async (root) => {
    const other = join(root, "other")
    await mkdir(other)
    const swapDir = join(root, "swap")
    await mkdir(swapDir)
    const swappingDoctor = async () => {
      await rename(swapDir, join(root, "swap-orig"))
      await symlink(other, swapDir)
      return { ok: true, checks: [], sites: [] }
    }
    const error = await writeBugBundle({ root, doctor: swappingDoctor,
      out: join(swapDir, "chosen.json") }).then(() => null, (e) => e)
    expect(error?.message).toContain("BROWSER_BUG_MONITOR_TARGET_REFUSED")
    expect(error?.message).toContain("innerStage=bundle-parent-recheck")
    expect(await readdir(other)).toEqual([])
  })
})

test("H70-3: diagnostics siteId maxrouter-bugs is refused and the timeline is untouched", async () => {
  await withRoot(async (root) => {
    const timeline = bugMonitorPaths({ root }).events
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(timeline, "{\"monitor\":\"timeline\"}\n")
    for (const reserved of ["maxrouter-bugs", "maxrouter-bugs-summary",
      "maxrouter-bug-bundle"]) {
      expect(() => diagnosticsLogPath(reserved, { root }))
        .toThrow(/INVALID_DIAGNOSTICS_SITE.*reserved/)
    }
    const error = await appendDiagnosticsLog("maxrouter-bugs",
      { stage: "send-and-wait", code: "BROWSER_LAYOUT_CHANGED" }, { root })
      .then(() => null, (e) => e)
    expect(error?.message).toContain("INVALID_DIAGNOSTICS_SITE")
    expect(error?.message).toContain("innerStage=diagnostics-site-check")
    expect(error?.message).toContain("Next step:")
    expect(await readFile(timeline, "utf8"))
      .toBe("{\"monitor\":\"timeline\"}\n")
    // A real site id still resolves beside the timeline.
    expect(diagnosticsLogPath("duckai", { root }))
      .toBe(join(root, "diagnostics", "duckai.jsonl"))
  })
})
