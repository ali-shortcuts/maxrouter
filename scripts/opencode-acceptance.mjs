// Installed-OpenCode host-contract acceptance for MaxRouter (Mode A).
//
// What this proves, against a real installed OpenCode 2.x binary:
//   version -> plugin load (./server entrypoint) -> all seven site
//   providers connect and list scoped ui2- models -> capability name
//   suffixes -> a full host tool loop (model requests read, then edit,
//   OpenCode executes both in a temporary workspace, correlated results
//   return, the file actually changes) -> a malformed-marker refusal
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
//                activation and the seven providers listed, but no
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

const SITE_IDS = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena"]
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
if (!opt.opencode || !Number.isFinite(opt.timeoutMs) || opt.timeoutMs < 5_000) {
  console.error("OPENCODE_ACCEPTANCE_ARGUMENT_INVALID: --opencode needs a path and --timeout-ms must be >= 5000")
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
    const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(command)
    const child = spawn(command, argv, {
      cwd, env, shell: needsShell, stdio: ["ignore", "pipe", "pipe"],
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
    const value = "acceptance-fixture-" + this.site.id + "-" + suffix
    const identity = createModelIdentity({ site: this.site.id, value, name: "Acceptance Fixture Model" })
    return [identity.id, { id: identity.id, name: "Acceptance Fixture Model", value,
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
    : userText.includes("ACCEPTANCE:read-edit") ? "read-edit" : "other"
  // Counts/presence only: system/tool content never enters the log.
  log("chatTurn", this.site.id, scenario, "toolMsgs=" + toolMsgs.length,
    "tools=" + (request.tools ?? []).length,
    "system=" + msgs.filter((m) => m.role === "system" || m.role === "developer").length)
  const done = (text, toolCall = null) =>
    ({ text, toolCall, conversationId: scope?.key ?? "acceptance-conv", cached: false })
  if (scenario === "malformed") throw new Error("BROWSER_TOOL_CALL_INVALID")
  if (scenario === "read-edit") {
    if (toolMsgs.length === 0)
      return done("", call("call_accept_read", "read", { path: WORK + "/hello.txt" }))
    if (toolMsgs.length === 1)
      return done("", call("call_accept_edit", "edit",
        { path: WORK + "/hello.txt", oldString: "acceptance-marker", newString: "acceptance-edited" }))
    return done("ACCEPTANCE_DONE tool result seen: " +
      JSON.stringify(toolMsgs.at(-1).content).slice(0, 160))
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
  for (const entry of ["package.json", "opencode.mjs", "opencode2.mjs", "index.mjs", "src", "dist", "bin"]) {
    await cp(join(repoRoot, entry), join(pkg, entry), { recursive: true }).catch(() => {})
  }
  // Dependencies are shared read-only from the checkout when present;
  // the copy itself is the only thing the host loads as the plugin.
  const repoModules = join(repoRoot, "node_modules")
  const hasModules = await access(repoModules, constants.R_OK).then(() => true, () => false)
  if (hasModules) {
    await symlink(repoModules, join(pkg, "node_modules"),
      process.platform === "win32" ? "junction" : "dir").catch(() => {})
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
  await writeFile(join(work, "hello.txt"), "hello acceptance-marker world\n")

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
  server = spawn(opt.opencode, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: work, env, stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(opt.opencode)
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
  // Poll until setup has registered all seven providers; this is the
  // activation barrier one-shot commands do not provide.
  let providers = null
  while (Date.now() < deadline) {
    providers = await api("/api/provider")
    if (providers && SITE_IDS.every((id) => providers.some((p) => p?.id === id))) break
    providers = null
    await new Promise((r) => setTimeout(r, 1_000))
  }
  if (!providers) {
    fail("plugin-load", "PLUGIN_ACTIVATION_TIMEOUT",
      `seven site providers not registered within ${opt.timeoutMs}ms; check the OpenCode log under the temp HOME`)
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
    `all seven listed before connect (${SITE_IDS.join(", ")})`)

  if (opt.loadOnly) {
    const models = await api("/api/model")
    const leaked = (models ?? []).filter((m) => SITE_IDS.includes(m?.providerID))
    if (leaked.length) {
      fail("models", "MODELS_LISTED_BEFORE_CONNECT",
        `${leaked.length} site model(s) listed with no connection`)
      return 1
    }
    skip("models", "LOAD_ONLY_NO_CONNECT",
      "connecting for real opens a browser; run without --load-only for the double-backed checks")
    skip("model-suffixes", "LOAD_ONLY_NO_CONNECT", "no catalogue without a connection")
    skip("tool-loop", "LOAD_ONLY_NO_CONNECT", "no live login is performed by this script")
    return checks.some((c) => c.status === "FAIL") ? 1 : 0
  }

  // --- connect all seven (double authorize; no browser, no login) -----
  const connectFailures = []
  for (const site of SITE_IDS) {
    const login = await oc(["auth", "login", site, "--method", "v1-0"])
    if (login.code !== 0 || login.timedOut) connectFailures.push(site)
  }
  if (connectFailures.length) {
    fail("connect", "PROVIDER_CONNECT_FAILED",
      `auth login failed for: ${connectFailures.join(", ")}`)
    return 1
  }
  pass("connect", "PROVIDERS_CONNECTED_OK",
    "all seven connected through the double authorize flow (no browser, no live login)")

  // Models as the host lists them: scoped ui2- ids and the capability
  // suffix in the name. The double has no tested evidence, so the
  // honest listing is "untested" with no tool-call claim
  // (capabilities.tools false); a tool claim requires L4 evidence.
  // Poll briefly: discovery refresh after connect is asynchronous.
  let siteModels = []
  const modelDeadline = Date.now() + opt.timeoutMs
  while (Date.now() < modelDeadline) {
    const models = await api("/api/model")
    siteModels = (models ?? []).filter((m) => SITE_IDS.includes(m?.providerID))
    if (SITE_IDS.every((id) => siteModels.some((m) => m.providerID === id))) break
    await new Promise((r) => setTimeout(r, 1_000))
  }
  const missing = SITE_IDS.filter((id) => !siteModels.some((m) => m.providerID === id))
  const malformedModels = siteModels.filter((m) =>
    !/^ui2-[0-9a-f]{32}$/.test(m.id ?? "") || m.name !== "Acceptance Fixture Model \u00b7 untested"
    || m.capabilities?.tools !== false)
  if (missing.length || malformedModels.length) {
    fail("models", "MODELS_NOT_LISTED",
      `missing=${missing.join(",") || "none"} malformed=${malformedModels.length}` +
      (malformedModels[0] ? ` sample=${JSON.stringify({ id: malformedModels[0].id, name: malformedModels[0].name, capabilities: malformedModels[0].capabilities }).slice(0, 240)}` : ""))
    return 1
  }
  pass("models", "MODELS_LISTED_OK",
    `${siteModels.length} scoped ui2- models across seven providers, each named "... \u00b7 untested" with no tool-call claim`)

  // --- capability suffixes ---------------------------------------------
  // The untested suffix was verified above in the host's own model
  // listing; the evidence-dependent suffixes (L4 proven, marker-failed
  // downgrade) are verified through the copied package's projection,
  // the same code the host received the models from.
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
    const ok = untested?.name === "Acceptance Fixture Model · untested"
      && untested?.capabilities?.tools === false
      && proven?.capabilities?.tools === true
      && proven?.name === "Acceptance Fixture Model · tool marker proven (L4)"
      && downgraded?.name === "Acceptance Fixture Model · tool marker failed"
      && downgraded?.capabilities?.tools === false
    if (!ok) throw new Error("suffix projection mismatch")
    pass("model-suffixes", "MODEL_SUFFIXES_OK",
      "untested (host listing) / L4-proven / marker-failed-downgrade suffixes exact")
  } catch {
    fail("model-suffixes", "MODEL_SUFFIXES_MISMATCH",
      "copied package projection did not produce the exact capability suffixes")
    return 1
  }

  // --- host tool loop ----------------------------------------------------
  const duckModel = siteModels.find((m) => m.providerID === "duckai")?.id
  const loop = await oc(["run", "--auto", "--format", "json", "-m", `duckai/${duckModel}`,
    "ACCEPTANCE:read-edit read hello.txt, then edit the marker"])
  const helloAfter = await readFile(join(work, "hello.txt"), "utf8").catch(() => "")
  const logAfterLoop = await doubleLog()
  const turnRows = [...logAfterLoop.matchAll(
    /^chatTurn duckai read-edit toolMsgs=(\d+) tools=(\d+) system=(\d+)$/gm)]
    .map((m) => ({ toolMsgs: Number(m[1]), tools: Number(m[2]), system: Number(m[3]) }))
  const turns = turnRows.map((row) => row.toolMsgs)
  // The host must actually offer tools (>=1 schema) and a system
  // message on every loop turn; a loop that "works" because the
  // double answers regardless proves nothing about tool passing.
  const toolsOffered = turnRows.length === 3
    && turnRows.every((row) => row.tools >= 1 && row.system >= 1)
  if (loop.code !== 0 || loop.timedOut || !helloAfter.includes("acceptance-edited")
      || !(loop.out + loop.err).includes("ACCEPTANCE_DONE")
      || JSON.stringify(turns) !== JSON.stringify([0, 1, 2]) || !toolsOffered) {
    fail("tool-loop", "TOOL_LOOP_FAILED",
      `exit=${loop.code} timedOut=${loop.timedOut} fileEdited=${helloAfter.includes("acceptance-edited")} turns=${turns.join(",") || "none"} ` +
      `tools=${turnRows.map((row) => row.tools).join(",") || "none"} system=${turnRows.map((row) => row.system).join(",") || "none"}`)
    return 1
  }
  pass("tool-loop", "TOOL_LOOP_OK",
    "OpenCode offered >=1 tool schema + system message every turn, executed read then edit in the temp workspace; correlated results returned; file changed")

  // --- malformed marker refusal ------------------------------------------
  const malformed = await oc(["run", "--auto", "--format", "json", "-m", `duckai/${duckModel}`,
    "ACCEPTANCE:malformed produce a bad marker"])
  const helloFinal = await readFile(join(work, "hello.txt"), "utf8").catch(() => "")
  if (!(malformed.out + malformed.err).includes("BROWSER_TOOL_CALL_INVALID")
      || helloFinal !== helloAfter) {
    fail("malformed-refusal", "MALFORMED_REFUSAL_MISSING",
      `exit=${malformed.code} timedOut=${malformed.timedOut}; precise code not surfaced or file changed`)
    return 1
  }
  pass("malformed-refusal", "MALFORMED_REFUSAL_OK",
    "BROWSER_TOOL_CALL_INVALID surfaced; nothing executed")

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
