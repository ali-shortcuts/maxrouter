// Arena hardening lane 4: adversarial section/switching fixtures.
// Synthetic observations and fixture DOM only; no live dispatch, no
// guessed selectors. Every case here is a wrong-section, mid-turn,
// explicit-choice, attribution, label or catalogue-scope attack that
// must fail closed.
import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, arenaSectionIdentity,
  classifyArenaStop, collectArenaPicker, createArenaSwitcherFixtureDom,
  evaluateArenaSection, resolveArenaPickerIdentity,
  ARENA_SWITCHER_FIXTURE_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import {
  arenaExplicitSectionChoice, planArenaSectionSwitch,
  applyArenaSectionSwitch
} from "../../src/browser/arena-switch-wiring.mjs"
import { routeArenaRequest, parseArenaRoutingHints }
  from "../../src/browser/arena-routing.mjs"
import { classifyArenaPickerLabel, evaluateArenaSideBySideTurn }
  from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { randomUUID } from "node:crypto"
const FP = `arena-account-${"a".repeat(64)}`

const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
const obs = (extra = {}) => ({
  mode: "Chat",
  modeCandidates: [
    { mode: "Chat", label: "Chat", active: true, disabled: false,
      locked: false },
    { mode: "Agent", label: "Agent", active: false, disabled: false,
      locked: false }
  ],
  modality: "Text",
  composer: { sideBySideActive: false, mentionEntry: null,
    mentionModels: [] },
  section: "text",
  candidates: [
    { section: "text", label: "Text", active: true, disabled: false,
      locked: false },
    { section: "code", label: "Code", active: false, disabled: false,
      locked: false }
  ],
  turnState: "between-turns", busy: false, draftPresent: false,
  challenge: false, rateLimited: false, httpStatus: null,
  locked: false, loginRequired: false, termsRequired: false,
  termsGate: false,
  accountState: "signed-in", accountFingerprint: FP,
  selectedLabel: "model-a", ...extra
})
const rejectsWith = async (promise, code) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error, `expected rejection ${code}`).not.toBeNull()
  expect(error.message).toContain(code)
  expect(error.automaticRetry).toBe(false)
  return error
}
function signedInSwitcher(fixtureOptions = {}, switcherOptions = {}) {
  const fixture = createArenaSwitcherFixtureDom(fixtureOptions)
  const events = []
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: SIGNED_IN,
    onEvent: (event) => events.push(event),
    clock: () => 1_700_000_000_000, ...switcherOptions
  })
  return { fixture, switcher, events }
}

// ---- wrong-section detection -------------------------------------------

test("section proof needs exactly one agreeing active control", () => {
  expect(evaluateArenaSection("text", obs()).ok).toBe(true)
  for (const candidates of [
    [],
    [{ section: "text", label: "Text", active: false, disabled: false, locked: false }],
    [{ section: "text", label: "Code", active: true, disabled: false, locked: false }],
    [{ section: "text", label: "Text", active: true, disabled: false, locked: false },
     { section: "code", label: "Code", active: false, disabled: false, locked: false },
     { section: "code", label: "Code", active: false, disabled: false, locked: false }],
    [{ section: "code", label: "Code", active: true, disabled: false, locked: false },
     { section: "text", label: "Text", active: false, disabled: false, locked: false }]
  ]) {
    const verdict = evaluateArenaSection("text", obs({ candidates }))
    expect(verdict.ok).toBe(false)
  }
})

test("403/401/other HTTP errors are coded stops, challenge first", () => {
  expect(classifyArenaStop(obs({ httpStatus: 403 }))?.code)
    .toBe("BROWSER_ACCESS_DENIED")
  expect(classifyArenaStop(obs({ httpStatus: 401, accountState: "unknown",
    accountFingerprint: null }))?.code)
    .toBe("BROWSER_LOGIN_REQUIRED")
  expect(classifyArenaStop(obs({ httpStatus: 500 }))?.code)
    .toBe("BROWSER_SITE_ERROR")
  expect(classifyArenaStop(obs({ httpStatus: 404 }))?.code)
    .toBe("BROWSER_SITE_ERROR")
  expect(classifyArenaStop(obs({ httpStatus: 403, challenge: true }))?.code)
    .toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(classifyArenaStop(obs({ httpStatus: 200 }))).toBeNull()
})

