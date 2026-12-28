import { test, expect } from "bun:test"
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs"
import { join } from "node:path"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
const runtime = readdirSync(new URL("src/browser/", root)).filter((file) => file.endsWith(".mjs")).map((file) => read(`src/browser/${file}`)).join("\n")
// Policy scan covers ALL shipped source, not only src/browser/: the legacy
// direct-HTTP/token stack hid outside the browser directory for releases.
// The scanned set is derived from the package.json "files" allowlist, not
// hardcoded: a hardcoded list silently missed newly shipped module files
// (for example a shipped scripts/*.mjs entry) until someone remembered to
// extend it. Directory allowlist entries expand recursively; individual
// module entries are taken as-is, so a missing one fails loudly on read
// below instead of dropping out of the scan. Non-module shipped files
// (docs, .ps1, LICENSE) and "!" negation entries are not module source.
const MODULE_FILE = /\.(mjs|js|ts|mts)$/
function modulePathsIn(dir) {
  return readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? modulePathsIn(`${dir}${entry.name}/`)
      : MODULE_FILE.test(entry.name) ? [`${dir}${entry.name}`] : [])
}
function shippedModulePaths(files) {
  const negated = new Set(files.filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1)))
  const paths = []
  for (const entry of files) {
    if (entry.startsWith("!")) continue
    if (MODULE_FILE.test(entry)) { paths.push(entry); continue }
    const url = new URL(entry, root)
    if (existsSync(url) && !statSync(url).isDirectory()) continue
    // dist/ is build output generated from the scanned src/*.ts sources
    // and is absent on a clean tree; when present it is scanned too.
    // Any other missing directory entry throws in modulePathsIn.
    if (entry === "dist" && !existsSync(url)) continue
    paths.push(...modulePathsIn(entry.endsWith("/") ? entry : `${entry}/`))
  }
  return [...new Set(paths)].filter((path) => !negated.has(path)).sort()
}
const pkgFiles = JSON.parse(read("package.json")).files
const shippedPaths = shippedModulePaths(pkgFiles)
const shipped = shippedPaths.map((path) => read(path)).join("\n")

