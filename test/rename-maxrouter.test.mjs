import { test, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { configDir, legacyConfigDir, configFile, readBrowserConfig } from "../src/browser/config.mjs"
import { profileRoot } from "../src/browser/profiles.mjs"
import { connectionsFile, legacyConnectionsFile, readHarnessConnections, rememberConnection } from "../src/browser/harness.mjs"
import {
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE, LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE,
  normalizeToolRequest, classifySiteToolResponse, toolCallInstructions, toolCallRepairPrompt
} from "../src/browser/tool-calls.mjs"
import { MCP_TOOLS } from "../src/browser/mcp.mjs"
import { formatReport } from "../src/doctor.mjs"
import { providerName, siteForProvider, validateProviderRoutes } from "../integrations/deepseek-harness/bridge.ts"

const root = new URL("../", import.meta.url)
const read = (path) => readFile(new URL(path, root), "utf8")
const PROFILE_A = "11111111-1111-4111-8111-111111111111"
const PROFILE_B = "22222222-2222-4222-8222-222222222222"

// Run fn with a scratch HOME and no pinned config/browser env dirs.
async function withHome(fn) {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-rename-"))
  const saved = {}
  for (const key of ["HOME", "USERPROFILE", "MAXROUTER_CONFIG_DIR", "MULTIVERSE_CONFIG_DIR", "MAXROUTER_BROWSER_DIR", "MULTIVERSE_BROWSER_DIR"]) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  try { return await fn(home) } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}

test("package identity is MaxRouter with legacy binary aliases kept", async () => {
  const pkg = JSON.parse(await read("package.json"))
  expect(pkg.name).toBe("maxrouter")
  expect(pkg.magpie.name).toBe("MaxRouter · Browser only")
  expect(pkg.magpie.summary.en).toContain("MaxRouter")
  expect(pkg.bin).toEqual({
    "maxrouter": "./bin/maxrouter.mjs",
    "maxrouter-doctor": "./bin/maxrouter.mjs",
    "maxrouter-mcp": "./bin/maxrouter-mcp.mjs",
    "opencode-multiverse-auth": "./bin/opencode-multiverse-auth.mjs",
    "opencode-multiverse-auth-doctor": "./bin/opencode-multiverse-auth.mjs",
    "opencode-multiverse-mcp": "./bin/multiverse-mcp.mjs"
  })
  for (const file of Object.values(pkg.bin)) await access(new URL(file, root))
  const readme = await read("README.md")
  expect(readme).toContain("# MaxRouter")
  expect(readme).toContain("github:ali-shortcuts/maxrouter")
})

test("new and legacy CLI entry points both print MaxRouter help", () => {
  for (const bin of ["bin/maxrouter.mjs", "bin/opencode-multiverse-auth.mjs"]) {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL(bin, root)), "help"], { encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("MaxRouter — browser-only plugin (eight sites)")
  }
  expect(formatReport({ ok: true, checks: [] })).toStartWith("MaxRouter doctor:")
}, 30_000)

test("config dir: new default, legacy dual-read merge, env aliases pinned", async () => {
  expect(configDir({}, "/home/u")).toBe(join("/home/u", ".config", "maxrouter"))
  expect(legacyConfigDir({}, "/home/u")).toBe(join("/home/u", ".config", "opencode-multiverse-auth"))
  expect(configDir({ MULTIVERSE_CONFIG_DIR: "/pinned" }, "/home/u")).toBe("/pinned")
  expect(legacyConfigDir({ MULTIVERSE_CONFIG_DIR: "/pinned" }, "/home/u")).toBeNull()
  expect(configDir({ MAXROUTER_CONFIG_DIR: "/new", MULTIVERSE_CONFIG_DIR: "/old" }, "/home/u")).toBe("/new")

  await withHome(async (home) => {
    const legacy = join(home, ".config", "opencode-multiverse-auth")
    const current = join(home, ".config", "maxrouter")
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, "browser.json"),
      JSON.stringify({ sites: { gemma: { channel: "chrome" }, duckai: { channel: "msedge" } } }))
    // Legacy-only settings are read before any new directory exists.
    expect(readBrowserConfig().sites.gemma.channel).toBe("chrome")
    expect(configFile()).toBe(join(current, "browser.json"))
    // New wins per site; legacy-only sites survive the merge.
    await mkdir(current, { recursive: true })
    await writeFile(join(current, "browser.json"),
      JSON.stringify({ sites: { gemma: { channel: "chromium" } } }))
    const merged = readBrowserConfig()
    expect(merged.sites.gemma.channel).toBe("chromium")
    expect(merged.sites.duckai.channel).toBe("msedge")
  })
})

