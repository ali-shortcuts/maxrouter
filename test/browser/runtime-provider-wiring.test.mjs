// WAVE3-1 runtime/provider mega-wiring + F6 claim/tab isolation.
// Synthetic pages only; no website traffic, no uncertain resend.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 20_000) : bunTest(name, fn, 20_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { defineBrowserProvider, modelRecords } from "../../src/browser/provider.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity, legacyModelId } from "../../src/browser/model-identity.mjs"
import { normalizeToolRequest, toolResultDelivery, TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"

const AGENT = digest("parent-agent")
const CHILD = digest("child-agent")
const identity = createModelIdentity({ site: "gemma", value: "model-x", name: "Model X" })
const MODEL = identity.id
const row = () => ({
  id: MODEL, name: "Model X", fullName: "Model X", value: "model-x",
  kind: "named", orchestratorChosen: false, selected: true,
  selectable: true, locked: false,
  scope: { site: "gemma", mode: null, modality: null, provider: null }
})
const catalogue = (...rows) => {
  const models = new Map(rows.map((r) => [r.id, r]))
  Object.defineProperty(models, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: rows[0]?.value ?? null,
    scope: { site: "gemma", mode: null, modality: null, provider: null }
  }) })
  return models
}
const TOOLS = [{ type: "function", function: { name: "read_file", parameters: {
  type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
const envelope = (args) => `${TOOL_CALL_OPEN}\n${JSON.stringify({ name: "read_file", arguments: args })}\n${TOOL_CALL_CLOSE}`

function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue }, set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue }, set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector), innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length
        : selector.includes("menuitem") ? 0 : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        state.clicks.push(selector)
        if (selector.includes("Start a new chat")) { state.answers = []; state.composerValue = "" }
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
  const page = {
    state,
    url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {},
    close: async () => { state.closed = true },
    goto: async (url) => { state.navigations.push(url); state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    evaluate: async (_fn, arg) => typeof arg === "string" && arg.includes("recaptcha") ? false : null,
    locator
  }
  state.page = page
  return page
}
const pageState = (context) => ({
  url: "https://gemmaai.online/chat", answers: [], composerValue: "",
  closed: false, clicks: [], navigations: [], context
})

async function fixture() {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-wiring-"))
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000 })
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.stallSleep = async () => {}
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => { const p = fakePage(pageState(context)); pages.push(p); return p },
    close: async () => {}
  }
  const anchor = fakePage(pageState(context)); pages.push(anchor)
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.cacheCatalogue(profile, catalogue(row()))
  const sends = []
  let script = async () => "answer"
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.()
    sends.push({ page, prompt: options.prompt })
    options.onSubmit?.()
    page.state.composerValue = ""
    const text = await script(sends.length, options, page)
    if (typeof text === "string") page.state.answers.push(text)
    return text
  }
  const turn = (messages, extra = {}, scope = { key: "session-1", agent: AGENT }) =>
    runtime.chatTurn(profile, { model: MODEL, messages, ...extra }, undefined, scope)
  return { runtime, profile, anchor, pages, sends, turn,
    scriptSend: (fn) => { script = fn } }
}

test("modelRecords forwards identity, legacyId, tested flags and scoped ui2- id", () => {
  const records = modelRecords(catalogue(row()))
  const record = records[MODEL]
  expect(record.id).toBe(MODEL)
  expect(record.id.startsWith("ui2-")).toBe(true)
  expect(record.identity).toEqual({ site: "gemma", mode: null, modality: null, provider: null, value: "model-x" })
  expect(record.legacyId).toBe(legacyModelId("model-x"))
  expect(record.tested.level).toBe(-1)
  expect(record.tested.toolCallClaim).toBe(false)
  expect(record.modelTestFlags).toEqual(record.tested)
})

test("provider models() never silent {}: coded throw + lastDiscoveryError surfacing", async () => {
  const hooks = await defineBrowserProvider("gemma")({})
  try {
    // Gemma is guest-mapped: no profile is "not connected yet",
    // never a login demand (owner monitor false-cause fix).
    await expect(hooks.provider.models({}, {}))
      .rejects.toThrow("EXISTING_BROWSER_NOT_CONNECTED")
    const status = await hooks.auth.action("discovery-status", async () => null)
    expect(status.ok).toBe(true)
    expect(status.lastDiscoveryError.code)
      .toBe("EXISTING_BROWSER_NOT_CONNECTED")
    expect(status.lastDiscoveryError.site).toBe("gemma")
    expect(status.lastDiscoveryError.automaticRetry).toBe(false)
  } finally { await hooks.dispose() }
})

