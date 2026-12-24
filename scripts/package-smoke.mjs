// Run against a separately installed tarball, never against checkout imports.
import assert from "node:assert/strict"
import { access, readFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { pathToFileURL, fileURLToPath } from "node:url"
import { resolve, join } from "node:path"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { execFileSync } from "node:child_process"

if (process.argv.length > 3 || (process.argv[2] ?? "").startsWith("-")) {
  console.error("USAGE_ERROR: package-smoke takes at most one argument, the consumer directory containing the installed maxrouter package.")
  process.exit(2)
}
const consumer = resolve(process.argv[2] || process.cwd())
// Isolated from real user state: importing the installed entries and
// invoking every provider function reads the account registry/config,
// and the CLI doctor run below can migrate it. Point
// MAXROUTER_CONFIG_DIR at a fresh scratch directory before any import
// or child process so the smoke check never reads or mutates the
// operator's real registry, and its result does not depend on which
// accounts happen to be registered. The scratch dir is removed at the
// end of the MCP section below (the last consumer of it).
const scratch = await mkdtemp(join(tmpdir(), "maxrouter-package-smoke-"))
process.env.MAXROUTER_CONFIG_DIR = scratch
const require = createRequire(pathToFileURL(resolve(consumer, "package.json")))
const pkgPath = require.resolve("maxrouter/package.json")
const pkg = JSON.parse(await readFile(pkgPath, "utf8"))
for (const entry of ["maxrouter", "maxrouter/server", "maxrouter/index.mjs", "maxrouter/plugin", "maxrouter/config", "maxrouter/harness"]) {
  await import(pathToFileURL(require.resolve(entry)).href)
  console.log(`Imported ${entry}`)
}
await access(resolve(pkgPath, "..", pkg.types))
await access(resolve(pkgPath, "..", "bin/inspect-controls.mjs"))
await access(resolve(pkgPath, "..", "integrations/deepseek-harness/index.ts"))
await access(resolve(pkgPath, "..", "integrations/deepseek-harness/bridge.ts"))
const server = await import(pathToFileURL(require.resolve("maxrouter/server")).href)
assert.equal(server.default.id, "maxrouter")
assert.equal(typeof server.default.setup, "function")
const plugins = await import(pathToFileURL(require.resolve("maxrouter")).href)
// Exactly forty V1 provider functions (eight sites x five account
// slots; slot 1 keeps the legacy eight exports), no default (a
// default hides them from Magpie/V1 loaders).
assert.equal(Object.keys(plugins).length, 40)
assert.equal(plugins.default, undefined)
let authHooks = 0
for (const plugin of Object.entries(plugins).map(([, plugin]) => plugin)) {
  const hook = await plugin({})
  // Account slot 2-5 exports stay inert ({}) until that account is
  // registered; only the eight slot-1 exports carry auth hooks in a
  // fresh install.
  if (!hook.auth) {
    assert.deepEqual(Object.keys(hook), [])
    continue
  }
  authHooks += 1
  // Default (v0.5 owner rule): existing-browser tab, no Confirm tab,
  // no cookie paste, no prompts on either entry.
  const isolated = await plugin({}, { existingBrowser: false })
  try {
    assert.equal(hook.auth.methods.length, 2)
    assert.match(hook.auth.methods[0].label, /existing browser/)
    assert.match(hook.auth.methods[1].label, /existing browser.*no cookie paste/)
    assert.doesNotMatch(hook.auth.methods[1].label, /Paste own site cookies|Google/)
    assert.equal(hook.auth.methods[0].prompts, undefined)
    assert.equal(hook.auth.methods[1].prompts, undefined)
    assert.ok(hook.auth.methods.every((method) => method.type === "oauth" && typeof method.authorize === "function"))
    // Explicit isolated opt-in keeps the cookie-entry method exactly.
    assert.equal(isolated.auth.methods.length, 2)
    assert.match(isolated.auth.methods[1].label, /Paste own site cookies/)
    assert.doesNotMatch(isolated.auth.methods[1].label, /Google/)
    if (isolated.auth.provider === "infinall") {
      assert.equal(isolated.auth.methods[1].prompts[0].validate("fixtureHeader.fixturePayload.fixtureSignature"), null)
      assert.match(isolated.auth.methods[1].prompts[0].message, /refresh_token/)
    }
    assert.equal(isolated.auth.methods[0].prompts, undefined)
    assert.ok(isolated.auth.methods.every((method) => method.type === "oauth" && typeof method.authorize === "function"))
  }
  finally { await hook.dispose(); await isolated.dispose() }
}
assert.equal(authHooks, 8)
const cliEnv = { ...process.env, MAXROUTER_CONFIG_DIR: scratch }
const cliHelp = execFileSync(process.execPath, [resolve(pkgPath, "..", "bin/maxrouter.mjs"), "help"], { encoding: "utf8", env: cliEnv })
assert.match(cliHelp, /MaxRouter/)
assert.match(cliHelp, /--google/)
assert.match(cliHelp, /Continue with Google \(manual\)/)
let output
try {
  output = execFileSync(process.execPath, [resolve(pkgPath, "..", "bin/maxrouter.mjs"), "doctor", "--json"], { encoding: "utf8", env: cliEnv })
} catch (error) {
  // Exit 1 is EXPECTED for the deliberately unmapped sites; it must still
  // produce a valid, honest diagnostic, not crash or claim live readiness.
  assert.equal(error.status, 1)
  output = error.stdout
}
const report = JSON.parse(output)
assert.equal(report.transport, "browser-ui-only")
assert.equal(report.sites.length, 8)
assert.ok(report.sites.every((site) => site.liveChatVerified === false))
console.log("Installed tarball: eight browser providers, declarations and offline diagnostic OK")

// Exercise the installed CLI using the actual MCP client/stdio protocol.
const { Client } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href)
const { StdioClientTransport } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href)
const client = new Client({ name: "installed-package-smoke", version: "1.0.0" })
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(pkgPath, "..", "bin/maxrouter-mcp.mjs")], env: { ...process.env, MAXROUTER_CONFIG_DIR: scratch }, stderr: "pipe" })
try {
  await client.connect(transport)
  const tools = await client.listTools()
  // Eight maxrouter_* tools, no legacy aliases.
  assert.equal(tools.tools.length, 8)
  const toolNames = tools.tools.map((tool) => tool.name)
  assert.equal(toolNames.filter((name) => name.startsWith("maxrouter_")).length, 8)
  assert.ok(toolNames.includes("maxrouter_bug_bundle"))
  assert.equal(toolNames.filter((name) => name.startsWith("multiverse_")).length, 0)
  const response = await client.callTool({ name: "maxrouter_sites", arguments: {} })
  const sites = JSON.parse(response.content[0].text).sites
  assert.equal(sites.length, 8)
  // Existing-browser default: the four wired sites report configured
  // (tab route ready, still no live claim); the other four fail
  // closed unconfigured. No site claims live verification.
  const wired = new Set(["duckai", "gemma", "arena", "deepseek"])
  assert.ok(sites.every((site) => site.existingBrowser === true
    && site.connectionConfigured === wired.has(site.id)
    && site.liveChatVerified === false))
  console.log("Installed MCP CLI: stdio initialization, eight maxrouter tools, no legacy aliases and offline eight-site status OK")
} finally {
  await client.close()
  await transport.close()
  await rm(scratch, { recursive: true, force: true })
}

