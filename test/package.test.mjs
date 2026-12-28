// test/package.test.mjs
//
// What ships is not what the tests import. The suite runs against the
// checkout, so a file missing from `files` is invisible to it — which is how
// PR #4 shipped a tarball without an entry point.
//
// These tests read package.json and the pack list, not the working tree.

import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"

const root = new URL("../", import.meta.url)
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"))

describe("package: the declared surface exists", () => {
  test("every entry in files exists on disk", () => {
    for (const entry of pkg.files) {
      if (entry.startsWith("!")) continue // negation, not a path
      expect({ entry, exists: existsSync(new URL(entry, root)) }).toEqual({ entry, exists: true })
    }
  })

  test("the three documented entry points are shipped", () => {
    for (const entry of ["opencode.mjs", "opencode2.mjs", "index.mjs"]) {
      expect({ entry, shipped: pkg.files.includes(entry) }).toEqual({ entry, shipped: true })
    }
  })

  test("the docs a user needs are shipped", () => {
    // CHANGELOG.md is the README's changelog link target and
    // CONTRIBUTING.md carries the release rules; both must ship or
    // the tarball's own docs point at missing files.
    for (const doc of ["README.md", "SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md"]) {
      expect({ doc, shipped: pkg.files.includes(doc) }).toEqual({ doc, shipped: true })
    }
  })

  // The tarball ships user docs by explicit allowlist, never the whole
  // docs/ tree: internal working docs (plans, audits, readiness and
  // research notes, agent policy) stay in the repository only. A new
  // docs/*.md file fails the classification test below until it is
  // deliberately added to one of the two lists.
  const shippedDocs = [
    "docs/ACCOUNTS.md", "docs/ARENA-RUNBOOK.md", "docs/BROWSER-MAPPING.md",
    "docs/BUG-BUNDLE.md",
    "docs/COOKIES.md", "docs/DEEPSEEK-CHAT.md", "docs/DIAGNOSTICS.md",
    "docs/EXISTING-BROWSER.md", "docs/HOSTS-AND-AGENTS.md",
    "docs/INSTALL-DEEPSEEK-HARNESS.md", "docs/INSTALL-MAGPIE.md",
    "docs/INSTALL-OPENCODE.md", "docs/LIVE-PROOF.md",
    "docs/ONE-BROWSER.md", "docs/QUICKSTART.md",
    "docs/SESSIONS.md",
    "docs/SINGLE-TAB-MODEL-TESTS.md"
  ]
  const internalDocs = [
    "docs/ACCEPTANCE-MATRIX.md", "docs/ARENA-PUBLIC-CATALOGUE.md",
    "docs/COMPLETION-PLAN.md", "docs/HANDOFF-2026-12-22-OWNER-CHANGES.md",
    "docs/HANDOFF-2026-12-24-CI-TRUTH-WINDOWS-LANE.md",
    "docs/HANDOFF-2026-12-24-DISCOVERY-LANE.md",
    "docs/HANDOFF-2026-12-24-FIXER-LANE.md",
    "docs/HANDOFF-2026-12-24-LEGACY-MONITOR-LANE.md",
    "docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md",
    "docs/HANDOFF-2026-12-24-BUG-MONITOR-POWER.md",
    "docs/HARDENING-PATTERNS.md",
    "docs/OSS-HARNESS-RESEARCH.md", "docs/PUBLIC-UI-REVIEW.md",
    "docs/READINESS.md", "docs/SEVEN-SITE-COMPLETION-AUDIT.md",
    "docs/TESTING.md"
  ]

  test("only the allowlisted user docs ship, no wholesale docs tree", () => {
    expect(pkg.files).not.toContain("docs")
    expect(pkg.files).not.toContain("AGENTS.md")
    expect(pkg.files.filter((f) => f.startsWith("docs/")).sort())
      .toEqual([...shippedDocs].sort())
    for (const doc of internalDocs)
      expect({ doc, shipped: pkg.files.includes(doc) })
        .toEqual({ doc, shipped: false })
    // No handoff/working notes by any name.
    expect(pkg.files.some((f) => /HANDOFF/i.test(f))).toBe(false)
  })

  test("every docs file is classified shipped or internal", () => {
    const onDisk = readdirSync(new URL("docs/", root))
      .filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`).sort()
    expect(onDisk).toEqual([...shippedDocs, ...internalDocs].sort())
  })

  test("shipped docs link internal docs on GitHub, not missing files", () => {
    for (const doc of ["README.md", "CONTRIBUTING.md", "SECURITY.md", ...shippedDocs]) {
      const text = readFileSync(new URL(doc, root), "utf8")
      for (const internal of [...internalDocs, "AGENTS.md"]) {
        const name = internal.replace("docs/", "")
        expect({ doc, internal, dangling: text.includes(`](${name})`) || text.includes(`](docs/${name})`) || text.includes(`](../${name})`) })
          .toEqual({ doc, internal, dangling: false })
      }
    }
  })

  test("the examples are shipped, because the README points at them", () => {
    expect(pkg.files).toContain("examples")
    expect(readFileSync(new URL("README.md", root), "utf8")).toContain("examples/")
  })

  test("runtime dependencies are the browser driver and local MCP protocol SDK", () => {
    expect(Object.keys(pkg.dependencies || {}).sort()).toEqual(["@modelcontextprotocol/sdk", "playwright-core"])
  })

  test("credential-shaped files are negated out of the tarball", () => {
    for (const negation of ["!**/.env", "!**/.env.*", "!**/*.pem",
      "!**/*.key", "!**/*.p12", "!**/*.pfx", "!**/id_rsa*",
      "!**/id_ed25519*", "!**/*credential*", "!**/*secret*",
      "!**/*.token", "!**/.npmrc"])
      expect(pkg.files).toContain(negation)
    // Negations come after every inclusion, or npm would re-include.
    const firstNegation = pkg.files.findIndex((f) => f.startsWith("!"))
    expect(pkg.files.slice(firstNegation).every((f) => f.startsWith("!")))
      .toBe(true)
  })

  test("runtime dependencies are exact pins matching the lockfile", () => {
    const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"))
    for (const [name, range] of Object.entries(pkg.dependencies)) {
      expect(range).toMatch(/^\d+\.\d+\.\d+$/)
      expect(lock.packages[`node_modules/${name}`].version).toBe(range)
      expect(lock.packages[""].dependencies[name]).toBe(range)
    }
  })

  test("prepack builds dist before packing", () => {
    expect(pkg.scripts.prepack).toContain("npm run build")
    expect(pkg.scripts.prepack).toContain("scripts/build-version.mjs")
  })
})

describe("package: exports match how each entry is loaded", () => {
  test("exports[\".\"] is the dual-face entry, so a V1/Magpie root loader sees providers", () => {
    // opencode.mjs carries both faces: the eight named V1/Magpie provider
    // functions and the default { id, setup } OpenCode 2.x requires.
    // Pointing "." at opencode2.mjs alone gave root loaders zero providers.
    expect(pkg.exports["."].default).toBe("./opencode.mjs")
    expect(pkg.exports["."].types).toBe("./opencode.d.mts")
  })

  test("the root entry exposes eight legacy providers plus 32 account slots, no default", async () => {
    const rootEntry = await import(new URL(pkg.exports["."].default, root))
    const providers = [
      "ArenaAuthPlugin", "AskAIPlugin", "DeepSeekChatPlugin", "DuckAIPlugin", "G4FPlugin",
      "GemmaPlugin", "InfinallAuthPlugin", "T3ChatPlugin"
    ]
    // Predeclared per-account slots (8 sites x slots 2-5): static
    // names, dynamic values; absent/disabled slots return empty
    // hooks so Magpie registers no fake provider or sign-in.
    const slots = ["DuckAI", "G4F", "AskAI", "T3Chat", "Gemma", "Infinall", "Arena", "DeepSeek"]
      .flatMap((prefix) => [2, 3, 4, 5].map((slot) => `${prefix}Account${slot}Plugin`))
    for (const name of [...providers, ...slots]) {
      expect({ name, type: typeof rootEntry[name] }).toEqual({ name, type: "function" })
    }
    // A default {id,...} makes Magpie ignore every named export.
    expect(rootEntry.default).toBeUndefined()
    expect(Object.keys(rootEntry).sort()).toEqual([...providers, ...slots].sort())
  })

  test("the 2.x-only entry is reachable by its own export", () => {
    expect(pkg.exports["./opencode2.mjs"].default).toBe("./opencode2.mjs")
  })

  test("./server is the 2.x entry OpenCode 2.x loads", () => {
    expect(pkg.exports["./server"].default).toBe("./opencode2.mjs")
    expect(pkg.exports["./server"].types).toBe("./opencode2.d.mts")
  })

  test("index.mjs is explicitly exported for tests and tooling", () => {
    expect(pkg.exports["./index.mjs"].default).toBe("./index.mjs")
    expect(pkg.exports["./index.mjs"].types).toBe("./index.d.mts")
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

describe("package: existing-browser install docs install deps before CLI verify", () => {
  test("extracted-tarball steps run npm install before existing-browser ping", () => {
    // An extracted release tarball has no node_modules; the CLI imports
    // playwright-core, so the documented ping/open/state verify step
    // crashes with ERR_MODULE_NOT_FOUND unless deps are installed first.
    // (Native host + setup script are dep-free; only the CLI needs this.)
    const doc = readFileSync(new URL("docs/EXISTING-BROWSER.md", root), "utf8")
    const displayVersion = pkg.version.split(".").slice(0, 2).join(".")
    const winInstall = `npm install --prefix "$env:USERPROFILE\\maxrouter-${displayVersion}\\package" --omit=dev --ignore-scripts --no-audit --no-fund`
    const ping = "existing-browser ping"
    expect(doc).toContain(winInstall)
    expect(doc.indexOf(winInstall)).toBeGreaterThan(-1)
    expect(doc.indexOf(winInstall)).toBeLessThan(doc.indexOf(ping))
    // macOS/Linux paragraph carries the same deps step for the package root.
    expect(doc).toContain(
      "npm install --omit=dev --ignore-scripts --no-audit --no-fund")
  })
})

describe("package: default test gate includes browser fixtures", () => {
  test("npm test / check run unit plus .node.mjs Chromium fixtures", () => {
    // bun test naming never picks up *.node.mjs, so a bun-only default
    // silently hid the Duck 418 fixture failure behind a green suite.
    // test:unit builds first, then goes through the platform-aware
    // wrapper, which is what actually runs bun test (isolated,
    // parallel workers: 4 off Windows, 2 on Windows). Pin the exact
    // script so neither the build step nor the wrapper can silently
    // drop, and pin the wrapper's isolation/parallel flags below.
    expect(pkg.scripts["test:unit"])
      .toBe("npm run build && node scripts/test-unit.mjs")
    const wrapper = readFileSync(
      new URL("scripts/test-unit.mjs", root), "utf8")
    expect(wrapper).toContain('"test", "--isolate"')
    expect(wrapper).toContain("--parallel=")
    expect(pkg.scripts["test:browser"])
      .toBe("node --test test/browser/*.node.mjs")
    expect(pkg.scripts.test).toContain("test:unit")
    expect(pkg.scripts.test).toContain("test:browser")
    expect(pkg.scripts.check).toContain("npm test")
    // The glob must actually cover the Duck 418 diagnosis fixture.
    expect(existsSync(new URL(
      "test/browser/duck-stall-diagnosis.node.mjs", root))).toBe(true)
  })
})