test("connections: legacy references dual-read, writes land in the new dir carrying legacy over", async () => {
  await withHome(async (home) => {
    const legacy = join(home, ".config", "opencode-multiverse-auth")
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, "connections.json"),
      JSON.stringify({ connections: { gemma: PROFILE_A } }))
    expect(legacyConnectionsFile()).toBe(join(legacy, "connections.json"))
    expect(connectionsFile()).toBe(join(home, ".config", "maxrouter", "connections.json"))
    expect(readHarnessConnections()).toEqual({ gemma: PROFILE_A })

    await rememberConnection("duckai", PROFILE_B)
    const written = JSON.parse(await readFile(connectionsFile(), "utf8"))
    expect(written.connections).toEqual({ gemma: PROFILE_A, duckai: PROFILE_B })
    // Legacy file is untouched; the merged view is stable.
    expect(JSON.parse(await readFile(join(legacy, "connections.json"), "utf8")).connections)
      .toEqual({ gemma: PROFILE_A })
    expect(readHarnessConnections()).toEqual({ gemma: PROFILE_A, duckai: PROFILE_B })
  })
})

test("profile root: legacy root preserved in place, new root wins once it exists, env aliases pin", async () => {
  const home = await mkdtemp(join(tmpdir(), "maxrouter-profiles-"))
  try {
    const legacy = join(home, ".local", "share", "opencode-multiverse-auth", "browser")
    const current = join(home, ".local", "share", "maxrouter", "browser")
    expect(profileRoot({}, home)).toBe(current)
    await mkdir(legacy, { recursive: true })
    expect(profileRoot({}, home)).toBe(legacy)
    await mkdir(current, { recursive: true })
    expect(profileRoot({}, home)).toBe(current)
    expect(profileRoot({ MULTIVERSE_BROWSER_DIR: "/pinned" }, home)).toBe(resolve("/pinned"))
    expect(profileRoot({ MAXROUTER_BROWSER_DIR: "/new", MULTIVERSE_BROWSER_DIR: "/old" }, home)).toBe(resolve("/new"))
  } finally { await rm(home, { recursive: true, force: true }) }
})

test("MCP tools: maxrouter_* primary with multiverse_* aliases, identical schemas", () => {
  expect(MCP_TOOLS.map((tool) => tool.name)).toEqual([
    "maxrouter_sites", "maxrouter_models", "maxrouter_chat", "maxrouter_close_conversation",
    "maxrouter_model_test", "maxrouter_accounts", "maxrouter_status",
    "multiverse_sites", "multiverse_models", "multiverse_chat", "multiverse_close_conversation",
    "multiverse_model_test", "multiverse_accounts", "multiverse_status"
  ])
  for (let i = 0; i < 7; i++) {
    expect(MCP_TOOLS[i + 7].inputSchema).toEqual(MCP_TOOLS[i].inputSchema)
    expect(MCP_TOOLS[i + 7].description).toContain(`Compatibility alias of ${MCP_TOOLS[i].name}`)
  }
})

test("DSH routes: maxrouter-* primary, multiverse-* alias, both aliases of one site rejected", () => {
  for (const [site, label] of [["duckai", "Duck.ai"], ["g4f", "G4F Chat"], ["askai", "AskAI.free"],
    ["t3-chat", "T3 Chat"], ["gemma", "Gemma AI"], ["infinall", "Infinall"], ["arena", "Arena"]]) {
    expect(siteForProvider(`maxrouter-${site}`)).toBe(site)
    expect(siteForProvider(`multiverse-${site}`)).toBe(site)
    expect(providerName(`maxrouter-${site}`)).toBe(`MaxRouter · ${label}`)
    expect(providerName(`multiverse-${site}`)).toBe(`MaxRouter · ${label}`)
  }
  expect(() => validateProviderRoutes(["maxrouter-gemma", "multiverse-gemma"]))
    .toThrow("BROWSER_PROVIDER_CONFIG_INVALID")
  expect(() => validateProviderRoutes(["maxrouter-gemma", "multiverse-duckai"])).not.toThrow()
})

