// Arena section-switcher wiring (lane B3): routing decision ->
// switcher -> dispatch boundary. Synthetic fixture DOM and
// simulated signed-in evidence only; no website traffic, no live
// selectors, production Arena stays unmapped and fail-closed.
import { test, expect } from "bun:test"
import {
  arenaExplicitSectionChoice, planArenaSectionSwitch,
  applyArenaSectionSwitch
} from "../../src/browser/arena-switch-wiring.mjs"
import { routeArenaRequest } from "../../src/browser/arena-routing.mjs"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, createArenaSwitcherFixtureDom,
  ARENA_SWITCHER_FIXTURE_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import { sanitizedArenaRouting, safeFailure }
  from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { randomUUID } from "node:crypto"

const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
const MAPPED = { mappedSections: ["text", "code"],
  sectionLabels: { text: ["Model X", "MaxRouter"], code: ["Model X", "MaxRouter"] } }

function harness({ fixtureOptions = {}, signedIn = true } = {}) {
  const fixture = createArenaSwitcherFixtureDom(fixtureOptions)
  const events = []
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver,
    sections: signedIn ? SIGNED_IN : ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: !signedIn, onEvent: (e) => events.push(e),
    clock: () => 1_700_000_000_000
  })
  const announcements = []
  return { fixture, switcher, events, announcements,
    announce: (text) => announcements.push(text) }
}
const rejects = async (promise, code) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error, `expected ${code}`).not.toBeNull()
  expect(error.message).toContain(code)
  expect(error.automaticRetry).toBe(false)
  expect(error.arenaRouting.dispatchAllowed).toBe(false)
  expect(error.arenaRouting.action).toBe("fail-closed")
  return error
}
const switchDecision = (extra = {}) => routeArenaRequest({
  explicitSection: "code", current: { section: "text", turnState: "idle" },
  availability: MAPPED, ...extra })

test("explicit choice parsing: every spelling, malformed reported", () => {
  for (const metadata of [
    { maxrouter: { arenaSection: "code" } },
    { maxrouter: { arena_section: "Code" } },
    { arena: { section: "web search" } },
    { maxrouter: { arenaOwnerChoice: { section: "code", explicit: true } } },
    { maxrouter: { arena_owner_choice: { modelLabel: "MaxRouter", explicit: true } } }
  ]) {
    const choice = arenaExplicitSectionChoice(metadata)
    expect(choice.invalid).toBeUndefined()
  }
  expect(arenaExplicitSectionChoice(
    { maxrouter: { arenaSection: "code" } }).section).toBe("code")
  expect(arenaExplicitSectionChoice(
    { arena: { section: "web search" } }).section).toBe("search")
  expect(arenaExplicitSectionChoice({})).toBeNull()
  expect(arenaExplicitSectionChoice(null)).toBeNull()
  expect(arenaExplicitSectionChoice({ maxrouter: { arenaIntent: "coding" } }))
    .toBeNull()
  for (const metadata of [
    { maxrouter: { arenaOwnerChoice: { section: "code" } } },
    { maxrouter: { arenaOwnerChoice: { explicit: true } } },
    { maxrouter: { arenaOwnerChoice: "code" } },
    { maxrouter: { arenaSection: 42 } }
  ]) expect(arenaExplicitSectionChoice(metadata).invalid).toBe(true)
})

test("no switcher (production): exact mapping-required, no announcement", async () => {
  const decision = switchDecision()
  expect(decision.action).toBe("switch")
  const error = await rejects(applyArenaSectionSwitch({
    decision, explicitChoice: { section: "code", source: "section-hint" },
    currentSection: "text", switcher: null }),
  "BROWSER_MAPPING_REQUIRED")
  expect(error.arenaRouting.announcement).toBeNull()
  expect(error.sectionSwitch).toMatchObject(
    { state: "refused", from: "text", to: "code", announced: false })
  // Explicit choice on a first turn (routing says stay) also verifies.
  const first = routeArenaRequest({ explicitSection: "code",
    availability: MAPPED })
  expect(first.action).toBe("stay")
  await rejects(applyArenaSectionSwitch({ decision: first,
    explicitChoice: { section: "code" }, switcher: null }),
  "BROWSER_MAPPING_REQUIRED")
  // Plain stay with no explicit choice still needs visible-UI
  // section verification (lane 4): the remembered section is a
  // claim, and a drifted page must not dispatch under the wrong
  // section-scoped identity. Without a switcher it fails closed.
  const stay = routeArenaRequest({ intent: "general", availability: MAPPED,
    current: { section: "text", turnState: "idle" } })
  await rejects(applyArenaSectionSwitch(
    { decision: stay, currentSection: "text", switcher: null }),
  "BROWSER_MAPPING_REQUIRED")
  // Fail-closed routing never invokes the switcher.
  const closed = routeArenaRequest({ intent: "coding" })
  expect(closed.dispatchAllowed).toBe(false)
  const h = harness()
  const passthrough = await applyArenaSectionSwitch(
    { decision: closed, switcher: h.switcher })
  expect(passthrough.sectionSwitch.state).toBe("not-required")
  expect(h.fixture.counters.observes).toBe(0)
})

