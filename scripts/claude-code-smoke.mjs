// Explicit installed-client health smoke. No prompts, login or browser actions.
// Usage: node scripts/claude-code-smoke.mjs /absolute/claude /installed/consumer
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, rm, access } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"

let scratch
try {
  if (process.argv.length !== 4) throw new Error("ARGUMENTS_REQUIRED")
  const client = resolve(process.argv[2])
  const consumer = resolve(process.argv[3])
  await access(client)
  const pkg = join(consumer, "node_modules", "maxrouter", "package.json")
  await access(pkg)
  const server = resolve(pkg, "..", "bin/maxrouter-mcp.mjs")
  await access(server)
  scratch = await mkdtemp(join(tmpdir(), "maxrouter-claude-smoke-"))
  const project = join(scratch, "project"), config = join(scratch, "maxrouter")
  await mkdir(project)
  await mkdir(config, { mode: 0o700 })
  // Deliberately do not inherit provider credentials, client configuration,
  // hooks, proxy URLs, NODE_OPTIONS or the current project's trusted settings.
  const env = {}
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TMP", "TEMP", "TMPDIR"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  Object.assign(env, {
    HOME: scratch, USERPROFILE: scratch, APPDATA: join(scratch, "appdata"), LOCALAPPDATA: join(scratch, "localappdata"),
    XDG_CONFIG_HOME: join(scratch, "config"), CLAUDE_CONFIG_DIR: join(scratch, "claude"),
    DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1"
  })
  const run = (args) => execFileSync(client, args, { cwd: project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 45_000, maxBuffer: 65_536 }).replace(/\u001b\[[0-9;]*m/g, "")
  const version = run(["--version"]).match(/^(\d+\.\d+\.\d+) \(Claude Code\)\s*$/)?.[1]
  assert.ok(version)
  run(["mcp", "add", "--scope", "local", "--transport", "stdio", "maxrouter-browser", "-e", `MAXROUTER_CONFIG_DIR=${config}`, "--", process.execPath, server])
  const health = run(["mcp", "list"])
  assert.match(health, /maxrouter-browser:[^\n]*\bConnected\b/)
  assert.doesNotMatch(health, /maxrouter-browser:[^\n]*(?:Failed|Not checked|Pending approval|Disconnected)/i)
  console.log(`Claude Code ${version}: installed MCP stdio server connected in an isolated empty project.`)
  console.log("Health check only: no account, model prompt, browser session or live website acceptance was tested.")
} catch {
  console.error("CLAUDE_CODE_SMOKE_FAILED: provide an executable installed Claude Code client and an installed package consumer. No raw client error or credential is shown.")
  process.exitCode = 1
} finally {
  if (scratch) await rm(scratch, { recursive: true, force: true })
}
