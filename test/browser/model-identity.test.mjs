import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import {
  MODEL_IDENTITY_VERSION, KNOWN_SITE_IDS, LOCKED_MARKER_VOCABULARY,
  createModelIdentity, modelIdFor, modelScopeKey, parseModelIdentityId,
  validateModelIdentity, classifyModelId, isLegacyModelId, legacyModelId,
  matchesLegacyModelId, migrateLegacyModelId, isLockedMarkerText,
  classifyCatalogueRow, assessCatalogueCompleteness,
  classifyModelLabel, annotateCatalogueRows
} from "../../src/browser/model-identity.mjs"

// Lane N fixture proof: scoped versioned model identity (the legacy
// ui-<hash(value)> collides across Arena Chat/Code and G4F providers)
// plus a catalogue completeness assessor that marks partial catalogues
// explicitly instead of silently advertising them as complete.
// Pure functions only: no browser, no website traffic, no invented models.

const arenaChat = { site: "arena", mode: "Chat", modality: "Text", value: "model-x" }
const arenaCode = { site: "arena", mode: "Chat", modality: "Code", value: "model-x" }
const g4fA = { site: "g4f", mode: "Chat", provider: "provider-a", value: "model-x" }
const g4fB = { site: "g4f", mode: "Chat", provider: "provider-b", value: "model-x" }
const row = (value, name = value, extra = {}) => ({ value, name, ...extra })
const codes = (result) => result.reasons.map((reason) => reason.code)

test("scoped identity differs across site, mode, modality and provider for the same UI value", () => {
  const ids = new Set([
    modelIdFor(arenaChat), modelIdFor(arenaCode),
    modelIdFor({ site: "arena", mode: "Side-by-Side", modality: "Text", value: "model-x" }),
    modelIdFor({ ...arenaChat, site: "duckai" }),
    modelIdFor(g4fA), modelIdFor(g4fB)
  ])
  expect(ids.size).toBe(6)
  // Provider dimension is site-closed: provider-less G4F and
  // invented providers elsewhere never mint an identity.
  expect(() => modelIdFor({ ...g4fA, provider: null }))
    .toThrow(/INVALID_MODEL_IDENTITY/)
  expect(modelIdFor({ site: "arena", mode: "Side-by-Side",
    modality: "Text", provider: "slot-a", value: "model-x" }))
    .not.toBe(modelIdFor({ site: "arena", mode: "Side-by-Side",
      modality: "Text", provider: "slot-b", value: "model-x" }))
})

test("scoped identity is stable within scope and carries a versioned prefix", () => {
  expect(MODEL_IDENTITY_VERSION).toBe(2)
  const first = modelIdFor(arenaChat)
  expect(first).toMatch(/^ui2-[0-9a-f]{32}$/)
  expect(modelIdFor({ ...arenaChat })).toBe(first)
  // Mode/modality are labels: case and spacing do not re-identify.
  expect(modelIdFor({ ...arenaChat, mode: " chat ", modality: "TEXT" })).toBe(first)
  // Aliases used by existing callers resolve to the same identity.
  expect(modelIdFor({ siteId: "arena", mode: "Chat", modality: "Text", uiValue: "model-x" })).toBe(first)
  expect(modelIdFor({ site: "g4f", mode: "Chat", providerValue: "provider-a", value: "model-x" }))
    .toBe(modelIdFor(g4fA))
  // Absent and empty optional dimensions are the same scope.
  expect(modelIdFor({ site: "duckai", value: "v" }))
    .toBe(modelIdFor({ site: "duckai", mode: null, modality: "", provider: undefined, value: "v" }))
})

