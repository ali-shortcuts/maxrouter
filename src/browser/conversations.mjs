import { createHash, randomUUID } from "node:crypto"
import { recordedNavigationFailure } from "./navigation.mjs"
import { queueTimeoutError, resolveQueueWaitMs } from "./turn-deadline.mjs"
import { conversationConflict } from "./hardening.mjs"
// H24-3: every SESSION_CAPACITY producer stamps queue-capacity so
// the monitor reads wait-for-current-operation, never restart-host
// (except the genuinely latched guard/scope limits, which say so).
export function sessionCapacityError(detail, { restart = false } = {}) {
  const error = new Error(`BROWSER_SESSION_CAPACITY: ${detail}`)
  Object.defineProperties(error, {
    innerStage: { value: restart ? "session-capacity" : "queue-capacity", configurable: true },
    browserStage: { value: "queued", configurable: true },
    notDispatched: { value: true, configurable: true },
    dispatchAttempted: { value: false, configurable: true },
    nextStep: { value: restart
      ? "restart the host/plugin to reset this latched limit"
      : "wait for queued work to finish or cancel it, then retry", configurable: true }
  })
  return error
}

// x-maxrouter-* is the only accepted and emitted spelling. Emit paths
// also strip the pre-rename x-multiverse-* names (any casing in a
// plain header object) so a stale or spoofed legacy value never rides
// alongside the fresh identity; they are never read as identity.
export const CONVERSATION_HEADER = "x-maxrouter-conversation-id"
export const AGENT_HEADER = "x-maxrouter-agent-scope"
const STRIPPED_LEGACY_HEADERS = ["x-multiverse-conversation-id", "x-multiverse-agent-scope"]
const SCOPE_HEADERS = new Set([CONVERSATION_HEADER, AGENT_HEADER, ...STRIPPED_LEGACY_HEADERS])
export function stripScopeHeaders(headers) {
  // Plain object or a Headers instance: Object.keys on Headers is
  // empty, which silently kept stale/spoofed scope headers.
  if (headers && typeof headers.delete === "function"
      && typeof headers.entries === "function") {
    for (const [name] of [...headers.entries()])
      if (SCOPE_HEADERS.has(name.toLowerCase())) headers.delete(name)
    return headers
  }
  for (const name of Object.keys(headers))
    if (SCOPE_HEADERS.has(name.toLowerCase())) delete headers[name]
  return headers
}
export function setScopeHeader(headers, name, value) {
  if (headers && typeof headers.set === "function") headers.set(name, value)
  else headers[name] = value
  return headers
}
// Sibling-plugin scope ownership (bug hunt C36-3): a host runs every
// registered MaxRouter instance's chat.headers hook over the same
// output.headers for one request, in registration order. The target
// instance sets the scope headers; a later sibling (foreign provider)
// must not strip them — stripping silently dropped the conversation/
// agent scope into the shared unscoped namespace, and stripped the
// F11 invalid-identity sentinels so an invalid identity degraded to
// unscoped instead of failing closed. Ownership is proven, not
// guessed from the values: the target instance records an exact
// claim (provider id + both header values, absence included) in a
// WeakMap keyed by the headers object itself, so nothing is written
// into the headers and no claim outlives them. A sibling preserves
// the headers only when the claim names the request's target
// provider, restoring the claimed values exactly if anything was
// added, changed, removed, or duplicated after the target ran —
// stripping instead would degrade a scoped (or F11-refused) request
// into the shared unscoped namespace. Unclaimed (stale/spoofed) or
// other-target values are stripped exactly as before. Legacy
// x-multiverse-* names are never claimed and always stripped.
const scopeClaims = new WeakMap()
const claimable = (headers) =>
  !!headers && (typeof headers === "object" || typeof headers === "function")
