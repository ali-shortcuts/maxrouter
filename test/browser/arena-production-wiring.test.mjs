// Arena round 3 production wiring: ArenaSectionSwitcher and the
// lifecycle evaluator on the runtime/provider paths, fail-closed.
// Production has NO reviewed signed-in section/lifecycle driver and
// no guessed selectors: driver absent is exact
// BROWSER_MAPPING_REQUIRED and nothing dispatches. A fixture driver
// (simulated signed-in evidence) proves switch + guard + Terms +
// lifecycle integration offline only; fixture mode never dispatches.
import { test, expect } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  ARENA_MAPPING_REQUIRED_CODE, createArenaProductionSwitcher,
  evaluateArenaTurnLifecycle, applyArenaLifecycleGate
} from "../../src/browser/arena-production.mjs"
import { applyArenaSectionSwitch }
  from "../../src/browser/arena-switch-wiring.mjs"
import { routeArenaRequest } from "../../src/browser/arena-routing.mjs"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, createArenaSwitcherFixtureDom,
  ARENA_SWITCHER_FIXTURE_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { ArenaSwitchStore } from "../../src/browser/arena-switch-store.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { sanitizedArenaRouting, safeFailure }
  from "../../src/browser/provider.mjs"

const AGENT = digest("arena-production-agent")
const MODEL = "ui-model-x"
const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
const SELECTORS = {
  composer: "#composer", send: "#send",
  newChat: 'button[aria-label="Start a new chat"]',
  assistant: ".chat-markdown .answer", busy: ".busy", modelSelect: "#model"
}
const lifecycleObs = (patch = {}) => ({
  assistantBefore: 0, assistantCount: 0, dispatchState: "not-dispatched",
  termsDialog: false, generatingText: false,
  stopControl: { visible: false, enabled: false, opacityHidden: false },
  answerActions: { like: false, dislike: false, copy: false },
  followUpComposer: false, errorCount: 0, challenge: false, login: false,
  draftRetained: true, ...patch,
  stopControl: { visible: false, enabled: false, opacityHidden: false,
    ...(patch.stopControl || {}) },
  answerActions: { like: false, dislike: false, copy: false,
    ...(patch.answerActions || {}) }
})
const emptyObserver = (calls) => async (context) => {
  calls?.push(context)
  return lifecycleObs({
    assistantBefore: context.assistantBefore,
    assistantCount: context.assistantBefore })
}

function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0,
      top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector),
        innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown")
        ? state.answers.length : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        state.clicks.push(selector)
        if (selector.includes("Start a new chat")) {
          state.answers = []; state.composerValue = ""
        }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => selector.includes("aria-haspopup")
        ? "Model X" : "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  return {
    state, url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => { state.surfaced++ },
    close: async () => { state.closed = true },
    goto: async (url) => {
      state.navigations.push(url); state.url = url
      return { status: () => 200 }
    },
    keyboard: { press: async () => {} },
    context: () => state.context,
    evaluate: async (_fn, arg) =>
      arg && typeof arg === "object" && arg.maxrouterUserTurn ? 0
      : typeof arg === "string" && arg.includes("recaptcha")
        ? state.challengeOn : null,
    locator
  }
}

