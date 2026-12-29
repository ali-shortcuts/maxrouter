// Multi-account identity, catalogue and routing decisions (lane B).
//
// Why this module exists: model identity v2 (model-identity.mjs)
// scopes a UI value by site/mode/modality/provider, but not by the
// signed-in account. The same model row under two accounts of one
// site (two isolated browser profiles) produced the same ui2 id, so
// a host selection, a cached catalogue, a quota stop or a pacing
// bucket could silently belong to the wrong account. This module is
// the pure decision layer that prevents that; it owns no browser,
// no profile and no I/O, and it invents no models.
//
// Rules enforced here:
// - Identity v3 (`ui3-…`) hashes the account slot into the tuple, so
//   one model under two accounts is two identities and neither
//   equals the unscoped ui2 id. The ui2 id is carried as
//   baseModelId for migration/diagnostics only, never as a
//   selection. Account slots are bounded opaque local tokens
//   (case-normalized so "Work"/"work" cannot become two confusable
//   accounts), never emails, URLs or credentials; only their digest
//   is suitable for durable records, and even that is an unsalted
//   hash of a low-entropy label, so it proves equality, not secrecy.
// - Catalogues are registered and read per account. Refreshing or
//   removing one account's catalogue never touches another's, and a
//   registration that fails validation leaves the previous catalogue
//   intact (no partial state).
// - Selection is explicit account+model, always: a missing account
//   is an error even when one account is registered, an unscoped
//   ui-/ui2- id cannot select, and an identity belonging to another
//   account is a mismatch — never a reroute to that account and
//   never a substitution of the same-named model in this account.
// - Quota/challenge/rate-limit/login blocks NEVER switch accounts
//   or fail over silently. A block decision is a stop that demands
//   an explicit choice and names no target account. The only switch
//   shape is a confirmed plan whose conversation state moves solely
//   through the hash-only checkpoint handoff; history/transcript
//   content in a switch request is refused outright.
// - Dispatch concurrency: different accounts run in parallel, one
//   account is FIFO-serial (one isolated profile, as the runtime's
//   per-profile queue already assumes), subagent scopes within an
//   account stay isolated (one agent's failure neither blocks nor
//   leaks into a sibling beyond FIFO order), and pacing/stall quiet
//   are per-account buckets so one account's quota or challenge
//   never delays another account — and never reroutes its work.
import { createHash } from "node:crypto"
import { createModelIdentity, modelScopeKey } from "./model-identity.mjs"

export const ACCOUNT_IDENTITY_VERSION = 3
const SLOT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const AGENT_SCOPE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const CHECKPOINT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/
const MAX_ROWS_PER_CATALOGUE = 2000
const MAX_ACCOUNTS = 64
const MAX_AGENTS_PER_ACCOUNT = 256
// Same floors/ceilings as preflight.pacingDecision; duplicated as
// constants because preflight imports the browser UI layer and this
// module must stay pure. Pacing only delays an explicit dispatch.
export const ACCOUNT_MIN_DISPATCH_GAP_MS = 2_000
export const ACCOUNT_MAX_STALL_QUIET_MS = 120_000

const digestOf = (canonical) =>
  createHash("sha256").update(canonical).digest("hex").slice(0, 32)
const fail = (code, detail) => new Error(`${code}: ${detail}`)

// --- Account slot -------------------------------------------------------------

export function normalizeAccountSlot(slot) {
  if (typeof slot !== "string") throw fail("INVALID_ACCOUNT_SLOT",
    "an explicit account slot token is required")
  const normalized = slot.trim().toLowerCase()
  if (!SLOT.test(normalized) || normalized.includes(".."))
    throw fail("INVALID_ACCOUNT_SLOT",
      "account slot must be a bounded opaque token (letters, digits, dot, dash, underscore), never an email, URL or credential")
  return normalized
}
export const accountSlotDigest = (slot) =>
  digestOf(JSON.stringify(["account-slot", normalizeAccountSlot(slot)]))

