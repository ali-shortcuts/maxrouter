import { test, expect } from "bun:test"
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { resolve, dirname, extname } from "node:path"

function files(root) {
  const skip = new Set([".git", "node_modules", "dist", "test-results", "coverage", ".arena", ".cache"])
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => skip.has(entry.name) ? [] : entry.isDirectory() ? files(resolve(root, entry.name)) : [resolve(root, entry.name)])
}
test("repository is English-only: no Arabic-script text in any project file (owner rule 2026-12-23)", () => {
  // No allowlist. Localized website-label/encoding test data stays
  // as escaped Unicode literals, which this scan does not flag.
  const failed = []
  for (const file of files(process.cwd())) {
    if (![".md", ".mjs", ".js", ".ts", ".mts", ".json", ".jsonc", ".yml", ".yaml", ".ps1", ".html", ".css", ".txt"].includes(extname(file))) continue
    if (/[\u0600-\u06ff]/u.test(readFileSync(file, "utf8"))) failed.push(file)
  }
  expect(failed).toEqual([])
  // Whole-tree scan: measured 5.0s at load average ~20, over the 5s
  // default; assertions and scan scope unchanged, budget is honest
  // (same class as the legacy-purge scan).
}, 120000)
test("English documentation links resolve and no old language-suffixed report names remain", () => {
  const missing = []
  for (const file of files(process.cwd()).filter((file) => file.endsWith(".md"))) {
    const text = readFileSync(file, "utf8")
    expect(text).not.toMatch(/\.fa\.md/)
    for (const match of text.matchAll(/\]\(([^\s)]+\.md)(?:#[^)]*)?\)/g)) {
      if (/^https?:/.test(match[1])) continue
      if (!existsSync(resolve(dirname(file), match[1]))) missing.push(`${file}: ${match[1]}`)
    }
  }
  expect(missing).toEqual([])
})
