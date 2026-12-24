// One-browser window model + resource budget (pure decision layer).
//
// Owner window model (2026-12-20 correction): ONE MaxRouter browser.
// Each SITE gets at most one window inside it. All models of a site
// live inside that one site window — switching models uses the
// site's own picker in the same tab; there is never a window or tab
// per model. Per site, only the ACTIVE account is open (separation
// is required between accounts, so the other up-to-four account
// profiles stay closed on disk); the open window is labelled with
// site + account label + slot and bounded by the budget below.
// Default is reuse: one site tab serves catalogue, model switching
// and serial chat. Parallel tabs exist only where truly needed
// (a live conversation that must stay open while another runs, a
// dedicated catalogue tab when the site tab holds a conversation,
// an explicit parallel model-test round, sign-in) and each such tab
// must carry its justification.
//
// Honest Chromium/Playwright limits behind this shape:
// - A persistent profile (launchPersistentContext(userDataDir)) is
//   one browser process with its own window(s). Tabs from different
//   profiles can never share one window, and Playwright has no API
//   to merge profile windows into one tab strip.
// - Tab groups inside one profile share one cookie jar: a second
//   account signing in overwrites the first account's session
//   cookie. Tab groups organise tabs; they do not separate accounts.
// - Multiple Playwright contexts in one browser process are
//   incognito-like, are not persistent profile directories, open as
//   separate headed windows, and could only be seeded per account
//   by copying cookies/storage state — which MaxRouter forbids.
// So "one browser, one window per site" is realised as one window
// per site slot (at most eight, opened on demand, idle-closed, and
// capped concurrently by the budget), with account switching
// serialised inside the site slot: close the site's current account
// window, then open the target account's profile window. It is one
// window per site at a time, never five account windows per site,
// and never a tab per model. A literal single window holding tabs
// for several isolated accounts is not something Chromium offers;
// the only literal-single-window variant would share one profile
// across sites/accounts and give up account separation, so it is
// rejected here (see WINDOW_MODEL_OPTIONS).
//
// This module owns no browser, no profile and no I/O. It plans and
// projects; the runtime integration executes the plan. It never
// copies cookies, never rewrites a site tab's title, and never
// invents a measured memory figure: memory is either a labelled
// estimate band or a caller-measured byte count passed through.

export const ONE_BROWSER_MODE = "one-window-per-site"
export const MAX_SITES = 8
export const MAX_ACCOUNTS_PER_SITE = 5
// Budget defaults: light first. At most three site windows open at
// once by default (the other sites stay closed until used, and an
// idle site window is evicted/closed before a fourth opens), at
// most four tabs in a site window, at most twelve managed tabs in
// total. Hard ceilings keep a raised option from recreating the
// many-window sprawl this model exists to prevent.
export const DEFAULT_MAX_OPEN_SITE_WINDOWS = 3
export const HARD_MAX_OPEN_SITE_WINDOWS = MAX_SITES
export const DEFAULT_MAX_TABS_PER_SITE = 4
export const HARD_MAX_TABS_PER_SITE = 8
export const DEFAULT_MAX_TOTAL_TABS = 12
export const HARD_MAX_TOTAL_TABS = 24
export const MAX_PARALLEL_TABS_PER_SITE = 4
export const MAX_SWITCH_QUEUE = 8
// Idle cleanup: warm/probe tabs first, then a dedicated catalogue
// tab, then completed conversations, then the whole site window.
// Busy / awaiting-tool / uncertain / challenge / queued work is
// never idle-closed, however old it looks.
export const WARM_TAB_IDLE_MS = 5 * 60_000
export const CATALOGUE_TAB_IDLE_MS = 10 * 60_000
export const DEFAULT_CONVERSATION_IDLE_MS = 20 * 60_000
export const SITE_WINDOW_IDLE_MS = 30 * 60_000
export const REAPER_INTERVAL_MS = 60_000
// Measured-memory guidance thresholds (caller-measured process-tree
// RSS only). Guidance, never a kill switch and never a guarantee.
export const MEMORY_WARN_BYTES = 1_536 * 1024 * 1024
export const MEMORY_HEAVY_BYTES = 2_560 * 1024 * 1024

const fail = (code, detail) => new Error(`${code}: ${detail}`)

// --- Window-model options, evaluated honestly -------------------------------

