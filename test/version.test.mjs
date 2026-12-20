// test/version.test.mjs
//
// The version has one source: package.json, read at runtime by
// src/core/version.mjs. A hardcoded copy in the registry drifted (2.1.0
// while the package was 2.2.0) and made the User-Agent lie. These tests
// fail the suite if the package and the runtime ever disagree again.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { buildInfo, banner } from "../src/core/version.mjs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

describe("version: one source of truth", () => {
  test("display version is two numbers; internal semver stays internal", () => {
    // Owner rule: v0.2, v0.3, ..., v1.0 everywhere user-visible.
    expect(buildInfo().internalVersion).toBe(pkg.version)
    expect(buildInfo().version).toBe(pkg.version.replace(/\.0$/, ""))
    expect(buildInfo().version).toMatch(/^\d+\.\d+$/)
    expect(buildInfo().version).not.toBe("unknown")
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
})
