import { createHash, randomUUID } from "node:crypto"
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk, ToolCallId } from "@deepseek-ai/dsh-llm"
import type { HarnessChat, HarnessMessage, HarnessTool } from "maxrouter/harness"

// MaxRouter rename: maxrouter-* are the primary routes; multiverse-*
// remain accepted compatibility aliases for existing DSH profiles.
// Registering both aliases of one site is rejected (validateProviderRoutes).
// Conversation/agent identity is canonical per site (see
// canonicalIdentityProvider), so switching spellings mid-task keeps the
// same checkpoint and website tab.
const PROVIDER_SITES = Object.freeze({
  "maxrouter-duckai": "duckai",
  "maxrouter-g4f": "g4f",
  "maxrouter-askai": "askai",
  "maxrouter-t3-chat": "t3-chat",
  "maxrouter-gemma": "gemma",
  "maxrouter-infinall": "infinall",
  "maxrouter-arena": "arena",
  "multiverse-duckai": "duckai",
  "multiverse-g4f": "g4f",
  "multiverse-askai": "askai",
  "multiverse-t3-chat": "t3-chat",
  "multiverse-gemma": "gemma",
  "multiverse-infinall": "infinall",
  "multiverse-arena": "arena",
} as const)

const PROVIDER_NAMES = Object.freeze({
  "maxrouter-duckai": "MaxRouter · Duck.ai",
  "multiverse-duckai": "MaxRouter · Duck.ai",
  "maxrouter-g4f": "MaxRouter · G4F Chat",
  "multiverse-g4f": "MaxRouter · G4F Chat",
  "maxrouter-askai": "MaxRouter · AskAI.free",
  "multiverse-askai": "MaxRouter · AskAI.free",
  "maxrouter-t3-chat": "MaxRouter · T3 Chat",
  "multiverse-t3-chat": "MaxRouter · T3 Chat",
  "maxrouter-gemma": "MaxRouter · Gemma AI",
  "multiverse-gemma": "MaxRouter · Gemma AI",
  "maxrouter-infinall": "MaxRouter · Infinall",
  "multiverse-infinall": "MaxRouter · Infinall",
  "maxrouter-arena": "MaxRouter · Arena",
  "multiverse-arena": "MaxRouter · Arena",
} as const)

export type MaxRouterProvider = keyof typeof PROVIDER_SITES
/** Pre-rename type name, kept as a compatibility alias. */
export type MultiverseProvider = MaxRouterProvider
export type MaxRouterSite = typeof PROVIDER_SITES[MaxRouterProvider]
/** Pre-rename type name, kept as a compatibility alias. */
export type MultiverseSite = MaxRouterSite

export function providerName(provider: string): string {
  // Own-key lookup only: "__proto__"/"constructor"/"toString" are
  // not routes, however truthy the inherited members are.
  if (!Object.hasOwn(PROVIDER_NAMES, provider))
    throw new Error("BROWSER_PROVIDER_UNSUPPORTED")
  return PROVIDER_NAMES[provider as MaxRouterProvider]
}

export function siteForProvider(provider: string): MaxRouterSite {
  if (!Object.hasOwn(PROVIDER_SITES, provider))
    throw new Error("BROWSER_PROVIDER_UNSUPPORTED")
  return PROVIDER_SITES[provider as MaxRouterProvider]
}

/**
 * Canonical provider spelling for conversation/agent identity, derived
 * from the site id alone — never from the raw configured provider name.
 * Switching a DSH config between `multiverse-<site>` and
 * `maxrouter-<site>` (the documented rename migration) therefore keeps
 * the same conversationId and agent label, so the durable checkpoint
 * lookup, tab pool entry, guard state and chunk dedupe all still hit
 * and an in-flight or dispatched-uncertain turn is reconciled instead
 * of being orphaned, re-seeded into a fresh website conversation and
 * dispatched again.
 *
 * The canonical spelling is deliberately the legacy `multiverse-<site>`
 * form: it is the only form any shipped build derived identity from
 * (`maxrouter-*` routes exist only in the unreleased rename), so
 * checkpoints and live tabs written before the rename match bit-for-bit
 * and no dual-lookup migration is needed. Like the kept
 * legacy `x-multiverse-*` headers still accepted on read, this is a
 * compatibility identifier, not branding; do not "modernize" it without a dual-lookup migration in
 * the runtime checkpoint/tab layers. DSH-facing fields (provider in
 * model listing/resolution) still echo the configured route verbatim.
 */
function canonicalIdentityProvider(site: MaxRouterSite): string {
  return `multiverse-${site}`
}

interface ProjectedMessage {
  text: string
  toolCall?: { id: string; name: string; arguments: string }
}

function projectMessage(message: GenerateOptions["messages"][number]): ProjectedMessage {
  const blocks = Array.isArray(message.content) ? message.content : []
  const texts: string[] = []
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = []
  for (const block of blocks) {
    if (block.type === "text") texts.push(block.text)
    else if (block.type === "reasoning") continue
    else if (block.type === "tool-call") toolCalls.push({ id: String(block.id), name: block.name, arguments: block.arguments })
    else if (block.type === "tool-addition" || block.type === "tool-removal") continue
    else throw new Error("BROWSER_TEXT_ONLY")
  }
  if (toolCalls.length > 0) {
    if (message.role !== "assistant" || toolCalls.length !== 1 || texts.join("").trim())
      throw new Error("BROWSER_TOOL_HISTORY_INVALID")
    return { text: "", toolCall: toolCalls[0] }
  }
  return { text: texts.join("\n") }
}

// Mirrored from src/browser/tool-calls.mjs (MAX_TOOL_COUNT), the bound
// normalizeToolRequest enforces: more schemas than the bridge carries
// fail closed here, before any harness or browser work. Keep in sync.
const MAX_TOOL_COUNT = 64

function openAiTools(tools: GenerateOptions["tools"]): HarnessTool[] | undefined {
  if (!tools || tools.length === 0) return undefined
  if (tools.length > MAX_TOOL_COUNT) throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
  const seen = new Set<string>()
  return tools.map((tool) => {
    // Same contract as the shared bridge layer (normalizeToolRequest):
    // parameters is a plain object whose type is "object" or omitted
    // (the redundant type some hosts leave out), names are unique
    // bounded identifiers, description is text when present. Anything
    // else fails closed here instead of after a browser launch.
    const parameters = tool.parameters
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || seen.has(tool.name)
      || (tool.description !== undefined && typeof tool.description !== "string")
      || !parameters || typeof parameters !== "object" || Array.isArray(parameters)
      || (parameters.type !== undefined && parameters.type !== "object"))
      throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
    seen.add(tool.name)
    return {
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        // Normalize an omitted type without mutating the host's schema.
        parameters: parameters.type === "object" ? parameters : { ...parameters, type: "object" },
      },
    }
  })
}

