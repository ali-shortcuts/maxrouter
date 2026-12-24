import { test, expect } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"

// Windows checkouts may use CRLF; normalize so multi-line
// expectations match on every platform.
const readText = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n")

const workflow = readText("../.github/workflows/dependency-review.yml")

test("dependency security audit does not depend on optional GitHub Dependency Graph", () => {
  expect(workflow).toContain("npm ci --ignore-scripts --no-audit --no-fund")
  expect(workflow).toContain("npm audit --audit-level=moderate")
  expect(workflow).not.toContain("continue-on-error")
  expect(workflow).not.toMatch(/npm audit[^\n]*(?:\|\||\|\s*true)/)
  const audit = workflow.slice(workflow.indexOf("- name: Audit all locked"), workflow.indexOf("- name: Additional native"))
  expect(audit).not.toContain("if:")
  expect(workflow).toContain("if: vars.ENABLE_GITHUB_DEPENDENCY_REVIEW == 'true'")
  expect(workflow).toContain("fail-on-severity: moderate")
})

test("CI does not trigger on release-tag pushes", () => {
  const ci = readText("../.github/workflows/ci.yml")
  const trigger = ci.slice(ci.indexOf("\non:"), ci.indexOf("\npermissions:"))
  // Tag pushes would create skipped duplicates of every required
  // check on the tagged commit and break the release gate.
  expect(trigger).toContain("push:\n    branches: [main]")
  expect(trigger).toContain("pull_request:")
  expect(trigger).not.toContain("tags:")
})

test("CI browser shards run every browser node test file", () => {
  const ci = readText("../.github/workflows/ci.yml")
  const files = readdirSync(new URL("./browser/", import.meta.url))
    .filter((name) => name.endsWith(".node.mjs")).sort()
  expect(files.length).toBeGreaterThan(0)
  for (const file of files)
    expect(ci).toContain(`test/browser/${file}`)
})

test("CI browser matrix shards are distinct and complete", () => {
  const ci = readText("../.github/workflows/ci.yml")
  const labels = [...ci.matchAll(/label: ((?:ui|files)-\d+\/(?:9|3))/g)]
    .map((m) => m[1])
  expect(labels.sort()).toEqual([
    ...Array.from({ length: 3 }, (_, i) => `files-${i + 1}/3`),
    ...Array.from({ length: 9 }, (_, i) => `ui-${i + 1}/9`)
  ].sort())
  const uiShards = [...ci.matchAll(/ui_shard: "(\d+)\/9"/g)].map((m) => m[1])
  const fileShards = [...ci.matchAll(/file_shard: "(\d+)\/3"/g)].map((m) => m[1])
  expect(uiShards.sort((a, b) => a - b))
    .toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"])
  expect(fileShards.sort()).toEqual(["1", "2", "3"])
  // Heavy jobs fit the 20-concurrent free-plan ceiling exactly:
  // 4 unit + 2 audit + DSH types + 12 browser + package = 20, so
  // long shards never queue behind short ones on a single PR.
  expect(ci).toContain("docs_only")
  expect(ci).toContain("docs gate (version, package, CI truth)")
  // Every browser node file is listed exactly once in the file shards
  // (ui.node.mjs runs in its own ui shards, exactly once there).
  const files = readdirSync(new URL("./browser/", import.meta.url))
    .filter((name) => name.endsWith(".node.mjs")).sort()
  for (const file of files) {
    const count = ci.split(`test/browser/${file}`).length - 1
    // Once in the Ubuntu shards; the Windows smoke leg deliberately
    // re-lists its two-file synthetic subset.
    const windowsSubset = ["simulator.node.mjs",
      "existing-browser-content.node.mjs"].includes(file)
    expect(count).toBe(windowsSubset ? 2 : 1)
  }
})

test("release workflow gates on exact-commit CI green", () => {
  const release = readText("../.github/workflows/release.yml")
  const gate = release.slice(
    release.indexOf("- name: exact commit CI is green"),
    release.indexOf("- uses: actions/setup-node"))
  expect(gate).toContain("commits/$GITHUB_SHA/check-runs")
  expect(gate).toContain("GH_TOKEN")
  expect(gate).toContain("node scripts/release-ci-gate.mjs")
  expect(release).toContain("checks: read")
  const gateScript = readText("../scripts/release-ci-gate.mjs")
  for (const required of ["unit (ubuntu-latest, node 20)",
    "unit (windows-latest, node 22)",
    "dependency audit (runtime, high+ fails)",
    "installed tarball smoke (ubuntu-latest)",
    "installed tarball smoke (windows-latest)",
    "real Chromium windows smoke, synthetic UI only",
    "real Chromium ui-", "real Chromium files-"])
    expect(gateScript).toContain(required)
  // Skipped duplicates (e.g. from a tag-triggered run) never supersede
  // the green main checks on the tagged commit; latest non-skipped
  // run must be a completed success.
  expect(gateScript).toContain('run.conclusion !== "skipped"')
  expect(gateScript).toContain('latest.conclusion !== "success"')
  expect(gate).not.toContain("continue-on-error")
  expect(gate).not.toMatch(/\|\|\s*true/)
  // Gate runs before anything is packed or uploaded.
  expect(release.indexOf("exact commit CI is green"))
    .toBeLessThan(release.indexOf("- name: pack"))
})
