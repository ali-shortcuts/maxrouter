import { test, expect } from "bun:test"
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import {
  appendBugRecord, bugMonitorPaths, bugMonitorSummary,
  sanitizeBugEvent, siteBugMonitorSummary
} from "../../src/browser/bug-monitor.mjs"
import { formatReport } from "../../src/doctor.mjs"

// Third cycle monitor lane: timeline integrity beyond duplicates.
// A retained window with a hole inside it (a particle lost between
// two retained seqs) or with seqs out of file order must be named,
// never read as a clean complete timeline. Dedupe repeats explain
// their consumed seqs and must not be named missing.

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-third-monitor-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const line = (seq, attempts, repeatCount) => JSON.stringify(sanitizeBugEvent({
  site: "duckai", operation: "chat", stage: "chat-turn",
  outcome: "failed", error: new Error("BROWSER_SITE_ERROR"),
  counts: { attempts },
  detail: { globalSeq: seq, flowKey: "0123456789abcdef",
    // 3164cce2 (sprint86 H23-10): only a genuine writer-merged
    // particle (dedupe flag + valid fingerprint) explains seq
    // holes; a bare forged repeatCount explains nothing.
    ...(repeatCount ? { repeatCount, dedupe: true,
      fingerprint: "a".repeat(64) } : {}) } }))
async function plant(root, lines) {
  const paths = bugMonitorPaths({ root })
  await mkdir(dirname(paths.events), { recursive: true, mode: 0o700 })
  await writeFile(paths.events, `${lines.join("\n")}\n`, { mode: 0o600 })
}

test("hole inside retained window is named missing, doctor WARNs", async () => {
  await withRoot(async (root) => {
    await plant(root, [line(3, 1), line(4, 2), line(7, 3)])
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.missingGlobalSeq).toBe(2)
    expect(summary.integrity.outOfOrderGlobalSeq).toBe(0)
    expect(summary.integrity.duplicateGlobalSeq).toBe(0)
    const report = formatReport({ bugMonitor: summary, sites: [], checks: [] })
    expect(report).toContain("WARN bug-monitor")
    expect(report).toContain("missingGlobalSeq=2")
    const site = siteBugMonitorSummary(summary, "duckai")
    expect(site.corrupt).toBe(true)
    expect(site.missingGlobalSeq).toBe(2)
  })
})

test("out-of-order seqs in file order are named", async () => {
  await withRoot(async (root) => {
    await plant(root, [line(5, 1), line(3, 2), line(4, 3)])
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.outOfOrderGlobalSeq).toBe(1)
    expect(summary.integrity.missingGlobalSeq).toBe(0)
    const report = formatReport({ bugMonitor: summary, sites: [], checks: [] })
    expect(report).toContain("outOfOrderGlobalSeq=1")
  })
})

test("dedupe repeats explain consumed seqs, not missing", async () => {
  await withRoot(async (root) => {
    // seq 3 merged two repeats (consuming 4 and 5), then seq 6.
    await plant(root, [line(3, 1, 3), line(6, 2)])
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.missingGlobalSeq).toBe(0)
    expect(summary.integrity.outOfOrderGlobalSeq).toBe(0)
  })
})

test("real appends with dedupe stay integrity-clean", async () => {
  await withRoot(async (root) => {
    for (let i = 0; i < 6; i++)
      await appendBugRecord("arena",
        { step: "chat-routing", outcome: "failed",
          code: "BROWSER_SITE_ERROR", dispatchCount: 0 }, { root })
    await appendBugRecord("arena",
      { step: "section-switch", outcome: "failed",
        code: "BROWSER_SITE_ERROR", dispatchCount: 0 }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(summary.integrity.missingGlobalSeq).toBe(0)
    expect(summary.integrity.outOfOrderGlobalSeq).toBe(0)
    expect(summary.integrity.duplicateGlobalSeq).toBe(0)
  })
})
