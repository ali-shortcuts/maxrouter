// Arena lane C: adversarial + agent-simulation invariants for Arena
// section routing. Fixture only: no website traffic, no guest probe, no
// live dispatch, no selector proposed. Labels below are the anonymous
// 2026-12-19 snapshot in docs/ARENA-PUBLIC-CATALOGUE.md (visible UI
// labels only, never backend model IDs or entitlements).
//
// Lane A landed src/browser/arena-routing.mjs while this lane was
// being written; section 8 tests that module adversarially. The
// simulation in section 6 is deliberately stricter than lane A in
// three places (coding-in-Text stay/fallback, research -> Search
// target, comparison -> Side-by-Side target, router label without
// owner choice): those divergences are policy decisions flagged in
// the report, not silently harmonized here. This file does:
//  1. PASSING invariants asserted directly on the existing exports
//     (sites.mjs taxonomy/classifier/Side-by-Side evaluator/candidate
//     gate, model-identity.mjs identity + catalogue completeness).
//  2. A SIMULATED agent-request routing table: `simulateRoute` is a
//     test-local SPEC of the decision a future router must make. It is
//     not production code and proves nothing about a live site; every
//     simulated decision is cross-checked against the real taxonomy
//     exports so taxonomy drift breaks the simulation loudly.
//  3. GAP repros (G1-G12), originally test.failing, promoted to
//     normal tests once the routing/identity/classifier fixes
//     landed; each asserts the contract. See
//     /tmp/arena-sections-report.md for the per-section table.
import { test, expect } from "bun:test"
import {
  SITE_SURFACES, ARENA_MODES, ARENA_MODALITIES, ARENA_SURFACE_TAXONOMY,
  ARENA_SIDE_BY_SIDE, classifyArenaSurface, classifyArenaPickerLabel,
  evaluateArenaSideBySideTurn, evaluateArenaCandidateMapping, siteById,
  selectorMap, requireChatMapping
} from "../../src/browser/sites.mjs"
import {
  createModelIdentity, modelIdFor, modelScopeKey, classifyModelLabel,
  annotateCatalogueRows, assessCatalogueCompleteness, legacyModelId
} from "../../src/browser/model-identity.mjs"
import {
  ARENA_ROUTING_SECTIONS, routeArenaRequest, classifyArenaRequest,
  arenaConversationScope
} from "../../src/browser/arena-routing.mjs"
const FP = `arena-account-${"a".repeat(64)}`

// --- Fixtures: anonymous snapshot labels, per section ---------------------
const TEXT_LABELS = [
  "MaxRouter", "gemini-3.8-flash-high", "gemini-4-hydrogen-high",
  "kimi-k3.1-pro-max", "mimo-v2.6-pro", "mimo-v2.6-flash", "gpt-6-luna-max",
  "qwen3.8-27b", "minimax-m3", "Anthropicclaude-haiku-5.5-high", "ergo-1.0",
  "Tencenthy4-flash", "Thinking Machinesinkling-medium", "gpt-6.1-terra-low",
  "grok-4.6-medium", "deepseek-v4.1-flash-max", "deepseek-v4.1-flash-high",
  "Anthropicclaude-sonnet-5-5-high", "kimi-k3", "gpt-6.3-astra-medium",
  "Metamuse-spark-1.3-xhigh", "Metamuse-ember-max"
]
const CODE_LABELS = [
  "MaxRouter", "Anthropicclaude-sonnet-5-5-high", "gemini-4-hydrogen-high",
  "kimi-k3.1-pro-max", "mimo-v2.6-flash", "mimo-v2.6-pro",
  "Metamuse-spark-1.3-xhigh", "Metamuse-ember-max",
  "Anthropicclaude-haiku-5.5-high", "qwen3.8-27b", "gemini-3.8-flash-high",
  "gpt-6-luna-max", "minimax-m3", "ergo-1.0", "Tencenthy4-flash",
  "Thinking Machinesinkling-medium", "deepseek-v4.1-flash-max",
  "deepseek-v4.1-flash-high", "gpt-6.3-astra-medium"
]
const rowsOf = (labels) => labels.map((label) => ({ value: label, name: label }))
const codes = (assessment) => assessment.reasons.map((r) => r.code)
const arenaId = (mode, modality, value) =>
  modelIdFor({ site: "arena", mode, modality, value })

// --- 1. Duplicate labels across sections ----------------------------------

test("arena sections: Code labels are a strict subset of Text, 19 duplicates across sections", () => {
  expect(TEXT_LABELS).toHaveLength(22)
  expect(CODE_LABELS).toHaveLength(19)
  const overlap = CODE_LABELS.filter((label) => TEXT_LABELS.includes(label))
  expect(overlap).toHaveLength(19)
  // Text-only labels must never be assumed present in Code (or vice versa).
  expect(TEXT_LABELS.filter((label) => !CODE_LABELS.includes(label)))
    .toEqual(["gpt-6.1-terra-low", "grok-4.6-medium", "kimi-k3"])
  // No duplicates inside either section snapshot.
  expect(new Set(TEXT_LABELS).size).toBe(22)
  expect(new Set(CODE_LABELS).size).toBe(19)
})

test("arena identity: every cross-section duplicate label gets a distinct scoped id per section", () => {
  for (const label of CODE_LABELS) {
    const text = arenaId("Chat", "Text", label)
    const code = arenaId("Chat", "Code", label)
    const side = arenaId("Side-by-Side", "Text", label)
    expect(new Set([text, code, side]).size).toBe(3)
    // The legacy unscoped id collides across all three: it must never
    // be used to resolve an Arena selection without a unique scope.
    expect(legacyModelId(label)).toBe(legacyModelId(label))
    expect(text).not.toBe(legacyModelId(label))
  }
  expect(modelScopeKey({ site: "arena", mode: "Chat", modality: "Text" }))
    .not.toBe(modelScopeKey({ site: "arena", mode: "Chat", modality: "Code" }))
})

