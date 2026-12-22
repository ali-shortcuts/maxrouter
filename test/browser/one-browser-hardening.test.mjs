// One-browser hardening (lane 3): adversarial wiring checks for the
// planner-gated context acquisition. Fixture contexts only: no
// browser launch, no login, no website. Each test names the race or
// bypass it pins: invalid/nonexistent profiles must not destroy an
// open window, a closing window must never be handed out again,
// live-work leases must block switches, tab/window resource bounds
// must fail closed, and crash/close cleanup must not leave stale
// state that blocks or bricks the next acquisition.
import { test, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { planAccountSwitch, SITE_WINDOW_IDLE_MS } from "../../src/browser/one-browser.mjs"
import { safeFailure } from "../../src/browser/provider.mjs"

let root
let previousBrowserDir
let previousConfigDir
const runtimes = []
const tick = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms))
// Poll for the exact race state instead of assuming one 25 ms tick
// reaches it: under CI load the planner's durable-activity refresh
// can take longer, and releasing a not-yet-started hanging close
// left the switch (and the global gate queue) hung forever.
async function waitFor(predicate, label) {
  // The deadline only bounds how long a never-reached state takes to
  // fail; it is not a timing assertion, so it must outlast scheduler
  // starvation on a loaded box rather than false-fail a slow reach.
  const deadline = Date.now() + 15_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await tick(5)
  }
}

function fakePage(closed = false) {
  return { isClosed: () => closed, url: () => "about:blank",
    close: async () => { closed = true } }
}
function fakeContext({ pages = [], hangClose = false } = {}) {
  const listeners = new Map()
  let releaseClose
  const context = {
    closed: false,
    newPageCalls: 0,
    pages: () => pages.filter((page) => !page.isClosed()),
    newPage: async () => {
      context.newPageCalls++
      const page = fakePage()
      pages.push(page)
      return page
    },
    setDefaultTimeout: () => {},
    on: (event, fn) => listeners.set(event, [...(listeners.get(event) || []), fn]),
    once: (event, fn) => context.on(event, fn),
    off: (event, fn) => listeners.set(event,
      (listeners.get(event) || []).filter((candidate) => candidate !== fn)),
    emitClose: () => { for (const fn of listeners.get("close") || []) fn() },
    releaseClose: () => releaseClose?.(),
    close: async () => {
      if (context.closed) return
      if (hangClose) await new Promise((resolve) => { releaseClose = resolve })
      context.closed = true
      context.emitClose()
    }
  }
  return context
}
function makeRuntime(site, launched = [], contextOptions = {}) {
  const runtime = new BrowserRuntime(site)
  runtime.contextLauncher = async (path) => {
    const context = fakeContext(contextOptions)
    launched.push({ site, path, context })
    return context
  }
  runtimes.push(runtime)
  return runtime
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maxrouter-one-browser-hardening-"))
  previousBrowserDir = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  // The harness lease test is isolated-profile behaviour;
  // existing-browser is the default, so gemma opts in explicitly.
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  await writeFile(join(root, "browser.json"), JSON.stringify({
    sites: { gemma: { existingBrowser: false } } }))
  process.env.MAXROUTER_CONFIG_DIR = root
})
afterAll(() => {
  if (previousBrowserDir === undefined) delete process.env.MAXROUTER_BROWSER_DIR
  else process.env.MAXROUTER_BROWSER_DIR = previousBrowserDir
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
})
afterEach(async () => {
  while (runtimes.length) {
    const runtime = runtimes.pop()
    await Promise.race([runtime.dispose().catch(() => {}), tick(1500)])
    // Force-clear shared maps so one failing test cannot cascade
    // stale windows/queues into the next test in this file.
    const shared = runtime.shared
    for (const map of [shared.contexts, shared.starting, shared.queues,
      shared.queueDepths, shared.cataloguePages, shared.catalogues,
      shared.pools, shared.connectedPages, shared.probeLanes,
      shared.challengeGates, shared.reconcileChains, shared.stallTrackers])
      map.clear()
    shared.closedContexts.clear()
    shared.pendingSignInProfiles.clear()
    shared.gateClosing.clear()
    shared.workLeases?.clear()
  }
})