function pickSlot(input) {
  const a = input?.accountSlot, b = input?.account
  if (a !== undefined && b !== undefined &&
      normalizeAccountSlot(a) !== normalizeAccountSlot(b))
    throw fail("INVALID_ACCOUNT_SLOT", "conflicting accountSlot/account")
  return a !== undefined ? a : b
}

// --- Account-scoped identity ----------------------------------------------------

export function createAccountModelIdentity(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw fail("INVALID_ACCOUNT_SLOT", "an identity scope object is required")
  const accountSlot = normalizeAccountSlot(pickSlot(input))
  // Base identity validates site/mode/modality/provider/value and the
  // router-label honesty rules; its normalized fields feed the v3
  // tuple so both identities describe exactly the same row.
  const base = createModelIdentity(input)
  const canonical = JSON.stringify([ACCOUNT_IDENTITY_VERSION, accountSlot,
    base.site, base.mode, base.modality, base.provider, base.value])
  return Object.freeze({
    version: ACCOUNT_IDENTITY_VERSION,
    id: `ui3-${digestOf(canonical)}`,
    accountSlot,
    accountDigest: accountSlotDigest(accountSlot),
    baseModelId: base.id,
    site: base.site, mode: base.mode, modality: base.modality,
    provider: base.provider, value: base.value, name: base.name,
    kind: base.kind, orchestratorChosen: base.orchestratorChosen
  })
}

export function parseAccountModelId(id) {
  if (typeof id !== "string") return null
  const match = /^ui3-([0-9a-f]{32})$/.exec(id)
  return match
    ? Object.freeze({ version: 3, kind: "account-scoped", digest: match[1] })
    : null
}

// Round-trip validation, mirroring validateModelIdentity: the id and
// every derived field must recompute from the claimed tuple.
export function validateAccountModelIdentity(identity) {
  try {
    if (!identity || typeof identity !== "object") return false
    if (identity.version !== ACCOUNT_IDENTITY_VERSION) return false
    const recomputed = createAccountModelIdentity({
      accountSlot: identity.accountSlot, site: identity.site,
      mode: identity.mode, modality: identity.modality,
      provider: identity.provider, value: identity.value,
      name: identity.name ?? undefined, kind: identity.kind
    })
    return recomputed.id === identity.id &&
      recomputed.accountSlot === identity.accountSlot &&
      recomputed.accountDigest === identity.accountDigest &&
      recomputed.baseModelId === identity.baseModelId &&
      recomputed.site === identity.site && recomputed.mode === identity.mode &&
      recomputed.modality === identity.modality &&
      recomputed.provider === identity.provider &&
      recomputed.value === identity.value && recomputed.name === identity.name &&
      recomputed.kind === identity.kind &&
      identity.orchestratorChosen === (identity.kind === "router")
  } catch { return false }
}

// Catalogue cache/registry key for one account+scope: two accounts,
// or Arena Chat vs Code within one account, never share a list.
export function accountCatalogueKey(input) {
  const accountSlot = normalizeAccountSlot(pickSlot(input ?? {}))
  return `acct-scope3-${digestOf(JSON.stringify(
    [ACCOUNT_IDENTITY_VERSION, accountSlot, modelScopeKey(input)]))}`
}

// --- Catalogue per account ------------------------------------------------------

export class AccountCatalogue {
  // slot -> Map(catalogueKey -> frozen entry array)
  #byAccount = new Map()