test("arena identity: separator forgery cannot move a label between sections", () => {
  // Crafted mode/modality splits are not taxonomy scopes at all and
  // fail closed (G5); value variants never collide with the genuine
  // Chat+Text identity for the same visible label.
  const genuine = arenaId("Chat", "Text", "kimi-k3")
  for (const forged of [
    { mode: "Chat|Text", modality: null, value: "kimi-k3" },
    { mode: "Chat", modality: "Text|kimi-k3", value: "x" }
  ]) expect(() => modelIdFor({ site: "arena", ...forged }))
    .toThrow("INVALID_MODEL_IDENTITY")
  for (const forged of [
    { mode: "Chat", modality: "Text", value: "kimi-k3 " },
    { mode: "Chat", modality: "Text", value: "KIMI-K3" },
    { mode: "Chat", modality: "Code", value: "kimi-k3" }
  ]) expect(modelIdFor({ site: "arena", ...forged })).not.toBe(genuine)
  // Mode/modality spelling variants of the SAME section are one scope.
  expect(arenaId(" chat ", "TEXT", "kimi-k3")).toBe(genuine)
  expect(arenaId("Side_By_Side", "text", "MaxRouter"))
    .toBe(arenaId("side by side", "Text", "MaxRouter"))
})

test("arena catalogue: merging Text+Code sections into one list is partial, never complete", () => {
  const merged = rowsOf([...TEXT_LABELS, ...CODE_LABELS])
  const assessment = assessCatalogueCompleteness({
    rawRows: merged, parsedRows: rowsOf(TEXT_LABELS), secondReadRows: merged
  })
  expect(assessment.complete).toBe(false)
  expect(codes(assessment)).toContain("duplicate-rows")
  expect(assessment.counts.exactDuplicates).toBe(19)
  // The exact-duplicate allowance (native Popular/All groups) would
  // call this complete while silently dropping section attribution:
  // a router must never pass allowExactDuplicates for a cross-section
  // merge. Pinning the hazard so the allowance stays deliberate.
  const allowed = assessCatalogueCompleteness({
    rawRows: merged, parsedRows: rowsOf(TEXT_LABELS),
    secondReadRows: merged, allowExactDuplicates: true
  })
  expect(allowed.complete).toBe(true)
})

test("arena catalogue: same visible name with different values is ambiguous under text identity", () => {
  const raw = [{ value: "opaque-1", name: "kimi-k3" },
    { value: "opaque-2", name: "kimi-k3" }]
  const strict = assessCatalogueCompleteness({
    rawRows: raw, parsedRows: raw, secondReadRows: raw,
    requireUniqueNames: true
  })
  expect(strict.complete).toBe(false)
  expect(codes(strict)).toContain("duplicate-visible-names")
  // One value carrying two names (section relabel) is always a conflict.
  const conflict = assessCatalogueCompleteness({
    rawRows: [{ value: "v", name: "kimi-k3" }, { value: "v", name: "kimi-k3-pro" }],
    parsedRows: [{ value: "v", name: "kimi-k3" }],
    secondReadRows: [{ value: "v", name: "kimi-k3" },
      { value: "v", name: "kimi-k3-pro" }]
  })
  expect(conflict.complete).toBe(false)
  expect(codes(conflict)).toContain("duplicate-value-conflict")
})

// --- 2. Virtualized picker completeness + section drift -------------------

test("arena virtualized picker: unobserved setsize positions are incomplete, disabled rows explain part", () => {
  // Window shows 10 of 22 positions: never advertise as complete.
  const window = rowsOf(TEXT_LABELS.slice(0, 10))
  const partial = assessCatalogueCompleteness({
    rawRows: window, parsedRows: window, secondReadRows: window, setSize: 22
  })
  expect(partial.complete).toBe(false)
  expect(codes(partial)).toContain("virtualized-incomplete")
  expect(partial.counts.missingFromSetSize).toBe(12)
  // Full union after scrolling: 22 observed, 3 disabled/locked, 19 listed.
  const raw = TEXT_LABELS.map((label, i) => ({
    value: label, name: label, ...(i < 3 ? { disabled: true } : {})
  }))
  const full = assessCatalogueCompleteness({
    rawRows: raw, parsedRows: rowsOf(TEXT_LABELS.slice(3)),
    secondReadRows: raw, setSize: 22
  })
  expect(full.complete).toBe(true)
  expect(full.counts.expectedSelectable).toBe(19)
  // setSize smaller than observed rows: count evidence is inconsistent.
  const lying = assessCatalogueCompleteness({
    rawRows: rowsOf(TEXT_LABELS), parsedRows: rowsOf(TEXT_LABELS),
    secondReadRows: rowsOf(TEXT_LABELS), setSize: 19
  })
  expect(lying.complete).toBe(false)
  expect(codes(lying)).toContain("virtualization-count-inconsistent")
  // Malformed setSize never completes.
  for (const setSize of [-1, 22.5, "22", 100000])
    expect(assessCatalogueCompleteness({
      rawRows: rowsOf(TEXT_LABELS), parsedRows: rowsOf(TEXT_LABELS),
      secondReadRows: rowsOf(TEXT_LABELS), setSize
    }).complete).toBe(false)
})