test("field boundaries cannot be forged by separator tricks in scope fields", () => {
  // Arena scope is a closed taxonomy: forged/unscoped sections throw.
  expect(() => modelIdFor({ site: "arena", mode: "Chat|Text", value: "v" }))
    .toThrow(/INVALID_MODEL_IDENTITY/)
  expect(() => modelIdFor({ site: "arena", value: "v" }))
    .toThrow(/INVALID_MODEL_IDENTITY/)
  expect(modelIdFor({ site: "g4f", provider: "a", value: "b|c" }))
    .not.toBe(modelIdFor({ site: "g4f", provider: "a|b", value: "c" }))
  // The UI value is exact: case and surrounding space are identity.
  expect(modelIdFor({ site: "duckai", value: "Model-X" }))
    .not.toBe(modelIdFor({ site: "duckai", value: "model-x" }))
  expect(modelIdFor({ site: "duckai", value: " model-x" }))
    .not.toBe(modelIdFor({ site: "duckai", value: "model-x" }))
})

test("identity object round-trips through parse and validate", () => {
  const identity = createModelIdentity(g4fA)
  expect(identity).toEqual({
    version: 2, id: modelIdFor(g4fA), site: "g4f", mode: "chat",
    modality: null, provider: "provider-a", value: "model-x", name: null,
    kind: "named", orchestratorChosen: false
  })
  expect(Object.isFrozen(identity)).toBe(true)
  expect(parseModelIdentityId(identity.id)).toEqual({
    version: 2, kind: "scoped", digest: identity.id.slice(4)
  })
  expect(validateModelIdentity(identity)).toBe(true)
  // Tampering with any scope field or the id fails validation.
  expect(validateModelIdentity({ ...identity, provider: "provider-b" })).toBe(false)
  expect(validateModelIdentity({ ...identity, value: "model-y" })).toBe(false)
  expect(validateModelIdentity({ ...identity, id: modelIdFor(g4fB) })).toBe(false)
  expect(validateModelIdentity({ ...identity, version: 1 })).toBe(false)
  expect(validateModelIdentity(null)).toBe(false)
  expect(validateModelIdentity({ id: identity.id })).toBe(false)
})

test("scope key groups one catalogue without the model value", () => {
  expect(modelScopeKey(arenaChat)).toBe(modelScopeKey({ ...arenaChat, value: "other" }))
  expect(modelScopeKey(arenaChat)).not.toBe(modelScopeKey(arenaCode))
  expect(modelScopeKey(g4fA)).not.toBe(modelScopeKey(g4fB))
})

test("identity creation fails closed on unknown sites and invalid values", () => {
  expect([...KNOWN_SITE_IDS].sort()).toEqual(
    ["arena", "askai", "deepseek", "duckai", "g4f", "gemma", "infinall", "t3-chat"])
  for (const bad of [
    { site: "ninth-site", value: "v" }, { site: "", value: "v" },
    { value: "v" }, { site: "duckai" }, { site: "duckai", value: "" },
    { site: "duckai", value: "   " }, { site: "duckai", value: 42 },
    { site: "duckai", value: "x".repeat(257) },
    { site: "duckai", value: "a\0b" },
    { site: "duckai", mode: 7, value: "v" },
    { site: "duckai", provider: "p".repeat(129), value: "v" },
    { site: "duckai", siteId: "gemma", value: "v" },
    null, "duckai", []
  ]) expect(() => createModelIdentity(bad)).toThrow(/INVALID_MODEL_IDENTITY/)
})

test("legacy ui-<hash(value)> ids are recognised and migratable, never confused with v2", () => {
  const legacy = `ui-${createHash("sha256").update("model-x").digest("hex").slice(0, 32)}`
  expect(legacyModelId("model-x")).toBe(legacy)
  expect(isLegacyModelId(legacy)).toBe(true)
  expect(classifyModelId(legacy)).toBe("legacy-v1")
  expect(parseModelIdentityId(legacy)).toEqual({ version: 1, kind: "legacy", digest: legacy.slice(3) })
  const scoped = modelIdFor(arenaChat)
  expect(isLegacyModelId(scoped)).toBe(false)
  expect(classifyModelId(scoped)).toBe("scoped-v2")
  // Migration only when the legacy id really encodes this scope's value.
  expect(matchesLegacyModelId(legacy, "model-x")).toBe(true)
  expect(matchesLegacyModelId(legacy, "model-y")).toBe(false)
  expect(migrateLegacyModelId(legacy, arenaChat)).toBe(scoped)
  expect(migrateLegacyModelId(legacy, arenaCode)).toBe(modelIdFor(arenaCode))
  expect(() => migrateLegacyModelId(legacy, { ...arenaChat, value: "model-y" }))
    .toThrow(/LEGACY_MODEL_ID_MISMATCH/)
  expect(() => migrateLegacyModelId(scoped, arenaChat)).toThrow(/LEGACY_MODEL_ID_MISMATCH/)
})

