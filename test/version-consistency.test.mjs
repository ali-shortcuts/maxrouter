// test/version-consistency.test.mjs
//
// Every user-visible version surface must agree on the two-number
// display version derived from package.json: the extension
// manifest(s), the README current-version line, and the latest
// released CHANGELOG section. The changelog must also have no
// missing release section: 0.3 shipped (tag v0.3, 2026-12-21) while
// its section had been renamed forward into [0.4], leaving a silent
// 0.4 -> 0.2 jump. These tests fail if any surface drifts or a
// released section goes missing again. They are version-agnostic:
// they pass on 0.4 today and on 0.5 once that bump lands everywhere.

import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

const pkg = JSON.parse(read("package.json"))
const display = pkg.version.split(".").slice(0, 2).join(".")

const tuple = (v) => v.split(".").map(Number)
const cmp = (a, b) => {
  const [aMaj, aMin] = tuple(a)
  const [bMaj, bMin] = tuple(b)
  return aMaj - bMaj || aMin - bMin
}

function manifestPaths(dir) {
  return readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
    .flatMap((entry) => {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) return manifestPaths(rel)
      return entry.name === "manifest.json" ? [rel] : []
    })
}

const changelogSections = [...read("CHANGELOG.md").matchAll(/^## \[(\d+\.\d+)\]/gm)]
  .map((match) => match[1])

describe("version consistency across user-visible surfaces", () => {
  test("package version is internal semver with a two-number display form", () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(display).toMatch(/^\d+\.\d+$/)
  })

  test("every extension manifest carries the display version", () => {
    const manifests = [...manifestPaths("extension"), ...manifestPaths("integrations")]
    // The shipped extension manifest must always be among them.
    expect(manifests).toContain("extension/manifest.json")
    for (const rel of manifests) {
      const manifest = JSON.parse(read(rel))
      expect(manifest.version, rel).toBe(display)
    }
  })

  test("README current version agrees; latest release never leads it", () => {
    const readme = read("README.md")
    const current = readme.match(/\*\*Current version: (\d+\.\d+)\*\*/)
    expect(current, "README current-version line").not.toBeNull()
    expect(current[1]).toBe(display)
    // While a bump is in development the latest release may lag the
    // current version (e.g. current 0.5, latest release 0.4), but it
    // must never be ahead, and it must have a changelog section.
    const latest = readme.match(/\(latest release: (\d+\.\d+)\)/)
    if (latest) {
      expect(cmp(latest[1], display)).toBeLessThanOrEqual(0)
      expect(changelogSections).toContain(latest[1])
    }
  })

  test("latest released CHANGELOG section is the display version", () => {
    expect(changelogSections.length).toBeGreaterThan(0)
    expect(changelogSections[0]).toBe(display)
  })

  test("CHANGELOG release sections descend with none missing", () => {
    const unique = [...new Set(changelogSections)]
    for (let i = 1; i < unique.length; i++) {
      const [prevMaj, prevMin] = tuple(unique[i - 1])
      const [maj, min] = tuple(unique[i])
      expect(cmp(unique[i], unique[i - 1]),
        `${unique[i]} after ${unique[i - 1]}`).toBeLessThan(0)
      if (maj === prevMaj) {
        // Same major: minors step down by exactly one, so a shipped
        // release can never silently lose its section (the 0.3 gap).
        expect(prevMin - min,
          `missing section between ${unique[i - 1]} and ${unique[i]}`).toBe(1)
      } else {
        expect(prevMaj - maj,
          `major jump ${unique[i - 1]} -> ${unique[i]}`).toBe(1)
      }
    }
  })
})