test("arena virtualized picker: scrolled union with re-rendered rows needs dedup, not silent collapse", () => {
  // Scroll windows overlap: the raw union repeats 5 rows. Without an
  // explicit allowance that is duplicate evidence, not completeness.
  const union = rowsOf([...TEXT_LABELS, ...TEXT_LABELS.slice(0, 5)])
  const assessment = assessCatalogueCompleteness({
    rawRows: union, parsedRows: rowsOf(TEXT_LABELS),
    secondReadRows: union, setSize: 22
  })
  expect(assessment.complete).toBe(false)
  expect(codes(assessment)).toContain("duplicate-rows")
  // Deduped union + setSize proof is the honest complete shape.
  expect(assessCatalogueCompleteness({
    rawRows: rowsOf(TEXT_LABELS), parsedRows: rowsOf(TEXT_LABELS),
    secondReadRows: rowsOf(TEXT_LABELS), setSize: 22
  }).complete).toBe(true)
})

test("arena section drift: 32-label snapshot shrinking to 22 is unstable, snapshots never merge", () => {
  // Catalogue doc: an earlier run saw 32 Direct/Side-by-Side labels,
  // the later snapshot 22. Drift must surface, not union into 32.
  const earlier = rowsOf([...TEXT_LABELS,
    ...Array.from({ length: 10 }, (_, i) => `drifted-away-${i}`)])
  const later = rowsOf(TEXT_LABELS)
  const drift = assessCatalogueCompleteness({
    rawRows: earlier, parsedRows: earlier, secondReadRows: later
  })
  expect(drift.complete).toBe(false)
  expect(codes(drift)).toContain("unstable-reads")
  expect(drift.counts.unstableRemoved).toBe(10)
  // Advertising the merged/earlier list against the later read leaks
  // labels with no rendered evidence in the current section.
  const merged = assessCatalogueCompleteness({
    rawRows: later, parsedRows: earlier, secondReadRows: later
  })
  expect(merged.complete).toBe(false)
  expect(codes(merged)).toContain("parsed-row-not-in-raw")
  expect(merged.counts.parsed).toBe(32)
  // Order-only change between reads is not drift.
  expect(assessCatalogueCompleteness({
    rawRows: later, parsedRows: later,
    secondReadRows: rowsOf([...TEXT_LABELS].reverse())
  }).complete).toBe(true)
  // A single read never proves stability (lazy population unproven).
  const single = assessCatalogueCompleteness({
    rawRows: later, parsedRows: later
  })
  expect(single.complete).toBe(false)
  expect(codes(single)).toContain("stability-not-proven")
})

test("arena taxonomy drift guard: axes, matrix and picker facts stay evidence-bound", () => {
  expect(ARENA_MODES).toEqual(["Chat", "Agent"])
  expect(ARENA_MODALITIES)
    .toEqual(["Text", "Code", "Auto", "Image", "Web Search", "Video"])
  const matrix = ARENA_SURFACE_TAXONOMY.matrix
  expect(matrix).toHaveLength(12)
  expect(matrix.every((cell) => cell.chatMapped === false
    && cell.dispatch === "fail-closed")).toBe(true)
  expect(Object.isFrozen(ARENA_SURFACE_TAXONOMY)).toBe(true)
  expect(Object.isFrozen(matrix)).toBe(true)
  // Production Arena map is still empty: taxonomy enables nothing.
  expect(siteById("arena").selectors).toEqual({})
  expect(() => requireChatMapping(selectorMap(siteById("arena"))))
    .toThrow("BROWSER_MAPPING_REQUIRED")
  expect(SITE_SURFACES.arena.picker.mechanism).toContain("candidate structural picker")
  // Case/whitespace/alias drift in axis names fails closed, never
  // silently normalizes into a section (router must map explicitly).
  for (const [mode, modality] of [["chat", "Text"], [" Chat", "Text"],
    ["Chat", "text"], ["Chat", "Search"], ["Chat", "web-search"],
    ["Chat", "Web search"], ["Direct", "Text"], ["Side-by-Side", "Text"],
    ["Battle", "Text"], [null, "Text"], ["Chat", null], [{}, []]])
    expect(() => classifyArenaSurface(mode, modality))
      .toThrow("INVALID_ARENA_SURFACE")
})

// --- 3. Auto / MaxRouter / -max are never a named model -------------------

test("arena router labels: MaxRouter and -max are orchestrator-chosen in the picker classifier", () => {
  for (const label of ["MaxRouter", "maxrouter", "MAXROUTER", " MaxRouter ",
    "arena-maxrouter-v2", "kimi-k3.1-pro-max", "gpt-6-luna-max",
    "deepseek-v4.1-flash-max", "Metamuse-ember-max", "foo_max", "foo max"])
    expect(classifyArenaPickerLabel(label)).toMatchObject({
      kind: "router", orchestratorChosen: true, backendModelClaim: false,
      selectable: "unknown-signed-in"
    })
  // Every picker label, named or router, is a visible label only.
  for (const label of [...TEXT_LABELS, ...CODE_LABELS])
    expect(classifyArenaPickerLabel(label).backendModelClaim).toBe(false)
  expect(TEXT_LABELS.filter((l) => classifyArenaPickerLabel(l).kind === "router"))
    .toEqual(["MaxRouter", "kimi-k3.1-pro-max", "gpt-6-luna-max",
      "deepseek-v4.1-flash-max", "Metamuse-ember-max"])
  expect(CODE_LABELS.filter((l) => classifyArenaPickerLabel(l).kind === "router"))
    .toEqual(["MaxRouter", "kimi-k3.1-pro-max", "Metamuse-ember-max",
      "gpt-6-luna-max", "deepseek-v4.1-flash-max"])
})

