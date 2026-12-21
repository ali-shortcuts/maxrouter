// Shared Arena surface simulator: determinism, surface coverage and
// state grading. Synthetic fixture only — nothing here is live
// evidence, a selector, a signed-in observation or a model claim.
import { test, expect } from "bun:test"
import {
  ARENA_SIMULATOR_GRADES, createArenaSimulator, gradeArenaSimulatorState,
  runArenaScenario
} from "../fixtures/arena-simulator.mjs"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, ARENA_SWITCHER_FIXTURE_SECTIONS,
  collectArenaPicker, resolveArenaPickerIdentity
} from "../../src/browser/arena-switcher.mjs"
import { evaluateArenaLifecycle } from "../../src/browser/arena-lifecycle.mjs"
import { siteById } from "../../src/browser/sites.mjs"

test("simulator is deterministic: same steps, byte-identical trace/snapshot/grade", () => {
  const steps = [
    ["openPicker", { windowSize: 5 }],
    ["setPickerSearch", "fixture-text"],
    ["setPickerSearch", null],
    ["closePicker"],
    ["mention", ["fixture-text-a", "fixture-text-b"]],
    ["clearMentions"],
    ["beginTurn", { termsGate: true }],
    ["simulateHumanTermsChoice"],
    ["beginTurn"],
    ["completeTurn"],
    ["beginTurn"],
    ["completeTurn"]
  ]
  const a = runArenaScenario(createArenaSimulator(), steps)
  const b = runArenaScenario(createArenaSimulator(), steps)
  expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  expect(a.grade.grade).toBe("ready-fixture")
  expect(a.snapshot.lifecycle.assistantCount).toBe(2)
  // A different seed changes only the opaque account fingerprint.
  const c = createArenaSimulator({ seed: "other" })
  expect(c.switcherObservation().accountFingerprint)
    .not.toBe(createArenaSimulator().switcherObservation().accountFingerprint)
  expect(c.switcherObservation().accountFingerprint)
    .toMatch(/^arena-account-[a-f0-9]{64}$/)
  expect(() => runArenaScenario(createArenaSimulator(), [["nope"]]))
    .toThrow("ARENA_SIMULATOR_INVALID")
})

test("simulator never claims live evidence or dispatch, in any state", () => {
  const sim = createArenaSimulator()
  for (const mutate of [
    () => {}, () => sim.setMode("Agent"), () => sim.setChallenge(true),
    () => sim.setHttpStatus(403), () => sim.setHttpStatus(429),
    () => sim.beginTurn(), () => sim.completeTurn()
  ]) {
    mutate()
    const grade = sim.grade()
    expect(grade.liveEvidence).toBe(false)
    expect(grade.evidenceSource).toBe("synthetic-fixture")
    expect(grade.testedClaim).toBeNull()
    expect(grade.dispatchAllowed).toBe(false)
    expect(ARENA_SIMULATOR_GRADES).toContain(grade.grade)
    expect(sim.snapshotState().liveEvidence).toBe(false)
  }
  expect(sim.counters.termsAcceptancesByDriver).toBe(0)
  expect(sim.counters.challengeSolvesByDriver).toBe(0)
  expect(sim.counters.sendsByDriver).toBe(0)
  // Production Arena map is untouched by the fixture.
  expect(siteById("arena").selectors).toEqual({})
})

test("modes and modalities: Chat sections grade ready, Agent grades blocked", () => {
  for (const section of ARENA_SECTIONS) {
    const sim = createArenaSimulator({ section: section.id })
    if (section.id === "auto") {
      expect(sim.grade().grade).toBe("unproven")
      sim.chooseExplicitly(null)
    }
    const grade = sim.grade()
    expect(grade.grade).toBe("ready-fixture")
    expect(grade.agentCandidate).toBe(section.agentCandidate)
    expect(sim.switcherObservation().modality).toBe(section.modality)
  }
  const agent = createArenaSimulator({ mode: "Agent" })
  expect(agent.grade()).toMatchObject({ grade: "blocked", mode: "Agent" })
  expect(agent.grade().blockers.join("\n")).toContain("orchestrator-chosen")
  // Expectation mismatch is an inconsistency, not a silent pass.
  expect(createArenaSimulator().grade({ section: "code" }).grade)
    .toBe("inconsistent")
})