/** Convert DSH history and schemas to the bounded browser bridge's OpenAI-shaped request. */
export function browserChatRequest(options: GenerateOptions): HarnessChat {
  const site = siteForProvider(options.provider)
  const tools = openAiTools(options.tools)
  const hasHistory = options.messages.some((message) => message.role === "assistant" || message.role === "tool")
  // A blank SessionId is no identity: parent, child (subagent) and sibling
  // Sessions are isolated only by their exact, non-blank SessionId.
  const sessionKey = options.sessionId && String(options.sessionId).trim()
    ? String(options.sessionId) : null
  if ((tools?.length || hasHistory) && !sessionKey) throw new Error("BROWSER_SESSION_ID_REQUIRED")

  const messages: HarnessMessage[] = []
  if (options.system?.trim()) messages.push({ role: "system", content: options.system })
  for (const message of options.messages) {
    const projected = projectMessage(message)
    if (message.role === "assistant" && projected.toolCall) {
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: [{
          id: projected.toolCall.id,
          type: "function",
          function: { name: projected.toolCall.name, arguments: projected.toolCall.arguments },
        }],
      })
    } else if (message.role === "tool") {
      // The runtime frames error results itself from is_error; the content
      // stays the host's exact result text (empty results included).
      messages.push({
        role: "tool",
        tool_call_id: String(message.toolCallId),
        content: projected.text,
        ...(message.isError ? { is_error: true } : {}),
      })
    } else if (message.role === "system" || message.role === "developer" || message.role === "user" || message.role === "assistant") {
      // Empty projections carry no website-visible turn: an empty system
      // message means "no system prompt" in DSH, tool-addition/removal
      // developer messages only restate the complete tool list this adapter
      // always sends, and reasoning-only assistant history is not site text.
      if (!projected.text.trim()) continue
      messages.push({ role: message.role, content: projected.text })
    } else {
      throw new Error("BROWSER_TOOL_HISTORY_INVALID")
    }
  }
  if (!messages.some((message) => message.role === "user" || message.role === "tool"))
    throw new Error("INVALID_MESSAGES")
  // Site-scoped canonical identity (see canonicalIdentityProvider):
  // switching site inside one DSH session must never reuse another site's
  // website conversation, while switching only the provider spelling
  // (multiverse-<site> <-> maxrouter-<site>) keeps the same checkpoint
  // and tab. The same site+session pair is stable across turns, restarts
  // and tool continuations.
  const identityProvider = canonicalIdentityProvider(site)
  const conversationId = sessionKey
    ? createHash("sha256").update(`${identityProvider}\0${sessionKey}`).digest("hex")
    : randomUUID()
  return {
    site,
    model: options.model,
    messages,
    conversationId,
    agent: `deepseek-harness:${identityProvider}`,
    ...(tools ? { tools, parallelToolCalls: false } : {}),
  }
}

/** Sanitized agent-guard note: coded keyword/path only, never message text. */
export interface GuardEscalationNote {
  code: string
  keyword: string
  path: string
  coveredByDeepValidator?: boolean
}

/** Sanitized agent-guard decision (allowlisted fields only; no hash/prompt/claims). */
export interface GuardDecisionSummary {
  action: string
  kind: string
  reason: string | null
  code: string | null
  toolName?: string
  acceptedAsDone?: boolean
  repeats?: number
  period?: number
  toolSteps?: number
  attempt?: number
  issues?: GuardEscalationNote[]
  escalations: GuardEscalationNote[]
}

export type BrowserBridgeResult =
  | { text: string; toolCall?: never; guardDecision?: GuardDecisionSummary | null; guardEscalations?: GuardEscalationNote[] }
  | { text: string; toolCall: { id: string; type: "function"; function: { name: string; arguments: string } }; guardDecision?: GuardDecisionSummary | null; guardEscalations?: GuardEscalationNote[] }

/** Describe the website's completed response using DSH's native chunk vocabulary. */
export function resultKind(result: BrowserBridgeResult): "text" | "tool-call" {
  return result.toolCall ? "tool-call" : "text"
}

/** DSH controls the website UI cannot honour must fail explicitly, never be silently dropped. */
export function unsupportedControls(options: GenerateOptions): string[] {
  const unsupported: string[] = []
  if (options.temperature !== undefined) unsupported.push("temperature")
  if (options.maxTokens !== undefined) unsupported.push("maxTokens")
  if (options.stop !== undefined) unsupported.push("stop")
  if (options.reasoningEffort !== undefined) unsupported.push("reasoningEffort")
  // Sampling aliases a newer/other host build may attach at runtime
  // (not in the pinned GenerateOptions): equally unhonourable here,
  // so they reject instead of being silently dropped.
  const extra = options as unknown as Record<string, unknown>
  for (const key of ["topP", "seed", "presencePenalty",
    "frequencyPenalty", "maxOutputTokens"])
    if (extra[key] !== undefined) unsupported.push(key)
  return unsupported
}

/**
 * Precise rejection text for unsupported controls. DSH auxiliary calls
 * (session-title generation, compaction-summary generation) that carry an
 * output cap arrive here as maxTokens: they fail closed before any website
 * turn, no title/summary is invented, and no context capacity is claimed.
 * A host compaction summary is supplied the other way round: as
 * system/developer/user text inside the presented history, which
 * browserChatRequest forwards verbatim.
 */
export function unsupportedControlsMessage(options: GenerateOptions): string {
  const unsupported = unsupportedControls(options)
  const base = `MaxRouter browser UI cannot honour these DSH controls: ${unsupported.join(", ")}.`
  if (!unsupported.includes("maxTokens")) return base
  return `${base} This includes DSH title and compaction auxiliary calls that set an output cap: they fail closed here, no website turn is spent, the fallback title is kept, and a summary or context capacity is never invented or claimed (the website discloses none). Supply a compaction summary as system/developer text in the presented history instead, or use a route that supports output caps for auxiliary calls.`
}

/** Reject unsupported or duplicated DSH route configuration during plugin setup. */
export function validateProviderRoutes(providers: string[]): void {
  if (!Array.isArray(providers) || providers.length === 0 || new Set(providers).size !== providers.length) {
    throw new Error("BROWSER_PROVIDER_CONFIG_INVALID")
  }
  const sites = providers.map((provider) => siteForProvider(provider))
  // One route per site: maxrouter-gemma plus its multiverse-gemma alias
  // would double-register the same website.
  if (new Set(sites).size !== sites.length) throw new Error("BROWSER_PROVIDER_CONFIG_INVALID")
}

/**
 * Capability flags in the exact shape of modelTestCapabilityFlags() in
 * src/browser/model-tests.mjs, plus an optional `failed` marker: that
 * shape alone cannot encode "the L4 tool-marker test was attempted and
 * failed" (a failed tier is simply absent), so a catalogue that knows
 * must say so explicitly. No other fields are read.
 */
export interface ModelTestFlags {
  level: number
  listed: boolean
  selectable: boolean
  answers: boolean
  continues: boolean
  toolMarker: boolean
  codingLoop: boolean
  toolCallClaim: boolean
  codingAgentClaim: boolean
  repairAssisted: boolean
  expiresAt: number | null
  failed?: boolean
}

/**
 * One live catalogue row as the harness may supply it. `id` must be the
 * scoped ui2-/ui3- identity (legacy ui- rows from a pre-migration runtime
 * still resolve exactly); any other id shape is dropped, never listed
 * or resolved. `legacyId` is the pre-v2 ui- id of the same row, the
 * only sound bridge for migrating a stored legacy selection, because the
 * scoped hash cannot be reversed. `toolOptIn` is the owner's explicit
 * risk acceptance for this exact identity (model-tests.mjs), forwarded
 * by the harness only from validated site config; it is re-validated
 * here and labelled "tools untested, owner enabled", never a tier
 * claim. Absent flags/opt-in read as untested, never as a capability.
 */
