// One-browser window/tab manager (lane A).
//
// Owner model, exactly: ONE visible browser window total. Inside it,
// ONE tab per site (per active account): one Arena tab, one Duck.ai
// tab, one Gemma tab, and so on. Every model of a site is selected by
// switching inside that site tab — never a window per model and never
// a tab per model. Conversations and subagents queue serially on the
// site tab by default; an extra tab exists only for explicitly
// parallel work, is labeled, counts against a hard cap, and closes
// when its lease ends. Model discovery uses ONE shared catalogue tab
// for all sites (relabeled per site/account), never a catalogue tab
// per site and never a tab holding a conversation (AGENTS.md).
//
// Why one window forces one active account per site: measured on the
// bundled Chromium (headless fixture, blank pages only), every page
// of one persistent context shares one windowId, while a second
// browser context — the only way Chrome isolates a second account's
// cookies for the same origin — always opens a second window
// (Target.createTarget with newWindow:false does not merge it). So
// "one window" and "two accounts of one site signed in at once"
// cannot both hold in Chrome. This manager therefore never pretends:
// the first account to use a site claims that site's cookie jar in
// the single profile, a different account of the same site fails
// precisely (BROWSER_WINDOW_ACCOUNT_JAR_CONFLICT, no tab created, the
// existing tab untouched), and changing account is an explicit,
// checkpoint-gated switchAccount() after which the caller performs
// the manual sign-out/sign-in (or own-site cookie re-entry) in the
// site tab and must confirm the session before discovery or chat.
// Different sites under different accounts coexist as tabs freely.
// The manager itself never reads, moves or stores cookies.
//
// Resource discipline (light CPU/RAM): the browser launches lazily on
// the first tab request and single-flight; tabs open lazily per site;
// normal work never focuses or un-minimizes the window (minimized /
// background operation), only a challenge or an explicit focus
// surfaces it — restoring window state first, because bringToFront
// alone does not un-minimize (measured). Idle tabs suspend (close)
// only after their checkpoint hook returns a checkpoint ID; a tab
// holding a conversation with no successful checkpoint is kept. At
// the hard tab cap, admission first tries to suspend the oldest
// idle-expired tab under the same checkpoint gate (recently used
// tabs are kept for reuse), otherwise requests queue FIFO
// (fair per contended resource: a request reusing an idle site tab
// is not blocked behind one waiting for a tab slot, and no later
// request may take a tab/slot an earlier queued request waits for).
//
// Closed browser honesty: a closed window cannot drive the UI.
// Closing it invalidates every lease (assertLive throws
// BROWSER_WINDOW_CLOSED; nothing is silently replayed). Queued work
// auto-reopens exactly one window and proceeds; suspended
// conversations stay as checkpoint descriptors and reopen lazily on
// their next request, flagged resumedFromCheckpoint — the manager
// reopens a labeled site tab only, it never resurrects a website
// thread; the caller reconciles history against the hash-only
// checkpoint (checkpoint.mjs verifyResume) before sending anything.
// With no pending work the browser stays closed until the next
// request, so an idle MaxRouter holds no window at all.
//
// Limits stated plainly: a website popup (for example a Google
// sign-in popup) is created by the site, not by this manager; such
// unmanaged tabs/windows are counted against the cap and reported in
// snapshot(), never adopted and never closed by the manager. Tab
// labels are applied as document.title and re-asserted on acquire,
// model switch and challenge surfacing; a site SPA may overwrite its
// title between those moments. A minimized/background tab may have
// its timers throttled by Chrome; generation is server-side, but
// polling cadence in a hidden tab is not guaranteed.
//
// Wiring notes (runtime integration, deliberately not done here so
// parallel lanes do not collide in runtime.mjs):
// - One shared WindowManager per process replaces the per-profile
//   launchPersistentContext in BrowserRuntime.context(): the host is
//   playwrightWindowHost({ launchPersistentContext:
//   chromium.launchPersistentContext, profileDir }) over ONE shared
//   profile directory. That is a profile migration: today's
//   per-site/per-account profile directories (and their sign-ins)
//   cannot be merged into one jar automatically; existing profiles
//   stay untouched until an explicit migration/reconnect decision.
// - ConversationPool page supply becomes acquire({ siteId,
//   accountSlot, modelLabel, conversationKey, checkpoint }) for the
//   serial site tab, parallel:true only for the bounded probe lanes;
//   pool maximums then sit under this manager's global tab cap.
// - discoverCatalogue() replaces cataloguePages with
//   acquireCatalogue(); the anchor/catalogue/conversation tab trio
//   collapses to site tab + shared catalogue tab.
// - stall.mjs pauseForChallenge surfaces via surfaceForChallenge()
//   instead of page.bringToFront() alone.
// - options.mjs validateOptions needs allowlisted maxTabs /
//   windowIdleMs entries before these become user options; until
//   then the defaults below apply.
import { createHash } from "node:crypto"
import { siteById } from "./sites.mjs"
import { normalizeAccountSlot } from "./account-routing.mjs"

