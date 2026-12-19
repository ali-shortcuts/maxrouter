import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { validateOptions } from "../src/browser/runtime.mjs"
import { siteById, selectorMap } from "../src/browser/sites.mjs"
import { parseSiteCookies } from "../src/browser/cookies.mjs"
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
test("OpenCode provider plugin example uses the V2 plugin directory contract", () => {
  const config = JSON.parse(read("examples/opencode-provider.jsonc"))
  expect(config.$schema).toBe("https://opencode.ai/config.json")
  expect(config.plugins).toEqual(["C:/path/to/opencode-multiverse-auth"])
  expect(config.plugins[0].endsWith(".mjs")).toBe(false)
  const guide = read("docs/INSTALL-OPENCODE.md")
  const providerSection = guide.split("### 2. Load the package in OpenCode")[1]
  const jsonConfig = providerSection.match(/\x60\x60\x60json\r?\n([\s\S]*?)\r?\n\x60\x60\x60/)
  expect(jsonConfig).not.toBeNull()
  expect(JSON.parse(jsonConfig[1])).toEqual(config)
  expect(guide).toContain("Experimental host-tool bridge")
  expect(guide).toContain("one sequential function call per turn")
  expect(guide).toContain("OpenCode executes the actual tool")
})

test("OpenCode MCP example stays a separate local text-advice mode", () => {
  const config = JSON.parse(read("examples/opencode-mcp.json"))
  expect(config.$schema).toBe("https://opencode.ai/config.json")
  expect(Object.keys(config.mcp)).toEqual(["servers"])
  expect(Object.keys(config.mcp.servers)).toEqual(["multiverse-browser"])
  const server = config.mcp.servers["multiverse-browser"]
  expect(server.type).toBe("local")
  expect(server.command).toEqual(["node", "/absolute/path/to/opencode-multiverse-auth/bin/multiverse-mcp.mjs"])
  expect(server.environment.MULTIVERSE_CONFIG_DIR).toBe("/absolute/path/to/private/multiverse-config")
  const guide = read("docs/INSTALL-OPENCODE.md")
  const mcpSection = guide.split("## Mode B: MCP companion")[1]
  const jsonConfig = mcpSection.match(/\x60\x60\x60json\r?\n([\s\S]*?)\r?\n\x60\x60\x60/)
  expect(jsonConfig).not.toBeNull()
  expect(JSON.parse(jsonConfig[1])).toEqual(config)
  expect(guide).toContain("OpenCode's primary model performs coding")
  expect(guide).toContain("it does not expose site models as OpenCode providers")
  expect(guide).toContain("All seven `liveChatVerified` flags remain false")
})
test("Arena public review covers each verified first-party UI surface without sending or selecting", () => {
  const source = read("scripts/review-public-ui.mjs")
  for (const path of ["/direct", "/text/direct", "/side-by-side", "/agent", "/code", "/image/direct", "/video", "/search/direct"]) {
    expect(source).toContain(`path: "${path}"`)
  }
  expect(source).toContain("reviewArenaSurfaces(browser, site)")
  expect(source).toContain("picker-inspection-failed")
  expect(source).toContain("partial-picker-review")
  expect(source).toContain("mode, modality, model")
  const reviewLoop = source.slice(source.indexOf("for (const site of sitesToReview)"))
  expect(reviewLoop.indexOf('if (arenaOnly && site.id === "arena")'))
    .toBeLessThan(reviewLoop.indexOf("const context = await browser.newContext"))
  expect(source).toContain("count > maxTriggers")
  expect(source).toContain("reviewModelPicker(page, siteId)")
  expect(source).toContain("reviewArenaSurfaceMenus(page, siteId)")
  expect(source).toContain("pickers.flatMap")
  expect(source).toContain("reviewArenaSurfaceMenus(page, site.id)")
  expect(source).toContain('button[aria-label="Model"][aria-haspopup="dialog"]')
  expect(source).toContain('button[aria-haspopup="dialog"]:has-text("Model")')
  expect(source).toContain('button[role="combobox"][aria-label="Mode"]')
  expect(source).toContain('button[aria-label^="Modality:"][aria-haspopup="dialog"]')
  expect(source).toContain("row.promptEntered = false")
  expect(source).toContain("row.modelSelected = false")
  expect(source).toContain("row.sendAttempted = false")
  expect(source).toContain("no option is selected")
  expect(source).toContain("possible-challenge-stop")
})

test("OpenCode cookie guide examples parse with the selected site's validator", () => {
  const guide = read("docs/INSTALL-OPENCODE.md")
  const section = guide.split("### Accepted paste formats")[1].split("### Infinall's narrow value-only case")[0]
  const textExamples = [...section.matchAll(/\x60\x60\x60text\r?\n([\s\S]*?)\r?\n\x60\x60\x60/g)].map((match) => match[1])
  expect(textExamples).toHaveLength(3)
  for (const example of textExamples) expect(() => parseSiteCookies(example, siteById("duckai"))).not.toThrow()
  const jsonExample = section.match(/\x60\x60\x60json\r?\n([\s\S]*?)\r?\n\x60\x60\x60/)
  expect(jsonExample).not.toBeNull()
  expect(() => parseSiteCookies(jsonExample[1], siteById("duckai"))).not.toThrow()
})

