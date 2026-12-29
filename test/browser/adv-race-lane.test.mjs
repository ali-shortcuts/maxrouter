import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import vm from "node:vm"
import { ExistingBrowserRuntime, EXISTING_BROWSER_PROFILE_ID }
  from "../../src/browser/existing-browser.mjs"
import { AccountDispatchGate } from "../../src/browser/account-routing.mjs"
import { AccountRegistryStore, listAccounts }
  from "../../src/browser/accounts.mjs"
import { persistConnections } from "../../src/browser/connection-store.mjs"
import { readFileSync } from "node:fs"
const readHarnessConnections = (file) => {
  try { return JSON.parse(readFileSync(file, "utf8")).connections ?? {} }
  catch { return {} }
}
import { appendBugEvent, bugMonitorSummary }
  from "../../src/browser/bug-monitor.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"

// Independent race/long-run lane. Fixtures only: no live site, no
// sign-in, no dispatch to a real tab. Every test here failed against
// the v0.4 integration HEAD before the lane fixes.

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const flush = async (rounds = 20) => { for (let i = 0; i < rounds; i++) await tick() }
async function withDir(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-adv-race-"))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}
const profile = EXISTING_BROWSER_PROFILE_ID
const body = (prompt) => ({ model: "GPT-6 Luna",
  messages: [{ role: "user", content: prompt }] })

function ebRuntime(sender, options = {}) {
  const runtime = new ExistingBrowserRuntime("duckai", options, sender)
  runtime.bugMonitor = () => {}
  return runtime
}
const discoverReply = (command) => ({ requestId: command.requestId, ok: true,
  models: [{ label: "GPT-6 Luna", value: "gpt-6-luna" }], dispatched: false })

describe("existing-browser queue / close / dispose races", () => {
  test("close during an in-flight turn cannot let a new conversation mix into the tab thread", async () => {
    let releaseChat
    const sent = []
    const runtime = ebRuntime(async (command) => {
      if (command.type === "discover-models") return discoverReply(command)
      sent.push(command.prompt)
      await new Promise((resolve) => { releaseChat = resolve })
      return { requestId: command.requestId, ok: true, text: "A", dispatched: true }
    })
    const turnA = runtime.chatTurn(profile, body("first"), undefined,
      { conversationId: "conv-a" })
    await flush()
    expect(sent).toEqual(["first"])
    await runtime.closeConversation(profile, "conv-a")
    // B queues behind A's dispatched turn (lane 3: concurrent
    // same-site turns serialize instead of conflicting): it must
    // not dispatch or mix into the tab thread while A is in
    // flight, even though A was closed.
    const turnB = runtime.chatTurn(profile, body("second"), undefined,
      { conversationId: "conv-b" })
    await flush()
    expect(sent).toEqual(["first"])
    releaseChat()
    await turnA
    // The closed conversation is not resurrected by the late reply.
    expect(runtime.poolEntries.has("conv-a")).toBe(false)
    expect(runtime.establishedConversationId).not.toBe("conv-a")
    // After the in-flight turn settles, B starts deliberately in a
    // fresh thread.
    await flush()
    expect(sent).toEqual(["first", "second"])
    releaseChat()
    await turnB
    await runtime.dispose()
  })

  test("a queued turn for a conversation closed while queued never dispatches", async () => {
    let releaseChat
    const sent = []
    const runtime = ebRuntime(async (command) => {
      if (command.type === "discover-models") return discoverReply(command)
      sent.push(command.prompt)
      await new Promise((resolve) => { releaseChat = resolve })
      return { requestId: command.requestId, ok: true, text: "A", dispatched: true }
    })
    const first = runtime.chatTurn(profile, body("one"), undefined,
      { conversationId: "conv-a" })
    await flush()
    const queued = runtime.chatTurn(profile, body("two"), undefined,
      { conversationId: "conv-a" })
    const queuedOutcome = queued.catch((error) => error)
    await flush()
    await runtime.closeConversation(profile, "conv-a")
    releaseChat()
    await first
    const error = await queuedOutcome
    expect(String(error?.message)).toContain("BROWSER_CONVERSATION_CLOSED")
    expect(error?.dispatchAttempted).not.toBe(true)
    expect(sent).toEqual(["one"])
    await runtime.dispose()
  })

  test("dispose during discovery prevents the chat dispatch", async () => {
    let releaseDiscover
    const sent = []
    const runtime = ebRuntime(async (command) => {
      if (command.type === "discover-models") {
        await new Promise((resolve) => { releaseDiscover = resolve })
        return discoverReply(command)
      }
      sent.push(command.prompt)
      return { requestId: command.requestId, ok: true, text: "A", dispatched: true }
    })
    const turn = runtime.chatTurn(profile, body("hi"), undefined,
      { conversationId: "conv-a" })
    const outcome = turn.catch((error) => error)
    await flush()
    await runtime.dispose()
    releaseDiscover()
    const error = await outcome
    expect(String(error?.message)).toContain("BROWSER_RUNTIME_CLOSED")
    expect(sent).toEqual([])
    // A proven not-dispatched close must not quarantine the turn.
    expect(runtime.uncertainTurns.size).toBe(0)
  })

  test("abort while queued rejects promptly and the turn never dispatches", async () => {
    let releaseChat
    const sent = []
    const runtime = ebRuntime(async (command) => {
      if (command.type === "discover-models") return discoverReply(command)
      sent.push(command.prompt)
      await new Promise((resolve) => { releaseChat = resolve })
      return { requestId: command.requestId, ok: true, text: "A", dispatched: true }
    })
    const first = runtime.chatTurn(profile, body("one"), undefined,
      { conversationId: "conv-a" })
    await flush()
    const controller = new AbortController()
    const queued = runtime.chatTurn(profile, body("two"), controller.signal,
      { conversationId: "conv-a" })
    let settled = false
    const outcome = queued.then(() => { settled = true },
      (error) => { settled = true; return error })
    controller.abort()
    await flush(5)
    // Prompt rejection: it must not wait behind the in-flight turn.
    expect(settled).toBe(true)
    releaseChat()
    await first
    await outcome
    expect(sent).toEqual(["one"])
    await runtime.dispose()
  })

  test("the one-tab queue is bounded: excess work fails closed, nothing dispatched for it", async () => {
    let releaseChat
    const sent = []
    const runtime = ebRuntime(async (command) => {
      if (command.type === "discover-models") return discoverReply(command)
      sent.push(command.prompt)
      await new Promise((resolve) => { releaseChat = resolve })
      return { requestId: command.requestId, ok: true, text: "A", dispatched: true }
    })
    const turns = []
    for (let i = 0; i < 64; i++)
      turns.push(runtime.chatTurn(profile, body(`turn-${i}`), undefined,
        { conversationId: "conv-a" }).then(() => "ok",
        (error) => String(error?.message || "").split(":")[0]))
    await flush()
    releaseChat()
    // Drain: each settled turn releases the next queued one.
    for (let i = 0; i < 64; i++) { await flush(2); releaseChat?.() }
    const outcomes = await Promise.all(turns)
    expect(outcomes).toContain("BROWSER_SESSION_CAPACITY")
    expect(sent.length).toBeLessThan(64)
    expect(outcomes.filter((o) => o === "ok").length).toBe(sent.length)
    await runtime.dispose()
  })

  test("human-gate polling does not leak abort listeners", async () => {
    let stateCalls = 0
    const runtime = ebRuntime(async (command) => {
      if (command.type === "open-site")
        return { requestId: command.requestId, ok: true, siteId: "duckai",
          state: "challenge", created: false, session: "browser-managed",
          guidance: "manual-verification" }
      if (command.type === "site-state") {
        stateCalls++
        return { requestId: command.requestId, ok: true, siteId: "duckai",
          state: stateCalls < 4 ? "challenge" : "ready", created: false,
          session: "browser-managed",
          guidance: stateCalls < 4 ? "manual-verification" : "none" }
      }
      if (command.type === "discover-models") return discoverReply(command)
      throw new Error(`unexpected ${command.type}`)
    }, { captchaWaitMs: 1_000 })
    // authorize() has no signal; drive the gate through models()
    // discovery instead: catalogue miss -> discover -> gate error ->
    // wait. Simpler: count listeners on a signal passed to models
    // while discovery reports the gate first.
    let discoverCalls = 0
    runtime.sender = async (command) => {
      if (command.type === "discover-models") {
        discoverCalls++
        if (discoverCalls === 1)
          return { requestId: command.requestId, ok: false,
            error: "BROWSER_CAPTCHA_REQUIRED", dispatched: false }
        return discoverReply(command)
      }
      if (command.type === "site-state") {
        stateCalls++
        return { requestId: command.requestId, ok: true, siteId: "duckai",
          state: stateCalls < 4 ? "challenge" : "ready", created: false,
          session: "browser-managed",
          guidance: stateCalls < 4 ? "manual-verification" : "none" }
      }
      throw new Error(`unexpected ${command.type}`)
    }
    const listeners = new Set()
    const signal = {
      aborted: false,
      throwIfAborted() {},
      addEventListener: (_type, fn) => listeners.add(fn),
      removeEventListener: (_type, fn) => listeners.delete(fn)
    }
    await runtime.models(profile, signal)
    expect(stateCalls).toBeGreaterThanOrEqual(4)
    expect(listeners.size).toBe(0)
    await runtime.dispose()
  })
})

describe("account dispatch gate long-run", () => {
  test("200 sequential distinct subagent scopes do not brick the account", async () => {
    const gate = new AccountDispatchGate({ minGapMs: 0 })
    for (let i = 0; i < 300; i++)
      await gate.run({ accountSlot: "work", agentScope: `agent-${i}` },
        async () => i)
    // No scope is active, so none may count against the bound.
    const snapshot = gate.snapshot()
    expect(Object.keys(snapshot.work.agents)).toEqual([])
    await gate.run({ accountSlot: "work", agentScope: "agent-final" },
      async () => "ok")
  })

  test("concurrent accounts proceed in parallel, one account stays FIFO (50 cycles)", async () => {
    const gate = new AccountDispatchGate({ minGapMs: 0 })
    for (let cycle = 0; cycle < 50; cycle++) {
      const order = []
      await Promise.all([
        gate.run({ accountSlot: "a", agentScope: "s1" },
          async () => { await tick(); order.push("a1") }),
        gate.run({ accountSlot: "a", agentScope: "s2" },
          async () => { order.push("a2") }),
        gate.run({ accountSlot: "b", agentScope: "s1" },
          async () => { order.push("b1") })
      ])
      expect(order.indexOf("a1")).toBeLessThan(order.indexOf("a2"))
      expect(order).toContain("b1")
    }
  })
})

describe("registry stores under concurrency", () => {
  test("concurrent account mutations in one process all commit, none lost", async () => {
    await withDir(async (root) => {
      const file = join(root, "accounts.json")
      const store = new AccountRegistryStore({ file })
      const sites = ["arena", "duckai", "gemma", "deepseek"]
      const outcomes = await Promise.allSettled(
        sites.map((site) => store.add(site)))
      expect(outcomes.every((o) => o.status === "fulfilled")).toBe(true)
      const registry = await store.load()
      for (const site of sites)
        expect(listAccounts(registry, site)).toHaveLength(1)
    })
  })

  test("concurrent connection saves in one process all commit", async () => {
    await withDir(async (root) => {
      const file = join(root, "connections.json")
      const profileId = "profile-12345678"
      const outcomes = await Promise.allSettled([
        persistConnections(file, async () => {
          await tick()
          return { ...(readHarnessConnections(file) ?? {}), gemma: profileId }
        }),
        persistConnections(file, async () => {
          await tick()
          return { ...(readHarnessConnections(file) ?? {}), duckai: profileId }
        })
      ])
      expect(outcomes.every((o) => o.status === "fulfilled")).toBe(true)
      const saved = readHarnessConnections(file)
      expect(saved.gemma).toBe(profileId)
      expect(saved.duckai).toBe(profileId)
    })
  })

  test("a mutator re-entering the same store fails precisely instead of deadlocking", async () => {
    await withDir(async (root) => {
      const file = join(root, "accounts.json")
      const store = new AccountRegistryStore({ file })
      const attempt = store.mutate(async (registry) => {
        await store.add("arena")
        return registry
      })
      const outcome = await Promise.race([
        attempt.then(() => "committed", (error) => String(error?.code || error?.message)),
        new Promise((resolve) => setTimeout(() => resolve("deadlocked"), 2_000))
      ])
      expect(outcome).not.toBe("deadlocked")
      expect(outcome).toContain("BUSY")
    })
  })
})

describe("bug monitor under concurrent appends", () => {
  // Explicit 30s: 200 fsync-backed appends over 5 cycles
  // legitimately exceed Bun's 5s default under load.
  test("200 concurrent appends: unique monotonic seq, summary never torn (repeated cycles)", async () => {
    await withDir(async (root) => {
      for (let cycle = 0; cycle < 5; cycle++) {
        const appends = []
        for (let i = 0; i < 40; i++)
          appends.push(appendBugEvent({ site: "duckai", operation: "chat",
            stage: `cycle-${cycle}-turn-${i}`, outcome: "succeeded" }, { root }))
        // Summary racing the burst must be a consistent snapshot:
        // never a torn plain-append read counted as dropped lines.
        const racing = bugMonitorSummary({ root })
        const results = await Promise.all(appends)
        const summary = await racing
        expect(summary.integrity.droppedLines).toBe(0)
        const seqs = results.map((r) => r.event.detail.globalSeq)
        expect(new Set(seqs).size).toBe(40)
        expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
      }
      const final = await bugMonitorSummary({ root })
      expect(final.totals.events).toBe(200)
      expect(final.seqRange).toEqual({ first: 1, last: 200 })
      expect(final.integrity.droppedLines).toBe(0)
    })
  }, 30000)
})

describe("checkpoint store under concurrency", () => {
  test("12 concurrent creates across two store instances; one sequence winner per checkpoint", async () => {
    await withDir(async (root) => {
      const a = new CheckpointStore({ root })
      const b = new CheckpointStore({ root })
      const input = (i) => ({ siteId: "duckai",
        profileId: "11111111-2222-4333-8444-555555555555",
        conversationKey: `key-${i}`, agent: "coding-agent",
        modelId: "ui-abc123", phase: "ready",
        messageKeys: messageKeys([{ role: "user", content: `task ${i}` }]),
        planItems: [], workspace: { headHash: "a".repeat(40),
          branch: "feature/x", dirtyCount: 0, guidance: null } })
      const created = await Promise.all(Array.from({ length: 12 },
        (_, i) => (i % 2 ? a : b).create(input(i))))
      expect(new Set(created.map((c) => c.checkpointId)).size).toBe(12)
      const listed = await a.list("duckai")
      expect(listed.filter((e) => !e.corrupt)).toHaveLength(12)
      // Concurrent transitions on one checkpoint: exactly the
      // sequence-checked writers that serialize cleanly win; no
      // torn or lost write, final sequence is monotonic.
      const target = created[0]
      const outcomes = await Promise.allSettled([
        a.transition("duckai", target.checkpointId, "dispatch-pending"),
        b.transition("duckai", target.checkpointId, "dispatch-pending")
      ])
      expect(outcomes.some((o) => o.status === "fulfilled")).toBe(true)
      const loaded = await a.load("duckai", target.checkpointId)
      expect(loaded.phase).toBe("dispatch-pending")
      expect(loaded.sequence).toBeGreaterThan(target.sequence)
    })
  })
})

describe("extension background queue", () => {
  async function loadBackground({ sendMessage, queryTabs, createTab }) {
    const source = await readFile(
      new URL("../../extension/background.js", import.meta.url), "utf8")
    const replies = []
    let handler = null
    const timers = []
    const port = {
      onDisconnect: { addListener() {} },
      onMessage: { addListener(fn) { handler = fn } },
      postMessage(value) { replies.push(value) }
    }
    const tab = { id: 7, windowId: 1, url: "https://duck.ai/",
      title: "Duck.ai", status: "complete", active: true }
    const chrome = {
      runtime: {
        connectNative: () => port,
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        getManifest: () => ({ version: "0.8" })
      },
      tabs: {
        query: queryTabs ?? (async () => [tab]),
        get: async () => tab,
        create: createTab ?? (async () => tab),
        update: async () => tab,
        // Sprint 86 (007241e4) probes the content-script version
        // before the op send; answer that probe here so the
        // injected sendMessage counts op dispatches only.
        sendMessage: async (id, message) =>
          message?.type === "maxrouter-state"
            ? { state: "ready", extensionVersion: "0.8" }
            : sendMessage(id, message)
      },
      windows: {
        getLastFocused: async () => ({ id: 1 }),
        update: async () => ({})
      }
    }
    const context = vm.createContext({
      chrome, console,
      setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }
        timers.push(t); return t },
      clearTimeout: (t) => { if (t) t.cleared = true }
    })
    vm.runInContext(source, context)
    return { replies, timers,
      send: (message) => handler(message),
      fireTimers: (ms) => { for (const t of timers.splice(0))
        if (!t.cleared && t.ms <= ms + 500 && t.ms > 4_000) t.fn()
        else if (!t.cleared) timers.push(t) } }
  }
  const chat = (requestId) => ({ type: "chat-turn", requestId,
    siteId: "duckai", model: { label: "GPT-6 Luna", value: "gpt-6-luna" },
    prompt: "hi", timeoutMs: 2_000 })

  test("repeated requestId after an op-timeout reply never redispatches while the tab op still runs", async () => {
    let sends = 0
    let releaseOp
    const bg = await loadBackground({
      sendMessage: () => { sends++
        return new Promise((resolve) => { releaseOp = resolve }) }
    })
    bg.send(chat("req-1"))
    await flush()
    expect(sends).toBe(1)
    // Reply deadline passes (remaining + 4s grace): uncertain reply,
    // but the content op is still running in the tab.
    bg.fireTimers(5_500)
    await flush()
    expect(bg.replies).toHaveLength(1)
    expect(bg.replies[0]).toMatchObject({ requestId: "req-1", ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true })
    // Same requestId again: must join the original run, not queue a
    // second dispatch behind settlement.
    bg.send(chat("req-1"))
    await flush()
    expect(sends).toBe(1)
    // Tab op finally settles.
    releaseOp({ ok: true, text: "late", dispatched: true })
    await flush()
    // The duplicate joined the original uncertain reply; settlement
    // must not unleash a second dispatch of the same requestId.
    expect(sends).toBe(1)
    expect(bg.replies).toHaveLength(2)
    expect(bg.replies[1]).toMatchObject({ requestId: "req-1", ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true })
    // H69-2 (9060cd7d): the settled uncertain verdict is retained
    // as a tombstone, so even after settlement the same
    // requestId + command receives that verdict instead of
    // dispatching a fresh second turn. A deliberate new turn
    // uses a new requestId.
    bg.send(chat("req-1"))
    await flush()
    expect(sends).toBe(1)
    expect(bg.replies).toHaveLength(3)
    expect(bg.replies[2]).toMatchObject({ requestId: "req-1", ok: false,
      error: "BROWSER_TURN_UNCERTAIN", dispatched: true })
  })

  test("a pre-dispatch tab failure reports dispatched:false, never unknown", async () => {
    // Tab creation itself fails: the op message is never sent, so
    // not-dispatched is proven. (The old fixture only made
    // tabs.query throw, which runOp never calls on this path --
    // the send still happened and its generic rejection was
    // laundered into dispatched:false, cycle 25 H25-1.)
    let sends = 0
    const bg = await loadBackground({
      sendMessage: async () => { sends++
        throw new Error("must not be called") },
      createTab: async () => { throw new Error("tabs unavailable") }
    })
    bg.send(chat("req-2"))
    await flush()
    expect(sends).toBe(0)
    expect(bg.replies).toHaveLength(1)
    expect(bg.replies[0]).toMatchObject({ requestId: "req-2", ok: false,
      dispatched: false, errorStage: "tab-open" })
  })
})
