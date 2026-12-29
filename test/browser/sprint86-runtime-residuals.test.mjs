// Sprint 86 runtime-residuals lane regressions: C36-1/5/8/9/11,
// K28-4/5/6, H71-7/8, H75-4/7, H78-7, H82-7/8/9/10/11,
// H84-5/9/10/13, H24-3 residual stamps. Fixture evidence only,
// no website traffic.
import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime, codedGuardDecision }
  from "../../src/browser/runtime.mjs"
import { ConversationPool, messageKeys, digest }
  from "../../src/browser/conversations.mjs"
import { messageKeysOf } from "../../src/browser/compaction.mjs"
import { WindowManager } from "../../src/browser/window-manager.mjs"
import { createHostTurnDeadline } from "../../src/browser/turn-deadline.mjs"
import { classifyArenaMenuCapture, planArenaToolTurnSection }
  from "../../src/browser/arena-evidence.mjs"
import { classifyBugError } from "../../src/browser/bug-monitor.mjs"
import { createArenaSwitcherFixtureDom, ARENA_SECTIONS }
  from "../../src/browser/arena-switcher.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
let root, previousBrowserDir
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maxrouter-s86-runtime-"))
  previousBrowserDir = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
})
afterAll(() => {
  if (previousBrowserDir === undefined)
    delete process.env.MAXROUTER_BROWSER_DIR
  else process.env.MAXROUTER_BROWSER_DIR = previousBrowserDir
})
const fakeContext = (pages = []) => ({
  pages: () => pages,
  newPage: async () => { throw new Error("no page in fixture") },
  setDefaultTimeout: () => {}, on: () => {}, close: async () => {}
})
const fakePage = (url = "https://gemmaai.online/chat") => ({
  isClosed: () => false, url: () => url, close: async () => {},
  locator: () => ({ filter: () => ({ count: async () => 0 }) })
})

// --- H84-13: UNINSTALL codes are an exact allowlist -------------------
test("H84-13 crafted UNINSTALL code never crosses the monitor", () => {
  const crafted = classifyBugError(
    { code: "UNINSTALL_PHONE_009123456789_SECRET" })
  expect(crafted.code).toBe("BROWSER_OPERATION_FAILED")
  const long = classifyBugError(
    { code: `UNINSTALL_${"A".repeat(200)}` })
  expect(long.code).toBe("BROWSER_OPERATION_FAILED")
  for (const code of ["UNINSTALL_FAILED", "UNINSTALL_UNSAFE",
      "UNINSTALL_UNSAFE_PIN", "UNINSTALL_REGISTRY_FAILED",
      "UNINSTALL_DELETE_FAILED"])
    expect(classifyBugError({ code }).code).toBe(code)
})

// --- H82-10/11: arena evidence ---------------------------------------
test("H82-10 pending/uncertain same-section never dispatchAllowed", () => {
  const base = { fromSection: "text", toSection: "text",
    modelLabel: "model-a", labelObservedInTarget: true,
    mappedSections: ["text"], toolPhase: "between-tool-turns" }
  expect(planArenaToolTurnSection(base).dispatchAllowed).toBe(true)
  expect(planArenaToolTurnSection(
    { ...base, pendingToolCall: true }).dispatchAllowed).toBe(false)
  expect(planArenaToolTurnSection({ ...base,
    checkpoint: { section: "text", phase: "dispatched-uncertain",
      pendingToolCall: false } }).dispatchAllowed).toBe(false)
  expect(planArenaToolTurnSection({ ...base,
    checkpoint: { section: "text", phase: "dispatch-pending",
      pendingToolCall: false } }).dispatchAllowed).toBe(false)
  expect(planArenaToolTurnSection({ ...base,
    toolPhase: "marker-repair",
    checkpoint: { section: "text", phase: "awaiting-tool-result",
      internalPhaseKind: "guard-repair", pendingToolCall: false } })
    .dispatchAllowed).toBe(false)
  // Matching same-section repair continuation still proceeds.
  expect(planArenaToolTurnSection({ ...base,
    toolPhase: "marker-repair",
    checkpoint: { section: "text", phase: "ready",
      internalPhaseKind: "marker-repair", pendingToolCall: false } })
    .dispatchAllowed).toBe(true)
  expect(planArenaToolTurnSection({ ...base,
    explicitChoice: { ownerExplicit: true, modelLabel: "model-b" } })
    .dispatchAllowed).toBe(false)
})