test("marker: MAXROUTER instructed, exact legacy envelope dual-accepted, mixed/quoted never execute", () => {
  const policy = normalizeToolRequest({
    tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
  })
  const body = JSON.stringify({ name: "read_file", arguments: { path: "a.txt" } })
  const envelope = (open, close) => `${open}\n${body}\n${close}`
  expect(TOOL_CALL_OPEN).toBe("[[MAXROUTER_TOOL_CALL]]")
  expect(toolCallInstructions(policy)).toContain(TOOL_CALL_OPEN)
  expect(toolCallInstructions(policy)).not.toContain("MULTIVERSE")
  expect(classifySiteToolResponse(envelope(TOOL_CALL_OPEN, TOOL_CALL_CLOSE), policy).kind).toBe("tool-call")
  expect(classifySiteToolResponse(envelope(LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE), policy).kind).toBe("tool-call")
  for (const mixed of [envelope(TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE), envelope(LEGACY_TOOL_CALL_OPEN, TOOL_CALL_CLOSE)]) {
    const classified = classifySiteToolResponse(mixed, policy)
    expect(classified.kind).toBe("repair")
    expect(classified.code).toBe("BROWSER_TOOL_CALL_INVALID")
  }
  // Cross-family parallel attempt: multiple-calls repair, nothing executes.
  const parallel = classifySiteToolResponse(
    `${envelope(TOOL_CALL_OPEN, TOOL_CALL_CLOSE)}\n${envelope(LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE)}`, policy)
  expect(parallel).toMatchObject({ kind: "repair", reason: "multiple-calls" })
  // Quoted legacy marker is plain text; fenced legacy envelope is repair.
  expect(classifySiteToolResponse(`Use \`${LEGACY_TOOL_CALL_OPEN}\` exactly.`, policy).kind).toBe("text")
  const fenced = classifySiteToolResponse(
    `\`\`\`\n${envelope(LEGACY_TOOL_CALL_OPEN, LEGACY_TOOL_CALL_CLOSE)}\n\`\`\``, policy)
  expect(fenced).toMatchObject({ kind: "repair", reason: "fenced-call" })
  // Repair prompts instruct only the new marker.
  const repair = toolCallRepairPrompt(fenced, policy, 1)
  expect(repair).toContain(TOOL_CALL_OPEN)
  expect(repair).not.toContain("MULTIVERSE")
})

test("workflows/package-smoke follow MaxRouter rename; CI repo guard dual-accepts", async () => {
  const release = await read(".github/workflows/release.yml")
  // npm pack names the tarball after package.json ("maxrouter"), so the
  // publish step and registry check must use the new name, not the old one.
  expect(release).toContain('tarball="./maxrouter-${GITHUB_REF_NAME#v}.tgz"')
  expect(release).toContain('npm view "maxrouter@$version"')
  expect(release).not.toContain("opencode-multiverse-auth-${")
  expect(release).not.toContain('npm view "opencode-multiverse-auth@')

  const ci = await read(".github/workflows/ci.yml")
  // Every repository guard accepts both the pre-rename and MaxRouter repo
  // names, so opt-in review jobs work before and after the GitHub rename.
  const guards = ci.match(/github\.repository ==/g) || []
  const dual = ci.match(/\(github\.repository == 'ali-shortcuts\/opencode-multiverse-auth' \|\| github\.repository == 'ali-shortcuts\/maxrouter'\)/g) || []
  expect(dual.length).toBeGreaterThan(0)
  expect(dual.length * 2).toBe(guards.length)
  // MULTIVERSE_*_REVIEW opt-in env names are a deliberate compatibility keep:
  // the scripts/review-*.mjs gates read those exact names.
  expect(ci).toContain("MULTIVERSE_PUBLIC_UI_REVIEW")
  expect(ci).toContain("MULTIVERSE_GUEST_DOM_REVIEW")

  const smoke = await read("scripts/package-smoke.mjs")
  // Seven maxrouter_* tools plus seven multiverse_* aliases.
  expect(smoke).toContain("assert.equal(tools.tools.length, 14)")
  expect(smoke).toContain("seven maxrouter tools plus seven multiverse aliases")
})
