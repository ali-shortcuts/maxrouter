// Arena switcher scope verification against the signed-in structural
// evidence (2026-12-20): Mode Chat/Agent, Modality
// Text/Code/Web Search/Image/Video/Auto, picker filters
// Text/Code/Image/Search, exact spaced "Max Router", @ side-by-side
// as composer state, first-send Terms dialog. Fixtures only: no live
// page, no selector, no bypass, no terms auto-accept.
import { test, expect } from "bun:test"
import {
  ARENA_COMPOSER_SIDE_BY_SIDE, ARENA_MODES, ARENA_PICKER_FILTERS,
  ARENA_SECTIONS, ArenaSectionSwitcher, arenaSection,
  arenaSectionIdentity, classifyArenaStop, collectArenaPicker,
  createArenaSwitcherFixtureDom, decideArenaSectionSwitch,
  evaluateArenaSection, resolveArenaPickerIdentity,
  validateArenaObservation, ARENA_SWITCHER_FIXTURE_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { planArenaSectionSwitch }
  from "../../src/browser/arena-switch-wiring.mjs"
const FP = `arena-account-${"a".repeat(64)}`

const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
function harness(fixtureOptions = {}, { signedIn = false } = {}) {
  const fixture = createArenaSwitcherFixtureDom(fixtureOptions)
  const events = []
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver,
    sections: signedIn ? SIGNED_IN : ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: !signedIn, onEvent: (e) => events.push(e),
    clock: () => 1_700_000_000_000 })
  return { fixture, switcher, events }
}
const rejectsWith = async (promise, code) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error, `expected rejection ${code}`).not.toBeNull()
  expect(error.message).toContain(code)
  expect(error.automaticRetry).toBe(false)
  return error
}

test("taxonomy: six Chat modalities, Agent is a mode, @ is composer state", () => {
  expect(ARENA_MODES).toEqual(["Chat", "Agent"])
  expect(ARENA_SECTIONS.map((s) => [s.id, s.name, s.mode, s.modality,
    s.pickerFilter, s.agentCandidate])).toEqual([
    ["text", "Text", "Chat", "Text", "Text", true],
    ["code", "Code", "Chat", "Code", "Code", true],
    ["search", "Web Search", "Chat", "Web Search", "Search", false],
    ["image", "Image", "Chat", "Image", "Image", false],
    ["video", "Video", "Chat", "Video", null, false],
    ["auto", "Auto", "Chat", "Auto", null, false]
  ])
  expect(ARENA_PICKER_FILTERS).toEqual(["Text", "Code", "Image", "Search"])
  expect(ARENA_COMPOSER_SIDE_BY_SIDE).toMatchObject({
    entry: "@", maxModels: 2, kind: "composer-state",
    section: false, agentCandidate: false })
  expect(arenaSection("Search").id).toBe("search")
  expect(arenaSection("Web Search").id).toBe("search")
  for (const bogus of ["side-by-side", "Side-by-Side", "Agent", "Chat",
    "Max Router", "MaxRouter", "@", "Battle"])
    expect(() => arenaSection(bogus), bogus)
      .toThrow("BROWSER_ARENA_SECTION_UNKNOWN")
  expect(siteById("arena").selectors).toEqual({})
})

test("page scope proof requires Mode Chat + exact Modality + controls", async () => {
  const { fixture } = harness()
  const base = await fixture.driver.observe()
  expect(base).toMatchObject({ mode: "Chat", modality: "Text",
    section: "text", termsRequired: false,
    composer: { sideBySideActive: false, mentionEntry: null,
      mentionModels: [] } })
  expect(evaluateArenaSection("text", base).ok).toBe(true)
  const wrong = [
    [{ mode: "Agent" }, "wrong mode"],
    [{ mode: null }, "mode unproven"],
    [{ modality: "Code" }, "wrong modality"],
    [{ modality: null }, "modality unproven"],
    [{ modeCandidates: [
      { mode: "Chat", label: "Chat", active: false, disabled: false, locked: false },
      { mode: "Agent", label: "Agent", active: true, disabled: false, locked: false }] }, "mode"],
    [{ modeCandidates: [
      { mode: "Chat", label: "Chat", active: true, disabled: false, locked: false },
      { mode: "Chat", label: "Chat", active: false, disabled: false, locked: false }] }, "duplicate"],
    [{ modeCandidates: [
      { mode: "Chat", label: "Agent", active: true, disabled: false, locked: false }] }, "mislabelled"],
    [{ candidates: base.candidates.map((c) => c.section === "code"
      ? { ...c, label: "Coding" } : c) }, "mislabelled"]
  ]
  for (const [patch, fragment] of wrong) {
    const verdict = evaluateArenaSection("text", { ...base, ...patch })
    expect(verdict.ok, JSON.stringify(patch)).toBe(false)
    expect(verdict.reasons.join("; ")).toContain(fragment)
  }
  // Malformed scope evidence is invalid, never defaulted to Chat/Text.
  for (const patch of [{ mode: "chat" }, { modality: "text " },
    { composer: { sideBySideActive: true, mentionEntry: "#",
      mentionModels: [] } },
    { composer: { sideBySideActive: false, mentionEntry: "@",
      mentionModels: ["a"] } },
    { composer: { sideBySideActive: true, mentionEntry: "@",
      mentionModels: ["a", "b", "c"] } },
    { termsRequired: "yes" }, { slots: [] }])
    expect(() => validateArenaObservation({ ...base, ...patch }),
      JSON.stringify(patch)).toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
})

