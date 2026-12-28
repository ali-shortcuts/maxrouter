// Regression tests for the CLI/hosts lows sweep: DSH abort handling,
// package/examples smoke isolation from real user state, Windows .cmd
// shim quoting + acceptance timeout bound, dependabot npm ecosystem,
// build-version argv, MCP signal timing/transport cap, bugs args.
import { test, expect } from "bun:test"
import { getEventListeners } from "node:events"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { awaitWithAbort } from "../integrations/deepseek-harness/bridge.ts"
import { isCmdShim, quoteCmdCommandLine, quoteCmdToken, shimSpawn } from "../scripts/windows-shim.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const read = (path) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n")
const runNode = (args, options = {}) =>
  Bun.spawnSync(["node", ...args], { cwd: root, ...options })

test("DSH awaitWithAbort removes its abort listener on settle and on abort", async () => {
  const controller = new AbortController()
  // Settled work: listener must not leak onto the long-lived signal.
  for (let i = 0; i < 5; i++)
    expect(await awaitWithAbort(Promise.resolve(i), controller.signal)).toBe(i)
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
  // Rejected work: same cleanup.
  await expect(awaitWithAbort(Promise.reject(new Error("x")), controller.signal)).rejects.toThrow("x")
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
  // Abort while waiting: prompt sanitized AbortError, listener gone,
  // and the underlying work is not cancelled (shared discovery).
  let workSettled = false
  const work = new Promise((resolve) => setTimeout(() => { workSettled = true; resolve("done") }, 50))
  const waiting = awaitWithAbort(work, controller.signal)
  controller.abort(new Error("host secret reason"))
  const error = await waiting.catch((e) => e)
  expect(error.name).toBe("AbortError")
  expect(error.message).not.toContain("secret")
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
  expect(await work).toBe("done")
  expect(workSettled).toBe(true)
  // Pre-aborted and no-signal forms.
  await expect(awaitWithAbort(Promise.resolve(1), controller.signal)).rejects.toThrow("aborted")
  expect(await awaitWithAbort(Promise.resolve(2))).toBe(2)
})

test("DSH tool-evidence cache window is short and the gate wait is abortable", () => {
  const source = read("integrations/deepseek-harness/index.ts")
  expect(source).toContain("const TOOL_EVIDENCE_CACHE_MS = 60_000")
  expect(source).not.toContain("10 * 60_000")
  expect(source).toContain("awaitWithAbort(this.catalogue(harness, context), signal)")
})

test("Windows .cmd shim quoting: spaces/metacharacters quoted, unquotable refused", () => {
  expect(isCmdShim("C:\\tools\\opencode.cmd", "win32")).toBe(true)
  expect(isCmdShim("C:\\tools\\opencode.exe", "win32")).toBe(false)
  expect(isCmdShim("/usr/bin/opencode.cmd", "linux")).toBe(false)
  expect(quoteCmdToken("plain")).toBe('"plain"')
  expect(quoteCmdToken("C:\\Program Files\\opencode.cmd"))
    .toBe('"C:\\Program Files\\opencode.cmd"')
  expect(quoteCmdCommandLine("C:\\a b\\opencode.cmd", ["run", "read & edit | verify"]))
    .toBe('"C:\\a b\\opencode.cmd" "run" "read & edit | verify"')
  // Trailing backslash doubled so it cannot escape the closing quote.
  expect(quoteCmdToken("C:\\dir\\")).toBe('"C:\\dir\\\\"')
  for (const bad of ['a"b', "%PATH%", "a\nb", "a\rb"])
    expect(() => quoteCmdToken(bad)).toThrow("WINDOWS_CMD_SHIM_UNSAFE_ARGUMENT")
  const shim = shimSpawn("C:\\a b\\dsh.cmd", ["--version"], "win32", "C:\\Windows\\System32\\cmd.exe")
  expect(shim.command).toBe("C:\\Windows\\System32\\cmd.exe")
  expect(shim.args).toEqual(["/d", "/s", "/c", '""C:\\a b\\dsh.cmd" "--version""'])
  expect(shim.shell).toBe(false)
  expect(shim.windowsVerbatimArguments).toBe(true)
  // Non-shim and non-Windows: plain argv, no shell.
  expect(shimSpawn("opencode", ["--version"], "linux"))
    .toEqual({ command: "opencode", args: ["--version"], shell: false, windowsVerbatimArguments: false })
  expect(shimSpawn("C:\\tools\\opencode.exe", ["--version"], "win32").shell).toBe(false)
})

test("opencode acceptance timeout is bounded against setTimeout overflow", () => {
  const run = runNode(["scripts/opencode-acceptance.mjs", "--timeout-ms", "99999999999"])
  expect(run.exitCode).toBe(1)
  expect(run.stderr.toString()).toContain("between 5000 and 3600000")
  const fractional = runNode(["scripts/opencode-acceptance.mjs", "--timeout-ms", "5000.5"])
  expect(fractional.exitCode).toBe(1)
  // Two real node processes: measured 1284ms at load ~13;
  // lane load ~20-27 exceeds the 5s default (validate-sbom
  // single-spawn precedent). Assertions unchanged.
}, 30000)

