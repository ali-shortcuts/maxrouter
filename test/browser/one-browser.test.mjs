// One-browser window model: one window per site, all models inside
// it, only the active account open, default tab reuse, parallel
// tabs only when truly needed, bounded resources, labelled windows.
// Pure planner tests: no browser launch, no login, no website.
import { test, expect } from "bun:test"
import {
  ONE_BROWSER_MODE, WINDOW_MODEL_OPTIONS, MAX_ACCOUNTS_PER_SITE,
  DEFAULT_MAX_OPEN_SITE_WINDOWS, DEFAULT_MAX_TABS_PER_SITE,
  DEFAULT_MAX_TOTAL_TABS, WARM_TAB_IDLE_MS, CATALOGUE_TAB_IDLE_MS,
  SITE_WINDOW_IDLE_MS, normalizeBudget, safeAccountLabel,
  siteWindowTitle, accountCard, planSiteTab, planOpenSiteWindow,
  planAccountSwitch, planIdleCleanup, oneBrowserStatus, memoryGuidance
} from "../../src/browser/one-browser.mjs"

const acct = (over = {}) => ({
  site: "arena", siteLabel: "Arena", accountId: "acct-work",
  slot: 2, label: "Work", enabled: true, active: true, ...over
})
const tabs = (...kinds) => kinds.map((kind) => ({ kind }))

test("window model: chosen option is one window per site; tab groups and multi-context rejected honestly", () => {
  expect(ONE_BROWSER_MODE).toBe("one-window-per-site")
  const chosen = WINDOW_MODEL_OPTIONS.filter((option) => option.chosen)
  expect(chosen).toHaveLength(1)
  expect(chosen[0].id).toBe("one-window-per-site-serialized-account-switch")
  expect(chosen[0].accountIsolation).toBe(true)
  expect(chosen[0].modelsShareSiteWindow).toBe(true)
  expect(chosen[0].parallelAccountsPerSite).toBe(false)
  expect(chosen[0].cookieCopying).toBe(false)
  // The literal-single-window claim is never made for isolated accounts.
  expect(chosen[0].literalSingleWindow).toBe(false)
  const groups = WINDOW_MODEL_OPTIONS.find((o) => o.id === "single-profile-tab-groups")
  expect(groups.accountIsolation).toBe(false)
  expect(groups.verdict).toContain("share one cookie jar")
  const contexts = WINDOW_MODEL_OPTIONS.find((o) => o.id === "persistent-contexts-in-one-window")
  expect(contexts.cookieCopying).toBe(true)
  expect(contexts.persistentProfiles).toBe(false)
})

test("budget defaults are light and hard ceilings fail closed", () => {
  const budget = normalizeBudget()
  expect(budget.maxOpenSiteWindows).toBe(DEFAULT_MAX_OPEN_SITE_WINDOWS)
  expect(budget.maxOpenSiteWindows).toBe(3)
  expect(budget.maxTabsPerSite).toBe(DEFAULT_MAX_TABS_PER_SITE)
  expect(budget.maxTotalTabs).toBe(DEFAULT_MAX_TOTAL_TABS)
  expect(budget.maxParallelTabsPerSite).toBeLessThanOrEqual(budget.maxTabsPerSite - 2)
  for (const bad of [
    { maxOpenSiteWindows: 0 }, { maxOpenSiteWindows: 9 },
    { maxTabsPerSite: 1 }, { maxTabsPerSite: 9 },
    { maxTotalTabs: 25 }, { maxTotalTabs: 3, maxTabsPerSite: 4 },
    { conversationIdleMs: 1 }, { siteWindowIdleMs: 1.5 }
  ]) expect(() => normalizeBudget(bad)).toThrow("ONE_BROWSER_BUDGET_INVALID")
  expect(normalizeBudget({ maxOpenSiteWindows: 8 }).maxOpenSiteWindows).toBe(8)
  expect(normalizeBudget({ maxOpenSiteWindows: 1 }).maxOpenSiteWindows).toBe(1)
})