test("Agent mode / wrong modality fail closed before any activation", async () => {
  for (const setup of [
    (f) => f.setMode("Agent"),
    (f) => f.setModality("Code") // modality label drifted from section
  ]) {
    const { fixture, switcher } = harness()
    setup(fixture)
    await rejectsWith(switcher.switchTo("code"),
      "BROWSER_ARENA_WRONG_SECTION")
    expect(fixture.counters.activations).toEqual([])
    expect(switcher.dispatchEligible("text")).toBe(false)
  }
  const signed = harness({}, { signedIn: true })
  signed.fixture.setMode("Agent")
  await rejectsWith(signed.switcher.guardDispatch("text"),
    "BROWSER_ARENA_WRONG_SECTION")
})

test("Image/Video/Web Search switch in fixture, never dispatch", async () => {
  for (const target of ["search", "image", "video"]) {
    const { switcher } = harness({}, { signedIn: true })
    const result = await switcher.switchTo(target)
    expect(result.section).toBe(target)
    expect(result.identity).toMatchObject({ mode: "Chat",
      agentCandidate: false, composerSideBySide: false })
    // Only Web Search mints a scoped model identity; Image/Video
    // labels are observations outside this text bridge.
    expect(result.identity.modelIdentityId === null)
      .toBe(target !== "search")
    expect(switcher.dispatchEligible(target)).toBe(false)
    await rejectsWith(switcher.guardDispatch(target),
      "BROWSER_ARENA_SECTION_UNMAPPED")
  }
})

test("picker filter + search query are catalogue scope, not decoration", async () => {
  const rows = [{ label: "fixture-model-a", selected: true, disabled: false, locked: false }]
  // Code rows under a Text filter (or no filter) prove no Code identity.
  for (const picker of [
    { open: true, virtualized: false, complete: true, filter: "Text", searchQuery: null, rows },
    { open: true, virtualized: false, complete: true, filter: null, searchQuery: null, rows },
    { open: true, virtualized: false, complete: true, searchQuery: null, rows },
    { open: true, virtualized: false, complete: true, filter: "Code", searchQuery: "fixture", rows },
    { open: true, virtualized: false, complete: true, filter: "Search", searchQuery: null, rows }
  ])
    expect(() => resolveArenaPickerIdentity("code", picker,
      { selectedLabel: "fixture-model-a", accountState: "signed-in", accountFingerprint: FP }))
      .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(resolveArenaPickerIdentity("search",
    { open: true, virtualized: false, complete: true, filter: "Search", searchQuery: null, rows },
    { accountState: "signed-in", accountFingerprint: FP }).modality).toBe("Web Search")
  // Video/Auto have no observed picker filter: a picker proves nothing.
  for (const section of ["video", "auto"])
    expect(() => resolveArenaPickerIdentity(section,
      { open: true, virtualized: false, complete: true, filter: "Text", searchQuery: null, rows }, { accountState: "signed-in", accountFingerprint: FP }))
      .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  // Through the driver: landing in Code with a Text-filtered picker
  // stalls identity-unproven and resumes without a second click.
  const { fixture, switcher } = harness({ pickerRows: rows })
  fixture.setPickerFilter("Text")
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(fixture.counters.activations).toEqual(["code"])
  fixture.setPickerFilter("Code")
  const result = await switcher.resume()
  expect(result.identity.pickerFilter).toBe("Code")
  expect(fixture.counters.activations).toEqual(["code"])
  // Filter changing between virtualized windows is scope drift.
  const drifting = { scrollPicker: async () => ({
    open: true, virtualized: true, complete: true, totalCount: 2,
    filter: "Text", rows }) }
  await rejectsWith(collectArenaPicker(drifting, {
    open: true, virtualized: true, complete: false, totalCount: 2,
    filter: "Code", rows }), "BROWSER_ARENA_IDENTITY_DRIFT")
})

