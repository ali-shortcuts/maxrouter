// Bug-hunt cycle 13, fixer A: CI-truth findings T1/T2/T3/T5/T8
// from the cycle 12 hunter slice (tests/CI/scripts/docs/release).
//
// T1: the docs gate installed with --ignore-scripts and then ran
// the bun stub that postinstall would have replaced, so it was
// always red. It now runs only bun's own postinstall.
// T2: the conditional-skip budget said 38 while 43 registrations
// existed; inventory and budget are re-measured, and alias
// counting is generic so a new alias name cannot bypass it (T9).
// T3: the release checkout persisted its write token into
// .git/config for later dependency/test code to read.
// T5: README and release.yml said 22 required checks while the
// gate required 23 (Windows PowerShell scripts included).
// T8: the release gate fetched check runs with the API default
// latest-only filter, hiding green runs behind skipped dupes.
import { test, expect } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { REQUIRED_CHECKS } from "../../scripts/release-ci-gate.mjs"

const readText = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/\r\n/g, "\n")

test("T1 docs gate links the pinned bun binary before running it", () => {
  const ci = readText("../../.github/workflows/ci.yml")
  const job = ci.slice(ci.indexOf("\n  docs-gate:"),
    ci.indexOf("\n  test:"))
  expect(job).toContain("npm ci --ignore-scripts --no-audit --no-fund")
  const link = job.indexOf("cd node_modules/bun && node install.js")
  const run = job.indexOf("./node_modules/.bin/bun test")
  expect(link).toBeGreaterThan(-1)
  expect(run).toBeGreaterThan(link)
  // Only bun's postinstall runs; the gate must not fall back to a
  // script-running install for every dependency.
  expect(job).not.toContain("npm ci --no-audit")
  // The audit jobs never execute bun and keep plain ignore-scripts.
  const audit = ci.slice(ci.indexOf("\n  dependency-audit:"),
    ci.indexOf("\n  dsh-adapter-types:"))
  expect(audit).not.toContain("node install.js")
})

test("T5 required-check count is 23 and in sync everywhere", () => {
  expect(REQUIRED_CHECKS.length).toBe(23)
  expect(new Set(REQUIRED_CHECKS).size).toBe(23)
  expect(REQUIRED_CHECKS)
    .toContain("windows PowerShell scripts (sandbox home)")
  const release = readText("../../.github/workflows/release.yml")
  expect(release).toContain("all 23 required checks")
  expect(release).toContain("Windows\n      # PowerShell scripts")
  const readme = readText("../../README.md")
  expect(readme).toContain("requires the 23 checks")
  expect(readme).not.toContain("requires the 22 checks")
  const gateParagraph = readme.slice(
    readme.indexOf("Release-gate decision"),
    readme.indexOf("## Deliberate limits"))
  expect(gateParagraph).toContain("PowerShell scripts job")
  // The scripts job is required now; it must not also be listed
  // among the deliberately-not-required checks.
  const notRequired = gateParagraph.slice(
    gateParagraph.indexOf("**not** in that required set"))
  expect(notRequired).not.toContain("PowerShell")
})

test("T3+T8 release checkout drops credentials, gate sees all runs", () => {
  const release = readText("../../.github/workflows/release.yml")
  const checkout = release.slice(release.indexOf("actions/checkout@"),
    release.indexOf("- name: exact commit CI is green"))
  expect(checkout).toContain("persist-credentials: false")
  expect(release).toContain("check-runs?per_page=100&filter=all")
  const gateScript = readText("../../scripts/release-ci-gate.mjs")
  expect(gateScript).toContain("filter=all")
})

test("T2 skip budget equals the measured conditional count", () => {
  // Needles are assembled so this file's own text is not counted
  // as skip registrations by the budget scan it verifies.
  const skipIf = "skip" + "If("
  const budgetText = readText("../skip-budget.test.mjs")
  const budget = Number(
    budgetText.match(/CONDITIONAL_BUDGET = (\d+)/)[1])
  const testRoot = fileURLToPath(new URL("..", import.meta.url))
  const files = (dir) => readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return files(path)
      return /\.test\.mjs$|\.node\.mjs$/.test(entry.name) ? [path] : []
    })
  let conditional = 0
  for (const file of files(testRoot)) {
    if (file.endsWith("skip-budget.test.mjs")) continue
    const text = readFileSync(file, "utf8")
    const aliases = [...text.matchAll(new RegExp(
      "\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*"
      + "(?:test|it|describe)\\." + skipIf.replace("(", "\\("),
      "g"))].map((match) => match[1])
    conditional += [...text.matchAll(new RegExp(
      "\\b(?:test|it|describe)\\." + skipIf.replace("(", "\\("),
      "g"))].length
    for (const alias of aliases)
      conditional += [...text.matchAll(
        new RegExp(`\\b${alias}\\s*\\(`, "g"))].length
    conditional -= aliases.length
  }
  expect(conditional).toBe(budget)
  // sprint86 recount on 38be1766: 44 (cycle 22) +6 symlink-probe
  // (cycle61a x3, cycle65c x1, cycle82c x2) +3 DSH pinned-package
  // (sprint86-dsh-opencode-lane); +1 CI round 5 windows-skip
  // (cycle82c manifest-copy deletion, Linux/macOS shape only);
  // see skip-budget inventory.
  expect(budget).toBe(54)
  // Alias counting is generic, not a hardcoded name list (T9).
  expect(budgetText).not.toContain("fixture" + "Test|unix" + "Only")
  // Whole test-tree scan (same files as skip-budget): measured
  // 3588ms at load average ~5, so parallel-lane load ~20-27
  // exceeds the 5s default; assertions/scope unchanged.
}, 120000)
