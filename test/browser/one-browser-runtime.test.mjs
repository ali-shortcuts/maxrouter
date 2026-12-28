// One-browser runtime wiring (lane B2): planner-gated context
// acquisition. One open profile per site, a bounded number of open
// site windows with LRU idle eviction / precise refusal, account
// switch blocked by live work, and idle cleanup closing the idle
// site context. Fixture contexts only: no browser launch, no login,
// no website. Five unmapped sites stay fail-closed.
import { test, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { safeFailure } from "../../src/browser/provider.mjs"
import {
  DEFAULT_MAX_OPEN_SITE_WINDOWS, SITE_WINDOW_IDLE_MS
} from "../../src/browser/one-browser.mjs"

let root
let previousBrowserDir
let sequence = 0
const runtimes = []
const profile = () =>
  `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`

function fakeContext() {
  const listeners = new Map()
  const context = {
    closed: false,
    pages: () => [],
    newPage: async () => { throw new Error("no page in fixture") },
    setDefaultTimeout: () => {},
    on: (event, fn) => listeners.set(event, [...(listeners.get(event) || []), fn]),
    once: (event, fn) => context.on(event, fn),
    off: (event, fn) => listeners.set(event,
      (listeners.get(event) || []).filter((candidate) => candidate !== fn)),
    close: async () => {
      if (context.closed) return
      context.closed = true
      for (const fn of listeners.get("close") || []) fn()
    }
  }
  return context
}

function makeRuntime(site, launched = []) {
  const runtime = new BrowserRuntime(site)
  runtime.contextLauncher = async (path) => {
    const context = fakeContext()
    launched.push({ site, path, context })
    return context
  }
  runtimes.push(runtime)
  return runtime
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maxrouter-one-browser-"))
  previousBrowserDir = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
})
afterAll(() => {
  if (previousBrowserDir === undefined) delete process.env.MAXROUTER_BROWSER_DIR
  else process.env.MAXROUTER_BROWSER_DIR = previousBrowserDir
})
afterEach(async () => {
  while (runtimes.length) await runtimes.pop().dispose().catch(() => {})
})

test("one open profile per site: idle switch closes the old window, profiles stay isolated on disk", async () => {
  const launched = []
  const runtime = makeRuntime("duckai", launched)
  const first = profile()
  const second = profile()
  const firstContext = await runtime.context(first, { create: true })
  const secondContext = await runtime.context(second, { create: true })
  // The switch closed the first account window; only the active
  // profile is open, each in its own isolated profile directory.
  expect(firstContext.closed).toBe(true)
  expect(secondContext.closed).toBe(false)
  expect([...runtime.contexts.keys()]).toEqual([second])
  expect(launched.map((entry) => entry.path)).toEqual([
    join(root, "duckai", first), join(root, "duckai", second)])
  // Closing a window never deletes the profile/sign-in.
  expect(existsSync(join(root, "duckai", first))).toBe(true)
  // A planner-initiated close is not a user tab close: switching
  // back reopens the first profile instead of bricking it with
  // BROWSER_SESSION_TAB_CLOSED (reuseConnectedTab sites included).
  const reopened = await runtime.context(first)
  expect(reopened.closed).toBe(false)
  expect(secondContext.closed).toBe(true)
  expect([...runtime.contexts.keys()]).toEqual([first])
})

