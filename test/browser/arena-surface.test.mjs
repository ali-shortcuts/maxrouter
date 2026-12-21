import { test, expect } from "bun:test"
import {
  siteById, selectorMap, requireChatMapping, SITE_SURFACES,
  ARENA_MODES, ARENA_MODALITIES, ARENA_SURFACE_TAXONOMY, classifyArenaSurface,
  ARENA_CANDIDATE_SKELETONS, ARENA_CANDIDATE_EVIDENCE, evaluateArenaCandidateMapping,
  ARENA_SIDE_BY_SIDE, evaluateArenaSideBySideTurn, classifyArenaPickerLabel
} from "../../src/browser/sites.mjs"

// WAVE8-2 Arena surface model. Synthetic fixtures only: no website
// traffic, no dispatch, and no selector below is a proposed live
// selector. Production Arena stays unmapped and fail-closed; these
// tests prove taxonomy/gate/attribution decision logic only.

test("arena taxonomy is typed Mode x Modality, Side-by-Side is a surface", () => {
  expect(ARENA_MODES).toEqual(["Chat", "Agent"])
  expect(ARENA_MODALITIES).toEqual(["Text", "Code", "Auto", "Image", "Web Search", "Video"])
  const taxonomy = SITE_SURFACES.arena.taxonomy
  expect(taxonomy).toBe(ARENA_SURFACE_TAXONOMY)
  expect(taxonomy.modes.map((entry) => [entry.name, entry.kind]))
    .toEqual([["Chat", "mode"], ["Agent", "mode"]])
  expect(taxonomy.modalities.map((entry) => entry.name)).toEqual([...ARENA_MODALITIES])
  expect(taxonomy.modalities.every((entry) => entry.kind === "modality")).toBe(true)
  // Video was visible only on the Code view; the Agent view showed no
  // Modality picker, so no Agent combination is claimed observed.
  expect(taxonomy.modalities.find((entry) => entry.name === "Video").evidence)
    .toContain("only in the Code view")
  expect(taxonomy.modalities.find((entry) => entry.name === "Text").evidence)
    .toContain("not observed on the Agent view")
  expect(taxonomy.comparisonSurfaces.map((entry) => entry.name)).toEqual(["Side-by-Side"])
  expect(taxonomy.comparisonSurfaces[0].kind).toBe("comparison-surface")
  // Router labels and the compare surface are never axis values.
  for (const bogus of ["Side-by-Side", "Battle", "Max", "MaxRouter", "fixture-max"])
    expect(() => classifyArenaSurface(bogus, "Text")).toThrow("INVALID_ARENA_SURFACE")
  expect(() => classifyArenaSurface("Chat", "Side-by-Side")).toThrow("INVALID_ARENA_SURFACE")
  expect(() => classifyArenaSurface("chat", "text")).toThrow("INVALID_ARENA_SURFACE")
})

test("arena matrix: only Chat+Text/Code are candidates, everything fail-closed", () => {
  const matrix = ARENA_SURFACE_TAXONOMY.matrix
  expect(matrix).toHaveLength(12)
  expect(matrix.filter((cell) => cell.agentCandidate).map((cell) => `${cell.mode}+${cell.modality}`))
    .toEqual(["Chat+Text", "Chat+Code"])
  expect(matrix.every((cell) => cell.chatMapped === false && cell.dispatch === "fail-closed")).toBe(true)
  // Agent (any modality) and Auto are orchestrator-chosen.
  expect(matrix.filter((cell) => cell.orchestratorChosen).map((cell) => `${cell.mode}+${cell.modality}`))
    .toEqual(["Chat+Auto", "Agent+Text", "Agent+Code", "Agent+Auto",
      "Agent+Image", "Agent+Web Search", "Agent+Video"])
  expect(classifyArenaSurface("Chat", "Text").reason).toContain("22")
  expect(classifyArenaSurface("Chat", "Code").reason).toContain("19")
  expect(classifyArenaSurface("Agent", "Text").reason).toContain("no Modality picker")
  expect(classifyArenaSurface("Chat", "Image").agentCandidate).toBe(false)
  expect(classifyArenaSurface("Chat", "Web Search").reason).toContain("unmapped")
  expect(Object.isFrozen(matrix)).toBe(true)
})

