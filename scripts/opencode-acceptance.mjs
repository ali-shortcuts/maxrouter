// Installed-OpenCode host-contract acceptance for MaxRouter (Mode A).
//
// What this proves, against a real installed OpenCode 2.x binary:
//   version -> plugin load (./server entrypoint) -> all eight site
//   providers connect; only the four driver sites (Duck.ai, Gemma,
//   Arena candidate, DeepSeek Chat as deepseek-chat) list scoped
//   ui2- models, while the four mapping-required sites
//   list zero models and dispatch zero turns (fail-closed, never a
//   fake catalogue) -> clean exact site-label names with structured
//   capability state -> full host agent loops on the Duck.ai and Gemma
//   identities in varied order (read/search/edit/shell; OpenCode
//   executes every tool in a temporary workspace, correlated results
//   return, the file actually changes and the shell verification
//   prints its marker) -> a malformed-marker refusal
//   surfaces its precise code instead of executing anything.
//
// What it never proves: a live website. No live login, no browser, no
// website turn. The site runtime is replaced by a scripted double, and
// that double exists ONLY inside a throwaway copy of this package under
// a temporary directory: the shipped tree is never modified and gains
// no transport escape hatch, environment switch or fixture hook. The
// copy, the temporary HOME and the temporary workspace are deleted on
// exit unless --keep is passed for debugging.
//
// Usage:
//   node scripts/opencode-acceptance.mjs [--opencode <path>]
//        [--load-only] [--keep] [--timeout-ms <n>] [--json]
//
//   --opencode   Path to the installed opencode binary
//                (default: "opencode" from PATH).
//   --load-only  Load the unmodified shipped copy only: version, plugin
//                activation and the eight providers listed, but no
//                connect attempt (connecting for real would open a
//                browser), so model/tool checks report SKIP, not PASS.
//
// The host is driven as one long-lived `opencode serve` process on
// loopback (temporary HOME/workspace) plus CLI commands against it:
// per-command --standalone processes race plugin activation, so a
// one-shot `auth login` can report "Integration not found" before the
// plugin's setup has registered anything. The server password the host
// prints is used only in-process and never printed by this script.
//   --keep       Keep the temporary directory (path is printed).
//   --timeout-ms Per-command timeout (default 90000).
//   --json       Print one JSON report instead of human lines.
//
// Exit codes: 0 = every non-skipped check passed, 1 = a check failed,
// 2 = not run (OpenCode not found). Every check prints a precise code.
import { spawn } from "node:child_process"
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile, access } from "node:fs/promises"
import { constants } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { shimSpawn } from "./windows-shim.mjs"

const SITE_IDS = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
// Host provider IDs differ from site IDs only for DeepSeek Chat
// (deepseek-chat, avoiding Magpie/OpenCode's built-in DeepSeek API
// catalogue). Duck.ai/Gemma/DeepSeek have reviewed drivers and Arena
// lists through its candidate structural driver; the other four must
// stay mapping-required with zero listed models and zero dispatch.
const PROVIDER_ID = { deepseek: "deepseek-chat" }
const providerIdOf = (siteId) => PROVIDER_ID[siteId] ?? siteId
const PROVIDER_IDS = SITE_IDS.map(providerIdOf)
const MAPPED_SITE_IDS = ["duckai", "gemma", "arena", "deepseek"]
const UNMAPPED_SITE_IDS = SITE_IDS.filter((id) => !MAPPED_SITE_IDS.includes(id))
const DOUBLE_MARKER = "MAXROUTER_ACCEPTANCE_DOUBLE_TEMP_COPY_ONLY"
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const args = process.argv.slice(2)
const opt = { opencode: "opencode", loadOnly: false, keep: false, json: false, timeoutMs: 90_000 }
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === "--opencode") opt.opencode = args[++i] ?? ""
  else if (a === "--load-only") opt.loadOnly = true
  else if (a === "--keep") opt.keep = true
  else if (a === "--json") opt.json = true
  else if (a === "--timeout-ms") opt.timeoutMs = Number(args[++i])
  else if (a === "--help" || a === "-h") {
    console.log("Usage: node scripts/opencode-acceptance.mjs [--opencode <path>] [--load-only] [--keep] [--timeout-ms <n>] [--json]")
    process.exit(0)
  } else {
    console.error(`OPENCODE_ACCEPTANCE_ARGUMENT_INVALID: unknown argument ${a}`)
    process.exit(1)
  }
}
// The upper bound matters: setTimeout overflows above 2^31-1 ms and
// fires after ~1ms, so an unbounded --timeout-ms would kill every
// command instantly instead of bounding it. One hour is far beyond
// any per-command acceptance step.
if (!opt.opencode || !Number.isInteger(opt.timeoutMs)
    || opt.timeoutMs < 5_000 || opt.timeoutMs > 3_600_000) {
  console.error("OPENCODE_ACCEPTANCE_ARGUMENT_INVALID: --opencode needs a path and --timeout-ms must be an integer between 5000 and 3600000")
  process.exit(1)
}