test("guardDispatch refuses a 403 page even when signed-in", async () => {
  const { fixture, switcher } = signedInSwitcher()
  const observe = fixture.driver.observe.bind(fixture.driver)
  fixture.driver.observe = async () => ({ ...(await observe()), httpStatus: 403 })
  await rejectsWith(switcher.guardDispatch("text"), "BROWSER_ACCESS_DENIED")
  expect(fixture.counters.activations).toEqual([])
})

// ---- label extraction / placeholder identity ----------------------------

test("placeholder trigger labels never mint a model identity", () => {
  for (const label of ["Model", "Select model", "Choose a model",
      "No model selected", "unknown model", "Loading models", "—", "..."]) {
    expect(() => arenaSectionIdentity("text",
      { label, accountState: "signed-in", accountFingerprint: FP }), label)
      .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
    expect(() => classifyArenaPickerLabel(label), label)
      .toThrow("INVALID_ARENA_PICKER_LABEL")
  }
  expect(() => arenaSectionIdentity("text", {
    accountState: "signed-in", accountFingerprint: FP,
    composer: { sideBySideActive: true, mentionEntry: "@",
      mentionModels: ["Model", "model-b"] }
  })).toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("control and bidi-spoof characters in labels fail closed, coded", () => {
  for (const label of ["model\n-a", "model-a\u202e", "model\u0007-a"]) {
    expect(() => arenaSectionIdentity("text",
      { label, accountState: "signed-in", accountFingerprint: FP }))
      .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  }
  expect(() => arenaSectionIdentity("auto",
    { label: "x\u0007y", accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("switch landing on a placeholder label stalls, never announces", async () => {
  const { fixture, switcher, events } = signedInSwitcher({
    labels: { code: "Model" } })
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(events.filter((e) => e.type === "arena-section-switched"))
    .toEqual([])
  expect(fixture.counters.activations).toEqual(["code"])
})

// ---- duplicate labels / picker completeness -----------------------------

const picker = (rows, extra = {}) => ({
  open: true, virtualized: false, complete: true, filter: "Text",
  searchQuery: null, totalCount: rows.length,
  rows: rows.map((r) => ({ selected: false, disabled: false,
    locked: false, ...r })), ...extra })

test("visually duplicate picker labels are ambiguous in every spelling", () => {
  const pairs = [
    ["Model-A", "model-a"],
    ["Model A", "Model  A"],
    ["Model A", "Model\u00a0A"],
    ["Caf\u00e9", "Cafe\u0301"],
    ["ModelA", "Model\u200bA"]
  ]
  for (const [a, b] of pairs) {
    expect(() => resolveArenaPickerIdentity("text", picker([
      { label: a, selected: true }, { label: b }]),
      { accountState: "signed-in", accountFingerprint: FP }), `${a} vs ${b}`)
      .toThrow("BROWSER_ARENA_SECTION_AMBIGUOUS")
  }
})

test("closed, incomplete, over-total or key-duplicated pickers prove nothing", () => {
  const rows = [{ label: "model-a", selected: true }]
  expect(() => resolveArenaPickerIdentity("text",
    picker(rows, { open: false }), { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(() => resolveArenaPickerIdentity("text",
    picker(rows, { complete: false, totalCount: null }),
    { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(() => resolveArenaPickerIdentity("text",
    picker([...rows, { label: "model-b" }], { totalCount: 1 }),
    { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(() => resolveArenaPickerIdentity("text", picker([
    { label: "model-a", selected: true, rowKey: "k1" },
    { label: "model-b", rowKey: "k1" }]), { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_SECTION_AMBIGUOUS")
})

test("virtualized collection: shrinking total or closed window is drift", async () => {
  const shrinking = { scrollPicker: async () => ({
    open: true, virtualized: true, complete: false, totalCount: 2,
    rows: [{ label: "model-b", rowKey: "b", selected: false, disabled: false, locked: false }] }) }
  await rejectsWith(collectArenaPicker(shrinking, {
    open: true, virtualized: true, complete: false, totalCount: 22,
    rows: [{ label: "model-a", rowKey: "a", selected: true, disabled: false, locked: false }] }),
  "BROWSER_ARENA_IDENTITY_DRIFT")
  const closed = { scrollPicker: async () => ({
    open: false, virtualized: true, complete: true, totalCount: 2,
    rows: [{ label: "model-b", rowKey: "b", selected: false, disabled: false, locked: false }] }) }
  await rejectsWith(collectArenaPicker(closed, {
    open: true, virtualized: true, complete: false, totalCount: 2,
    rows: [{ label: "model-a", rowKey: "a", selected: true, disabled: false, locked: false }] }),
  "BROWSER_ARENA_IDENTITY_UNPROVEN")
  // Duplicate row inside one window is not silently deduplicated.
  const dupWindow = { scrollPicker: async () => ({
    open: true, virtualized: true, complete: true, totalCount: 2,
    rows: [{ label: "model-b", rowKey: "b", selected: false, disabled: false, locked: false },
      { label: "model-b", rowKey: "b", selected: false, disabled: false, locked: false }] }) }
  await rejectsWith(collectArenaPicker(dupWindow, {
    open: true, virtualized: true, complete: false, totalCount: 2,
    rows: [{ label: "model-a", rowKey: "a", selected: true, disabled: false, locked: false }] }),
  "BROWSER_ARENA_SECTION_AMBIGUOUS")
})

// ---- state machine races / restore --------------------------------------

test("concurrent switch calls cannot corrupt an in-flight switch", async () => {
  const { fixture, switcher, events } = signedInSwitcher()
  let release
  const activate = fixture.driver.activateSection.bind(fixture.driver)
  fixture.driver.activateSection = async (id) => {
    await new Promise((resolve) => { release = resolve })
    return activate(id)
  }
  const first = switcher.switchTo("code")
  await new Promise((resolve) => setTimeout(resolve, 10))
  await rejectsWith(switcher.switchTo("code"),
    "BROWSER_ARENA_SWITCH_CONFLICT")
  await rejectsWith(switcher.resume(), "BROWSER_ARENA_SWITCH_CONFLICT")
  await rejectsWith(switcher.assertSection("text"),
    "BROWSER_ARENA_SWITCH_CONFLICT")
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_CONFLICT")
  expect(() => switcher.abandon()).toThrow("BROWSER_ARENA_SWITCH_CONFLICT")
  release()
  const result = await first
  expect(result.switched).toBe(true)
  expect(switcher.phase).toBe("completed")
  expect(fixture.counters.activations).toEqual(["code"])
  expect(events.filter((e) => e.type === "arena-section-switched"))
    .toHaveLength(1)
})

test("already-there verification stalled then resumed never clicks or announces", async () => {
  const { fixture, switcher, events } = signedInSwitcher({
    section: "code" })
  const already = await switcher.switchTo("code")
  expect(already.switched).toBe(false)
  fixture.setChallenge(true)
  await rejectsWith(switcher.assertSection("code"),
    "BROWSER_CAPTCHA_REQUIRED")
  fixture.setChallenge(false)
  const resumed = await switcher.switchTo("code")
  expect(resumed.switched).toBe(false)
  expect(resumed.alreadyThere).toBe(true)
  expect(fixture.counters.activations).toEqual([])
  expect(events.filter((e) => e.type === "arena-section-switched"))
    .toEqual([])
})

test("restored completed switch is not dispatch-eligible until re-verified", async () => {
  const { fixture, switcher } = signedInSwitcher()
  await switcher.switchTo("code")
  expect(switcher.dispatchEligible("code")).toBe(true)
  const snapshot = switcher.snapshot()
  // The page drifts back to Text while the process is down.
  fixture.setSection("text")
  const restored = ArenaSectionSwitcher.restore(snapshot, {
    driver: fixture.driver, sections: SIGNED_IN,
    clock: () => 1_700_000_000_000 })
  expect(restored.dispatchEligible("code")).toBe(false)
  await rejectsWith(restored.resume({ explicitOwnerReauthorization: true }), "BROWSER_ARENA_SECTION_DRIFT")
  expect(fixture.counters.activations).toEqual(["code"])
  // Back in Code, resume re-verifies without a click or re-announce.
  fixture.setSection("code")
  const events = []
  const restored2 = ArenaSectionSwitcher.restore(snapshot, {
    driver: fixture.driver, sections: SIGNED_IN,
    onEvent: (event) => events.push(event),
    clock: () => 1_700_000_000_000 })
  const resumed = await restored2.resume({ explicitOwnerReauthorization: true })
  expect(resumed.section).toBe("code")
  expect(resumed.identity.label).toBe("fixture-model-a")
  expect(restored2.dispatchEligible("code")).toBe(true)
  expect(fixture.counters.activations).toEqual(["code"])
  expect(events.filter((e) => e.type === "arena-section-switched"))
    .toEqual([])
})

test("snapshot restore rejects non-canonical and inconsistent shapes", async () => {
  const { fixture, switcher } = signedInSwitcher()
  await switcher.switchTo("code")
  const good = switcher.snapshot()
  const digest = (text) => createHash("sha256").update(text).digest("hex")
  const forge = (patch) => {
    const { integrity: _drop, ...body } = { ...good, ...patch }
    return { ...body, integrity: digest(JSON.stringify(body)) }
  }
  const deps = { driver: fixture.driver, sections: SIGNED_IN }
  for (const patch of [
    { from: "Text" }, { to: "Code" },
    { announced: false },               // completed switch, never announced
    { activationAttempted: false },     // completed switch, never activated
    { switchId: { evil: true } },
    { updatedAt: "tomorrow" },
    { checkpointPhase: "whatever" },
    { phase: "idle" },                  // idle carrying a switch identity
    { phase: "requested" }              // requested after activation+announce
  ]) {
    expect(() => ArenaSectionSwitcher.restore(forge(patch), deps),
      JSON.stringify(patch)).toThrow("BROWSER_ARENA_SNAPSHOT_INVALID")
  }
})

test("switcher constructor rejects alias-conflicting section evidence", () => {
  const fixture = createArenaSwitcherFixtureDom()
  expect(() => new ArenaSectionSwitcher({
    driver: fixture.driver,
    sections: {
      text: { mapped: true, evidenceSource: "signed-in-owner-machine" },
      Text: { mapped: false }
    }
  })).toThrow("BROWSER_ARENA_DRIVER_INVALID")
  expect(() => new ArenaSectionSwitcher({
    driver: fixture.driver,
    sections: { battle: { mapped: true,
      evidenceSource: "signed-in-owner-machine" } }
  })).toThrow("BROWSER_ARENA_DRIVER_INVALID")
  expect(() => new ArenaSectionSwitcher({
    driver: fixture.driver, sections: ["text"]
  })).toThrow("BROWSER_ARENA_DRIVER_INVALID")
})

// ---- explicit choice parsing --------------------------------------------

test("explicit choice: unknown, empty, dual-spelling conflicts are invalid", () => {
  for (const metadata of [
    { maxrouter: { arenaSection: "battle" } },
    { maxrouter: { arenaSection: "" } },
    { maxrouter: { arenaSection: "   " } },
    { maxrouter: { arenaOwnerChoice: { explicit: true, section: "battle" } } },
    { maxrouter: { arenaOwnerChoice: { explicit: true, modelLabel: "" } } },
    { maxrouter: { arenaOwnerChoice: { explicit: true, modelLabel: "Model" } } },
    { maxrouter: { arenaSection: "text" }, arena: { arenaSection: "code" } },
    { maxrouter: { arenaSection: "text", arena_section: "code" } },
    { maxrouter: { arenaSection: "text", section: "code" } },
    { maxrouter: {
      arenaOwnerChoice: { explicit: true, section: "text" },
      arena_owner_choice: { explicit: true, section: "code" } } },
    { maxrouter: {
      arenaOwnerChoice: { explicit: true, section: "text" },
      arenaSection: "code" } },
    { maxrouter: "code" },
    { maxrouter: { arenaOwnerChoice: { explicit: true, section: "code",
      extra: true } } }
  ]) {
    expect(arenaExplicitSectionChoice(metadata)?.invalid,
      JSON.stringify(metadata)).toBe(true)
  }
  // Agreeing dual spellings stay valid.
  expect(arenaExplicitSectionChoice({
    maxrouter: { arenaSection: "code", arena_section: "Code" },
    arena: { arenaSection: "code" }
  }).section).toBe("code")
  expect(arenaExplicitSectionChoice({
    maxrouter: { arenaOwnerChoice: { explicit: true, modelLabel: " MaxRouter " } }
  }).modelLabel).toBe("MaxRouter")
})

test("plan: forged stay, unknown action and empty owner choice fail closed", () => {
  const stay = { dispatchAllowed: true, targetSection: "text",
    action: "stay", modelLabel: null, modelKind: null }
  // A plain stay still needs visible-UI section verification: a chat
  // map alone is not section evidence.
  expect(planArenaSectionSwitch({ decision: stay, currentSection: "text" }))
    .toMatchObject({ required: true, code: null })
  expect(planArenaSectionSwitch({ decision: stay }).required).toBe(true)
  expect(planArenaSectionSwitch({
    decision: { ...stay, action: "teleport" }, currentSection: "text" }).code)
    .toBe("ARENA_ROUTING_HINT_CONFLICT")
  expect(planArenaSectionSwitch({
    decision: stay, currentSection: "text",
    explicitChoice: { ownerExplicit: true, section: null, modelLabel: null }
  }).code).toBe("ARENA_ROUTING_HINT_CONFLICT")
  expect(planArenaSectionSwitch({
    decision: { ...stay, modelLabel: "Model", modelKind: "named-label" },
    currentSection: "text" }).code)
    .toBe("BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("apply: plain stay without a switcher is exact mapping-required, no announcement", async () => {
  const decision = routeArenaRequest({ intent: "general",
    availability: { mappedSections: ["text"],
      sectionLabels: { text: ["Model X"] } },
    current: { section: "text", turnState: "idle" } })
  expect(decision.dispatchAllowed).toBe(true)
  let announced = null
  await rejectsWith(applyArenaSectionSwitch({
    decision, currentSection: "text", switcher: null,
    announce: (text) => { announced = text } }),
  "BROWSER_MAPPING_REQUIRED")
  expect(announced).toBeNull()
  // With a verified switcher the stay is proven already-there.
  const { fixture, switcher } = signedInSwitcher({
    labels: { text: "fixture-model-a" } })
  const applied = await applyArenaSectionSwitch({
    decision, currentSection: "text", switcher })
  expect(applied.sectionSwitch.state).toBe("already-there")
  expect(fixture.counters.activations).toEqual([])
  expect(switcher.dispatchEligible("text")).toBe(true)
})

test("apply: stay while the page drifted to another section refuses", async () => {
  const decision = routeArenaRequest({ intent: "general",
    availability: { mappedSections: ["text", "code"],
      sectionLabels: { text: ["Model X"], code: ["Model X"] } },
    current: { section: "text", turnState: "idle" } })
  const { fixture, switcher } = signedInSwitcher({ section: "code" })
  await rejectsWith(applyArenaSectionSwitch({
    decision, currentSection: "text", switcher }),
  "BROWSER_ARENA_SECTION_DRIFT")
  expect(fixture.counters.activations).toEqual([])
})

// ---- routing catalogue scope --------------------------------------------

const MAPPED = { mappedSections: ["text", "code"],
  sectionLabels: { text: ["model-a"], code: ["model-a"] } }

test("routing: duplicate catalogue labels in the target section fail closed", () => {
  for (const labels of [["model-a", "model-a"], ["model-a", "Model-A"],
      ["model-a", "model-a "]]) {
    const decision = routeArenaRequest({
      explicitSection: "text", explicitModelLabel: "model-a",
      current: { section: "text", turnState: "idle" },
      availability: { mappedSections: ["text"],
        sectionLabels: { text: labels } } })
    expect(decision.dispatchAllowed).toBe(false)
    expect(decision.code).toBe("ARENA_LABEL_SECTION_AMBIGUOUS")
  }
})

test("routing: placeholder label and malformed shapes fail closed, never throw", () => {
  const placeholder = routeArenaRequest({
    explicitSection: "code", explicitModelLabel: "Model",
    current: { section: "code", turnState: "idle" },
    availability: { mappedSections: ["code"],
      sectionLabels: { code: ["Model"] } } })
  expect(placeholder.dispatchAllowed).toBe(false)
  for (const input of [
    null, "text", [],
    { availability: { mappedSections: "text" } },
    { availability: { lockedSections: "text" } },
    { lockedModelLabels: "model-a", explicitSection: "text",
      explicitModelLabel: "model-a", availability: MAPPED,
      current: { section: "text" } },
    { availability: { httpStatus: "429" } },
    { ownerChoice: { explicit: true, section: 42 } },
    { explicitModelLabel: 42, availability: MAPPED }
  ]) {
    const decision = routeArenaRequest(input)
    expect(decision.dispatchAllowed, JSON.stringify(input)).toBe(false)
    expect(decision.action).toBe("fail-closed")
  }
  const http500 = routeArenaRequest({ intent: "general",
    availability: { ...MAPPED, httpStatus: 500 },
    current: { section: "text", turnState: "idle" } })
  expect(http500.dispatchAllowed).toBe(false)
  expect(http500.code).toBe("ARENA_ACCESS_DENIED")
})

test("routing: conflicting section/label sources never silently win", () => {
  const conflict = routeArenaRequest({
    ownerChoice: { explicit: true, section: "text" },
    explicitSection: "code", availability: MAPPED,
    current: { section: "text", turnState: "idle" } })
  expect(conflict.code).toBe("ARENA_ROUTING_HINT_CONFLICT")
  const labelConflict = routeArenaRequest({
    ownerChoice: { explicit: true, modelLabel: "MaxRouter" },
    explicitModelLabel: "model-a", availability: {
      mappedSections: ["text"],
      sectionLabels: { text: ["model-a", "MaxRouter"] } },
    current: { section: "text", turnState: "idle" } })
  expect(labelConflict.code).toBe("ARENA_ROUTING_HINT_CONFLICT")
  expect(() => parseArenaRoutingHints({
    maxrouter: { arenaSection: "text" }, arena: { arenaSection: "code" } }))
    .toThrow("INVALID_ARENA_ROUTING_HINT")
  expect(() => parseArenaRoutingHints({
    maxrouter: { arenaSection: "text", section: "code" } }))
    .toThrow("INVALID_ARENA_ROUTING_HINT")
  expect(parseArenaRoutingHints({
    maxrouter: { arenaSection: "code" }, arena: { section: "Code" } }))
    .toEqual({ section: "code" })
})

// ---- Side-by-Side attribution -------------------------------------------

test("side-by-side: placeholder labels and extra slot fields fail closed", () => {
  const slot = (name, label, answer) => ({
    slot: name, modelLabel: label, answer, complete: true })
  const base = { voteRequirement: "not-required" }
  expect(evaluateArenaSideBySideTurn({ ...base, slots: [
    slot("slot-a", "Model", "x"), slot("slot-b", "model-b", "y")] }).usable)
    .toBe(false)
  expect(evaluateArenaSideBySideTurn({ ...base, slots: [
    { ...slot("slot-a", "model-a", "x"), mergedAnswer: "z" },
    slot("slot-b", "model-b", "y")] }).usable).toBe(false)
  expect(evaluateArenaSideBySideTurn({ ...base, slots: [
    slot("slot-a", "Model A", "same answer"),
    slot("slot-b", "model  a", "same  answer")] }).usable).toBe(false)
  expect(evaluateArenaSideBySideTurn({ ...base, slots: [
    slot("slot-a", "model-a", "x"), slot("slot-b", "model-b", "y")] }).usable)
    .toBe(true)
})

// ---- runtime catalogue scope --------------------------------------------

test("runtime: only exact-scope complete catalogues evidence a section", async () => {
  const runtime = new BrowserRuntime("arena", { selectors: {
    composer: "#composer", send: "#send", newChat: "#new",
    assistant: ".answer", busy: ".busy", modelSelect: "#model" } })
  const profile = randomUUID()
  const row = (id, name, scope) => ({ id, name, value: name, scope,
    identity: { site: "arena", ...scope, value: name } })
  const catalogue = (rows, scope, complete = true) => {
    const models = new Map(rows.map((entry) => [entry.id, entry]))
    Object.defineProperty(models, "catalogue",
      { value: { complete, scope } })
    return models
  }
  try {
    // A Code-scoped row inside a Text catalogue, a provider-scoped
    // Text catalogue and a partial Text catalogue: none may evidence
    // the Text section or its labels.
    const textScope = { site: "arena", mode: "chat", modality: "text",
      provider: null }
    runtime.cacheCatalogue(profile, catalogue([
      row("ui2-" + "a".repeat(32), "model-a",
        { mode: "chat", modality: "code", provider: null })
    ], textScope))
    runtime.cacheCatalogue(profile, catalogue([
      row("ui2-" + "b".repeat(32), "model-b",
        { mode: "chat", modality: "text", provider: "slot-a" })
    ], { ...textScope, provider: "slot-a" }))
    const decision = runtime.arenaRoutingDecision(profile, {
      model: "ui2-" + "a".repeat(32),
      messages: [{ role: "user", content: "hello" }],
      metadata: { maxrouter: { arenaSection: "text" } }
    }, { key: null, agent: "", model: "ui2-" + "a".repeat(32) }, null)
    expect(decision.dispatchAllowed).toBe(false)
  } finally { await runtime.dispose() }
})

test("runtime: duplicate cached labels are not deduplicated into evidence", async () => {
  const runtime = new BrowserRuntime("arena", { selectors: {
    composer: "#composer", send: "#send", newChat: "#new",
    assistant: ".answer", busy: ".busy", modelSelect: "#model" } })
  const profile = randomUUID()
  const scope = { site: "arena", mode: "chat", modality: "text",
    provider: null }
  const models = new Map([
    ["ui2-" + "a".repeat(32), { id: "ui2-" + "a".repeat(32),
      name: "model-a", value: "model-a", scope,
      identity: { ...scope, value: "model-a" } }],
    ["ui2-" + "b".repeat(32), { id: "ui2-" + "b".repeat(32),
      name: "Model-A", value: "model-a-2", scope,
      identity: { ...scope, value: "model-a-2" } }]
  ])
  Object.defineProperty(models, "catalogue",
    { value: { complete: true, scope } })
  try {
    runtime.cacheCatalogue(profile, models)
    const decision = runtime.arenaRoutingDecision(profile, {
      model: "ui2-" + "a".repeat(32),
      messages: [{ role: "user", content: "hello" }],
      metadata: { maxrouter: { arenaSection: "text" } }
    }, { key: null, agent: "", model: "ui2-" + "a".repeat(32) }, null)
    expect(decision.dispatchAllowed).toBe(false)
    expect(decision.code).toBe("ARENA_LABEL_SECTION_AMBIGUOUS")
  } finally { await runtime.dispose() }
})

test("fixture sections stay switchable but never dispatch-eligible", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, clock: () => 1_700_000_000_000 })
  await switcher.switchTo("code")
  expect(switcher.dispatchEligible("code")).toBe(false)
})

test("active locked control and placeholder picker rows fail closed", () => {
  const verdict = evaluateArenaSection("text", obs({
    candidates: [
      { section: "text", label: "Text", active: true, disabled: false, locked: true },
      { section: "code", label: "Code", active: false, disabled: false, locked: false }
    ] }))
  expect(verdict.ok).toBe(false)
  expect(() => resolveArenaPickerIdentity("text", picker([
    { label: "model-a", selected: true }, { label: "Select model" }]),
    { accountState: "signed-in", accountFingerprint: FP }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("forged decision backend claim and forged switcher identity refuse", async () => {
  const decision = { action: "stay", targetSection: "text",
    dispatchAllowed: true, substitution: "none", modelLabel: null,
    modelKind: null, backendModelClaim: true }
  expect(planArenaSectionSwitch({ decision, currentSection: "text" }).code)
    .toBe("ARENA_ROUTING_HINT_CONFLICT")
  const forgedSwitcher = {
    fixture: false,
    switchTo: async () => ({ switched: false, alreadyThere: true,
      section: "text",
      identity: { section: "text", label: "Model", kind: "named-label",
        orchestratorChosen: false, backendModelClaim: true,
        scopeKey: "arena-scope-forged" } }),
    dispatchEligible: () => true
  }
  await rejectsWith(applyArenaSectionSwitch({
    decision: { ...decision, backendModelClaim: false },
    currentSection: "text", switcher: forgedSwitcher }),
  "BROWSER_ARENA_IDENTITY_UNPROVEN")
  // A router identity without orchestrator-chosen honesty also refuses.
  const routerSwitcher = {
    fixture: false,
    switchTo: async () => ({ switched: false, alreadyThere: true,
      section: "text",
      identity: { section: "text", label: "MaxRouter", kind: "named-label",
        orchestratorChosen: false, backendModelClaim: false,
        scopeKey: "arena-scope-forged" } }),
    dispatchEligible: () => true
  }
  await rejectsWith(applyArenaSectionSwitch({
    decision: { ...decision, backendModelClaim: false,
      modelLabel: "MaxRouter", modelKind: "router" },
    explicitChoice: { ownerExplicit: true, section: "text",
      modelLabel: "MaxRouter" },
    currentSection: "text", switcher: routerSwitcher }),
  "BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("already-there stall snapshot round-trips and resumes click-free", async () => {
  const { fixture, switcher } = signedInSwitcher({ section: "code" })
  await switcher.switchTo("code")
  fixture.setChallenge(true)
  await rejectsWith(switcher.assertSection("code"),
    "BROWSER_CAPTCHA_REQUIRED")
  const snapshot = switcher.snapshot()
  fixture.setChallenge(false)
  const restored = ArenaSectionSwitcher.restore(snapshot, {
    driver: fixture.driver, sections: SIGNED_IN,
    clock: () => 1_700_000_000_000 })
  const resumed = await restored.resume({ explicitOwnerReauthorization: true })
  expect(resumed.alreadyThere).toBe(true)
  expect(fixture.counters.activations).toEqual([])
  expect(restored.dispatchEligible("code")).toBe(true)
})
