import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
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
  expect(REQUIRED_CHECKS.length).toBe(23)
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

test("release gate: every required check is a name ci.yml produces", () => {
  // A required name no workflow produces can never go green, so the
  // release gate would refuse every commit. Derive the produced
  // check names from ci.yml itself (matrix expansions included) and
  // require the gate's list to be a subset, so renaming a CI job
  // without updating the gate fails here, not at release time.
  const ci = readFileSync(
    new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")
    .replace(/\r\n/g, "\n")
  const produced = new Set()
  for (const m of ci.matchAll(/- os: (\S+)\n\s+node: (\d+)/g))
    produced.add(`unit (${m[1]}, node ${m[2]})`)
  for (const m of ci.matchAll(/label: ((?:ui|files)-\d+\/\d+)/g))
    produced.add(`real Chromium ${m[1]}, synthetic UI only`)
  const packageOs = ci.match(/os: \[([^\]]+)\]/)[1]
    .split(",").map((s) => s.trim())
  for (const os of packageOs)
    produced.add(`installed tarball smoke (${os})`)
  for (const m of ci.matchAll(/^    name: (.+)$/gm))
    if (!m[1].includes("${{")) produced.add(m[1].trim())
  expect(REQUIRED_CHECKS.filter((name) => !produced.has(name)))
    .toEqual([])
  expect(new Set(REQUIRED_CHECKS).size).toBe(REQUIRED_CHECKS.length)
})

test("release gate: TSV from gh api parses, empty conclusion kept", () => {
  const rows = parseCheckRunsTsv(
    "7\tunit (ubuntu-latest, node 20)\tcompleted\tsuccess\n"
    + "9\treal Chromium ui-1/9, synthetic UI only\tin_progress\t\n")
  expect(rows).toEqual([
    { id: 7, name: "unit (ubuntu-latest, node 20)",
      status: "completed", conclusion: "success" },
    { id: 9, name: "real Chromium ui-1/9, synthetic UI only",
      status: "in_progress", conclusion: "" },
  ])
})
