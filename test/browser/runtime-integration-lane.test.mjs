// Runtime integration lane: checkpoint requiresReconciliation routing,
// guard-repair schema composition, and Arena routing at the dispatch
// boundary. Synthetic pages only; no website traffic, no live dispatch,
// no uncertain resend.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { responseFor, sanitizedArenaRouting, safeFailure }
  from "../../src/browser/provider.mjs"
import { ARENA_SECTIONS, ArenaSectionSwitcher,
  createArenaSwitcherFixtureDom } from "../../src/browser/arena-switcher.mjs"

const AGENT = digest("runtime-lane-agent")
const MODEL = "ui-model-x"
const occurrences = (text, needle) => text.split(needle).length - 1

function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector), innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        state.clicks.push(selector)
        if (selector.includes("Start a new chat")) {
          state.answers = []; state.userTurns = []; state.composerValue = ""
        }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => selector.includes("aria-haspopup") ? "Model X" : "",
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
    goto: async (url) => { state.navigations.push(url); state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    // Model the dispatched user bubble: prompt-echo counts are the
    // binding proof reconciliation requires (H56-4) when no prior
    // answer history exists; the hash leg is the restart form.
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? state.challengeOn
      : arg && typeof arg === "object" && arg.maxrouterPromptEcho
        ? { exact: (state.userTurns ?? []).filter((text) =>
            text.replace(/\s+/g, " ").trim()
              === String(arg.prompt).replace(/\s+/g, " ").trim()).length,
            body: 0 }
      : arg && typeof arg === "object" && arg.maxrouterPromptEchoHash
        ? { exact: (state.userTurns ?? []).filter((text) =>
            digest(text.replace(/\r\n?/g, "\n").replace(/\s+$/, ""))
              === arg.promptHash).length,
            body: 0 }
      : null,
    locator
  }
}

async function fixture(siteId = "gemma", options = {}) {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-runtime-lane-"))
  const store = new CheckpointStore({ root })
  const state = {
    url: siteId === "arena" ? "https://arena.ai/" : "https://gemmaai.online/chat",
    answers: [], userTurns: [], composerValue: "", closed: false, clicks: [],
    navigations: [], surfaced: 0, challengeOn: false, context: null
  }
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
  const runtime = new BrowserRuntime(siteId, { captchaWaitMs: 5_000, ...options })
  runtime.checkpointStore = store
  runtime.stallSleep = async () => {}
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.connectedPage = async () => anchor
  runtime.catalogueFor = async () =>
    new Map([[MODEL, { id: MODEL, name: "Model X", value: null }]])
  const sends = []
  let script = async () => "answer"
  runtime.sendTurn = async (page, sendOptions) => {
    await sendOptions.beforeSubmit?.()
    sends.push({ page, prompt: sendOptions.prompt })
    state.userTurns.push(sendOptions.prompt)
    sendOptions.onSubmit?.()
    state.composerValue = ""
    const text = await script(sends.length, sendOptions, page)
    if (typeof text === "string") state.answers.push(text)
    return text
  }
  const turn = (messages, extra = {}, scope = { key: "session-1", agent: AGENT }) =>
    runtime.chatTurn(profile, { model: MODEL, messages, ...extra }, undefined, scope)
  return { runtime, profile, root, store, state, anchor, pages, sends, turn,
    scriptSend: (fn) => { script = fn } }
}

const ARENA_SELECTORS = {
  composer: "#composer", send: "#send",
  newChat: 'button[aria-label="Start a new chat"]',
  assistant: ".chat-markdown .answer", busy: ".busy", modelSelect: "#model"
}
const arenaRow = (extra = {}) => ({
  id: MODEL, name: "Model X", fullName: "Model X", value: "model-x",
  kind: "named", orchestratorChosen: false, selected: true,
  scope: { site: "arena", mode: "chat", modality: "text", provider: null },
  ...extra
})
const scopedCatalogue = (row) => {
  const models = new Map([[row.id, row]])
  Object.defineProperty(models, "catalogue", {
    value: { complete: true, scope: row.scope }
  })
  return models
}

