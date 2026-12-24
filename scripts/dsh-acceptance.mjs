#!/usr/bin/env node
// DeepSeek Harness (DSH) acceptance checks for the MaxRouter native provider
// adapter and the MCP companion overlay.
//
// What this proves without an installed DSH (offline, no browser, no chat,
// no network, no prompts):
//   - the three shipped profile-patch overlays parse and carry the exact
//     eight routes, canonical coding rows and MCP safety settings;
//   - bridge.ts route/gate logic, imported directly when this Node can
//     strip TypeScript types (its DSH imports are type-only), rejects
//     unknown/duplicate/alias-mixed routes and gates unmapped or
//     unconnected sites with precise codes;
//   - BrowserHarness.listSites() mapping/connection state (injected empty
//     or synthetic connections, a runtime factory that throws if touched,
//     so no browser can launch) agrees with that gate per site.
//
// What it cannot prove, and reports as SKIP instead of guessing:
//   - an installed `dsh` binary, its version, or its CLI flags;
//   - loading integrations/deepseek-harness/index.ts, which imports the
//     DSH runtime packages (@deepseek-ai/dsh-llm, cordis, schemastery)
//     from the DSH installation/profile, not from this repository;
//   - composition loading (--dump-config), model discovery, tool calls,
//     approvals, sandboxing or any live website behaviour. Those remain
//     the installed-DSH checklist in docs/INSTALL-DEEPSEEK-HARNESS.md.
//
// Usage:
//   node scripts/dsh-acceptance.mjs [--strict] [--json]
//   node scripts/dsh-acceptance.mjs --dsh <path-to-dsh> [--node <path>]
//       [--overlay <cordis.patch.yml>]... [--dump-config-file <file>]
//       [--strict] [--json]
//
// With no --overlay, the shipped examples are checked and their
// placeholder paths are a WARN. An explicit --overlay is treated as the
// operator's real profile patch: placeholder or missing plugin paths FAIL.
// Exit codes: 0 = no FAIL (SKIPs allowed unless --strict), 1 = a check
// failed (or a SKIP under --strict), 2 = argument error. A run with SKIPs
// is offline proof only, never installed-DSH acceptance.
import { spawnSync } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs"
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { shimSpawn } from "./windows-shim.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const PINNED_DSH = "0.3.0-rc.4"
const DSH_NODE_RANGE = "^24.22.3 || >=26.13.1"
const ROUTES = Object.freeze({
  "maxrouter-duckai": "duckai",
  "maxrouter-g4f": "g4f",
  "maxrouter-askai": "askai",
  "maxrouter-t3-chat": "t3-chat",
  "maxrouter-gemma": "gemma",
  "maxrouter-infinall": "infinall",
  "maxrouter-arena": "arena",
  "maxrouter-deepseek": "deepseek",
})
const CANONICAL_CODING_ROWS = Object.freeze([
  "sandbox-policy", "approval", "fs-sandbox", "fs-observation-policy",
  "spill-policy", "jobs", "tool-fs", "tool-fs-search", "tool-pwsh",
  "tool-jobs", "tool-todo", "tool-subagent-control", "tool-subagent",
])
const DSH_PACKAGES = ["@deepseek-ai/dsh-llm", "@deepseek-ai/cordis", "@deepseek-ai/schemastery", "@deepseek-ai/dsh-brand"]

const results = []
const record = (status, code, detail) => results.push({ status, code, detail })
const pass = (code, detail) => record("PASS", code, detail)
const fail = (code, detail) => record("FAIL", code, detail)
const warn = (code, detail) => record("WARN", code, detail)
const skip = (code, detail) => record("SKIP", code, detail)

// ---------------------------------------------------------------- arguments
function parseArgs(argv) {
  const opts = { overlays: [], strict: false, json: false, dsh: null, node: null, dumpConfigFile: null, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) throw new Error(`missing value for ${arg}`)
      return argv[++i]
    }
    if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--strict") opts.strict = true
    else if (arg === "--json") opts.json = true
    else if (arg === "--dsh") opts.dsh = value()
    else if (arg === "--node") opts.node = value()
    else if (arg === "--overlay") opts.overlays.push(value())
    else if (arg === "--dump-config-file") opts.dumpConfigFile = value()
    else throw new Error(`unknown argument: ${arg}`)
  }
  return opts
}

const HELP = `Usage: node scripts/dsh-acceptance.mjs [options]
  --dsh <path>            installed dsh executable (default: search PATH)
  --node <path>           Node binary DSH runs on (default: this Node)
  --overlay <path>        real profile patch to validate (repeatable;
                          default: the three shipped examples)
  --dump-config-file <f>  saved --dump-config output to validate
  --strict                SKIPs fail the run (real acceptance mode)
  --json                  machine-readable report
Offline checks need no DSH packages and launch no browser. SKIPs are
honest gaps, not passes; see docs/INSTALL-DEEPSEEK-HARNESS.md.`

// ------------------------------------------------------------------ semver
function parseSemver(text) {
  const match = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(text))
  return match ? { major: +match[1], minor: +match[2], patch: +match[3], pre: match[4] || "", raw: match[0] } : null
}
const cmpSemver = (a, b) =>
  a.major - b.major || a.minor - b.minor || a.patch - b.patch ||
  (a.pre === b.pre ? 0 : a.pre === "" ? 1 : b.pre === "" ? -1 : a.pre < b.pre ? -1 : 1)
// Exact DSH CLI engine at the pinned snapshot: ^24.22.3 || >=26.13.1.
// Note 25.x and 26.0-26.13.0 do NOT satisfy it.
function nodeSatisfiesDsh(v) {
  if (!v || v.pre) return false
  if (v.major === 24) return cmpSemver(v, { major: 24, minor: 22, patch: 3, pre: "" }) >= 0
  return cmpSemver(v, { major: 26, minor: 13, patch: 1, pre: "" }) >= 0
}