// Exact current value of one scope header: null when absent,
// undefined when ambiguous (a plain object carrying the name under
// two casings), so ambiguity can never match a claim.
function scopeValueOf(headers, name) {
  if (headers && typeof headers.get === "function"
      && typeof headers.entries === "function")
    return headers.get(name) ?? null
  const matches = Object.keys(headers)
    .filter((key) => key.toLowerCase() === name)
  if (matches.length > 1) return undefined
  return matches.length ? headers[matches[0]] : null
}
export function claimScopeHeaders(headers, providerId) {
  if (!claimable(headers)) return headers
  scopeClaims.set(headers, {
    providerId,
    conversation: scopeValueOf(headers, CONVERSATION_HEADER),
    agent: scopeValueOf(headers, AGENT_HEADER)
  })
  return headers
}
export function forgetScopeClaim(headers) {
  if (claimable(headers)) scopeClaims.delete(headers)
  return headers
}
// True only when a sibling instance claimed scope headers for this
// request's target provider. The claimed values are then enforced
// exactly (strip every scope spelling, re-set the claim), so a
// value added, changed, removed, or duplicated between hooks can
// neither replace the sibling's scope nor degrade the request to
// unscoped; legacy names never survive.
export function preserveSiblingScopeHeaders(headers, targetProviderId) {
  if (!claimable(headers) || typeof targetProviderId !== "string"
      || !targetProviderId) return false
  const claim = scopeClaims.get(headers)
  if (!claim || claim.providerId !== targetProviderId) return false
  stripScopeHeaders(headers)
  if (claim.conversation != null)
    setScopeHeader(headers, CONVERSATION_HEADER, claim.conversation)
  if (claim.agent != null)
    setScopeHeader(headers, AGENT_HEADER, claim.agent)
  return true
}
export function validConversationKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,256}$/.test(value)
}
// Precise identity refusal: the error names the exact identity
// FIELD that was invalid or disagreed (closed enum, field name only,
// never a value), so a host-shape bug is diagnosable from the error
// and the bug monitor instead of a bare code. The message stays the
// bare code every existing parser already matches.
export const IDENTITY_FIELDS = Object.freeze([
  CONVERSATION_HEADER,
  "x-opencode-session", "x-opencode-session-id", "conversation_id",
  AGENT_HEADER
])
export function invalidConversationError(identityField) {
  const error = new Error("BROWSER_INVALID_CONVERSATION")
  if (IDENTITY_FIELDS.includes(identityField)) error.identityField = identityField
  return error
}
export function conversationScope(headers, body = {}) {
  const supplied = [
    [CONVERSATION_HEADER, headers.get(CONVERSATION_HEADER)],
    ["x-opencode-session", headers.get("x-opencode-session")],
    ["x-opencode-session-id", headers.get("x-opencode-session-id")],
    ["conversation_id", body.conversation_id]
  ].filter(([, value]) => value !== undefined && value !== null)
  const agents = [
    [AGENT_HEADER, headers.get(AGENT_HEADER)]
  ].filter(([, value]) => value !== undefined && value !== null)
  for (const [field, value] of supplied)
    if (!validConversationKey(value)) throw invalidConversationError(field)
  const key = supplied[0]?.[1]
  for (const [field, value] of supplied.slice(1))
    if (value !== key) throw invalidConversationError(field)
  const agent = agents[0]?.[1] ?? ""
  for (const [field, value] of agents.slice(1))
    if (value !== agent) throw invalidConversationError(field)
  if (agent && !/^[a-f0-9]{64}$/.test(agent))
    throw invalidConversationError(agents[0][0])
  return { key: key ?? null, agent }
}
export function digest(text) { return createHash("sha256").update(text).digest("hex") }
// Host agent shape: a label string, or an object carrying {name} /
// {id}. The first non-empty string label wins — an empty name must
// not shadow a valid id and degrade the turn into the shared
// unscoped namespace. An object with no usable label is returned
// unchanged so callers forward the invalid-agent sentinel (F11).
export function agentLabelOf(agent) {
  if (!agent || typeof agent !== "object" || Array.isArray(agent)) return agent
  for (const candidate of [agent.name, agent.id])
    if (typeof candidate === "string" && candidate !== "") return candidate
  return agent
}
export function messageKeys(messages) {
  // Call transcriptOf first: it validates each text/tool message and bounds.
  return messages.map((message) => {
    const text = typeof message.content === "string" ? message.content
      : Array.isArray(message.content) ? message.content.map((part) => part.text).join("\n")
        : ""
    if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
      // H75-4: assistant prose beside a tool call is history
      // identity too; ignoring it let two histories differing only
      // in that prose share one conversation key. The empty-content
      // form keeps the historical key shape exactly.
      const calls = message.tool_calls.map((call) => [
        call.id, call.type, call.function?.name, call.function?.arguments
      ])
      return digest(JSON.stringify(text
        ? ["assistant-tool-calls", calls, text]
        : ["assistant-tool-calls", calls]))
    }
    if (message.role === "tool") {
      // Error state is rendered into the prompt (ERROR framing), so
      // it is part of history identity: a success and a failure with
      // identical text must never share one conversation key. The
      // success form keeps the historical key shape.
      const failed = message.is_error === true || message.isError === true
        || message.status === "error"
      return digest(JSON.stringify(failed
        ? ["tool-error", message.tool_call_id, message.name ?? "", text]
        : ["tool", message.tool_call_id, message.name ?? "", text]))
    }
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
// Live answer-hash tail bound (G1): a conversation retains only the
// most recent answer hashes, exactly the tail a durable checkpoint
// stores (checkpoint.MAX_ANSWER_HASHES; pinned equal by test — this
// module cannot import checkpoint.mjs, which imports digest from
// here). entry.answers keeps the exact total, so history proof is
// total count + retained tail at its true offset, identical to the
// checkpoint proof; older answers are count-proven, not re-read.
export const MAX_ANSWER_HASH_TAIL = 128
export function appendAnswerHash(entry, hash) {
  entry.answerHashes.push(hash)
  if (entry.answerHashes.length > MAX_ANSWER_HASH_TAIL)
    entry.answerHashes.splice(0, entry.answerHashes.length - MAX_ANSWER_HASH_TAIL)
  return entry.answerHashes
}
function rememberBounded(set, value) {
  set.add(value)
  while (set.size > MAX_GUARDS) set.delete(set.values().next().value)
}

// One pool per site/account. Only hashes + last answer stay in memory; no
// transcript, private URL or mapping to a website chat ID is written to disk.
//
// F6 tab isolation: one live conversation owns one tab. Callers claim a
// conversation through claim(), which performs find + reservation in one
// synchronous section (no await between lookup and marking), so parallel
// parent/child turns can never both believe they own the same entry or
// scope. A continuation for a busy entry queues FIFO as "entry-wait"
// without holding a turn slot; a new conversation at the tab bound queues
// FIFO as "tab-wait" instead of evicting a live conversation or exceeding
// maxConversations. The reservation counts toward the bound before any
// tab is opened, and rollback of an unattached reservation does not burn
// the host scope.
//
// sharedPage/detachPage/detached are deprecated: detachPage is a no-op and
// no entry is ever detached. sharedPage is retained only so the legacy
// runtime's connected anchor tab (ownPage:false entries) is not closed by
// retirement until the runtime gives every conversation its own tab and
// drops the flag. Reusing a page that a live (busy/awaiting-tool/
// uncertain/claim-queued) entry owns fails closed with
// BROWSER_CONVERSATION_CONFLICT; reusing a completed idle entry's page
// retires that entry (remembered closed) instead of mixing histories.
// Bounded tab close (cycle 76 H75-6): claim eviction awaited
// retire(), which awaited page.close() unbounded, so one hung tab
// close hung the claim (and stale retire/create eviction/sweep/
// dispose) forever. Every awaited close in this pool races this
// bound; the entry is already retired/removed before the close,
// so proceeding past the bound never mixes histories — at worst
// the physical tab lingers for manual close. Sanitized and capped
// so configuration can never reintroduce an unbounded wait.
export const PAGE_CLOSE_TIMEOUT_MS = 5_000
const PAGE_CLOSE_TIMEOUT_MAX_MS = 30_000
export class ConversationPool {
  constructor({ maximum = 8, idleMs = 20 * 60_000, clock = Date.now, sharedPage = false, queueMaximum = 32, closeTimeoutMs = PAGE_CLOSE_TIMEOUT_MS } = {}) {
    this.closeTimeoutMs = Number.isFinite(closeTimeoutMs) && closeTimeoutMs > 0
      ? Math.min(closeTimeoutMs, PAGE_CLOSE_TIMEOUT_MAX_MS)
      : PAGE_CLOSE_TIMEOUT_MS
    this.pageCloseTimeouts = 0
    this.lastPageCloseDiagnostic = null
    this.lastUncertainClearDiagnostic = null
    this.lastUncertainRetireDiagnostic = null
    // Tabs quarantined by a force-retire of an uncertain entry
    // (H78-5): the entry is gone but its tab is reconciliation
    // evidence, so the page stays named here and can never return
    // to warm reuse, promotion or page reuse while quarantined.
    this.quarantinedPages = new Set()
    this.sharedPage = sharedPage
    this.maximum = maximum
    this.idleMs = idleMs
    this.clock = clock
    this.queueMaximum = queueMaximum
    this.entries = new Map()
    this.usedScopes = new Set()
    this.tabWaiters = []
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
  isAwaiting(entry) { return !!entry.awaitingToolCallId }
  claimQueued(entry) { return (entry.claimWaiters?.length || 0) > 0 }
  // Live entries own their tab: never evict, sweep, warm-reuse or
  // page-reuse under them. Completed-idle is the only evictable shape.
  isLiveEntry(entry) {
    return entry.busy || entry.reservation || this.isAwaiting(entry)
      || this.claimQueued(entry) || this.isUncertainEntry(entry)
  }
  isEvictable(entry) {
    return entry.answers > 0 && !this.isLiveEntry(entry)
  }
  pageHasLiveEntry(page) {
    return [...this.entries.values()].some((entry) => entry.page === page && this.isLiveEntry(entry))
  }
  claimCounts() {
    const entries = [...this.entries.values()]
    return {
      entries: entries.length,
      busy: entries.filter((entry) => entry.busy).length,
      awaiting: entries.filter((entry) => this.isAwaiting(entry)).length,
      reservations: entries.filter((entry) => entry.reservation).length,
      entryWaiters: entries.reduce((total, entry) => total + (entry.claimWaiters?.length || 0), 0),
      tabWaiters: this.tabWaiters.length,
      warmPages: this.warmPages.size,
      uncertain: this.uncertain.size,
      guardSaturated: this.uncertainSaturated ? 1 : 0,
      pageCloseTimeouts: this.pageCloseTimeouts
    }
  }
  releaseWarm(page) {
    if (!page || page.isClosed() || recordedNavigationFailure(page)) return
    // A tab carrying an uncertain turn is evidence for reconciliation;
    // warming it would let another probe navigate it home and destroy
    // the landed-answer state before round 2 can reconcile. A busy
    // completed probe may be released warm during cleanup; acquire/
    // promote/sweep guards refuse to reuse or close it while any live
    // entry still owns it, so histories cannot mix.
    if (this.pageHasUncertain(page)) return
    if (!this.warmPages.has(page) && this.warmPages.size >= this.warmMaximum) {
      // Beyond the warm bound a finished probe tab closes as before;
      // tabs in the window stay bounded.
      void this._closePageBounded(page, "release-warm-overflow")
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
      // evidence, or still belongs to a live conversation / an
      // operation finishing cleanup.
      if (this.pageHasUncertain(page)) {
        // A quarantined evidence tab must not even read as warm.
        this.warmPages.delete(page)
        continue
      }
      if (this.pageHasLiveEntry(page)) continue
      this.warmPages.delete(page)
      return page
    }
    return null
  }
  promoteWarm(page) {
    // If the recorded connected tab was closed, a completed or
    // provably-undispatched same-profile warm tab is an existing safe
    // anchor. Remove it from the probe pool; never promote an
    // uncertain turn's evidence page or a live conversation's tab.
    // Completed entries still referencing the page are retired first
    // (remembered closed): a promoted anchor must never carry a
    // continuable entry, or catalogue recovery would detach it.
    if (!this.warmPages.has(page) || page.isClosed() || recordedNavigationFailure(page)
      || this.pageHasUncertain(page) || this.pageHasLiveEntry(page)) return false
    this.warmPages.delete(page)
    for (const entry of [...this.entries.values()]) if (entry.page === page) this.rememberClosed(entry)
    return true
  }
  pageHasBusyEntry(page) {
    return [...this.entries.values()].some((entry) => entry.page === page && entry.busy)
  }
  pageHasUncertain(page) {
    if (!page) return false
    if (this.quarantinedPages.has(page)) return true
    if ([...this.entries.values()].some((entry) => entry.page === page && entry.uncertainSaturated)) return true
    return [...this.uncertain.values()].some((record) => {
      // H78-5: the record keeps its own page binding, so retiring
      // (removing) the originating entry cannot orphan the guard
      // and launder its evidence tab back into warm reuse.
      if (record.page === page) return true
      const entry = record.entryId ? this.entries.get(record.entryId) : null
      return entry?.page === page
    })
  }
  // A quarantined tab is released only when no uncertain record
  // still binds it (reconciliation cleared its guard); a
  // saturated guard never releases within this pool lifetime.
  _releaseQuarantineIfClear() {
    if (this.uncertainSaturated) return
    for (const page of [...this.quarantinedPages])
      if (![...this.uncertain.values()].some((record) =>
        record.page === page
        || (record.entryId
          && this.entries.get(record.entryId)?.page === page)))
        this.quarantinedPages.delete(page)
  }
  isUncertainEntry(entry) {
    return entry?.uncertainSaturated === true
      || [...this.uncertain.values()].some((record) => record.entryId === entry.id)
  }
  // Saturated guard: exact completed caches stay readable (they dispatch
  // nothing), but every new send, continuation or fresh reservation is
  // refused until the host/plugin restarts with a fresh pool.
  assertGuardNotSaturated() {
    if (this.uncertainSaturated)
      throw sessionCapacityError("uncertain-turn safety guard is full; no new website messages can be sent until the host restarts", { restart: true })
  }
  isWarm(page) { return this.warmPages.has(page) }
  // A warm tab reused by a newer probe may still be referenced by a
  // completed entry until page reuse retires it; retiring an entry
  // must never close a page another entry or the warm pool still uses.
  pageSharedWithOther(entry) {
    return this.isWarm(entry.page)
      || [...this.entries.values()].some((other) => other !== entry && other.page === entry.page)
  }
  closedFingerprint(keys, agent, model) {
    // Always model-scoped: identical probe transcripts on different
    // models are different conversations on every site, not only on
    // the legacy shared-tab sites.
    return digest(JSON.stringify([model, requestFingerprint(keys, agent)]))
  }
  detachPage(_page) {
    // Deprecated no-op (F6): conversations own their tabs and are
    // never detached by a sibling, catalogue discovery or anchor
    // adoption. Retained only so legacy runtime call sites do not
    // crash before they are removed; it must not orphan any entry.
  }
  _isContinuation(candidate, keys, messages = []) {
    if (!candidate || !candidate.expected.length || keys.length <= candidate.expected.length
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
  find(identity, { allowBusy = false } = {}) {
    const { key = null, agent = "", model, keys, messages = [], freshStart = false } = identity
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
    const isContinuation = (candidate) => this._isContinuation(candidate, keys, messages)
    let entry
    if (key) {
      entry = managedId(key) ? this.entries.get(key) : [...this.entries.values()].find((item) => item.scope === `${agent}\0${key}`)
      if (entry && entry.agent !== agent) throw conversationConflict("conflict-agent-mismatch")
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
        // Identity collision guard (F6): scope reuse while the entry
        // is busy, awaiting a tool result, uncertain or claim-queued
        // is a conflict, never a stale-retire. Same-name parallel
        // subagents that share a session key must not destroy the
        // first child's live conversation. Stale replacement remains
        // only for a completed idle entry.
        if (this.isLiveEntry(entry)) throw conversationConflict("conflict-identity-live", "conversation identity is already in use by a live conversation")
        if (uncertainBlocks) throw new Error("BROWSER_TURN_UNCERTAIN")
        this.assertGuardNotSaturated()
        return { stale: entry }
      }
    } else {
      const allMatches = [...this.entries.values()].filter((item) => item.agent === agent && item.model === model
        && isContinuation(item))
      if (allMatches.length > 1) throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
      entry = allMatches[0]
      // A busy inferred continuation is never a fresh conversation:
      // claim() queues on it (entry-wait); legacy find() fails closed.
      if (entry?.busy && !allowBusy) throw new Error("BROWSER_CONVERSATION_BUSY")
      if (!entry && !fresh && [...this.entries.values()].some((item) => item.agent === agent && item.model === model && same(keys, item.request))) throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
    }
    if (!entry) {
      // Keyed/agent: changing host key or model is not permission to
      // replay an uncertain turn. Fresh probes: only the same model's
      // mark blocks (see uncertainBlocks). Independent agent
      // namespaces do not inherit this guard.
      if (uncertainBlocks) throw new Error("BROWSER_TURN_UNCERTAIN")
      this.assertGuardNotSaturated()
      return null
    }
    if (entry.reservation) throw new Error("BROWSER_CONVERSATION_BUSY")
    if (entry.page?.isClosed()) { this.rememberClosed(entry); throw new Error("BROWSER_CONVERSATION_CLOSED") }
    if (entry.model !== model) throw conversationConflict("conflict-model-mismatch")
    // lastUsed refreshes only on a validated hit (cached exact
    // retry or a history-validated continuation below): refreshing
    // before the busy/uncertain/history/tool checks let a refused
    // probe keep an idle entry artificially young forever, so LRU
    // eviction and idle sweep never reclaimed it (cycle 41 H40-12).
    if (entry.request.length && same(keys, entry.request)) {
      entry.lastUsed = this.clock()
      return { entry, cached: true }
    }
    // Legacy find() must not hand a busy entry to a second dispatcher;
    // claim() is the queueing path. Cached exact retries above are
    // still served while a sibling/next turn generates.
    if (entry.busy && !allowBusy) throw new Error("BROWSER_CONVERSATION_BUSY")
    if (uncertainBlocks) throw new Error("BROWSER_TURN_UNCERTAIN")
    // Keep the legacy hash-only helper contract for direct callers, but
    // require full host history whenever a tool call is outstanding. Runtime
    // requests always include messages, so a tool result is still correlated
    // against the exact pending call ID before the website is resumed.
    const hasMessageHistory = Array.isArray(messages) && messages.length > 0
    const tail = hasMessageHistory ? messages.slice(entry.expected.length) : []
    if (keys.length !== entry.expected.length + 1 || !same(keys.slice(0, -1), entry.expected)
      || hasMessageHistory && (tail.length !== 1 || !["user", "tool"].includes(tail[0]?.role)))
      throw conversationConflict("conflict-history-mismatch")
    if (hasMessageHistory && tail[0]?.role === "tool") {
      if (!entry.awaitingToolCallId || tail[0].tool_call_id !== entry.awaitingToolCallId)
        throw new Error("BROWSER_TOOL_RESULT_INVALID")
      this.assertGuardNotSaturated()
      entry.lastUsed = this.clock()
      return { entry, cached: false, toolResults: tail }
    }
    if (entry.awaitingToolCallId) throw new Error("BROWSER_TOOL_RESULT_INVALID")
    this.assertGuardNotSaturated()
    entry.lastUsed = this.clock()
    return { entry, cached: false, toolResults: [] }
  }
  _abortError(signal, stage) {
    const error = signal?.reason ?? new DOMException("Aborted", "AbortError")
    if (error instanceof Error && Object.isExtensible(error)) {
      try {
        Object.defineProperties(error, {
          browserStage: { value: stage, configurable: true },
          dispatchAttempted: { value: false, configurable: true }
        })
      } catch { /* reason object already tagged; abort still wins */ }
    }
    return error
  }
  _waiterTotal() {
    return this.tabWaiters.length
      + [...this.entries.values()].reduce((total, entry) => total + (entry.claimWaiters?.length || 0), 0)
  }
  _enqueueWaiter(queue, stage, { signal, onWait, queueTimeoutMs = null, deadline = null } = {}) {
    if (this._waiterTotal() >= this.queueMaximum) throw sessionCapacityError(`claim waiter queue is full (${this.queueMaximum}); nothing was dispatched`)
    const waiter = { stage, signal, ready: false, settled: false, resolve: null, reject: null, promise: null, onAbort: null, timer: null }
    waiter.promise = new Promise((resolve, reject) => { waiter.resolve = resolve; waiter.reject = reject })
    // Queue time cap (lane D): every waiter expires precisely and is
    // removed, so its turn can never claim/dispatch later. The cap
    // covers the whole queue stay, including re-waits after a wake
    // that did not claim. A host-turn deadline bounds it further.
    const capMs = resolveQueueWaitMs({ queueTimeoutMs, deadline })
    waiter.timer = setTimeout(() => {
      const index = queue.indexOf(waiter)
      if (index < 0 || waiter.settled) return
      queue.splice(index, 1)
      waiter.settled = true
      waiter.reject(queueTimeoutError(stage, capMs))
      this._wakeWaiter(queue)
    }, capMs)
    // Awaited bound: keep the timer ref'd. An unref'd bound lets the
    // event loop drain while this promise is still unsettled.
    waiter.onAbort = () => {
      const index = queue.indexOf(waiter)
      if (index < 0 || waiter.settled) return
      queue.splice(index, 1)
      waiter.settled = true
      clearTimeout(waiter.timer)
      waiter.reject(this._abortError(signal, stage))
      // Removing a head waiter may unblock the next in line.
      this._wakeWaiter(queue)
    }
    if (signal) {
      if (signal.aborted) { clearTimeout(waiter.timer); throw this._abortError(signal, stage) }
      signal.addEventListener("abort", waiter.onAbort, { once: true })
    }
    queue.push(waiter)
    try { onWait?.(stage) } catch { /* observer must not break queueing */ }
    return waiter
  }
  _removeWaiter(queue, waiter) {
    if (!waiter) return
    const index = queue.indexOf(waiter)
    if (index >= 0) queue.splice(index, 1)
    waiter.settled = true
    if (waiter.timer) clearTimeout(waiter.timer)
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort)
  }
  _wakeWaiter(queue) {
    // Wake only the FIFO head. It stays queued until its claim loop
    // retries, so sweep/eviction still see it as claim-queued and a
    // later arrival cannot jump ahead of it.
    const waiter = queue.find((candidate) => !candidate.ready && !candidate.settled)
    if (!waiter) return
    waiter.ready = true
    waiter.resolve()
  }
  _wakeEntryWaiter(entry) { if (entry?.claimWaiters) this._wakeWaiter(entry.claimWaiters) }
  _wakeTabWaiter() { this._wakeWaiter(this.tabWaiters) }
  _claimHandle(kind, entry, toolResults = []) {
    let released = false
    const handle = {
      kind, entry, cached: kind === "cached", toolResults,
      attach: (page, options) => this._attachReservation(entry, page, options),
      release: () => {
        if (released) return
        released = true
        this._releaseClaim(kind, entry)
      },
      rollback: async () => {
        if (released) return
        released = true
        await this._rollbackClaim(kind, entry)
      }
    }
    return handle
  }
  _releaseClaim(kind, entry) {
    if (kind === "cached") return
    if (kind === "reservation" && !entry.page) {
      // Unattached reservation rollback: scope was never burned
      // (usedScopes is added only on attach), so it stays reusable.
      this.entries.delete(entry.id)
      this._wakeEntryWaiter(entry)
      this._wakeTabWaiter()
      return
    }
    entry.busy = false
    entry.lastUsed = this.clock()
    this._wakeEntryWaiter(entry)
    this._wakeTabWaiter()
  }
  async _rollbackClaim(kind, entry) {
    if (kind !== "reservation") { this._releaseClaim(kind, entry); return }
    if (!entry.page) { this._releaseClaim(kind, entry); return }
    if (!entry.submitted && entry.answers === 0 && !entry.request.length) {
      entry.busy = false
      await this.discardUnsubmitted(entry)
      return
    }
    // Submitted/completed turns cannot be rolled back; just unbusy.
    this._releaseClaim(kind, entry)
  }
  _attachReservation(entry, page, { ownPage = true } = {}) {
    if (!entry.reservation || entry.page) throw conversationConflict("conflict-reservation-state")
    if (!page || page.isClosed()) throw new Error("BROWSER_CONVERSATION_CLOSED")
    this._reusePageGuard(page, entry)
    this.warmPages.delete(page)
    entry.page = page
    entry.ownPage = ownPage
    entry.reservation = false
    if (entry.hostKey) this.usedScopes.add(entry.scope)
    return entry
  }
  // Page reuse never mixes histories: a live owner fails closed, a
  // completed idle owner is retired (remembered closed) first.
  _reusePageGuard(page, except = null) {
    // H78-5: an uncertain turn's evidence tab is never reusable,
    // even after its entry was force-retired (orphaned guard).
    if (this.pageHasUncertain(page))
      throw conversationConflict("conflict-tab-live",
        "tab carries an uncertain dispatched turn and is quarantined as reconciliation evidence; it was not reused, navigated or warmed",
        { dispatchAttempted: false,
          nextStep: "do-not-resend: reconcile the uncertain turn from that tab's evidence before any new dispatch; use a different tab for a new conversation" })
    const others = [...this.entries.values()].filter((entry) => entry !== except && entry.page === page)
    if (others.some((entry) => this.isLiveEntry(entry)))
      throw conversationConflict("conflict-tab-live", "tab already belongs to a live conversation")
    for (const entry of others) this.rememberClosed(entry)
  }
  _newEntry({ key = null, agent = "", model, keys = [] }, page, ownPage, reservation) {
    const id = `conv-${randomUUID()}`
    const scope = key ? `${agent}\0${key}` : `${agent}\0${id}`
    const entry = {
      id, scope, hostKey: key, agent, model, page, ownPage,
      busy: reservation, reservation, retiring: false, claimWaiters: [],
      fingerprint: requestFingerprint(keys, agent), inFlightKeys: [...keys], lastUsed: this.clock(),
      answers: 0, request: [], expected: [], answer: "", answerHash: null,
      answerHashes: [], assistantMessage: null, awaitingToolCallId: null, submitted: false
    }
    this.entries.set(id, entry)
    return entry
  }
  // One synchronous claim attempt: find + mark with no await between,
  // so concurrent claims are atomic against each other. Returns a
  // handle, a wait instruction, or a retirement the caller must await
  // (the retiring/reserved entries are already marked, so no other
  // claim can take them in the meantime).
  _tryClaim(identity, { tabHead = false, entryHead = null } = {}) {
    const { key = null, agent = "", model, keys, messages = [], freshStart = false } = identity
    const fingerprint = requestFingerprint(keys, agent)
    let target = null
    if (key) {
      target = managedId(key) ? this.entries.get(key)
        : [...this.entries.values()].find((item) => item.scope === `${agent}\0${key}`)
      if (target && target.agent !== agent) throw conversationConflict("conflict-agent-mismatch")
    } else {
      const matches = [...this.entries.values()].filter((item) => item.agent === agent
        && item.model === model && this._isContinuation(item, keys, messages))
      if (matches.length > 1) throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
      target = matches[0] ?? null
    }
    if (target?.retiring) return { waitEntry: target }
    if (target?.reservation) {
      // Duplicate claim for a scope whose tab is still opening: the
      // identical turn queues behind it; a different transcript or
      // model under the same identity is a collision.
      if (key && target.fingerprint === fingerprint && target.model === model) return { waitEntry: target }
      throw conversationConflict("conflict-identity-live", "conversation identity is already in use by a live conversation")
    }
    if (target?.busy) {
      if (target.submitted && target.agent === agent && target.model === model
        && target.fingerprint === fingerprint) throw new Error("BROWSER_TURN_UNCERTAIN")
      if (target.model !== model) throw conversationConflict("conflict-model-mismatch")
      if (target.request.length && same(keys, target.request))
        return { handle: this._claimHandle("cached", target) }
      this.assertGuardNotSaturated()
      if (this._isContinuation(target, keys, messages)) return { waitEntry: target }
      // Duplicate of, or a follow-up extending, the in-flight turn
      // queues behind it and re-validates exact history on wake
      // (a wrong assumed answer then conflicts, nothing dispatched).
      const inFlight = target.inFlightKeys ?? []
      if (inFlight.length && keys.length >= inFlight.length
        && same(keys.slice(0, inFlight.length), inFlight)) return { waitEntry: target }
      if (key && freshStart && !managedId(key))
        throw conversationConflict("conflict-identity-live", "conversation identity is already in use by a live conversation")
      // Branch / skipped tool result / other precise shapes: let
      // find() produce the exact error without queueing.
      this.find(identity, { allowBusy: true })
      throw new Error("BROWSER_CONVERSATION_BUSY")
    }
    const found = this.find(identity, { allowBusy: true })
    if (found?.cached) return { handle: this._claimHandle("cached", found.entry) }
    if (found?.stale) {
      // Completed idle only (find() conflicts on live entries): mark
      // retiring synchronously, retire outside the atomic section,
      // then retry as a fresh reservation.
      found.stale.retiring = true
      found.stale.busy = true
      return { retireStale: found.stale }
    }
    if (found?.entry) {
      if (found.entry.busy) return { waitEntry: found.entry }
      // FIFO fairness: a woken entry waiter retries before any later
      // arrival may take the entry.
      if (this.claimQueued(found.entry) && entryHead !== found.entry)
        return { waitEntry: found.entry }
      found.entry.busy = true
      found.entry.lastUsed = this.clock()
      // The claimed turn is the in-flight fingerprint for duplicate
      // submitted-turn detection until completion records it.
      found.entry.fingerprint = fingerprint
      found.entry.inFlightKeys = [...keys]
      return { handle: this._claimHandle("entry", found.entry, found.toolResults) }
    }
    if (!key && messages.some((message) => message?.role === "assistant"))
      throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
    // New conversation: reserve the tab slot before any tab opens.
    if (key && !this.usedScopes.has(`${agent}\0${key}`)) {
      const reservedScopes = [...this.entries.values()]
        .filter((entry) => entry.reservation && entry.hostKey && !this.usedScopes.has(entry.scope)).length
      if (this.usedScopes.size + reservedScopes >= 1024)
        throw sessionCapacityError("conversation-scope limit reached for this runtime; restart the host/plugin to reset it", { restart: true })
    }
    if (this.entries.size >= this.maximum) {
      const evictable = [...this.entries.values()].filter((entry) => this.isEvictable(entry))
        .sort((a, b) => a.lastUsed - b.lastUsed)[0]
      if (!evictable || (this.tabWaiters.length && !tabHead)) return { waitTab: true }
      evictable.retiring = true
      evictable.busy = true
      const entry = this._newEntry(identity, null, true, true)
      return { handle: this._claimHandle("reservation", entry), evict: evictable }
    }
    if (this.tabWaiters.length && !tabHead) return { waitTab: true }
    const entry = this._newEntry(identity, null, true, true)
    return { handle: this._claimHandle("reservation", entry) }
  }
  // Claim a conversation turn. Outcomes: cached (serve, no tab/slot),
  // entry (continuation marked busy), or reservation (new scope, busy,
  // page:null — caller opens its own tab and handle.attach(page)).
  // Busy continuations queue as entry-wait, new conversations at the
  // tab bound queue as tab-wait; both FIFO, bounded, and abort removes
  // the waiter so it never dispatches later. onWait(stage) observes
  // queueing for holder.stage diagnostics. Release/rollback on every
  // exit path.
  async claim(identity, { signal, onWait, queueTimeoutMs = null, deadline = null } = {}) {
    if (signal?.aborted) throw this._abortError(signal, "queued")
    // H40-5: one overall wait budget across entry-wait/tab-wait
    // switches; re-enqueueing must not mint a fresh cap each time.
    const claimWaitDeadline = Date.now()
      + resolveQueueWaitMs({ queueTimeoutMs, deadline })
    const remainingQueueMs = () =>
      Math.max(1, claimWaitDeadline - Date.now())
    let entryWaiter = null, entryWaiterEntry = null, tabWaiter = null
    const cleanupWaiters = () => {
      if (entryWaiterEntry) this._removeWaiter(entryWaiterEntry.claimWaiters, entryWaiter)
      this._removeWaiter(this.tabWaiters, tabWaiter)
      entryWaiter = entryWaiterEntry = tabWaiter = null
    }
    try {
      for (;;) {
        const tabHead = !!tabWaiter && this.tabWaiters[0] === tabWaiter
        const entryHead = entryWaiter && entryWaiterEntry?.claimWaiters?.[0] === entryWaiter
          ? entryWaiterEntry : null
        const result = this._tryClaim(identity, { tabHead, entryHead })
        if (result.waitEntry) {
          const entry = result.waitEntry
          if (!entryWaiter || entryWaiterEntry !== entry) {
            if (entryWaiterEntry) this._removeWaiter(entryWaiterEntry.claimWaiters, entryWaiter)
            entry.claimWaiters ??= []
            entryWaiter = this._enqueueWaiter(entry.claimWaiters, "entry-wait", { signal, onWait, queueTimeoutMs: remainingQueueMs(), deadline })
            entryWaiterEntry = entry
          } else {
            entryWaiter.ready = false
            entryWaiter.promise = new Promise((resolve, reject) => {
              entryWaiter.resolve = resolve; entryWaiter.reject = reject
            })
          }
          await entryWaiter.promise
          if (signal?.aborted) throw this._abortError(signal, "entry-wait")
          continue
        }
        if (result.waitTab) {
          if (!tabWaiter) {
            tabWaiter = this._enqueueWaiter(this.tabWaiters, "tab-wait", { signal, onWait, queueTimeoutMs: remainingQueueMs(), deadline })
          } else {
            tabWaiter.ready = false
            tabWaiter.promise = new Promise((resolve, reject) => {
              tabWaiter.resolve = resolve; tabWaiter.reject = reject
            })
          }
          await tabWaiter.promise
          if (signal?.aborted) throw this._abortError(signal, "tab-wait")
          continue
        }
        if (result.retireStale) {
          const retired = await this.retire(result.retireStale)
          if (!retired) throw conversationConflict("conflict-retire-live",
            "stale conversation did not retire before the fresh claim; nothing was dispatched",
            { dispatchAttempted: false,
              nextStep: "finish or close the live conversation in its tab, then retry; do not resend the fresh turn until the stale entry retires" })
          if (signal?.aborted) throw this._abortError(signal, "queued")
          continue
        }
        const waitedEntry = entryWaiterEntry
        cleanupWaiters()
        if (waitedEntry && result.handle.entry !== waitedEntry) this._wakeEntryWaiter(waitedEntry)
        if (result.evict) {
          const retired = await this.retire(result.evict)
          if (!retired || signal?.aborted) {
            await result.handle.rollback()
            if (signal?.aborted) throw this._abortError(signal, "tab-wait")
            const error = new Error("BROWSER_SESSION_CAPACITY: tab-wait; eviction of a completed idle conversation did not retire, so no tab slot freed; nothing was dispatched")
            Object.defineProperties(error, {
              innerStage: { value: "queue-capacity", configurable: true },
              notDispatched: { value: true, configurable: true },
              dispatchAttempted: { value: false, configurable: true },
              nextStep: { value: "finish or close a live conversation tab, then retry; the eviction target was not dispatched to", configurable: true }
            })
            throw error
          }
        }
        return result.handle
      }
    } catch (error) {
      const waitedEntry = entryWaiterEntry
      cleanupWaiters()
      // A removed head waiter must not strand the next in line.
      if (waitedEntry) this._wakeEntryWaiter(waitedEntry)
      this._wakeTabWaiter()
      throw error
    }
  }
  async create(page, identity, { ownPage, reservation = null } = {}) {
    const { key = null, agent = "", model, keys = [] } = identity
    this.assertGuardNotSaturated()
    if (reservation) {
      const entry = reservation.entry ?? reservation
      return this._attachReservation(entry, page, { ownPage: ownPage ?? true })
    }
    if (!page || page.isClosed()) throw new Error("BROWSER_CONVERSATION_CLOSED")
    if (key && [...this.entries.values()].some((entry) => entry.scope === `${agent}\0${key}`))
      throw conversationConflict("conflict-identity-live", "conversation identity is already in use by a live conversation")
    if (key && !this.usedScopes.has(`${agent}\0${key}`) && this.usedScopes.size >= 1024)
      throw sessionCapacityError("conversation-scope limit reached for this runtime; restart the host/plugin to reset it", { restart: true })
    // Synchronous section: page-reuse guard, eviction choice and
    // entry insertion happen before any await, so concurrent creates
    // cannot both pass the bound or take the same live tab. The hard
    // bound is never exceeded once the eviction settles; when nothing
    // completed-idle is evictable this fails closed instead of
    // silently overflowing (claim() queues as tab-wait instead).
    this._reusePageGuard(page)
    let evict = null
    if (this.entries.size >= this.maximum) {
      evict = [...this.entries.values()].filter((entry) => this.isEvictable(entry))
        .sort((a, b) => a.lastUsed - b.lastUsed)[0] ?? null
      if (!evict) throw sessionCapacityError("tab-wait; conversation tab bound reached and no completed idle conversation can be evicted; nothing was dispatched")
      evict.retiring = true
      evict.busy = true
    }
    this.warmPages.delete(page)
    // Only host-supplied keys need scope memory: a generated conv-* ID is
    // already refused after retirement by the managedId branch in find().
    // Remembering every generated scope bricked the pool after 1024
    // keyless probes (model tests) for the runtime's lifetime.
    const entry = this._newEntry(identity, page, ownPage ?? !this.sharedPage, false)
    if (key) this.usedScopes.add(entry.scope)
    if (evict) {
      const retired = await this.retire(evict)
      if (!retired) {
        this.entries.delete(entry.id)
        throw sessionCapacityError("tab-wait; eviction did not retire, so no tab slot freed; nothing was dispatched")
      }
    }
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
    // Per-turn accumulation (cycle 60 H59-2): the map key carries
    // the originating entry, so a second uncertain turn with the
    // same transcript/agent/model scope ADDS its guard instead of
    // overwriting the first turn's — overwriting erased the first
    // entry's quarantine (isUncertainEntry/pageHasUncertain) and
    // let the second turn's completion clear the only guard while
    // the first turn was still unresolved (duplicate send). Only a
    // re-mark of the same entry in the same scope replaces its own
    // record. A mark with no entry is a distinct unknown turn and
    // always accumulates under a fresh discriminator.
    const scopeKey = this.uncertainKey(keys, agent, model)
    const key = entry?.id ? `${scopeKey}\0entry:${entry.id}`
      : `${scopeKey}\0turn:${randomUUID()}`
    if (!this.uncertain.has(key) && this.uncertain.size >= MAX_GUARDS) {
      // Do not evict a previous replay guard to make room. The overflow
      // request cannot be safely reconciled by fingerprint, so quarantine
      // its originating entry and latch this pool closed to new dispatches.
      this.uncertainSaturated = true
      if (entry) entry.uncertainSaturated = true
      return null
    }
    this.uncertain.delete(key)
    // ownerModel is the model of the turn that actually dispatched,
    // even when the guard itself is transcript-wide (model null for
    // keyed/agent turns). clearUncertain needs it to tell this
    // turn's unscoped guard from another model's: every runtime
    // clear caller passes a concrete model, never null.
    const record = { keys: [...keys], agent, model, entryId: entry?.id ?? null,
      page: entry?.page ?? null,
      ownerModel: model ?? entry?.model ?? null,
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
    // Guards accumulate per turn (H59-2), so several records can
    // share one scope: return the earliest unresolved one (Map
    // insertion order) so reconciliation resolves turns FIFO and
    // never skips the first turn's evidence for a later turn's.
    // A model-scoped guard wins for its own model; otherwise the
    // earliest transcript-wide (unscoped) guard applies.
    if (!Array.isArray(keys)) return null
    const candidates = [...this.uncertain.values()].filter((record) =>
      record && record.agent === agent
      && Array.isArray(record.keys) && same(record.keys, keys))
    if (model) {
      const scoped = candidates.find((record) => record.model === model)
      if (scoped) return scoped
    }
    return candidates.find((record) => record.model == null) ?? null
  }
  hasUncertainTranscript(keys, agent = "") {
    const fingerprint = requestFingerprint(keys, agent)
    return [...this.uncertain.values()].some((record) => record.fingerprint === fingerprint)
  }
  // Scoped clearing (bug-hunt D1): only guards for this exact
  // transcript, agent and model scope are removed. The previous
  // form always deleted the transcript-wide (unscoped) fingerprint
  // as well as the model-scoped key, so one turn completing or
  // reconciling deleted another turn's guard for the same
  // transcript and permitted a duplicate send: a model-B probe
  // cleared a keyed turn's unscoped guard, and a keyed completion
  // cleared a same-transcript probe guard. A model-scoped guard
  // clears only for its own model; an unscoped guard clears for
  // null model, or for the owning turn's model recorded at mark
  // time (ownerModel) — an unscoped guard whose owner model is
  // unknown is never cleared by a model-scoped call (fail closed).
  // When the owning entry is known (complete()), only that
  // entry's own guards clear: a guard recorded for a different
  // entry, or for an unknown turn (entryId null), survives even
  // within the same scope. H78-2: every runtime caller that knows
  // its entry must pass it — a scope-only clear from a caller
  // reconciling a later same-scope turn resolved the earliest
  // guard instead, erasing another entry's quarantine while its
  // own guard stayed (duplicate-send invite for the first turn,
  // wedge for the second). Without an entry, one call resolves
  // ONE turn — the earliest matching guard's entry group — so a
  // scope-only reconciliation clear (only for a caller that just
  // examined uncertainRecord's earliest record) can never erase a
  // second unresolved turn's guard for the same transcript
  // (H59-2); the surviving guard keeps blocking replay until its
  // own turn is reconciled. Returns the cleared count; a clear
  // that leaves same-scope guards behind records the exact
  // why/where/innerStage/nextStep diagnostic for the monitor.
  clearUncertain(keys, agent = "", model = null, entry = null) {
    if (!Array.isArray(keys)) return 0
    const matches = [...this.uncertain].filter(([, record]) => {
      if (!record || record.agent !== agent
        || !Array.isArray(record.keys) || !same(record.keys, keys)) return false
      const scoped = record.model != null
      return model == null
        ? !scoped
        : scoped ? record.model === model : record.ownerModel === model
    })
    if (!matches.length) return 0
    // Mirror uncertainRecord's preference (own-model scoped guard
    // before a transcript-wide one) so a scope-only clear resolves
    // the same turn reconciliation just examined, not an older
    // unscoped guard belonging to another entry.
    const preferred = model == null ? matches
      : [...matches.filter(([, record]) => record.model === model),
        ...matches.filter(([, record]) => record.model == null)]
    const ownerId = entry ? entry.id : preferred[0][1].entryId ?? null
    let cleared = 0
    for (const [key, record] of matches)
      if ((record.entryId ?? null) === ownerId) {
        this.uncertain.delete(key); cleared++
      }
    const remaining = matches.length - cleared
    if (remaining > 0) this.lastUncertainClearDiagnostic = {
      innerStage: "reconcile-uncertain", where: "clearUncertain",
      why: entry && cleared === 0
        ? "the reconciled entry owns no uncertain guard in this scope, so no guard was cleared; the same-scope guard belongs to another entry or an unknown turn and keeps blocking replay"
        : `${cleared} uncertain guard(s) for the reconciled turn cleared; ${remaining} same-scope guard(s) for another turn remain and keep blocking replay until that turn is reconciled`,
      nextStep: "do-not-resend: reconcile the remaining uncertain turn from its originating tab's evidence before any new dispatch of this transcript"
    }
    if (cleared > 0) this._releaseQuarantineIfClear()
    return cleared
  }
  complete(entry, keys, answer, assistantMessage = { role: "assistant", content: answer }, { internalToolTurn = false, alreadyRecorded = false } = {}) {
    // Busy/stale guard: completion is the one write that records
    // the answer, expected history and answer count, so a late or
    // duplicate call must never overwrite a newer turn. The entry
    // must still be pooled (a retired entry stays retired), not a
    // reservation still opening its tab, and not retiring. While a
    // turn is busy only that turn may complete: its completion
    // keys must extend (or be extended by) the in-flight keys —
    // the runtime completes with the effective key space, which
    // can carry one more key than the claimed presented history,
    // but a stale completion for an unrelated transcript shares
    // no prefix and fails closed. An idle entry may complete a
    // landed/reconciled turn, but never the exact request it
    // already completed (no double count, no answer overwrite).
    const prefixOf = (short, long) => short.length <= long.length
      && short.every((key, index) => key === long[index])
    const refuse = (detail) => {
      throw conversationConflict("conflict-completion-state", detail, {
        dispatchAttempted: false,
        nextStep: "reconcile the uncertain turn from the originating tab's evidence, then record only that turn's non-empty landed answer; nothing was recorded, cleared or dispatched"
      })
    }
    // Validate the RESULT before any mutation (cycle 60 H59-3):
    // clearing the uncertain guard first and only then hashing /
    // keying the answer meant an empty, null or malformed result
    // erased the replay guard (and half-recorded the entry) even
    // though no valid answer had landed — the turn could then be
    // resent. Every derived value is computed up front; a refused
    // completion changes nothing and keeps the guard.
    if (!entry || this.entries.get(entry.id) !== entry
      || entry.reservation || entry.retiring)
      refuse("completion does not belong to a live pooled conversation; the uncertain-turn guard was kept")
    if (!Array.isArray(keys) || !keys.length
      || keys.some((key) => typeof key !== "string" || !key))
      refuse("completion keys are empty or malformed; the uncertain-turn guard was kept")
    if (typeof answer !== "string" || !answer.trim())
      refuse("completion answer is empty or malformed; the uncertain-turn guard was kept")
    if (!assistantMessage || typeof assistantMessage !== "object"
      || Array.isArray(assistantMessage)
      || assistantMessage.role !== "assistant"
      || (typeof assistantMessage.content !== "string"
        && !(assistantMessage.content == null
          && Array.isArray(assistantMessage.tool_calls)
          && assistantMessage.tool_calls.length))
      || (typeof assistantMessage.content === "string"
        && !assistantMessage.content.trim()
        && !(Array.isArray(assistantMessage.tool_calls)
          && assistantMessage.tool_calls.length)))
      refuse("completion assistant message is empty or malformed; the uncertain-turn guard was kept")
    let assistantKey, answerHash
    try {
      assistantKey = messageKeys([assistantMessage])[0]
      answerHash = digest(answer)
    } catch {
      refuse("completion result could not be keyed or hashed; the uncertain-turn guard was kept")
    }
    if (typeof assistantKey !== "string" || !assistantKey)
      refuse("completion assistant message is empty or malformed; the uncertain-turn guard was kept")
    // Stale-key guard (H59-3): while a turn is busy, submitted or
    // uncertain, only that turn may complete — its keys must
    // match the in-flight keys or its own uncertain guard
    // (effective keys may differ from the claimed presented keys
    // by one), be the exact continuation of the recorded
    // expected history, or match a recorded compaction alias. A
    // stale completion for another transcript must not record an
    // answer over the live/uncertain turn or clear its guard. An
    // idle entry with no live or uncertain turn keeps the legacy
    // recording contract (direct pool callers record landed
    // turns whose presented history they own).
    const inFlight = Array.isArray(entry.inFlightKeys) ? entry.inFlightKeys : []
    const expected = Array.isArray(entry.expected) ? entry.expected : []
    const aliasMatch = !!entry.compactionAlias
      && (same(keys, entry.compactionAlias.originalKeys)
        || same(keys, entry.compactionAlias.effectiveKeys))
    const continuationMatch = expected.length > 0
      && keys.length === expected.length + 1 && prefixOf(expected, keys)
    const nearMatch = (other, base = keys) => Array.isArray(other) && other.length > 0
      && Math.abs(base.length - other.length) <= 1
      && (prefixOf(other, base) || prefixOf(base, other))
    const inFlightMatch = nearMatch(inFlight)
    const guardMatch = [...this.uncertain.values()].some((record) =>
      record?.entryId === entry.id && nearMatch(record.keys))
    const liveTurn = entry.busy || entry.submitted
      || this.isUncertainEntry(entry)
    if (!internalToolTurn && liveTurn && !aliasMatch
      && !continuationMatch && !inFlightMatch && !guardMatch)
      refuse("completion keys are stale for this conversation (they match neither the in-flight/uncertain turn nor the expected history); the uncertain-turn guard was kept")
    if (entry.answers > 0 && Array.isArray(entry.request)
      && entry.request.length && same(keys, entry.request))
      refuse("completion repeats the already-recorded request; the uncertain-turn guard was kept")
    // A recorded completion supersedes any uncertain mark for the same
    // turn (reconciliation after a CAPTCHA-delayed answer landed).
    // Clearing happens only now, after full validation above.
    this.clearUncertain(keys, entry.agent, entry.model, entry)
    // Near-match guard clearing (cycle 76 H75-3): validation above
    // accepts this completion as the in-flight/uncertain turn when
    // the effective keys differ from the guard keys by one prefix
    // key (or name the other compaction alias), but clearUncertain
    // removes exact-key guards only — the guard stayed attached
    // while a continuation then claimed the entry with the
    // unresolved guard still in place. Clear exactly this entry's
    // own guards that the validated completion proves landed:
    // near-match to the completion keys, near-match to the matched
    // in-flight keys, or either compaction-alias key set. Another
    // entry's, an unknown turn's, or an unrelated transcript's
    // guard is never cleared here.
    let nearGuardsCleared = 0
    for (const [guardKey, record] of [...this.uncertain]) {
      if (record?.entryId !== entry.id || record.agent !== entry.agent
        || !Array.isArray(record.keys)) continue
      const provenLanded = nearMatch(record.keys)
        || (inFlightMatch && nearMatch(record.keys, inFlight))
        || (aliasMatch && (same(record.keys, entry.compactionAlias.originalKeys)
          || same(record.keys, entry.compactionAlias.effectiveKeys)))
      if (provenLanded) { this.uncertain.delete(guardKey); nearGuardsCleared++ }
    }
    if (nearGuardsCleared) this.lastUncertainClearDiagnostic = {
      innerStage: "reconcile-uncertain", where: "complete",
      why: `validated near-match completion cleared ${nearGuardsCleared} uncertain guard(s) belonging to this conversation; the landed answer is recorded`,
      nextStep: "the continuation may proceed from the recorded answer; do not resend the completed turn"
    }
    this._releaseQuarantineIfClear()
    entry.firstRequestHash ??= this.closedFingerprint(keys, entry.agent, entry.model)
    // Defensive copy (cycle 41 H40-9): aliasing the caller's array
    // let later caller mutation rewrite the recorded request, so
    // cached-retry/history validation compared against keys nobody
    // sent. expected below is already a fresh array.
    entry.request = [...keys]
    entry.expected = [...keys, assistantKey]
    entry.answer = answer
    entry.answerHash = answerHash
    // H78-7: a landed answer already recorded exactly once by the
    // resume path (count + hash) must not be counted/hashed again
    // when it completes as the final; only the completion fields
    // (request/expected/answer/message) are written here.
    if (!alreadyRecorded) appendAnswerHash(entry, entry.answerHash)
    entry.assistantMessage = assistantMessage
    entry.awaitingToolCallId = assistantMessage?.tool_calls?.length === 1
      ? assistantMessage.tool_calls[0].id : null
    if (!alreadyRecorded) entry.answers++
    entry.lastUsed = this.clock()
  }
  rememberClosed(entry) {
    const wasPresent = this.entries.delete(entry.id)
    if (entry.firstRequestHash) rememberBounded(this.closedRequests, entry.firstRequestHash)
    if (entry.request.length) rememberBounded(this.closedRequests, this.closedFingerprint(entry.request, entry.agent, entry.model))
    entry.answer = ""
    entry.answerHashes = []
    entry.assistantMessage = null
    entry.awaitingToolCallId = null
    if (wasPresent) {
      // Queued continuations re-validate against the closed entry
      // (precise CLOSED, nothing dispatched); tab waiters may now fit.
      this._wakeEntryWaiter(entry)
      this._wakeTabWaiter()
    }
  }
  // One bounded page close (H75-6). Never rejects and never waits
  // past closeTimeoutMs: a hung/rejecting close records an exact
  // diagnostic (why/where/innerStage/next step, no page content or
  // conversation identity) and the caller proceeds, because the
  // entry was already retired/removed before its tab close.
  async _closePageBounded(page, where) {
    if (!page) return "no-page"
    try { if (page.isClosed()) return "already-closed" } catch { /* close attempt below still bounded */ }
    let timer = null
    let closing
    // Invoke close synchronously (releaseWarm overflow callers
    // observe the close starting at once); only the wait is bounded.
    try { closing = Promise.resolve(page.close()) }
    catch { closing = Promise.reject(new Error("page.close threw")) }
    const outcome = await Promise.race([
      closing.then(() => "closed", () => "failed"),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), this.closeTimeoutMs)
      })
    ])
    if (timer) clearTimeout(timer)
    if (outcome === "timeout" || outcome === "failed") {
      if (outcome === "timeout") this.pageCloseTimeouts++
      this.lastPageCloseDiagnostic = {
        innerStage: "conversation-closed", where,
        why: outcome === "timeout"
          ? `page.close did not settle within ${this.closeTimeoutMs}ms during ${where}; the conversation entry was already retired, so the claim proceeded without waiting on the hung tab`
          : `page.close rejected during ${where}; the conversation entry was already retired, so the claim proceeded`,
        nextStep: "close the lingering site tab manually if it is still open; do not resend any turn from the retired conversation"
      }
    }
    return outcome
  }
  async discardUnsubmitted(entry) {
    // The first request was rejected before the single Send click. No
    // website conversation has begun, so reserving this host scope forever
    // would turn a safe retry into a false CLOSED error. Do not use this for
    // a submitted/uncertain turn or any established conversation.
    if (entry.submitted || entry.answers !== 0 || entry.request.length || entry.expected.length) throw conversationConflict("conflict-entry-submitted")
    this.entries.delete(entry.id)
    this.usedScopes.delete(entry.scope)
    entry.answer = ""
    entry.answerHashes = []
    this._wakeEntryWaiter(entry)
    this._wakeTabWaiter()
    // A parallel probe's own tab is managed and bounded. A warm tab is
    // kept for the next round; otherwise closing on discard/retire is
    // required, unlike the legacy connected anchor tab (ownPage:false
    // under the deprecated sharedPage flag).
    if (entry.page && (!this.sharedPage || entry.ownPage) && !this.pageSharedWithOther(entry))
      await this._closePageBounded(entry.page, "discard-unsubmitted")
  }
  async retire(entry, { force = false } = {}) {
    if (!this.entries.has(entry.id)) return false
    // Quarantine/live guard: an uncertain entry's tab is reconciliation
    // evidence, and busy/awaiting-tool/claim-queued/reservation entries
    // are live conversations. None may be evicted, swept or
    // stale-retired; explicit close/dispose forces uncertain/idle
    // entries only (close() itself refuses busy entries). Entries
    // already marked retiring by claim()/create() eviction proceed.
    if (!force && !entry.retiring && this.isLiveEntry(entry)) return false
    if (!force && this.isUncertainEntry(entry) && entry.page && !entry.page.isClosed()) return false
    // H78-5: force-retiring an uncertain entry (explicit close /
    // dispose) removes the entry but must preserve quarantine:
    // its tab is the only evidence of whether the turn landed.
    // Closing it, or leaving it in the warm pool for the next
    // probe to navigate home, destroyed that evidence and
    // invited a resend. The page is quarantined (never warm,
    // promoted or reused), left open for reconciliation, and
    // the exact why/where/innerStage/nextStep is recorded. The
    // uncertain guard records themselves are never cleared here.
    const uncertainPage = this.isUncertainEntry(entry) && entry.page
      && !entry.page.isClosed() ? entry.page : null
    this.rememberClosed(entry)
    if (uncertainPage) {
      this.warmPages.delete(uncertainPage)
      this.quarantinedPages.add(uncertainPage)
      this.lastUncertainRetireDiagnostic = {
        innerStage: "reconcile-uncertain", where: "retire",
        why: "force-retired conversation carried an uncertain dispatched turn; its tab was quarantined open as reconciliation evidence instead of being closed or returned to warm reuse, and its uncertain guard was kept",
        nextStep: "do-not-resend: reconcile the uncertain turn from the quarantined tab's evidence before any new dispatch of that transcript; close that tab manually only after reconciliation"
      }
      return true
    }
    if (entry.page && (!this.sharedPage || entry.ownPage) && !this.pageSharedWithOther(entry))
      await this._closePageBounded(entry.page, "retire")
    return true
  }
  async sweep() {
    // Exempt busy, uncertain (evidence), awaiting-tool (a parent
    // waiting on a child/tool — precisely the F6 victim),
    // claim-queued and reservation entries, however idle they look.
    for (const entry of [...this.entries.values()]) {
      if (this.isLiveEntry(entry)) continue
      if (this.clock() - entry.lastUsed >= this.idleMs || entry.page?.isClosed())
        await this.retire(entry)
    }
    // Warm probe tabs expire on the same idle bound; a tab referenced
    // by a live entry is never closed under it.
    for (const [page, releasedAt] of this.warmPages) {
      if (page.isClosed()) { this.warmPages.delete(page); continue }
      if (!this.pageHasLiveEntry(page) && this.clock() - releasedAt >= this.idleMs) {
        this.warmPages.delete(page)
        await this._closePageBounded(page, "sweep-warm")
      }
    }
  }
  async close(key, agent = "") {
    const entry = this.entries.get(key) ?? [...this.entries.values()].find((item) => item.scope === `${agent}\0${key}`)
    if (!entry || entry.agent !== agent) return false
    // Explicit close of a busy/queued conversation fails closed
    // instead of yanking its tab mid-turn; queued waiters for a
    // closed entry wake and re-validate to precise CLOSED.
    if (entry.busy || entry.reservation || this.claimQueued(entry))
      throw new Error("BROWSER_CONVERSATION_BUSY")
    await this.retire(entry, { force: true })
    return true
  }
  async dispose() {
    // Reject every queued waiter (nothing dispatches after dispose),
    // roll back reservations and force-retire entries, closing own
    // tabs. The legacy anchor (ownPage:false + sharedPage) is left
    // for the runtime's context teardown.
    const closed = () => {
      const error = new Error("BROWSER_RUNTIME_CLOSED")
      Object.defineProperties(error, {
        browserStage: { value: "queued", configurable: true },
        dispatchAttempted: { value: false, configurable: true }
      })
      return error
    }
    for (const waiter of this.tabWaiters.splice(0)) {
      if (!waiter.settled) { waiter.settled = true; if (waiter.timer) clearTimeout(waiter.timer); waiter.reject(closed()) }
    }
    for (const entry of [...this.entries.values()]) {
      for (const waiter of (entry.claimWaiters ?? []).splice(0)) {
        if (!waiter.settled) { waiter.settled = true; if (waiter.timer) clearTimeout(waiter.timer); waiter.reject(closed()) }
      }
    }
    await Promise.allSettled([...this.entries.values()].map((entry) => this.retire(entry, { force: true })))
    await Promise.allSettled([...this.warmPages.keys()]
      .map((page) => this._closePageBounded(page, "dispose-warm")))
    this.warmPages.clear()
  }
}