export const DEFAULT_MAX_TABS = 10
export const MAX_TABS_CEILING = 32
export const DEFAULT_QUEUE_MAXIMUM = 32
export const DEFAULT_WINDOW_IDLE_MS = 10 * 60_000
const MAX_LABEL_LENGTH = 80
const CONVERSATION_KEY = /^[A-Za-z0-9._:-]{1,256}$/
const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\u200e\u200f]/

const fail = (code, detail) => new Error(`${code}: ${detail}`)
// W2: no host/tab/checkpoint await may wedge the serial admission
// chain or dispose forever.
async function bounded(promise, ms, fallback) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
    ])
  } finally { clearTimeout(timer) }
}
const digest16 = (text) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16)

function cleanModelLabel(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string" || CONTROL.test(value) || !value.trim()
    || value.trim().length > 512)
    throw fail("INVALID_WINDOW_TAB_REQUEST",
      "modelLabel must be a bounded single-line label")
  return value.trim()
}

// "Arena · work · Model X" — site, account, model, in that order, so
// the owner can tell every tab apart at a glance. Bounded to 80
// characters by truncating the model part, never the site/account.
export function tabLabel({ siteId, accountSlot = "default", modelLabel = null, kind = "site" } = {}) {
  const site = siteById(siteId)
  const account = normalizeAccountSlot(accountSlot)
  const model = cleanModelLabel(modelLabel)
  const suffix = kind === "catalogue" ? "catalogue"
    : kind === "parallel" ? "parallel" : null
  const head = `${site.label} · ${account}`
  const tail = [model, suffix].filter(Boolean).join(" · ")
  const label = tail ? `${head} · ${tail}` : head
  if (label.length <= MAX_LABEL_LENGTH) return label
  const room = MAX_LABEL_LENGTH - head.length - 3
  return room > 8 ? `${head} · ${tail.slice(0, room - 1)}…`
    : label.slice(0, MAX_LABEL_LENGTH - 1) + "…"
}

function validateRequest(input, kind) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw fail("INVALID_WINDOW_TAB_REQUEST", "a tab request object is required")
  const site = siteById(input.siteId)
  const accountSlot = normalizeAccountSlot(input.accountSlot ?? "default")
  const modelLabel = cleanModelLabel(input.modelLabel)
  const conversationKey = input.conversationKey ?? null
  if (conversationKey !== null
    && (typeof conversationKey !== "string" || !CONVERSATION_KEY.test(conversationKey)))
    throw fail("INVALID_WINDOW_TAB_REQUEST",
      "conversationKey must be a bounded opaque token")
  if (input.checkpoint !== undefined && typeof input.checkpoint !== "function")
    throw fail("INVALID_WINDOW_TAB_REQUEST", "checkpoint must be a function")
  if (input.queueTimeoutMs !== undefined
    && (!Number.isInteger(input.queueTimeoutMs)
      || input.queueTimeoutMs < 1 || input.queueTimeoutMs > 3_600_000))
    throw fail("INVALID_WINDOW_TAB_REQUEST", "queueTimeoutMs out of bounds")
  return {
    kind, siteId: site.id, accountSlot, modelLabel, conversationKey,
    parallel: kind === "parallel",
    checkpoint: input.checkpoint ?? null,
    signal: input.signal ?? null,
    queueTimeoutMs: input.queueTimeoutMs ?? 300_000
  }
}

const siteTabKey = (siteId, accountSlot) => `site\0${siteId}\0${accountSlot}`
const CATALOGUE_KEY = "catalogue"

export class WindowManager {
  #host
  #clock
  #maxTabs
  #queueMaximum
  #idleMs
  #window = null
  #launching = null
  #windowState = "closed"
  #startMinimized
  #tabs = new Map() // key -> record
  #unmanaged = new Set()
  #queue = []
  #jarOwner = new Map() // siteId -> accountSlot (the active account)
  #resumable = new Map() // descriptor key -> descriptor
  #chain = Promise.resolve()
  #seq = 0
  #parallelSeq = 0
  #disposed = false

  constructor({ host, maxTabs = DEFAULT_MAX_TABS, queueMaximum = DEFAULT_QUEUE_MAXIMUM,
    idleMs = DEFAULT_WINDOW_IDLE_MS, clock = Date.now, startMinimized = false } = {}) {
    if (!host || typeof host.launch !== "function")
      throw fail("INVALID_WINDOW_MANAGER_OPTIONS", "a host with launch() is required")
    if (!Number.isInteger(maxTabs) || maxTabs < 1 || maxTabs > MAX_TABS_CEILING)
      throw fail("INVALID_WINDOW_MANAGER_OPTIONS",
        `maxTabs must be an integer between 1 and ${MAX_TABS_CEILING}`)
    if (!Number.isInteger(queueMaximum) || queueMaximum < 1 || queueMaximum > 128)
      throw fail("INVALID_WINDOW_MANAGER_OPTIONS", "queueMaximum out of bounds")
    if (!Number.isInteger(idleMs) || idleMs < 1_000 || idleMs > 86_400_000)
      throw fail("INVALID_WINDOW_MANAGER_OPTIONS", "idleMs out of bounds")
    if (typeof clock !== "function")
      throw fail("INVALID_WINDOW_MANAGER_OPTIONS", "clock must be a function")
    this.#host = host
    this.#maxTabs = maxTabs
    this.#queueMaximum = queueMaximum
    this.#idleMs = idleMs
    this.#clock = clock
    this.#startMinimized = startMinimized === true
  }

