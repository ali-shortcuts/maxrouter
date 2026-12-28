// Exact-commit CI gate for the release workflow.
//
// A release tag points at a commit whose CI already ran green on main
// (and/or its PR). Pushing the tag must not be able to hide that: a
// tag-triggered CI run whose jobs are all skipped creates check runs
// with the same names and newer ids, and a naive "latest run per name"
// gate then reads every required check as skipped and refuses a
// genuinely green commit. So skipped duplicates are ignored here, and
// ci.yml additionally no longer triggers on tag pushes at all.
//
// Ignoring skipped runs does not weaken the gate: for every required
// check, the latest non-skipped run on this exact commit must be
// completed with conclusion success. A later failure, cancellation or
// still-running rerun therefore still blocks the release, and a check
// that only ever skipped (never actually ran) blocks it too. The
// caller must fetch check runs with filter=all (release.yml does):
// the API default returns only the latest run per check, so a newer
// skipped duplicate would hide the green run this gate looks for.

export const REQUIRED_CHECKS = [
  "unit (ubuntu-latest, node 20)",
  "unit (ubuntu-latest, node 22)",
  "unit (ubuntu-latest, node 24)",
  "unit (windows-latest, node 22)",
  "dependency audit (full tree incl. dev, high+ fails)",
  "dependency audit (runtime, high+ fails)",
  "DSH adapter types (0.3.0-rc.4)",
  "installed tarball smoke (ubuntu-latest)",
  "installed tarball smoke (windows-latest)",
  "real Chromium windows smoke, synthetic UI only",
  "windows PowerShell scripts (sandbox home)",
  ...Array.from({ length: 9 }, (_, i) =>
    `real Chromium ui-${i + 1}/9, synthetic UI only`),
  ...Array.from({ length: 3 }, (_, i) =>
    `real Chromium files-${i + 1}/3, synthetic UI only`),
]

// rows: [{ id, name, status, conclusion }] for one exact commit.
export function evaluateCheckRuns(rows, required = REQUIRED_CHECKS) {
  const byName = new Map()
  for (const row of rows) {
    if (!byName.has(row.name)) byName.set(row.name, [])
    byName.get(row.name).push(row)
  }
  const bad = []
  for (const name of required) {
    const runs = (byName.get(name) ?? [])
      .filter((run) => run.conclusion !== "skipped")
      .sort((a, b) => Number(a.id) - Number(b.id))
    const latest = runs.at(-1) ?? null
    if (!latest || latest.status !== "completed"
      || latest.conclusion !== "success")
      bad.push({ name, latest })
  }
  return { ok: bad.length === 0, bad }
}

export function parseCheckRunsTsv(text) {
  return text.split("\n").filter(Boolean).map((line) => {
    const [id, name, status, conclusion] = line.split("\t")
    return { id: Number(id), name, status, conclusion: conclusion || "" }
  })
}

import { fileURLToPath } from "node:url"
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { readFileSync } = await import("node:fs")
  const rows = parseCheckRunsTsv(readFileSync(process.argv[2], "utf8"))
  const { ok, bad } = evaluateCheckRuns(rows)
  if (!ok) {
    console.error("CI is not green for " + process.env.GITHUB_SHA
      + "; missing/not-successful required checks"
      + " (skipped duplicates ignored):")
    for (const { name, latest } of bad)
      console.error(" - " + name + ": " + JSON.stringify(latest))
    process.exit(1)
  }
  console.log("CI green for " + process.env.GITHUB_SHA + ": "
    + REQUIRED_CHECKS.length + " required checks successful"
    + " (skipped duplicates ignored)")
}