async function arenaFixture() {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "maxrouter-arena-prod-"))
  const state = { url: "https://arena.ai/", answers: [],
    composerValue: "", closed: false, clicks: [], navigations: [],
    surfaced: 0, challengeOn: false, context: null }
  const pages = []
  const context = {
    pages: () => pages.filter((page) => !page.isClosed()),
    newPage: async () => {
      const page = fakePage(state); pages.push(page); return page
    },
    close: async () => {}
  }
  state.context = context
  const anchor = fakePage(state); pages.push(anchor)
  const runtime = new BrowserRuntime("arena",
    { selectors: SELECTORS, captchaWaitMs: 5_000 })
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.arenaSwitchStore = new ArenaSwitchStore({ root })
  runtime.stallSleep = async () => {}
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.connectedPage = async () => anchor
  const row = { id: MODEL, name: "Model X", fullName: "Model X",
    value: "model-x", kind: "named", orchestratorChosen: false,
    selected: true,
    scope: { site: "arena", mode: "chat", modality: "code",
      provider: null } }
  const models = new Map([[MODEL, row]])
  Object.defineProperty(models, "catalogue",
    { value: { complete: true, scope: row.scope } })
  runtime.cacheCatalogue(profile, models)
  runtime.catalogueFor = async () =>
    new Map([[MODEL, { id: MODEL, name: "Model X", value: null }]])
  const sends = []
  runtime.sendTurn = async (page, sendOptions) => {
    await sendOptions.beforeSubmit?.()
    sends.push(sendOptions.prompt)
    sendOptions.onSubmit?.()
    state.composerValue = ""
    const text = `arena answer ${sends.length}`
    state.answers.push(text)
    return text
  }
  const bugs = []
  runtime.bugMonitor = async (event) => { bugs.push(event) }
  const turn = (messages, extra = {}) => runtime.chatTurn(profile,
    { model: MODEL, messages, ...extra }, undefined,
    { key: "arena-prod-1", agent: AGENT })
  return { runtime, profile, state, sends, bugs, turn }
}
const codeTurn = (f) => f.turn(
  [{ role: "user", content: "write the code" }],
  { metadata: { maxrouter: { arenaSection: "code" } } })

test("production switcher: driver absent is exact mapping-required", async () => {
  expect(ARENA_MAPPING_REQUIRED_CODE).toBe("BROWSER_MAPPING_REQUIRED")
  const switcher = createArenaProductionSwitcher()
  expect(switcher).toBeInstanceOf(ArenaSectionSwitcher)
  expect(switcher.driverAbsent).toBe(true)
  expect(switcher.fixture).toBe(false)
  for (const section of ARENA_SECTIONS) {
    expect(switcher.isMapped(section.id)).toBe(false)
    expect(switcher.dispatchEligible(section.id)).toBe(false)
  }
  for (const attempt of [
    () => switcher.switchTo("code"),
    () => switcher.guardDispatch("code"),
    () => switcher.assertSection("code"),
    () => switcher.resume()
  ]) {
    const error = await attempt().catch((caught) => caught)
    expect(error.code).toBe("BROWSER_MAPPING_REQUIRED")
    expect(error.message.startsWith("BROWSER_MAPPING_REQUIRED:")).toBe(true)
    expect(error.automaticRetry).toBe(false)
  }
  // Claimed signed-in evidence without a driver proves nothing.
  const claimed = createArenaProductionSwitcher({ sections: SIGNED_IN })
  expect(claimed.isMapped("code")).toBe(false)
  expect(claimed.dispatchEligible("code")).toBe(false)
  // Wiring boundary: absent switcher and null are the same exact code.
  const decision = routeArenaRequest({ explicitSection: "code",
    current: { section: "text", turnState: "idle" },
    availability: { mappedSections: ["text", "code"],
      sectionLabels: { text: ["Model X"], code: ["Model X"] } } })
  for (const absent of [switcher, null]) {
    const error = await applyArenaSectionSwitch({ decision,
      explicitChoice: { section: "code" }, currentSection: "text",
      switcher: absent }).catch((caught) => caught)
    expect(error.code).toBe("BROWSER_MAPPING_REQUIRED")
    expect(error.arenaRouting).toMatchObject({
      action: "fail-closed", code: "BROWSER_MAPPING_REQUIRED",
      dispatchAllowed: false, announcement: null })
    expect(safeFailure(error)).toBe("BROWSER_MAPPING_REQUIRED")
    expect(sanitizedArenaRouting(error).arenaRouting.code)
      .toBe("BROWSER_MAPPING_REQUIRED")
  }
})

