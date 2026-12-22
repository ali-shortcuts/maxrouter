import { test, expect } from "bun:test"
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { resolve, dirname, extname } from "node:path"

function files(root) {
  const skip = new Set([".git", "node_modules", "dist", "test-results", "coverage", ".arena", ".cache"])
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => skip.has(entry.name) ? [] : entry.isDirectory() ? files(resolve(root, entry.name)) : [resolve(root, entry.name)])
}
test("project-owned source, UI and reports use English; localized fixture data stays escaped", () => {
  // Owner-requested exceptions (2026-12-22, board issue 75): the
  // Persian quick-start for the owner (lane H) and the plain
  // Persian/English existing-browser guidance at the exact
  // setup/doctor/ping failure points (lane E). Everything else
  // stays English; a stale exception fails below.
  const persianAllowed = [
    "docs/QUICKSTART-FA.md",
    "docs/EXISTING-BROWSER.md",
    "src/browser/existing-browser-guidance.mjs",
    "test/browser/existing-browser-guidance.test.mjs"
  ].map((path) => resolve(process.cwd(), path))
  for (const file of persianAllowed)
    expect(existsSync(file)).toBe(true)
  const failed = []
  for (const file of files(process.cwd())) {
    if (![".md", ".mjs", ".ts", ".json", ".yml", ".yaml"].includes(extname(file))) continue
    if (persianAllowed.includes(file)) continue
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
