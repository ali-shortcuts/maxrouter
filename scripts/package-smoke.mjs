// Run against a separately installed tarball, never against checkout imports.
import assert from "node:assert/strict"
import { access, readFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { pathToFileURL, fileURLToPath } from "node:url"
import { resolve, join } from "node:path"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { execFileSync } from "node:child_process"

const consumer = resolve(process.argv[2] || process.cwd())
const require = createRequire(pathToFileURL(resolve(consumer, "package.json")))
const pkgPath = require.resolve("opencode-multiverse-auth/package.json")
const pkg = JSON.parse(await readFile(pkgPath, "utf8"))
for (const entry of ["opencode-multiverse-auth", "opencode-multiverse-auth/server", "opencode-multiverse-auth/index.mjs", "opencode-multiverse-auth/plugin", "opencode-multiverse-auth/config", "opencode-multiverse-auth/harness"]) {
  await import(pathToFileURL(require.resolve(entry)).href)
  console.log(`Imported ${entry}`)
}
await access(resolve(pkgPath, "..", pkg.types))
await access(resolve(pkgPath, "..", "bin/inspect-controls.mjs"))
await access(resolve(pkgPath, "..", "integrations/deepseek-harness/index.ts"))
await access(resolve(pkgPath, "..", "integrations/deepseek-harness/bridge.ts"))
const plugins = await import(pathToFileURL(require.resolve("opencode-multiverse-auth/server")).href)
assert.equal(Object.keys(plugins).length, 7)
for (const plugin of Object.values(plugins)) {
  const hook = await plugin({})
  try {
    assert.equal(hook.auth.methods.length, 2)
    assert.match(hook.auth.methods[1].label, /Paste own site cookies/)
    assert.doesNotMatch(hook.auth.methods[1].label, /Google/)
    if (hook.auth.provider === "infinall") {
      assert.equal(hook.auth.methods[1].prompts[0].validate("fixtureHeader.fixturePayload.fixtureSignature"), null)
      assert.match(hook.auth.methods[1].prompts[0].message, /refresh_token/)
    }
    assert.equal(hook.auth.methods[0].prompts, undefined)
    assert.ok(hook.auth.methods.every((method) => method.type === "oauth" && typeof method.authorize === "function"))
  }
  finally { await hook.dispose() }
}
const cliHelp = execFileSync(process.execPath, [resolve(pkgPath, "..", "bin/opencode-multiverse-auth.mjs"), "help"], { encoding: "utf8" })
assert.match(cliHelp, /--google/)
assert.match(cliHelp, /Continue with Google \(manual\)/)
let output
try {
  output = execFileSync(process.execPath, [resolve(pkgPath, "..", "bin/opencode-multiverse-auth.mjs"), "doctor", "--json"], { encoding: "utf8" })
} catch (error) {
  // Exit 1 is EXPECTED for the deliberately unmapped sites; it must still
  // produce a valid, honest diagnostic, not crash or claim live readiness.
  assert.equal(error.status, 1)
  output = error.stdout
}
const report = JSON.parse(output)
assert.equal(report.transport, "browser-ui-only")
assert.equal(report.sites.length, 7)
assert.ok(report.sites.every((site) => site.liveChatVerified === false))
console.log("Installed tarball: seven browser providers, declarations and offline diagnostic OK")

// Exercise the installed CLI using the actual MCP client/stdio protocol.
const { Client } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href)
const { StdioClientTransport } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href)
const scratch = await mkdtemp(join(tmpdir(), "multiverse-installed-mcp-"))
const client = new Client({ name: "installed-package-smoke", version: "1.0.0" })
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(pkgPath, "..", "bin/multiverse-mcp.mjs")], env: { ...process.env, MULTIVERSE_CONFIG_DIR: scratch }, stderr: "pipe" })
try {
  await client.connect(transport)
  const tools = await client.listTools()
  assert.equal(tools.tools.length, 4)
  const response = await client.callTool({ name: "multiverse_sites", arguments: {} })
  const sites = JSON.parse(response.content[0].text).sites
  assert.equal(sites.length, 7)
  assert.ok(sites.every((site) => site.connectionConfigured === false && site.liveChatVerified === false))
  console.log("Installed MCP CLI: stdio initialization, four tools and offline seven-site status OK")
} finally {
  await client.close()
  await transport.close()
  await rm(scratch, { recursive: true, force: true })
}

const typeSmoke = resolve(consumer, "multiverse-harness-types.mts")
await writeFile(typeSmoke, `import { BrowserHarness, type HarnessChat, MAX_HARNESS_CALLS, rememberConnection, type ConnectionSaveResult } from "opencode-multiverse-auth/harness"
const harness = new BrowserHarness({ connections: {} })
const save: Promise<ConnectionSaveResult> = rememberConnection("gemma", "11111111-1111-4111-8111-111111111111")
void save.then(result => { const pending: boolean = result.cleanupPending; void pending })
const call: HarnessChat = { site: "gemma", model: "ui-observed", agent: "reviewer", conversationId: "session", messages: [{ role: "user", content: "fixture" }] }
const bound: 32 = MAX_HARNESS_CALLS
void harness.chat(call)
void bound
// @ts-expect-error Only the fixed seven sites are allowed.
const bad: HarnessChat = { ...call, site: "openrouter" }
void bad
`)
try {
  execFileSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "--noEmit", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--target", "ES2022", "--strict", typeSmoke], { stdio: "pipe" })
  console.log("Installed harness: strict TypeScript declarations and fixed-site types OK")
} finally { await rm(typeSmoke, { force: true }) }