test("runtime production Arena installs candidate driver, no page never dispatches", async () => {
  const runtime = new BrowserRuntime("arena")
  const other = new BrowserRuntime("gemma")
  try {
    expect(runtime.arenaSectionSwitcher).toBeInstanceOf(ArenaSectionSwitcher)
    // Candidate structural driver is installed; without a signed-in
    // page validating uniquely it still fails closed, zero dispatch.
    expect(runtime.arenaCandidate).toBe(true)
    expect(runtime.arenaSectionSwitcher.driverAbsent).toBe(false)
    expect(runtime.arenaLifecycleObserver).not.toBeNull()
    expect(other.arenaSectionSwitcher).toBeNull()
    const error = await runtime.chatTurn(randomUUID(), {
      model: MODEL, messages: [{ role: "user", content: "hi" }],
      metadata: { maxrouter: { arenaSection: "code" } }
    }, undefined, { key: "prod-1", agent: AGENT })
      .catch((caught) => caught)
    expect(error.arenaRouting.dispatchAllowed).toBe(false)
    expect(runtime.contexts.size).toBe(0)
    // Lifecycle verdict with no observer is exact mapping-required.
    const lifecycleError = await runtime.arenaLifecycleVerdict()
      .catch((caught) => caught)
    expect(lifecycleError.code).toBe("BROWSER_MAPPING_REQUIRED")
  } finally { await runtime.dispose(); await other.dispose() }

  // Even with a complete chat selector map and a cached catalogue
  // (routing allows), the absent section/lifecycle driver refuses
  // exact mapping-required before any send.
  const f = await arenaFixture()
  try {
    const error = await codeTurn(f).catch((caught) => caught)
    expect(error.code).toBe("BROWSER_MAPPING_REQUIRED")
    expect(error.arenaRouting).toMatchObject({
      action: "fail-closed", code: "BROWSER_MAPPING_REQUIRED",
      targetSection: "code", dispatchAllowed: false,
      announcement: null })
    expect(error.arenaRouting.sectionSwitch.state).toBe("refused")
    expect(f.sends).toHaveLength(0)
    expect(safeFailure(error)).toBe("BROWSER_MAPPING_REQUIRED")
  } finally { await f.runtime.dispose() }
})

test("fixture driver: switch lands, guard re-verifies, lifecycle empty, one dispatch", async () => {
  const f = await arenaFixture()
  try {
    const fixture = createArenaSwitcherFixtureDom(
      { labels: { text: "Model X", code: "Model X" } })
    const announcements = []
    const observerCalls = []
    f.runtime.installArenaDriver(fixture.driver, {
      sections: SIGNED_IN,
      lifecycleObserver: emptyObserver(observerCalls),
      announce: (text) => announcements.push(text)
    })
    expect(f.runtime.arenaSectionSwitcher.driverAbsent).toBe(false)
    const result = await codeTurn(f)
    expect(result.text).toBe("arena answer 1")
    expect(f.sends).toHaveLength(1)
    expect(fixture.counters.activations).toEqual(["code"])
    expect(fixture.counters.termsAcceptances).toBe(0)
    expect(announcements).toEqual(
      ["Arena section switch: text -> code between turns."])
    expect(result.arenaRouting).toMatchObject({
      action: "switch", targetSection: "code", dispatchAllowed: true,
      sectionSwitch: { state: "switched", from: "text", to: "code",
        announced: true, fixture: false, guardVerified: true },
      lifecycle: { state: "empty", code: null,
        checkpointPhase: "ready", resumeAction: "none",
        humanChoiceRequired: false, resendAllowed: false } })
    expect((await f.runtime.arenaSwitcherFor(f.profile))
      .dispatchEligible("code")).toBe(true)
    expect(observerCalls).toHaveLength(1)
    expect(observerCalls[0]).toMatchObject(
      { section: "code", assistantBefore: 0 })
    // Provider sanitizer forwards coded guard/lifecycle, no scope key.
    const clean = sanitizedArenaRouting(result)
    expect(clean.arenaRouting.sectionSwitch.guardVerified).toBe(true)
    expect(clean.arenaRouting.lifecycle).toMatchObject(
      { state: "empty", checkpointPhase: "ready" })
    expect(JSON.stringify(clean)).not.toContain("arena-scope")
    // Resetting to no driver restores exact production absence.
    f.runtime.installArenaDriver(null)
    expect(f.runtime.arenaSectionSwitcher.driverAbsent).toBe(true)
    expect(f.runtime.arenaLifecycleObserver).toBeNull()
  } finally { await f.runtime.dispose() }
})