test("arena candidate skeletons carry null selector slots and no evidence", () => {
  expect(SITE_SURFACES.arena.candidateSkeletons).toBe(ARENA_CANDIDATE_SKELETONS)
  expect(ARENA_CANDIDATE_SKELETONS.map((entry) => entry.key)).toEqual(["Chat+Text", "Chat+Code"])
  for (const skeleton of ARENA_CANDIDATE_SKELETONS) {
    expect(skeleton.status).toBe("awaiting-signed-in-evidence")
    expect(skeleton.chatMapped).toBe(false)
    expect(skeleton.dispatch).toBe("fail-closed")
    // No production selector is invented: every slot awaits evidence.
    expect(Object.values(skeleton.selectors).every((value) => value === null)).toBe(true)
    expect(skeleton.requiredSelectorSlots).toContain("busy or done")
    expect(Object.keys(skeleton.evidence)).toEqual([...ARENA_CANDIDATE_EVIDENCE])
    expect(Object.values(skeleton.evidence).every((value) => value === false)).toBe(true)
    expect(skeleton.requiredEvidence.join("\n")).toContain("signed-in session")
    expect(skeleton.requiredEvidence.join("\n")).toContain("never self-enables")
  }
  // Production map untouched by the skeleton.
  expect(siteById("arena").selectors).toEqual({})
  expect(() => requireChatMapping(selectorMap(siteById("arena"))))
    .toThrow("BROWSER_MAPPING_REQUIRED")
  // Non-candidates have no skeleton to fill in.
  for (const key of ["Agent+Text", "Chat+Auto", "Chat+Image", "Chat+Web Search",
    "Chat+Video", "Side-by-Side"])
    expect(() => evaluateArenaCandidateMapping(key, {})).toThrow("ARENA_SURFACE_NOT_CANDIDATE")
})

// Synthetic selector bundle: shape only, never a live Arena selector.
const SYNTHETIC_SELECTORS = {
  composer: ".fixture-composer", send: ".fixture-send", newChat: ".fixture-new-chat",
  assistant: ".fixture-answer", busy: ".fixture-busy",
  modelTrigger: ".fixture-model-trigger", modelOptions: ".fixture-model-option",
  modelIdAttribute: "text"
}
const completeEvidence = () => Object.fromEntries(
  ARENA_CANDIDATE_EVIDENCE.map((name) => [name, true]))

test("arena evidence gate: empty, anonymous and synthetic submissions stay closed", () => {
  const empty = evaluateArenaCandidateMapping("Chat+Text", {})
  expect(empty.readyForReviewedMapChange).toBe(false)
  expect(empty.chatMapped).toBe(false)
  expect(empty.dispatch).toBe("fail-closed")
  expect(empty.missing).toContain("evidence:signedInSessionObserved")
  expect(empty.missing).toContain("selector:assistant")
  expect(empty.missing).toContain("selector:busy or done")
  // A complete-looking bundle from anonymous menus or synthetic
  // fixtures never qualifies, however complete its selectors are.
  for (const evidenceSource of ["anonymous-menu", "synthetic-fixture", undefined]) {
    const verdict = evaluateArenaCandidateMapping("Chat+Code", {
      evidenceSource, evidence: completeEvidence(), selectors: SYNTHETIC_SELECTORS
    })
    expect(verdict.readyForReviewedMapChange).toBe(false)
    expect(verdict.missing.join("\n")).toContain("signed-in-owner-machine")
  }
  // Partial evidence names exactly what is missing.
  const partial = evaluateArenaCandidateMapping("Chat+Text", {
    evidenceSource: "signed-in-owner-machine",
    evidence: { ...completeEvidence(), multiTurnCounting: false },
    selectors: SYNTHETIC_SELECTORS
  })
  expect(partial.readyForReviewedMapChange).toBe(false)
  expect(partial.missing).toEqual(["evidence:multiTurnCounting"])
})

