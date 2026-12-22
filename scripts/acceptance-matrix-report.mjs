#!/usr/bin/env node
// Run the seeded acceptance matrix (fixture/simulator only: no
// browser, no network, no live dispatch, liveProof always false)
// and print or write its per-model report.
// Usage: node scripts/acceptance-matrix-report.mjs
//          [--seed <n>] [--iterations <n>] [--json] [--write]
import { writeFileSync } from "node:fs"
import {
  matrixGroundingProblems, runAcceptanceMatrix,
  renderMatrixReportMarkdown
} from "../test/simulator/acceptance-matrix.mjs"

const args = process.argv.slice(2)
let seed = 42
let iterations = 3
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--seed") seed = Number(args[++i])
  else if (args[i] === "--iterations") iterations = Number(args[++i])
  else if (args[i] !== "--json" && args[i] !== "--write") {
    console.error(`ACCEPTANCE_MATRIX_ARGUMENT_INVALID: ${args[i]}`)
    process.exit(2)
  }
}
if (!Number.isFinite(seed) || !Number.isInteger(iterations) ||
    iterations < 1 || iterations > 25) {
  console.error("ACCEPTANCE_MATRIX_ARGUMENT_INVALID: --seed needs a number, --iterations must be an integer 1..25")
  process.exit(2)
}
const problems = matrixGroundingProblems()
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
const report = runAcceptanceMatrix({ seed, iterations })
if (report.totals.mismatches > 0) {
  console.error(`ACCEPTANCE_MATRIX_MISMATCH: ${report.totals.mismatches} cells`)
  process.exit(1)
}
if (args.includes("--write")) {
  const path = new URL("../docs/ACCEPTANCE-MATRIX.md", import.meta.url)
  writeFileSync(path, renderMatrixReportMarkdown(report))
  console.log(`wrote docs/ACCEPTANCE-MATRIX.md hash=${report.reportHash}`)
}
if (args.includes("--json")) console.log(JSON.stringify(report, null, 2))
else if (!args.includes("--write")) {
  console.log(`provenance=simulator liveProof=false seed=${seed} ` +
    `episodes=${report.totals.episodes} pass=${report.totals.pass} ` +
    `failClosed=${report.totals.fail} blocked=${report.totals.blocked} ` +
    `dispatches=${report.totals.dispatches} wallMs=${report.wallMs}`)
  for (const entry of report.perModel)
    console.log(`${entry.rowId.padEnd(52)} ${entry.eligibility.padEnd(8)} ` +
      `iter=${entry.iterations} pass=${entry.pass} fail=${entry.fail} ` +
      `blocked=${entry.blocked} dispatches=${entry.dispatches} ` +
      `virtualMs=${entry.virtualMsTotal}/${entry.virtualMsMax}`)
}