// ---- (1) checkpoint verdict.requiresReconciliation --------------------

async function seedCheckpoint(f, { phase, stall = null, messages,
  internalPhase = null }) {
  const keys = messageKeys(messages)
  // As stamped at dispatch-pending in production: hash-only host
  // internal phase, and the dispatched prompt's user bubble still
  // on the evidence tab (the binding proof reconcile requires).
  const hostPrompt = messages.at(-1)?.content
  if (!internalPhase && typeof hostPrompt === "string")
    internalPhase = { kind: "host", markerRepairs: 0, guardRepairs: 0,
      ackRepairs: 0, sends: 1, part: null, partCount: null,
      promptHash: digest(hostPrompt) }
  if (typeof hostPrompt === "string") f.state.userTurns = [hostPrompt]
  const created = await f.store.create({
    siteId: "gemma", profileId: f.profile, conversationKey: "session-1",
    agent: AGENT, modelId: MODEL,
    phase: stall ? "dispatch-pending" : phase,
    messageKeys: keys.slice(0, -1), expectedMessageKeys: keys,
    answerCount: 0, internalPhase
  })
  if (!stall) return created
  return f.store.transition("gemma", created.checkpointId, phase, {
    stall,
    lastErrorCode: stall.kind === "challenge"
      ? "BROWSER_CAPTCHA_REQUIRED" : "BROWSER_SESSION_EXPIRED"
  })
}

test("restart dispatch-pending reconciles landed answer, never resends", async () => {
  const f = await fixture()
  try {
    const messages = [{ role: "user", content: "pending task" }]
    await seedCheckpoint(f, { phase: "dispatch-pending", messages })
    f.state.answers = ["landed pending answer"]
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const result = await f.turn(messages)
    expect(result.text).toBe("landed pending answer")
    expect(result.dispatchCount).toBe(0)
    expect(f.sends).toHaveLength(0)
    const [checkpoint] = await f.store.list("gemma")
    expect(checkpoint.phase).toBe("completed")
  } finally { await f.runtime.dispose() }
})

test("restart paused-dispatched (challenge and login) reconciles before submit", async () => {
  for (const [phase, stall] of [
    ["paused-challenge", { kind: "challenge", atPhase: "during-generation",
      dispatchState: "dispatched", since: 1_700_000_000_000, deadline: null }],
    ["paused-login", { kind: "login-expired", atPhase: "during-generation",
      dispatchState: "dispatched", since: 1_700_000_000_000, deadline: null }]
  ]) {
    const f = await fixture()
    try {
      const messages = [{ role: "user", content: `paused task ${phase}` }]
      await seedCheckpoint(f, { phase, stall, messages })
      f.state.answers = [`landed ${phase} answer`]
      f.scriptSend(async () => "MUST NOT DISPATCH")
      const result = await f.turn(messages)
      expect(result.text).toBe(`landed ${phase} answer`)
      expect(result.dispatchCount).toBe(0)
      expect(f.sends).toHaveLength(0)
    } finally { await f.runtime.dispose() }
  }
})

test("restart dispatch-pending with ambiguous evidence refuses, sends nothing", async () => {
  const f = await fixture()
  try {
    const messages = [{ role: "user", content: "ambiguous task" }]
    const seeded = await seedCheckpoint(f, { phase: "dispatch-pending", messages })
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const error = await f.turn(messages).catch((caught) => caught)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.checkpointId).toBe(seeded.checkpointId)
    expect(f.sends).toHaveLength(0)
    // Evidence is preserved for a later reconciliation, not laundered
    // into a dispatchable phase.
    const loaded = await f.store.load("gemma", seeded.checkpointId)
    expect(["dispatch-pending", "dispatched-uncertain"]).toContain(loaded.phase)
  } finally { await f.runtime.dispose() }
})