export const WINDOW_MODEL_OPTIONS = Object.freeze([
  Object.freeze({
    id: "one-window-per-site-serialized-account-switch",
    chosen: true,
    accountIsolation: true,
    oneWindowPerSite: true,
    literalSingleWindow: false,
    modelsShareSiteWindow: true,
    parallelAccountsPerSite: false,
    parallelSites: "bounded-by-budget",
    persistentProfiles: true,
    cookieCopying: false,
    verdict: "chosen: one labelled window per site slot, only the active account open, account switch closes and reopens that site window; other sites are unaffected within the concurrent-window budget"
  }),
  Object.freeze({
    id: "single-profile-tab-groups",
    chosen: false,
    accountIsolation: false,
    oneWindowPerSite: true,
    literalSingleWindow: true,
    modelsShareSiteWindow: true,
    parallelAccountsPerSite: false,
    parallelSites: true,
    persistentProfiles: true,
    cookieCopying: false,
    verdict: "rejected for accounts: tab groups share one cookie jar, so a second account sign-in overwrites the first; groups may organise tabs inside the active account only, and Playwright exposes no tab-group API to promise"
  }),
  Object.freeze({
    id: "persistent-contexts-in-one-window",
    chosen: false,
    accountIsolation: true,
    oneWindowPerSite: false,
    literalSingleWindow: false,
    modelsShareSiteWindow: true,
    parallelAccountsPerSite: true,
    parallelSites: true,
    persistentProfiles: false,
    cookieCopying: true,
    verdict: "rejected: each launchPersistentContext is its own browser process/window; browser.newContext contexts are incognito-like, open as separate headed windows, are not profile directories, and per-account seeding would require forbidden cookie/storage-state copying"
  }),
  Object.freeze({
    id: "window-per-account-or-model",
    chosen: false,
    accountIsolation: true,
    oneWindowPerSite: false,
    literalSingleWindow: false,
    modelsShareSiteWindow: false,
    parallelAccountsPerSite: true,
    parallelSites: true,
    persistentProfiles: true,
    cookieCopying: false,
    verdict: "rejected by the owner window model: up to 40 account windows (and a tab per model) is exactly the sprawl and memory cost this design removes"
  })
])

// --- Account/window identity and labels -------------------------------------