export interface CatalogEntry {
  id: string
  name: string
  legacyId?: string
  modelTestFlags?: ModelTestFlags
  toolOptIn?: {
    modelId: string
    acknowledged?: string
    issuedAt?: number
    expiresAt?: number
    revoked?: boolean
  }
}

// ui2- on the legacy entry, ui3- when the harness has an account
// registry (the omitted account selector is the active account, so
// DSH lists/selects that account's exact ui3 identities; switching
// the active account changes the ids and a stored selection then
// fails unavailable precisely, never reroutes).
const SCOPED_MODEL_ID = /^ui[23]-[0-9a-f]{32}$/
const LEGACY_MODEL_ID = /^ui-[0-9a-f]{32}$/

/**
 * Only a well-formed scoped ui2- or legacy ui- identity is a catalogue
 * row. An arbitrary id (a raw UI value, a URL, a future producer's
 * invention) is not an identity this bridge can vouch for, so it is
 * dropped from listing and never resolves exactly or via legacyId.
 */
function usableCatalogId(id: string): boolean {
  return typeof id === "string" && (SCOPED_MODEL_ID.test(id) || LEGACY_MODEL_ID.test(id))
}

// Mirrored from src/browser/model-tests.mjs (MAX_CLAIM_TTL_MS /
// CLAIM_CLOCK_SKEW_MS), the bounds testedFlagsOf in provider.mjs
// enforces: no claim outlives the longest TTL the model-test protocol
// grants (30 days) plus its clock-skew allowance. Kept as literals so
// this adapter stays loadable standalone by the DSH host; keep in sync.
const MAX_CLAIM_TTL_MS = 30 * 24 * 3_600_000
const CLAIM_CLOCK_SKEW_MS = 5 * 60_000

const FLAG_KEYS = new Set([
  "level", "listed", "selectable", "answers", "continues", "toolMarker",
  "codingLoop", "toolCallClaim", "codingAgentClaim", "repairAssisted",
  "expiresAt", "failed",
])

/**
 * Live owner tool opt-in for this exact row, mirroring
 * activeToolOptIn/normalizeToolOptIn in src/browser/model-tests.mjs:
 * exact acknowledgement, exact scoped identity, bounded integer
 * window (at most the 30-day TTL cap, not yet issued beyond clock
 * skew, not expired), no unknown fields, never revoked. Anything
 * else proves nothing. Kept as literals so this adapter stays
 * loadable standalone by the DSH host; keep in sync.
 */
const TOOL_OPT_IN_KEYS = new Set(["modelId", "acknowledged", "issuedAt", "expiresAt", "revoked"])
function hasLiveToolOptIn(entry: CatalogEntry, now: number): boolean {
  const optIn = entry.toolOptIn
  if (!optIn || typeof optIn !== "object" || Array.isArray(optIn)) return false
  if (Object.keys(optIn).some((key) => !TOOL_OPT_IN_KEYS.has(key))) return false
  if (optIn.modelId !== entry.id || !SCOPED_MODEL_ID.test(entry.id)) return false
  if (optIn.revoked !== undefined && optIn.revoked !== false) return false
  if (optIn.acknowledged !== "enable tools (untested)") return false
  return Number.isInteger(optIn.issuedAt) && Number.isInteger(optIn.expiresAt)
    && Number.isFinite(now)
    && (optIn.expiresAt as number) > (optIn.issuedAt as number)
    && (optIn.expiresAt as number) - (optIn.issuedAt as number) <= MAX_CLAIM_TTL_MS
    && (optIn.issuedAt as number) <= now + CLAIM_CLOCK_SKEW_MS
    && (optIn.expiresAt as number) > now
}

/**
 * Honest display suffix derived only from validated model-test flags
 * or a live exact-identity owner tool opt-in. Inconsistent, expired,
 * far-future-dated (past the claim TTL cap) or malformed flags read
 * as the untested baseline (mirroring testedFlagsOf); partial proof
 * (L0-L3) is "(untested for tools)", never upgraded, and an opt-in
 * over L2/L3 proof keeps both facts. A recorded marker failure and
 * L4+ proof both outrank the opt-in label.
 */
function capabilitySuffix(entry: CatalogEntry, now: number): string {
  const flags = entry.modelTestFlags
  let level = -1
  let failed = false
  let repairAssisted = false
  if (flags && typeof flags === "object" && !Array.isArray(flags)
    && !Object.keys(flags).some((key) => !FLAG_KEYS.has(key))
    && Number.isInteger(flags.level) && flags.level >= -1 && flags.level <= 5) {
    const candidate = flags.level
    const consistent =
      flags.listed === (candidate >= 0) && flags.selectable === (candidate >= 1) &&
      flags.answers === (candidate >= 2) && flags.continues === (candidate >= 3) &&
      flags.toolMarker === (candidate >= 4) && flags.codingLoop === (candidate >= 5) &&
      flags.toolCallClaim === (candidate >= 4) && flags.codingAgentClaim === (candidate >= 5) &&
      typeof flags.repairAssisted === "boolean" &&
      (!flags.repairAssisted || candidate >= 4) &&
      (flags.failed === undefined || typeof flags.failed === "boolean") &&
      !(flags.failed === true && candidate >= 4) &&
      (candidate < 0 ? flags.expiresAt === null
        : typeof flags.expiresAt === "number" && Number.isFinite(flags.expiresAt)
          && Number.isFinite(now) && flags.expiresAt > now
          && flags.expiresAt <= now + MAX_CLAIM_TTL_MS + CLAIM_CLOCK_SKEW_MS)
    if (consistent) {
      level = candidate
      failed = flags.failed === true
      repairAssisted = flags.repairAssisted
    }
  }
  if (failed) return "(tool test failed)"
  const repair = repairAssisted ? ", repair-assisted" : ""
  if (level >= 5) return `(L5 coding proven${repair})`
  if (level >= 4) return `(L4 tool proven${repair})`
  if (hasLiveToolOptIn(entry, now))
    return level >= 2
      ? `(L${level} proven; tools untested, owner enabled)`
      : "(tools untested, owner enabled)"
  if (level >= 0) return "(untested for tools)"
  return "(untested)"
}

// Suffixes this face ever emits. A website-controlled catalogue name
// can carry our own suffix text (once or stacked) to forge a claim;
// strip it before appending the honest suffix, mirroring index.mjs.
const CAPABILITY_SUFFIXES = [
  " (L3 proven; tools untested, owner enabled)",
  " (L2 proven; tools untested, owner enabled)",
  " (tools untested, owner enabled)",
  " (L5 coding proven, repair-assisted)",
  " (L4 tool proven, repair-assisted)",
  " (L5 coding proven)",
  " (L4 tool proven)",
  " (untested for tools)",
  " (tool test failed)",
  " (untested)",
]

