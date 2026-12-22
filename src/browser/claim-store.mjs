// Durable model-test claim store: the shared file the shipped MCP
// server and DSH adapter reseed from, so an L4 proof (or a recorded
// marker failure) earned in one process survives restart and is
// visible to the other. Evidence is hashes/counts/flags only
// (model-tests.mjs); the file lives in the private config directory
// beside connections.json/accounts.json and gets the same trust
// refusal: a symlinked, foreign-owned or world-writable file or
// directory is never honored, a corrupt file fails closed precisely
// and is never silently reset, repaired or overwritten.
import { join } from "node:path"
import { configDir } from "./config.mjs"
import { readBoundedLocalText } from "./local-text.mjs"
import { persistLocalJson } from "./connection-store.mjs"
import { parseClaims, serializeClaims } from "./model-tests.mjs"

// 512 claims with bounded history/evidence stay well under this.
const MAX_CLAIMS_BYTES = 4_194_304

export function modelTestClaimsFile() {
  return join(configDir(), "model-test-claims.json")
}

/**
 * Read and strictly validate the claim file. Absent reads as no
 * claims; corrupt/untrusted throws a precise code and the file is
 * left exactly as found.
 */
export function readModelTestClaims(file = modelTestClaimsFile(), { now } = {}) {
  const text = readBoundedLocalText(file, MAX_CLAIMS_BYTES, {
    unreadable: "MODEL_TEST_CLAIMS_UNREADABLE",
    tooLarge: "MODEL_TEST_CLAIM_INVALID",
    untrusted: "MODEL_TEST_CLAIMS_UNTRUSTED"
  })
  if (text === null) return []
  return parseClaims(text, { now })
}

/**
 * Persist claims merged with whatever is already on disk under the
 * single-writer lock: a concurrent MCP/DSH process's newer claim for
 * the same identity (later updatedAt) is never clobbered by a stale
 * in-memory list, and claims are never deleted by a merge. Returns
 * the merged list actually written.
 */
export async function persistModelTestClaims(
  claims, file = modelTestClaimsFile(), { now } = {}) {
  let merged = null
  try {
    await persistLocalJson(file, async () => {
      const byKeyId = new Map()
      for (const claim of readModelTestClaims(file, { now }))
        byKeyId.set(claim.keyId, claim)
      for (const claim of parseClaims(serializeClaims(claims, { now }), { now })) {
        const existing = byKeyId.get(claim.keyId)
        if (!existing
            || (claim.updatedAt ?? 0) >= (existing.updatedAt ?? 0))
          byKeyId.set(claim.keyId, claim)
      }
      merged = [...byKeyId.values()]
        .sort((a, b) => a.keyId.localeCompare(b.keyId))
      // serializeClaims enforces the claim-count bound before write.
      return serializeClaims(merged, { now }) + "\n"
    })
  } catch (error) {
    const code = String(error?.message || "").split(":", 1)[0]
    if (code === "MODEL_TEST_CLAIM_INVALID"
        || code === "MODEL_TEST_CLAIMS_UNTRUSTED"
        || code === "MODEL_TEST_CLAIMS_UNREADABLE") throw error
    if (code === "BROWSER_CONNECTIONS_BUSY")
      throw new Error("MODEL_TEST_CLAIMS_BUSY: another MaxRouter process is writing model-test claims; the claim stays in memory only and nothing was overwritten")
    if (code === "BROWSER_CONNECTIONS_UNTRUSTED")
      throw new Error("MODEL_TEST_CLAIMS_UNTRUSTED: the config directory is a symlink, owned by another user, or world-writable; nothing was written")
    throw new Error("MODEL_TEST_CLAIMS_UNAVAILABLE: check local directory permissions and disk space; the claim stays in memory only")
  }
  return merged
}