test("OpenCode cookie guide documents only parser-supported local formats and limits", () => {
  const guide = read("docs/INSTALL-OPENCODE.md")
  expect(guide).toContain("session=REPLACE_WITH_YOUR_OWN_COOKIE_VALUE")
  expect(guide).toContain("Domain=duck.ai; Path=/; Secure; HttpOnly; SameSite=Lax")
  expect(guide).toContain('{"cookies":[...]}')
  expect(guide).toContain("64 KiB")
  expect(guide).toContain("100 cookie rows")
  expect(guide).toContain("Google domains")
  expect(guide).toContain("Infinall's narrow value-only case")
  expect(guide).toContain("import alone does not verify login")
  expect(guide).toContain("start a new connection with a fresh profile")
  expect(guide).not.toContain("export your personal Chrome cookies")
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
  for (const text of ["magpie plugin add", "examples/", "BROWSER_MAPPING_REQUIRED", "not seven live-verified", "token streaming", "Remove those connections", "Google may refuse"]) expect(readme).toContain(text)
  expect(readme).toContain("live reply/continuation/cache acceptance pending")
  expect(readme).toContain("two-turn guest runtime flows verified")
  expect(readme).not.toContain("multi-model test sequence verified live as guest")
})

test("DeepSeek Harness example uses the official stdio MCP client without claiming a primary provider", () => {
  const example = read("examples/deepseek-harness-mcp.cordis.yml")
  expect(example).toContain("name: '@deepseek-ai/dsh-mcp-client'")
  expect(example).toContain("serverName: multiverse")
  expect(example).toContain("transport: stdio")
  expect(example).toContain("toolCallTimeoutMs: 360000")
  expect(example).toContain("command: node")
  expect(example).toContain("bin/multiverse-mcp.mjs")
  expect(example).toContain("MULTIVERSE_CONFIG_DIR")
  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("MCP companion mode")
  expect(guide).toContain("Native provider mode (experimental)")
  expect(guide).toContain("mcp__multiverse__multiverse_chat")
  expect(guide).toContain("official [\`dsh-mcp-client\` package guide]")
  const hostMatrix = read("docs/HOSTS-AND-AGENTS.md")
  expect(hostMatrix).toContain("Experimental native `LlmAdapter` routes")
  expect(hostMatrix).toContain("installed DSH session tested")
})


test("DeepSeek Harness native provider example ships the experimental DSH adapter", () => {
  const pkg = JSON.parse(read("package.json"))
  expect(pkg.files).toContain("integrations")
  const example = read("examples/deepseek-harness-provider.cordis.yml")
  expect(example).toContain("integrations/deepseek-harness/index.ts")
  for (const route of [
    "multiverse-duckai", "multiverse-g4f", "multiverse-askai", "multiverse-t3-chat",
    "multiverse-gemma", "multiverse-infinall", "multiverse-arena",
  ]) expect(example).toContain(route)
  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("seven registered routes")
  expect(guide).toContain("examples/deepseek-harness-coding.cordis.yml")
  expect(guide).toContain("workspace-write")
  expect(guide).toContain("background jobs/polling")
  expect(guide).toContain("Native provider mode (experimental)")
  expect(guide).toContain("No installed DSH process has yet loaded the adapter")
  expect(guide).toContain("0.3.0-rc.4")
  expect(guide).toContain("^24.22.3 || >=26.13.1")
  expect(guide).toContain("Developer preview")
  expect(guide).toContain("are **not** part of the normal `npm run typecheck`")
  expect(guide).toContain("npm run typecheck:dsh")
  expect(guide).toContain("pinned DSH `0.3.0-rc.4` type-package snapshot")
  const adapter = read("integrations/deepseek-harness/index.ts")
  expect(adapter).toContain("extends LlmAdapter")
  expect(adapter).toContain("ctx.llm.registerAdapter(config.providers, adapter)")
  expect(adapter).toContain("ctx.effect(() => () => adapter.dispose())")
  expect(adapter).toContain("resolveRetryPolicy")
})


