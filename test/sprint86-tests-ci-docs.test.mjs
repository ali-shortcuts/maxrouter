import { test, expect } from "bun:test"
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n")

test("every workflow checkout drops persisted credentials (H21-5)", () => {
  for (const name of ["ci.yml", "codeql.yml", "dependency-review.yml", "release.yml"]) {
    const text = read(`.github/workflows/${name}`)
    const checkouts = text.split("actions/checkout@").length - 1
    const persisted = text.split("persist-credentials: false").length - 1
    expect(checkouts).toBeGreaterThan(0)
    expect(persisted).toBe(checkouts)
  }
})

test("release write tokens live only on the publish job, which runs no test or dependency code (H21-4)", () => {
  const release = read(".github/workflows/release.yml")
  const [build, publish] = release.split("\n  publish:")
  expect(build).not.toContain("contents: write")
  expect(build).not.toContain("id-token: write")
  expect(build).toContain("npm run test:unit")
  expect(publish).toContain("contents: write")
  expect(publish).toContain("id-token: write")
  expect(publish).not.toContain("actions/checkout@")
  expect(publish).not.toContain("npm ci")
  expect(publish).not.toContain("test:unit")
  expect(publish).toContain("gh run download")
})

test("docs-only classification is an allowlist and the docs gate runs invariants (T4)", () => {
  const ci = read(".github/workflows/ci.yml")
  expect(ci).not.toContain("docs/*|*.md")
  expect(ci).toContain("docs/*.md|README.md|CHANGELOG.md|CONTRIBUTING.md|SECURITY.md")
  const gate = ci.slice(ci.indexOf("docs-gate:"), ci.indexOf("\n  test:"))
  expect(gate).toContain("test/invariants.test.mjs")
  expect(gate).toContain("test/magpie-gateway-toolcall.test.mjs")
  // The gate installs with --ignore-scripts, which skips this
  // package's prepare build, so it must build dist explicitly
  // before test/package.test.mjs asserts every `files` entry
  // (including "dist") exists on disk; without this step the
  // docs gate is red for every docs-only PR.
  expect(gate).toContain("npm ci --ignore-scripts")
  expect(gate.indexOf("npm run build")).toBeGreaterThan(-1)
  expect(gate.indexOf("npm run build"))
    .toBeLessThan(gate.indexOf("test/package.test.mjs"))
})

test("invalid MAXROUTER_UI_SHARD fails loud instead of running all (H21-8)", () => {
  const ui = read("test/browser/ui-shard.mjs")
  expect(ui).toContain("MAXROUTER_UI_SHARD=")
  expect(ui).toContain("is invalid: expected i/N")
  const run = spawnSync("node", ["--input-type=module", "-e",
    "process.env.MAXROUTER_UI_SHARD='bogus'; await import('./test/browser/ui.node.mjs')"],
    // fileURLToPath cwd: URL.pathname is "/D:/a/..." on Windows,
    // which spawn rejects as a working directory.
    { cwd: fileURLToPath(new URL(".", root)), encoding: "utf8", timeout: 30000 })
  expect(run.status).not.toBe(0)
  expect(run.stderr + run.stdout).toContain("MAXROUTER_UI_SHARD")
  // Spawns a real node process whose own timeout is 30s, already
  // past the 5s test default; this test timed out at the default
  // under lane load ~12, so budget past the spawn timeout.
}, 60000)

test("opencode acceptance never swallows package-copy errors (T12)", () => {
  const script = read("scripts/opencode-acceptance.mjs")
  expect(script).toContain("ACCEPTANCE_PACKAGE_COPY_FAILED")
  expect(script).not.toContain("recursive: true }).catch(() => {})")
})

test("build-version prunes stale dist files and --clean removes dist (T10)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "maxrouter-build-version-"))
  try {
    mkdirSync(join(scratch, "scripts"), { recursive: true })
    mkdirSync(join(scratch, "src/core"), { recursive: true })
    mkdirSync(join(scratch, "dist/nested"), { recursive: true })
    writeFileSync(join(scratch, "scripts/build-version.mjs"),
      read("scripts/build-version.mjs"))
    writeFileSync(join(scratch, "package.json"), JSON.stringify({ version: "0.8.0" }))
    writeFileSync(join(scratch, "src/plugin.ts"), "export {}\n")
    writeFileSync(join(scratch, "dist/plugin.js"), "// current\n")
    writeFileSync(join(scratch, "dist/stale.js"), "// stale\n")
    writeFileSync(join(scratch, "dist/nested/old.d.ts"), "// stale\n")
    const gen = spawnSync("node", ["scripts/build-version.mjs"],
      { cwd: scratch, encoding: "utf8" })
    expect(gen.status).toBe(0)
    expect(existsSync(join(scratch, "dist/plugin.js"))).toBe(true)
    expect(existsSync(join(scratch, "dist/stale.js"))).toBe(false)
    expect(existsSync(join(scratch, "dist/nested"))).toBe(false)
    expect(readFileSync(join(scratch, "src/core/version.generated.mjs"), "utf8"))
      .toContain('"0.8.0"')
    const clean = spawnSync("node", ["scripts/build-version.mjs", "--clean"],
      { cwd: scratch, encoding: "utf8" })
    expect(clean.status).toBe(0)
    expect(existsSync(join(scratch, "dist"))).toBe(false)
    expect(existsSync(join(scratch, "src/core/version.generated.mjs"))).toBe(false)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  // Spawns two real node processes; this test timed out at the
  // 5s test default under lane load ~12, so budget for spawn
  // startup under parallel-lane load.
}, 60000)

test("PR template names the real unit command (H21-10)", () => {
  const template = read(".github/pull_request_template.md")
  expect(template).toContain("npm run test:unit")
  expect(template).not.toContain("`bun test` is green")
})

test("docs do not present stale counts or unsupported OS routes as current (H21-6, H21-7)", () => {
  const single = read("docs/SINGLE-TAB-MODEL-TESTS.md")
  expect(single).toContain("Historical local result at that checkpoint")
  expect(single).not.toContain("Current local result")
  const existing = read("docs/EXISTING-BROWSER.md")
  expect(existing).toContain("Windows-only product (macOS and Linux are not")
  expect(existing).not.toContain("after the v0.8 release; before it, the 0.7 folder")
})