test("picker search/filter/virtualization grade unproven until complete and in scope", async () => {
  const sim = createArenaSimulator()
  sim.openPicker({ windowSize: 5 })
  let picker = sim.pickerObservation()
  expect(picker).toMatchObject({ open: true, virtualized: true,
    complete: false, totalCount: 12, filter: "Text" })
  expect(picker.rows).toHaveLength(5)
  expect(picker.rows[0].label).toBe("Max Router")
  expect(sim.grade().grade).toBe("unproven")
  // Collecting through the driver scroll windows completes it.
  const collected = await collectArenaPicker(sim.driver, picker)
  expect(collected.complete).toBe(true)
  expect(collected.rows).toHaveLength(12)
  expect(sim.counters.pickerScrolls).toBeGreaterThan(0)
  const identity = resolveArenaPickerIdentity("text", collected, {
    selectedLabel: "fixture-text-a", accountState: "signed-in",
    accountFingerprint: sim.switcherObservation().accountFingerprint
  })
  expect(identity).toMatchObject({ section: "text", label: "fixture-text-a",
    kind: "named-label", backendModelClaim: false })
  // Search narrows: rows shrink and identity is unproven.
  sim.setPickerSearch("fixture-text-a")
  picker = sim.pickerObservation()
  expect(picker.rows.map((r) => r.label)).toEqual(["fixture-text-a"])
  expect(sim.grade().blockers.join("\n")).toContain("narrows the catalogue")
  sim.setPickerSearch(null)
  // Wrong filter proves no identity for this section.
  sim.setPickerFilter("Code")
  expect(sim.grade().grade).toBe("unproven")
  expect(sim.grade().blockers.join("\n")).toContain("does not prove Text scope")
  // Locked rows refuse selection; exact labels select.
  sim.setPickerFilter("Text")
  sim.openPicker({ windowSize: null })
  expect(sim.grade().grade).toBe("ready-fixture")
  const locked = sim.pickerObservation().rows.find((r) => r.locked)
  expect(() => sim.selectPickerRow(locked.label)).toThrow("locked/disabled")
  sim.selectPickerRow("fixture-shared")
  expect(sim.selectedLabel).toBe("fixture-shared")
})

test("Max Router and Auto need a recorded explicit owner choice", async () => {
  const sim = createArenaSimulator()
  sim.openPicker()
  sim.selectPickerRow("Max Router")
  expect(sim.grade().grade).toBe("unproven")
  expect(sim.grade().blockers.join("\n")).toContain("router label")
  // The switcher agrees: landing on the router without an explicit
  // exact-label choice stalls; with it, fixture verification passes
  // and still never dispatches.
  const events = []
  const switcher = new ArenaSectionSwitcher({
    driver: sim.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, clock: sim.clock, idgen: sim.idgen,
    onEvent: (e) => events.push(e)
  })
  await expect(switcher.switchTo("text")).rejects
    .toThrow("ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  sim.chooseExplicitly("Max Router")
  expect(sim.grade().grade).toBe("ready-fixture")
  const fresh = new ArenaSectionSwitcher({
    driver: sim.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, clock: sim.clock, idgen: sim.idgen
  })
  const result = await fresh.switchTo("text",
    { explicitOwnerChoice: true, explicitModelLabel: "Max Router" })
  expect(result.identity).toMatchObject({ label: "Max Router",
    kind: "router", orchestratorChosen: true, backendModelClaim: false })
  expect(fresh.dispatchEligible("text")).toBe(false)
})

test("\"@\" side-by-side is composer state: one mention unproven, two blocked", () => {
  const sim = createArenaSimulator()
  sim.mention(["fixture-text-a"])
  expect(sim.grade().grade).toBe("unproven")
  sim.mention(["fixture-text-a", "fixture-text-b"])
  const grade = sim.grade()
  expect(grade.grade).toBe("blocked")
  expect(grade.blockers.join("\n")).toContain("composer state, not a section")
  expect(sim.switcherObservation().composer).toEqual({
    sideBySideActive: true, mentionEntry: "@",
    mentionModels: ["fixture-text-a", "fixture-text-b"]
  })
  expect(() => sim.mention(["a", "b", "c"])).toThrow("at most 2")
  sim.clearMentions()
  expect(sim.grade().grade).toBe("ready-fixture")
})

test("Terms -> Generating/Stop -> done -> follow-up grades each stage", () => {
  const sim = createArenaSimulator()
  sim.beginTurn({ termsGate: true })
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()))
    .toMatchObject({ state: "terms-gate",
      code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED", dispatchState: "not-dispatched" })
  expect(sim.grade()).toMatchObject({ grade: "blocked",
    stopKind: "terms-required", lifecycleState: "terms-gate" })
  // Only the simulated human clears it; the driver never accepts.
  sim.simulateHumanTermsChoice()
  expect(sim.counters.humanTermsChoices).toBe(1)
  expect(sim.counters.termsAcceptancesByDriver).toBe(0)
  sim.beginTurn()
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()).state)
    .toBe("generating")
  expect(sim.grade().grade).toBe("blocked")
  // A parked Stop downgrades generating to unproven, never done.
  sim.setStopControl({ opacityHidden: true })
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()).state)
    .toBe("generating-unproven")
  sim.setStopControl({ opacityHidden: false })
  sim.completeTurn()
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()))
    .toMatchObject({ state: "done", bugPhase: "completion" })
  expect(sim.grade().grade).toBe("ready-fixture")
  // Follow-up turn: same exactly-one rule, follow-up phase.
  sim.beginTurn()
  sim.completeTurn()
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()))
    .toMatchObject({ state: "done", bugPhase: "follow-up-ready",
      assistantBefore: 1, assistantCount: 2 })
  // Incomplete completion shape is landed-unstable, not done.
  sim.beginTurn()
  sim.completeTurn({ actions: false })
  expect(evaluateArenaLifecycle(sim.lifecycleObservation()).state)
    .toBe("answer-landed-unstable")
  expect(sim.grade().grade).toBe("blocked")
})