test("account switch is blocked precisely by live work and closes/launches nothing", async () => {
  const launched = []
  const runtime = makeRuntime("gemma", launched)
  const active = profile()
  const target = profile()
  const context = await runtime.context(active, { create: true })
  const pool = runtime.pool(active)
  const blockers = [
    ["busy", () => runtime.queueDepths.set(active, 1),
      () => runtime.queueDepths.delete(active)],
    ["uncertain", () => pool.uncertain.set("fixture", {}),
      () => pool.uncertain.clear()],
    ["awaitingTool", () => pool.entries.set("fixture-entry", {
        id: "fixture-entry", busy: false, reservation: false,
        awaitingToolCallId: "tool-1", claimWaiters: [], page: null,
        answers: 1, lastUsed: Date.now()
      }), () => pool.entries.clear()],
    ["challenge", () => runtime.noteChallenge(active, true, { isClosed: () => false }),
      () => runtime.challengeGates.delete(active)],
    ["busy", () => runtime.shared.pendingSignInProfiles.add(active),
      () => runtime.shared.pendingSignInProfiles.delete(active)]
  ]
  for (const [name, set, clear] of blockers) {
    set()
    const error = await runtime.context(target, { create: true })
      .catch((caught) => caught)
    expect(error.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
    expect(error.message).toContain(name)
    expect(context.closed).toBe(false)
    expect([...runtime.contexts.keys()]).toEqual([active])
    clear()
  }
  // No target launch was attempted while blocked.
  expect(launched).toHaveLength(1)
  // Once live work clears, the same switch proceeds.
  const switched = await runtime.context(target, { create: true })
  expect(context.closed).toBe(true)
  expect(switched.closed).toBe(false)
})

test("window cap evicts the least-recently-used idle site window only", async () => {
  expect(DEFAULT_MAX_OPEN_SITE_WINDOWS).toBe(3)
  const duck = makeRuntime("duckai")
  const gemma = makeRuntime("gemma")
  const g4f = makeRuntime("g4f")
  const t3 = makeRuntime("t3-chat")
  const duckProfile = profile()
  const gemmaProfile = profile()
  const duckContext = await duck.context(duckProfile, { create: true })
  const gemmaContext = await gemma.context(gemmaProfile, { create: true })
  const g4fContext = await g4f.context(profile(), { create: true })
  // Reusing Duck makes Gemma the least recently used idle window.
  await duck.context(duckProfile)
  const t3Context = await t3.context(profile(), { create: true })
  expect(gemmaContext.closed).toBe(true)
  expect(gemma.contexts.size).toBe(0)
  expect(duckContext.closed).toBe(false)
  expect(g4fContext.closed).toBe(false)
  expect(t3Context.closed).toBe(false)
  // Eviction closes the window; the isolated profile stays on disk
  // and reopens on next use (evicting the then-LRU idle window).
  expect(existsSync(join(root, "gemma", gemmaProfile))).toBe(true)
  const reopened = await gemma.context(gemmaProfile)
  expect(reopened.closed).toBe(false)
})

test("window cap refuses precisely when every open window is live; a busy LRU is skipped", async () => {
  const duck = makeRuntime("duckai")
  const gemma = makeRuntime("gemma")
  const g4f = makeRuntime("g4f")
  const t3 = makeRuntime("t3-chat")
  const profiles = [profile(), profile(), profile()]
  const contexts = [
    await duck.context(profiles[0], { create: true }),
    await gemma.context(profiles[1], { create: true }),
    await g4f.context(profiles[2], { create: true })
  ]
  const runtimesBySite = [duck, gemma, g4f]
  runtimesBySite.forEach((runtime, index) =>
    runtime.queueDepths.set(profiles[index], 1))
  const error = await t3.context(profile(), { create: true })
    .catch((caught) => caught)
  expect(error.message).toContain("ONE_BROWSER_WINDOW_BUDGET")
  expect(contexts.every((context) => !context.closed)).toBe(true)
  expect(t3.contexts.size).toBe(0)
  // Free only the middle window: the busy LRU (Duck) is skipped and
  // the idle Gemma window is evicted instead.
  gemma.queueDepths.delete(profiles[1])
  const opened = await t3.context(profile(), { create: true })
  expect(opened.closed).toBe(false)
  expect(contexts[0].closed).toBe(false)
  expect(contexts[1].closed).toBe(true)
  expect(contexts[2].closed).toBe(false)
  duck.queueDepths.delete(profiles[0])
  g4f.queueDepths.delete(profiles[2])
})

test("a starting context counts as live: concurrent switch to another profile is refused", async () => {
  const runtime = makeRuntime("duckai")
  let releaseLaunch
  runtime.contextLauncher = () => new Promise((resolve) => {
    releaseLaunch = () => resolve(fakeContext())
  })
  const first = profile()
  const opening = runtime.context(first, { create: true })
  // Let acquisition reach the launcher. A fixed sleep is racy under
  // load: if it expires before the launcher runs, the second call
  // registers first and the opening call is the one refused with
  // ONE_BROWSER_SWITCH_BLOCKED. Wait for the launcher itself.
  const deadline = Date.now() + 10_000
  while (!releaseLaunch && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5))
  expect(typeof releaseLaunch).toBe("function")
  const error = await runtime.context(profile(), { create: true })
    .catch((caught) => caught)
  expect(error.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
  releaseLaunch()
  const context = await opening
  expect(context.closed).toBe(false)
  expect([...runtime.contexts.keys()]).toEqual([first])
})

test("idle cleanup closes the idle site context only after the window idle bound, never live work", async () => {
  const runtime = makeRuntime("duckai")
  const active = profile()
  // Base before acquisition: the window touch happens during
  // context(), so a base taken after the await makes the
  // idle-bound-minus-1ms probe racy under load.
  const base = Date.now()
  const context = await runtime.context(active, { create: true })
  expect(await runtime.reapIdleSiteWindow(base + SITE_WINDOW_IDLE_MS - 1))
    .toBe(false)
  expect(context.closed).toBe(false)
  // Live work is never idle-closed, however old the window looks.
  runtime.queueDepths.set(active, 1)
  expect(await runtime.reapIdleSiteWindow(base + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(false)
  expect(context.closed).toBe(false)
  runtime.queueDepths.delete(active)
  // A recently used completed conversation keeps the window open
  // until its own idle bound passes too.
  runtime.pool(active).entries.set("fixture-entry", {
    id: "fixture-entry", busy: false, reservation: false,
    awaitingToolCallId: null, claimWaiters: [], page: null,
    answers: 1, lastUsed: base + SITE_WINDOW_IDLE_MS
  })
  expect(await runtime.reapIdleSiteWindow(base + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(false)
  expect(context.closed).toBe(false)
  expect(await runtime.reapIdleSiteWindow(
    base + SITE_WINDOW_IDLE_MS + 31 * 60_000)).toBe(true)
  expect(context.closed).toBe(true)
  expect(runtime.contexts.size).toBe(0)
  expect(existsSync(join(root, "duckai", active))).toBe(true)
  // Idle close does not brick the profile: next use reopens it.
  const reopened = await runtime.context(active)
  expect(reopened.closed).toBe(false)
})

test("window snapshot is sanitised and refusal codes surface precisely to hosts", async () => {
  const runtime = makeRuntime("gemma")
  const active = profile()
  await runtime.context(active, { create: true })
  // The snapshot is global across sites (sharedBySite): assert on
  // this test's Gemma window, never on global emptiness — another
  // file's undisposed window must not fail this test (full-suite
  // flake on main, 2026-12-23).
  const snapshot = runtime.oneBrowserWindows()
    .filter((window) => window.site === "gemma")
  expect(snapshot).toHaveLength(1)
  expect(snapshot[0].blockers).toEqual([])
  expect(JSON.stringify(snapshot)).not.toContain(active)
  expect(JSON.stringify(snapshot)).not.toContain(root)
  for (const code of ["ONE_BROWSER_SWITCH_BLOCKED",
    "ONE_BROWSER_WINDOW_BUDGET", "ONE_BROWSER_WINDOW_CLOSE_FAILED"])
    expect(safeFailure(new Error(`${code}: private detail`))).toBe(code)
})

test("four unmapped sites remain fail-closed; Duck.ai/Gemma mapped, Arena candidate only", () => {
  for (const site of ["g4f", "askai", "t3-chat", "infinall"])
    expect(makeRuntime(site).mappingRequired()).toBe(true)
  for (const site of ["duckai", "gemma"])
    expect(makeRuntime(site).mappingRequired()).toBe(false)
  const arena = makeRuntime("arena")
  expect(arena.mappingRequired()).toBe(false)
  expect(arena.arenaCandidate).toBe(true)
  expect(arena.arenaCandidateStatus.liveChatVerified).toBe(false)
})

// L1 durable-activity merge: a checkpoint surviving a restart is
// live work for its profile even with no in-memory tracker.
test("durable paused/awaiting checkpoints block account switch and idle close; ready/expired do not", async () => {
  const runtime = makeRuntime("duckai")
  const active = profile()
  const target = profile()
  const base = Date.now()
  const context = await runtime.context(active, { create: true })
  const store = new CheckpointStore({ root })
  runtime.checkpointStore = store
  const paused = await store.create({
    siteId: "duckai", profileId: active, modelId: "ui-abc123",
    phase: "paused-terms", conversationKey: "k1", agent: "a1" })
  const blocked = await runtime.context(target, { create: true })
    .catch((caught) => caught)
  expect(blocked.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
  expect(blocked.message).toContain("paused")
  expect(context.closed).toBe(false)
  expect(runtime.oneBrowserWindows()[0].blockers).toContain("paused")
  // Idle cleanup never closes under a durable pause either.
  expect(await runtime.reapIdleSiteWindow(
    base + SITE_WINDOW_IDLE_MS + 60_000)).toBe(false)
  expect(context.closed).toBe(false)
  await store.remove("duckai", paused.checkpointId)
  // Awaiting-tool-result is durable live work too.
  const awaiting = await store.create({
    siteId: "duckai", profileId: active, modelId: "ui-abc123",
    phase: "awaiting-tool-result", conversationKey: "k2", agent: "a1",
    pendingToolCall: { id: "call-1", name: "edit_file",
      argumentsText: "{}" } })
  const blocked2 = await runtime.context(target, { create: true })
    .catch((caught) => caught)
  expect(blocked2.message).toContain("awaitingTool")
  await store.remove("duckai", awaiting.checkpointId)
  // Clean ready and expired awaiting checkpoints never block.
  await store.create({
    siteId: "duckai", profileId: active, modelId: "ui-abc123",
    phase: "ready", conversationKey: "k3", agent: "a1" })
  await store.create({
    siteId: "duckai", profileId: active, modelId: "ui-abc123",
    phase: "awaiting-tool-result", conversationKey: "k4", agent: "a1",
    now: Date.now() - 120_000, ttlMs: 60_000,
    pendingToolCall: { id: "call-2", name: "edit_file",
      argumentsText: "{}" } })
  const switched = await runtime.context(target, { create: true })
  expect(context.closed).toBe(true)
  expect(switched.closed).toBe(false)
})

test("corrupt checkpoint counts as site-wide busy instead of being ignored", async () => {
  const runtime = makeRuntime("infinall")
  const active = profile()
  const context = await runtime.context(active, { create: true })
  const directory = join(root, "checkpoints", "infinall")
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(join(directory,
    "00000000-0000-4000-8000-0000000000ff.json"), "{not json",
    { mode: 0o600 })
  const blocked = await runtime.context(profile(), { create: true })
    .catch((caught) => caught)
  expect(blocked.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
  expect(blocked.message).toContain("busy")
  expect(context.closed).toBe(false)
})