test("window title and account card label site, label and slot; unsafe labels never echo", () => {
  expect(siteWindowTitle(acct()))
    .toBe("MaxRouter · Arena · Work · account 2 of 5")
  // Duplicate labels stay unambiguous because the slot is always shown.
  expect(siteWindowTitle(acct({ accountId: "a3", slot: 3 })))
    .toBe("MaxRouter · Arena · Work · account 3 of 5")
  expect(safeAccountLabel("person@example.com", 2)).toBe("Account 2")
  expect(safeAccountLabel("session=abc; Path=/", 4)).toBe("Account 4")
  expect(safeAccountLabel("https://example.com", 1)).toBe("Account 1")
  expect(safeAccountLabel("x".repeat(41), 5)).toBe("Account 5")
  const card = accountCard(acct({ label: "<Work & Co>" }))
  expect(card.title).toContain("Account 2")
  expect(card.html).not.toContain("<Work")
  expect(card.lines.join("\n")).toContain("All models for this site are inside this window")
  expect(card.lines.join("\n")).toContain("Do not sign in to a different account")
  // Registry shape (id/isActive) normalises the same way.
  expect(siteWindowTitle({ site: "gemma", siteLabel: "Gemma AI",
    id: "g1", slot: 1, label: "Personal", isActive: true }))
    .toBe("MaxRouter · Gemma AI · Personal · account 1 of 5")
  expect(() => siteWindowTitle(acct({ slot: 6 })))
    .toThrow("ONE_BROWSER_ACCOUNT_INVALID")
  expect(MAX_ACCOUNTS_PER_SITE).toBe(5)
})

test("models, chat and discovery reuse the one site tab; never a tab per model", () => {
  const open = tabs("account-card", "site")
  for (const need of ["switch-model", "chat", "discover-models"]) {
    const plan = planSiteTab({ need, tabs: open })
    expect(plan.action).toBe("reuse-site-tab")
    expect(plan.opensTab).toBe(false)
  }
  expect(planSiteTab({ need: "switch-model", tabs: open }).detail)
    .toContain("never a tab or window per model")
  const first = planSiteTab({ need: "chat", tabs: tabs("account-card") })
  expect(first.action).toBe("open-site-tab")
  expect(first.kind).toBe("site")
})

test("parallel tabs need a truly-needed reason and stay within per-site and total caps", () => {
  const open = tabs("account-card", "site")
  expect(planSiteTab({ need: "another-model", tabs: open }).code)
    .toBe("ONE_BROWSER_TAB_NOT_JUSTIFIED")
  expect(planSiteTab({ need: "just-in-case", tabs: open }).opensTab).toBe(false)
  const live = planSiteTab({ need: "live-conversation-must-stay-open", tabs: open })
  expect(live.action).toBe("open-parallel-tab")
  expect(live.kind).toBe("conversation")
  // Dedicated catalogue: exactly one, then reuse — no duplicates.
  const catalogue = planSiteTab({
    need: "catalogue-would-disturb-conversation", tabs: open })
  expect(catalogue.kind).toBe("catalogue")
  const again = planSiteTab({ need: "catalogue-would-disturb-conversation",
    tabs: tabs("account-card", "site", "catalogue") })
  expect(again.action).toBe("reuse-catalogue-tab")
  expect(again.opensTab).toBe(false)
  // Per-site cap: card + site + 2 parallel = default 4.
  const full = tabs("account-card", "site", "conversation", "probe")
  expect(planSiteTab({ need: "explicit-parallel-model-test", tabs: full }).code)
    .toBe("ONE_BROWSER_TAB_BUDGET")
  // Unmanaged user tabs count toward the cap and are never adopted.
  const withUser = tabs("account-card", "site", "unmanaged", "unmanaged")
  expect(planSiteTab({ need: "live-conversation-must-stay-open", tabs: withUser }).code)
    .toBe("ONE_BROWSER_TAB_BUDGET")
  // Total cap across sites.
  expect(planSiteTab({ need: "sign-in", tabs: open,
    totalTabsAcrossSites: DEFAULT_MAX_TOTAL_TABS }).code)
    .toBe("ONE_BROWSER_TAB_BUDGET")
})

test("opening a site reuses its window, opens under cap, evicts only idle windows", () => {
  const win = (site, lastUsedAt, activity = {}) => ({ site, lastUsedAt, activity })
  expect(planOpenSiteWindow({ site: "arena",
    openWindows: [win("arena", 1)] }).action).toBe("reuse-site-window")
  expect(planOpenSiteWindow({ site: "gemma",
    openWindows: [win("arena", 1)] }).action).toBe("open-site-window")
  const three = [win("arena", 300), win("gemma", 100), win("duckai", 200)]
  const evict = planOpenSiteWindow({ site: "t3-chat", openWindows: three })
  expect(evict.action).toBe("evict-idle-then-open")
  expect(evict.evict).toBe("gemma") // least recently used idle window
  const busy = [win("arena", 300, { busy: true }),
    win("gemma", 100, { uncertain: true }), win("duckai", 200, { challenge: true })]
  const refused = planOpenSiteWindow({ site: "t3-chat", openWindows: busy })
  expect(refused.action).toBe("refuse")
  expect(refused.code).toBe("ONE_BROWSER_WINDOW_BUDGET")
  expect(refused.detail).toContain("nothing was closed")
  // A busy window is skipped for eviction in favour of an idle one.
  const mixed = [win("arena", 50, { busy: true }), win("gemma", 100), win("duckai", 200)]
  expect(planOpenSiteWindow({ site: "t3-chat", openWindows: mixed }).evict)
    .toBe("gemma")
  expect(() => planOpenSiteWindow({ site: "gemma",
    openWindows: [win("arena", 1), win("arena", 2)] }))
    .toThrow("ONE_BROWSER_WINDOW_DUPLICATE")
  // Single-window budget: every other site evicts/waits serially.
  expect(planOpenSiteWindow({ site: "gemma", openWindows: [win("arena", 1)],
    budget: { maxOpenSiteWindows: 1 } }).evict).toBe("arena")
})