  // ---- public API --------------------------------------------------------

  // Default: the one site tab for (site, active account), leased
  // serially — concurrent conversations queue FIFO on it. With
  // parallel:true, a separate labeled tab under the same cap.
  acquire(input = {}) {
    try {
      return this.#enqueue(validateRequest(input, input?.parallel ? "parallel" : "site"))
    } catch (error) { return Promise.reject(error) }
  }

  // The one shared discovery tab. Serially leased, relabeled per
  // site/account, never a conversation tab.
  acquireCatalogue(input = {}) {
    try {
      return this.#enqueue(validateRequest(input, "catalogue"))
    } catch (error) { return Promise.reject(error) }
  }

  async minimize() {
    this.#startMinimized = true
    if (this.#window) {
      await this.#window.setState?.("minimized")
      this.#windowState = "minimized"
    }
    return { windowState: this.#windowState }
  }

  async focusWindow() {
    if (!this.#window) return { windowState: "closed", surfaced: false }
    await this.#window.focus?.()
    if (typeof this.#window.focus !== "function")
      await this.#window.setState?.("normal")
    this.#windowState = "normal"
    this.#startMinimized = false
    return { windowState: "normal", surfaced: true }
  }

  // A challenge (CAPTCHA/login) is the one moment normal background
  // operation ends: restore the single window, front the exact tab,
  // re-assert its label. Never navigates, never clicks, never solves.
  async surfaceForChallenge(leaseOrRef) {
    // H82-8: a released/stale lease must never front the tab a
    // successor lease now owns. A lease object is honoured only
    // while it is still the record's current lease; a plain
    // {siteId, accountSlot} ref keeps the lookup path.
    if (leaseOrRef?._record
        && (leaseOrRef.released
          || leaseOrRef._record.leasedBy !== leaseOrRef))
      throw fail("BROWSER_WINDOW_CLOSED",
        "this tab lease was released or superseded; it cannot surface a challenge on a tab another lease owns")
    const record = leaseOrRef?._record
      ?? this.#tabs.get(siteTabKey(leaseOrRef?.siteId, leaseOrRef?.accountSlot ?? "default"))
    if (!this.#window || !record || record.dead || record.tab.isClosed?.())
      throw fail("BROWSER_WINDOW_CLOSED",
        "the browser window is closed; it cannot surface a challenge or drive the UI")
    await this.focusWindow()
    await record.tab.bringToFront()
    await bounded(record.tab.setTitle?.(record.label), 2_000, null)
    return { surfaced: true, windowState: "normal", label: record.label }
  }

  // Idle sweep: suspend unleased tabs idle past idleMs, but only
  // after a successful checkpoint for tabs holding a conversation.
  async sweep() {
    return this.#serialize(async () => {
      const suspended = [], kept = []
      const now = this.#clock()
      for (const record of [...this.#tabs.values()]) {
        if (record.leasedBy || record.dead) continue
        if (now - record.lastUsedAt < this.#idleMs) continue
        const result = await this.#suspend(record)
        ;(result ? suspended : kept).push({
          kind: record.kind, siteId: record.siteId,
          accountSlot: record.accountSlot,
          checkpointId: result ?? null
        })
      }
      this.#pump()
      return { suspended, kept }
    })
  }

  // Explicitly close one site tab (caller decision). A registered
  // checkpoint hook that refuses keeps the tab and fails precisely.
  async closeTab({ siteId, accountSlot = "default" } = {}) {
    const site = siteById(siteId)
    const account = normalizeAccountSlot(accountSlot)
    return this.#serialize(async () => {
      const record = this.#tabs.get(siteTabKey(site.id, account))
      if (!record) return { closed: false }
      if (record.leasedBy)
        throw fail("BROWSER_WINDOW_TAB_BUSY",
          "the site tab is leased to active work; release it before closing")
      if (record.checkpoint) {
        const id = await bounded(record.checkpoint(), 10_000, null)
        if (!id) throw fail("BROWSER_WINDOW_CHECKPOINT_REQUIRED",
          "the tab's checkpoint did not complete; the tab was kept")
        this.#rememberResumable(record, id)
      }
      await this.#closeRecord(record)
      this.#pump()
      return { closed: true }
    })
  }

  // Explicit active-account change for one site. Checkpoint-gated
  // whenever another account currently owns the site's cookie jar;
  // closes that site's tabs. The caller then signs out/in (or
  // re-enters own-site cookies) manually and confirms the session —
  // this manager never touches cookies or credentials.
  async switchAccount(siteId, accountSlot, { checkpoint } = {}) {
    const site = siteById(siteId)
    const account = normalizeAccountSlot(accountSlot)
    return this.#serialize(async () => {
      const owner = this.#jarOwner.get(site.id)
      if (owner === account)
        return { siteId: site.id, accountSlot: account, alreadyActive: true }
      if (owner !== undefined) {
        const siteRecords = [...this.#tabs.values()]
          .filter((r) => r.siteId === site.id)
        if (siteRecords.some((r) => r.leasedBy))
          throw fail("BROWSER_WINDOW_ACCOUNT_BUSY",
            "work is active on this site under the current account; finish or checkpoint it before switching accounts")
        const id = typeof checkpoint === "function"
          ? await checkpoint({ siteId: site.id, from: owner, to: account }).catch(() => null)
          : null
        if (!id) throw fail("BROWSER_WINDOW_CHECKPOINT_REQUIRED",
          "switching the active account requires a completed checkpoint first; nothing was closed or switched")
        for (const record of siteRecords) {
          if (record.kind !== "catalogue") this.#rememberResumable(record, id)
          await this.#closeRecord(record)
        }
      }
      this.#jarOwner.set(site.id, account)
      this.#pump()
      return { siteId: site.id, accountSlot: account, alreadyActive: false }
    })
  }

  snapshot() {
    const now = this.#clock()
    const tabs = [...this.#tabs.values()].filter((r) => !r.dead).map((r) => ({
      siteId: r.siteId, accountSlot: r.accountSlot, modelLabel: r.modelLabel,
      kind: r.kind, label: r.label, leased: !!r.leasedBy,
      holdsConversation: r.holdsConversation,
      conversationDigest: r.conversationKey ? digest16(r.conversationKey) : null,
      idleMs: r.leasedBy ? 0 : Math.max(0, now - r.lastUsedAt)
    }))
    const unmanagedTabCount = [...this.#unmanaged]
      .filter((t) => !t.isClosed?.()).length
    return {
      windowState: this.#windowState,
      windowCount: this.#window ? 1 : 0,
      tabCount: tabs.length + unmanagedTabCount,
      managedTabCount: tabs.length,
      unmanagedTabCount,
      queuedCount: this.#queue.length,
      resumableCount: this.#resumable.size,
      maxTabs: this.#maxTabs,
      tabs
    }
  }

