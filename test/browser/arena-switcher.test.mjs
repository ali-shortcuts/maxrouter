// Arena section switcher fixtures (lane B). Synthetic fixture DOM
// only: no website traffic, no dispatch, no live selector anywhere.
// Production Arena stays unmapped; these tests prove the switcher
// state machine, identity scoping and stall/resume decision logic.
import { test, expect } from "bun:test"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, arenaSection,
  arenaSectionIdentity, classifyArenaStop, collectArenaPicker,
  createArenaSwitcherFixtureDom, evaluateArenaSection,
  resolveArenaPickerIdentity, validateArenaObservation,
  ARENA_SWITCHER_FIXTURE_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { createArenaSimulator } from "../fixtures/arena-simulator.mjs"
const FP = `arena-account-${"a".repeat(64)}`

const SIGNED_IN_SECTIONS = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))

function fixtureSwitcher(fixtureOptions = {}, switcherOptions = {}) {
  const fixture = createArenaSwitcherFixtureDom(fixtureOptions)
  const events = []
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, onEvent: (event) => events.push(event),
    clock: () => 1_700_000_000_000, ...switcherOptions
  })
  return { fixture, switcher, events,
    switched: () => events.filter((e) => e.type === "arena-section-switched") }
}
const rejectsWith = async (promise, code) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error, `expected rejection ${code}`).not.toBeNull()
  expect(error.message).toContain(code)
  expect(error.automaticRetry).toBe(false)
  return error
}

test("sections are the six Chat modalities; Battle and case drift rejected", () => {
  expect(ARENA_SECTIONS.map((s) => s.name))
    .toEqual(["Text", "Code", "Web Search", "Image", "Video", "Auto"])
  expect(ARENA_SECTIONS.filter((s) => s.agentCandidate).map((s) => s.id))
    .toEqual(["text", "code"])
  expect(arenaSection("Web Search").id).toBe("search")
  expect(arenaSection("Search").name).toBe("Web Search")
  for (const bogus of ["Battle", "battle", "TEXT", "MaxRouter",
    "Max Router", "Agent", "Chat", "side-by-side", "@", "", null])
    expect(() => arenaSection(bogus)).toThrow("BROWSER_ARENA_SECTION_UNKNOWN")
  // Production Arena map untouched by this module.
  expect(siteById("arena").selectors).toEqual({})
})

test("unmapped sections fail closed before touching the driver", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const production = new ArenaSectionSwitcher({ driver: fixture.driver })
  for (const target of ARENA_SECTIONS) {
    await rejectsWith(production.switchTo(target.id),
      "BROWSER_ARENA_SECTION_UNMAPPED")
    expect(production.isMapped(target.id)).toBe(false)
    expect(production.dispatchEligible(target.id)).toBe(false)
  }
  expect(fixture.counters.observes).toBe(0)
  expect(fixture.counters.activations).toEqual([])
  // Synthetic-fixture evidence never enables a production switcher,
  // and a bare mapped flag without evidence enables nothing.
  for (const sections of [ARENA_SWITCHER_FIXTURE_SECTIONS,
    { code: { mapped: true } },
    { code: { mapped: true, evidenceSource: "anonymous-menu" } }]) {
    const switcher = new ArenaSectionSwitcher(
      { driver: fixture.driver, sections })
    await rejectsWith(switcher.switchTo("code"),
      "BROWSER_ARENA_SECTION_UNMAPPED")
  }
  expect(fixture.counters.observes).toBe(0)
})

test("driver contract is abstract: observe + activateSection or nothing", () => {
  for (const driver of [null, {}, { observe() {} },
    { activateSection() {} }, { observe: "x", activateSection() {} }])
    expect(() => new ArenaSectionSwitcher({ driver }))
      .toThrow("BROWSER_ARENA_DRIVER_INVALID")
})

test("switch Text->Code announces exactly once with scoped identity", async () => {
  const { fixture, switcher, events, switched } = fixtureSwitcher()
  const result = await switcher.switchTo("Code", { expectedFrom: "Text",
    turnSequence: 7 })
  expect(result.switched).toBe(true)
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
  expect(events.map((e) => e.type)).toEqual([
    "arena-section-switch-started", "arena-section-switched"])
  expect(switched()).toHaveLength(1)
  expect(switched()[0]).toMatchObject({ from: "text", to: "code",
    fixture: true, agentCandidate: true, dispatchEligible: false })
  expect(result.identity).toMatchObject({ section: "code",
    label: "fixture-model-a", kind: "named-label", backendModelClaim: false })
  expect(result.identity.modelIdentityId).toMatch(/^ui2-[0-9a-f]{32}$/)
  expect(switcher.phase).toBe("completed")
  expect(switcher.currentSection).toBe("code")
  // Fixture mode never dispatches, even in an agent candidate.
  expect(switcher.dispatchEligible("code")).toBe(false)
  await rejectsWith(switcher.guardDispatch("code"),
    "BROWSER_ARENA_SECTION_UNMAPPED")
  // Resume after completion is a no-op and never re-announces.
  const again = await switcher.resume()
  expect(again.section).toBe("code")
  expect(switched()).toHaveLength(1)
  expect(fixture.counters.activations).toEqual(["code"])
})

