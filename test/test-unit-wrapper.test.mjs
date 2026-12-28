// The unit-suite runner picks its bun worker count by platform:
// 4 workers fit the Ubuntu CI runners, but 4 workers on
// windows-latest oversubscribed the runner and starved tests into
// bun's default 5-second per-test timeout (CI round 3: Windows leg
// 70 failures, Ubuntu legs green), so Windows gets 2. Round 4 at
// 2 workers still failed 71: most were deterministic Windows-only
// test bugs (fixed in those tests), the rest spawn/filesystem
// tests that legitimately exceed 5 seconds on windows-latest, so
// Windows also gets a 30-second default per-test timeout (explicit
// per-test budgets still win in bun; assertions unchanged). These
// tests pin those choices, argument forwarding, and bun
// resolution, plus the wrapper process exit codes (dry-run
// resolves and exits 0; a bun failure propagates non-zero instead
// of reading green).

import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  bunCandidates,
  bunTestArgs,
  parallelWorkers,
  resolveBun,
  testTimeoutMs,
} from "../scripts/test-unit.mjs"

describe("test-unit wrapper: platform worker count", () => {
  test("Windows is capped at 2 workers, other platforms at 4", () => {
    expect(parallelWorkers("win32", 4)).toBe(2)
    expect(parallelWorkers("win32", 16)).toBe(2)
    expect(parallelWorkers("linux", 4)).toBe(4)
    expect(parallelWorkers("linux", 16)).toBe(4)
    expect(parallelWorkers("darwin", 8)).toBe(4)
  })

  test("never more workers than the machine can run, never zero", () => {
    expect(parallelWorkers("linux", 2)).toBe(2)
    expect(parallelWorkers("win32", 1)).toBe(1)
    expect(parallelWorkers("linux", 0)).toBe(4)
    expect(parallelWorkers("win32", Number.NaN)).toBe(2)
  })
})

describe("test-unit wrapper: bun test arguments", () => {
  test("isolation always, platform parallel by default", () => {
    expect(bunTestArgs([], "linux", 4))
      .toEqual(["test", "--isolate", "--parallel=4"])
    expect(bunTestArgs([], "win32", 4))
      .toEqual(["test", "--isolate", "--parallel=2", "--timeout=30000"])
  })

  test("Windows default timeout is 30s, other platforms keep bun's", () => {
    expect(testTimeoutMs("win32")).toBe(30_000)
    expect(testTimeoutMs("linux")).toBeNull()
    expect(testTimeoutMs("darwin")).toBeNull()
    // No --timeout flag is invented off Windows.
    expect(bunTestArgs([], "darwin", 8))
      .toEqual(["test", "--isolate", "--parallel=4"])
  })

  test("caller arguments are forwarded verbatim after the defaults", () => {
    expect(bunTestArgs(["test/package.test.mjs"], "win32", 4)).toEqual([
      "test", "--isolate", "--parallel=2", "--timeout=30000",
      "test/package.test.mjs",
    ])
  })

  test("an explicit --timeout overrides the Windows default once", () => {
    expect(bunTestArgs(["--timeout=5000"], "win32", 4)).toEqual([
      "test", "--isolate", "--parallel=2", "--timeout=5000",
    ])
    expect(bunTestArgs(["--timeout", "5000"], "win32", 4)).toEqual([
      "test", "--isolate", "--parallel=2", "--timeout", "5000",
    ])
  })

  test("an explicit --parallel overrides the platform default once", () => {
    expect(bunTestArgs(["--parallel=1"], "linux", 4))
      .toEqual(["test", "--isolate", "--parallel=1"])
    // Explicit parallel still gets the Windows timeout default.
    expect(bunTestArgs(["--parallel", "3"], "win32", 4))
      .toEqual(["test", "--isolate", "--timeout=30000",
        "--parallel", "3"])
  })
})

describe("test-unit wrapper: bun binary resolution", () => {
  const root = join("repo", "root")

  test("the pinned bun.exe is preferred on every platform", () => {
    const pinned = join(root, "node_modules", "bun", "bin", "bun.exe")
    expect(bunCandidates(root, "win32")[0]).toBe(pinned)
    expect(bunCandidates(root, "linux")[0]).toBe(pinned)
    expect(resolveBun(root, "win32", () => true)).toBe(pinned)
  })

  test("Windows falls back to the .bin shims, POSIX to .bin/bun", () => {
    expect(bunCandidates(root, "win32")).toContain(
      join(root, "node_modules", ".bin", "bun.cmd"))
    expect(bunCandidates(root, "linux")).toContain(
      join(root, "node_modules", ".bin", "bun"))
    expect(bunCandidates(root, "linux")).not.toContain(
      join(root, "node_modules", ".bin", "bun.cmd"))
    const cmdOnly = (path) => path.endsWith("bun.cmd")
    expect(resolveBun(root, "win32", cmdOnly))
      .toBe(join(root, "node_modules", ".bin", "bun.cmd"))
  })

  test("no installed bun falls back to PATH lookup", () => {
    expect(resolveBun(root, "linux", () => false)).toBe("bun")
    expect(resolveBun(root, "win32", () => false)).toBe("bun")
  })
})

describe("test-unit wrapper: process exit codes", () => {
  const script = fileURLToPath(
    new URL("../scripts/test-unit.mjs", import.meta.url))
  const runWrapper = (argv) => spawnSync(
    process.execPath, [script, ...argv],
    { encoding: "utf8", timeout: 30_000 })

  test("--dry-run prints the resolved command and exits 0", () => {
    const result = runWrapper(["--dry-run"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("test --isolate --parallel=")
    expect(result.stdout).toContain(`platform ${process.platform}`)
  })

  test("a bun failure propagates as a non-zero exit, never green", () => {
    // No test file matches this filter, so bun exits non-zero
    // without running any test; the wrapper must pass that through.
    const result = runWrapper(["test/does-not-exist-xyz.test.mjs"])
    expect(result.error).toBeUndefined()
    expect(result.status).not.toBe(0)
    expect(result.status).not.toBeNull()
  })
})