function displayName(entry: CatalogEntry, now: number): string {
  // Website-controlled name: strip our suffix text, then collapse
  // control characters/bidi overrides that could forge a second
  // line or reorder the honest suffix, strip again (a bidi mark can
  // hide the suffix from the first pass), and bound the length. A
  // name that was only suffix text is unnamed, never the claim.
  const clean = (value: string): string => value
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 200).trim()
  const strip = (value: string): string => {
    let base = value
    for (;;) {
      // Also the bare suffix as the whole name (no leading space).
      const suffix = CAPABILITY_SUFFIXES.find((candidate) =>
        base.endsWith(candidate) || base === candidate.trim())
      if (!suffix) return base
      base = base === suffix.trim() ? "" : base.slice(0, -suffix.length)
    }
  }
  const base = clean(strip(clean(strip(entry.name)))) || "Unnamed model"
  return `${base} ${capabilitySuffix(entry, now)}`
}

/**
 * Resolve only a model currently selectable in the live site catalogue:
 * an exact id match, or a stored legacy ui- selection migrated through
 * the row's catalogue legacyId to its scoped ui2- id. Ambiguous legacy
 * mappings and unmapped legacy ids fail closed; no model is substituted.
 * The result carries exactly the DSH fields already in use — no context
 * limit, pricing or tool capability field is invented.
 */
export function resolvedModelFromCatalog(
  provider: string,
  model: string,
  catalog: readonly CatalogEntry[],
  now: number = Date.now(),
): LlmResolvedModelInfo {
  siteForProvider(provider)
  const exactRows = catalog.filter((candidate) =>
    candidate.id === model && candidate.name?.trim() && usableCatalogId(candidate.id))
  // Conflicting duplicates for one identity are ambiguous, never a
  // first-wins race a forged L4 row could win.
  if (new Set(exactRows.map((row) => displayName(row, now))).size > 1)
    throw new Error("BROWSER_CATALOGUE_AMBIGUOUS")
  const exact = exactRows[0]
  if (exact)
    return { provider, id: exact.id, name: displayName(exact, now), inputModalities: ["text"] as const }
  if (LEGACY_MODEL_ID.test(model)) {
    const migrated = catalog.filter((candidate) =>
      candidate.legacyId === model && candidate.name?.trim() && usableCatalogId(candidate.id))
    if (migrated.length > 1) throw new Error("BROWSER_CATALOGUE_AMBIGUOUS")
    if (migrated.length === 1)
      return { provider, id: migrated[0].id, name: displayName(migrated[0], now), inputModalities: ["text"] as const }
  }
  throw new Error("BROWSER_MODEL_UNAVAILABLE")
}

/**
 * Gate shared by model listing and exact resolution: only a connected site
 * with a complete reviewed chat map may reach catalogue discovery. Returns
 * the fail-closed diagnostic code, or null when discovery may proceed.
 */
export function modelGateError(
  status: { mappingReady: boolean; connectionConfigured: boolean } | undefined,
): string | null {
  if (!status?.mappingReady) return "BROWSER_MAPPING_REQUIRED"
  if (!status.connectionConfigured) return "BROWSER_LOGIN_REQUIRED"
  return null
}

/**
 * Listing projection for listModels: an empty catalogue (or every row
 * dropped as unusable) is a coded discovery failure, never a silent
 * empty list the host renders as "site offers no models". Upstream
 * discovery already throws BROWSER_CATALOGUE_EMPTY for a settled-empty
 * picker; this guards the host face against a {}-style regression.
 */
export function listedModelInfos(
  provider: string,
  catalog: readonly CatalogEntry[],
  now: number = Date.now(),
): LlmModelInfo[] {
  const infos = modelInfosFromCatalog(provider, catalog, now)
  if (!infos.length) throw new Error("BROWSER_CATALOGUE_EMPTY")
  return infos
}

/**
 * Coalesce concurrent model discovery per site: a host enumerating
 * providers while resolving a model shares one browser discovery
 * instead of launching a storm. Nothing is cached past the in-flight
 * window and a failure is never retried here — the next explicit
 * list/resolve call discovers afresh, and concurrent callers share
 * the one coded failure.
 */
export function createDiscoveryCoalescer(): <T>(key: string, run: () => Promise<T>) => Promise<T> {
  const inFlight = new Map<string, Promise<unknown>>()
  return <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const existing = inFlight.get(key)
    if (existing) return existing as Promise<T>
    const pending = (async () => run())()
    inFlight.set(key, pending)
    const clear = () => { if (inFlight.get(key) === pending) inFlight.delete(key) }
    pending.then(clear, clear)
    return pending
  }
}

/** Project a live UI catalogue to DSH model infos, deduped by exact id. */
export function modelInfosFromCatalog(
  provider: string,
  catalog: readonly CatalogEntry[],
  now: number = Date.now(),
): LlmModelInfo[] {
  siteForProvider(provider)
  const byId = new Map<string, LlmModelInfo>()
  const ambiguous = new Set<string>()
  for (const entry of catalog) {
    if (!entry.id?.trim() || !entry.name?.trim()) continue
    if (!usableCatalogId(entry.id) || ambiguous.has(entry.id)) continue
    const info: LlmModelInfo = { provider, id: entry.id,
      name: displayName(entry, now), inputModalities: ["text"] as const }
    const existing = byId.get(entry.id)
    if (existing && existing.name !== info.name) {
      byId.delete(entry.id)
      ambiguous.add(entry.id)
      continue
    }
    if (!existing) byId.set(entry.id, info)
  }
  return [...byId.values()]
}

/**
 * Build the DSH-native chunk sequence for one completed website response.
 * A returned tool call is validated against the request's active schemas
 * before anything is emitted: unknown tools, malformed arguments and empty
 * text fail closed. No usage chunk is fabricated; the website reports none.
 */
export function resultChunks(
  result: BrowserBridgeResult,
  tools: GenerateOptions["tools"],
): StreamChunk[] {
  if (result.toolCall) {
    const { id, function: call } = result.toolCall
    if (!tools?.some((tool) => tool.name === call.name))
      throw new Error("BROWSER_TOOL_CALL_NOT_ALLOWED")
    let parsed: unknown
    try { parsed = JSON.parse(call.arguments) } catch { throw new Error("BROWSER_TOOL_CALL_INVALID") }
    if (!id?.trim() || !parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("BROWSER_TOOL_CALL_INVALID")
    // The marker bridge mints this correlation id; brandString is the identity at runtime.
    const brandedId = id as ToolCallId
    return [
      { type: "block-start", index: 0, blockType: "tool-call" },
      { type: "tool-call-delta", index: 0, id: brandedId, name: call.name, argumentsDelta: call.arguments },
      { type: "block-end", index: 0, block: { type: "tool-call", id: brandedId, name: call.name, arguments: call.arguments } },
      { type: "finish", reason: { kind: "tool-calls" } },
    ]
  }
  if (typeof result.text !== "string" || !result.text.trim()) throw new Error("EMPTY_RESPONSE")
  return [
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text: result.text },
    { type: "block-end", index: 0, block: { type: "text", text: result.text } },
    { type: "finish", reason: { kind: "stop" } },
  ]
}

/**
 * Coded failures this adapter surfaces verbatim (as MAXROUTER_<code>).
 * Anything else collapses to BROWSER_OPERATION_FAILED: raw page text,
 * selectors and URLs never reach the DSH Session. The list mirrors the
 * provider safe-failure allowlist plus bridge/compaction codes.
 */
