import { test, expect } from "bun:test"
import {
  REQUIRED_CHECKS, evaluateCheckRuns, parseCheckRunsTsv,
} from "../scripts/release-ci-gate.mjs"

const green = (startId = 1) => REQUIRED_CHECKS.map((name, i) => ({
  id: startId + i, name, status: "completed", conclusion: "success",
}))
const skippedDuplicates = (startId) => REQUIRED_CHECKS.map((name, i) => ({
  id: startId + i, name, status: "completed", conclusion: "skipped",
}))

test("release gate: green main checks pass", () => {
  expect(evaluateCheckRuns(green()).ok).toBe(true)
  expect(REQUIRED_CHECKS.length).toBe(20)
})

test("release gate: skipped tag duplicates do not supersede green main checks", () => {
  // The v0.4 failure: tag push created newer skipped check runs with
  // the same names as the green main runs on the tagged commit.
  const rows = [...green(1), ...skippedDuplicates(1000)]
  expect(evaluateCheckRuns(rows)).toEqual({ ok: true, bad: [] })
})

test("release gate: a check that only ever skipped still blocks", () => {
  const rows = [...green(1).slice(1), ...skippedDuplicates(1000)]
  const { ok, bad } = evaluateCheckRuns(rows)
  expect(ok).toBe(false)
  expect(bad.map((b) => b.name)).toEqual([REQUIRED_CHECKS[0]])
  expect(bad[0].latest).toBeNull()
})

test("release gate: later failure or running rerun still blocks", () => {
  for (const rerun of [
    { status: "completed", conclusion: "failure" },
    { status: "completed", conclusion: "cancelled" },
    { status: "in_progress", conclusion: "" },
  ]) {
    const rows = [...green(1), ...skippedDuplicates(1000),
      { id: 2000, name: REQUIRED_CHECKS[0], ...rerun }]
    const { ok, bad } = evaluateCheckRuns(rows)
    expect(ok).toBe(false)
    expect(bad.map((b) => b.name)).toEqual([REQUIRED_CHECKS[0]])
  }
})

test("release gate: failure then successful rerun passes, missing blocks", () => {
  const rows = green(1)
  rows[0] = { ...rows[0], conclusion: "failure" }
  rows.push({ id: 500, name: REQUIRED_CHECKS[0],
    status: "completed", conclusion: "success" })
  expect(evaluateCheckRuns(rows).ok).toBe(true)
  expect(evaluateCheckRuns(green(1).slice(1)).ok).toBe(false)
  expect(evaluateCheckRuns([]).bad.length).toBe(REQUIRED_CHECKS.length)
})

test("release gate: TSV from gh api parses, empty conclusion kept", () => {
  const rows = parseCheckRunsTsv(
    "7\tunit (ubuntu-latest, node 20)\tcompleted\tsuccess\n"
    + "9\treal Chromium ui-1/10, synthetic UI only\tin_progress\t\n")
  expect(rows).toEqual([
    { id: 7, name: "unit (ubuntu-latest, node 20)",
      status: "completed", conclusion: "success" },
    { id: 9, name: "real Chromium ui-1/10, synthetic UI only",
      status: "in_progress", conclusion: "" },
  ])
})