  accounts() { return [...this.#byAccount.keys()].sort() }

  list(accountSlot) {
    const slot = normalizeAccountSlot(accountSlot)
    return [...(this.#byAccount.get(slot)?.values() ?? [])].flat()
  }

  has(accountSlot, modelId) {
    return this.list(accountSlot).some((entry) => entry.id === modelId)
  }

  // Register (or refresh) one account+scope catalogue from observed
  // rows. Atomic: every row is validated and collision-checked
  // before any state changes, so a bad refresh keeps the old list.
  registerCatalogue(accountSlot, scope, rows) {
    const slot = normalizeAccountSlot(accountSlot)
    if (!scope || typeof scope !== "object" || Array.isArray(scope))
      throw fail("INVALID_CATALOGUE_SCOPE", "a site/mode scope object is required")
    if ((scope.accountSlot !== undefined || scope.account !== undefined) &&
        normalizeAccountSlot(pickSlot(scope)) !== slot)
      throw fail("INVALID_ACCOUNT_SLOT",
        "catalogue scope names a different account slot than the registration")
    if (!Array.isArray(rows) || rows.length > MAX_ROWS_PER_CATALOGUE)
      throw fail("INVALID_CATALOGUE_ROWS",
        `rows must be an array of at most ${MAX_ROWS_PER_CATALOGUE} observed rows`)
    const key = accountCatalogueKey({ ...scope, accountSlot: slot })
    const entries = []
    const byId = new Map()
    for (const row of rows) {
      if (!row || typeof row !== "object")
        throw fail("INVALID_CATALOGUE_ROWS", "each row must be an observed row object")
      const identity = createAccountModelIdentity({
        ...scope, accountSlot: slot, value: row.value,
        name: row.name ?? row.label, kind: row.kind,
        router: row.router, orchestratorChosen: row.orchestratorChosen
      })
      const existing = byId.get(identity.id)
      if (existing) {
        // Exact duplicate renderings (native Popular/All groups)
        // collapse; one identity carrying two names is ambiguous.
        // Kind-blind duplicate (P13): the ui3 tuple carries no
        // kind, so a router row and a model row with one value
        // collapse to one identity; conflicting kinds are as
        // ambiguous as conflicting names.
        if (existing.identity.name !== identity.name
          || existing.identity.kind !== identity.kind)
          throw fail("IDENTITY_COLLISION",
            "one account-scoped identity carries conflicting visible names or kinds")
        continue
      }
      const entry = Object.freeze({ id: identity.id, accountSlot: slot, identity })
      byId.set(identity.id, entry)
      entries.push(entry)
    }
    // Cross-account collision guard: by construction a ui3 id binds
    // its slot, so the same id under another slot can only be a hash
    // collision or forged state; refuse rather than merge accounts.
    for (const [otherSlot, catalogues] of this.#byAccount) {
      if (otherSlot === slot) continue
      for (const otherEntries of catalogues.values())
        for (const other of otherEntries)
          if (byId.has(other.id))
            throw fail("IDENTITY_COLLISION",
              "identity id already registered under a different account slot")
    }
    if (!this.#byAccount.has(slot)) {
      if (this.#byAccount.size >= MAX_ACCOUNTS)
        throw fail("ACCOUNT_LIMIT", `at most ${MAX_ACCOUNTS} account slots`)
      this.#byAccount.set(slot, new Map())
    }
    this.#byAccount.get(slot).set(key, Object.freeze(entries))
    return Object.freeze([...entries])
  }

  removeAccount(accountSlot) {
    return this.#byAccount.delete(normalizeAccountSlot(accountSlot))
  }

  // Explicit account+model selection. There is deliberately no
  // default account, no unscoped-id path and no cross-account
  // fallback: every refusal is precise and leaves routing unchanged.
  resolveSelection(input = {}) {
    if (input.accountSlot === undefined && input.account === undefined)
      throw fail("ACCOUNT_SELECTION_REQUIRED",
        "select an account slot explicitly; no account is ever chosen for you")
    const slot = normalizeAccountSlot(pickSlot(input))
    const modelId = input.modelId ?? input.id
    if (modelId === undefined || modelId === null || modelId === "")
      throw fail("MODEL_SELECTION_REQUIRED",
        "select a model identity explicitly within the account")
    if (!parseAccountModelId(modelId))
      throw fail("ACCOUNT_IDENTITY_REQUIRED",
        "selection needs an account-scoped ui3 identity; unscoped ui-/ui2- ids and raw UI values cannot select across accounts")
    const entry = this.list(slot).find((candidate) => candidate.id === modelId)
    if (entry) return Object.freeze({
      accountSlot: slot, modelId, identity: entry.identity, explicit: true
    })
    for (const otherSlot of this.#byAccount.keys())
      if (otherSlot !== slot && this.has(otherSlot, modelId))
        throw fail("ACCOUNT_MODEL_MISMATCH",
          "this identity belongs to a different account slot; it is not rerouted and the same-named model here is not substituted")
    throw fail("MODEL_NOT_IN_ACCOUNT_CATALOGUE",
      "this identity is not in the selected account's catalogue")
  }

  // Explicit selection by observed scope+value within one account.
  // Computes the identity, then requires it to already be registered:
  // discovery invents nothing and selection registers nothing.
  resolveByValue(input = {}) {
    if (input.accountSlot === undefined && input.account === undefined)
      throw fail("ACCOUNT_SELECTION_REQUIRED",
        "select an account slot explicitly; no account is ever chosen for you")
    const identity = createAccountModelIdentity(input)
    return this.resolveSelection(
      { accountSlot: identity.accountSlot, modelId: identity.id })
  }
}

// --- Blocks: never silent switch/failover ---------------------------------------

export const BLOCK_KINDS = Object.freeze([
  "quota", "rate-limit", "challenge", "login-required",
  "login-expired", "locked", "site-error"
])
const BLOCK_KIND_SET = new Set(BLOCK_KINDS)
function normalizeBlockKind(kind) {
  if (!BLOCK_KIND_SET.has(kind))
    throw fail("INVALID_BLOCK_KIND",
      `kind must be one of ${BLOCK_KINDS.join(", ")}`)
  return kind
}

// A quota/challenge/etc. stop. The decision names no target account
// and no fallback model: continuing on another account exists only
// as the user's explicit, checkpoint-handed-off choice below.
export function decideBlockedDispatch({ accountSlot, modelId = null, kind } = {}) {
  if (modelId !== null && !parseAccountModelId(modelId))
    throw fail("ACCOUNT_IDENTITY_REQUIRED",
      "a block decision names the account-scoped ui3 identity or none")
  return Object.freeze({
    action: "stop",
    kind: normalizeBlockKind(kind),
    accountSlot: normalizeAccountSlot(accountSlot),
    modelId,
    automaticRetry: false,
    accountSwitch: "never-automatic",
    requiresExplicitChoice: true,
    options: Object.freeze([
      "wait", "handle-in-browser",
      "explicit-account-switch-with-checkpoint", "stop"
    ])
  })
}

const HANDOFF_CONTENT_FIELDS = [
  "history", "messages", "transcript", "conversation", "conversationId",
  "prompt", "answer", "cookies", "profilePath"
]
// The only account-switch shape: user-confirmed, target explicitly
// selected in the target account's own catalogue, and conversation
// state moves solely through the hash-only checkpoint named here.
// This plan carries no history and resurrects no website thread.
export function planExplicitAccountSwitch(input = {}) {
  for (const field of HANDOFF_CONTENT_FIELDS)
    if (input[field] !== undefined)
      throw fail("HANDOFF_CONTENT_FORBIDDEN",
        "an account switch hands off only through the hash-only checkpoint; conversation content never rides the switch")
  if (input.confirmed !== true)
    throw fail("EXPLICIT_SWITCH_NOT_CONFIRMED",
      "switching accounts requires the user's explicit confirmation; quota or challenge never switches silently")
  if (typeof input.checkpointId !== "string" ||
      !CHECKPOINT_ID.test(input.checkpointId))
    throw fail("CHECKPOINT_HANDOFF_REQUIRED",
      "an account switch requires a checkpoint handoff reference")
  const { catalogue } = input
  if (!(catalogue instanceof AccountCatalogue))
    throw fail("INVALID_CATALOGUE", "an AccountCatalogue is required to resolve both selections")
  const from = catalogue.resolveSelection(input.from ?? {})
  const to = catalogue.resolveSelection(input.to ?? {})
  if (from.accountSlot === to.accountSlot)
    throw fail("SAME_ACCOUNT_SWITCH",
      "the switch target is the same account slot; select a different account explicitly or stay")
  return Object.freeze({
    kind: "explicit-account-switch",
    automatic: false,
    reason: input.reason === undefined ? null : normalizeBlockKind(input.reason),
    checkpointId: input.checkpointId,
    from, to,
    historyCarried: false,
    conversationCarried: false,
    resume: "checkpoint-only"
  })
}

// --- Concurrency and per-account pacing -----------------------------------------

const defaultSleep = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  // Awaited bound: keep the timer ref'd. An unref'd bound lets the
  // event loop drain while this promise is still unsettled.
})

// Dispatch gate keyed by account slot. Different accounts proceed in
// parallel; one account is FIFO-serial (its single isolated profile),
// with subagent scopes tracked separately so isolation is observable
// and one agent's outcome never becomes another's. Pacing state
// (dispatch gap, stall quiet) is per account.
export class AccountDispatchGate {
  #accounts = new Map()
  #minGapMs
  #maxQueuePerAccount
  #clock
  #sleep

  constructor({ minGapMs = ACCOUNT_MIN_DISPATCH_GAP_MS,
    maxQueuePerAccount = 32, clock = Date.now, sleep = defaultSleep } = {}) {
    this.#minGapMs = Number.isFinite(minGapMs)
      ? Math.min(ACCOUNT_MAX_STALL_QUIET_MS, Math.max(0, minGapMs))
      : ACCOUNT_MIN_DISPATCH_GAP_MS
    this.#maxQueuePerAccount = Number.isInteger(maxQueuePerAccount) &&
      maxQueuePerAccount > 0 ? maxQueuePerAccount : 32
    this.#clock = clock
    this.#sleep = sleep
  }

  #evictDrained() {
    // Gate entries are not lifetime state (P13): a drained
    // account whose pacing/stall windows have fully expired is
    // evicted, so distinct slots over a long-lived host cannot
    // brick the gate at the account cap.
    const now = this.#clock()
    for (const [slot, state] of this.#accounts) {
      if (state.inSystem > 0 || state.agents.size > 0) continue
      if (state.consecutiveStalls > 0
        && now - (state.lastStallAt ?? 0) < ACCOUNT_MAX_STALL_QUIET_MS)
        continue
      if (state.lastDispatchAt !== null
        && now - state.lastDispatchAt < this.#minGapMs) continue
      this.#accounts.delete(slot)
    }
  }
  #state(slot) {
    let state = this.#accounts.get(slot)
    if (!state) {
      this.#evictDrained()
      if (this.#accounts.size >= MAX_ACCOUNTS)
        throw fail("ACCOUNT_LIMIT", `at most ${MAX_ACCOUNTS} account slots`)
      state = {
        tail: Promise.resolve(), inSystem: 0, agents: new Map(),
        lastDispatchAt: null, lastStallAt: null, consecutiveStalls: 0
      }
      this.#accounts.set(slot, state)
    }
    return state
  }

  #waitMs(state) {
    const now = this.#clock()
    let wait = 0
    if (state.lastDispatchAt !== null)
      wait = Math.max(wait, this.#minGapMs - Math.max(0, now - state.lastDispatchAt))
    if (state.lastStallAt !== null && state.consecutiveStalls > 0) {
      const quiet = Math.min(ACCOUNT_MAX_STALL_QUIET_MS,
        5_000 * 2 ** Math.min(state.consecutiveStalls - 1, 5))
      wait = Math.max(wait, quiet - Math.max(0, now - state.lastStallAt))
    }
    return Math.min(ACCOUNT_MAX_STALL_QUIET_MS, Math.max(0, Math.ceil(wait)))
  }

  async run(input, fn) {
    const slot = normalizeAccountSlot(pickSlot(input ?? {}))
    const agentScope = input?.agentScope
    if (typeof agentScope !== "string" || !AGENT_SCOPE.test(agentScope))
      throw fail("INVALID_AGENT_SCOPE",
        "each dispatch needs its subagent scope so same-account isolation is preserved")
    if (typeof fn !== "function")
      throw fail("INVALID_DISPATCH", "a dispatch function is required")
    const state = this.#state(slot)
    if (!state.agents.has(agentScope) &&
        state.agents.size >= MAX_AGENTS_PER_ACCOUNT)
      throw fail("ACCOUNT_AGENT_LIMIT",
        `at most ${MAX_AGENTS_PER_ACCOUNT} subagent scopes per account`)
    if (state.inSystem >= this.#maxQueuePerAccount)
      throw fail("ACCOUNT_QUEUE_FULL",
        "this account's dispatch queue is full; other accounts are unaffected")
    state.inSystem++
    state.agents.set(agentScope, (state.agents.get(agentScope) ?? 0) + 1)
    const task = state.tail.then(async () => {
      // Cancellation while queued (P13): a dispatch cancelled
      // before it starts never runs and never moves to another
      // account. A running dispatch is not interrupted here.
      if (input?.signal?.aborted)
        throw input.signal.reason ?? fail("ACCOUNT_DISPATCH_CANCELLED",
          "the queued dispatch was cancelled before it started; nothing was sent")
      // Pacing delays this explicit dispatch only; it never retries
      // a submitted message and never moves work to another account.
      for (let guard = 0; ; guard++) {
        const wait = this.#waitMs(state)
        if (wait <= 0) break
        if (guard >= 8)
          throw fail("ACCOUNT_PACING_UNRESOLVED",
            "this account's pacing wait could not be satisfied; dispatching early or on another account is refused")
        await this.#sleep(wait)
      }
      if (input?.signal?.aborted)
        throw input.signal.reason ?? fail("ACCOUNT_DISPATCH_CANCELLED",
          "the queued dispatch was cancelled before it started; nothing was sent")
      state.lastDispatchAt = this.#clock()
      return fn()
    })
    // The FIFO tail never rejects, so one agent's failure cannot
    // poison the account queue or a sibling subagent.
    state.tail = task.then(() => {}, () => {})
    try { return await task }
    finally {
      state.inSystem--
      // Delete drained scopes: retaining zero-count entries made the
      // per-account bound a lifetime cap on distinct subagent scopes,
      // so a long-lived host bricked the account after 256 scopes
      // even with nothing active.
      const remaining = (state.agents.get(agentScope) ?? 1) - 1
      if (remaining > 0) state.agents.set(agentScope, remaining)
      else state.agents.delete(agentScope)
    }
  }

  // Record a quota/challenge/etc. block against ONE account: its
  // quiet period grows, every other account is untouched, and the
  // returned decision still offers no automatic switch.
  recordBlock(accountSlot, kind) {
    const slot = normalizeAccountSlot(accountSlot)
    const decision = decideBlockedDispatch({ accountSlot: slot, kind })
    const state = this.#state(slot)
    state.consecutiveStalls++
    state.lastStallAt = this.#clock()
    return Object.freeze({ ...decision, quietMs: this.#waitMs(state) })
  }

  // Only an explicit "the human handled it" clears a stall; time
  // passing expires the quiet period but never resets the streak
  // silently inside a dispatch.
  recordHandled(accountSlot) {
    const state = this.#state(normalizeAccountSlot(accountSlot))
    state.consecutiveStalls = 0
    state.lastStallAt = null
  }

  snapshot() {
    const out = {}
    for (const [slot, state] of this.#accounts)
      out[slot] = Object.freeze({
        inSystem: state.inSystem,
        agents: Object.freeze(Object.fromEntries(state.agents)),
        consecutiveStalls: state.consecutiveStalls
      })
    return Object.freeze(out)
  }
}
