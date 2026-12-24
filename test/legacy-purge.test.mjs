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
const SKIP_FILES = new Set([
  "CHANGELOG.md", "package-lock.json",
  "docs/PUBLIC-UI-REVIEW.md", "docs/ARENA-PUBLIC-CATALOGUE.md",
  "docs/SEVEN-SITE-COMPLETION-AUDIT.md", "docs/COMPLETION-PLAN.md",
  "docs/HANDOFF-2026-12-22-OWNER-CHANGES.md",
  "docs/HANDOFF-2026-12-24-LEGACY-MONITOR-LANE.md",
  "docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md"
])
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
// Windows join()/readdir paths use backslashes; every skip/allowlist
// entry below is written with forward slashes, so relative paths are
// normalized before any comparison or the guard flags allowed files.
function relativePosix(file, rootPath = root) {
  return file.slice(rootPath.length).replaceAll("\\", "/").replace(/^\//, "")
}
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
    const rel = relativePosix(file)
    if (SKIP_FILES.has(rel) || rel.startsWith("test/") || rel === "README.md") continue
    if (!/\.(mjs|ts|js|json|md|yml|yaml|html|ps1)$/.test(rel)) continue
    const text = await readFile(file, "utf8")
    for (const needle of FORBIDDEN) {
      // README-documented data-survival keeps: legacy config/profile
      // directories in the modules that dual-read them.
      if (needle === '"opencode-multiverse-auth"' &&
        ["src/browser/config.mjs", "src/browser/profiles.mjs",
         "src/browser/harness.mjs", "src/doctor.mjs",
         // uninstall names the legacy folders only to delete them.
         "src/browser/uninstall.mjs"].includes(rel)) continue
      if (text.includes(needle)) offenders.push(`${rel}: ${needle}`)
    }
  }
  expect(offenders).toEqual([])
})
test("README is the English source of truth for names and paths", async () => {
  const readme = await readFile(join(root, "README.md"), "utf8")
  expect(readme).toContain("complete English source of truth")
  expect(readme).toContain("maxrouter-bug-bundle.json")
  expect(readme).toContain(".config\\maxrouter")
  // No Persian/Arabic script in README.
  expect(/[\u0600-\u06FF]/.test(readme)).toBe(false)
})

test("legacy purge path matching is Windows-separator safe", () => {
  // Simulated Windows paths: backslash separators must normalize to
  // the forward-slash forms used by SKIP_FILES and the allowlist.
  const winRoot = "C:\\repo\\"
  expect(relativePosix("C:\\repo\\docs\\HANDOFF-2026-12-24-V0.8-INTEGRATION.md", winRoot))
    .toBe("docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md")
  expect(SKIP_FILES.has(relativePosix("C:\\repo\\docs\\COMPLETION-PLAN.md", winRoot))).toBe(true)
  expect(relativePosix("C:\\repo\\test\\legacy-purge.test.mjs", winRoot).startsWith("test/")).toBe(true)
  expect(["src/browser/config.mjs", "src/browser/profiles.mjs"]
    .includes(relativePosix("C:\\repo\\src\\browser\\config.mjs", winRoot))).toBe(true)
  // A real offender path is not skipped or allowlisted after
  // normalization: the guard still bites on Windows.
  const offender = relativePosix("C:\\repo\\src\\browser\\evil.mjs", winRoot)
  expect(offender).toBe("src/browser/evil.mjs")
  expect(SKIP_FILES.has(offender)).toBe(false)
  expect(offender.startsWith("test/")).toBe(false)
})
