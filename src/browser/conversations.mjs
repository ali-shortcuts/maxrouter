import { createHash, randomUUID } from "node:crypto"
import { recordedNavigationFailure } from "./navigation.mjs"

export const CONVERSATION_HEADER = "x-multiverse-conversation-id"
export const AGENT_HEADER = "x-multiverse-agent-scope"
export function validConversationKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,256}$/.test(value)
}
export function conversationScope(headers, body = {}) {
  const supplied = [headers.get(CONVERSATION_HEADER), headers.get("x-opencode-session"), body.conversation_id]
    .filter((value) => value !== undefined && value !== null)
  const agent = headers.get(AGENT_HEADER) ?? ""
  if (supplied.some((value) => !validConversationKey(value)) || new Set(supplied).size > 1
    || agent && !/^[a-f0-9]{64}$/.test(agent)) throw new Error("BROWSER_INVALID_CONVERSATION")
  const key = supplied[0]
  return { key: key ?? null, agent }
}
export function digest(text) { return createHash("sha256").update(text).digest("hex") }
export function messageKeys(messages) {
  // Call transcriptOf first: it validates each text/tool message and bounds.
  return messages.map((message) => {
    if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
      return digest(JSON.stringify(["assistant-tool-calls", message.tool_calls.map((call) => [
        call.id, call.type, call.function?.name, call.function?.arguments
      ])]))
    }
    const text = typeof message.content === "string" ? message.content
      : Array.isArray(message.content) ? message.content.map((part) => part.text).join("\n")
        : ""
    if (message.role === "tool")
      return digest(JSON.stringify(["tool", message.tool_call_id, message.name ?? "", text]))
    return digest(JSON.stringify([message.role, text]))
  })
}
// Only actual generated v4 IDs are reserved, not arbitrary conv-* host keys.
const managedId = (key) => /^conv-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key)
const requestFingerprint = (keys, agent = "") => digest(JSON.stringify([agent, keys]))
const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i])
// Closed-request history is a best-effort replay guard and may use
// bounded FIFO eviction. Uncertain turns are different: evicting one can
// silently permit a message that may already have reached the website to
// be sent again. Keep their records and fail closed at capacity instead.
const MAX_GUARDS = 1024
function rememberBounded(set, value) {
  set.add(value)
  while (set.size > MAX_GUARDS) set.delete(set.values().next().value)
}