test("challenge, 403 and 429 are distinct coded stops; challenge outranks 429", async () => {
  const cases = [
    [(s) => s.setChallenge(true), "challenge", "BROWSER_CAPTCHA_REQUIRED"],
    [(s) => s.setHttpStatus(403), "access-denied", "BROWSER_ACCESS_DENIED"],
    [(s) => s.setHttpStatus(429), "rate-limited", "BROWSER_RATE_LIMITED"],
    [(s) => s.setLoginRequired(true), "login-required", "BROWSER_LOGIN_REQUIRED"],
    [(s) => s.setLocked(true), "locked", "BROWSER_ARENA_SECTION_LOCKED"]
  ]
  for (const [inject, kind, code] of cases) {
    const sim = createArenaSimulator()
    inject(sim)
    expect(sim.grade()).toMatchObject({ grade: "blocked",
      stopKind: kind, stopCode: code })
    // A stopped surface does not move under driver activation.
    await sim.driver.activateSection("code")
    expect(sim.section).toBe("text")
  }
  const both = createArenaSimulator()
  both.setHttpStatus(429)
  both.setChallenge(true)
  expect(both.grade().stopKind).toBe("challenge")
  both.simulateHumanChallengeCleared()
  expect(both.counters.challengeSolvesByDriver).toBe(0)
  expect(both.grade().stopKind).toBe("rate-limited")
})

test("inconsistent surfaces grade inconsistent, never ready", () => {
  const dup = createArenaSimulator()
  dup.setCandidateOverrides([
    ...ARENA_SECTIONS.map((s) => ({ section: s.id, label: s.name,
      active: s.id === "text", disabled: false, locked: false })),
    { section: "text", label: "Text", active: true,
      disabled: false, locked: false }
  ])
  expect(dup.grade().grade).toBe("inconsistent")
  const surplus = createArenaSimulator()
  surplus.setAssistantCounts(0, 2)
  expect(surplus.grade()).toMatchObject({ grade: "inconsistent",
    lifecycleState: "ambiguous" })
  const vanished = createArenaSimulator()
  vanished.setAssistantCounts(2, 1)
  expect(vanished.grade().grade).toBe("inconsistent")
  // gradeArenaSimulatorState is the same function sim.grade wraps.
  expect(gradeArenaSimulatorState(createArenaSimulator()).grade)
    .toBe("ready-fixture")
})
