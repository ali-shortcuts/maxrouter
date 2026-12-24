import { test, expect } from "bun:test"
import * as fs from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { persistConnections } from "../../src/browser/connection-store.mjs"
import { readHarnessConnections, rememberConnection } from "../../src/browser/harness.mjs"
import { runConnection } from "../../src/browser/connection-command.mjs"

const profile = "11111111-1111-4111-8111-111111111111"
const other = "22222222-2222-4222-8222-222222222222"
async function withFile(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "multiverse-store-"))
  try { await run(join(root, "connections.json")) }
  finally { await fs.rm(root, { recursive: true, force: true }) }
}
function closeFailureIO() {
  return { ...fs, open: async (...args) => {
    const handle = await fs.open(...args)
    return { close: async () => { await handle.close(); throw new Error("private-descriptor-detail") } }
  } }
}

test("registry returns a committed outcome after a successful atomic write and releases its lock", async () => {
  await withFile(async (file) => {
    expect(await rememberConnection("gemma", profile, file)).toEqual({ cleanupPending: false })
    expect(readHarnessConnections(file).gemma).toBe(profile)
    await expect(fs.stat(`${file}.lock`)).rejects.toHaveProperty("code", "ENOENT")
    expect(await fs.readdir(join(file, ".."))).toEqual(["connections.json"])
  })
})

test("post-commit close failure retains both the saved reference and a fail-closed lock", async () => {
  await withFile(async (file) => {
    const result = await persistConnections(file, () => ({ gemma: profile }), closeFailureIO())
    expect(result).toEqual({ cleanupPending: true })
    expect(readHarnessConnections(file).gemma).toBe(profile)
    expect((await fs.stat(`${file}.lock`)).isFile()).toBe(true)
    await expect(rememberConnection("duckai", other, file)).rejects.toThrow("BROWSER_CONNECTIONS_BUSY")
    expect(readHarnessConnections(file).duckai).toBeUndefined()
  })
})

test("post-commit lock-unlink failure is reported as pending cleanup, not a failed save", async () => {
  await withFile(async (file) => {
    const io = { ...fs, unlink: async (path) => {
      if (path === `${file}.lock`) throw new Error("private-lock-path")
      return fs.unlink(path)
    } }
    expect(await persistConnections(file, () => ({ gemma: profile }), io)).toEqual({ cleanupPending: true })
    expect(readHarnessConnections(file).gemma).toBe(profile)
    expect((await fs.stat(`${file}.lock`)).isFile()).toBe(true)
  })
})

test("failed rename preserves the old registry and primary failure even when close also fails", async () => {
  await withFile(async (file) => {
    await rememberConnection("duckai", other, file)
    const primary = new Error("fixture-rename-failed")
    const io = { ...closeFailureIO(), rename: async () => { throw primary } }
    let caught
    try { await persistConnections(file, () => ({ gemma: profile }), io) } catch (error) { caught = error }
    expect(caught).toBe(primary)
    expect({ ...readHarnessConnections(file) }).toEqual({ duckai: other })
    expect((await fs.readdir(join(file, ".."))).sort()).toEqual(["connections.json", "connections.json.lock"])
  })
})

test("failed serialization does not overwrite the registry or strand a normally releasable lock", async () => {
  await withFile(async (file) => {
    await rememberConnection("duckai", other, file)
    // BigInt fails JSON serialization deterministically and fast on every
    // runtime; a cyclic object takes ~16 s to reject under Bun and timed
    // this test out without testing anything more.
    await expect(persistConnections(file, () => ({ duckai: 1n }))).rejects.toThrow()
    expect({ ...readHarnessConnections(file) }).toEqual({ duckai: other })
    expect(await fs.readdir(join(file, ".."))).toEqual(["connections.json"])
  })
})

test("two concurrent registry saves merge under the lock or reject without a lost update", async () => {
  await withFile(async (file) => {
    const outcomes = await Promise.allSettled([rememberConnection("gemma", profile, file), rememberConnection("duckai", other, file)])
    const saved = readHarnessConnections(file)
    expect(outcomes.some((r) => r.status === "fulfilled")).toBe(true)
    for (const [i, result] of outcomes.entries()) {
      if (result.status === "fulfilled") expect(saved[i === 0 ? "gemma" : "duckai"]).toBe(i === 0 ? profile : other)
      else expect(result.reason.message).toBe("BROWSER_CONNECTIONS_BUSY")
    }
  })
})