test("invalid profile acquisition closes and evicts nothing", async () => {
  const launched = []
  const runtime = makeRuntime("duckai", launched)
  const active = newProfileId()
  const context = await runtime.context(active, { create: true })
  const error = await runtime.context("not-a-profile", { create: true })
    .catch((caught) => caught)
  expect(error.message).toContain("BROWSER_PROFILE_UNAVAILABLE")
  expect(context.closed).toBe(false)
  expect([...runtime.contexts.keys()]).toEqual([active])
  expect(launched).toHaveLength(1)
  expect(runtime.shared.pendingSignInProfiles.size).toBe(0)
})

test("nonexistent profile (create:false) closes and evicts nothing at the window cap", async () => {
  const duck = makeRuntime("duckai")
  const gemma = makeRuntime("gemma")
  const g4f = makeRuntime("g4f")
  const t3 = makeRuntime("t3-chat")
  const contexts = [
    await duck.context(newProfileId(), { create: true }),
    await gemma.context(newProfileId(), { create: true }),
    await g4f.context(newProfileId(), { create: true })
  ]
  const error = await t3.context(newProfileId()).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_PROFILE_UNAVAILABLE")
  expect(contexts.every((context) => !context.closed)).toBe(true)
  expect(t3.contexts.size).toBe(0)
})

test("a closing window is never handed out again during an account switch", async () => {
  const launched = []
  const runtime = makeRuntime("duckai", launched)
  const first = newProfileId()
  const second = newProfileId()
  const firstContext = await runtime.context(first, { create: true })
  // Make the switch's close of the first window hang, and the
  // second window's launch hang too, so the race window is wide.
  let releaseClose, releaseLaunch
  const originalClose = firstContext.close
  firstContext.close = async () => {
    await new Promise((resolve) => { releaseClose = resolve })
    return originalClose()
  }
  runtime.contextLauncher = () => new Promise((resolve) => {
    releaseLaunch = () => resolve(fakeContext())
  })
  const switching = runtime.context(second, { create: true })
  switching.catch(() => {})
  try {
    await waitFor(() => releaseClose, "switch close to start")
    let handedOut = null
    const reacquiring = runtime.context(first)
      .then((context) => { handedOut = context }, (error) => { handedOut = error })
    reacquiring.catch(() => {})
    await tick()
    // The dying context must not be returned to new work.
    expect(handedOut).toBeNull()
    releaseClose()
    await waitFor(() => handedOut !== null && releaseLaunch,
      "reacquire refusal and hanging launch")
    // While the target account is still starting, reacquiring the old
    // account refuses precisely instead of using the closed window.
    expect(handedOut).toBeInstanceOf(Error)
    expect(handedOut.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
    releaseLaunch()
    const secondContext = await switching
    expect(secondContext.closed).toBe(false)
    expect([...runtime.contexts.keys()]).toEqual([second])
  } finally {
    releaseClose?.()
    releaseLaunch?.()
    await switching.catch(() => {})
  }
})

test("serial work starting during an idle close waits and reopens instead of using the dying window", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const context = await runtime.context(active, { create: true })
  let releaseClose
  const originalClose = context.close
  context.close = async () => {
    await new Promise((resolve) => { releaseClose = resolve })
    return originalClose()
  }
  const reaping = runtime.reapIdleSiteWindow(Date.now() + SITE_WINDOW_IDLE_MS + 60_000)
  reaping.catch(() => {})
  // Let the planner close actually start (gate marker set, close
  // hanging) before new work arrives.
  await waitFor(() => releaseClose, "idle close to start")
  let ran = false
  const work = runtime.serial(active, async () => {
    ran = true
    return runtime.context(active)
  })
  work.catch(() => {})
  try {
    await tick()
    expect(ran).toBe(false)
    releaseClose()
    expect(await reaping).toBe(true)
    const reopened = await work
    expect(ran).toBe(true)
    expect(reopened).not.toBe(context)
    expect(reopened.closed).toBe(false)
    expect([...runtime.contexts.keys()]).toEqual([active])
  } finally {
    releaseClose?.()
    await Promise.allSettled([reaping, work])
  }
})

test("a disposed instance cannot acquire the shared context; the live instance keeps it", async () => {
  const first = makeRuntime("duckai")
  const second = makeRuntime("duckai")
  const active = newProfileId()
  const context = await first.context(active, { create: true })
  await second.dispose()
  const error = await second.context(active).catch((caught) => caught)
  expect(error.message).toContain("BROWSER_RUNTIME_CLOSED")
  expect(context.closed).toBe(false)
  expect(await first.context(active)).toBe(context)
})