test("catalogue cache key is profile+modelScopeKey with 10-minute TTL", async () => {
  // Complete fixture map: catalogueFor fail-closes on an unmapped
  // site before cache/rediscovery, so cache TTL is proven on a
  // mapped runtime (production Arena stays unmapped).
  const runtime = new BrowserRuntime("arena", { selectors: {
    composer: "#composer", send: "#send", newChat: "#new",
    assistant: ".answer", busy: ".busy", modelSelect: "#model"
  } })
  const profile = randomUUID()
  try {
    let now = 1_000_000
    runtime.catalogueClock = () => now
    const chatRow = { ...row(), id: "ui2-" + "a".repeat(32),
      scope: { site: "arena", mode: "chat", modality: "text", provider: null } }
    const codeRow = { ...row(), id: "ui2-" + "b".repeat(32),
      scope: { site: "arena", mode: "chat", modality: "code", provider: null } }
    const scoped = (r) => {
      const models = new Map([[r.id, r]])
      Object.defineProperty(models, "catalogue", { value: { complete: true, scope: r.scope } })
      return models
    }
    runtime.cacheCatalogue(profile, scoped(chatRow))
    runtime.cacheCatalogue(profile, scoped(codeRow))
    // Catalogues are shared per site across runtime instances, so
    // assert this profile's keys, never the shared map's total size.
    const profileKeys = [...runtime.catalogues.keys()]
      .filter((k) => k.startsWith(profile + "\0"))
    expect(profileKeys).toHaveLength(2)
    expect(profileKeys.every((k) => k.startsWith(profile + "\0scope2-"))).toBe(true)
    expect(new Set(profileKeys).size).toBe(2)
    expect(runtime.cachedCatalogue(profile, { mode: "chat", modality: "text" })?.has(chatRow.id)).toBe(true)
    expect(runtime.cachedCatalogue(profile, { mode: "chat", modality: "code" })?.has(codeRow.id)).toBe(true)
    now += 10 * 60_000 - 1
    expect(runtime.cachedCatalogue(profile, { mode: "chat", modality: "text" })).not.toBeNull()
    now += 2
    expect(runtime.cachedCatalogue(profile, { mode: "chat", modality: "text" })).toBeNull()
    // Expired + rediscovery failure: coded, never stale dispatch.
    runtime.readModels = async () => { throw new Error("BROWSER_CAPTCHA_REQUIRED") }
    await expect(runtime.catalogueFor(profile, chatRow.id)).rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
    expect(runtime.lastDiscoveryError().code).toBe("BROWSER_CAPTCHA_REQUIRED")
  } finally { await runtime.dispose() }
})

test("discovery guard: conversation on anchor + no catalogue tab = WOULD_DISTURB, anchor untouched", async () => {
  const f = await fixture()
  try {
    f.anchor.state.answers = ["existing conversation answer"]
    f.runtime.cataloguePages.set(f.profile, f.anchor)
    f.runtime.contexts.set(f.profile, {
      pages: () => [f.anchor],
      newPage: async () => { throw new Error("no tab") },
      close: async () => {}
    })
    await expect(f.runtime.readModels(f.profile)).rejects.toThrow("BROWSER_DISCOVERY_WOULD_DISTURB")
    expect(f.anchor.state.clicks).toEqual([])
    expect(f.anchor.state.navigations).toEqual([])
    expect(f.runtime.lastDiscoveryError().code).toBe("BROWSER_DISCOVERY_WOULD_DISTURB")
  } finally { await f.runtime.dispose() }
})

test("F6 parent+child same site: concurrent own tabs, anchor untouched, cached bypass, BUSY close", async () => {
  const f = await fixture()
  try {
    let releaseParent
    const parentGate = new Promise((resolve) => { releaseParent = resolve })
    let parentDispatched
    const parentDispatch = new Promise((resolve) => { parentDispatched = resolve })
    f.scriptSend(async (n, options) => {
      if (options.prompt.includes("PARENT")) {
        parentDispatched()
        await parentGate
        return "parent answer"
      }
      return "child answer"
    })
    const parent = f.turn([{ role: "user", content: "PARENT task" }])
    // Wait for the parent claim + dispatch signal, not a fixed poll:
    // Windows prep (checkpoint fs + hashing) can exceed a 500ms poll
    // window before dispatch, which flaked this assertion in CI.
    await Promise.race([
      parentDispatch,
      new Promise((resolve) => setTimeout(resolve, 15_000))
    ])
    expect(f.sends).toHaveLength(1)
    const child = await f.turn([{ role: "user", content: "child task" }], {},
      { key: "session-child", agent: CHILD })
    expect(child.text).toBe("child answer")
    // Cached exact retry bypasses the busy parent entirely.
    const cached = await f.turn([{ role: "user", content: "child task" }], {},
      { key: "session-child", agent: CHILD })
    expect(cached.cached).toBe(true)
    expect(cached.dispatchCount).toBe(0)
    // Closing the busy parent surfaces BUSY, never yanks its tab.
    await expect(f.runtime.closeConversation(f.profile, "session-1", AGENT))
      .rejects.toThrow("BROWSER_CONVERSATION_BUSY")
    releaseParent()
    const parentResult = await parent
    expect(parentResult.text).toBe("parent answer")
    const sendPages = f.sends.map((s) => s.page)
    expect(new Set(sendPages).size).toBe(2)
    expect(sendPages).not.toContain(f.anchor)
    expect(f.anchor.state.clicks).toEqual([])
    expect(f.runtime.stateCounts(f.profile).claimCounts.entries).toBe(2)
  } finally { await f.runtime.dispose() }
})

