// Cycle 74 fixer C regressions (H73-4): an empty/corrupt stale
// registry lock bricked every later write forever, and lock
// acquisition itself could create such a lock (open("wx") created
// it empty, the owner record was written afterwards, and recovery
// failed JSON.parse before any age check). Acquisition now writes
// the complete owner record to a candidate file and hard-links it
// into place atomically, and a stranded empty/corrupt lock is
// reclaimed only past the 60-minute hard-stale bound. Younger,
// live, unreadable or untrusted locks stay fail-closed with exact
// code/innerStage/nextStep. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { persistConnections }
  from "../../src/browser/connection-store.mjs"
import { AccountRegistryStore }
  from "../../src/browser/accounts.mjs"
import { persistModelTestClaims }
  from "../../src/browser/claim-store.mjs"
import { applyTierResult, createClaim }
  from "../../src/browser/model-tests.mjs"
import { BUG_INNER_STAGES }
  from "../../src/browser/bug-monitor.mjs"

const profile = "11111111-1111-4111-8111-111111111111"
async function withFile(name, run) {
  const root = await fs.mkdtemp(join(tmpdir(), "maxrouter-c74c-"))
  try { await run(join(root, name), root) }
  finally { await fs.rm(root, { recursive: true, force: true }) }
}
async function plantLock(file, content, ageMs) {
  await fs.writeFile(`${file}.lock`, content)
  const when = new Date(Date.now() - ageMs)
  await fs.utimes(`${file}.lock`, when, when)
}
const ANCIENT = 61 * 60_000
const OLD = 11 * 60_000

describe("H73-4 stranded empty/corrupt registry locks", () => {
  test("ancient empty and corrupt locks are reclaimed, writes proceed", async () => {
    const shapes = [
      "",
      "{\"pid\":123,\"at\":", // torn owner write
      "{}",
      JSON.stringify({ pid: "123", at: Date.now() - ANCIENT }),
      JSON.stringify({ pid: 0, at: Date.now() - ANCIENT }),
      // Live pid but a future recorded time: corrupt record, only
      // the hard age bound can (and does) reclaim it.
      JSON.stringify({ pid: process.pid, at: Date.now() + 3_600_000 })
    ]
    for (const shape of shapes) {
      await withFile("connections.json", async (file, root) => {
        await plantLock(file, shape, ANCIENT)
        expect(await persistConnections(file, () => ({ gemma: profile })))
          .toEqual({ cleanupPending: false })
        expect(JSON.parse(await fs.readFile(file, "utf8")).connections)
          .toEqual({ gemma: profile })
        // No lock or candidate litter remains.
        expect(await fs.readdir(root)).toEqual(["connections.json"])
      })
    }
  })

  test("fresh or merely-old empty/corrupt locks stay busy, exact stage", async () => {
    for (const ageMs of [0, OLD]) {
      await withFile("connections.json", async (file) => {
        await plantLock(file, "", ageMs)
        const error = await persistConnections(file, () => ({ gemma: profile }))
          .catch((caught) => caught)
        expect(error.code).toBe("BROWSER_CONNECTIONS_BUSY")
        expect(error.innerStage).toBe("registry-lock-corrupt")
        expect(error.nextStep).toContain("60 minutes")
        expect(BUG_INNER_STAGES).toContain(error.innerStage)
        // The unproven lock is never stolen or removed.
        expect(await fs.readFile(`${file}.lock`, "utf8")).toBe("")
        await expect(fs.stat(file)).rejects.toHaveProperty("code", "ENOENT")
      })
    }
  })

  test("live and dead-but-fresh owners stay busy with exact next steps", async () => {
    await withFile("connections.json", async (file) => {
      await plantLock(file,
        JSON.stringify({ pid: process.pid, at: Date.now(), token: "x" }), 0)
      const live = await persistConnections(file, () => ({}))
        .catch((caught) => caught)
      expect(live.code).toBe("BROWSER_CONNECTIONS_BUSY")
      expect(live.innerStage).toBe("registry-lock-held")
      expect(live.message).toContain(`pid ${process.pid}`)
      await plantLock(file,
        JSON.stringify({ pid: 999999999, at: Date.now(), token: "x" }), 0)
      const dead = await persistConnections(file, () => ({}))
        .catch((caught) => caught)
      expect(dead.innerStage).toBe("registry-lock-held")
      expect(dead.nextStep).toContain("10 minutes")
    })
  })

  test("symlink and oversized ancient locks are untrusted, untouched", async () => {
    await withFile("connections.json", async (file, root) => {
      const target = join(root, "target")
      await fs.writeFile(target, "keep")
      await fs.symlink(target, `${file}.lock`)
      const error = await persistConnections(file, () => ({}))
        .catch((caught) => caught)
      expect(error.innerStage).toBe("registry-lock-untrusted")
      expect(error.nextStep).toContain("remove the lock entry manually")
      expect(await fs.readFile(target, "utf8")).toBe("keep")
      expect((await fs.lstat(`${file}.lock`)).isSymbolicLink()).toBe(true)
    })
    await withFile("connections.json", async (file) => {
      await plantLock(file, "x".repeat(5000), ANCIENT)
      const error = await persistConnections(file, () => ({}))
        .catch((caught) => caught)
      expect(error.innerStage).toBe("registry-lock-untrusted")
      expect((await fs.stat(`${file}.lock`)).size).toBe(5000)
    })
  })
})