test("account switch is serialised inside the site slot and labelled", () => {
  const current = acct()
  const target = acct({ accountId: "acct-personal", slot: 1, label: "Personal" })
  const plan = planAccountSwitch({ current, target, confirmed: true })
  expect(plan.action).toBe("switch")
  expect(plan.title).toBe("MaxRouter · Arena · Personal · account 1 of 5")
  expect(plan.steps).toEqual([
    "stop-accepting-new-work-for-current-account",
    "close-warm-catalogue-and-conversation-tabs",
    "close-current-account-window",
    "verify-profile-closed",
    "open-target-profile-window",
    "open-account-card-tab",
    "open-or-reuse-site-tab",
    "verify-site-and-account-label-before-dispatch"
  ])
  expect(plan.guarantees.cookieCopying).toBe(false)
  expect(plan.guarantees.otherSiteWindowsTouched).toBe(false)
  expect(plan.guarantees.failover).toBe(false)
  // Same account: reuse, never reopen.
  expect(planAccountSwitch({ current, target: current }).action)
    .toBe("already-open")
  // No window open yet: open the target directly.
  expect(planAccountSwitch({ current: null, target }).action).toBe("open")
  // Cross-site is not an account switch.
  expect(() => planAccountSwitch({ current,
    target: acct({ site: "gemma", siteLabel: "Gemma AI" }) }))
    .toThrow("ONE_BROWSER_SWITCH_INVALID")
  // Disabled target refuses for chat, but connect may open it.
  const disabled = acct({ accountId: "d1", slot: 3, label: "Old", enabled: false })
  expect(planAccountSwitch({ current, target: disabled }).code)
    .toBe("ONE_BROWSER_ACCOUNT_DISABLED")
  expect(planAccountSwitch({ current, target: disabled,
    purpose: "connect", confirmed: true }).action).toBe("switch")
})

test("live work blocks an account switch precisely; completed tabs need confirmation", () => {
  const current = acct()
  const target = acct({ accountId: "acct-personal", slot: 1, label: "Personal" })
  for (const activity of [{ busy: true }, { awaitingTool: true },
    { uncertain: true }, { challenge: true }, { queued: 2 },
    { draftUnsent: true }]) {
    const plan = planAccountSwitch({ current, target, activity, confirmed: true })
    expect(plan.action).toBe("refuse")
    expect(plan.code).toBe("ONE_BROWSER_SWITCH_BLOCKED")
    expect(plan.detail).toContain("no other account was substituted")
  }
  const confirm = planAccountSwitch({ current, target,
    activity: { completedConversations: 2 } })
  expect(confirm.action).toBe("confirm-required")
  expect(confirm.detail).toContain("ends 2 completed conversation tab(s)")
  expect(confirm.detail).toContain("sign-ins and profiles stay on disk")
  expect(planAccountSwitch({ current, target,
    activity: { completedConversations: 2 }, confirmed: true }).action)
    .toBe("switch")
})

test("idle cleanup closes warm, catalogue, completed tabs, then the window — never live or unmanaged", () => {
  const now = 10_000_000
  const tab = (kind, idleMs, activity = {}) =>
    ({ kind, lastUsedAt: now - idleMs, activity })
  const plan = planIdleCleanup({ now, windowLastUsedAt: now, tabs: [
    tab("account-card", SITE_WINDOW_IDLE_MS + 1),
    tab("site", SITE_WINDOW_IDLE_MS + 1),
    tab("warm", WARM_TAB_IDLE_MS),
    tab("probe", WARM_TAB_IDLE_MS - 1),
    tab("catalogue", CATALOGUE_TAB_IDLE_MS),
    tab("conversation", 20 * 60_000),
    tab("conversation", 60 * 60_000, { uncertain: true }),
    tab("unmanaged", 60 * 60_000)
  ] })
  expect(plan.closeTabs.map((entry) => entry.kind))
    .toEqual(["warm", "catalogue", "conversation"])
  expect(plan.keepTabs).toContain("unmanaged")
  expect(plan.closeWindow).toBe(false) // window recently used / tabs remain
  const windowPlan = planIdleCleanup({ now,
    windowLastUsedAt: now - SITE_WINDOW_IDLE_MS,
    tabs: [tab("account-card", SITE_WINDOW_IDLE_MS),
      tab("site", SITE_WINDOW_IDLE_MS)] })
  expect(windowPlan.closeWindow).toBe(true)
  expect(windowPlan.detail).toContain("profile and sign-in stay on disk")
  // A challenge keeps the window open however idle it looks.
  expect(planIdleCleanup({ now,
    windowLastUsedAt: now - SITE_WINDOW_IDLE_MS,
    windowActivity: { challenge: true },
    tabs: [tab("account-card", SITE_WINDOW_IDLE_MS)] }).closeWindow).toBe(false)
  // An unmanaged tab keeps the window: user tabs are never closed.
  expect(planIdleCleanup({ now,
    windowLastUsedAt: now - SITE_WINDOW_IDLE_MS,
    tabs: [tab("account-card", SITE_WINDOW_IDLE_MS),
      tab("unmanaged", SITE_WINDOW_IDLE_MS)] }).closeWindow).toBe(false)
})