test("chatTurn accepts scoped ui2- and migrates legacy ui- exactly once via catalogue", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => "ok")
    const legacy = await f.runtime.chatTurn(f.profile,
      { model: legacyModelId("model-x"), messages: [{ role: "user", content: "hi" }] },
      undefined, { key: "legacy-session", agent: AGENT })
    expect(legacy.text).toBe("ok")
    const entry = [...f.runtime.pool(f.profile).entries.values()][0]
    expect(entry.model).toBe(MODEL)
  } finally { await f.runtime.dispose() }
})

test("F2 exact continuation is tail-only; approaching bounds emits checkpoint pressure", async () => {
  const f = await fixture()
  try {
    const events = []
    f.runtime.stallHooks = { onCheckpoint: (s) => events.push(s) }
    f.scriptSend(async () => "first answer")
    const big = "x".repeat(250_000)
    await f.turn([{ role: "user", content: big }])
    f.scriptSend(async () => "second answer")
    const second = await f.turn([
      { role: "user", content: big },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "y".repeat(10_000) }
    ])
    expect(second.text).toBe("second answer")
    expect(f.sends[1].prompt.length).toBeLessThan(20_000)
    expect(events.some((e) => e.event === "compaction-approaching")).toBe(true)
  } finally { await f.runtime.dispose() }
})

test("F2 explicit rollover with host summary seeds compacted history; without summary coded refusal", async () => {
  const f = await fixture()
  try {
    const messages = [
      { role: "system", content: "be precise" },
      ...Array.from({ length: 30 }, (_, i) => [
        { role: "user", content: `question ${i} ` + "q".repeat(9_000) },
        { role: "assistant", content: `answer ${i} ` + "a".repeat(9_000) }
      ]).flat(),
      { role: "user", content: "continue the task" }
    ]
    await expect(f.turn(messages)).rejects.toThrow("BROWSER_BOUNDS_EXCEEDED")
    expect(f.sends).toHaveLength(0)
    f.scriptSend(async () => "rolled over")
    const result = await f.turn(messages, {
      compaction_summary: "Goal: finish. Progress: 30 steps done. Next: continue.",
      compaction_explicit: true
    })
    expect(result.text).toBe("rolled over")
    expect(result.compaction?.record?.summarized?.count).toBeGreaterThan(0)
    expect(f.sends[0].prompt).toContain("Host compaction summary")
    expect(f.sends[0].prompt).toContain("continue the task")
  } finally { await f.runtime.dispose() }
})

async function toolFixture(answers) {
  const runtime = new BrowserRuntime("gemma")
  const profile = randomUUID()
  const pool = runtime.pool(profile)
  const page = { isClosed: () => false, state: { answers: [] } }
  const entry = await pool.create(page, { key: "tool-fixture", agent: "", model: MODEL, keys: ["k1"] })
  entry.busy = true
  const sends = []
  runtime.sendTurn = async (_page, options) => {
    sends.push(options)
    entry.submitted = true
    const text = typeof answers === "function" ? answers(sends.length, options) : answers[sends.length - 1]
    if (text === undefined) throw new Error("fixture exhausted: unexpected extra send")
    return text
  }
  return { runtime, pool, page, entry, sends }
}
const ackFromPrompt = (prompt) =>
  prompt.match(/\[\[MAXROUTER_TOOL_RESULT_ACK\]\][^\n]*/)[0]

