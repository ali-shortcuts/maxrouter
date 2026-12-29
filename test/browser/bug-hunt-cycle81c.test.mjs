// Bug-hunt cycle 81 fixer lane C regressions:
// H79-13 Arena routing: a generating turn state stayed
// dispatchAllowed on a same-section stay, and checkpointReusable
// bound only section/account, so a checkpoint from another
// conversation/model/state read reusable. Generating/composing/
// unknown states now refuse ARENA_TURN_IN_PROGRESS (innerStage
// conversation-busy), and checkpoint reuse requires the exact
// section + conversation + model label + settled state + account
// binding, refusing with the named unproven leg.
// H78-5 force-retiring an uncertain entry removed it, orphaning
// its guard: the evidence tab read warm-reusable and the next
// probe could navigate it home. The guard record now keeps its
// page binding and force-retire quarantines the tab open (never
// warm/promoted/reused/closed) until reconciliation clears it.
// H78-6 catalogue discovery ran on a tab carrying uncertain
// dispatch evidence (entryOn ignored uncertain, no visible
// answer yet), mutating the evidence tab. Discovery now skips
// such tabs for a dedicated catalogue tab or refuses
// BROWSER_DISCOVERY_WOULD_DISTURB / reconcile-uncertain.
// Synthetic fixtures only; no website traffic, no live claim.
import { describe, expect, test as bunTest } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { routeArenaRequest } from "../../src/browser/arena-routing.mjs"
import { ConversationPool, messageKeys }
  from "../../src/browser/conversations.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

const FP = `arena-account-${"a".repeat(64)}`
const MAPPED = { mappedSections: ["text", "code"],
  sectionLabels: { text: ["Model A"], code: ["Model A"] } }
const boundCurrent = (extra = {}) => ({
  section: "code", turnState: "idle", conversationId: "conv-1",
  checkpointSection: "code", checkpointConversationId: "conv-1",
  checkpointModelLabel: "Model A", checkpointTurnState: "completed",
  accountFingerprint: FP, checkpointAccountFingerprint: FP, ...extra })
const route = (current, extra = {}) => routeArenaRequest({
  intent: "coding", explicitModelLabel: "Model A",
  availability: MAPPED, current, ...extra })

describe("H79-13 generating state is never dispatch-allowed", () => {
  test("same-section stay while generating/composing/unknown refuses precise", () => {
    for (const turnState of ["generating", "composing", "banana"]) {
      const d = route(boundCurrent({ turnState }))
      expect(d.dispatchAllowed, turnState).toBe(false)
      expect(d.action, turnState).toBe("fail-closed")
      expect(d.code, turnState).toBe("ARENA_TURN_IN_PROGRESS")
      expect(d.innerStage, turnState).toBe("conversation-busy")
      expect(BUG_INNER_STAGES).toContain(d.innerStage)
      expect(d.nextStep, turnState).toContain("do not resend")
      expect(d.identity.checkpointReusable, turnState).toBe(false)
    }
  })

  test("idle/between-turns/awaiting-tool-result stay dispatchable; switch mid-turn keeps its code", () => {
    for (const turnState of ["idle", "between-turns",
        "awaiting-tool-result"])
      expect(route(boundCurrent({ turnState })).dispatchAllowed,
        turnState).toBe(true)
    const switched = routeArenaRequest({ intent: "general",
      availability: MAPPED,
      current: boundCurrent({ turnState: "generating" }) })
    expect(switched.dispatchAllowed).toBe(false)
    expect(switched.code).toBe("ARENA_SWITCH_MID_TURN")
  })

  test("monitor classifies ARENA_TURN_IN_PROGRESS precisely", () => {
    const event = sanitizeBugEvent({ site: "arena", operation: "chat",
      stage: "chat-turn", outcome: "failed",
      error: Object.assign(new Error("ARENA_TURN_IN_PROGRESS"),
        { innerStage: "conversation-busy" }),
      retry: { dispatched: false } })
    expect(event.detail.cause).toBe("conversation-busy")
    expect(event.detail.nextAction).toBe("wait-for-current-operation")
    expect(event.detail.innerStage).toBe("conversation-busy")
    expect(event.detail.evidence.complete).toBe(true)
  })
})