test("malformed ids parse to null and classify as invalid", () => {
  for (const bad of ["", "ui-", "ui2-", "ui-xyz", `ui2-${"g".repeat(32)}`,
    `ui-${"a".repeat(31)}`, `ui2-${"a".repeat(33)}`, `UI2-${"a".repeat(32)}`,
    "current", null, undefined, 42, {}]) {
    expect(parseModelIdentityId(bad)).toBeNull()
    expect(classifyModelId(bad)).toBe("invalid")
    expect(isLegacyModelId(bad)).toBe(false)
  }
})

test("locked marker vocabulary matches badge labels, never model names", () => {
  for (const badge of ["Pro", "Plus", "Premium", "Locked", "Paywall", "Subscribe",
    "Sign in", "Upgrade", "Pro only", "Upgrade to Pro", "Members only", "🔒 Locked"])
    expect(isLockedMarkerText(badge)).toBe(true)
  for (const notBadge of ["", "New", "Fast", "Preview", "Free", null, 42])
    expect(isLockedMarkerText(notBadge)).toBe(false)
  expect(LOCKED_MARKER_VOCABULARY).toContain("pro")
  // A model literally named with a tier word is not a locked row:
  // only explicit badge/marker fields are inspected.
  expect(classifyCatalogueRow(row("v1", "Search Pro"))).toBe("selectable")
  expect(classifyCatalogueRow(row("v2", "Upgrade Preview"))).toBe("selectable")
  expect(classifyCatalogueRow(row("v3", "Model", { badges: ["Pro"] }))).toBe("locked")
  expect(classifyCatalogueRow(row("v4", "Model", { locked: true }))).toBe("locked")
  expect(classifyCatalogueRow(row("v5", "Model", { dataLocked: "true" }))).toBe("locked")
  expect(classifyCatalogueRow(row("v6", "Model", { badges: ["Upgrade"] }))).toBe("upgrade")
  expect(classifyCatalogueRow(row("v7", "Model", { disabled: true }))).toBe("disabled")
  expect(classifyCatalogueRow(row("v8", "Model", { ariaDisabled: true }))).toBe("disabled")
  expect(classifyCatalogueRow({ value: "", name: "Pick a model", disabled: true })).toBe("disabled")
  expect(classifyCatalogueRow({ value: "x".repeat(257), name: "Long" })).toBe("invalid")
  expect(classifyCatalogueRow({ value: "v", name: "  " })).toBe("invalid")
  expect(classifyCatalogueRow(null)).toBe("invalid")
})

test("a stable, fully parsed catalogue is complete with honest counts", () => {
  const rawRows = [row("a", "Alpha"), row("b", "Beta"),
    row("c", "Gamma", { disabled: true }), row("d", "Delta", { badges: ["Upgrade"] })]
  const result = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a", "Alpha"), row("b", "Beta")],
    secondReadRows: rawRows.map((entry) => ({ ...entry }))
  })
  expect(result.status).toBe("complete")
  expect(result.complete).toBe(true)
  expect(result.reasons).toEqual([])
  expect(result.counts).toMatchObject({
    raw: 4, parsed: 2, selectable: 2, disabled: 1, upgrade: 1,
    locked: 0, invalid: 0, skipped: 0, distinctSelectable: 2
  })
})

test("silently skipped invalid and over-long rows mark the catalogue partial", () => {
  const rawRows = [row("a", "Alpha"), { value: "x".repeat(257), name: "Too long" },
    { value: null, name: "No value" }, { value: "b", name: "" }, row("c", "Gamma")]
  const result = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a", "Alpha"), row("c", "Gamma")], secondReadRows: rawRows
  })
  expect(result.status).toBe("partial")
  expect(codes(result)).toContain("skipped-invalid-rows")
  expect(result.counts.invalid).toBe(3)
  expect(result.counts.skipped).toBe(3)
  // Reasons carry codes and counts only, never raw row text.
  expect(JSON.stringify(result.reasons)).not.toContain("Too long")
})