const checks = []
function record(id, status, code, detail = "") {
  checks.push({ id, status, code, detail })
  if (!opt.json) console.log(`${status.padEnd(4)} ${id} ${code}${detail ? ` — ${detail}` : ""}`)
}
const pass = (id, code, detail) => record(id, "PASS", code, detail)
const fail = (id, code, detail) => record(id, "FAIL", code, detail)
const skip = (id, code, detail) => record(id, "SKIP", code, detail)

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\][^\x07]*\x07/g, "")

// Run one host command with a hard timeout; never inherit stdin, so an
// unexpected interactive prompt fails by timeout instead of hanging.
function run(command, argv, { cwd, env, timeoutMs = opt.timeoutMs } = {}) {
  return new Promise((resolveRun) => {
    // A Windows .cmd shim is spawned through cmd.exe with every
    // token pre-quoted (Node's shell:true concatenation does not
    // quote, so paths/arguments with spaces or & would split or be
    // interpreted by cmd.exe); unquotable tokens refuse precisely.
    let target
    try { target = shimSpawn(command, argv) }
    catch (error) {
      resolveRun({ code: null, timedOut: false, spawnError: error, out: "", err: "" })
      return
    }
    const child = spawn(target.command, target.args, {
      cwd, env, shell: target.shell,
      windowsVerbatimArguments: target.windowsVerbatimArguments,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32"
    })
    let out = "", err = "", timedOut = false, spawnError = null
    const cap = (buf) => (buf.length > 1_000_000 ? buf.slice(-1_000_000) : buf)
    child.stdout.on("data", (d) => { out = cap(out + d) })
    child.stderr.on("data", (d) => { err = cap(err + d) })
    child.on("error", (e) => { spawnError = e })
    const killTree = (signal) => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal)
        else child.kill(signal)
      } catch { try { child.kill(signal) } catch { /* already gone */ } }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree("SIGTERM")
      setTimeout(() => killTree("SIGKILL"), 3_000).unref()
    }, timeoutMs)
    child.on("close", (code) => {
      clearTimeout(timer)
      resolveRun({ code, timedOut, spawnError, out: stripAnsi(out), err: stripAnsi(err) })
    })
  })
}