test("Arena public UI snapshot records the 2026-12-19 labels without promoting them as chat-ready models", () => {
  const snapshot = read("docs/ARENA-PUBLIC-CATALOGUE.md")
  const direct = snapshot.split("## Direct / Text Direct / Side-by-Side model labels")[1].split("## Code model labels")[0]
  const code = snapshot.split("## Code model labels")[1].split("## Agent Mode boundary")[0]
  expect((direct.match(/^\d+\./gm) || [])).toHaveLength(22)
  expect((code.match(/^\d+\./gm) || [])).toHaveLength(19)
  for (const label of ["MaxRouter", "gemini-3.8-flash-high", "deepseek-v4.1-flash-max", "Metamuse-ember-max"]) {
    expect(direct).toContain(label)
  }
  for (const label of ["MaxRouter", "Anthropicclaude-sonnet-5-5-high", "gpt-6.3-astra-medium"]) expect(code).toContain(label)
  expect(snapshot).toContain("one shared Model trigger")
  expect(snapshot).toContain("does not prove")
  expect(snapshot).toContain("50466698271")
  expect(snapshot).toContain("32 visible labels")
  expect(snapshot).toContain("not a guarantee of current or owner-account availability")
  expect(snapshot).toContain("429 — not retried")
  expect(snapshot).toContain("liveChatVerified=false")
  const followUp = snapshot.split("## Focused per-surface follow-up — run 50480538915")[1].split("## Why the earlier snapshot")[0]
  expect(followUp).toContain("Direct")
  expect(followUp).toContain("Text Direct")
  expect(followUp).toContain("Side-by-Side")
  expect(followUp).toContain("Agent")
  expect(followUp).toContain("Code")
  expect(followUp).toContain("22 model choices")
  expect(followUp).toContain("19 model choices")
  expect(followUp).toContain("promptEntered=false")
  expect(followUp).toContain("sendAttempted=false")
  expect(read("README.md")).toContain("docs/ARENA-PUBLIC-CATALOGUE.md")
})

test("DSH readiness describes the seven routes, local coding boundary and unsupported controls accurately", () => {
  const readiness = read("docs/READINESS.md")
  expect(readiness).toContain("registers seven allowlisted routes")
  expect(readiness).toContain("Only Duck.ai and Gemma currently pass the offline chat-map gate")
  expect(readiness).toContain("examples/deepseek-harness-coding.cordis.yml")
  expect(readiness).toContain("No installed DSH process has yet loaded or exercised the plugin")
  expect(readiness).toContain("projects files to read-only path-handle text")
  expect(readiness).toContain("images to text placeholders")
  expect(readiness).not.toContain("rejects image/file content")

  const coding = read("examples/deepseek-harness-coding.cordis.yml")
  expect(coding).toContain("Choose the actual project folder as the DSH Session's initial working")
  expect(coding).toContain("workflowEngine: true")
  expect(coding).toContain("maxDepth: 2")
  expect(coding).toContain("dsh-spill-local")
  expect(coding).not.toContain("defaultDirectory:")

  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("does not have a `defaultDirectory` Cordis option")
  expect(guide).toContain("The DSH Session's initial working directory is authoritative")
  expect(guide).toContain("must have an approval answerer/UI")

  const testing = read("docs/TESTING.md")
  expect(testing).toContain("not a compilation against an installed DSH package set")
  expect(testing).toContain("UNSUPPORTED_OPTION")
})


test("DSH adapter explicitly overrides exact model resolution for text-only capability", () => {
  const adapter = read("integrations/deepseek-harness/index.ts")
  expect(adapter).toContain("async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo>")
  expect(adapter).toContain("resolvedModelFromCatalog(provider, model, listed.models)")
  expect(adapter).toContain("if (signal?.aborted) throw signal.reason ?? error")
  expect(adapter).toContain("throw failureOf(error)")
  expect(adapter).toContain("this.harness.models({ site }, signal)")
  const bridge = read("integrations/deepseek-harness/bridge.ts")
  expect(bridge).toContain('inputModalities: ["text"] as const')
  expect(bridge).toContain("BROWSER_MODEL_UNAVAILABLE")
})


test("DSH adapter validates its provider list before constructing browser resources", () => {
  const adapter = read("integrations/deepseek-harness/index.ts")
  expect(adapter.indexOf("validateProviderRoutes(config.providers)")).toBeLessThan(adapter.indexOf("new MultiverseBrowserAdapter()"))
  const bridge = read("integrations/deepseek-harness/bridge.ts")
  expect(bridge).toContain("BROWSER_PROVIDER_CONFIG_INVALID")
})


test("v0.1.16 release metadata is aligned and latest G4F evidence stays fail-closed", () => {
  const pkg = JSON.parse(read("package.json"))
  const lock = JSON.parse(read("package-lock.json"))
  expect(pkg.version).toBe("0.1.16")
  expect(lock.version).toBe(pkg.version)
  expect(lock.packages[""].version).toBe(pkg.version)
  expect(read("README.md")).toContain("Current version: 0.1.16")
  expect(read("CHANGELOG.md")).toContain("## [0.1.16] - 2026-12-19")

  const readiness = read("docs/READINESS.md")
  expect(readiness).toContain("50481173035")
  expect(readiness).toContain("BROWSER_MAPPING_REQUIRED")
  expect(readiness).toContain("zero enabled model values")
  expect(readiness).toContain("guestChat.submitted=false")
  expect(readiness).toContain("No G4F message was sent")
})
