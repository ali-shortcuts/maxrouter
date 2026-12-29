import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Awaited bound timers must stay ref'd: an unref'd bound lets the
// event loop drain while the awaited promise is still unsettled
// (the Arena evaluate bound proved this as unsettled-promise
// cancellations). Only background timers whose work is not awaited
// may unref, and only at the exact audited sites below: each entry
// names one file and one timer, and the sweep asserts every entry
// matches exactly one site, so a second unref reusing an allowed
// variable name (or a stale entry after a removal) fails instead
// of slipping through a generic pattern.
//
// Scope is src/ + bin/ + integrations/. Audited safe but outside
// this sweep: extension/background.js (Chrome timers are numbers,
// so unref is a no-op there and only keeps test runtimes from being
// held open; the keepalive interval and the self-update late-reply
// timer) and opencode2.mjs expiryTimer (background evidence-expiry
// re-projection, delay capped at the platform timer bound, so a
// ref'd timer could hold the host process open for weeks; nothing
// awaited is lost if the process exits first).
const ALLOWED_UNREF = [
  // Lock heartbeats: background interval refreshing a lock file;
  // no awaited work depends on the next tick.
  { file: "src/browser/bug-monitor.mjs", line: /heartbeat\.unref/ },
  { file: "src/browser/diagnostics.mjs", line: /heartbeat\.unref/ },
  { file: "src/browser/self-update.mjs", line: /heartbeat\.unref/ },
  // Runtime idle reaper interval: background cleanup only.
  { file: "src/browser/runtime.mjs", line: /shared\.reaper\.unref/ },
  // Native host exit quiesce: the 1s bound races pending reply
  // flushes, each tied to a live socket handle that keeps the loop
  // alive until it settles (flush, close, or the grace destroy
  // below); unref only stops the bound itself from delaying an
  // exit whose flushes have already settled.
  { file: "bin/maxrouter-native-host.mjs", line: /timer\.unref/ },
  // Native host reply-close grace: force-destroys a socket that
  // holds its reply half-open; the socket handle itself is ref'd
  // while open, and close clears the timer, so the grace always
  // fires exactly when it is still needed.
  { file: "bin/maxrouter-native-host.mjs", line: /grace\.unref/ },
  // Native host handshake deadline: destroys a slow-loris socket;
  // same ref'd-socket reasoning as the grace timer, and accepting
  // a command or closing the socket clears it.
  { file: "bin/maxrouter-native-host.mjs",
    line: /handshakeTimer\.unref/ }
]

test("unref sweep: only audited background timers unref in src, bin, integrations", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url))
  const offenders = []
  const allowedHits = ALLOWED_UNREF.map(() => 0)
  const walk = (dir) => {
    for (const entry of readdirSync(join(repoRoot, dir),
      { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (/\.(mjs|js|ts|mts)$/.test(entry.name)) {
        readFileSync(join(repoRoot, path), "utf8").split("\n")
          .forEach((line, index) => {
            if (!line.includes(".unref")) return
            const allowed = ALLOWED_UNREF.findIndex((site) =>
              site.file === path && site.line.test(line))
            if (allowed === -1)
              offenders.push(`${path}:${index + 1}: ${line.trim()}`)
            else allowedHits[allowed]++
          })
      }
    }
  }
  for (const dir of ["src", "bin", "integrations"]) walk(dir)
  expect(offenders).toEqual([])
  // Exact allowlist: every audited site still exists exactly once.
  expect(allowedHits).toEqual(ALLOWED_UNREF.map(() => 1))
  // Whole src/bin/integrations walk: src alone measured 413ms at
  // load ~3; same scan class as node-compat-regex, budgeted for
  // lane load ~20-27.
}, 30000)

test("unref sweep: awaited bounded read settles in an otherwise idle process", () => {
  const uiUrl = new URL("../../src/browser/ui.mjs", import.meta.url).href
  const script = `
    import { withBoundedRead } from ${JSON.stringify(uiUrl)}
    const value = await withBoundedRead(() => new Promise(() => {}), 50, "fallback")
    console.log("settled:" + value)
  `
  const result = spawnSync(process.execPath,
    ["--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 10_000 })
  expect(result.status).toBe(0)
  expect(result.stdout).toContain("settled:fallback")
  // Spawns a real process whose own timeout is 10s, already
  // past the 5s test default; measured 591ms at load ~3.
}, 30000)