// The scripted site-model double. This source is written only into the
// temporary package copy (see the guard in main); it is not importable
// from, or referenced by, any shipped file.
function doubleSource(workDir, logPath) {
  return `// ${DOUBLE_MARKER}: scripted site runtime for host-contract
// acceptance. Lives only in a temporary copy; never shipped.
import { appendFileSync } from "node:fs"
import { BrowserRuntime } from "./src/browser/runtime.mjs"
import { newProfileId } from "./src/browser/profiles.mjs"
import { createModelIdentity } from "./src/browser/model-identity.mjs"
const WORK = ${JSON.stringify(workDir)}
const log = (...a) => { try { appendFileSync(${JSON.stringify(logPath)}, a.join(" ") + "\\n") } catch {} }
BrowserRuntime.prototype.authorize = async function (mode) {
  log("authorize", this.site.id, mode)
  const profile = newProfileId()
  return { url: "", instructions: "acceptance double", method: "auto",
    callback: async () => ({ type: "success", access: profile,
      refresh: "browser:" + this.site.id, expires: 0 }) }
}
BrowserRuntime.prototype.models = async function () {
  log("models", this.site.id)
  const rows = ["a", "b"].map((suffix) => {
    // Site-valid scoped identities: DeepSeek toggle combinations and
    // Arena named Chat+Text only; generic values elsewhere.
    const value = this.site.id === "deepseek"
      ? (suffix === "a" ? "deepseek-chat:search-on+deepthink-off" : "deepseek-chat:search-on+deepthink-on")
      : "acceptance-fixture-" + this.site.id + "-" + suffix
    const identity = createModelIdentity(this.site.id === "deepseek"
      ? { site: "deepseek", mode: "chat", value, name: "Acceptance Fixture Model", kind: "router" }
      : this.site.id === "arena"
        ? { site: "arena", mode: "Chat", modality: "Text", value, name: "Acceptance Fixture Model", kind: "named" }
        : { site: this.site.id, value, name: "Acceptance Fixture Model" })
    const proven = suffix === "a"
      && (this.site.id === "duckai" || this.site.id === "gemma")
    const flags = proven ? {
      level: 4, listed: true, selectable: true, answers: true,
      continues: true, toolMarker: true, codingLoop: false,
      toolCallClaim: true, codingAgentClaim: false,
      repairAssisted: false, expiresAt: Date.now() + 3_600_000 } : undefined
    return [identity.id, { id: identity.id, name: "Acceptance Fixture Model", value,
      ...(flags ? { tested: flags, modelTestFlags: flags } : {}),
      identity: { site: identity.site, mode: identity.mode, modality: identity.modality,
        provider: identity.provider, value: identity.value } }]
  })
  return new Map(rows)
}
const call = (id, name, args) => ({ id, type: "function",
  function: { name, arguments: JSON.stringify(args) } })
BrowserRuntime.prototype.chatTurn = async function (profile, request, signal, scope) {
  const msgs = request.messages ?? []
  const userText = msgs.filter((m) => m.role === "user")
    .map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\\n")
  const toolMsgs = msgs.filter((m) => m.role === "tool")
  const scenario = userText.includes("ACCEPTANCE:malformed") ? "malformed"
    : userText.includes("ACCEPTANCE:agent-loop") ? "agent-loop" : "other"
  const offered = (request.tools ?? []).map((tool) => ({
    name: tool?.function?.name,
    props: Object.keys(tool?.function?.parameters?.properties ?? {})
  })).filter((tool) => typeof tool.name === "string")
  // Counts/names only: system/tool content never enters the log.
  log("chatTurn", this.site.id, scenario, "toolMsgs=" + toolMsgs.length,
    "tools=" + offered.length,
    "toolNames=" + offered.map((tool) => tool.name).join(","),
    "system=" + msgs.filter((m) => m.role === "system" || m.role === "developer").length)
  const done = (text, toolCall = null) =>
    ({ text, toolCall, conversationId: scope?.key ?? "acceptance-conv", cached: false })
  if (scenario === "malformed") throw new Error("BROWSER_TOOL_CALL_INVALID")
  if (scenario === "agent-loop") {
    // Varied order per identity: Duck read->search->edit->shell,
    // Arena search->read->shell->edit->shell. The double adapts to
    // the host's actual tool names/schema properties (grep vs glob,
    // bash vs shell) and fails precisely when a kind is not offered,
    // instead of assuming one host version's vocabulary.
    const file = WORK + "/hello-" + this.site.id + ".txt"
    const find = (...names) => offered.find((tool) => names.includes(tool.name))
    const pick = (tool, candidates, value, args) => {
      const key = candidates.find((candidate) => tool.props.includes(candidate))
        ?? candidates[0]
      args[key] = value
      return args
    }
    const builders = {
      read: () => {
        const tool = find("read")
        return tool && call("call_accept_read", tool.name,
          pick(tool, ["path", "filePath", "file"], file, {}))
      },
      grep: () => {
        const tool = find("grep", "search", "glob")
        if (!tool) return null
        const args = tool.name === "glob"
          ? pick(tool, ["pattern"], "**/hello-" + this.site.id + ".txt", {})
          : pick(tool, ["pattern", "query"], "acceptance-marker", {})
        if (tool.props.includes("path")) args.path = WORK
        return call("call_accept_search", tool.name, args)
      },
      edit: () => {
        const tool = find("edit")
        if (!tool) return null
        const args = pick(tool, ["path", "filePath", "file"], file, {})
        pick(tool, ["oldString", "old_string", "old"], "acceptance-marker", args)
        pick(tool, ["newString", "new_string", "new"], "acceptance-edited", args)
        return call("call_accept_edit", tool.name, args)
      },
      bash: () => {
        const tool = find("bash", "shell", "pwsh")
        if (!tool) return null
        const command = "node -e \\"const t=require('fs').readFileSync('"
          + file + "','utf8');console.log(t.includes('acceptance-edited')"
          + "?'ACCEPTANCE_SHELL_OK':'ACCEPTANCE_SHELL_NOT_EDITED')\\""
        const args = pick(tool, ["command"], command, {})
        if (tool.props.includes("description"))
          args.description = "Verify the acceptance file edit"
        return call("call_accept_shell_" + toolMsgs.length, tool.name, args)
      }
    }
    const plan = this.site.id === "gemma"
      ? ["grep", "read", "bash", "edit", "bash"]
      : ["read", "grep", "edit", "bash"]
    const step = plan[toolMsgs.length]
    if (!step)
      return done("ACCEPTANCE_DONE tool result seen: " +
        JSON.stringify(toolMsgs.at(-1).content).slice(0, 200))
    const toolCall = builders[step]()
    if (!toolCall)
      return done("ACCEPTANCE_MISSING_TOOL:" + step + ":" +
        offered.map((tool) => tool.name).join(","))
    return done("", toolCall)
  }
  return done("acceptance double: no scenario matched")
}
log("double-installed")
`
}

