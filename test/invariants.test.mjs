import { test, expect } from "bun:test"
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { join } from "node:path"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
const runtime = readdirSync(new URL("src/browser/", root)).filter((file) => file.endsWith(".mjs")).map((file) => read(`src/browser/${file}`)).join("\n")
// Policy scan covers ALL shipped source, not only src/browser/: the legacy
// direct-HTTP/token stack hid outside the browser directory for releases.
function shippedSources(dir) {
  return readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? shippedSources(`${dir}${entry.name}/`)
      : /\.(mjs|ts)$/.test(entry.name) ? [read(`${dir}${entry.name}`)] : [])
}
const shipped = [...shippedSources("src/"), read("index.mjs"), read("opencode.mjs"), read("opencode2.mjs")].join("\n")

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
})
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