test("simulated signed-in: switch lands between turns, announced exactly once", async () => {
  const h = harness({ fixtureOptions: { labels: { code: "Model X" } } })
  const applied = await applyArenaSectionSwitch({
    decision: switchDecision(),
    explicitChoice: { section: "code", source: "section-hint" },
    currentSection: "text", switcher: h.switcher, announce: h.announce })
  expect(applied.decision.action).toBe("switch")
  expect(applied.decision.dispatchAllowed).toBe(true)
  expect(applied.decision.announcement)
    .toBe("Arena section switch: text -> code between turns.")
  expect(h.announcements).toEqual([applied.decision.announcement])
  expect(h.events.filter((e) => e.type === "arena-section-switched"))
    .toHaveLength(1)
  expect(h.fixture.counters.activations).toEqual(["code"])
  expect(applied.sectionSwitch).toMatchObject(
    { state: "switched", from: "text", to: "code", fixture: false })
  // Provider sanitizer forwards coded outcome, strips scope key.
  const clean = sanitizedArenaRouting({ arenaRouting: applied.decision })
  expect(clean.arenaRouting.sectionSwitch).toEqual(
    { state: "switched", from: "text", to: "code",
      announced: true, fixture: false })
  expect(JSON.stringify(clean)).not.toContain("arena-scope")
})

test("already in explicit section: verified, no click, no announcement", async () => {
  const h = harness({ fixtureOptions: { section: "code",
    labels: { code: "Model X" } } })
  const decision = routeArenaRequest({ explicitSection: "code",
    current: { section: "code", turnState: "idle" }, availability: MAPPED })
  const applied = await applyArenaSectionSwitch({ decision,
    explicitChoice: { section: "code" }, currentSection: "code",
    switcher: h.switcher, announce: h.announce })
  expect(applied.decision.action).toBe("stay")
  expect(applied.decision.announcement).toBeNull()
  expect(applied.sectionSwitch.state).toBe("already-there")
  expect(h.fixture.counters.activations).toEqual([])
  expect(h.announcements).toEqual([])
})

test("wrong-section detection: observed section contradicts expectation", async () => {
  // Conversation believes text, page actually in search: drift, no click.
  const h = harness({ fixtureOptions: { section: "search" } })
  const error = await rejects(applyArenaSectionSwitch({
    decision: switchDecision(), explicitChoice: { section: "code" },
    currentSection: "text", switcher: h.switcher, announce: h.announce }),
  "BROWSER_ARENA_SECTION_DRIFT")
  expect(h.fixture.counters.activations).toEqual([])
  expect(h.announcements).toEqual([])
  expect(error.arenaRouting.announcement).toBeNull()
  // Forged stay decision while conversation is elsewhere.
  const forged = { action: "stay", code: null, targetSection: "code",
    dispatchAllowed: true, substitution: "none", announcement: null,
    modelLabel: null, modelKind: null }
  await rejects(applyArenaSectionSwitch({ decision: forged,
    currentSection: "text", switcher: harness().switcher }),
  "BROWSER_ARENA_WRONG_SECTION")
})

