import { test, expect } from "bun:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { validateOptions, internalProtocolText } from "../src/browser/runtime.mjs"
import { siteById, selectorMap } from "../src/browser/sites.mjs"
import { parseSiteCookies } from "../src/browser/cookies.mjs"
const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n")

// Shipped docs derived from the package.json "files" allowlist, not
// hardcoded: a newly shipped doc stating a current version must be
// checked without anyone extending a list. Directory entries expand
// recursively; individual entries are taken as-is. CHANGELOG.md is
// the historical record (its version lines name past releases), so
// it is excluded from current-version claims, as before. dist/ is
// build output and stays out.
function shippedDocPaths(files) {
  const paths = []
  const expand = (dir) => {
    for (const entry of readdirSync(new URL(`${dir}/`, root),
      { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) expand(rel)
      else if (entry.name.endsWith(".md")) paths.push(rel)
    }
  }
  for (const entry of files) {
    if (entry.startsWith("!") || entry === "dist"
      || entry === "CHANGELOG.md") continue
    if (entry.endsWith(".md")) { paths.push(entry); continue }
    const url = new URL(entry, root)
    if (existsSync(url)) { if (!statSync(url).isDirectory()) continue }
    else if (/\.[^/]+$/.test(entry)) continue // non-doc file entry
    expand(entry)
  }
  return [...new Set(paths)].sort()
}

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
  expect(config.plugins).toEqual(["C:/path/to/maxrouter"])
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

test("OpenCode MCP example stays a separate local companion mode", () => {
  const config = JSON.parse(read("examples/opencode-mcp.json"))
  expect(config.$schema).toBe("https://opencode.ai/config.json")
  expect(Object.keys(config.mcp)).toEqual(["servers"])
  expect(Object.keys(config.mcp.servers)).toEqual(["maxrouter-browser"])
  const server = config.mcp.servers["maxrouter-browser"]
  expect(server.type).toBe("local")
  expect(server.command).toEqual(["node", "/absolute/path/to/maxrouter/bin/maxrouter-mcp.mjs"])
  expect(server.environment.MAXROUTER_CONFIG_DIR).toBe("/absolute/path/to/.local/share/maxrouter/config")
  const guide = read("docs/INSTALL-OPENCODE.md")
  const mcpSection = guide.split("## Mode B: MCP companion")[1]
  const jsonConfig = mcpSection.match(/\x60\x60\x60json\r?\n([\s\S]*?)\r?\n\x60\x60\x60/)
  expect(jsonConfig).not.toBeNull()
  expect(JSON.parse(jsonConfig[1])).toEqual(config)
  expect(guide).toContain("OpenCode's primary model performs coding")
  expect(guide).toContain("it does not expose site models as OpenCode providers")
  expect(guide).toContain("host-executed agent loop")
  expect(guide).toContain("BROWSER_TOOL_CALL_NOT_ALLOWED")
  expect(guide).toContain("All eight `liveChatVerified` flags remain false")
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

test("offline smoke script registers the eight legacy providers with valid methods (absent slots register nothing)", () => {
  const run = Bun.spawnSync(["node", "examples/smoke.mjs"], { cwd: fileURLToPath(root) })
  expect(run.exitCode).toBe(0)
  const lines = run.stdout.toString().trim().split("\n")
  expect(lines).toHaveLength(8)
  expect(lines.every((line) => line.includes("auth=oauth") && line.includes("methods=2") && line.includes("initial-models=0"))).toBe(true)
  expect(lines.some((line) => line.includes("GemmaPlugin: id=gemma"))).toBe(true)
}, 30000)
test("documentation distinguishes mapping, fixture tests, live verification and migration", () => {
  const readme = read("README.md")
  for (const text of ["magpie plugin add", "examples/", "BROWSER_MAPPING_REQUIRED", "not eight live-verified", "token streaming", "Remove those connections", "Google may refuse"]) expect(readme).toContain(text)
  expect(readme).toContain("live reply/continuation/cache acceptance still pending")
  expect(readme).toContain("two-turn guest runtime flows verified")
  // Duck.ai guest dispatch is live-proven in the Muse environment;
  // the owner's Windows/browser remains explicitly unproven.
  expect(readme).toContain("one guest dispatch, exact reply, no HTTP 418")
  expect(readme).toContain("**unproven on the owner's Windows/browser/network**")
  expect(readme).not.toContain("multi-model test sequence verified live as guest")
})

test("DeepSeek Harness example uses the official stdio MCP client without claiming a primary provider", () => {
  const example = read("examples/deepseek-harness-mcp.cordis.yml")
  expect(example).toContain("name: '@deepseek-ai/dsh-mcp-client'")
  expect(example).toContain("serverName: maxrouter")
  expect(example).toContain("transport: stdio")
  expect(example).toContain("toolCallTimeoutMs: 480000")
  expect(example).toContain("command: node")
  expect(example).toContain("bin/maxrouter-mcp.mjs")
  expect(example).toContain("MAXROUTER_CONFIG_DIR")
  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("MCP companion mode")
  expect(guide).toContain("Native provider mode (experimental)")
  expect(guide).toContain("mcp__maxrouter__maxrouter_chat")
  expect(guide).toContain("official [\`dsh-mcp-client\` package guide]")
  const hostMatrix = read("docs/HOSTS-AND-AGENTS.md")
  // Host truth: Magpie = named exports, OpenCode 2.x = ./server,
  // OpenCode 1.x (installed 1.19.6) registers no named exports and
  // no 1.x shim is shipped; docs must never conflate Magpie/1.x.
  for (const doc of [hostMatrix, read("README.md"),
    read("docs/INSTALL-OPENCODE.md"), read("docs/ACCOUNTS.md")]) {
    expect(doc).toContain("1.19.6")
    expect(doc).toMatch(/shim[\s\S]{0,80}not shipped/)
    expect(doc).not.toContain("Magpie/OpenCode 1.x")
    expect(doc).not.toContain("Magpie / OpenCode 1.x")
  }
  expect(hostMatrix).toContain("Eight named plugin exports")
  expect(hostMatrix).not.toContain("Seven named plugin exports")
  expect(hostMatrix).toContain("`./server` entrypoint")
  expect(read("README.md")).toContain("OpenCode 1.x is not supported")
  expect(hostMatrix).toContain("Experimental native `LlmAdapter`: eight default routes plus per-account")
  expect(hostMatrix).toContain("installed DSH session tested")
})


test("DeepSeek Harness native provider example ships the experimental DSH adapter", () => {
  const pkg = JSON.parse(read("package.json"))
  expect(pkg.files).toContain("integrations/deepseek-harness")
  // The prototype browser extension stays in the repo but must not
  // ship; the shipped extension is extension/.
  expect(pkg.files).not.toContain("integrations")
  expect(pkg.files).not.toContain("integrations/browser-extension")
  const example = read("examples/deepseek-harness-provider.cordis.yml")
  expect(example).toContain("integrations/deepseek-harness/index.ts")
  for (const route of [
    "maxrouter-duckai", "maxrouter-g4f", "maxrouter-askai", "maxrouter-t3-chat",
    "maxrouter-gemma", "maxrouter-infinall", "maxrouter-arena",
  ]) expect(example).toContain(route)
  const guide = read("docs/INSTALL-DEEPSEEK-HARNESS.md")
  expect(guide).toContain("eight registered routes")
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


test("DSH example overlays carry checkpoint/stall guidance and keep MCP reconnect off", () => {
  const overlays = [
    "examples/deepseek-harness-coding.cordis.yml",
    "examples/deepseek-harness-mcp.cordis.yml",
    "examples/deepseek-harness-provider.cordis.yml",
  ].map(read)
  for (const raw of overlays) {
    // Unwrap comment lines so guidance phrases survive re-wrapping.
    const overlay = raw.replace(/^# ?/gm, "").replace(/\s+/g, " ")
    // Profile patch overlays, not standalone compositions.
    expect(overlay).toContain("cordis.patch.yml")
    expect(overlay).toContain("- insert:")
    // Checkpoint before long tasks: todo state + git snapshot, approval-gated.
    expect(overlay).toContain("done / in-progress / next")
    expect(overlay).toContain("`git status`")
    expect(overlay).toContain("`git diff --stat`")
    expect(overlay).toContain("explicit approval")
    // CAPTCHA/login pause: solve in the open window, resume same Session.
    expect(overlay).toContain("already-open browser window")
    expect(overlay).toContain("same DSH Session")
    // Uncertain turns are never retried/resent; switch is manual + handoff.
    expect(overlay).toContain("uncertain turn")
    expect(overlay).toContain("explicit and manual")
    expect(overlay).toContain("handoff summary")
    expect(overlay).toContain("files changed + diff stat")
    expect(overlay).toContain("last diagnostic code")
    expect(overlay).toContain("whether the last turn is uncertain")
  }
  const [coding, mcp] = overlays
  // Coding overlay overrides canonical base rows by id; it re-mounts nothing.
  for (const id of [
    "sandbox-policy", "approval", "fs-sandbox", "fs-observation-policy",
    "spill-policy", "jobs", "tool-fs", "tool-fs-search", "tool-pwsh",
    "tool-jobs", "tool-todo", "tool-subagent-control", "tool-subagent",
  ]) expect(coding).toContain(`- id: ${id}`)
  expect(coding.match(/- insert:/g)).toHaveLength(1)
  // MCP reconnect stays disabled, with the uncertain-turn rationale inline.
  expect(mcp).toContain("reconnect:\n          enabled: false")
  expect(mcp).toContain("auto-reconnect could silently resend an uncertain")
  expect(mcp).toContain("never retry an uncertain turn")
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

test("DSH readiness describes the eight routes, local coding boundary and unsupported controls accurately", () => {
  const readiness = read("docs/READINESS.md")
  expect(readiness).toContain("registers eight allowlisted routes")
  expect(readiness).toContain("DeepSeek Chat was added as the eighth site")
  expect(readiness).toContain("Only Duck.ai, Gemma and DeepSeek Chat currently pass the offline chat-map/driver gate")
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
  expect(adapter).toContain("resolvedModelFromCatalog(provider, model, models, Date.now(), context.accountId)")
  // Abort surfaces a coded AbortError stub, never the raw signal.reason.
  expect(adapter).toContain("if (signal?.aborted) throw sanitizedAbortReason()")
  expect(adapter).not.toContain("throw signal.reason")
  expect(adapter).toContain("throw failureOf(error, this.lastDiscoveryError(harness, context.site, context.accountId))")
  // Discovery is coalesced per site; one caller's abort must not
  // cancel another caller's shared discovery.
  expect(adapter).toContain("`${context.site}\\0${context.accountId ?? \"\"}`")
  const bridge = read("integrations/deepseek-harness/bridge.ts")
  expect(bridge).toContain('inputModalities: ["text"] as const')
  expect(bridge).toContain("BROWSER_MODEL_UNAVAILABLE")
})


test("DSH adapter validates its provider list before constructing browser resources", () => {
  const adapter = read("integrations/deepseek-harness/index.ts")
  expect(adapter.indexOf("validateProviderRoutes(config.providers)")).toBeLessThan(adapter.indexOf("new MaxRouterBrowserAdapter()"))
  const bridge = read("integrations/deepseek-harness/bridge.ts")
  expect(bridge).toContain("BROWSER_PROVIDER_CONFIG_INVALID")
})


test("v0.8 release metadata is aligned and latest G4F evidence stays fail-closed", () => {
  const pkg = JSON.parse(read("package.json"))
  const lock = JSON.parse(read("package-lock.json"))
  expect(pkg.version).toBe("0.8.0")
  expect(lock.version).toBe(pkg.version)
  expect(lock.packages[""].version).toBe(pkg.version)
  // The lockfile bin map must mirror package.json (npm strips "./"),
  // e.g. maxrouter-doctor -> bin/maxrouter-doctor.mjs, never a stale
  // target left over from an older bin layout.
  expect(lock.packages[""].bin).toEqual(Object.fromEntries(
    Object.entries(pkg.bin).map(([name, target]) => [name, target.replace(/^\.\//, "")])))
  expect(read("README.md")).toContain("Current version: 0.8**")
  expect(read("CHANGELOG.md")).toContain("## [0.7] - 2026-12-23")

  // Every shipped doc that states a current version must state the
  // two-number display version (0.8). A "latest release: 0.7" or a
  // maxrouter-0.7.tgz tarball reference is historical and allowed;
  // a current-version claim of 0.7 is stale and fails here. Each doc
  // must keep making the claim: deleting it also fails.
  const displayVersion = pkg.version.split(".").slice(0, 2).join(".")
  expect(displayVersion).toBe("0.8")
  // Regression: the checked set is derived from the allowlist, so a
  // newly shipped doc is covered; the three docs that must keep
  // making the claim stay required below.
  expect(shippedDocPaths(["docs/NEW-DOC.md", "scripts/x.mjs",
    "CHANGELOG.md", "!**/*.pem"])).toEqual(["docs/NEW-DOC.md"])
  const shippedDocs = shippedDocPaths(pkg.files)
  expect(shippedDocs).toContain("integrations/deepseek-harness/README.md")
  expect(shippedDocs).not.toContain("CHANGELOG.md")
  const mustClaim = ["README.md", "docs/QUICKSTART.md",
    "docs/INSTALL-MAGPIE.md"]
  for (const path of [...new Set([...mustClaim, ...shippedDocs])]) {
    const doc = read(path)
    expect(doc, path).not.toContain("Current version is 0.7")
    expect(doc, path).not.toMatch(/Current version(?::| is)?\s*\**0\.7\b/)
    const claims = [
      ...doc.matchAll(/Current version(?::| is)?\s*\**(\d+\.\d+)\**/g),
      ...doc.matchAll(/^Version\s+\**(\d+\.\d+)\**(?=[:\s-])/gm),
    ].map((match) => match[1])
    if (mustClaim.includes(path))
      expect(claims.length, path).toBeGreaterThan(0)
    for (const claim of claims) expect(claim, path).toBe(displayVersion)
  }

  const readiness = read("docs/READINESS.md")
  expect(readiness).toContain("50481173035")
  expect(readiness).toContain("BROWSER_MAPPING_REQUIRED")
  expect(readiness).toContain("zero enabled model values")
  expect(readiness).toContain("guestChat.submitted=false")
  expect(readiness).toContain("No G4F message was sent")
})

test("docs state sampling controls are ignored on the OpenCode/Magpie face, not honoured", () => {
  for (const path of ["README.md", "docs/INSTALL-OPENCODE.md", "docs/INSTALL-MAGPIE.md"]) {
    const doc = read(path)
    for (const text of ["temperature", "top_p", "max_tokens", "max_completion_tokens", "response_format", "seed", "stop", "accepted and ignored", "UNSUPPORTED_OPTION"])
      expect(doc).toContain(text)
  }
  expect(read("README.md")).toContain("does not cap the reply")
})

test("readiness does not overclaim host-tool advertisement for discovered models", () => {
  const readiness = read("docs/READINESS.md")
  expect(readiness).not.toContain("advertises the host-tool capability for discovered site models")
  expect(readiness).toContain("advertised host-tool capability is **L4-gated, not discovery-based**")
  expect(readiness).toContain("discovered, untested or L3-or-below models advertise `tool_call: false`")
})

test("legacy purge and kept internal names are documented truthfully", () => {
  const readme = read("README.md")
  expect(readme).toContain("complete English source of truth")
  expect(readme).toContain("Pre-rename Multiverse identifiers have been removed")
  for (const name of [
    "x-maxrouter-conversation-id", "x-maxrouter-agent-scope",
    "https://multiverse-browser.invalid/v1",
    "maxrouter-arena-model-inventory-v1", "maxrouter-controls-v2"
  ]) expect(readme).toContain(name)
  const agents = read("AGENTS.md")
  expect(agents).toContain("README.md is the complete English source of truth")
  expect(agents).toContain("Pre-rename Multiverse identifiers are removed")
})

test("chunk ack/missing markers: MAXROUTER only, documented", () => {
  const readme = read("README.md")
  expect(readme).toContain("[[MAXROUTER_TOOL_RESULT_ACK]]")
  expect(readme).toContain("[[MAXROUTER_TOOL_RESULT_MISSING]]")
  const ack = (brand) =>
    `[[${brand}_TOOL_RESULT_ACK]] delivery=0123456789abcdef part=1/3 bytes=0-10 check=0123456789ab`
  const missing = (brand) =>
    `[[${brand}_TOOL_RESULT_MISSING]] delivery=0123456789abcdef parts=1,3`
  expect(internalProtocolText(ack("MAXROUTER"))).toBe(true)
  expect(internalProtocolText(missing("MAXROUTER"))).toBe(true)
  expect(internalProtocolText(ack("MULTIVERSE"))).toBe(false)
  expect(internalProtocolText(ack("MAXROUTERX"))).toBe(false)
  expect(internalProtocolText(`done ${ack("MAXROUTER")}`)).toBe(false)
})

test("issue templates never instruct npx maxrouter; security link is the current repo", () => {
  // maxrouter is not published to npm:
  // `npx maxrouter` would fetch/run an unverified third-party package.
  for (const name of ["bug_report.md", "protocol_break.md", "security_issue.md", "config.yml"]) {
    const text = read(`.github/ISSUE_TEMPLATE/${name}`)
    expect(text).not.toContain("npx maxrouter")
    expect(text).not.toContain("npx opencode-multiverse-auth")
  }
  for (const name of ["bug_report.md", "protocol_break.md"]) {
    const text = read(`.github/ISSUE_TEMPLATE/${name}`)
    expect(text).toContain("node bin/maxrouter.mjs doctor")
    expect(text).toContain("ali-shortcuts/maxrouter")
    expect(text.toLowerCase()).toContain("local")
  }
  expect(read(".github/ISSUE_TEMPLATE/config.yml")).toContain(
    "https://github.com/ali-shortcuts/maxrouter/blob/main/SECURITY.md")
})