test("actual CLI registry integration preserves a committed profile on lock-close failure without leaking errors", async () => {
  await withFile(async (file) => {
    // Manual-Google isolated-profile connect is the subject;
    // existing-browser is the default, so gemma opts in explicitly.
    const configDir = join(file, "..")
    await fs.writeFile(join(configDir, "browser.json"), JSON.stringify({
      sites: { gemma: { existingBrowser: false } } }))
    const previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
    process.env.MAXROUTER_CONFIG_DIR = configDir
    try {
    const removed = [], errors = [], calls = []
    const result = await runConnection("gemma", "google", {
      runtimeFactory: () => ({
        authorize: async (mode) => { calls.push(mode); return { instructions: "fixture", url: "http://127.0.0.1:12345/fixture", callback: async () => ({ access: profile }) } },
        dispose: async () => { calls.push("dispose") }
      }),
      saveConnection: async (site, id) => persistConnections(file, () => ({ [site]: id }), closeFailureIO()),
      deleteProfile: async (...args) => removed.push(args),
      log: () => {}, reportError: (message) => errors.push(message)
    })
    expect(result).toBe(1)
    expect(calls).toEqual(["google", "dispose"])
    expect(removed).toEqual([])
    expect(readHarnessConnections(file).gemma).toBe(profile)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toStartWith("BROWSER_CONNECTIONS_CLEANUP_PENDING:")
    expect(errors[0]).toContain("Connection reference was saved")
    expect(errors[0]).not.toContain("private-descriptor-detail")
    expect(errors[0]).not.toContain(file)
    } finally {
      if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
      else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
    }
  })
})

test("non-contention lock failures are not misreported as busy", async () => {
  await withFile(async (file) => {
    const io = { ...fs, open: async () => { const error = new Error("denied"); error.code = "EACCES"; throw error } }
    await expect(persistConnections(file, () => ({ gemma: profile }), io)).rejects.toThrow("BROWSER_CONNECTIONS_UNAVAILABLE")
  })
})

test("a stale lock from a dead process is recovered; a fresh lock stays busy", async () => {
  await withFile(async (file) => {
    // Simulate a crashed writer: lock file naming a dead PID, old mtime.
    await fs.writeFile(`${file}.lock`, JSON.stringify({ pid: 999999999, at: Date.now() - 11 * 60_000 }))
    const old = new Date(Date.now() - 11 * 60_000)
    await fs.utimes(`${file}.lock`, old, old)
    expect(await rememberConnection("gemma", profile, file)).toEqual({ cleanupPending: false })
    expect(readHarnessConnections(file).gemma).toBe(profile)
    // A fresh lock (live writer) still fails closed as busy.
    await fs.writeFile(`${file}.lock`, JSON.stringify({ pid: process.pid, at: Date.now() }))
    await expect(rememberConnection("duckai", other, file)).rejects.toThrow("BROWSER_CONNECTIONS_BUSY")
  })
})

test("PID reuse cannot deadlock writes: an ancient lock naming a live PID is reclaimed", async () => {
  await withFile(async (file) => {
    // Crashed writer whose PID was recycled by this live process.
    // Past the hard-stale bound the lock cannot belong to a live
    // holder (one short JSON write), so it is reclaimed.
    const ancient = new Date(Date.now() - 61 * 60_000)
    await fs.writeFile(`${file}.lock`,
      JSON.stringify({ pid: process.pid, at: ancient.getTime() }))
    await fs.utimes(`${file}.lock`, ancient, ancient)
    expect(await rememberConnection("gemma", profile, file))
      .toEqual({ cleanupPending: false })
    expect(readHarnessConnections(file).gemma).toBe(profile)
    // Between the stale and hard-stale bounds a live PID still
    // fails closed as busy: only provably-dead or ancient locks go.
    const old = new Date(Date.now() - 11 * 60_000)
    await fs.writeFile(`${file}.lock`,
      JSON.stringify({ pid: process.pid, at: old.getTime() }))
    await fs.utimes(`${file}.lock`, old, old)
    await expect(rememberConnection("duckai", other, file))
      .rejects.toThrow("BROWSER_CONNECTIONS_BUSY")
  })
})