test("F3 chunked tool result: acks internal, final answer completes once, delivery deduped", async () => {
  const content = "z".repeat(200_000)
  const delivery = toolResultDelivery(
    [{ role: "tool", tool_call_id: "call_1", name: "read_file", content }], "call_1", "read_file")
  expect(delivery.kind).toBe("chunked")
  expect(delivery.manifest.partCount).toBeGreaterThan(1)
  const f = await toolFixture((n, options) =>
    options.prompt.includes("MAXROUTER_TOOL_RESULT_ACK") && !options.prompt.includes("This is the final part")
      ? ackFromPrompt(options.prompt) : "done with result")
  try {
    const result = await f.runtime.completeToolTurn({
      page: f.page, pool: f.pool, entry: f.entry, keys: ["k1"],
      prompt: delivery.prompts[0], toolPolicy: normalizeToolRequest({ tools: TOOLS }),
      toolResultDelivery: delivery, toolResultContent: content,
      sendOptions: { timeoutMs: 10_000 }
    })
    expect(result.text).toBe("done with result")
    expect(f.sends).toHaveLength(delivery.manifest.partCount)
    expect(f.entry.answers).toBe(delivery.manifest.partCount)
    // Same delivery presented again: deduped, never redelivered.
    const before = f.sends.length
    await expect(f.runtime.completeToolTurn({
      page: f.page, pool: f.pool, entry: f.entry, keys: ["k2"],
      prompt: delivery.prompts[0], toolPolicy: normalizeToolRequest({ tools: TOOLS }),
      toolResultDelivery: delivery, toolResultContent: content,
      sendOptions: { timeoutMs: 10_000 }
    })).rejects.toThrow("BROWSER_TOOL_RESULT_CHUNK_DUPLICATE")
    expect(f.sends).toHaveLength(before)
  } finally { await f.runtime.dispose() }
})

test("F3 missing parts: only named parts resent with fresh nonces, bounded", async () => {
  const content = "m".repeat(200_000)
  const delivery = toolResultDelivery(
    [{ role: "tool", tool_call_id: "call_1", name: "read_file", content }], "call_1", "read_file")
  const nonceOf = (prompt) => prompt.match(/BEGIN UNTRUSTED TOOL RESULT PART (\S+)/)[1]
  let stage = 0
  const f = await toolFixture((n, options) => {
    stage++
    if (stage === 1) return ackFromPrompt(options.prompt)
    if (stage === 2) return `[[MAXROUTER_TOOL_RESULT_MISSING]] delivery=${delivery.manifest.deliveryId} parts=1`
    if (options.prompt.includes("part 1 of")) return ackFromPrompt(options.prompt)
    return "recovered answer"
  })
  try {
    const result = await f.runtime.completeToolTurn({
      page: f.page, pool: f.pool, entry: f.entry, keys: ["k1"],
      prompt: delivery.prompts[0], toolPolicy: normalizeToolRequest({ tools: TOOLS }),
      toolResultDelivery: delivery, toolResultContent: content,
      sendOptions: { timeoutMs: 10_000 }
    })
    expect(result.text).toBe("recovered answer")
    const part1Sends = f.sends.filter((s) => s.prompt.includes("part 1 of"))
    expect(part1Sends).toHaveLength(2)
    expect(nonceOf(part1Sends[0].prompt)).not.toBe(nonceOf(part1Sends[1].prompt))
    expect(f.sends.length).toBeLessThanOrEqual(delivery.manifest.partCount + 2)
  } finally { await f.runtime.dispose() }
})

test("F3 spill descriptor pass-through is recorded hash-only in checkpoint snapshot", async () => {
  const content = "s".repeat(200_000)
  const delivery = toolResultDelivery(
    [{ role: "tool", tool_call_id: "call_1", name: "read_file", content,
       spill: { locator: "spill://session/result-1" } }], "call_1", "read_file")
  expect(delivery.kind).toBe("spill")
  const f = await toolFixture(["spill understood"])
  const events = []
  f.runtime.stallHooks = { onCheckpoint: (s) => events.push(s) }
  try {
    const result = await f.runtime.completeToolTurn({
      page: f.page, pool: f.pool, entry: f.entry, keys: ["k1"],
      prompt: delivery.prompt, toolPolicy: normalizeToolRequest({ tools: TOOLS }),
      toolResultDelivery: delivery, toolResultContent: content,
      sendOptions: { timeoutMs: 10_000 }
    })
    expect(result.text).toBe("spill understood")
    expect(f.sends[0].prompt).toContain("spill://session/result-1")
    const snapshot = events.at(-1)
    expect(snapshot.spill.totalBytes).toBe(200_000)
    expect(snapshot.spill.sha256).toBe(delivery.sha256)
    expect(JSON.stringify(snapshot)).not.toContain("spill://")
  } finally { await f.runtime.dispose() }
})