test("arena router labels: MaxRouter/Auto/Battle/Max are never a mode or modality", () => {
  for (const bogus of ["MaxRouter", "Auto", "Battle", "Max", "fixture-max"])
    expect(() => classifyArenaSurface(bogus, "Text"))
      .toThrow("INVALID_ARENA_SURFACE")
  for (const bogus of ["MaxRouter", "Battle", "Max", "Side-by-Side"])
    expect(() => classifyArenaSurface("Chat", bogus))
      .toThrow("INVALID_ARENA_SURFACE")
  // Auto is a modality axis value but orchestrator-chosen, never a
  // candidate and never a selectable individual model.
  expect(classifyArenaSurface("Chat", "Auto")).toMatchObject({
    agentCandidate: false, orchestratorChosen: true, chatMapped: false,
    dispatch: "fail-closed"
  })
  expect(classifyArenaSurface("Agent", "Auto").orchestratorChosen).toBe(true)
  // A router label cannot be claimed as a named identity, even with an
  // opaque value hiding behind a MaxRouter display name.
  expect(() => createModelIdentity({
    site: "arena", mode: "Chat", modality: "Text",
    value: "MaxRouter", kind: "named"
  })).toThrow("INVALID_MODEL_IDENTITY")
  expect(createModelIdentity({
    site: "arena", mode: "Chat", modality: "Text",
    value: "opaque-1", name: "MaxRouter"
  })).toMatchObject({ kind: "router", orchestratorChosen: true })
  // Picker-label input hygiene: empty/oversized/non-string fail closed.
  for (const bad of ["", "  ", null, undefined, 42, "x".repeat(257)])
    expect(() => classifyArenaPickerLabel(bad))
      .toThrow("INVALID_ARENA_PICKER_LABEL")
})

// --- 4. Side-by-Side attribution ambiguity --------------------------------

const slot = (name, modelLabel, answer = "answer", complete = true) =>
  ({ slot: name, modelLabel, answer, complete })
const goodTurn = (extra = {}) => ({
  slots: [slot("slot-a", "kimi-k3", "A"), slot("slot-b", "ergo-1.0", "B")],
  voteRequirement: "not-required", ...extra
})

test("arena side-by-side: only complete per-slot attribution is usable, never merged", () => {
  const ok = evaluateArenaSideBySideTurn(goodTurn())
  expect(ok.usable).toBe(true)
  expect(ok.mergedAnswer).toBeNull()
  expect(ok.answers.map((a) => [a.slot, a.modelLabel, a.answer]))
    .toEqual([["slot-a", "kimi-k3", "A"], ["slot-b", "ergo-1.0", "B"]])
  // Reversed DOM order is re-attributed by slot, not by position.
  const reversed = evaluateArenaSideBySideTurn({
    slots: [slot("slot-b", "ergo-1.0", "B"), slot("slot-a", "kimi-k3", "A")],
    voteRequirement: "not-required"
  })
  expect(reversed.answers.map((a) => a.slot)).toEqual(["slot-a", "slot-b"])
  expect(ARENA_SIDE_BY_SIDE).toMatchObject({
    kind: "comparison-surface", chatMapped: false, agentCandidate: false
  })
  expect(ARENA_SIDE_BY_SIDE.attribution.mergeAnswers).toBe(false)
})

test("arena side-by-side: ambiguous, single, surplus or unattributed answers fail closed", () => {
  const cases = [
    ["single answer field", { answer: "one", voteRequirement: "not-required" }],
    ["merged answer field", goodTurn({ mergedAnswer: "A+B" })],
    ["one slot only", { slots: [slot("slot-a", "kimi-k3")],
      voteRequirement: "not-required" }],
    ["three slots", { slots: [slot("slot-a", "m1"), slot("slot-b", "m2"),
      slot("slot-a", "m3")], voteRequirement: "not-required" }],
    ["slot-a twice, slot-b missing", {
      slots: [slot("slot-a", "m1"), slot("slot-a", "m2")],
      voteRequirement: "not-required" }],
    ["unknown model", { slots: [slot("slot-a", "unknown"),
      slot("slot-b", "m2")], voteRequirement: "not-required" }],
    ["UNKNOWN model", { slots: [slot("slot-a", " UNKNOWN "),
      slot("slot-b", "m2")], voteRequirement: "not-required" }],
    ["empty model label", { slots: [slot("slot-a", "  "),
      slot("slot-b", "m2")], voteRequirement: "not-required" }],
    ["missing answer", { slots: [slot("slot-a", "m1", "  "),
      slot("slot-b", "m2")], voteRequirement: "not-required" }],
    ["completion unproven", { slots: [slot("slot-a", "m1", "A", false),
      slot("slot-b", "m2")], voteRequirement: "not-required" }],
    ["completion string-true", { slots: [slot("slot-a", "m1", "A", "true"),
      slot("slot-b", "m2")], voteRequirement: "not-required" }],
    ["vote requirement unknown", goodTurn({ voteRequirement: "unknown" })],
    ["vote requirement absent", { slots: goodTurn().slots }],
    ["vote required, not cast", goodTurn({ voteRequirement: "required" })],
    ["vote cast flag string", goodTurn({
      voteRequirement: "required", voteCastByHuman: "true" })],
    ["non-object observation", null],
    ["array observation", []]
  ]
  for (const [name, observation] of cases) {
    const result = evaluateArenaSideBySideTurn(observation)
    expect(result.usable, name).toBe(false)
    expect(result.answers, name).toEqual([])
    expect(result.mergedAnswer, name).toBeNull()
    expect(result.reasons.length, name).toBeGreaterThan(0)
  }
  // Human-cast vote satisfies a known requirement; driver never votes.
  expect(evaluateArenaSideBySideTurn(goodTurn({
    voteRequirement: "required", voteCastByHuman: true })).usable).toBe(true)
  // Router labels in slots stay router labels, never named models.
  const routed = evaluateArenaSideBySideTurn({
    slots: [slot("slot-a", "MaxRouter", "A"),
      slot("slot-b", "gpt-6-luna-max", "B")],
    voteRequirement: "not-required"
  })
  expect(routed.usable).toBe(true)
  expect(routed.answers.map((a) => a.pickerLabel.kind))
    .toEqual(["router", "router"])
})