const SURFACED_CODES = new Set([
  "INVALID_MESSAGES", "EMPTY_RESPONSE", "INVALID_MODEL_IDENTITY",
  "BROWSER_PROVIDER_UNSUPPORTED", "BROWSER_PROVIDER_CONFIG_INVALID",
  "BROWSER_SESSION_ID_REQUIRED", "BROWSER_TEXT_ONLY",
  "BROWSER_TOOL_HISTORY_INVALID", "BROWSER_TOOL_SCHEMA_INVALID",
  "BROWSER_TOOL_SCHEMA_UNSUPPORTED", "BROWSER_TOOL_CALL_REQUIRED",
  "BROWSER_TOOL_CALL_INVALID", "BROWSER_TOOL_CALL_NOT_ALLOWED",
  "BROWSER_TOOL_CALL_MULTIPLE", "BROWSER_TOOL_CALL_TOO_LARGE",
  "BROWSER_TOOL_ARGUMENTS_INVALID", "BROWSER_TOOL_RESULT_INVALID",
  "BROWSER_TOOL_RESULT_TOO_LARGE", "BROWSER_TOOL_RESULT_CHUNK_INVALID",
  "BROWSER_TOOL_RESULT_SPILL_INVALID",
  "BROWSER_MODEL_UNAVAILABLE", "BROWSER_MODEL_REQUIRED",
  "BROWSER_CATALOGUE_UNAVAILABLE", "BROWSER_CATALOGUE_AMBIGUOUS",
  // Coded discovery failures from models(): surfaced precisely in
  // list/resolve, never collapsed and never a silent empty list.
  "BROWSER_CATALOGUE_EMPTY", "BROWSER_CATALOGUE_INCOMPLETE",
  "BROWSER_DISCOVERY_WOULD_DISTURB", "BROWSER_CANCELLED",
  "BROWSER_SIGN_IN_IN_PROGRESS", "BROWSER_CONFIG_INVALID",
  "UNKNOWN_SITE", "INVALID_SELECTORS", "INVALID_MODEL_PICKER",
  "INVALID_MODEL_ATTRIBUTE", "INVALID_BROWSER_CHANNEL",
  "INVALID_BROWSER_EXECUTABLE",
  "BROWSER_MAPPING_REQUIRED", "BROWSER_LAYOUT_CHANGED",
  "BROWSER_LOGIN_REQUIRED", "BROWSER_SESSION_EXPIRED",
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_TURN_UNCERTAIN",
  "BROWSER_SEND_DISABLED",
  "BROWSER_CHAT_NOT_EMPTY", "BROWSER_SITE_ERROR",
  "BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED",
  "BROWSER_SITE_UNAVAILABLE", "BROWSER_NAVIGATION_TIMEOUT",
  "BROWSER_NAVIGATION_FAILED", "BROWSER_UI_TIMEOUT",
  "BROWSER_CONTROL_OBSTRUCTED", "BROWSER_RESPONSE_TIMEOUT",
  "BROWSER_AMBIGUOUS_RESPONSE", "BROWSER_RESPONSE_TOO_LARGE",
  "BROWSER_COMPOSER_MISMATCH", "BROWSER_TRANSCRIPT_TOO_LARGE",
  "BROWSER_USER_TURN_REQUIRED", "BROWSER_SINGLE_RESPONSE_ONLY",
  "BROWSER_UNSUPPORTED_PARAMETER", "BROWSER_INVALID_CONVERSATION",
  "BROWSER_CONVERSATION_ID_REQUIRED", "BROWSER_CONVERSATION_CONFLICT",
  "BROWSER_CONVERSATION_CLOSED", "BROWSER_CONVERSATION_BUSY",
  "BROWSER_SESSION_CAPACITY", "BROWSER_SESSION_TAB_CLOSED",
  "BROWSER_RUNTIME_CLOSED", "BROWSER_NOT_READY",
  "BROWSER_SIGN_IN_CANCELLED", "BROWSER_SIGN_IN_TIMEOUT",
  "BROWSER_SIGN_IN_FAILED", "BROWSER_LAUNCH_FAILED",
  "BROWSER_CONNECTIONS_BUSY", "BROWSER_GOOGLE_NOT_AVAILABLE",
  "BROWSER_CONNECTIONS_CLEANUP_PENDING", "BROWSER_PROFILE_UNAVAILABLE",
  "BROWSER_CONNECTIONS_UNAVAILABLE", "BROWSER_CONFIG_INVALID_JSON",
  "BROWSER_CONFIG_INVALID_SITE", "BROWSER_CONFIG_INVALID_SITES",
  "BROWSER_CONFIG_TOO_LARGE", "BROWSER_CONFIG_UNREADABLE",
  "BROWSER_CONNECTIONS_INVALID", "BROWSER_CONNECTIONS_UNREADABLE",
  "INVALID_BROWSER_PROFILE", "UNSAFE_BROWSER_PROFILE_DIRECTORY",
  "INVALID_BROWSER_AUTH_MODE", "INVALID_BROWSER_OPTIONS",
  "BROWSER_ONLY_POLICY", "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED",
  "COOKIE_IMPORT_NAME_REQUIRED", "COOKIE_IMPORT_INVALID",
  "COOKIE_IMPORT_WRONG_SITE", "COOKIE_IMPORT_EXPIRED",
  "COOKIE_IMPORT_RESTART_REQUIRED",
  // Stall / checkpoint / preflight: precise resumable states.
  "BROWSER_STALL_PAUSED_RESUMABLE", "BROWSER_SWITCH_NOT_EXPLICIT",
  "BROWSER_SWITCH_TARGET_NOT_READY", "BROWSER_SWITCH_SAME_TARGET",
  "BROWSER_HANDOFF_INVALID",
  "BROWSER_PREFLIGHT_TAB_CLOSED", "BROWSER_PREFLIGHT_OFF_SITE",
  "BROWSER_PREFLIGHT_MODEL_MISMATCH", "BROWSER_PREFLIGHT_COMPOSER_NOT_READY",
  "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY", "BROWSER_PREFLIGHT_UNKNOWN",
  "BROWSER_CHECKPOINT_INVALID", "BROWSER_CHECKPOINT_CORRUPT",
  "BROWSER_CHECKPOINT_NOT_FOUND", "BROWSER_CHECKPOINT_EXPIRED",
  "BROWSER_CHECKPOINT_CAPACITY", "BROWSER_CHECKPOINT_CONFLICT",
  "BROWSER_CHECKPOINT_SITE_MISMATCH", "BROWSER_CHECKPOINT_PROFILE_MISMATCH",
  "BROWSER_CHECKPOINT_MODEL_MISMATCH", "BROWSER_CHECKPOINT_HISTORY_MISMATCH",
  "BROWSER_CHECKPOINT_TERMINAL", "BROWSER_CHECKPOINT_UNSAFE_DIRECTORY",
  // Compaction / bounds: summary supply is the host's, never invented here.
  "BROWSER_BOUNDS_EXCEEDED", "BROWSER_COMPACTION_BOUNDS_INVALID",
  "BROWSER_COMPACTION_SUMMARY_REQUIRED", "BROWSER_COMPACTION_SUMMARY_TOO_LARGE",
  "BROWSER_COMPACTION_INSUFFICIENT", "BROWSER_COMPACTION_NOTHING_TO_SUMMARIZE",
  "BROWSER_COMPACTION_RECORD_INVALID", "BROWSER_COMPACTION_RECORD_CORRUPT",
  "BROWSER_COMPACTION_PROOF_FAILED", "BROWSER_COMPACTION_CONTINUATION_MISMATCH",
  "BROWSER_COMPACTION_PENDING_TOOL_CALL_UNPROVABLE",
  "BROWSER_COMPACTION_HISTORY_PROOF_FAILED",
  // Agent guards / config trust: precise refusals, never collapsed.
  "BROWSER_AGENT_GUARD_INVALID_INPUT", "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
  "BROWSER_CONFIG_UNTRUSTED",
  "BROWSER_AGENT_LOOP_GUIDANCE", "BROWSER_AGENT_LOOP_DETECTED",
  "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED", "BROWSER_TOOL_PROSE_ACTION_CLAIM",
  "BROWSER_TOOL_MARKER_DRIFT",
  // Arena routing / section-switch, account, one-browser and
  // tool-result states the provider face surfaces precisely: DSH
  // must not collapse them to a generic failure either.
  "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED", "ARENA_MODEL_LOCKED",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "ARENA_COMPARISON_NO_NAMED_MODEL",
  "ARENA_ORCHESTRATOR_NO_NAMED_MODEL", "ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION",
  "ARENA_SWITCH_MID_TURN", "ARENA_SECTION_OUT_OF_SCOPE",
  "ARENA_LOGIN_REQUIRED", "ARENA_RATE_LIMITED", "ARENA_ACCESS_DENIED",
  "ARENA_ROUTING_HINT_CONFLICT", "INVALID_ARENA_ROUTING_HINT",
  "INVALID_ARENA_SECTION", "ARENA_LABEL_CATALOGUE_REQUIRED",
  "ARENA_LABEL_NOT_IN_SECTION", "ARENA_LABEL_SECTION_AMBIGUOUS",
  "ARENA_SECTION_NOT_AGENT_CANDIDATE",
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_SWITCH_UNCERTAIN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN", "BROWSER_ARENA_SWITCH_CONFLICT",
  "BROWSER_ACCOUNT_INVALID", "BROWSER_ACCOUNT_NOT_FOUND",
  "BROWSER_ACCOUNT_DISABLED", "BROWSER_ACCOUNT_NOT_CONNECTED",
  "BROWSER_ACCOUNT_IDENTITY_REQUIRED", "BROWSER_ACCOUNT_MODEL_MISMATCH",
  "BROWSER_ACCOUNT_CONNECT_UNSUPPORTED",
  "ONE_BROWSER_SWITCH_BLOCKED", "ONE_BROWSER_WINDOW_BUDGET",
  "ONE_BROWSER_WINDOW_CLOSE_FAILED",
  "BROWSER_TOOL_OPT_IN_INVALID", "BROWSER_TOOL_RESULT_ACK_INVALID",
  "BROWSER_TOOL_RESULT_CHUNK_DUPLICATE", "BROWSER_TOOL_RESULT_MISSING_PARTS",
  "BROWSER_TOOL_RESULT_REASSEMBLY_MISMATCH",
  "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
  "BROWSER_TOOL_RESULT_TOO_LARGE_FOR_CHUNKING", "INVALID_TURN_MODE",
])

