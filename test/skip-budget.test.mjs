import { test, expect } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Skip-count budget (audit 2026-12-24): conditional skips are
// legitimate only where a platform capability or an optional
// pinned dependency is genuinely absent, and each such skip must
// be visible in this inventory. Nothing previously failed if the
// skip count grew, so a red test could quietly become a skip.
// Raising a budget requires updating the inventory comment below
// with the reason; lowering it when skips are removed is required
// in the same change.
//
// Inventory (38 conditional registrations; +3 from the audit-ext
// lane: win32/symlink-capability skips in audit-ext tests):
// - Chromium fixture absent in unit legs, run in browser files-1/3:
//   accounts-activation fixtureTest x6.
// - DSH adapter pinned packages absent outside the DSH CI job
//   (import failure itself fails loud; see loadDshAdapter):
//   hosts2-agent-loop x2, deepseek-harness x4.
// - Symlink creation capability probe: cdp-launch, policy,
//   security-config-trust-lane7 x2, security-overnight, self-update,
//   profile-root-migration (7).
// - POSIX mode-bit semantics, no Windows analogue asserted yet:
//   config-trust x6, security-config-trust-lane7 x2 (8).
// - Windows-skip (POSIX wrapper/IPC/mode semantics):
//   security-mediums x3, security-overnight x2, existing-browser,
//   final-accounts-lane unixOnly, complete-setup-b (8).
// Runtime skips in Chromium fixtures: one-browser-chromium t.skip
// x2 (Linux /proc), cdp-launch.node headed-display { skip: } x1.
const CONDITIONAL_BUDGET = 38
const RUNTIME_BUDGET = 3

const testRoot = fileURLToPath(new URL(".", import.meta.url))

function testFiles(dir = testRoot) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return testFiles(path)
    return /\.test\.mjs$|\.node\.mjs$/.test(entry.name) ? [path] : []
  })
}

test("skip registrations stay within the audited budget", () => {
  let conditional = 0
  let runtime = 0
  const offenders = []
  for (const file of testFiles()) {
    if (file.endsWith("skip-budget.test.mjs")) continue
    const text = readFileSync(file, "utf8")
    // Direct test.skipIf(...) registrations, plus alias uses
    // (fixtureTest/unixOnly bound to test.skipIf in their file).
    conditional += [...text.matchAll(/test\.skipIf\(/g)].length
    conditional += [...text.matchAll(/\bfixtureTest\(/g)].length
    conditional += [...text.matchAll(/\bunixOnly\(/g)].length
    // Alias definitions are counted once above as test.skipIf but
    // register nothing by themselves.
    conditional -= [...text.matchAll(/const (?:fixtureTest|unixOnly) = test\.skipIf\(/g)].length
    runtime += [...text.matchAll(/\bt\.skip\(/g)].length
    runtime += [...text.matchAll(/\{\s*skip:/g)].length
    // Unconditional skip/only/todo is never legitimate here.
    if (/\b(?:test|it|describe)\.(?:skip|only|todo)\(/.test(text))
      offenders.push(file)
  }
  expect(offenders).toEqual([])
  expect(conditional).toBeLessThanOrEqual(CONDITIONAL_BUDGET)
  expect(runtime).toBeLessThanOrEqual(RUNTIME_BUDGET)
  // The budget is exact, not headroom: unused budget means a skip
  // was removed and this inventory must shrink with it.
  expect(conditional).toBe(CONDITIONAL_BUDGET)
  expect(runtime).toBe(RUNTIME_BUDGET)
})
