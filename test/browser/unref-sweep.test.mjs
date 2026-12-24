import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Awaited bound timers must stay ref'd: an unref'd bound lets the
// event loop drain while the awaited promise is still unsettled
// (the Arena evaluate bound proved this as unsettled-promise
// cancellations). Only background intervals whose work is not
// awaited -- lock heartbeats and the idle reaper -- may unref.
const ALLOWED_UNREF = [
  /heartbeat\.unref/, // bug-monitor + self-update lock heartbeats
  /shared\.reaper\.unref/ // runtime idle reaper interval
]

test("unref sweep: only background intervals unref in src", () => {
  const srcRoot = fileURLToPath(new URL("../../src/", import.meta.url))
  const offenders = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.(mjs|ts)$/.test(entry.name)) {
        readFileSync(path, "utf8").split("\n").forEach((line, index) => {
          if (!line.includes(".unref")) return
          if (ALLOWED_UNREF.some((pattern) => pattern.test(line))) return
          offenders.push(`${path}:${index + 1}: ${line.trim()}`)
        })
      }
    }
  }
  walk(srcRoot)
  expect(offenders).toEqual([])
})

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
})
