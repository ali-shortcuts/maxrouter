import { test, expect } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"

// Policy (AGENTS.md): never commit private conversations, private URLs or
// server chat IDs. Evidence references must be sanitized (date + run/probe
// label), never a real thread URL. This scan covers source, docs, examples,
// scripts and tests. Obviously synthetic fixture UUIDs (sequential or
// all-zero) are the only allowance; a real-looking ID fails the suite.
// Failure output names file and line only — never the identifier itself.

// fileURLToPath, not URL.pathname: on Windows the pathname is "/D:/a/..."
// and join() turns it into "\D:\a\...", which readdirSync rejects (ENOENT).
const root = fileURLToPath(new URL("../", import.meta.url))
const SCAN_DIRS = ["src", "docs", "examples", "bin", "scripts", "test"]
const SCAN_EXT = /\.(mjs|js|ts|mts|md|json|txt)$/
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
const PATTERNS = [
  // Full private conversation URL on any of the eight sites.
  { name: "site-conversation-url", re: new RegExp(`(?:t3\\.chat|arena\\.ai|duck\\.ai|g4f\\.dev|askai\\.free|gemmaai\\.online|infinall\\.ai)[^\\s"'\\\`)]*?/(?:chat|c|thread|conversation)/[A-Za-z0-9_-]{8,}`, "g") },
  // Chat-path UUID anywhere (comment, doc or fixture).
  { name: "chat-path-uuid", re: new RegExp(`/(?:chat|c|thread|conversation)/(${UUID})`, "g") },
]
const SYNTHETIC = /^(?:12345678-|00000000-|11111111-|aaaaaaaa-|ffffffff-)/i

function* files(dir) {
  for (const entry of readdirSync(join(root, dir))) {
    const path = join(dir, entry)
    if (statSync(join(root, path)).isDirectory()) yield* files(path)
    else if (SCAN_EXT.test(entry)) yield path
  }
}

test("no private conversation URLs or server chat IDs are committed", () => {
  const targets = [...SCAN_DIRS.flatMap((dir) => [...files(dir)]),
    ...readdirSync(root).filter((name) => name.endsWith(".md"))]
  const violations = []
  for (const path of targets) {
    // join() uses "\" on Windows; compare separator-agnostically so the
    // scanner never flags its own patterns on any platform.
    const rel = path.split(sep).join("/")
    if (rel === "test/private-ids-policy.test.mjs") continue // this scanner's own patterns
    const text = readFileSync(join(root, path), "utf8")
    for (const { name, re } of PATTERNS) {
      for (const match of text.matchAll(re)) {
        const id = match[1] ?? match[0]
        if (SYNTHETIC.test(id) || /12345678/.test(id)) continue
        const line = text.slice(0, match.index).split("\n").length
        violations.push(`${rel}:${line} [${name}]`)
      }
    }
  }
  expect(violations).toEqual([])
})
