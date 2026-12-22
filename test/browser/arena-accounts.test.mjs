// Arena lane: multi-account edges (up to five Arena accounts, one
// browser / one Arena window, switch during live work, checkpoint +
// challenge resume bound to one account, profile isolation, idle
// eviction and the tab cap). Fixture contexts and hash-only
// checkpoints only: no browser launch, no login, no website, and no
// cookie is ever copied between accounts (a sentinel file planted in
// account 1's profile must never appear in another account's).
// Arena stays fail-closed for chat (no reviewed signed-in map);
// these fixtures prove the account/window layer around it.
import { test, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { mkdtemp, readFile, writeFile, readdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  createAccountRegistry, addAccount, listAccounts, profileIdForAccount,
  accountProfileDir, MAX_ACCOUNTS_PER_SITE
} from "../../src/browser/accounts.mjs"
import {
  AccountCatalogue, decideBlockedDispatch, planExplicitAccountSwitch
} from "../../src/browser/account-routing.mjs"
import { CheckpointStore, verifyResume } from "../../src/browser/checkpoint.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"
import {
  SITE_WINDOW_IDLE_MS, HARD_MAX_TABS_PER_SITE
} from "../../src/browser/one-browser.mjs"

// Poll for the exact race state instead of assuming a fixed sleep
// reaches it under load; the deadline only bounds failure.
async function waitFor(predicate, label) {
  const deadline = Date.now() + 15_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

let root
let previousBrowserDir
let sequence = 0
const runtimes = []
const uuid = () =>
  `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`

function fakePage(url = "https://arena.ai/") {
  return {
    closed: false, navigations: 0,
    isClosed() { return this.closed },
    url: () => url,
    goto: async () => { throw new Error("fixture page must not navigate") },
    locator: () => ({ filter: () => ({ count: async () => 0 }) })
  }
}
function fakeContext({ pages = [], newPageGate = null } = {}) {
  const listeners = new Map()
  const context = {
    closed: false, newPageCalls: 0, pagesList: [...pages],
    pages: () => context.pagesList,
    newPage: async () => {
      context.newPageCalls++
      if (newPageGate) await newPageGate
      const page = fakePage()
      context.pagesList.push(page)
      return page
    },
    setDefaultTimeout: () => {},
    on: (event, fn) => listeners.set(event, [...(listeners.get(event) || []), fn]),
    once: (event, fn) => context.on(event, fn),
    off: (event, fn) => listeners.set(event,
      (listeners.get(event) || []).filter((candidate) => candidate !== fn)),
    close: async () => {
      if (context.closed) return
      context.closed = true
      for (const page of context.pagesList) page.closed = true
      for (const fn of listeners.get("close") || []) fn()
    }
  }
  return context
}
function makeRuntime(site, launched = [], contextFactory = null) {
  const runtime = new BrowserRuntime(site)
  runtime.contextLauncher = async (path) => {
    const context = contextFactory ? contextFactory(path) : fakeContext()
    launched.push({ site, path, context })
    return context
  }
  runtimes.push(runtime)
  return runtime
}
// Five registered Arena accounts with deterministic ids/profiles.
function arenaRegistry(count = 5) {
  let registry = createAccountRegistry()
  const accounts = []
  for (let slot = 1; slot <= count; slot++) {
    const result = addAccount(registry, "arena", {
      label: `Arena ${slot}`, accountId: uuid(), profileId: uuid(), now: 1000 + slot
    })
    registry = result.registry
    accounts.push(result.account)
  }
  return { registry, accounts }
}
const profileOf = (registry, account) =>
  profileIdForAccount(registry, "arena", account.id)

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maxrouter-arena-accounts-"))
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

test("five Arena accounts: one window at a time, isolated profiles, sentinel never copied", async () => {
  expect(MAX_ACCOUNTS_PER_SITE).toBe(5)
  const { registry, accounts } = arenaRegistry(5)
  expect(listAccounts(registry, "arena").map((a) => a.slot))
    .toEqual([1, 2, 3, 4, 5])
  // A sixth Arena account is refused precisely; nothing is rotated.
  expect(() => addAccount(registry, "arena", { label: "Arena 6" }))
    .toThrow(/ACCOUNT_LIMIT_REACHED/)
  const profiles = accounts.map((account) => profileOf(registry, account))
  expect(new Set(profiles).size).toBe(5)
  const dirs = profiles.map((profileId) =>
    accountProfileDir(root, "arena", { profileId }))
  expect(new Set(dirs).size).toBe(5)
  for (const dir of dirs) expect(dir).toBe(join(root, "arena", dir.split(/[\\/]/).at(-1)))

  const launched = []
  const runtime = makeRuntime("arena", launched)
  // Cycle 1 -> 2 -> 3 -> 4 -> 5: each switch closes the previous
  // Arena window first; exactly one Arena profile is ever open.
  let open = null
  for (const [index, profile] of profiles.entries()) {
    const context = await runtime.context(profile, { create: true })
    if (open) expect(open.closed).toBe(true)
    expect(context.closed).toBe(false)
    expect([...runtime.contexts.keys()]).toEqual([profile])
    expect(launched.at(-1).path).toBe(dirs[index])
    if (index === 0)
      await writeFile(join(dirs[0], "sentinel-session.txt"), "account-1-only")
    open = context
  }
  // The sentinel (standing in for account 1's session/cookies) was
  // never copied into any other account's profile directory.
  for (const dir of dirs.slice(1)) {
    expect(existsSync(join(dir, "sentinel-session.txt"))).toBe(false)
    expect(await readdir(dir)).not.toContain("sentinel-session.txt")
  }
  // Switching back reopens account 1's own profile in place: same
  // directory, sentinel intact, no re-login copy, account 5 closed.
  const back = await runtime.context(profiles[0])
  expect(open.closed).toBe(true)
  expect(back.closed).toBe(false)
  expect(launched.at(-1).path).toBe(dirs[0])
  expect(await readFile(join(dirs[0], "sentinel-session.txt"), "utf8"))
    .toBe("account-1-only")
  // Public account views never carry the profile reference.
  for (const account of listAccounts(registry, "arena"))
    expect(account).not.toHaveProperty("profileId")
})

test("Arena switch during live work refuses precisely and launches/closes nothing", async () => {
  const { registry, accounts } = arenaRegistry(2)
  const [active, target] = accounts.map((a) => profileOf(registry, a))
  const launched = []
  const runtime = makeRuntime("arena", launched)
  const context = await runtime.context(active, { create: true })
  const pool = runtime.pool(active)
  let lease = null
  const blockers = [
    ["busy", () => runtime.queueDepths.set(active, 1),
      () => runtime.queueDepths.delete(active)],
    ["busy", () => { lease = runtime.acquireProfileWork(active) },
      () => lease.release()],
    ["uncertain", () => pool.uncertain.set("fixture", {}),
      () => pool.uncertain.clear()],
    ["awaitingTool", () => pool.entries.set("fixture-entry", {
        id: "fixture-entry", busy: false, reservation: false,
        awaitingToolCallId: "tool-1", claimWaiters: [], page: null,
        answers: 1, lastUsed: Date.now()
      }), () => pool.entries.clear()],
    ["challenge", () =>
        runtime.noteChallenge(active, true, fakePage()),
      () => runtime.challengeGates.delete(active)],
    ["queued", () =>
        runtime.probeLanes.set(active, { active: 0, waiters: [{}] }),
      () => runtime.probeLanes.delete(active)],
    ["busy", () => runtime.shared.pendingSignInProfiles.add(active),
      () => runtime.shared.pendingSignInProfiles.delete(active)]
  ]
  for (const [name, set, clear] of blockers) {
    set()
    const error = await runtime.context(target, { create: true })
      .catch((caught) => caught)
    expect(error.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
    expect(error.message).toContain(name)
    expect(error.message).toContain("no other account was substituted")
    expect(context.closed).toBe(false)
    expect([...runtime.contexts.keys()]).toEqual([active])
    clear()
  }
  expect(launched).toHaveLength(1)
  // A stale challenge gate (its tab already closed) is not live
  // work: it must not brick the Arena account switch forever.
  const stale = fakePage(); stale.closed = true
  runtime.noteChallenge(active, true, stale)
  const switched = await runtime.context(target, { create: true })
  expect(context.closed).toBe(true)
  expect(switched.closed).toBe(false)
  expect([...runtime.contexts.keys()]).toEqual([target])
})

test("Arena challenge checkpoint resumes only on its own account; capacity never evicts it", async () => {
  const { registry, accounts } = arenaRegistry(3)
  const [one, two, three] = accounts.map((a) => profileOf(registry, a))
  const storeRoot = await mkdtemp(join(tmpdir(), "maxrouter-arena-ckpt-"))
  const store = new CheckpointStore({ root: storeRoot, maxPerSite: 2 })
  const history = messageKeys([
    { role: "user", content: "build the database" },
    { role: "assistant", content: "working on it" }
  ])
  const input = (profileId) => ({
    siteId: "arena", profileId, conversationKey: "arena-task-1",
    agent: "coding-agent", modelId: "ui3-fixture", phase: "ready",
    messageKeys: history
  })
  const created = await store.create(input(one))
  const paused = await store.transition("arena", created.checkpointId,
    "paused-challenge", {
      stall: { kind: "challenge", atPhase: "between-turns",
        dispatchState: "not-dispatched", since: Date.now(), deadline: null },
      lastErrorCode: "BROWSER_CAPTCHA_REQUIRED"
    })
  // Same Arena account: exact resume, same profile, no resend proof
  // needed beyond the recorded not-dispatched stall.
  const own = verifyResume(paused, {
    siteId: "arena", profileId: one, modelId: "ui3-fixture",
    messageKeys: history
  })
  expect(own.ok).toBe(true)
  expect(own.resumeMode).toBe("same-profile")
  expect(own.requiresReconciliation).toBe(false)
  // Another Arena account can never resume it: profile mismatch,
  // and only an explicit rebind (guided re-login) reseeds from host
  // history — never a silent account substitution.
  const other = verifyResume(paused, {
    siteId: "arena", profileId: two, modelId: "ui3-fixture",
    messageKeys: history
  })
  expect(other.ok).toBe(false)
  expect(other.mismatches).toContain("BROWSER_CHECKPOINT_PROFILE_MISMATCH")
  const rebound = verifyResume(paused, {
    siteId: "arena", profileId: two, modelId: "ui3-fixture",
    messageKeys: history, allowProfileRebind: true
  })
  expect(rebound.resumeMode).toBe("reseed-from-host-history")
  // The durable record carries no profile UUID or transcript text.
  const raw = await readFile(
    join(storeRoot, "checkpoints", "arena", `${created.checkpointId}.json`),
    "utf8")
  expect(raw).not.toContain(one)
  expect(raw).not.toContain("build the database")
  // Shared per-site capacity: an uncertain checkpoint on account 2
  // fills the store; account 3 is refused precisely and neither
  // evidence checkpoint is evicted to make room.
  const uncertain = await store.create(
    { ...input(two), phase: "dispatched-uncertain" })
  await expect(store.create(input(three)))
    .rejects.toThrow(/BROWSER_CHECKPOINT_CAPACITY/)
  expect((await store.load("arena", created.checkpointId)).phase)
    .toBe("paused-challenge")
  expect((await store.load("arena", uncertain.checkpointId)).phase)
    .toBe("dispatched-uncertain")
})

test("Arena catalogue identity is per account and per section; challenge never auto-switches", async () => {
  const { accounts } = arenaRegistry(5)
  const catalogue = new AccountCatalogue()
  const rows = [{ value: "model-x", name: "Model X" }]
  const ids = new Set()
  for (const account of accounts)
    for (const modality of ["Text", "Code"]) {
      const [entry] = catalogue.registerCatalogue(account.id,
        { site: "arena", mode: "Chat", modality }, rows)
      ids.add(entry.id)
    }
  // Same Arena row, five accounts, Chat/Text vs Chat/Code: ten
  // distinct account-scoped identities, none interchangeable.
  expect(ids.size).toBe(10)
  const firstText = catalogue.list(accounts[0].id)[0].id
  expect(catalogue.resolveSelection(
    { accountSlot: accounts[0].id, modelId: firstText }).explicit).toBe(true)
  expect(() => catalogue.resolveSelection(
    { accountSlot: accounts[1].id, modelId: firstText }))
    .toThrow(/ACCOUNT_MODEL_MISMATCH/)
  // Refreshing account 1's Text catalogue touches no other account.
  const before = catalogue.list(accounts[1].id).map((e) => e.id)
  catalogue.registerCatalogue(accounts[0].id,
    { site: "arena", mode: "Chat", modality: "Text" },
    [{ value: "model-y", name: "Model Y" }])
  expect(catalogue.list(accounts[1].id).map((e) => e.id)).toEqual(before)
  expect(catalogue.list(accounts[0].id).map((e) => e.identity.value).sort())
    .toEqual(["model-x", "model-y"])
  // A challenge on one Arena account is a stop, never a rotation.
  const decision = decideBlockedDispatch(
    { accountSlot: accounts[0].id, kind: "challenge" })
  expect(decision.action).toBe("stop")
  expect(decision.automaticRetry).toBe(false)
  expect(decision.accountSwitch).toBe("never-automatic")
  expect(JSON.stringify(decision)).not.toContain(accounts[1].id)
  // The only switch shape is explicit + checkpoint-handed-off, and
  // conversation/cookie content riding the switch is refused.
  const from = { accountSlot: accounts[0].id, modelId: catalogue.list(accounts[0].id)[0].id }
  const to = { accountSlot: accounts[1].id, modelId: catalogue.list(accounts[1].id)[0].id }
  expect(() => planExplicitAccountSwitch(
    { catalogue, from, to, checkpointId: "ckpt-fixture-1" }))
    .toThrow(/EXPLICIT_SWITCH_NOT_CONFIRMED/)
  expect(() => planExplicitAccountSwitch(
    { catalogue, from, to, checkpointId: "ckpt-fixture-1",
      confirmed: true, cookies: "session=fixture" }))
    .toThrow(/HANDOFF_CONTENT_FORBIDDEN/)
  const plan = planExplicitAccountSwitch(
    { catalogue, from, to, checkpointId: "ckpt-fixture-1",
      confirmed: true, reason: "challenge" })
  expect(plan.automatic).toBe(false)
  expect(plan.resume).toBe("checkpoint-only")
  expect(plan.historyCarried).toBe(false)
})

test("idle Arena window: unmanaged sign-in popup blocks idle close; clean window closes and reopens", async () => {
  const { registry, accounts } = arenaRegistry(1)
  const profile = profileOf(registry, accounts[0])
  const sitePage = fakePage("https://arena.ai/")
  const popup = fakePage("https://accounts.google.com/")
  const runtime = makeRuntime("arena", [], () =>
    fakeContext({ pages: [sitePage, popup] }))
  const base = Date.now()
  const context = await runtime.context(profile, { create: true })
  runtime.connectedPages.set(profile, sitePage)
  runtime.cataloguePages.set(profile, sitePage)
  // Past the window idle bound, but the unmanaged Google popup is
  // never idle-closed or adopted, so the Arena window stays open.
  expect(await runtime.reapIdleSiteWindow(base + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(false)
  expect(context.closed).toBe(false)
  expect(popup.closed).toBe(false)
  // Once the human closes the popup, idle cleanup closes the whole
  // Arena window; the isolated profile stays on disk and reopens.
  popup.closed = true
  expect(await runtime.reapIdleSiteWindow(base + SITE_WINDOW_IDLE_MS + 60_000))
    .toBe(true)
  expect(context.closed).toBe(true)
  expect(existsSync(join(root, "arena", profile))).toBe(true)
  const reopened = await runtime.context(profile)
  expect(reopened.closed).toBe(false)
})

test("window cap eviction skips a live-challenge Arena window; all-live refuses", async () => {
  const { registry, accounts } = arenaRegistry(1)
  const arenaProfile = profileOf(registry, accounts[0])
  const arena = makeRuntime("arena")
  const duck = makeRuntime("duckai")
  const gemma = makeRuntime("gemma")
  const g4f = makeRuntime("g4f")
  const t3 = makeRuntime("t3-chat")
  const arenaContext = await arena.context(arenaProfile, { create: true })
  arena.noteChallenge(arenaProfile, true, fakePage())
  const duckProfile = uuid()
  const duckContext = await duck.context(duckProfile, { create: true })
  const gemmaProfile = uuid()
  const gemmaContext = await gemma.context(gemmaProfile, { create: true })
  // Arena is least-recently-used but in a live challenge: the idle
  // Duck.ai window is evicted instead, Arena is untouched.
  const g4fProfile = uuid()
  const g4fContext = await g4f.context(g4fProfile, { create: true })
  expect(arenaContext.closed).toBe(false)
  expect(duckContext.closed).toBe(true)
  expect(gemmaContext.closed).toBe(false)
  expect(g4fContext.closed).toBe(false)
  // Every open window live (Arena challenge + busy others): precise
  // refusal, nothing closed, no work moved to another account/site.
  gemma.queueDepths.set(gemmaProfile, 1)
  g4f.queueDepths.set(g4fProfile, 1)
  const error = await t3.context(uuid(), { create: true }).catch((e) => e)
  expect(error.message).toContain("ONE_BROWSER_WINDOW_BUDGET")
  expect([arenaContext, gemmaContext, g4fContext]
    .every((context) => !context.closed)).toBe(true)
  expect(t3.contexts.size).toBe(0)
  gemma.queueDepths.delete(gemmaProfile)
  g4f.queueDepths.delete(g4fProfile)
})

test("Arena tab cap: concurrent conversation + catalogue opens cannot overshoot the hard cap", async () => {
  const { registry, accounts } = arenaRegistry(1)
  const profile = profileOf(registry, accounts[0])
  let releaseNewPage
  const gate = new Promise((resolve) => { releaseNewPage = resolve })
  const pages = Array.from({ length: HARD_MAX_TABS_PER_SITE - 1 },
    () => fakePage())
  const runtime = makeRuntime("arena", [], () =>
    fakeContext({ pages, newPageGate: gate }))
  const context = await runtime.context(profile, { create: true })
  const pool = runtime.pool(profile)
  // Two managed tab opens race for the last slot under the hard
  // cap (a conversation tab and the dedicated catalogue tab shape:
  // both go through the same budget gate). Exactly one may open.
  const settled = []
  const track = (promise) => promise.then((outcome) => {
    settled.push(outcome); return outcome
  })
  const first = track(runtime.openConversationPage(profile, pool)
    .then(() => "opened", (error) => error.message.split(":")[0]))
  const second = track(runtime.openConversationPage(profile, pool)
    .then(() => "opened", (error) => error.message.split(":")[0]))
  // Wait until the winner is parked at the new-page gate and the
  // loser has been refused, however long scheduling takes.
  await waitFor(() => context.newPageCalls >= 1 &&
    settled.includes("ONE_BROWSER_TAB_BUDGET"),
  "one open gated and the other refused at the tab cap")
  releaseNewPage()
  const outcomes = [await first, await second].sort()
  expect(outcomes).toEqual(["ONE_BROWSER_TAB_BUDGET", "opened"])
  expect(context.pagesList.filter((page) => !page.isClosed()))
    .toHaveLength(HARD_MAX_TABS_PER_SITE)
})

test("Arena catalogue at the tab cap refuses precisely and never disturbs the conversation anchor", async () => {
  const { registry, accounts } = arenaRegistry(1)
  const profile = profileOf(registry, accounts[0])
  const anchor = fakePage("https://arena.ai/")
  const pages = [anchor, ...Array.from(
    { length: HARD_MAX_TABS_PER_SITE - 1 }, () => fakePage())]
  const runtime = makeRuntime("arena", [], () => fakeContext({ pages }))
  const context = await runtime.context(profile, { create: true })
  runtime.connectedPages.set(profile, anchor)
  const pool = runtime.pool(profile)
  pool.entries.set("fixture-entry", {
    id: "fixture-entry", busy: false, reservation: false,
    awaitingToolCallId: null, claimWaiters: [], page: anchor,
    answers: 2, lastUsed: Date.now()
  })
  const error = await runtime.discoverCatalogue(profile).catch((e) => e)
  expect(error.message).toContain("ONE_BROWSER_TAB_BUDGET")
  // No tab opened, anchor neither closed nor navigated, and the
  // conversation entry still owns its tab exactly as before.
  expect(context.newPageCalls).toBe(0)
  expect(anchor.closed).toBe(false)
  expect(anchor.navigations).toBe(0)
  expect(pool.entries.get("fixture-entry").page).toBe(anchor)
})