test("a selectable row missing from the parsed list is a skipped row, not completeness", () => {
  const rawRows = [row("a"), row("b"), row("c")]
  const result = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a"), row("b")], secondReadRows: rawRows
  })
  expect(result.status).toBe("partial")
  expect(codes(result)).toContain("skipped-selectable-rows")
  expect(result.counts.skipped).toBe(1)
})

test("lazy-menu instability between two reads marks the catalogue partial", () => {
  const first = [row("a"), row("b")]
  const second = [row("a"), row("b"), row("c")]
  const grown = assessCatalogueCompleteness({
    rawRows: first, parsedRows: first, secondReadRows: second
  })
  expect(grown.status).toBe("partial")
  expect(codes(grown)).toContain("unstable-reads")
  expect(grown.counts.unstableAdded).toBe(1)
  const shrunk = assessCatalogueCompleteness({
    rawRows: second, parsedRows: second, secondReadRows: first
  })
  expect(codes(shrunk)).toContain("unstable-reads")
  expect(shrunk.counts.unstableRemoved).toBe(1)
  // Without a second read, stability is unproven unless the caller
  // explicitly waives the proof.
  const unproven = assessCatalogueCompleteness({ rawRows: first, parsedRows: first })
  expect(unproven.status).toBe("partial")
  expect(codes(unproven)).toContain("stability-not-proven")
  const waived = assessCatalogueCompleteness({
    rawRows: first, parsedRows: first, requireStabilityProof: false
  })
  expect(waived.status).toBe("complete")
})

test("virtualization math excludes disabled, upgrade and duplicate rows from the target", () => {
  // aria-setsize counts every position, including filtered rows. The
  // selectable target is setsize minus observed non-selectable rows;
  // demanding parsed == setsize (the old raw-text comparison) is wrong.
  const rawRows = [row("a"), row("b"), row("c", "c", { disabled: true }),
    row("d", "d", { badges: ["Upgrade"] }), row("e", "e", { badges: ["Pro"] })]
  const result = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a"), row("b")], secondReadRows: rawRows, setSize: 5
  })
  expect(result.status).toBe("complete")
  expect(result.counts).toMatchObject({ setSize: 5, expectedSelectable: 2, missingFromSetSize: 0 })
  // Positions never observed could hide selectable models: partial.
  const truncated = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a"), row("b")], secondReadRows: rawRows, setSize: 9
  })
  expect(truncated.status).toBe("partial")
  expect(codes(truncated)).toContain("virtualized-incomplete")
  expect(truncated.counts.missingFromSetSize).toBe(4)
  // More observed rows than setsize is inconsistent evidence.
  const inconsistent = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a"), row("b")], secondReadRows: rawRows, setSize: 3
  })
  expect(codes(inconsistent)).toContain("virtualization-count-inconsistent")
  const invalid = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a"), row("b")], secondReadRows: rawRows, setSize: "many"
  })
  expect(codes(invalid)).toContain("invalid-setsize")
})

