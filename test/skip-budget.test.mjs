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
// Inventory (54 conditional registrations, re-measured
// 2026-12-29 CI round 5: +1 windows-skip below
// (bug-hunt-cycle82c manifest-copy deletion, added in round 4
// commit 321d798b). The skip is justified, not a hidden red:
// manifest copies are a Linux/macOS shape (Windows registers
// the manifest in the registry and has no copy to delete), and
// the test simulates platform "linux" over a real temp home,
// whose drive-letter path the POSIX path rules in uninstall
// cannot canonicalize against the Windows filesystem, so the
// deletion leg cannot run on a Windows host at all. Before
// that, 53 at the 2026-12-27 sprint86 recount after all
// sprint86 lanes landed
// on 38be1766: the previous 50 was stale by +3
// sprint86-dsh-opencode-lane registrations, same DSH
// pinned-package reason as the existing eight below (its
// loadDshAdapter returns null only when the @deepseek-ai/
// import fails and MAXROUTER_REQUIRE_DSH_ADAPTER is not "1";
// any other import failure throws). Before that, cycle 22 was
// 44; +6 symlink-capability registrations since
// (bug-hunt-cycle61a describe x3, bug-hunt-cycle65c x1,
// bug-hunt-cycle82c x2), same symlink-probe reason as the
// existing ten below. Cycle 13 was 43: the previous 38 was
// stale: +1 DSH deepseek-harness, +3 bug-hunt-cycle8 symlink,
// +1 dist-absent self-update closure, and
// existing-browser-setup-audit x3 was counted but unnamed):
// - Chromium fixture absent in unit legs, run in browser files-1/3:
//   accounts-activation fixtureTest x6.
// - DSH adapter pinned packages absent outside the DSH CI job
//   (import failure itself fails loud; see loadDshAdapter):
//   hosts2-agent-loop x2, deepseek-harness x5,
//   bug-hunt-cycle22b x1, sprint86-dsh-opencode-lane x3 (11).
// - Symlink creation capability probe: cdp-launch, policy,
//   security-config-trust-lane7 x2, security-overnight, self-update,
//   profile-root-migration, bug-hunt-cycle8 x3,
//   bug-hunt-cycle61a x3, bug-hunt-cycle65c x1,
//   bug-hunt-cycle82c x2 (16).
// - POSIX mode-bit semantics, no Windows analogue asserted yet:
//   config-trust x6, security-config-trust-lane7 x2 (8).
// - Windows-skip (POSIX wrapper/IPC/mode semantics):
//   security-mediums x3, security-overnight x2, existing-browser,
//   final-accounts-lane unixOnly, complete-setup-b,
//   existing-browser-setup-audit x3, bug-hunt-cycle82c x1
//   (12; one of those is win32-or-no-symlink).
// - Build output absent (dist/plugin.js; the unit leg builds
//   first, a bare docs-gate checkout has no dist):
//   bug-hunt-cycle2-selfupdate x1.
// Runtime skips in Chromium fixtures: one-browser-chromium t.skip
// x2 (Linux /proc), cdp-launch.node headed-display { skip: } x1.
const CONDITIONAL_BUDGET = 54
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
    // Direct (test|it|describe).skipIf(...) registrations, plus
    // uses of ANY alias bound to one in the same file
    // (fixtureTest/unixOnly today; a new alias name must not slip
    // past the budget, which the old hardcoded alias list allowed).
    // H21-9 bypass shapes count too: spaced member access
    // (test . skipIf(), bracket access (test["skipIf"](), and
    // destructured aliases (const { skipIf: x } = test).
    const direct = /\b(?:test|it|describe)\s*(?:\.\s*skipIf|\[\s*["']skipIf["']\s*\])\s*\(/g
    const aliases = [...text.matchAll(
      /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:test|it|describe)\s*(?:\.\s*skipIf|\[\s*["']skipIf["']\s*\])\s*\(/g)]
      .map((match) => match[1])
    const directAliases = aliases.length
    for (const match of text.matchAll(
      /\b(?:const|let|var)\s*\{[^}]*?\bskipIf\s*(?::\s*([A-Za-z_$][\w$]*))?[^}]*\}\s*=\s*(?:test|it|describe)\b/g))
      aliases.push(match[1] ?? "skipIf")
    conditional += [...text.matchAll(direct)].length
    for (const alias of aliases)
      conditional += [...text.matchAll(
        new RegExp(`\\b${alias}\\s*\\(`, "g"))].length
    // Alias definitions are counted once above as a direct
    // skipIf but register nothing by themselves.
    // Alias-of-alias bindings (const y = fixtureTest) register
    // through the first alias; count their uses too.
    for (const alias of [...aliases])
      for (const match of text.matchAll(new RegExp(
        `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${alias}\\b`, "g")))
        if (!aliases.includes(match[1])) {
          aliases.push(match[1])
          conditional += [...text.matchAll(
            new RegExp(`\\b${match[1]}\\s*\\(`, "g"))].length
        }
    // Only direct-bound alias definitions were counted in the
    // direct total; destructured/alias-of-alias bindings were not.
    conditional -= directAliases
    runtime += [...text.matchAll(/\bt\.skip\(/g)].length
    runtime += [...text.matchAll(/\{\s*skip:/g)].length
    // Unconditional skip/only/todo is never legitimate here,
    // including through an alias binding.
    if (/\b(?:test|it|describe)\s*(?:\.\s*(?:skip|only|todo)\b|\[\s*["'](?:skip|only|todo)["']\s*\])/.test(text))
      offenders.push(file)
  }
  expect(offenders).toEqual([])
  expect(conditional).toBeLessThanOrEqual(CONDITIONAL_BUDGET)
  expect(runtime).toBeLessThanOrEqual(RUNTIME_BUDGET)
  // The budget is exact, not headroom: unused budget means a skip
  // was removed and this inventory must shrink with it.
  expect(conditional).toBe(CONDITIONAL_BUDGET)
  expect(runtime).toBe(RUNTIME_BUDGET)
  // Test-tree scan: measured 3616ms at load average ~20 (72% of
  // the 5s default) and timed out at 5195ms under parallel-lane
  // contention; assertions and scan scope unchanged, budget is
  // honest (same class as the legacy-purge scan).
}, 120000)