// One pool per site/account. Only hashes + last answer stay in memory; no
// transcript, private URL or mapping to a website chat ID is written to disk.
export class ConversationPool {
  constructor({ maximum = 8, idleMs = 20 * 60_000, clock = Date.now, sharedPage = false } = {}) {
    this.sharedPage = sharedPage
    this.maximum = maximum
    this.idleMs = idleMs
    this.clock = clock
    this.entries = new Map()
    this.usedScopes = new Set()
    // Uncertain turns keep a bounded record (hashes + originating entry)
    // so a later identical fresh-start probe can RECONCILE against the
    // originating tab's actual state instead of refusing forever: the
    // owner solved a mid-burst CAPTCHA, the answer landed unobserved,
    // and every round-2 probe then failed TURN_UNCERTAIN (v0.1.6).
    // Reconciliation never replays a turn that may have dispatched
    // without evidence; see BrowserRuntime.reconcileUncertain.
    this.uncertain = new Map()
    // Once all detailed reconciliation slots are occupied, keep every
    // existing fingerprint and refuse any new website dispatch. This
    // latch is intentionally irreversible for this pool lifetime: an
    // overflow turn has no detailed record, so reopening dispatch after
    // other records clear could replay that untracked turn.
    this.uncertainSaturated = false
    this.closedRequests = new Set()
    // Warm probe tabs: completed/discarded parallel-probe pages kept in
    // the isolated window for reuse across model-test rounds, instead
    // of closing and reopening tabs every round (owner v0.1.6: the
    // probe Chrome/tab closed between rounds). Bounded; closed only
    // on idle expiry, dispose, or user close (then replaced in-window).
    this.warmPages = new Map()
    this.warmMaximum = 4
  }
  releaseWarm(page) {
    if (!page || page.isClosed() || recordedNavigationFailure(page)) return
    // A tab carrying an uncertain turn is evidence for reconciliation;
    // warming it would let another probe navigate it home and destroy
    // the landed-answer state before round 2 can reconcile.
    if (this.pageHasUncertain(page)) return
    if (!this.warmPages.has(page) && this.warmPages.size >= this.warmMaximum) {
      // Beyond the warm bound a finished probe tab closes as before;
      // tabs in the window stay bounded.
      void page.close().catch(() => {})
      return
    }
    this.warmPages.set(page, this.clock())
  }
  acquireWarm() {
    for (const page of this.warmPages.keys()) {
      if (page.isClosed() || recordedNavigationFailure(page)) {
        this.warmPages.delete(page)
        continue
      }
      // Defense in depth: never reuse a tab that carries uncertain
      // evidence, or still belongs to an operation finishing cleanup.
      if (this.pageHasUncertain(page) || this.pageHasBusyEntry(page)) continue
      this.warmPages.delete(page)
      return page
    }
    return null
  }
  promoteWarm(page) {
    // If the recorded connected tab was closed, a completed or
    // provably-undispatched same-profile warm tab is an existing safe
    // anchor. Remove it from the probe pool and protect it from entry
    // retirement; never promote an uncertain turn's evidence page.
    if (!this.warmPages.has(page) || page.isClosed() || recordedNavigationFailure(page)
      || this.pageHasUncertain(page) || this.pageHasBusyEntry(page)) return false
    this.warmPages.delete(page)
    for (const entry of this.entries.values()) if (entry.page === page) entry.ownPage = false
    return true
  }
  pageHasBusyEntry(page) {
    return [...this.entries.values()].some((entry) => entry.page === page && entry.busy)
  }
  pageHasUncertain(page) {
    if ([...this.entries.values()].some((entry) => entry.page === page && entry.uncertainSaturated)) return true
    return [...this.uncertain.values()].some((record) => {
      const entry = record.entryId ? this.entries.get(record.entryId) : null
      return entry?.page === page
    })
  }
  isUncertainEntry(entry) {
    return entry?.uncertainSaturated === true
      || [...this.uncertain.values()].some((record) => record.entryId === entry.id)
  }
  isWarm(page) { return this.warmPages.has(page) }
  // A warm tab reused by a newer probe is referenced by both the old
  // (detached) entry and the live one; retiring the old entry must
  // never close the page under the live turn.
  pageSharedWithOther(entry) {
    return this.isWarm(entry.page)
      || [...this.entries.values()].some((other) => other !== entry && other.page === entry.page)
  }
  closedFingerprint(keys, agent, model) {
    return this.sharedPage ? digest(JSON.stringify([model, requestFingerprint(keys, agent)])) : requestFingerprint(keys, agent)
  }
  detachPage(page) {
    if (this.sharedPage) for (const entry of this.entries.values()) if (entry.page === page) entry.detached = true
  }
  find({ key = null, agent = "", model, keys, messages = [], freshStart = false }) {
    const fingerprint = requestFingerprint(keys, agent)
    // A turn still in flight on its own parallel tab is already
    // dispatched: an identical repeat must not match it as a
    // continuation or dispatch again. It is uncertain until the
    // background observation records completion or failure.
    if ([...this.entries.values()].some((item) => item.busy && item.submitted
      && item.agent === agent && item.model === model && item.fingerprint === fingerprint))
      throw new Error("BROWSER_TURN_UNCERTAIN")
    // A keyless request with no assistant history is a fresh start (for
    // example a host model-test probe, including pressing Test again):
    // there is no conversation to continue or history to lose, so the
    // duplicate/closed initial-request guards below must not brick it
    // for the runtime's lifetime. The runtime opts in explicitly;
    // direct callers keep the strict default. Keyed requests and
    // continuation-shaped requests (assistant history present) keep
    // every guard, and an uncertain identical submission is still
    // never replayed, fresh start or not.
    const fresh = freshStart && !key
    // Uncertain scope: a keyless fresh-start probe (host model test)
    // is blocked only by its OWN model's uncertain turn (or an
    // unscoped keyed/agent mark for the same transcript). Every probe
    // sends the identical "hi" transcript, so a transcript-only mark
    // let one slow model brick all six models in round 2 with zero
    // dispatch (owner v0.1.8). Dispatching "hi" to a different model
    // is the owner's explicit new test, not a replay of the uncertain
    // model's turn. Keyed/agent/continuation requests keep the
    // transcript-wide guard: changing key or model is not permission
    // to replay an uncertain turn there.
    const uncertainBlocks = fresh
      ? this.uncertainRecord(keys, agent, model) !== null
      : this.hasUncertainTranscript(keys, agent)
    if (!key && !fresh && this.closedRequests.has(this.closedFingerprint(keys, agent, model))) throw new Error("BROWSER_CONVERSATION_CLOSED")
    const isContinuation = (candidate) => {
      if (!candidate || keys.length <= candidate.expected.length
        || !same(keys.slice(0, candidate.expected.length), candidate.expected)) return false
      // Preserve the public ConversationPool helper contract for existing
      // direct callers that supply hashes only. Runtime callers always pass
      // messages, enabling the stricter tool-result correlation below.
      if (!Array.isArray(messages) || messages.length === 0)
        return keys.length === candidate.expected.length + 1
      const tail = messages.slice(candidate.expected.length)
      if (tail.length !== 1) return false
      if (tail[0]?.role === "user") return true
      return tail[0]?.role === "tool" && !!candidate.awaitingToolCallId
        && tail[0]?.tool_call_id === candidate.awaitingToolCallId
    }
    let entry
    if (key) {
      entry = managedId(key) ? this.entries.get(key) : [...this.entries.values()].find((item) => item.scope === `${agent}\0${key}`)
      if (entry && entry.agent !== agent) throw new Error("BROWSER_CONVERSATION_CONFLICT")
      if (!entry && (managedId(key) || this.usedScopes.has(`${agent}\0${key}`))) {
        // A host key (never a managed conv-* ID) reused with a fresh
        // transcript and no assistant history is a new conversation in
        // that session, not a reopened closed chat: allow it, subject
        // to the uncertain-turn guard below. Continuation-shaped
        // requests keep the closed guard.
        if (!freshStart || managedId(key)) throw new Error("BROWSER_CONVERSATION_CLOSED")
      }
      if (entry && freshStart && !managedId(key)
        && !(same(keys, entry.request) && entry.model === model)
        && !isContinuation(entry)) {
        // Fresh transcript under a reused host key that neither retries
        // nor extends the old entry (model-test rounds reusing one
        // session key across models, or a new chat in the same
        // session): the caller retires the stale entry and starts
        // fresh. Exact retries stay cached and continuations keep
        // every guard; an uncertain identical submission is still
        // never replayed.
        if (uncertainBlocks) throw new Error("BROWSER_TURN_UNCERTAIN")
        if (this.uncertainSaturated) throw new Error("BROWSER_SESSION_CAPACITY: uncertain-turn safety guard is full; no new website messages can be sent until the host restarts")
        return { stale: entry }
      }
    } else {
      // Detached entries (superseded on the shared tab) cannot continue;
      // counting them bricks keyless follow-up after a retest.
      const matches = [...this.entries.values()].filter((item) => !item.detached && !item.busy && item.agent === agent && item.model === model
        && isContinuation(item))
      if (matches.length > 1) throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
      entry = matches[0]
      if (!entry && !fresh && [...this.entries.values()].some((item) => item.agent === agent && (!this.sharedPage || item.model === model) && same(keys, item.request))) throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
    }
    if (!entry) {
      // Keyed/agent: changing host key or model is not permission to
      // replay an uncertain turn. Fresh probes: only the same model's
      // mark blocks (see uncertainBlocks). Independent agent
      // namespaces do not inherit this guard.
      if (uncertainBlocks) throw new Error("BROWSER_TURN_UNCERTAIN")
      if (this.uncertainSaturated) throw new Error("BROWSER_SESSION_CAPACITY: uncertain-turn safety guard is full; no new website messages can be sent until the host restarts")
      return null
    }
    if (entry.page.isClosed()) { this.rememberClosed(entry); throw new Error("BROWSER_CONVERSATION_CLOSED") }
    if (entry.model !== model) throw new Error("BROWSER_CONVERSATION_CONFLICT")
    entry.lastUsed = this.clock()
    if (same(keys, entry.request)) return { entry, cached: true }
    if (entry.detached) throw new Error("BROWSER_CONVERSATION_CLOSED: the connected tab now belongs to a newer conversation")
    if (uncertainBlocks) throw new Error("BROWSER_TURN_UNCERTAIN")
    // Keep the legacy hash-only helper contract for direct callers, but
    // require full host history whenever a tool call is outstanding. Runtime
    // requests always include messages, so a tool result is still correlated
    // against the exact pending call ID before the website is resumed.
    const hasMessageHistory = Array.isArray(messages) && messages.length > 0
    const tail = hasMessageHistory ? messages.slice(entry.expected.length) : []
    if (keys.length !== entry.expected.length + 1 || !same(keys.slice(0, -1), entry.expected)
      || hasMessageHistory && (tail.length !== 1 || !["user", "tool"].includes(tail[0]?.role)))
      throw new Error("BROWSER_CONVERSATION_CONFLICT")
    if (hasMessageHistory && tail[0]?.role === "tool") {
      if (!entry.awaitingToolCallId || tail[0].tool_call_id !== entry.awaitingToolCallId)
        throw new Error("BROWSER_TOOL_RESULT_INVALID")
      if (this.uncertainSaturated) throw new Error("BROWSER_SESSION_CAPACITY: uncertain-turn safety guard is full; no new website messages can be sent until the host restarts")
      return { entry, cached: false, toolResults: tail }
    }
    if (entry.awaitingToolCallId) throw new Error("BROWSER_TOOL_RESULT_INVALID")
    if (this.uncertainSaturated) throw new Error("BROWSER_SESSION_CAPACITY: uncertain-turn safety guard is full; no new website messages can be sent until the host restarts")
    return { entry, cached: false, toolResults: [] }
  }
  async create(page, { key = null, agent = "", model, keys = [] }, { ownPage = false } = {}) {
    if (this.uncertainSaturated) throw new Error("BROWSER_SESSION_CAPACITY: uncertain-turn safety guard is full; no new website messages can be sent until the host restarts")
    if (this.usedScopes.size >= 1024) throw new Error("BROWSER_SESSION_CAPACITY: conversation-scope limit reached for this runtime; restart the host/plugin to reset it")
    if (this.entries.size >= this.maximum) {
      // Never retire a conversation whose turn is in flight on its own
      // parallel probe tab; exceeding the soft bound briefly (parallel
      // lane is capped) beats killing a live generation.
      // Never evict an uncertain entry: retiring it closes its tab
      // and destroys the reconciliation evidence, bricking round 2.
      const oldest = [...this.entries.values()].filter((entry) => !entry.busy && !this.isUncertainEntry(entry))
        .sort((a, b) => a.lastUsed - b.lastUsed)[0]
      if (oldest) await this.retire(oldest)
    }
    this.detachPage(page)
    const id = `conv-${randomUUID()}`
    const scope = key ? `${agent}\0${key}` : `${agent}\0${id}`
    // Only host-supplied keys need scope memory: a generated conv-* ID is
    // already refused after retirement by the managedId branch in find().
    // Remembering every generated scope bricked the pool after 1024
    // keyless probes (model tests) for the runtime's lifetime.
    if (key) this.usedScopes.add(scope)
    const entry = { id, scope, agent, model, page, ownPage, busy: false, fingerprint: requestFingerprint(keys, agent), lastUsed: this.clock(), answers: 0, request: [], expected: [], answer: "", answerHash: null, answerHashes: [], assistantMessage: null, awaitingToolCallId: null, submitted: false }
    this.entries.set(id, entry)
    return entry
  }
  // Uncertain records are keyed by transcript fingerprint, plus the
  // model when the originating turn was a keyless fresh-start probe
  // (parallel lane passes its model). Unscoped records (keyed/agent
  // turns, model null) guard the whole transcript. The record keeps
  // the plain fingerprint so transcript-wide checks can find either.
  uncertainKey(keys, agent, model) {
    return model ? digest(JSON.stringify([agent, model, keys])) : requestFingerprint(keys, agent)
  }
  markUncertain(keys, { agent = "", entry = null, model = null } = {}) {
    const key = this.uncertainKey(keys, agent, model)
    if (!this.uncertain.has(key) && this.uncertain.size >= MAX_GUARDS) {
      // Do not evict a previous replay guard to make room. The overflow
      // request cannot be safely reconciled by fingerprint, so quarantine
      // its originating entry and latch this pool closed to new dispatches.
      this.uncertainSaturated = true
      if (entry) entry.uncertainSaturated = true
      return null
    }
    this.uncertain.delete(key)
    const record = { keys: [...keys], agent, model, entryId: entry?.id ?? null,
      fingerprint: requestFingerprint(keys, agent) }
    this.uncertain.set(key, record)
    return record
  }
  // The still-generating entry for an identical keyless probe, if any:
  // a host timeout leaves the background turn observing, and the next
  // identical probe must reconcile against it instead of refusing
  // instantly (owner Luna shape: slow default model red in round 1,
  // instant TURN_UNCERTAIN in round 2 while its answer was landing).
  inFlightEntry(keys, agent = "", model = null) {
    const fingerprint = requestFingerprint(keys, agent)
    return [...this.entries.values()].find((entry) => entry.busy && entry.submitted
      && entry.agent === agent && entry.model === model && entry.fingerprint === fingerprint) || null
  }
  uncertainRecord(keys, agent = "", model = null) {
    if (model) {
      const scoped = this.uncertain.get(this.uncertainKey(keys, agent, model))
      if (scoped) return scoped
    }
    return this.uncertain.get(requestFingerprint(keys, agent)) ?? null
  }
  hasUncertainTranscript(keys, agent = "") {
    const fingerprint = requestFingerprint(keys, agent)
    return [...this.uncertain.values()].some((record) => record.fingerprint === fingerprint)
  }
  clearUncertain(keys, agent = "", model = null) {
    this.uncertain.delete(requestFingerprint(keys, agent))
    if (model) this.uncertain.delete(this.uncertainKey(keys, agent, model))
  }
  complete(entry, keys, answer, assistantMessage = { role: "assistant", content: answer }) {
    // A recorded completion supersedes any uncertain mark for the same
    // turn (reconciliation after a CAPTCHA-delayed answer landed).
    this.clearUncertain(keys, entry.agent, entry.model)
    entry.firstRequestHash ??= this.closedFingerprint(keys, entry.agent, entry.model)
    entry.request = keys
    entry.expected = [...keys, messageKeys([assistantMessage])[0]]
    entry.answer = answer
    entry.answerHash = digest(answer)
    entry.answerHashes.push(entry.answerHash)
    entry.assistantMessage = assistantMessage
    entry.awaitingToolCallId = assistantMessage?.tool_calls?.length === 1
      ? assistantMessage.tool_calls[0].id : null
    entry.answers++
    entry.lastUsed = this.clock()
  }
  rememberClosed(entry) {
    this.entries.delete(entry.id)
    if (entry.firstRequestHash) rememberBounded(this.closedRequests, entry.firstRequestHash)
    if (entry.request.length) rememberBounded(this.closedRequests, this.closedFingerprint(entry.request, entry.agent, entry.model))
    entry.answer = ""
    entry.answerHashes = []
    entry.assistantMessage = null
    entry.awaitingToolCallId = null
  }
  async discardUnsubmitted(entry) {
    // The first request was rejected before the single Send click. No
    // website conversation has begun, so reserving this host scope forever
    // would turn a safe retry into a false CLOSED error. Do not use this for
    // a submitted/uncertain turn or any established conversation.
    if (entry.submitted || entry.answers !== 0 || entry.request.length || entry.expected.length) throw new Error("BROWSER_CONVERSATION_CONFLICT")
    this.entries.delete(entry.id)
    this.usedScopes.delete(entry.scope)
    entry.answer = ""
    entry.answerHashes = []
    // A parallel probe's own tab is managed and bounded. A warm tab is
    // kept for the next round; otherwise closing on discard/retire is
    // required, unlike the connected shared tab.
    if ((!this.sharedPage || entry.ownPage) && !this.pageSharedWithOther(entry)) await entry.page.close().catch(() => {})
  }
  async retire(entry, { force = false } = {}) {
    // Quarantine: an uncertain entry's tab is reconciliation evidence
    // and must survive capacity eviction, sweeps and stale-entry
    // retirement until reconciled. Explicit close/dispose forces it.
    if (!force && this.isUncertainEntry(entry) && !entry.page.isClosed()) return false
    this.rememberClosed(entry)
    if ((!this.sharedPage || entry.ownPage) && !this.pageSharedWithOther(entry)) await entry.page.close().catch(() => {})
  }
  async sweep() {
    for (const entry of this.entries.values()) if (!entry.busy && (this.clock() - entry.lastUsed >= this.idleMs || entry.page.isClosed())
      && !(this.isUncertainEntry(entry) && !entry.page.isClosed())) await this.retire(entry)
    // Warm probe tabs expire on the same idle bound; a tab referenced
    // by a busy entry is never closed under a live turn.
    for (const [page, releasedAt] of this.warmPages) {
      if (page.isClosed()) { this.warmPages.delete(page); continue }
      const busy = [...this.entries.values()].some((entry) => entry.busy && entry.page === page)
      if (!busy && !this.pageHasUncertain(page) && this.clock() - releasedAt >= this.idleMs) {
        this.warmPages.delete(page)
        await page.close().catch(() => {})
      }
    }
  }
  async close(key, agent = "") {
    const entry = this.entries.get(key) ?? [...this.entries.values()].find((item) => item.scope === `${agent}\0${key}`)
    if (!entry || entry.agent !== agent) return false
    await this.retire(entry, { force: true })
    return true
  }
}