test("restart dispatch-pending exact draft proves not-dispatched, then sends once", async () => {
  const f = await fixture()
  try {
    const messages = [{ role: "user", content: "draft task" }]
    // As stamped at dispatch-pending in production: hash-only host
    // internal phase carrying the exact prompt hash.
    await seedCheckpoint(f, { phase: "dispatch-pending", messages,
      internalPhase: { kind: "host", markerRepairs: 0, guardRepairs: 0,
        ackRepairs: 0, sends: 1, part: null, partCount: null,
        promptHash: digest("draft task") } })
    f.state.composerValue = "draft task"
    f.scriptSend(async () => "sent after proof")
    const result = await f.turn(messages)
    expect(result.text).toBe("sent after proof")
    expect(f.sends).toHaveLength(1)
    // Reconciliation read the evidence tab; it never fresh-chatted the
    // draft away before proving the turn undispatched.
    expect(f.state.clicks.some((selector) =>
      selector.includes("Start a new chat"))).toBe(false)
  } finally { await f.runtime.dispose() }
})

// ---- (2) guard-repair composition --------------------------------------

test("guard repair prompt carries the one relevant schema, exactly once", async () => {
  const f = await fixture()
  try {
    const tools = [
      { type: "function", function: {
        name: "write_file", description: "WRITE-DESC",
        parameters: { type: "object",
          properties: {
            path: { type: "string" },
            content: { type: "string", minLength: 3 }
          },
          required: ["path", "content"], additionalProperties: false } } },
      { type: "function", function: {
        name: "run_shell", description: "SHELL-DESC",
        parameters: { type: "object",
          properties: { command: { type: "string" } },
          required: ["command"], additionalProperties: false } } }
    ]
    const envelope = (content) =>
      `${TOOL_CALL_OPEN}\n${JSON.stringify({
        name: "write_file", arguments: { path: "a.txt", content }
      })}\n${TOOL_CALL_CLOSE}`
    // content "x" passes the shallow bridge check (declared string)
    // and fails only the deep guard validator (minLength): the guard
    // repair path, not the marker-repair path.
    f.scriptSend(async (n) => n === 1 ? envelope("x") : envelope("long enough"))
    const result = await f.turn(
      [{ role: "user", content: "write the file" }], { tools })
    expect(result.toolCall.function.name).toBe("write_file")
    expect(f.sends).toHaveLength(2)
    const repairPrompt = f.sends[1].prompt
    expect(repairPrompt).toContain("Schema for write_file")
    expect(occurrences(repairPrompt, "WRITE-DESC")).toBe(1)
    expect(repairPrompt).not.toContain("SHELL-DESC")
    expect(occurrences(repairPrompt, TOOL_CALL_OPEN)).toBe(1)
  } finally { await f.runtime.dispose() }
})

// ---- (3) Arena routing at the dispatch boundary ------------------------