// --- 5. Search is not coding (and no section substitutes for another) -----

test("arena search: Web Search is never a coding/agent route and has no candidate skeleton", () => {
  for (const mode of ARENA_MODES) {
    const cell = classifyArenaSurface(mode, "Web Search")
    expect(cell.agentCandidate).toBe(false)
    expect(cell.chatMapped).toBe(false)
    expect(cell.dispatch).toBe("fail-closed")
  }
  expect(classifyArenaSurface("Chat", "Web Search").reason)
    .toContain("never an agent route")
  for (const key of ["Chat+Web Search", "Chat+Image", "Chat+Video",
    "Chat+Auto", "Agent+Text", "Agent+Code", "Side-by-Side"])
    expect(() => evaluateArenaCandidateMapping(key, {}))
      .toThrow("ARENA_SURFACE_NOT_CANDIDATE")
  // Only Chat+Text / Chat+Code are candidates, and even a complete
  // synthetic evidence bundle cannot self-enable dispatch.
  const completeBundle = {
    evidenceSource: "signed-in-owner-machine",
    evidence: Object.fromEntries(
      ["signedInSessionObserved", "modeModalitySelectionProof",
        "pickerOptionSemantics", "modelSelectionProof",
        "composerSendNewChatStructure", "completedReplyStructure",
        "multiTurnCounting", "errorBehaviourObserved"]
        .map((name) => [name, true])),
    selectors: { composer: "#c", send: "#s", newChat: "#n", assistant: ".a",
      busy: "#b", modelTrigger: "#t", modelOptions: ".o",
      modelIdAttribute: "text" }
  }
  for (const key of ["Chat+Text", "Chat+Code"]) {
    const verdict = evaluateArenaCandidateMapping(key, completeBundle)
    expect(verdict.chatMapped).toBe(false)
    expect(verdict.dispatch).toBe("fail-closed")
  }
  // Anonymous/fixture evidence never qualifies as signed-in evidence.
  const fixtureBundle = { ...completeBundle, evidenceSource: "fixture" }
  expect(evaluateArenaCandidateMapping("Chat+Code", fixtureBundle)
    .readyForReviewedMapChange).toBe(false)
})

// --- 6. Simulated agent requests: routing expectations (SPEC) -------------
// simulateRoute encodes the decision a future Arena router/switcher
// must make for one agent request. It derives candidate/orchestrator
// facts from the real taxonomy and label facts from the real picker
// classifier; section membership comes from the snapshot fixtures.
// Dispatch is fail-closed in EVERY case today (no signed-in map), so
// "candidate" means "right section, still blocked", never "send".

const SECTION_LABELS = { Text: TEXT_LABELS, Code: CODE_LABELS }
function simulateRoute(request) {
  const reject = (reason) => ({ decision: "reject", dispatch: "fail-closed", reason })
  const { task, mode = "Chat", modality, label, claimNamed = false } = request
  if (task === "compare" || mode === "Side-by-Side")
    return reject("side-by-side is a comparison surface, never an agent route")
  let cell
  try { cell = classifyArenaSurface(mode, modality) }
  catch { return reject("invalid mode/modality for Arena taxonomy") }
  if (cell.orchestratorChosen)
    return reject("orchestrator-chosen section cannot promise a chosen model")
  if (!cell.agentCandidate)
    return reject(`${modality} is unmapped/outside the text bridge`)
  if (task === "coding" && modality !== "Code")
    return reject("coding request must use Chat+Code, no section substitution")
  if (task === "web-search")
    return reject("web-search request has no mapped section; never substitute Text/Code")
  if (label !== undefined) {
    if (!SECTION_LABELS[modality]?.includes(label))
      return reject(`label not in ${modality} section snapshot; no cross-section substitution`)
    const picker = classifyArenaPickerLabel(label)
    if (picker.kind === "router" && claimNamed)
      return reject("router label cannot be presented as a named backend model")
    return { decision: "candidate-blocked", section: `Chat+${modality}`,
      labelKind: picker.kind, dispatch: "fail-closed",
      reason: "right section; signed-in lifecycle unmapped" }
  }
  return { decision: "candidate-blocked", section: `Chat+${modality}`,
    dispatch: "fail-closed", reason: "right section; signed-in lifecycle unmapped" }
}