test("explicit Max Router only: landing/guard refuse inferred router", async () => {
  for (const label of ["Max Router", "MaxRouter", "fixture-max"]) {
    const { fixture, switcher } = harness(
      { labels: { code: label } }, { signedIn: true })
    const error = await rejectsWith(switcher.switchTo("code"),
      "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
    expect(error.snapshot).toMatchObject({ phase: "stalled",
      activationAttempted: true })
    // Explicit exact-label owner choice resumes, no second click.
    const result = await switcher.resume(
      { explicitOwnerChoice: true, explicitModelLabel: label })
    expect(result.identity).toMatchObject({ label, kind: "router",
      orchestratorChosen: true, backendModelClaim: false })
    expect(fixture.counters.activations).toEqual(["code"])
    expect(switcher.dispatchEligible("code")).toBe(true)
  }
  // A different explicit label never authorizes the landed router.
  const wrong = harness({ labels: { text: "Max Router" } },
    { signedIn: true })
  await rejectsWith(wrong.switcher.guardDispatch("text",
    { explicitOwnerChoice: true, explicitModelLabel: "fixture-model-a" }),
    "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  const guard = await wrong.switcher.guardDispatch("text",
    { explicitOwnerChoice: true, explicitModelLabel: "Max Router" })
  expect(guard.identity.label).toBe("Max Router")
  // Switching away from a page already showing Max Router is allowed:
  // the owner is leaving it, not choosing it.
  const away = harness({ labels: { text: "Max Router" } })
  expect((await away.switcher.switchTo("code")).section).toBe("code")
})

test("Auto requires explicit owner choice before touching the driver", async () => {
  const { fixture, switcher } = harness()
  await rejectsWith(switcher.switchTo("auto"),
    "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  expect(fixture.counters.observes).toBe(0)
  expect(fixture.counters.activations).toEqual([])
  const result = await switcher.switchTo("auto",
    { explicitOwnerChoice: true })
  expect(result.identity).toMatchObject({ kind: "orchestrator",
    orchestratorChosen: true, modelIdentityId: null })
  expect(switcher.dispatchEligible("auto")).toBe(false)
})

test("@ side-by-side is composer state: blocks switch + dispatch, scoped identity", async () => {
  const { fixture, switcher } = harness({}, { signedIn: true })
  fixture.setComposerMentionModels(["fixture-model-a", "fixture-model-b"])
  const obs = await fixture.driver.observe()
  expect(obs.section).toBe("text") // underlying modality, not a section
  expect(obs.composer).toEqual({ sideBySideActive: true,
    mentionEntry: "@",
    mentionModels: ["fixture-model-a", "fixture-model-b"] })
  const verdict = evaluateArenaSection("text", obs)
  expect(verdict.ok).toBe(false)
  expect(verdict.composerSideBySide).toBe(true)
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE")
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE")
  expect(fixture.counters.activations).toEqual([])
  // Identity keeps the pair under the underlying modality, never merged,
  // never an agent candidate, distinct scope from the single label.
  const pair = arenaSectionIdentity("text", { accountState: "signed-in", accountFingerprint: FP,
    composer: obs.composer })
  const single = arenaSectionIdentity("text",
    { label: "fixture-model-a", accountState: "signed-in", accountFingerprint: FP })
  expect(pair).toMatchObject({ kind: "composer-side-by-side",
    section: "text", modality: "Text", label: null,
    agentCandidate: false, composerSideBySide: true })
  expect(pair.slots.map((s) => [s.slot, s.label])).toEqual([
    ["slot-a", "fixture-model-a"], ["slot-b", "fixture-model-b"]])
  expect(pair.scopeKey).not.toBe(single.scopeKey)
  // One mentioned model is an incomplete pair, never a single identity.
  expect(() => arenaSectionIdentity("text", { accountState: "signed-in", accountFingerprint: FP,
    composer: { sideBySideActive: true, mentionEntry: "@",
      mentionModels: ["fixture-model-a"] } }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  // Clearing the composer state restores the normal between-turns switch.
  fixture.setComposerMentionModels([])
  expect((await switcher.switchTo("code")).section).toBe("code")
})

test("Terms dialog is an owner stop, never auto-accepted", async () => {
  const { fixture, switcher } = harness()
  fixture.setTermsRequired(true)
  const stop = classifyArenaStop(await fixture.driver.observe())
  expect(stop).toMatchObject({ kind: "terms-required",
    code: "BROWSER_ARENA_TERMS_REQUIRED",
    action: "owner-accept-in-browser" })
  const error = await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_TERMS_REQUIRED")
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "terms-required", activationAttempted: false })
  expect(fixture.counters.activations).toEqual([])
  expect(fixture.counters.termsAcceptances).toBe(0)
  expect(fixture.driver.acceptTerms).toBeUndefined()
  // Owner accepts in the visible browser (fixture flag clears): the
  // stalled switch resumes and clicks exactly once.
  fixture.setTermsRequired(false)
  expect((await switcher.resume()).section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
  expect(fixture.counters.termsAcceptances).toBe(0)
  // Challenge still outranks terms (human verification first).
  const both = harness()
  both.fixture.setTermsRequired(true); both.fixture.setChallenge(true)
  expect(classifyArenaStop(await both.fixture.driver.observe()).kind)
    .toBe("challenge")
})

test("pure driver decision: proceed / already-there / coded refusals", async () => {
  const { fixture } = harness()
  const base = await fixture.driver.observe()
  expect(decideArenaSectionSwitch({ target: "code", observation: base }))
    .toMatchObject({ action: "switch", from: "text", to: "code",
      mode: "Chat", modality: "Text", pickerFilter: "Code", code: null })
  expect(decideArenaSectionSwitch({ target: "text", observation: base })
    .action).toBe("already-there")
  const cases = [
    [{ target: "code", observation: { ...base, turnState: "generating" } },
      "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS"],
    [{ target: "code",
      observation: { ...base, turnState: "dispatched-uncertain" } },
      "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN"],
    [{ target: "code", observation: { ...base, mode: "Agent" } },
      "BROWSER_ARENA_WRONG_SECTION"],
    [{ target: "auto", observation: base },
      "ARENA_ROUTER_REQUIRES_OWNER_CHOICE"],
    [{ target: "code", observation: { ...base, termsRequired: true } },
      "BROWSER_ARENA_TERMS_REQUIRED"],
    [{ target: "code", observation: { ...base, composer: {
      sideBySideActive: true, mentionEntry: "@",
      mentionModels: ["a", "b"] } } },
      "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE"],
    [{ target: "code", expectedFrom: "image", observation: base },
      "BROWSER_ARENA_SECTION_DRIFT"],
    [{ target: "side-by-side", observation: base },
      "BROWSER_ARENA_SECTION_UNKNOWN"]
  ]
  for (const [input, code] of cases)
    expect(decideArenaSectionSwitch(input), code)
      .toMatchObject({ action: "refuse", code })
  expect(decideArenaSectionSwitch({ target: "auto", observation: base,
    explicitOwnerChoice: true }).action).toBe("switch")
})

test("snapshot carries explicit-choice hash only, restores router resume", async () => {
  const { fixture, switcher } = harness({ labels: { code: "Max Router" } })
  const error = await rejectsWith(switcher.switchTo("code"),
    "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  const snapshot = JSON.parse(JSON.stringify(error.snapshot))
  expect(JSON.stringify(snapshot)).not.toContain("Max Router")
  const restored = ArenaSectionSwitcher.restore(snapshot, {
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true })
  await rejectsWith(restored.resume({ explicitOwnerReauthorization: true }), "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  const result = await restored.resume(
    { explicitOwnerReauthorization: true, explicitOwnerChoice: true,
      explicitModelLabel: "Max Router" })
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
})

test("decision + wiring: already-there Max Router and non-section sources", async () => {
  const { fixture } = harness({ labels: { text: "Max Router" } })
  const base = await fixture.driver.observe()
  expect(decideArenaSectionSwitch({ target: "text", observation: base }))
    .toMatchObject({ action: "refuse",
      code: "ARENA_ROUTER_REQUIRES_OWNER_CHOICE" })
  expect(decideArenaSectionSwitch({ target: "text", observation: base,
    explicitOwnerChoice: true, explicitModelLabel: "Max Router" }).action)
    .toBe("already-there")
  const decision = { action: "switch", targetSection: "text",
    dispatchAllowed: true, substitution: "none", modelLabel: null,
    modelKind: null, backendModelClaim: false }
  for (const currentSection of ["side-by-side", "agent", "maxrouter-label"])
    expect(planArenaSectionSwitch({ decision, currentSection }).code)
      .toBe("BROWSER_ARENA_WRONG_SECTION")
})