test("build-version argv: only no-args or exactly --clean", () => {
  // Isolated copy so the test never touches the checkout's generated file.
  const dir = mkdtempSync(join(tmpdir(), "maxrouter-build-version-"))
  mkdirSync(join(dir, "scripts")); mkdirSync(join(dir, "src/core"), { recursive: true })
  copyFileSync(join(root, "scripts/build-version.mjs"), join(dir, "scripts/build-version.mjs"))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.8.0" }))
  const script = join(dir, "scripts/build-version.mjs")
  const generated = join(dir, "src/core/version.generated.mjs")
  expect(runNode([script, "--clena"]).exitCode).toBe(2)
  expect(existsSync(generated)).toBe(false)
  expect(runNode([script]).exitCode).toBe(0)
  expect(readFileSync(generated, "utf8")).toContain('"0.8.0"')
  // --clean with an extra argument must not clean (or generate).
  expect(runNode([script, "--clean", "extra"]).exitCode).toBe(2)
  expect(existsSync(generated)).toBe(true)
  expect(runNode([script, "--clean"]).exitCode).toBe(0)
  expect(existsSync(generated)).toBe(false)
  // Four real node processes: measured 2640ms at load ~13,
  // over half the 5s default before lane load ~20-27.
}, 30000)

test("examples smoke ignores the real registry (poisoned config dir)", () => {
  const poison = mkdtempSync(join(tmpdir(), "maxrouter-poison-config-"))
  writeFileSync(join(poison, "sentinel.txt"), "untouched")
  const run = runNode(["examples/smoke.mjs"], {
    env: { ...process.env, MAXROUTER_CONFIG_DIR: poison },
  })
  expect(run.exitCode).toBe(0)
  expect(run.stdout.toString().trim().split("\n")).toHaveLength(8)
  expect(readFileSync(join(poison, "sentinel.txt"), "utf8")).toBe("untouched")
  // No stale seven-routes comment in the shipped DSH example.
  expect(read("examples/deepseek-harness-coding.cordis.yml"))
    .not.toContain("seven MaxRouter routes")
  // One real node process running the examples smoke, same
  // shape as the budgeted examples.test smoke (30000); node
  // startup measured 0.9-2.4s per spawn at load ~5.
}, 30000)

test("package-smoke isolates user state and never clobbers consumer files", () => {
  const source = read("scripts/package-smoke.mjs")
  // Scratch config dir is set before the installed entries are imported.
  expect(source.indexOf("process.env.MAXROUTER_CONFIG_DIR = scratch"))
    .toBeLessThan(source.indexOf('await import(pathToFileURL(require.resolve(entry)).href)'))
  // Type-check file lives in a unique temp dir, not a fixed consumer filename.
  expect(source).toContain('mkdtemp(join(consumer, ".maxrouter-package-smoke-"))')
  expect(source).not.toContain('resolve(consumer, "maxrouter-harness-types.mts")')
  // CLI children inherit the scratch config dir.
  expect(source).toContain("MAXROUTER_CONFIG_DIR: scratch")
  // Argument discipline.
  expect(runNode(["scripts/package-smoke.mjs", "--bogus"]).exitCode).toBe(2)
  expect(runNode(["scripts/package-smoke.mjs", "a", "b"]).exitCode).toBe(2)
  // Two real node processes: measured 1374ms at load ~13;
  // lane load ~20-27 exceeds the 5s default.
}, 30000)

test("dependabot covers npm as well as github-actions", () => {
  const dependabot = read(".github/dependabot.yml")
  expect(dependabot).toContain("package-ecosystem: github-actions")
  expect(dependabot).toContain("package-ecosystem: npm")
})

test("MCP bin registers signal handlers before harness creation, cap is 8 MiB precise", () => {
  const source = read("bin/maxrouter-mcp.mjs")
  expect(source.indexOf('process.once("SIGINT", shutdown)'))
    .toBeLessThan(source.indexOf("await createAccountBrowserHarness()"))
  expect(source.indexOf('process.stdin.once("end", shutdown)'))
    .toBeLessThan(source.indexOf("await createAccountBrowserHarness()"))
  expect(source).toContain("maxBufferSize: 8_388_608")
  expect(source).toContain("MCP_MESSAGE_TOO_LARGE")
})

test("MCP server closes precisely on an over-cap message, exits clean on EOF", async () => {
  const home = mkdtempSync(join(tmpdir(), "maxrouter-mcp-cap-"))
  const env = { ...process.env, HOME: home,
    MAXROUTER_CONFIG_DIR: join(home, "config") }
  const eof = runNode(["bin/maxrouter-mcp.mjs"], { env, stdin: new Uint8Array() })
  expect(eof.exitCode).toBe(0)
  const big = runNode(["bin/maxrouter-mcp.mjs"], {
    env, stdin: new TextEncoder().encode(`${"x".repeat(9_000_000)}\n`),
  })
  expect(big.exitCode).toBe(1)
  expect(big.stderr.toString()).toContain("MCP_MESSAGE_TOO_LARGE")
  expect(big.stdout.toString()).toBe("")
  // Two sequential Node spawns importing the full MCP module
  // graph; ~18s wall for one under parallel-lane load with the
  // exit code correct. Assertions unchanged; budget is honest.
}, 120000)

test("bugs args: unknown first argument and ignored-flag combinations refused", () => {
  const home = mkdtempSync(join(tmpdir(), "maxrouter-bugs-args-"))
  const env = { ...process.env, HOME: home, MAXROUTER_CONFIG_DIR: join(home, "config") }
  for (const args of [
    ["bugs", "--bogus"], ["bugs", "whatever"],
    ["bugs", "export", "--site", "gemma"], ["bugs", "--site", "nope"],
    ["bugs", "export", "timeline"], ["bugs", "--limit", "5"],
  ]) {
    const run = runNode(["bin/maxrouter.mjs", ...args], { env })
    expect(run.exitCode).toBe(1)
  }
  const valid = runNode(["bin/maxrouter.mjs", "bugs", "--json"], { env })
  expect(valid.exitCode).toBe(0)
  // Seven sequential Node CLI spawns; see the MCP budget note.
}, 120000)
