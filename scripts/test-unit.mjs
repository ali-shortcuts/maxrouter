#!/usr/bin/env node
// Platform-aware unit-suite runner (`npm run test:unit`).
//
// The suite runs `bun test --isolate` in parallel because serial runs
// outgrew the 20-minute CI unit-job timeout (450 test files). Four
// workers fit the Ubuntu runners, but on windows-latest four workers
// oversubscribe the runner: process creation and filesystem work are
// slower there, many tests spawn Node subprocesses, and in CI round 3
// the Windows leg reported 70 failures, many of them bun's default
// 5-second per-test timeout, while the three Ubuntu legs stayed
// green. Two workers on Windows halve that contention while keeping
// most of the parallel speedup; serial would not fit the job timeout.
//
// Round 4 (2 workers) still reported 71 Windows failures in 714 s.
// Most were deterministic Windows-only test bugs, fixed in the tests
// themselves (URL.pathname spawn paths, CRLF checkout shape,
// simulated-linux setup over drive-letter temp homes). The rest are
// the spawn/filesystem-heavy classes (doctor, config migration, MCP,
// legacy aliases) whose individual tests legitimately take longer
// than 5 seconds on windows-latest even at 2 workers: one Node spawn
// there costs what a whole test costs on Ubuntu. So on Windows the
// default per-test timeout is 30 s. Assertions are unchanged, and a
// test's explicit timeout still wins over this default (verified
// against bun: explicit 100 ms fails under --timeout=5000), so the
// many tests carrying their own honest budgets keep them exactly.
// Ubuntu keeps bun's 5-second default and 4 workers, unchanged.
//
// Extra arguments are forwarded to `bun test` unchanged, so a filtered
// run is `npm run test:unit -- test/package.test.mjs` and explicit
// `--parallel=N` / `--timeout=N` override the platform defaults. A
// leading `--dry-run`
// prints the resolved command instead of running it. The bun exit
// code (or 1 on a spawn failure or signal) is this script's exit code.

import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { shimSpawn } from "./windows-shim.mjs"

/**
 * Worker count for `bun test --parallel`: 4 off Windows, 2 on Windows,
 * never more than the machine can actually run in parallel.
 */
export function parallelWorkers(platform = process.platform,
  cpus = availableParallelism()) {
  const cap = platform === "win32" ? 2 : 4
  const usable = Number.isFinite(cpus) && cpus > 0 ? Math.floor(cpus) : cap
  return Math.max(1, Math.min(cap, usable))
}

/**
 * Default per-test timeout: 30 s on Windows (see header), bun's own
 * 5-second default everywhere else (null = pass no flag).
 */
export function testTimeoutMs(platform = process.platform) {
  return platform === "win32" ? 30_000 : null
}

/**
 * `bun test` argv: isolation always, the platform worker count unless
 * the caller pinned `--parallel` themselves, the Windows default
 * per-test timeout unless the caller pinned `--timeout`, then the
 * caller's arguments verbatim (file filters and so on).
 */
export function bunTestArgs(argv, platform = process.platform,
  cpus = availableParallelism()) {
  const args = ["test", "--isolate"]
  const explicit = argv.some(
    (arg) => arg === "--parallel" || arg.startsWith("--parallel="))
  if (!explicit) args.push(`--parallel=${parallelWorkers(platform, cpus)}`)
  const timeout = testTimeoutMs(platform)
  const explicitTimeout = argv.some(
    (arg) => arg === "--timeout" || arg.startsWith("--timeout="))
  if (timeout !== null && !explicitTimeout)
    args.push(`--timeout=${timeout}`)
  return [...args, ...argv]
}

/**
 * Where the pinned bun devDependency can live, best first. The bun
 * package declares `bin/bun.exe` as its binary on every platform and
 * its postinstall links the @oven platform binary there, so spawning
 * that path directly works on Windows too and avoids the
 * `node_modules/.bin/bun.cmd` shim (and cmd.exe quoting) entirely.
 * The `.bin` entries are fallbacks for installs where only the shim
 * survived; npm also puts `.bin` on PATH for scripts, hence the bare
 * `bun` last resort in resolveBun.
 */
export function bunCandidates(root, platform = process.platform) {
  const candidates = [join(root, "node_modules", "bun", "bin", "bun.exe")]
  if (platform === "win32") {
    candidates.push(join(root, "node_modules", ".bin", "bun.exe"))
    candidates.push(join(root, "node_modules", ".bin", "bun.cmd"))
  } else {
    candidates.push(join(root, "node_modules", ".bin", "bun"))
  }
  return candidates
}

export function resolveBun(root, platform = process.platform,
  exists = existsSync) {
  return bunCandidates(root, platform).find((candidate) => exists(candidate))
    ?? "bun"
}

function main(argv) {
  const dryRun = argv[0] === "--dry-run"
  const forwarded = dryRun ? argv.slice(1) : argv
  const root = join(dirname(fileURLToPath(import.meta.url)), "..")
  const command = resolveBun(root)
  const args = bunTestArgs(forwarded)
  if (dryRun) {
    console.log(
      `would run: ${command} ${args.join(" ")} ` +
      `(platform ${process.platform}, cwd ${root})`)
    return
  }
  // shimSpawn only rewrites a Windows .cmd/.bat fallback; the direct
  // bun.exe path and every POSIX path spawn with no shell. It throws
  // its coded refusal for arguments cmd.exe cannot quote safely;
  // surface that as a precise failure, never an uncaught stack.
  let target
  try {
    target = shimSpawn(command, args)
  } catch (error) {
    console.error(
      `maxrouter test:unit failed: ${error.message}. Where: ` +
      "scripts/test-unit.mjs. Next step: drop the unquotable " +
      "argument, or run `npm ci` so the direct bun.exe path is " +
      "used instead of the .cmd shim, then rerun `npm run test:unit`.")
    process.exit(1)
  }
  const result = spawnSync(target.command, target.args, {
    cwd: root,
    stdio: "inherit",
    shell: false,
    windowsVerbatimArguments: target.windowsVerbatimArguments,
  })
  if (result.error) {
    console.error(
      `maxrouter test:unit failed: could not start bun (${command}): ` +
      `${result.error.message}. Why: the pinned bun devDependency is ` +
      "missing or its postinstall did not link the platform binary. " +
      "Where: scripts/test-unit.mjs. Next step: run `npm ci` " +
      "(without --ignore-scripts) in this checkout, then rerun " +
      "`npm run test:unit`.")
    process.exit(1)
  }
  if (result.signal) {
    console.error(
      `maxrouter test:unit failed: bun was terminated by signal ` +
      `${result.signal} before reporting a result. Where: ` +
      "scripts/test-unit.mjs. Next step: rerun `npm run test:unit`; " +
      "if it repeats, treat the run as failed, not green.")
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}

if (process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2))
