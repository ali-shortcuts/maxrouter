import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("../scripts/claude-code-smoke.mjs", import.meta.url))
test("installed-client smoke requires explicit paths and redacts failures", () => {
  for (const args of [[], ["/nonexistent/private-client-fixture", "/nonexistent/private-consumer-fixture"]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 10_000 })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("CLAUDE_CODE_SMOKE_FAILED")
    expect(result.stderr).not.toContain("private-client-fixture")
    expect(result.stderr).not.toContain("private-consumer-fixture")
    expect(result.stderr).not.toContain("ENOENT")
  }
  // Two real node processes, each with a 10s spawn timeout
  // already past the 5s test default; measured 205ms at load
  // ~11, lane load ~20-27 exceeds it. Assertions unchanged.
}, 30000)

test("installed-client smoke refuses a non-Claude executable and cleans its temporary project", async () => {
  const root = await mkdtemp(join(tmpdir(), "multiverse-client-smoke-guard-"))
  const consumer = join(root, "consumer")
  const pkg = join(consumer, "node_modules", "maxrouter")
  try {
    await mkdir(join(pkg, "bin"), { recursive: true })
    await writeFile(join(pkg, "package.json"), "{}")
    await writeFile(join(pkg, "bin", "maxrouter-mcp.mjs"), 'throw new Error("must-not-run");')
    const result = spawnSync(process.execPath, [script, process.execPath, consumer], {
      encoding: "utf8", timeout: 10_000,
      env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root }
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("CLAUDE_CODE_SMOKE_FAILED")
    expect(result.stderr).not.toContain("must-not-run")
    expect(result.stderr).not.toContain(root)
    expect(await readdir(root)).toEqual(["consumer"])
  } finally { await rm(root, { recursive: true, force: true }) }
  // One real node process with a 10s spawn timeout already
  // past the 5s test default; measured 707ms at load ~11.
}, 30000)
