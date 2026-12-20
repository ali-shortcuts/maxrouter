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
  test("exports[\".\"] is the dual-face entry, so a V1/Magpie root loader sees providers", () => {
    // opencode.mjs carries both faces: the seven named V1/Magpie provider
    // functions and the default { id, setup } OpenCode 2.x requires.
    // Pointing "." at opencode2.mjs alone gave root loaders zero providers.
    expect(pkg.exports["."]).toBe("./opencode.mjs")
  })

  test("the root entry exposes exactly seven providers and no default", async () => {
    const rootEntry = await import(new URL(pkg.exports["."], root))
    const providers = [
      "ArenaAuthPlugin", "AskAIPlugin", "DuckAIPlugin", "G4FPlugin",
      "GemmaPlugin", "InfinallAuthPlugin", "T3ChatPlugin"
    ]
    for (const name of providers) {
      expect({ name, type: typeof rootEntry[name] }).toEqual({ name, type: "function" })
    }
    // A default {id,...} makes Magpie ignore every named export.
    expect(rootEntry.default).toBeUndefined()
    expect(Object.keys(rootEntry).sort()).toEqual([...providers].sort())
  })

  test("the 2.x-only entry is reachable by its own export", () => {
    expect(pkg.exports["./opencode2.mjs"]).toBe("./opencode2.mjs")
  })

  test("./server is the 2.x entry OpenCode 2.x loads", () => {
    expect(pkg.exports["./server"]).toBe("./opencode2.mjs")
  })

  test("index.mjs is explicitly exported for tests and tooling", () => {
    expect(pkg.exports["./index.mjs"]).toBe("./index.mjs")
  })

  test("main still points at the 1.x entry", () => {
    expect(pkg.main).toBe("./opencode.mjs")
  })
})

describe("package: visible version is two-number, internal version stays", () => {
  test("no display field carries the internal three-number version", () => {
    // The user-visible version is v0.2; pkg.version stays three-number for
    // npm tooling and must not leak into fields a host UI displays.
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/)
    const display = [
      pkg.description,
      pkg.magpie?.name,
      ...Object.values(pkg.magpie?.summary || {})
    ]
    for (const field of display) {
      expect(field).not.toContain(pkg.version)
      expect(field).not.toMatch(/\bv?\d+\.\d+\.\d+\b/)
    }
  })

  test("install docs do not show the internal three-number version", () => {
    for (const doc of ["docs/INSTALL-MAGPIE.md", "docs/INSTALL-OPENCODE.md"]) {
      expect(readFileSync(new URL(doc, root), "utf8")).not.toContain(pkg.version)
    }
  })
})