test("production Arena fails closed with routing decision, no dispatch", async () => {
  const runtime = new BrowserRuntime("arena")
  const profile = randomUUID()
  try {
    const error = await runtime.chatTurn(profile, {
      model: MODEL, messages: [{ role: "user", content: "fix the bug" }],
      metadata: { maxrouter: { arenaIntent: "coding" } }
    }, undefined, { key: "arena-1", agent: AGENT }).catch((caught) => caught)
    expect(error.message).toContain("ARENA_SECTION_UNMAPPED")
    expect(error.message).toContain("BROWSER_MAPPING_REQUIRED")
    expect(error.arenaRouting).toMatchObject({
      action: "fail-closed", code: "ARENA_SECTION_UNMAPPED",
      targetSection: "code", dispatchAllowed: false, backendModelClaim: false
    })
    expect(runtime.contexts.has(profile)).toBe(false)
    // Orchestrator sections need explicit owner choice; an owner choice
    // never bypasses the missing map. Invalid hints fail closed too.
    const inferred = await runtime.chatTurn(profile, {
      model: MODEL, messages: [{ role: "user", content: "hi" }],
      metadata: { maxrouter: { arenaSection: "auto" } }
    }, undefined, { key: "arena-2", agent: AGENT }).catch((caught) => caught)
    expect(inferred.arenaRouting.code).toBe("ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
    const owner = await runtime.chatTurn(profile, {
      model: MODEL, messages: [{ role: "user", content: "hi" }],
      metadata: { maxrouter: {
        arenaOwnerChoice: { section: "auto", explicit: true } } }
    }, undefined, { key: "arena-3", agent: AGENT }).catch((caught) => caught)
    expect(owner.arenaRouting.code).toBe("ARENA_SECTION_UNMAPPED")
    expect(owner.arenaRouting.targetSection).toBe("auto")
    const invalid = await runtime.chatTurn(profile, {
      model: MODEL, messages: [{ role: "user", content: "hi" }],
      metadata: { maxrouter: { arenaSection: "battle" } }
    }, undefined, { key: "arena-4", agent: AGENT }).catch((caught) => caught)
    expect(invalid.arenaRouting.code).toBe("INVALID_ARENA_ROUTING_HINT")
    expect(invalid.arenaRouting.dispatchAllowed).toBe(false)
  } finally { await runtime.dispose() }
})

test("mapped Arena fixture: locked model and challenge state fail closed", async () => {
  const locked = await fixture("arena", { selectors: ARENA_SELECTORS })
  try {
    locked.runtime.cacheCatalogue(locked.profile,
      scopedCatalogue(arenaRow({ locked: true })))
    const error = await locked.turn(
      [{ role: "user", content: "hello" }],
      { metadata: { maxrouter: { arenaIntent: "general" } } })
      .catch((caught) => caught)
    expect(error.arenaRouting.code).toBe("ARENA_MODEL_LOCKED")
    expect(error.arenaRouting.dispatchAllowed).toBe(false)
    expect(locked.sends).toHaveLength(0)
  } finally { await locked.runtime.dispose() }

  const challenged = await fixture("arena", { selectors: ARENA_SELECTORS })
  try {
    challenged.runtime.cacheCatalogue(challenged.profile,
      scopedCatalogue(arenaRow()))
    challenged.runtime.challengeGates.set(challenged.profile,
      { pages: new Set([challenged.anchor]), waiters: [] })
    const error = await challenged.turn(
      [{ role: "user", content: "hello" }],
      { metadata: { maxrouter: { arenaIntent: "general" } } })
      .catch((caught) => caught)
    expect(error.arenaRouting.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(error.arenaRouting.dispatchAllowed).toBe(false)
    expect(challenged.sends).toHaveLength(0)
  } finally { await challenged.runtime.dispose() }

  // Routed target contradicting the selected catalogue row (section
  // or owner label) fails closed instead of substituting silently.
  const mismatch = await fixture("arena", { selectors: ARENA_SELECTORS })
  try {
    mismatch.runtime.cacheCatalogue(mismatch.profile,
      scopedCatalogue(arenaRow()))
    mismatch.runtime.cacheCatalogue(mismatch.profile, scopedCatalogue({
      ...arenaRow(), id: "ui-model-y", name: "Model Y", value: "model-y",
      scope: { site: "arena", mode: "chat", modality: "code", provider: null }
    }))
    for (const [metadata, code] of [
      // Section hint contradicting the selected row's scoped section
      // fails closed as a routing-hint conflict, never a substitution.
      [{ maxrouter: { arenaSection: "code" } },
        "ARENA_ROUTING_HINT_CONFLICT"],
      // Owner label contradicting the selected catalogue label is a
      // conflict, never a silent substitution either way.
      [{ maxrouter: { arenaOwnerChoice:
        { modelLabel: "MaxRouter", explicit: true } } },
        "ARENA_ROUTING_HINT_CONFLICT"]
    ]) {
      const error = await mismatch.turn(
        [{ role: "user", content: "hello" }], { metadata })
        .catch((caught) => caught)
      expect(error.arenaRouting.code).toBe(code)
      expect(error.arenaRouting.dispatchAllowed).toBe(false)
    }
    expect(mismatch.sends).toHaveLength(0)
  } finally { await mismatch.runtime.dispose() }
})

test("mapped Arena fixture: announced switch only between turns", async () => {
  const f = await fixture("arena", { selectors: ARENA_SELECTORS })
  try {
    f.scriptSend(async (n) => `arena answer ${n}`)
    // Lane 4 + round 3: even a plain stay needs visible-UI section
    // verification; a complete chat map alone is not section
    // evidence, so the production absent-driver switcher refuses
    // exact mapping-required on the first turn.
    const unverified = await f.turn(
      [{ role: "user", content: "summarize this" }],
      { metadata: { maxrouter: { arenaIntent: "general" } } })
      .catch((caught) => caught)
    expect(unverified.arenaRouting.code)
      .toBe("BROWSER_MAPPING_REQUIRED")
    expect(f.sends).toHaveLength(0)
    // Simulated signed-in section evidence (fixture DOM only)
    // verifies the stay, then is removed for the switch attempt.
    const stayFixture = createArenaSwitcherFixtureDom(
      { labels: { text: "Model X", code: "Model X" } })
    f.runtime.arenaSectionSwitcher = new ArenaSectionSwitcher({
      driver: stayFixture.driver,
      sections: Object.fromEntries(ARENA_SECTIONS.map((section) => [
        section.id,
        { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
    })
    f.runtime.arenaLifecycleObserver = async (context) => ({
      assistantBefore: context.assistantBefore,
      assistantCount: context.assistantBefore,
      dispatchState: "not-dispatched", termsDialog: false,
      generatingText: false,
      stopControl: { visible: false, enabled: false, opacityHidden: false },
      answerActions: { like: false, dislike: false, copy: false },
      followUpComposer: false, errorCount: 0, challenge: false,
      login: false, draftRetained: true })
    const first = await f.turn(
      [{ role: "user", content: "summarize this" }],
      { metadata: { maxrouter: { arenaIntent: "general" } } })
    expect(first.text).toBe("arena answer 1")
    expect(first.arenaRouting).toMatchObject({
      action: "stay", targetSection: "text", dispatchAllowed: true
    })
    expect(stayFixture.counters.activations).toEqual([])
    f.runtime.arenaSectionSwitcher = null
    // Lane B3 wiring: a routed switch with no signed-in section
    // map/driver fails closed before dispatch, unannounced.
    const unmappedSwitch = await f.turn([
      { role: "user", content: "summarize this" },
      { role: "assistant", content: "arena answer 1" },
      { role: "user", content: "now in code" }
    ], { metadata: { maxrouter: { arenaSection: "code" } } })
      .catch((caught) => caught)
    expect(unmappedSwitch.arenaRouting.code)
      .toBe("BROWSER_MAPPING_REQUIRED")
    expect(unmappedSwitch.arenaRouting.announcement).toBeNull()
    expect(unmappedSwitch.arenaRouting.sectionSwitch.state).toBe("refused")
    expect(f.sends).toHaveLength(1)
    // Simulated signed-in section evidence (fixture DOM only): the
    // switch lands between turns and is announced exactly once.
    const sectionFixture = createArenaSwitcherFixtureDom(
      { labels: { text: "Model X", code: "Model X" } })
    const announcements = []
    f.runtime.arenaSectionSwitcher = new ArenaSectionSwitcher({
      driver: sectionFixture.driver,
      sections: Object.fromEntries(ARENA_SECTIONS.map((section) => [
        section.id,
        { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
    })
    f.runtime.arenaSectionAnnouncer = (text) => announcements.push(text)
    const second = await f.turn([
      { role: "user", content: "summarize this" },
      { role: "assistant", content: "arena answer 1" },
      { role: "user", content: "now in code" }
    ], { metadata: { maxrouter: { arenaSection: "code" } } })
    expect(sectionFixture.counters.activations).toEqual(["code"])
    expect(announcements).toEqual([second.arenaRouting.announcement])
    expect(second.arenaRouting.sectionSwitch).toMatchObject(
      { state: "switched", from: "text", to: "code", fixture: false })
    expect(second.text).toBe("arena answer 2")
    expect(second.arenaRouting.action).toBe("switch")
    expect(second.arenaRouting.targetSection).toBe("code")
    expect(second.arenaRouting.announcement).toContain("text -> code")
    expect(second.arenaRouting.announcement).toContain("between turns")
    // Mid-turn switch is refused before dispatch; nothing is sent.
    const entry = [...f.runtime.pool(f.profile).entries.values()]
      .find((candidate) => candidate.arenaSection === "code")
    expect(entry).toBeTruthy()
    entry.busy = true
    entry.submitted = true
    try {
      const error = await f.turn([
        { role: "user", content: "summarize this" },
        { role: "assistant", content: "arena answer 1" },
        { role: "user", content: "now in code" },
        { role: "assistant", content: "arena answer 2" },
        { role: "user", content: "back to text" }
      ], { metadata: { maxrouter: { arenaSection: "text" } } })
        .catch((caught) => caught)
      expect(error.arenaRouting.code).toBe("ARENA_SWITCH_MID_TURN")
      expect(f.sends).toHaveLength(2)
    } finally { entry.busy = false; entry.submitted = false }
  } finally { await f.runtime.dispose() }
})

// ---- provider / harness wiring -----------------------------------------

test("harness forwards metadata; provider sanitizes arena routing", async () => {
  const calls = []
  const harness = new BrowserHarness({
    connections: { arena: newProfileId() },
    runtimeFactory: () => ({
      chatTurn: async (_profile, request) => {
        calls.push(request)
        return { text: "fixture", conversationId: "conv-1", cached: false,
          arenaRouting: { action: "switch", code: null, targetSection: "code",
            dispatchAllowed: true, substitution: "none",
            announcement: "Arena section switch: text -> code between turns.",
            modelLabel: "private-label", reason: "private reason" } }
      },
      dispose: async () => {}
    })
  })
  try {
    const metadata = { maxrouter: { arenaSection: "code" } }
    const result = await harness.chat({
      site: "arena", model: MODEL, conversationId: "arena-session",
      agent: "planner", messages: [{ role: "user", content: "hi" }], metadata
    })
    expect(calls[0].metadata).toEqual(metadata)
    expect(result.arenaRouting).toEqual({
      action: "switch", code: null, targetSection: "code",
      dispatchAllowed: true, substitution: "none",
      announcement: "Arena section switch: text -> code between turns." })
  } finally { await harness.dispose() }

  const clean = sanitizedArenaRouting({ arenaRouting: {
    action: "switch", code: null, targetSection: "code",
    dispatchAllowed: true, substitution: "none",
    announcement: "Arena section switch: text -> code between turns.",
    modelLabel: "private-label", reason: "private reason",
    identity: { scopeKey: "arena/code/abc" } } })
  expect(clean).toEqual({ arenaRouting: {
    action: "switch", code: null, targetSection: "code",
    dispatchAllowed: true, substitution: "none",
    announcement: "Arena section switch: text -> code between turns." } })
  expect(sanitizedArenaRouting({ arenaRouting: {
    action: "evil", targetSection: "code" } })).toBeNull()
  const body = await responseFor("hi", MODEL, false, "conv-1", null, {
    arenaRouting: clean.arenaRouting }).json()
  expect(body.arenaRouting).toEqual(clean.arenaRouting)
  // Unmapped Arena on a site with no reviewed map keeps the
  // established host code at the provider hop.
  expect(safeFailure(new Error(
    "ARENA_SECTION_UNMAPPED: no map; BROWSER_MAPPING_REQUIRED: configure")))
    .toBe("BROWSER_MAPPING_REQUIRED")
  expect(safeFailure(new Error("ARENA_SECTION_UNMAPPED: section only")))
    .toBe("ARENA_SECTION_UNMAPPED")
})