test("between turns only: every non-idle turn state refuses before clicking", async () => {
  for (const turnState of ["composing", "dispatch-pending", "generating",
      "awaiting-tool-result", "unknown"]) {
    const h = harness()
    await rejects(applyArenaSectionSwitch({ decision: switchDecision(),
      explicitChoice: { section: "code" }, currentSection: "text",
      turnState, switcher: h.switcher }), "ARENA_SWITCH_MID_TURN")
    expect(h.fixture.counters.activations).toEqual([])
    expect(h.fixture.counters.observes).toBe(0)
  }
  const h = harness()
  await rejects(applyArenaSectionSwitch({ decision: switchDecision(),
    currentSection: "text", turnState: "dispatched-uncertain",
    switcher: h.switcher }), "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  // Observed busy/draft on the page also refuses (switcher verdict).
  const busy = harness({ fixtureOptions: {} })
  busy.fixture.setBusy(true)
  await rejects(applyArenaSectionSwitch({ decision: switchDecision(),
    currentSection: "text", switcher: busy.switcher }),
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS")
  expect(busy.fixture.counters.activations).toEqual([])
})

test("Auto and MaxRouter explicit only, even for forged decisions", async () => {
  const forgedAuto = { action: "switch", code: null, targetSection: "auto",
    dispatchAllowed: true, substitution: "none", announcement: null,
    modelLabel: null, modelKind: null }
  await rejects(applyArenaSectionSwitch({ decision: forgedAuto,
    currentSection: "text", switcher: harness().switcher }),
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  // Explicit Auto still never enables agent dispatch.
  await rejects(applyArenaSectionSwitch({ decision: forgedAuto,
    explicitChoice: { section: "auto", ownerExplicit: true },
    currentSection: "text", switcher: harness().switcher }),
  "ARENA_SECTION_NOT_AGENT_CANDIDATE")
  for (const targetSection of ["search", "side-by-side", "agent",
      "maxrouter-label", "image", "video"]) {
    await rejects(applyArenaSectionSwitch({
      decision: { ...forgedAuto, targetSection },
      explicitChoice: { section: targetSection, ownerExplicit: true },
      currentSection: "text", switcher: harness().switcher }),
    "ARENA_SECTION_NOT_AGENT_CANDIDATE")
  }
  // Battle is not a section at all: the explicit choice itself is
  // malformed and refused before any candidate reasoning.
  await rejects(applyArenaSectionSwitch({
    decision: { ...forgedAuto, targetSection: "battle" },
    explicitChoice: { section: "battle", ownerExplicit: true },
    currentSection: "text", switcher: harness().switcher }),
  "ARENA_ROUTING_HINT_CONFLICT")
  // MaxRouter label: inferred refused, explicit owner verified.
  const inferred = routeArenaRequest({ explicitSection: "text",
    explicitModelLabel: "MaxRouter", availability: MAPPED,
    current: { section: "text", turnState: "idle" } })
  expect(inferred.dispatchAllowed).toBe(false)
  const explicit = routeArenaRequest({
    ownerChoice: { explicit: true, section: "text", modelLabel: "MaxRouter" },
    availability: MAPPED, current: { section: "text", turnState: "idle" } })
  expect(explicit.dispatchAllowed).toBe(true)
  expect(explicit.modelKind).toBe("router")
  await rejects(applyArenaSectionSwitch({ decision: explicit,
    explicitChoice: { section: "text" }, currentSection: "text",
    switcher: harness().switcher }), "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  const h = harness({ fixtureOptions: { labels: { text: "MaxRouter" } } })
  const applied = await applyArenaSectionSwitch({ decision: explicit,
    explicitChoice: { section: "text", ownerExplicit: true,
      modelLabel: "MaxRouter" },
    currentSection: "text", switcher: h.switcher, announce: h.announce })
  expect(applied.decision.dispatchAllowed).toBe(true)
  expect(applied.decision.backendModelClaim).toBe(false)
  // -max router label behaves the same.
  const maxLabel = { ...explicit, modelLabel: "fixture-max" }
  await rejects(applyArenaSectionSwitch({ decision: maxLabel,
    explicitChoice: { section: "text", ownerExplicit: true,
      modelLabel: "MaxRouter" },
    currentSection: "text", switcher: harness().switcher }),
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
})

test("fixture switcher proves switch but never dispatch", async () => {
  const h = harness({ signedIn: false,
    fixtureOptions: { labels: { code: "Model X" } } })
  const error = await rejects(applyArenaSectionSwitch({
    decision: switchDecision(), explicitChoice: { section: "code" },
    currentSection: "text", switcher: h.switcher, announce: h.announce }),
  "BROWSER_ARENA_SECTION_UNMAPPED")
  expect(error.sectionSwitch).toMatchObject(
    { state: "switched", fixture: true, announced: true })
  expect(h.fixture.counters.activations).toEqual(["code"])
  expect(h.announcements).toHaveLength(1)
  const clean = sanitizedArenaRouting({ arenaRouting: error.arenaRouting })
  expect(clean.arenaRouting.sectionSwitch.fixture).toBe(true)
  expect(clean.arenaRouting.dispatchAllowed).toBe(false)
})

test("identity mismatch, locked/challenge/429 stops, announcer failure", async () => {
  // Routed label Model X, page picker shows another label after switch.
  const mismatch = harness({ fixtureOptions: { labels: { code: "Model Y" } } })
  const labelled = routeArenaRequest({ explicitSection: "code",
    explicitModelLabel: "Model X", availability: MAPPED,
    current: { section: "text", turnState: "idle" } })
  await rejects(applyArenaSectionSwitch({ decision: labelled,
    explicitChoice: { section: "code" }, currentSection: "text",
    switcher: mismatch.switcher }), "BROWSER_ARENA_IDENTITY_DRIFT")
  for (const [setup, code] of [
    [(f) => f.setChallenge(true), "BROWSER_CAPTCHA_REQUIRED"],
    [(f) => f.setRateLimited(true), "BROWSER_RATE_LIMITED"],
    [(f) => f.setLoginRequired(true), "BROWSER_LOGIN_REQUIRED"],
    [(f) => f.setLocked(true), "BROWSER_ARENA_SECTION_LOCKED"]
  ]) {
    const h = harness()
    setup(h.fixture)
    await rejects(applyArenaSectionSwitch({ decision: switchDecision(),
      currentSection: "text", switcher: h.switcher }), code)
    expect(h.fixture.counters.activations).toEqual([])
  }
  const h = harness({ fixtureOptions: { labels: { code: "Model X" } } })
  await rejects(applyArenaSectionSwitch({ decision: switchDecision(),
    currentSection: "text", switcher: h.switcher,
    announce: () => { throw new Error("host gone") } }),
  "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(h.fixture.counters.activations).toEqual(["code"])
})

test("announced Code->Text fallback crosses only with announcement", async () => {
  const decision = routeArenaRequest({ explicitSection: "code",
    current: { section: "code", turnState: "idle" },
    availability: { mappedSections: ["text"],
      sectionLabels: { text: ["Model X"] } } })
  expect(decision.substitution).toBe("announced-fallback")
  expect(decision.targetSection).toBe("text")
  const h = harness({ fixtureOptions: { section: "code",
    labels: { text: "Model X" } } })
  const applied = await applyArenaSectionSwitch({ decision,
    explicitChoice: { section: "code" }, currentSection: "code",
    switcher: h.switcher, announce: h.announce })
  expect(applied.decision.announcement).toContain("announced fallback")
  expect(h.announcements).toEqual([applied.decision.announcement])
  // Explicit choice contradicting target without fallback refuses.
  await rejects(applyArenaSectionSwitch({ decision: switchDecision(),
    explicitChoice: { section: "text" }, currentSection: "text",
    switcher: harness().switcher }), "ARENA_ROUTING_HINT_CONFLICT")
})

test("plan forms and provider code allowlist", () => {
  expect(planArenaSectionSwitch({ decision: null }).required).toBe(false)
  expect(planArenaSectionSwitch({ decision: switchDecision(),
    currentSection: "text" })).toMatchObject(
    { required: true, from: "text", to: "code", code: null })
  for (const code of ["BROWSER_ARENA_SECTION_UNMAPPED",
      "BROWSER_ARENA_WRONG_SECTION", "BROWSER_ARENA_SECTION_DRIFT"])
    expect(safeFailure(new Error(`${code}: detail`))).toBe(code)
  // Forged sectionSwitch shapes drop the whole routing record.
  const base = { action: "switch", code: null, targetSection: "code",
    dispatchAllowed: true, substitution: "none",
    announcement: "Arena section switch: text -> code between turns." }
  for (const sectionSwitch of [
    { state: "switched", from: "text", to: "code", announced: true, fixture: true },
    { state: "evil", from: "text", to: "code", announced: true, fixture: false },
    { state: "switched", from: "private", to: "code", announced: true, fixture: false },
    "switched"
  ]) expect(sanitizedArenaRouting(
    { arenaRouting: { ...base, sectionSwitch } })).toBeNull()
})

test("runtime production Arena: explicit section fails closed, no tab work", async () => {
  const runtime = new BrowserRuntime("arena")
  try {
    expect(runtime.arenaCandidate).toBe(true)
    expect(runtime.arenaSectionSwitcher.driverAbsent).toBe(false)
    expect(runtime.arenaLifecycleObserver).not.toBeNull()
    const error = await runtime.chatTurn(randomUUID(), {
      model: "ui-model-x", messages: [{ role: "user", content: "hi" }],
      metadata: { maxrouter: { arenaSection: "code" } }
    }, undefined, { key: "b3-1", agent: "a".repeat(64) })
      .catch((caught) => caught)
    expect(error.arenaRouting.dispatchAllowed).toBe(false)
    expect(runtime.contexts.size).toBe(0)
  } finally { await runtime.dispose() }
})

test("driver stop codes preserved at wiring boundary with next step", async () => {
  const table = [
    ["ARENA_TERMS_HUMAN_CHOICE_REQUIRED", "terms-gate", "Terms choice yourself"],
    ["BROWSER_CATALOGUE_INCOMPLETE", "catalogue-incomplete", "full catalogue"],
    ["BROWSER_CATALOGUE_AMBIGUOUS", "catalogue-ambiguous", "duplicate picker"],
    ["BROWSER_CATALOGUE_EMPTY", "catalogue-empty", "selectable rows"],
    ["BROWSER_MODEL_UNAVAILABLE", "model-unavailable", "listed selectable model"],
    ["BROWSER_LAYOUT_CHANGED", "layout-changed", "selector map"]
  ]
  for (const [code, stopKind, nextStepPart] of table) {
    const failure = new Error(`${code}: secret page text https://x`)
    Object.defineProperty(failure, "code", { value: code })
    const switcher = { fixture: false,
      switchTo: async () => { throw failure },
      dispatchEligible: () => false }
    const error = await rejects(applyArenaSectionSwitch({
      decision: switchDecision(), explicitChoice: { section: "code" },
      currentSection: "text", switcher }), code)
    expect(error.code).toBe(code)
    expect(error.stopKind).toBe(stopKind)
    expect(error.nextStep).toContain(nextStepPart)
    expect(error.message).toContain(nextStepPart)
    expect(error.message).not.toContain("secret")
    expect(error.arenaRouting.code).toBe(code)
  }
  // Only a truly unknown switcher failure becomes switch-uncertain.
  const unknown = { fixture: false,
    switchTo: async () => { throw new Error("private failure") },
    dispatchEligible: () => false }
  const error = await rejects(applyArenaSectionSwitch({
    decision: switchDecision(), explicitChoice: { section: "code" },
    currentSection: "text", switcher: unknown }),
  "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(error.message).not.toContain("private")
})

test("wedged switcher and announcer bounded at wiring boundary", async () => {
  const hang = () => new Promise(() => {})
  const wedged = { fixture: false, switchTo: hang,
    dispatchEligible: () => false }
  let started = Date.now()
  const timeoutError = await rejects(applyArenaSectionSwitch({
    decision: switchDecision(), explicitChoice: { section: "code" },
    currentSection: "text", switcher: wedged, timeoutMs: 60 }),
  "BROWSER_UI_TIMEOUT")
  expect(timeoutError.stopKind).toBe("driver-timeout")
  expect(timeoutError.nextStep).toContain("re-verified")
  expect(Date.now() - started).toBeLessThan(2_000)
  // Already-aborted signal refuses before invoking the switcher.
  let invoked = 0
  const counting = { fixture: false,
    switchTo: async () => { invoked++; throw new Error("unreachable") },
    dispatchEligible: () => false }
  const controller = new AbortController()
  controller.abort()
  const cancelled = await rejects(applyArenaSectionSwitch({
    decision: switchDecision(), explicitChoice: { section: "code" },
    currentSection: "text", switcher: counting,
    signal: controller.signal }), "BROWSER_CANCELLED")
  expect(cancelled.stopKind).toBe("cancelled")
  expect(invoked).toBe(0)
  // A landed switch whose announcer wedges refuses dispatch within
  // the announce bound, without re-clicking.
  const h = harness({ fixtureOptions: { labels: { code: "Model X" } } })
  started = Date.now()
  await rejects(applyArenaSectionSwitch({
    decision: switchDecision(), explicitChoice: { section: "code" },
    currentSection: "text", switcher: h.switcher,
    announce: hang, announceTimeoutMs: 60 }),
  "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(h.fixture.counters.activations).toEqual(["code"])
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)
