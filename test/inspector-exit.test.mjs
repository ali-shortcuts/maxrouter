import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// Regression (hunter lane, CI truth): inspector cleanup failure exited
// 0 and extra CLI args were silently ignored.
const INSPECTORS = [
  ["inspect-controls.mjs", ["duckai", "extra"]],
  ["inspect-arena-menus.mjs", ["extra"]],
]

test("inspector cleanup failure sets a non-zero exit code", () => {
  for (const [name] of INSPECTORS) {
    const source = readFileSync(new URL(`../bin/${name}`, import.meta.url), "utf8")
    expect(source).toContain("BROWSER_RUNTIME_CLEANUP_PENDING")
    expect(source).toContain("BROWSER_PROFILE_CLEANUP_FAILED")
    // Both cleanup paths must mark the process failed, not just log.
    const cleanup = source.slice(source.indexOf("BROWSER_RUNTIME_CLEANUP_PENDING"))
    expect(cleanup).toContain("process.exitCode = 1")
  }
})

test("inspector extra args are refused with non-zero exit", () => {
  for (const [name, args] of INSPECTORS) {
    const run = spawnSync(process.execPath,
      [fileURLToPath(new URL(`../bin/${name}`, import.meta.url)), ...args],
      { encoding: "utf8", timeout: 30_000, input: "" })
    expect(run.status).not.toBe(0)
  }
}, 120_000)