let scratch = null
let server = null
async function main() {
  // --- version -------------------------------------------------------
  const versionRun = await run(opt.opencode, ["--version"], { timeoutMs: 30_000 })
  if (versionRun.spawnError?.code === "ENOENT") {
    skip("version", "OPENCODE_NOT_FOUND",
      `no executable "${opt.opencode}"; install OpenCode 2.x or pass --opencode <path>`)
    return 2
  }
  const version = /(\d+)\.(\d+)\.(\d+)/.exec(versionRun.out + versionRun.err)
  if (versionRun.code !== 0 || !version) {
    fail("version", "OPENCODE_VERSION_UNREADABLE",
      `exit=${versionRun.code} timedOut=${versionRun.timedOut}`)
    return 1
  }
  const versionText = version[0]
  if (Number(version[1]) !== 2) {
    fail("version", "OPENCODE_VERSION_UNSUPPORTED",
      `OpenCode ${versionText}; this acceptance covers the 2.x plugin contract (verified on 2.6.4)`)
    return 1
  }
  pass("version", "OPENCODE_VERSION_OK", `OpenCode ${versionText}`)

  // --- temporary home / workspace / package copy ---------------------
  scratch = await mkdtemp(join(tmpdir(), "maxrouter-opencode-acceptance-"))
  const home = join(scratch, "home"), work = join(scratch, "work")
  const pkg = join(scratch, "pkg"), logPath = join(scratch, "double.log")
  await mkdir(home, { recursive: true })
  await mkdir(work, { recursive: true })
  await mkdir(pkg, { recursive: true })
  // T12: a failed copy must fail the acceptance, never print PASS
  // over a partial package copy. dist/ absent means the build was
  // not run; say so exactly instead of swallowing the error.
  for (const entry of ["package.json", "opencode.mjs", "opencode2.mjs", "index.mjs", "src", "dist", "bin"]) {
    try {
      await cp(join(repoRoot, entry), join(pkg, entry), { recursive: true })
    } catch (error) {
      fail("package-copy", "ACCEPTANCE_PACKAGE_COPY_FAILED",
        `could not copy ${entry} into the temp package (${error?.code ?? "copy error"}); run npm run build first if dist/ is missing`)
      return 1
    }
  }
  // Dependencies are shared read-only from the checkout when present;
  // the copy itself is the only thing the host loads as the plugin.
  const repoModules = join(repoRoot, "node_modules")
  const hasModules = await access(repoModules, constants.R_OK).then(() => true, () => false)
  if (hasModules) {
    try {
      await symlink(repoModules, join(pkg, "node_modules"),
        process.platform === "win32" ? "junction" : "dir")
    } catch (error) {
      fail("package-copy", "ACCEPTANCE_PACKAGE_COPY_FAILED",
        `could not link node_modules into the temp package (${error?.code ?? "link error"})`)
      return 1
    }
  }

  // Escape-hatch guard: the double may exist only inside the temp copy,
  // and the shipped entrypoints must not reference it.
  const shipped = await Promise.all(["opencode.mjs", "opencode2.mjs", "index.mjs"]
    .map((f) => readFile(join(repoRoot, f), "utf8")))
  if (shipped.some((s) => s.includes(DOUBLE_MARKER)) || !pkg.startsWith(scratch + sep)) {
    fail("package-copy", "ACCEPTANCE_DOUBLE_ESCAPE_GUARD",
      "double marker found in shipped sources or copy escaped the temp directory")
    return 1
  }
  if (!opt.loadOnly) {
    await writeFile(join(pkg, "acceptance-double.mjs"), doubleSource(work, logPath))
    const entry = await readFile(join(pkg, "opencode2.mjs"), "utf8")
    await writeFile(join(pkg, "opencode2.mjs"),
      `import "./acceptance-double.mjs" // ${DOUBLE_MARKER}\n${entry}`)
  }
  pass("package-copy", "PACKAGE_COPY_OK",
    opt.loadOnly ? "unmodified shipped copy in temp dir"
      : "temp copy only; shipped tree untouched, no fixture hook added")
  if (!hasModules)
    record("package-copy", "SKIP", "DEPENDENCIES_NOT_INSTALLED",
      "node_modules absent in checkout; run npm ci first if plugin load fails")

  await writeFile(join(work, "opencode.json"), JSON.stringify({
    $schema: "https://opencode.ai/config.json", plugins: [pkg]
  }, null, 2))
  await writeFile(join(work, "hello-duckai.txt"), "hello acceptance-marker world\n")
  await writeFile(join(work, "hello-gemma.txt"), "hello acceptance-marker world\n")

  // Sanitized environment: no inherited credentials, provider keys or
  // NODE_OPTIONS; every state directory is temporary. Only the user's
  // proxy settings pass through, because the host fetches its model
  // catalogue at startup and activation can stall without them; they
  // are handed to the local host process only and never printed.
  const env = {}
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT",
    "TMP", "TEMP", "TMPDIR", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
    "http_proxy", "https_proxy", "all_proxy", "no_proxy"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  Object.assign(env, {
    HOME: home, USERPROFILE: home,
    APPDATA: join(home, "appdata"), LOCALAPPDATA: join(home, "localappdata"),
    XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
    MAXROUTER_CONFIG_DIR: join(scratch, "maxrouter-config"),
    MAXROUTER_BROWSER_DIR: join(scratch, "maxrouter-browser"),
    NO_COLOR: "1", TERM: "dumb"
  })
  // --- host server -----------------------------------------------------
  // One long-lived serve process: plugin activation is asynchronous and
  // one-shot --standalone commands race it (observed on 2.6.4:
  // "Integration not found" before setup registered anything).
  const doubleLog = () => readFile(logPath, "utf8").catch(() => "")
  let serverTarget
  try {
    serverTarget = shimSpawn(opt.opencode,
      ["serve", "--hostname", "127.0.0.1", "--port", "0"])
  } catch (error) {
    fail("plugin-load", "WINDOWS_CMD_SHIM_UNSAFE_ARGUMENT", error.message)
    return 1
  }
  server = spawn(serverTarget.command, serverTarget.args, {
    cwd: work, env, stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    shell: serverTarget.shell,
    windowsVerbatimArguments: serverTarget.windowsVerbatimArguments
  })
  let serverOut = ""
  server.stdout.on("data", (d) => { serverOut = (serverOut + d).slice(-65_536) })
  server.stderr.on("data", (d) => { serverOut = (serverOut + d).slice(-65_536) })
  let serverUrl = null, serverPassword = null
  const deadline = Date.now() + opt.timeoutMs
  while (Date.now() < deadline && (!serverUrl || !serverPassword)) {
    serverUrl ??= /server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(serverOut)?.[1] ?? null
    serverPassword ??= /server password (\S+)/.exec(serverOut)?.[1] ?? null
    if (server.exitCode !== null) break
    await new Promise((r) => setTimeout(r, 250))
  }
  if (!serverUrl || !serverPassword) {
    fail("plugin-load", "OPENCODE_SERVER_START_FAILED",
      `serve exit=${server.exitCode}; no loopback listening line within ${opt.timeoutMs}ms`)
    return 1
  }
  const api = async (path) => {
    const res = await fetch(`${serverUrl}${path}?directory=${encodeURIComponent(work)}`, {
      headers: { authorization: `Basic ${Buffer.from(`opencode:${serverPassword}`).toString("base64")}` },
      signal: AbortSignal.timeout(15_000)
    }).catch(() => null)
    if (!res?.ok) return null
    const body = await res.json().catch(() => null)
    return Array.isArray(body?.data) ? body.data : null
  }
  const oc = (argv, timeoutMs) => run(opt.opencode, ["--server", serverUrl, ...argv],
    { cwd: work, env: { ...env, OPENCODE_PASSWORD: serverPassword }, timeoutMs })

  // --- plugin load + providers listed ----------------------------------
  // Poll until setup has registered all eight providers; this is the
  // activation barrier one-shot commands do not provide.
  let providers = null
  while (Date.now() < deadline) {
    providers = await api("/api/provider")
    if (providers && PROVIDER_IDS.every((id) => providers.some((p) => p?.id === id))) break
    providers = null
    await new Promise((r) => setTimeout(r, 1_000))
  }
  if (!providers) {
    fail("plugin-load", "PLUGIN_ACTIVATION_TIMEOUT",
      `eight site providers not registered within ${opt.timeoutMs}ms; check the OpenCode log under the temp HOME`)
    return 1
  }
  if (!opt.loadOnly && !(await doubleLog()).includes("double-installed")) {
    fail("plugin-load", "PLUGIN_ENTRYPOINT_NOT_LOADED",
      "providers registered but the temp copy ./server entrypoint never ran")
    return 1
  }
  pass("plugin-load", "PLUGIN_LOAD_OK",
    opt.loadOnly ? "shipped copy activated; ./server entrypoint registered the providers"
      : "./server entrypoint loaded from the temp copy and setup completed")
  pass("providers", "PROVIDERS_LISTED_OK",
    `all eight listed before connect (${SITE_IDS.join(", ")})`)

  if (opt.loadOnly) {
    const models = await api("/api/model")
    const leaked = (models ?? []).filter((m) => PROVIDER_IDS.includes(m?.providerID))
    if (leaked.length) {
      fail("models", "MODELS_LISTED_BEFORE_CONNECT",
        `${leaked.length} site model(s) listed with no connection`)
      return 1
    }
    skip("models", "LOAD_ONLY_NO_CONNECT",
      "connecting for real opens a browser; run without --load-only for the double-backed checks")
    skip("model-capabilities", "LOAD_ONLY_NO_CONNECT", "no catalogue without a connection")
    skip("tool-loop", "LOAD_ONLY_NO_CONNECT", "no live login is performed by this script")
    return checks.some((c) => c.status === "FAIL") ? 1 : 0
  }

  // --- connect all eight (double authorize; no browser, no login) -----
  const connectFailures = []
  for (const site of SITE_IDS) {
    const login = await oc(["auth", "login", providerIdOf(site), "--method", "v1-0"])
    if (login.code !== 0 || login.timedOut) connectFailures.push(site)
  }
  if (connectFailures.length) {
    fail("connect", "PROVIDER_CONNECT_FAILED",
      `auth login failed for: ${connectFailures.join(", ")}`)
    return 1
  }
  pass("connect", "PROVIDERS_CONNECTED_OK",
    "all eight connected through the double authorize flow (no browser, no live login)")

  // Models as the host lists them: scoped ui2- ids and the clean
  // exact site-label name (capability state is structured, never a
  // name suffix). The double's Duck/Gemma row "a" carries strict L4
  // flags (capabilities.tools true, so the agent loop below passes
  // the provider capability gate); every other row is untested with
  // no tool-call claim.
  // Poll briefly: discovery refresh after connect is asynchronous.
  let siteModels = []
  const modelDeadline = Date.now() + opt.timeoutMs
  while (Date.now() < modelDeadline) {
    const models = await api("/api/model")
    siteModels = (models ?? []).filter((m) => PROVIDER_IDS.includes(m?.providerID))
    if (MAPPED_SITE_IDS.every((id) => siteModels.some((m) => m.providerID === providerIdOf(id)))) break
    await new Promise((r) => setTimeout(r, 1_000))
  }
  const missing = MAPPED_SITE_IDS.filter((id) => !siteModels.some((m) => m.providerID === providerIdOf(id)))
  const leakedUnmapped = siteModels.filter((m) => UNMAPPED_SITE_IDS.map(providerIdOf).includes(m.providerID))
  const toolTrueByProvider = Object.fromEntries(MAPPED_SITE_IDS.map((id) =>
    [providerIdOf(id), siteModels.filter((m) =>
      m.providerID === providerIdOf(id) && m.capabilities?.tools === true).length]))
  const malformedModels = siteModels.filter((m) =>
    !/^ui2-[0-9a-f]{32}$/.test(m.id ?? "") || m.name !== "Acceptance Fixture Model"
    || typeof m.capabilities?.tools !== "boolean")
  const toolClaimDrift = ["duckai", "gemma"].some((id) => toolTrueByProvider[id] !== 1)
    || ["arena", "deepseek-chat"].some((id) => toolTrueByProvider[id] !== 0)
  if (missing.length || malformedModels.length || leakedUnmapped.length || toolClaimDrift) {
    fail("models", "MODELS_NOT_LISTED",
      `missing=${missing.join(",") || "none"} malformed=${malformedModels.length} unmappedListed=${leakedUnmapped.length} toolTrue=${JSON.stringify(toolTrueByProvider)}` +
      (malformedModels[0] ? ` sample=${JSON.stringify({ id: malformedModels[0].id, name: malformedModels[0].name, capabilities: malformedModels[0].capabilities }).slice(0, 240)}` : ""))
    return 1
  }
  pass("models", "MODELS_LISTED_OK",
    `${siteModels.length} scoped ui2- models across the four driver providers (duckai, gemma, arena candidate, deepseek-chat), each with the clean exact site-label name; exactly the Duck/Gemma L4 fixture rows claim tools, every other row tool_call false; four mapping-required providers listed zero`)

  // --- structured capabilities, clean names ---------------------------
  // Clean names + the tools boolean were verified above in the host's
  // own model listing; the evidence-dependent states (L4 proven,
  // marker-failed downgrade) are verified through the copied
  // package's projection, the same code the host received models from.
  // Capability state must never ride in the display name.
  try {
    const { modelRecords } = await import(pathToFileURL(join(pkg, "src/browser/provider.mjs")))
    const { modelsFrom } = await import(pathToFileURL(join(pkg, "opencode2.mjs")))
    const { createModelIdentity } = await import(pathToFileURL(join(pkg, "src/browser/model-identity.mjs")))
    const identity = createModelIdentity({ site: "duckai", value: "acceptance-fixture-duckai-a", name: "Acceptance Fixture Model" })
    const records = modelRecords(new Map([[identity.id, {
      id: identity.id, name: "Acceptance Fixture Model", value: identity.value,
      identity: { site: "duckai", mode: null, modality: null, provider: null, value: identity.value }
    }]]), "duckai")
    const [untested] = modelsFrom(records, "duckai")
    // Strict tested-flags shape only (WAVE7-11 M1): legacy
    // {tier,marker} evidence proves nothing at the projection.
    const flagsAt = (level, extra = {}) => ({
      level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
      continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
      toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
      repairAssisted: false, expiresAt: Date.now() + 3_600_000, ...extra })
    const proven = modelsFrom({ [identity.id]: { ...records[identity.id], tool_call: true,
      tested: flagsAt(4), modelTestFlags: flagsAt(4) } }, "duckai")[0]
    const downgraded = modelsFrom({ [identity.id]: { ...records[identity.id], tool_call: true,
      tested: flagsAt(3, { failed: true }), modelTestFlags: flagsAt(3, { failed: true }) } }, "duckai")[0]
    const ok = untested?.name === "Acceptance Fixture Model"
      && untested?.capabilities?.tools === false
      && proven?.capabilities?.tools === true
      && proven?.name === "Acceptance Fixture Model"
      && downgraded?.name === "Acceptance Fixture Model"
      && downgraded?.capabilities?.tools === false
    if (!ok) throw new Error("capability projection mismatch")
    pass("model-capabilities", "MODEL_CAPABILITIES_OK",
      "clean exact site-label names at every tier; tools boolean follows untested / L4-proven / marker-failed evidence only")
  } catch {
    fail("model-capabilities", "MODEL_CAPABILITIES_MISMATCH",
      "copied package projection did not produce clean names with exact structured capabilities")
    return 1
  }

  // --- host agent loops (Duck + Arena identities, varied order) -------
  const duckModel = siteModels.find((m) =>
    m.providerID === "duckai" && m.capabilities?.tools === true)?.id
  let helloAfter = ""
  for (const [site, expectedTurns] of [
    ["duckai", [0, 1, 2, 3, 4]],
    ["gemma", [0, 1, 2, 3, 4, 5]]
  ]) {
    const model = siteModels.find((m) =>
      m.providerID === site && m.capabilities?.tools === true)?.id
    const loop = await oc(["run", "--auto", "--format", "json", "-m", `${site}/${model}`,
      `ACCEPTANCE:agent-loop read, search, edit and shell-verify hello-${site}.txt`])
    const fileAfter = await readFile(join(work, `hello-${site}.txt`), "utf8").catch(() => "")
    if (site === "duckai") helloAfter = fileAfter
    const logAfterLoop = await doubleLog()
    const turnRows = [...logAfterLoop.matchAll(
      new RegExp(`^chatTurn ${site} agent-loop toolMsgs=(\\d+) tools=(\\d+) toolNames=([^ ]*) system=(\\d+)$`, "gm"))]
      .map((m) => ({
        toolMsgs: Number(m[1]), tools: Number(m[2]),
        toolNames: m[3] ? m[3].split(",") : [], system: Number(m[4])
      }))
    const turns = turnRows.map((row) => row.toolMsgs)
    // The host must actually offer read/edit plus a search and a
    // shell tool, and a system message on every loop turn; a loop
    // that "works" because the double answers regardless proves
    // nothing about tool passing.
    const toolsOffered = turnRows.length === expectedTurns.length
      && turnRows.every((row) => row.tools >= 4 && row.system >= 1
        && row.toolNames.includes("read") && row.toolNames.includes("edit")
        && row.toolNames.some((name) => ["grep", "search", "glob"].includes(name))
        && row.toolNames.some((name) => ["bash", "shell", "pwsh"].includes(name)))
    const output = loop.out + loop.err
    if (loop.code !== 0 || loop.timedOut || !fileAfter.includes("acceptance-edited")
        || !output.includes("ACCEPTANCE_DONE")
        || !output.includes("ACCEPTANCE_SHELL_OK")
        || output.includes("ACCEPTANCE_MISSING_TOOL")
        || JSON.stringify(turns) !== JSON.stringify(expectedTurns) || !toolsOffered) {
      fail(`tool-loop-${site}`, "TOOL_LOOP_FAILED",
        `exit=${loop.code} timedOut=${loop.timedOut} fileEdited=${fileAfter.includes("acceptance-edited")} turns=${turns.join(",") || "none"} ` +
        `tools=${turnRows.map((row) => row.tools).join(",") || "none"} toolNames=${turnRows[0]?.toolNames.join(",") || "none"} ` +
        `system=${turnRows.map((row) => row.system).join(",") || "none"} shellOk=${output.includes("ACCEPTANCE_SHELL_OK")}`)
      return 1
    }
    pass(`tool-loop-${site}`, "TOOL_LOOP_OK",
      `OpenCode offered read/search/edit/shell schemas + system message every turn for ${site}, executed the varied agent loop in the temp workspace; correlated results returned; file changed and shell verification printed ACCEPTANCE_SHELL_OK`)
  }

  // --- malformed marker refusal ------------------------------------------
  const malformed = await oc(["run", "--auto", "--format", "json", "-m", `duckai/${duckModel}`,
    "ACCEPTANCE:malformed produce a bad marker"])
  const helloFinal = await readFile(join(work, "hello-duckai.txt"), "utf8").catch(() => "")
  if (!(malformed.out + malformed.err).includes("BROWSER_TOOL_CALL_INVALID")
      || helloFinal !== helloAfter) {
    fail("malformed-refusal", "MALFORMED_REFUSAL_MISSING",
      `exit=${malformed.code} timedOut=${malformed.timedOut}; precise code not surfaced or file changed`)
    return 1
  }
  pass("malformed-refusal", "MALFORMED_REFUSAL_OK",
    "BROWSER_TOOL_CALL_INVALID surfaced; nothing executed")

  // Four mapping-required sites: zero listed models (above), and
  // the double log proves zero model discovery and zero chat
  // dispatch reached their runtimes — the mapping gate refused
  // before either, so no fake model or turn exists for them.
  const finalLog = await doubleLog()
  const unmappedDispatch = UNMAPPED_SITE_IDS.filter((site) =>
    new RegExp(`^(models|chatTurn) ${site} `, "m").test(finalLog)
    || new RegExp(`^(models|chatTurn) ${site}$`, "m").test(finalLog))
  if (unmappedDispatch.length) {
    fail("fail-closed", "UNMAPPED_DISPATCHED",
      `mapping-required site(s) reached discovery/dispatch: ${unmappedDispatch.join(",")}`)
    return 1
  }
  pass("fail-closed", "MAPPING_REQUIRED_ZERO_DISPATCH",
    `four mapping-required providers (${UNMAPPED_SITE_IDS.join(", ")}) listed zero models and dispatched zero turns`)

  pass("boundary", "HOST_CONTRACT_ONLY",
    "scripted double in a temp copy; no live website, login or browser was used")
  return checks.some((c) => c.status === "FAIL") ? 1 : 0
}