const RESUME = "send a new message in this Session to resume"
const FAILURE_GUIDANCE: Record<string, string> = {
  BROWSER_CAPTCHA_REQUIRED:
    `Solve the challenge yourself in the already-open browser window, then ${RESUME}; the paused turn was not resent.`,
  BROWSER_TURN_UNCERTAIN:
    "Inspect the website tab to see whether the turn landed, then send a new message in this Session; do not replay the uncertain turn.",
  BROWSER_LOGIN_REQUIRED:
    `The website session is missing or expired: reconnect the site manually with the same MAXROUTER_CONFIG_DIR (legacy MULTIVERSE_CONFIG_DIR is still read), then ${RESUME} the same conversation.`,
  BROWSER_SESSION_EXPIRED:
    `Sign in again manually in the isolated browser window, then ${RESUME}; the task checkpoint is preserved and resumes after re-login. Nothing was resent or substituted.`,
  BROWSER_MODEL_UNAVAILABLE:
    "Refresh the model list and explicitly select a currently listed model (or another authorized route with a handoff summary); no model was substituted. A stored legacy ui- selection migrates only when the refreshed catalogue carries its scoped ui2- row; otherwise re-select from the list.",
  BROWSER_CATALOGUE_AMBIGUOUS:
    "The model catalogue is ambiguous (duplicate or conflicting identities); refresh the model list and explicitly select one listed model. Nothing was guessed or substituted.",
  BROWSER_CATALOGUE_EMPTY:
    "Model discovery found no selectable models in the website UI; check the browser window is signed in and on the chat page, then refresh the model list explicitly. The previously listed inventory was not replaced and discovery was not retried automatically.",
  BROWSER_CATALOGUE_INCOMPLETE:
    "Model discovery could not read the complete model picker; check the browser window, then refresh the model list explicitly. The previously listed inventory was not replaced and discovery was not retried automatically.",
  BROWSER_CATALOGUE_UNAVAILABLE:
    "No selectable models were readable from the website UI; check the browser window is on the chat page, then refresh the model list explicitly. The previously listed inventory was not replaced and discovery was not retried automatically.",
  BROWSER_DISCOVERY_WOULD_DISTURB:
    "The model list was not refreshed because the connected tab holds your conversation and no separate catalogue tab could be opened; finish or close that conversation, then refresh explicitly. Nothing was sent, cleared or detached, the previously listed inventory was not replaced, and discovery was not retried automatically.",
  BROWSER_CANCELLED:
    "Model discovery was cancelled by the host; refresh the model list explicitly when ready. The previously listed inventory was not replaced and discovery was not retried automatically.",
  BROWSER_SIGN_IN_IN_PROGRESS:
    "A website sign-in is already in progress in the browser window; finish it manually, then refresh the model list explicitly. Discovery was not retried automatically.",
  BROWSER_MAPPING_REQUIRED:
    "This site has no reviewed chat map yet; choose a mapped route explicitly. Authorization cannot create the missing map.",
  BROWSER_SESSION_ID_REQUIRED:
    "The application that creates the Agent must supply a stable, non-blank DSH SessionId (each subagent its own); no website turn was sent.",
  BROWSER_SWITCH_NOT_EXPLICIT:
    "Switching site/model requires an explicit owner decision; no automatic failover was performed and the checkpoint is preserved. Choose explicitly, then send a new message in this Session.",
  BROWSER_SWITCH_TARGET_NOT_READY:
    "The switch target must already be connected and pass preflight; connect it explicitly first, then send a new message in this Session. Nothing was switched.",
  BROWSER_SWITCH_SAME_TARGET:
    "The switch target is the current site and model; there is nothing to switch to. Continue in this Session.",
  BROWSER_HANDOFF_INVALID:
    "The handoff summary must be bounded text supplied by the host; nothing was switched. Supply a valid handoff summary and choose again explicitly.",
  BROWSER_CHECKPOINT_HISTORY_MISMATCH:
    "The presented history does not match the durable checkpoint; nothing was dispatched or replayed. Continue the exact checkpointed conversation in this Session or start a new Session explicitly.",
  BROWSER_CHECKPOINT_CONFLICT:
    "The durable checkpoint moved or the presented history does not match it; nothing was dispatched or replayed. Resume from the checkpoint state in this Session or start a new Session explicitly.",
  BROWSER_CHECKPOINT_MODEL_MISMATCH:
    "The checkpoint is bound to a different model; continue with that model or explicitly switch. No model was substituted.",
  BROWSER_CHECKPOINT_SITE_MISMATCH:
    "The checkpoint belongs to a different site; continue it there or explicitly switch. Nothing was dispatched.",
  BROWSER_CHECKPOINT_PROFILE_MISMATCH:
    "The checkpoint belongs to a different isolated browser profile; reconnect that profile or explicitly rebind after manual re-login. Nothing was dispatched.",
  BROWSER_CHECKPOINT_CORRUPT:
    "The durable checkpoint file failed integrity validation and was not trusted or deleted. Start a new Session explicitly; nothing was replayed.",
  BROWSER_CHECKPOINT_NOT_FOUND:
    "No durable checkpoint exists for this task; nothing was resumed or replayed. Start the task explicitly in this Session.",
  BROWSER_CHECKPOINT_EXPIRED:
    "The checkpoint lifetime elapsed; start a new task explicitly in this Session instead of resuming stale state.",
  BROWSER_CHECKPOINT_TERMINAL:
    "That checkpoint is completed or was explicitly switched; continue on the switch target or start a new Session.",
  BROWSER_PREFLIGHT_MODEL_MISMATCH:
    "The website UI has a different model selected than the task requires. Select the exact model in the browser window or change the task model explicitly; nothing was dispatched or substituted.",
  BROWSER_PREFLIGHT_TAB_CLOSED:
    "The website tab is closed. Reopen the connection explicitly; the checkpoint is preserved and nothing was dispatched.",
  BROWSER_SESSION_TAB_CLOSED:
    "Reopen the connection explicitly; no browser was restarted automatically and nothing was resent.",
  BROWSER_BOUNDS_EXCEEDED:
    "The presented history exceeds the bridge bound. Supply a host compaction summary as system/developer text in the history together with the recent turns, or start a new Session; no summary was invented.",
  BROWSER_COMPACTION_SUMMARY_REQUIRED:
    "Compaction needs a host-provided summary of the earlier messages, supplied as system/developer text in the presented history; this adapter never invents one.",
  BROWSER_CONFIG_UNTRUSTED:
    "The local browser config was refused as untrusted (symlink, another owner, or world-writable) and nothing from it was honored; no path or value is shown. Fix the config file/directory ownership and permissions (remove any symlink), then send a new message in this Session.",
  BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED:
    "A host tool schema uses a keyword the bridge cannot prove (coded keyword/path in the guard summary below), so the tool call was refused and no local tool was executed. Simplify the tool schema to provable keywords (drop or inline constructs such as $ref/format), then send a new message in this Session; arguments are never reported valid unproven.",
  BROWSER_AGENT_GUARD_INVALID_INPUT:
    "The agent guard refused malformed guard state or input and failed closed; no local tool was executed and nothing was guessed. Check the host tool definitions and tool-call history, or start a new Session explicitly.",
  BROWSER_AGENT_LOOP_DETECTED:
    "The website model repeated an identical tool call after guidance; no tool was executed for the repeat. Change approach or start a new Session explicitly.",
  BROWSER_AGENT_STEP_BUDGET_EXHAUSTED:
    "The agent tool-step budget for this conversation is exhausted; no further tool call was executed. Start a new Session explicitly to continue.",
  BROWSER_TOOL_PROSE_ACTION_CLAIM:
    "The website model claimed an action in prose without a tool call; nothing was executed on that claim.",
  BROWSER_TOOL_MARKER_DRIFT:
    "The website model's tool marker drifted from the required format; no tool was executed.",
}

