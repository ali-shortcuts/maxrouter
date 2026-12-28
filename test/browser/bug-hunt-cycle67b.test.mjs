// Bug hunt cycle 67 fixer B regression (H66-2).
// H66-2: durable claim persist merged by whole-claim replace on
// updatedAt, bypassing the in-memory claim-store latch merge
// (H56-3/H62-6). A divergent process holding a pre-failure snapshot
// could refresh a lower tier (later updatedAt) and persist its whole
// list, erasing a marker failure another process had durably
// recorded and resurrecting the superseded L4/L5 tiers as a live
// tool claim. Persist now merges through the claim store's own put:
// an uncleared latch caps tiers 4/5 on disk exactly as in memory,
// and only an L4 pass recorded strictly after the failure clears it.
// Fixture evidence only; no live site is claimed.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  persistModelTestClaims, readModelTestClaims
} from "../../src/browser/claim-store.mjs"
import {
  applyTierResult, createClaim, effectiveLevel, markerFailedOf,
  modelTestCapabilityFlags
} from "../../src/browser/model-tests.mjs"

const T0 = Date.now() - 60_000
const NOW = T0 + 30_000
const claimKey = { site: "duckai", model: "ui2-" + "a".repeat(32),
  auth: "guest" }
const claimThrough = (level, at = T0, key = claimKey) => {
  let claim = createClaim(key, { now: T0 })
  for (let tier = 0; tier <= level; tier++)
    claim = applyTierResult(claim, { level: tier, status: "pass" },
      { now: at + tier * 1000 })
  return claim
}
const failedClaim = () => applyTierResult(claimThrough(5),
  { level: 4, status: "fail", code: "MODEL_TEST_TOOL_MARKER_INVALID" },
  { now: T0 + 10_000 })

async function withClaimsFile(run) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c67b-"))
  try {
    return await run(join(root, "model-test-claims.json"))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const expectCapped = (claim) => {
  expect(effectiveLevel(claim, NOW)).toBe(3)
  expect(markerFailedOf(claim, { now: NOW })).toBe(true)
  expect(claim.markerFailure).toEqual({
    at: T0 + 10_000, code: "MODEL_TEST_TOOL_MARKER_INVALID" })
  expect(claim.tiers["4"]).toBeUndefined()
  expect(claim.tiers["5"]).toBeUndefined()
  expect(modelTestCapabilityFlags(claim, { now: NOW }))
    .toMatchObject({ level: 3, toolMarker: false,
      toolCallClaim: false, codingAgentClaim: false, failed: true })
}

describe("H66-2 durable claim persist never resurrects L4", () => {
  test("divergent lower-tier refresh persist stays capped L3", async () => {
    await withClaimsFile(async (file) => {
      await persistModelTestClaims([failedClaim()], file, { now: NOW })
      expectCapped(readModelTestClaims(file, { now: NOW })[0])
      // The proven shape: a pre-failure snapshot whose L0 refresh
      // carries a later updatedAt than the recorded failure.
      const branch = applyTierResult(claimThrough(5),
        { level: 0, status: "pass" }, { now: T0 + 15_000 })
      const merged = await persistModelTestClaims([branch], file,
        { now: NOW })
      expectCapped(merged[0])
      const stored = readModelTestClaims(file, { now: NOW })[0]
      expectCapped(stored)
      // The newer lower-tier refresh itself is kept, not rolled back.
      expect(stored.tiers["0"].at).toBe(T0 + 15_000)
      // Repeated stale persists never resurrect it either.
      await persistModelTestClaims([claimThrough(5)], file, { now: NOW })
      await persistModelTestClaims([branch], file, { now: NOW })
      expectCapped(readModelTestClaims(file, { now: NOW })[0])
    })
  })

  test("stale snapshot and failure-over-pass persists cap on disk",
    async () => {
      await withClaimsFile(async (file) => {
        await persistModelTestClaims([claimThrough(4)], file, { now: NOW })
        expect(effectiveLevel(
          readModelTestClaims(file, { now: NOW })[0], NOW)).toBe(4)
        // A later recorded failure caps the durable claim...
        const other = claimThrough(2, T0,
          { ...claimKey, model: "ui2-" + "b".repeat(32) })
        await persistModelTestClaims([failedClaim(), other], file,
          { now: NOW })
        const stored = readModelTestClaims(file, { now: NOW })
        expect(stored).toHaveLength(2)
        expectCapped(stored.find(
          (claim) => claim.key.model === claimKey.model))
        // ...and a merge never deletes the other identity's claim.
        expect(stored.find((claim) => claim.key.model !== claimKey.model)
          .tiers["2"]).toBeDefined()
        // An older pre-failure snapshot cannot undo the cap.
        await persistModelTestClaims([claimThrough(4)], file, { now: NOW })
        expectCapped(readModelTestClaims(file, { now: NOW }).find(
          (claim) => claim.key.model === claimKey.model))
      })
    })

  test("only a strictly later L4 pass clears the durable latch",
    async () => {
      await withClaimsFile(async (file) => {
        await persistModelTestClaims([failedClaim()], file, { now: NOW })
        // Same-instant pass/failure ordering is unprovable: the
        // durable claim stays capped until a strictly later pass.
        const sameInstant = applyTierResult(failedClaim(),
          { level: 4, status: "pass" }, { now: T0 + 10_000 })
        await persistModelTestClaims([sameInstant], file, { now: NOW })
        expectCapped(readModelTestClaims(file, { now: NOW })[0])
        const cleared = applyTierResult(failedClaim(),
          { level: 4, status: "pass" }, { now: T0 + 15_000 })
        await persistModelTestClaims([cleared], file, { now: NOW })
        const stored = readModelTestClaims(file, { now: NOW })[0]
        expect(effectiveLevel(stored, NOW)).toBe(4)
        expect(markerFailedOf(stored, { now: NOW })).toBe(false)
        expect(stored.markerFailure).toBeNull()
        // A stale failure snapshot cannot re-latch it afterwards.
        await persistModelTestClaims([failedClaim()], file, { now: NOW })
        const after = readModelTestClaims(file, { now: NOW })[0]
        expect(effectiveLevel(after, NOW)).toBe(4)
        expect(after.markerFailure).toBeNull()
      })
    })
})