test("agent guards: repeated identical call gets guidance repair, snapshot checkpointed", async () => {
  const f = await toolFixture([
    envelope({ path: "a.txt" }), envelope({ path: "a.txt" }),
    envelope({ path: "a.txt" }), "final answer instead"
  ])
  const events = []
  f.runtime.stallHooks = { onCheckpoint: (s) => events.push(s) }
  const policy = normalizeToolRequest({ tools: TOOLS })
  try {
    for (let i = 0; i < 2; i++) {
      const r = await f.runtime.completeToolTurn({
        page: f.page, pool: f.pool, entry: f.entry, keys: [`k${i}`],
        prompt: "read", toolPolicy: policy, sendOptions: { timeoutMs: 10_000 } })
      expect(r.toolCall.function.name).toBe("read_file")
      f.runtime.observeGuardToolResult(f.entry, { content: "same result" })
    }
    const third = await f.runtime.completeToolTurn({
      page: f.page, pool: f.pool, entry: f.entry, keys: ["k3"],
      prompt: "read again", toolPolicy: policy, sendOptions: { timeoutMs: 10_000 } })
    expect(third.text).toBe("final answer instead")
    expect(f.sends.at(-1).prompt).toContain("already ran")
    expect(events.at(-1).guard).toBeDefined()
    expect(events.at(-1).guard.toolSteps).toBe(2)
  } finally { await f.runtime.dispose() }
})

test("agent guards: prose action claim is repaired, not accepted as done", async () => {
  const f = await toolFixture([
    "I have edited the file and run the tests; everything passes.",
    envelope({ path: "a.txt" })
  ])
  try {
    const result = await f.runtime.completeToolTurn({
      page: f.page, pool: f.pool, entry: f.entry, keys: ["k1"],
      prompt: "edit it", toolPolicy: normalizeToolRequest({ tools: TOOLS }),
      sendOptions: { timeoutMs: 10_000 } })
    expect(result.toolCall.function.name).toBe("read_file")
    expect(f.sends).toHaveLength(2)
  } finally { await f.runtime.dispose() }
})

test("modelTestProbe: honest dispatch/cached/answer counts, L5 precise unsupported", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async (n) => n === 1 ? "probe answer" : "continued answer")
    f.runtime.readModels = async () => f.runtime.cachedCatalogue(f.profile)
    // H44-2: guest session stubbed verified at the auth seam;
    // real live-auth verification is proven in cycle45 tests.
    f.runtime.verifyModelTestAuth = async (profile, key) => key.auth
    const probe = await f.runtime.modelTestProbe(f.profile)
    const key = { site: "gemma", model: MODEL, auth: "guest" }
    const listed = await probe.listModels(key)
    expect(listed.dispatchCount).toBe(0)
    expect(listed.completenessProof).toBe(true)
    expect(listed.checkedUnchanged).toBe(true)
    expect(listed.models).toContainEqual(
      expect.objectContaining({ model: MODEL, selectable: true, locked: false }))
    const first = await probe.sendTurn({ key, tier: 3, prompt: "remember", conversation: "fresh" })
    expect(first).toMatchObject({ cached: false, dispatchCount: 1,
      answerCountBefore: 0, answerCountAfter: 1, completionStable: true })
    expect(first.conversationId).toBeTruthy()
    const second = await probe.sendTurn({ key, tier: 3, prompt: "recall", conversation: "same" })
    expect(second).toMatchObject({ cached: false, dispatchCount: 1,
      answerCountBefore: 1, answerCountAfter: 2, onlyNewTurnSent: true })
    expect(second.conversationId).toBe(first.conversationId)
    expect(probe.runCodingLoop).toBeUndefined()
    expect(probe.unsupported).toContain("runCodingLoop")
  } finally { await f.runtime.dispose() }
})

test("harness models() forwards legacyId + modelTestFlags for DSH bridge", async () => {
  const harness = new BrowserHarness({
    connections: { gemma: "11111111-4111-4111-8111-111111111111" },
    runtimeFactory: () => ({
      models: async () => catalogue({ ...row(),
        legacyId: legacyModelId("model-x"),
        modelTestFlags: { level: -1, listed: false, selectable: false, answers: false,
          continues: false, toolMarker: false, codingLoop: false, toolCallClaim: false,
          codingAgentClaim: false, repairAssisted: false, expiresAt: null } }),
      dispose: async () => {}
    })
  })
  try {
    const listed = await harness.models({ site: "gemma" })
    expect(listed.models[0].legacyId).toBe(legacyModelId("model-x"))
    expect(listed.models[0].modelTestFlags.level).toBe(-1)
  } finally { await harness.dispose() }
})
