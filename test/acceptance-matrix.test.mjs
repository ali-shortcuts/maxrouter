import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  MATRIX_SITES, MATRIX_ROWS, MATRIX_FAULTS, expectedCell,
  matrixGroundingProblems, runAcceptanceMatrix,
  renderMatrixReportMarkdown
} from "./simulator/acceptance-matrix.mjs"

// Bounded acceptance matrix in the default suite: 43 rows x 14
// faults x 3 seeded iterations of pure fixture/simulator episodes.
// No browser, no network, no live dispatch; liveProof stays false.

test("matrix covers the eight registered sites including DeepSeek Chat", () => {
  expect(MATRIX_SITES.map((s) => s.id)).toEqual([
    "duckai", "g4f", "askai", "t3-chat", "gemma", "infinall",
    "arena", "deepseek"
  ])
  expect(MATRIX_SITES.filter((s) => s.registered)).toHaveLength(8)
  const deepseek = MATRIX_SITES.find((s) => s.id === "deepseek")
  expect(deepseek).toMatchObject({ registered: true,
    status: "structural-driver-login-gated" })
  // DeepSeek: exactly the four DeepThink x Search toggle modes,
  // eligible on the signed-in fixture surface; toggle state is
  // identity and drift refuses before dispatch.
  const toggles = MATRIX_ROWS.filter((r) => r.site === "deepseek")
  expect(toggles.map((r) => r.model)).toEqual([
    "DeepSeek Chat (Search on)", "DeepSeek Chat (DeepThink + Search)",
    "DeepSeek Chat (DeepThink)", "DeepSeek Chat (Search off)"
  ])
  expect(toggles.every((r) => r.eligibility === "eligible")).toBe(true)
})

test("arena rows: Text/Code and explicit Max Router eligible, rest gated", () => {
  const arena = Object.fromEntries(MATRIX_ROWS
    .filter((r) => r.site === "arena").map((r) => [r.id, r.eligibility]))
  expect(arena).toEqual({
    "arena/chat+text/fixture-model-a": "eligible",
    "arena/chat+code/fixture-model-a": "eligible",
    "arena/chat+text/max-router": "eligible",
    "arena/chat+code/max-router": "eligible",
    "arena/chat+auto/auto": "blocked",
    "arena/chat+web-search/fixture-model-a": "blocked",
    "arena/@sidebyside/fixture-model-a-+-fixture-model-b": "blocked",
    "arena/agent/fixture-model-a": "blocked",
    "arena/chat+image/fixture-model-a": "blocked",
    "arena/chat+video/fixture-model-a": "blocked"
  })
})

test("fault registry covers the full injection list with bounded dispatches", () => {
  expect(MATRIX_FAULTS.map((f) => f.id)).toEqual([
    "none", "slow", "burst", "partial", "quota", "challenge",
    "drift", "duplicate", "ambiguous", "restart", "account-switch",
    "one-window", "tool-errors", "fake-completion"
  ])
  for (const fault of MATRIX_FAULTS)
    expect([0, 1, 2]).toContain(fault.dispatches)
  for (const rowDef of MATRIX_ROWS.filter((r) => r.eligibility === "blocked"))
    for (const fault of MATRIX_FAULTS)
      expect(expectedCell(rowDef, fault)).toEqual(
        { outcome: "blocked", dispatches: 0 })
})

test("matrix eligibility is grounded in production state", () => {
  expect(matrixGroundingProblems()).toEqual([])
})

test("seeded repeated run: every cell matches, fast, liveProof false", () => {
  const report = runAcceptanceMatrix({ seed: 42, iterations: 3 })
  expect(report.provenance).toBe("simulator")
  expect(report.liveProof).toBe(false)
  expect(report.liveChatVerified).toBe(false)
  expect(report.totals).toMatchObject({
    rows: MATRIX_ROWS.length, faults: MATRIX_FAULTS.length,
    iterationsPerCell: 3,
    episodes: MATRIX_ROWS.length * MATRIX_FAULTS.length * 3,
    mismatches: 0
  })
  expect(report.totals.pass + report.totals.fail + report.totals.blocked)
    .toBe(report.totals.episodes)
  // Fast: the whole bounded matrix is pure episodes, well under a
  // second even on a loaded CI box.
  expect(report.wallMs).toBeLessThan(5000)
  for (const entry of report.perModel) {
    expect(entry.iterations).toBe(MATRIX_FAULTS.length * 3)
    expect(entry.pass + entry.fail + entry.blocked).toBe(entry.iterations)
    expect(entry.mismatches).toBe(0)
    expect(entry.virtualMsMax).toBeGreaterThan(0)
    if (entry.eligibility === "blocked") {
      expect(entry.blocked).toBe(entry.iterations)
      expect(entry.dispatches).toBe(0)
    } else {
      expect(entry.pass).toBeGreaterThan(0)
      expect(entry.fail).toBeGreaterThan(0)
      expect(entry.blocked).toBeGreaterThan(0)
    }
  }
  // Deterministic per seed; a different seed reorders/retimes but
  // cannot change outcomes or dispatch counts.
  const again = runAcceptanceMatrix({ seed: 42, iterations: 3 })
  expect(again.reportHash).toBe(report.reportHash)
  const other = runAcceptanceMatrix({ seed: 7, iterations: 3 })
  expect(other.totals).toEqual(report.totals)
  expect(() => runAcceptanceMatrix({ iterations: 26 }))
    .toThrow(/MATRIX_ITERATIONS_BOUND/)
})

test("committed report file matches the seeded matrix exactly", () => {
  const report = runAcceptanceMatrix({ seed: 42, iterations: 3 })
  const committed = readFileSync(
    new URL("../docs/ACCEPTANCE-MATRIX.md", import.meta.url), "utf8")
  expect(committed.replace(/\r\n/g, "\n")).toBe(renderMatrixReportMarkdown(report))
  expect(committed).toContain("liveProof: false")
})

test("report CLI rejects out-of-bound iterations cleanly, no stack trace", () => {
  for (const iterations of ["0", "26", "100"]) {
    const run = spawnSync(process.execPath, [
      fileURLToPath(new URL("../scripts/acceptance-matrix-report.mjs", import.meta.url)),
      "--seed", "1", "--iterations", iterations
    ], { encoding: "utf8" })
    expect(run.status).toBe(2)
    expect(run.stderr).toContain("ACCEPTANCE_MATRIX_ARGUMENT_INVALID")
    expect(run.stderr).not.toContain("MATRIX_ITERATIONS_BOUND")
    expect(run.stderr).not.toMatch(/\n\s+at\s/)
  }
  // Three real CLI processes: measured 3586ms at load ~5,
  // 72% of the 5s default; lane load ~20-27 exceeds it.
}, 30000)
