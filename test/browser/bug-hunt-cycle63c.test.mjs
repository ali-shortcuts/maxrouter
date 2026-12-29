// Bug hunt cycle 63 fixer C regression (H62-5, H62-6, homoglyph
// router labels).
// H62-5: provider modelRecords rebuilt the scoped identity from
// fullName ?? name + kind only, dropping name/label/router/
// orchestratorChosen evidence beside it, so an Arena row rendering
// "Auto" (or carrying label:"Auto") advertised as a named
// tool-enabled model on an owner opt-in / L4 flags. Every
// label/flag field on the row and its identity/scope object now
// feeds the one identity mint; contradictory or malformed evidence
// drops the row fail-closed, honest router rows stay listed capped
// below the tool tier.
// H62-6: the claim store merged only the marker-failure latch on a
// stale put, so the stale snapshot's L4/L5 tiers resurrected over a
// later recorded marker failure (effectiveLevel/flags read L4 tool
// claim while the latch sat beside it). A stale put now never rolls
// the stored claim back, an uncleared latch caps tiers 4/5 in the
// store and in claim validation, and only a strictly later L4+
// pass clears it.
// Homoglyphs: Cyrillic/Greek look-alikes ("Аuto", "MaxRоuter",
// "Kimi-Мax") classified named/tool-eligible because detection
// folded NFKC/zero-width only. Detection now folds the same
// confusables duplicate detection already used; the raw label is
// never rewritten.
// Fixture evidence only; no live site is claimed.
import { describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { modelRecords } from "../../src/browser/provider.mjs"
import {
  arenaToolClaimEligible, classifyModelLabel, createModelIdentity
} from "../../src/browser/model-identity.mjs"
import {
  applyTierResult, createClaim, createClaimStore, createToolOptIn,
  effectiveLevel, markerFailedOf, modelTestCapabilityFlags
} from "../../src/browser/model-tests.mjs"

const NOW = Date.now()
const L4 = {
  level: 4, listed: true, selectable: true, answers: true,
  continues: true, toolMarker: true, codingLoop: false,
  toolCallClaim: true, codingAgentClaim: false,
  repairAssisted: false, expiresAt: NOW + 3_600_000
}
const arenaScope = { site: "arena", mode: "chat", modality: "text",
  provider: null, value: "opaque-1" }
const arenaId = createModelIdentity({ ...arenaScope, name: "GPT-5" }).id
const arenaRow = (extra = {}) => ({
  id: arenaId, name: "GPT-5", fullName: "GPT-5", tested: { ...L4 },
  identity: { ...arenaScope }, ...extra
})
const recordsOf = (row, accountId = null) => modelRecords(
  new Map([[row.id, row]]), "arena", NOW,
  [createToolOptIn({ modelId: arenaId, now: NOW - 1000 })], accountId)

describe("H62-5 provider keeps every router-label evidence field", () => {
  test("Auto in name/label/fullName beside a named field caps tools", () => {
    for (const extra of [
      { name: "Auto" },
      { label: "Auto" },
      { fullName: "Auto" },
      { name: "GPT-5", label: "MaxRouter" },
      { router: true },
      { orchestratorChosen: true },
      { identity: { ...arenaScope, name: "Auto", kind: "router",
        orchestratorChosen: true } },
      { identity: { ...arenaScope, label: "Auto" } }
    ]) {
      const records = recordsOf(arenaRow(extra))
      const record = records[arenaId]
      expect(record, JSON.stringify(extra)).toBeDefined()
      expect(record.kind, JSON.stringify(extra)).toBe("router")
      expect(record.orchestratorChosen).toBe(true)
      expect(record.tool_call).toBe(false)
      expect(record.capabilities.toolcall).toBe(false)
      expect(record.tested.level).toBe(3)
      expect(record.tested.toolCallClaim).toBe(false)
      expect(record.toolOptIn).toBeUndefined()
    }
    // The display name stays the exact site label.
    expect(recordsOf(arenaRow({ name: "Auto" }))[arenaId].name)
      .toBe("Auto")
  })

  test("contradictory or malformed evidence drops the row", () => {
    for (const extra of [
      { kind: "named", label: "Auto" },
      { kind: "named", name: "Auto" },
      { label: 42 },
      { fullName: { text: "Auto" } },
      { router: "true" },
      { orchestratorChosen: 1 },
      { identity: { ...arenaScope, router: "true" } }
    ]) expect(recordsOf(arenaRow(extra)), JSON.stringify(extra))
      .toEqual({})
  })

  test("account-bound router row mints ui3 capped, never tool-enabled", () => {
    const accountId = randomUUID()
    const records = recordsOf(arenaRow({ name: "Auto" }), accountId)
    const [record] = Object.values(records)
    expect(record).toBeDefined()
    expect(record.id).toStartWith("ui3-")
    expect(record.baseModelId).toBe(arenaId)
    expect(record.kind).toBe("router")
    expect(record.tool_call).toBe(false)
    expect(record.tested.level).toBe(3)
  })

  test("scopeless router-evidence row is capped on any site", () => {
    const records = modelRecords(new Map([["x", {
      id: "x", name: "GPT-5", label: "MaxRouter", tested: { ...L4 }
    }]]), "duckai", NOW, [])
    expect(records.x).toMatchObject({ kind: "router",
      orchestratorChosen: true, tool_call: false })
    expect(records.x.tested.level).toBe(3)
  })

  test("legit named Arena row keeps its tool claim", () => {
    const record = recordsOf(arenaRow({
      label: "GPT-5", kind: "named", router: false,
      orchestratorChosen: false
    }))[arenaId]
    expect(record).toMatchObject({ kind: "named", tool_call: true })
    expect(record.tested.level).toBe(4)
  })
})

describe("homoglyph router labels are never named/tool-eligible", () => {
  const spoofed = [
    "\u0410uto", "Aut\u043e", "\u0391uto", "MaxR\u043euter",
    "M\u0430xRouter", "FooR\u043euter", "R\u043euter",
    "Kimi-\u041cax", "Kimi-M\u0430x"
  ]
  test("classify, mint and eligibility all see the router", () => {
    for (const name of spoofed) {
      expect(classifyModelLabel({ site: "arena", name }).kind, name)
        .toBe("router")
      expect(arenaToolClaimEligible({ ...arenaScope, kind: "named",
        name }), name).toBe(false)
      expect(() => createModelIdentity({ ...arenaScope,
        value: "opaque-2", name, kind: "named" }), name)
        .toThrow(/INVALID_MODEL_IDENTITY.*router label/)
      expect(createModelIdentity({ ...arenaScope, value: "opaque-2",
        name }).kind, name).toBe("router")
    }
  })

  test("provider caps a homoglyph Auto row beside a named fullName", () => {
    const record = recordsOf(arenaRow({ name: "\u0410uto" }))[arenaId]
    expect(record).toMatchObject({ kind: "router", tool_call: false })
    expect(record.tested.level).toBe(3)
  })

  test("legit non-Latin and accented named labels stay named", () => {
    for (const name of ["\u0410\u0432\u0440\u043e\u0440\u0430",
      "\u039codel", "Caf\u00e9", "GPT-5 Mini"])
      expect(classifyModelLabel({ site: "arena", name }).kind, name)
        .toBe("named")
  })
})

describe("H62-6 stale claim-store write never resurrects L4", () => {
  const T0 = NOW - 60_000
  const claimKey = { site: "duckai", model: "ui2-" + "a".repeat(32),
    auth: "guest" }
  const claimThrough = (level, at) => {
    let claim = createClaim(claimKey, { now: T0 })
    for (let tier = 0; tier <= level; tier++)
      claim = applyTierResult(claim, { level: tier, status: "pass" },
        { now: at + tier * 1000 })
    return claim
  }
  const passClaim = () => claimThrough(4, T0)
  const failedClaim = () => applyTierResult(passClaim(),
    { level: 4, status: "fail",
      code: "MODEL_TEST_TOOL_MARKER_INVALID" }, { now: T0 + 10_000 })

  test("stale L4 snapshot put after the failure stays capped L3", () => {
    const store = createClaimStore([], { now: NOW })
    store.put(passClaim())
    store.put(failedClaim())
    expect(effectiveLevel(store.list()[0], NOW)).toBe(3)
    const returned = store.put(passClaim())
    const stored = store.list()[0]
    for (const claim of [returned, stored]) {
      expect(effectiveLevel(claim, NOW)).toBe(3)
      expect(markerFailedOf(claim, { now: NOW })).toBe(true)
      expect(claim.markerFailure).toEqual({
        at: T0 + 10_000, code: "MODEL_TEST_TOOL_MARKER_INVALID" })
      expect(claim.tiers["4"]).toBeUndefined()
      expect(modelTestCapabilityFlags(claim, { now: NOW }))
        .toMatchObject({ level: 3, toolMarker: false,
          toolCallClaim: false, failed: true })
    }
    // Duplicate seeding in either order converges the same way.
    for (const seed of [[passClaim(), failedClaim(), passClaim()],
      [failedClaim(), passClaim()]]) {
      const seeded = createClaimStore(seed, { now: NOW }).list()[0]
      expect(effectiveLevel(seeded, NOW)).toBe(3)
      expect(markerFailedOf(seeded, { now: NOW })).toBe(true)
    }
  })

  test("divergent branch refresh carrying old L4 is capped too", () => {
    const branch = applyTierResult(passClaim(),
      { level: 0, status: "pass" }, { now: T0 + 15_000 })
    const store = createClaimStore([failedClaim()], { now: NOW })
    store.put(branch)
    const stored = store.list()[0]
    expect(effectiveLevel(stored, NOW)).toBe(3)
    expect(markerFailedOf(stored, { now: NOW })).toBe(true)
    // The newer lower-tier refresh itself is kept, not rolled back.
    expect(stored.tiers["0"].at).toBe(T0 + 15_000)
    // And a later stale snapshot cannot roll that refresh back.
    store.put(passClaim())
    expect(store.list()[0].tiers["0"].at).toBe(T0 + 15_000)
    expect(store.list()[0].updatedAt).toBe(T0 + 15_000)
  })

  test("only a strictly later L4 pass clears; stale failure cannot undo it", () => {
    const cleared = applyTierResult(failedClaim(),
      { level: 4, status: "pass" }, { now: T0 + 15_000 })
    const store = createClaimStore([failedClaim()], { now: NOW })
    store.put(cleared)
    expect(effectiveLevel(store.list()[0], NOW)).toBe(4)
    expect(markerFailedOf(store.list()[0], { now: NOW })).toBe(false)
    store.put(failedClaim())
    expect(effectiveLevel(store.list()[0], NOW)).toBe(4)
    expect(store.list()[0].markerFailure).toBeNull()
    // Same-instant pass/failure ordering is unprovable: fail closed.
    const sameInstant = applyTierResult(failedClaim(),
      { level: 4, status: "pass" }, { now: T0 + 10_000 })
    const strict = createClaimStore([failedClaim()], { now: NOW })
    strict.put(sameInstant)
    expect(effectiveLevel(strict.list()[0], NOW)).toBe(3)
    expect(markerFailedOf(strict.list()[0], { now: NOW })).toBe(true)
  })

  test("an inconsistent claim carrying both latch and L4 reads capped", () => {
    const inconsistent = { ...passClaim(),
      markerFailure: { at: T0 + 10_000,
        code: "MODEL_TEST_TOOL_MARKER_INVALID" } }
    expect(effectiveLevel(inconsistent, NOW)).toBe(3)
    expect(markerFailedOf(inconsistent, { now: NOW })).toBe(true)
    expect(modelTestCapabilityFlags(inconsistent, { now: NOW }))
      .toMatchObject({ level: 3, toolCallClaim: false, failed: true })
    // A latch older than the recorded L4 pass is cleared history.
    const cleared = { ...claimThrough(4, T0 + 20_000),
      markerFailure: { at: T0 + 10_000,
        code: "MODEL_TEST_TOOL_MARKER_INVALID" } }
    expect(effectiveLevel(cleared, NOW)).toBe(4)
    expect(markerFailedOf(cleared, { now: NOW })).toBe(false)
    expect(createClaimStore([cleared], { now: NOW }).list()[0]
      .markerFailure).toBeNull()
  })
})
