// test/version.test.mjs
//
// The version has one source: package.json, read at runtime by
// src/core/version.mjs. A hardcoded copy in the registry drifted (2.1.0
// while the package was 2.2.0) and made the User-Agent lie. These tests
// fail the suite if the package and the runtime ever disagree again.

import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { buildInfo, banner, displayVersion } from "../src/core/version.mjs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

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
    const sources = ["src/browser/runtime.mjs", "src/core/version.mjs", "opencode.mjs", "opencode2.mjs", "index.mjs"]
    for (const file of sources) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
      expect(text).not.toContain("PACKAGE_VERSION")
      // The old stale value must not survive anywhere in source.
      expect(text).not.toContain('"2.1.0"')
    }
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
    const docs = ["README.md", "CHANGELOG.md", "AGENTS.md", "SECURITY.md",
      "CONTRIBUTING.md", ...walk("docs", [".md"]),
      ...walk("integrations", [".md"]), ...walk(".github/workflows", [".yml"])]
    // A prerelease of another product (DSH 0.3.0-rc.4) is not our
    // internal version; only the bare three-part form is forbidden.
    const bare = new RegExp(`(?<![0-9.])${internal.replaceAll(".", "\\.")}(?![0-9A-Za-z.+-])`)
    for (const file of docs) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
      expect(text, file).not.toMatch(bare)
      expect(text, file).not.toContain(`maxrouter-${internal}.tgz`)
    }
    const sources = [...walk("src", [".mjs", ".ts"]), ...walk("bin", [".mjs"]),
      ...walk("integrations", [".mjs", ".ts"]),
      "index.mjs", "opencode.mjs", "opencode2.mjs"]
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
  })
})