test("setSize proof counts distinct positions; duplicates neither fill nor inflate", () => {
  // Three copies of one row are one observed position, not three:
  // the other two aria-setsize positions may hide selectable models.
  const copies = [row("a", "Alpha"), row("a", "Alpha"), row("a", "Alpha")]
  const filled = assessCatalogueCompleteness({
    rawRows: copies, parsedRows: [row("a", "Alpha")],
    secondReadRows: copies, setSize: 3, allowExactDuplicates: true
  })
  expect(filled.status).toBe("partial")
  expect(codes(filled)).toContain("virtualized-incomplete")
  expect(filled.counts).toMatchObject({
    setSize: 3, expectedSelectable: 3, missingFromSetSize: 2, distinctSelectable: 1
  })
  // Exact duplicates also do not inflate past setSize: a native
  // Popular/All repeat over two real positions is complete.
  const native = [row("a", "Alpha"), row("a", "Alpha"), row("b", "Beta")]
  const complete = assessCatalogueCompleteness({
    rawRows: native, parsedRows: [row("a", "Alpha"), row("b", "Beta")],
    secondReadRows: native, setSize: 2, allowExactDuplicates: true
  })
  expect(complete.status).toBe("complete")
  expect(complete.counts.missingFromSetSize).toBe(0)
  // Duplicate non-selectable rows cannot fill positions either.
  const lockedCopies = [row("a", "Alpha"),
    row("x", "Xray", { badges: ["Pro"] }), row("x", "Xray", { badges: ["Pro"] })]
  const lockedFilled = assessCatalogueCompleteness({
    rawRows: lockedCopies, parsedRows: [row("a", "Alpha")],
    secondReadRows: lockedCopies, setSize: 3, allowExactDuplicates: true
  })
  expect(lockedFilled.status).toBe("partial")
  expect(codes(lockedFilled)).toContain("virtualized-incomplete")
  expect(lockedFilled.counts).toMatchObject({
    expectedSelectable: 2, missingFromSetSize: 1
  })
  // More distinct positions than setSize is inconsistent evidence,
  // counted in distinct positions.
  const over = [row("a"), row("a"), row("b"), row("c")]
  const inconsistent = assessCatalogueCompleteness({
    rawRows: over, parsedRows: [row("a"), row("b"), row("c")],
    secondReadRows: over, setSize: 2, allowExactDuplicates: true
  })
  expect(codes(inconsistent)).toContain("virtualization-count-inconsistent")
  expect(inconsistent.reasons.find(
    (reason) => reason.code === "virtualization-count-inconsistent").count).toBe(1)
})

test("locked-but-not-disabled rows leaking into the parsed list mark partial", () => {
  const rawRows = [row("a", "Alpha"), row("b", "Beta", { badges: ["Pro"] }),
    row("c", "Gamma", { badges: ["Locked"] }), row("d", "Delta", { disabled: true })]
  const leaked = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a", "Alpha"), row("b", "Beta")], secondReadRows: rawRows
  })
  expect(leaked.status).toBe("partial")
  expect(codes(leaked)).toContain("locked-row-listed")
  expect(leaked.counts).toMatchObject({ locked: 2, leakedLocked: 1 })
  const disabledLeak = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a", "Alpha"), row("d", "Delta")], secondReadRows: rawRows
  })
  expect(codes(disabledLeak)).toContain("disabled-row-listed")
  // Correctly excluding locked rows is complete, not partial.
  const excluded = assessCatalogueCompleteness({
    rawRows, parsedRows: [row("a", "Alpha")], secondReadRows: rawRows
  })
  expect(excluded.status).toBe("complete")
  expect(excluded.counts.locked).toBe(2)
  // Reviewed per-site vocabulary can be added, never silently widened.
  const custom = [row("a"), row("b", "b", { badges: ["Team plan"] })]
  expect(assessCatalogueCompleteness({
    rawRows: custom, parsedRows: custom, secondReadRows: custom
  }).status).toBe("complete")
  expect(codes(assessCatalogueCompleteness({
    rawRows: custom, parsedRows: custom, secondReadRows: custom,
    lockedMarkers: ["team plan"]
  }))).toContain("locked-row-listed")
})

test("duplicates: exact native repeats may be allowed, conflicts never are", () => {
  const exact = [row("a", "Alpha"), row("a", "Alpha"), row("b", "Beta")]
  const strict = assessCatalogueCompleteness({
    rawRows: exact, parsedRows: [row("a", "Alpha"), row("b", "Beta")], secondReadRows: exact
  })
  expect(strict.status).toBe("partial")
  expect(codes(strict)).toContain("duplicate-rows")
  const native = assessCatalogueCompleteness({
    rawRows: exact, parsedRows: [row("a", "Alpha"), row("b", "Beta")],
    secondReadRows: exact, allowExactDuplicates: true
  })
  expect(native.status).toBe("complete")
  expect(native.counts.exactDuplicates).toBe(1)
  const conflict = [row("a", "Alpha"), row("a", "Alpha Prime")]
  const conflicted = assessCatalogueCompleteness({
    rawRows: conflict, parsedRows: [row("a", "Alpha")],
    secondReadRows: conflict, allowExactDuplicates: true
  })
  expect(conflicted.status).toBe("partial")
  expect(codes(conflicted)).toContain("duplicate-value-conflict")
  const parsedDup = assessCatalogueCompleteness({
    rawRows: [row("a")], parsedRows: [row("a"), row("a")], secondReadRows: [row("a")]
  })
  expect(codes(parsedDup)).toContain("duplicate-parsed-rows")
})