describe("H79-13 checkpoint reuse binds conversation/model/state", () => {
  test("fully bound checkpoint is reusable", () => {
    const d = route(boundCurrent())
    expect(d.dispatchAllowed).toBe(true)
    expect(d.identity.checkpointReusable).toBe(true)
    expect(d.identity.checkpointRefusal).toBeNull()
  })

  test("each unbound/mismatched leg refuses with its named leg", () => {
    const cases = [
      [{ checkpointConversationId: "conv-2" },
        "checkpoint-conversation-unbound", "conflict-history-mismatch"],
      [{ checkpointConversationId: undefined },
        "checkpoint-conversation-unbound", "conflict-history-mismatch"],
      [{ checkpointModelLabel: "Model B" },
        "checkpoint-model-unbound", "arena-identity-label"],
      [{ checkpointModelLabel: undefined },
        "checkpoint-model-unbound", "arena-identity-label"],
      [{ checkpointTurnState: "generating" },
        "checkpoint-state-unbound", "conversation-busy"],
      [{ checkpointTurnState: undefined },
        "checkpoint-state-unbound", "conversation-busy"],
      [{ checkpointSection: "text" },
        "checkpoint-section-unbound", "arena-identity-section"],
      [{ checkpointAccountFingerprint:
          `arena-account-${"b".repeat(64)}` },
        "checkpoint-account-unbound", "arena-identity-account"]
    ]
    for (const [extra, refusal, innerStage] of cases) {
      const d = route(boundCurrent(extra))
      expect(d.identity.checkpointReusable, refusal).toBe(false)
      expect(d.identity.checkpointRefusal, refusal).toBe(refusal)
      expect(d.identity.checkpointInnerStage, refusal).toBe(innerStage)
      expect(BUG_INNER_STAGES).toContain(innerStage)
      expect(d.identity.checkpointNextStep, refusal)
        .toContain("do-not-reuse-checkpoint")
    }
  })

  test("checkpoint taken under a model is not reusable with no model named", () => {
    const d = routeArenaRequest({ intent: "coding",
      availability: MAPPED, current: boundCurrent() })
    expect(d.identity.checkpointReusable).toBe(false)
    expect(d.identity.checkpointRefusal).toBe("checkpoint-model-unbound")
  })
})

const fakePage = () => ({
  closed: false,
  isClosed() { return this.closed },
  async close() { this.closed = true }
})
const keys = messageKeys([{ role: "user", content: "hello" }])

describe("H78-5 force-retire preserves uncertain quarantine", () => {
  test("warm evidence tab stays quarantined, never warm-reusable", async () => {
    const pool = new ConversationPool()
    const page = fakePage()
    const entry = await pool.create(page,
      { key: "session-a", agent: "", model: "model-a", keys },
      { ownPage: true })
    entry.submitted = true
    pool.markUncertain(keys, { agent: "", entry, model: null })
    pool.warmPages.set(page, Date.now())
    expect(await pool.retire(entry, { force: true })).toBe(true)
    // Evidence preserved: tab open, guard kept, quarantine named.
    expect(page.closed).toBe(false)
    expect(pool.uncertain.size).toBe(1)
    expect(pool.pageHasUncertain(page)).toBe(true)
    expect(pool.quarantinedPages.has(page)).toBe(true)
    expect(pool.isWarm(page)).toBe(false)
    expect(pool.acquireWarm()).toBeNull()
    pool.releaseWarm(page)
    expect(pool.isWarm(page)).toBe(false)
    expect(pool.promoteWarm(page)).toBe(false)
    const diagnostic = pool.lastUncertainRetireDiagnostic
    expect(diagnostic.innerStage).toBe("reconcile-uncertain")
    expect(diagnostic.where).toBe("retire")
    expect(diagnostic.why).toContain("quarantined")
    expect(diagnostic.nextStep).toContain("do-not-resend")
    // Page reuse for a new conversation refuses precise.
    let error = null
    try {
      await pool.create(page,
        { key: "session-b", agent: "", model: "model-a", keys },
        { ownPage: true })
    } catch (caught) { error = caught }
    expect(error?.message).toStartWith("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-tab-live")
    expect(error?.nextStep).toContain("do-not-resend")
    // Reconciliation clearing the guard releases quarantine.
    expect(pool.clearUncertain(keys, "", "model-a")).toBe(1)
    expect(pool.pageHasUncertain(page)).toBe(false)
    expect(pool.quarantinedPages.has(page)).toBe(false)
  })

  test("force-retire of a clean entry still closes its tab", async () => {
    const pool = new ConversationPool()
    const page = fakePage()
    const entry = await pool.create(page,
      { key: "session-a", agent: "", model: "model-a", keys },
      { ownPage: true })
    expect(await pool.retire(entry, { force: true })).toBe(true)
    expect(page.closed).toBe(true)
    expect(pool.quarantinedPages.size).toBe(0)
    expect(pool.lastUncertainRetireDiagnostic).toBeNull()
  })
})