const CHECKPOINT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The sanitized lastDiscoveryError shape recorded by the harness. */
export interface DiscoveryErrorRecord {
  code: string
  site: string
  operation: "models"
  at: number
  automaticRetry: false
}

const DISCOVERY_SITES = new Set(["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena"])

/**
 * Validate a lastDiscoveryError record for display: exact shape, one
 * of the seven sites, a coded failure, automaticRetry false. Anything
 * malformed or forged is dropped whole — never partially echoed.
 */
function discoveryErrorSuffix(raw: unknown): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ""
  const record = raw as Partial<DiscoveryErrorRecord>
  if (typeof record.code !== "string" || !/^[A-Z][A-Z0-9_]{2,63}$/.test(record.code)
      || typeof record.site !== "string" || !DISCOVERY_SITES.has(record.site)
      || record.operation !== "models"
      || typeof record.at !== "number" || !Number.isFinite(record.at) || record.at < 0
      || record.automaticRetry !== false)
    return ""
  return ` lastDiscoveryError: {code: ${record.code}, site: ${record.site}, operation: models, at: ${new Date(record.at).toISOString()}, automaticRetry: false}. The previously listed model inventory was not replaced and discovery was not retried automatically.`
}

const GUARD_ACTIONS = new Set(["allow", "accept", "repair", "stop", "warn"])
const GUARD_KINDS = new Set(["tool-call", "text", "tool-result", "tool-call-candidate"])
const GUARD_CODES = new Set([
  "BROWSER_AGENT_GUARD_INVALID_INPUT", "BROWSER_AGENT_LOOP_GUIDANCE",
  "BROWSER_AGENT_LOOP_DETECTED", "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED",
  "BROWSER_TOOL_PROSE_ACTION_CLAIM", "BROWSER_TOOL_CALL_REQUIRED",
  "BROWSER_TOOL_MARKER_DRIFT", "BROWSER_TOOL_ARGUMENTS_INVALID",
  "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", "BROWSER_TOOL_SCHEMA_SHALLOW_GAP",
])
const GUARD_NOTE_CODES = new Set([
  "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED", "BROWSER_TOOL_SCHEMA_SHALLOW_GAP",
])

function sanitizedGuardNotes(raw: unknown, codeOk: (code: string) => boolean): GuardEscalationNote[] {
  if (!Array.isArray(raw)) return []
  const notes: GuardEscalationNote[] = []
  for (const note of raw) {
    if (notes.length >= 20) break
    if (!note || typeof note !== "object" || Array.isArray(note)) continue
    const { code, keyword, path, coveredByDeepValidator } = note as Record<string, unknown>
    if (typeof code !== "string" || !codeOk(code)) continue
    if (typeof keyword !== "string" || !/^\$?[A-Za-z][A-Za-z0-9]{0,63}$/.test(keyword)) continue
    if (typeof path !== "string" || path.length > 256
      || !/^\$(?:\.[A-Za-z0-9_-]{1,64}|\[\d{1,6}\])*$/.test(path)) continue
    notes.push({ code, keyword, path,
      ...(typeof coveredByDeepValidator === "boolean" ? { coveredByDeepValidator } : {}) })
  }
  return notes
}

/**
 * Sanitized agent-guard state from a result or refusal error: only
 * allowlisted coded fields (action/kind/reason/code, tool name,
 * bounded counters, {code, keyword, path} notes). The raw decision's
 * call hash, repair prompt, prose claims and note messages never
 * reach the DSH Session. Malformed state is dropped whole.
 */