  async dispose() {
    if (this.#disposed) return
    this.#disposed = true
    const queued = this.#queue.splice(0)
    for (const waiter of queued)
      this.#settle(waiter, fail("BROWSER_WINDOW_CLOSED",
        "the window manager was disposed; queued work was not started"))
    const win = this.#window
    this.#window = null
    this.#windowState = "closed"
    for (const record of this.#tabs.values()) record.dead = true
    this.#tabs.clear()
    this.#unmanaged.clear()
    await bounded(win?.close?.(), 10_000, null)
  }

  // ---- queue + admission ---------------------------------------------------

  #enqueue(request) {
    if (this.#disposed)
      return Promise.reject(fail("BROWSER_WINDOW_CLOSED",
        "the window manager was disposed"))
    request.signal?.throwIfAborted()
    // Fast, precise refusal for the structural account conflict: no
    // queueing behind work that can never make this request valid.
    const owner = this.#jarOwner.get(request.siteId)
    if (owner !== undefined && owner !== request.accountSlot)
      return Promise.reject(this.#jarConflict(request, owner))
    // The bound counts every queued waiter, including ones that
    // look immediately admissible: admission is serialized, so a
    // burst of "would not wait" requests all queue behind the
    // first lease and previously bypassed the cap entirely.
    if (this.#queue.length >= this.#queueMaximum)
      return Promise.reject(fail("BROWSER_WINDOW_TAB_CAP",
        `the tab queue is full (${this.#queueMaximum}); nothing was opened`))
    return new Promise((resolve, reject) => {
      const waiter = { request, resolve, reject, settled: false, timer: null, onAbort: null }
      if (request.queueTimeoutMs !== null) {
        waiter.timer = setTimeout(() => {
          this.#removeWaiter(waiter)
          this.#settle(waiter, fail("BROWSER_WINDOW_QUEUE_TIMEOUT",
            "timed out waiting for a tab; nothing was opened or sent"))
        }, request.queueTimeoutMs)
        // Awaited bound: keep the timer ref'd. An unref'd bound lets the
        // event loop drain while this promise is still unsettled.
      }
      if (request.signal) {
        waiter.onAbort = () => {
          this.#removeWaiter(waiter)
          this.#settle(waiter, request.signal.reason
            ?? fail("BROWSER_WINDOW_QUEUE_ABORTED", "tab request aborted"))
        }
        request.signal.addEventListener("abort", waiter.onAbort, { once: true })
      }
      this.#queue.push(waiter)
      this.#pump()
    })
  }


  #jarConflict(request, owner) {
    return fail("BROWSER_WINDOW_ACCOUNT_JAR_CONFLICT",
      `${siteById(request.siteId).label} is active under account "${owner}" in the one browser window, and one window holds one cookie jar per site; account "${request.accountSlot}" was not opened and nothing was mixed. Switch the active account explicitly (checkpoint first) or finish under "${owner}".`)
  }

  #liveTabCount() {
    let count = 0
    for (const record of this.#tabs.values())
      if (!record.dead && !record.tab.isClosed?.()) count++
    for (const tab of this.#unmanaged) if (!tab.isClosed?.()) count++
    return count
  }

  #serialize(fn) {
    const run = this.#chain.then(fn, fn)
    this.#chain = run.catch(() => {})
    return run
  }

  #pump() {
    if (this.#disposed) return
    this.#serialize(() => this.#admitQueued()).catch(() => {})
  }

  // FIFO admission, fair per contended resource. Runs serialized, so
  // tab creation and checkpoint-gated eviction cannot race the cap.
  async #admitQueued() {
    const blockedOn = new Set()
    // One launch failure per admission pass: later new-tab waiters
    // get the same precise error without hammering the launcher,
    // while reuse waiters (no launch needed) still admit.
    let launchError = null
    for (const waiter of [...this.#queue]) {
      if (waiter.settled) continue
      if (this.#disposed) {
        this.#removeWaiter(waiter)
        this.#settle(waiter, fail("BROWSER_WINDOW_CLOSED",
          "the window manager was disposed; queued work was not started"))
        continue
      }
      const { request } = waiter
      if (request.signal?.aborted) {
        this.#removeWaiter(waiter)
        this.#settle(waiter, request.signal.reason)
        continue
      }
      const owner = this.#jarOwner.get(request.siteId)
      if (owner !== undefined && owner !== request.accountSlot) {
        this.#removeWaiter(waiter)
        this.#settle(waiter, this.#jarConflict(request, owner))
        continue
      }
      const outcome = await this.#tryAdmit(request, blockedOn,
        launchError)
      // W1: abort/timeout during admission settled the waiter;
      // a lease minted meanwhile must be released, never orphaned
      // holding the tab forever.
      if (waiter.settled) {
        // H82-7/9: the lease was minted for a waiter that already
        // timed out/aborted, so it was never delivered: release it
        // (never orphaned holding the tab), restore any resumable
        // descriptor it consumed, and clear the never-started
        // request's per-lease record state so its checkpoint hook /
        // conversation claim cannot gate the tab forever.
        if (outcome.lease) await this.#abandonLease(outcome.lease)
          .catch(() => {})
        continue
      }
      if (outcome.lease) {
        this.#removeWaiter(waiter)
        this.#settle(waiter, null, outcome.lease)
      } else if (outcome.error) {
        // Only this waiter (and, via launchError, later waiters
        // needing the same failed launch) is rejected. Unrelated
        // reuse waiters behind it must not fail for a launch they
        // never needed.
        if (outcome.launchFailed) launchError = outcome.error
        this.#removeWaiter(waiter)
        this.#settle(waiter, outcome.error)
      } else {
        blockedOn.add(outcome.blockedOn)
      }
    }
  }

  async #tryAdmit(request, blockedOn, launchError = null) {
    // Reuse paths need no new slot.
    if (request.kind === "site" || request.kind === "catalogue") {
      const key = request.kind === "catalogue"
        ? CATALOGUE_KEY : siteTabKey(request.siteId, request.accountSlot)
      const record = this.#tabs.get(key)
      if (record && !record.dead && !record.tab.isClosed?.()) {
        if (record.leasedBy || blockedOn.has(`tab:${key}`))
          return { blockedOn: `tab:${key}` }
        try { return { lease: await this.#lease(record, request) } }
        catch (error) { return { error } }
      }
      if (record) this.#tabs.delete(key) // user closed the tab
    }
    // New-tab path: hard cap, FIFO for the slot.
    if (launchError) return { error: launchError, launchFailed: true }
    if (blockedOn.has("slot")) return { blockedOn: "slot" }
    if (this.#liveTabCount() >= this.#maxTabs) {
      const freed = await this.#evictOldestIdle()
      if (!freed) return { blockedOn: "slot" }
    }
    let win
    try { win = await this.#ensureWindow() }
    catch (error) { return { error, launchFailed: true } }
    if (this.#disposed)
      return { error: fail("BROWSER_WINDOW_CLOSED",
        "the window manager was disposed; nothing was opened") }
    let tab
    try { tab = await bounded(win.newTab(), 15_000, null); if (!tab) throw new Error('new-tab-timeout') }
    catch {
      return { error: fail("BROWSER_WINDOW_LAUNCH_FAILED",
        "a tab could not be opened in the browser window; nothing was sent"),
        launchFailed: true }
    }
    if (this.#disposed) {
      await tab.close?.().catch(() => {})
      return { error: fail("BROWSER_WINDOW_CLOSED",
        "the window manager was disposed; nothing was opened") }
    }
    this.#jarOwner.set(request.siteId, request.accountSlot)
    const key = request.kind === "catalogue" ? CATALOGUE_KEY
      : request.kind === "parallel" ? `parallel\0${++this.#parallelSeq}`
      : siteTabKey(request.siteId, request.accountSlot)
    const record = {
      key, kind: request.kind, siteId: request.siteId,
      accountSlot: request.accountSlot, modelLabel: request.modelLabel,
      label: "", tab, leasedBy: null, dead: false,
      holdsConversation: false, conversationKey: null, checkpoint: null,
      lastUsedAt: this.#clock(), seq: ++this.#seq
    }
    record.label = tabLabel(record)
    this.#tabs.set(key, record)
    tab.onClose?.(() => this.#onTabClosed(record))
    try { return { lease: await this.#lease(record, request) } }
    catch (error) { return { error } }
  }

  async #lease(record, request) {
    if (this.#disposed)
      throw fail("BROWSER_WINDOW_CLOSED", "the window manager was disposed")
    // H82-7: capture the record's prior per-lease state so a lease
    // that fails mid-mint (dispose/tab death during relabel)
    // restores it instead of leaving the dead request's
    // conversation/checkpoint claim gating the tab forever.
    const prior = {
      siteId: record.siteId, accountSlot: record.accountSlot,
      modelLabel: record.modelLabel,
      conversationKey: record.conversationKey,
      holdsConversation: record.holdsConversation,
      checkpoint: record.checkpoint, label: record.label,
      lastUsedAt: record.lastUsedAt, seq: record.seq
    }
    try {
      // Every lease binds the site's cookie jar to its account,
      // including catalogue reuse relabeling the shared tab.
      this.#jarOwner.set(request.siteId, request.accountSlot)
      // Catalogue reuse relabels the shared tab for the new site/account.
      record.siteId = request.siteId
      record.accountSlot = request.accountSlot
      // Record state is per-lease, never inherited: a stale model
      // label, conversation identity or checkpoint hook from the
      // previous lease/account must not leak into this one (a stale
      // checkpoint hook would gate suspend/close on the wrong
      // account's checkpoint, a stale conversationKey would
      // checkpoint-gate a tab holding no conversation).
      record.modelLabel = request.modelLabel
      record.conversationKey = request.conversationKey
      record.holdsConversation = request.conversationKey !== null
      record.checkpoint = request.checkpoint ?? null
      record.label = tabLabel(record)
      record.lastUsedAt = this.#clock()
      record.seq = ++this.#seq
      await bounded(record.tab.setTitle?.(record.label), 2_000, null)
      if (this.#disposed || record.dead)
        throw fail("BROWSER_WINDOW_CLOSED", "the window manager was disposed")
    } catch (error) {
      Object.assign(record, prior)
      throw error
    }
    // H82-9: only a site (conversation) lease may consume the
    // resumable checkpoint descriptor. A catalogue or parallel
    // lease naming the same site/account/conversation deleted the
    // descriptor, so the real conversation reopened with no
    // resumedFromCheckpoint proof.
    let descriptor = null
    if (record.kind === "site") {
      const descriptorKey = this.#descriptorKey(record)
      descriptor = this.#resumable.get(descriptorKey) ?? null
      if (descriptor) this.#resumable.delete(descriptorKey)
    }
    const lease = new TabLease(this, record, descriptor?.checkpointId ?? null)
    record.leasedBy = lease
    return lease
  }

  // Release a lease minted for an already-settled waiter (queue
  // timeout/abort during admission): restore its consumed
  // descriptor and clear the never-delivered request's per-lease
  // state once the tab is unleased again.
  async #abandonLease(lease) {
    const record = lease._record
    if (lease.resumedFromCheckpoint && record.kind === "site")
      this.#rememberResumable(record, lease.resumedFromCheckpoint)
    await lease.release().catch(() => {})
    if (!record.leasedBy && !record.dead && record.kind !== "parallel") {
      record.modelLabel = null
      record.conversationKey = null
      record.holdsConversation = false
      record.checkpoint = null
      record.label = tabLabel(record)
      await bounded(record.tab.setTitle?.(record.label), 2_000, null)
    }
  }

  // ---- window lifecycle ----------------------------------------------------

  async #ensureWindow() {
    if (this.#window) return this.#window
    if (this.#launching) return this.#launching
    this.#launching = (async () => {
      let win
      try { win = await bounded(this.#host.launch(), 30_000, null); if (!win) throw new Error('launch-timeout') }
      catch {
        throw fail("BROWSER_WINDOW_LAUNCH_FAILED",
          "the browser window could not be opened; check the local Chrome/Edge install and graphical desktop. Nothing was sent.")
      }
      if (this.#disposed) {
        await win.close?.().catch(() => {})
        throw fail("BROWSER_WINDOW_CLOSED",
          "the window manager was disposed while the browser was launching; the late window was closed and nothing was sent")
      }
      this.#window = win
      this.#windowState = "normal"
      win.onClose?.(() => this.#onWindowClosed(win))
      win.onUnmanagedTab?.((tab) => {
        this.#unmanaged.add(tab)
        tab.onClose?.(() => { this.#unmanaged.delete(tab); this.#pump() })
      })
      if (this.#startMinimized) {
        await win.setState?.("minimized").catch(() => {})
        this.#windowState = "minimized"
      }
      return win
    })().finally(() => { this.#launching = null })
    return this.#launching
  }

  #onWindowClosed(win) {
    if (this.#window !== win) return
    this.#window = null
    this.#windowState = "closed"
    for (const record of this.#tabs.values()) record.dead = true
    this.#tabs.clear()
    this.#unmanaged.clear()
    // Jar ownership and resumable checkpoints survive: the profile
    // (and its cookie jars) persists across a window reopen. Queued
    // work auto-reopens exactly one window; with no queue the
    // browser stays closed until the next request.
    if (this.#queue.length > 0) this.#pump()
  }

  #onTabClosed(record) {
    if (record.dead) return
    record.dead = true
    if (this.#tabs.get(record.key) === record) this.#tabs.delete(record.key)
    this.#pump()
  }

  // ---- suspend / evict / close ----------------------------------------------

  #descriptorKey(record) {
    return [record.siteId, record.accountSlot,
      record.conversationKey ?? "(site)"].join("\0")
  }

  #rememberResumable(record, checkpointId) {
    if (!checkpointId || record.kind === "catalogue") return
    this.#resumable.set(this.#descriptorKey(record), {
      siteId: record.siteId, accountSlot: record.accountSlot,
      conversationKey: record.conversationKey, checkpointId,
      at: this.#clock()
    })
  }

  // Returns the checkpoint ID (or "no-checkpoint-needed") when the
  // tab was suspended, null when a required checkpoint refused and
  // the tab was kept exactly as it was.
  async #suspend(record) {
    let checkpointId = null
    // A registered checkpoint hook always gates suspend; a tab
    // holding a conversation without one can never suspend.
    if (record.holdsConversation || record.checkpoint) {
      checkpointId = record.checkpoint
        ? await bounded(record.checkpoint(), 10_000, null) : null
      if (!checkpointId) return null
    }
    this.#rememberResumable(record, checkpointId)
    await this.#closeRecord(record)
    return checkpointId ?? "no-checkpoint-needed"
  }

  // Cap pressure suspends only tabs already idle past idleMs: a
  // recently used site tab is kept for reuse and the new request
  // queues instead of destroying the tab it may return to.
  async #evictOldestIdle() {
    const now = this.#clock()
    const idle = [...this.#tabs.values()]
      .filter((r) => !r.leasedBy && !r.dead && now - r.lastUsedAt >= this.#idleMs)
      .sort((a, b) => a.seq - b.seq)
    for (const record of idle)
      if (await this.#suspend(record)) return true
    return false
  }

  async #closeRecord(record) {
    record.dead = true
    if (this.#tabs.get(record.key) === record) this.#tabs.delete(record.key)
    await bounded(record.tab.close?.(), 5_000, null)
  }

  // ---- lease callbacks (called by TabLease) ----------------------------------

  async _release(lease) {
    const record = lease._record
    if (record.leasedBy !== lease) return { closed: false }
    record.leasedBy = null
    record.lastUsedAt = this.#clock()
    record.seq = ++this.#seq
    let closed = false, checkpointRefused = false
    if (record.kind === "parallel" && !record.dead) {
      // Explicit parallel work ends with its lease. A registered
      // checkpoint that refuses keeps the tab for a later sweep.
      if (record.checkpoint) {
        const id = await record.checkpoint().catch(() => null)
        if (id) this.#rememberResumable(record, id)
        else checkpointRefused = true
      }
      if (!checkpointRefused) {
        await this.#closeRecord(record)
        closed = true
      }
    }
    this.#pump()
    return { closed, checkpointRefused }
  }

  _isLive(record) {
    return !!this.#window && !record.dead && !record.tab.isClosed?.()
  }

  // ---- waiter plumbing --------------------------------------------------------

  #removeWaiter(waiter) {
    const index = this.#queue.indexOf(waiter)
    if (index >= 0) this.#queue.splice(index, 1)
  }

  #settle(waiter, error, lease) {
    if (waiter.settled) return
    waiter.settled = true
    if (waiter.timer) clearTimeout(waiter.timer)
    if (waiter.onAbort && waiter.request.signal)
      waiter.request.signal.removeEventListener?.("abort", waiter.onAbort)
    if (error) waiter.reject(error)
    else waiter.resolve(lease)
  }
}

class TabLease {
  constructor(manager, record, resumedFromCheckpoint) {
    this._manager = manager
    this._record = record
    this.resumedFromCheckpoint = resumedFromCheckpoint
    this.released = false
  }
  get tab() { return this._record.tab }
  get label() { return this._record.label }
  get siteId() { return this._record.siteId }
  get accountSlot() { return this._record.accountSlot }
  get kind() { return this._record.kind }
  isLive() { return !this.released && this._manager._isLive(this._record) }
  assertLive() {
    if (!this.isLive())
      throw fail("BROWSER_WINDOW_CLOSED",
        "the browser window or tab is closed; it cannot drive the UI and nothing was resent. Reopen and resume from the checkpoint.")
  }
  // H82-8: mutators require CURRENT ownership, not just a live
  // tab: a released lease whose tab was reused by a successor
  // must not relabel it, replace its checkpoint hook, or claim
  // its conversation identity.
  assertCurrent() {
    this.assertLive()
    if (this._record.leasedBy !== this)
      throw fail("BROWSER_WINDOW_CLOSED",
        "this tab lease was released or superseded; it cannot mutate a tab another lease owns")
  }
  // Model switching happens inside the site tab: relabel only, the
  // caller then selects the model in the site's own picker. Never a
  // new tab, never a new window.
  async switchModel(modelLabel) {
    this.assertCurrent()
    this._record.modelLabel = cleanModelLabel(modelLabel)
    this._record.label = tabLabel(this._record)
    await bounded(this._record.tab.setTitle?.(this._record.label), 2_000, null)
    return this._record.label
  }
  setCheckpoint(checkpoint) {
    this.assertCurrent()
    if (typeof checkpoint !== "function")
      throw fail("INVALID_WINDOW_TAB_REQUEST", "checkpoint must be a function")
    this._record.checkpoint = checkpoint
  }
  markConversation(conversationKey) {
    this.assertCurrent()
    if (typeof conversationKey !== "string" || !CONVERSATION_KEY.test(conversationKey))
      throw fail("INVALID_WINDOW_TAB_REQUEST",
        "conversationKey must be a bounded opaque token")
    this._record.conversationKey = conversationKey
    this._record.holdsConversation = true
  }
  async release() {
    if (this.released) return { closed: false }
    this.released = true
    return this._manager._release(this)
  }
}

// Playwright host: ONE persistent context (one profile directory =
// one window; every page is a tab in it). The context's initial page
// is reused as the first tab instead of opening a second one. Pages
// the manager did not create (site popups) are reported unmanaged.
// Window minimize/restore goes through CDP Browser.setWindowBounds:
// bringToFront alone does not un-minimize a window.
export function playwrightWindowHost({ launchPersistentContext, profileDir, launchOptions = {} } = {}) {
  if (typeof launchPersistentContext !== "function" || !profileDir)
    throw fail("INVALID_WINDOW_MANAGER_OPTIONS",
      "playwrightWindowHost needs launchPersistentContext and profileDir")
  const { headless: _ignored, ...rest } = launchOptions ?? {}
  return {
    async launch() {
      const context = await launchPersistentContext(profileDir, {
        ...rest, headless: false, viewport: null, acceptDownloads: false
      })
      const managed = new Set()
      let expectingManaged = 0
      let initialPage = context.pages()[0] ?? null
      if (initialPage) managed.add(initialPage)
      let unmanagedListener = null
      const bufferedUnmanaged = []
      const wrap = (page) => ({
        page,
        bringToFront: () => page.bringToFront(),
        setTitle: async (title) => {
          try { await page.evaluate((t) => { document.title = t }, title) }
          catch { /* title is a label, never worth failing work over */ }
        },
        isClosed: () => page.isClosed(),
        onClose: (cb) => page.on("close", cb),
        close: () => page.close()
      })
      context.on("page", (page) => {
        if (managed.has(page)) return
        // Arrival order cannot tell a site popup from our own
        // newPage(): a popup landing during newTab() previously
        // consumed the expectingManaged slot and the real managed
        // tab was then reported unmanaged (counted, never leased).
        // A popup has an opener page; a manager-created tab does
        // not. Classify on that, not on timing.
        if (expectingManaged === 0) {
          const wrapped = wrap(page)
          if (unmanagedListener) unmanagedListener(wrapped)
          else bufferedUnmanaged.push(wrapped)
          return
        }
        void (async () => {
          let opener = null
          try { opener = await page.opener?.() } catch { opener = null }
          if (!opener && expectingManaged > 0) {
            expectingManaged--; managed.add(page); return
          }
          const wrapped = wrap(page)
          if (unmanagedListener) unmanagedListener(wrapped)
          else bufferedUnmanaged.push(wrapped)
        })()
      })
      const anyLivePage = () =>
        context.pages().find((page) => !page.isClosed()) ?? null
      const setState = async (state) => {
        const page = anyLivePage()
        if (!page) return false
        const session = await context.newCDPSession(page)
        try {
          const { windowId } = await session.send("Browser.getWindowForTarget")
          await session.send("Browser.setWindowBounds",
            { windowId, bounds: { windowState: state } })
          return true
        } finally { await session.detach().catch(() => {}) }
      }
      return {
        async newTab() {
          if (initialPage && !initialPage.isClosed()) {
            const page = initialPage
            initialPage = null
            return wrap(page)
          }
          initialPage = null
          expectingManaged++
          try { return wrap(await context.newPage()) }
          catch (error) { expectingManaged--; throw error }
        },
        onClose: (cb) => context.on("close", cb),
        onUnmanagedTab: (cb) => {
          unmanagedListener = cb
          // Popups that arrived before registration are reported,
          // not silently dropped from the cap accounting.
          for (const tab of bufferedUnmanaged.splice(0)) cb(tab)
        },
        setState,
        focus: () => setState("normal"),
        close: () => context.close()
      }
    }
  }
}