// The type-check file must live under the consumer so tsc resolves
// "maxrouter/harness" from the consumer's node_modules, but writing a
// fixed filename there would overwrite (and then delete) a real user
// file of that name. A unique mkdtemp directory inside the consumer
// can never collide with or remove pre-existing consumer files.
const typeSmokeDir = await mkdtemp(join(consumer, ".maxrouter-package-smoke-"))
const typeSmoke = join(typeSmokeDir, "maxrouter-harness-types.mts")
await writeFile(typeSmoke, `import { BrowserHarness, type HarnessChat, MAX_HARNESS_CALLS, rememberConnection, type ConnectionSaveResult } from "maxrouter/harness"
const harness = new BrowserHarness({ connections: {} })
const save: Promise<ConnectionSaveResult> = rememberConnection("gemma", "11111111-1111-4111-8111-111111111111")
void save.then(result => { const pending: boolean = result.cleanupPending; void pending })
const call: HarnessChat = { site: "gemma", model: "ui-observed", agent: "reviewer", conversationId: "session", messages: [{ role: "user", content: "fixture" }] }
const bound: 32 = MAX_HARNESS_CALLS
void harness.chat(call)
void bound
// @ts-expect-error Only the fixed eight sites are allowed.
const bad: HarnessChat = { ...call, site: "openrouter" }
void bad
`)
try {
  execFileSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "--noEmit", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--target", "ES2022", "--strict", typeSmoke], { stdio: "pipe" })
  console.log("Installed harness: strict TypeScript declarations and fixed-site types OK")
} finally { await rm(typeSmokeDir, { recursive: true, force: true }) }