test("arena evidence gate: complete signed-in bundle is review-ready, never self-enabling", () => {
  // Simulates a future owner-machine evidence bundle to prove the gate
  // logic; it pins nothing and production stays unmapped.
  const verdict = evaluateArenaCandidateMapping("Chat+Text", {
    evidenceSource: "signed-in-owner-machine",
    evidence: completeEvidence(), selectors: SYNTHETIC_SELECTORS
  })
  expect(verdict).toMatchObject({
    key: "Chat+Text", readyForReviewedMapChange: true,
    chatMapped: false, dispatch: "fail-closed", missing: [], rejected: []
  })
  expect(verdict.nextStep).toContain("reviewed map change")
  expect(siteById("arena").selectors).toEqual({})
  // Unknown evidence fields, non-skeleton selector slots and malformed
  // bundles are rejected, not silently dropped.
  const unknownField = evaluateArenaCandidateMapping("Chat+Text", {
    evidenceSource: "signed-in-owner-machine",
    evidence: { ...completeEvidence(), fixtureGuess: true },
    selectors: SYNTHETIC_SELECTORS
  })
  expect(unknownField.readyForReviewedMapChange).toBe(false)
  expect(unknownField.rejected.join("\n")).toContain("unknown evidence field")
  const turnPair = evaluateArenaCandidateMapping("Chat+Text", {
    evidenceSource: "signed-in-owner-machine", evidence: completeEvidence(),
    selectors: { ...SYNTHETIC_SELECTORS, turnMode: "turn-pair", turn: ".fixture-turn" }
  })
  expect(turnPair.readyForReviewedMapChange).toBe(false)
  expect(turnPair.rejected.join("\n")).toContain("not in the Chat+Text skeleton")
  const badPicker = evaluateArenaCandidateMapping("Chat+Code", {
    evidenceSource: "signed-in-owner-machine", evidence: completeEvidence(),
    selectors: { ...SYNTHETIC_SELECTORS, modelIdAttribute: "onclick" }
  })
  expect(badPicker.readyForReviewedMapChange).toBe(false)
  expect(badPicker.rejected.length).toBeGreaterThan(0)
})

// Synthetic DOM fixture: two answer elements with slot/model dataset,
// the shape a future reviewed reader would have to attribute. Nothing
// here models observed Arena markup.
const fixtureAnswerEl = (slot, modelLabel, text, complete = true) => ({
  dataset: { fixtureSlot: slot, fixtureModel: modelLabel, fixtureComplete: String(complete) },
  textContent: text
})
const observationFromDom = (elements, vote = {}) => ({
  slots: elements.map((el) => ({
    slot: el.dataset.fixtureSlot, modelLabel: el.dataset.fixtureModel,
    answer: el.textContent, complete: el.dataset.fixtureComplete === "true"
  })),
  ...vote
})
const twoAnswers = () => [
  fixtureAnswerEl("slot-a", "fixture-model-a", "Answer from A"),
  fixtureAnswerEl("slot-b", "fixture-model-b", "Answer from B")
]

test("side-by-side design: attribution required, answers never merged, vote unknown closed", () => {
  expect(SITE_SURFACES.arena.sideBySide).toBe(ARENA_SIDE_BY_SIDE)
  expect(ARENA_SIDE_BY_SIDE.chatMapped).toBe(false)
  expect(ARENA_SIDE_BY_SIDE.agentCandidate).toBe(false)
  expect(ARENA_SIDE_BY_SIDE.attribution.mergeAnswers).toBe(false)
  expect(ARENA_SIDE_BY_SIDE.vote.requirement).toBe("unknown")
  expect(ARENA_SIDE_BY_SIDE.vote.unknownRequirement).toBe("fail-closed")
  expect(ARENA_SIDE_BY_SIDE.requiredEvidence.join("\n")).toContain("vote requirement")
  // Perfect attribution still fails closed while the vote requirement
  // is unknown, and returns no answers to consume.
  const unknownVote = evaluateArenaSideBySideTurn(
    observationFromDom(twoAnswers(), { voteRequirement: "unknown" }))
  expect(unknownVote.usable).toBe(false)
  expect(unknownVote.answers).toEqual([])
  expect(unknownVote.mergedAnswer).toBeNull()
  expect(unknownVote.reasons.join("\n")).toContain("vote requirement unknown")
  const unobservedVote = evaluateArenaSideBySideTurn(observationFromDom(twoAnswers()))
  expect(unobservedVote.usable).toBe(false)
})

test("side-by-side: known vote states yield two separate answers or stay closed", () => {
  const notRequired = evaluateArenaSideBySideTurn(
    observationFromDom(twoAnswers().reverse(), { voteRequirement: "not-required" }))
  expect(notRequired.usable).toBe(true)
  expect(notRequired.mergedAnswer).toBeNull()
  expect(notRequired.answers.map((entry) => [entry.slot, entry.modelLabel, entry.answer]))
    .toEqual([["slot-a", "fixture-model-a", "Answer from A"],
      ["slot-b", "fixture-model-b", "Answer from B"]])
  // A required vote blocks use until a human casts it; the driver
  // never votes automatically.
  const awaitingVote = evaluateArenaSideBySideTurn(
    observationFromDom(twoAnswers(), { voteRequirement: "required" }))
  expect(awaitingVote.usable).toBe(false)
  expect(awaitingVote.answers).toEqual([])
  expect(awaitingVote.reasons.join("\n")).toContain("never votes automatically")
  const humanVoted = evaluateArenaSideBySideTurn(observationFromDom(twoAnswers(),
    { voteRequirement: "required", voteCastByHuman: true }))
  expect(humanVoted.usable).toBe(true)
  expect(humanVoted.answers).toHaveLength(2)
})