test("H82-11 truncated/dropped menu rows never prove a model menu", () => {
  const options = Array.from({ length: 250 },
    (_, i) => ({ label: `model-${i}`, role: "option" }))
  options.push({ label: "Agent", role: "option" },
    { label: "Search", role: "option" })
  const truncated = classifyArenaMenuCapture(
    { role: "listbox", label: "Text Models", options })
  expect(truncated.state).toBe("ambiguous")
  expect(truncated.reasons).toContain("menu-rows-truncated")
  expect(truncated.modelLabels).toEqual([])
  const longAxis = classifyArenaMenuCapture({ role: "listbox",
    label: "Text Models", options: [
      { label: "model-a", role: "option" },
      { label: `Agent${"x".repeat(300)}`, role: "option" } ] })
  expect(longAxis.state).toBe("ambiguous")
  expect(longAxis.reasons).toContain("menu-row-label-dropped")
  const clean = classifyArenaMenuCapture({ role: "listbox",
    label: "Text Models", options: [
      { label: "model-a", role: "option" },
      { label: "model-b", role: "option" } ] })
  expect(clean.state).toBe("proven")
  expect(clean.modelLabels).toEqual(["model-a", "model-b"])
})

// --- H82-7/8/9: window manager ---------------------------------------
function wmHost({ launchDelay = 0 } = {}) {
  const tabs = []
  return { tabs, async launch() {
    if (launchDelay) await tick(launchDelay)
    return {
      async newTab() {
        const tab = { title: null, closed: false, front: 0,
          async setTitle(title) { tab.title = title },
          async bringToFront() { tab.front++ },
          isClosed: () => tab.closed,
          onClose(cb) { tab._cb = cb },
          async close() { tab.closed = true; tab._cb?.() } }
        tabs.push(tab)
        return tab
      },
      onClose() {}, onUnmanagedTab() {},
      async setState() {}, async focus() {}, async close() {}
    }
  } }
}

test("H82-7 queue timeout during admission leaks no lease", async () => {
  const host = wmHost({ launchDelay: 80 })
  const wm = new WindowManager({ host })
  try {
    const first = wm.acquire({ siteId: "duckai", queueTimeoutMs: 20 })
    await expect(first).rejects.toThrow("BROWSER_WINDOW_QUEUE_TIMEOUT")
    await tick(160)
    expect(wm.snapshot().tabs.every((tab) => !tab.leased)).toBe(true)
    const second = await wm.acquire(
      { siteId: "duckai", queueTimeoutMs: 1000 })
    expect(second.isLive()).toBe(true)
    await second.release()
  } finally { await wm.dispose() }
})

test("H82-8 released lease cannot mutate or front a reused tab", async () => {
  const host = wmHost()
  const wm = new WindowManager({ host })
  try {
    const old = await wm.acquireCatalogue(
      { siteId: "duckai", accountSlot: "guest" })
    await old.release()
    const current = await wm.acquireCatalogue(
      { siteId: "gemma", accountSlot: "guest",
        conversationKey: "conv-cur", checkpoint: async () => "ckpt" })
    expect(() => old.setCheckpoint(async () => "stale")).toThrow(
      "BROWSER_WINDOW_CLOSED")
    expect(() => old.markConversation("conv-stale")).toThrow(
      "BROWSER_WINDOW_CLOSED")
    await expect(old.switchModel("Stale")).rejects.toThrow(
      "BROWSER_WINDOW_CLOSED")
    await expect(wm.surfaceForChallenge(old)).rejects.toThrow(
      "BROWSER_WINDOW_CLOSED")
    expect(host.tabs[0].front).toBe(0)
    expect(wm.snapshot().tabs[0].siteId).toBe("gemma")
    await current.release()
  } finally { await wm.dispose() }
})

test("H82-9 catalogue/parallel leases never consume the descriptor", async () => {
  const host = wmHost()
  let now = 1_000_000
  const wm = new WindowManager(
    { host, idleMs: 1000, clock: () => now })
  try {
    const lease = await wm.acquire(
      { siteId: "duckai", checkpoint: async () => "ckpt-1" })
    await lease.release()
    now += 2000
    await wm.sweep()
    const catalogue = await wm.acquireCatalogue({ siteId: "duckai" })
    expect(catalogue.resumedFromCheckpoint).toBeNull()
    await catalogue.release()
    const parallel = await wm.acquire(
      { siteId: "duckai", parallel: true })
    expect(parallel.resumedFromCheckpoint).toBeNull()
    await parallel.release()
    const chat = await wm.acquire({ siteId: "duckai" })
    expect(chat.resumedFromCheckpoint).toBe("ckpt-1")
    await chat.release()
  } finally { await wm.dispose() }
})