describe("H73-4 acquisition never creates an empty/corrupt lock", () => {
  test("the lock name appears only with a complete owner record", async () => {
    await withFile("connections.json", async (file) => {
      const seen = []
      const io = { ...fs, link: async (candidate, lockPath) => {
        // At publish time the candidate already holds the complete
        // record and the lock name does not exist yet. Release
        // also links (H20-10 claim protocol, 2c0ce750): the lock
        // inode to a stale-claim name, never a candidate publish.
        seen.push({ from: candidate, to: lockPath,
          candidate: JSON.parse(await fs.readFile(candidate, "utf8")),
          lockExisted: await fs.stat(lockPath).then(() => true, () => false)
        })
        return fs.link(candidate, lockPath)
      } }
      expect(await persistConnections(file, () => ({ gemma: profile }), io))
        .toEqual({ cleanupPending: false })
      const publishes = seen.filter((entry) =>
        entry.from.endsWith(".candidate") && entry.to === `${file}.lock`)
      expect(publishes).toHaveLength(1)
      expect(publishes[0].lockExisted).toBe(false)
      expect(publishes[0].candidate.pid).toBe(process.pid)
      expect(typeof publishes[0].candidate.token).toBe("string")
      expect(Number.isInteger(publishes[0].candidate.at)).toBe(true)
      const claims = seen.filter((entry) => entry !== publishes[0])
      expect(claims).toHaveLength(1)
      expect(claims[0].from).toBe(`${file}.lock`)
      expect(claims[0].to).toContain(".stale-claim")
    })
  })

  test("owner-record write failure takes no lock and leaves no litter", async () => {
    await withFile("connections.json", async (file, root) => {
      const io = { ...fs, open: async (...args) => {
        const handle = await fs.open(...args)
        if (String(args[0]).includes(".candidate"))
          return { writeFile: async () => { throw new Error("disk full") },
            sync: async () => {}, close: () => handle.close() }
        return handle
      } }
      const error = await persistConnections(file, () => ({ gemma: profile }), io)
        .catch((caught) => caught)
      expect(error.code).toBe("BROWSER_CONNECTIONS_UNAVAILABLE")
      expect(error.innerStage).toBe("registry-lock-create")
      expect(await fs.readdir(root)).toEqual([])
    })
  })

  test("accounts registry: ancient empty lock recovered, fresh corrupt exact", async () => {
    await withFile("accounts.json", async (file) => {
      await plantLock(file, "", ANCIENT)
      const store = new AccountRegistryStore({ file })
      const added = await store.add("arena", { label: "Work" })
      expect(added.account).toMatchObject({ label: "Work", slot: 1 })
      await plantLock(file, "not json", 0)
      const error = await store.add("duckai").catch((caught) => caught)
      expect(error.code).toBe("ACCOUNT_REGISTRY_BUSY")
      expect(error.innerStage).toBe("registry-lock-corrupt")
      expect(error.nextStep).toContain("60 minutes")
      expect(await fs.readFile(`${file}.lock`, "utf8")).toBe("not json")
    })
  })

  test("claim persist preserves the exact lock stage and next step", async () => {
    await withFile("model-test-claims.json", async (file) => {
      await plantLock(file, "", 0)
      const now = Date.now()
      const claim = applyTierResult(
        createClaim({ site: "duckai", model: "ui2-" + "a".repeat(32),
          auth: "guest" }, { now }),
        { level: 0, status: "pass" }, { now })
      const error = await persistModelTestClaims([claim], file, { now })
        .catch((caught) => caught)
      expect(error.message).toStartWith("MODEL_TEST_CLAIMS_BUSY")
      expect(error.innerStage).toBe("registry-lock-corrupt")
      expect(error.nextStep).toContain("60 minutes")
    })
  })
})