test("fixture driver: Terms lifecycle gate stops dispatch, human choice only", async () => {
  const f = await arenaFixture()
  try {
    const fixture = createArenaSwitcherFixtureDom(
      { labels: { text: "Model X", code: "Model X" } })
    f.runtime.installArenaDriver(fixture.driver, {
      sections: SIGNED_IN,
      lifecycleObserver: async () => lifecycleObs({ termsDialog: true })
    })
    const error = await codeTurn(f).catch((caught) => caught)
    expect(error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(error.humanChoiceRequired).toBe(true)
    expect(error.automaticRetry).toBe(false)
    expect(error.arenaRouting).toMatchObject({
      action: "fail-closed", code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
      dispatchAllowed: false,
      lifecycle: { state: "terms-gate",
        code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
        checkpointPhase: "paused-terms", bugPhase: "terms-gate-seen",
        humanChoiceRequired: true, resendAllowed: false } })
    expect(f.sends).toHaveLength(0)
    expect(fixture.counters.termsAcceptances).toBe(0)
    expect(safeFailure(error)).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(sanitizedArenaRouting(error).arenaRouting.lifecycle.state)
      .toBe("terms-gate")
    // Bug monitor recorded the Terms stage, counts only, no prompt.
    const termsBug = f.bugs.find((event) =>
      event.stage === "terms-gate-seen"
      || event.error?.code === "ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(termsBug).toBeTruthy()
    expect(JSON.stringify(f.bugs)).not.toContain("write the code")
  } finally { await f.runtime.dispose() }

  // Terms on the switcher observation itself stalls before any click.
  const g = await arenaFixture()
  try {
    const fixture = createArenaSwitcherFixtureDom(
      { labels: { text: "Model X", code: "Model X" },
        termsRequired: true })
    const observerCalls = []
    g.runtime.installArenaDriver(fixture.driver, {
      sections: SIGNED_IN, lifecycleObserver: emptyObserver(observerCalls) })
    const error = await codeTurn(g).catch((caught) => caught)
    expect(error.code).toBe("BROWSER_ARENA_TERMS_REQUIRED")
    expect(fixture.counters.activations).toEqual([])
    expect(fixture.counters.termsAcceptances).toBe(0)
    expect(g.sends).toHaveLength(0)
    expect(safeFailure(error)).toBe("BROWSER_ARENA_TERMS_REQUIRED")
  } finally { await g.runtime.dispose() }
})

test("lifecycle evaluator wired: generating, done, follow-up, resume, gate refusals", async () => {
  const generating = evaluateArenaTurnLifecycle({ observation: lifecycleObs({
    dispatchState: "dispatched", generatingText: true,
    stopControl: { visible: true, enabled: true } }) })
  expect(generating).toMatchObject({ state: "generating",
    driverAction: "wait", bugPhase: "busy-seen", resendAllowed: false })
  const done = evaluateArenaTurnLifecycle({ observation: lifecycleObs({
    assistantCount: 1, dispatchState: "dispatched",
    answerActions: { like: true, dislike: true, copy: true },
    followUpComposer: true }),
    checkpointPhase: "dispatched-uncertain", dispatchState: "uncertain" })
  expect(done).toMatchObject({ state: "done", bugPhase: "completion",
    resumeAction: "read-landed-answer", exactlyOneIncrement: true,
    resendAllowed: false })
  const followUp = evaluateArenaTurnLifecycle({ observation: lifecycleObs({
    assistantBefore: 1, assistantCount: 2, dispatchState: "dispatched",
    answerActions: { like: true, dislike: true, copy: true },
    followUpComposer: true }) })
  expect(followUp).toMatchObject({ state: "done",
    bugPhase: "follow-up-ready" })
  // Terms resume: first dispatch after observed human clearing is
  // named, still never a resend and never dispatch-allowed here.
  const resume = evaluateArenaTurnLifecycle({
    observation: lifecycleObs(), checkpointPhase: "paused-terms",
    dispatchState: "not-dispatched" })
  expect(resume.resumeAction).toBe("dispatch-once-after-human-choice")
  expect(resume.resendAllowed).toBe(false)
  // Pre-dispatch gate: only empty/not-dispatched passes.
  await expect(applyArenaLifecycleGate({
    observer: async () => lifecycleObs(), context: {} }))
    .resolves.toMatchObject({ state: "empty" })
  for (const [observation, code] of [
    [lifecycleObs({ dispatchState: "uncertain" }), "BROWSER_TURN_UNCERTAIN"],
    [lifecycleObs({ dispatchState: "dispatched", generatingText: true,
      stopControl: { visible: true, enabled: true } }),
      "BROWSER_CONVERSATION_BUSY"],
    [lifecycleObs({ assistantCount: 2, dispatchState: "dispatched" }),
      "BROWSER_AMBIGUOUS_RESPONSE"],
    [lifecycleObs({ errorCount: 1, dispatchState: "dispatched" }),
      "BROWSER_SITE_ERROR"],
    [{ ...lifecycleObs(), answerText: "secret" },
      "BROWSER_AMBIGUOUS_RESPONSE"]
  ]) {
    const error = await applyArenaLifecycleGate({
      observer: async () => observation, context: {} })
      .catch((caught) => caught)
    expect(error.code).toBe(code)
    expect(error.arenaLifecycle.resendAllowed).toBe(false)
    expect(JSON.stringify(error.arenaLifecycle)).not.toContain("secret")
  }
  const absent = await applyArenaLifecycleGate({ observer: null })
    .catch((caught) => caught)
  expect(absent.code).toBe("BROWSER_MAPPING_REQUIRED")
  for (const code of ["ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
      "ARENA_GENERATING_UNPROVEN", "ARENA_COMPLETION_UNPROVEN",
      "BROWSER_ARENA_TERMS_REQUIRED",
      "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE"])
    expect(safeFailure(new Error(`${code}: detail`))).toBe(code)
  // Forged lifecycle shapes drop the whole routing record.
  expect(sanitizedArenaRouting({ arenaRouting: {
    action: "fail-closed", code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
    targetSection: "code", dispatchAllowed: false, substitution: "none",
    announcement: null,
    lifecycle: { state: "terms-gate", code: "private",
      checkpointPhase: "paused-terms", bugPhase: "terms-gate-seen",
      resumeAction: "wait-for-human-choice", humanChoiceRequired: true,
      resendAllowed: false } } })).toBeNull()
})

test("fixture-mode driver proves switch but never dispatch; install is atomic", async () => {
  const f = await arenaFixture()
  try {
    const fixture = createArenaSwitcherFixtureDom(
      { labels: { text: "Model X", code: "Model X" } })
    const observerCalls = []
    f.runtime.installArenaDriver(fixture.driver, {
      sections: ARENA_SWITCHER_FIXTURE_SECTIONS, fixture: true,
      lifecycleObserver: emptyObserver(observerCalls) })
    const error = await codeTurn(f).catch((caught) => caught)
    expect(error.code).toBe("BROWSER_ARENA_SECTION_UNMAPPED")
    expect(error.arenaRouting.sectionSwitch).toMatchObject(
      { state: "switched", fixture: true })
    expect(f.sends).toHaveLength(0)
    expect(observerCalls).toHaveLength(0)
    // Malformed installs refuse and keep the previous wiring intact.
    const before = f.runtime.arenaSectionSwitcher
    expect(() => f.runtime.installArenaDriver({ observe: 1 }))
      .toThrow("BROWSER_ARENA_DRIVER_INVALID")
    expect(() => f.runtime.installArenaDriver(fixture.driver,
      { lifecycleObserver: "nope" })).toThrow("BROWSER_ARENA_DRIVER_INVALID")
    expect(f.runtime.arenaSectionSwitcher).toBe(before)
    // A simulated signed-in driver with no lifecycle observer is
    // still mapping-required at the lifecycle gate, never dispatch.
    f.runtime.installArenaDriver(fixture.driver, { sections: SIGNED_IN })
    const noLifecycle = await f.turn([
      { role: "user", content: "write the code" },
      { role: "assistant", content: "arena answer 1" },
      { role: "user", content: "again" }
    ], { metadata: { maxrouter: { arenaSection: "code" } } })
      .catch((caught) => caught)
    expect(noLifecycle.code).toBe("BROWSER_MAPPING_REQUIRED")
    expect(f.sends).toHaveLength(0)
  } finally { await f.runtime.dispose() }
})
