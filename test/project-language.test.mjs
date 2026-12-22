import { test, expect } from "bun:test"
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { resolve, dirname, extname } from "node:path"

function files(root) {
  const skip = new Set([".git", "node_modules", "dist", "test-results", "coverage", ".arena", ".cache"])
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => skip.has(entry.name) ? [] : entry.isDirectory() ? files(resolve(root, entry.name)) : [resolve(root, entry.name)])
}
test("project-owned source, UI and reports use English; localized fixture data stays escaped", () => {
  // Owner-requested exception (2026-12-22, board issue 75 lane H): the
  // Persian quick-start for the owner is the one non-English document.
  // Everything else stays English; a stale exception fails below.
  const persianQuickstart = resolve(process.cwd(), "docs/QUICKSTART-FA.md")
  expect(existsSync(persianQuickstart)).toBe(true)
  const failed = []
  for (const file of files(process.cwd())) {
    if (![".md", ".mjs", ".ts", ".json", ".yml", ".yaml"].includes(extname(file))) continue
    if (file === persianQuickstart) continue
    if (/[\u0600-\u06ff]/u.test(readFileSync(file, "utf8"))) failed.push(file)
  }
  expect(failed).toEqual([])
})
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
