#!/usr/bin/env node
// Print the deterministic simulator scenario registry + provenance
// report skeleton. No browser, no network, no dispatch: this validates
// the registry and shows exactly what simulator evidence can and
// cannot claim. Run the real driver through it with:
//   MULTIVERSE_TEST_CHROMIUM=<chrome> node --test test/browser/simulator.node.mjs
// Usage: node scripts/simulator-report.mjs [--seed <n>] [--json]
import {
  SIMULATOR_SCENARIOS, validateScenario, seededOrder,
  buildSimulatorReport, classifyEvidence
} from "../test/simulator/simulator.mjs"

const args = process.argv.slice(2)
let seed = 42
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--seed") seed = Number(args[++i])
  else if (args[i] !== "--json") {
    console.error(`SIMULATOR_REPORT_ARGUMENT_INVALID: ${args[i]}`)
    process.exit(2)
  }
}
if (!Number.isFinite(seed)) {
  console.error("SIMULATOR_REPORT_ARGUMENT_INVALID: --seed needs a number")
  process.exit(2)
}
const problems = SIMULATOR_SCENARIOS.flatMap((s) =>
  validateScenario(s).map((p) => `${s.id}: ${p}`))
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
const report = {
  ...buildSimulatorReport([], { seed }),
  order: seededOrder(SIMULATOR_SCENARIOS, seed).map((s) => s.id),
  scenarios: SIMULATOR_SCENARIOS,
  evidence: classifyEvidence("simulator"),
  note: "Simulator evidence only. It cannot prove a live website, an installed Magpie/OpenCode/DSH host, an L0-L5 claim, or liveChatVerified. SKIP is never PASS."
}
if (args.includes("--json")) console.log(JSON.stringify(report, null, 2))
else {
  console.log(`provenance=simulator liveProof=false liveChatVerified=false seed=${seed}`)
  for (const id of report.order) {
    const s = SIMULATOR_SCENARIOS.find((x) => x.id === id)
    console.log(`${s.id.padEnd(22)} fault=${s.fault.padEnd(20)} expect=${s.expectedOutcome} dispatches=${s.expectedDispatches}`)
  }
  console.log(report.note)
}