// --- C36-11: deadline union credit ------------------------------------
test("C36-11 overlapping challenge+pacing credit counts wall time once", () => {
  let now = 0
  const deadline = createHostTurnDeadline(
    { timeoutMs: 1000, captchaWaitMs: 5000, now: () => now })
  now = 900
  const endChallenge = deadline.beginChallenge()
  const endPacing = deadline.beginPacing()
  now = 1900
  endChallenge(); endPacing()
  // 100ms active remained at 900; 1000ms overlapped pause credits
  // 1000ms once, so 100ms still remains (not 1100ms).
  expect(deadline.remainingMs()).toBe(100)
  // Sequential pauses still credit each pool.
  const endChallenge2 = deadline.beginChallenge()
  now = 2400
  endChallenge2()
  expect(deadline.remainingMs()).toBe(100)
})

// --- H75-4: messageKeys prose beside tool call ------------------------
test("H75-4 assistant prose beside a tool call is key identity", () => {
  const call = { id: "call-1", type: "function",
    function: { name: "read_file", arguments: "{}" } }
  const a = [{ role: "assistant", content: "first prose",
    tool_calls: [call] }]
  const b = [{ role: "assistant", content: "other prose",
    tool_calls: [call] }]
  const empty = [{ role: "assistant", content: null,
    tool_calls: [call] }]
  expect(messageKeys(a)).not.toEqual(messageKeys(b))
  // Compaction normalization refuses prose-beside-call histories
  // outright (fail closed); its key twin matches on valid ones.
  expect(() => messageKeysOf(a)).toThrow("BROWSER_TOOL_HISTORY_INVALID")
  expect(messageKeys(empty)).toEqual(messageKeysOf(empty))
  expect(messageKeys(empty)).not.toEqual(messageKeys(a))
})

// --- H24-3 residual capacity stamps -----------------------------------
test("H24-3 serial/probe capacity errors carry nextStep stamps", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    runtime.queueDepths.set(profile, 32)
    const serialError = await runtime.serial(profile, async () => {})
      .catch((error) => error)
    expect(serialError.message).toStartWith("BROWSER_SESSION_CAPACITY")
    expect(serialError.innerStage).toBe("queue-capacity")
    expect(serialError.notDispatched).toBe(true)
    expect(serialError.nextStep).toContain("wait")
    runtime.queueDepths.delete(profile)
    runtime.probeLanes.set(profile, { active: 32, waiters: [] })
    const probeError = await runtime.parallelProbe(
      profile, async () => {}).catch((error) => error)
    expect(probeError.innerStage).toBe("queue-capacity")
    expect(probeError.nextStep).toContain("wait")
  } finally { await runtime.dispose() }
})

// --- K28-4: profile pacing ---------------------------------------------
test("K28-4 a 429 hard stop paces a new key on the same profile", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    runtime.stallNow = () => 1_000_000
    const waits = []
    runtime.stallSleep = async (ms) => { waits.push(ms) }
    runtime.noteHardStop(new Error("BROWSER_RATE_LIMITED"), profile,
      { key: "conv-a", agent: "", keys: ["k"], model: "m" })
    const decision = await runtime.pacingWait(profile,
      { key: "conv-b", agent: "", keys: ["k2"], model: "m" }, null)
    expect(decision.waitMs).toBeGreaterThan(0)
    expect(waits).toEqual([decision.waitMs])
  } finally { await runtime.dispose() }
})

// --- H71-7: queued probe-gate cancel ----------------------------------
test("H71-7 cancelling a queued probe gate frees the caller at once", async () => {
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5000 })
  const profile = newProfileId()
  try {
    const challenged = { isClosed: () => false,
      locator: () => { throw new Error("unreadable") } }
    runtime.noteChallenge(profile, true, challenged)
    const firstAbort = new AbortController()
    const first = runtime.probeDispatchGate(profile, firstAbort.signal)
      .catch((error) => error)
    await tick(30)
    const secondAbort = new AbortController()
    const started = Date.now()
    const second = runtime.probeDispatchGate(profile, secondAbort.signal)
      .catch((error) => error)
    await tick(30)
    secondAbort.abort(new Error("user-cancel"))
    const secondError = await second
    expect(secondError.message).toBe("user-cancel")
    expect(Date.now() - started).toBeLessThan(1000)
    firstAbort.abort(new Error("cleanup"))
    await first
  } finally { await runtime.dispose() }
})