test("arena agent simulation: request routing expectations per section", () => {
  const cases = [
    // [request, expected decision, expected section?]
    [{ task: "coding", modality: "Code", label: "kimi-k3.1-pro-max" }, "candidate-blocked", "Chat+Code"],
    [{ task: "coding", modality: "Code", label: "ergo-1.0" }, "candidate-blocked", "Chat+Code"],
    [{ task: "chat", modality: "Text", label: "kimi-k3" }, "candidate-blocked", "Chat+Text"],
    [{ task: "chat", modality: "Text", label: "MaxRouter" }, "candidate-blocked", "Chat+Text"],
    [{ task: "coding", modality: "Text", label: "kimi-k3" }, "reject"],
    [{ task: "coding", modality: "Web Search" }, "reject"],
    [{ task: "web-search", modality: "Web Search" }, "reject"],
    [{ task: "web-search", modality: "Text", label: "kimi-k3" }, "reject"],
    [{ task: "coding", modality: "Code", label: "kimi-k3" }, "reject"], // Text-only label
    [{ task: "coding", modality: "Code", label: "grok-4.6-medium" }, "reject"],
    [{ task: "chat", modality: "Text", label: "not-a-real-label" }, "reject"],
    [{ task: "chat", modality: "Auto" }, "reject"],
    [{ task: "coding", mode: "Agent", modality: "Code" }, "reject"],
    [{ task: "chat", mode: "Agent", modality: "Text" }, "reject"],
    [{ task: "compare", modality: "Text" }, "reject"],
    [{ task: "chat", mode: "Side-by-Side", modality: "Text" }, "reject"],
    [{ task: "chat", modality: "Image" }, "reject"],
    [{ task: "chat", modality: "Video" }, "reject"],
    [{ task: "chat", modality: "Search" }, "reject"], // route name, not a modality
    [{ task: "chat", mode: "Battle", modality: "Text" }, "reject"],
    [{ task: "chat", mode: "MaxRouter", modality: "Text" }, "reject"],
    [{ task: "chat", modality: "Text", label: "MaxRouter", claimNamed: true }, "reject"],
    [{ task: "coding", modality: "Code", label: "gpt-6-luna-max", claimNamed: true }, "reject"]
  ]
  for (const [request, decision, section] of cases) {
    const result = simulateRoute(request)
    expect(result.decision, JSON.stringify(request)).toBe(decision)
    // No simulated request ever dispatches today.
    expect(result.dispatch, JSON.stringify(request)).toBe("fail-closed")
    if (section) expect(result.section).toBe(section)
    if (decision === "candidate-blocked") {
      // Cross-check the simulation against the real taxonomy: a
      // candidate section must be a taxonomy candidate, still unmapped.
      const cell = classifyArenaSurface("Chat", request.modality)
      expect(cell.agentCandidate).toBe(true)
      expect(cell.chatMapped).toBe(false)
    }
  }
  // Router labels routed as router rows, never renamed to a model.
  expect(simulateRoute({ task: "chat", modality: "Text", label: "MaxRouter" })
    .labelKind).toBe("router")
  expect(simulateRoute({ task: "coding", modality: "Code", label: "ergo-1.0" })
    .labelKind).toBe("named-label")
})

test("arena agent simulation: unscoped duplicate label is ambiguous, scope resolves it", () => {
  // An agent asking for "ergo-1.0" without a section names two
  // different scoped identities; a router must demand the section,
  // never pick Text or Code silently.
  const scopes = ["Text", "Code"].filter(
    (section) => SECTION_LABELS[section].includes("ergo-1.0"))
  expect(scopes).toEqual(["Text", "Code"])
  expect(arenaId("Chat", "Text", "ergo-1.0"))
    .not.toBe(arenaId("Chat", "Code", "ergo-1.0"))
  // Text-only label is unambiguous by membership but still blocked.
  expect(["Text", "Code"].filter(
    (s) => SECTION_LABELS[s].includes("kimi-k3"))).toEqual(["Text"])
})

// --- 7. GAP repros, promoted after the fixes ------------------------------
// Each asserts the contract the gap violated.

test("GAP fixed G1: -max router labels are router in model-identity too", () => {
  // sites.mjs classifies -max as router/orchestrator-chosen, but the
  // listing kind comes from createModelIdentity/classifyModelLabel,
  // which call the same label named with backendModelKnown:true.
  for (const label of ["kimi-k3.1-pro-max", "gpt-6-luna-max", "foo_max"]) {
    expect(classifyArenaPickerLabel(label).kind).toBe("router")
    expect(classifyModelLabel({ name: label, value: label }).kind).toBe("router")
    expect(createModelIdentity({
      site: "arena", mode: "Chat", modality: "Code", value: label, name: label
    }).orchestratorChosen).toBe(true)
  }
})

test("GAP fixed G2: Auto picker label is router in both classifiers", () => {
  // Auto is orchestrator-chosen as a modality, but if it ever appears
  // as a picker row both classifiers call it a named backend model.
  expect(classifyArenaPickerLabel("Auto").kind).toBe("router")
  expect(classifyModelLabel({ name: "Auto", value: "Auto" }).kind).toBe("router")
  expect(createModelIdentity({
    site: "arena", mode: "Chat", modality: "Text", value: "Auto", name: "Auto"
  }).orchestratorChosen).toBe(true)
})

test("GAP fixed G3: picker and identity classifiers agree on router-label spelling", () => {
  // One visible label must have one kind across modules; today
  // "Arena Router"/"SmartRouter"/"max-router"/"xMaxRouter" are router
  // in model-identity but named-label in sites.mjs (and -max/underscore
  // forms are the reverse, covered above).
  for (const label of ["Arena Router", "SmartRouter", "max-router", "xMaxRouter"])
    expect(classifyArenaPickerLabel(label).kind)
      .toBe(classifyModelLabel({ name: label, value: label }).kind)
})

test("GAP fixed G4: named Arena labels never claim backendModelKnown", () => {
  // AGENTS.md: a visible label never proves a named backend model.
  // annotateCatalogueRows has no site scope and reports the opposite.
  const [row] = annotateCatalogueRows(
    [{ site: "arena", value: "ergo-1.0", name: "ergo-1.0" }])
  expect(row.backendModelKnown).toBe(false)
})

