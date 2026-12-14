// test/package.test.mjs
//
// What ships is not what the tests import. The suite runs against the
// checkout, so a file missing from `files` is invisible to it — which is how
// PR #4 shipped a tarball without an entry point.
//
// These tests read package.json and the pack list, not the working tree.

import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"

const root = new URL("../", import.meta.url)
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"))

describe("package: the declared surface exists", () => {
  test("every entry in files exists on disk", () => {
    for (const entry of pkg.files) {
      expect({ entry, exists: existsSync(new URL(entry, root)) }).toEqual({ entry, exists: true })
    }
  })

  test("the three documented entry points are shipped", () => {
    for (const entry of ["opencode.mjs", "opencode2.mjs", "index.mjs"]) {
      expect({ entry, shipped: pkg.files.includes(entry) }).toEqual({ entry, shipped: true })
    }
  })

  test("the docs a user needs are shipped", () => {
    for (const doc of ["README.md", "SECURITY.md"]) {
      expect({ doc, shipped: pkg.files.includes(doc) }).toEqual({ doc, shipped: true })
    }
  })

  test("the examples are shipped, because the README points at them", () => {
    expect(pkg.files).toContain("examples")
    expect(readFileSync(new URL("README.md", root), "utf8")).toContain("examples/")
  })

  test("runtime dependencies are the browser driver and local MCP protocol SDK", () => {
    expect(Object.keys(pkg.dependencies || {}).sort()).toEqual(["@modelcontextprotocol/sdk", "playwright-core"])
  })
})

describe("package: exports match how each entry is loaded", () => {
  test("exports[\".\"] is the 2.x plugin, which OpenCode 2.x loads from the root", () => {
    expect(pkg.exports["."]).toBe("./opencode2.mjs")
  })

  test("the 1.x entry is reachable by an alias export", () => {
    // opencode.mjs is the package `main`; the exports map publishes it as
    // "server" so a consumer can import it by name.
    expect(pkg.exports["./server"]).toBe("./opencode.mjs")
  })

  test("index.mjs is explicitly exported for tests and tooling", () => {
    expect(pkg.exports["./index.mjs"]).toBe("./index.mjs")
  })

  test("main still points at the 1.x entry", () => {
    expect(pkg.main).toBe("./opencode.mjs")
  })
})