test("legacy two open profiles for one site: acquiring one closes the idle other, live other blocks", async () => {
  const runtime = makeRuntime("duckai")
  const first = newProfileId()
  const second = newProfileId()
  const firstContext = await runtime.context(first, { create: true })
  const secondContext = fakeContext()
  runtime.contexts.set(second, secondContext)
  // Live work on the legacy second window blocks precisely.
  runtime.queueDepths.set(second, 1)
  const error = await runtime.context(first).catch((caught) => caught)
  expect(error.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
  expect(firstContext.closed).toBe(false)
  expect(secondContext.closed).toBe(false)
  runtime.queueDepths.delete(second)
  // Idle legacy window closes; the requested context is reused,
  // not relaunched, and only one window remains for the site.
  expect(await runtime.context(first)).toBe(firstContext)
  expect(secondContext.closed).toBe(true)
  expect([...runtime.contexts.keys()]).toEqual([first])
})

test("profile work lease blocks account switch and idle close until released", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const target = newProfileId()
  const context = await runtime.context(active, { create: true })
  const lease = runtime.acquireProfileWork(active)
  const error = await runtime.context(target, { create: true })
    .catch((caught) => caught)
  expect(error.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
  expect(error.message).toContain("busy")
  expect(await runtime.reapIdleSiteWindow(Date.now() + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(false)
  expect(context.closed).toBe(false)
  lease.release()
  lease.release() // idempotent
  const switched = await runtime.context(target, { create: true })
  expect(context.closed).toBe(true)
  expect(switched.closed).toBe(false)
})

test("harness holds the runtime work lease for the whole call and releases it", async () => {
  const profile = newProfileId()
  const events = []
  const harness = new BrowserHarness({
    connections: { gemma: profile },
    runtimeFactory: () => ({
      acquireProfileWork: (held) => {
        events.push(["acquire", held])
        return { release: () => events.push(["release", held]) }
      },
      models: async () => {
        events.push(["models", events.length])
        return new Map()
      },
      dispose: async () => {}
    })
  })
  await harness.models({ site: "gemma" })
  expect(events).toEqual([
    ["acquire", profile], ["models", 1], ["release", profile]])
  await harness.dispose()
})

test("tab hard bounds refuse new conversation tabs precisely and open nothing", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const context = await runtime.context(active, { create: true })
  // Eight unmanaged/managed tabs already fill the per-site hard cap.
  const full = fakeContext({ pages: Array.from({ length: 8 }, () => fakePage()) })
  runtime.contexts.set(active, full)
  const error = await runtime.openConversationPage(active, runtime.pool(active))
    .catch((caught) => caught)
  expect(error.message).toContain("ONE_BROWSER_TAB_BUDGET")
  expect(full.newPageCalls).toBe(0)
  expect(safeFailure(new Error("ONE_BROWSER_TAB_BUDGET: detail")))
    .toBe("ONE_BROWSER_TAB_BUDGET")
  runtime.contexts.set(active, context)
  await full.close()
})

test("total tab hard bound across site windows refuses a new tab", async () => {
  const duck = makeRuntime("duckai")
  const gemma = makeRuntime("gemma")
  const g4f = makeRuntime("g4f")
  const active = newProfileId()
  await duck.context(active, { create: true })
  const own = fakeContext({ pages: [fakePage()] })
  duck.contexts.set(active, own)
  const otherA = fakeContext({ pages: Array.from({ length: 12 }, () => fakePage()) })
  const otherB = fakeContext({ pages: Array.from({ length: 11 }, () => fakePage()) })
  gemma.contexts.set(newProfileId(), otherA)
  g4f.contexts.set(newProfileId(), otherB)
  const error = await duck.openConversationPage(active, duck.pool(active))
    .catch((caught) => caught)
  expect(error.message).toContain("ONE_BROWSER_TAB_BUDGET")
  expect(own.newPageCalls).toBe(0)
})

test("stale challenge gate with only closed pages does not block an account switch", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const target = newProfileId()
  const context = await runtime.context(active, { create: true })
  runtime.noteChallenge(active, true, fakePage(true))
  const switched = await runtime.context(target, { create: true })
  expect(context.closed).toBe(true)
  expect(switched.closed).toBe(false)
})

test("context close cleanup clears anchor, catalogue and challenge state", async () => {
  const runtime = makeRuntime("gemma")
  const active = newProfileId()
  const context = await runtime.context(active, { create: true })
  runtime.connectedPages.set(active, fakePage())
  runtime.cataloguePages.set(active, fakePage())
  runtime.noteChallenge(active, true, fakePage())
  await context.close()
  expect(runtime.contexts.has(active)).toBe(false)
  expect(runtime.connectedPages.has(active)).toBe(false)
  expect(runtime.cataloguePages.has(active)).toBe(false)
  expect(runtime.challengeGates.get(active)?.pages.size ?? 0).toBe(0)
})

test("a late close event from a replaced context does not brick or strip the new context", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const oldContext = await runtime.context(active, { create: true })
  const newContext = fakeContext()
  const catalogue = fakePage()
  runtime.contexts.set(active, newContext)
  runtime.cataloguePages.set(active, catalogue)
  runtime.connectedPages.set(active, catalogue)
  oldContext.emitClose()
  expect(runtime.contexts.get(active)).toBe(newContext)
  expect(runtime.cataloguePages.get(active)).toBe(catalogue)
  expect(runtime.connectedPages.get(active)).toBe(catalogue)
  expect(runtime.closedContexts.has(active)).toBe(false)
  expect(await runtime.context(active)).toBe(newContext)
})