// --- K28-5/C36-9/K28-6: discovery + connected page ---------------------
test("K28-5 unreadable answer locator fails closed as conversation", async () => {
  const runtime = new BrowserRuntime("gemma")
  try {
    const page = { isClosed: () => false,
      locator: () => { throw new Error("locator failed") } }
    expect(await runtime.pageHoldsConversation(page)).toBe(true)
    expect(await runtime.pageHoldsConversation(fakePage())).toBe(false)
  } finally { await runtime.dispose() }
})

test("C36-9 discovery never reuses a tab awaiting a tool call by name", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    const held = fakePage()
    const dedicated = fakePage("about:blank")
    dedicated.goto = async () => ({ status: () => 200,
      url: () => "https://gemmaai.online/chat" })
    const pool = runtime.pool(profile)
    const entry = await pool.create(held,
      { key: "c36-9", agent: "", model: "m", keys: ["k"] })
    entry.awaitingToolCallName = "read_file"
    entry.busy = false
    runtime.cataloguePages.set(profile, held)
    runtime.contexts.set(profile, {
      pages: () => [held],
      newPage: async () => dedicated,
      on: () => {}, close: async () => {}
    })
    let discoveredOn = null
    runtime.discoverOnPage = async (page) => {
      discoveredOn = page
      return new Map()
    }
    await runtime.discoverCatalogue(profile, null)
    expect(discoveredOn).toBe(dedicated)
  } finally { await runtime.dispose() }
})

test("K28-6 off-site/busy anchors are never returned unchecked", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    const offSite = fakePage("https://example.com/thread")
    runtime.connectedPages.set(profile, offSite)
    runtime.contexts.set(profile, fakeContext([offSite]))
    const error = await runtime.connectedPage(profile, null)
      .catch((caught) => caught)
    expect(String(error.message)).toMatch(
      /BROWSER_(NOT_READY|DISCOVERY_WOULD_DISTURB|SESSION_TAB_CLOSED)/)
    // Evidence mode: busy on-site anchor refuses precise.
    const anchor = fakePage()
    runtime.connectedPages.set(profile, anchor)
    const pool = runtime.pool(profile)
    const entry = await pool.create(anchor,
      { key: "k28-6", agent: "", model: "m", keys: ["k"] })
    entry.busy = true
    const busyError = await runtime.connectedPage(
      profile, null, { evidence: true }).catch((caught) => caught)
    expect(busyError.message).toStartWith("BROWSER_CONVERSATION_BUSY")
    expect(busyError.innerStage).toBe("conversation-busy")
    expect(busyError.notDispatched).toBe(true)
    entry.busy = false
    expect(await runtime.connectedPage(
      profile, null, { evidence: true })).toBe(anchor)
  } finally { await runtime.dispose() }
})

// --- H71-8/C36-8/H78-7/H75-7 -------------------------------------------
async function entryFixture() {
  const runtime = new BrowserRuntime("gemma")
  const pool = runtime.pool(randomUUID())
  const page = fakePage()
  const entry = await pool.create(page,
    { key: "fixture", agent: "", model: "ui-x", keys: ["k1"] })
  return { runtime, pool, page, entry }
}

test("H71-8 manual claim refuses closed-page entries precise", async () => {
  const f = await entryFixture()
  try {
    f.entry.page = { isClosed: () => true }
    const error = await f.runtime.claimManualEntry(
      f.pool, f.entry, ["k1"], null).catch((caught) => caught)
    expect(error.message).toStartWith("BROWSER_SESSION_TAB_CLOSED")
    expect(error.innerStage).toBe("conversation-tab-closed")
    expect(error.notDispatched).toBe(true)
    expect(f.entry.busy).toBeFalsy()
    f.entry.submitted = true
    const uncertain = await f.runtime.claimManualEntry(
      f.pool, f.entry, ["k1"], null).catch((caught) => caught)
    expect(uncertain.message).toStartWith("BROWSER_TURN_UNCERTAIN")
    expect(uncertain.innerStage).toBe("reconcile-uncertain")
    expect(uncertain.nextStep).toContain("do-not-resend")
  } finally { await f.runtime.dispose() }
})