test("parsed rows with no raw evidence, empty catalogues and bad input fail closed", () => {
  const invented = assessCatalogueCompleteness({
    rawRows: [row("a")], parsedRows: [row("a"), row("ghost")], secondReadRows: [row("a")]
  })
  expect(invented.status).toBe("partial")
  expect(codes(invented)).toContain("parsed-row-not-in-raw")
  const empty = assessCatalogueCompleteness({ rawRows: [], parsedRows: [], secondReadRows: [] })
  expect(empty.status).toBe("partial")
  expect(codes(empty)).toContain("empty-catalogue")
  for (const bad of [null, {}, { rawRows: "x", parsedRows: [] },
    { rawRows: [], parsedRows: null }, { rawRows: [row("a")], parsedRows: [null] }]) {
    const result = assessCatalogueCompleteness(bad)
    expect(result.status).toBe("partial")
    expect(result.complete).toBe(false)
    expect(result.reasons.length).toBeGreaterThan(0)
  }
})

test("text-identity catalogues can require unique visible names", () => {
  const rawRows = [row("Alpha full text", "Alpha"), row("Alpha other text", "Alpha")]
  const relaxed = assessCatalogueCompleteness({
    rawRows, parsedRows: rawRows, secondReadRows: rawRows
  })
  expect(relaxed.status).toBe("complete")
  const strict = assessCatalogueCompleteness({
    rawRows, parsedRows: rawRows, secondReadRows: rawRows, requireUniqueNames: true
  })
  expect(strict.status).toBe("partial")
  expect(codes(strict)).toContain("duplicate-visible-names")
})

test("router labels are listed and scoped, flagged orchestrator-chosen, never named backends", () => {
  // MaxRouter is a selectable UI label: it gets a scoped identity like
  // any row, but its kind is router and no backend model is claimed.
  const identity = createModelIdentity({
    site: "arena", mode: "Chat", modality: "Text", value: "MaxRouter", name: "MaxRouter"
  })
  expect(identity.kind).toBe("router")
  expect(identity.orchestratorChosen).toBe(true)
  expect(identity.id).toBe(modelIdFor({
    site: "arena", mode: "Chat", modality: "Text", value: "MaxRouter"
  }))
  expect(validateModelIdentity(identity)).toBe(true)
  expect(validateModelIdentity({ ...identity, kind: "named", orchestratorChosen: false })).toBe(false)
  // Opaque UI value plus a router display label is still a router.
  expect(createModelIdentity({ site: "arena", mode: "Chat", modality: "Text", value: "opaque-1", name: "MaxRouter" }).kind)
    .toBe("router")
  // Explicit reviewed router flag wins; explicit "named" cannot
  // override a router label into a claimed backend model.
  expect(createModelIdentity({ site: "arena", mode: "Chat", modality: "Text", value: "opaque-2", kind: "router" }).orchestratorChosen).toBe(true)
  expect(() => createModelIdentity({ site: "arena", mode: "Chat", modality: "Text", value: "MaxRouter", kind: "named" }))
    .toThrow(/INVALID_MODEL_IDENTITY/)
  expect(classifyModelLabel("MaxRouter")).toEqual({
    kind: "router", orchestratorChosen: true, backendModelKnown: false
  })
  expect(classifyModelLabel({ value: "v", name: "Some Router" }).kind).toBe("router")
  expect(classifyModelLabel({ value: "v", name: "Alpha", router: true }).kind).toBe("router")
  // A visible named label still never proves a backend model.
  expect(classifyModelLabel("Alpha")).toEqual({
    kind: "named", orchestratorChosen: false, backendModelKnown: false
  })
  // Annotation preserves listing while flagging router rows.
  const annotated = annotateCatalogueRows([row("MaxRouter"), row("alpha", "Alpha")])
  expect(annotated).toHaveLength(2)
  expect(annotated[0]).toMatchObject({ value: "MaxRouter", kind: "router", orchestratorChosen: true })
  expect(annotated[1]).toMatchObject({ value: "alpha", kind: "named", orchestratorChosen: false })
  // The assessor counts routers and reports their parsed indexes
  // without marking an otherwise complete catalogue partial.
  const rawRows = [row("MaxRouter"), row("alpha", "Alpha")]
  const result = assessCatalogueCompleteness({
    rawRows, parsedRows: rawRows, secondReadRows: rawRows
  })
  expect(result.status).toBe("complete")
  expect(result.counts.routers).toBe(1)
  expect(result.routerIndexes).toEqual([0])
})