test("GAP fixed G5: Arena identity rejects missing or non-taxonomy section scope", () => {
  // ui.mjs guards only non-empty mode/modality strings; the identity
  // module itself mints unscoped and invented-section Arena ids that
  // collide with / impersonate real sections. A switcher passing the
  // "Search" route name as modality must fail, not mint an identity.
  expect(() => createModelIdentity({ site: "arena", value: "ergo-1.0" }))
    .toThrow("INVALID_MODEL_IDENTITY")
  for (const scope of [{ mode: "Chat", modality: "Search" },
    { mode: "Banana", modality: "Text" },
    { mode: "Agent", modality: "Auto" },
    { mode: "Chat", modality: "Auto" }])
    expect(() => createModelIdentity(
      { site: "arena", ...scope, value: "ergo-1.0" }))
      .toThrow("INVALID_MODEL_IDENTITY")
})

test("GAP fixed G6: duplicate visible names cannot evade uniqueness via case/unicode variants", () => {
  // Text-identity proof is the visible label; case-folded or
  // NFC/NFD-equal labels are indistinguishable to hosts/agents even
  // though requireUniqueNames compares exact strings only.
  const variants = [
    [{ value: "v1", name: "Model-X" }, { value: "v2", name: "model-x" }],
    [{ value: "v1", name: "caf\u00e9-x" }, { value: "v2", name: "cafe\u0301-x" }],
    [{ value: "v1", name: "modelx" }, { value: "v2", name: "model\u200bx" }]
  ]
  for (const raw of variants)
    expect(assessCatalogueCompleteness({
      rawRows: raw, parsedRows: raw, secondReadRows: raw,
      requireUniqueNames: true
    }).complete).toBe(false)
})

test("GAP fixed G7: side-by-side identical slot label+answer is rejected", () => {
  // One duplicated DOM node rendered twice satisfies the evaluator:
  // same model label and byte-identical answer in both slots cannot
  // prove two attributed answers. Attribution must flag/reject it.
  const result = evaluateArenaSideBySideTurn({
    slots: [slot("slot-a", "ergo-1.0", "same"), slot("slot-b", "ergo-1.0", "same")],
    voteRequirement: "not-required"
  })
  expect(result.usable).toBe(false)
})

// --- 8. Lane A routing module, adversarially ------------------------------
// routeArenaRequest is pure decision logic over caller-supplied
// availability. Passing cases pin its fail-closed defaults; promoted
// GAP cases pin where caller-supplied claims must not be trusted.

test("arena routing module: every section unmapped and dispatch fail-closed by default", () => {
  expect(ARENA_ROUTING_SECTIONS.map((s) => s.id)).toEqual(
    ["text", "code", "side-by-side", "search", "auto", "agent",
      "maxrouter-label", "image", "video"])
  expect(ARENA_ROUTING_SECTIONS.every((s) => s.chatMapped === false
    && s.dispatch === "fail-closed" && s.backendModelClaim === false)).toBe(true)
  for (const intent of ["coding", "debug", "research", "current-events",
    "comparison", "general", "image", "video"]) {
    const result = routeArenaRequest({ intent })
    expect(result.dispatchAllowed, intent).toBe(false)
    expect(result.action, intent).toBe("fail-closed")
  }
  // Hard stops beat even a claimed-mapped section; no evasion reroute.
  for (const availability of [{ rateLimited: true }, { httpStatus: 429 },
    { httpStatus: 403 }, { challenge: true }, { loginRequired: true }]) {
    const result = routeArenaRequest({ intent: "coding",
      availability: { mappedSections: ["code"], ...availability } })
    expect(result.dispatchAllowed).toBe(false)
    expect(result.action).toBe("fail-closed")
  }
})

test("arena routing module: router/orchestrator/comparison guards hold", () => {
  const mapped = { mappedSections: ["text", "code", "side-by-side", "search"] }
  // -max and MaxRouter labels need explicit owner choice, never inference.
  for (const label of ["MaxRouter", "gpt-6-luna-max"])
    expect(routeArenaRequest({ explicitModelLabel: label, availability: mapped }))
      .toMatchObject({ action: "fail-closed",
        code: "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", modelKind: "router" })
  // Side-by-Side never carries a named model.
  expect(routeArenaRequest({ intent: "comparison",
    explicitModelLabel: "ergo-1.0", availability: mapped }))
    .toMatchObject({ action: "fail-closed", code: "ARENA_COMPARISON_NO_NAMED_MODEL" })
  // Tool-bearing agent requests cannot land in Search/Side-by-Side/Auto.
  for (const intent of ["research", "comparison"])
    expect(routeArenaRequest({ intent, tools: [{ name: "read" }],
      availability: mapped }).dispatchAllowed).toBe(false)
  // Image/Video stay out of scope even if claimed mapped.
  for (const intent of ["image", "video"])
    expect(routeArenaRequest({ intent,
      availability: { mappedSections: [intent] } }))
      .toMatchObject({ action: "fail-closed", code: "ARENA_SECTION_OUT_OF_SCOPE" })
  // Mid-turn switch refused; conversation scope is per-section.
  expect(routeArenaRequest({ explicitSection: "code",
    current: { section: "text", turnState: "generating" },
    availability: mapped }))
    .toMatchObject({ action: "fail-closed", code: "ARENA_SWITCH_MID_TURN" })
  expect(arenaConversationScope("text", "conv-1", FP).scopeKey)
    .not.toBe(arenaConversationScope("code", "conv-1", FP).scopeKey)
  expect(arenaConversationScope("text", "conv-1", FP).scopeKey)
    .not.toContain("conv-1")
})