test("C36-8 landedParallel counts one answer, never raw tab rows", async () => {
  const f = await entryFixture()
  try {
    const result = f.runtime.landedParallel(f.pool, f.entry,
      { keys: ["k1"], model: "ui-x" },
      { keys: ["k1"], model: "ui-x" },
      "plain landed answer", 99, null)
    expect(result.text).toBe("plain landed answer")
    expect(f.entry.answers).toBe(1)
    expect(f.entry.answerHashes).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})

test("H78-7 landed final is counted and hashed exactly once", async () => {
  const f = await entryFixture()
  try {
    f.entry.toolTurnState = { keys: ["k1"],
      pending: { kind: "marker-repair" }, landedText: null,
      landedRecorded: false }
    f.runtime.prepareLandedResume(f.pool, f.entry, ["k1"], "landed")
    f.runtime.prepareLandedResume(f.pool, f.entry, ["k1"], "landed")
    expect(f.entry.answers).toBe(1)
    expect(f.entry.answerHashes).toHaveLength(1)
  } finally { await f.runtime.dispose() }
  const g = await entryFixture()
  try {
    g.entry.answers = 1
    g.entry.answerHashes = [digest("landed final")]
    const result = g.runtime.completeLandedTurn(g.pool, g.entry,
      ["k1"], { text: "landed final",
        checkpoint: { checkpointId: "cp-1",
          history: { answerCount: 1 } } }, null)
    expect(result.text).toBe("landed final")
    expect(g.entry.answers).toBe(1)
    expect(g.entry.answerHashes).toHaveLength(1)
  } finally { await g.runtime.dispose() }
})

test("H75-7 coded guard decision strips prompt/hash/free text", () => {
  const coded = codedGuardDecision({ action: "allow",
    kind: "tool-call", reason: null, code: null,
    toolName: "read_file", repairPrompt: "secret prompt",
    callHash: "abc", notes: ["free text"],
    escalations: [{ code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
      keyword: "$ref", path: "$.a", message: "free text" }] })
  expect(coded.action).toBe("allow")
  expect(coded.repairPrompt).toBeUndefined()
  expect(coded.callHash).toBeUndefined()
  expect(coded.notes).toBeUndefined()
  expect(coded.escalations[0].message).toBeUndefined()
  expect(codedGuardDecision({ action: "evil" })).toBeNull()
})

// --- H84-5: boundary + preflight ---------------------------------------
test("H84-5 vanished checkpoint boundary fails precise, preflight never TypeErrors", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    runtime.lookupCheckpoint = async () => null
    const error = await runtime.recordCheckpointBoundary(profile,
      { key: "k", agent: "", keys: ["k"], model: "m" },
      { answers: 0, answerHashes: [] }, ["k"],
      { phase: "ready", event: "turn-complete" })
      .catch((caught) => caught)
    expect(error.message).toStartWith(
      "BROWSER_CHECKPOINT_BOUNDARY_FAILED")
    expect(error.innerStage).toBe("checkpoint-boundary")
    expect(error.nextStep).toContain("do-not-resend")
    const verdict = await runtime.turnPreflight(null, profile, null, null)
    expect(verdict.ok).toBe(false)
    expect(verdict.code).toBe("BROWSER_SESSION_TAB_CLOSED")
    const verdict2 = await runtime.turnPreflight(
      fakePage(), profile, {}, null)
    expect(verdict2.ok).toBe(false)
    expect(verdict2.code).toBe("BROWSER_PREFLIGHT_UNKNOWN")
  } finally { await runtime.dispose() }
})