test("queued maintenance on the profile queue counts as live for idle close", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const context = await runtime.context(active, { create: true })
  let releaseSweep
  runtime.queues.set(active, new Promise((resolve) => { releaseSweep = resolve }))
  expect(await runtime.reapIdleSiteWindow(Date.now() + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(false)
  expect(context.closed).toBe(false)
  releaseSweep()
  await tick()
  runtime.queues.delete(active)
  expect(await runtime.reapIdleSiteWindow(Date.now() + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(true)
})

test("serial completion refreshes window last-use so a long turn is not idle-closed at once", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const realNow = Date.now
  const base = realNow()
  let fakeNow = base
  Date.now = () => fakeNow
  try {
    const context = await runtime.context(active, { create: true })
    await runtime.serial(active, async () => {
      fakeNow = base + SITE_WINDOW_IDLE_MS + 60_000
    })
    expect(await runtime.reapIdleSiteWindow(fakeNow + 60_000)).toBe(false)
    expect(context.closed).toBe(false)
  } finally {
    Date.now = realNow
  }
})

test("gate queue is bounded: excess concurrent acquisitions refuse precisely", async () => {
  const runtime = makeRuntime("duckai")
  const active = newProfileId()
  const context = await runtime.context(active, { create: true })
  let releaseClose
  const originalClose = context.close
  context.close = async () => {
    await new Promise((resolve) => { releaseClose = resolve })
    return originalClose()
  }
  const attempts = []
  const settled = []
  for (let index = 0; index < 48; index++)
    attempts.push(runtime.context(newProfileId(), { create: true })
      .then(() => "opened", (error) => error.message)
      .then((result) => { settled.push(result); return result }))
  try {
    // Poll for the exact refusal state. The former shape raced each
    // of the 48 attempts against its own sequential tick(5): under
    // load each tick stretched past 100 ms and the polling loop
    // itself consumed the whole 5 s test budget before asserting.
    await waitFor(
      () => settled.some((result) =>
        String(result).includes("BROWSER_SESSION_CAPACITY")),
      "excess acquisitions to refuse with BROWSER_SESSION_CAPACITY")
    expect(settled.some((result) => String(result).includes("BROWSER_SESSION_CAPACITY")))
      .toBe(true)
  } finally {
    releaseClose?.()
    await Promise.allSettled(attempts)
  }
}, 30_000) // 48 concurrent acquisitions + gated close cleanup

test("disabled account may be opened for sign-in/connect, never for chat", () => {
  const target = { site: "duckai", siteLabel: "Duck.ai", accountId: "acct-2",
    slot: 2, label: "Work", enabled: false }
  expect(planAccountSwitch({ target, purpose: "sign-in" }).action).toBe("open")
  expect(planAccountSwitch({ target, purpose: "connect" }).action).toBe("open")
  expect(planAccountSwitch({ target, purpose: "chat" }).code)
    .toBe("ONE_BROWSER_ACCOUNT_DISABLED")
  expect(planAccountSwitch({ target, purpose: "discover-models" }).code)
    .toBe("ONE_BROWSER_ACCOUNT_DISABLED")
})
