import { test, expect } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"

// Policy (AGENTS.md): never commit private conversations, private URLs or
// server chat IDs. Evidence references must be sanitized (date + run/probe
// label), never a real thread URL. This scan covers source, docs, examples,
// scripts, tests, the extension, integrations and CI configuration.
// The allowance is an exact list of the synthetic fixture IDs and
// endpoint names already in the tree: shape-based allowances (any
// lowercase word, any word-word slug, a synthetic-looking UUID prefix,
// or an ID merely containing "12345678") would also pass a real opaque
// conversation ID, so they are not used. A new fixture ID must be added
// here deliberately, by exact value. Failure output names file and line
// only — never the identifier itself.

// fileURLToPath, not URL.pathname: on Windows the pathname is "/D:/a/..."
// and join() turns it into "\D:\a\...", which readdirSync rejects (ENOENT).
const root = fileURLToPath(new URL("../", import.meta.url))
const SCAN_DIRS = ["src", "docs", "examples", "bin", "scripts", "test",
  "extension", "integrations", ".github"]
const SCAN_EXT = /\.(mjs|js|ts|mts|md|json|jsonc|txt|yml|yaml|html|ps1|css)$/
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
// Conversation route segments across the eight sites, including the
// Arena modality routes (/text/:id, /direct/:id, /code/:id,
// /side-by-side/:id) and the DeepSeek /a/chat/s/:id shape.
const SEGMENT = "(?:chat|c|thread|conversation|direct|text|code|side-by-side)"
const PATTERNS = [
  // Full private conversation URL on any of the eight sites.
  { name: "site-conversation-url", re: new RegExp(`(?:t3\\.chat|arena\\.ai|duck\\.ai|g4f\\.dev|askai\\.free|gemmaai\\.online|infinall\\.ai|chat\\.deepseek\\.com)[^\\s"'\\\`)]*?/${SEGMENT}(?:/s)?/([A-Za-z0-9_-]{8,})`, "g") },
  // Chat-path UUID anywhere (comment, doc or fixture).
  { name: "chat-path-uuid", re: new RegExp(`/${SEGMENT}(?:/s)?/(${UUID})`, "g") },
]
// Exact synthetic fixture IDs / endpoint names present in the tree.
const ALLOWLIST = new Set([
  // Duck.ai thread fixtures (bug-hunt cycle34b/36a/43a/46/55/59,
  // sprint86-content-residuals).
  "thread-bbbbbb", "thread-newone", "thread-foreign", "thread-ours",
  "thread-aaaaaa", "new-thread", "bbbbbbbb", "aaaaaaaa",
  // Duck.ai endpoint names, not conversation IDs (cycle56-ui).
  "title-generation", "generateTitle", "feedback", "rename_chat",
  "share-link", "completions", "generate", "untitled", "entitled",
  // Ownership fixtures (cycle65a/68-bg/70-bg/73-bg).
  "ours123456", "personal123", "fresh12345",
  // Sequential chat-path UUID fixture (test/browser/ui.node.mjs).
  "12345678-1234-1234-1234-123456789abc",
])

function violationsIn(text) {
  const found = []
  for (const { name, re } of PATTERNS) {
    for (const match of text.matchAll(re)) {
      if (ALLOWLIST.has(match[1])) continue
      const line = text.slice(0, match.index).split("\n").length
      found.push({ line, name })
    }
  }
  return found
}

function* files(dir) {
  for (const entry of readdirSync(join(root, dir))) {
    const path = join(dir, entry)
    if (statSync(join(root, path)).isDirectory()) yield* files(path)
    else if (SCAN_EXT.test(entry)) yield path
  }
}

test("no private conversation URLs or server chat IDs are committed", () => {
  const targets = [...SCAN_DIRS.flatMap((dir) => [...files(dir)]),
    ...readdirSync(root).filter((name) => /\.(md|mts|mjs|json|jsonc)$/.test(name))]
  const violations = []
  for (const path of targets) {
    // join() uses "\" on Windows; compare separator-agnostically so the
    // scanner never flags its own patterns on any platform.
    const rel = path.split(sep).join("/")
    if (rel === "test/private-ids-policy.test.mjs") continue // this scanner's own patterns
    const text = readFileSync(join(root, path), "utf8")
    for (const { line, name } of violationsIn(text))
      violations.push(`${rel}:${line} [${name}]`)
  }
  expect(violations).toEqual([])
  // Whole-tree scan: measured 82.8s under load average ~27, far over
  // the 5s default; assertions and scan scope unchanged, budget is
  // honest (same class as the legacy-purge scan).
}, 120000)

test("allowance is exact: opaque ID shapes are not waved through", () => {
  // Each sample is invented for this test and would have passed the old
  // shape-based allowances (lowercase word, word-word slug, camelCase
  // word, synthetic UUID prefix, embedded "12345678") or the old route
  // coverage (Arena modality route, DeepSeek host).
  const rejected = [
    "https://duck.ai/c/kxmzqvbn",
    "https://duck.ai/c/abcd-efgh1234",
    "https://duck.ai/c/someRealThread",
    "https://duck.ai/c/zz12345678zz",
    "https://arena.ai/text/AbCdEfGh12345678",
    "https://chat.deepseek.com/a/chat/s/9f8e7d6c-5b4a-4938-a716-253647586978",
    "/chat/aaaaaaaa-9f8e-4d7c-b6a5-918273645546",
  ]
  for (const sample of rejected)
    expect(violationsIn(sample).length).toBeGreaterThan(0)
  const allowed = [
    "https://duck.ai/c/thread-foreign",
    "https://duck.ai/chat/aaaaaaaa?y=2",
    "/chat/12345678-1234-1234-1234-123456789abc",
  ]
  for (const sample of allowed)
    expect(violationsIn(sample)).toEqual([])
})