test("every section is switchable in fixture; non-candidates never dispatch", async () => {
  for (const target of ["search", "image", "video"]) {
    const { switcher, switched } = fixtureSwitcher()
    const result = await switcher.switchTo(target)
    expect(result.section).toBe(target)
    expect(result.identity.agentCandidate).toBe(false)
    expect(switched()[0].dispatchEligible).toBe(false)
    expect(switcher.dispatchEligible(target)).toBe(false)
  }
  const auto = await fixtureSwitcher().switcher.switchTo("auto",
    { explicitOwnerChoice: true })
  expect(auto.identity).toMatchObject({ kind: "orchestrator",
    orchestratorChosen: true, modelIdentityId: null })
  // "@" side-by-side is composer state, never a switch target.
  await rejectsWith(fixtureSwitcher().switcher.switchTo("side-by-side"),
    "BROWSER_ARENA_SECTION_UNKNOWN")
})

test("simulated signed-in mapping: only Text/Code become dispatch-eligible", async () => {
  // Logic proof with a simulated evidence config; pins nothing live.
  const fixture = createArenaSwitcherFixtureDom()
  const switcher = new ArenaSectionSwitcher({ driver: fixture.driver,
    sections: SIGNED_IN_SECTIONS })
  await switcher.switchTo("code")
  expect(switcher.dispatchEligible("code")).toBe(true)
  expect(switcher.dispatchEligible("text")).toBe(false)
  const guard = await switcher.guardDispatch("code")
  expect(guard.dispatchEligible).toBe(true)
  await switcher.switchTo("search")
  expect(switcher.dispatchEligible("search")).toBe(false)
  await rejectsWith(switcher.guardDispatch("search"),
    "BROWSER_ARENA_SECTION_UNMAPPED")
  await switcher.switchTo("auto", { explicitOwnerChoice: true })
  await rejectsWith(switcher.guardDispatch("auto"),
    "BROWSER_ARENA_SECTION_UNMAPPED")
})

test("already in target section: verified, no click, no announcement", async () => {
  const { fixture, switcher, events } = fixtureSwitcher()
  const result = await switcher.switchTo("text")
  expect(result).toMatchObject({ switched: false, alreadyThere: true })
  expect(fixture.counters.activations).toEqual([])
  expect(events).toEqual([])
})