export function sanitizedGuardState(source: unknown): {
  guardDecision: GuardDecisionSummary | null
  guardEscalations: GuardEscalationNote[]
} | null {
  const holder = (source && typeof source === "object" ? source : {}) as Record<string, unknown>
  const raw = holder.guardDecision
  const decision = (raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw : null) as Record<string, unknown> | null
  const guardEscalations = sanitizedGuardNotes(
    Array.isArray(holder.guardEscalations) ? holder.guardEscalations : decision?.escalations,
    (code) => GUARD_NOTE_CODES.has(code))
  let guardDecision: GuardDecisionSummary | null = null
  if (decision
    && typeof decision.action === "string" && GUARD_ACTIONS.has(decision.action)
    && typeof decision.kind === "string" && GUARD_KINDS.has(decision.kind)
    && (decision.reason === null || decision.reason === undefined
      || (typeof decision.reason === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(decision.reason)))
    && (decision.code === null || decision.code === undefined
      || (typeof decision.code === "string" && GUARD_CODES.has(decision.code)))) {
    const boundedInt = (value: unknown): number | undefined =>
      Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100_000
        ? value as number : undefined
    const issues = sanitizedGuardNotes(decision.issues,
      (code) => /^BROWSER_TOOL_ARGUMENT_[A-Z_]{1,40}$/.test(code))
    guardDecision = {
      action: decision.action, kind: decision.kind,
      reason: (decision.reason as string | null | undefined) ?? null,
      code: (decision.code as string | null | undefined) ?? null,
      ...(typeof decision.toolName === "string"
        && /^[A-Za-z0-9_-]{1,64}$/.test(decision.toolName)
        ? { toolName: decision.toolName } : {}),
      ...(typeof decision.acceptedAsDone === "boolean"
        ? { acceptedAsDone: decision.acceptedAsDone } : {}),
      ...(boundedInt(decision.repeats) !== undefined ? { repeats: boundedInt(decision.repeats) } : {}),
      ...(boundedInt(decision.period) !== undefined ? { period: boundedInt(decision.period) } : {}),
      ...(boundedInt(decision.toolSteps) !== undefined ? { toolSteps: boundedInt(decision.toolSteps) } : {}),
      ...(boundedInt(decision.attempt) !== undefined ? { attempt: boundedInt(decision.attempt) } : {}),
      ...(issues.length ? { issues } : {}),
      escalations: sanitizedGuardNotes(decision.escalations,
        (code) => GUARD_NOTE_CODES.has(code)),
    }
  }
  if (!guardDecision && !guardEscalations.length) return null
  return { guardDecision, guardEscalations }
}

function guardSuffix(error: unknown): string {
  const guard = sanitizedGuardState(error)
  if (!guard) return ""
  const decision = guard.guardDecision
  const head = decision
    ? `action=${decision.action} kind=${decision.kind}`
      + (decision.reason ? ` reason=${decision.reason}` : "")
      + (decision.code ? ` code=${decision.code}` : "")
      + (decision.toolName ? ` tool=${decision.toolName}` : "")
    : "decision unavailable"
  const notes = guard.guardEscalations.length
    ? ` escalations: ${guard.guardEscalations.map((note) => `${note.keyword} at ${note.path}`).join(", ")}.`
    : ""
  return ` Guard: ${head}.${notes}`
}

/**
 * Describe a harness/runtime failure for the DSH Session: an explicit
 * MAXROUTER_ code plus resumable guidance. Stall/checkpoint states keep
 * their precise code; a durable checkpoint id is surfaced only when the
 * error is tagged resumable and the id is a generated UUID. A list/
 * resolve discovery failure also shows the recorded lastDiscoveryError.
 * Nothing here retries, resends an uncertain turn, or switches route/model.
 */
export function failureDescriptor(error: unknown, lastDiscoveryError?: unknown): { code: string; message: string } {
  const raw = error instanceof Error ? error.message : ""
  const tagged = (error as { code?: unknown } | null)?.code
  const candidate = typeof tagged === "string" && SURFACED_CODES.has(tagged.replace(/^MAXROUTER_/, ""))
    ? tagged.replace(/^MAXROUTER_/, "")
    : /^[A-Z][A-Z0-9_]{2,63}/.exec(raw)?.[0]?.replace(/^MAXROUTER_/, "")
  const code = candidate && SURFACED_CODES.has(candidate) ? candidate : "BROWSER_OPERATION_FAILED"
  const challengeWaiting = (error as { challengeWaiting?: unknown } | null)?.challengeWaiting === true
  const guidance = code === "BROWSER_STALL_PAUSED_RESUMABLE"
    ? challengeWaiting
      ? `Solve the website check yourself in the already-open browser window, then ${RESUME}; the task is paused at a durable checkpoint and resumes exactly where it stopped. Nothing was resent, substituted or discarded.`
      : `Complete the required website step yourself in the already-open browser window, then ${RESUME}; the task is paused at a durable checkpoint and resumes exactly where it stopped. Nothing was resent, substituted or discarded.`
    : FAILURE_GUIDANCE[code]
      ?? (code.startsWith("BROWSER_CHECKPOINT_") || code.startsWith("BROWSER_PREFLIGHT_")
        ? "Nothing was dispatched or replayed; inspect the local browser status, then send a new message in this Session to resume, or start a new Session explicitly."
        : code.startsWith("BROWSER_COMPACTION_")
          ? "Supply a host compaction summary as system/developer text in the presented history with the recent turns, or start a new Session; no summary was invented."
          : `Inspect the local browser status, then ${RESUME}.`)
  const checkpointId = (error as { checkpointId?: unknown } | null)?.checkpointId
  const resumable = (error as { resumable?: unknown } | null)?.resumable === true
  const checkpoint = resumable && typeof checkpointId === "string" && CHECKPOINT_ID.test(checkpointId)
    ? ` Checkpoint: ${checkpointId}.` : ""
  return {
    code: `MAXROUTER_${code}`,
    message: `MaxRouter browser provider failed (${code}). ${guidance}${checkpoint}${guardSuffix(error)}${discoveryErrorSuffix(lastDiscoveryError)}`,
  }
}

/**
 * Coded stub for the DSH error `cause` chain: only the allowlisted
 * MAXROUTER_ code survives. The raw error (Playwright/runtime text,
 * URLs, profile paths, selectors) and its own cause chain never reach
 * a host that logs causes; the surfaced code/message already carry
 * everything the Session may see.
 */
export function sanitizedFailureCause(
  error: unknown,
  lastDiscoveryError?: unknown,
): Error & { code: string } {
  const { code } = failureDescriptor(error, lastDiscoveryError)
  const cause = new Error(code) as Error & { code: string }
  cause.name = "MaxRouterFailure"
  cause.code = code
  cause.stack = undefined
  return cause
}

/**
 * Coded stub for a host abort: cancellation still reads as an
 * AbortError, but the raw signal.reason (host-supplied text of unknown
 * provenance) is never rethrown into logs or the Session.
 */
export function sanitizedAbortReason(): Error {
  const reason = new Error("The operation was aborted.")
  reason.name = "AbortError"
  reason.stack = undefined
  return reason
}