let exitCode = 1
try {
  exitCode = await main()
} catch (error) {
  fail("acceptance", "OPENCODE_ACCEPTANCE_INTERNAL_ERROR",
    error instanceof Error ? error.message.slice(0, 200) : "unknown error")
  exitCode = 1
} finally {
  if (server) {
    try {
      if (process.platform !== "win32" && server.pid) process.kill(-server.pid, "SIGTERM")
      else server.kill("SIGTERM")
    } catch { try { server.kill("SIGKILL") } catch { /* already gone */ } }
    await new Promise((r) => setTimeout(r, 1_500))
  }
  if (scratch && !opt.keep) await rm(scratch, { recursive: true, force: true }).catch(() => {})
  if (opt.json) {
    console.log(JSON.stringify({
      format: "maxrouter-opencode-acceptance-v1",
      mode: opt.loadOnly ? "load-only" : "double",
      liveWebsiteVerified: false,
      ...(opt.keep && scratch ? { keptScratch: scratch } : {}),
      checks, exitCode
    }, null, 2))
  } else {
    if (opt.keep && scratch) console.log(`kept temporary directory: ${scratch}`)
    console.log(exitCode === 0
      ? "OPENCODE_ACCEPTANCE_PASSED (host contract only; no live website verified)"
      : exitCode === 2
        ? "OPENCODE_ACCEPTANCE_NOT_RUN"
        : "OPENCODE_ACCEPTANCE_FAILED")
  }
}
process.exitCode = exitCode