// --- H84-9: arenaSwitcherFor race --------------------------------------
test("H84-9 concurrent arenaSwitcherFor shares one load/switcher", async () => {
  const runtime = new BrowserRuntime("arena")
  try {
    const fixture = createArenaSwitcherFixtureDom({ section: "text" })
    const sections = Object.fromEntries(ARENA_SECTIONS.map(
      (section) => [section.id,
        { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
    runtime.installArenaDriver(fixture.driver, { sections })
    let loads = 0
    runtime.arenaSwitchStore = {
      load: async () => { loads++; await tick(40); return null },
      save: async () => {}
    }
    const profile = randomUUID()
    const [a, b] = await Promise.all([
      runtime.arenaSwitcherFor(profile),
      runtime.arenaSwitcherFor(profile)])
    expect(a).toBe(b)
    expect(loads).toBe(1)
  } finally { await runtime.dispose() }
})

// --- C36-1: arena turn lock ---------------------------------------------
test("C36-1 arena turn lock serializes FIFO and abort removes waiter", async () => {
  const runtime = new BrowserRuntime("arena")
  const profile = newProfileId()
  try {
    const release = await runtime.acquireArenaTurnLock(profile, null)
    const abort = new AbortController()
    const queued = runtime.acquireArenaTurnLock(
      profile, abort.signal).catch((error) => error)
    await tick(20)
    abort.abort(new Error("user-cancel"))
    const error = await queued
    expect(error.message).toBe("user-cancel")
    expect(error.innerStage).toBe("arena-section-wait")
    expect(error.notDispatched).toBe(true)
    const nextPromise = runtime.acquireArenaTurnLock(profile, null)
    release()
    const nextRelease = await nextPromise
    nextRelease()
    const again = await runtime.acquireArenaTurnLock(profile, null)
    again()
  } finally { await runtime.dispose() }
})

// --- C36-5: context coalescing intent -----------------------------------
test("C36-5 signIn/create joiners keep their intent", async () => {
  const runtime = new BrowserRuntime("duckai")
  const profile = newProfileId()
  try {
    runtime.contextLauncher = async () => {
      await tick(50)
      return fakeContext()
    }
    const starter = runtime.context(profile, { create: true })
    const joiner = runtime.context(
      profile, { create: true, signIn: true })
    expect(runtime.shared.pendingSignInProfiles.has(profile)).toBe(true)
    const [a, b] = await Promise.all([starter, joiner])
    expect(a).toBe(b)
    runtime.shared.pendingSignInProfiles.delete(profile)
    // Create joiner behind a failing no-create starter retries fresh.
    const profile2 = newProfileId()
    const failing = (async () => {
      await tick(30)
      throw new Error("BROWSER_PROFILE_UNAVAILABLE")
    })()
    failing.catch(() => {})
    runtime.starting.set(profile2, failing)
    runtime.shared.startingIntents ??= new Map()
    runtime.shared.startingIntents.set(profile2,
      { create: false, signIn: false, opening: failing })
    failing.finally(() => {
      runtime.starting.delete(profile2)
      runtime.shared.startingIntents.delete(profile2)
    }).catch(() => {})
    const created = await runtime.context(profile2, { create: true })
    expect(created).toBeTruthy()
    // Joiner abort stops only the joiner.
    const profile3 = newProfileId()
    let resolveOpening
    const opening = new Promise((resolve) => {
      resolveOpening = resolve
    })
    runtime.starting.set(profile3, opening)
    runtime.shared.startingIntents.set(profile3,
      { create: true, signIn: false, opening })
    const abort = new AbortController()
    const joined = runtime.context(profile3,
      { create: true, signal: abort.signal }).catch((error) => error)
    abort.abort(new Error("joiner-cancel"))
    expect((await joined).message).toBe("joiner-cancel")
    resolveOpening(fakeContext())
    await opening
    runtime.starting.delete(profile3)
    runtime.shared.startingIntents.delete(profile3)
  } finally { await runtime.dispose() }
})

// --- H84-10: model-test auth TOCTOU --------------------------------------
test("H84-10 auth change during model-test turn mints no claim", async () => {
  const runtime = new BrowserRuntime("gemma")
  const profile = newProfileId()
  try {
    runtime.catalogueFor = async () => new Map()
    runtime.resolveCatalogueModel = () => ({ id: "ui-x", identity: {} })
    let verifyCalls = 0
    runtime.verifyModelTestAuth = async () => {
      verifyCalls++
      if (verifyCalls === 1) return "guest"
      const error = new Error("MODEL_TEST_AUTH_MISMATCH: changed")
      error.authState = "signed-in"
      throw error
    }
    runtime.chatTurn = async () => ({ text: "answer", toolCall: null,
      conversationId: "conv-1", cached: false, dispatchCount: 1,
      answerCountAfter: 1 })
    const probe = await runtime.modelTestProbe(profile, null)
    const key = { site: "gemma", model: "ui-x", auth: "guest" }
    const result = await probe.sendTurn(
      { key, prompt: "probe", conversation: "fresh" })
    expect(result.answerText).toBe("")
    expect(result.errorCode).toBe("MODEL_TEST_AUTH_MISMATCH")
    expect(result.dispatchCount).toBe(1)
    // Session identity was invalidated: continuation refuses precise.
    runtime.verifyModelTestAuth = async () => "guest"
    const error = await probe.sendTurn(
      { key, prompt: "again", conversation: "same" })
      .catch((caught) => caught)
    expect(error.message).toStartWith(
      "MODEL_TEST_SESSION_IDENTITY_MISMATCH")
  } finally { await runtime.dispose() }
})