test("status projection: labelled windows, counts, warnings, no private fields", () => {
  const accounts = [
    acct({ accountId: "a1", slot: 1, label: "Personal", active: false }),
    acct(),
    acct({ site: "gemma", siteLabel: "Gemma AI", accountId: "g1",
      slot: 1, label: "Personal" })
  ]
  const status = oneBrowserStatus({ accounts, openWindows: [
    { account: acct(), tabs: tabs("account-card", "site", "catalogue"),
      activity: {}, lastUsedAt: 123 },
    { account: accounts[2], tabs: tabs("site"), activity: { busy: true } }
  ], switchQueueLength: 99 })
  expect(status.mode).toBe("one-window-per-site")
  expect(status.state).toBe("live")
  expect(status.openSiteWindows).toBe(2)
  expect(status.totalTabs).toBe(4)
  expect(status.switchQueueLength).toBe(8) // bounded
  const arena = status.sites.find((site) => site.site === "arena")
  expect(arena.window.title).toBe("MaxRouter · Arena · Work · account 2 of 5")
  expect(arena.window.catalogueTabs).toBe(1)
  expect(arena.accounts.map((a) => a.open)).toEqual([false, true])
  expect(status.warnings.join("\n")).toContain("account card tab is missing")
  const json = JSON.stringify(status)
  for (const forbidden of ["profileId", "cookie", "@example", "/home/"])
    expect(json).not.toContain(forbidden)
  // Offline doctor: state unknown, nothing invented.
  const offline = oneBrowserStatus({ accounts })
  expect(offline.state).toBe("unknown-offline")
  expect(offline.openSiteWindows).toBeNull()
  expect(offline.sites[0].window).toBeNull()
  expect(offline.sites[0].accounts[0].open).toBeNull()
  expect(offline.budget.maxOpenSiteWindows).toBe(3)
  expect(offline.idle.siteWindowMs).toBe(SITE_WINDOW_IDLE_MS)
  // Duplicate labels and duplicate catalogue tabs warn precisely.
  const dup = oneBrowserStatus({ accounts: [acct(),
    acct({ accountId: "a3", slot: 3 })], openWindows: [
    { account: acct(), tabs: tabs("account-card", "site", "catalogue", "catalogue") }
  ] })
  expect(dup.warnings.join("\n")).toContain("duplicate account labels")
  expect(dup.warnings.join("\n")).toContain("duplicate catalogue tabs")
  // More than five accounts on a site fails closed.
  expect(() => oneBrowserStatus({ accounts: Array.from({ length: 6 },
    (_, i) => acct({ accountId: `a${i}`, slot: (i % 5) + 1 })) }))
    .toThrow("ONE_BROWSER_ACCOUNT_INVALID")
})

test("memory guidance is a labelled estimate or a measured pass-through, never a fake measurement", () => {
  const none = memoryGuidance({ tabs: [], openSiteWindows: 0 })
  expect(none.estimate).toEqual({ lowMb: 0, highMb: 0, band: "light", measured: false })
  expect(none.measuredBytes).toBeNull()
  expect(none.level).toBe("unmeasured")
  const typical = memoryGuidance({
    tabs: tabs("account-card", "site", "account-card", "site"),
    openSiteWindows: 2 })
  expect(typical.estimate.highMb).toBeGreaterThan(typical.estimate.lowMb)
  expect(typical.estimate.measured).toBe(false)
  const heavy = memoryGuidance({ tabs: tabs("site"), openSiteWindows: 1,
    measuredBytes: 3 * 1024 * 1024 * 1024 })
  expect(heavy.level).toBe("heavy")
  expect(heavy.guidance).toContain("never closed for memory")
  expect(memoryGuidance({ measuredBytes: 512 * 1024 * 1024 }).level).toBe("ok")
  expect(memoryGuidance({ measuredBytes: -1 }).measuredBytes).toBeNull()
})
