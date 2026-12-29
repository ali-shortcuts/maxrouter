// Bug hunt cycle 54 lane C regression (H53-3, runtime): the
// model-test L0 probe fabricated selectable:true/locked:false for
// every catalogue row, so a Listed claim could mint from invented
// state. The probe now passes row evidence through faithfully and
// reports null (unknown/unproven) where discovery stamped none;
// locked/disabled rows are proven not selectable. Discovery stamps
// evidence only where classification proved it (ui catalogue,
// DeepSeek toggles, enabled Arena picker rows with locked unread).
// Synthetic stub surfaces only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  createClaim, effectiveLevel, runModelTestTier
} from "../../src/browser/model-tests.mjs"
import { deepSeekCatalogueRows } from "../../src/browser/deepseek-driver.mjs"

const T0 = Date.parse("2026-12-26T12:00:00.000Z")

async function probeListing(rows) {
  const runtime = new BrowserRuntime("gemma")
  try {
    runtime.models = async () => {
      const models = new Map(rows.map((row) => [row.id, row]))
      models.catalogue = { complete: true }
      return models
    }
    runtime.verifyModelTestAuth = async (profile, key) => key.auth
    const probe = await runtime.modelTestProbe("p1")
    return await probe.listModels(
      { site: "gemma", model: rows[0].id, auth: "guest" })
  } finally { await runtime.dispose() }
}

describe("H53-3 L0 probe never fabricates selectable/locked", () => {
  test("rows without evidence report unknown, not true/false", async () => {
    const listing = await probeListing([
      { id: "m-bare" },
      { id: "m-stringy", selectable: "true", locked: "false" },
      { id: "m-partial", locked: false }
    ])
    expect(listing.models).toEqual([
      { model: "m-bare", selectable: null, locked: null },
      { model: "m-stringy", selectable: null, locked: null },
      { model: "m-partial", selectable: null, locked: false }
    ])
    expect(listing.completenessProof).toBe(true)
    expect(listing.dispatchCount).toBe(0)
  })

  test("rows with evidence pass through faithfully", async () => {
    const listing = await probeListing([
      { id: "m-open", selectable: true, locked: false },
      { id: "m-arena", selectable: true, locked: null },
      { id: "m-off", selectable: false, locked: false }
    ])
    expect(listing.models).toEqual([
      { model: "m-open", selectable: true, locked: false },
      { model: "m-arena", selectable: true, locked: null },
      { model: "m-off", selectable: false, locked: false }
    ])
  })

  test("locked or disabled row is never reported selectable", async () => {
    const listing = await probeListing([
      { id: "m-locked", selectable: true, locked: true },
      { id: "m-disabled", selectable: true, locked: false, disabled: true },
      { id: "m-locked-bare", locked: true }
    ])
    expect(listing.models).toEqual([
      { model: "m-locked", selectable: false, locked: true },
      { model: "m-disabled", selectable: false, locked: false },
      { model: "m-locked-bare", selectable: false, locked: true }
    ])
  })

  test("DeepSeek catalogue rows carry their proven stamp", () => {
    for (const row of deepSeekCatalogueRows().values()) {
      expect(row.selectable).toBe(true)
      expect(row.locked).toBe(false)
    }
  })

  test("L0 consumer: unknown selectability fails precise, never mints", async () => {
    const key = { site: "duckai", mode: "Chat", modality: "Text",
      provider: null, model: "ui-model-a", auth: "guest" }
    const listing = (row) => ({
      listModels: async () => ({ models: [row],
        completenessProof: true, checkedUnchanged: true, dispatchCount: 0 })
    })
    const unknown = await runModelTestTier({
      claim: createClaim(key, { now: T0 }), level: 0, now: T0,
      probe: listing({ model: "ui-model-a", selectable: null, locked: null })
    })
    expect(unknown.status).toBe("fail")
    expect(unknown.code).toBe("MODEL_TEST_LISTED_SELECTABILITY_UNPROVEN")
    expect(effectiveLevel(unknown.claim, T0)).toBe(-1)

    const provenOff = await runModelTestTier({
      claim: createClaim(key, { now: T0 }), level: 0, now: T0,
      probe: listing({ model: "ui-model-a", selectable: false, locked: false })
    })
    expect(provenOff.code).toBe("MODEL_TEST_LISTED_NOT_SELECTABLE")

    const locked = await runModelTestTier({
      claim: createClaim(key, { now: T0 }), level: 0, now: T0,
      probe: listing({ model: "ui-model-a", selectable: false, locked: true })
    })
    expect(locked.code).toBe("MODEL_TEST_LISTED_LOCKED")

    const proven = await runModelTestTier({
      claim: createClaim(key, { now: T0 }), level: 0, now: T0,
      probe: listing({ model: "ui-model-a", selectable: true, locked: false })
    })
    expect(proven.status).toBe("pass")
    expect(effectiveLevel(proven.claim, T0)).toBe(0)
  })
})