test("identity is scoped per section and account state; router labels stay router", () => {
  const text = arenaSectionIdentity("text",
    { label: "fixture-model-a", accountState: "signed-in", accountFingerprint: FP })
  const code = arenaSectionIdentity("code",
    { label: "fixture-model-a", accountState: "signed-in", accountFingerprint: FP })
  const search = arenaSectionIdentity("search",
    { label: "fixture-model-a", accountState: "signed-in", accountFingerprint: FP })
  const guest = arenaSectionIdentity("text",
    { label: "fixture-model-a", accountState: "guest" })
  const ids = [text, code, search].map((i) => i.modelIdentityId)
  expect(new Set(ids).size).toBe(3)
  expect(new Set([text, code, search, guest].map((i) => i.scopeKey)).size)
    .toBe(4)
  for (const label of ["Max Router", "MaxRouter", "fixture-model-max"]) {
    const router = arenaSectionIdentity("text",
      { label, accountState: "signed-in", accountFingerprint: FP })
    expect(router).toMatchObject({ kind: "router",
      orchestratorChosen: true, backendModelClaim: false })
  }
  expect(() => arenaSectionIdentity("text",
    { label: "unknown", accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(() => arenaSectionIdentity("side-by-side",
    { label: "fixture-model-a", accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_SECTION_UNKNOWN")
  const composer = (mentionModels) => ({ sideBySideActive: true,
    mentionEntry: "@", mentionModels })
  expect(() => arenaSectionIdentity("text", { accountState: "signed-in", accountFingerprint: FP,
    composer: composer(["fixture-model-a"]) }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  const routerSlot = arenaSectionIdentity("text",
    { accountState: "signed-in", accountFingerprint: FP,
      composer: composer(["Max Router", "fixture-model-b"]) })
  expect(routerSlot.slots[0]).toMatchObject({ slot: "slot-a", kind: "router",
    orchestratorChosen: true })
})

test("transitions only between turns: every other state refuses, no click", async () => {
  for (const turnState of ["composing", "dispatch-pending", "generating",
    "awaiting-tool-result", "unknown"]) {
    const { fixture, switcher } = fixtureSwitcher({ turnState })
    await rejectsWith(switcher.switchTo("code"),
      "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS")
    expect(fixture.counters.activations).toEqual([])
  }
  for (const flag of ["setBusy", "setDraftPresent"]) {
    const { fixture, switcher } = fixtureSwitcher()
    fixture[flag](true)
    await rejectsWith(switcher.switchTo("code"),
      "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS")
    expect(fixture.counters.activations).toEqual([])
  }
})

test("uncertain turn blocks switching, checkpoints uncertain, never resent", async () => {
  const fixture = createArenaSwitcherFixtureDom(
    { turnState: "dispatched-uncertain" })
  let sends = 0
  const driver = { ...fixture.driver, send: async () => { sends++ } }
  const switcher = new ArenaSectionSwitcher({ driver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  const error = await rejectsWith(switcher.switchTo("code",
    { turnSequence: 3 }), "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(fixture.counters.activations).toEqual([])
  expect(sends).toBe(0)
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    dispatchState: "uncertain", checkpointPhase: "dispatched-uncertain",
    from: "text", to: "code", turnSequence: 3 })
  // Even after the surface looks calm, the checkpointed uncertainty
  // blocks resume; it is reconciled elsewhere, never resent here.
  fixture.setTurnState("between-turns")
  await rejectsWith(switcher.resume(),
    "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(sends).toBe(0)
  expect(fixture.counters.activations).toEqual([])
  // Restored from the snapshot, the uncertainty survives a restart.
  const restored = ArenaSectionSwitcher.restore(error.snapshot,
    { driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  await rejectsWith(restored.resume(), "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(sends).toBe(0)
})

test("wrong-section and drift detection: expectedFrom, assert, landing", async () => {
  const { fixture, switcher } = fixtureSwitcher()
  const drift = await rejectsWith(
    switcher.switchTo("code", { expectedFrom: "search" }),
    "BROWSER_ARENA_SECTION_DRIFT")
  expect(drift.snapshot.phase).toBe("drifted")
  expect(fixture.counters.activations).toEqual([])
  await rejectsWith(switcher.assertSection("code"),
    "BROWSER_ARENA_WRONG_SECTION")
  const verdict = evaluateArenaSection("code", await fixture.driver.observe())
  expect(verdict).toMatchObject({ ok: false, observed: "text",
    wrongSection: true })
  // Drift after a verified section blocks dispatch, no corrective click.
  const second = fixtureSwitcher()
  await second.switcher.switchTo("code")
  second.fixture.setSection("search")
  await rejectsWith(second.switcher.assertSection("code"),
    "BROWSER_ARENA_SECTION_DRIFT")
  expect(second.fixture.counters.activations).toEqual(["code"])
  // Landing in a third section mid-switch is drift, never corrected.
  const third = fixtureSwitcher({ onActivate: (id, api) =>
    api.setSection("search") })
  // Fixture would set section=code after the hook; override via wrapper.
  const landingDriver = { ...third.fixture.driver,
    activateSection: async (id) => {
      await third.fixture.driver.activateSection(id)
      third.fixture.setSection("search")
    } }
  const landing = new ArenaSectionSwitcher({ driver: landingDriver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  await rejectsWith(landing.switchTo("code"), "BROWSER_ARENA_SECTION_DRIFT")
  expect(third.fixture.counters.activations).toEqual(["code"])
  expect(landing.phase).toBe("drifted")
  await rejectsWith(landing.resume(), "BROWSER_ARENA_SWITCH_CONFLICT")
})

test("duplicate section controls and duplicate active controls are ambiguous", async () => {
  const candidates = ARENA_SECTIONS.map((s) => ({ section: s.id,
    label: s.name, active: s.id === "text", disabled: false, locked: false }))
  const dupTarget = fixtureSwitcher({ candidates: [...candidates,
    { section: "code", label: "Code", active: false,
      disabled: false, locked: false }] })
  await rejectsWith(dupTarget.switcher.switchTo("code"),
    "BROWSER_ARENA_SECTION_AMBIGUOUS")
  expect(dupTarget.fixture.counters.activations).toEqual([])
  const dupActive = fixtureSwitcher({ candidates: candidates.map((c) =>
    c.section === "code" ? { ...c, active: true } : c) })
  await rejectsWith(dupActive.switcher.switchTo("code"),
    "BROWSER_ARENA_SECTION_AMBIGUOUS")
  expect(dupActive.fixture.counters.activations).toEqual([])
  const missing = fixtureSwitcher({ candidates:
    candidates.filter((c) => c.section !== "code") })
  await rejectsWith(missing.switcher.switchTo("code"),
    "BROWSER_ARENA_SECTION_UNMAPPED")
  expect(missing.fixture.counters.activations).toEqual([])
})

test("locked, 429, challenge and login stops, challenge first", async () => {
  const lockedTarget = fixtureSwitcher({ candidates:
    ARENA_SECTIONS.map((s) => ({ section: s.id, label: s.name,
      active: s.id === "text", disabled: false,
      locked: s.id === "code" })) })
  const lockedError = await rejectsWith(
    lockedTarget.switcher.switchTo("code"), "BROWSER_ARENA_SECTION_LOCKED")
  expect(lockedError.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "locked", activationAttempted: false })
  expect(lockedTarget.fixture.counters.activations).toEqual([])

  for (const [setup, code, stopKind] of [
    [(f) => f.setRateLimited(true), "BROWSER_RATE_LIMITED", "rate-limited"],
    [(f) => f.setChallenge(true), "BROWSER_CAPTCHA_REQUIRED", "challenge"],
    [(f) => f.setLocked(true), "BROWSER_ARENA_SECTION_LOCKED", "locked"],
    [(f) => f.setLoginRequired(true), "BROWSER_LOGIN_REQUIRED", "login-required"],
    [(f) => f.setAccountState("guest"), "BROWSER_LOGIN_REQUIRED", "login-required"]
  ]) {
    const { fixture, switcher } = fixtureSwitcher()
    setup(fixture)
    const error = await rejectsWith(switcher.switchTo("code"), code)
    expect(error.stopKind).toBe(stopKind)
    expect(fixture.counters.activations).toEqual([])
  }
  // 429 + visible challenge waits for the human, not a pacing stop.
  const both = fixtureSwitcher()
  both.fixture.setRateLimited(true); both.fixture.setChallenge(true)
  const stop = classifyArenaStop(await both.fixture.driver.observe())
  expect(stop).toMatchObject({ kind: "challenge",
    code: "BROWSER_CAPTCHA_REQUIRED", action: "solve-in-browser" })
  await rejectsWith(both.switcher.switchTo("code"),
    "BROWSER_CAPTCHA_REQUIRED")
})

test("mid-switch challenge after landing: resume verifies, no re-click", async () => {
  const { fixture, switcher, switched } = fixtureSwitcher({
    onActivate: (id, api) => { api.setSection(id); api.setChallenge(true) }
  })
  const error = await rejectsWith(switcher.switchTo("code",
    { turnSequence: 5 }), "BROWSER_CAPTCHA_REQUIRED")
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "challenge", activationAttempted: true,
    checkpointPhase: "paused-challenge", from: "text", to: "code" })
  expect(fixture.counters.activations).toEqual(["code"])
  // Still challenged: resume stays stalled, clicks nothing.
  await rejectsWith(switcher.resume({ turnSequence: 5 }),
    "BROWSER_CAPTCHA_REQUIRED")
  expect(fixture.counters.activations).toEqual(["code"])
  fixture.setChallenge(false)
  const result = await switcher.resume({ turnSequence: 5 })
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
  expect(switched()).toHaveLength(1)
})

test("mid-switch challenge before landing: resume will not blindly re-click", async () => {
  const { fixture, switcher, switched } = fixtureSwitcher({
    onActivate: (id, api) => api.setChallenge(true)
  })
  await rejectsWith(switcher.switchTo("code"), "BROWSER_CAPTCHA_REQUIRED")
  expect(fixture.section).toBe("text")
  fixture.setChallenge(false)
  fixture.setOnActivate(null)
  // Activation outcome unknown: plain resume refuses to click again.
  const uncertain = await rejectsWith(switcher.resume(),
    "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(uncertain.snapshot.activationAttempted).toBe(true)
  expect(fixture.counters.activations).toEqual(["code"])
  // Only an explicit owner retry may activate a second time.
  const result = await switcher.resume({ explicitRetryActivation: true })
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code", "code"])
  expect(switched()).toHaveLength(1)
})

test("mid-switch 429 stalls with checkpoint phase and resumes clean", async () => {
  const { fixture, switcher, switched } = fixtureSwitcher({
    onActivate: (id, api) => { api.setSection(id); api.setRateLimited(true) }
  })
  const error = await rejectsWith(switcher.switchTo("code"),
    "BROWSER_RATE_LIMITED")
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "rate-limited", checkpointPhase: "failed-resumable" })
  fixture.setRateLimited(false)
  await switcher.resume()
  expect(fixture.counters.activations).toEqual(["code"])
  expect(switched()).toHaveLength(1)
})

test("snapshot/restore mid-switch survives restart; tampering refused", async () => {
  const { fixture, switcher, switched } = fixtureSwitcher({
    onActivate: (id, api) => { api.setSection(id); api.setChallenge(true) }
  })
  const error = await rejectsWith(switcher.switchTo("code",
    { turnSequence: 9 }), "BROWSER_CAPTCHA_REQUIRED")
  const snapshot = JSON.parse(JSON.stringify(error.snapshot))
  // Hash-only: no visible label text rides in the snapshot.
  expect(JSON.stringify(snapshot)).not.toContain("fixture-model-a")
  fixture.setChallenge(false)
  const events = []
  const restored = ArenaSectionSwitcher.restore(snapshot, {
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, onEvent: (e) => events.push(e) })
  expect(restored.phase).toBe("stalled")
  await rejectsWith(restored.resume({ turnSequence: 10 }),
    "BROWSER_ARENA_SWITCH_CONFLICT")
  const result = await restored.resume({ turnSequence: 9, explicitOwnerReauthorization: true })
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
  expect(events.filter((e) => e.type === "arena-section-switched"))
    .toHaveLength(1)
  expect(switched()).toHaveLength(0)
  // Tampered, extended and cross-mode snapshots never restore.
  const deps = { driver: fixture.driver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true }
  expect(() => ArenaSectionSwitcher.restore(
    { ...snapshot, to: "search" }, deps))
    .toThrow("BROWSER_ARENA_SNAPSHOT_INVALID")
  expect(() => ArenaSectionSwitcher.restore(
    { ...snapshot, prompt: "smuggled" }, deps))
    .toThrow("BROWSER_ARENA_SNAPSHOT_INVALID")
  expect(() => ArenaSectionSwitcher.restore(snapshot,
    { driver: fixture.driver, sections: SIGNED_IN_SECTIONS }))
    .toThrow("BROWSER_ARENA_SNAPSHOT_INVALID")
})

test("announce failure stalls; resume re-announces only, exactly once delivered", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  let attempts = 0, delivered = 0
  const switcher = new ArenaSectionSwitcher({ driver: fixture.driver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true,
    onEvent: (event) => {
      if (event.type !== "arena-section-switched") return
      attempts++
      if (attempts === 1) throw new Error("announcer down")
      delivered++
    } })
  const error = await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "announce-failed", announced: false })
  expect(fixture.section).toBe("code")
  await switcher.resume()
  expect(attempts).toBe(2)
  expect(delivered).toBe(1)
  expect(fixture.counters.activations).toEqual(["code"])
})

test("activation that does not take fails without automatic re-click", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  let working = false
  const driver = { ...fixture.driver,
    activateSection: async (id) => {
      if (working) return fixture.driver.activateSection(id)
      fixture.counters.activations.push(id)
    } }
  const switcher = new ArenaSectionSwitcher({ driver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  await rejectsWith(switcher.switchTo("code"), "BROWSER_ARENA_WRONG_SECTION")
  expect(switcher.phase).toBe("failed")
  expect(fixture.counters.activations).toEqual(["code"])
  await rejectsWith(switcher.resume(), "BROWSER_ARENA_SWITCH_CONFLICT")
  // A new explicit switch is the only way to click again.
  working = true
  const result = await switcher.switchTo("code")
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code", "code"])
})

test("conflicting switch while stalled refused; same target resumes", async () => {
  const { fixture, switcher } = fixtureSwitcher({
    onActivate: (id, api) => { api.setSection(id); api.setChallenge(true) }
  })
  await rejectsWith(switcher.switchTo("code"), "BROWSER_CAPTCHA_REQUIRED")
  await rejectsWith(switcher.switchTo("search"),
    "BROWSER_ARENA_SWITCH_CONFLICT")
  fixture.setChallenge(false)
  const result = await switcher.switchTo("code")
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
})

test("duplicate picker labels, duplicate selection, trigger mismatch fail closed", async () => {
  const rows = [
    { label: "fixture-model-a", selected: true, disabled: false, locked: false },
    { label: "fixture-model-a", selected: false, disabled: false, locked: false },
    { label: "fixture-model-b", selected: false, disabled: false, locked: false }
  ]
  expect(() => resolveArenaPickerIdentity("code",
    { open: true, virtualized: false, complete: true, filter: "Code", searchQuery: null, rows }, { selectedLabel: "fixture-model-a",
      accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_SECTION_AMBIGUOUS")
  expect(() => resolveArenaPickerIdentity("code", { open: true, virtualized: false, complete: true, filter: "Code", searchQuery: null, rows: [
    { label: "fixture-model-a", selected: true, disabled: false, locked: false },
    { label: "fixture-model-b", selected: true, disabled: false, locked: false }] },
    { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(() => resolveArenaPickerIdentity("code", { open: true, virtualized: false, complete: true, filter: "Code", searchQuery: null, rows: [
    { label: "fixture-model-a", selected: true, disabled: false, locked: false }] },
    { selectedLabel: "fixture-model-b", accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_DRIFT")
  expect(() => resolveArenaPickerIdentity("code", { open: true, virtualized: false, complete: true, filter: "Code", searchQuery: null, rows: [
    { label: "fixture-model-a", selected: true, disabled: false, locked: true }] },
    { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_SECTION_LOCKED")
  // Through the switcher: identity ambiguity after landing keeps the
  // pending switch resumable without a second click.
  const { fixture, switcher } = fixtureSwitcher({ pickerRows: rows })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_SECTION_AMBIGUOUS")
  expect(fixture.section).toBe("code")
  fixture.setPickerRows([{ label: "fixture-model-a", selected: true, disabled: false, locked: false }])
  const result = await switcher.resume()
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
})

test("virtualized picker: collected windows prove identity, gaps fail closed", async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    label: `fixture-model-${i}`, rowKey: `row-${i}`,
    selected: i === 7, disabled: false, locked: false }))
  const { fixture, switcher } = fixtureSwitcher({
    labels: { code: "fixture-model-7" }, pickerRows: rows,
    pickerWindowSize: 3 })
  const result = await switcher.switchTo("code")
  expect(result.identity.label).toBe("fixture-model-7")
  expect(fixture.counters.scrolls).toBeGreaterThan(0)
  expect(fixture.counters.scrolls).toBeLessThanOrEqual(4)

  // No scroll capability: identity unproven, never guessed.
  const stuck = fixtureSwitcher({ labels: { code: "fixture-model-7" },
    pickerRows: rows, pickerWindowSize: 3 })
  const noScroll = { observe: stuck.fixture.driver.observe,
    activateSection: stuck.fixture.driver.activateSection }
  const stuckSwitcher = new ArenaSectionSwitcher({ driver: noScroll,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  await rejectsWith(stuckSwitcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")

  // Duplicate label under two row keys across windows is ambiguous.
  const dupRows = [
    { label: "fixture-model-a", rowKey: "row-1", selected: true, disabled: false, locked: false },
    { label: "fixture-model-b", rowKey: "row-2", selected: false, disabled: false, locked: false },
    { label: "fixture-model-a", rowKey: "row-3", selected: false, disabled: false, locked: false }
  ]
  const dup = fixtureSwitcher({ pickerRows: dupRows, pickerWindowSize: 2 })
  await rejectsWith(dup.switcher.switchTo("code"),
    "BROWSER_ARENA_SECTION_AMBIGUOUS")

  // A row changing state between windows is drift.
  let windowIndex = 0
  const driftingDriver = { scrollPicker: async () => {
    windowIndex++
    return { open: true, virtualized: true, complete: windowIndex > 1,
      totalCount: null, rows: [
        { label: "fixture-model-a", rowKey: "row-1",
          selected: windowIndex === 1, disabled: false, locked: false },
        { label: "fixture-model-b", rowKey: "row-2", selected: false, disabled: false, locked: false }] }
  } }
  await rejectsWith(collectArenaPicker(driftingDriver,
    { open: true, virtualized: true, complete: false, totalCount: null,
      rows: [{ label: "fixture-model-a", rowKey: "row-1", selected: true, disabled: false, locked: false }] }),
    "BROWSER_ARENA_IDENTITY_DRIFT")

  // Endless fresh windows stop at the bound, still unproven.
  let counter = 0
  const endless = { scrollPicker: async () => ({ open: true,
    virtualized: true, complete: false, totalCount: null,
    rows: [{ label: `fixture-model-${counter}`, rowKey: `row-${counter++}`,
      selected: false, disabled: false, locked: false }] }) }
  await rejectsWith(collectArenaPicker(endless,
    { open: true, virtualized: true, complete: false, totalCount: null,
      rows: [{ label: "fixture-model-x", rowKey: "row-x", selected: true, disabled: false, locked: false }] },
    { maxWindows: 4 }), "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(counter).toBeLessThanOrEqual(4)

  // Fewer rows than the proven total never proves identity.
  expect(() => resolveArenaPickerIdentity("code",
    { open: true, virtualized: false, complete: true, totalCount: 5,
      filter: "Code",
      rows: [{ label: "fixture-model-a", selected: true, disabled: false, locked: false }] },
    { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("identity unproven at target stalls and resumes without re-click", async () => {
  const { fixture, switcher, switched } = fixtureSwitcher(
    { labels: { code: "unknown" } })
  const error = await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "identity-unproven", activationAttempted: true })
  fixture.setLabel("code", "fixture-model-a")
  await switcher.resume()
  expect(fixture.counters.activations).toEqual(["code"])
  expect(switched()).toHaveLength(1)
})

test("account state changing mid-switch is identity drift", async () => {
  const { fixture, switcher } = fixtureSwitcher({
    onActivate: (id, api) => api.setAccountState("unknown") })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_DRIFT")
  expect(fixture.counters.activations).toEqual(["code"])
})

test("@ composer side-by-side blocks switching until cleared", async () => {
  const { fixture, switcher } = fixtureSwitcher(
    { composerMentionModels: ["fixture-model-a", "unknown"] })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE")
  expect(fixture.counters.activations).toEqual([])
  fixture.setComposerMentionModels([])
  const result = await switcher.switchTo("code")
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
})

test("source section unmapped refuses even when target is mapped", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const switcher = new ArenaSectionSwitcher({ driver: fixture.driver,
    fixture: true, sections: { code:
      { mapped: true, evidenceSource: "synthetic-fixture" } } })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_SECTION_UNMAPPED")
  expect(fixture.counters.activations).toEqual([])
})

test("malformed observations fail closed with no click", async () => {
  const base = await createArenaSwitcherFixtureDom().driver.observe()
  for (const raw of [null, [], { ...base, prompt: "x" },
    { ...base, candidates: "x" }, { ...base, turnState: "sleeping" },
    { ...base, section: "Battle" }, { ...base, busy: "yes" },
    { ...base, selectedLabel: "x".repeat(300) },
    { ...base, candidates: [{ section: "code", label: "Code",
      selector: ".guessed" }] }])
    expect(() => validateArenaObservation(raw))
      .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  const fixture = createArenaSwitcherFixtureDom()
  const hostile = { ...fixture.driver,
    observe: async () => ({ ...base, section: "code",
      candidates: base.candidates, transcript: "private" }) }
  const switcher = new ArenaSectionSwitcher({ driver: hostile,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_OBSERVATION_INVALID")
  expect(fixture.counters.activations).toEqual([])
})

test("driver failures keep only bounded codes, never raw page text", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const driver = { ...fixture.driver,
    activateSection: async () => {
      throw new Error("BROWSER_CAPTCHA_REQUIRED: secret page text https://x")
    } }
  const switcher = new ArenaSectionSwitcher({ driver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  const error = await rejectsWith(switcher.switchTo("code"),
    "BROWSER_CAPTCHA_REQUIRED")
  expect(error.message).not.toContain("secret")
  expect(error.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "challenge", activationAttempted: true })
  const unknown = new ArenaSectionSwitcher({
    driver: { ...fixture.driver, activateSection: async () => {
      throw new Error("totally unexpected private failure") } },
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  const unknownError = await rejectsWith(unknown.switchTo("code"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(unknownError.message).not.toContain("private")
})

test("abandon clears a stalled switch without clicking or resending", async () => {
  const { fixture, switcher } = fixtureSwitcher({
    onActivate: (id, api) => { api.setSection(id); api.setChallenge(true) }
  })
  await rejectsWith(switcher.switchTo("code"), "BROWSER_CAPTCHA_REQUIRED")
  const snapshot = switcher.abandon()
  expect(snapshot.phase).toBe("idle")
  await rejectsWith(switcher.resume(), "BROWSER_ARENA_SWITCH_CONFLICT")
  expect(fixture.counters.activations).toEqual(["code"])
})

test("turn starting mid-switch blocks verification until between turns again", async () => {
  const { fixture, switcher, switched } = fixtureSwitcher({
    onActivate: (id, api) => api.setTurnState("generating") })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS")
  expect(fixture.section).toBe("code")
  expect(switched()).toHaveLength(0)
  fixture.setTurnState("between-turns")
  const result = await switcher.resume()
  expect(result.section).toBe("code")
  expect(fixture.counters.activations).toEqual(["code"])
  expect(switched()).toHaveLength(1)
})

test("requested and announcing phase snapshots restore without re-click or re-announce", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const snapshots = {}
  let switcher
  switcher = new ArenaSectionSwitcher({ driver: fixture.driver,
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true,
    onEvent: (event) => { snapshots[event.type] = switcher.snapshot() } })
  await switcher.switchTo("code")
  expect(snapshots["arena-section-switch-started"]).toMatchObject({
    phase: "requested", activationAttempted: false, announced: false })
  expect(snapshots["arena-section-switched"]).toMatchObject({
    phase: "announcing", activationAttempted: true, announced: true })
  // Crash after announcement: restored resume completes silently.
  const events = []
  const restored = ArenaSectionSwitcher.restore(
    snapshots["arena-section-switched"], { driver: fixture.driver,
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true,
      onEvent: (e) => events.push(e) })
  const result = await restored.resume({ explicitOwnerReauthorization: true })
  expect(result.section).toBe("code")
  expect(events).toEqual([])
  expect(fixture.counters.activations).toEqual(["code"])
  // Crash before activation: restored resume performs the one click.
  const fresh = createArenaSwitcherFixtureDom()
  const restoredEarly = ArenaSectionSwitcher.restore(
    snapshots["arena-section-switch-started"], { driver: fresh.driver,
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
  const early = await restoredEarly.resume({ explicitOwnerReauthorization: true })
  expect(early.section).toBe("code")
  expect(fresh.counters.activations).toEqual(["code"])
})

test("virtualized picker repeating one window fails closed, bounded scrolls", async () => {
  const window = { open: true, virtualized: true, complete: false,
    totalCount: 10, rows: [{ label: "fixture-model-a", rowKey: "row-1",
      selected: true, disabled: false, locked: false }] }
  let scrolls = 0
  const driver = { scrollPicker: async () => { scrolls++; return window } }
  await rejectsWith(collectArenaPicker(driver, window),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(scrolls).toBe(1)
})

test("guardDispatch refuses wrong section and mid-turn surfaces", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const switcher = new ArenaSectionSwitcher({ driver: fixture.driver,
    sections: SIGNED_IN_SECTIONS })
  await rejectsWith(switcher.guardDispatch("code"),
    "BROWSER_ARENA_WRONG_SECTION")
  fixture.setTurnState("generating")
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS")
  fixture.setTurnState("dispatched-uncertain")
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(fixture.counters.activations).toEqual([])
})

// Shared simulator lane: the same deterministic surface the
// lifecycle/picker/host tests use, driven through the real switcher.
// Synthetic fixture only; fixture mode never dispatches.
test("simulator surface switches Text->Code with a virtualized picker open", async () => {
  const sim = createArenaSimulator()
  sim.openPicker({ windowSize: 5 })
  expect(sim.grade().grade).toBe("unproven") // window incomplete
  const events = []
  const switcher = new ArenaSectionSwitcher({
    driver: sim.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, clock: sim.clock, idgen: sim.idgen,
    onEvent: (event) => events.push(event)
  })
  const result = await switcher.switchTo("Code", { expectedFrom: "Text" })
  expect(result).toMatchObject({ switched: true, section: "code" })
  expect(result.identity).toMatchObject({ section: "code",
    label: "fixture-code-a", kind: "named-label" })
  expect(sim.counters.activations).toEqual(["code"])
  expect(sim.counters.pickerScrolls).toBeGreaterThan(0)
  expect(events.filter((e) => e.type === "arena-section-switched"))
    .toHaveLength(1)
  expect(switcher.dispatchEligible("code")).toBe(false)
  expect(sim.grade({ section: "code" }).liveEvidence).toBe(false)
})

test("simulator stops and composer/Agent state refuse switching, grade agrees", async () => {
  const cases = [
    [(s) => s.setChallenge(true), "BROWSER_CAPTCHA_REQUIRED", "challenge"],
    [(s) => s.setHttpStatus(403), "BROWSER_ACCESS_DENIED", "access-denied"],
    [(s) => s.setHttpStatus(429), "BROWSER_RATE_LIMITED", "rate-limited"],
    [(s) => s.setTermsRequired(true), "BROWSER_ARENA_TERMS_REQUIRED", "terms-required"],
    [(s) => s.mention(["fixture-text-a", "fixture-text-b"]),
      "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE", null],
    [(s) => s.setMode("Agent"), "BROWSER_ARENA_WRONG_SECTION", null]
  ]
  for (const [inject, code, stopKind] of cases) {
    const sim = createArenaSimulator()
    inject(sim)
    const switcher = new ArenaSectionSwitcher({
      driver: sim.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
      fixture: true, clock: sim.clock, idgen: sim.idgen
    })
    await rejectsWith(switcher.switchTo("code"), code)
    expect(sim.counters.activations).toEqual([])
    expect(sim.section).toBe("text")
    expect(sim.grade()).toMatchObject({ grade: "blocked", stopKind,
      dispatchAllowed: false })
  }
  expect(createArenaSimulator().counters.termsAcceptancesByDriver).toBe(0)
})

const DRIVER_STOP_TABLE = [
  ["ARENA_TERMS_HUMAN_CHOICE_REQUIRED", "terms-gate", "Terms choice yourself"],
  ["BROWSER_CATALOGUE_INCOMPLETE", "catalogue-incomplete", "full catalogue"],
  ["BROWSER_CATALOGUE_AMBIGUOUS", "catalogue-ambiguous", "duplicate picker"],
  ["BROWSER_CATALOGUE_EMPTY", "catalogue-empty", "selectable rows"],
  ["BROWSER_MODEL_UNAVAILABLE", "model-unavailable", "listed selectable model"],
  ["BROWSER_LAYOUT_CHANGED", "layout-changed", "selector map"]
]
const codedDriverError = (code) => {
  const error = new Error(`${code}: secret page text https://x`)
  Object.defineProperties(error, {
    code: { value: code },
    automaticRetry: { value: false } })
  return error
}

test("driver stop codes preserved exactly on activate, never uncertain", async () => {
  for (const [code, stopKind, nextStepPart] of DRIVER_STOP_TABLE) {
    const fixture = createArenaSwitcherFixtureDom()
    const switcher = new ArenaSectionSwitcher({
      driver: { ...fixture.driver,
        activateSection: async () => { throw codedDriverError(code) } },
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
    const error = await rejectsWith(switcher.switchTo("code"), code)
    expect(error.code).toBe(code)
    expect(error.stopKind).toBe(stopKind)
    expect(error.nextStep).toContain(nextStepPart)
    expect(error.message).toContain(nextStepPart)
    expect(error.message).not.toContain("secret")
    expect(error.snapshot).toMatchObject({ phase: "stalled", stopKind,
      activationAttempted: true })
    // The precise stopKind round-trips snapshot restore.
    const restored = ArenaSectionSwitcher.restore(
      JSON.parse(JSON.stringify(error.snapshot)),
      { driver: fixture.driver,
        sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
    expect(restored.phase).toBe("stalled")
    expect(restored.snapshot().stopKind).toBe(stopKind)
  }
})

test("driver stop codes preserved on observe, message-head and code forms", async () => {
  for (const [code, stopKind, nextStepPart] of DRIVER_STOP_TABLE) {
    const fixture = createArenaSwitcherFixtureDom()
    // Message-head form only (catalogue/layout errors carry no .code).
    const headOnly = new ArenaSectionSwitcher({
      driver: { ...fixture.driver,
        observe: async () => {
          throw new Error(`${code}: secret page text`)
        } },
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
    const error = await rejectsWith(headOnly.switchTo("code"), code)
    expect(error.stopKind).toBe(stopKind)
    expect(error.nextStep).toContain(nextStepPart)
    expect(error.message).not.toContain("secret")
    expect(fixture.counters.activations).toEqual([])
  }
  // Truly unknown and code/message-disagreeing failures are the
  // only switch-uncertain outcomes.
  const fixture = createArenaSwitcherFixtureDom()
  const disagreeing = codedDriverError("BROWSER_LAYOUT_CHANGED")
  disagreeing.message = "BROWSER_CATALOGUE_EMPTY: secret"
  for (const failure of [new Error("unexpected private failure"),
      disagreeing]) {
    const switcher = new ArenaSectionSwitcher({
      driver: { ...fixture.driver,
        observe: async () => { throw failure } },
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true })
    const error = await rejectsWith(switcher.switchTo("code"),
      "BROWSER_ARENA_SWITCH_UNCERTAIN")
    expect(error.stopKind).toBe("unknown")
    expect(error.message).not.toContain("secret")
    expect(error.message).not.toContain("private")
  }
})

test("wedged observe/activate bounded by driverTimeoutMs", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const hang = () => new Promise(() => {})
  const observeHung = new ArenaSectionSwitcher({
    driver: { ...fixture.driver, observe: hang },
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true,
    driverTimeoutMs: 60 })
  let started = Date.now()
  const observeError = await rejectsWith(observeHung.switchTo("code"),
    "BROWSER_UI_TIMEOUT")
  expect(observeError.stopKind).toBe("driver-timeout")
  expect(observeError.nextStep).toContain("re-verified")
  expect(Date.now() - started).toBeLessThan(2_000)
  const activateHung = new ArenaSectionSwitcher({
    driver: { ...fixture.driver, activateSection: hang },
    sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true,
    driverTimeoutMs: 60 })
  started = Date.now()
  const activateError = await rejectsWith(activateHung.switchTo("code"),
    "BROWSER_UI_TIMEOUT")
  expect(activateError.stopKind).toBe("driver-timeout")
  expect(activateError.snapshot).toMatchObject({ phase: "stalled",
    stopKind: "driver-timeout", activationAttempted: true })
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)

test("collectArenaPicker scroll bounded by timeout and abort, codes kept", async () => {
  const initial = { open: true, virtualized: true, complete: false,
    totalCount: 9, filter: "Text", searchQuery: null,
    rows: [{ label: "fixture-model-a", rowKey: "row-1",
      selected: true, disabled: false, locked: false }] }
  const hang = () => new Promise(() => {})
  let started = Date.now()
  const timeoutError = await rejectsWith(
    collectArenaPicker({ scrollPicker: hang }, initial,
      { timeoutMs: 60 }),
    "BROWSER_UI_TIMEOUT")
  expect(timeoutError.stopKind).toBe("driver-timeout")
  expect(Date.now() - started).toBeLessThan(2_000)
  const controller = new AbortController()
  const pending = collectArenaPicker({ scrollPicker: hang }, initial,
    { timeoutMs: 60_000, signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  started = Date.now()
  const abortError = await rejectsWith(pending, "BROWSER_CANCELLED")
  expect(abortError.stopKind).toBe("cancelled")
  expect(Date.now() - started).toBeLessThan(2_000)
  // A coded driver stop from a scroll keeps its exact code.
  const stopError = await rejectsWith(
    collectArenaPicker(
      { scrollPicker: async () => {
          throw codedDriverError("BROWSER_CATALOGUE_INCOMPLETE")
        } },
      initial, { timeoutMs: 5_000 }),
    "BROWSER_CATALOGUE_INCOMPLETE")
  expect(stopError.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
}, 10_000)