test("browser transport cannot call remote APIs or extract session secrets", () => {
  // Host fetch is only a local SDK-shaped function. It never calls global fetch.
  for (const banned of [/\bfetch\s*\(/, /\b(?:context|page)\.request\b/, /\.cookies\s*\(/, /\.storageState\s*\(/, /localStorage/, /sessionStorage/, /\.route\s*\(/, /\.on\(["']request["']/, /grant_type=/, /\/nextjs-api\//, /\/auth\/refresh/]) {
    // provider.mjs defines the host's fetch method, not a network call.
    const source = runtime.replace("async fetch(input, init = {})", "async hostTransport(input, init = {})")
    expect(banned.test(source)).toBe(false)
  }
  // The one response listener allowed anywhere is navigation.mjs
  // observing only the main-frame document status (403 interstitials
  // that never reach DOMContentLoaded); it must never read headers,
  // body or text, and no other module may listen to responses.
  const navigation = read("src/browser/navigation.mjs")
  const elsewhere = readdirSync(new URL("src/browser/", root))
    .filter((file) => file.endsWith(".mjs") && file !== "navigation.mjs")
    .map((file) => read(`src/browser/${file}`)).join("\n")
  expect(/\.on\(["']response["']/.test(elsewhere)).toBe(false)
  expect(navigation).toContain('page.on("response", onResponse)')
  for (const banned of [/\.headers\s*\(/, /\.text\s*\(/, /\.body\s*\(/, /\.allHeaders\s*\(/, /\.headerValue\s*\(/])
    expect(banned.test(navigation)).toBe(false)
  // Production launch: installed Chrome/Edge as an ordinary visible
  // process on the isolated profile + loopback CDP attach. Never the
  // everyday profile, never a non-loopback endpoint.
  expect(runtime).toContain("connectOverCDP")
  expect(runtime).toContain("--remote-debugging-address=127.0.0.1")
  expect(runtime).toContain("headless: false")
  // Source-scan regexes over the joined runtime: measured up to
  // 2.5s under parallel-lane load, half the 5s default;
  // assertions and scan scope unchanged, budget is honest.
}, 30000)
test("no stealth, CAPTCHA solver, downloads, token tracing or automatic provider fallback", () => {
  for (const banned of ["ignoreHTTPSErrors: true", "--disable-web-security", "--no-sandbox", "--enable-automation", "--remote-debugging-pipe", "AutomationControlled", "tracing.start", "recordHar", "solveCaptcha", "stealth", "api.openai.com", "openrouter.ai", "api.infinall.ai"]) expect(runtime).not.toContain(banned)
  expect(runtime).toContain("acceptDownloads: false")
  expect(read("src/browser/provider.mjs")).toContain("maxRetries: 0")
})
test("old API adapters, protocol replayers and manual capture are physically removed", () => {
  for (const path of ["src/adapters/arena-api.mjs", "src/adapters/askai-api.mjs", "src/adapters/openrouter.mjs", "src/adapters/openai-compatible.mjs", "src/registry.mjs", "src/auth/capture-server.mjs", "src/auth/strategies/manual-paste.mjs"]) expect(existsSync(new URL(path, root))).toBe(false)
})
test("legacy direct-HTTP/token stack and credential stores stay removed from shipped source", () => {
  for (const path of ["src/auth", "src/vault", "src/registry", "src/gateway", "src/core/http.mjs", "src/core/session.mjs", "src/core/sse.mjs", "src/core/vault.mjs", "src/core/probe.mjs", "src/core/headers.mjs", "src/core/tools.mjs"]) {
    expect(existsSync(new URL(path, root))).toBe(false)
  }
  // No transport escape hatch anywhere in shipped source or entry points.
  for (const banned of [/createTransport/, /createRawTransport/, /decodeArenaSession/, /buildArenaCookieHeader/, /supabaseAuthBase/, /_internal/, /grant_type=/, /\/nextjs-api\//, /\/auth\/refresh/, /cf_clearance/]) {
    expect(banned.test(shipped)).toBe(false)
  }
  const pkg = JSON.parse(read("package.json"))
  expect(pkg.exports["./gateway"]).toBeUndefined()
})
test("shipped-source scan set is derived from the package.json files allowlist", () => {
  // Regression: the previous hardcoded scan list covered only one shipped
  // script by name, so a newly shipped scripts/*.mjs entry would have
  // escaped the policy scan. Any such allowlist entry is scanned now.
  expect(shippedModulePaths(["scripts/prepare.mjs"])).toEqual(["scripts/prepare.mjs"])
  expect(shippedModulePaths(["scripts/example-shipped.mjs", "README.md",
    "scripts/setup-windows.ps1", "!**/*.pem"])).toEqual(["scripts/example-shipped.mjs"])
  // Every module entry in the real allowlist is in the scanned set, and
  // directory entries expand to their module files.
  for (const entry of pkgFiles)
    if (MODULE_FILE.test(entry)) expect(shippedPaths).toContain(entry)
  for (const path of ["scripts/setup-existing-browser.mjs", "bin/maxrouter.mjs",
    "extension/background.js", "examples/smoke.mjs", "src/browser/provider.mjs",
    "integrations/deepseek-harness/index.ts", "index.mjs", "index.d.mts"])
    expect(shippedPaths).toContain(path)
  // Derivation is allowlist-bound, not a whole-directory sweep: scripts
  // that are not shipped stay out of the shipped-source scan.
  expect(shippedPaths).not.toContain("scripts/build-version.mjs")
})
test("the browser-only rule is documented for future agents", () => {
  const rules = read("AGENTS.md")
  expect(rules).toContain("BROWSER-ONLY")
  expect(rules).toContain("Google")
  expect(rules).toContain("Never")
})
test("no production browser/profile state is tracked", () => {
  expect(read(".gitignore")).toContain("browser-profiles/")
})

test("typed config surface matches the runtime selector/option keys", () => {
  const configTs = read("src/config.ts")
  const sites = read("src/browser/sites.mjs")
  const runtimeKeys = [...sites.match(/const SELECTORS = new Set\(\[([^\]]+)\]\)/)[1].matchAll(/"([a-zA-Z]+)"/g)].map((m) => m[1])
  const typedKeys = [...configTs.match(/interface BrowserSelectors \{([\s\S]*?)\n\}/)[1].matchAll(/^\s{2}(\w+)\?:/gm)].map((m) => m[1])
  expect(typedKeys.sort()).toEqual(runtimeKeys.sort())
})