// ------------------------------------------------------------- process runs
function findOnPath(name) {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""]
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = join(dir, name + ext.toLowerCase())
      try { accessSync(candidate, constants.X_OK); return candidate } catch { /* keep looking */ }
    }
  }
  return null
}
// Bounded, minimal environment (shell only via the quoted cmd.exe shim path): --version/--help need no
// MaxRouter config, credentials or proxy settings, so none are inherited.
function runBounded(command, args) {
  const env = {}
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TMP", "TEMP", "TMPDIR"])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  // A Windows .cmd shim goes through cmd.exe with every token
  // pre-quoted; Node's shell:true concatenation does not quote, so a
  // shim path with spaces or & would split or be interpreted.
  // Unquotable tokens (quote/percent/newline) refuse precisely.
  let target
  try { target = shimSpawn(command, args) }
  catch (error) {
    return { status: null, stdout: "", stderr: "", error }
  }
  return spawnSync(target.command, target.args, {
    encoding: "utf8", timeout: 15_000, maxBuffer: 262_144, env,
    stdio: ["ignore", "pipe", "pipe"], shell: target.shell,
    windowsVerbatimArguments: target.windowsVerbatimArguments,
    windowsHide: true,
  })
}

// ------------------------------------------------- YAML subset (fallback)
// No YAML dependency ships with MaxRouter. If the operator's environment
// provides `yaml` or `js-yaml` it is used; otherwise this block-style
// subset parser handles the overlay shape (nested maps/lists, quoted and
// plain scalars, comments) and fails closed with a precise code on flow
// collections, anchors, tags, block scalars or tabs rather than guessing.
class YamlError extends Error {
  constructor(code, line, detail) { super(detail); this.code = code; this.line = line }
}
function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote === "'") { if (ch === "'") quote = null }
    else if (quote === '"') { if (ch === "\\") i++; else if (ch === '"') quote = null }
    else if (ch === "'" || ch === '"') quote = ch
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, "")
  }
  return line.replace(/\s+$/, "")
}
function parseScalar(text, line) {
  if (text.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(text)) throw new YamlError("DSH_OVERLAY_YAML_INVALID", line, "unterminated single-quoted scalar")
    return text.slice(1, -1).replace(/''/g, "'")
  }
  if (text.startsWith('"')) {
    try { return JSON.parse(text) } catch { throw new YamlError("DSH_OVERLAY_YAML_INVALID", line, "invalid double-quoted scalar") }
  }
  if (/^[[{&*!|>%@`]/.test(text) || /[\[\]{},]/.test(text))
    throw new YamlError("DSH_OVERLAY_YAML_UNSUPPORTED", line, "flow collections, anchors, tags and block scalars need a full YAML parser; install `yaml` beside the script or use block style")
  if (text === "true") return true
  if (text === "false") return false
  if (text === "null" || text === "~") return null
  if (/^-?\d+$/.test(text)) return Number(text)
  if (/^-?\d+\.\d+$/.test(text)) return Number(text)
  return text
}
function parseYamlSubset(text) {
  const lines = []
  text.split(/\r?\n/).forEach((raw, index) => {
    if (/^\t/.test(raw) || /^ +\t/.test(raw))
      throw new YamlError("DSH_OVERLAY_YAML_INVALID", index + 1, "tab indentation is not valid YAML")
    const stripped = stripComment(raw)
    if (!stripped.trim()) return
    if (stripped.trim() === "---" && lines.length === 0) return
    if (stripped.trim() === "..." || stripped.trim() === "---")
      throw new YamlError("DSH_OVERLAY_YAML_UNSUPPORTED", index + 1, "multi-document YAML is not an overlay")
    lines.push({ indent: stripped.length - stripped.trimStart().length, text: stripped.trim(), line: index + 1 })
  })
  if (!lines.length) throw new YamlError("DSH_OVERLAY_YAML_INVALID", 1, "empty document")
  let pos = 0
  const parseBlock = (indent) => {
    if (pos >= lines.length || lines[pos].indent < indent) return null
    return lines[pos].text.startsWith("- ") || lines[pos].text === "-" ? parseList(indent) : parseMap(indent)
  }
  const parseList = (indent) => {
    const items = []
    while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith("- ") || lines[pos].text === "-")) {
      const { text, line } = lines[pos]
      const rest = text === "-" ? "" : text.slice(2).trim()
      if (!rest) { pos++; items.push(parseBlock(indent + 1)); continue }
      if (/^[^:\s][^:]*:(\s|$)/.test(rest) && !rest.startsWith("'") && !rest.startsWith('"')) {
        // Map starting on the dash line; its keys align at indent + 2.
        lines[pos] = { indent: indent + 2, text: rest, line }
        items.push(parseMap(indent + 2))
      } else { pos++; items.push(parseScalar(rest, line)) }
    }
    return items
  }
  const parseMap = (indent) => {
    const map = {}
    while (pos < lines.length && lines[pos].indent === indent && !lines[pos].text.startsWith("- ")) {
      const { text, line } = lines[pos]
      const match = /^([^:]+):(?:\s+(.*))?$/.exec(text)
      if (!match) throw new YamlError("DSH_OVERLAY_YAML_INVALID", line, `expected "key: value", got a non-mapping line`)
      const key = parseScalar(match[1].trim(), line)
      if (typeof key !== "string") throw new YamlError("DSH_OVERLAY_YAML_INVALID", line, "mapping key is not a string")
      if (Object.hasOwn(map, key)) throw new YamlError("DSH_OVERLAY_YAML_INVALID", line, `duplicate key "${key}"`)
      pos++
      if (match[2] !== undefined) map[key] = parseScalar(match[2].trim(), line)
      else if (pos < lines.length && lines[pos].indent > indent) map[key] = parseBlock(lines[pos].indent)
      else if (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith("- "))
        map[key] = parseList(indent) // sequence may sit at the key's indent
      else map[key] = null
    }
    return map
  }
  const value = parseBlock(lines[0].indent)
  if (pos < lines.length)
    throw new YamlError("DSH_OVERLAY_YAML_INVALID", lines[pos].line, "inconsistent indentation")
  return value
}
let yamlParserName = "built-in block-style subset"
let yamlParse = parseYamlSubset
for (const name of ["yaml", "js-yaml"]) {
  try {
    const mod = await import(name)
    const parse = mod.parse || mod.load || mod.default?.parse || mod.default?.load
    if (typeof parse === "function") { yamlParse = (text) => parse(text); yamlParserName = name; break }
  } catch { /* not installed: subset parser stays */ }
}
function parseYaml(text) {
  try { return yamlParse(text) }
  catch (error) {
    if (error instanceof YamlError) throw error
    throw new YamlError("DSH_OVERLAY_YAML_INVALID", null, "YAML parser rejected the document")
  }
}

// ------------------------------------------------------------ overlay checks
const isPlaceholderPath = (value) =>
  typeof value !== "string" || value.includes("/path/to/") || value.includes("\\path\\to\\") ||
  value.includes("C:/absolute/path") || value.includes("<you>")
const looksAbsolute = (value) =>
  typeof value === "string" && (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value))
function checkPathField(label, value, explicit, suffix) {
  if (isPlaceholderPath(value)) {
    const detail = `${label} still contains a placeholder path; replace it with the real absolute path`
    if (explicit) fail("DSH_OVERLAY_PLACEHOLDER_PATH", detail)
    else warn("DSH_OVERLAY_PLACEHOLDER_PATH", `${detail} (expected in the shipped example)`)
    return
  }
  if (!looksAbsolute(value)) { fail("DSH_OVERLAY_PATH_NOT_ABSOLUTE", `${label} must be an absolute path`); return }
  if (suffix && !value.replace(/\\/g, "/").endsWith(suffix)) {
    fail("DSH_OVERLAY_PATH_UNEXPECTED", `${label} must end with ${suffix}`); return
  }
  if (explicit && !existsSync(value)) {
    fail("DSH_OVERLAY_PATH_MISSING", `${label} does not exist on this machine`); return
  }
  pass("DSH_OVERLAY_PATH_OK", `${label} is an absolute path${explicit ? " and exists" : ""}`)
}
function scanSecrets(node, trail) {
  if (!node || typeof node !== "object") return
  for (const [key, value] of Object.entries(node)) {
    if (/(^|[-_])(cookie|cookies|token|password|passwd|secret|api[-_]?key|authorization)($|[-_])/i.test(key))
      fail("DSH_OVERLAY_SECRET_IN_YAML", `key "${trail}${key}" looks like a credential; cookies/tokens/passwords never belong in cordis YAML (value not shown)`)
    scanSecrets(value, `${trail}${key}.`)
  }
}
function checkProviders(providers, label) {
  if (!Array.isArray(providers) || providers.some((p) => typeof p !== "string")) {
    fail("BROWSER_PROVIDER_CONFIG_INVALID", `${label}: config.providers must be a list of route names`); return
  }
  const sites = []
  const keys = []
  for (const provider of providers) {
    const accountRoute = /^maxrouter-(duckai|g4f|askai|t3-chat|gemma|infinall|arena)--([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(provider)
    const site = accountRoute?.[1]
      || ROUTES[provider] || ROUTES[provider.replace(/^multiverse-/, "maxrouter-")]
    if (!site) { fail("BROWSER_PROVIDER_UNSUPPORTED", `${label}: unknown route "${provider}" (only the eight allowlisted sites, plus per-account maxrouter-<site>--<accountId> routes, may register)`); continue }
    if (provider.startsWith("multiverse-"))
      warn("DSH_ROUTE_LEGACY_ALIAS", `${label}: "${provider}" is a kept compatibility alias; prefer "${provider.replace(/^multiverse-/, "maxrouter-")}"`)
    sites.push(site)
    keys.push(`${site}\0${accountRoute?.[2] ?? ""}`)
  }
  if (new Set(keys).size !== keys.length)
    fail("BROWSER_PROVIDER_CONFIG_INVALID", `${label}: one default route per site plus distinct per-account routes; a maxrouter-* route and its multiverse-* alias must not both register`)
  const missing = Object.entries(ROUTES).filter(([, site]) => !sites.includes(site)).map(([route]) => route)
  if (missing.length)
    fail("DSH_OVERLAY_ROUTE_MISSING", `${label}: missing route(s) ${missing.join(", ")}; all eight routes register, gated sites simply list no models`)
  else
    pass("DSH_OVERLAY_ROUTES_OK", `${label}: the eight allowlisted default routes${keys.length > 7 ? ` plus ${keys.length - 7} per-account route(s)` : ", one per site"}`)
}
function checkCodingRows(rows, label, explicit) {
  const byId = new Map(rows.filter((r) => r && typeof r === "object" && typeof r.id === "string").map((r) => [r.id, r]))
  const missing = CANONICAL_CODING_ROWS.filter((id) => !byId.has(id))
  if (missing.length) {
    fail("DSH_OVERLAY_CODING_ROW_MISSING", `${label}: canonical dsh-base override row(s) missing: ${missing.join(", ")} (a patch row replaces the whole config, so each kept field must be restated)`)
    return
  }
  const expect = (id, path, wanted) => {
    let node = byId.get(id)
    for (const key of path) node = node && typeof node === "object" ? node[key] : undefined
    if (node !== wanted)
      fail("DSH_OVERLAY_CODING_VALUE_INVALID", `${label}: row "${id}" ${path.join(".")} must be ${JSON.stringify(wanted)}, got ${JSON.stringify(node)}`)
  }
  expect("sandbox-policy", ["config", "mode"], "workspace-write")
  expect("approval", ["config", "policy"], "ask")
  expect("fs-observation-policy", ["disabled"], false)
  expect("spill-policy", ["config", "maxInlineTokens"], 12500)
  expect("tool-fs", ["config", "readImage"], false)
  expect("tool-fs-search", ["config", "sampleOverCapGlobResults"], true)
  expect("tool-pwsh", ["config", "enableRunInBackground"], true)
  expect("tool-jobs", ["config", "maxConsecutiveWakes"], 2)
  expect("tool-todo", ["config", "allowParallelInProgress"], true)
  expect("tool-subagent-control", ["config", "interrupt"], true)
  expect("tool-subagent", ["config", "provider"], "spawn")
  expect("tool-subagent", ["config", "modelDiscovery"], true)
  expect("tool-subagent", ["config", "modelSelection"], true)
  expect("tool-subagent", ["config", "maxDepth"], 2)
  checkPathField(`${label}: sandbox-policy workspaceRoot`, byId.get("sandbox-policy")?.config?.workspaceRoot, explicit)
  checkPathField(`${label}: fs-sandbox cwd`, byId.get("fs-sandbox")?.config?.cwd, explicit)
  if (!results.some((r) => r.status === "FAIL" && r.detail.startsWith(`${label}: row`)))
    pass("DSH_OVERLAY_CODING_ROWS_OK", `${label}: all ${CANONICAL_CODING_ROWS.length} canonical override rows present with the documented values (workspace-write, approval ask, read-before-mutation on, readImage off, subagent maxDepth 2)`)
}
function checkMcpInsert(row, label, explicit) {
  const config = row.config || {}
  if (row.name !== "@deepseek-ai/dsh-mcp-client")
    fail("DSH_OVERLAY_MCP_PLUGIN_INVALID", `${label}: mcp-maxrouter must use @deepseek-ai/dsh-mcp-client`)
  if (config.serverName !== "maxrouter")
    fail("DSH_OVERLAY_MCP_SERVER_NAME_INVALID", `${label}: serverName must be "maxrouter" (tools become mcp__maxrouter__*)`)
  if (config.transport !== "stdio")
    fail("DSH_OVERLAY_MCP_TRANSPORT_INVALID", `${label}: transport must be stdio; MaxRouter opens no HTTP listener`)
  // 480000 = 120s total active turn + 300s shared human CAPTCHA pause
  // + cleanup headroom (docs/INSTALL-DEEPSEEK-HARNESS.md); a shorter
  // bound would kill a legitimate turn mid-pause.
  if (config.toolCallTimeoutMs !== 480000)
    fail("DSH_OVERLAY_MCP_TIMEOUT_INVALID", `${label}: toolCallTimeoutMs must be 480000 (120s turn + 300s human CAPTCHA pause + cleanup), got ${JSON.stringify(config.toolCallTimeoutMs)}`)
  if (config.reconnect?.enabled !== false)
    fail("DSH_OVERLAY_MCP_RECONNECT_UNSAFE", `${label}: reconnect.enabled must stay false; auto-reconnect could silently resend an uncertain website turn`)
  if (config.command !== "node")
    warn("DSH_OVERLAY_MCP_COMMAND_UNUSUAL", `${label}: command is not "node"; confirm it launches the stdio server directly`)
  const args = Array.isArray(config.args) ? config.args : []
  checkPathField(`${label}: MCP server path`, args[0], explicit, "bin/maxrouter-mcp.mjs")
  if (typeof config.env?.MAXROUTER_CONFIG_DIR !== "string" || !config.env.MAXROUTER_CONFIG_DIR)
    fail("DSH_OVERLAY_MCP_CONFIG_DIR_MISSING", `${label}: env.MAXROUTER_CONFIG_DIR must name the same private config directory used by the connect command (value not shown)`)
  else checkPathField(`${label}: MAXROUTER_CONFIG_DIR`, config.env.MAXROUTER_CONFIG_DIR, false)
  if (!results.some((r) => r.status === "FAIL" && r.code.startsWith("DSH_OVERLAY_MCP")))
    pass("DSH_OVERLAY_MCP_OK", `${label}: MCP companion row is stdio, serverName maxrouter, 480000 ms timeout, reconnect disabled`)
}
// Returns { providerInserts, mcpInserts } counts for cross-file checks.
function checkOverlay(path, explicit) {
  const label = explicit ? basename(path) : path.slice(ROOT.length + 1)
  let text
  try { text = readFileSync(path, "utf8") }
  catch { fail("DSH_OVERLAY_UNREADABLE", `${label}: cannot read overlay file`); return { providerInserts: 0, mcpInserts: 0 } }
  let doc
  try { doc = parseYaml(text) }
  catch (error) {
    fail(error.code || "DSH_OVERLAY_YAML_INVALID", `${label}: ${error.message}${error.line ? ` (line ${error.line})` : ""}`)
    return { providerInserts: 0, mcpInserts: 0 }
  }
  pass("DSH_OVERLAY_PARSE_OK", `${label}: parsed with ${yamlParserName}`)
  scanSecrets(doc, "")
  if (!Array.isArray(doc)) {
    fail("DSH_OVERLAY_NOT_PATCH_ROWS", `${label}: a profile patch overlay is a top-level list of insert/override rows`)
    return { providerInserts: 0, mcpInserts: 0 }
  }
  const inserts = [], overrides = []
  for (const row of doc) {
    if (row && typeof row === "object" && Array.isArray(row.insert)) inserts.push(...row.insert)
    else if (row && typeof row === "object" && typeof row.id === "string") overrides.push(row)
    else fail("DSH_OVERLAY_ROW_INVALID", `${label}: every row is either "- insert: [...]" or an override row with an id`)
  }
  const overrideIds = overrides.map((r) => r.id)
  if (new Set(overrideIds).size !== overrideIds.length)
    fail("DSH_OVERLAY_DUPLICATE_ROW", `${label}: duplicate override row id; a patch row replaces the whole config, so duplicates are ambiguous`)
  const duplicatedMounts = inserts.filter((r) => CANONICAL_CODING_ROWS.includes(r?.id))
  if (duplicatedMounts.length)
    fail("DSH_OVERLAY_DUPLICATE_MOUNT", `${label}: canonical dsh-base row(s) ${duplicatedMounts.map((r) => r.id).join(", ")} are inserted instead of overridden by id; that duplicates service/tool registrations`)

  const providerInserts = inserts.filter((r) => r?.id === "maxrouter-browser-provider")
  const mcpInserts = inserts.filter((r) => r?.id === "mcp-maxrouter")
  if (providerInserts.length > 1)
    fail("DSH_OVERLAY_PROVIDER_DUPLICATED", `${label}: ${providerInserts.length} maxrouter-browser-provider inserts in one file; exactly one may register the routes`)
  if (mcpInserts.length > 1)
    fail("DSH_OVERLAY_MCP_DUPLICATED", `${label}: ${mcpInserts.length} mcp-maxrouter inserts in one file; serverName must be unique`)
  for (const row of providerInserts) {
    checkPathField(`${label}: adapter plugin path`, row.name, explicit, "integrations/deepseek-harness/index.ts")
    checkProviders(row.config?.providers, label)
  }
  for (const row of mcpInserts) checkMcpInsert(row, label, explicit)
  if (overrides.some((r) => CANONICAL_CODING_ROWS.includes(r.id)))
    checkCodingRows(overrides, label, explicit)
  return { providerInserts: providerInserts.length, mcpInserts: mcpInserts.length }
}

// ------------------------------------------------------------------- checks
async function main(opts) {
  // 1. Node version (the binary DSH will run on).
  let nodeVersion = parseSemver(process.version)
  let nodeLabel = `this Node ${process.version}`
  if (opts.node) {
    const run = runBounded(resolve(opts.node), ["--version"])
    nodeVersion = run.status === 0 ? parseSemver(run.stdout) : null
    nodeLabel = `--node binary ${nodeVersion ? `v${nodeVersion.raw}` : "(unreadable)"}`
    if (!nodeVersion) fail("DSH_NODE_VERSION_UNREADABLE", "--node binary did not report a parseable --version")
  }
  const dshPath = opts.dsh ? resolve(opts.dsh) : findOnPath("dsh")
  if (nodeVersion) {
    if (nodeSatisfiesDsh(nodeVersion))
      pass("DSH_NODE_OK", `${nodeLabel} satisfies the DSH ${PINNED_DSH} engine ${DSH_NODE_RANGE}`)
    else if (dshPath)
      fail("DSH_NODE_UNSUPPORTED", `${nodeLabel} does not satisfy the DSH ${PINNED_DSH} engine ${DSH_NODE_RANGE}; run DSH on a satisfying Node (MaxRouter's own Node >=20 minimum does not lower it)`)
    else
      warn("DSH_NODE_WOULD_NOT_SATISFY", `${nodeLabel} would not satisfy the DSH ${PINNED_DSH} engine ${DSH_NODE_RANGE}; checked as a warning only because no dsh was found and DSH may run on a different Node — pass --node <path> to check that binary`)
  }

  // 2. Installed dsh version + documented flags.
  if (!dshPath) {
    skip("DSH_NOT_INSTALLED", opts.dsh
      ? "--dsh path does not exist or is not executable; installed-DSH checks skipped, offline checks below still ran"
      : "no `dsh` executable on PATH; installed-DSH checks skipped, offline checks below still ran (pass --dsh <path> on the DSH machine)")
  } else if (!existsSync(dshPath)) {
    fail("DSH_PATH_MISSING", "--dsh path does not exist")
  } else {
    const run = runBounded(dshPath, ["--version"])
    if (run.error?.code === "ETIMEDOUT") fail("DSH_VERSION_TIMEOUT", "`dsh --version` did not finish within 15 s")
    else if (run.status !== 0) fail("DSH_VERSION_FAILED", `\`dsh --version\` exited ${run.status ?? "without a status"} (raw output not shown)`)
    else {
      const version = parseSemver(run.stdout)
      if (!version) fail("DSH_VERSION_UNPARSEABLE", "`dsh --version` output contains no semver (raw output not shown)")
      else if (version.raw === PINNED_DSH)
        pass("DSH_VERSION_PINNED", `dsh ${version.raw} is the pinned snapshot the adapter was reviewed against`)
      else
        warn("DSH_VERSION_UNVERIFIED", `dsh ${version.raw} is not the pinned ${PINNED_DSH}; DSH is a developer preview with breaking changes, so record this version as unverified and re-check the adapter contract before trusting it`)
    }
    const help = runBounded(dshPath, ["--help"])
    const helpText = `${help.stdout || ""}\n${help.stderr || ""}`
    if (help.status === 0 && helpText.includes("--dump-config") && helpText.includes("--patch"))
      pass("DSH_CLI_FLAGS_DOCUMENTED", "`dsh --help` documents both --patch and --dump-config")
    else
      warn("DSH_CLI_FLAGS_UNVERIFIED", "`dsh --help` did not clearly document --patch/--dump-config; confirm the exact flags for this DSH build before the dump-config step (raw help not shown)")
  }

  // 3. Overlays.
  const explicit = opts.overlays.length > 0
  const overlayPaths = explicit
    ? opts.overlays.map((p) => resolve(p))
    : ["provider", "coding", "mcp"].map((kind) => join(ROOT, "examples", `deepseek-harness-${kind}.cordis.yml`))
  let providerInserts = 0, mcpInserts = 0
  for (const path of overlayPaths) {
    const counts = checkOverlay(path, explicit)
    providerInserts += counts.providerInserts
    mcpInserts += counts.mcpInserts
  }
  // The shipped provider/coding examples are alternatives, each carrying
  // its own insert; cross-file duplication only matters for an operator's
  // combined profile patch passed with --overlay.
  if (providerInserts === 0 && mcpInserts === 0)
    fail("DSH_OVERLAY_INSERT_MISSING", "no maxrouter-browser-provider or mcp-maxrouter insert row found; nothing would register")
  if (explicit && providerInserts > 1)
    fail("DSH_OVERLAY_PROVIDER_DUPLICATED", `${providerInserts} maxrouter-browser-provider inserts; exactly one may register the routes`)
  if (explicit && mcpInserts > 1)
    fail("DSH_OVERLAY_MCP_DUPLICATED", `${mcpInserts} mcp-maxrouter inserts; serverName must be unique among live MCP clients`)

  // 4. Route source of truth: bridge.ts + index.ts defaults (static, so it
  //    works on any Node >= 20), then dynamic bridge proof when possible.
  let bridgeText = "", indexText = ""
  try {
    bridgeText = readFileSync(join(ROOT, "integrations/deepseek-harness/bridge.ts"), "utf8")
    indexText = readFileSync(join(ROOT, "integrations/deepseek-harness/index.ts"), "utf8")
  } catch { fail("DSH_ADAPTER_SOURCE_MISSING", "integrations/deepseek-harness/{bridge,index}.ts not found beside this script; run it from the MaxRouter package") }
  if (bridgeText) {
    const pairs = [...bridgeText.matchAll(/"(maxrouter-[a-z0-9-]+)":\s*"([a-z0-9-]+)"/g)].map((m) => [m[1], m[2]])
    const unique = [...new Map(pairs).entries()]
    if (unique.length === 8 && unique.every(([route, site]) => ROUTES[route] === site))
      pass("DSH_ROUTES_SOURCE_OK", "bridge.ts registers exactly the eight allowlisted maxrouter-* routes (multiverse-* kept as aliases)")
    else
      fail("DSH_ROUTES_SOURCE_DRIFT", `bridge.ts route table does not match the eight allowlisted routes (found ${unique.length} maxrouter-* entries)`)
    const configBlock = indexText.slice(0, indexText.indexOf("export const name"))
    const defaults = [...configBlock.matchAll(/"(maxrouter-[a-z0-9-]+)"/g)].map((m) => m[1])
    if (new Set(defaults).size === 8 && defaults.every((route) => route in ROUTES))
      pass("DSH_ROUTES_DEFAULT_OK", "index.ts Config defaults list the same eight routes")
    else
      fail("DSH_ROUTES_DEFAULT_DRIFT", "index.ts Config defaults do not list exactly the eight routes")
    const contract = [
      ['export const name = "maxrouter-browser-llm"', "plugin name"],
      ['export const inject = ["llm"]', "llm injection"],
      ["ctx.llm.registerAdapter(config.providers, adapter)", "registerAdapter call"],
      ["maxRetries: 0", "zero-retry policy"],
      ["MAXROUTER_NEVER_RETRY", "never-retry sentinel"],
      ['code: "UNSUPPORTED_OPTION"', "unsupported-option rejection"],
    ]
    const missingContract = contract.filter(([needle]) => !indexText.includes(needle)).map(([, label]) => label)
    if (!missingContract.length)
      pass("DSH_ADAPTER_SOURCE_CONTRACT", "index.ts declares the llm plugin, registers the adapter, zero retries with the never-retry sentinel, and UNSUPPORTED_OPTION rejection")
    else
      fail("DSH_ADAPTER_SOURCE_CONTRACT", `index.ts is missing: ${missingContract.join(", ")}`)
  }

  let bridge = null
  try {
    bridge = await import(pathToFileURL(join(ROOT, "integrations/deepseek-harness/bridge.ts")).href)
  } catch (error) {
    skip("DSH_BRIDGE_DYNAMIC_SKIPPED", `bridge.ts could not be imported by this Node (${error?.code || "import failed"}; type stripping needs a newer Node) — static route checks above still ran, dynamic gate proof skipped`)
  }
  if (bridge) {
    const problems = []
    for (const [route, site] of Object.entries(ROUTES))
      if (bridge.siteForProvider(route) !== site) problems.push(`${route} maps to the wrong site`)
    const throwsCode = (fn, code) => { try { fn(); return false } catch (e) { return e.message === code } }
    if (!throwsCode(() => bridge.siteForProvider("deepseek"), "BROWSER_PROVIDER_UNSUPPORTED")) problems.push("unknown route not refused with BROWSER_PROVIDER_UNSUPPORTED")
    if (!throwsCode(() => bridge.validateProviderRoutes([]), "BROWSER_PROVIDER_CONFIG_INVALID")) problems.push("empty route list not refused")
    if (!throwsCode(() => bridge.validateProviderRoutes(["maxrouter-gemma", "multiverse-gemma"]), "BROWSER_PROVIDER_CONFIG_INVALID")) problems.push("alias-mixed duplicate site not refused")
    try { bridge.validateProviderRoutes(Object.keys(ROUTES)) } catch { problems.push("the eight routes do not validate together") }
    const accountRoute = "maxrouter-arena--123e4567-e89b-42d3-a456-426614174000"
    if (bridge.siteForProvider(accountRoute) !== "arena"
      || bridge.accountForProvider?.(accountRoute) !== "123e4567-e89b-42d3-a456-426614174000")
      problems.push("per-account route does not parse to its site+account")
    try {
      bridge.validateProviderRoutes([...Object.keys(ROUTES), accountRoute])
    } catch { problems.push("per-account route does not validate beside the eight defaults") }
    const gateId = `ui2-${"a".repeat(32)}`
    const denied = bridge.toolUseDecision?.([{ id: gateId, name: "Fixture" }], gateId)
    if (!denied || denied.allowed || denied.code !== "BROWSER_TOOL_OPT_IN_REQUIRED")
      problems.push("untested identity is not denied tool schemas")
    const now = Date.now()
    const allowed = bridge.toolUseDecision?.([{
      id: gateId, name: "Fixture",
      toolOptIn: { modelId: gateId, acknowledged: "enable tools (untested)",
        issuedAt: now - 1000, expiresAt: now + 3600000 }
    }], gateId, now)
    if (!allowed?.allowed || allowed.basis !== "owner-opt-in")
      problems.push("live exact-identity owner opt-in does not admit tool schemas")
    if (bridge.modelGateError(undefined) !== "BROWSER_MAPPING_REQUIRED") problems.push("missing status does not gate as BROWSER_MAPPING_REQUIRED")
    if (bridge.modelGateError({ mappingReady: false, connectionConfigured: true }) !== "BROWSER_MAPPING_REQUIRED") problems.push("unmapped site does not gate as BROWSER_MAPPING_REQUIRED")
    if (bridge.modelGateError({ mappingReady: true, connectionConfigured: false }) !== "BROWSER_LOGIN_REQUIRED") problems.push("mapped-but-unconnected site does not gate as BROWSER_LOGIN_REQUIRED")
    if (bridge.modelGateError({ mappingReady: true, connectionConfigured: true }) !== null) problems.push("mapped+connected site is still gated")
    // Arena candidate structural driver: unmapped but discovery may be
    // attempted on the signed-in page (runtime fails closed, zero
    // dispatch); unconnected still gates as login-required.
    if (bridge.modelGateError({ mappingReady: false, connectionConfigured: false, candidateDriver: "arena" }) !== "BROWSER_LOGIN_REQUIRED") problems.push("candidate-driver site unconnected does not gate as BROWSER_LOGIN_REQUIRED")
    if (bridge.modelGateError({ mappingReady: false, connectionConfigured: true, candidateDriver: "arena" }) !== null) problems.push("candidate-driver site connected is still gated")
    const unsupported = bridge.unsupportedControls({ temperature: 0.5, maxTokens: 10, stop: ["x"], reasoningEffort: "low" })
    if (unsupported.join(",") !== "temperature,maxTokens,stop,reasoningEffort") problems.push("unsupported DSH controls are not all reported")
    const descriptor = bridge.failureDescriptor(new Error("BROWSER_CAPTCHA_REQUIRED"))
    if (descriptor.code !== "MAXROUTER_BROWSER_CAPTCHA_REQUIRED") problems.push("CAPTCHA failure is not surfaced as MAXROUTER_BROWSER_CAPTCHA_REQUIRED")
    if (!problems.length)
      pass("DSH_BRIDGE_DYNAMIC_OK", "bridge.ts imported with no DSH packages (type-only imports): routes (incl. per-account), duplicate/alias refusal, mapping/login and tool-schema gate codes, unsupported controls and MAXROUTER_ failure codes all behave")
    else
      fail("DSH_BRIDGE_DYNAMIC_FAILED", problems.join("; "))
  }

  // 5. Gate behaviour against real per-site mapping state, offline.
  try {
    const { BrowserHarness } = await import(pathToFileURL(join(ROOT, "src/browser/harness.mjs")).href)
    const noBrowser = () => { throw new Error("BROWSER_LAUNCHED_DURING_ACCEPTANCE") }
    const unconnected = new BrowserHarness({ connections: {}, runtimeFactory: noBrowser })
    const sites = unconnected.listSites()
    const expectedSites = Object.values(ROUTES)
    if (sites.length !== 8 || sites.some((s) => !expectedSites.includes(s.id)))
      fail("DSH_GATE_SITES_DRIFT", `harness lists ${sites.length} site(s), not the eight allowlisted`)
    else if (bridge) {
      const synthetic = Object.fromEntries(expectedSites.map((site) => [site, "11111111-1111-4111-8111-111111111111"]))
      const connected = new BrowserHarness({ connections: synthetic, runtimeFactory: noBrowser })
      const problems = []
      const mapped = []
      for (const site of sites) {
        const gateOff = bridge.modelGateError(site)
        const gateOn = bridge.modelGateError(connected.listSites().find((s) => s.id === site.id))
        if (site.configError) problems.push(`${site.id} reports configError ${site.configError}`)
        if (!site.mappingReady && site.candidateDriver) {
          // Candidate structural driver (Arena): listing may attempt
          // signed-in discovery; the runtime validates locators and
          // fails closed with zero dispatch. Unconnected gates first.
          if (gateOff !== "BROWSER_LOGIN_REQUIRED" || gateOn !== null)
            problems.push(`${site.id} is a candidate-driver site but does not gate as login-required unconnected / open connected`)
        } else if (!site.mappingReady && (gateOff !== "BROWSER_MAPPING_REQUIRED" || gateOn !== "BROWSER_MAPPING_REQUIRED"))
          problems.push(`${site.id} is unmapped but does not gate as BROWSER_MAPPING_REQUIRED`)
        if (site.mappingReady) {
          mapped.push(site.id)
          if (gateOff !== "BROWSER_LOGIN_REQUIRED") problems.push(`${site.id} is mapped+unconnected but does not gate as BROWSER_LOGIN_REQUIRED`)
          if (gateOn !== null) problems.push(`${site.id} is mapped+connected (synthetic) but is still gated`)
        }
      }
      if (!problems.length)
        pass("DSH_GATE_BEHAVIOUR_OK", `offline gate per site agrees with harness mapping state; mapped site(s) at this revision: ${mapped.join(", ") || "none"}; every other route lists no models and refuses with BROWSER_MAPPING_REQUIRED, candidate-driver routes gate on sign-in then fail closed in discovery (synthetic connection only, no browser launched)`)
      else
        fail("DSH_GATE_BEHAVIOUR_FAILED", problems.join("; "))
    } else {
      const mapped = sites.filter((s) => s.mappingReady).map((s) => s.id)
      pass("DSH_GATE_STATE_READ", `harness mapping state read offline; mapped site(s): ${mapped.join(", ") || "none"} (dynamic gate proof skipped above)`)
    }
  } catch (error) {
    if (error?.message === "BROWSER_LAUNCHED_DURING_ACCEPTANCE")
      fail("DSH_GATE_LAUNCHED_BROWSER", "listing sites tried to create a browser runtime; the gate must stay offline")
    else
      skip("DSH_GATE_SKIPPED", `BrowserHarness could not be imported here (${error?.code || "import failed"}); per-site gate proof skipped`)
  }

  // 6. Adapter load needs DSH packages from the DSH installation.
  const unresolvable = DSH_PACKAGES.filter((name) => {
    try { import.meta.resolve(name); return false } catch { return true }
  })
  if (!unresolvable.length)
    pass("DSH_PACKAGES_RESOLVABLE", "all DSH runtime packages resolve from this script's location (still not proof the DSH profile loads the adapter)")
  else
    skip("DSH_ADAPTER_LOAD_SKIPPED", `${unresolvable.join(", ")} not resolvable from this repository, as expected: index.ts loads them from the DSH installation/profile, so adapter loading is only proven by starting DSH with the overlay`)

  // 7. Config directory presence (existence only; contents never read).
  const configDir = process.env.MAXROUTER_CONFIG_DIR
  if (!configDir)
    warn("DSH_CONFIG_DIR_UNSET", "MAXROUTER_CONFIG_DIR is not set in this process; the connect command and the DSH process must share the same private config directory")
  else if (!existsSync(join(configDir, "connections.json")))
    warn("DSH_CONNECTIONS_NOT_FOUND", "MAXROUTER_CONFIG_DIR is set but contains no connections.json; connect a site first, with this same directory (path and contents not shown)")
  else
    pass("DSH_CONNECTIONS_PRESENT", "connections.json exists in MAXROUTER_CONFIG_DIR (existence only; profile references were not read)")

  // 8. --dump-config evidence, supplied by the operator.
  if (!opts.dumpConfigFile) {
    skip("DSH_DUMP_CONFIG_NOT_PROVIDED", "composition loading not checked: run DSH with the overlay and --dump-config (see guidance), save the output, then re-run with --dump-config-file <file>")
  } else {
    const dumpPath = resolve(opts.dumpConfigFile)
    let dumpText = null
    try { if (statSync(dumpPath).size <= 4_194_304) dumpText = readFileSync(dumpPath, "utf8") } catch { /* reported below */ }
    if (dumpText === null) fail("DSH_DUMP_CONFIG_UNREADABLE", "--dump-config-file is missing or larger than 4 MiB")
    else {
      let dump = null
      try { dump = dumpText.trimStart().startsWith("{") || dumpText.trimStart().startsWith("[") ? JSON.parse(dumpText) : parseYaml(dumpText) }
      catch (error) { fail(error.code || "DSH_DUMP_CONFIG_UNPARSEABLE", `dump-config output did not parse: ${error.message}`) }
      if (dump !== null) {
        const rows = []
        const collect = (node) => {
          if (Array.isArray(node)) node.forEach(collect)
          else if (node && typeof node === "object") {
            if (typeof node.id === "string") rows.push(node)
            Object.values(node).forEach(collect)
          }
        }
        collect(dump)
        const providerRows = rows.filter((r) => r.id === "maxrouter-browser-provider")
        if (providerRows.length !== 1)
          fail("DSH_DUMP_CONFIG_PROVIDER_COUNT", `dump-config shows ${providerRows.length} maxrouter-browser-provider row(s); exactly one insert must appear, with no patch warnings`)
        else {
          pass("DSH_DUMP_CONFIG_PROVIDER_OK", "dump-config shows exactly one maxrouter-browser-provider row")
          checkProviders(providerRows[0].config?.providers, "dump-config")
          checkPathField("dump-config: adapter plugin path", providerRows[0].name, true, "integrations/deepseek-harness/index.ts")
        }
        const present = new Set(rows.map((r) => r.id))
        const missingCanonical = CANONICAL_CODING_ROWS.filter((id) => !present.has(id))
        if (missingCanonical.length)
          fail("DSH_DUMP_CONFIG_CANONICAL_ROW_MISSING", `dump-config is missing canonical row(s): ${missingCanonical.join(", ")}; an override naming a non-existent row only warns in DSH, so this is the check that catches it`)
        else
          pass("DSH_DUMP_CONFIG_CANONICAL_OK", "dump-config contains every canonical coding row the overlay overrides")
        const seen = new Set(), duplicates = new Set()
        for (const row of rows) (seen.has(row.id) ? duplicates : seen).add(row.id)
        if (duplicates.size)
          warn("DSH_DUMP_CONFIG_DUPLICATE_IDS", `dump-config repeats row id(s) ${[...duplicates].join(", ")}; scopes cannot be told apart from the dump alone, so confirm in DSH that these are not duplicate registrations`)
      }
    }
  }
}

const GUIDANCE = [
  "Installed-DSH steps this script cannot perform for you (docs/INSTALL-DEEPSEEK-HARNESS.md, acceptance checklist):",
  "  1. On the DSH machine, replace every placeholder path in your overlay copy, set MAXROUTER_CONFIG_DIR, connect Duck.ai/Gemma, then re-run: node scripts/dsh-acceptance.mjs --dsh <path-to-dsh> --overlay <your cordis.patch.yml> --strict",
  "  2. Start DSH with that profile patch (or the equivalent --patch overlay) plus --dump-config; confirm the exact flag placement with `dsh --help` for your build. There must be no patch warnings (a warning means an override named a row id your profile does not have) and no duplicate-registration errors.",
  "  3. Save that dump and re-run with --dump-config-file <file>: exactly one maxrouter-browser-provider insert, the eight routes, and every canonical coding row must be present.",
  "  4. In DSH, confirm the picker lists all eight maxrouter-* routes and only connected, mapped sites list exact UI model ids; then run the checklist's tool-call, edit/command, continuation, background-job, child-model and failure-honesty steps in a disposable workspace. Stop at the first failure and keep its diagnostic code; never retry an uncertain website turn.",
]

let opts
try { opts = parseArgs(process.argv.slice(2)) }
catch (error) {
  console.error(`DSH_ACCEPTANCE_ARGUMENT_INVALID: ${error.message}\n${HELP}`)
  process.exit(2)
}
if (opts.help) { console.log(HELP); process.exit(0) }

await main(opts)
const counts = { PASS: 0, FAIL: 0, WARN: 0, SKIP: 0 }
for (const result of results) counts[result.status]++
const verdict = counts.FAIL > 0 ? "FAILED"
  : counts.SKIP > 0 ? (opts.strict ? "FAILED (SKIPs under --strict)" : "OFFLINE PROOF ONLY — installed-DSH acceptance not proven")
  : "ALL CHECKS PASSED"
if (opts.json) {
  console.log(JSON.stringify({ verdict, strict: opts.strict, counts, results, guidance: GUIDANCE }, null, 2))
} else {
  for (const { status, code, detail } of results) console.log(`[${status}] ${code}: ${detail}`)
  console.log(`\n${counts.PASS} passed, ${counts.FAIL} failed, ${counts.WARN} warnings, ${counts.SKIP} skipped. Verdict: ${verdict}.`)
  console.log(`\n${GUIDANCE.join("\n")}`)
}
process.exitCode = counts.FAIL > 0 || (opts.strict && counts.SKIP > 0) ? 1 : 0