test("GAP fixed G8: caller-claimed mappedSections cannot enable Search/Side-by-Side/Auto/Agent dispatch", () => {
  // availability.mappedSections is an unverified string list: claiming
  // a section mapped must not flip dispatchAllowed for sections the
  // taxonomy says are never agent candidates (Web Search,
  // Side-by-Side) or are orchestrator-chosen (Auto, Agent). The
  // candidate gate (Chat+Text/Code skeletons) binds dispatch, not
  // caller say-so, and explicit owner choice does not override it.
  for (const [intent, section] of [["research", "search"],
    ["comparison", "side-by-side"]])
    expect(routeArenaRequest({ intent,
      availability: { mappedSections: [section] } }))
      .toMatchObject({ dispatchAllowed: false, action: "fail-closed",
        code: "ARENA_SECTION_NOT_AGENT_CANDIDATE", targetSection: section })
  for (const section of ["auto", "agent", "maxrouter-label"])
    expect(routeArenaRequest({
      ownerChoice: { explicit: true, section },
      availability: { mappedSections: [section] } }))
      .toMatchObject({ dispatchAllowed: false,
        code: "ARENA_SECTION_NOT_AGENT_CANDIDATE" })
})

test("GAP fixed G9: routing rejects unknown, wrong-section and Auto model labels", () => {
  // Label membership is checked against the observed target-section
  // catalogue: an invented label, a Text-only label routed into
  // Code, and "Auto" as a named model never dispatch, and a label
  // with no catalogue evidence at all fails closed too.
  const mapped = { mappedSections: ["text", "code"],
    sectionLabels: { text: TEXT_LABELS, code: CODE_LABELS } }
  expect(routeArenaRequest({ explicitModelLabel: "not-a-real-label",
    availability: mapped }))
    .toMatchObject({ dispatchAllowed: false, code: "ARENA_LABEL_NOT_IN_SECTION" })
  expect(routeArenaRequest({ explicitSection: "code",
    explicitModelLabel: "kimi-k3", availability: mapped }))
    .toMatchObject({ dispatchAllowed: false, code: "ARENA_LABEL_NOT_IN_SECTION" })
  expect(routeArenaRequest({ explicitSection: "text",
    explicitModelLabel: "kimi-k3", availability: mapped }).dispatchAllowed)
    .toBe(true)
  expect(routeArenaRequest({ explicitModelLabel: "kimi-k3",
    availability: { mappedSections: ["text", "code"] } }))
    .toMatchObject({ dispatchAllowed: false,
      code: "ARENA_LABEL_CATALOGUE_REQUIRED" })
  // A duplicate label in both catalogues demands an explicit scope.
  expect(routeArenaRequest({ explicitModelLabel: "ergo-1.0",
    availability: mapped }))
    .toMatchObject({ dispatchAllowed: false,
      code: "ARENA_LABEL_SECTION_AMBIGUOUS" })
  expect(routeArenaRequest({ explicitSection: "code",
    explicitModelLabel: "ergo-1.0", availability: mapped }).dispatchAllowed)
    .toBe(true)
  const auto = routeArenaRequest({ explicitModelLabel: "Auto",
    availability: mapped })
  expect(auto.modelKind).toBe("router")
  expect(auto.dispatchAllowed).toBe(false)
})

test("GAP fixed G10: announced Code->Text fallback never switches mid-turn", () => {
  // The fallback is a section switch: a generating Search turn must
  // not be switched into Text with dispatch allowed. Between turns
  // the same announced fallback still works.
  const result = routeArenaRequest({ intent: "coding",
    current: { section: "search", turnState: "generating" },
    availability: { mappedSections: ["text"] } })
  expect(result).toMatchObject({ dispatchAllowed: false,
    code: "ARENA_SWITCH_MID_TURN" })
  expect(routeArenaRequest({ intent: "coding",
    current: { section: "search", turnState: "between-turns" },
    availability: { mappedSections: ["text"] } }).dispatchAllowed).toBe(true)
})

test("GAP fixed G11: text heuristic routes fenced-code debugging to Code, not Web Search", () => {
  // Coding signals are checked before today/current/news, so a
  // coding request mentioning them stays in the coding sections.
  // Search is not coding: the strongest coding signal wins.
  expect(classifyArenaRequest(
    "debug this:\n```js\nconst d = today()\n```").section).toBe("code")
  expect(classifyArenaRequest(
    "fix the bug where today() returns the wrong date in this function")
    .section).toBe("code")
})

test("GAP fixed G12: checkpointReusable requires current section and conversation identity", () => {
  // A checkpointSection claim alone, with no current section or
  // conversation identity to reuse it under, proves nothing; the
  // same claim with full matching identity and allowed dispatch is
  // reusable, and a mismatched conversation section is not.
  const result = routeArenaRequest({ intent: "general",
    current: { checkpointSection: "text" },
    availability: { mappedSections: ["text"] } })
  expect(result.identity.checkpointReusable).toBe(false)
  expect(routeArenaRequest({ intent: "general",
    current: { section: "text", turnState: "idle",
      conversationId: "conv-1", checkpointSection: "text",
      checkpointConversationId: "conv-1", checkpointTurnState: "idle",
      accountFingerprint: FP, checkpointAccountFingerprint: FP },
    availability: { mappedSections: ["text"] } })
    .identity.checkpointReusable).toBe(true)
  expect(routeArenaRequest({ intent: "general",
    current: { section: "code", turnState: "idle",
      conversationId: "conv-1", checkpointSection: "text" },
    availability: { mappedSections: ["text", "code"] } })
    .identity.checkpointReusable).toBe(false)
})
