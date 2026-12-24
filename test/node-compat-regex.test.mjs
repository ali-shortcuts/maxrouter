import { test, expect } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { classifyBugError, sanitizeBugEvent } from "../src/browser/bug-monitor.mjs"

// Inline flag modifier groups in regex literals are ES2025 syntax:
// Node 24 and Bun accept them, Node 20/22 throw SyntaxError
// "Invalid group" at module load. That killed every Chromium shard
// and the Node 22 native-host/examples tests in CI (run 51537750686)
// while Node 24 unit stayed green. The secret-prefix distinction
// (case-sensitive prefixes inside a case-insensitive label pattern)
// must be expressed with split regexes, never inline flags.
const INLINE_FLAG_GROUP = /\(\?[a-z-]*[ims][a-z-]*:/

function sourceFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path))
    else if (/\.(mjs|js)$/.test(name)) out.push(path)
  }
  return out
}

test("no inline flag modifier regex groups in shipped source (Node 20/22 load)", () => {
  const root = fileURLToPath(new URL("../", import.meta.url))
  const offenders = []
  for (const dir of ["src", "bin", "extension", "scripts"])
    for (const file of sourceFiles(join(root, dir)))
      if (INLINE_FLAG_GROUP.test(readFileSync(file, "utf8")))
        offenders.push(file.slice(root.length))
  expect(offenders).toEqual([])
})

test("secret prefixes refused, real uppercase error codes retained", () => {
  // Real codes that merely contain secret-prefix letters survive:
  // the prefix rule is case-sensitive, so *_CONNECT_FAILED (no
  // lowercase sk_/npm_ shape) and COOKIE_IMPORT_* are not secrets.
  for (const code of ["BROWSER_NETWORK_PROXY_CONNECT_FAILED",
    "COOKIE_IMPORT_FAILED", "COOKIE_IMPORT_TOO_LARGE"])
    expect(classifyBugError({ code }).code).toBe(code)
  // Uppercase secret shapes embedded in a code are refused.
  for (const code of ["BROWSER_SK_LIVE_ABC", "BROWSER_WHSEC_TEST_X"])
    expect(classifyBugError({ code }).code).not.toContain("LIVE")
  // Lowercase secret prefixes never retained as labels.
  for (const secret of ["sk_live_abc123", "whsec_abc123",
    "rk_live_abc", "npm_abc123", "pypi-abc123", "dapi_abc123"]) {
    const event = sanitizeBugEvent({ site: "duckai",
      operation: "discovery", stage: "discovery", outcome: "failed",
      error: { code: "BROWSER_OPERATION_FAILED" },
      detail: { label: secret } })
    expect(JSON.stringify(event)).not.toContain(secret)
  }
  // Domain-shaped labels refused.
  const event = sanitizeBugEvent({ site: "duckai",
    operation: "discovery", stage: "discovery", outcome: "failed",
    error: { code: "BROWSER_OPERATION_FAILED" },
    detail: { label: "example.com" } })
  expect(JSON.stringify(event)).not.toContain("example.com")
})