test("side-by-side: single, surplus, duplicate, incomplete or unattributed answers fail closed", () => {
  const vote = { voteRequirement: "not-required" }
  const cases = [
    observationFromDom(twoAnswers().slice(0, 1), vote),
    observationFromDom([...twoAnswers(),
      fixtureAnswerEl("slot-a", "fixture-model-c", "Surplus")], vote),
    observationFromDom([twoAnswers()[0], twoAnswers()[0]], vote),
    observationFromDom([twoAnswers()[0],
      fixtureAnswerEl("slot-b", "fixture-model-b", "Partial", false)], vote),
    observationFromDom([twoAnswers()[0],
      fixtureAnswerEl("slot-b", "unknown", "Answer from B")], vote),
    observationFromDom([twoAnswers()[0],
      fixtureAnswerEl("slot-b", "", "Answer from B")], vote),
    { answer: "Answer from A Answer from B", ...vote },
    { mergedAnswer: "one merged answer", slots: observationFromDom(twoAnswers()).slots, ...vote }
  ]
  for (const observation of cases) {
    const verdict = evaluateArenaSideBySideTurn(observation)
    expect(verdict.usable).toBe(false)
    expect(verdict.answers).toEqual([])
    expect(verdict.mergedAnswer).toBeNull()
    expect(verdict.reasons.length).toBeGreaterThan(0)
  }
})

test("arena router labels: MaxRouter and -max are orchestrator-chosen, never named models", () => {
  for (const label of ["MaxRouter", "maxrouter", "fixture-model-max",
    "fixture_model_max", "Fixture Model Max"]) {
    const classified = classifyArenaPickerLabel(label)
    expect(classified.kind).toBe("router")
    expect(classified.orchestratorChosen).toBe(true)
    expect(classified.backendModelClaim).toBe(false)
    expect(classified.selectable).toBe("unknown-signed-in")
    expect(classified.listing).toContain("never as a named backend model")
  }
  // "-max" must be a suffix: max inside a name is not a router tier.
  for (const label of ["minimax-fixture", "fixture-max-high", "fixture-model"]) {
    const classified = classifyArenaPickerLabel(label)
    expect(classified.kind).toBe("named-label")
    expect(classified.orchestratorChosen).toBe(false)
    // Still only a visible label: no backend claim, signed-in
    // selectability unproven for every Arena picker row.
    expect(classified.backendModelClaim).toBe(false)
    expect(classified.selectable).toBe("unknown-signed-in")
  }
  expect(() => classifyArenaPickerLabel("")).toThrow("INVALID_ARENA_PICKER_LABEL")
  expect(() => classifyArenaPickerLabel(null)).toThrow("INVALID_ARENA_PICKER_LABEL")
  // Inventory carries both router forms as orchestrator-chosen.
  const routerLabels = SITE_SURFACES.arena.picker.routerLabels
  expect(routerLabels.map((entry) => entry.label)).toEqual(["Max Router", "*-max"])
  expect(routerLabels.every((entry) => entry.kind === "router"
    && entry.orchestratorChosen === true)).toBe(true)
  // A router-labelled slot keeps its router flag through attribution.
  const verdict = evaluateArenaSideBySideTurn(observationFromDom([
    fixtureAnswerEl("slot-a", "MaxRouter", "Router answer"),
    fixtureAnswerEl("slot-b", "fixture-model-max", "Tier answer")
  ], { voteRequirement: "not-required" }))
  expect(verdict.usable).toBe(true)
  expect(verdict.answers.map((entry) => entry.pickerLabel.orchestratorChosen))
    .toEqual([true, true])
})

test("side-by-side: over-long model label is a fail-closed verdict, never a throw", () => {
  const verdict = evaluateArenaSideBySideTurn({
    voteRequirement: "not-required",
    slots: [
      { slot: "slot-a", modelLabel: "x".repeat(300), answer: "A", complete: true },
      { slot: "slot-b", modelLabel: "fixture-model-b", answer: "B", complete: true }
    ]
  })
  expect(verdict.usable).toBe(false)
  expect(verdict.answers).toEqual([])
  expect(verdict.reasons.join("\n")).toContain("exceeds the reviewed bound")
})
