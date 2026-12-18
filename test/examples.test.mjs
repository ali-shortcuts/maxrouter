import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { validateOptions } from "../src/browser/runtime.mjs"
import { siteById, selectorMap } from "../src/browser/sites.mjs"
const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")

test("browser config example uses only supported sites/options/selectors", () => {
  const config = JSON.parse(read("examples/browser.json"))
  expect(Object.keys(config)).toEqual(["sites"])
  for (const [id, options] of Object.entries(config.sites)) {
    expect(() => validateOptions(options)).not.toThrow()
    expect(() => selectorMap(siteById(id), options.selectors)).not.toThrow()
  }
})
test("per-provider host options example cannot configure HTTP transport", () => {
  for (const [id, options] of Object.entries(JSON.parse(read("examples/plugin-options.json")))) {
    siteById(id)
    expect(() => validateOptions(options)).not.toThrow()
  }
})
test("OpenCode MCP example uses a local stdio server and documents host-owned tools", () => {
  const config = JSON.parse(read("examples/opencode-mcp.json"))
  expect(config.$schema).toBe("https://opencode.ai/config.json")
  expect(Object.keys(config.mcp)).toEqual(["servers"])
  expect(Object.keys(config.mcp.servers)).toEqual(["multiverse-browser"])
  const server = config.mcp.servers["multiverse-browser"]
  expect(server.type).toBe("local")
  expect(server.command).toEqual(["node", "/absolute/path/to/opencode-multiverse-auth/bin/multiverse-mcp.mjs"])
  expect(server.environment.MULTIVERSE_CONFIG_DIR).toBe("/absolute/path/to/private/multiverse-config")
  const guide = read("docs/INSTALL-OPENCODE.md")
  const jsonConfig = guide.match(/```json\r?\n([\s\S]*?)\r?\n```/)
  expect(jsonConfig).not.toBeNull()
  expect(JSON.parse(jsonConfig[1])).toEqual(config)
  expect(guide).toContain("OpenCode's primary model/provider")
  expect(guide).toContain("text-only")
  expect(guide).toContain("All seven `liveChatVerified` flags remain false")
})
test("offline smoke script registers exactly the seven providers with valid methods", () => {
  const run = Bun.spawnSync(["node", "examples/smoke.mjs"], { cwd: fileURLToPath(root) })
  expect(run.exitCode).toBe(0)
  const lines = run.stdout.toString().trim().split("\n")
  expect(lines).toHaveLength(7)
  expect(lines.every((line) => line.includes("auth=oauth") && line.includes("methods=2") && line.includes("initial-models=0"))).toBe(true)
  expect(lines.some((line) => line.includes("GemmaPlugin: id=gemma"))).toBe(true)
})
test("documentation distinguishes mapping, fixture tests, live verification and migration", () => {
  const readme = read("README.md")
  for (const text of ["magpie plugin add", "examples/", "BROWSER_MAPPING_REQUIRED", "not seven live-verified", "not native token streaming", "Remove those connections", "Google may refuse"]) expect(readme).toContain(text)
})