const GEMMA = "https://gemmaai.online/chat"
function runtimePage(url, { answers = 0 } = {}) {
  const page = {
    navigations: [], answers, closed: false,
    url: () => url,
    isClosed: () => page.closed,
    goto: async (target) => {
      page.navigations.push(target)
      url = target // a real page URL follows navigation (H79-12)
      return { status: () => 200, url: () => target }
    },
    close: async () => { page.closed = true },
    locator: () => ({
      filter: () => ({ count: async () => page.answers })
    }),
    context: () => page.ownerContext ?? null
  }
  return page
}
async function uncertainEntryOn(runtime, page) {
  const pool = runtime.pool("p1")
  const entry = await pool.create(page,
    { key: "session-a", agent: "", model: "model-a", keys },
    { ownPage: true })
  entry.submitted = true
  entry.busy = false
  pool.markUncertain(keys, { agent: "", entry, model: null })
  return entry
}

describe("H78-6 discovery never runs on uncertain-evidence tab", () => {
  test("uncertain catalogue tab is skipped for a dedicated tab, untouched", async () => {
    const runtime = new BrowserRuntime("gemma")
    const evidence = runtimePage(GEMMA) // no visible answer yet
    const dedicated = runtimePage("about:blank")
    const context = { pages: () => [evidence, dedicated],
      newPage: async () => dedicated, close: async () => {} }
    runtime.contexts.set("p1", context)
    runtime.cataloguePages.set("p1", evidence)
    await uncertainEntryOn(runtime, evidence)
    let discoveredOn = null
    runtime.discoverOnPage = async (page) => {
      discoveredOn = page
      return new Map()
    }
    try {
      await runtime.discoverCatalogue("p1")
      expect(discoveredOn).toBe(dedicated)
      expect(evidence.navigations).toEqual([])
      expect(runtime.pool("p1").pageHasUncertain(evidence)).toBe(true)
    } finally { await runtime.dispose() }
  })

  test("uncertain anchor with no dedicated tab refuses precise, untouched", async () => {
    const runtime = new BrowserRuntime("gemma")
    const evidence = runtimePage(GEMMA)
    const context = { pages: () => [evidence],
      newPage: async () => { throw new Error("no tab") },
      close: async () => {} }
    runtime.contexts.set("p1", context)
    runtime.connectedPages.set("p1", evidence)
    await uncertainEntryOn(runtime, evidence)
    let discovered = 0
    runtime.discoverOnPage = async () => { discovered++; return new Map() }
    try {
      let error = null
      try { await runtime.discoverCatalogue("p1") }
      catch (caught) { error = caught }
      expect(error?.message)
        .toStartWith("BROWSER_DISCOVERY_WOULD_DISTURB")
      expect(error?.innerStage).toBe("reconcile-uncertain")
      expect(error?.nextStep).toContain("do-not-resend")
      expect(error?.dispatchAttempted).toBe(false)
      expect(discovered).toBe(0)
      expect(evidence.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })

  test("clean catalogue tab still serves discovery", async () => {
    const runtime = new BrowserRuntime("gemma")
    const catalogue = runtimePage(GEMMA)
    runtime.cataloguePages.set("p1", catalogue)
    let discoveredOn = null
    runtime.discoverOnPage = async (page) => {
      discoveredOn = page
      return new Map()
    }
    try {
      await runtime.discoverCatalogue("p1")
      expect(discoveredOn).toBe(catalogue)
    } finally { await runtime.dispose() }
  })
})
