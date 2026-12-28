import { test, expect } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { classifyBugError, sanitizeBugEvent } from "../src/browser/bug-monitor.mjs"

// Inline flag modifier groups in regex literals are ES2025 syntax:
// Node 24 and Bun accept them, Node 20/22 throw SyntaxError
// "Invalid group" at module load. That killed every Chromium shard
// and the Node 22 native-host/examples tests in CI (run 51537750686)
// while Node 24 unit stayed green. The secret-prefix distinction
// (case-sensitive prefixes inside a case-insensitive label pattern)
// must be expressed with split regexes, never inline flags.
const INLINE_FLAG_GROUP = /\(\?[a-z-]*[ims][a-z-]*:/

const root = fileURLToPath(new URL("../", import.meta.url))
const read = (path) => readFileSync(join(root, path), "utf8")

function sourceFilesIn(dir) {
  const out = []
  for (const name of readdirSync(join(root, dir))) {
    const path = `${dir}/${name}`
    if (statSync(join(root, path)).isDirectory())
      out.push(...sourceFilesIn(path))
    else if (/\.(mjs|js)$/.test(name)) out.push(path)
  }
  return out
}

// The shipped arm is derived from the package.json "files" allowlist,
// not hardcoded: the previous whole-directory scan (src/bin/extension/
// scripts) silently missed shipped examples/, integrations/ and the
// root entry files (opencode.mjs, opencode2.mjs, index.mjs), so an
// inline-flag group there would have shipped and thrown at load on
// Node 20/22. Directory allowlist entries expand recursively;
// individual module entries are taken as-is, so a missing one fails
// loudly on read below instead of dropping out of the scan.
// Non-module shipped files (docs, .ps1, LICENSE) and "!" negation
// entries are not module source.
const MODULE_FILE = /\.(mjs|js|ts|mts)$/
function modulePathsIn(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory()
      ? modulePathsIn(`${dir}/${entry.name}`)
      : MODULE_FILE.test(entry.name) ? [`${dir}/${entry.name}`] : [])
}
function shippedModulePaths(files) {
  const negated = new Set(files.filter((entry) => entry.startsWith("!"))
    .map((entry) => entry.slice(1)))
  const paths = []
  for (const entry of files) {
    if (entry.startsWith("!")) continue
    if (MODULE_FILE.test(entry)) { paths.push(entry); continue }
    const path = join(root, entry)
    if (existsSync(path) && !statSync(path).isDirectory()) continue
    // dist/ is build output generated from the scanned src/*.ts
    // sources and is absent on a clean tree; when present it is
    // scanned too. Any other missing directory entry throws in
    // modulePathsIn.
    if (entry === "dist" && !existsSync(path)) continue
    paths.push(...modulePathsIn(entry.replace(/\/$/, "")))
  }
  return [...new Set(paths)].filter((path) => !negated.has(path)).sort()
}
const pkgFiles = JSON.parse(read("package.json")).files

// Union, never a replacement: the whole-directory arm keeps covering
// unshipped scripts/ (build tooling runs on the same Node 20/22 and
// must load there too), the shipped arm adds everything the tarball
// carries outside those directories.
function scannedPaths(files) {
  return [...new Set([
    ...["src", "bin", "extension", "scripts"]
      .flatMap((dir) => sourceFilesIn(dir)),
    ...shippedModulePaths(files)
  ])].sort()
}

test("no inline flag modifier regex groups in shipped source (Node 20/22 load)", () => {
  const offenders = []
  for (const file of scannedPaths(pkgFiles))
    if (INLINE_FLAG_GROUP.test(read(file))) offenders.push(file)
  expect(offenders).toEqual([])
  // Whole shipped-source scan (src/bin/extension/scripts plus the
  // files-allowlist set): measured 794ms at load ~3 for the
  // directory arm alone; at load ~20-27 the same walk class
  // measured 2.5s+ (monitor-precision-guard).
}, 30000)

test("node-compat scan set unions whole scripts/ with the shipped allowlist set", () => {
  // Regression: a newly shipped examples/*.mjs entry is scanned via
  // the allowlist arm without anyone extending a hardcoded list.
  expect(scannedPaths([...pkgFiles, "examples/hypothetical-entry.mjs"]))
    .toContain("examples/hypothetical-entry.mjs")
  // The shipped set the old scan missed is covered now.
  const scanned = scannedPaths(pkgFiles)
  for (const path of ["examples/smoke.mjs", "examples/harness.mjs",
    "integrations/deepseek-harness/index.ts",
    "integrations/deepseek-harness/bridge.ts",
    "opencode.mjs", "opencode2.mjs", "index.mjs"])
    expect(scanned).toContain(path)
  // Whole-scripts/ coverage is retained, not narrowed to the
  // allowlist: build-version.mjs is not shipped, yet stays scanned
  // via the scripts/ arm.
  expect(shippedModulePaths(pkgFiles))
    .not.toContain("scripts/build-version.mjs")
  expect(scanned).toContain("scripts/build-version.mjs")
  expect(scanned).toContain("scripts/setup-existing-browser.mjs")
})

test("secret prefixes refused, real uppercase error codes retained", () => {
  // Real codes that merely contain secret-prefix letters survive:
  // the prefix rule is case-sensitive, so *_CONNECT_FAILED (no
  // lowercase sk_/npm_ shape) and COOKIE_IMPORT_* are not secrets.
  for (const code of ["BROWSER_NETWORK_PROXY_CONNECT_FAILED",
    "COOKIE_IMPORT_FAILED", "COOKIE_IMPORT_TOO_LARGE"])
    expect(classifyBugError({ code }).code).toBe(code)
  // Uppercase secret shapes embedded in a code are refused.
  for (const code of ["BROWSER_SK_LIVE_ABC", "BROWSER_WHSEC_TEST_X"])
    expect(classifyBugError({ code }).code).not.toContain("LIVE")
  // Lowercase secret prefixes never retained as labels.
  for (const secret of ["sk_live_abc123", "whsec_abc123",
    "rk_live_abc", "npm_abc123", "pypi-abc123", "dapi_abc123"]) {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "discovery", stage: "discovery", outcome: "failed",
      error: { code: "BROWSER_OPERATION_FAILED" },
      detail: { label: secret } })
    expect(JSON.stringify(event)).not.toContain(secret)
  }
  // Domain-shaped labels refused.
  const event = sanitizeBugEvent({ site: "duckai",
    operation: "discovery", stage: "discovery", outcome: "failed",
    error: { code: "BROWSER_OPERATION_FAILED" },
    detail: { label: "example.com" } })
  expect(JSON.stringify(event)).not.toContain("example.com")
})
