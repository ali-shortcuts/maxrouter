import { test, expect } from "bun:test"
import { readdir, readFile, access } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Legacy purge guard: pre-rename Multiverse identifiers must not
// return as aliases. Allowed keeps are the README-documented
// data-survival items (legacy config/profile dual-read, dummy base,
// DSH multiverse-<site> routes) and guard/drift recognition of legacy
// marker shapes for refusal. Historical records (CHANGELOG, audit
// docs with dated evidence links) are excluded.
const root = fileURLToPath(new URL("../", import.meta.url))
const SKIP_DIRS = new Set([".git", "node_modules", "dist"])
// Exact allowances only, each verified to still contain a forbidden
// needle by the minimality test below: a stale skip would silently
// exempt a file from this guard forever.
const SKIP_FILES = new Set([
  "CHANGELOG.md",
  "docs/HANDOFF-2026-12-24-LEGACY-MONITOR-LANE.md",
  "docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md"
])
// Test files that must name a forbidden legacy identifier to prove it
// is refused/migrated; every other test file is scanned like source.
const SKIP_TEST_FILES = new Set([
  "test/audit-ops-a-uninstall.test.mjs",
  "test/browser/accounts-activation.test.mjs",
  "test/browser/bug-hunt-cycle22b.test.mjs",
  "test/browser/bug-hunt-cycle8.test.mjs",
  "test/browser/config-trust.test.mjs",
  "test/browser/sprint86-accounts.test.mjs",
  "test/browser/sprint86-wiring-misc.test.mjs",
  "test/hosts-hardening-lane5.test.mjs",
  "test/legacy-purge.test.mjs",
  "test/profile-root-migration.test.mjs",
  "test/rename-maxrouter.test.mjs"
])
// Modules that dual-read or delete the legacy config/profile root, so
// the quoted legacy root name is data survival, not an alias.
const LEGACY_ROOT_FILES = [
  "src/browser/config.mjs", "src/browser/profiles.mjs",
  // uninstall names the legacy folders only to delete them.
  "src/browser/uninstall.mjs"
]
const FORBIDDEN = [
  "bin/opencode-multiverse-auth.mjs", "bin/multiverse-mcp.mjs",
  '"opencode-multiverse-auth"', '"opencode-multiverse-mcp"',
  "multiverse_sites", "multiverse_models", "multiverse_chat",
  "multiverse_close_conversation", "multiverse_model_test",
  "multiverse_accounts", "multiverse_status",
  "MULTIVERSE_CONFIG_DIR", "MULTIVERSE_BROWSER_DIR",
  "MULTIVERSE_PUBLIC_UI_REVIEW", "MULTIVERSE_GUEST_DOM_REVIEW",
  "multiverse-arena-model-inventory", "multiverse-arena-menu-snapshot",
  "multiverse-controls-", "data-multiverse-send",
  "MultiversePlugin", "LEGACY_CONVERSATION_HEADER", "LEGACY_AGENT_HEADER"
]
async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await walk(path, out)
    else out.push(path)
  }
  return out
}
test("legacy Multiverse aliases stay deleted", async () => {
  for (const gone of ["bin/opencode-multiverse-auth.mjs", "bin/multiverse-mcp.mjs"])
    await expect(access(join(root, gone))).rejects.toThrow()
  const offenders = []
  for (const file of await walk(root)) {
    // Allowance lists below are forward-slash repo paths; on
    // Windows walk/join produce backslashes, so normalize before
    // comparing or every allowance misses and its file is scanned
    // as an offender (CI round 5: +49 false offenders).
    const rel = file.slice(root.length).replaceAll("\\", "/")
    if (SKIP_FILES.has(rel) || SKIP_TEST_FILES.has(rel) || rel === "README.md") continue
    if (!/\.(mjs|ts|js|json|jsonc|md|txt|css|yml|yaml|html|ps1)$/.test(rel)) continue
    const text = await readFile(file, "utf8")
    for (const needle of FORBIDDEN) {
      // README-documented data-survival keeps: legacy config/profile
      // directories in the modules that dual-read them.
      if (needle === '"opencode-multiverse-auth"' &&
        LEGACY_ROOT_FILES.includes(rel)) continue
      if (text.includes(needle)) offenders.push(`${rel}: ${needle}`)
    }
  }
  expect(offenders).toEqual([])
  // Whole-tree scan: 6.2s under load, over 30s at load average ~20;
  // assertions and scan scope unchanged, budget is honest.
}, 120000)
test("README is the English source of truth for names and paths", async () => {
  const readme = await readFile(join(root, "README.md"), "utf8")
  expect(readme).toContain("complete English source of truth")
  expect(readme).toContain("maxrouter-bug-bundle.json")
  expect(readme).toContain(".config\\maxrouter")
  // No Persian/Arabic script in README.
  expect(/[\u0600-\u06FF]/.test(readme)).toBe(false)
})

test("every legacy-purge allowance is still needed (no stale skips)", async () => {
  // A skipped file that no longer contains any forbidden needle, or a
  // legacy-root file that no longer names the quoted legacy root, must
  // lose its allowance instead of exempting future regressions.
  for (const rel of [...SKIP_FILES, ...SKIP_TEST_FILES, "README.md"]) {
    const text = await readFile(join(root, rel), "utf8")
    expect(FORBIDDEN.some((needle) => text.includes(needle))).toBe(true)
  }
  for (const rel of LEGACY_ROOT_FILES) {
    const text = await readFile(join(root, rel), "utf8")
    expect(text).toContain('"opencode-multiverse-auth"')
  }
})