function slotOf(account) {
  const slot = account?.slot ?? account?.index
  return Number.isInteger(slot) && slot >= 1 && slot <= MAX_ACCOUNTS_PER_SITE
    ? slot : null
}
function siteIdOf(value) {
  const site = typeof value === "string" ? value : value?.site ?? value?.siteId
  return typeof site === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(site)
    ? site : null
}
// Bidi/zero-width/format controls have no place in a display
// label: overrides and isolates reorder the rendered title, and
// zero-width/soft-hyphen/BOM characters make two different labels
// look identical. Refused, never stripped-and-echoed.
const LABEL_FORBIDDEN = /[@=;<>\\/"'`\u0000-\u001f\u007f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/
// Checked against the raw label too: whitespace collapsing would
// otherwise erase a BOM (JS \s matches U+FEFF) before the check.
const LABEL_FORMAT = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/
// Display label only: bounded, and an email/cookie/URL-shaped label
// is refused and shown as "Account N" instead of being echoed.
export function safeAccountLabel(label, slot = 1) {
  const fallback = `Account ${Number.isInteger(slot) && slot >= 1 ? slot : 1}`
  if (typeof label !== "string" || LABEL_FORMAT.test(label))
    return fallback
  const cleaned = label.trim().replace(/\s+/g, " ")
  if (!cleaned || cleaned.length > 40
    || LABEL_FORBIDDEN.test(cleaned)
    || cleaned.includes("://")) return fallback
  return cleaned
}
function siteLabelOf(account, site) {
  const raw = account?.siteLabel
  if (typeof raw !== "string" || LABEL_FORMAT.test(raw)) return site
  const cleaned = raw.trim().replace(/\s+/g, " ").slice(0, 40)
  return cleaned && !LABEL_FORBIDDEN.test(cleaned)
    && !cleaned.includes("://") ? cleaned : site
}
// Normalise one account descriptor from either registry shape
// ({id, slot, isActive}) or projection shape ({accountId, index,
// active}). Profile IDs/paths/emails/cookies are never carried.
export function normalizeWindowAccount(account) {
  const site = siteIdOf(account)
  const slot = slotOf(account)
  const accountId = account?.accountId ?? account?.id
  if (!site || !slot || typeof accountId !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(accountId))
    throw fail("ONE_BROWSER_ACCOUNT_INVALID",
      "a site, a slot from 1 to 5 and a stable account ID are required")
  return Object.freeze({
    site,
    siteLabel: siteLabelOf(account, site),
    accountId,
    slot,
    label: safeAccountLabel(account?.label, slot),
    enabled: account?.enabled !== false,
    active: account?.isActive === true || account?.active === true
  })
}
// The label a human sees for the open site window. The slot is
// always shown, so even duplicate labels stay unambiguous.
export function siteWindowTitle(account) {
  const a = normalizeWindowAccount(account)
  return `MaxRouter · ${a.siteLabel} · ${a.label} · account ${a.slot} of ${MAX_ACCOUNTS_PER_SITE}`
}
const escapeHtml = (text) => text.replace(/[&<>"']/g, (ch) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[ch]))
// First tab of the site window: a static local account card. It is
// how the window is labelled — site tabs keep the site's own title
// (MaxRouter never rewrites document.title on a website tab, which
// the site would overwrite and which would tamper with the page).
// The card loads no network content and holds no cookies; closing
// it does not close the account, and it is recreated on the next
// open/switch of the site window, never mid-turn.
export function accountCard(account) {
  const a = normalizeWindowAccount(account)
  const title = siteWindowTitle(a)
  const lines = [
    title,
    `This window is ${a.siteLabel}, account ${a.slot} (${a.label}).`,
    "All models for this site are inside this window; switch models with the site picker in the site tab.",
    "Other accounts of this site stay closed until you switch to them; switching closes this window first.",
    "Do not sign in to a different account in this window; use Add account / Switch account instead."
  ]
  return Object.freeze({
    title,
    lines: Object.freeze(lines),
    html: `<!doctype html><title>${escapeHtml(title)}</title>`
      + lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")
  })
}
// Tab order inside a site window: card first, then the reused site
// tab (anchor/catalogue/chat), then justified parallel tabs.
export const SITE_TAB_ORDER = Object.freeze(
  ["account-card", "site", "catalogue", "conversation", "probe", "sign-in"])

// --- Resource budget ----------------------------------------------------------

function boundedInt(value, fallback, min, max, name) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max)
    throw fail("ONE_BROWSER_BUDGET_INVALID",
      `${name} must be an integer from ${min} to ${max}`)
  return value
}
export function normalizeBudget(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw fail("ONE_BROWSER_BUDGET_INVALID", "a budget object is required")
  const budget = {
    maxOpenSiteWindows: boundedInt(input.maxOpenSiteWindows,
      DEFAULT_MAX_OPEN_SITE_WINDOWS, 1, HARD_MAX_OPEN_SITE_WINDOWS,
      "maxOpenSiteWindows"),
    maxTabsPerSite: boundedInt(input.maxTabsPerSite,
      DEFAULT_MAX_TABS_PER_SITE, 2, HARD_MAX_TABS_PER_SITE, "maxTabsPerSite"),
    maxTotalTabs: boundedInt(input.maxTotalTabs,
      DEFAULT_MAX_TOTAL_TABS, 2, HARD_MAX_TOTAL_TABS, "maxTotalTabs"),
    maxParallelTabsPerSite: boundedInt(input.maxParallelTabsPerSite,
      MAX_PARALLEL_TABS_PER_SITE, 0, MAX_PARALLEL_TABS_PER_SITE,
      "maxParallelTabsPerSite"),
    conversationIdleMs: boundedInt(input.conversationIdleMs,
      DEFAULT_CONVERSATION_IDLE_MS, 60_000, 86_400_000, "conversationIdleMs"),
    siteWindowIdleMs: boundedInt(input.siteWindowIdleMs,
      SITE_WINDOW_IDLE_MS, 60_000, 86_400_000, "siteWindowIdleMs")
  }
  // The per-site tab cap must leave room for card + site tab, and
  // parallel tabs can never exceed the tabs that could hold them.
  if (budget.maxParallelTabsPerSite > budget.maxTabsPerSite - 2)
    budget.maxParallelTabsPerSite = budget.maxTabsPerSite - 2
  if (budget.maxTotalTabs < budget.maxTabsPerSite)
    throw fail("ONE_BROWSER_BUDGET_INVALID",
      "maxTotalTabs must be at least maxTabsPerSite so one full site window fits")
  return Object.freeze(budget)
}

const TAB_KINDS = new Set([...SITE_TAB_ORDER, "warm", "unmanaged"])
function countTabs(tabs) {
  const counts = { card: 0, site: 0, catalogue: 0, conversation: 0,
    probe: 0, signIn: 0, warm: 0, unmanaged: 0, total: 0, parallel: 0 }
  for (const tab of tabs ?? []) {
    const kind = typeof tab === "string" ? tab : tab?.kind
    // An unrecognised tab still occupies the window: count it as
    // unmanaged instead of vanishing it from every budget total.
    if (!TAB_KINDS.has(kind)) { counts.total++; counts.unmanaged++; continue }
    counts.total++
    if (kind === "account-card") counts.card++
    else if (kind === "sign-in") counts.signIn++
    else counts[kind]++
  }
  counts.parallel = counts.conversation + counts.probe + counts.warm
  return counts
}
// Memory guidance: a labelled estimate band from tab counts, or a
// caller-measured RSS passed through with threshold guidance. The
// estimate is a planning range (site pages vary widely), never a
// measurement and never shown as one.
export function memoryGuidance({ tabs = [], openSiteWindows = 0,
  measuredBytes = null } = {}) {
  if (!Number.isInteger(openSiteWindows) || openSiteWindows < 0)
    openSiteWindows = 0
  const counts = countTabs(tabs)
  const siteTabs = counts.total - counts.card - counts.unmanaged
  const estimateLowMb = openSiteWindows === 0 ? 0
    : 220 * openSiteWindows + 40 * siteTabs + 15 * counts.card
  const estimateHighMb = openSiteWindows === 0 ? 0
    : 420 * openSiteWindows + 220 * siteTabs + 40 * counts.card
  const band = estimateHighMb <= 900 ? "light"
    : estimateHighMb <= 2_048 ? "moderate" : "heavy"
  const measured = Number.isFinite(measuredBytes) && measuredBytes >= 0
    ? Math.round(measuredBytes) : null
  return Object.freeze({
    estimate: Object.freeze({ lowMb: estimateLowMb, highMb: estimateHighMb,
      band, measured: false }),
    measuredBytes: measured,
    level: measured === null ? "unmeasured"
      : measured > MEMORY_HEAVY_BYTES ? "heavy"
      : measured > MEMORY_WARN_BYTES ? "warn" : "ok",
    guidance: measured !== null && measured > MEMORY_WARN_BYTES
      ? "close idle site windows or lower maxOpenSiteWindows/maxTabsPerSite; busy, uncertain and challenge tabs are never closed for memory"
      : "one window per site, reused site tab, idle windows closed; raise the budget only if the machine has memory to spare"
  })
}

// --- Tab planning inside one site window --------------------------------------

// Default reuse decisions. `need` names why a tab is wanted; a
// parallel tab is granted only for a truly-needed reason and only
// within budget. Model switching NEVER opens a tab.
export const PARALLEL_TAB_REASONS = Object.freeze([
  "live-conversation-must-stay-open",
  "catalogue-would-disturb-conversation",
  "explicit-parallel-model-test",
  "sign-in"
])
export function planSiteTab({ need, tabs = [], budget: budgetInput,
  totalTabsAcrossSites = null } = {}) {
  const budget = normalizeBudget(budgetInput)
  const counts = countTabs(tabs)
  const refuse = (code, detail) => Object.freeze({
    action: "refuse", code, detail, opensTab: false, counts: Object.freeze(counts)
  })
  if (need === "switch-model" || need === "chat" || need === "discover-models") {
    // Opening the site tab is still opening a tab: it must fit the
    // per-site and total caps (unmanaged tabs count), never plan
    // past them just because no site tab exists yet.
    if (counts.site === 0 && counts.total >= budget.maxTabsPerSite)
      return refuse("ONE_BROWSER_TAB_BUDGET",
        `this site window is capped at ${budget.maxTabsPerSite} tabs (unmanaged tabs count and are never closed or adopted)`)
    if (counts.site === 0 && totalTabsAcrossSites !== null
      && (!Number.isInteger(totalTabsAcrossSites)
        || totalTabsAcrossSites < 0
        || totalTabsAcrossSites >= budget.maxTotalTabs))
      return refuse("ONE_BROWSER_TAB_BUDGET",
        `managed tabs across all site windows are capped at ${budget.maxTotalTabs}`)
    // Catalogue discovery reuses the site tab unless it holds a
    // conversation; that case is the dedicated-catalogue need below.
    return Object.freeze({
      action: counts.site > 0 ? "reuse-site-tab" : "open-site-tab",
      opensTab: counts.site === 0,
      kind: "site",
      detail: need === "switch-model"
        ? "models switch with the site picker inside the one site window; never a tab or window per model"
        : "the reused site tab serves this by default; no parallel tab is opened",
      counts: Object.freeze(counts)
    })
  }
  if (!PARALLEL_TAB_REASONS.includes(need))
    return refuse("ONE_BROWSER_TAB_NOT_JUSTIFIED",
      "a parallel tab needs a truly-needed reason: " + PARALLEL_TAB_REASONS.join(", "))
  const kind = need === "catalogue-would-disturb-conversation" ? "catalogue"
    : need === "explicit-parallel-model-test" ? "probe"
    : need === "sign-in" ? "sign-in" : "conversation"
  if (kind === "catalogue" && counts.catalogue >= 1)
    return Object.freeze({ action: "reuse-catalogue-tab", opensTab: false,
      kind, detail: "exactly one dedicated catalogue tab per site window; duplicates are never opened",
      counts: Object.freeze(counts) })
  if (kind === "sign-in" && counts.signIn >= 1)
    return Object.freeze({ action: "reuse-sign-in-tab", opensTab: false,
      kind, detail: "exactly one sign-in tab per site window; duplicates are never opened",
      counts: Object.freeze(counts) })
  if (counts.parallel >= budget.maxParallelTabsPerSite
    && kind !== "catalogue" && kind !== "sign-in")
    return refuse("ONE_BROWSER_TAB_BUDGET",
      `parallel tabs in this site window are capped at ${budget.maxParallelTabsPerSite}; finish or close one first`)
  if (counts.total >= budget.maxTabsPerSite)
    return refuse("ONE_BROWSER_TAB_BUDGET",
      `this site window is capped at ${budget.maxTabsPerSite} tabs (unmanaged tabs count and are never closed or adopted)`)
  if (totalTabsAcrossSites !== null
    && (!Number.isInteger(totalTabsAcrossSites) || totalTabsAcrossSites < 0
      || totalTabsAcrossSites >= budget.maxTotalTabs))
    return refuse("ONE_BROWSER_TAB_BUDGET",
      `managed tabs across all site windows are capped at ${budget.maxTotalTabs}`)
  return Object.freeze({ action: "open-parallel-tab", opensTab: true, kind,
    reason: need, counts: Object.freeze(counts) })
}

// --- Opening a site window under the concurrent-window budget -----------------

const LIVE_FLAGS = ["busy", "awaitingTool", "uncertain", "challenge",
  "paused", "queued", "draftUnsent"]
export function liveBlockers(activity = {}) {
  return LIVE_FLAGS.filter((flag) => activity?.[flag] === true
    || (typeof activity?.[flag] === "number" && activity[flag] > 0))
}
// Decide opening `site` when other site windows are open. Reuse if
// already open; open if under the concurrent cap; otherwise evict
// the least-recently-used IDLE site window (close it, profile and
// sign-in stay on disk) or refuse precisely if every open window
// is live. Eviction never touches a live window and never fails
// work over to another site/account.
export function planOpenSiteWindow({ site, openWindows = [],
  budget: budgetInput } = {}) {
  const budget = normalizeBudget(budgetInput)
  const target = siteIdOf(site)
  if (!target) throw fail("ONE_BROWSER_ACCOUNT_INVALID", "a site is required")
  const open = openWindows.map((window) => ({
    site: siteIdOf(window),
    lastUsedAt: Number.isFinite(window?.lastUsedAt) ? window.lastUsedAt : 0,
    blockers: liveBlockers(window?.activity)
  })).filter((window) => window.site)
  if (new Set(open.map((w) => w.site)).size !== open.length)
    throw fail("ONE_BROWSER_WINDOW_DUPLICATE",
      "two windows for one site violate the one-window-per-site model")
  if (open.some((window) => window.site === target))
    return Object.freeze({ action: "reuse-site-window", site: target,
      opensWindow: false, evict: null })
  if (open.length < budget.maxOpenSiteWindows)
    return Object.freeze({ action: "open-site-window", site: target,
      opensWindow: true, evict: null })
  const idle = open.filter((window) => window.blockers.length === 0)
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
  // Already over the cap (budget lowered, windows opened outside
  // the plan): evicting one and opening another would stay over
  // the cap forever. Evict enough idle windows to land at the cap,
  // or refuse precisely when live windows make that impossible.
  const evictionsNeeded = open.length - budget.maxOpenSiteWindows + 1
  if (idle.length < evictionsNeeded)
    return Object.freeze({ action: "refuse", site: target, opensWindow: false,
      evict: null, code: "ONE_BROWSER_WINDOW_BUDGET",
      detail: `all ${budget.maxOpenSiteWindows} open site windows are busy, awaiting a tool, uncertain or in a challenge; nothing was closed and no work was moved` })
  const evictAll = idle.slice(0, evictionsNeeded).map((w) => w.site)
  return Object.freeze({ action: "evict-idle-then-open", site: target,
    opensWindow: true, evict: evictAll[0],
    evictAll: Object.freeze(evictAll),
    detail: `closing the idle ${evictAll.join(", ")} window(s) first (profiles and sign-ins stay on disk) keeps at most ${budget.maxOpenSiteWindows} site windows open` })
}

// --- Account switching inside one site slot -----------------------------------

// Switching the active account of ONE site. Other site windows are
// untouched. Live work blocks the switch precisely; completed
// conversations require explicit confirmation because closing the
// window ends their live tabs (sign-in and profile persist; return
// starts from host history/checkpoint, never a resurrected tab and
// never copied cookies). A chat/discovery request for a non-open
// account never auto-switches: it must come through here explicitly.
export function planAccountSwitch({ current = null, target, activity = {},
  confirmed = false, purpose = "chat" } = {}) {
  const to = normalizeWindowAccount(target)
  if (!["chat", "discover-models", "connect", "sign-in"].includes(purpose))
    throw fail("ONE_BROWSER_SWITCH_INVALID", "unknown switch purpose")
  if (!to.enabled && purpose !== "connect" && purpose !== "sign-in")
    return Object.freeze({ action: "refuse", code: "ONE_BROWSER_ACCOUNT_DISABLED",
      detail: `${to.label} is disabled on ${to.siteLabel}; enable it before switching to it`,
      from: null, to })
  if (!current)
    return Object.freeze({ action: "open", from: null, to,
      title: siteWindowTitle(to),
      steps: Object.freeze(["open-target-profile-window", "open-account-card-tab",
        "open-or-reuse-site-tab", "verify-site-and-account-label-before-dispatch"]) })
  const from = normalizeWindowAccount(current)
  if (from.site !== to.site)
    throw fail("ONE_BROWSER_SWITCH_INVALID",
      "an account switch stays inside one site slot; opening another site is planOpenSiteWindow")
  if (from.accountId === to.accountId)
    return Object.freeze({ action: "already-open", from, to,
      title: siteWindowTitle(to),
      detail: `${to.siteLabel} already shows ${to.label} (account ${to.slot}); the site window is reused, nothing is reopened` })
  const blockers = liveBlockers(activity)
  if (blockers.length)
    return Object.freeze({ action: "refuse", code: "ONE_BROWSER_SWITCH_BLOCKED",
      blockers: Object.freeze(blockers), from, to,
      detail: `${from.label} on ${from.siteLabel} has live work (${blockers.join(", ")}); the window was not closed, nothing was resent and no other account was substituted — finish or handle it, then switch explicitly` })
  const completed = Number.isInteger(activity?.completedConversations)
    && activity.completedConversations > 0 ? activity.completedConversations : 0
  if (completed > 0 && confirmed !== true)
    return Object.freeze({ action: "confirm-required", from, to,
      completedConversations: completed,
      detail: `switching ${to.siteLabel} from ${from.label} to ${to.label} closes this site window and ends ${completed} completed conversation tab(s); sign-ins and profiles stay on disk, and returning starts from host history, not the old tab. Confirm to switch.` })
  return Object.freeze({ action: "switch", from, to,
    title: siteWindowTitle(to), completedConversations: completed,
    steps: Object.freeze([
      "stop-accepting-new-work-for-current-account",
      "close-warm-catalogue-and-conversation-tabs",
      "close-current-account-window",
      "verify-profile-closed",
      "open-target-profile-window",
      "open-account-card-tab",
      "open-or-reuse-site-tab",
      "verify-site-and-account-label-before-dispatch"
    ]),
    guarantees: Object.freeze({
      cookieCopying: false, automaticRetry: false, failover: false,
      otherSiteWindowsTouched: false,
      launchFailure: "reported precisely; the previous account is not auto-reopened and no other account is substituted — switch back explicitly if wanted"
    }) })
}

// --- Idle cleanup planning ------------------------------------------------------

// Given tab descriptors ({kind, lastUsedAt, activity}) and the site
// window's last activity, plan closures in order. Live and
// unmanaged tabs are never planned for closure. When only the card
// (and an idle site tab) remain past the window idle bound, the
// whole site window closes; the profile/sign-in persist on disk.
export function planIdleCleanup({ tabs = [], now, windowLastUsedAt = null,
  windowActivity = {}, budget: budgetInput } = {}) {
  const budget = normalizeBudget(budgetInput)
  if (!Number.isFinite(now))
    throw fail("ONE_BROWSER_BUDGET_INVALID", "a finite now is required")
  const idleFor = (tab) => Number.isFinite(tab?.lastUsedAt)
    ? now - tab.lastUsedAt : 0
  const close = []
  const keep = []
  for (const tab of tabs) {
    const kind = tab?.kind
    const live = liveBlockers(tab?.activity).length > 0
    const bound = kind === "warm" || kind === "probe" ? WARM_TAB_IDLE_MS
      : kind === "catalogue" ? CATALOGUE_TAB_IDLE_MS
      : kind === "conversation" ? budget.conversationIdleMs : null
    if (!live && bound !== null && idleFor(tab) >= bound)
      close.push(Object.freeze({ kind, reason: `${kind}-idle` }))
    else keep.push(kind)
  }
  const windowBlockers = liveBlockers(windowActivity)
  const closeWindow = windowBlockers.length === 0
    && Number.isFinite(windowLastUsedAt)
    && now - windowLastUsedAt >= budget.siteWindowIdleMs
    && keep.every((kind) => kind === "account-card" || kind === "site"
      || kind === "unmanaged")
    && !keep.includes("unmanaged")
  return Object.freeze({
    closeTabs: Object.freeze(close),
    closeWindow,
    keepTabs: Object.freeze(keep),
    reaperIntervalMs: REAPER_INTERVAL_MS,
    detail: closeWindow
      ? "the idle site window closes; its profile and sign-in stay on disk and reopen on next use"
      : "live, uncertain, challenge and unmanaged tabs are never idle-closed"
  })
}

// --- Doctor / status projection -------------------------------------------------

// Sanitised one-browser status for doctor (offline: openWindows
// omitted, state reported unknown, nothing invented) and host/MCP
// status (live counts). Labels, slots and counts only — never a
// profile ID/path, email, cookie value or private URL.
export function oneBrowserStatus({ accounts = [], openWindows = null,
  budget: budgetInput, measuredBytes = null, switchQueueLength = 0 } = {}) {
  const budget = normalizeBudget(budgetInput)
  const projected = accounts.map((account) => normalizeWindowAccount(account))
  const bySite = new Map()
  for (const account of projected) {
    if (!bySite.has(account.site)) bySite.set(account.site, [])
    bySite.get(account.site).push(account)
  }
  for (const [site, list] of bySite)
    if (list.length > MAX_ACCOUNTS_PER_SITE)
      throw fail("ONE_BROWSER_ACCOUNT_INVALID",
        `${site} holds more than ${MAX_ACCOUNTS_PER_SITE} accounts`)
  const warnings = []
  for (const [site, list] of bySite) {
    const labels = list.map((a) => a.label.toLowerCase())
    if (new Set(labels).size !== labels.length)
      warnings.push(`${site}: duplicate account labels; the slot number in every window title and status line tells them apart — rename one for clarity`)
    const slots = list.map((a) => a.slot)
    if (new Set(slots).size !== slots.length)
      warnings.push(`${site}: duplicate account slots; slot numbers no longer tell these accounts apart`)
    if (list.filter((a) => a.active).length > 1)
      warnings.push(`${site}: more than one account is marked active; only the active account window may be open`)
    const ids = list.map((a) => a.accountId)
    if (new Set(ids).size !== ids.length)
      warnings.push(`${site}: duplicate account IDs in the projection`)
  }
  const live = Array.isArray(openWindows)
  const windows = live ? openWindows.map((window) => {
    const account = normalizeWindowAccount(window?.account ?? window)
    const counts = countTabs(window?.tabs)
    return { account, counts,
      blockers: liveBlockers(window?.activity),
      lastUsedAt: Number.isFinite(window?.lastUsedAt) ? window.lastUsedAt : null }
  }) : []
  if (live && new Set(windows.map((w) => w.account.site)).size !== windows.length)
    warnings.push("more than one window is open for a site; the one-window-per-site model is violated")
  if (live && windows.length > budget.maxOpenSiteWindows)
    warnings.push(`${windows.length} site windows are open, over the budget of ${budget.maxOpenSiteWindows}; idle windows close first, live windows are never closed for budget`)
  const allTabs = live ? openWindows.flatMap((w) => w?.tabs ?? []) : []
  const totalCounts = countTabs(allTabs)
  if (live && totalCounts.total > budget.maxTotalTabs)
    warnings.push(`${totalCounts.total} tabs are open, over the total budget of ${budget.maxTotalTabs}; unmanaged tabs count, are never closed or adopted, and block new managed tabs`)
  for (const window of windows) {
    if (window.counts.catalogue > 1)
      warnings.push(`${window.account.site}: duplicate catalogue tabs; exactly one dedicated catalogue tab per site window is allowed`)
    if (window.counts.total > budget.maxTabsPerSite)
      warnings.push(`${window.account.site}: ${window.counts.total} tabs in the site window, over the per-site budget of ${budget.maxTabsPerSite}`)
    if (window.counts.card === 0)
      warnings.push(`${window.account.site}: the account card tab is missing, so the window is unlabelled; it is recreated on next open/switch, never mid-turn`)
  }
  // An open window whose account is absent from the registry
  // projection must still appear (with a warning), never vanish
  // from sites[] while inflating the window/tab totals.
  if (live) for (const window of windows) {
    if (!bySite.has(window.account.site)) {
      bySite.set(window.account.site, [window.account])
      warnings.push(`${window.account.site}: an open window's account is missing from the account projection`)
    } else if (!bySite.get(window.account.site)
      .some((a) => a.accountId === window.account.accountId)) {
      bySite.get(window.account.site).push(window.account)
      warnings.push(`${window.account.site}: the open window's account is missing from the account projection`)
    }
  }
  const queue = Number.isInteger(switchQueueLength)
    ? Math.min(Math.max(switchQueueLength, 0), MAX_SWITCH_QUEUE) : 0
  return Object.freeze({
    mode: ONE_BROWSER_MODE,
    state: live ? "live" : "unknown-offline",
    budget,
    maxAccountsPerSite: MAX_ACCOUNTS_PER_SITE,
    sites: Object.freeze([...bySite.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([site, list]) => {
        const window = windows.find((w) => w.account.site === site) ?? null
        return Object.freeze({
          site,
          siteLabel: list[0]?.siteLabel ?? site,
          accounts: Object.freeze(list.slice().sort((a, b) => a.slot - b.slot)
            .map((account) => Object.freeze({
              accountId: account.accountId, label: account.label,
              slot: account.slot, enabled: account.enabled,
              active: account.active,
              open: live ? window?.account.accountId === account.accountId : null
            }))),
          window: live ? (window ? Object.freeze({
            title: siteWindowTitle(window.account),
            accountId: window.account.accountId,
            label: window.account.label, slot: window.account.slot,
            tabs: Object.freeze(window.counts),
            catalogueTabs: window.counts.catalogue,
            blockers: Object.freeze(window.blockers),
            lastUsedAt: window.lastUsedAt
          }) : null) : null
        })
      })),
    openSiteWindows: live ? windows.length : null,
    totalTabs: live ? totalCounts.total : null,
    switchQueueLength: queue,
    idle: Object.freeze({
      warmTabMs: WARM_TAB_IDLE_MS, catalogueTabMs: CATALOGUE_TAB_IDLE_MS,
      conversationMs: budget.conversationIdleMs,
      siteWindowMs: budget.siteWindowIdleMs,
      reaperIntervalMs: REAPER_INTERVAL_MS
    }),
    memory: memoryGuidance({ tabs: allTabs,
      openSiteWindows: live ? windows.length : 0, measuredBytes }),
    warnings: Object.freeze(warnings)
  })
}