test("Arena compare surface is Side-by-Side, never Battle", () => {
  const scoped = modelIdFor({ site: "arena", mode: "Side-by-Side", modality: "Text", value: "MaxRouter" })
  expect(modelIdFor({ site: "arena", mode: "side by side", modality: "Text", value: "MaxRouter" })).toBe(scoped)
  expect(modelIdFor({ site: "arena", mode: "Side_By_Side", modality: "Text", value: "MaxRouter" })).toBe(scoped)
  expect(() => createModelIdentity({ site: "arena", mode: "Battle", modality: "Text", value: "MaxRouter" }))
    .toThrow(/INVALID_MODEL_IDENTITY.*Side-by-Side/)
})

test("Arena -max labels are orchestrator-chosen routers; description mentions are not", () => {
  for (const label of ["kimi-k3.1-pro-max", "model_one_max", "Model Two Max"]) {
    expect(classifyModelLabel({ site: "arena", name: label, value: label }))
      .toMatchObject({ kind: "router", orchestratorChosen: true })
    expect(createModelIdentity({
      site: "arena", mode: "Chat", modality: "Text", value: label, name: label
    })).toMatchObject({ kind: "router", orchestratorChosen: true })
  }
  // A description mentioning a router/-max tier never reclassifies a
  // named model, and -max inside a name is not a router suffix.
  expect(classifyModelLabel({
    site: "arena", name: "Alpha", value: "alpha",
    description: "Powered by MaxRouter routing, kimi-max tier"
  }).kind).toBe("named")
  expect(classifyModelLabel({ site: "arena", name: "minimax-fixture" }).kind).toBe("named")
  expect(classifyModelLabel({ site: "arena", name: "fixture-max-high" }).kind).toBe("named")
  // Bogus Arena modality scope mints no identity.
  expect(() => createModelIdentity({
    site: "arena", mode: "Chat", modality: "Banana", value: "model-x"
  })).toThrow(/INVALID_MODEL_IDENTITY/)
})

test("hyphenated site ID scope is exact, never label-folded (t3-chat)", () => {
  // Regression (CI round 3, ui shard 3): scope validation folded
  // hyphens to spaces like a mode label, turning the reviewed
  // site ID "t3-chat" into unknown "t3 chat" and refusing every
  // T3 catalogue as forged scope (BROWSER_CATALOGUE_INCOMPLETE
  // invalid-input, confirm 409).
  const rawRows = [{ value: "a", name: "Model A", disabled: false, badges: [], checked: true }]
  const parsedRows = [{ value: "a", name: "Model A" }]
  for (const site of ["t3-chat", "T3-Chat"])
    expect(assessCatalogueCompleteness({
      site, rawRows, parsedRows, secondReadRows: rawRows
    }).complete).toBe(true)
  for (const site of ["t3 chat", "t3_chat", "unknown-site"])
    expect(assessCatalogueCompleteness({
      site, rawRows, parsedRows, secondReadRows: rawRows
    }).complete).toBe(false)
})
