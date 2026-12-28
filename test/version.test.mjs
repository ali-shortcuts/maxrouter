// test/version.test.mjs
//
// The version has one source: package.json, read at runtime by
// src/core/version.mjs. A hardcoded copy in the registry drifted (2.1.0
// while the package was 2.2.0) and made the User-Agent lie. These tests
// fail the suite if the package and the runtime ever disagree again.

import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { buildInfo, banner, displayVersion } from "../src/core/version.mjs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

// Shipped paths are derived from the package.json "files" allowlist,
// not hardcoded: a hardcoded list silently missed newly shipped
// files (extension UI, examples, the shipped setup script) until
// someone remembered to extend it. Directory entries expand
// recursively; individual entries are taken as-is, so a missing one
// fails loudly on read instead of dropping out of the scan.
// dist/ is build output generated from the scanned src/*.ts sources
// and is skipped here exactly as before this derivation.
function shippedPaths(files, exts) {
  const paths = []
  const expand = (dir) => {
    for (const entry of readdirSync(new URL(`../${dir}`, import.meta.url),
      { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) expand(rel)
      else if (exts.some((ext) => entry.name.endsWith(ext))) paths.push(rel)
    }
  }
  for (const entry of files) {
    if (entry.startsWith("!") || entry === "dist") continue
    if (exts.some((ext) => entry.endsWith(ext))) { paths.push(entry); continue }
    const url = new URL(`../${entry}`, import.meta.url)
    if (existsSync(url)) { if (!statSync(url).isDirectory()) continue }
    else if (/\.[^/]+$/.test(entry)) continue // non-scanned file entry
    expand(entry)
  }
  return [...new Set(paths)].sort()
}
const MODULE_EXTS = [".mjs", ".js", ".ts", ".mts"]

describe("version: one source of truth", () => {
  test("display version is two numbers; internal semver stays internal", () => {
    // Owner rule: v0.2, v0.3, ..., v1.0 everywhere user-visible.
    // The internal three-part form is not a public field at all:
    // buildInfo is exported, so it must never carry it.
    expect(Object.hasOwn(buildInfo(), "internalVersion")).toBe(false)
    expect(JSON.stringify(buildInfo())).not.toContain(pkg.version)
    expect(buildInfo().version).toBe(displayVersion(pkg.version))
    expect(buildInfo().version).toMatch(/^\d+\.\d+$/)
    expect(buildInfo().version).not.toBe("unknown")
  })

  test("display version is two numbers even with a nonzero patch", () => {
    expect(displayVersion("0.3.0")).toBe("0.3")
    expect(displayVersion("0.3.1")).toBe("0.3")
    expect(displayVersion("1.0.12")).toBe("1.0")
    expect(displayVersion("0.4.0-beta.1")).toBe("0.4")
    expect(displayVersion("unknown")).toBe("unknown")
    expect(displayVersion("")).toBe("unknown")
    expect(displayVersion(null)).toBe("unknown")
  })

  test("the banner carries the same version", () => {
    expect(banner()).toContain(`maxrouter/${buildInfo().version}`)
    expect(banner()).toContain(buildInfo().runtime)
  })

  test("no source file hardcodes a package version", () => {
    // A second copy is how the drift happened. The version lives in
    // package.json and is read by version.mjs; nothing else may define it.
    const sources = shippedPaths(pkg.files, MODULE_EXTS)
    // The previously hardcoded five stay covered, and every shipped
    // module (bin, extension, examples, shipped scripts included)
    // is scanned now.
    for (const file of ["src/browser/runtime.mjs", "src/core/version.mjs",
      "opencode.mjs", "opencode2.mjs", "index.mjs",
      "scripts/setup-existing-browser.mjs", "examples/smoke.mjs",
      "extension/background.js", "bin/maxrouter.mjs"])
      expect(sources).toContain(file)
    for (const file of sources) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
      expect(text, file).not.toContain("PACKAGE_VERSION")
      // The old stale value must not survive anywhere in source.
      expect(text, file).not.toContain('"2.1.0"')
    }
  })

  test("version scan set is derived from the package.json files allowlist", () => {
    // Regression: a newly shipped scripts/*.mjs entry, or a new
    // examples/*.mjs under the shipped examples directory, must be
    // scanned without anyone extending a hardcoded list.
    expect(shippedPaths(["scripts/example-shipped.mjs"], MODULE_EXTS))
      .toEqual(["scripts/example-shipped.mjs"])
    expect(shippedPaths(["examples"], MODULE_EXTS))
      .toContain("examples/smoke.mjs")
    expect(shippedPaths(["README.md", "scripts/setup-windows.ps1",
      "!**/*.pem"], MODULE_EXTS)).toEqual([])
    // Derivation is allowlist-bound: unshipped scripts stay out.
    expect(shippedPaths(pkg.files, MODULE_EXTS))
      .not.toContain("scripts/build-version.mjs")
  })

  test("the package version is a valid semver", () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/)
  })

  test("internal three-part form never appears in user-visible docs or UI", () => {
    // Owner rule: the package.json three-part form is internal only.
    // Allowlist: package.json / package-lock.json themselves, test
    // files, and comment-only lines in source. Everything a user can
    // read -- docs, changelog, workflow, UI/host strings -- must use
    // the two-number display form (tarball included).
    const internal = pkg.version
    expect(internal).toMatch(/^\d+\.\d+\.\d+$/)
    const walk = (dir, exts) => readdirSync(new URL(`../${dir}`, import.meta.url),
      { withFileTypes: true }).flatMap((entry) => {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) return walk(rel, exts)
      return exts.some((ext) => entry.name.endsWith(ext)) ? [rel] : []
    })
    // Union, never a replacement: the previous walks (all docs/,
    // integrations/, workflows, AGENTS.md) stay, and every shipped
    // text file from the allowlist joins them -- extension UI,
    // examples and the shipped Windows scripts were previously
    // missed by this user-visible scan.
    const docs = [...new Set(["README.md", "CHANGELOG.md", "AGENTS.md",
      "SECURITY.md", "CONTRIBUTING.md", ...walk("docs", [".md"]),
      ...walk("integrations", [".md"]), ...walk(".github/workflows", [".yml"]),
      ...shippedPaths(pkg.files,
        [".md", ".html", ".css", ".ps1", ".json", ".jsonc", ".yml", ".yaml"])])]
    // A prerelease of another product (DSH 0.3.0-rc.4) is not our
    // internal version; only the bare three-part form is forbidden.
    const bare = new RegExp(`(?<![0-9.])${internal.replaceAll(".", "\\.")}(?![0-9A-Za-z.+-])`)
    for (const file of docs) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
      expect(text, file).not.toMatch(bare)
      expect(text, file).not.toContain(`maxrouter-${internal}.tgz`)
    }
    const sources = [...new Set([...walk("src", [".mjs", ".ts"]),
      ...walk("bin", [".mjs"]), ...walk("integrations", [".mjs", ".ts"]),
      "index.mjs", "opencode.mjs", "opencode2.mjs",
      ...shippedPaths(pkg.files, MODULE_EXTS)])]
    for (const file of sources) {
      const lines = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
      expect(lines.join("\n"), file).not.toMatch(bare)
    }
    // The release workflow renames npm's internal pack filename to
    // the two-number display name before attaching it.
    const workflow = readFileSync(
      new URL("../.github/workflows/release.yml", import.meta.url), "utf8")
    expect(workflow).toContain('display="maxrouter-${GITHUB_REF_NAME#v}.tgz"')
    // Docs+src+bin+integrations tree walk: measured 1391ms at
    // load ~5, over a quarter of the 5s default before the
    // parallel-lane load ~20-27 that timed out sibling scans.
  }, 30000)
})
