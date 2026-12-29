// test/prepare-guard.test.mjs
//
// The release tarball ships a prebuilt dist/ and consumers install it
// with --omit=dev, so typescript (a devDependency) is absent and an
// unguarded `prepare: npm run build` failed rc127 (tsc not found) on
// the extracted-tarball route without --ignore-scripts. scripts/
// prepare.mjs guards that: build when tsc is installed, skip when a
// complete prebuilt dist/ ships, fail with the exact why/where/next
// step otherwise. These tests drive the script against fixture roots.

import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
// fileURLToPath, not URL.pathname: on Windows pathname is
// "/D:/a/..." and the spawned runtime cannot find that module.
const script = fileURLToPath(new URL("scripts/prepare.mjs", root))
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"))
const distEntries = ["plugin.js", "plugin.d.ts", "config.js", "config.d.ts"]

function runPrepare(fixtureRoot) {
  const result = spawnSync(process.execPath, [script, fixtureRoot], {
    encoding: "utf8",
    timeout: 30000,
  })
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "" }
}

function fixture(setup) {
  mkdirSync(tmpdir(), { recursive: true })
  const dir = mkdtempSync(join(tmpdir(), "maxrouter-prepare-"))
  try {
    setup(dir)
    return runPrepare(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function writeDist(dir, overrides = {}) {
  mkdirSync(join(dir, "dist"), { recursive: true })
  for (const entry of distEntries) {
    if (entry in overrides) {
      if (overrides[entry] !== null) writeFileSync(join(dir, "dist", entry), overrides[entry])
    } else {
      writeFileSync(join(dir, "dist", entry), "export {}\n")
    }
  }
}

function writeTsc(dir, source) {
  mkdirSync(join(dir, "node_modules", "typescript", "bin"), { recursive: true })
  writeFileSync(join(dir, "node_modules", "typescript", "bin", "tsc"), source)
  writeFileSync(join(dir, "tsconfig.json"), "{}\n")
}

function expectPreciseFailure(result) {
  expect(result.stderr).toContain("maxrouter prepare failed:")
  expect(result.stderr).toContain("Why:")
  expect(result.stderr).toContain("Where: scripts/prepare.mjs")
  expect(result.stderr).toContain("Next step:")
}

describe("prepare guard", () => {
  test("package.json prepare runs the guard and the guard ships", () => {
    expect(pkg.scripts.prepare).toBe("node scripts/prepare.mjs")
    expect(pkg.files).toContain("scripts/prepare.mjs")
  })

  test("complete prebuilt dist without tsc skips the build", () => {
    const result = fixture((dir) => writeDist(dir))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("skipping build")
  })

  test("incomplete dist without tsc fails with exact why/where/next", () => {
    const result = fixture((dir) => {
      mkdirSync(join(dir, "dist"))
      writeFileSync(join(dir, "dist", "plugin.js"), "export {}\n")
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dist/ is incomplete")
    expect(result.stderr).toContain("dist/plugin.d.ts is missing")
    expectPreciseFailure(result)
  })

  test("empty dist entry without tsc is incomplete, not a complete build", () => {
    const result = fixture((dir) => writeDist(dir, { "plugin.js": "" }))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dist/ is incomplete")
    expect(result.stderr).toContain("dist/plugin.js is empty")
    expectPreciseFailure(result)
  })

  test("dist missing the declared config entry is incomplete", () => {
    const result = fixture((dir) => writeDist(dir, { "config.js": null }))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dist/config.js is missing")
    expectPreciseFailure(result)
  })

  test("dist entry that is a directory is incomplete, not complete", () => {
    const result = fixture((dir) => {
      writeDist(dir, { "plugin.d.ts": null })
      mkdirSync(join(dir, "dist", "plugin.d.ts"))
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dist/plugin.d.ts is not a regular file")
    expectPreciseFailure(result)
  })

  test("dist as a file fails precisely instead of throwing", () => {
    const result = fixture((dir) => {
      writeFileSync(join(dir, "dist"), "not a directory\n")
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dist exists but is not a directory")
    expectPreciseFailure(result)
  })

  test("neither tsc nor dist fails with exact why/where/next", () => {
    const result = fixture(() => {})
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("no prebuilt dist/ directory")
    expectPreciseFailure(result)
  })

  test("installed tsc builds and its exit code is propagated", () => {
    const result = fixture((dir) => {
      writeTsc(
        dir,
        [
          "const { mkdirSync, writeFileSync } = require('node:fs')",
          "if (!process.argv.includes('-p')) process.exit(9)",
          "mkdirSync('dist', { recursive: true })",
          `for (const entry of ${JSON.stringify(distEntries)}) writeFileSync('dist/' + entry, 'export {}\\n')`,
          "",
        ].join("\n"),
      )
    })
    expect(result.status).toBe(0)
  })

  test("failing tsc exit code is propagated, not masked, with exact why/where/next", () => {
    const result = fixture((dir) => writeTsc(dir, "process.exit(7)\n"))
    expect(result.status).toBe(7)
    expect(result.stderr).toContain("exited with code 7")
    expect(result.stderr).toContain("node node_modules/typescript/bin/tsc -p tsconfig.json")
    expectPreciseFailure(result)
  })

  test("tsc path that is a directory fails precisely, not with a raw Node error", () => {
    const result = fixture((dir) => {
      mkdirSync(join(dir, "node_modules", "typescript", "bin", "tsc"), { recursive: true })
      writeFileSync(join(dir, "tsconfig.json"), "{}\n")
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("node_modules/typescript/bin/tsc is not a regular file")
    expect(result.stderr).not.toContain("node:internal")
    expectPreciseFailure(result)
  })

  test("empty tsc file fails precisely instead of silently succeeding", () => {
    const result = fixture((dir) => writeTsc(dir, ""))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("node_modules/typescript/bin/tsc is empty")
    expectPreciseFailure(result)
  })

  test("broken tsc source keeps nonzero exit and adds exact why/where/next", () => {
    const result = fixture((dir) => writeTsc(dir, "this is not valid javascript (((\n"))
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("node node_modules/typescript/bin/tsc -p tsconfig.json")
    expectPreciseFailure(result)
  })

  test("tsc exiting 0 without producing dist fails precisely", () => {
    const result = fixture((dir) => writeTsc(dir, "process.exit(0)\n"))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("exited with code 0")
    expect(result.stderr).toContain("dist/ is incomplete")
    expect(result.stderr).toContain("dist/plugin.js is missing")
    expectPreciseFailure(result)
  })
})
